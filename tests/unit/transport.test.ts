import { describe, expect, it } from 'vitest';
import {
  AudioTransport,
  TRANSPORT_ANALYSER_FFT_SIZE,
  TRANSPORT_SPECTRUM_BIN_COUNT,
} from '../../src/audio/transport';
import { PlannedChallenge } from '../../src/game/planner';

interface MockSource {
  buffer: AudioBuffer | null;
  onended: (() => void) | null;
  startedAt?: { when: number; offset: number; duration?: number };
  stopped: boolean;
  connectedTo: unknown[];
  disconnectedCount: number;
  connect: (dest: unknown) => void;
  disconnect: () => void;
  start: (when?: number, offset?: number, duration?: number) => void;
  stop: () => void;
}

interface MockAnalyser {
  fftSize: number;
  smoothingTimeConstant: number;
  readonly frequencyBinCount: number;
  connectedTo: unknown[];
  disconnectedCount: number;
  connect: (dest: unknown) => void;
  disconnect: () => void;
  getByteFrequencyData: (target: Uint8Array) => void;
}

interface MockAudioEnvOptions {
  analyserMode?: 'normal' | 'missing' | 'throws';
  sampleFillValue?: number;
}

function createMockAudioEnv(options: MockAudioEnvOptions = {}) {
  const sources: MockSource[] = [];
  const analysers: MockAnalyser[] = [];
  let currentTime = 0;
  let state: AudioContextState = 'running';
  let resumeShouldFail = false;
  let resumeBlocker: { promise: Promise<void>; resolve: () => void } | null = null;
  const analyserMode = options.analyserMode ?? 'normal';
  let sampleFillValue = options.sampleFillValue ?? 144;

  const destination = { kind: 'destination' };

  const baseCtx: Record<string, unknown> = {
    get currentTime() {
      return currentTime;
    },
    get state() {
      return state;
    },
    destination,
    createBufferSource() {
      const src: MockSource = {
        buffer: null,
        onended: null,
        stopped: false,
        connectedTo: [],
        disconnectedCount: 0,
        connect(dest: unknown) {
          src.connectedTo.push(dest);
        },
        disconnect() {
          src.disconnectedCount += 1;
        },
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
      if (resumeBlocker) {
        await resumeBlocker.promise;
      }
      if (resumeShouldFail) {
        throw new Error('Output device unavailable');
      }
      state = 'running';
    },
    async close() {
      state = 'closed';
    },
  };

  if (analyserMode !== 'missing') {
    baseCtx.createAnalyser = () => {
      if (analyserMode === 'throws') {
        throw new Error('Analyser unsupported');
      }
      const analyser: MockAnalyser = {
        fftSize: 2048,
        smoothingTimeConstant: 0.8,
        get frequencyBinCount() {
          return this.fftSize / 2;
        },
        connectedTo: [],
        disconnectedCount: 0,
        connect(dest: unknown) {
          analyser.connectedTo.push(dest);
        },
        disconnect() {
          analyser.disconnectedCount += 1;
        },
        getByteFrequencyData(target: Uint8Array) {
          target.fill(sampleFillValue);
        },
      };
      analysers.push(analyser);
      return analyser as unknown as AnalyserNode;
    };
  }

  const ctx = baseCtx as unknown as AudioContext;
  const buffer = { duration: 30 } as unknown as AudioBuffer;

  return {
    ctx,
    destination,
    buffer,
    sources,
    analysers,
    setTime(sec: number) {
      currentTime = sec;
    },
    setState(s: AudioContextState) {
      state = s;
    },
    setResumeFail(fail: boolean) {
      resumeShouldFail = fail;
    },
    setSampleFillValue(val: number) {
      sampleFillValue = val;
    },
    deferResume() {
      let resolve!: () => void;
      const promise = new Promise<void>((r) => {
        resolve = r;
      });
      resumeBlocker = { promise, resolve };
      return () => {
        const current = resumeBlocker;
        resumeBlocker = null;
        current?.resolve();
      };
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

  it('routes source -> analyser -> destination once, reuses analyser across segments, and samples only while playing', async () => {
    const env = createMockAudioEnv({ sampleFillValue: 180 });
    const transport = new AudioTransport({ createAudioContext: () => env.ctx });
    transport.load(env.buffer, SAMPLE_CHALLENGES);

    const bins = new Uint8Array(transport.getSpectrumBinCount());
    expect(bins.length).toBe(TRANSPORT_SPECTRUM_BIN_COUNT);
    expect(transport.readSpectrum(bins)).toBe(false);

    await transport.start();
    expect(env.analysers).toHaveLength(1);
    expect(env.analysers[0].fftSize).toBe(TRANSPORT_ANALYSER_FFT_SIZE);
    expect(env.analysers[0].connectedTo).toEqual([env.destination]);
    expect(env.sources[0].connectedTo).toEqual([env.analysers[0]]);

    // Playing: readSpectrum succeeds
    expect(transport.readSpectrum(bins)).toBe(true);
    expect(bins[0]).toBe(180);

    // Reaching cut disconnects finished source and stops sampling
    env.setTime(12.4);
    env.sources[0].onended?.();
    expect(env.sources[0].disconnectedCount).toBe(1);
    expect(transport.readSpectrum(bins)).toBe(false);

    // Reveal reuses the SAME analyser without adding another destination connection
    await transport.revealAndContinue();
    expect(env.analysers).toHaveLength(1);
    expect(env.analysers[0].connectedTo).toEqual([env.destination]);
    expect(env.sources[1].connectedTo).toEqual([env.analysers[0]]);
    expect(transport.readSpectrum(bins)).toBe(true);

    // Dispose disconnects both active source and analyser
    transport.dispose();
    expect(env.analysers[0].disconnectedCount).toBe(1);
    expect(env.sources[1].disconnectedCount).toBe(1);
    expect(transport.readSpectrum(bins)).toBe(false);
  });

  it('falls back cleanly to direct destination output when analyser is unavailable or throws', async () => {
    for (const mode of ['missing', 'throws'] as const) {
      const env = createMockAudioEnv({ analyserMode: mode });
      const transport = new AudioTransport({ createAudioContext: () => env.ctx });
      transport.load(env.buffer, SAMPLE_CHALLENGES);

      await transport.start();
      expect(env.sources).toHaveLength(1);
      expect(env.sources[0].connectedTo).toEqual([env.destination]);
      expect(transport.readSpectrum(new Uint8Array(TRANSPORT_SPECTRUM_BIN_COUNT))).toBe(false);
    }
  });

  it('handles negative/positive adjusted cuts, cut at 0 ms, rapid start, and publishes revealed state during slow resume', async () => {
    const env = createMockAudioEnv();
    const transport = new AudioTransport({ createAudioContext: () => env.ctx });

    // Cut at 0 ms enters guessing immediately on start without creating an audio source
    const zeroCutChallenge: PlannedChallenge[] = [
      {
        id: 'cue-zero',
        lineIndex: 0,
        mode: 'whole-line',
        cutAtMs: 0,
        lineStartMs: 100,
        lineEndMs: 3000,
        hiddenWordRanges: [],
        answerText: 'Opening line',
        clueLineIndex: null,
      },
    ];
    transport.load(env.buffer, zeroCutChallenge);
    await transport.start();
    expect(transport.getSnapshot().phase).toBe('guessing');
    expect(transport.getSnapshot().currentTimeMs).toBe(0);
    expect(env.sources).toHaveLength(0);

    // Early (-100 ms -> 15400) and late (+100 ms -> 25100) adjusted cuts
    const adjustedChallenges: PlannedChallenge[] = [
      {
        id: 'cue-early',
        lineIndex: 1,
        mode: 'whole-line',
        cutAtMs: 15400,
        lineStartMs: 15500,
        lineEndMs: 25000,
        hiddenWordRanges: [],
        answerText: 'We hum the melody again and again',
        clueLineIndex: 0,
      },
      {
        id: 'cue-late',
        lineIndex: 2,
        mode: 'whole-line',
        cutAtMs: 25100,
        lineStartMs: 25000,
        lineEndMs: 30000,
        hiddenWordRanges: [],
        answerText: 'Waiting for the chorus in the quiet room',
        clueLineIndex: 1,
      },
    ];

    // Rapid double start while context resume is pending starts only one source
    env.setState('suspended');
    const releaseStartResume = env.deferResume();
    transport.load(env.buffer, adjustedChallenges);
    const startA = transport.start();
    const startB = transport.start();
    releaseStartResume();
    await Promise.all([startA, startB]);

    expect(env.sources).toHaveLength(1);
    expect(env.sources[0].startedAt?.offset).toBeCloseTo(0, 5);
    expect(env.sources[0].startedAt?.duration).toBeCloseTo(15.4, 5);

    // Reach early cut at 15400 ms
    env.setTime(15.4);
    env.sources[0].onended?.();
    expect(transport.getSnapshot().phase).toBe('guessing');
    expect(transport.getSnapshot().currentTimeMs).toBe(15400);

    // Slow resume after reveal: revealed state must be published immediately before resume resolves
    env.setState('suspended');
    const releaseRevealResume = env.deferResume();
    const revealPromise = transport.revealAndContinue();

    const duringSlowResume = transport.getSnapshot();
    expect(duringSlowResume.revealedChallengeIds.has('cue-early')).toBe(true);
    expect(duringSlowResume.lastRevealedChallenge?.id).toBe('cue-early');
    expect(duringSlowResume.currentTimeMs).toBe(15400);

    releaseRevealResume();
    await revealPromise;

    expect(env.sources).toHaveLength(2);
    expect(env.sources[1].startedAt?.offset).toBeCloseTo(15.4, 5);
    expect(env.sources[1].startedAt?.duration).toBeCloseTo(9.7, 5); // 25.1 - 15.4
  });

  it('holds indefinitely at each cut even as audio clock advances past later cues, including two close stops on the same line and the outro', async () => {
    const env = createMockAudioEnv();
    const transport = new AudioTransport({ createAudioContext: () => env.ctx });

    // Two close stops on line 1 (11.4s and 12.8s) + a later chorus occurrence (21.5s)
    const multiLineChallenges: PlannedChallenge[] = [
      {
        id: 'cue-1-line-1-at-11400',
        lineIndex: 1,
        mode: 'word-span',
        cutAtMs: 11400,
        lineStartMs: 11000,
        lineEndMs: 13800,
        hiddenWordRanges: [{ from: 3, to: 8 }],
        answerText: 'umaga',
        clueLineIndex: 0,
      },
      {
        id: 'cue-2-line-1-at-12800',
        lineIndex: 1,
        mode: 'word-span',
        cutAtMs: 12800,
        lineStartMs: 11000,
        lineEndMs: 13800,
        hiddenWordRanges: [
          { from: 15, to: 17 },
          { from: 18, to: 23 },
        ],
        answerText: 'ay aawit',
        clueLineIndex: 0,
      },
      {
        id: 'cue-3-line-2-at-21500',
        lineIndex: 2,
        mode: 'whole-line',
        cutAtMs: 21500,
        lineStartMs: 21500,
        lineEndMs: 24900,
        hiddenWordRanges: [],
        answerText: 'Repeated chorus',
        clueLineIndex: 1,
      },
    ];

    transport.load(env.buffer, multiLineChallenges);
    await transport.start();
    expect(env.sources).toHaveLength(1);
    expect(env.sources[0].startedAt?.offset).toBeCloseTo(0, 5);
    expect(env.sources[0].startedAt?.duration).toBeCloseTo(11.4, 5);

    // Reach stop 1 (11.4s)
    env.setTime(11.4);
    env.sources[0].onended?.();
    expect(transport.getSnapshot().phase).toBe('guessing');
    expect(transport.getSnapshot().currentTimeMs).toBe(11400);

    // Advance controllable audio clock well beyond stop 2 and stop 3 (e.g. +120s)
    env.setTime(131.4);
    expect(transport.getSnapshot().phase).toBe('guessing');
    expect(transport.getSnapshot().currentTimeMs).toBe(11400);
    expect(env.sources).toHaveLength(1);
    expect(transport.getSnapshot().consumedChallengeIds.size).toBe(0);
    expect(transport.getSnapshot().activeChallenge?.id).toBe('cue-1-line-1-at-11400');

    // Reveal 1 -> schedules exactly one segment from 11.4s to 12.8s (1.4s)
    await transport.revealAndContinue();
    expect(env.sources).toHaveLength(2);
    expect(env.sources[1].startedAt?.offset).toBeCloseTo(11.4, 5);
    expect(env.sources[1].startedAt?.duration).toBeCloseTo(1.4, 5);
    expect(transport.getSnapshot().revealedChallengeIds.has('cue-1-line-1-at-11400')).toBe(true);
    expect(transport.getSnapshot().revealedChallengeIds.has('cue-2-line-1-at-12800')).toBe(false);

    // Reach stop 2 (12.8s)
    env.setTime(132.8);
    env.sources[1].onended?.();
    expect(transport.getSnapshot().phase).toBe('guessing');
    expect(transport.getSnapshot().currentTimeMs).toBe(12800);
    expect(transport.getSnapshot().activeChallenge?.id).toBe('cue-2-line-1-at-12800');

    // Wait indefinitely again (advance clock to 250s)
    env.setTime(250);
    expect(transport.getSnapshot().phase).toBe('guessing');
    expect(transport.getSnapshot().currentTimeMs).toBe(12800);
    expect(env.sources).toHaveLength(2);
    expect(transport.getSnapshot().consumedChallengeIds.has('cue-3-line-2-at-21500')).toBe(false);

    // Reveal 2 -> schedules [12.8, 21.5) (8.7s)
    await transport.revealAndContinue();
    expect(env.sources).toHaveLength(3);
    expect(env.sources[2].startedAt?.offset).toBeCloseTo(12.8, 5);
    expect(env.sources[2].startedAt?.duration).toBeCloseTo(8.7, 5);

    // Reach stop 3 (21.5s) -> reveal -> plays to outro (30.0s -> 8.5s)
    env.setTime(258.7);
    env.sources[2].onended?.();
    expect(transport.getSnapshot().phase).toBe('guessing');
    expect(transport.getSnapshot().currentTimeMs).toBe(21500);

    await transport.revealAndContinue();
    expect(env.sources).toHaveLength(4);
    expect(env.sources[3].startedAt?.offset).toBeCloseTo(21.5, 5);
    expect(env.sources[3].startedAt?.duration).toBeCloseTo(8.5, 5);

    env.setTime(267.2);
    env.sources[3].onended?.();
    expect(transport.getSnapshot().phase).toBe('finished');
  });

  it('keeps a multi-line passage as a single transport stop, holds while guessing past internal line boundaries, and plays through on one reveal', async () => {
    const env = createMockAudioEnv();
    const longBuffer = { duration: 38 } as unknown as AudioBuffer;
    const transport = new AudioTransport({ createAudioContext: () => env.ctx });

    // Multi-line passage: line 1 "ay" (12.8s) through line 2 "ako’y" (crosses 21.5s line boundary)
    // Plus independent final stop on line 3 "kanta" at 35.2s
    const passageAndTail: PlannedChallenge[] = [
      {
        id: 'cue-1-line-1-at-12800',
        lineIndex: 1,
        mode: 'word-span',
        cutAtMs: 12800,
        lineStartMs: 11000,
        lineEndMs: 13800,
        hiddenWordRanges: [
          { from: 15, to: 17 },
          { from: 18, to: 23 },
        ],
        lineMasks: [
          {
            lineIndex: 1,
            mode: 'word-span',
            hiddenWordRanges: [
              { from: 15, to: 17 },
              { from: 18, to: 23 },
            ],
          },
          {
            lineIndex: 2,
            mode: 'word-span',
            hiddenWordRanges: [
              { from: 0, to: 2 },
              { from: 3, to: 11 },
              { from: 13, to: 18 },
            ],
          },
        ],
        answerText: 'ay aawit\nSa pag-ibig, ako’y',
        clueLineIndex: 0,
      },
      {
        id: 'cue-2-line-3-at-35200',
        lineIndex: 3,
        mode: 'word-span',
        cutAtMs: 35200,
        lineStartMs: 32500,
        lineEndMs: 35800,
        hiddenWordRanges: [{ from: 30, to: 35 }],
        lineMasks: [
          {
            lineIndex: 3,
            mode: 'word-span',
            hiddenWordRanges: [{ from: 30, to: 35 }],
          },
        ],
        answerText: 'kanta',
        clueLineIndex: 2,
      },
    ];

    transport.load(longBuffer, passageAndTail);
    await transport.start();

    expect(env.sources).toHaveLength(1);
    expect(env.sources[0].startedAt?.offset).toBeCloseTo(0, 5);
    expect(env.sources[0].startedAt?.duration).toBeCloseTo(12.8, 5);

    // Reach passage cut at 12.8s
    env.setTime(12.8);
    env.sources[0].onended?.();
    expect(transport.getSnapshot().phase).toBe('guessing');
    expect(transport.getSnapshot().currentTimeMs).toBe(12800);
    expect(transport.getSnapshot().activeChallenge?.id).toBe('cue-1-line-1-at-12800');

    // Advance controllable clock past the entire passage (21.5s, 24.9s, and even 36s) while guessing
    env.setTime(45.0);
    expect(transport.getSnapshot().phase).toBe('guessing');
    expect(transport.getSnapshot().currentTimeMs).toBe(12800);
    expect(env.sources).toHaveLength(1);
    expect(transport.getSnapshot().consumedChallengeIds.size).toBe(0);
    expect(transport.getSnapshot().revealedChallengeIds.size).toBe(0);

    // Single reveal schedules continuous playback from 12.8s straight to 35.2s (22.4s),
    // crossing the 21.5s line boundary without any extra stop
    await transport.revealAndContinue();
    expect(env.sources).toHaveLength(2);
    expect(env.sources[1].startedAt?.offset).toBeCloseTo(12.8, 5);
    expect(env.sources[1].startedAt?.duration).toBeCloseTo(22.4, 5);
    expect(transport.getSnapshot().revealedChallengeIds.has('cue-1-line-1-at-12800')).toBe(true);
    expect(transport.getSnapshot().consumedChallengeIds.has('cue-2-line-3-at-35200')).toBe(false);

    // Reach final stop at 35.2s
    env.setTime(67.4);
    env.sources[1].onended?.();
    expect(transport.getSnapshot().phase).toBe('guessing');
    expect(transport.getSnapshot().currentTimeMs).toBe(35200);
    expect(transport.getSnapshot().activeChallenge?.id).toBe('cue-2-line-3-at-35200');

    // Reveal final stop -> plays to 38.0s outro (2.8s)
    await transport.revealAndContinue();
    expect(env.sources).toHaveLength(3);
    expect(env.sources[2].startedAt?.offset).toBeCloseTo(35.2, 5);
    expect(env.sources[2].startedAt?.duration).toBeCloseTo(2.8, 5);

    env.setTime(70.2);
    env.sources[2].onended?.();
    expect(transport.getSnapshot().phase).toBe('finished');
  });
});
