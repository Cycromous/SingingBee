import { expect, test } from '@playwright/test';

test.describe('Web Audio boundary and interactive AudioContext verification', () => {
  test('OfflineAudioContext: exact silence beyond scheduled cut and sample-accurate resume within 1 sample', async ({
    page,
  }) => {
    await page.goto('/');

    const result = await page.evaluate(async () => {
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

      // 1) Render Segment 1: [0, cutSec) inside a 1.5s OfflineAudioContext
      const seg1Ctx = new OfflineAudioContext(1, totalSamples, sampleRate);
      const seg1Node = seg1Ctx.createBufferSource();
      seg1Node.buffer = sourceBuffer;
      seg1Node.connect(seg1Ctx.destination);
      seg1Node.start(0, 0, cutSec);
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

      // 2) Render Segment 2 (resume): [cutSec, totalSec) starting at t=0
      const resumeLen = totalSamples - cutSample;
      const seg2Ctx = new OfflineAudioContext(1, resumeLen, sampleRate);
      const seg2Node = seg2Ctx.createBufferSource();
      seg2Node.buffer = sourceBuffer;
      seg2Node.connect(seg2Ctx.destination);
      seg2Node.start(0, cutSec, totalSec - cutSec);
      const seg2Rendered = await seg2Ctx.startRendering();
      const seg2Samples = seg2Rendered.getChannelData(0);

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
        bestOffset,
        bestMaxDiff,
      };
    });

    expect(result.maxAmplitudeBeforeCut).toBeGreaterThan(0.45);
    expect(result.maxAmplitudeAfterCut).toBe(0);
    expect(Math.abs(result.bestOffset)).toBeLessThanOrEqual(1);
    expect(result.bestMaxDiff).toBeLessThan(1e-4);
  });

  test('Interactive browser AudioContext plays scheduled segment, stops at boundary, and resumes cleanly', async ({
    page,
  }) => {
    await page.goto('/');

    const result = await page.evaluate(async () => {
      const ctx = new AudioContext();
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }
      const sampleRate = ctx.sampleRate;
      const buf = ctx.createBuffer(1, Math.round(sampleRate * 1.2), sampleRate);
      const ch = buf.getChannelData(0);
      for (let i = 0; i < ch.length; i += 1) {
        ch[i] = 0.2 * Math.sin((2 * Math.PI * 440 * i) / sampleRate);
      }

      const t0 = ctx.currentTime;
      const endedAt1 = await new Promise<number>((resolve) => {
        const src = ctx.createBufferSource();
        src.buffer = buf;
        src.connect(ctx.destination);
        src.onended = () => resolve(ctx.currentTime - t0);
        src.start(t0, 0, 0.35);
      });

      // Wait silently for 200ms
      await new Promise((r) => setTimeout(r, 200));

      const t1 = ctx.currentTime;
      const endedAt2 = await new Promise<number>((resolve) => {
        const src = ctx.createBufferSource();
        src.buffer = buf;
        src.connect(ctx.destination);
        src.onended = () => resolve(ctx.currentTime - t1);
        src.start(t1, 0.35, 0.35);
      });

      await ctx.close();
      return { endedAt1, endedAt2 };
    });

    expect(result.endedAt1).toBeGreaterThanOrEqual(0.3);
    expect(result.endedAt1).toBeLessThan(0.7);
    expect(result.endedAt2).toBeGreaterThanOrEqual(0.3);
    expect(result.endedAt2).toBeLessThan(0.7);
  });
});
