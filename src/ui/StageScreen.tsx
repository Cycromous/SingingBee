import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PlayableSong } from '../songs/types';
import {
  ChallengePlan,
  generateFreshSeed,
  getManualEligibleLineIndices,
  ManualBlankPick,
  ManualChallengePlanResult,
  ManualOffsetMs,
  planChallenges,
  planManualChallenges,
  PlannedChallenge,
} from '../game/planner';
import { buildLineSegments } from '../game/renderLine';
import { selectStageLines, StageLineSelection } from '../game/stageLines';
import { AudioTransport, TransportSnapshot } from '../audio/transport';
import { decodePlayableSongAudio } from '../library/audioValidation';
import { formatDurationMs, formatTimingQualityLabel } from './formatTime';
import { ManualBlankPicker } from './ManualBlankPicker';
import { StageAmbientBackdrop, StageSpectrumBand } from './StageBackdrop';

export interface StageScreenProps {
  song: PlayableSong;
  initialSeed?: number;
  onExitToCatalog: () => void;
}

type SetupMode = 'random' | 'manual';

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    target.isContentEditable
  );
}

export const StageScreen: React.FC<StageScreenProps> = ({
  song,
  initialSeed,
  onExitToCatalog,
}) => {
  const [setupMode, setSetupMode] = useState<SetupMode>('random');
  const [requestedCount, setRequestedCount] = useState(3);
  const [seed, setSeed] = useState<number>(() => initialSeed ?? generateFreshSeed());
  const [manualDraft, setManualDraft] = useState<Record<number, ManualOffsetMs>>({});
  const [lockedChallenges, setLockedChallenges] = useState<ReadonlyArray<PlannedChallenge> | null>(
    null,
  );
  const [decodeState, setDecodeState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [decodeError, setDecodeError] = useState<string | null>(null);
  const [decodedDurationMs, setDecodedDurationMs] = useState<number>(song.durationMs);

  const transportRef = useRef<AudioTransport | null>(null);
  const audioBufferRef = useRef<AudioBuffer | null>(null);
  const revealBtnRef = useRef<HTMLButtonElement | null>(null);
  const startBtnRef = useRef<HTMLButtonElement | null>(null);
  const progressFillRef = useRef<HTMLDivElement | null>(null);
  const timeReadoutRef = useRef<HTMLSpanElement | null>(null);
  const lastFormattedTimeRef = useRef<string>('');
  const revealInFlightRef = useRef(false);
  const startInFlightRef = useRef(false);

  const [snapshot, setSnapshot] = useState<TransportSnapshot>({
    phase: 'ready',
    currentTimeMs: 0,
    durationMs: song.durationMs,
    activeChallenge: null,
    lastRevealedChallenge: null,
    activeChallengeNumber: 0,
    totalChallenges: 0,
    consumedChallengeIds: new Set(),
    revealedChallengeIds: new Set(),
    audioResumeError: null,
  });

  const [stageLines, setStageLines] = useState<StageLineSelection>({
    current: null,
    previous: null,
  });

  const manualEligibleIndices = useMemo(
    () => getManualEligibleLineIndices(song.lines),
    [song.lines],
  );
  const supportsManualPicker = manualEligibleIndices.length > 0;

  const randomPlan: ChallengePlan = useMemo(
    () =>
      planChallenges(song.lines, {
        requestedCount,
        seed,
      }),
    [song.lines, requestedCount, seed],
  );

  const manualPicks: ManualBlankPick[] = useMemo(() => {
    return Object.entries(manualDraft)
      .map(([idxStr, offsetMs]) => ({
        lineIndex: Number(idxStr),
        offsetMs,
      }))
      .sort((a, b) => a.lineIndex - b.lineIndex);
  }, [manualDraft]);

  const manualPlan: ManualChallengePlanResult = useMemo(
    () => planManualChallenges(song.lines, decodedDurationMs, manualPicks),
    [song.lines, decodedDurationMs, manualPicks],
  );

  const activeChallenges: ReadonlyArray<PlannedChallenge> = useMemo(() => {
    if (lockedChallenges !== null) {
      return lockedChallenges;
    }
    if (setupMode === 'manual' && supportsManualPicker) {
      return manualPlan.ok ? manualPlan.challenges : [];
    }
    return randomPlan.challenges;
  }, [lockedChallenges, setupMode, supportsManualPicker, manualPlan, randomPlan.challenges]);

  const syncProgressDom = useCallback((timeMs: number, durationMs: number) => {
    if (progressFillRef.current) {
      const pct = durationMs > 0 ? Math.min(100, Math.max(0, (timeMs / durationMs) * 100)) : 0;
      progressFillRef.current.style.width = `${pct.toFixed(2)}%`;
    }
    if (timeReadoutRef.current) {
      const formatted = `${formatDurationMs(timeMs)} / ${formatDurationMs(durationMs)}`;
      if (formatted !== lastFormattedTimeRef.current) {
        lastFormattedTimeRef.current = formatted;
        timeReadoutRef.current.textContent = formatted;
      }
    }
  }, []);

  // Create transport once per song and dispose on unmount or song change
  useEffect(() => {
    const transport = new AudioTransport();
    transportRef.current = transport;
    const unsubscribe = transport.subscribe((next) => {
      setSnapshot(next);
      if (next.phase !== 'guessing') {
        revealInFlightRef.current = false;
      }
      if (next.phase !== 'ready') {
        startInFlightRef.current = false;
      }
    });

    return () => {
      unsubscribe();
      transport.dispose();
      transportRef.current = null;
      audioBufferRef.current = null;
      startInFlightRef.current = false;
      revealInFlightRef.current = false;
    };
  }, [song.id]);

  // Decode only the active song in memory
  useEffect(() => {
    let cancelled = false;
    setDecodeState('loading');
    setDecodeError(null);
    setDecodedDurationMs(song.durationMs);

    decodePlayableSongAudio(song)
      .then((buffer) => {
        if (cancelled) return;
        audioBufferRef.current = buffer;
        const durationMs = Math.round(buffer.duration * 1000);
        setDecodedDurationMs(durationMs);
        setDecodeState('ready');
      })
      .catch((err) => {
        if (cancelled) return;
        setDecodeError(
          err instanceof Error ? err.message : 'Failed to decode song audio.',
        );
        setDecodeState('error');
      });

    return () => {
      cancelled = true;
    };
  }, [song]);

  // Sync visible lines and progress immediately whenever transport snapshot changes
  useEffect(() => {
    const effectiveDuration = snapshot.durationMs > 0 ? snapshot.durationMs : decodedDurationMs;
    syncProgressDom(snapshot.currentTimeMs, effectiveDuration);

    if (snapshot.phase === 'ready' || snapshot.phase === 'finished') {
      setStageLines((prev) =>
        prev.current === null && prev.previous === null ? prev : { current: null, previous: null },
      );
      return;
    }

    const nextLines = selectStageLines({
      lines: song.lines,
      currentTimeMs: snapshot.currentTimeMs,
      phase: snapshot.phase,
      activeChallenge: snapshot.activeChallenge,
      lastRevealedChallenge: snapshot.lastRevealedChallenge,
    });
    setStageLines((prev) =>
      prev.current === nextLines.current && prev.previous === nextLines.previous ? prev : nextLines,
    );
  }, [snapshot, song.lines, decodedDurationMs, syncProgressDom]);

  // Animation frame loop for UI display only (never triggers audio stop, never rerenders unless lines change)
  useEffect(() => {
    if (snapshot.phase !== 'playing') return;
    let rafId = 0;
    const durationMs = snapshot.durationMs > 0 ? snapshot.durationMs : decodedDurationMs;
    const lastRevealed = snapshot.lastRevealedChallenge;

    const tick = () => {
      const transport = transportRef.current;
      if (transport) {
        const t = transport.getCurrentTimeMs();
        syncProgressDom(t, durationMs);
        const nextLines = selectStageLines({
          lines: song.lines,
          currentTimeMs: t,
          phase: 'playing',
          activeChallenge: null,
          lastRevealedChallenge: lastRevealed,
        });
        setStageLines((prev) =>
          prev.current === nextLines.current && prev.previous === nextLines.previous
            ? prev
            : nextLines,
        );
      }
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [snapshot.phase, snapshot.durationMs, snapshot.lastRevealedChallenge, decodedDurationMs, song.lines, syncProgressDom]);

  // Auto-focus Reveal & continue on entering guessing, and Start when entering Ready
  useEffect(() => {
    if (snapshot.phase === 'guessing') {
      revealBtnRef.current?.focus();
    } else if (snapshot.phase === 'ready' && decodeState === 'ready') {
      startBtnRef.current?.focus();
    }
  }, [snapshot.phase, decodeState]);

  const handleToggleManualLine = useCallback((lineIndex: number) => {
    setManualDraft((prev) => {
      if (Object.prototype.hasOwnProperty.call(prev, lineIndex)) {
        const next = { ...prev };
        delete next[lineIndex];
        return next;
      }
      return { ...prev, [lineIndex]: 0 };
    });
  }, []);

  const handleChangeManualOffset = useCallback((lineIndex: number, offsetMs: ManualOffsetMs) => {
    setManualDraft((prev) => {
      if (!Object.prototype.hasOwnProperty.call(prev, lineIndex)) {
        return prev;
      }
      if (prev[lineIndex] === offsetMs) {
        return prev;
      }
      return { ...prev, [lineIndex]: offsetMs };
    });
  }, []);

  const canStart =
    decodeState === 'ready' &&
    snapshot.phase === 'ready' &&
    (setupMode === 'manual' && supportsManualPicker
      ? manualPlan.ok && manualPlan.challenges.length > 0
      : randomPlan.challenges.length > 0);

  const handleStart = useCallback(() => {
    if (startInFlightRef.current) return;
    if (decodeState !== 'ready' || snapshot.phase !== 'ready') return;
    const buffer = audioBufferRef.current;
    const transport = transportRef.current;
    if (!buffer || !transport) return;

    let chosenChallenges: ReadonlyArray<PlannedChallenge>;
    if (setupMode === 'manual' && supportsManualPicker) {
      const validated = planManualChallenges(song.lines, Math.round(buffer.duration * 1000), manualPicks);
      if (!validated.ok || validated.challenges.length === 0) {
        return;
      }
      chosenChallenges = validated.challenges;
    } else {
      if (randomPlan.challenges.length === 0) {
        return;
      }
      chosenChallenges = randomPlan.challenges;
    }

    startInFlightRef.current = true;
    setLockedChallenges(chosenChallenges);
    transport.load(buffer, chosenChallenges);
    void transport.start().finally(() => {
      startInFlightRef.current = false;
    });
  }, [
    decodeState,
    snapshot.phase,
    setupMode,
    supportsManualPicker,
    song.lines,
    manualPicks,
    randomPlan.challenges,
  ]);

  const handlePause = useCallback(() => {
    transportRef.current?.pause();
  }, []);

  const handleResume = useCallback(() => {
    void transportRef.current?.resume();
  }, []);

  const handleReveal = useCallback(() => {
    if (revealInFlightRef.current) return;
    if (snapshot.phase !== 'guessing') return;
    revealInFlightRef.current = true;
    void transportRef.current?.revealAndContinue();
  }, [snapshot.phase]);

  const handleRetryAudio = useCallback(() => {
    void transportRef.current?.retryAudioResume();
  }, []);

  const handlePlayAgain = useCallback(() => {
    startInFlightRef.current = false;
    revealInFlightRef.current = false;
    setLockedChallenges(null);
    transportRef.current?.stopAndReset();
    if (setupMode === 'random') {
      setSeed(generateFreshSeed());
    }
  }, [setupMode]);

  const handleExit = useCallback(() => {
    transportRef.current?.dispose();
    onExitToCatalog();
  }, [onExitToCatalog]);

  // Keyboard ergonomics: never intercept typing in inputs, ignore held-key repeats
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isEditableElement(e.target)) return;
      if (e.repeat) {
        if (snapshot.phase === 'guessing' && (e.key === ' ' || e.key === 'Enter')) {
          e.preventDefault();
        }
        return;
      }

      if (snapshot.phase === 'guessing' && (e.key === ' ' || e.key === 'Enter')) {
        // If focus is on another button (like Exit), let native button click handle Enter/Space
        if (
          document.activeElement instanceof HTMLButtonElement &&
          document.activeElement !== revealBtnRef.current
        ) {
          return;
        }
        e.preventDefault();
        handleReveal();
        return;
      }

      if (snapshot.phase === 'playing' && (e.key === 'p' || e.key === 'P')) {
        e.preventDefault();
        handlePause();
        return;
      }

      if (snapshot.phase === 'paused' && (e.key === 'p' || e.key === 'P')) {
        e.preventDefault();
        handleResume();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [snapshot.phase, handleReveal, handlePause, handleResume]);

  // Map lineIndex -> PlannedChallenge from locked run (or draft while ready)
  const challengeByLineIndex = useMemo(() => {
    const map = new Map<number, PlannedChallenge>();
    for (const c of activeChallenges) {
      map.set(c.lineIndex, c);
    }
    return map;
  }, [activeChallenges]);

  const displayDurationMs = snapshot.durationMs > 0 ? snapshot.durationMs : decodedDurationMs;

  const renderLine = (lineIndex: number, isCurrent: boolean) => {
    const line = song.lines[lineIndex];
    const challenge = challengeByLineIndex.get(lineIndex);
    const isRevealed = challenge ? snapshot.revealedChallengeIds.has(challenge.id) : false;
    const segments = buildLineSegments(line, challenge, isRevealed);

    return (
      <p
        key={isCurrent ? `current-line-${lineIndex}` : `previous-line-${lineIndex}`}
        className={isCurrent ? 'stage-line-current stage-line-enter' : 'stage-line-previous'}
        data-testid={isCurrent ? 'stage-current-line' : 'stage-previous-line'}
        data-line-index={lineIndex}
      >
        {segments.map((seg, idx) => {
          if (seg.kind === 'blank') {
            return (
              <span
                key={idx}
                className="lyric-blank"
                role="img"
                aria-label={seg.ariaLabel ?? 'Hidden lyric'}
                data-testid="lyric-blank"
              >
                {seg.text}
              </span>
            );
          }
          if (seg.kind === 'revealed') {
            return (
              <span key={idx} className="lyric-revealed" data-testid="lyric-revealed">
                {seg.text}
              </span>
            );
          }
          return <React.Fragment key={idx}>{seg.text}</React.Fragment>;
        })}
      </p>
    );
  };

  return (
    <main className="stage-shell" data-phase={snapshot.phase}>
      <StageAmbientBackdrop phase={snapshot.phase} />

      <header className="stage-topbar">
        <div className="stage-song-identity">
          <span className="stage-song-title">{song.title}</span>
          <span className="stage-song-artist">{song.artist}</span>
          <span className="badge">{formatTimingQualityLabel(song.timingQuality)}</span>
        </div>

        <div className="stage-status-group">
          {activeChallenges.length > 0 && (
            <span className="challenge-counter" data-testid="challenge-counter">
              {snapshot.phase === 'guessing'
                ? `Challenge ${snapshot.activeChallengeNumber} of ${activeChallenges.length}`
                : snapshot.phase === 'finished'
                  ? `${activeChallenges.length} of ${activeChallenges.length} completed`
                  : `Challenges: ${snapshot.consumedChallengeIds.size} / ${activeChallenges.length}`}
            </span>
          )}
          <span ref={timeReadoutRef} className="time-readout" data-testid="time-readout">
            {formatDurationMs(snapshot.currentTimeMs)} / {formatDurationMs(displayDurationMs)}
          </span>
          <button type="button" className="btn btn-ghost" onClick={handleExit}>
            Exit
          </button>
        </div>
      </header>

      <div className="progress-track" aria-hidden="true">
        <div ref={progressFillRef} className="progress-fill" style={{ width: '0%' }} />
      </div>

      {snapshot.audioResumeError && (
        <div className="alert alert-error stage-alert" role="alert">
          <span>{snapshot.audioResumeError}</span>
          <button type="button" className="btn btn-primary btn-sm" onClick={handleRetryAudio}>
            Retry audio
          </button>
        </div>
      )}

      <section className="stage-center" aria-live="polite">
        {decodeState === 'loading' && (
          <div className="stage-panel">
            <p className="stage-heading">Preparing recording…</p>
          </div>
        )}

        {decodeState === 'error' && (
          <div className="stage-panel">
            <p className="stage-heading">Could not load audio</p>
            <p className="stage-subtext">{decodeError}</p>
            <button type="button" className="btn btn-primary" onClick={handleExit}>
              Choose another song
            </button>
          </div>
        )}

        {decodeState === 'ready' && snapshot.phase === 'ready' && (
          <div className="stage-panel stage-panel-ready">
            <p className="eyebrow">Ready on stage</p>
            <h1 className="stage-ready-title">{song.title}</h1>
            <p className="stage-subtext">
              {song.artist} · {formatDurationMs(displayDurationMs)} ·{' '}
              {formatTimingQualityLabel(song.timingQuality)}
            </p>

            {supportsManualPicker && (
              <div className="setup-mode-toggle" role="group" aria-label="Challenge setup mode">
                <button
                  type="button"
                  className={`btn btn-sm setup-mode-btn${setupMode === 'random' ? ' setup-mode-btn-active' : ''}`}
                  aria-pressed={setupMode === 'random'}
                  onClick={() => setSetupMode('random')}
                >
                  Random
                </button>
                <button
                  type="button"
                  className={`btn btn-sm setup-mode-btn${setupMode === 'manual' ? ' setup-mode-btn-active' : ''}`}
                  aria-pressed={setupMode === 'manual'}
                  onClick={() => setSetupMode('manual')}
                >
                  Pick lines
                </button>
              </div>
            )}

            {setupMode === 'random' || !supportsManualPicker ? (
              <>
                <div className="challenge-picker">
                  <label htmlFor="challenge-count-select">Challenges this run:</label>
                  <select
                    id="challenge-count-select"
                    value={requestedCount}
                    onChange={(e) => setRequestedCount(Number(e.target.value))}
                  >
                    {[1, 2, 3, 4, 5].map((n) => (
                      <option key={n} value={n}>
                        {n} {n === 1 ? 'challenge' : 'challenges'}
                      </option>
                    ))}
                  </select>
                </div>

                {randomPlan.challenges.length === 0 ? (
                  <div className="alert alert-error" role="alert">
                    This song has no eligible lyric cues (challenges require non-instrumental lyrics
                    starting after 0:05). Choose another song or update the lyric timestamps.
                  </div>
                ) : (
                  <>
                    <p className="stage-fit-note" data-testid="ready-challenge-summary">
                      {randomPlan.challenges.length === requestedCount
                        ? `${randomPlan.challenges.length} ${randomPlan.challenges.length === 1 ? 'challenge' : 'challenges'} locked for this run.`
                        : `${randomPlan.challenges.length} of ${requestedCount} requested challenges fit with 8-second spacing.`}
                    </p>
                    <div className="stage-actions">
                      <button
                        ref={startBtnRef}
                        type="button"
                        className="btn btn-primary btn-xl"
                        onClick={handleStart}
                        disabled={!canStart}
                      >
                        Start
                      </button>
                    </div>
                  </>
                )}
              </>
            ) : (
              <>
                <ManualBlankPicker
                  lines={song.lines}
                  selectedOffsets={manualDraft}
                  issues={manualPlan.issues}
                  onToggleLine={handleToggleManualLine}
                  onChangeOffset={handleChangeManualOffset}
                />

                {manualPlan.ok && (
                  <p className="stage-fit-note" data-testid="ready-challenge-summary">
                    {manualPlan.challenges.length}{' '}
                    {manualPlan.challenges.length === 1 ? 'hand-picked blank' : 'hand-picked blanks'}{' '}
                    ready to lock on Start.
                  </p>
                )}

                <div className="stage-actions">
                  <button
                    ref={startBtnRef}
                    type="button"
                    className="btn btn-primary btn-xl"
                    onClick={handleStart}
                    disabled={!canStart}
                  >
                    Start
                  </button>
                </div>
              </>
            )}
          </div>
        )}

        {decodeState === 'ready' &&
          (snapshot.phase === 'playing' ||
            snapshot.phase === 'paused' ||
            snapshot.phase === 'guessing') && (
            <div className="lyrics-stage">
              {snapshot.phase === 'guessing' && (
                <div className="phase-pill phase-pill-guess" role="status">
                  Music stopped — sing your guess!
                </div>
              )}
              {snapshot.phase === 'paused' && (
                <div className="phase-pill phase-pill-paused" role="status">
                  Paused
                </div>
              )}

              <div className="lyrics-box">
                {stageLines.previous !== null && renderLine(stageLines.previous, false)}

                {stageLines.current !== null ? (
                  renderLine(stageLines.current, true)
                ) : (
                  <p className="stage-line-waiting" data-testid="stage-waiting">
                    {stageLines.previous === null
                      ? 'Listen to the intro…'
                      : '♪ Instrumental / between lines ♪'}
                  </p>
                )}
              </div>

              <StageSpectrumBand transportRef={transportRef} phase={snapshot.phase} />

              <div className="stage-controls">
                {snapshot.phase === 'playing' && (
                  <button
                    type="button"
                    className="btn btn-secondary btn-lg"
                    onClick={handlePause}
                  >
                    Pause
                  </button>
                )}

                {snapshot.phase === 'paused' && (
                  <>
                    <button
                      type="button"
                      className="btn btn-primary btn-lg"
                      onClick={handleResume}
                    >
                      Resume
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary btn-lg"
                      onClick={handleExit}
                    >
                      Exit
                    </button>
                  </>
                )}

                {snapshot.phase === 'guessing' && (
                  <button
                    ref={revealBtnRef}
                    type="button"
                    className="btn btn-reveal btn-xl"
                    onClick={handleReveal}
                    data-testid="reveal-continue-btn"
                  >
                    Reveal &amp; continue
                  </button>
                )}
              </div>
            </div>
          )}

        {decodeState === 'ready' && snapshot.phase === 'finished' && (
          <div className="stage-panel" data-testid="finished-panel">
            <p className="eyebrow">Song complete</p>
            <h1 className="stage-ready-title">
              {activeChallenges.length}{' '}
              {activeChallenges.length === 1 ? 'challenge' : 'challenges'} played!
            </h1>
            <p className="stage-subtext">
              {song.title} — {song.artist}
            </p>
            <div className="stage-actions">
              <button type="button" className="btn btn-primary btn-xl" onClick={handlePlayAgain}>
                Play again
              </button>
              <button type="button" className="btn btn-secondary btn-lg" onClick={handleExit}>
                Choose another song
              </button>
            </div>
          </div>
        )}
      </section>
    </main>
  );
};
