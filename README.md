# Fill the Chorus

An original, single-screen local music game for a host and players in the same room.

Import a song, then press **Start** and watch the lyrics advance. At randomly selected phrases or lines, the recording cuts out before the singer gives away the answer. Players sing their guess, and one press of **Reveal & continue** displays the exact original lyric and resumes playback from that exact boundary.

---

## Quick start

### Prerequisites

- Node.js 20+ (verified on Node v24.22.0 / npm 11.19.1)
- Desktop Chrome or Microsoft Edge
- Optional for playing: Python 3.10. Use it to run the alignment CLI, regenerate the demo WAV files, or run the Python and cross-language tests.

### Install & launch

```bash
git clone https://github.com/Cycromous/SingingBee.git
cd SingingBee
npm install
npm run dev
```

*(On Windows PowerShell where script execution policy blocks `npm.ps1`, use `npm.cmd install` and `npm.cmd run dev`.)*

Open **http://127.0.0.1:5173** in Chrome or Edge. Select **Add a song** to import a recording and timed lyrics. Use the included Sa Umaga sample files to try it.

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
- Add a Spotify track link when importing a song to associate it with that recording.
- If a song already uses the same track link, the import form asks you to confirm replacement.

---

## How to add your first song

1. In the **Song Catalog**, select **Add a song**. You can provide an optional Spotify track link in the import form.
2. Enter the **Song title** and **Artist**.
3. Choose a matching **MP3 or WAV** recording that you have permission to use (up to **40 MiB** and **8 minutes**).
4. Upload or paste **timed lyrics** in **LRC**, **SRT**, or **v1 word-timed JSON** format. To transcribe the recording locally, select **Generate timed lyrics**.
   - Ready-to-try sample files are included in `samples/`:
     - `samples/sa-umaga-word-timed.json` (matches `public/demo/sa-umaga-demo.wav`)
     - `samples/evening-rain-line-timed.lrc` (matches `samples/evening-rain-sample.wav`)
5. Use the preview player and synchronized lyric list to check the cue timings against this recording. Select **Edit timed source** to correct imported cues.
6. Click **Save and pick blanks**. To reopen the saved song, select **Play** in the **Song Catalog**.

## Generate timed lyrics

### In the browser

1. Select an MP3 or WAV up to **40 MiB** and **8 minutes**. Enter the recording language code such as `en` or `tl`.
2. Select **Generate timed lyrics**. First use fetches approximately **156 MB** of model and runtime response bodies in desktop Chrome. The browser reuses cached files on subsequent runs while they remain in its cache. The recording and transcript stay on your device.
3. Review the generated draft and its timing warnings. **Audition** plays from 300 ms before the selected onset, clamped to the start of the recording. Check the start of the song, repeated lyrics, and entrances after instrumental sections.
4. Download **JSON** to keep measured word timings or **LRC** for line starts. Use **Use these lyrics** to apply the draft to the form. Save separately when you're ready to pick blanks. **Discard draft** returns to your previous lyric input.

The production worker uses Transformers.js **3.8.1**, `onnx-community/whisper-tiny_timestamped` at revision `517244293732ee2d58139af5814231b7e6830a0d`, and FP32 on WebGPU or WASM. A WebGPU failure triggers one WASM retry. Chrome fetched roughly 156.45 MB cold on either backend for the same excerpt. Warm runs fetched zero model and runtime response-body bytes. Clearing site data or cache eviction can trigger a new download. You can cancel generation or import existing timed lyrics with external requests blocked. [Model files](https://huggingface.co/onnx-community/whisper-tiny_timestamped/tree/517244293732ee2d58139af5814231b7e6830a0d)

### Python CLI for a lyric sheet or audio-only transcription

Create an isolated Windows environment from the repository root.

```powershell
python -m venv .venv-align
.\.venv-align\Scripts\python.exe -m pip install -r scripts/requirements-alignment.txt
.\.venv-align\Scripts\python.exe scripts/sync-lyrics.py song.mp3 --lyrics lyrics.txt --language tl --output song.json
.\.venv-align\Scripts\python.exe scripts/sync-lyrics.py song.wav --format lrc --output song.lrc
```

The CLI uses FFmpeg from `PATH` if available. The requirements include `imageio-ffmpeg` with a bundled binary for supported platforms. The verified Windows setup used Python **3.10.0**, PyTorch and torchaudio **2.8.0**, stable-ts **2.19.1**, OpenAI Whisper **20250625**, and FFmpeg **7.1**. The default Whisper `base` weights were **145,262,807 bytes** on first use and remained in the model cache for later runs. [stable-ts](https://github.com/jianfch/stable-ts)

Provide a UTF-8 sheet with one sung line per row in performance order, including every repeated chorus. Use `--language` with a lyric sheet. Audio-only transcription can detect the language. The CLI defaults to JSON and a sibling output file with the recording's basename. Use `--force` to replace an existing output deliberately. Import the output alongside the same MP3 or WAV.

Use JSON for word and phrase blanks. Cues with uncertain word timing can still support whole-line blanks. The model can miss words and can place otherwise valid estimates early or late. Adjust the source timing or pick a different blank when auditioning reveals a timing problem. See the [verification handoff](docs/superpowers/plans/2026-12-01-audio-lyric-alignment-handoff.md) for recordings, timings and limitations from the real-model checks.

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

### Line-timed SRT (`.srt`)

- UTF-8, LF or CRLF line endings, with optional cue numbers.
- Supported timestamp lines: `HH:MM:SS,mmm --> HH:MM:SS,mmm` (`.` is also accepted as the millisecond separator).
- Multi-line cues are joined with spaces, basic inline subtitle tags (`<i>`, `<b>`, `<u>`, `<font>`, `{\an8}`, etc.) are stripped, and blank cues are ignored.
- Explicit gaps between cues are preserved; slight overlaps with the next cue or trailing ends past the audio duration are clamped cleanly.
- Imported as **line-timed** cues (whole-line blank mode and host **Pick blanks** calibration).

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
- The **Sa Umaga** sample recording is available at `public/demo/sa-umaga-demo.wav` for manual import.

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

1. Select **Play** on a saved song in the **Song Catalog**.
2. **Choose your blanking mode on Ready:**
   - **Random** chooses 1–5 spaced blanks automatically.
   - **Pick blanks** opens the full lyric sheet in performance order. Select a word, the first and last words of a phrase, or a line margin, then press **Block selection**. Each saved block sets one stop. Select a repeated line by its timestamp. Line-only cues support whole-line picks.
   - In *Sa Umaga*, block **umaga** and **ay aawit** separately on the same line. The recording stops at **11.400 s** and **12.800 s**. Each stop waits for its own **Reveal & continue**.
3. **Calibrate per-line stop offsets (−100 / 0 / +100 ms):**
   - **−100 ms** stops audio 100 ms *before* the normalized LRC timestamp—useful when the singer enters slightly early or to leave extra breathing room. Pressing **Reveal & continue** displays the full line immediately and resumes from that earlier stop without flickering back to the previous line.
   - **0 ms** stops audio right on the normalized LRC timestamp.
   - **+100 ms** stops audio 100 ms *after* the normalized LRC timestamp—useful when an LRC tag is slightly early. The line enters already masked at its original start, stops at the +100 ms boundary, and resumes from that same boundary on reveal.
   - Invalid offsets (before `00:00.000`, at/past line end or track end, or colliding/reversed stops) are flagged inline and block **Start** until corrected.
4. **Press Start** to lock the selected challenges and unmount the host picker so no unrevealed lyrics exist in the stage DOM or accessibility tree. The low-contrast ambient backdrop and 16-bar audio-reactive spectrum respond to the live Web Audio output, settle when paused or guessing, and honor `prefers-reduced-motion`.
5. **Run the round & replay:** Press **Reveal & continue** (or `Space` / `Enter`) once at each stop to display the exact answer and resume audio from the adjusted cut. After the outro:
   - **Play again** returns to **Ready** with a fresh Random seed or your previous picks. Switching modes during the same song visit also keeps your picks.
   - **Choose another song** releases audio resources and returns to the catalog (reopening the song starts a fresh setup).
