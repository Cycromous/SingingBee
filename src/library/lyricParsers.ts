import { JsonLyricImportV1, LyricLine, WordTiming } from '../songs/types';
import { extractWordSpans } from '../songs/wordTokens';

export type LyricFormat = 'lrc' | 'srt' | 'json';

export type LyricParseResult =
  | {
      ok: true;
      format: LyricFormat;
      lines: LyricLine[];
      metadata?: {
        title?: string;
        artist?: string;
      };
    }
  | {
      ok: false;
      error: string;
      lineNumber?: number;
      showFormatExamples?: boolean;
    };

export const LRC_FORMAT_EXAMPLE = `[ti:Evening Rain]
[ar:Local Artist]
[00:06.00]Softly the rain taps on the window pane
[00:15.50]We hum the melody again and again
[00:25.00]Waiting for the chorus in the quiet room`;

export const SRT_FORMAT_EXAMPLE = `1
00:00:06,000 --> 00:00:15,500
Softly the rain taps on the window pane

2
00:00:15,500 --> 00:00:25,000
We hum the melody again and again

3
00:00:25,000 --> 00:00:31,500
Waiting for the chorus in the quiet room`;

export const JSON_FORMAT_EXAMPLE = `{
  "version": 1,
  "lines": [
    {
      "startMs": 11000,
      "endMs": 13800,
      "text": "Sa umaga, tayo ay aawit.",
      "words": [
        { "from": 0, "to": 2, "startMs": 11000 },
        { "from": 3, "to": 8, "startMs": 11400 },
        { "from": 10, "to": 14, "startMs": 12400 },
        { "from": 15, "to": 17, "startMs": 12800 },
        { "from": 18, "to": 23, "startMs": 13000 }
      ]
    }
  ]
}`;

const RECOGNIZED_LRC_METADATA = new Set([
  'ti',
  'ar',
  'al',
  'au',
  'by',
  'la',
  'lang',
  'language',
  'length',
  're',
  've',
  'lr',
  'tool',
  'id',
  'encoding',
  'co',
  'ly',
  'mu',
  'tr',
  'key',
  'bpm',
  'genre',
  '#',
]);

const OFFSET_TAG_REGEX = /^\[offset\s*:\s*([+-]?\d+)\s*\]$/i;
const METADATA_TAG_REGEX = /^\[([a-zA-Z#]+)\s*:(.*)\]$/;
const TIME_TAG_EXTRACT_REGEX = /\[([^\]]+)\]/g;
const VALID_TIME_CONTENT_REGEX = /^(\d{1,3}):([0-5]\d)(?:\.(\d{2,3}))?$/;
const SRT_ARROW_DETECT_REGEX = /^\s*\d{1,2}:\d{2}:\d{2}[,.]\d{3}\s*-->/m;
const SRT_TIMING_LINE_REGEX =
  /^(\d{1,2}):([0-5]\d):([0-5]\d)[,.](\d{3})\s*-->\s*(\d{1,2}):([0-5]\d):([0-5]\d)[,.](\d{3})(?:\s+.*)?$/;
const SRT_INLINE_TAG_REGEX = /<\/?(?:i|b|u|s|font|c)(?:\s[^>]*)?>|\{\\[^}]+\}/gi;

function parseTimeTagContent(content: string): number | null {
  const match = VALID_TIME_CONTENT_REGEX.exec(content.trim());
  if (!match) return null;
  const minutes = Number(match[1]);
  const seconds = Number(match[2]);
  const fracStr = match[3];
  let ms = 0;
  if (fracStr) {
    ms = fracStr.length === 2 ? Number(fracStr) * 10 : Number(fracStr);
  }
  return minutes * 60_000 + seconds * 1000 + ms;
}

export function parseLrcLyrics(rawText: string, durationMs: number): LyricParseResult {
  const normalizedText = rawText.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const rawLines = normalizedText.split('\n');

  let offsetMs = 0;
  let offsetAppliedCount = 0;
  const metadata: { title?: string; artist?: string } = {};

  interface RawCue {
    rawStartMs: number;
    text: string;
    sourceLine: number;
  }

  const rawCues: RawCue[] = [];
  let sawAnyTimedLine = false;

  for (let i = 0; i < rawLines.length; i += 1) {
    const sourceLine = i + 1;
    const line = rawLines[i].trim();
    if (!line) continue;

    // Check [offset:±ms]
    const offsetMatch = OFFSET_TAG_REGEX.exec(line);
    if (offsetMatch) {
      if (offsetAppliedCount === 0) {
        offsetMs = Number(offsetMatch[1]);
        offsetAppliedCount += 1;
      }
      continue;
    }

    // Check leading tags
    if (!line.startsWith('[')) {
      if (sawAnyTimedLine) {
        return {
          ok: false,
          lineNumber: sourceLine,
          error: `Line ${sourceLine}: Missing time tag. Every lyric line in an LRC file must start with [mm:ss] or [mm:ss.xx].`,
        };
      }
      continue;
    }

    // Check if it's a recognized metadata tag (only when the entire line is a single metadata tag)
    const metaMatch = METADATA_TAG_REGEX.exec(line);
    if (metaMatch && !line.includes('][')) {
      const key = metaMatch[1].toLowerCase();
      if (RECOGNIZED_LRC_METADATA.has(key)) {
        const value = metaMatch[2].trim();
        if (key === 'ti' && value) metadata.title = value;
        if (key === 'ar' && value) metadata.artist = value;
        continue;
      }
    }

    // Extract consecutive leading [time] tags
    const timeTagsMs: number[] = [];
    let cursor = 0;
    while (cursor < line.length && line[cursor] === '[') {
      const closeIdx = line.indexOf(']', cursor);
      if (closeIdx === -1) {
        return {
          ok: false,
          lineNumber: sourceLine,
          error: `Line ${sourceLine}: Malformed time tag (missing closing ']').`,
        };
      }
      const tagContent = line.slice(cursor + 1, closeIdx);
      const parsedMs = parseTimeTagContent(tagContent);
      if (parsedMs === null) {
        return {
          ok: false,
          lineNumber: sourceLine,
          error: `Line ${sourceLine}: Malformed time tag "[${tagContent}]". Expected [mm:ss], [mm:ss.xx], or [mm:ss.xxx].`,
        };
      }
      timeTagsMs.push(parsedMs);
      cursor = closeIdx + 1;
    }

    if (timeTagsMs.length === 0) {
      return {
        ok: false,
        lineNumber: sourceLine,
        error: `Line ${sourceLine}: Expected a time tag like [00:12.40].`,
      };
    }

    sawAnyTimedLine = true;
    const lyricText = line.slice(cursor).trim();

    // Check for stray malformed brackets inside timed text? Only reject if an inline timestamp looks broken
    // Ignore blank cues (often used as end markers in LRC, or empty lines)
    if (!lyricText) {
      continue;
    }

    for (const rawStartMs of timeTagsMs) {
      rawCues.push({
        rawStartMs,
        text: lyricText,
        sourceLine,
      });
    }
  }

  if (rawCues.length === 0) {
    return {
      ok: false,
      showFormatExamples: true,
      error:
        'No timed lyric lines were found. Plain text without timestamps cannot be synced to audio. Provide LRC timestamps ([mm:ss.xx]) or the v1 JSON format.',
    };
  }

  // Apply LRC offset once (positive displays earlier => subtract offsetMs)
  const adjustedCues = rawCues.map((cue) => ({
    startMs: Math.max(0, cue.rawStartMs - offsetMs),
    text: cue.text,
    sourceLine: cue.sourceLine,
  }));

  // Sort by startMs ascending
  adjustedCues.sort((a, b) => a.startMs - b.startMs || a.sourceLine - b.sourceLine);

  // Validate bounds and simultaneous conflicting lines
  for (let i = 0; i < adjustedCues.length; i += 1) {
    const curr = adjustedCues[i];
    if (curr.startMs >= durationMs) {
      return {
        ok: false,
        lineNumber: curr.sourceLine,
        error: `Line ${curr.sourceLine}: Timestamp ${formatMsForError(curr.startMs)} is at or beyond the audio duration (${formatMsForError(durationMs)}).`,
      };
    }
    if (i > 0 && adjustedCues[i - 1].startMs === curr.startMs) {
      return {
        ok: false,
        lineNumber: curr.sourceLine,
        error: `Line ${curr.sourceLine}: Conflicting simultaneous lyric at ${formatMsForError(curr.startMs)} (same start time as line ${adjustedCues[i - 1].sourceLine}).`,
      };
    }
  }

  // Derive line endMs from next line's startMs or audio durationMs
  const lines: LyricLine[] = adjustedCues.map((cue, idx) => {
    const nextStart = idx + 1 < adjustedCues.length ? adjustedCues[idx + 1].startMs : durationMs;
    return {
      startMs: cue.startMs,
      endMs: nextStart,
      text: cue.text,
    };
  });

  return {
    ok: true,
    format: 'lrc',
    lines,
    metadata: metadata.title || metadata.artist ? metadata : undefined,
  };
}

function isInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && Number.isFinite(value);
}

export function parseJsonLyrics(rawText: string, durationMs: number): LyricParseResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText.replace(/^\uFEFF/, ''));
  } catch (err) {
    const detail = err instanceof Error ? err.message : 'Invalid JSON syntax.';
    return {
      ok: false,
      error: `Invalid JSON: ${detail}`,
    };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      ok: false,
      error: 'JSON lyrics must be an object with "version": 1 and a "lines" array.',
      showFormatExamples: true,
    };
  }

  const obj = parsed as Partial<JsonLyricImportV1>;
  if (obj.version !== 1) {
    return {
      ok: false,
      error: `Unsupported JSON lyrics version "${String(obj.version)}". Expected "version": 1.`,
    };
  }

  if (!Array.isArray(obj.lines) || obj.lines.length === 0) {
    return {
      ok: false,
      error: 'JSON lyrics must contain a non-empty "lines" array.',
    };
  }

  const normalizedLines: LyricLine[] = [];
  let prevEndMs = 0;

  for (let i = 0; i < obj.lines.length; i += 1) {
    const lineNum = i + 1;
    const rawLine = obj.lines[i] as unknown;
    if (!rawLine || typeof rawLine !== 'object' || Array.isArray(rawLine)) {
      return {
        ok: false,
        lineNumber: lineNum,
        error: `Line ${lineNum}: Each entry in "lines" must be an object.`,
      };
    }

    const line = rawLine as Record<string, unknown>;
    if (typeof line.text !== 'string' || line.text.trim().length === 0) {
      return {
        ok: false,
        lineNumber: lineNum,
        error: `Line ${lineNum}: "text" must be a non-empty string.`,
      };
    }

    if (!isInteger(line.startMs) || !isInteger(line.endMs)) {
      return {
        ok: false,
        lineNumber: lineNum,
        error: `Line ${lineNum}: "startMs" and "endMs" must be integer milliseconds.`,
      };
    }

    if (line.startMs < 0) {
      return {
        ok: false,
        lineNumber: lineNum,
        error: `Line ${lineNum}: "startMs" cannot be negative (${line.startMs}).`,
      };
    }

    if (line.endMs <= line.startMs) {
      return {
        ok: false,
        lineNumber: lineNum,
        error: `Line ${lineNum}: "endMs" (${line.endMs}) must be strictly greater than "startMs" (${line.startMs}).`,
      };
    }

    if (line.endMs > durationMs) {
      return {
        ok: false,
        lineNumber: lineNum,
        error: `Line ${lineNum}: "endMs" (${line.endMs} ms) exceeds the decoded audio duration (${durationMs} ms).`,
      };
    }

    if (i > 0 && line.startMs < prevEndMs) {
      return {
        ok: false,
        lineNumber: lineNum,
        error: `Line ${lineNum}: Lines must be ordered and non-overlapping (startMs ${line.startMs} is before previous line endMs ${prevEndMs}).`,
      };
    }

    let validatedWords: WordTiming[] | undefined;

    if (line.words !== undefined) {
      if (!Array.isArray(line.words) || line.words.length === 0) {
        return {
          ok: false,
          lineNumber: lineNum,
          error: `Line ${lineNum}: If "words" is provided, it must be a non-empty array covering all words in the line.`,
        };
      }

      const expectedWordSpans = extractWordSpans(line.text);
      if (line.words.length !== expectedWordSpans.length) {
        return {
          ok: false,
          lineNumber: lineNum,
          error: `Line ${lineNum}: "words" must cover every word in the line (found ${line.words.length} entries, expected ${expectedWordSpans.length} words).`,
        };
      }

      validatedWords = [];
      let prevWordStartMs = -1;
      let prevWordTo = -1;

      for (let wIdx = 0; wIdx < line.words.length; wIdx += 1) {
        const rawWord = line.words[wIdx] as unknown;
        if (!rawWord || typeof rawWord !== 'object' || Array.isArray(rawWord)) {
          return {
            ok: false,
            lineNumber: lineNum,
            error: `Line ${lineNum}, word ${wIdx + 1}: Must be an object with from, to, and startMs.`,
          };
        }

        const w = rawWord as Record<string, unknown>;
        if (!isInteger(w.from) || !isInteger(w.to) || !isInteger(w.startMs)) {
          return {
            ok: false,
            lineNumber: lineNum,
            error: `Line ${lineNum}, word ${wIdx + 1}: "from", "to", and "startMs" must be integers.`,
          };
        }

        if (w.from < 0 || w.to > line.text.length || w.from >= w.to) {
          return {
            ok: false,
            lineNumber: lineNum,
            error: `Line ${lineNum}, word ${wIdx + 1}: Invalid character range [${w.from}, ${w.to}) for line length ${line.text.length}.`,
          };
        }

        if (w.from < prevWordTo) {
          return {
            ok: false,
            lineNumber: lineNum,
            error: `Line ${lineNum}, word ${wIdx + 1}: Character ranges must be ordered and non-overlapping.`,
          };
        }

        const expectedSpan = expectedWordSpans[wIdx];
        if (w.from !== expectedSpan.from || w.to !== expectedSpan.to) {
          const actualSlice = line.text.slice(w.from, w.to);
          return {
            ok: false,
            lineNumber: lineNum,
            error: `Line ${lineNum}, word ${wIdx + 1}: Range [${w.from}, ${w.to}) ("${actualSlice}") does not match whole word "${expectedSpan.text}" at [${expectedSpan.from}, ${expectedSpan.to}).`,
          };
        }

        if (w.startMs < line.startMs || w.startMs >= line.endMs) {
          return {
            ok: false,
            lineNumber: lineNum,
            error: `Line ${lineNum}, word ${wIdx + 1}: Word startMs (${w.startMs}) must fall within [${line.startMs}, ${line.endMs}).`,
          };
        }

        if (prevWordStartMs >= 0 && w.startMs <= prevWordStartMs) {
          return {
            ok: false,
            lineNumber: lineNum,
            error: `Line ${lineNum}, word ${wIdx + 1}: Word startMs (${w.startMs}) must strictly increase after previous word (${prevWordStartMs}).`,
          };
        }

        validatedWords.push({
          from: w.from,
          to: w.to,
          startMs: w.startMs,
        });
        prevWordStartMs = w.startMs;
        prevWordTo = w.to;
      }
    }

    normalizedLines.push({
      startMs: line.startMs,
      endMs: line.endMs,
      text: line.text,
      ...(validatedWords ? { words: validatedWords } : {}),
    });
    prevEndMs = line.endMs;
  }

  return {
    ok: true,
    format: 'json',
    lines: normalizedLines,
  };
}

function srtTimePartsToMs(hours: string, minutes: string, seconds: string, ms: string): number {
  return ((Number(hours) * 60 + Number(minutes)) * 60 + Number(seconds)) * 1000 + Number(ms);
}

export function parseSrtLyrics(rawText: string, durationMs: number): LyricParseResult {
  const normalizedText = rawText.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const rawLines = normalizedText.split('\n');

  interface RawSrtCue {
    startMs: number;
    endMs: number;
    text: string;
    sourceLine: number;
  }

  const rawCues: RawSrtCue[] = [];
  let i = 0;

  while (i < rawLines.length) {
    // Skip blank separator lines
    while (i < rawLines.length && rawLines[i].trim() === '') {
      i += 1;
    }
    if (i >= rawLines.length) break;

    const blockLines: Array<{ text: string; lineNumber: number }> = [];
    while (i < rawLines.length && rawLines[i].trim() !== '') {
      blockLines.push({ text: rawLines[i].trim(), lineNumber: i + 1 });
      i += 1;
    }

    let timingLineIndex = -1;
    if (blockLines[0].text.includes('-->')) {
      timingLineIndex = 0;
    } else if (/^\d+$/.test(blockLines[0].text)) {
      if (blockLines.length < 2) {
        return {
          ok: false,
          lineNumber: blockLines[0].lineNumber,
          error: `Line ${blockLines[0].lineNumber}: Expected SRT timestamp line (HH:MM:SS,mmm --> HH:MM:SS,mmm) after cue number "${blockLines[0].text}".`,
        };
      }
      timingLineIndex = 1;
    } else {
      return {
        ok: false,
        lineNumber: blockLines[0].lineNumber,
        error: `Line ${blockLines[0].lineNumber}: Expected SRT cue number or timestamp line (HH:MM:SS,mmm --> HH:MM:SS,mmm).`,
      };
    }

    const timingLine = blockLines[timingLineIndex];
    const match = SRT_TIMING_LINE_REGEX.exec(timingLine.text);
    if (!match) {
      return {
        ok: false,
        lineNumber: timingLine.lineNumber,
        error: `Line ${timingLine.lineNumber}: Malformed SRT timestamp "${timingLine.text}". Expected HH:MM:SS,mmm --> HH:MM:SS,mmm.`,
      };
    }

    const startMs = srtTimePartsToMs(match[1], match[2], match[3], match[4]);
    const endMs = srtTimePartsToMs(match[5], match[6], match[7], match[8]);

    if (endMs <= startMs) {
      return {
        ok: false,
        lineNumber: timingLine.lineNumber,
        error: `Line ${timingLine.lineNumber}: End timestamp must be strictly greater than start timestamp.`,
      };
    }

    const textParts = blockLines
      .slice(timingLineIndex + 1)
      .map((entry) => entry.text.replace(SRT_INLINE_TAG_REGEX, '').trim())
      .filter((part) => part.length > 0);

    if (textParts.length === 0) {
      // Ignore blank subtitle cues
      continue;
    }

    rawCues.push({
      startMs,
      endMs,
      text: textParts.join(' '),
      sourceLine: timingLine.lineNumber,
    });
  }

  if (rawCues.length === 0) {
    return {
      ok: false,
      showFormatExamples: true,
      error:
        'No timed lyric lines were found. Provide SRT cue blocks (HH:MM:SS,mmm --> HH:MM:SS,mmm), LRC timestamps ([mm:ss.xx]), or the v1 JSON format.',
    };
  }

  rawCues.sort((a, b) => a.startMs - b.startMs || a.sourceLine - b.sourceLine);

  for (let idx = 0; idx < rawCues.length; idx += 1) {
    const curr = rawCues[idx];
    if (curr.startMs >= durationMs) {
      return {
        ok: false,
        lineNumber: curr.sourceLine,
        error: `Line ${curr.sourceLine}: Timestamp ${formatMsForError(curr.startMs)} is at or beyond the audio duration (${formatMsForError(durationMs)}).`,
      };
    }
    if (idx > 0 && rawCues[idx - 1].startMs === curr.startMs) {
      return {
        ok: false,
        lineNumber: curr.sourceLine,
        error: `Line ${curr.sourceLine}: Conflicting simultaneous lyric at ${formatMsForError(curr.startMs)} (same start time as line ${rawCues[idx - 1].sourceLine}).`,
      };
    }
  }

  const lines: LyricLine[] = rawCues.map((cue, idx) => {
    const maxEnd = idx + 1 < rawCues.length ? rawCues[idx + 1].startMs : durationMs;
    return {
      startMs: cue.startMs,
      endMs: Math.min(cue.endMs, maxEnd),
      text: cue.text,
    };
  });

  return {
    ok: true,
    format: 'srt',
    lines,
  };
}

/**
 * Auto-detects JSON, SRT, or LRC lyrics and validates against the decoded audio duration.
 * Plain text without timestamps receives an actionable error with examples of the supported formats.
 */
export function parseTimedLyrics(
  rawText: string,
  durationMs: number,
  fileNameHint?: string,
): LyricParseResult {
  const trimmed = rawText.replace(/^\uFEFF/, '').trim();
  if (!trimmed) {
    return {
      ok: false,
      showFormatExamples: true,
      error: 'Lyrics are empty. Upload or paste timed LRC, SRT, or v1 JSON lyrics.',
    };
  }

  const lowerName = fileNameHint?.toLowerCase() ?? '';
  if (lowerName.endsWith('.json') || trimmed.startsWith('{')) {
    return parseJsonLyrics(rawText, durationMs);
  }

  if (lowerName.endsWith('.srt') || SRT_ARROW_DETECT_REGEX.test(trimmed)) {
    return parseSrtLyrics(rawText, durationMs);
  }

  // Check whether there are any bracket tags at all
  TIME_TAG_EXTRACT_REGEX.lastIndex = 0;
  if (!TIME_TAG_EXTRACT_REGEX.test(trimmed)) {
    return {
      ok: false,
      showFormatExamples: true,
      error:
        'Plain text lyrics without timestamps are not supported because the game needs exact timing to cut before the hidden words. Use line-timed LRC, SRT, or word-timed JSON (see examples below).',
    };
  }

  return parseLrcLyrics(rawText, durationMs);
}

function formatMsForError(ms: number): string {
  const totalSec = ms / 1000;
  const mins = Math.floor(totalSec / 60);
  const secs = (totalSec % 60).toFixed(2).padStart(5, '0');
  return `${String(mins).padStart(2, '0')}:${secs}`;
}
