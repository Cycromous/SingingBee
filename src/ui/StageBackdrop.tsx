import React, { useEffect, useRef } from 'react';
import { AudioTransport, TransportPhase } from '../audio/transport';

const BAR_COUNT = 16;
const REST_LEVEL = 0.08;
const FRAME_INTERVAL_MS = 1000 / 30; // up to 30 Hz

function usePrefersReducedMotionRef(): React.MutableRefObject<boolean> {
  const reducedRef = useRef<boolean>(false);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      reducedRef.current = false;
      return;
    }
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    reducedRef.current = mq.matches;
    const onChange = (event: MediaQueryListEvent) => {
      reducedRef.current = event.matches;
    };
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', onChange);
      return () => mq.removeEventListener('change', onChange);
    }
    return undefined;
  }, []);

  return reducedRef;
}

export interface StageAmbientBackdropProps {
  phase: TransportPhase;
}

/**
 * Slow-moving, low-contrast decorative gradient layer behind the stage.
 * Always excluded from the accessibility tree and pointer hit testing.
 */
export const StageAmbientBackdrop: React.FC<StageAmbientBackdropProps> = ({ phase }) => {
  return (
    <div
      className="stage-backdrop"
      data-backdrop-phase={phase}
      data-testid="stage-backdrop"
      aria-hidden="true"
    >
      <div className="stage-backdrop-orb stage-backdrop-orb-a" />
      <div className="stage-backdrop-orb stage-backdrop-orb-b" />
    </div>
  );
};

export interface StageSpectrumBandProps {
  transportRef: React.RefObject<AudioTransport | null>;
  phase: TransportPhase;
}

/**
 * Narrow decorative 16-bar audio-reactive spectrum band below the lyrics.
 * Samples the live AnalyserNode directly via DOM transforms (no React state updates per frame),
 * settles to rest when idle, and honors prefers-reduced-motion.
 */
export const StageSpectrumBand: React.FC<StageSpectrumBandProps> = ({
  transportRef,
  phase,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const barRefs = useRef<Array<HTMLSpanElement | null>>([]);
  const levelsRef = useRef<Float32Array>(new Float32Array(BAR_COUNT).fill(REST_LEVEL));
  const spectrumBufRef = useRef<Uint8Array<ArrayBuffer> | null>(null);
  const reducedMotionRef = usePrefersReducedMotionRef();

  useEffect(() => {
    const levels = levelsRef.current;

    const applyBarsToDom = (peakLevel: number, active: boolean) => {
      for (let i = 0; i < BAR_COUNT; i += 1) {
        const el = barRefs.current[i];
        if (el) {
          el.style.transform = `scaleY(${levels[i].toFixed(3)})`;
        }
      }
      if (containerRef.current) {
        containerRef.current.dataset.spectrumActive = active ? 'true' : 'false';
        containerRef.current.dataset.peakLevel = peakLevel.toFixed(3);
      }
    };

    if (reducedMotionRef.current) {
      levels.fill(REST_LEVEL);
      applyBarsToDom(REST_LEVEL, false);
      return undefined;
    }

    let rafId = 0;
    let lastDrawTime = 0;
    let cancelled = false;

    const tick = (now: number) => {
      if (cancelled) return;

      if (now - lastDrawTime < FRAME_INTERVAL_MS) {
        rafId = requestAnimationFrame(tick);
        return;
      }
      lastDrawTime = now;

      const transport = transportRef.current;
      let sampled = false;

      if (phase === 'playing' && transport) {
        const binCount = transport.getSpectrumBinCount();
        if (!spectrumBufRef.current || spectrumBufRef.current.length !== binCount) {
          spectrumBufRef.current = new Uint8Array(new ArrayBuffer(binCount));
        }
        sampled = transport.readSpectrum(spectrumBufRef.current);
      }

      if (sampled && spectrumBufRef.current) {
        const bins = spectrumBufRef.current;
        // Focus on the lower ~75% of FFT bins where vocal & melodic energy sits
        const usableBins = Math.max(BAR_COUNT, Math.floor(bins.length * 0.75));
        const binsPerBar = Math.max(1, Math.floor(usableBins / BAR_COUNT));
        let peak = REST_LEVEL;

        for (let b = 0; b < BAR_COUNT; b += 1) {
          const start = b * binsPerBar;
          const end = b === BAR_COUNT - 1 ? usableBins : Math.min(usableBins, start + binsPerBar);
          let sum = 0;
          for (let j = start; j < end; j += 1) {
            sum += bins[j];
          }
          const avg = end > start ? sum / ((end - start) * 255) : 0;
          const target = Math.min(1, Math.max(REST_LEVEL, REST_LEVEL + avg * (1 - REST_LEVEL)));
          // Smooth attack/decay
          const next = target > levels[b]
            ? levels[b] + (target - levels[b]) * 0.55
            : levels[b] + (target - levels[b]) * 0.25;
          levels[b] = next;
          if (next > peak) peak = next;
        }

        applyBarsToDom(peak, true);
        rafId = requestAnimationFrame(tick);
        return;
      }

      // Not playing or analyser unavailable: settle bars cleanly to rest, then stop drawing
      let stillMoving = false;
      let peak = REST_LEVEL;
      for (let b = 0; b < BAR_COUNT; b += 1) {
        const diff = levels[b] - REST_LEVEL;
        if (Math.abs(diff) > 0.005) {
          levels[b] = REST_LEVEL + diff * 0.6;
          stillMoving = true;
        } else {
          levels[b] = REST_LEVEL;
        }
        if (levels[b] > peak) peak = levels[b];
      }

      applyBarsToDom(peak, false);

      if (stillMoving) {
        rafId = requestAnimationFrame(tick);
      } else {
        rafId = 0;
      }
    };

    if (phase === 'playing') {
      rafId = requestAnimationFrame(tick);
    } else {
      // Check if any bar needs settling; if already at rest, don't schedule any animation frames
      let needsSettle = false;
      for (let b = 0; b < BAR_COUNT; b += 1) {
        if (Math.abs(levels[b] - REST_LEVEL) > 0.005) {
          needsSettle = true;
          break;
        }
      }
      if (needsSettle) {
        rafId = requestAnimationFrame(tick);
      } else {
        levels.fill(REST_LEVEL);
        applyBarsToDom(REST_LEVEL, false);
      }
    }

    return () => {
      cancelled = true;
      if (rafId) {
        cancelAnimationFrame(rafId);
      }
    };
  }, [phase, transportRef, reducedMotionRef]);

  return (
    <div
      ref={containerRef}
      className="stage-spectrum-band"
      data-testid="stage-spectrum-band"
      data-spectrum-active="false"
      data-peak-level={REST_LEVEL.toFixed(3)}
      aria-hidden="true"
    >
      {Array.from({ length: BAR_COUNT }, (_, idx) => (
        <span
          key={idx}
          ref={(el) => {
            barRefs.current[idx] = el;
          }}
          className="stage-spectrum-bar"
          style={{ transform: `scaleY(${REST_LEVEL})` }}
        />
      ))}
    </div>
  );
};
