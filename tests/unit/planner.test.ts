import { describe, expect, it } from 'vitest';
import {
  getManualEligibleLineIndices,
  planChallenges,
  planManualChallenges,
} from '../../src/game/planner';
import {
  buildLineSegments,
  buildLineSegmentsFromMasks,
  indexLineMasksByLineIndex,
  renderLineMasksToPlainText,
  renderLineToPlainText,
} from '../../src/game/renderLine';
import { parseLrcLyrics } from '../../src/library/lyricParsers';
import { BUILT_IN_DEMO_SONG } from '../../src/songs/demoSong';
import { LyricLine } from '../../src/songs/types';

describe('planChallenges', () => {
  it('is deterministic for the same seed and preserves punctuation, pag-ibig, and ako’y', () => {
    const planA = planChallenges(BUILT_IN_DEMO_SONG.lines, { seed: 42, requestedCount: 3 });
    const planB = planChallenges(BUILT_IN_DEMO_SONG.lines, { seed: 42, requestedCount: 3 });

    expect(planA).toEqual(planB);
    expect(planA.challenges).toHaveLength(3);

    // Every cut must be >= 5000ms and spaced >= 8000ms apart
    for (let i = 0; i < planA.challenges.length; i += 1) {
      expect(planA.challenges[i].cutAtMs).toBeGreaterThanOrEqual(5000);
      if (i > 0) {
        expect(planA.challenges[i].cutAtMs - planA.challenges[i - 1].cutAtMs).toBeGreaterThanOrEqual(
          8000,
        );
      }
      const line = BUILT_IN_DEMO_SONG.lines[planA.challenges[i].lineIndex];
      // Masked text must never contain the answer text
      const masked = renderLineToPlainText(line, planA.challenges[i], false);
      expect(masked).toContain('____');
      // Revealed text must match the EXACT original line verbatim
      const revealed = renderLineToPlainText(line, planA.challenges[i], true);
      expect(revealed).toBe(line.text);
    }
  });

  it('beats greedy selection on a layout where picking the middle cue would discard two compatible outer cues', () => {
    const lines: LyricLine[] = [
      { startMs: 10000, endMs: 12000, text: 'First outer cue' },
      { startMs: 14000, endMs: 16000, text: 'Middle trap cue' },
      { startMs: 19000, endMs: 21000, text: 'Second outer cue' },
    ];

    // Across many seeds, planner must ALWAYS pick 2 cues ([10000, 19000]), never just [14000]
    for (let seed = 1; seed <= 50; seed += 1) {
      const plan = planChallenges(lines, { seed, requestedCount: 3 });
      expect(plan.challenges).toHaveLength(2);
      expect(plan.challenges.map((c) => c.cutAtMs)).toEqual([10000, 19000]);
    }
  });

  it('excludes first 5 seconds, instrumental markers, and returns reduced count or 0 when sparse', () => {
    const lines: LyricLine[] = [
      { startMs: 1000, endMs: 4000, text: 'Too early' },
      { startMs: 6000, endMs: 8000, text: '[Instrumental]' },
      { startMs: 10000, endMs: 12000, text: '♪' },
      { startMs: 14000, endMs: 16500, text: 'Only eligible line' },
    ];

    const plan = planChallenges(lines, { seed: 7, requestedCount: 3 });
    expect(plan.challenges).toHaveLength(1);
    expect(plan.challenges[0].mode).toBe('whole-line');
    expect(plan.challenges[0].cutAtMs).toBe(14000);

    const emptyPlan = planChallenges([{ startMs: 1000, endMs: 4000, text: 'Intro only' }], {
      seed: 7,
      requestedCount: 3,
    });
    expect(emptyPlan.challenges).toHaveLength(0);
  });

  it('uses whole-line mode for single-word lines even when word timing is present', () => {
    const lines: LyricLine[] = [
      {
        startMs: 10000,
        endMs: 12000,
        text: 'Aawit!',
        words: [{ from: 0, to: 5, startMs: 10000 }],
      },
    ];
    const plan = planChallenges(lines, { seed: 9, requestedCount: 1 });
    expect(plan.challenges).toHaveLength(1);
    expect(plan.challenges[0].mode).toBe('whole-line');
  });
});

describe('planManualChallenges', () => {
  const eveningRainLrc = `[ti:Evening Rain]
[ar:Fill the Chorus Studio]
[offset:0]
[00:06.00]Softly the rain taps on the window pane
[00:15.50]We hum the melody again and again
[00:25.00]Waiting for the chorus in the quiet room`;

  it('compiles the Evening Rain rehearsal timestamps for -100, 0, and +100 ms offsets', () => {
    const parsed = parseLrcLyrics(eveningRainLrc, 32000);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.lines).toHaveLength(3);

    const early = planManualChallenges(parsed.lines, 32000, [{ lineIndex: 1, offsetMs: -100 }]);
    expect(early.ok).toBe(true);
    if (!early.ok) return;
    expect(early.challenges).toHaveLength(1);
    expect(early.challenges[0]).toMatchObject({
      lineIndex: 1,
      mode: 'whole-line',
      cutAtMs: 15400,
      lineStartMs: 15500,
      lineEndMs: 25000,
      hiddenWordRanges: [],
      answerText: 'We hum the melody again and again',
      clueLineIndex: 0,
    });
    expect(Object.isFrozen(early.challenges)).toBe(true);
    expect(Object.isFrozen(early.challenges[0])).toBe(true);

    const exact = planManualChallenges(parsed.lines, 32000, [{ lineIndex: 1, offsetMs: 0 }]);
    expect(exact.ok).toBe(true);
    if (!exact.ok) return;
    expect(exact.challenges[0].cutAtMs).toBe(15500);
    expect(exact.challenges[0].lineStartMs).toBe(15500);

    const late = planManualChallenges(parsed.lines, 32000, [{ lineIndex: 1, offsetMs: 100 }]);
    expect(late.ok).toBe(true);
    if (!late.ok) return;
    expect(late.challenges[0].cutAtMs).toBe(15600);
    expect(late.challenges[0].lineStartMs).toBe(15500);
    expect(late.challenges[0].clueLineIndex).toBe(0);
  });

  it('supports selecting only one occurrence of a repeated LRC lyric and applies LRC offset once', () => {
    const lrcWithRepeatAndOffset = `[offset:200]
[00:05.00]Verse one
[00:10.00][00:20.00]Repeated chorus line
[00:28.00]Outro line`;

    // Positive LRC offset shifts earlier by 200ms once: 10000 -> 9800, 20000 -> 19800
    const parsed = parseLrcLyrics(lrcWithRepeatAndOffset, 35000);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.lines.map((l) => l.startMs)).toEqual([4800, 9800, 19800, 27800]);

    // Pick only the second chorus occurrence (index 2) with -100ms adjustment
    const result = planManualChallenges(parsed.lines, 35000, [{ lineIndex: 2, offsetMs: -100 }]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.challenges).toHaveLength(1);
    expect(result.challenges[0].lineIndex).toBe(2);
    expect(result.challenges[0].lineStartMs).toBe(19800);
    expect(result.challenges[0].cutAtMs).toBe(19700);
    expect(result.challenges[0].answerText).toBe('Repeated chorus line');
    expect(result.challenges[0].clueLineIndex).toBe(1);
  });

  it('allows a first cut at 0 ms and adjacent picks inside 8 seconds, sorted chronologically', () => {
    const lines: LyricLine[] = [
      { startMs: 100, endMs: 2500, text: 'Opening line at 100ms' },
      { startMs: 3000, endMs: 5500, text: 'Adjacent second line' },
      { startMs: 6000, endMs: 9000, text: 'Adjacent third line' },
    ];

    // Pass picks out of order; planner sorts by original occurrence / chronological order
    const result = planManualChallenges(lines, 10000, [
      { lineIndex: 1, offsetMs: 0 },
      { lineIndex: 0, offsetMs: -100 },
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.challenges.map((c) => c.lineIndex)).toEqual([0, 1]);
    expect(result.challenges[0].cutAtMs).toBe(0);
    expect(result.challenges[0].clueLineIndex).toBeNull();
    expect(result.challenges[1].cutAtMs).toBe(3000);
    expect(result.challenges[1].clueLineIndex).toBe(0);
  });

  it('resolves clue to an earlier sung line whose start is reached at an early cut', () => {
    const lines: LyricLine[] = [
      { startMs: 2000, endMs: 5000, text: 'Reached earlier line' },
      { startMs: 5950, endMs: 6000, text: 'Unreached tiny pickup' },
      { startMs: 6000, endMs: 9000, text: 'Target line' },
    ];
    const result = planManualChallenges(lines, 12000, [{ lineIndex: 2, offsetMs: -100 }]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // cutAtMs = 5900 < 5950, so line 1 has not started yet; clue must be line 0
    expect(result.challenges[0].cutAtMs).toBe(5900);
    expect(result.challenges[0].clueLineIndex).toBe(0);
  });

  it('rejects out-of-bounds cuts, equal/reversed cuts, empty, duplicate, invalid, ineligible, and unsupported offsets', () => {
    const lines: LyricLine[] = [
      { startMs: 50, endMs: 120, text: 'Very early short line' },
      { startMs: 120, endMs: 200, text: 'Immediate next line' },
      { startMs: 1000, endMs: 2000, text: '[Instrumental]' },
      {
        startMs: 3000,
        endMs: 5000,
        text: 'Word timed line',
        words: [
          { from: 0, to: 4, startMs: 3000 },
          { from: 5, to: 10, startMs: 3500 },
          { from: 11, to: 15, startMs: 4000 },
        ],
      },
      { startMs: 9950, endMs: 10000, text: 'Tail line near duration end' },
    ];

    // All non-instrumental sung rows (both line-timed and word-timed) are manual-eligible
    expect(getManualEligibleLineIndices(lines)).toEqual([0, 1, 3, 4]);
    expect(getManualEligibleLineIndices(BUILT_IN_DEMO_SONG.lines)).toEqual([0, 1, 2, 3]);

    // Empty selection
    const empty = planManualChallenges(lines, 10000, []);
    expect(empty.ok).toBe(false);
    expect(empty.issues[0].code).toBe('empty-selection');

    // Negative cutAtMs (< 0)
    const beforeZero = planManualChallenges(lines, 10000, [{ lineIndex: 0, offsetMs: -100 }]);
    expect(beforeZero.ok).toBe(false);
    expect(beforeZero.issues.some((i) => i.lineIndex === 0 && i.code === 'out-of-bounds-cut')).toBe(true);

    // cutAtMs >= line.endMs
    const pastLineEnd = planManualChallenges(lines, 10000, [{ lineIndex: 0, offsetMs: 100 }]);
    expect(pastLineEnd.ok).toBe(false);
    expect(pastLineEnd.issues.some((i) => i.lineIndex === 0 && i.code === 'out-of-bounds-cut')).toBe(true);

    // cutAtMs >= durationMs
    const pastDuration = planManualChallenges(lines, 10000, [{ lineIndex: 4, offsetMs: 100 }]);
    expect(pastDuration.ok).toBe(false);
    expect(pastDuration.issues.some((i) => i.lineIndex === 4 && i.code === 'out-of-bounds-cut')).toBe(true);

    // Equal effective cuts (line 0 @ 1000 + 100 = 1100, line 1 @ 1200 - 100 = 1100)
    const tightLines: LyricLine[] = [
      { startMs: 1000, endMs: 1200, text: 'Line A' },
      { startMs: 1200, endMs: 2500, text: 'Line B' },
    ];
    const equalCuts = planManualChallenges(tightLines, 5000, [
      { lineIndex: 0, offsetMs: 100 },
      { lineIndex: 1, offsetMs: -100 },
    ]);
    expect(equalCuts.ok).toBe(false);
    expect(equalCuts.issues.filter((i) => i.code === 'timing-collision').map((i) => i.lineIndex)).toEqual([0, 1]);

    // Reversed effective cuts (line 0 @ 1000 + 100 = 1100, line 1 @ 1150 - 100 = 1050)
    const closerLines: LyricLine[] = [
      { startMs: 1000, endMs: 1150, text: 'Line A' },
      { startMs: 1150, endMs: 2500, text: 'Line B' },
    ];
    const reversedCuts = planManualChallenges(closerLines, 5000, [
      { lineIndex: 0, offsetMs: 100 },
      { lineIndex: 1, offsetMs: -100 },
    ]);
    expect(reversedCuts.ok).toBe(false);
    expect(reversedCuts.issues.filter((i) => i.code === 'timing-collision').map((i) => i.lineIndex)).toEqual([0, 1]);

    // Duplicate, invalid index, ineligible rows, unsupported offset
    const badPicks = planManualChallenges(lines, 10000, [
      { lineIndex: 1, offsetMs: 0 },
      { lineIndex: 1, offsetMs: 0 },
      { lineIndex: 99, offsetMs: 0 },
      { lineIndex: 2, offsetMs: 0 },
      { lineIndex: 4, offsetMs: 50 },
    ]);
    expect(badPicks.ok).toBe(false);
    expect(badPicks.issues.map((i) => i.code)).toEqual(
      expect.arrayContaining([
        'duplicate-line-index',
        'invalid-line-index',
        'ineligible-line',
        'unsupported-offset',
      ]),
    );
  });

  it('compiles two independent stops on the same line of the Sa Umaga demo and masks each independently', () => {
    // Line 1: "Sa umaga, tayo ay aawit."
    // words: 0=Sa(11000), 1=umaga(11400), 2=tayo(12400), 3=ay(12800), 4=aawit(13000)
    const result = planManualChallenges(BUILT_IN_DEMO_SONG.lines, BUILT_IN_DEMO_SONG.durationMs, [
      { kind: 'word-span', lineIndex: 1, startWordIndex: 3, endWordIndex: 4 }, // out-of-order input
      { kind: 'word-span', lineIndex: 1, startWordIndex: 1, endWordIndex: 1 },
    ]);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.challenges).toHaveLength(2);
    expect(result.challenges[0].id).not.toBe(result.challenges[1].id);
    expect(result.challenges[0]).toMatchObject({
      lineIndex: 1,
      mode: 'word-span',
      cutAtMs: 11400,
      answerText: 'umaga',
      hiddenWordRanges: [{ from: 3, to: 8 }],
    });
    expect(result.challenges[1]).toMatchObject({
      lineIndex: 1,
      mode: 'word-span',
      cutAtMs: 12800,
      answerText: 'ay aawit',
      hiddenWordRanges: [
        { from: 15, to: 17 },
        { from: 18, to: 23 },
      ],
    });

    const line = BUILT_IN_DEMO_SONG.lines[1];

    // Before first reveal: both selections masked in text and ARIA
    const segsBefore = buildLineSegments(line, result.challenges, new Set());
    const textBefore = segsBefore.map((s) => s.text).join('');
    const ariaBefore = segsBefore.map((s) => s.ariaLabel ?? '').join(' ');
    expect(textBefore).toBe('Sa ____, tayo ____ ____.');
    expect(textBefore).not.toContain('umaga');
    expect(textBefore).not.toContain('ay aawit');
    expect(textBefore).not.toContain('aawit');
    expect(ariaBefore).not.toContain('umaga');
    expect(ariaBefore).not.toContain('aawit');

    // After revealing first blank ("umaga"): second blank ("ay aawit") remains masked
    const textMid = renderLineToPlainText(
      line,
      result.challenges,
      new Set([result.challenges[0].id]),
    );
    expect(textMid).toBe('Sa umaga, tayo ____ ____.');

    // After revealing both: exact original display line
    const textAfter = renderLineToPlainText(
      line,
      result.challenges,
      new Set([result.challenges[0].id, result.challenges[1].id]),
    );
    expect(textAfter).toBe(line.text);
  });

  it('supports adjacent separate stops, phrases longer than 3 words, early cuts, whole-line on word-timed lines, and rejects overlaps/invalid word indices', () => {
    // Adjacent separate stops, early cut (< 5000 ms), phrase of 4 words, and whole-line on word-timed song
    const valid = planManualChallenges(BUILT_IN_DEMO_SONG.lines, BUILT_IN_DEMO_SONG.durationMs, [
      { kind: 'word-span', lineIndex: 0, startWordIndex: 0, endWordIndex: 3 }, // 4 words at 1200 ms
      { kind: 'word-span', lineIndex: 0, startWordIndex: 4, endWordIndex: 5 }, // adjacent stop at 3300 ms
      { kind: 'whole-line', lineIndex: 2, offsetMs: -100 }, // whole-line on word-timed line
    ]);
    expect(valid.ok).toBe(true);
    if (!valid.ok) return;
    expect(valid.challenges.map((c) => c.cutAtMs)).toEqual([1200, 3300, 21400]);
    expect(valid.challenges[0].hiddenWordRanges).toHaveLength(4);
    expect(valid.challenges[2].mode).toBe('whole-line');

    // Reject overlapping word-span ranges
    const overlap = planManualChallenges(BUILT_IN_DEMO_SONG.lines, BUILT_IN_DEMO_SONG.durationMs, [
      { kind: 'word-span', lineIndex: 1, startWordIndex: 1, endWordIndex: 3 },
      { kind: 'word-span', lineIndex: 1, startWordIndex: 3, endWordIndex: 4 },
    ]);
    expect(overlap.ok).toBe(false);
    expect(overlap.issues.some((i) => i.code === 'overlapping-range')).toBe(true);

    // Reject whole-line combined with word-span on same occurrence
    const combined = planManualChallenges(BUILT_IN_DEMO_SONG.lines, BUILT_IN_DEMO_SONG.durationMs, [
      { kind: 'whole-line', lineIndex: 1, offsetMs: 0 },
      { kind: 'word-span', lineIndex: 1, startWordIndex: 1, endWordIndex: 1 },
    ]);
    expect(combined.ok).toBe(false);
    expect(combined.issues.some((i) => i.code === 'overlapping-range')).toBe(true);

    // Reject invalid word indices and word-span on line-only occurrence
    const mixedLines: LyricLine[] = [
      { startMs: 1000, endMs: 3000, text: 'Line timed only' },
      BUILT_IN_DEMO_SONG.lines[1],
    ];
    const invalidWords = planManualChallenges(mixedLines, 38000, [
      { kind: 'word-span', lineIndex: 0, startWordIndex: 0, endWordIndex: 0 },
      { kind: 'word-span', lineIndex: 1, startWordIndex: 3, endWordIndex: 2 },
      { kind: 'word-span', lineIndex: 1, startWordIndex: 0, endWordIndex: 99 },
    ]);
    expect(invalidWords.ok).toBe(false);
    expect(invalidWords.issues.map((i) => i.code)).toEqual(
      expect.arrayContaining(['missing-word-timing', 'invalid-word-index']),
    );
  });

  it('compiles range picks: single word, adjacent separate words, whole cue, multi-line passage with interior cue, backwards selection, and repeated occurrence', () => {
    // 1) Demo passage from "ay" on line 1 (word 3) through "ako’y" on line 2 (word 2)
    // Also test backwards selection (end before start) -> normalized into song order
    const demoPassage = planManualChallenges(
      BUILT_IN_DEMO_SONG.lines,
      BUILT_IN_DEMO_SONG.durationMs,
      [
        {
          kind: 'range',
          start: { kind: 'word', lineIndex: 2, wordIndex: 2 },
          end: { kind: 'word', lineIndex: 1, wordIndex: 3 },
        },
      ],
    );
    expect(demoPassage.ok).toBe(true);
    if (!demoPassage.ok) return;
    expect(demoPassage.challenges).toHaveLength(1);
    const passage = demoPassage.challenges[0];
    expect(passage.lineIndex).toBe(1);
    expect(passage.cutAtMs).toBe(12800);
    expect(passage.mode).toBe('word-span');
    expect(passage.clueLineIndex).toBe(0);
    expect(passage.lineMasks).toEqual([
      {
        lineIndex: 1,
        mode: 'word-span',
        hiddenWordRanges: [
          { from: 15, to: 17 },
          { from: 18, to: 23 },
        ],
      },
      {
        lineIndex: 2,
        mode: 'word-span',
        hiddenWordRanges: [
          { from: 0, to: 2 },
          { from: 3, to: 11 },
          { from: 13, to: 18 },
        ],
      },
    ]);

    // 2) Single word + two separately committed adjacent words + whole cue
    const singleAndAdjacent = planManualChallenges(
      BUILT_IN_DEMO_SONG.lines,
      BUILT_IN_DEMO_SONG.durationMs,
      [
        {
          kind: 'range',
          start: { kind: 'word', lineIndex: 1, wordIndex: 1 },
          end: { kind: 'word', lineIndex: 1, wordIndex: 1 },
        },
        {
          kind: 'range',
          start: { kind: 'word', lineIndex: 1, wordIndex: 2 },
          end: { kind: 'word', lineIndex: 1, wordIndex: 2 },
        },
        {
          kind: 'range',
          start: { kind: 'line', lineIndex: 3 },
          end: { kind: 'line', lineIndex: 3 },
          offsetMs: -100,
        },
      ],
    );
    expect(singleAndAdjacent.ok).toBe(true);
    if (!singleAndAdjacent.ok) return;
    expect(singleAndAdjacent.challenges.map((c) => c.cutAtMs)).toEqual([11400, 12400, 32400]);
    expect(singleAndAdjacent.challenges[2].mode).toBe('whole-line');
    expect(singleAndAdjacent.challenges[2].lineMasks).toEqual([
      { lineIndex: 3, mode: 'whole-line', hiddenWordRanges: [] },
    ]);

    // 3) Partial first and last cue with a complete interior sung cue AND an interior instrumental cue
    const mixedWithInstrumental: LyricLine[] = [
      BUILT_IN_DEMO_SONG.lines[0],
      BUILT_IN_DEMO_SONG.lines[1], // word-timed
      { startMs: 14000, endMs: 16000, text: '[Instrumental]' },
      { startMs: 16500, endMs: 20500, text: 'Line-timed interior bridge line' },
      BUILT_IN_DEMO_SONG.lines[2], // word-timed
      { startMs: 26000, endMs: 29000, text: 'Sa pag-ibig, ako’y laging masaya.' }, // repeated text
    ];
    const spanned = planManualChallenges(mixedWithInstrumental, 38000, [
      {
        kind: 'range',
        start: { kind: 'word', lineIndex: 1, wordIndex: 3 },
        end: { kind: 'word', lineIndex: 4, wordIndex: 1 },
      },
    ]);
    expect(spanned.ok).toBe(true);
    if (!spanned.ok) return;
    expect(spanned.challenges).toHaveLength(1);
    expect(spanned.challenges[0].cutAtMs).toBe(12800);
    // Instrumental line 2 is skipped; interior line-timed line 3 is covered in full; repeated line 5 is untouched
    expect(spanned.challenges[0].lineMasks?.map((m) => [m.lineIndex, m.mode])).toEqual([
      [1, 'word-span'],
      [3, 'whole-line'],
      [4, 'word-span'],
    ]);

    // 4) Repeated occurrence: picking only line 5 leaves line 4 untouched
    const repeatOnly = planManualChallenges(mixedWithInstrumental, 38000, [
      {
        kind: 'range',
        start: { kind: 'line', lineIndex: 5 },
        end: { kind: 'line', lineIndex: 5 },
      },
    ]);
    expect(repeatOnly.ok).toBe(true);
    if (!repeatOnly.ok) return;
    expect(repeatOnly.challenges[0].lineMasks).toEqual([
      { lineIndex: 5, mode: 'whole-line', hiddenWordRanges: [] },
    ]);
  });

  it('rejects invalid range endpoints, overlaps across passages, and non-zero offset on word starts', () => {
    const mixedLines: LyricLine[] = [
      { startMs: 1000, endMs: 3000, text: '[Instrumental]' },
      { startMs: 4000, endMs: 7000, text: 'Line timed only cue' },
      BUILT_IN_DEMO_SONG.lines[1],
      BUILT_IN_DEMO_SONG.lines[2],
    ];

    // Instrumental endpoint rejected
    const inst = planManualChallenges(mixedLines, 38000, [
      {
        kind: 'range',
        start: { kind: 'line', lineIndex: 0 },
        end: { kind: 'line', lineIndex: 1 },
      },
    ]);
    expect(inst.ok).toBe(false);
    expect(inst.issues.some((i) => i.lineIndex === 0 && i.code === 'ineligible-line')).toBe(true);

    // Word endpoint on line-timed cue rejected
    const missingTiming = planManualChallenges(mixedLines, 38000, [
      {
        kind: 'range',
        start: { kind: 'word', lineIndex: 1, wordIndex: 0 },
        end: { kind: 'word', lineIndex: 2, wordIndex: 1 },
      },
    ]);
    expect(missingTiming.ok).toBe(false);
    expect(
      missingTiming.issues.some((i) => i.lineIndex === 1 && i.code === 'missing-word-timing'),
    ).toBe(true);

    // Non-zero offset on word-start range rejected
    const badOffset = planManualChallenges(mixedLines, 38000, [
      {
        kind: 'range',
        start: { kind: 'word', lineIndex: 2, wordIndex: 1 },
        end: { kind: 'word', lineIndex: 2, wordIndex: 2 },
        offsetMs: -100,
      },
    ]);
    expect(badOffset.ok).toBe(false);
    expect(badOffset.issues.some((i) => i.code === 'unsupported-offset')).toBe(true);

    // Multi-line passage overlapping an interior saved block identifies conflicting line
    const overlap = planManualChallenges(mixedLines, 38000, [
      {
        kind: 'range',
        start: { kind: 'word', lineIndex: 2, wordIndex: 1 },
        end: { kind: 'word', lineIndex: 2, wordIndex: 1 },
      },
      {
        kind: 'range',
        start: { kind: 'line', lineIndex: 1 },
        end: { kind: 'line', lineIndex: 3 },
      },
    ]);
    expect(overlap.ok).toBe(false);
    expect(overlap.issues.some((i) => i.lineIndex === 2 && i.code === 'overlapping-range')).toBe(
      true,
    );
  });

  it('renders multi-line masks, boundary punctuation, UTF-16 offsets with supplementary characters, and two blocks sharing a passage boundary', () => {
    // 1) Supplementary Unicode character (surrogate pair, length 2 in UTF-16) preceding a selected word
    const emojiLine: LyricLine = {
      startMs: 5000,
      endMs: 9000,
      text: '🌟 Sa pag-ibig, ako’y masaya!',
      words: [
        { from: 3, to: 5, startMs: 5000 }, // Sa
        { from: 6, to: 14, startMs: 5600 }, // pag-ibig
        { from: 16, to: 21, startMs: 6500 }, // ako’y
        { from: 22, to: 28, startMs: 7400 }, // masaya
      ],
    };
    const emojiPlan = planManualChallenges([emojiLine], 15000, [
      {
        kind: 'range',
        start: { kind: 'word', lineIndex: 0, wordIndex: 1 },
        end: { kind: 'word', lineIndex: 0, wordIndex: 2 },
      },
    ]);
    expect(emojiPlan.ok).toBe(true);
    if (!emojiPlan.ok) return;
    const emojiMasks = indexLineMasksByLineIndex(emojiPlan.challenges);
    const maskedEmojiSegs = buildLineSegmentsFromMasks(emojiLine, emojiMasks.get(0), new Set());
    expect(maskedEmojiSegs.map((s) => s.text).join('')).toBe('🌟 Sa ____, ____ masaya!');
    expect(maskedEmojiSegs.map((s) => s.ariaLabel ?? '').join(' ')).not.toContain('pag-ibig');
    expect(maskedEmojiSegs.map((s) => s.ariaLabel ?? '').join(' ')).not.toContain('ako’y');
    expect(
      renderLineMasksToPlainText(emojiLine, emojiMasks.get(0), new Set([emojiPlan.challenges[0].id])),
    ).toBe(emojiLine.text);

    // 2) Two blocks sharing line 2 on opposite sides of a passage boundary:
    // Block 1: passage from line 1 "ay" (w3) through line 2 "ako’y" (w2)
    // Block 2: line 2 "laging" (w3) through "masaya" (w4)
    const boundaryPlan = planManualChallenges(
      BUILT_IN_DEMO_SONG.lines,
      BUILT_IN_DEMO_SONG.durationMs,
      [
        {
          kind: 'range',
          start: { kind: 'word', lineIndex: 1, wordIndex: 3 },
          end: { kind: 'word', lineIndex: 2, wordIndex: 2 },
        },
        {
          kind: 'range',
          start: { kind: 'word', lineIndex: 2, wordIndex: 3 },
          end: { kind: 'word', lineIndex: 2, wordIndex: 4 },
        },
      ],
    );
    expect(boundaryPlan.ok).toBe(true);
    if (!boundaryPlan.ok) return;
    expect(boundaryPlan.challenges).toHaveLength(2);
    const [passageChallenge, tailChallenge] = boundaryPlan.challenges;
    const maskMap = indexLineMasksByLineIndex(boundaryPlan.challenges);

    const line1 = BUILT_IN_DEMO_SONG.lines[1];
    const line2 = BUILT_IN_DEMO_SONG.lines[2];

    // Before any reveal: both current and previous-line rendering conceal both blocks
    expect(renderLineMasksToPlainText(line1, maskMap.get(1), new Set())).toBe(
      'Sa umaga, tayo ____ ____.',
    );
    expect(renderLineMasksToPlainText(line2, maskMap.get(2), new Set())).toBe(
      '____ ____, ____ ____ ____.',
    );

    // After revealing passageChallenge ONLY:
    // line 1 (now previous/clue line when line 2 is active) is fully revealed,
    // line 2 reveals "Sa pag-ibig, ako’y" while "laging masaya" stays masked!
    const afterPassageRevealed = new Set([passageChallenge.id]);
    expect(renderLineMasksToPlainText(line1, maskMap.get(1), afterPassageRevealed)).toBe(
      line1.text,
    );
    const line2MidSegs = buildLineSegmentsFromMasks(line2, maskMap.get(2), afterPassageRevealed);
    expect(line2MidSegs.map((s) => s.text).join('')).toBe('Sa pag-ibig, ako’y ____ ____.');
    expect(line2MidSegs.map((s) => s.ariaLabel ?? '').join(' ')).not.toContain('laging');
    expect(line2MidSegs.map((s) => s.ariaLabel ?? '').join(' ')).not.toContain('masaya');

    // After revealing tailChallenge as well: exact original display text
    const afterBoth = new Set([passageChallenge.id, tailChallenge.id]);
    expect(renderLineMasksToPlainText(line2, maskMap.get(2), afterBoth)).toBe(line2.text);
  });
});
