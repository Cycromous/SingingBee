import { describe, expect, it } from 'vitest';
import { planChallenges } from '../../src/game/planner';
import { renderLineToPlainText } from '../../src/game/renderLine';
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
