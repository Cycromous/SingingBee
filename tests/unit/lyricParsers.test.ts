import { describe, expect, it } from 'vitest';
import {
  parseJsonLyrics,
  parseLrcLyrics,
  parseSrtLyrics,
  parseTimedLyrics,
} from '../../src/library/lyricParsers';

describe('parseLrcLyrics', () => {
  it('parses [mm:ss], [mm:ss.xx], [mm:ss.xxx], CRLF, metadata, repeated tags, and positive offset', () => {
    const lrc = [
      '[ti:Test Song]',
      '[ar:Test Artist]',
      '[offset:500]',
      '[00:06][00:20.50]Repeated chorus line',
      '[00:12.400]Second line with milliseconds',
      '[00:25.00]',
      '',
    ].join('\r\n');

    const res = parseLrcLyrics(lrc, 30000);
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.metadata).toEqual({ title: 'Test Song', artist: 'Test Artist' });
    // Positive offset (+500) displays earlier => startMs reduced by 500ms
    expect(res.lines).toEqual([
      { startMs: 5500, endMs: 11900, text: 'Repeated chorus line' },
      { startMs: 11900, endMs: 20000, text: 'Second line with milliseconds' },
      { startMs: 20000, endMs: 30000, text: 'Repeated chorus line' },
    ]);
  });

  it('reports malformed time tags and simultaneous conflicting lines with line numbers', () => {
    const badTag = '[00:99.00]Invalid seconds';
    const res1 = parseLrcLyrics(badTag, 30000);
    expect(res1.ok).toBe(false);
    if (!res1.ok) {
      expect(res1.lineNumber).toBe(1);
      expect(res1.error).toMatch(/Line 1/i);
    }

    const conflict = '[00:10.00]Line A\n[00:10.00]Line B';
    const res2 = parseLrcLyrics(conflict, 30000);
    expect(res2.ok).toBe(false);
    if (!res2.ok) {
      expect(res2.lineNumber).toBe(2);
      expect(res2.error).toMatch(/simultaneous/i);
    }
  });

  it('ignores extended descriptive LRC metadata tags such as [la:en] and empty tags like [al:]', () => {
    const lrc = [
      '[ar:Marino]',
      '[ti:Greed (official lyric video)]',
      '[al:]',
      '[la:en]',
      '[by:lyrisync.ovokacho.com]',
      '',
      '[00:00.00]Greed, obsessed with the finest of things',
      '[00:01.00]He takes what he wants, his eyes glimmer in green',
    ].join('\n');

    const res = parseTimedLyrics(lrc, 60000, 'Marino_-_Greed_(official_lyric_video).lrc');
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.format).toBe('lrc');
    expect(res.metadata).toEqual({
      title: 'Greed (official lyric video)',
      artist: 'Marino',
    });
    expect(res.lines).toEqual([
      { startMs: 0, endMs: 1000, text: 'Greed, obsessed with the finest of things' },
      { startMs: 1000, endMs: 60000, text: 'He takes what he wants, his eyes glimmer in green' },
    ]);
  });

  it('rejects timestamps at or beyond decoded audio duration', () => {
    const lrc = '[00:10.00]Fits\n[00:35.00]Past end';
    const res = parseLrcLyrics(lrc, 30000);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.lineNumber).toBe(2);
      expect(res.error).toMatch(/duration/i);
    }
  });
});

describe('parseJsonLyrics', () => {
  it('validates word-timed JSON including Filipino words with hyphens and apostrophes', () => {
    const json = JSON.stringify({
      version: 1,
      lines: [
        {
          startMs: 11000,
          endMs: 13800,
          text: 'Sa umaga, tayo ay aawit.',
          words: [
            { from: 0, to: 2, startMs: 11000 },
            { from: 3, to: 8, startMs: 11400 },
            { from: 10, to: 14, startMs: 12400 },
            { from: 15, to: 17, startMs: 12800 },
            { from: 18, to: 23, startMs: 13000 },
          ],
        },
        {
          startMs: 21500,
          endMs: 24900,
          text: 'Sa pag-ibig, ako’y masaya!',
          words: [
            { from: 0, to: 2, startMs: 21500 },
            { from: 3, to: 11, startMs: 21900 },
            { from: 13, to: 18, startMs: 22800 },
            { from: 19, to: 25, startMs: 23500 },
          ],
        },
      ],
    });

    const res = parseJsonLyrics(json, 30000);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.lines).toHaveLength(2);
    expect(res.lines[1].text.slice(3, 11)).toBe('pag-ibig');
    expect(res.lines[1].text.slice(13, 18)).toBe('ako’y');
  });

  it('rejects invalid character ranges, incomplete word coverage, and mismatched duration', () => {
    const badRange = JSON.stringify({
      version: 1,
      lines: [
        {
          startMs: 6000,
          endMs: 9000,
          text: 'Hello world',
          words: [
            { from: 0, to: 4, startMs: 6000 }, // 'Hell' instead of 'Hello'
            { from: 6, to: 11, startMs: 7000 },
          ],
        },
      ],
    });
    const res1 = parseJsonLyrics(badRange, 20000);
    expect(res1.ok).toBe(false);
    if (!res1.ok) {
      expect(res1.lineNumber).toBe(1);
      expect(res1.error).toMatch(/whole word/i);
    }

    const partialCoverage = JSON.stringify({
      version: 1,
      lines: [
        {
          startMs: 6000,
          endMs: 9000,
          text: 'One two three',
          words: [{ from: 0, to: 3, startMs: 6000 }],
        },
      ],
    });
    expect(parseJsonLyrics(partialCoverage, 20000).ok).toBe(false);

    const pastDuration = JSON.stringify({
      version: 1,
      lines: [{ startMs: 6000, endMs: 25000, text: 'Too long' }],
    });
    const res3 = parseJsonLyrics(pastDuration, 20000);
    expect(res3.ok).toBe(false);
    if (!res3.ok) expect(res3.error).toMatch(/duration/i);
  });

  it('gives an actionable error with format examples for plain untimed text', () => {
    const res = parseTimedLyrics('Just plain lyrics\nWithout any timestamps', 30000);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.showFormatExamples).toBe(true);
      expect(res.error).toMatch(/timestamps/i);
    }
  });
});

describe('parseSrtLyrics', () => {
  it('parses standard SRT with BOM, CRLF, multi-line cues, inline tags, dot decimals, and preserves gaps', () => {
    const srt = [
      '\uFEFF1',
      '00:00:06,000 --> 00:00:10,500',
      '<i>Softly the rain taps</i>',
      'on the window pane',
      '',
      '2',
      '00:00:15.500 --> 00:00:22.000',
      '{\\an8}We hum the melody again and again',
      '',
      '3',
      '00:00:24,000 --> 00:00:25,000',
      '<i></i>',
      '',
      '00:00:25,000 --> 00:00:31,500',
      'Waiting for the chorus in the quiet room',
      '',
    ].join('\r\n');

    const res = parseSrtLyrics(srt, 30000);
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.format).toBe('srt');
    expect(res.lines).toEqual([
      { startMs: 6000, endMs: 10500, text: 'Softly the rain taps on the window pane' },
      { startMs: 15500, endMs: 22000, text: 'We hum the melody again and again' },
      { startMs: 25000, endMs: 30000, text: 'Waiting for the chorus in the quiet room' },
    ]);
  });

  it('auto-detects SRT via filename hint and pasted content even when lyrics include brackets', () => {
    const srtWithBrackets = [
      '1',
      '00:00:05,000 --> 00:00:09,000',
      '[Chorus] Singing in the rain',
      '',
      '2',
      '00:00:09,000 --> 00:00:14,000',
      'Dancing down the street',
    ].join('\n');

    const fromPaste = parseTimedLyrics(srtWithBrackets, 20000);
    expect(fromPaste.ok).toBe(true);
    if (fromPaste.ok) {
      expect(fromPaste.format).toBe('srt');
      expect(fromPaste.lines).toHaveLength(2);
      expect(fromPaste.lines[0].text).toBe('[Chorus] Singing in the rain');
    }

    const fromFile = parseTimedLyrics(srtWithBrackets, 20000, 'song.srt');
    expect(fromFile.ok).toBe(true);
    if (fromFile.ok) {
      expect(fromFile.format).toBe('srt');
    }
  });

  it('clamps overlapping cue ends to the next cue start and rejects simultaneous starts', () => {
    const overlapping = [
      '1',
      '00:00:05,000 --> 00:00:11,000',
      'First line',
      '',
      '2',
      '00:00:10,000 --> 00:00:15,000',
      'Second line',
    ].join('\n');

    const res = parseSrtLyrics(overlapping, 20000);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.lines).toEqual([
        { startMs: 5000, endMs: 10000, text: 'First line' },
        { startMs: 10000, endMs: 15000, text: 'Second line' },
      ]);
    }

    const simultaneous = [
      '1',
      '00:00:10,000 --> 00:00:12,000',
      'Line A',
      '',
      '2',
      '00:00:10,000 --> 00:00:14,000',
      'Line B',
    ].join('\n');

    const res2 = parseSrtLyrics(simultaneous, 20000);
    expect(res2.ok).toBe(false);
    if (!res2.ok) {
      expect(res2.lineNumber).toBe(6);
      expect(res2.error).toMatch(/simultaneous/i);
    }
  });

  it('reports malformed timestamps, reversed ranges, and starts beyond duration with line numbers', () => {
    const badTimestamp = '1\n00:00:99,000 --> 00:01:02,000\nBad seconds';
    const res1 = parseSrtLyrics(badTimestamp, 90000);
    expect(res1.ok).toBe(false);
    if (!res1.ok) {
      expect(res1.lineNumber).toBe(2);
      expect(res1.error).toMatch(/Line 2/i);
    }

    const reversed = '1\n00:00:12,000 --> 00:00:10,000\nReversed';
    const res2 = parseSrtLyrics(reversed, 30000);
    expect(res2.ok).toBe(false);
    if (!res2.ok) {
      expect(res2.lineNumber).toBe(2);
      expect(res2.error).toMatch(/greater than start/i);
    }

    const pastDuration = '1\n00:00:35,000 --> 00:00:40,000\nPast end';
    const res3 = parseSrtLyrics(pastDuration, 30000);
    expect(res3.ok).toBe(false);
    if (!res3.ok) {
      expect(res3.lineNumber).toBe(2);
      expect(res3.error).toMatch(/duration/i);
    }
  });
});
