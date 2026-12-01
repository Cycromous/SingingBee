import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PlayableSong } from '../songs/types';
import {
  ChallengePlan,
  generateFreshSeed,
  planChallenges,
  PlannedChallenge,
} from '../game/planner';
import { buildLineSegments } from '../game/renderLine';
import { AudioTransport, TransportSnapshot } from '../audio/transport';
import { decodePlayableSongAudio } from '../library/audioValidation';
import { formatDurationMs, formatTimingQualityLabel } from './formatTime';

export interface StageScreenProps {
  song: PlayableSong;
  initialSeed?: number;
  onExitToCatalog: () => void;
}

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
  const [requestedCount, setRequestedCount] = useState(3);
  const [seed, setSeed] = useState<number>(() => initialSeed ?? generateFreshSeed());
  const [decodeState, setDecodeState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [decodeError, setDecodeError] = useState<string | null>(null);

  const transportRef = useRef<AudioTransport | null>(null);
  const audioBufferRef = useRef<AudioBuffer | null>(null);
  const revealBtnRef = useRef<HTMLButtonElement | null>(null);
  const startBtnRef = useRef<HTMLButtonElement | null>(null);
  const revealInFlightRef = useRef(false);

  const [snapshot, setSnapshot] = useState<TransportSnapshot>({
    phase: 'ready',
    currentTimeMs: 0,
    durationMs: song.durationMs,
    activeChallenge: null,
    activeChallengeNumber: 0,
    totalChallenges: 0,
    consumedChallengeIds: new Set(),
    revealedChallengeIds: new Set(),
    audioResumeError: null,
  });

  // Display time updated on animation frames ONLY for visual progress; never controls audio cuts.
  const [displayTimeMs, setDisplayTimeMs] = useState(0);

  const plan: ChallengePlan = useMemo(
    () =>
      planChallenges(song.lines, {
        requestedCount,
        seed,
      }),
    [song.lines, requestedCount, seed],
  );

  // Create transport once and dispose on unmount or song change
  useEffect(() => {
    const transport = new AudioTransport();
    transportRef.current = transport;
    const unsubscribe = transport.subscribe((next) => {
      setSnapshot(next);
      setDisplayTimeMs(next.currentTimeMs);
      if (next.phase !== 'guessing') {
        revealInFlightRef.current = false;
      }
    });

    return () => {
      unsubscribe();
      transport.dispose();
      transportRef.current = null;
      audioBufferRef.current = null;
    };
  }, [song.id]);

  // Decode only the active song in memory
  useEffect(() => {
    let cancelled = false;
    setDecodeState('loading');
    setDecodeError(null);

    decodePlayableSongAudio(song)
      .then((buffer) => {
        if (cancelled) return;
        audioBufferRef.current = buffer;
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

  // Load decoded buffer & locked challenges into transport whenever ready or plan changes
  useEffect(() => {
    if (decodeState !== 'ready' || !audioBufferRef.current || !transportRef.current) {
      return;
    }
    transportRef.current.load(audioBufferRef.current, plan.challenges);
  }, [decodeState, plan]);

  // Animation frame loop for UI display only (never triggers audio stop)
  useEffect(() => {
    if (snapshot.phase !== 'playing') return;
    let rafId = 0;
    const tick = () => {
      if (transportRef.current) {
        setDisplayTimeMs(transportRef.current.getCurrentTimeMs());
      }
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [snapshot.phase]);

  // Auto-focus Reveal & continue on entering guessing
  useEffect(() => {
    if (snapshot.phase === 'guessing') {
      revealBtnRef.current?.focus();
    } else if (snapshot.phase === 'ready' && decodeState === 'ready') {
      startBtnRef.current?.focus();
    }
  }, [snapshot.phase, decodeState]);

  const handleStart = useCallback(() => {
    if (plan.challenges.length === 0) return;
    void transportRef.current?.start();
  }, [plan.challenges.length]);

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
    setSeed(generateFreshSeed());
  }, []);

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

  // Map lineIndex -> PlannedChallenge for O(1) lookup
  const challengeByLineIndex = useMemo(() => {
    const map = new Map<number, PlannedChallenge>();
    for (const c of plan.challenges) {
      map.set(c.lineIndex, c);
    }
    return map;
  }, [plan.challenges]);

  // Determine which lines to show on stage (NEVER expose upcoming lines!)
  const stageLineIndices = useMemo(() => {
    if (snapshot.phase === 'guessing' && snapshot.activeChallenge) {
      const curr = snapshot.activeChallenge.lineIndex;
      const prev =
        snapshot.activeChallenge.clueLineIndex !== null
          ? snapshot.activeChallenge.clueLineIndex
          : curr > 0
            ? curr - 1
            : null;
      return { current: curr, previous: prev };
    }

    const t = displayTimeMs;
    let activeIdx: number | null = null;
    let lastStartedIdx: number | null = null;

    for (let i = 0; i < song.lines.length; i += 1) {
      const line = song.lines[i];
      if (t >= line.startMs && t < line.endMs) {
        activeIdx = i;
        break;
      }
      if (t >= line.startMs) {
        lastStartedIdx = i;
      }
    }

    if (activeIdx !== null) {
      return {
        current: activeIdx,
        previous: activeIdx > 0 ? activeIdx - 1 : null,
      };
    }

    // Between lines: show the most recently finished line as previous context; never leak upcoming line
    return {
      current: null,
      previous: lastStartedIdx,
    };
  }, [snapshot.phase, snapshot.activeChallenge, displayTimeMs, song.lines]);

  const progressPct =
    snapshot.durationMs > 0
      ? Math.min(100, Math.max(0, (displayTimeMs / snapshot.durationMs) * 100))
      : 0;

  const renderLine = (lineIndex: number, isCurrent: boolean) => {
    const line = song.lines[lineIndex];
    const challenge = challengeByLineIndex.get(lineIndex);
    const isRevealed = challenge ? snapshot.revealedChallengeIds.has(challenge.id) : false;
    const segments = buildLineSegments(line, challenge, isRevealed);

    return (
      <p
        className={isCurrent ? 'stage-line-current' : 'stage-line-previous'}
        data-testid={isCurrent ? 'stage-current-line' : 'stage-previous-line'}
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
      <header className="stage-topbar">
        <div className="stage-song-identity">
          <span className="stage-song-title">{song.title}</span>
          <span className="stage-song-artist">{song.artist}</span>
          <span className="badge">{formatTimingQualityLabel(song.timingQuality)}</span>
        </div>

        <div className="stage-status-group">
          {plan.challenges.length > 0 && (
            <span className="challenge-counter" data-testid="challenge-counter">
              {snapshot.phase === 'guessing'
                ? `Challenge ${snapshot.activeChallengeNumber} of ${plan.challenges.length}`
                : snapshot.phase === 'finished'
                  ? `${plan.challenges.length} of ${plan.challenges.length} completed`
                  : `Challenges: ${snapshot.consumedChallengeIds.size} / ${plan.challenges.length}`}
            </span>
          )}
          <span className="time-readout">
            {formatDurationMs(displayTimeMs)} / {formatDurationMs(snapshot.durationMs)}
          </span>
          <button type="button" className="btn btn-ghost" onClick={handleExit}>
            Exit
          </button>
        </div>
      </header>

      <div className="progress-track" aria-hidden="true">
        <div className="progress-fill" style={{ width: `${progressPct}%` }} />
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
          <div className="stage-panel">
            <p className="eyebrow">Ready on stage</p>
            <h1 className="stage-ready-title">{song.title}</h1>
            <p className="stage-subtext">
              {song.artist} · {formatDurationMs(snapshot.durationMs)} ·{' '}
              {formatTimingQualityLabel(song.timingQuality)}
            </p>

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

            {plan.challenges.length === 0 ? (
              <div className="alert alert-error" role="alert">
                This song has no eligible lyric cues (challenges require non-instrumental lyrics
                starting after 0:05). Choose another song or update the lyric timestamps.
              </div>
            ) : (
              <>
                <p className="stage-fit-note" data-testid="ready-challenge-summary">
                  {plan.challenges.length === requestedCount
                    ? `${plan.challenges.length} ${plan.challenges.length === 1 ? 'challenge' : 'challenges'} locked for this run.`
                    : `${plan.challenges.length} of ${requestedCount} requested challenges fit with 8-second spacing.`}
                </p>
                <div className="stage-actions">
                  <button
                    ref={startBtnRef}
                    type="button"
                    className="btn btn-primary btn-xl"
                    onClick={handleStart}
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
                {stageLineIndices.previous !== null &&
                  renderLine(stageLineIndices.previous, false)}

                {stageLineIndices.current !== null ? (
                  renderLine(stageLineIndices.current, true)
                ) : (
                  <p className="stage-line-waiting" data-testid="stage-waiting">
                    {displayTimeMs < (song.lines[0]?.startMs ?? 0)
                      ? 'Listen to the intro…'
                      : '♪ Instrumental / between lines ♪'}
                  </p>
                )}
              </div>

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
              {plan.challenges.length}{' '}
              {plan.challenges.length === 1 ? 'challenge' : 'challenges'} played!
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
