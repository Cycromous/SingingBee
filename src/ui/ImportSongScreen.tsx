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
  parseTimedLyrics,
} from '../library/lyricParsers';
import { validateAndDecodeAudioFile } from '../library/audioValidation';
import { saveSongRecord, StorageError } from '../library/storage';
import { formatDurationMs, formatTimestampMs, formatTimingQualityLabel } from './formatTime';

export interface ImportPrefill {
  spotifyUrl?: string;
  spotifyTrackId?: string;
  replaceSongId?: string;
  fromLookupMiss?: boolean;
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

  const [lyricText, setLyricText] = useState('');
  const [lyricFileName, setLyricFileName] = useState<string | undefined>(undefined);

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

  const parsedLines: LyricLine[] = lyricValidation?.ok ? lyricValidation.lines : [];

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
    setAudioError(null);
    setSaveError(null);
    setDurationMs(null);
    setAudioFile(null);

    if (!file) return;

    setIsDecodingAudio(true);
    try {
      const result = await validateAndDecodeAudioFile(file);
      if (!result.ok) {
        setAudioError(result.message);
        return;
      }
      setAudioFile(file);
      setAudioMimeType(result.mimeType);
      setDurationMs(result.durationMs);
      // Suggest a default title from filename if blank
      if (!title.trim()) {
        const base = file.name.replace(/\.(mp3|wav)$/i, '').replace(/[_-]+/g, ' ').trim();
        if (base) setTitle(base);
      }
    } finally {
      setIsDecodingAudio(false);
    }
  };

  const handleLyricFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setLyricFileName(file.name);
    const text = await file.text();
    setLyricText(text);
    // Extract LRC metadata hints if present and inputs are empty
    if (durationMs !== null) {
      const parsed = parseTimedLyrics(text, durationMs, file.name);
      if (parsed.ok && parsed.metadata) {
        if (!title.trim() && parsed.metadata.title) setTitle(parsed.metadata.title);
        if (!artist.trim() && parsed.metadata.artist) setArtist(parsed.metadata.artist);
      }
    }
  };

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

      {prefill?.fromLookupMiss && (
        <div className="info-banner" role="status">
          <strong>Not saved yet:</strong> That Spotify track link is not in your local catalog yet.
          Attach your matching audio file and timed lyrics below—next time you paste the link, it
          will load automatically.
        </div>
      )}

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
          <h2>3. Timed lyrics (LRC or v1 JSON)</h2>
          <div className="form-field">
            <label htmlFor="import-lyric-file">Upload .lrc or .json file</label>
            <input
              id="import-lyric-file"
              type="file"
              accept=".lrc,.json,.txt,application/json,text/plain"
              onChange={handleLyricFileChange}
            />
          </div>

          <div className="form-field">
            <div className="label-row">
              <label htmlFor="import-lyric-text">Or paste timed lyrics *</label>
              <div className="inline-actions">
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => {
                    setLyricFileName('example.lrc');
                    setLyricText(LRC_FORMAT_EXAMPLE);
                  }}
                >
                  Insert LRC example
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => {
                    setLyricFileName('example.json');
                    setLyricText(JSON_FORMAT_EXAMPLE);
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
              placeholder="[00:06.00]Paste LRC lines or v1 word-timed JSON here..."
              value={lyricText}
              onChange={(e) => {
                setLyricText(e.target.value);
                setLyricFileName(undefined);
              }}
            />
          </div>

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
        </section>

        {previewUrl && durationMs !== null && (
          <section className="card" aria-labelledby="preview-heading">
            <h2 id="preview-heading">4. Preview sync before saving</h2>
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
                    <span className="preview-line-text">{line.text}</span>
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
            {isSaving ? 'Saving…' : confirmReplace ? 'Replace and open song' : 'Save and open song'}
          </button>
        </div>
      </form>
    </main>
  );
};
