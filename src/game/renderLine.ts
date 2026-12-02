import { LyricLine } from '../songs/types';
import { ChallengeMode, PlannedChallenge } from './planner';

export interface RenderedSegment {
  kind: 'text' | 'blank' | 'revealed';
  /** For 'blank', this is NEVER the answer text; it is a visual blank placeholder */
  text: string;
  /** Accessible label for screen readers */
  ariaLabel?: string;
}

export interface OwnedLineMask {
  readonly challengeId: string;
  readonly mode: ChallengeMode;
  readonly hiddenWordRanges: ReadonlyArray<{ readonly from: number; readonly to: number }>;
}

/**
 * Indexes every planned challenge under each lineIndex covered by its masks.
 * Supports single-line challenges (legacy or range) and multi-line passages.
 */
export function indexLineMasksByLineIndex(
  challenges: ReadonlyArray<PlannedChallenge>,
): Map<number, OwnedLineMask[]> {
  const map = new Map<number, OwnedLineMask[]>();
  for (const challenge of challenges) {
    const masks =
      challenge.lineMasks && challenge.lineMasks.length > 0
        ? challenge.lineMasks
        : [
            {
              lineIndex: challenge.lineIndex,
              mode: challenge.mode,
              hiddenWordRanges: challenge.hiddenWordRanges,
            },
          ];
    for (const mask of masks) {
      const list = map.get(mask.lineIndex) ?? [];
      list.push({
        challengeId: challenge.id,
        mode: mask.mode,
        hiddenWordRanges: mask.hiddenWordRanges,
      });
      map.set(mask.lineIndex, list);
    }
  }
  return map;
}

/**
 * Slices line.text once using exact UTF-16 offsets across one or more owned masks
 * on the same occurrence so punctuation, accents, and spacing are always preserved
 * verbatim. For any unrevealed mask, answer text is NEVER included anywhere
 * in the returned segments or their accessible labels.
 */
export function buildLineSegmentsFromMasks(
  line: LyricLine,
  masks: ReadonlyArray<OwnedLineMask> | undefined,
  revealedState: boolean | ReadonlySet<string>,
): RenderedSegment[] {
  if (!masks || masks.length === 0) {
    return [{ kind: 'text', text: line.text }];
  }

  const isMaskRevealed = (mask: OwnedLineMask): boolean =>
    typeof revealedState === 'boolean' ? revealedState : revealedState.has(mask.challengeId);

  const wholeLineMask = masks.find((m) => m.mode === 'whole-line');
  if (wholeLineMask) {
    if (isMaskRevealed(wholeLineMask)) {
      return [{ kind: 'revealed', text: line.text }];
    }
    return [
      {
        kind: 'blank',
        text: '________  ________  ________',
        ariaLabel: 'Hidden lyric line',
      },
    ];
  }

  // word-span mode (one or more disjoint masks on this occurrence):
  // collect all ranges tagged with their owning challenge reveal state and slice once.
  const taggedRanges: Array<{ from: number; to: number; isRevealed: boolean }> = [];
  for (const mask of masks) {
    const revealed = isMaskRevealed(mask);
    for (const range of mask.hiddenWordRanges) {
      taggedRanges.push({ from: range.from, to: range.to, isRevealed: revealed });
    }
  }
  taggedRanges.sort((a, b) => a.from - b.from || a.to - b.to);

  const segments: RenderedSegment[] = [];
  let cursor = 0;

  for (const range of taggedRanges) {
    if (range.from > cursor) {
      segments.push({
        kind: 'text',
        text: line.text.slice(cursor, range.from),
      });
    }
    if (range.isRevealed) {
      segments.push({
        kind: 'revealed',
        text: line.text.slice(range.from, range.to),
      });
    } else {
      segments.push({
        kind: 'blank',
        text: '____',
        ariaLabel: 'Hidden word',
      });
    }
    cursor = range.to;
  }

  if (cursor < line.text.length) {
    segments.push({
      kind: 'text',
      text: line.text.slice(cursor),
    });
  }

  return segments;
}

/**
 * Slices line.text once using exact UTF-16 offsets across one or more single-line
 * challenges on the same occurrence. Retained for existing callers.
 */
export function buildLineSegments(
  line: LyricLine,
  challengeOrList: PlannedChallenge | ReadonlyArray<PlannedChallenge> | undefined,
  revealedState: boolean | ReadonlySet<string>,
): RenderedSegment[] {
  const challenges: ReadonlyArray<PlannedChallenge> = !challengeOrList
    ? []
    : Array.isArray(challengeOrList)
      ? challengeOrList
      : [challengeOrList];

  if (challenges.length === 0) {
    return [{ kind: 'text', text: line.text }];
  }

  const masks: OwnedLineMask[] = challenges.map((c) => ({
    challengeId: c.id,
    mode: c.mode,
    hiddenWordRanges: c.hiddenWordRanges,
  }));

  return buildLineSegmentsFromMasks(line, masks, revealedState);
}

/**
 * Plain-text helper for testing and verification (single-line contract).
 */
export function renderLineToPlainText(
  line: LyricLine,
  challengeOrList: PlannedChallenge | ReadonlyArray<PlannedChallenge> | undefined,
  revealedState: boolean | ReadonlySet<string>,
): string {
  return buildLineSegments(line, challengeOrList, revealedState)
    .map((s) => s.text)
    .join('');
}

/**
 * Plain-text helper for testing and verification (multi-line mask contract).
 */
export function renderLineMasksToPlainText(
  line: LyricLine,
  masks: ReadonlyArray<OwnedLineMask> | undefined,
  revealedState: boolean | ReadonlySet<string>,
): string {
  return buildLineSegmentsFromMasks(line, masks, revealedState)
    .map((s) => s.text)
    .join('');
}
