import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  computeTimingQuality,
  LyricLine,
  SONG_FORMAT_VERSION,
  StoredSongRecord,
} from '../songs/types';
import { parseSpotifyTrackUrl } from '../library/spotifyUrl';
import {
  JSON_FORMAT_EXAMPLE,
  LRC_FORMAT_EXAMPLE,
  SRT_FORMAT_EXAMPLE,
  parseTimedLyrics,
} from '../library/lyricParsers';
import { validateAndDecodeAudioFile } from '../library/audioValidation';
import { saveSongRecord, StorageError } from '../library/storage';
import { formatDurationMs, formatTimestampMillis, formatTimestampMs, formatTimingQualityLabel } from './formatTime';
import { transcribeRecording, type AlignmentDraft, type AlignmentProgress } from '../alignment/browserClient';
import { AlignmentPanel } from './AlignmentPanel';

export interface ImportPrefill {
  spotifyUrl?: string;
  replaceSongId?: string;
}

export interface ImportSongScreenProps {
  prefill?: ImportPrefill;
  onCancel: () => void;
  onSaved: (record: StoredSongRecord) => void;
}

export const ImportSongScreen: React.FC<ImportSongScreenProps> = ({
  prefill,
  onCancel,
  onSaved,
}) => {
  const [spotifyUrl, setSpotifyUrl] = useState(prefill?.spotifyUrl ?? '');
  const [title, setTitle] = useState('');
  const [artist, setArtist] = useState('');

  const [audioFile, setAudioFile] = useState<File | null>(null);
  const [audioMimeType, setAudioMimeType] = useState('');
  const [durationMs, setDurationMs] = useState<number | null>(null);
  const [audioError, setAudioError] = useState<string | null>(null);
  const [isDecodingAudio, setIsDecodingAudio] = useState(false);
  const [audioBuffer, setAudioBuffer] = useState<AudioBuffer | null>(null);

  const [lyricText, setLyricText] = useState('');
  const [lyricFileName, setLyricFileName] = useState<string | undefined>(undefined);
  const [sourceMode, setSourceMode] = useState<'auto' | 'editing' | 'readable'>('auto');
  const [lyricReadError, setLyricReadError] = useState<string | null>(null);
  const [draft, setDraft] = useState<AlignmentDraft | null>(null);
  const [alignmentProgress, setAlignmentProgress] = useState<AlignmentProgress | null>(null);
  const [alignmentError, setAlignmentError] = useState<string | null>(null);
  const audioRequest = useRef(0);
  const lyricRequest = useRef(0);
  const generation = useRef<AbortController | null>(null);
  const beforeApply = useRef<{ text: string; fileName?: string } | null>(null);

  useEffect(() => () => {
    audioRequest.current += 1;
    lyricRequest.current += 1;
    generation.current?.abort();
    generation.current = null;
  }, []);

  const [saveError, setSaveError] = useState<string | null>(null);
  const [duplicateWarning, setDuplicateWarning] = useState<string | null>(null);
  const [confirmReplace, setConfirmReplace] = useState(Boolean(prefill?.replaceSongId));
  const [isSaving, setIsSaving] = useState(false);

  // Audio preview state
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewTimeMs, setPreviewTimeMs] = useState(0);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    if (!audioFile) {
      setPreviewUrl(null);
      return;
    }
    const url = URL.createObjectURL(audioFile);
    setPreviewUrl(url);
    setPreviewTimeMs(0);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [audioFile]);

  const spotifyValidation = useMemo(() => {
    if (!spotifyUrl.trim()) {
      return { valid: true as const, trackId: undefined };
    }
    const result = parseSpotifyTrackUrl(spotifyUrl);
    if (!result.ok) {
      return { valid: false as const, error: result.message };
    }
    return { valid: true as const, trackId: result.trackId };
  }, [spotifyUrl]);

  const lyricValidation = useMemo(() => {
    if (!lyricText.trim()) {
      return null;
    }
    if (durationMs === null) {
      return {
        ok: false as const,
        error: 'Select a valid audio file first so lyric timestamps can be verified against the recording duration.',
        showFormatExamples: false,
      };
    }
    return parseTimedLyrics(lyricText, durationMs, lyricFileName);
  }, [lyricText, durationMs, lyricFileName]);

  const parsedLines: LyricLine[] = draft?.document.lines ?? (lyricValidation?.ok ? lyricValidation.lines : []);

  const activePreviewLineIndex = useMemo(() => {
    for (let i = parsedLines.length - 1; i >= 0; i -= 1) {
      const line = parsedLines[i];
      if (previewTimeMs >= line.startMs && previewTimeMs < line.endMs) {
        return i;
      }
    }
    return -1;
  }, [parsedLines, previewTimeMs]);

  const handleAudioChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0] ?? null;
    const request = ++audioRequest.current;
    lyricRequest.current += 1;
    cancelGeneration();
    setDraft(null);
    setAlignmentError(null);
    setLyricReadError(null);
    if (beforeApply.current) {
      setLyricText(beforeApply.current.text);
      setLyricFileName(beforeApply.current.fileName);
      beforeApply.current = null;
    }
    setAudioError(null);
    setSaveError(null);
    setDurationMs(null);
    setAudioFile(null);
    setAudioBuffer(null);
    setIsDecodingAudio(Boolean(file));

    if (!file) return;

    try {
      const result = await validateAndDecodeAudioFile(file);
      if (request !== audioRequest.current) return;
      if (!result.ok) {
        setAudioError(result.message);
        return;
      }
      setAudioFile(file);
      setAudioBuffer(result.audioBuffer);
      setAudioMimeType(result.mimeType);
      setDurationMs(result.durationMs);
      // Suggest a default title from filename if blank
      const base = file.name.replace(/\.(mp3|wav)$/i, '').replace(/[_-]+/g, ' ').trim();
      setTitle((current) => current.trim() ? current : base);
    } finally {
      if (request === audioRequest.current) setIsDecodingAudio(false);
    }
  };

  const handleLyricFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    const request = ++lyricRequest.current;
    setLyricReadError(null);
    if (!file) return;
    try {
      const text = await file.text();
      if (request !== lyricRequest.current) return;
      setManualLyrics(text, file.name);
      // Extract LRC metadata hints if present and inputs are empty.
      if (durationMs !== null) {
        const parsed = parseTimedLyrics(text, durationMs, file.name);
        if (parsed.ok) {
          setSourceMode('readable');
          if (parsed.metadata) {
            const { title: hintedTitle, artist: hintedArtist } = parsed.metadata;
            if (hintedTitle) setTitle((current) => (current.trim() ? current : hintedTitle));
            if (hintedArtist) setArtist((current) => (current.trim() ? current : hintedArtist));
          }
        } else {
          setSourceMode('editing');
        }
      } else {
        setSourceMode('auto');
      }
    } catch {
      if (request === lyricRequest.current) setLyricReadError('Could not read the lyric file.');
    }
  };

  function setManualLyrics(text: string, fileName?: string, keepAudioAssociation = false) {
    lyricRequest.current += 1;
    if (!keepAudioAssociation) beforeApply.current = null;
    setLyricReadError(null);
    setLyricFileName(fileName);
    setLyricText(text);
  }

  function cancelGeneration() {
    const active = generation.current;
    generation.current = null;
    active?.abort();
    setAlignmentProgress(null);
  }

  async function generateLyrics(language: string) {
    if (!audioBuffer || generation.current) return;
    const controller = new AbortController();
    generation.current = controller;
    setAlignmentError(null);
    setDraft(null);
    try {
      const result = await transcribeRecording(audioBuffer, {
        signal: controller.signal,
        language,
        onProgress: (progress) => {
          if (generation.current === controller) setAlignmentProgress(progress);
        },
      });
      if (generation.current === controller) setDraft(result);
    } catch (error) {
      if (generation.current === controller) {
        setAlignmentError(error instanceof Error ? error.message : 'Transcription failed.');
      }
    } finally {
      if (generation.current === controller) cancelGeneration();
    }
  }

  function applyDraft() {
    if (!draft) return;
    lyricRequest.current += 1;
    beforeApply.current ??= { text: lyricText, fileName: lyricFileName };
    setLyricReadError(null);
    setLyricFileName('generated-lyrics.json');
    setLyricText(JSON.stringify(draft.document, null, 2));
    setSourceMode('readable');
    setDraft(null);
  }

  const showReadablePrimary = lyricValidation?.ok === true && sourceMode !== 'editing';

  function audition(onsetMs: number) {
    const player = audioRef.current;
    if (!player) return;
    player.currentTime = Math.max(0, onsetMs - 300) / 1000;
    setPreviewTimeMs(Math.round(player.currentTime * 1000));
    void player.play().catch(() => undefined);
  }

  const canSave =
    title.trim().length > 0 &&
    artist.trim().length > 0 &&
    spotifyValidation.valid &&
    audioFile !== null &&
    durationMs !== null &&
    lyricValidation?.ok === true &&
    !isDecodingAudio &&
    !isSaving;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSave || !audioFile || durationMs === null || !lyricValidation?.ok) return;

    setSaveError(null);
    setDuplicateWarning(null);
    setIsSaving(true);

    try {
      const now = Date.now();
      const localId =
        prefill?.replaceSongId ||
        (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `song-${now}-${Math.random().toString(36).slice(2, 8)}`);

      const record: StoredSongRecord = {
        id: localId,
        ...(spotifyValidation.trackId ? { spotifyTrackId: spotifyValidation.trackId } : {}),
        title: title.trim(),
        artist: artist.trim(),
        durationMs,
        timingQuality: computeTimingQuality(lyricValidation.lines),
        formatVersion: SONG_FORMAT_VERSION,
        createdAt: now,
        updatedAt: now,
        audioBlob: audioFile,
        audioMimeType,
        lines: lyricValidation.lines,
      };

      const saved = await saveSongRecord(record, { allowReplace: confirmReplace });
      onSaved(saved);
    } catch (err) {
      if (err instanceof StorageError && err.code === 'duplicate-track') {
        setDuplicateWarning(err.message);
      } else if (err instanceof Error) {
        setSaveError(err.message);
      } else {
        setSaveError('Failed to save song.');
      }
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <main className="page-shell">
      <header className="app-header">
        <div>
          <p className="eyebrow">One-time local song setup</p>
          <h1>{prefill?.replaceSongId ? 'Replace saved song' : 'Set up this song'}</h1>
        </div>
        <button type="button" className="btn btn-secondary" onClick={onCancel}>
          Back to catalog
        </button>
      </header>

      <form onSubmit={handleSubmit} className="import-form" noValidate>
        <section className="card">
          <h2>1. Song details</h2>

          <div className="form-grid">
            <div className="form-field form-field-full">
              <label htmlFor="import-spotify-url">Spotify track link (optional)</label>
              <input
                id="import-spotify-url"
                type="url"
                placeholder="https://open.spotify.com/track/..."
                value={spotifyUrl}
                onChange={(e) => {
                  setSpotifyUrl(e.target.value);
                  setDuplicateWarning(null);
                }}
              />
              {!spotifyValidation.valid && (
                <p className="field-error" role="alert">
                  {spotifyValidation.error}
                </p>
              )}
              {spotifyValidation.valid && spotifyValidation.trackId && (
                <p className="field-hint">
                  Will be indexed locally under track ID <code>{spotifyValidation.trackId}</code>.
                </p>
              )}
            </div>

            <div className="form-field">
              <label htmlFor="import-title">Song title *</label>
              <input
                id="import-title"
                type="text"
                required
                placeholder="e.g. Evening Rain"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
              />
            </div>

            <div className="form-field">
              <label htmlFor="import-artist">Artist *</label>
              <input
                id="import-artist"
                type="text"
                required
                placeholder="e.g. Local Studio Band"
                value={artist}
                onChange={(e) => setArtist(e.target.value)}
              />
            </div>
          </div>
        </section>

        <section className="card">
          <h2>2. Audio recording (MP3 or WAV)</h2>
          <div className="form-field">
            <label htmlFor="import-audio-file">Select audio file *</label>
            <input
              id="import-audio-file"
              type="file"
              accept=".mp3,.wav,audio/mpeg,audio/wav"
              onChange={handleAudioChange}
            />
            <p className="field-hint">Limits: up to 40 MiB and 8 minutes per track.</p>
          </div>

          {isDecodingAudio && <p className="field-hint">Decoding and validating audio…</p>}
          {audioError && (
            <div className="alert alert-error" role="alert">
              {audioError}
            </div>
          )}
          {durationMs !== null && audioFile && (
            <div className="alert alert-success" role="status">
              Decoded <strong>{audioFile.name}</strong> ({formatDurationMs(durationMs)}).
            </div>
          )}
        </section>

        <section className="card">
          <div className="label-row">
            <h2>3. Timed lyrics (LRC, SRT, or v1 JSON)</h2>
            {showReadablePrimary ? (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setSourceMode('editing')}
              >
                Edit timed source
              </button>
            ) : (
              lyricValidation?.ok && (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => setSourceMode('readable')}
                >
                  Show readable lyrics
                </button>
              )
            )}
          </div>
          <p className="field-hint">
            Upload or paste timed lyrics, generate them from audio below, or align a plain lyric sheet with the Python CLI.
          </p>
          <div className="form-field">
            <label htmlFor="import-lyric-file">Upload .lrc, .srt, or .json file</label>
            <input
              id="import-lyric-file"
              type="file"
              accept=".lrc,.srt,.json,.txt,application/json,application/x-subrip,text/plain"
              onChange={handleLyricFileChange}
            />
          </div>

          {!showReadablePrimary && (
            <div className="form-field">
              <div className="label-row">
                <label htmlFor="import-lyric-text">Or paste timed lyrics *</label>
                <div className="inline-actions">
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => {
                      setSourceMode('editing');
                      setManualLyrics(LRC_FORMAT_EXAMPLE, 'example.lrc');
                    }}
                  >
                    Insert LRC example
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => {
                      setSourceMode('editing');
                      setManualLyrics(SRT_FORMAT_EXAMPLE, 'example.srt');
                    }}
                  >
                    Insert SRT example
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => {
                      setSourceMode('editing');
                      setManualLyrics(JSON_FORMAT_EXAMPLE, 'example.json');
                    }}
                  >
                    Insert JSON example
                  </button>
                </div>
              </div>
              <textarea
                id="import-lyric-text"
                rows={9}
                spellCheck={false}
                placeholder="[00:06.00]Paste LRC, SRT, or v1 word-timed JSON here..."
                value={lyricText}
                onChange={(e) => {
                  setSourceMode('editing');
                  setManualLyrics(e.target.value, undefined, true);
                }}
              />
            </div>
          )}
          {lyricReadError && <p className="field-error" role="alert">{lyricReadError}</p>}

          {lyricValidation && !lyricValidation.ok && (
            <div className="alert alert-error" role="alert">
              <p>{lyricValidation.error}</p>
              {lyricValidation.showFormatExamples && (
                <div className="format-examples">
                  <div>
                    <strong>Line-timed LRC example:</strong>
                    <pre>{LRC_FORMAT_EXAMPLE}</pre>
                  </div>
                  <div>
                    <strong>Line-timed SRT example:</strong>
                    <pre>{SRT_FORMAT_EXAMPLE}</pre>
                  </div>
                  <div>
                    <strong>Word-timed JSON (v1) example:</strong>
                    <pre>{JSON_FORMAT_EXAMPLE}</pre>
                  </div>
                </div>
              )}
            </div>
          )}

          {lyricValidation?.ok && (
            <div className="alert alert-success" role="status">
              Validated {lyricValidation.lines.length} timed lines (
              {formatTimingQualityLabel(computeTimingQuality(lyricValidation.lines))}).
            </div>
          )}

          {showReadablePrimary && parsedLines.length > 0 && (
            <div className="import-readable-lyrics" data-testid="import-readable-lyrics">
              {previewUrl && durationMs !== null && (
                <div className="preview-player">
                  <audio
                    ref={audioRef}
                    controls
                    src={previewUrl}
                    onTimeUpdate={(e) =>
                      setPreviewTimeMs(Math.round(e.currentTarget.currentTime * 1000))
                    }
                    onSeeked={(e) =>
                      setPreviewTimeMs(Math.round(e.currentTarget.currentTime * 1000))
                    }
                  />
                  <span className="preview-timestamp" aria-live="off">
                    {formatTimestampMs(previewTimeMs)} / {formatTimestampMs(durationMs)}
                  </span>
                </div>
              )}

              <div className="preview-lyrics" aria-label="Synchronized lyric preview">
                {parsedLines.map((line, idx) => (
                  <div
                    key={`${line.startMs}-${idx}`}
                    className={
                      idx === activePreviewLineIndex
                        ? 'preview-line preview-line-active'
                        : 'preview-line'
                    }
                  >
                    <span className="preview-line-time">{formatTimestampMs(line.startMs)}</span>
                    <div className="preview-line-text">
                      {line.text}
                      {draft && (
                        <div className="inline-actions alignment-audition">
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            onClick={() => audition(line.startMs)}
                          >
                            Audition line at {formatTimestampMillis(line.startMs)}
                          </button>
                          {line.words?.map((word) => (
                            <button
                              key={word.from}
                              type="button"
                              className="btn btn-ghost btn-sm"
                              onClick={() => audition(word.startMs)}
                            >
                              Audition {line.text.slice(word.from, word.to)} at{' '}
                              {formatTimestampMillis(word.startMs)}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          <AlignmentPanel
            ready={audioBuffer !== null}
            progress={alignmentProgress}
            draft={draft}
            error={alignmentError}
            onGenerate={generateLyrics}
            onCancel={cancelGeneration}
            onApply={applyDraft}
            onDiscard={() => setDraft(null)}
          />
        </section>

        {!showReadablePrimary && previewUrl && durationMs !== null && (
          <section className="card" aria-labelledby="preview-heading">
            <h2 id="preview-heading">{draft ? '4. Preview generated draft' : '4. Preview sync before saving'}</h2>
            <p className="field-hint">
              Seek through the recording to confirm the lyrics match this exact version (intro
              length, studio vs. live).
            </p>
            <div className="preview-player">
              <audio
                ref={audioRef}
                controls
                src={previewUrl}
                onTimeUpdate={(e) => setPreviewTimeMs(Math.round(e.currentTarget.currentTime * 1000))}
                onSeeked={(e) => setPreviewTimeMs(Math.round(e.currentTarget.currentTime * 1000))}
              />
              <span className="preview-timestamp" aria-live="off">
                {formatTimestampMs(previewTimeMs)} / {formatTimestampMs(durationMs)}
              </span>
            </div>

            {parsedLines.length > 0 && (
              <div className="preview-lyrics" aria-label="Synchronized lyric preview">
                {parsedLines.map((line, idx) => (
                  <div
                    key={`${line.startMs}-${idx}`}
                    className={
                      idx === activePreviewLineIndex
                        ? 'preview-line preview-line-active'
                        : 'preview-line'
                    }
                  >
                    <span className="preview-line-time">{formatTimestampMs(line.startMs)}</span>
                    <div className="preview-line-text">
                      {line.text}
                      {draft && (
                        <div className="inline-actions alignment-audition">
                          <button type="button" className="btn btn-ghost btn-sm" onClick={() => audition(line.startMs)}>
                            Audition line at {formatTimestampMillis(line.startMs)}
                          </button>
                          {line.words?.map((word) => (
                            <button key={word.from} type="button" className="btn btn-ghost btn-sm" onClick={() => audition(word.startMs)}>
                              Audition {line.text.slice(word.from, word.to)} at {formatTimestampMillis(word.startMs)}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}

        {duplicateWarning && (
          <div className="alert alert-warning" role="alert">
            <p>{duplicateWarning}</p>
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={confirmReplace}
                onChange={(e) => setConfirmReplace(e.target.checked)}
              />
              <span>Yes, replace the existing saved song for this Spotify link</span>
            </label>
          </div>
        )}

        {saveError && (
          <div className="alert alert-error" role="alert">
            {saveError}
          </div>
        )}

        <div className="form-actions">
          <button type="button" className="btn btn-secondary" onClick={onCancel}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={!canSave}>
            {isSaving
              ? 'Saving…'
              : confirmReplace
                ? 'Replace and pick blanks'
                : 'Save and pick blanks'}
          </button>
        </div>
      </form>
    </main>
  );
};
