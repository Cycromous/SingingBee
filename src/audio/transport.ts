import { PlannedChallenge } from '../game/planner';

export const TRANSPORT_ANALYSER_FFT_SIZE = 256;
export const TRANSPORT_SPECTRUM_BIN_COUNT = TRANSPORT_ANALYSER_FFT_SIZE / 2;

export type TransportPhase = 'ready' | 'playing' | 'paused' | 'guessing' | 'finished';

export interface TransportSnapshot {
  phase: TransportPhase;
  currentTimeMs: number;
  durationMs: number;
  activeChallenge: PlannedChallenge | null;
  lastRevealedChallenge: PlannedChallenge | null;
  activeChallengeNumber: number;
  totalChallenges: number;
  consumedChallengeIds: ReadonlySet<string>;
  revealedChallengeIds: ReadonlySet<string>;
  /** Set when AudioContext fails to resume (e.g., suspended/lost output) so UI can offer Retry */
  audioResumeError: string | null;
}

export type TransportListener = (snapshot: TransportSnapshot) => void;

/**
 * Pure Web Audio segment scheduler usable with both AudioContext and OfflineAudioContext.
 * Schedules ONLY the interval [startSec, endSec) directly on the Web Audio clock so
 * delayed UI callbacks can never allow audio past endSec to play.
 */
export function scheduleAudioSegment(
  context: BaseAudioContext,
  buffer: AudioBuffer,
  startSec: number,
  endSec: number,
  whenSec = context.currentTime,
  outputNode: AudioNode = context.destination,
): AudioBufferSourceNode {
  const clampedStart = Math.max(0, Math.min(startSec, buffer.duration));
  const clampedEnd = Math.max(clampedStart, Math.min(endSec, buffer.duration));
  const durationSec = Math.max(0, clampedEnd - clampedStart);

  const source = context.createBufferSource();
  source.buffer = buffer;
  source.connect(outputNode);

  if (durationSec > 0) {
    source.start(whenSec, clampedStart, durationSec);
  } else {
    source.start(whenSec, clampedStart, 0);
  }
  return source;
}

export interface AudioTransportOptions {
  createAudioContext?: () => AudioContext;
}

/**
 * Web Audio transport that plays scheduled segments between challenge cuts.
 *
 * Invariants:
 * 1. Every scheduled segment stops at the exact challenge cutAtMs on the audio clock.
 * 2. Every state transition increments `segmentGen`, invalidating all prior `onended`
 *    callbacks so race conditions (pause before cut, double-click reveal, exit/switch)
 *    can never advance a new segment or session.
 * 3. If AudioContext.resume() fails after Reveal & continue, the answer stays revealed
 *    and the host can retry resuming without consuming the next challenge.
 */
export class AudioTransport {
  private ctx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private analyserCtx: AudioContext | null = null;
  private buffer: AudioBuffer | null = null;
  private challenges: ReadonlyArray<PlannedChallenge> = [];

  private phase: TransportPhase = 'ready';
  private offsetMs = 0;
  private durationMs = 0;
  private segmentStartAudioTimeSec = 0;
  private segmentStartOffsetMs = 0;
  private segmentEndMs = 0;
  private segmentTargetChallenge: PlannedChallenge | null = null;
  private activeSource: AudioBufferSourceNode | null = null;

  private activeChallenge: PlannedChallenge | null = null;
  private lastRevealedChallenge: PlannedChallenge | null = null;
  private consumedChallengeIds = new Set<string>();
  private revealedChallengeIds = new Set<string>();
  private audioResumeError: string | null = null;

  /** Monotonic token invalidating stale async callbacks and onended handlers */
  private segmentGen = 0;
  private listeners = new Set<TransportListener>();
  private readonly createAudioContextFn: () => AudioContext;

  constructor(options: AudioTransportOptions = {}) {
    this.createAudioContextFn =
      options.createAudioContext ??
      (() => {
        const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        return new AudioCtx();
      });
  }

  subscribe(listener: TransportListener): () => void {
    this.listeners.add(listener);
    listener(this.getSnapshot());
    return () => {
      this.listeners.delete(listener);
    };
  }

  getSnapshot(): TransportSnapshot {
    const currentTimeMs = this.getCurrentTimeMs();
    const activeIndex = this.activeChallenge
      ? this.challenges.findIndex((c) => c.id === this.activeChallenge?.id)
      : -1;

    return {
      phase: this.phase,
      currentTimeMs,
      durationMs: this.durationMs,
      activeChallenge: this.activeChallenge,
      lastRevealedChallenge: this.lastRevealedChallenge,
      activeChallengeNumber: activeIndex >= 0 ? activeIndex + 1 : this.consumedChallengeIds.size,
      totalChallenges: this.challenges.length,
      consumedChallengeIds: new Set(this.consumedChallengeIds),
      revealedChallengeIds: new Set(this.revealedChallengeIds),
      audioResumeError: this.audioResumeError,
    };
  }

  getCurrentTimeMs(): number {
    if (this.phase === 'playing' && this.ctx && this.activeSource) {
      const elapsedMs = Math.max(0, (this.ctx.currentTime - this.segmentStartAudioTimeSec) * 1000);
      return Math.min(this.segmentEndMs, this.segmentStartOffsetMs + elapsedMs);
    }
    return this.offsetMs;
  }

  getSpectrumBinCount(): number {
    return this.analyser?.frequencyBinCount ?? TRANSPORT_SPECTRUM_BIN_COUNT;
  }

  /**
   * Reads live frequency magnitudes into a caller-owned buffer while playing.
   * Returns false whenever audio is not actively playing or analysis is unavailable.
   */
  readSpectrum(target: Uint8Array<ArrayBuffer>): boolean {
    if (
      this.phase !== 'playing' ||
      !this.activeSource ||
      !this.analyser ||
      !this.ctx ||
      this.ctx.state !== 'running'
    ) {
      return false;
    }
    if (target.length < this.analyser.frequencyBinCount) {
      return false;
    }
    try {
      this.analyser.getByteFrequencyData(target);
      return true;
    } catch {
      return false;
    }
  }

  load(buffer: AudioBuffer, challenges: ReadonlyArray<PlannedChallenge>, existingContext?: AudioContext): void {
    this.invalidateAndStopSource();
    if (existingContext && !this.ctx) {
      this.ctx = existingContext;
    }
    this.buffer = buffer;
    this.challenges = [...challenges].sort((a, b) => a.cutAtMs - b.cutAtMs);
    this.durationMs = Math.round(buffer.duration * 1000);
    this.offsetMs = 0;
    this.segmentStartOffsetMs = 0;
    this.segmentEndMs = this.durationMs;
    this.segmentTargetChallenge = null;
    this.activeChallenge = null;
    this.lastRevealedChallenge = null;
    this.consumedChallengeIds.clear();
    this.revealedChallengeIds.clear();
    this.audioResumeError = null;
    this.phase = 'ready';
    this.emit();
  }

  async start(): Promise<void> {
    if (this.phase !== 'ready' || !this.buffer) return;
    this.offsetMs = 0;
    this.phase = 'playing';
    await this.playNextSegmentFromOffset(0);
  }

  pause(): void {
    if (this.phase !== 'playing') return;

    const capturedMs = this.getCurrentTimeMs();
    const targetChallenge = this.segmentTargetChallenge;
    this.invalidateAndStopSource();

    // If the scheduled boundary was already reached, enter guessing rather than paused
    if (targetChallenge && capturedMs >= targetChallenge.cutAtMs - 1) {
      this.enterGuessing(targetChallenge);
      return;
    }

    this.offsetMs = Math.max(0, Math.min(capturedMs, this.durationMs));
    this.phase = 'paused';
    this.emit();
  }

  async resume(): Promise<void> {
    if (this.phase !== 'paused' || !this.buffer) return;
    this.phase = 'playing';
    await this.playNextSegmentFromOffset(this.offsetMs);
  }

  async revealAndContinue(): Promise<void> {
    if (this.phase !== 'guessing' || !this.activeChallenge || !this.buffer) {
      return;
    }

    const challenge = this.activeChallenge;
    // Guard against duplicate triggers
    if (this.consumedChallengeIds.has(challenge.id)) {
      return;
    }

    // Immediately reveal the exact lyric, mark cue consumed, and publish so UI updates even if resume is slow
    this.revealedChallengeIds.add(challenge.id);
    this.consumedChallengeIds.add(challenge.id);
    this.lastRevealedChallenge = challenge;
    this.activeChallenge = null;
    this.offsetMs = challenge.cutAtMs;
    this.audioResumeError = null;
    this.phase = 'playing';
    this.emit();

    await this.playNextSegmentFromOffset(challenge.cutAtMs);
  }

  /**
   * Retries starting audio after a suspended/lost AudioContext error without
   * altering already-revealed state or consuming the next challenge.
   */
  async retryAudioResume(): Promise<void> {
    if (!this.buffer || !this.audioResumeError) return;
    await this.playNextSegmentFromOffset(this.offsetMs);
  }

  stopAndReset(): void {
    this.invalidateAndStopSource();
    this.offsetMs = 0;
    this.segmentStartOffsetMs = 0;
    this.segmentEndMs = this.durationMs;
    this.segmentTargetChallenge = null;
    this.activeChallenge = null;
    this.lastRevealedChallenge = null;
    this.consumedChallengeIds.clear();
    this.revealedChallengeIds.clear();
    this.audioResumeError = null;
    this.phase = 'ready';
    this.emit();
  }

  dispose(): void {
    this.invalidateAndStopSource();
    this.disconnectAnalyser();
    this.buffer = null;
    this.challenges = [];
    this.activeChallenge = null;
    this.lastRevealedChallenge = null;
    this.consumedChallengeIds.clear();
    this.revealedChallengeIds.clear();
    this.audioResumeError = null;
    this.phase = 'ready';
    if (this.ctx) {
      const ctxToClose = this.ctx;
      this.ctx = null;
      if (ctxToClose.state !== 'closed') {
        void ctxToClose.close().catch(() => {});
      }
    }
    this.listeners.clear();
  }

  private findNextPendingChallenge(fromMs: number): PlannedChallenge | null {
    for (const c of this.challenges) {
      if (this.consumedChallengeIds.has(c.id)) continue;
      if (c.cutAtMs >= fromMs - 1) {
        return c;
      }
    }
    return null;
  }

  private async ensureAudioContextRunning(): Promise<AudioContext> {
    if (!this.ctx || this.ctx.state === 'closed') {
      this.disconnectAnalyser();
      this.ctx = this.createAudioContextFn();
    }
    if (this.ctx.state === 'suspended') {
      await this.ctx.resume();
    }
    if (this.ctx.state !== 'running') {
      throw new Error(`Audio context is ${this.ctx.state}. Click Resume audio to continue.`);
    }
    return this.ctx;
  }

  private ensureOutputNode(ctx: AudioContext): AudioNode {
    if (this.analyser && this.analyserCtx === ctx) {
      return this.analyser;
    }
    this.disconnectAnalyser();

    if (typeof ctx.createAnalyser !== 'function') {
      return ctx.destination;
    }

    let created: AnalyserNode | null = null;
    try {
      created = ctx.createAnalyser();
      created.fftSize = TRANSPORT_ANALYSER_FFT_SIZE;
      created.smoothingTimeConstant = 0.72;
      created.connect(ctx.destination);
      this.analyser = created;
      this.analyserCtx = ctx;
      return created;
    } catch {
      if (created) {
        try {
          created.disconnect();
        } catch {
          // Ignore cleanup errors
        }
      }
      this.analyser = null;
      this.analyserCtx = null;
      return ctx.destination;
    }
  }

  private disconnectAnalyser(): void {
    if (this.analyser) {
      try {
        this.analyser.disconnect();
      } catch {
        // Ignore
      }
    }
    this.analyser = null;
    this.analyserCtx = null;
  }

  private async playNextSegmentFromOffset(startMs: number): Promise<void> {
    if (!this.buffer) return;

    const myGen = ++this.segmentGen;
    this.stopActiveSourceOnly();

    const clampedStartMs = Math.max(0, Math.min(startMs, this.durationMs));
    this.offsetMs = clampedStartMs;

    const nextChallenge = this.findNextPendingChallenge(clampedStartMs);

    // If we are already at the boundary of an unconsumed challenge, enter guessing immediately
    if (nextChallenge && nextChallenge.cutAtMs <= clampedStartMs) {
      this.enterGuessing(nextChallenge);
      return;
    }

    // If we are already at or past the end of the buffer, finish immediately
    if (clampedStartMs >= this.durationMs) {
      this.phase = 'finished';
      this.emit();
      return;
    }

    let ctx: AudioContext;
    try {
      ctx = await this.ensureAudioContextRunning();
    } catch (err) {
      if (myGen !== this.segmentGen) return;
      this.audioResumeError =
        err instanceof Error ? err.message : 'Unable to start audio playback. Click Retry audio.';
      this.phase = 'paused';
      this.emit();
      return;
    }

    // Check if another transition invalidated this async start
    if (myGen !== this.segmentGen || !this.buffer) return;

    const endMs = nextChallenge ? Math.min(nextChallenge.cutAtMs, this.durationMs) : this.durationMs;
    const startSec = clampedStartMs / 1000;
    const endSec = endMs / 1000;

    const outputNode = this.ensureOutputNode(ctx);
    const whenSec = ctx.currentTime;
    const source = scheduleAudioSegment(ctx, this.buffer, startSec, endSec, whenSec, outputNode);

    this.activeSource = source;
    this.segmentStartAudioTimeSec = whenSec;
    this.segmentStartOffsetMs = clampedStartMs;
    this.segmentEndMs = endMs;
    this.segmentTargetChallenge = nextChallenge;
    this.audioResumeError = null;
    this.phase = 'playing';

    source.onended = () => {
      // Ignore any stale callback from a superseded segment/session
      if (myGen !== this.segmentGen) return;
      this.activeSource = null;
      try {
        source.disconnect();
      } catch {
        // Ignore
      }

      if (nextChallenge) {
        this.enterGuessing(nextChallenge);
      } else {
        this.offsetMs = this.durationMs;
        this.phase = 'finished';
        this.emit();
      }
    };

    this.emit();
  }

  private enterGuessing(challenge: PlannedChallenge): void {
    this.offsetMs = challenge.cutAtMs;
    this.activeChallenge = challenge;
    this.segmentTargetChallenge = null;
    this.phase = 'guessing';
    this.emit();
  }

  private stopActiveSourceOnly(): void {
    if (this.activeSource) {
      const src = this.activeSource;
      this.activeSource = null;
      src.onended = null;
      try {
        src.stop();
      } catch {
        // Ignore if already stopped
      }
      try {
        src.disconnect();
      } catch {
        // Ignore
      }
    }
  }

  private invalidateAndStopSource(): void {
    this.segmentGen += 1;
    this.stopActiveSourceOnly();
  }

  private emit(): void {
    const snap = this.getSnapshot();
    for (const listener of this.listeners) {
      listener(snap);
    }
  }
}
