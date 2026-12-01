export const MAX_AUDIO_FILE_BYTES = 40 * 1024 * 1024; // 40 MiB
export const MAX_AUDIO_DURATION_MS = 8 * 60 * 1000; // 8 minutes

const ALLOWED_EXTENSIONS = ['.mp3', '.wav'];
const ALLOWED_MIME_TYPES = new Set([
  'audio/mpeg',
  'audio/mp3',
  'audio/wav',
  'audio/wave',
  'audio/x-wav',
  'audio/vnd.wave',
  '',
]);

export interface AudioFileMetadataCheck {
  ok: true;
  mimeType: string;
}

export interface AudioValidationError {
  ok: false;
  code: 'unsupported-type' | 'file-too-large' | 'decode-failed' | 'duration-too-long' | 'empty-audio';
  message: string;
}

export function validateAudioFileBeforeDecode(file: Pick<File, 'name' | 'size' | 'type'>): AudioFileMetadataCheck | AudioValidationError {
  if (file.size <= 0) {
    return {
      ok: false,
      code: 'empty-audio',
      message: 'The selected audio file is empty.',
    };
  }

  if (file.size > MAX_AUDIO_FILE_BYTES) {
    const sizeMiB = (file.size / (1024 * 1024)).toFixed(1);
    return {
      ok: false,
      code: 'file-too-large',
      message: `Audio file is ${sizeMiB} MiB, which exceeds the 40 MiB limit.`,
    };
  }

  const lowerName = file.name.toLowerCase();
  const hasAllowedExt = ALLOWED_EXTENSIONS.some((ext) => lowerName.endsWith(ext));
  const mime = (file.type || '').toLowerCase();
  const hasAllowedMime = ALLOWED_MIME_TYPES.has(mime);

  if (!hasAllowedExt && (!mime || !hasAllowedMime)) {
    return {
      ok: false,
      code: 'unsupported-type',
      message: 'Unsupported audio format. Please choose an MP3 or WAV recording.',
    };
  }

  if (!hasAllowedExt && mime && !['audio/mpeg', 'audio/mp3', 'audio/wav', 'audio/wave', 'audio/x-wav'].includes(mime)) {
    return {
      ok: false,
      code: 'unsupported-type',
      message: 'Unsupported audio format. Please choose an MP3 or WAV recording.',
    };
  }

  const inferredMime =
    mime || (lowerName.endsWith('.wav') ? 'audio/wav' : 'audio/mpeg');

  return { ok: true, mimeType: inferredMime };
}

export type DecodedAudioValidationResult =
  | {
      ok: true;
      audioBuffer: AudioBuffer;
      durationMs: number;
      mimeType: string;
    }
  | AudioValidationError;

export async function validateAndDecodeAudioFile(
  file: File,
  decodeFn?: (arrayBuffer: ArrayBuffer) => Promise<AudioBuffer>,
): Promise<DecodedAudioValidationResult> {
  const preCheck = validateAudioFileBeforeDecode(file);
  if (!preCheck.ok) {
    return preCheck;
  }

  let arrayBuffer: ArrayBuffer;
  try {
    arrayBuffer = await file.arrayBuffer();
  } catch {
    return {
      ok: false,
      code: 'decode-failed',
      message: 'Could not read the selected audio file from disk.',
    };
  }

  let audioBuffer: AudioBuffer;
  try {
    if (decodeFn) {
      audioBuffer = await decodeFn(arrayBuffer);
    } else {
      audioBuffer = await decodeAudioBufferWithWebAudio(arrayBuffer);
    }
  } catch {
    return {
      ok: false,
      code: 'decode-failed',
      message:
        'Could not decode this audio file in your browser. Verify that it is a valid, uncorrupted MP3 or WAV recording.',
    };
  }

  const durationMs = Math.round(audioBuffer.duration * 1000);
  if (!Number.isFinite(durationMs) || durationMs <= 0) {
    return {
      ok: false,
      code: 'empty-audio',
      message: 'Decoded audio has zero duration.',
    };
  }

  if (durationMs > MAX_AUDIO_DURATION_MS) {
    const mins = (durationMs / 60000).toFixed(1);
    return {
      ok: false,
      code: 'duration-too-long',
      message: `Recording is ${mins} minutes long, which exceeds the 8-minute limit.`,
    };
  }

  return {
    ok: true,
    audioBuffer,
    durationMs,
    mimeType: preCheck.mimeType,
  };
}

export async function decodeAudioBufferWithWebAudio(arrayBuffer: ArrayBuffer): Promise<AudioBuffer> {
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const ctx = new AudioCtx();
  try {
    // Pass a copy because decodeAudioData detaches the ArrayBuffer
    return await ctx.decodeAudioData(arrayBuffer.slice(0));
  } finally {
    if (ctx.state !== 'closed') {
      await ctx.close().catch(() => {});
    }
  }
}

export async function decodePlayableSongAudio(song: {
  audioBlob?: Blob;
  audioUrl?: string;
}): Promise<AudioBuffer> {
  if (song.audioBlob) {
    const arrayBuffer = await song.audioBlob.arrayBuffer();
    return decodeAudioBufferWithWebAudio(arrayBuffer);
  }
  if (song.audioUrl) {
    const response = await fetch(song.audioUrl);
    if (!response.ok) {
      throw new Error(`Failed to load audio asset (${response.status}).`);
    }
    const arrayBuffer = await response.arrayBuffer();
    return decodeAudioBufferWithWebAudio(arrayBuffer);
  }
  throw new Error('Song has no audio source.');
}
