import React, { useCallback, useEffect, useState } from 'react';
import { PlayableSong, SongMetadata, StoredSongRecord } from './songs/types';
import {
  deleteSongById,
  getSongById,
  listSavedSongMetadata,
  StorageError,
} from './library/storage';
import { ChooseSongScreen } from './ui/ChooseSongScreen';
import { ImportPrefill, ImportSongScreen } from './ui/ImportSongScreen';
import { StageScreen, StageSetupMode } from './ui/StageScreen';

type ScreenState =
  | { view: 'choose' }
  | { view: 'import'; prefill?: ImportPrefill }
  | { view: 'stage'; song: PlayableSong; initialSeed?: number; initialSetupMode?: StageSetupMode };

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
        setStorageWarning('Could not read saved songs from local storage.');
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

  const openStoredRecordOnStage = (
    record: StoredSongRecord,
    initialSetupMode: StageSetupMode = 'random',
  ) => {
    const playable: PlayableSong = {
      ...record,
      isDemo: false,
    };
    setScreen({
      view: 'stage',
      song: playable,
      initialSeed: readUrlSeed(),
      initialSetupMode,
    });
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
          openStoredRecordOnStage(record, 'manual');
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
        initialSetupMode={screen.initialSetupMode}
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
      onPlaySavedSong={handlePlaySavedSong}
      onOpenImportNew={(prefill) => setScreen({ view: 'import', prefill })}
      onDeleteSavedSong={handleDeleteSavedSong}
    />
  );
};

export default App;
