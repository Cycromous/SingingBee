export interface WordSpan {
  from: number;
  to: number;
  text: string;
}

/**
 * Unicode-aware word matcher supporting accented letters, Filipino words,
 * internal apostrophes (straight ' or curly ’), and internal hyphens (-).
 * Surrounding punctuation is excluded so it remains visible when masking.
 */
const WORD_REGEX = /[\p{L}\p{N}]+(?:['’\-][\p{L}\p{N}]+)*/gu;

export function extractWordSpans(text: string): WordSpan[] {
  const spans: WordSpan[] = [];
  WORD_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = WORD_REGEX.exec(text)) !== null) {
    spans.push({
      from: match.index,
      to: match.index + match[0].length,
      text: match[0],
    });
  }
  return spans;
}

const INSTRUMENTAL_PATTERNS = [
  /^[\s♪♫🎵🎶•·\-–—_.…*~]+$/u,
  /^[\[(]?\s*(instrumental|music|interlude|intro|outro|solo|break|ad[\s-]?lib|vocalizing)\s*[\])]?$/i,
];

export function isInstrumentalOrEmpty(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length === 0) return true;
  if (INSTRUMENTAL_PATTERNS.some((pattern) => pattern.test(trimmed))) {
    return true;
  }
  return extractWordSpans(trimmed).length === 0;
}
