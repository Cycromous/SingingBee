import { LyricLine, WordTiming } from '../songs/types';
import { isInstrumentalOrEmpty } from '../songs/wordTokens';

export type ChallengeMode = 'word-span' | 'whole-line';

export interface ChallengeLineMask {
  readonly lineIndex: number;
  readonly mode: ChallengeMode;
  /**
   * For word-span mode: exact UTF-16 ranges of the hidden words in line.text.
   * For whole-line mode: empty array (the entire line is masked).
   */
  readonly hiddenWordRanges: ReadonlyArray<{ readonly from: number; readonly to: number }>;
}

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
  /**
   * Ordered per-line masks owned by this challenge. Always present on compiled challenges;
   * optional on the type so existing single-line test fixtures remain compatible.
   */
  readonly lineMasks?: ReadonlyArray<ChallengeLineMask>;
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

export const MANUAL_OFFSET_OPTIONS = [-100, 0, 100] as const;
export type ManualOffsetMs = (typeof MANUAL_OFFSET_OPTIONS)[number];

const SUPPORTED_MANUAL_OFFSETS = new Set<number>(MANUAL_OFFSET_OPTIONS);

export interface ManualWholeLinePick {
  readonly kind?: 'whole-line';
  readonly lineIndex: number;
  readonly offsetMs?: number;
}

export interface ManualWordSpanPick {
  readonly kind: 'word-span';
  readonly lineIndex: number;
  readonly startWordIndex: number;
  readonly endWordIndex: number;
}

export type ManualEndpoint =
  | { readonly kind: 'word'; readonly lineIndex: number; readonly wordIndex: number }
  | { readonly kind: 'line'; readonly lineIndex: number };

export interface ManualRangePick {
  readonly kind: 'range';
  readonly start: ManualEndpoint;
  readonly end: ManualEndpoint;
  /** Calibration offset (-100, 0, or +100 ms) when the normalized start is a whole-line endpoint */
  readonly offsetMs?: number;
}

export type ManualBlankPick = ManualWholeLinePick | ManualWordSpanPick | ManualRangePick;

/**
 * Compares two manual endpoints in song reading order.
 * On the same line, a 'line' endpoint sorts before any 'word' endpoint so whole-line
 * coverage always takes precedence at the start of a line.
 */
export function compareManualEndpoints(a: ManualEndpoint, b: ManualEndpoint): number {
  if (a.lineIndex !== b.lineIndex) {
    return a.lineIndex - b.lineIndex;
  }
  if (a.kind === 'line' && b.kind === 'line') return 0;
  if (a.kind === 'line') return -1;
  if (b.kind === 'line') return 1;
  return a.wordIndex - b.wordIndex;
}

/**
 * Normalizes a pair of manual endpoints into song reading order [start, end].
 */
export function normalizeManualRange(
  a: ManualEndpoint,
  b: ManualEndpoint,
): { readonly start: ManualEndpoint; readonly end: ManualEndpoint } {
  if (compareManualEndpoints(a, b) <= 0) {
    return { start: a, end: b };
  }
  return { start: b, end: a };
}

export type ManualPlanIssueCode =
  | 'empty-selection'
  | 'invalid-duration'
  | 'invalid-line-index'
  | 'duplicate-line-index'
  | 'ineligible-line'
  | 'unsupported-offset'
  | 'missing-word-timing'
  | 'invalid-word-index'
  | 'overlapping-range'
  | 'out-of-bounds-cut'
  | 'timing-collision';

export interface ManualPlanIssue {
  readonly lineIndex: number | null;
  readonly code: ManualPlanIssueCode;
  readonly message: string;
}

export type ManualChallengePlanResult =
  | {
      readonly ok: true;
      readonly challenges: ReadonlyArray<PlannedChallenge>;
      readonly issues: readonly [];
    }
  | {
      readonly ok: false;
      readonly challenges: readonly [];
      readonly issues: ReadonlyArray<ManualPlanIssue>;
    };

export interface ChallengePlan {
  readonly seed: number;
  readonly requestedCount: number;
  readonly eligibleLineCount: number;
  readonly challenges: ReadonlyArray<PlannedChallenge>;
}

/**
 * Returns true if a normalized line can be manually picked (whole-line or word-span).
 * Any non-instrumental, non-empty sung line is eligible.
 */
export function isManualEligibleLine(line: LyricLine): boolean {
  return !isInstrumentalOrEmpty(line.text);
}

/**
 * Returns true if a sung line has complete word-level timings for word/phrase blanking.
 */
export function hasCompleteWordTiming(line: LyricLine): boolean {
  return !isInstrumentalOrEmpty(line.text) && Array.isArray(line.words) && line.words.length > 0;
}

export function getManualEligibleLineIndices(lines: ReadonlyArray<LyricLine>): number[] {
  const indices: number[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (isManualEligibleLine(lines[i])) {
      indices.push(i);
    }
  }
  return indices;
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
  lineMasks?: ChallengeLineMask[];
  answerText: string;
  clueLineIndex: number | null;
}

function findPrecedingSungClueLineIndex(
  lines: ReadonlyArray<LyricLine>,
  lineIndex: number,
  effectiveCutMs?: number,
): number | null {
  for (let i = lineIndex - 1; i >= 0; i -= 1) {
    const candidate = lines[i];
    if (isInstrumentalOrEmpty(candidate.text)) continue;
    if (effectiveCutMs !== undefined && candidate.startMs > effectiveCutMs) continue;
    return i;
  }
  return null;
}

function buildWholeLineCandidate(
  lines: ReadonlyArray<LyricLine>,
  lineIndex: number,
  cutAtMs: number,
): Candidate {
  const line = lines[lineIndex];
  return {
    lineIndex,
    mode: 'whole-line',
    cutAtMs,
    lineStartMs: line.startMs,
    lineEndMs: line.endMs,
    hiddenWordRanges: [],
    lineMasks: [{ lineIndex, mode: 'whole-line', hiddenWordRanges: [] }],
    answerText: line.text,
    clueLineIndex: findPrecedingSungClueLineIndex(lines, lineIndex, cutAtMs),
  };
}

function freezeChallenges(candidates: ReadonlyArray<Candidate>): ReadonlyArray<PlannedChallenge> {
  const frozen: PlannedChallenge[] = candidates.map((c, idx) => {
    const rawMasks: ReadonlyArray<ChallengeLineMask> =
      c.lineMasks && c.lineMasks.length > 0
        ? c.lineMasks
        : [
            {
              lineIndex: c.lineIndex,
              mode: c.mode,
              hiddenWordRanges: c.hiddenWordRanges,
            },
          ];
    const frozenMasks = Object.freeze(
      rawMasks.map((m) =>
        Object.freeze({
          lineIndex: m.lineIndex,
          mode: m.mode,
          hiddenWordRanges: Object.freeze(m.hiddenWordRanges.map((r) => Object.freeze({ ...r }))),
        }),
      ),
    );
    return Object.freeze({
      id: `cue-${idx + 1}-line-${c.lineIndex}-at-${c.cutAtMs}`,
      lineIndex: c.lineIndex,
      mode: c.mode,
      cutAtMs: c.cutAtMs,
      lineStartMs: c.lineStartMs,
      lineEndMs: c.lineEndMs,
      hiddenWordRanges: Object.freeze(c.hiddenWordRanges.map((r) => Object.freeze({ ...r }))),
      lineMasks: frozenMasks,
      answerText: c.answerText,
      clueLineIndex: c.clueLineIndex,
    });
  });
  return Object.freeze(frozen);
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
      clueLineIndex: findPrecedingSungClueLineIndex(lines, lineIndex, firstWord.startMs),
    };
  }

  // Whole-line mode (either line-timed without word timings, or single-word line)
  if (line.startMs < minStartMs) {
    return null;
  }

  return buildWholeLineCandidate(lines, lineIndex, line.startMs);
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

  const challenges = freezeChallenges(selected);

  return Object.freeze({
    seed: options.seed,
    requestedCount,
    eligibleLineCount: candidates.length,
    challenges,
  });
}

interface PlannedLineCoverage {
  readonly lineIndex: number;
  readonly mode: ChallengeMode;
  readonly startWordIndex: number; // -1 for whole-line
  readonly endWordIndex: number; // -1 for whole-line
}

interface ValidManualEntry {
  readonly lineIndex: number;
  readonly startWordIndex: number; // -1 for whole-line
  readonly cutAtMs: number;
  readonly masks: ReadonlyArray<PlannedLineCoverage>;
}

function buildRangeCandidate(
  lines: ReadonlyArray<LyricLine>,
  entry: ValidManualEntry,
): Candidate {
  const anchorMask = entry.masks[0];
  const anchorLine = lines[anchorMask.lineIndex];
  const lineMasks: ChallengeLineMask[] = [];
  const answerParts: string[] = [];

  for (const mask of entry.masks) {
    const line = lines[mask.lineIndex];
    if (mask.mode === 'whole-line') {
      lineMasks.push({
        lineIndex: mask.lineIndex,
        mode: 'whole-line',
        hiddenWordRanges: [],
      });
      answerParts.push(line.text);
    } else {
      const words = line.words!;
      const selectedWords = words.slice(mask.startWordIndex, mask.endWordIndex + 1);
      const hiddenWordRanges = selectedWords.map((w) => ({ from: w.from, to: w.to }));
      const firstWord = selectedWords[0];
      const lastWord = selectedWords[selectedWords.length - 1];
      lineMasks.push({
        lineIndex: mask.lineIndex,
        mode: 'word-span',
        hiddenWordRanges,
      });
      answerParts.push(line.text.slice(firstWord.from, lastWord.to));
    }
  }

  const anchorCompiled = lineMasks[0];
  return {
    lineIndex: anchorMask.lineIndex,
    mode: anchorCompiled.mode,
    cutAtMs: entry.cutAtMs,
    lineStartMs: anchorLine.startMs,
    lineEndMs: anchorLine.endMs,
    hiddenWordRanges: anchorCompiled.hiddenWordRanges.map((r) => ({ ...r })),
    lineMasks,
    answerText: answerParts.join('\n'),
    clueLineIndex: findPrecedingSungClueLineIndex(lines, anchorMask.lineIndex, entry.cutAtMs),
  };
}

function validateEndpoint(
  lines: ReadonlyArray<LyricLine>,
  endpoint: ManualEndpoint,
  issues: ManualPlanIssue[],
): boolean {
  if (
    !Number.isInteger(endpoint.lineIndex) ||
    endpoint.lineIndex < 0 ||
    endpoint.lineIndex >= lines.length
  ) {
    issues.push({
      lineIndex: Number.isInteger(endpoint.lineIndex) ? endpoint.lineIndex : null,
      code: 'invalid-line-index',
      message: `Line selection ${String(endpoint.lineIndex)} does not match a lyric occurrence in this song.`,
    });
    return false;
  }

  const line = lines[endpoint.lineIndex];
  if (isInstrumentalOrEmpty(line.text)) {
    issues.push({
      lineIndex: endpoint.lineIndex,
      code: 'ineligible-line',
      message: 'Instrumental or empty rows cannot be chosen as lyric blanks.',
    });
    return false;
  }

  if (endpoint.kind === 'word') {
    const words = line.words;
    if (!Array.isArray(words) || words.length === 0) {
      issues.push({
        lineIndex: endpoint.lineIndex,
        code: 'missing-word-timing',
        message: 'Word selection requires complete word-level timings on this line.',
      });
      return false;
    }
    if (
      !Number.isInteger(endpoint.wordIndex) ||
      endpoint.wordIndex < 0 ||
      endpoint.wordIndex >= words.length
    ) {
      issues.push({
        lineIndex: endpoint.lineIndex,
        code: 'invalid-word-index',
        message: `Word index ${String(endpoint.wordIndex)} is out of bounds for this line.`,
      });
      return false;
    }
  }

  return true;
}

/**
 * Pure, deterministic manual challenge compiler.
 * Consumes zero random values. Supports whole-line picks, single-line word-span picks,
 * and arbitrary range picks (single word, phrase, whole line, or multi-line passage).
 * Validates every pick against decoded duration, line eligibility, bounds, overlaps,
 * and strictly increasing effective cuts in occurrence and word order.
 */
export function planManualChallenges(
  lines: ReadonlyArray<LyricLine>,
  durationMs: number,
  picks: ReadonlyArray<ManualBlankPick>,
): ManualChallengePlanResult {
  const issues: ManualPlanIssue[] = [];

  if (!Number.isFinite(durationMs) || durationMs <= 0) {
    issues.push({
      lineIndex: null,
      code: 'invalid-duration',
      message: 'Track duration must be greater than zero.',
    });
  }

  if (picks.length === 0) {
    issues.push({
      lineIndex: null,
      code: 'empty-selection',
      message: 'Select at least one blank to start a manual round.',
    });
  }

  const wholeLineSeen = new Set<number>();
  const wordSpansByLine = new Map<number, Array<{ startWordIndex: number; endWordIndex: number }>>();
  const validEntries: ValidManualEntry[] = [];

  const checkAndCommitMasks = (
    masks: ReadonlyArray<PlannedLineCoverage>,
    isLegacyWholeLine: boolean,
  ): boolean => {
    let hasConflict = false;
    for (const mask of masks) {
      if (mask.mode === 'whole-line') {
        if (wholeLineSeen.has(mask.lineIndex)) {
          issues.push({
            lineIndex: mask.lineIndex,
            code: isLegacyWholeLine ? 'duplicate-line-index' : 'overlapping-range',
            message: isLegacyWholeLine
              ? 'This occurrence was selected more than once.'
              : 'This selection overlaps an existing blank on this line.',
          });
          hasConflict = true;
          continue;
        }
        if ((wordSpansByLine.get(mask.lineIndex)?.length ?? 0) > 0) {
          issues.push({
            lineIndex: mask.lineIndex,
            code: 'overlapping-range',
            message: 'Cannot combine a whole-line blank with word blanks on the same occurrence.',
          });
          hasConflict = true;
          continue;
        }
      } else {
        if (wholeLineSeen.has(mask.lineIndex)) {
          issues.push({
            lineIndex: mask.lineIndex,
            code: 'overlapping-range',
            message: 'Cannot combine a whole-line blank with word blanks on the same occurrence.',
          });
          hasConflict = true;
          continue;
        }
        const existingSpans = wordSpansByLine.get(mask.lineIndex) ?? [];
        const overlaps = existingSpans.some(
          (existing) =>
            mask.startWordIndex <= existing.endWordIndex &&
            existing.startWordIndex <= mask.endWordIndex,
        );
        if (overlaps) {
          issues.push({
            lineIndex: mask.lineIndex,
            code: 'overlapping-range',
            message: 'Word blanks on the same line must not overlap.',
          });
          hasConflict = true;
        }
      }
    }

    if (hasConflict) {
      return false;
    }

    for (const mask of masks) {
      if (mask.mode === 'whole-line') {
        wholeLineSeen.add(mask.lineIndex);
      } else {
        const existingSpans = wordSpansByLine.get(mask.lineIndex) ?? [];
        existingSpans.push({
          startWordIndex: mask.startWordIndex,
          endWordIndex: mask.endWordIndex,
        });
        wordSpansByLine.set(mask.lineIndex, existingSpans);
      }
    }
    return true;
  };

  for (const pick of picks) {
    if (pick.kind === 'range') {
      const startOk = validateEndpoint(lines, pick.start, issues);
      const endOk = validateEndpoint(lines, pick.end, issues);
      if (!startOk || !endOk) {
        continue;
      }

      const { start, end } = normalizeManualRange(pick.start, pick.end);
      const masks: PlannedLineCoverage[] = [];

      for (let li = start.lineIndex; li <= end.lineIndex; li += 1) {
        const line = lines[li];
        if (isInstrumentalOrEmpty(line.text)) {
          continue;
        }

        if (start.lineIndex === end.lineIndex) {
          if (start.kind === 'line' || end.kind === 'line') {
            masks.push({ lineIndex: li, mode: 'whole-line', startWordIndex: -1, endWordIndex: -1 });
          } else {
            masks.push({
              lineIndex: li,
              mode: 'word-span',
              startWordIndex: start.wordIndex,
              endWordIndex: end.wordIndex,
            });
          }
        } else if (li === start.lineIndex) {
          if (start.kind === 'line') {
            masks.push({ lineIndex: li, mode: 'whole-line', startWordIndex: -1, endWordIndex: -1 });
          } else {
            masks.push({
              lineIndex: li,
              mode: 'word-span',
              startWordIndex: start.wordIndex,
              endWordIndex: line.words!.length - 1,
            });
          }
        } else if (li === end.lineIndex) {
          if (end.kind === 'line') {
            masks.push({ lineIndex: li, mode: 'whole-line', startWordIndex: -1, endWordIndex: -1 });
          } else {
            masks.push({
              lineIndex: li,
              mode: 'word-span',
              startWordIndex: 0,
              endWordIndex: end.wordIndex,
            });
          }
        } else {
          masks.push({ lineIndex: li, mode: 'whole-line', startWordIndex: -1, endWordIndex: -1 });
        }
      }

      if (masks.length === 0) {
        issues.push({
          lineIndex: start.lineIndex,
          code: 'ineligible-line',
          message: 'Selection does not contain any eligible lyric lines.',
        });
        continue;
      }

      const anchor = masks[0];
      const anchorLine = lines[anchor.lineIndex];
      let cutAtMs: number;

      if (anchor.mode === 'whole-line') {
        const offsetMs = pick.offsetMs ?? 0;
        if (!Number.isInteger(offsetMs) || !SUPPORTED_MANUAL_OFFSETS.has(offsetMs)) {
          issues.push({
            lineIndex: anchor.lineIndex,
            code: 'unsupported-offset',
            message: 'Offset must be -100, 0, or +100 ms.',
          });
          continue;
        }
        cutAtMs = anchorLine.startMs + offsetMs;
        if (cutAtMs < 0) {
          issues.push({
            lineIndex: anchor.lineIndex,
            code: 'out-of-bounds-cut',
            message: `Adjusted stop (${cutAtMs} ms) is before 00:00.000. Choose 0 ms or +100 ms.`,
          });
          continue;
        }
        if (Number.isFinite(durationMs) && durationMs > 0 && cutAtMs >= durationMs) {
          issues.push({
            lineIndex: anchor.lineIndex,
            code: 'out-of-bounds-cut',
            message: 'Adjusted stop reaches or exceeds the track duration. Choose 0 ms or -100 ms.',
          });
          continue;
        }
        if (cutAtMs >= anchorLine.endMs) {
          issues.push({
            lineIndex: anchor.lineIndex,
            code: 'out-of-bounds-cut',
            message: 'Adjusted stop reaches or passes the end of this line. Choose 0 ms or -100 ms.',
          });
          continue;
        }
      } else {
        if (pick.offsetMs !== undefined && pick.offsetMs !== 0) {
          issues.push({
            lineIndex: anchor.lineIndex,
            code: 'unsupported-offset',
            message: 'Offset adjustment is only available for whole-line starts.',
          });
          continue;
        }
        cutAtMs = anchorLine.words![anchor.startWordIndex].startMs;
        if (!Number.isInteger(cutAtMs) || cutAtMs < 0) {
          issues.push({
            lineIndex: anchor.lineIndex,
            code: 'out-of-bounds-cut',
            message: `Selected word onset (${String(cutAtMs)} ms) is before 00:00.000.`,
          });
          continue;
        }
        if (Number.isFinite(durationMs) && durationMs > 0 && cutAtMs >= durationMs) {
          issues.push({
            lineIndex: anchor.lineIndex,
            code: 'out-of-bounds-cut',
            message: 'Selected word onset reaches or exceeds the track duration.',
          });
          continue;
        }
        if (cutAtMs >= anchorLine.endMs) {
          issues.push({
            lineIndex: anchor.lineIndex,
            code: 'out-of-bounds-cut',
            message: 'Selected word onset reaches or passes the end of this line.',
          });
          continue;
        }
      }

      if (!checkAndCommitMasks(masks, false)) {
        continue;
      }

      validEntries.push({
        lineIndex: anchor.lineIndex,
        startWordIndex: anchor.startWordIndex,
        cutAtMs,
        masks,
      });
      continue;
    }

    if (!Number.isInteger(pick.lineIndex) || pick.lineIndex < 0 || pick.lineIndex >= lines.length) {
      issues.push({
        lineIndex: Number.isInteger(pick.lineIndex) ? pick.lineIndex : null,
        code: 'invalid-line-index',
        message: `Line selection ${String(pick.lineIndex)} does not match a lyric occurrence in this song.`,
      });
      continue;
    }

    const line = lines[pick.lineIndex];

    if (isInstrumentalOrEmpty(line.text)) {
      issues.push({
        lineIndex: pick.lineIndex,
        code: 'ineligible-line',
        message: 'Instrumental or empty rows cannot be chosen as lyric blanks.',
      });
      continue;
    }

    if (pick.kind === 'word-span') {
      const words = line.words;
      if (!Array.isArray(words) || words.length === 0) {
        issues.push({
          lineIndex: pick.lineIndex,
          code: 'missing-word-timing',
          message: 'Word selection requires complete word-level timings on this line.',
        });
        continue;
      }

      if (
        !Number.isInteger(pick.startWordIndex) ||
        !Number.isInteger(pick.endWordIndex) ||
        pick.startWordIndex < 0 ||
        pick.endWordIndex < pick.startWordIndex ||
        pick.endWordIndex >= words.length
      ) {
        issues.push({
          lineIndex: pick.lineIndex,
          code: 'invalid-word-index',
          message: `Word range [${String(pick.startWordIndex)}, ${String(pick.endWordIndex)}] is out of bounds for this line.`,
        });
        continue;
      }

      const cutAtMs = words[pick.startWordIndex].startMs;
      if (!Number.isInteger(cutAtMs) || cutAtMs < 0) {
        issues.push({
          lineIndex: pick.lineIndex,
          code: 'out-of-bounds-cut',
          message: `Selected word onset (${String(cutAtMs)} ms) is before 00:00.000.`,
        });
        continue;
      }

      if (Number.isFinite(durationMs) && durationMs > 0 && cutAtMs >= durationMs) {
        issues.push({
          lineIndex: pick.lineIndex,
          code: 'out-of-bounds-cut',
          message: 'Selected word onset reaches or exceeds the track duration.',
        });
        continue;
      }

      if (cutAtMs >= line.endMs) {
        issues.push({
          lineIndex: pick.lineIndex,
          code: 'out-of-bounds-cut',
          message: 'Selected word onset reaches or passes the end of this line.',
        });
        continue;
      }

      const masks: PlannedLineCoverage[] = [
        {
          lineIndex: pick.lineIndex,
          mode: 'word-span',
          startWordIndex: pick.startWordIndex,
          endWordIndex: pick.endWordIndex,
        },
      ];
      if (!checkAndCommitMasks(masks, false)) {
        continue;
      }

      validEntries.push({
        lineIndex: pick.lineIndex,
        startWordIndex: pick.startWordIndex,
        cutAtMs,
        masks,
      });
      continue;
    }

    // Whole-line pick (kind omitted or 'whole-line')
    const offsetMs = pick.offsetMs ?? 0;

    if (!Number.isInteger(offsetMs) || !SUPPORTED_MANUAL_OFFSETS.has(offsetMs)) {
      issues.push({
        lineIndex: pick.lineIndex,
        code: 'unsupported-offset',
        message: 'Offset must be -100, 0, or +100 ms.',
      });
      continue;
    }

    const cutAtMs = line.startMs + offsetMs;

    if (cutAtMs < 0) {
      issues.push({
        lineIndex: pick.lineIndex,
        code: 'out-of-bounds-cut',
        message: `Adjusted stop (${cutAtMs} ms) is before 00:00.000. Choose 0 ms or +100 ms.`,
      });
      continue;
    }

    if (Number.isFinite(durationMs) && durationMs > 0 && cutAtMs >= durationMs) {
      issues.push({
        lineIndex: pick.lineIndex,
        code: 'out-of-bounds-cut',
        message: 'Adjusted stop reaches or exceeds the track duration. Choose 0 ms or -100 ms.',
      });
      continue;
    }

    if (cutAtMs >= line.endMs) {
      issues.push({
        lineIndex: pick.lineIndex,
        code: 'out-of-bounds-cut',
        message: 'Adjusted stop reaches or passes the end of this line. Choose 0 ms or -100 ms.',
      });
      continue;
    }

    const masks: PlannedLineCoverage[] = [
      {
        lineIndex: pick.lineIndex,
        mode: 'whole-line',
        startWordIndex: -1,
        endWordIndex: -1,
      },
    ];
    if (!checkAndCommitMasks(masks, true)) {
      continue;
    }

    validEntries.push({
      lineIndex: pick.lineIndex,
      startWordIndex: -1,
      cutAtMs,
      masks,
    });
  }

  // Sort by occurrence and word order
  validEntries.sort(
    (a, b) => a.lineIndex - b.lineIndex || a.startWordIndex - b.startWordIndex,
  );

  // Check strictly increasing effective cuts in occurrence + word order
  const collidedLineIndices = new Set<number>();
  for (let i = 1; i < validEntries.length; i += 1) {
    const prev = validEntries[i - 1];
    const curr = validEntries[i];
    if (curr.cutAtMs <= prev.cutAtMs) {
      if (!collidedLineIndices.has(prev.lineIndex)) {
        collidedLineIndices.add(prev.lineIndex);
        issues.push({
          lineIndex: prev.lineIndex,
          code: 'timing-collision',
          message:
            curr.cutAtMs === prev.cutAtMs
              ? 'Stop timestamp collides with the next selected blank at the same timestamp.'
              : 'Stop timestamp moves past the next selected blank. Adjust or clear the offset.',
        });
      }
      if (!collidedLineIndices.has(curr.lineIndex)) {
        collidedLineIndices.add(curr.lineIndex);
        issues.push({
          lineIndex: curr.lineIndex,
          code: 'timing-collision',
          message:
            curr.cutAtMs === prev.cutAtMs
              ? 'Stop timestamp collides with the previous selected blank at the same timestamp.'
              : 'Stop timestamp moves before the previous selected blank. Adjust or clear the offset.',
        });
      }
    }
  }

  if (issues.length > 0) {
    return Object.freeze({
      ok: false as const,
      challenges: Object.freeze([] as const),
      issues: Object.freeze(issues.map((issue) => Object.freeze(issue))),
    });
  }

  const candidates = validEntries.map((entry) => buildRangeCandidate(lines, entry));
  const challenges = freezeChallenges(candidates);

  return Object.freeze({
    ok: true as const,
    challenges,
    issues: Object.freeze([] as const),
  });
}
