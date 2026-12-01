import { describe, expect, it } from 'vitest';
import { planManualChallenges } from '../../src/game/planner';
import { renderLineToPlainText } from '../../src/game/renderLine';
import { selectStageLines } from '../../src/game/stageLines';
import { LyricLine } from '../../src/songs/types';

const EVENING_RAIN_LINES: LyricLine[] = [
  { startMs: 6000, endMs: 15500, text: 'Softly the rain taps on the window pane' },
  { startMs: 15500, endMs: 25000, text: 'We hum the melody again and again' },
  { startMs: 25000, endMs: 32000, text: 'Waiting for the chorus in the quiet room' },
];

describe('selectStageLines', () => {
  it('handles early (-100 ms) nudge across start-101, start-100, start-1, start, start+99, start+100 including pause/retry', () => {
    const plan = planManualChallenges(EVENING_RAIN_LINES, 32000, [{ lineIndex: 1, offsetMs: -100 }]);
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    const challenge = plan.challenges[0]; // cutAtMs = 15400, lineStartMs = 15500

    // start - 101 (15399): still on line 0, line 1 not yet shown
    expect(
      selectStageLines({
        lines: EVENING_RAIN_LINES,
        currentTimeMs: 15399,
        phase: 'playing',
        activeChallenge: null,
        lastRevealedChallenge: null,
      }),
    ).toEqual({ current: 0, previous: null });

    // start - 100 (15400) while guessing: pins line 1 (masked) + clue line 0
    const atEarlyCut = selectStageLines({
      lines: EVENING_RAIN_LINES,
      currentTimeMs: 15400,
      phase: 'guessing',
      activeChallenge: challenge,
      lastRevealedChallenge: null,
    });
    expect(atEarlyCut).toEqual({ current: 1, previous: 0 });
    expect(renderLineToPlainText(EVENING_RAIN_LINES[1], challenge, false)).toContain('________');
    expect(renderLineToPlainText(EVENING_RAIN_LINES[1], challenge, false)).not.toContain('melody');

    // start - 100 (15400) immediately after reveal (playing): stays on line 1 (revealed)
    expect(
      selectStageLines({
        lines: EVENING_RAIN_LINES,
        currentTimeMs: 15400,
        phase: 'playing',
        activeChallenge: null,
        lastRevealedChallenge: challenge,
      }),
    ).toEqual({ current: 1, previous: 0 });
    expect(renderLineToPlainText(EVENING_RAIN_LINES[1], challenge, true)).toBe(
      EVENING_RAIN_LINES[1].text,
    );

    // start - 1 (15499) during manual pause or audio retry after early reveal: still keeps line 1 visible
    expect(
      selectStageLines({
        lines: EVENING_RAIN_LINES,
        currentTimeMs: 15499,
        phase: 'paused',
        activeChallenge: null,
        lastRevealedChallenge: challenge,
      }),
    ).toEqual({ current: 1, previous: 0 });

    // start (15500), start + 99 (15599), start + 100 (15600): ordinary line timing keeps line 1 visible
    for (const t of [15500, 15599, 15600]) {
      expect(
        selectStageLines({
          lines: EVENING_RAIN_LINES,
          currentTimeMs: t,
          phase: 'playing',
          activeChallenge: null,
          lastRevealedChallenge: challenge,
        }),
      ).toEqual({ current: 1, previous: 0 });
    }
  });

  it('handles late (+100 ms) nudge across start-101, start-100, start-1, start, start+99, start+100 with locked mask from start', () => {
    const plan = planManualChallenges(EVENING_RAIN_LINES, 32000, [{ lineIndex: 1, offsetMs: 100 }]);
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    const challenge = plan.challenges[0]; // cutAtMs = 15600, lineStartMs = 15500

    // Before line start (15399, 15400, 15499): still on line 0
    for (const t of [15399, 15400, 15499]) {
      expect(
        selectStageLines({
          lines: EVENING_RAIN_LINES,
          currentTimeMs: t,
          phase: 'playing',
          activeChallenge: null,
          lastRevealedChallenge: null,
        }),
      ).toEqual({ current: 0, previous: null });
    }

    // At start (15500) and start + 99 (15599) while playing: line 1 is current AND masked (not revealed)
    for (const t of [15500, 15599]) {
      expect(
        selectStageLines({
          lines: EVENING_RAIN_LINES,
          currentTimeMs: t,
          phase: 'playing',
          activeChallenge: null,
          lastRevealedChallenge: null,
        }),
      ).toEqual({ current: 1, previous: 0 });
      expect(renderLineToPlainText(EVENING_RAIN_LINES[1], challenge, false)).toContain('________');
    }

    // At start + 100 (15600) guessing: pinned to line 1 (masked) + clue line 0
    expect(
      selectStageLines({
        lines: EVENING_RAIN_LINES,
        currentTimeMs: 15600,
        phase: 'guessing',
        activeChallenge: challenge,
        lastRevealedChallenge: null,
      }),
    ).toEqual({ current: 1, previous: 0 });

    // At start + 100 (15600) after reveal: line 1 revealed
    expect(
      selectStageLines({
        lines: EVENING_RAIN_LINES,
        currentTimeMs: 15600,
        phase: 'playing',
        activeChallenge: null,
        lastRevealedChallenge: challenge,
      }),
    ).toEqual({ current: 1, previous: 0 });
  });

  it('preserves intro, gaps, outro, and prioritizes a newer guessing challenge over an earlier reveal', () => {
    const gappedLines: LyricLine[] = [
      { startMs: 5000, endMs: 8000, text: 'First sung line' },
      { startMs: 12000, endMs: 15000, text: 'Second sung line' },
    ];
    const plan = planManualChallenges(gappedLines, 20000, [
      { lineIndex: 0, offsetMs: -100 },
      { lineIndex: 1, offsetMs: -100 },
    ]);
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;

    // Intro gap before first cue
    expect(
      selectStageLines({
        lines: gappedLines,
        currentTimeMs: 2000,
        phase: 'playing',
        activeChallenge: null,
        lastRevealedChallenge: null,
      }),
    ).toEqual({ current: null, previous: null });

    // Gap between lines
    expect(
      selectStageLines({
        lines: gappedLines,
        currentTimeMs: 9500,
        phase: 'playing',
        activeChallenge: null,
        lastRevealedChallenge: plan.challenges[0],
      }),
    ).toEqual({ current: null, previous: 0 });

    // Newer guessing challenge takes priority over lastRevealedChallenge
    expect(
      selectStageLines({
        lines: gappedLines,
        currentTimeMs: 11900,
        phase: 'guessing',
        activeChallenge: plan.challenges[1],
        lastRevealedChallenge: plan.challenges[0],
      }),
    ).toEqual({ current: 1, previous: 0 });

    // Outro after final line ends
    expect(
      selectStageLines({
        lines: gappedLines,
        currentTimeMs: 17000,
        phase: 'playing',
        activeChallenge: null,
        lastRevealedChallenge: plan.challenges[1],
      }),
    ).toEqual({ current: null, previous: 1 });
  });
});
