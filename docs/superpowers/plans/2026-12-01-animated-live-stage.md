# Animated Live Lyric-Video Stage implementation plan

**Goal** — A host opens a local recording, chooses random or hand-picked blanks, presses Start and runs a live lyric stage. The background responds to the playing track, each line enters smoothly, and one **Reveal & continue** action reveals the answer and resumes the song.

**Architecture** — Keep the existing React/TypeScript/Vite app, decoded audio buffer and Web Audio segment scheduler. Compile the host’s choices into the same immutable challenges the transport already plays. Drive the picture from the transport clock and a live analyser. Once the existing audio decode reaches Ready, Start only needs the usual audio-context activation and segment scheduling. Visual setup must never gate the first sound.

**Read first** — The [original game plan](../../../Lyric_Game_Implementation_Plan.md) defines the base game. The tasks below implement the stage upgrade on top of it. Paths below are relative to the repository root. Work through the checkboxes in order.

## What the repository already does

| Area | Findings at commit `0830c48` | Consequence for this change |
|---|---|---|
| Import and catalog | `src/App.tsx` opens the same song-keyed `StageScreen` for demo, newly imported and saved songs. `src/library/lyricParsers.ts` expands repeated LRC time tags, applies the file offset once, sorts occurrences and derives each end from the next start or audio duration. IndexedDB stores normalized lines and audio, without the original lyric file extension. | Identify a row by its index in the active song’s normalized lines. Two identical choruses at different times are separate choices. Existing imports already contain the required data. |
| Random rounds | `src/game/planner.ts` uses a seed, a 5,000 ms earliest cut and 8,000 ms minimum spacing. It draws whole-line or word-span challenges and freezes the result. The Ready screen offers 1–5 challenges, default 3. | Keep the existing random planner and its seed sequence. Manual selection can emit the same `PlannedChallenge` objects without a random draw. |
| Run lifecycle | `src/ui/StageScreen.tsx` decodes on song entry, reloads the transport in an effect whenever the plan changes, uses a frame loop for display time, and implements Play again by changing the seed. `AudioTransport.load()` resets the cursor, phase, consumed set and revealed set. | Separate editable settings from the active run. An animation rerender or picker change must never reset a running round. Manual replay needs an explicit reset even when the choices are identical. |
| Audio and controls | `src/audio/transport.ts` schedules only the interval up to the next cut, rejects stale callbacks by generation, and resumes at the consumed cue’s exact cut. It currently connects each source directly to the destination. The stage owns focus, keyboard shortcuts, reveal guarding and retry UI. | Insert analysis into the existing output path. Preserve the generation guards, indefinite Guessing phase and keyboard behavior. |
| Lyrics and appearance | The stage scans line times for current/previous text and pins the challenge while guessing. `src/game/renderLine.ts` builds safe segments using original text and UTF-16 offsets. `src/styles.css` supplies a static radial background and high-contrast blank styling. | Animate the masked presentation. An early cut also needs a short display override after reveal, when the clock still points to the preceding line. |

**Verified baseline.** `npm.cmd test` passed all 21 unit tests. `npm.cmd run typecheck` failed with TS2307 for `node:path` in `tests/e2e/game-flow.spec.ts`. The build script starts with the same TypeScript check. The current browser boundary tests construct their own source nodes. Add coverage through the production scheduler as part of the audio change. The browser suite and hardware listening checks were not run for this plan.

## Host behavior and proposed defaults

- **Random** opens by default with the current count selector and fit summary. **Pick lines** opens a host preparation view on the same device. Opening it explicitly shows lyric text, so the host can prepare before projecting. Start unmounts the entire picker and mounts the audience view.
- Offer manual choices for sung occurrences without word timings, including LRC imports and equivalent line-timed rows in saved JSON or mixed songs. Keep word-timed rows in the random path. Use the existing instrumental/empty check. A wholly word-timed song such as the bundled demo still has the ordinary Random flow.
- A manual round contains exactly the selected occurrences, including early or adjacent lines. The random count and spacing preferences apply to random draws. Require at least one selection. Invalid adjustments identify the affected rows and prevent Start until corrected. Never silently discard or replace a pick.
- Interpret **±100 ms** as three offsets per line: **−100, 0, +100 ms** relative to its normalized LRC start. Preserve the imported text and all lyric timestamps. Show the original timestamp, offset and effective stop. A positive correction is useful for an early LRC timestamp. If the singer starts exactly on the timestamp, the first 100 ms can be heard before a +100 ms stop. The host is calibrating the audible boundary.
- Manual choices belong to this visit to the song. Play again returns to Ready with the manual picks available for editing. Random replay draws a fresh seed. Returning to the catalog and reopening a song starts a fresh setup. This avoids a storage migration.

**Concrete rehearsal.** Import the bundled Evening Rain WAV/LRC pair. Pick only the occurrence at `00:15.500`. Set −100 ms and start. At `00:15.400`, the audio stops, the previous line supplies the clue and the chosen line is blank. Press Space once. The full selected line appears immediately, stays visible as the clock passes `00:15.500`, and audio resumes at `00:15.400`. Repeat with +100 ms. The line is already masked at `00:15.500`, audio stops at `00:15.600`, and reveal resumes at that same boundary. In both runs, the other two rows play normally.

## Implementation tasks

### 1. Compile exact manual choices into playable challenges

**Files** — Extend `src/game/planner.ts`. Reuse `src/songs/wordTokens.ts`. Extend `tests/unit/planner.test.ts`.

- [ ] Add a pure `planManualChallenges(lines, durationMs, picks)` alongside `planChallenges`. A pick is `{ lineIndex, offsetMs }`. Return a discriminated result with either frozen, chronological `PlannedChallenge[]` or validation issues associated with row indices where applicable. Share whole-line challenge construction, clue lookup and freezing where practical. Manual construction must consume zero random values.
- [ ] For each pick, set `cutAtMs = line.startMs + offsetMs`, retain the original `lineStartMs` and `lineEndMs`, set `mode = 'whole-line'`, use an empty range list and preserve the exact answer text. Resolve the clue from a preceding sung line whose start has been reached at the effective cut. A first-line challenge may have no clue.
- [ ] Validate against decoded duration, requiring `0 <= cutAtMs < durationMs` and `cutAtMs < line.endMs`. In original occurrence order require strictly increasing effective cuts. Reject empty selection, duplicate or invalid indices, ineligible rows, unsupported offsets and timing collisions. Keep signed arithmetic exact in integer milliseconds. Make the planner the authority for Start and validation messages.
- [ ] Prove the rehearsal timestamps above, both occurrences of a repeated lyric with only one selected, LRC offset applied exactly once, a first cut at zero, two adjacent manual picks inside eight seconds, out-of-bounds cuts and equal/reversed cuts. Run the existing deterministic word-span and sparse-song tests alongside these cases.

### 2. Add the Ready picker and lock a run on Start

**Files** — Modify `src/ui/StageScreen.tsx`. Add `src/ui/ManualBlankPicker.tsx`. Extend `src/ui/formatTime.ts` for millisecond-precision picker labels and `src/styles.css` for its layout. Use `tests/e2e/game-flow.spec.ts` for coverage.

- [ ] Keep the picker as a controlled Ready-only component. List time-ordered occurrences, label checkboxes with time and lyric, and put signed offset controls next to each selected row. Use visible plus/minus labels, a selected count and inline validation. Preserve checkbox focus on a nudge. Allow keyboard navigation and scrolling on a short viewport. Switching to Random and back preserves the draft for this song.
- [ ] In the Start handler, synchronously validate and capture the chosen array, set the run guard, call `transport.load(decodedBuffer, lockedChallenges)`, then invoke `transport.start()` in the host gesture. Replace the current plan-dependent load effect. Use the draft for Ready summaries and the locked challenges for stage masking, counters and finish. Ensure there is one run start even on rapid activation or an asynchronous context resume. A cut at zero goes straight into Guessing.
- [ ] Preserve decode/loading/error handling. Return to Ready on Play again via an explicit transport reset, clear run guards and reveal state, and apply the mode-specific replay rule. Keep decode scoped to the song. Dispose the old transport on exit/song change and tolerate React Strict Mode effect cleanup.
- [ ] Exercise import → Ready → manual pick → nudge → toggle modes → Start. Verify the exact selections and count. Once the round starts, inspect the stage DOM for picker text, hidden checkboxes, titles and ARIA labels. A unique unrevealed answer must be absent. Verify replay, exit, reopening, and the seeded random demo through their usual entry points.

### 3. Expose the live audio signal and preserve exact cuts

**Files** — Modify `src/audio/transport.ts`, `tests/unit/transport.test.ts` and `tests/e2e/audio-boundary.spec.ts`.

- [ ] Add an optional output node to the end of `scheduleAudioSegment`’s parameter list. Keep its existing default destination, argument meanings and scheduled duration. Lazily create one analyser per active playback context and reuse it across sources. The only audible route is `source → analyser → destination`. If analysis is unavailable, connect the source directly to the destination. A live analyser passes its input through and can expose frequency data as the song plays. [W3C Web Audio API, AnalyserNode](https://www.w3.org/TR/webaudio-1.0/#AnalyserNode)
- [ ] Use a fixed FFT size (suggested 256). Expose a read-only sampling operation such as `readSpectrum(target: Uint8Array): boolean` and the required bin count. The UI owns a reusable byte buffer. Sample only the playing transport. Handle context replacement, normal source end, stop, dispose and failed initialisation. Disconnect retired nodes. Retain the same offset and `onended` generation checks on every segment.
- [ ] Extend the transport fakes to check source routing, one destination connection, analyser reuse, direct-output fallback and disposal. Verify positive and negative adjusted cuts, exact start offsets after reveal, stale callbacks and failed resume/retry. For a slow resume after reveal, publish revealed state promptly so the audience sees the answer while audio is being reacquired.
- [ ] In Playwright’s Vite-served browser context, import the production scheduler and route a known signal through an analyser into an `OfflineAudioContext`. Check nonzero output before the effective cut, zero samples after it, and the expected resumed sample sequence within one sample. Compare output magnitude with the source to catch doubled routing. Keep real interactive-context coverage. A delayed UI frame must leave the scheduled audio boundary intact.

### 4. Animate the live stage without exposing the next answer

**Files** — Add `src/ui/StageBackdrop.tsx` and `src/game/stageLines.ts`. Integrate with `src/ui/StageScreen.tsx` and `src/styles.css`. Add `tests/unit/stageLines.test.ts`.

- [ ] Extract a pure visible-line selector from the stage’s current time scan. Give it the normalized lines, audio cursor, active challenge and most recently revealed challenge from the locked run. Guessing takes priority and pins its target/clue. After an early reveal, keep that occurrence current from its effective cut to its original start, including manual pause or retry. Then use ordinary line timing through its natural end. A newer guessing challenge takes priority. For a late cut, use the locked mask from the instant the line starts. Preserve intro, gaps, outro and previous-line behavior.
- [ ] Render current and previous occurrences through `buildLineSegments` on every change of line or reveal state. Key the incoming lyric row by occurrence, so repeated text animates on each new occurrence. Use a short entrance (suggested 180 ms fade and 6 px rise) and a quieter previous line. Reveal updates the current row in place. Keep controls outside animated subtrees, reserve space for wrapped lines and show the revealed text immediately. Never preload the next lyric into hidden markup or animation layers.
- [ ] Use a slow-moving, low-contrast CSS gradient behind the lyric area and a narrow band of decorative spectrum bars below the text. Sum or average frequency bins into roughly 16 bars. Update transforms or canvas directly from the analyser at up to 30 Hz using a reusable buffer. Use the existing visual frame cycle or a cleanup-owned component loop. Keep spectrum samples out of React state. Avoid updating the whole stage on every audio frame just to display bars. Gate lyric renders on changed indices, phase or reveal state.
- [ ] At pause, guessing and finish, stop sampling and settle the bars to rest. Honor `prefers-reduced-motion` with a static backdrop, resting bars and immediate text changes. Keep decorative layers out of the accessibility tree and pointer hit testing. A missing analyser or drawing surface leaves the lyrics, audio and controls operable. Unmount cancels animation work and releases listeners.
- [ ] Unit-test visible rows and masked segments at start−101, start−100, start−1, start, start+99 and start+100 ms for the two nudge directions, with phase-appropriate expectations. Include a paused/retry snapshot after early reveal and a gap before a first cue. In a browser, verify that long text wraps, repeated lines transition, focus lands on Reveal and reduced motion suppresses decorative animation.

### 5. Rehearse a full round and record the evidence

**Files** — Complete the two existing browser specs and add a short hosting section to `README.md`. Use the checked-in WAV/LRC pair and word-timed demo. For MP3 coverage, use a short independently generated or locally supplied test recording and identify it in the results.

| Acceptance check | How to verify |
|---|---|
| Start without render wait | From decoded Ready, start with visual sampling disabled or delayed. Playback advances and the first cue fires. Inspect the start path for whole-track analysis, video rendering, export jobs or new remote requests. Repeat with external requests blocked. Record decode time separately if measuring startup. |
| Real reactivity | Play a fixture with silence followed by tone and a level change. Assert the displayed bar levels rise and settle with the signal. Pause, Guess, Replay and Exit. Check that drawing stops when idle and that a second round has one audible output path. Listen to an MP3 and check the same behavior with the WAV demo/sample. |
| Secret and interactive | Perform both Evening Rain rehearsals. Use unique answer text to inspect stage text and accessibility labels during transitions and Guessing. Wait at the cut. Activate by click, Enter and Space across runs. Check one reveal, one resume, correct time, correct line and enabled controls even during animation. Cover a held key, double activation, pause just before cut, failed resume and exit during guessing. |
| Projector and compatibility | Rehearse at 1280×720 and at 200% zoom, with keyboard only and with reduced motion. Verify readable contrast, reachable controls and no overlay intercepting input. Run the seeded word-timed demo through its outro and reopen an existing saved import. |

- [ ] Reproduce the baseline type error. If present, resolve the test’s Node typing (for example a compatible explicit `@types/node` dev dependency and lockfile update) or simplify its fixture paths to use Playwright’s supported relative file paths. Keep tests included in typechecking.
- [ ] From the repo root on Windows, run `npm.cmd run typecheck`, `npm.cmd test`, `npm.cmd run build` and `npm.cmd run test:e2e`. The existing Playwright config launches the Chrome channel and starts Vite on port 5173. Report actual results, including browser availability and any listening or projector checks still pending.
- [ ] Document the host steps, three offset values, their audible effect and replay behavior. Deliver the change with the demo and saved-library workflows exercised.

## Copy-ready implementation prompt

```text
Build the Animated Live Lyric-Video Stage in the existing Fill the Chorus repository. Read docs/superpowers/plans/2026-12-01-animated-live-stage.md in full, then read Lyric_Game_Implementation_Plan.md for the original gameplay contracts. Inspect the current source and implement tasks 1–5 of the stage plan through the normal demo, import and saved-song entry points.

Use the existing Web Audio transport as the only playback clock. Deliver the audio-reactive stage, masked line transitions, Random and Pick lines setup, and per-occurrence −100/0/+100 ms stop adjustments. Lock the choices at Start. One Reveal & continue action must display the exact line immediately and resume from the adjusted stop, even when that stop precedes the original line timestamp. Audio must start from Ready independently of visual initialization.

Use the Evening Rain rehearsal and the seeded word-timed demo as acceptance cases. Run the plan’s typecheck, unit, build and browser commands, address reproducible failures, and update the hosting instructions. Finish with the launch command, a short summary of changed behavior, actual verification results and any hardware checks still pending.
```
