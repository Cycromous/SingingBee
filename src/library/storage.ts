import { SONG_FORMAT_VERSION, SongMetadata, StoredSongRecord } from '../songs/types';

export const DB_NAME = 'fill-the-chorus-catalog';
export const DB_VERSION = 1;
export const SONGS_STORE = 'songs';
export const SPOTIFY_INDEX = 'by_spotify_track_id';

export class StorageError extends Error {
  readonly code: 'unavailable' | 'quota-exceeded' | 'duplicate-track' | 'transaction-failed';

  constructor(
    code: 'unavailable' | 'quota-exceeded' | 'duplicate-track' | 'transaction-failed',
    message: string,
  ) {
    super(message);
    this.name = 'StorageError';
    this.code = code;
  }
}

function isQuotaError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const name = (err as { name?: string }).name ?? '';
  return (
    name === 'QuotaExceededError' ||
    name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    name === 'QuotaExceeded'
  );
}

export function isIndexedDbAvailable(): boolean {
  try {
    return typeof indexedDB !== 'undefined' && indexedDB !== null;
  } catch {
    return false;
  }
}

export function openCatalogDb(dbName = DB_NAME): Promise<IDBDatabase> {
  if (!isIndexedDbAvailable()) {
    return Promise.reject(
      new StorageError(
        'unavailable',
        'Local browser storage (IndexedDB) is unavailable in this session. The built-in demo remains playable, but custom songs cannot be saved.',
      ),
    );
  }

  return new Promise((resolve, reject) => {
    let request: IDBOpenDBRequest;
    try {
      request = indexedDB.open(dbName, DB_VERSION);
    } catch {
      reject(
        new StorageError(
          'unavailable',
          'Could not open local browser storage (IndexedDB). Check browser privacy settings.',
        ),
      );
      return;
    }

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(SONGS_STORE)) {
        const store = db.createObjectStore(SONGS_STORE, { keyPath: 'id' });
        store.createIndex(SPOTIFY_INDEX, 'spotifyTrackId', { unique: true });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => {
      reject(
        new StorageError(
          'unavailable',
          request.error?.message || 'Could not open local song catalog.',
        ),
      );
    };
  });
}

function stripUndefinedSpotifyId(record: StoredSongRecord): StoredSongRecord {
  const copy: StoredSongRecord = {
    ...record,
    formatVersion: SONG_FORMAT_VERSION,
  };
  if (!copy.spotifyTrackId) {
    delete copy.spotifyTrackId;
  }
  return copy;
}

export interface SaveSongOptions {
  allowReplace?: boolean;
  dbName?: string;
}

/**
 * Atomically saves a song record (metadata, audio Blob, and normalized lines) in one transaction.
 * If a song with the same spotifyTrackId already exists and allowReplace is not true,
 * rejects with StorageError('duplicate-track') without touching the existing record.
 */
export async function saveSongRecord(
  record: StoredSongRecord,
  options: SaveSongOptions = {},
): Promise<StoredSongRecord> {
  const db = await openCatalogDb(options.dbName);
  const cleanRecord = stripUndefinedSpotifyId(record);

  try {
    return await new Promise<StoredSongRecord>((resolve, reject) => {
      const tx = db.transaction(SONGS_STORE, 'readwrite');
      const store = tx.objectStore(SONGS_STORE);
      let finalRecord = cleanRecord;

      tx.oncomplete = () => resolve(finalRecord);
      tx.onerror = () => {
        if (isQuotaError(tx.error)) {
          reject(
            new StorageError(
              'quota-exceeded',
              'Browser storage is full. Delete an older saved song or use a smaller audio file and try again.',
            ),
          );
          return;
        }
        reject(
          new StorageError(
            'transaction-failed',
            tx.error?.message || 'Failed to save song to local storage.',
          ),
        );
      };
      tx.onabort = () => {
        if (isQuotaError(tx.error)) {
          reject(
            new StorageError(
              'quota-exceeded',
              'Browser storage is full. Delete an older saved song or use a smaller audio file and try again.',
            ),
          );
        }
      };

      const commitPut = (recordToSave: StoredSongRecord) => {
        finalRecord = recordToSave;
        try {
          store.put(recordToSave);
        } catch (err) {
          tx.abort();
          if (isQuotaError(err)) {
            reject(
              new StorageError(
                'quota-exceeded',
                'Browser storage is full. Delete an older saved song or use a smaller audio file.',
              ),
            );
          } else {
            reject(
              new StorageError(
                'transaction-failed',
                err instanceof Error ? err.message : 'Failed to store song.',
              ),
            );
          }
        }
      };

      if (cleanRecord.spotifyTrackId) {
        const idx = store.index(SPOTIFY_INDEX);
        const lookupReq = idx.get(cleanRecord.spotifyTrackId);
        lookupReq.onsuccess = () => {
          const existing = lookupReq.result as StoredSongRecord | undefined;
          if (existing && existing.id !== cleanRecord.id) {
            if (!options.allowReplace) {
              tx.abort();
              reject(
                new StorageError(
                  'duplicate-track',
                  `A saved song ("${existing.title}") is already linked to this Spotify track. Confirm replacement to overwrite it.`,
                ),
              );
              return;
            }
            // Reuse existing stable local id so replacement is atomic in one put
            commitPut({
              ...cleanRecord,
              id: existing.id,
              createdAt: existing.createdAt,
              updatedAt: Date.now(),
            });
          } else {
            commitPut(cleanRecord);
          }
        };
      } else {
        commitPut(cleanRecord);
      }
    });
  } finally {
    db.close();
  }
}

export async function getSongBySpotifyTrackId(
  spotifyTrackId: string,
  dbName = DB_NAME,
): Promise<StoredSongRecord | null> {
  const db = await openCatalogDb(dbName);
  try {
    return await new Promise<StoredSongRecord | null>((resolve, reject) => {
      const tx = db.transaction(SONGS_STORE, 'readonly');
      const idx = tx.objectStore(SONGS_STORE).index(SPOTIFY_INDEX);
      const req = idx.get(spotifyTrackId);
      req.onsuccess = () => resolve((req.result as StoredSongRecord | undefined) ?? null);
      req.onerror = () =>
        reject(new StorageError('transaction-failed', req.error?.message || 'Lookup failed.'));
    });
  } finally {
    db.close();
  }
}

export async function getSongById(
  id: string,
  dbName = DB_NAME,
): Promise<StoredSongRecord | null> {
  const db = await openCatalogDb(dbName);
  try {
    return await new Promise<StoredSongRecord | null>((resolve, reject) => {
      const tx = db.transaction(SONGS_STORE, 'readonly');
      const req = tx.objectStore(SONGS_STORE).get(id);
      req.onsuccess = () => resolve((req.result as StoredSongRecord | undefined) ?? null);
      req.onerror = () =>
        reject(new StorageError('transaction-failed', req.error?.message || 'Read failed.'));
    });
  } finally {
    db.close();
  }
}

export async function listSavedSongMetadata(dbName = DB_NAME): Promise<SongMetadata[]> {
  const db = await openCatalogDb(dbName);
  try {
    return await new Promise<SongMetadata[]>((resolve, reject) => {
      const tx = db.transaction(SONGS_STORE, 'readonly');
      const req = tx.objectStore(SONGS_STORE).getAll();
      req.onsuccess = () => {
        const records = (req.result as StoredSongRecord[]) ?? [];
        const metas: SongMetadata[] = records
          .map((r) => ({
            id: r.id,
            ...(r.spotifyTrackId ? { spotifyTrackId: r.spotifyTrackId } : {}),
            title: r.title,
            artist: r.artist,
            durationMs: r.durationMs,
            timingQuality: r.timingQuality,
            formatVersion: r.formatVersion,
            createdAt: r.createdAt,
            updatedAt: r.updatedAt,
          }))
          .sort((a, b) => b.updatedAt - a.updatedAt);
        resolve(metas);
      };
      req.onerror = () =>
        reject(new StorageError('transaction-failed', req.error?.message || 'Could not list songs.'));
    });
  } finally {
    db.close();
  }
}

export async function deleteSongById(id: string, dbName = DB_NAME): Promise<void> {
  const db = await openCatalogDb(dbName);
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(SONGS_STORE, 'readwrite');
      tx.objectStore(SONGS_STORE).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () =>
        reject(new StorageError('transaction-failed', tx.error?.message || 'Delete failed.'));
    });
  } finally {
    db.close();
  }
}
