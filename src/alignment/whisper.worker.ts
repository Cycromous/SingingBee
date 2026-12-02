import { env, pipeline, type AutomaticSpeechRecognitionPipeline } from '@huggingface/transformers';
import { buildJsonLyricDocument, groupAsrChunksIntoLines } from './format';
import type { AlignmentProgress, TranscriptionMessage, TranscriptionRequest } from './browserClient';

const MODEL = 'onnx-community/whisper-tiny_timestamped';
const REVISION = '517244293732ee2d58139af5814231b7e6830a0d';
env.allowLocalModels = false;
env.useBrowserCache = true;
if (env.backends.onnx.wasm) {
  // A dedicated worker already isolates inference. Single-threaded WASM works without COOP/COEP.
  env.backends.onnx.wasm.numThreads = 1;
}

const worker = self as unknown as {
  navigator: Navigator & { gpu?: { requestAdapter(): Promise<unknown> } };
  onmessage: ((event: MessageEvent<TranscriptionRequest>) => void) | null;
  postMessage(message: TranscriptionMessage, transfer?: Transferable[]): void;
};

function actionableError(error: unknown): string {
  const description = error instanceof Error ? error.message : String(error);
  if (/out.of.memory|allocat|memory access/i.test(description)) {
    return 'The model ran out of memory. Try a shorter recording, the Python CLI, or manual import.';
  }
  if (!worker.navigator.onLine || /fetch|network|load model|503|502|504/i.test(description)) {
    return 'Model assets could not be loaded. Connect to the internet and retry, or use the Python CLI or manual import.';
  }
  return `Local transcription failed (${description}). Retry, use the Python CLI, or import timed lyrics manually.`;
}

worker.onmessage = async ({ data: { jobId, pcm, durationMs, language, device } }) => {
  const progress = (status: AlignmentProgress) => worker.postMessage({ jobId, type: 'progress', progress: status });
  const run = async (device: 'wasm' | 'webgpu') => {
    let transcriber: AutomaticSpeechRecognitionPipeline | undefined;
    try {
      progress({ phase: 'loading', backend: device });
      transcriber = await pipeline<'automatic-speech-recognition'>('automatic-speech-recognition', MODEL, {
        revision: REVISION,
        device,
        dtype: 'fp32',
        progress_callback: (event) => {
          if (event.status === 'initiate' || event.status === 'download') {
            progress({ phase: 'downloading', backend: device, asset: event.file });
          } else if (event.status === 'progress') {
            progress({
              phase: 'downloading', backend: device, asset: event.file,
              ...(Number.isFinite(event.total) && event.total > 0 && Number.isFinite(event.loaded)
                ? { loaded: event.loaded, total: event.total } : {}),
            });
          } else if (event.status === 'ready') {
            progress({ phase: 'loading', backend: device });
          }
        },
      });
      progress({ phase: 'transcribing', backend: device });
      const output = await transcriber(pcm, {
        task: 'transcribe', language: language || 'en', return_timestamps: 'word',
        chunk_length_s: 30, stride_length_s: 5,
      });
      const utterance = Array.isArray(output) ? output[0] : output;
      if (utterance?.text.trim() && !utterance.chunks?.length) {
        throw new Error(`${device} returned transcript text without timestamps`);
      }
      return utterance?.chunks ?? [];
    } finally {
      await transcriber?.dispose().catch(() => undefined);
    }
  };

  try {
    const adapter = device === 'auto' ? await worker.navigator.gpu?.requestAdapter().catch(() => null) : null;
    const backend = adapter ? 'webgpu' : 'wasm';
    let chunks;
    try {
      chunks = await run(backend);
    } catch (error) {
      if (backend === 'wasm') throw error;
      // Return PCM ownership for a clean WASM worker, without decoding or copying it again.
      worker.postMessage({ jobId, type: 'retry-wasm', pcm }, [pcm.buffer]);
      return;
    }
    // Transformers merges strided chunks and emits recording-relative timestamps.
    const result = buildJsonLyricDocument(groupAsrChunksIntoLines(chunks.map((chunk) => ({
      text: chunk.text,
      startSec: chunk.timestamp[0] ?? null,
      endSec: chunk.timestamp[1] ?? null,
    }))), durationMs);
    if (result.ok) {
      worker.postMessage({ jobId, type: 'result', draft: { document: result.document, warnings: result.warnings } });
    } else {
      worker.postMessage({ jobId, type: 'error', message: result.error });
    }
  } catch (error) {
    worker.postMessage({ jobId, type: 'error', message: actionableError(error) });
  }
};
