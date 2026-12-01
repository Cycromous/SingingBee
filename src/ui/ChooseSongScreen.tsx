import React, { useState } from 'react';
import { BUILT_IN_DEMO_SONG } from '../songs/demoSong';
import { SongMetadata } from '../songs/types';
import { parseSpotifyTrackUrl } from '../library/spotifyUrl';
import { formatDurationMs, formatTimingQualityLabel } from './formatTime';

export interface ChooseSongScreenProps {
  savedSongs: SongMetadata[];
  storageWarning: string | null;
  onPlayDemo: () => void;
  onPlaySavedSong: (songId: string) => void;
  onLookupSpotifyTrack: (trackId: string, canonicalUrl: string) => Promise<void>;
  onOpenImportNew: (prefill?: { spotifyUrl?: string; spotifyTrackId?: string; replaceSongId?: string }) => void;
  onDeleteSavedSong: (songId: string) => Promise<void>;
}

export const ChooseSongScreen: React.FC<ChooseSongScreenProps> = ({
  savedSongs,
  storageWarning,
  onPlayDemo,
  onPlaySavedSong,
  onLookupSpotifyTrack,
  onOpenImportNew,
  onDeleteSavedSong,
}) => {
  const [spotifyInput, setSpotifyInput] = useState('');
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [isLookingUp, setIsLookingUp] = useState(false);

  const handleLookupSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLookupError(null);
    const parsed = parseSpotifyTrackUrl(spotifyInput);
    if (!parsed.ok) {
      setLookupError(parsed.message);
      return;
    }
    setIsLookingUp(true);
    try {
      await onLookupSpotifyTrack(parsed.trackId, parsed.canonicalUrl);
    } finally {
      setIsLookingUp(false);
    }
  };

  return (
    <main className="page-shell">
      <header className="app-header">
        <div>
          <p className="eyebrow">Single-screen local music game</p>
          <h1>Fill the Chorus</h1>
        </div>
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() => onOpenImportNew()}
        >
          + Add a song
        </button>
      </header>

      <section className="info-banner" aria-label="How Spotify links work">
        <strong>Local catalog lookup:</strong> Pasting a Spotify track link only identifies a song
        saved on this device—no Spotify account, API key, or internet access is used. If the link
        matches a song you already set up, it loads immediately. If not, you can import your own
        audio file and timed lyrics once and reuse that link anytime.
      </section>

      {storageWarning && (
        <div className="alert alert-warning" role="status">
          {storageWarning}
        </div>
      )}

      <section className="card lookup-card" aria-labelledby="lookup-heading">
        <h2 id="lookup-heading">Find a song by Spotify track link</h2>
        <form onSubmit={handleLookupSubmit} className="lookup-form" noValidate>
          <label htmlFor="spotify-link-input" className="sr-only">
            Spotify track link
          </label>
          <input
            id="spotify-link-input"
            type="url"
            inputMode="url"
            autoComplete="off"
            spellCheck={false}
            placeholder="https://open.spotify.com/track/..."
            value={spotifyInput}
            onChange={(e) => {
              setSpotifyInput(e.target.value);
              if (lookupError) setLookupError(null);
            }}
            aria-describedby={lookupError ? 'lookup-error' : 'lookup-hint'}
          />
          <button type="submit" className="btn btn-primary" disabled={isLookingUp}>
            {isLookingUp ? 'Checking…' : 'Open song'}
          </button>
        </form>
        <p id="lookup-hint" className="field-hint">
          Accepts full <code>https://open.spotify.com/track/…</code> or{' '}
          <code>/intl-xx/track/…</code> links. Query parameters like <code>?si=…</code> are ignored.
        </p>
        {lookupError && (
          <div id="lookup-error" className="alert alert-error" role="alert">
            {lookupError}
          </div>
        )}
      </section>

      <section className="catalog-section" aria-labelledby="demo-heading">
        <h2 id="demo-heading">Built-in playable demo</h2>
        <article className="song-card song-card-demo">
          <div className="song-meta">
            <div className="song-title-row">
              <h3>{BUILT_IN_DEMO_SONG.title}</h3>
              <span className="badge badge-accent">Ready to play</span>
              <span className="badge">{formatTimingQualityLabel(BUILT_IN_DEMO_SONG.timingQuality)}</span>
            </div>
            <p className="song-artist">
              {BUILT_IN_DEMO_SONG.artist} · {formatDurationMs(BUILT_IN_DEMO_SONG.durationMs)}
            </p>
            <p className="song-provenance">{BUILT_IN_DEMO_SONG.provenance}</p>
          </div>
          <div className="song-actions">
            <button type="button" className="btn btn-primary" onClick={onPlayDemo}>
              Play demo
            </button>
          </div>
        </article>
      </section>

      <section className="catalog-section" aria-labelledby="saved-heading">
        <div className="section-header-row">
          <h2 id="saved-heading">Your local song catalog ({savedSongs.length})</h2>
        </div>

        {savedSongs.length === 0 ? (
          <div className="empty-state">
            <p>No custom songs saved in this browser profile yet.</p>
            <p className="field-hint">
              Paste a Spotify track link above to set one up, or click <strong>Add a song</strong>{' '}
              to import an MP3/WAV recording with LRC or word-timed JSON lyrics.
            </p>
          </div>
        ) : (
          <ul className="song-list">
            {savedSongs.map((song) => (
              <li key={song.id} className="song-card">
                <div className="song-meta">
                  <div className="song-title-row">
                    <h3>{song.title}</h3>
                    <span className="badge">{formatTimingQualityLabel(song.timingQuality)}</span>
                    {song.spotifyTrackId && (
                      <span className="badge badge-subtle" title={`Spotify track ID: ${song.spotifyTrackId}`}>
                        Spotify linked
                      </span>
                    )}
                  </div>
                  <p className="song-artist">
                    {song.artist} · {formatDurationMs(song.durationMs)}
                  </p>
                </div>
                <div className="song-actions">
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => onPlaySavedSong(song.id)}
                  >
                    Play
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() =>
                      onOpenImportNew({
                        spotifyUrl: song.spotifyTrackId
                          ? `https://open.spotify.com/track/${song.spotifyTrackId}`
                          : undefined,
                        spotifyTrackId: song.spotifyTrackId,
                        replaceSongId: song.id,
                      })
                    }
                  >
                    Replace
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost"
                    onClick={() => void onDeleteSavedSong(song.id)}
                    aria-label={`Delete ${song.title}`}
                  >
                    Delete
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}

        <p className="storage-footnote">
          Imported recordings and lyrics stay locally in this browser profile (IndexedDB). Clearing
          site data removes saved imports; the built-in demo always remains playable.
        </p>
      </section>
    </main>
  );
};
