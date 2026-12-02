// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildJsonLyricDocument, groupAsrChunksIntoLines, secondsToMs, serializeLinesToLrc } from '../../src/alignment/format';
import { resampleRecording, transcribeRecording, type TranscriptionMessage } from '../../src/alignment/browserClient';
import { parseTimedLyrics } from '../../src/library/lyricParsers';
import { planChallenges } from '../../src/game/planner';
import cases from '../fixtures/alignment-cases.json';

describe('shared alignment contract', () => {
  it.each(cases.roundingCases)('rounds $seconds seconds', ({ seconds, expectedMs }) => {
    expect(secondsToMs(seconds)).toBe(expectedMs);
  });

  it.each(cases.conversionCases)('$name', ({ durationMs, lines, expected }) => {
    const result = buildJsonLyricDocument(lines, durationMs);
    if (!expected.ok) {
      expect(result).toMatchObject({ ok: false, code: expected.errorCode });
      return;
    }
    if (!result.ok) throw new Error(result.error);
    expect(result.document).toEqual(expected.document);
    expect(result.warnings).toHaveLength(expected.warningsCount!);
    const json = parseTimedLyrics(JSON.stringify(result.document), durationMs, 'sample.json');
    expect(json).toMatchObject({ ok: true, lines: result.document.lines });
    const lrc = serializeLinesToLrc(result.document.lines);
    if (expected.expectedLrc) expect(lrc).toBe(expected.expectedLrc);
    const parsed = parseTimedLyrics(lrc, durationMs, 'sample.lrc');
    if (!parsed.ok) throw new Error(parsed.error);
    const startsAndText = ({ startMs, text }: { startMs: number; text: string }) => [startMs, text];
    expect(parsed.lines.map(startsAndText)).toEqual(result.document.lines.map(startsAndText));
    if (expected.expectedWordSlices) {
      const [line] = result.document.lines;
      expect(line.words?.map(({ from, to }) => line.text.slice(from, to))).toEqual(expected.expectedWordSlices);
    }
  });

  it('keeps repeated words at absolute timestamps across a chunk seam', () => {
    const result = buildJsonLyricDocument(groupAsrChunksIntoLines([
      { text: ' Sing', startSec: 24.9, endSec: 25 },
      { text: ' sing.', startSec: 25, endSec: 25.5 },
      { text: ' ♪ ♪', startSec: 26, endSec: 29 },
      { text: ' Again.', startSec: 30, endSec: 31 },
    ]), 32000);
    expect(result).toMatchObject({ ok: true, document: { lines: [
      { text: 'Sing sing.', words: [{ startMs: 24900 }, { startMs: 25000 }] },
      { text: 'Again.', startMs: 30000 },
    ] } });
  });

  it('rejects duplicate and invalid LRC starts', () => {
    const line = { startMs: 1, endMs: 2, text: 'Word' };
    expect(() => serializeLinesToLrc([line, line])).toThrow(/Duplicate/);
    expect(() => serializeLinesToLrc([{ ...line, startMs: -1 }])).toThrow(/Invalid/);
  });

  it('imports actual CLI exports in both formats with injected observations', () => {
    const folder = mkdtempSync(join(tmpdir(), 'singing-bee-alignment-'));
    try {
      const { expected } = cases.conversionCases[0];
      for (const format of ['json', 'lrc']) {
        const filename = join(folder, `Filipino demo.${format}`);
        execFileSync('python', ['-c', [
          'import runpy, sys',
          'from pathlib import Path',
          'test = runpy.run_path("tests/python/test_sync_lyrics.py")',
          'test["run_golden_cli"](Path(sys.argv[1]), sys.argv[2])',
        ].join('\n'), filename, format]);
        const raw = readFileSync(filename, 'utf8');
        const result = parseTimedLyrics(raw, 15000, filename);
        if (!result.ok) throw new Error(result.error);
        if (format === 'json') expect(result.lines).toEqual(expected.document?.lines);
        else expect(result.lines).toEqual([{ startMs: 6000, endMs: 15000, text: expected.document?.lines[0].text }]);
      }
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it('plans Random blanks from generated word-timed, line-only and mixed lyrics', () => {
    const wordCase = cases.conversionCases[0];
    const fallback = cases.conversionCases[2].lines[1];
    const later = { ...fallback, segmentStartSec: 16, segmentEndSec: 18, observations: [] };
    for (const inputs of [wordCase.lines, [later], [...wordCase.lines, later]]) {
      const result = buildJsonLyricDocument(inputs, 20000);
      if (!result.ok) throw new Error(result.error);
      const parsed = parseTimedLyrics(JSON.stringify(result.document), 20000);
      if (!parsed.ok) throw new Error(parsed.error);
      const { challenges } = planChallenges(parsed.lines, { seed: 42, requestedCount: 2 });
      expect(challenges).toHaveLength(inputs.length);
      for (const challenge of challenges) {
        const line = parsed.lines[challenge.lineIndex];
        if (!line.words) {
          expect(challenge).toMatchObject({ mode: 'whole-line', cutAtMs: line.startMs });
          continue;
        }
        const hidden = line.words.filter(word => challenge.hiddenWordRanges.some(range => range.from === word.from));
        expect(hidden.length).toBeGreaterThanOrEqual(1);
        expect(hidden.length).toBeLessThanOrEqual(Math.min(3, line.words.length - 1));
        expect(challenge.cutAtMs).toBe(hidden[0].startMs);
        expect(challenge.answerText).toBe(line.text.slice(hidden[0].from, hidden.at(-1)!.to));
      }
    }
  });
});

class FakeWorker {
  static current: FakeWorker | undefined;
  onmessage: ((event: { data: TranscriptionMessage }) => void) | null = null;
  onerror = null;
  onmessageerror = null;
  postMessage = vi.fn();
  terminate = vi.fn();
  constructor() {
    FakeWorker.current = this;
  }
}

class FakeOfflineContext {
  destination = {};
  samples = new Float32Array(0);
  constructor(_channels: number, readonly length: number, readonly rate: number) {}
  createBuffer(_channels: number, frames: number) {
    this.samples = new Float32Array(frames);
    return { getChannelData: () => this.samples };
  }
  createBufferSource() {
    return { connect: vi.fn(), start: vi.fn() };
  }
  async startRendering() {
    return { getChannelData: () => this.samples.slice(0, this.length) };
  }
}

const recording = {
  duration: 15,
  sampleRate: 16000,
  numberOfChannels: 2,
  length: 2,
  getChannelData: (channel: number) => new Float32Array([0, channel === 0 ? 0.75 : 0.25]),
} as AudioBuffer;

describe('browser alignment lifecycle', () => {
  afterEach(() => {
    FakeWorker.current = undefined;
    vi.unstubAllGlobals();
  });

  it('downmixes all channels to an owned mono buffer', async () => {
    vi.stubGlobal('OfflineAudioContext', FakeOfflineContext);
    const pcm = await resampleRecording(recording);
    expect([...pcm]).toEqual([0, 0.5]);
  });

  it('transfers once, ignores another job, validates the result and terminates', async () => {
    vi.stubGlobal('OfflineAudioContext', FakeOfflineContext);
    vi.stubGlobal('Worker', FakeWorker);
    const onProgress = vi.fn();
    const job = transcribeRecording(recording, { signal: new AbortController().signal, onProgress });
    await vi.waitFor(() => expect(FakeWorker.current?.postMessage).toHaveBeenCalledOnce());
    const worker = FakeWorker.current!;
    const [[request, transfer]] = worker.postMessage.mock.calls;
    expect(transfer).toEqual([request.pcm.buffer]);
    worker.onmessage?.({ data: { type: 'progress', jobId: request.jobId + 1, progress: { phase: 'loading' } } });
    expect(onProgress).toHaveBeenCalledExactlyOnceWith({ phase: 'preparing' });
    const result = buildJsonLyricDocument(cases.conversionCases[0].lines, 15000);
    if (!result.ok) throw new Error(result.error);
    worker.onmessage?.({ data: { type: 'result', jobId: request.jobId, draft: result } });
    await expect(job).resolves.toEqual({ document: result.document, warnings: [] });
    expect(worker.terminate).toHaveBeenCalledOnce();
  });

  it('terminates on cancellation and ignores a queued result', async () => {
    vi.stubGlobal('OfflineAudioContext', FakeOfflineContext);
    vi.stubGlobal('Worker', FakeWorker);
    const controller = new AbortController();
    const onProgress = vi.fn();
    const job = transcribeRecording(recording, { signal: controller.signal, onProgress });
    const rejection = expect(job).rejects.toMatchObject({ name: 'AbortError' });
    await vi.waitFor(() => expect(FakeWorker.current?.postMessage).toHaveBeenCalledOnce());
    const worker = FakeWorker.current!;
    const callback = worker.onmessage;
    const [[request]] = worker.postMessage.mock.calls;
    controller.abort();
    callback?.({ data: { type: 'retry-wasm', jobId: request.jobId, pcm: request.pcm } });
    await rejection;
    expect(onProgress).toHaveBeenCalledExactlyOnceWith({ phase: 'preparing' });
    expect(worker.terminate).toHaveBeenCalledOnce();
    expect(FakeWorker.current).toBe(worker);
  });

  it('retries WASM in a fresh worker with the returned PCM and ignores the old worker', async () => {
    vi.stubGlobal('OfflineAudioContext', FakeOfflineContext);
    vi.stubGlobal('Worker', FakeWorker);
    const onProgress = vi.fn();
    const job = transcribeRecording(recording, { signal: new AbortController().signal, onProgress });
    const rejection = expect(job).rejects.toThrow('Could not load the model');
    await vi.waitFor(() => expect(FakeWorker.current?.postMessage).toHaveBeenCalledOnce());
    const first = FakeWorker.current!;
    const callback = first.onmessage;
    const [[request]] = first.postMessage.mock.calls;
    callback?.({ data: { type: 'retry-wasm', jobId: request.jobId, pcm: request.pcm } });
    const fallback = FakeWorker.current!;
    expect(first.terminate).toHaveBeenCalledOnce();
    expect(fallback).not.toBe(first);
    expect(fallback.postMessage).toHaveBeenCalledExactlyOnceWith(
      { ...request, device: 'wasm' }, [request.pcm.buffer],
    );
    callback?.({ data: { type: 'progress', jobId: request.jobId, progress: { phase: 'loading' } } });
    expect(onProgress).toHaveBeenCalledExactlyOnceWith({ phase: 'preparing' });
    fallback.onmessage?.({ data: { type: 'error', jobId: request.jobId, message: 'Could not load the model' } });
    await rejection;
    expect(fallback.terminate).toHaveBeenCalledOnce();
  });
});
