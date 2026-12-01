import { expect, test } from '@playwright/test';

test.describe('Web Audio boundary, analyser routing, and interactive AudioContext verification', () => {
  test('Production scheduleAudioSegment through AnalyserNode in OfflineAudioContext: exact cut, single-path magnitude, and sample-accurate resume', async ({
    page,
  }) => {
    await page.goto('/');

    const result = await page.evaluate(async () => {
      const transportModuleUrl = '/src/audio/transport.ts';
      const mod = (await import(transportModuleUrl)) as typeof import('../../src/audio/transport');
      const { scheduleAudioSegment, TRANSPORT_ANALYSER_FFT_SIZE } = mod;

      const sampleRate = 44100;
      const totalSec = 1.5;
      const cutSec = 1.0;
      const cutSample = Math.round(cutSec * sampleRate); // 44100
      const totalSamples = Math.round(totalSec * sampleRate);

      // Build synthetic source buffer:
      // [0, 1.0s): 440 Hz tone at amplitude 0.5
      // [1.0s, 1.5s): identifiable 1760 Hz tone at amplitude 0.8 starting at EXACT sample 44100
      const offlineBuilder = new OfflineAudioContext(1, totalSamples, sampleRate);
      const sourceBuffer = offlineBuilder.createBuffer(1, totalSamples, sampleRate);
      const data = sourceBuffer.getChannelData(0);
      for (let i = 0; i < totalSamples; i += 1) {
        if (i < cutSample) {
          data[i] = 0.5 * Math.sin((2 * Math.PI * 440 * i) / sampleRate);
        } else {
          data[i] = 0.8 * Math.sin((2 * Math.PI * 1760 * (i - cutSample)) / sampleRate);
        }
      }

      // 1) Render Segment 1: [0, cutSec) routed source -> analyser -> destination
      const seg1Ctx = new OfflineAudioContext(1, totalSamples, sampleRate);
      const seg1Analyser = seg1Ctx.createAnalyser();
      seg1Analyser.fftSize = TRANSPORT_ANALYSER_FFT_SIZE;
      seg1Analyser.connect(seg1Ctx.destination);
      scheduleAudioSegment(seg1Ctx, sourceBuffer, 0, cutSec, 0, seg1Analyser);
      const seg1Rendered = await seg1Ctx.startRendering();
      const seg1Samples = seg1Rendered.getChannelData(0);

      let maxAmplitudeAfterCut = 0;
      for (let i = cutSample; i < totalSamples; i += 1) {
        const abs = Math.abs(seg1Samples[i]);
        if (abs > maxAmplitudeAfterCut) maxAmplitudeAfterCut = abs;
      }

      let maxAmplitudeBeforeCut = 0;
      for (let i = 0; i < cutSample; i += 1) {
        const abs = Math.abs(seg1Samples[i]);
        if (abs > maxAmplitudeBeforeCut) maxAmplitudeBeforeCut = abs;
      }

      // 2) Render Segment 2 (resume): [cutSec, totalSec) routed source -> analyser -> destination
      const resumeLen = totalSamples - cutSample;
      const seg2Ctx = new OfflineAudioContext(1, resumeLen, sampleRate);
      const seg2Analyser = seg2Ctx.createAnalyser();
      seg2Analyser.fftSize = TRANSPORT_ANALYSER_FFT_SIZE;
      seg2Analyser.connect(seg2Ctx.destination);
      scheduleAudioSegment(seg2Ctx, sourceBuffer, cutSec, totalSec, 0, seg2Analyser);
      const seg2Rendered = await seg2Ctx.startRendering();
      const seg2Samples = seg2Rendered.getChannelData(0);

      let maxAmplitudeResume = 0;
      for (let i = 0; i < seg2Samples.length; i += 1) {
        const abs = Math.abs(seg2Samples[i]);
        if (abs > maxAmplitudeResume) maxAmplitudeResume = abs;
      }

      // Verify resume matches expected 1760 Hz sample sequence within 1 sample offset
      let bestOffset = -1;
      let bestMaxDiff = Infinity;
      for (const offset of [0, 1, -1]) {
        let maxDiff = 0;
        for (let i = 2; i < 200; i += 1) {
          const expected = data[cutSample + i + offset];
          const actual = seg2Samples[i];
          const diff = Math.abs(actual - expected);
          if (diff > maxDiff) maxDiff = diff;
        }
        if (maxDiff < bestMaxDiff) {
          bestMaxDiff = maxDiff;
          bestOffset = offset;
        }
      }

      return {
        maxAmplitudeBeforeCut,
        maxAmplitudeAfterCut,
        maxAmplitudeResume,
        bestOffset,
        bestMaxDiff,
      };
    });

    // Single audible path (no doubled routing): peak matches source amplitude 0.5 / 0.8
    expect(result.maxAmplitudeBeforeCut).toBeGreaterThan(0.48);
    expect(result.maxAmplitudeBeforeCut).toBeLessThan(0.52);
    expect(result.maxAmplitudeAfterCut).toBe(0);
    expect(result.maxAmplitudeResume).toBeGreaterThan(0.78);
    expect(result.maxAmplitudeResume).toBeLessThan(0.82);
    expect(Math.abs(result.bestOffset)).toBeLessThanOrEqual(1);
    expect(result.bestMaxDiff).toBeLessThan(1e-4);
  });

  test('Interactive AudioTransport: real analyser reactivity (silence -> tone -> guessing), delayed UI frame tolerance, and clean replay', async ({
    page,
  }) => {
    await page.goto('/');

    const result = await page.evaluate(async () => {
      const transportModuleUrl = '/src/audio/transport.ts';
      const { AudioTransport } = (await import(
        transportModuleUrl
      )) as typeof import('../../src/audio/transport');

      const ctx = new AudioContext();
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }
      const sampleRate = ctx.sampleRate;
      const durationSec = 1.6;
      const buf = ctx.createBuffer(1, Math.round(sampleRate * durationSec), sampleRate);
      const ch = buf.getChannelData(0);

      // [0, 0.25s): silence
      // [0.25s, 0.85s): strong 440 Hz tone
      // [0.85s, 1.6s): moderate 880 Hz tone
      const toneStart = Math.round(0.25 * sampleRate);
      const cutSample = Math.round(0.85 * sampleRate);
      for (let i = toneStart; i < ch.length; i += 1) {
        if (i < cutSample) {
          ch[i] = 0.7 * Math.sin((2 * Math.PI * 440 * i) / sampleRate);
        } else {
          ch[i] = 0.4 * Math.sin((2 * Math.PI * 880 * i) / sampleRate);
        }
      }

      const transport = new AudioTransport({ createAudioContext: () => ctx });
      const challenge = {
        id: 'cue-1',
        lineIndex: 0,
        mode: 'whole-line' as const,
        cutAtMs: 850,
        lineStartMs: 850,
        lineEndMs: 1600,
        hiddenWordRanges: [],
        answerText: 'Synthetic test line',
        clueLineIndex: null,
      };
      transport.load(buf, [challenge], ctx);

      const bins = new Uint8Array(transport.getSpectrumBinCount());
      const readPeak = () => {
        if (!transport.readSpectrum(bins)) return -1;
        let max = 0;
        for (let i = 0; i < bins.length; i += 1) {
          if (bins[i] > max) max = bins[i];
        }
        return max;
      };

      const peakBeforeStart = readPeak();
      await transport.start();

      // Sample during initial silence (~60ms)
      await new Promise((r) => setTimeout(r, 60));
      const peakDuringSilence = readPeak();

      // Sample during loud tone (~420ms into track)
      await new Promise((r) => setTimeout(r, 360));
      let peakDuringTone = 0;
      for (let k = 0; k < 5; k += 1) {
        const p = readPeak();
        if (p > peakDuringTone) peakDuringTone = p;
        await new Promise((r) => setTimeout(r, 30));
      }

      // Simulate a delayed UI frame (180ms synchronous busy wait) near the cut
      const blockStart = performance.now();
      while (performance.now() - blockStart < 180) {
        // Intentional UI stall; Web Audio clock must still cut accurately
      }

      // Wait for guessing phase
      const guessDeadline = performance.now() + 2000;
      while (transport.getSnapshot().phase !== 'guessing' && performance.now() < guessDeadline) {
        await new Promise((r) => setTimeout(r, 25));
      }
      const guessingSnap = transport.getSnapshot();
      const peakDuringGuessing = readPeak();

      // Reveal & continue
      await transport.revealAndContinue();
      const finishDeadline = performance.now() + 2500;
      while (transport.getSnapshot().phase !== 'finished' && performance.now() < finishDeadline) {
        await new Promise((r) => setTimeout(r, 30));
      }
      const finishedSnap = transport.getSnapshot();

      // Clean reset & second round start
      transport.stopAndReset();
      const resetPhase = transport.getSnapshot().phase;
      await transport.start();
      const secondRoundPhase = transport.getSnapshot().phase;
      transport.dispose();

      return {
        peakBeforeStart,
        peakDuringSilence,
        peakDuringTone,
        guessingPhase: guessingSnap.phase,
        guessingTimeMs: guessingSnap.currentTimeMs,
        peakDuringGuessing,
        finishedPhase: finishedSnap.phase,
        resetPhase,
        secondRoundPhase,
      };
    });

    expect(result.peakBeforeStart).toBe(-1);
    expect(result.peakDuringSilence).toBeLessThanOrEqual(10);
    expect(result.peakDuringTone).toBeGreaterThan(80);
    expect(result.guessingPhase).toBe('guessing');
    expect(result.guessingTimeMs).toBe(850);
    expect(result.peakDuringGuessing).toBe(-1);
    expect(result.finishedPhase).toBe('finished');
    expect(result.resetPhase).toBe('ready');
    expect(result.secondRoundPhase).toBe('playing');
  });
});
