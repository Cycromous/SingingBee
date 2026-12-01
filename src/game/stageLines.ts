import { TransportPhase } from '../audio/transport';
import { LyricLine } from '../songs/types';
import { PlannedChallenge } from './planner';

export interface SelectStageLinesInput {
  lines: ReadonlyArray<LyricLine>;
  currentTimeMs: number;
  phase: TransportPhase;
  activeChallenge: PlannedChallenge | null;
  lastRevealedChallenge: PlannedChallenge | null;
}

export interface StageLineSelection {
  readonly current: number | null;
  readonly previous: number | null;
}

/**
 * Pure visible-line selector for the live stage.
 *
 * Rules:
 * 1. Guessing always takes priority and pins the active challenge line + its clue.
 * 2. After an early reveal (cutAtMs < lineStartMs), keep that occurrence current from
 *    cutAtMs until lineStartMs (including during manual pause or audio retry), then
 *    hand off seamlessly to ordinary line timing through lineEndMs.
 * 3. Outside guessing/early-reveal override, scan normalized lines by currentTimeMs.
 *    Never expose an upcoming line before its startMs.
 */
export function selectStageLines(input: SelectStageLinesInput): StageLineSelection {
  const { lines, currentTimeMs, phase, activeChallenge, lastRevealedChallenge } = input;

  if (phase === 'guessing' && activeChallenge !== null) {
    return {
      current: activeChallenge.lineIndex,
      previous: activeChallenge.clueLineIndex,
    };
  }

  if (
    lastRevealedChallenge !== null &&
    lastRevealedChallenge.cutAtMs < lastRevealedChallenge.lineStartMs &&
    currentTimeMs >= lastRevealedChallenge.cutAtMs &&
    currentTimeMs < lastRevealedChallenge.lineStartMs
  ) {
    return {
      current: lastRevealedChallenge.lineIndex,
      previous: lastRevealedChallenge.clueLineIndex,
    };
  }

  let activeIdx: number | null = null;
  let lastStartedIdx: number | null = null;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (currentTimeMs >= line.startMs && currentTimeMs < line.endMs) {
      activeIdx = i;
      break;
    }
    if (currentTimeMs >= line.startMs) {
      lastStartedIdx = i;
    }
  }

  if (activeIdx !== null) {
    return {
      current: activeIdx,
      previous: activeIdx > 0 ? activeIdx - 1 : null,
    };
  }

  return {
    current: null,
    previous: lastStartedIdx,
  };
}
