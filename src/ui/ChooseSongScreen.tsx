import React from 'react';
import { SongMetadata } from '../songs/types';
import { formatDurationMs, formatTimingQualityLabel } from './formatTime';

export interface ChooseSongScreenProps {
  savedSongs: SongMetadata[];
  storageWarning: string | null;
  onPlaySavedSong: (songId: string) => void;
  onOpenImportNew: (prefill?: { spotifyUrl?: string; replaceSongId?: string }) => void;
  onDeleteSavedSong: (songId: string) => Promise<void>;
}

export const ChooseSongScreen: React.FC<ChooseSongScreenProps> = ({
  savedSongs,
  storageWarning,
  onPlaySavedSong,
  onOpenImportNew,
  onDeleteSavedSong,
}) => {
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

      {storageWarning && (
        <div className="alert alert-warning" role="status">
          {storageWarning}
        </div>
      )}

      <section className="catalog-section" aria-labelledby="saved-heading">
        <h2 id="saved-heading">Song Catalog</h2>
        {savedSongs.length === 0 ? (
          <div className="empty-state">
            <p>No custom songs saved in this browser profile yet.</p>
            <p className="field-hint">
              Select <strong>Add a song</strong>{' '}
              to import an MP3/WAV recording with LRC, SRT, or word-timed JSON lyrics.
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
          site data removes saved imports.
        </p>
      </section>
    </main>
  );
};
