import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { parseTimedLyrics } from '../../src/library/lyricParsers';

const AUDIO = 'samples/evening-rain-sample.wav';
const document = { version: 1, lines: [{
  startMs: 100, endMs: 4100, text: 'We sing then hold on.',
  words: [
    { from: 0, to: 2, startMs: 100 },
    { from: 3, to: 7, startMs: 1000 },
    { from: 8, to: 12, startMs: 1600 },
    { from: 13, to: 17, startMs: 2200 },
    { from: 18, to: 20, startMs: 2600 },
  ],
}, { startMs: 6200, endMs: 7300, text: 'One last line' }] };

interface WorkerControl {
  jobs: number;
  terminations: number;
  reply: (outcome: 'result' | 'error') => void;
  releaseDecode: () => void;
  releaseLyrics: () => void;
  segments: [number, number | undefined][];
}

async function openImport(page: Page) {
  const unexpectedRequests: string[] = [];
  await page.route(/^https?:\/\/(?!127\.0\.0\.1:5173)/, (route) => {
    unexpectedRequests.push(route.request().url());
    return route.abort();
  });
  await page.addInitScript((draft) => {
    const control: WorkerControl = {
      jobs: 0, terminations: 0, reply: () => {}, releaseDecode: () => {}, releaseLyrics: () => {}, segments: [],
    };
    Object.assign(window, { alignmentTest: control });
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (when = 0, offset = 0, duration?: number) {
      if (this.context instanceof AudioContext) control.segments.push([offset, duration]);
      if (duration === undefined) start.call(this, when, offset);
      else start.call(this, when, offset, duration);
    };
    const readAudio = File.prototype.arrayBuffer;
    File.prototype.arrayBuffer = async function () {
      if (this.name === 'slow.wav') await new Promise<void>((resolve) => { control.releaseDecode = resolve; });
      return readAudio.call(this);
    };
    const readLyrics = File.prototype.text;
    File.prototype.text = async function () {
      if (this.name === 'stale.lrc') await new Promise<void>((resolve) => { control.releaseLyrics = resolve; });
      return readLyrics.call(this);
    };
    window.Worker = class {
      onmessage: ((message: { data: unknown }) => void) | null = null;
      constructor(url: URL) {
        if (!url.pathname.includes('whisper.worker')) throw new Error(`Unexpected worker ${url}`);
      }
      postMessage({ jobId }: { jobId: number }) {
        control.jobs += 1;
        const notify = this.onmessage;
        notify?.({ data: { jobId, type: 'progress', progress: { phase: 'loading' } } });
        control.reply = (type) => notify?.({ data: type === 'result'
          ? { jobId, type, draft: { document: draft, warnings: ['Line 2: Using line-only timing.'] } }
          : { jobId, type, message: 'Model assets could not be loaded.' } });
      }
      terminate() { control.terminations += 1; }
    } as unknown as typeof Worker;
  }, document);
  await page.goto('/');
  await page.getByRole('button', { name: /add a song/i }).click();
  return unexpectedRequests;
}

async function reply(page: Page, outcome: 'result' | 'error') {
  await page.evaluate((type) => (window as unknown as { alignmentTest: WorkerControl }).alignmentTest.reply(type), outcome);
}

async function generate(page: Page, retry = false) {
  await page.getByRole('button', { name: retry ? 'Retry generation' : 'Generate timed lyrics' }).click();
  await expect(page.getByText('Loading model', { exact: true })).toBeVisible();
}

test('reviews, exports and applies a generated draft, then plays and reopens a saved song', async ({ page }) => {
  const requests = await openImport(page);
  await page.getByLabel('Song title').fill('Generated rehearsal');
  await page.getByLabel('Artist').fill('Alignment test');
  await page.locator('#import-audio-file').setInputFiles(AUDIO);
  const source = page.locator('#import-lyric-text');
  await source.fill('[00:06.000]Manual draft');
  await generate(page);
  await source.fill('[00:06.000]Updated manually while generating');
  await reply(page, 'result');
  await expect(source).toHaveValue('[00:06.000]Updated manually while generating');
  await expect(page.getByText('1 word-timed and 1 line-only cues.')).toBeVisible();

  for (const format of ['JSON', 'LRC']) {
    const event = page.waitForEvent('download');
    await page.getByRole('link', { name: `Download ${format}` }).click();
    const download = await event;
    const filename = await download.path();
    const parsed = parseTimedLyrics(await readFile(filename, 'utf8'), 34000, download.suggestedFilename());
    if (!parsed.ok) throw new Error(parsed.error);
    if (format === 'JSON') expect(parsed.lines).toEqual(document.lines);
    else expect(parsed.lines.map(({ startMs, text }) => ({ startMs, text })))
      .toEqual(document.lines.map(({ startMs, text }) => ({ startMs, text })));
  }

  const player = page.locator('audio');
  await page.getByRole('button', { name: 'Audition We at 00:00.100' }).click();
  expect(await player.evaluate((audio: HTMLAudioElement) => audio.currentTime)).toBeLessThan(0.5);
  await page.getByRole('button', { name: 'Audition hold at 00:02.200' }).click();
  expect(await player.evaluate((audio: HTMLAudioElement) => audio.currentTime)).toBeGreaterThanOrEqual(1.85);
  await page.getByRole('button', { name: 'Use these lyrics' }).click();
  await page.getByRole('button', { name: 'Edit timed source' }).click();
  await expect(source).toHaveValue(JSON.stringify(document, null, 2));
  await page.getByRole('button', { name: 'Save and pick blanks' }).click();

  async function pick(first: number, last: number) {
    await page.getByRole('button', { name: 'Pick blanks' }).click();
    await page.getByTestId(`sheet-word-0-${first}`).click();
    if (last !== first) await page.getByTestId(`sheet-word-0-${last}`).click();
    await page.getByRole('button', { name: 'Block selection' }).click();
    await page.getByRole('button', { name: 'Start' }).click();
  }
  const stage = page.locator('main.stage-shell');
  const currentLine = page.getByTestId('stage-current-line');
  const segments = () => page.evaluate(() => (window as unknown as { alignmentTest: WorkerControl }).alignmentTest.segments);
  await pick(3, 4);
  await expect(stage).toHaveAttribute('data-phase', 'guessing');
  expect(await segments()).toEqual([[0, 2.2]]);
  await expect(currentLine).toHaveText('We sing then ____ ____.');
  await page.waitForTimeout(650);
  expect(await segments()).toEqual([[0, 2.2]]);
  await page.getByTestId('reveal-continue-btn').click();
  await expect(stage).toHaveAttribute('data-phase', 'playing');
  expect((await segments())[1][0]).toBe(2.2);
  await expect(currentLine).toHaveText('We sing then hold on.');

  await page.reload();
  const card = page.locator('.song-card').filter({ hasText: 'Generated rehearsal' });
  await expect(card.getByText(/mixed timing/i)).toBeVisible();
  await card.getByRole('button', { name: 'Play', exact: true }).click();
  await pick(1, 1);
  await expect(stage).toHaveAttribute('data-phase', 'guessing');
  expect(await segments()).toEqual([[0, 1]]);
  await expect(currentLine).toHaveText('We ____ then hold on.');
  await page.getByTestId('reveal-continue-btn').click();
  await expect(stage).toHaveAttribute('data-phase', 'playing');
  expect(requests).toEqual([]);
});

test('cancels and retries safely, and invalidates the draft on audio replacement or exit', async ({ page }) => {
  await openImport(page);
  const content = await readFile(AUDIO);
  const upload = (name: string) => page.locator('#import-audio-file').setInputFiles({ name, mimeType: 'audio/wav', buffer: content });
  await upload('slow.wav');
  await expect(page.getByText('Decoding and validating audio…')).toBeVisible();
  await upload('fast.wav');
  await expect(page.getByText('fast.wav', { exact: true })).toBeVisible();
  await page.evaluate(() => (window as unknown as { alignmentTest: WorkerControl }).alignmentTest.releaseDecode());
  const source = page.locator('#import-lyric-text');
  await page.locator('#import-lyric-file').setInputFiles({
    name: 'stale.lrc', mimeType: 'text/plain', buffer: Buffer.from('[00:06.000]Stale file'),
  });
  await source.fill('[00:06.000]Keep this draft');
  await page.evaluate(() => (window as unknown as { alignmentTest: WorkerControl }).alignmentTest.releaseLyrics());
  await generate(page);
  await page.getByRole('button', { name: 'Cancel generation' }).click();
  await reply(page, 'result');
  await expect(page.getByRole('button', { name: 'Use these lyrics' })).toHaveCount(0);
  await expect(source).toHaveValue('[00:06.000]Keep this draft');
  await generate(page);
  await reply(page, 'error');
  await expect(page.getByText('Model assets could not be loaded.')).toBeVisible();
  await expect(source).toHaveValue('[00:06.000]Keep this draft');
  await generate(page, true);
  await reply(page, 'result');
  await page.getByRole('button', { name: 'Use these lyrics' }).click();
  await upload('replacement.wav');
  await expect(page.getByText('replacement.wav', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Edit timed source' }).click();
  await expect(source).toHaveValue('[00:06.000]Keep this draft');
  await generate(page);
  await page.getByRole('button', { name: 'Back to catalog' }).click();
  await reply(page, 'result');
  expect(await page.evaluate(() => (window as unknown as { alignmentTest: WorkerControl }).alignmentTest.terminations)).toBe(4);
  await expect(page.getByRole('heading', { name: 'Song Catalog', exact: true })).toBeVisible();
});

test('real browser resampling preserves the timeline at 44.1 and 48 kHz', async ({ page }) => {
  await page.goto('/');
  const output = await page.evaluate(async () => {
    const path = '/src/alignment/browserClient.ts';
    const { resampleRecording } = await import(path);
    return await Promise.all([44100, 48000].map(async (sampleRate) => {
      const source = new AudioBuffer({ sampleRate, length: sampleRate, numberOfChannels: 2 });
      source.getChannelData(0).fill(0.8, sampleRate / 2, sampleRate / 2 + 100);
      source.getChannelData(1).fill(0.2, sampleRate / 2, sampleRate / 2 + 100);
      const pcm: Float32Array = await resampleRecording(source);
      return { length: pcm.length, silence: pcm.subarray(0, 7800).every((sample) => sample === 0),
        firstPulse: pcm.findIndex((sample) => sample > 0.2), pulse: pcm[8008] };
    }));
  });
  for (const result of output) {
    expect(result.length).toBe(16000);
    expect(result.silence).toBe(true);
    expect(result.firstPulse).toBeGreaterThanOrEqual(7999);
    expect(result.firstPulse).toBeLessThanOrEqual(8001);
    expect(result.pulse).toBeCloseTo(0.5, 1);
  }
});
