import {
  computeTimingQuality,
  DemoSongRecord,
  LyricLine,
  SONG_FORMAT_VERSION,
} from './types';

export const DEMO_SONG_ID = 'demo-sa-umaga-v1';
export const DEMO_AUDIO_URL = '/demo/sa-umaga-demo.wav';

export const DEMO_LYRIC_LINES: LyricLine[] = [
  {
    startMs: 1200,
    endMs: 4600,
    text: 'Pakinggan ang himig ng bagong araw.',
    words: [
      { from: 0, to: 9, startMs: 1200 },
      { from: 10, to: 13, startMs: 2000 },
      { from: 14, to: 19, startMs: 2400 },
      { from: 20, to: 22, startMs: 3000 },
      { from: 23, to: 29, startMs: 3300 },
      { from: 30, to: 34, startMs: 4000 },
    ],
  },
  {
    startMs: 11000,
    endMs: 13800,
    text: 'Sa umaga, tayo ay aawit.',
    words: [
      { from: 0, to: 2, startMs: 11000 },
      { from: 3, to: 8, startMs: 11400 },
      { from: 10, to: 14, startMs: 12400 },
      { from: 15, to: 17, startMs: 12800 },
      { from: 18, to: 23, startMs: 13000 },
    ],
  },
  {
    startMs: 21500,
    endMs: 24900,
    text: 'Sa pag-ibig, ako’y laging masaya.',
    words: [
      { from: 0, to: 2, startMs: 21500 },
      { from: 3, to: 11, startMs: 21900 },
      { from: 13, to: 18, startMs: 22800 },
      { from: 19, to: 25, startMs: 23500 },
      { from: 26, to: 32, startMs: 24200 },
    ],
  },
  {
    startMs: 32500,
    endMs: 35800,
    text: 'Sabay-sabay nating ituloy ang kanta.',
    words: [
      { from: 0, to: 11, startMs: 32500 },
      { from: 12, to: 18, startMs: 33400 },
      { from: 19, to: 25, startMs: 34100 },
      { from: 26, to: 29, startMs: 34800 },
      { from: 30, to: 35, startMs: 35200 },
    ],
  },
];

export const BUILT_IN_DEMO_SONG: DemoSongRecord = {
  id: DEMO_SONG_ID,
  title: 'Sa Umaga (Original Demo)',
  artist: 'Fill the Chorus Studio',
  durationMs: 38000,
  lines: DEMO_LYRIC_LINES,
  timingQuality: computeTimingQuality(DEMO_LYRIC_LINES),
  formatVersion: SONG_FORMAT_VERSION,
  createdAt: 1735689600000,
  updatedAt: 1735689600000,
  audioUrl: DEMO_AUDIO_URL,
  isDemo: true,
  provenance:
    'Original composition and locally synthesized vocal track (scripts/generate-demo-audio.py). No external accounts or licenses required.',
};
