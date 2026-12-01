import React, { useCallback, useEffect, useState } from 'react';
import { BUILT_IN_DEMO_SONG } from './songs/demoSong';
import { PlayableSong, SongMetadata, StoredSongRecord } from './songs/types';
import {
  deleteSongById,
  getSongById,
  getSongBySpotifyTrackId,
  listSavedSongMetadata,
  StorageError,
} from './library/storage';
import { ChooseSongScreen } from './ui/ChooseSongScreen';
import { ImportPrefill, ImportSongScreen } from './ui/ImportSongScreen';
import { StageScreen } from './ui/StageScreen';

type ScreenState =
  | { view: 'choose' }
  | { view: 'import'; prefill?: ImportPrefill }
  | { view: 'stage'; song: PlayableSong; initialSeed?: number };

export const App: React.FC = () => {
  const [screen, setScreen] = useState<ScreenState>({ view: 'choose' });
  const [savedSongs, setSavedSongs] = useState<SongMetadata[]>([]);
  const [storageWarning, setStorageWarning] = useState<string | null>(null);

  const refreshCatalog = useCallback(async () => {
    try {
      const list = await listSavedSongMetadata();
      setSavedSongs(list);
      setStorageWarning(null);
    } catch (err) {
      if (err instanceof StorageError && err.code === 'unavailable') {
        setStorageWarning(err.message);
      } else {
        setStorageWarning('Could not read saved songs from local storage. The built-in demo remains playable.');
      }
      setSavedSongs([]);
    }
  }, []);

  useEffect(() => {
    void refreshCatalog();
  }, [refreshCatalog]);

  // Allow optional deterministic seed via URL query (?seed=12345) for reproducible testing
  const readUrlSeed = (): number | undefined => {
    const param = new URLSearchParams(window.location.search).get('seed');
    if (!param) return undefined;
    const parsed = Number(param);
    return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
  };

  const openStoredRecordOnStage = (record: StoredSongRecord) => {
    const playable: PlayableSong = {
      ...record,
      isDemo: false,
    };
    setScreen({ view: 'stage', song: playable, initialSeed: readUrlSeed() });
  };

  const handlePlayDemo = () => {
    setScreen({ view: 'stage', song: BUILT_IN_DEMO_SONG, initialSeed: readUrlSeed() });
  };

  const handlePlaySavedSong = async (songId: string) => {
    try {
      const record = await getSongById(songId);
      if (!record) {
        setStorageWarning('That saved song could not be found in local storage.');
        await refreshCatalog();
        return;
      }
      openStoredRecordOnStage(record);
    } catch {
      setStorageWarning('Could not load that song from local storage.');
    }
  };

  const handleLookupSpotifyTrack = async (trackId: string, canonicalUrl: string) => {
    try {
      const match = await getSongBySpotifyTrackId(trackId);
      if (match) {
        openStoredRecordOnStage(match);
        return;
      }
      setScreen({
        view: 'import',
        prefill: {
          spotifyUrl: canonicalUrl,
          spotifyTrackId: trackId,
          fromLookupMiss: true,
        },
      });
    } catch {
      setScreen({
        view: 'import',
        prefill: {
          spotifyUrl: canonicalUrl,
          spotifyTrackId: trackId,
          fromLookupMiss: true,
        },
      });
    }
  };

  const handleDeleteSavedSong = async (songId: string) => {
    try {
      await deleteSongById(songId);
      await refreshCatalog();
    } catch {
      setStorageWarning('Could not delete that song from local storage.');
    }
  };

  if (screen.view === 'import') {
    return (
      <ImportSongScreen
        prefill={screen.prefill}
        onCancel={() => setScreen({ view: 'choose' })}
        onSaved={(record) => {
          void refreshCatalog();
          openStoredRecordOnStage(record);
        }}
      />
    );
  }

  if (screen.view === 'stage') {
    return (
      <StageScreen
        key={screen.song.id}
        song={screen.song}
        initialSeed={screen.initialSeed}
        onExitToCatalog={() => {
          setScreen({ view: 'choose' });
          void refreshCatalog();
        }}
      />
    );
  }

  return (
    <ChooseSongScreen
      savedSongs={savedSongs}
      storageWarning={storageWarning}
      onPlayDemo={handlePlayDemo}
      onPlaySavedSong={handlePlaySavedSong}
      onLookupSpotifyTrack={handleLookupSpotifyTrack}
      onOpenImportNew={(prefill) => setScreen({ view: 'import', prefill })}
      onDeleteSavedSong={handleDeleteSavedSong}
    />
  );
};

export default App;
