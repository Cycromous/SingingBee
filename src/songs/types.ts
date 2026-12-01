export const SONG_FORMAT_VERSION = 1;

export interface WordTiming {
  /** UTF-16 inclusive start offset into LyricLine.text */
  from: number;
  /** UTF-16 exclusive end offset into LyricLine.text */
  to: number;
  /** Integer milliseconds from start of recording */
  startMs: number;
}

export interface LyricLine {
  /** Integer milliseconds from start of recording */
  startMs: number;
  /** Exclusive integer milliseconds from start of recording */
  endMs: number;
  /** Original unnormalized display text */
  text: string;
  /** Optional complete word-level timings for this line */
  words?: WordTiming[];
}

export type TimingQuality = 'word-timed' | 'line-timed' | 'mixed';

export interface JsonLyricImportV1 {
  version: 1;
  lines: Array<{
    startMs: number;
    endMs: number;
    text: string;
    words?: WordTiming[];
  }>;
}

export interface SongMetadata {
  id: string;
  /**
   * Optional unique 22-character Spotify track ID used purely as a local lookup key.
   * Omitted on unlinked records so IndexedDB unique index stays clean.
   */
  spotifyTrackId?: string;
  title: string;
  artist: string;
  durationMs: number;
  timingQuality: TimingQuality;
  formatVersion: number;
  createdAt: number;
  updatedAt: number;
}

export interface StoredSongRecord extends SongMetadata {
  audioBlob: Blob;
  audioMimeType: string;
  lines: LyricLine[];
}

export interface DemoSongRecord extends SongMetadata {
  audioUrl: string;
  lines: LyricLine[];
  isDemo: true;
  provenance: string;
}

export type PlayableSong =
  | (StoredSongRecord & { isDemo?: false; audioUrl?: undefined })
  | (DemoSongRecord & { audioBlob?: undefined });

export function computeTimingQuality(lines: ReadonlyArray<LyricLine>): TimingQuality {
  if (lines.length === 0) {
    return 'line-timed';
  }
  let withWords = 0;
  for (const line of lines) {
    if (line.words && line.words.length > 0) {
      withWords += 1;
    }
  }
  if (withWords === 0) return 'line-timed';
  if (withWords === lines.length) return 'word-timed';
  return 'mixed';
}
