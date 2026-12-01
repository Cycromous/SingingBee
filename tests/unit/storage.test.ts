import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import {
  deleteSongById,
  getSongBySpotifyTrackId,
  listSavedSongMetadata,
  saveSongRecord,
  StorageError,
} from '../../src/library/storage';
import { parseSpotifyTrackUrl } from '../../src/library/spotifyUrl';
import { SONG_FORMAT_VERSION, StoredSongRecord } from '../../src/songs/types';

function makeRecord(overrides: Partial<StoredSongRecord> = {}): StoredSongRecord {
  const now = Date.now();
  return {
    id: `song-${Math.random().toString(36).slice(2)}`,
    title: 'Sample Song',
    artist: 'Sample Artist',
    durationMs: 30000,
    timingQuality: 'line-timed',
    formatVersion: SONG_FORMAT_VERSION,
    createdAt: now,
    updatedAt: now,
    audioBlob: new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'audio/wav' }),
    audioMimeType: 'audio/wav',
    lines: [{ startMs: 6000, endMs: 10000, text: 'Hello world' }],
    ...overrides,
  };
}

describe('IndexedDB catalog storage', () => {
  it('recovers the same recording when pasting the link with a different share query', async () => {
    const dbName = `test-db-${Date.now()}-1`;
    const firstPaste = parseSpotifyTrackUrl(
      'https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT?si=firstShareToken',
    );
    expect(firstPaste.ok).toBe(true);
    if (!firstPaste.ok) return;

    const saved = await saveSongRecord(
      makeRecord({ spotifyTrackId: firstPaste.trackId, title: 'Saved Track' }),
      { dbName },
    );

    const secondPaste = parseSpotifyTrackUrl(
      'https://open.spotify.com/intl-ph/track/4cOdK2wGLETKBW3PvgPWqT/?si=differentShareToken',
    );
    expect(secondPaste.ok).toBe(true);
    if (!secondPaste.ok) return;

    const found = await getSongBySpotifyTrackId(secondPaste.trackId, dbName);
    expect(found).not.toBeNull();
    expect(found?.id).toBe(saved.id);
    expect(found?.title).toBe('Saved Track');
  });

  it('requires deliberate replacement for duplicate Spotify track IDs and preserves previous version on rejection', async () => {
    const dbName = `test-db-${Date.now()}-2`;
    const trackId = '7qiZfU4dY1lWllzX7mPBI3';
    await saveSongRecord(makeRecord({ spotifyTrackId: trackId, title: 'Original Version' }), {
      dbName,
    });

    await expect(
      saveSongRecord(makeRecord({ spotifyTrackId: trackId, title: 'Accidental Overwrite' }), {
        dbName,
      }),
    ).rejects.toThrow(StorageError);

    const stillOriginal = await getSongBySpotifyTrackId(trackId, dbName);
    expect(stillOriginal?.title).toBe('Original Version');

    await saveSongRecord(makeRecord({ spotifyTrackId: trackId, title: 'Deliberate Replacement' }), {
      dbName,
      allowReplace: true,
    });
    const replaced = await getSongBySpotifyTrackId(trackId, dbName);
    expect(replaced?.title).toBe('Deliberate Replacement');
  });

  it('allows multiple unlinked songs without unique index collisions and supports delete', async () => {
    const dbName = `test-db-${Date.now()}-3`;
    const a = await saveSongRecord(makeRecord({ title: 'Unlinked A' }), { dbName });
    const b = await saveSongRecord(makeRecord({ title: 'Unlinked B' }), { dbName });

    const list = await listSavedSongMetadata(dbName);
    expect(list.map((s) => s.title).sort()).toEqual(['Unlinked A', 'Unlinked B']);

    await deleteSongById(a.id, dbName);
    const afterDelete = await listSavedSongMetadata(dbName);
    expect(afterDelete.map((s) => s.id)).toEqual([b.id]);
  });
});
