import { describe, expect, it } from 'vitest';
import { AudioTransport } from '../../src/audio/transport';
import { PlannedChallenge } from '../../src/game/planner';

interface MockSource {
  buffer: AudioBuffer | null;
  onended: (() => void) | null;
  startedAt?: { when: number; offset: number; duration?: number };
  stopped: boolean;
  connect: () => void;
  disconnect: () => void;
  start: (when?: number, offset?: number, duration?: number) => void;
  stop: () => void;
}

function createMockAudioEnv() {
  const sources: MockSource[] = [];
  let currentTime = 0;
  let state: AudioContextState = 'running';
  let resumeShouldFail = false;

  const ctx = {
    get currentTime() {
      return currentTime;
    },
    get state() {
      return state;
    },
    destination: {},
    createBufferSource() {
      const src: MockSource = {
        buffer: null,
        onended: null,
        stopped: false,
        connect() {},
        disconnect() {},
        start(when = 0, offset = 0, duration?: number) {
          src.startedAt = { when, offset, duration };
        },
        stop() {
          src.stopped = true;
        },
      };
      sources.push(src);
      return src as unknown as AudioBufferSourceNode;
    },
    async resume() {
      if (resumeShouldFail) {
        throw new Error('Output device unavailable');
      }
      state = 'running';
    },
    async close() {
      state = 'closed';
    },
  } as unknown as AudioContext;

  const buffer = { duration: 30 } as unknown as AudioBuffer;

  return {
    ctx,
    buffer,
    sources,
    setTime(sec: number) {
      currentTime = sec;
    },
    setState(s: AudioContextState) {
      state = s;
    },
    setResumeFail(fail: boolean) {
      resumeShouldFail = fail;
    },
  };
}

const SAMPLE_CHALLENGES: PlannedChallenge[] = [
  {
    id: 'cue-1',
    lineIndex: 0,
    mode: 'word-span',
    cutAtMs: 12400,
    lineStartMs: 11000,
    lineEndMs: 13800,
    hiddenWordRanges: [{ from: 10, to: 14 }],
    answerText: 'tayo',
    clueLineIndex: null,
  },
  {
    id: 'cue-2',
    lineIndex: 1,
    mode: 'whole-line',
    cutAtMs: 22000,
    lineStartMs: 22000,
    lineEndMs: 25000,
    hiddenWordRanges: [],
    answerText: 'Second line',
    clueLineIndex: 0,
  },
];

describe('AudioTransport race conditions and segment scheduling', () => {
  it('schedules only up to cutAtMs, enters guessing on end, and resumes from exact cutAtMs on single reveal', async () => {
    const env = createMockAudioEnv();
    const transport = new AudioTransport({ createAudioContext: () => env.ctx });
    transport.load(env.buffer, SAMPLE_CHALLENGES);

    await transport.start();
    expect(env.sources).toHaveLength(1);
    expect(env.sources[0].startedAt?.offset).toBeCloseTo(0, 5);
    expect(env.sources[0].startedAt?.duration).toBeCloseTo(12.4, 5);

    // Segment ends at exact cutAtMs
    env.setTime(12.4);
    env.sources[0].onended?.();

    expect(transport.getSnapshot().phase).toBe('guessing');
    expect(transport.getSnapshot().currentTimeMs).toBe(12400);
    expect(transport.getSnapshot().activeChallenge?.id).toBe('cue-1');

    // Double-click reveal: only first should trigger next segment
    await Promise.all([transport.revealAndContinue(), transport.revealAndContinue()]);

    expect(env.sources).toHaveLength(2);
    expect(env.sources[1].startedAt?.offset).toBeCloseTo(12.4, 5);
    expect(env.sources[1].startedAt?.duration).toBeCloseTo(9.6, 5); // 22.0 - 12.4
    expect(transport.getSnapshot().revealedChallengeIds.has('cue-1')).toBe(true);
    expect(transport.getSnapshot().consumedChallengeIds.has('cue-1')).toBe(true);
    expect(transport.getSnapshot().consumedChallengeIds.has('cue-2')).toBe(false);
  });

  it('handles pause right before a cut and ignores stale onended callbacks from previous segments/sessions', async () => {
    const env = createMockAudioEnv();
    const transport = new AudioTransport({ createAudioContext: () => env.ctx });
    transport.load(env.buffer, SAMPLE_CHALLENGES);

    await transport.start();
    const firstSource = env.sources[0];
    const staleOnEnded = firstSource.onended;

    // Pause at 12.0s (400ms before cut)
    env.setTime(12.0);
    transport.pause();
    expect(transport.getSnapshot().phase).toBe('paused');
    expect(transport.getSnapshot().currentTimeMs).toBeCloseTo(12000, 0);

    // Simulate a delayed onended from the stopped first source
    staleOnEnded?.();
    expect(transport.getSnapshot().phase).toBe('paused');

    // Resume keeps exact same future cut at 12.4s (duration 0.4s)
    await transport.resume();
    expect(env.sources[1].startedAt?.offset).toBeCloseTo(12.0, 5);
    expect(env.sources[1].startedAt?.duration).toBeCloseTo(0.4, 5);

    // Switch to a brand new game session: old callback must never advance new game
    const secondOnEnded = env.sources[1].onended;
    transport.load(env.buffer, SAMPLE_CHALLENGES);
    secondOnEnded?.();
    expect(transport.getSnapshot().phase).toBe('ready');
    expect(transport.getSnapshot().consumedChallengeIds.size).toBe(0);
  });

  it('keeps answer revealed and allows retry without consuming next challenge if AudioContext.resume fails', async () => {
    const env = createMockAudioEnv();
    const transport = new AudioTransport({ createAudioContext: () => env.ctx });
    transport.load(env.buffer, SAMPLE_CHALLENGES);

    await transport.start();
    env.setTime(12.4);
    env.sources[0].onended?.();
    expect(transport.getSnapshot().phase).toBe('guessing');

    // Simulate suspended audio context that fails to resume
    env.setState('suspended');
    env.setResumeFail(true);

    await transport.revealAndContinue();
    const afterFail = transport.getSnapshot();
    expect(afterFail.revealedChallengeIds.has('cue-1')).toBe(true);
    expect(afterFail.audioResumeError).toBeTruthy();
    expect(afterFail.consumedChallengeIds.has('cue-2')).toBe(false);

    // Now audio recovers and host retries
    env.setResumeFail(false);
    await transport.retryAudioResume();
    const afterRetry = transport.getSnapshot();
    expect(afterRetry.phase).toBe('playing');
    expect(afterRetry.audioResumeError).toBeNull();
    expect(afterRetry.consumedChallengeIds.has('cue-2')).toBe(false);
  });
});
