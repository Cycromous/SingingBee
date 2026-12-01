import { LyricLine } from '../songs/types';
import { PlannedChallenge } from './planner';

export interface RenderedSegment {
  kind: 'text' | 'blank' | 'revealed';
  /** For 'blank', this is NEVER the answer text; it is a visual blank placeholder */
  text: string;
  /** Accessible label for screen readers */
  ariaLabel?: string;
}

/**
 * Slices line.text using exact UTF-16 offsets so punctuation, accents, and spacing
 * are always preserved verbatim. When masked (revealed === false), answer text
 * is NEVER included anywhere in the returned segments.
 */
export function buildLineSegments(
  line: LyricLine,
  challenge: PlannedChallenge | undefined,
  isRevealed: boolean,
): RenderedSegment[] {
  if (!challenge) {
    return [{ kind: 'text', text: line.text }];
  }

  if (challenge.mode === 'whole-line') {
    if (isRevealed) {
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

  // word-span mode: slice exact UTF-16 ranges from line.text
  const segments: RenderedSegment[] = [];
  let cursor = 0;

  for (const range of challenge.hiddenWordRanges) {
    if (range.from > cursor) {
      segments.push({
        kind: 'text',
        text: line.text.slice(cursor, range.from),
      });
    }
    if (isRevealed) {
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
 * Plain-text helper for testing and verification.
 */
export function renderLineToPlainText(
  line: LyricLine,
  challenge: PlannedChallenge | undefined,
  isRevealed: boolean,
): string {
  return buildLineSegments(line, challenge, isRevealed)
    .map((s) => s.text)
    .join('');
}
