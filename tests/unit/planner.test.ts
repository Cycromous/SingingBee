import { describe, expect, it } from 'vitest';
import {
  getManualEligibleLineIndices,
  planChallenges,
  planManualChallenges,
} from '../../src/game/planner';
import { renderLineToPlainText } from '../../src/game/renderLine';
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

    // Only line-timed sung rows are manual-eligible
    expect(getManualEligibleLineIndices(lines)).toEqual([0, 1, 4]);
    expect(getManualEligibleLineIndices(BUILT_IN_DEMO_SONG.lines)).toEqual([]);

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
      { lineIndex: 3, offsetMs: 0 },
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
});
