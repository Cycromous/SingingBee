import type { JsonLyricImportV1 } from '../songs/types';
import { parseTimedLyrics } from '../library/lyricParsers';

export type AlignmentProgress = {
  phase: 'preparing' | 'downloading' | 'loading' | 'transcribing';
  backend?: 'webgpu' | 'wasm';
  asset?: string;
  loaded?: number;
  total?: number;
};

export interface AlignmentDraft {
  document: JsonLyricImportV1;
  warnings: string[];
}

export interface TranscriptionRequest {
  jobId: number;
  pcm: Float32Array<ArrayBuffer>;
  durationMs: number;
  language?: string;
  device: 'auto' | 'wasm';
}

export type TranscriptionMessage = { jobId: number } & (
  | { type: 'progress'; progress: AlignmentProgress }
  | { type: 'result'; draft: AlignmentDraft }
  | { type: 'retry-wasm'; pcm: Float32Array<ArrayBuffer> }
  | { type: 'error'; message: string }
);

const SAMPLE_RATE = 16000;
let nextJobId = 0;

export async function resampleRecording(buffer: AudioBuffer): Promise<Float32Array<ArrayBuffer>> {
  const context = new OfflineAudioContext(1, Math.max(1, Math.round(buffer.duration * SAMPLE_RATE)), SAMPLE_RATE);
  const mono = context.createBuffer(1, buffer.length, buffer.sampleRate);
  const samples = mono.getChannelData(0);
  for (let channel = 0; channel < buffer.numberOfChannels; channel += 1) {
    const input = buffer.getChannelData(channel);
    for (let frame = 0; frame < samples.length; frame += 1) {
      samples[frame] += input[frame] / buffer.numberOfChannels;
    }
  }
  const source = context.createBufferSource();
  source.buffer = mono;
  source.connect(context.destination);
  source.start();
  return (await context.startRendering()).getChannelData(0).slice();
}

export function transcribeRecording(
  buffer: AudioBuffer,
  { signal, onProgress, language }: {
    signal: AbortSignal;
    onProgress: (progress: AlignmentProgress) => void;
    language?: string;
  },
): Promise<AlignmentDraft> {
  const durationMs = Math.round(buffer.duration * 1000);
  const jobId = ++nextJobId;
  return new Promise((resolve, reject) => {
    let worker: Worker | undefined;
    let done = false;
    const releaseWorker = () => {
      if (!worker) return;
      worker.onmessage = null;
      worker.onerror = null;
      worker.onmessageerror = null;
      worker.terminate();
      worker = undefined;
    };
    const settle = (error: unknown, draft?: AlignmentDraft) => {
      if (done) return;
      done = true;
      signal.removeEventListener('abort', cancel);
      releaseWorker();
      if (draft) resolve(draft);
      else reject(error);
    };
    const cancel = () => settle(new DOMException('Transcription cancelled.', 'AbortError'));
    if (signal.aborted) {
      cancel();
      return;
    }
    signal.addEventListener('abort', cancel, { once: true });

    const startWorker = (pcm: Float32Array<ArrayBuffer>, device: TranscriptionRequest['device']) => {
      const activeWorker = new Worker(new URL('./whisper.worker.ts', import.meta.url), { type: 'module' });
      worker = activeWorker;
      activeWorker.onmessage = ({ data }: MessageEvent<TranscriptionMessage>) => {
        if (done || worker !== activeWorker || data.jobId !== jobId) return;
        if (data.type === 'progress') onProgress(data.progress);
        else if (data.type === 'error') settle(new Error(data.message));
        else if (data.type === 'retry-wasm') {
          if (device === 'wasm') {
            settle(new Error('The WASM transcription worker could not initialize.'));
            return;
          }
          // ONNX Runtime keeps a failed backend initialization in this worker's module state.
          releaseWorker();
          try {
            startWorker(data.pcm, 'wasm');
          } catch (error) {
            settle(error);
          }
        } else {
          const parsed = parseTimedLyrics(JSON.stringify(data.draft.document), durationMs, 'generated.json');
          if (parsed.ok) {
            settle(null, { document: { version: 1, lines: parsed.lines }, warnings: data.draft.warnings });
          } else {
            settle(new Error(parsed.error));
          }
        }
      };
      activeWorker.onerror = () => settle(new Error('The transcription worker could not start. Retry or import timed lyrics manually.'));
      activeWorker.onmessageerror = () => settle(new Error('The transcription worker returned unreadable data.'));
      activeWorker.postMessage({ jobId, durationMs, pcm, language, device } satisfies TranscriptionRequest, [pcm.buffer]);
    };

    void (async () => {
      onProgress({ phase: 'preparing' });
      const pcm = await resampleRecording(buffer);
      if (done) return;
      if (!pcm.some((sample) => Math.abs(sample) > 0.00001)) {
        throw new Error('The recording is silent. Choose audio with audible vocals.');
      }
      startWorker(pcm, 'auto');
    })().catch(settle);
  });
}
