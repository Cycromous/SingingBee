# Fill the Chorus

An original, single-screen local music game for a host and players in the same room.

Paste a Spotify track link (used purely as a local lookup key) or pick the built-in original demo, press **Start**, and watch the lyrics advance. At randomly selected phrases or lines, the recording cuts out before the singer gives away the answer. Players sing their guess, and one press of **Reveal & continue** displays the exact original lyric and resumes playback from that exact boundary.

---

## Quick start

### Prerequisites

- Node.js 20+ (verified on Node v24.22.0 / npm 11.19.1)
- Desktop Chrome or Microsoft Edge
- Optional: Python 3.10+ (only if you want to regenerate the bundled demo WAV files)

### Install & launch

```bash
git clone https://github.com/Cycromous/SingingBee.git
cd SingingBee
npm install
npm run dev
```

*(On Windows PowerShell where script execution policy blocks `npm.ps1`, use `npm.cmd install` and `npm.cmd run dev`.)*

Open **http://127.0.0.1:5173** in Chrome or Edge. Click **Play demo** to try the built-in original song immediately with zero setup.

### Build & test commands

| Command | Purpose |
|---|---|
| `npm run dev` | Start the local development server on `http://127.0.0.1:5173` |
| `npm run typecheck` | Run TypeScript strict type checking (`tsc --noEmit`) |
| `npm run build` | Typecheck and create the production bundle in `dist/` |
| `npm run preview` | Preview the production build locally |
| `npm test` | Run unit tests (Vitest: URL parser, LRC/JSON parsers, planner, IndexedDB, transport race conditions) |
| `npm run test:e2e` | Run browser and Web Audio E2E tests (Playwright on Chrome) |
| `npm run generate:demo` | Regenerate `public/demo/sa-umaga-demo.wav` and `samples/evening-rain-sample.wav` |

---

## How Spotify links work

Spotify track links are parsed **entirely on your device** using the standard `URL` API and treated as a local catalog key—no Spotify account, API key, embed, or network access is used.

- **Accepted format:** `https://open.spotify.com/track/{22-char-id}` and `https://open.spotify.com/intl-xx/track/{22-char-id}` (with optional trailing slash; `?si=...` query parameters and `#` fragments are ignored).
- **Rejected:** HTTP links, embedded credentials, non-default ports, lookalike hosts, playlists, albums, episodes, and shortened links (`spotify.link` / `spoti.fi`, which prompt you for the full `open.spotify.com/track/...` link).
- **On a hit:** The saved recording and timed lyrics load straight into the **Ready** screen.
- **On a miss:** The one-time **Set up this song** form opens with the track link prefilled.

---

## How to add your first song

1. On the home screen, either paste a full Spotify track link (e.g., `https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT`) and click **Open song**, or click **+ Add a song** to save an unlinked local track.
2. Enter the **Song title** and **Artist**.
3. Choose a matching **MP3 or WAV** recording that you have permission to use (up to **40 MiB** and **8 minutes**).
4. Upload or paste **timed lyrics** in either **LRC** or **v1 word-timed JSON** format.
   - Ready-to-try sample files are included in `samples/`:
     - `samples/sa-umaga-word-timed.json` (matches `public/demo/sa-umaga-demo.wav`)
     - `samples/evening-rain-line-timed.lrc` (matches `samples/evening-rain-sample.wav`)
5. Use the **Preview sync** audio player and live lyric list to scrub through the track and verify that timestamps match this exact recording (intro length, studio vs. live).
6. Click **Save and open song**. Next time you paste that Spotify link (even with a different `?si=` share parameter), it loads automatically from local storage.

---

## Supported inputs & timing rules

### Audio files

- **Formats:** MP3 (`.mp3`) and WAV (`.wav`) decodable by the browser's Web Audio API.
- **Limits:** Checked before decoding—maximum **40 MiB** file size and **8 minutes** decoded duration.

### Line-timed LRC (`.lrc`)

- UTF-8, LF or CRLF line endings.
- Supported timestamp tags: `[mm:ss]`, `[mm:ss.xx]`, `[mm:ss.xxx]`.
- Repeated timestamps on one line (e.g., `[00:12.00][00:45.00]Chorus`) expand automatically.
- Standard `[offset:±ms]` is applied once (positive values display earlier).
- Recognized descriptive metadata (`[ti:]`, `[ar:]`, `[al:]`, `[by:]`, etc.) and blank cues are ignored.
- Line-timed cues always run in **whole-line blank mode** (the entire target line is hidden and audio cuts at the line's start, keeping the preceding line visible as a clue). The game never guesses word positions by dividing a line evenly.

### Word-timed JSON (`.json`, version 1)

```json
{
  "version": 1,
  "lines": [
    {
      "startMs": 11000,
      "endMs": 13800,
      "text": "Sa umaga, tayo ay aawit.",
      "words": [
        { "from": 0, "to": 2, "startMs": 11000 },
        { "from": 3, "to": 8, "startMs": 11400 },
        { "from": 10, "to": 14, "startMs": 12400 },
        { "from": 15, "to": 17, "startMs": 12800 },
        { "from": 18, "to": 23, "startMs": 13000 }
      ]
    }
  ]
}
```

- All timestamps are integer milliseconds within the decoded audio duration; `endMs` and word `to` offsets are exclusive.
- `from` / `to` are UTF-16 string offsets into `text`, preserving accents, punctuation, hyphens (`pag-ibig`), and apostrophes (`ako’y`) verbatim.
- When `words` is provided on a line, it must cover every word in that line in strictly increasing time and character order.
- Word-timed cues hide a random contiguous span of 1–3 words while leaving at least one visible word for context, cutting audio on the Web Audio clock right at the first hidden word's `startMs`.

### Challenge selection rules

- Default: **3 challenges** per song (adjustable 1–5 on the Ready screen).
- Excludes empty lines, instrumental markers (e.g., `[Instrumental]`, `♪`), and cues starting in the first **5 seconds**.
- Enforces at least **8 seconds** between challenge cuts using seeded DP/backtracking so the planner finds the largest feasible set up to the requested count.

---

## Local storage behavior

- Imported songs (metadata, audio `Blob`, and normalized lyrics) are stored atomically in **IndexedDB** (`fill-the-chorus-catalog`) inside the current browser profile.
- Clearing browser site data removes imported songs.
- Only the currently active song is decoded into memory; audio resources are released when you exit to the catalog.
- Replacing an existing Spotify-linked song requires deliberate confirmation; if saving fails, the previous version remains intact.
- The built-in original demo (**Sa Umaga**) loads from bundled static assets (`public/demo/sa-umaga-demo.wav`) and remains playable even if IndexedDB is unavailable or external network traffic is blocked.

---

## Original demo provenance

- **Track:** *Sa Umaga (Original Demo)* by Fill the Chorus Studio (`38s`, word-timed).
- **Generator:** `scripts/generate-demo-audio.py` synthesizes each word at its exact millisecond timestamp using Windows SAPI TTS (with a deterministic formant-synthesis fallback) mixed over an original electric-piano chord progression.
- Contains no copyrighted material and requires no external credentials or services.

---

## Keyboard controls on stage

- **Ready:** `Enter` or `Space` on focused **Start** button.
- **Playing / Paused:** `P` to pause/resume (shortcuts never intercept typing inside form inputs).
- **Guessing:** `Enter` or `Space` activates the auto-focused **Reveal & continue** button once (held-key repeats and duplicate clicks are ignored).

---

## Hosting a live round (Animated Live Stage)

1. **Open a song** from the catalog, by pasting its local Spotify track link, or by clicking **Play demo**.
2. **Choose your blanking mode on Ready:**
   - **Random** (default): chooses 1–5 spaced blanks automatically (the only mode shown for wholly word-timed tracks like the built-in demo).
   - **Pick lines** (shown on line-timed LRC and mixed tracks): opens a host preparation checklist with exact millisecond timestamps and lyric text so you can choose specific occurrences before projecting. Switching between **Random** and **Pick lines** preserves your draft for the current song visit.
3. **Calibrate per-line stop offsets (−100 / 0 / +100 ms):**
   - **−100 ms** stops audio 100 ms *before* the normalized LRC timestamp—useful when the singer enters slightly early or to leave extra breathing room. Pressing **Reveal & continue** displays the full line immediately and resumes from that earlier stop without flickering back to the previous line.
   - **0 ms** stops audio right on the normalized LRC timestamp.
   - **+100 ms** stops audio 100 ms *after* the normalized LRC timestamp—useful when an LRC tag is slightly early. The line enters already masked at its original start, stops at the +100 ms boundary, and resumes from that same boundary on reveal.
   - Invalid offsets (before `00:00.000`, at/past line end or track end, or colliding/reversed stops) are flagged inline and block **Start** until corrected.
4. **Press Start** to lock the selected challenges and unmount the host picker so no unrevealed lyrics exist in the stage DOM or accessibility tree. The low-contrast ambient backdrop and 16-bar audio-reactive spectrum respond to the live Web Audio output, settle when paused or guessing, and honor `prefers-reduced-motion`.
5. **Run the round & replay:** Press **Reveal & continue** (or `Space` / `Enter`) once at each stop to display the exact answer and resume audio from the adjusted cut. After the outro:
   - **Play again** returns to **Ready**—drawing a fresh seed in **Random** mode, or keeping your hand-picked lines ready to replay or tweak in **Pick lines** mode.
   - **Choose another song** releases audio resources and returns to the catalog (reopening the song starts a fresh setup).
