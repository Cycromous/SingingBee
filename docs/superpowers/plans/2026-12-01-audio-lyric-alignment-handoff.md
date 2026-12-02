# Handoff: Automatic Lyric Timing & Host-Selected Blanks

**Plan:** `docs/superpowers/plans/2026-12-01-audio-lyric-alignment.md`
**Date:** 2026-12-01
**Status:** Task A and the alignment workflows are implemented. Section 5 records the current engine, import, and playback verification. Sections 1–4 capture the earlier Task A handoff.

---

## 1. Preserve Existing User Edits

Before editing, run `git status --short`. The working tree contains user edits outside this session that **must be preserved**:

- `src/library/lyricParsers.ts` (extended LRC metadata & parser edits)
- `tests/unit/lyricParsers.test.ts` (tests for those parser edits)
- `README.md` (user edits; only update the Ready-screen and alignment sections carefully without reverting existing changes)
- `src/ui/ChooseSongScreen.tsx` (user edits)
- `src/ui/ImportSongScreen.tsx` (user edits — inspect with `git diff src/ui/ImportSongScreen.tsx` before Task 5)

---

## 2. What Was Implemented & Verified

### Task A · Host-selected blanks (Complete)

- **`src/game/planner.ts`**
  - Updated `isManualEligibleLine` so any non-instrumental/non-empty sung line (both line-timed and word-timed) is eligible; added `hasCompleteWordTiming`.
  - Extended `ManualBlankPick` into a union of `ManualWholeLinePick` (retaining `-100 / 0 / +100 ms` offsets, defaulting to `0`) and `ManualWordSpanPick` (`{ kind: 'word-span', lineIndex, startWordIndex, endWordIndex }`).
  - Added issue codes `missing-word-timing`, `invalid-word-index`, and `overlapping-range`.
  - Updated `planManualChallenges` to compile multiple disjoint word-span stops on the same line (including adjacent stops, early cuts `< 5 s`, close cuts `< 8 s`, and phrases `> 3` words), reject overlaps or whole-line + word-span conflicts on the same occurrence, validate against decoded duration, and sort by `(lineIndex, startWordIndex)`.
- **`src/game/renderLine.ts`**
  - Extended `buildLineSegments` and `renderLineToPlainText` to accept either a single `PlannedChallenge | undefined` (with `boolean`) or `ReadonlyArray<PlannedChallenge>` (with `ReadonlySet<string>` of revealed challenge IDs).
  - Slices `line.text` once across all challenges on that occurrence so pending later answers on the same line stay masked in both visible text and `aria-label` while earlier ones are revealed.
- **`src/ui/ManualBlankPicker.tsx`**
  - Added `ManualPickerDraft` (`wholeLines` + `wordSpans`) and keyboard-accessible controls (`From` word select, `To` word select, **Add blank** button, overlap guard, removable blank chips showing quoted text and exact `Stop mm:ss.mmm`).
  - Retained the whole-line checkbox + `-100 / 0 / +100 ms` calibration controls for any sung line, and added a note on line-only cues explaining that word/phrase selection becomes available with word-timed JSON.
- **`src/ui/StageScreen.tsx`**
  - Exposed **Pick blanks** on any song with a sung cue (including word-timed tracks like *Sa Umaga*).
  - Replaced single-value `challengeByLineIndex` with ordered `challengesByLineIndex: Map<number, PlannedChallenge[]>` and passed `snapshot.revealedChallengeIds` to `buildLineSegments`.
  - Preserves `manualDraft` across **Random** / **Pick blanks** toggles and **Play again**; unmounts the picker on **Start**.
- **`src/styles.css`**
  - Added layout styles for `.manual-word-panel`, `.manual-word-chips`, `.manual-word-chip`, `.manual-word-builder`, and `.manual-line-only-note`.
- **`.gitignore`**
  - Added `.venv/`, `.venv-align/`, `__pycache__/`, `*.pyc`, `.pytest_cache/`.
- **Tests updated & added:**
  - `tests/unit/planner.test.ts`: Added tests for two independent stops on the same *Sa Umaga* line (`"umaga"` @ 11400 ms, `"ay aawit"` @ 12800 ms), independent masking/reveal, adjacent stops, 4-word phrases, early cuts, whole-line on word-timed lines, and rejection of overlaps/conflicts/invalid indices.
  - `tests/unit/transport.test.ts`: Added test advancing the mock audio clock well beyond later cues while in `guessing` state to prove indefinite hold at each cut, single segment start on `revealAndContinue()`, two close stops on the same line, and outro completion.
  - `tests/e2e/game-flow.spec.ts`: Updated **Pick lines** → **Pick blanks** assertions and added the *Sa Umaga* walkthrough E2E test proving both `"umaga"` and `"ay aawit"` mask at 11.400 s, hold past 12.800 s until **Reveal & continue**, reveal `"umaga"` only, hold at 12.800 s, reveal `"ay aawit"`, finish, and keep picks on **Play again**.

### Task 2 · Shared output contract (Partially Started)

- **`tests/fixtures/alignment-cases.json`** (created): Shared cross-language test fixture covering `floor(s * 1000 + 0.5)` rounding, the golden Filipino emoji/punctuation case (`🎵 Sa pag-ibig, ako’y aawit!`), numbers/accents/decomposed letters/repeated words/repeated choruses, fallback to line-only on merged or duplicate-start observations, overlap/terminal capping, leading-bracket LRC round-trip, empty-result error, and missing-line-timing error.
- **`src/alignment/format.ts`** (created): TypeScript implementation of `secondsToMs`, `normalizeForMatching`, `buildJsonLyricDocument`, `formatLrcTimestamp`, `serializeLinesToLrc`, and `groupAsrChunksIntoLines`.

---

## 3. Verified Commands & Environment Notes

- `npm.cmd test`: **PASS** — 6 test files, 36 tests passed.
- `npm.cmd run build`: **PASS** — `tsc --noEmit && vite build` clean.
- `npm.cmd run test:e2e -- tests/e2e/game-flow.spec.ts`: **PASS** — 4/4 tests passed (2.5m). *(Note: port 5173 was in use on host so Playwright needed non-sandboxed execution to connect/bind cleanly.)*
- **Python / FFmpeg:**
  - `python --version` → `Python 3.10.0` (`pip` available).
  - `ffmpeg` is **not** currently on default `PATH` (`winget` is available, or `imageio-ffmpeg` can be checked/installed during Task 1).
- **Not yet updated:** `README.md` Ready-screen instructions for **Pick blanks** (update alongside Task 6 README updates, or first thing).

---

## 4. Work remaining at the Task A handoff

1. **Task 1 · Prove the engines with the repository's recordings**
   - Install/verify FFmpeg and create an isolated Python venv (`.venv-align/`) to test `stable_whisper.load_model('base')` on CPU (`align(..., language='tl', original_split=True)` on `public/demo/sa-umaga-demo.wav`, and word-timestamp transcription on `samples/evening-rain-sample.wav`). Record versions and onset comparison table.
   - Install and pin `@huggingface/transformers`, verify `onnx-community/whisper-tiny_timestamped` with `return_timestamps: 'word'` on 16 kHz mono PCM in a Vite module worker (WASM first, WebGPU if available), and record cold/warm transfer bytes and timing.
2. **Task 2 · Finish pinning the output contract**
   - Add `tests/unit/alignment.test.ts` (running `tests/fixtures/alignment-cases.json` through `src/alignment/format.ts` and `parseTimedLyrics` / `parseLrcLyrics`).
   - Add `scripts/lyric_alignment.py` (matching `src/alignment/format.ts` rules + UTF-16LE offset conversion) and `tests/python/test_sync_lyrics.py`.
   - Run `npm.cmd test -- tests/unit/alignment.test.ts` and `python -m unittest discover -s tests/python`.
3. **Task 3 · Standalone Python CLI**
   - Create `scripts/sync-lyrics.py`, complete `scripts/lyric_alignment.py` (FFmpeg 16 kHz mono decode, preflight validation, UTF-8/BOM/CRLF lyrics parsing, atomic file write, output-path aliasing protection, isolated engine adapter), and `scripts/requirements-alignment.txt`.
   - Add CLI unit/integration tests and feed CLI-generated golden JSON/LRC into `parseTimedLyrics`.
4. **Task 4 · Cancellable browser transcription worker**
   - Create `src/alignment/browserClient.ts` (resampling via `OfflineAudioContext` to 16 kHz mono Float32 PCM, `AbortSignal`, progress events, worker lifecycle/termination) and `src/alignment/whisper.worker.ts` (pinned model, chunk/stride, WebGPU -> WASM single fallback, cancellation).
   - Extend `tests/unit/alignment.test.ts` with fake-worker lifecycle tests and PCM resampling tests; verify `vite build` + `vite preview`.
5. **Task 5 · Integrate review, export, and save into song setup**
   - Create `src/ui/AlignmentPanel.tsx` and integrate into `src/ui/ImportSongScreen.tsx` (preserving existing user edits!), retaining the decoded `AudioBuffer`, adding monotonic request IDs for stale-result guards, staged draft review with seekable word-onset audition, JSON/LRC download, explicit "Use these lyrics", and invalidation on audio change.
   - Add `tests/e2e/alignment-import.spec.ts` using a test-scoped worker adapter with real decoder, parser, preview, and IndexedDB.
6. **Task 6 · Prove game outcome, real-model checks, and documentation**
   - Verify Task A manual round on a generated-and-saved song (including reopening after reload).
   - Verify `parseTimedLyrics → planChallenges` on generated JSON, line-only fallback, and mixed song.
   - Run real-engine checks outside mocks (Filipino WAV, English audio-only, MP3, long recording, silence, mismatched lyrics, real sung excerpt if available) and document measured onset errors / limitations.
   - Update `README.md` (Ready-screen **Pick blanks**, Python venv/FFmpeg setup, CLI usage, browser cold/warm behavior, limits).
   - Run final verification suite: `python -m unittest discover -s tests/python`, `npm.cmd test`, `npm.cmd run typecheck`, `npm.cmd run build`, `npm.cmd run test:e2e`.

## 5. Alignment implementation and verification

### Environment and real engines

- Windows, Intel Core i5-10500H, NVIDIA GeForce RTX 3050 Ti Laptop GPU (driver 616.56), Node.js 26.13.0, npm 11.20.0, Chrome 158.0.8127.37. Headless Chrome reported an NVIDIA Ampere non-fallback WebGPU adapter. Launching with `--disable-gpu --disable-software-rasterizer` returned a null adapter and exercised WASM.
- The isolated `.venv-align` used Python 3.10.0, PyTorch and torchaudio 2.8.0 from PyPI, stable-ts 2.19.1, openai-whisper 20250625, and imageio-ffmpeg 0.6.0 (bundled FFmpeg 7.1 essentials). CUDA was unavailable. The CLI uses Whisper `base` on CPU and FFmpeg 16 kHz mono float PCM. Cold download for `base.pt` was 145,262,807 bytes and took about 8 seconds. Warm invocations reused those weights without another model download. The checkpoint SHA-256 is `ed3a0b6b1c0edf879ad9b11b1af5a0e6ab5db9205f891f668f8b0e6c6326e34e`. [stable-ts](https://github.com/jianfch/stable-ts)
- The production Vite module worker uses Transformers.js 3.8.1, ONNX Runtime Web 1.22.0-dev.20250409-89f8206ba4 and model revision `517244293732ee2d58139af5814231b7e6830a0d`. FP32 succeeded on both devices. The preliminary q8 configuration emitted repeated unrelated tokens and timestamps outside the recording on both *Evening Rain* and the sung MP3. The worker requests word timestamps, uses 30 s chunks with 5 s stride overlap, and consumes global timestamps from the library once. [Pinned model files](https://huggingface.co/onnx-community/whisper-tiny_timestamped/tree/517244293732ee2d58139af5814231b7e6830a0d)

| Production preview, same 22 s sung MP3 | Cold response-body bytes | Warm response-body bytes | Cold elapsed | Warm elapsed |
| --- | ---: | ---: | ---: | ---: |
| WASM, CPU | 156,450,804 | 0 | 41.02 s | 9.63 s |
| WebGPU, RTX 3050 Ti | 156,451,486 | 0 | 29.30 s | 5.43 s |

These Playwright response-body totals include the model, tokenizer/configuration and jsDelivr runtime module/WASM transfers. The runtime WASM body accounted for about 4.12 MB of each cold total. Cached runtime responses reported no positive body transfer. Vite served the local worker JavaScript separately (about 884 kB uncompressed). There were no model or runtime requests before clicking generation. The bundled demo and manual import were also exercised with external requests blocked.

I injected a rejected `GPUAdapter.requestDevice()` call in the production module worker. Reusing the same worker failed to recover because ONNX Runtime retained the initialization error. The production retry now returns PCM ownership, terminates the failed worker, and creates one fresh WASM worker. The same injected failure then reached WASM transcription and produced the importable mixed-timing draft.

### Real recordings and timing

The public-domain test was *Amazing Grace*, sung by Gunnery Sgt. Sara Sheffield with the United States Marine Band. A 22 s MP3 and a 90 s WAV both started at 27 s of the recording. The long clip spans an approximately 23 s break between sung verses. The onset comparison uses the published subtitle cue starts for matched first words as a proxy. [Recording](https://commons.wikimedia.org/wiki/File:Amazing_Grace_US_Marine_Band.ogg) · [Human-timed captions](https://commons.wikimedia.org/wiki/TimedText:Amazing_Grace_US_Marine_Band.ogg.en.srt)

| Input and mode | Actual result |
| --- | --- |
| *Sa Umaga* WAV, stable-ts forced alignment, `tl` | 3 word-timed cues and 1 line-only cue in 12.41 s warm. JSON exported 16 of 21 word onsets. Median absolute error was 230 ms and worst was 7,440 ms. Raw observations used NumPy float timestamps. One of the 21 measured words had zero duration. |
| Same demo encoded as MP3, stable-ts forced alignment, `tl` | 2 word-timed cues and 2 line-only cues in 10.65 s warm. JSON exported 10 of 21 word onsets. Median absolute error was 230 ms and worst was 5,700 ms. The WAV and its MP3 each decoded as 38,000 ms in FFmpeg and Web Audio. Both JSON documents imported on their matching files. |
| *Evening Rain* WAV, Python auto-language transcription | The engine detected `en` and returned 23 words in 3 segments with no missing start or end values. All 23 matched the authored text, ignoring case and punctuation. The three estimated cue onsets were 5.800, 15.030 and 25.020 s. Absolute errors against authored cue starts were 200, 470 and 20 ms. The 8.37 s warm LRC invocation imported as line timing and the JSON invocation retained all 23 onsets. |
| *Evening Rain* WAV, browser WASM, `en` | 23 of 23 words matched and had onsets. The three cue onsets were 5.960, 9.720 and 23.900 s. Absolute cue errors were 40, 5,780 and 1,100 ms. First segment recognition was accurate, but two cue entrances were early. |
| *Sa Umaga* WAV, browser WASM, `tl` | The transcript included a 49.780 s onset from a 38 s recording. The draft was rejected with a line-numbered diagnostic. |
| 22 s sung MP3, browser WASM and WebGPU, `en` | Matching mixed-timing output on both backends. One timed word out of 13 output words. In a normalized sequence comparison against 12 caption words, 9 matched, 3 were substitutions and 1 was extra. The application accepted the document. |
| 22 s sung MP3, Python transcription, `en` | 4 word-timed cues and 1 line-only cue, with 7 timed words out of 14 output words. Against the same 12 caption words, 7 matched, 5 were substitutions and 2 were extra. |
| 90 s sung WAV, Python transcription, `en` | 9 word-timed and 2 line-only cues in 12.95 s. It timed 35 of 44 output words. Of 42 caption words, 33 matched, 8 were substitutions and 1 was missed. It added 3 words. Across 5 matched words at caption cue starts, median absolute error was 628 ms and worst was 854 ms. |
| 90 s sung WAV, browser WASM, `en` | The FP32 run timed all 36 output words. Of 42 caption words, 25 matched, 10 were substitutions and 7 were missed. It added 1 word. Across 6 matched words at caption cue starts, median absolute error was 314 ms and worst was 1,013 ms. After filtering bare musical markers during line grouping, the production rerun returned 5 word-timed cues in 22.72 s warm. The transcript resumed after the instrumental gap. |
| Silence and wrong or incomplete text | Both clients rejected digital silence before inference. Python rejected an invalid language code. A deliberately mismatched sheet fell back to line timing with a warning. A sheet containing two of four original lines returned two cues, one line-only. Supplying a short sheet gives the engine no way to infer the omitted lines. |

The table compares selected word onsets on the Filipino WAV in milliseconds.

| Word occurrence | Authored | Python | Difference |
| --- | ---: | ---: | ---: |
| Pakinggan, line 1 | 1,200 | 1,240 | +40 |
| himig, line 1 | 2,400 | 2,220 | −180 |
| bagong, line 1 | 3,300 | 9,980 | +6,680 |
| araw, line 1 | 4,000 | 11,440 | +7,440 |
| ako’y, line 3 | 22,800 | 22,800 | 0 |
| kanta, line 4 | 35,200 | 34,980 | −220 |

Those late estimates would place the authored `bagong` and `araw` entrances before the selected cut. Alternate stable-ts settings were tested on all 21 raw word starts. Default median/worst absolute error was 220/7,440 ms. `fast_mode=True` gave 200/4,060 ms. `token_step=16` gave 13,800/21,540 ms and adding tighter word-duration bounds to that setting gave 12,460/27,885 ms. The production adapter keeps the defaults because these comparisons are from one synthetic recording. The human-vocal comparisons use caption cue starts and normalized sequence matches. Individual human word onsets and perceptual answer leakage were not independently annotated or listened to.

### Playback and commands

- The bundled demo stopped independently at 11.400 s and 12.800 s on the same lyric line and kept the second answer hidden after the first reveal. The same Playwright suite covers calibrated LRC cuts, Random, replay and the Web Audio boundary/analyser tests.
- The deterministic browser-worker import test used the real decoder, player, parser and IndexedDB. The saved song played through an unselected word, held at 2.200 s and resumed at 2.200 s. Reopening after reload and selecting another word gave a separate 1.000 s stop. The test checked real `AudioBufferSourceNode.start` offsets and rejected stale worker responses and audio decodes.
- Separate runs against `npm.cmd run preview -- --host 127.0.0.1 --port 4173 --strictPort` used real model output, imported it, saved each song and captured the real audio segments. Python *Sa Umaga* masked `himig` at 2.220 s, browser *Evening Rain* masked `taps` at 6.820 s, and the browser sung MP3 masked `me` at 19.160 s. Each held for a further second with no new audio source and resumed from the exact same offset only on **Reveal & continue**.
- A separate final-build run generated *Evening Rain* on WebGPU in 15.68 s, used **Use these lyrics**, saved the song, and picked two adjacent blanks on its first line. The recording stopped at 6.640 s for `rain` and again at 6.820 s for `taps on`. It held for 700 ms at both boundaries. The first reveal left the second phrase masked, and the three Web Audio segment offsets were 0 s, 6.640 s and 6.820 s.
- The 90 s sung draft's actual preview player sought and played at 2.150, 35.700, 44.000, 67.000 and 81.700 s. Chrome Web Audio decoded the demo WAV and its MP3 to 1,824,000 frames at 48 kHz, matching FFmpeg's 38,000 ms for both encodings. Web Audio and FFmpeg also agreed on 35,000 ms for *Evening Rain* and 22,000 ms for the sung MP3.

The repository recordings were run with these commands in PowerShell. The other MP3, long recording and silence assets were created locally with FFmpeg and kept in the isolated environment.

```powershell
python -m venv .venv-align
.\.venv-align\Scripts\python.exe -m pip install torch==2.8.0 torchaudio==2.8.0 stable-ts==2.19.1 openai-whisper==20250625 imageio-ffmpeg==0.6.0
$env:XDG_CACHE_HOME = (Resolve-Path .venv-align).Path
$env:OMP_NUM_THREADS = '4'
$env:MKL_NUM_THREADS = '4'
$demo = Get-Content -Encoding UTF8 samples/sa-umaga-word-timed.json -Raw | ConvertFrom-Json
$demo.lines.text | Set-Content -Encoding UTF8 .venv-align/sa-umaga.txt
.\.venv-align\Scripts\python.exe scripts/sync-lyrics.py public/demo/sa-umaga-demo.wav --lyrics .venv-align/sa-umaga.txt --language tl --output .venv-align/sa-umaga-cli.json
.\.venv-align\Scripts\python.exe scripts/sync-lyrics.py samples/evening-rain-sample.wav --format lrc --output .venv-align/evening-rain-cli.lrc
.\.venv-align\Scripts\python.exe scripts/sync-lyrics.py samples/evening-rain-sample.wav --output .venv-align/evening-rain-cli.json
.\.venv-align\Scripts\python.exe scripts/sync-lyrics.py .venv-align/sa-umaga.mp3 --lyrics .venv-align/sa-umaga.txt --language tl --output .venv-align/sa-umaga-mp3-cli.json
.\.venv-align\Scripts\python.exe scripts/sync-lyrics.py .venv-align/grace-short.mp3 --language en --output .venv-align/grace-short-cli.json
.\.venv-align\Scripts\python.exe scripts/sync-lyrics.py .venv-align/grace-gap.wav --language en --output .venv-align/grace-gap-cli.json
.\.venv-align\Scripts\python.exe scripts/sync-lyrics.py .venv-align/silence.wav --output .venv-align/silence-cli.json
```

The first sandboxed baseline test and build commands could not read the parent directory to resolve the Vite config. With host execution enabled, the baseline was 40 Vitest tests, a successful build and four passing Playwright game flows.

| Final command | Result |
| --- | --- |
| `python -m unittest discover -s tests/python` | 8 passed |
| `npm.cmd test -- tests/unit/alignment.test.ts` | 22 passed |
| `npm.cmd test` | 66 passed in 7 files |
| `npm.cmd run typecheck` | Passed |
| `npm.cmd run build` | Passed, including the production module worker |
| `npm.cmd run test:e2e` | 11 passed in 3.6 minutes with `CI=1` so Playwright owned its Vite server |

An earlier full run used a shared Vite server and lost its connection during the suite. The clean run above started its own server.
