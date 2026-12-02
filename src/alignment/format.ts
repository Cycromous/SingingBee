import { JsonLyricImportV1, LyricLine, WordTiming } from '../songs/types';
import { extractWordSpans, isInstrumentalOrEmpty } from '../songs/wordTokens';

export interface EngineObservation {
  readonly text: string;
  readonly startSec: number | null;
  readonly endSec: number | null;
  readonly segmentId?: number | string | null;
}

export interface AlignedLineInput {
  readonly text: string;
  readonly segmentStartSec?: number | null;
  readonly segmentEndSec?: number | null;
  readonly observations: ReadonlyArray<EngineObservation>;
  readonly sourceLineNumber?: number;
}

export type AlignmentBuildResult =
  | {
      readonly ok: true;
      readonly document: JsonLyricImportV1;
      readonly warnings: string[];
    }
  | {
      readonly ok: false;
      readonly code: 'empty-result' | 'invalid-line-timing' | 'invalid-duration';
      readonly error: string;
      readonly lineNumber?: number;
    };

/**
 * Converts nonnegative seconds to integer milliseconds using floor(s * 1000 + 0.5)
 * to match Python's exact rounding policy without banker's rounding drift.
 */
export function secondsToMs(seconds: number | null | undefined): number | null {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) {
    return null;
  }
  const milliseconds = Math.floor(seconds * 1000 + 0.5);
  return Number.isFinite(milliseconds) ? milliseconds : null;
}

/**
 * Normalizes a copy of a token solely for matching display words to engine observations.
 * Strips diacritics (NFKD combining marks), lowercases, normalizes curly apostrophes,
 * and removes non-letter/non-number characters except internal apostrophes/hyphens.
 */
export function normalizeForMatching(text: string): string {
  const nfkd = text
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .replace(/[’‘`´]/g, "'")
    .replace(/[–—]/g, '-')
    .toLowerCase();
  return nfkd.replace(/[^\p{L}\p{N}'-]+/gu, '');
}

function stripJoiners(norm: string): string {
  return norm.replace(/['-]+/g, '');
}

interface LexicalObs {
  readonly bare: string;
  readonly startMs: number | null;
  readonly rawText: string;
  readonly hasMultipleWords: boolean;
}

function toLexicalObservations(observations: ReadonlyArray<EngineObservation>): LexicalObs[] {
  const result: LexicalObs[] = [];
  for (const obs of observations) {
    const rawSpans = extractWordSpans(obs.text);
    const bare = stripJoiners(normalizeForMatching(obs.text));
    // Ignore punctuation-only pieces
    if (bare.length === 0) {
      continue;
    }
    result.push({
      bare,
      startMs: secondsToMs(obs.startSec),
      rawText: obs.text,
      hasMultipleWords: rawSpans.length > 1,
    });
  }
  return result;
}

interface WordMatchOutcome {
  readonly words?: WordTiming[];
  readonly warning?: string;
}

function matchWordsToLine(
  lineText: string,
  lineStartMs: number,
  lineEndMs: number,
  observations: ReadonlyArray<EngineObservation>,
  displayLineNum: number,
): WordMatchOutcome {
  const spans = extractWordSpans(lineText);
  if (spans.length === 0) {
    return {};
  }

  const lexicalObs = toLexicalObservations(observations);
  if (lexicalObs.length === 0) {
    return {
      warning: `Line ${displayLineNum}: No timed word observations available; falling back to line-only timing.`,
    };
  }

  const matchedWords: WordTiming[] = [];
  let obsIdx = 0;

  for (let spanIdx = 0; spanIdx < spans.length; spanIdx += 1) {
    const span = spans[spanIdx];
    const targetBare = stripJoiners(normalizeForMatching(span.text));
    if (!targetBare) {
      return {
        warning: `Line ${displayLineNum}: Could not normalize word "${span.text}"; falling back to line-only timing.`,
      };
    }

    if (obsIdx >= lexicalObs.length) {
      return {
        warning: `Line ${displayLineNum}: Missing word timing for "${span.text}"; falling back to line-only timing.`,
      };
    }

    const firstObs = lexicalObs[obsIdx];
    // A single model observation spanning two display words supplies only one onset
    if (firstObs.hasMultipleWords) {
      return {
        warning: `Line ${displayLineNum}: Single model token "${firstObs.rawText.trim()}" spans multiple display words; falling back to line-only timing.`,
      };
    }

    if (firstObs.startMs === null) {
      return {
        warning: `Line ${displayLineNum}: Missing start timestamp for "${span.text}"; falling back to line-only timing.`,
      };
    }

    // Consume one or more adjoining fragments that concatenate to targetBare
    let combined = firstObs.bare;
    let consumed = 1;
    while (
      combined.length < targetBare.length &&
      targetBare.startsWith(combined) &&
      obsIdx + consumed < lexicalObs.length
    ) {
      const nextObs = lexicalObs[obsIdx + consumed];
      if (nextObs.hasMultipleWords) {
        break;
      }
      combined += nextObs.bare;
      consumed += 1;
    }

    if (combined !== targetBare) {
      return {
        warning: `Line ${displayLineNum}: Ambiguous or mismatched word alignment at "${span.text}" (got "${firstObs.rawText.trim()}"); falling back to line-only timing.`,
      };
    }

    const startMs = firstObs.startMs;
    if (startMs < lineStartMs || startMs >= lineEndMs) {
      return {
        warning: `Line ${displayLineNum}: Word "${span.text}" start (${startMs} ms) falls outside line interval [${lineStartMs}, ${lineEndMs}); falling back to line-only timing.`,
      };
    }

    if (matchedWords.length > 0 && startMs <= matchedWords[matchedWords.length - 1].startMs) {
      return {
        warning: `Line ${displayLineNum}: Duplicate or non-increasing word start at "${span.text}" (${startMs} ms); falling back to line-only timing.`,
      };
    }

    matchedWords.push({
      from: span.from,
      to: span.to,
      startMs,
    });
    obsIdx += consumed;
  }

  if (obsIdx < lexicalObs.length) {
    return {
      warning: `Line ${displayLineNum}: Unmatched extra model tokens after last display word; falling back to line-only timing.`,
    };
  }

  return { words: matchedWords };
}

/**
 * Converts engine line inputs + observations into a validated JsonLyricImportV1
 * document following the Task 2 contract.
 */
export function buildJsonLyricDocument(
  lineInputs: ReadonlyArray<AlignedLineInput>,
  durationMs: number,
): AlignmentBuildResult {
  if (!Number.isInteger(durationMs) || durationMs <= 0) {
    return {
      ok: false,
      code: 'invalid-duration',
      error: `Decoded audio duration must be a positive integer in milliseconds (got ${String(durationMs)}).`,
    };
  }

  if (lineInputs.length === 0) {
    return {
      ok: false,
      code: 'empty-result',
      error:
        'No lyrics were recognized in this recording (it may be silent, instrumental, or unclear). Try another recording or enter timed lyrics manually.',
    };
  }

  interface ProvisionalLine {
    readonly text: string;
    readonly startMs: number;
    endMs: number;
    readonly observations: ReadonlyArray<EngineObservation>;
    readonly displayLineNum: number;
  }

  const provisional: ProvisionalLine[] = [];

  for (let i = 0; i < lineInputs.length; i += 1) {
    const input = lineInputs[i];
    const displayLineNum = input.sourceLineNumber ?? i + 1;
    const text = input.text;
    if (!text.trim()) {
      continue;
    }

    const lexical = input.observations.filter((obs) => stripJoiners(normalizeForMatching(obs.text)));
    const boundaries = lexical.length ? lexical : input.observations;
    const startMs = secondsToMs(input.segmentStartSec) ?? secondsToMs(boundaries[0]?.startSec);
    const endMs = secondsToMs(input.segmentEndSec) ?? secondsToMs(boundaries.at(-1)?.endSec);

    if (startMs === null) {
      return {
        ok: false,
        code: 'invalid-line-timing',
        lineNumber: displayLineNum,
        error: `Line ${displayLineNum} ("${text}"): Missing start timestamp.`,
      };
    }

    if (startMs >= durationMs) {
      return {
        ok: false,
        code: 'invalid-line-timing',
        lineNumber: displayLineNum,
        error: `Line ${displayLineNum} ("${text}"): Start timestamp (${startMs} ms) is at or beyond the recording duration (${durationMs} ms).`,
      };
    }

    if (endMs === null) {
      return {
        ok: false,
        code: 'invalid-line-timing',
        lineNumber: displayLineNum,
        error: `Line ${displayLineNum} ("${text}"): Missing end timestamp.`,
      };
    }

    provisional.push({
      text,
      startMs,
      endMs,
      observations: input.observations,
      displayLineNum,
    });
  }

  if (provisional.length === 0) {
    return {
      ok: false,
      code: 'empty-result',
      error:
        'No non-empty lyric lines were produced. Try another recording or enter timed lyrics manually.',
    };
  }

  // Validate ascending starts, cap overlapping ends at next start, cap terminal end at durationMs
  for (let i = 0; i < provisional.length; i += 1) {
    const curr = provisional[i];
    if (i > 0 && curr.startMs <= provisional[i - 1].startMs) {
      return {
        ok: false,
        code: 'invalid-line-timing',
        lineNumber: curr.displayLineNum,
        error: `Line ${curr.displayLineNum} ("${curr.text}"): Start timestamp (${curr.startMs} ms) does not advance past previous line (${provisional[i - 1].startMs} ms).`,
      };
    }

    const nextStart = i + 1 < provisional.length ? provisional[i + 1].startMs : durationMs;
    const cappedEnd = Math.min(curr.endMs, nextStart, durationMs);
    if (cappedEnd <= curr.startMs) {
      return {
        ok: false,
        code: 'invalid-line-timing',
        lineNumber: curr.displayLineNum,
        error: `Line ${curr.displayLineNum} ("${curr.text}"): Resulting line interval [${curr.startMs}, ${cappedEnd}) is empty or inverted.`,
      };
    }
    curr.endMs = cappedEnd;
  }

  const warnings: string[] = [];
  const lines: LyricLine[] = [];

  for (const item of provisional) {
    const match = matchWordsToLine(
      item.text,
      item.startMs,
      item.endMs,
      item.observations,
      item.displayLineNum,
    );
    if (match.warning) {
      warnings.push(match.warning);
    }
    lines.push({
      startMs: item.startMs,
      endMs: item.endMs,
      text: item.text,
      ...(match.words && match.words.length > 0 ? { words: match.words } : {}),
    });
  }

  return {
    ok: true,
    document: {
      version: 1,
      lines,
    },
    warnings,
  };
}

/**
 * Formats integer milliseconds as [mm:ss.mmm] using integer arithmetic.
 */
export function formatLrcTimestamp(ms: number): string {
  const totalSeconds = Math.floor(ms / 1000);
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  const millis = ms % 1000;
  return `[${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(millis).padStart(3, '0')}]`;
}

/**
 * Serializes accepted v1 lines to LRC format `[mm:ss.mmm]text`.
 * Inserts a separating space after the tag when text begins with `[` so the LRC
 * parser does not misinterpret the leading bracket as another timestamp tag.
 */
export function serializeLinesToLrc(lines: ReadonlyArray<LyricLine>): string {
  if (lines.length === 0) {
    throw new Error('Cannot serialize empty lyric lines to LRC.');
  }

  const out: string[] = [];
  let prevStartMs = -1;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!Number.isInteger(line.startMs) || line.startMs < 0) {
      throw new Error(`Line ${i + 1}: Invalid startMs (${String(line.startMs)}) for LRC export.`);
    }
    if (prevStartMs >= 0 && line.startMs <= prevStartMs) {
      throw new Error(
        `Line ${i + 1}: Duplicate or out-of-order LRC timestamp (${line.startMs} ms after ${prevStartMs} ms).`,
      );
    }
    const cleanText = line.text.replace(/[\r\n]+/g, ' ').trim();
    if (!cleanText) {
      throw new Error(`Line ${i + 1}: Empty text cannot be serialized to LRC.`);
    }
    const sep = cleanText.startsWith('[') ? ' ' : '';
    out.push(`${formatLrcTimestamp(line.startMs)}${sep}${cleanText}`);
    prevStartMs = line.startMs;
  }

  return out.join('\n');
}

export interface GroupChunksOptions {
  readonly pauseThresholdSec?: number;
  readonly maxDisplayWords?: number;
}

const SENTENCE_END_REGEX = /[.!?…]["'”’)\]]*$/;

/**
 * Deterministically groups flat ASR word/phrase chunks into readable lines:
 * breaks at sentence-ending punctuation, a measured pause >= 0.8 s, or
 * 12 display words, whichever comes first. Preserves punctuation and
 * model-provided spacing when joining chunks.
 */
export function groupAsrChunksIntoLines(
  chunks: ReadonlyArray<EngineObservation>,
  options: GroupChunksOptions = {},
): AlignedLineInput[] {
  const pauseThresholdSec = options.pauseThresholdSec ?? 0.8;
  const maxDisplayWords = options.maxDisplayWords ?? 12;

  const lines: AlignedLineInput[] = [];
  let currentObs: EngineObservation[] = [];
  let currentText = '';
  let currentWordCount = 0;
  let lastEndSec: number | null = null;

  const flush = () => {
    if (currentObs.length === 0) return;
    const text = currentText.trim();
    if (text && !isInstrumentalOrEmpty(text)) {
      lines.push({
        text,
        observations: currentObs,
      });
    }
    currentObs = [];
    currentText = '';
    currentWordCount = 0;
    lastEndSec = null;
  };

  for (const chunk of chunks) {
    const trimmed = chunk.text.trim();
    if (!trimmed || /^[♪♫🎵🎶\s]+$/u.test(trimmed)) {
      continue;
    }

    const chunkStart =
      typeof chunk.startSec === 'number' && Number.isFinite(chunk.startSec)
        ? chunk.startSec
        : null;
    const chunkEnd =
      typeof chunk.endSec === 'number' && Number.isFinite(chunk.endSec)
        ? chunk.endSec
        : null;

    // Measured pause >= pauseThresholdSec before this chunk -> break before appending
    if (
      currentObs.length > 0 &&
      lastEndSec !== null &&
      chunkStart !== null &&
      chunkStart - lastEndSec >= pauseThresholdSec
    ) {
      flush();
    }

    const chunkWordCount = extractWordSpans(chunk.text).length;

    // Exceeding maxDisplayWords -> break before appending (if current line already has words)
    if (
      currentObs.length > 0 &&
      chunkWordCount > 0 &&
      currentWordCount + chunkWordCount > maxDisplayWords
    ) {
      flush();
    }

    // Preserve model-provided spacing when joining chunks
    if (currentText.length === 0) {
      currentText = chunk.text.trimStart();
    } else if (/^\s/.test(chunk.text) || /\s$/.test(currentText)) {
      currentText += chunk.text;
    } else if (/^[,.;:!?…)\]}'’]/.test(chunk.text)) {
      currentText += chunk.text;
    } else {
      currentText += ` ${chunk.text}`;
    }

    currentObs.push(chunk);
    currentWordCount += chunkWordCount;
    if (chunkEnd !== null) {
      lastEndSec = chunkEnd;
    } else if (chunkStart !== null) {
      lastEndSec = chunkStart;
    }

    // Break after sentence-ending punctuation
    if (SENTENCE_END_REGEX.test(trimmed)) {
      flush();
    }
  }

  flush();
  return lines;
}
