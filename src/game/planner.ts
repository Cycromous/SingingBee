import { LyricLine, WordTiming } from '../songs/types';
import { isInstrumentalOrEmpty } from '../songs/wordTokens';

export type ChallengeMode = 'word-span' | 'whole-line';

export interface PlannedChallenge {
  readonly id: string;
  readonly lineIndex: number;
  readonly mode: ChallengeMode;
  /** Exact audio cut timestamp in integer milliseconds */
  readonly cutAtMs: number;
  readonly lineStartMs: number;
  readonly lineEndMs: number;
  /**
   * For word-span mode: exact UTF-16 ranges of the hidden words in line.text.
   * For whole-line mode: empty array (the entire line is masked).
   */
  readonly hiddenWordRanges: ReadonlyArray<{ readonly from: number; readonly to: number }>;
  /** Exact hidden text (never rendered before reveal; stored for verification/reveal) */
  readonly answerText: string;
  /** Preceding line index for whole-line clue context, if any */
  readonly clueLineIndex: number | null;
}

export interface PlanOptions {
  /** Requested number of challenges (default 3) */
  requestedCount?: number;
  /** Deterministic PRNG seed */
  seed: number;
  /** Minimum start time in ms for eligible cues (default 5000) */
  minStartMs?: number;
  /** Minimum spacing in ms between consecutive cuts (default 8000) */
  minSpacingMs?: number;
  /** Minimum words in a hidden word-span (default 1) */
  minSpanWords?: number;
  /** Maximum words in a hidden word-span (default 3) */
  maxSpanWords?: number;
}

export interface ChallengePlan {
  readonly seed: number;
  readonly requestedCount: number;
  readonly eligibleLineCount: number;
  readonly challenges: ReadonlyArray<PlannedChallenge>;
}

/**
 * Deterministic mulberry32 PRNG.
 */
export function createSeededRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function generateFreshSeed(): number {
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const buf = new Uint32Array(1);
    crypto.getRandomValues(buf);
    return buf[0] || 1;
  }
  return ((Date.now() ^ Math.floor(Math.random() * 0xffffffff)) >>> 0) || 1;
}

interface Candidate {
  lineIndex: number;
  mode: ChallengeMode;
  cutAtMs: number;
  lineStartMs: number;
  lineEndMs: number;
  hiddenWordRanges: Array<{ from: number; to: number }>;
  answerText: string;
  clueLineIndex: number | null;
}

function findPrecedingNonEmptyLineIndex(lines: ReadonlyArray<LyricLine>, lineIndex: number): number | null {
  for (let i = lineIndex - 1; i >= 0; i -= 1) {
    if (!isInstrumentalOrEmpty(lines[i].text)) {
      return i;
    }
  }
  return null;
}

function buildCandidateForLine(
  lines: ReadonlyArray<LyricLine>,
  lineIndex: number,
  rng: () => number,
  minStartMs: number,
  minSpanWords: number,
  maxSpanWords: number,
): Candidate | null {
  const line = lines[lineIndex];
  if (isInstrumentalOrEmpty(line.text)) {
    return null;
  }

  const words: WordTiming[] | undefined = line.words;
  const hasCompleteWords = Array.isArray(words) && words.length > 0;

  if (hasCompleteWords && words.length >= 2) {
    // Word-timed phrase: pick a contiguous span of 1..3 words leaving at least 1 visible word.
    const maxAllowedSpan = Math.min(maxSpanWords, words.length - 1);
    const minAllowedSpan = Math.min(minSpanWords, maxAllowedSpan);

    // Collect valid (startWordIdx, spanLen) pairs where cutAtMs >= minStartMs
    // Prefer spans that have at least one visible lead-in word if possible, while allowing any
    // span that leaves >= 1 visible word (lead-in or trailing) so all multi-word lines qualify.
    const leadInChoices: Array<{ startIdx: number; len: number }> = [];
    const fallbackChoices: Array<{ startIdx: number; len: number }> = [];

    for (let startIdx = 0; startIdx < words.length; startIdx += 1) {
      if (words[startIdx].startMs < minStartMs) continue;
      for (let len = minAllowedSpan; len <= maxAllowedSpan; len += 1) {
        if (startIdx + len > words.length) continue;
        // Must leave at least one visible word in the line
        if (words.length - len < 1) continue;
        if (startIdx >= 1) {
          leadInChoices.push({ startIdx, len });
        } else {
          fallbackChoices.push({ startIdx, len });
        }
      }
    }

    const pool = leadInChoices.length > 0 ? leadInChoices : fallbackChoices;
    if (pool.length === 0) {
      return null;
    }

    const pick = pool[Math.floor(rng() * pool.length)];
    const selectedWords = words.slice(pick.startIdx, pick.startIdx + pick.len);
    const hiddenWordRanges = selectedWords.map((w) => ({ from: w.from, to: w.to }));
    const firstWord = selectedWords[0];
    const lastWord = selectedWords[selectedWords.length - 1];
    const answerText = line.text.slice(firstWord.from, lastWord.to);

    return {
      lineIndex,
      mode: 'word-span',
      cutAtMs: firstWord.startMs,
      lineStartMs: line.startMs,
      lineEndMs: line.endMs,
      hiddenWordRanges,
      answerText,
      clueLineIndex: findPrecedingNonEmptyLineIndex(lines, lineIndex),
    };
  }

  // Whole-line mode (either line-timed without word timings, or single-word line)
  if (line.startMs < minStartMs) {
    return null;
  }

  return {
    lineIndex,
    mode: 'whole-line',
    cutAtMs: line.startMs,
    lineStartMs: line.startMs,
    lineEndMs: line.endMs,
    hiddenWordRanges: [],
    answerText: line.text,
    clueLineIndex: findPrecedingNonEmptyLineIndex(lines, lineIndex),
  };
}

/**
 * Find the maximum feasible count of candidates (capped at maxCount) with >= minSpacingMs
 * between consecutive cuts, and choose uniformly at random (seeded) among feasible sets
 * of that maximum size using DP + seeded backtracking.
 *
 * Unlike a greedy middle choice, this guarantees finding the largest feasible set
 * (e.g., picking two compatible outer cues when a middle cue conflicts with both).
 */
function selectFeasibleCandidates(
  sortedCandidates: ReadonlyArray<Candidate>,
  maxCount: number,
  minSpacingMs: number,
  rng: () => number,
): Candidate[] {
  const n = sortedCandidates.length;
  if (n === 0 || maxCount <= 0) return [];

  // For each index i, compute nextCompatible[i] = smallest j > i with cutAtMs[j] - cutAtMs[i] >= minSpacingMs
  const nextCompat: number[] = new Array(n).fill(n);
  for (let i = 0; i < n; i += 1) {
    let j = i + 1;
    while (j < n && sortedCandidates[j].cutAtMs - sortedCandidates[i].cutAtMs < minSpacingMs) {
      j += 1;
    }
    nextCompat[i] = j;
  }

  // DP: maxPick[i] = max number of compatible candidates selectable from suffix [i..n-1]
  const maxPick: number[] = new Array(n + 1).fill(0);
  for (let i = n - 1; i >= 0; i -= 1) {
    const take = 1 + maxPick[nextCompat[i]];
    const skip = maxPick[i + 1];
    maxPick[i] = Math.max(take, skip);
  }

  const targetCount = Math.min(maxCount, maxPick[0]);
  if (targetCount === 0) return [];

  // ways[i][k] = number of distinct feasible subsets of size k from suffix [i..n-1]
  // Use capped float / BigInt-like saturation to avoid overflow on huge songs while preserving uniformity.
  const ways: number[][] = Array.from({ length: n + 1 }, () => new Array(targetCount + 1).fill(0));
  for (let i = 0; i <= n; i += 1) {
    ways[i][0] = 1;
  }
  const CAP = 1e12;
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let k = 1; k <= targetCount; k += 1) {
      const takeWays = ways[nextCompat[i]][k - 1];
      const skipWays = ways[i + 1][k];
      ways[i][k] = Math.min(CAP, takeWays + skipWays);
    }
  }

  // Reconstruct a uniformly-random feasible subset of size targetCount
  const chosen: Candidate[] = [];
  let idx = 0;
  let remaining = targetCount;

  while (idx < n && remaining > 0) {
    const takeWays = ways[nextCompat[idx]][remaining - 1];
    const skipWays = ways[idx + 1][remaining];
    const total = takeWays + skipWays;
    if (total === 0) break;

    const r = rng() * total;
    if (r < takeWays) {
      chosen.push(sortedCandidates[idx]);
      idx = nextCompat[idx];
      remaining -= 1;
    } else {
      idx += 1;
    }
  }

  return chosen;
}

/**
 * Pure, deterministic challenge planner.
 * Returns an ordered, immutable list of challenges sorted by cutAtMs.
 */
export function planChallenges(
  lines: ReadonlyArray<LyricLine>,
  options: PlanOptions,
): ChallengePlan {
  const requestedCount = Math.max(1, Math.floor(options.requestedCount ?? 3));
  const minStartMs = options.minStartMs ?? 5000;
  const minSpacingMs = options.minSpacingMs ?? 8000;
  const minSpanWords = options.minSpanWords ?? 1;
  const maxSpanWords = options.maxSpanWords ?? 3;

  const rng = createSeededRng(options.seed);

  const candidates: Candidate[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const candidate = buildCandidateForLine(
      lines,
      i,
      rng,
      minStartMs,
      minSpanWords,
      maxSpanWords,
    );
    if (candidate !== null) {
      candidates.push(candidate);
    }
  }

  // Sort candidates by cutAtMs ascending (then lineIndex as deterministic tie-breaker)
  candidates.sort((a, b) => a.cutAtMs - b.cutAtMs || a.lineIndex - b.lineIndex);

  const selected = selectFeasibleCandidates(candidates, requestedCount, minSpacingMs, rng);

  // Ensure strictly sorted by cutAtMs and frozen
  selected.sort((a, b) => a.cutAtMs - b.cutAtMs || a.lineIndex - b.lineIndex);

  const challenges: PlannedChallenge[] = selected.map((c, idx) =>
    Object.freeze({
      id: `cue-${idx + 1}-line-${c.lineIndex}-at-${c.cutAtMs}`,
      lineIndex: c.lineIndex,
      mode: c.mode,
      cutAtMs: c.cutAtMs,
      lineStartMs: c.lineStartMs,
      lineEndMs: c.lineEndMs,
      hiddenWordRanges: Object.freeze(c.hiddenWordRanges.map((r) => Object.freeze({ ...r }))),
      answerText: c.answerText,
      clueLineIndex: c.clueLineIndex,
    }),
  );

  return Object.freeze({
    seed: options.seed,
    requestedCount,
    eligibleLineCount: candidates.length,
    challenges: Object.freeze(challenges),
  });
}
