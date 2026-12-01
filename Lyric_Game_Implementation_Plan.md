# Fill the Chorus | Implementation plan

For the live-stage upgrade to the existing game, use the [Animated Live Lyric-Video Stage implementation plan and agent prompt](docs/superpowers/plans/2026-12-01-animated-live-stage.md).

Build an original, single-screen music game for a host and players in the same room. The host pastes a Spotify track link, starts the song, and watches the lyrics advance. At a randomly selected phrase, the music cuts out before the singer gives away the words. Players sing their guess. The host presses **Reveal & continue** once. The missing words appear and the recording resumes from the cut, letting everyone hear the answer.

## 1. What a Spotify link can do

Treat the link as a user-entered label for an exact recording in a local song library. Parse it entirely on the device. On a hit, automatically load the saved audio and timed lyrics. On a miss, open a one-time **Set up this song** form. Explain this before the first paste so the host knows which songs are ready for game night. The first release does not promise automatic access to arbitrary commercial recordings.

Spotify’s published developer rules prohibit games built using its platform, and its compliance guidance identifies synchronizing Spotify recordings with lyrics as a prohibited use. Use independent audio and lyrics that the host has permission to use together in this game. The MVP needs no Spotify account, API key, embed, playback control, remote lyrics scraper, or subscription. Keep the product name, artwork, sounds and interface original. An expanded catalog would require an independently licensed source covering recording playback and timed lyric display in a game, plus a reliable mapping to the correct recording. Treat that as a separate procurement decision. [Spotify Developer Policy, section III](https://developer.spotify.com/policy) · [Spotify compliance guidance](https://developer.spotify.com/compliance-tips)

## 2. Walkthrough and default rules

1. **Choose a song.** Paste a full track URL or select a saved song. Show the locally supplied title, artist, duration and timing quality. Include a built-in original demo playable without setup.
2. **Prepare a new song once.** The host supplies a title, artist, matching audio file and timed lyrics. Accept ordinary line-timed LRC and a documented JSON format with optional word timing. Include an audio preview with a timestamp and a lyric preview so the host can catch a live/studio or intro-length mismatch before saving.
3. **Start.** Default to three challenges per song. Show how many fit before play. Lock the selected cues for this run. Players see large lyrics and the challenge counter. The next line can appear only after its planned masks are applied.
4. **Guess.** For a word-timed phrase, play the lead-in and cut at the first hidden word. Keep the current line on screen with blanks. For a line-timed cue, hide the entire selected line and cut at its start, keeping the preceding line visible as the clue. Wait indefinitely for the host.
5. **Reveal & continue.** One click, Enter, or Space on the focused button restores the exact original spelling and resumes playback from the boundary. Keep the revealed line visible through its natural end. Mark the cue consumed so it cannot trigger twice.
6. **Finish.** Continue through the song outro, show the number of challenges played, and offer **Play again** with a fresh draw or **Choose another song**. Spoken guesses and host judgment are sufficient. Voice recognition, accounts, scoring and multiplayer networking are outside this version.

**Acceptance example.** Use the original demo line “Sa umaga, tayo ay aawit.” If “tayo ay” starts at 12.400 seconds, display “Sa umaga, ____ ____ aawit.” The audience hears the lead-in through the comma. Audio stops at 12.400 seconds. One press reveals “tayo ay” and the singer resumes at “tayo”. If only the line start is known, choose the whole-line challenge. Inferring word timing by dividing the line evenly would allow audible spoilers.

## 3. Implementation modules

For an empty repository use React, TypeScript and Vite, with IndexedDB for persistence and Web Audio for the audible clock. Target current desktop Chrome or Edge on the host’s laptop. Use a responsive stage view suitable for a projector. Keep an existing stack if it can implement the same transport and pass the acceptance tests. No application server is needed for this local catalog. Serve the web app from localhost for development. Once loaded, gameplay and song imports must work with external network requests blocked.

| Order | Module and suggested home | Deliverable and exit condition |
|---|---|---|
| 1 | Song model and demo, `src/songs/` | Define normalized song, cue and token types. Ship an original short recording with intelligible vocals, its timed transcript and provenance. Generate it locally if necessary. Include at least three spaced eligible cues. A reviewer can hear the recorded words match the timestamps. |
| 2 | Import and persistence, `src/library/` | Build URL parsing, audio decode validation, LRC/JSON parsers, preview and IndexedDB storage. Save only after all assets validate. Reload and paste the same link with a different share query to recover the same recording. |
| 3 | Challenge planner, `src/game/planner.ts` | Make selection a pure function of normalized cues, settings and seed. Produce an ordered immutable list of boundaries and token ranges. Cover word timing, line timing, sparse songs and repeatability in unit tests. |
| 4 | Audio transport, `src/audio/` | Implement a transport that plays scheduled segments. First demonstrate one audible cut and one clean resume against a tiny fixture with a known boundary, independent of the UI. |
| 5 | Host and stage screens, `src/ui/` | Connect choose, import, ready, playing, guess and finished states. Add manual pause, retry and exit. Exercise a complete song using only a keyboard. |
| 6 | Integration and delivery | Run the acceptance matrix below. Include a README with setup, run, build, test, supported inputs, timing rules, local storage behavior and the steps to add a song. Record actual commands, outcomes and any unverified listening checks. |

### Module 1 — Data contracts

Persist a versioned song record with a stable local ID, optional unique Spotify track ID, title, artist, audio Blob, decoded duration in milliseconds, normalized lines and format version. Use a unique index on a supplied track ID. Omit that property on unlinked demo records. Each line stores its original text, start, end and optional timed words. Each word points to a character range in that original line. Use JavaScript UTF-16 string offsets consistently, so slicing preserves accents, punctuation and spacing. Never reconstruct revealed lyrics by joining normalized words.

Example of the JSON lyric import format. Time values are integer milliseconds in the supplied recording. End offsets and end times are exclusive.

```json
{
  "version": 1,
  "lines": [{
    "startMs": 11000, "endMs": 13800,
    "text": "Sa umaga, tayo ay aawit.",
    "words": [
      {"from": 0, "to": 2, "startMs": 11000},
      {"from": 3, "to": 8, "startMs": 11400},
      {"from": 10, "to": 14, "startMs": 12400},
      {"from": 15, "to": 17, "startMs": 12800},
      {"from": 18, "to": 23, "startMs": 13000}
    ]
  }]
}
```

### Module 2 — Input and failure behavior

- Parse with the URL API. Accept HTTPS on the exact host open.spotify.com, paths /track/{id} and /intl-xx/track/{id} with an optional trailing slash. Accept 22 base-62 characters as the track ID. Ignore query and fragment. Reject credentials, nondefault ports, lookalike hosts, playlists, albums and episodes. For shortened links ask for the full track link. Never navigate to pasted input.
- Support MP3 and WAV files that decode on the target browser. Bound resource use before decoding (starter limits of 40 MiB and eight minutes per track, checked against file size and media duration respectively). Catch decode failures and storage quota errors. Commit the song, audio and lyrics together. Replacing an existing recording requires a deliberate host action. On failure keep the previous version playable.
- LRC accepts UTF-8, CRLF/LF, [mm:ss], [mm:ss.xx] and [mm:ss.xxx]. Expand multiple time tags for a repeated lyric, apply a standard LRC offset once (positive displays earlier), ignore recognized descriptive metadata and blank cues. Sort by start and derive line ends from the next start or audio duration. Report conflicting simultaneous lines and malformed time tags with source line numbers.
- For JSON, validate nonempty text, ordered nonoverlapping lines within decoded duration, increasing word starts inside each line, and ordered nonoverlapping character ranges matching whole words. If a words array is supplied require complete coverage of the lyric words. Identify the offending line on errors. Plain text without timings gets an actionable message with examples of both supported formats. Keep preview and game rendering as plain text.
- Store locally in the current browser profile. Explain that clearing site data removes imports. Keep only the active song decoded in memory. The demo uses bundled assets and remains playable if persistent storage is unavailable.

### Module 3 — Random gaps

Build one candidate per eligible line, excluding instrumental markers, empty lines and cues beginning in the first five seconds. For complete word timing, pick one contiguous span of one to three words, leaving at least one visible word for context. A single-word line can use the whole-line mode. Use Unicode-aware word boundaries, including Filipino words, internal apostrophes and hyphens. Cover “pag-ibig” and “ako’y” in fixtures. Retain surrounding punctuation in the display. For line timing use a whole-line blank.

Choose up to the requested number of cues without replacement with at least eight seconds between stops. For the default of three, use a seeded random choice among feasible combinations or a randomized search with backtracking. A greedy choice in the middle can incorrectly discard two compatible outer cues. If the request cannot fit, return the largest feasible count up to the request. Zero gives a clear setup error. Sort selected cuts by time before handing them to the transport. Generate a fresh seed per new game and retain it across pauses. A replay can coincidentally draw the same gaps on a small song.

### Module 4 — Cut the recording before the answer

Use a decoded AudioBuffer and a fresh AudioBufferSourceNode per uninterrupted segment. Start or resume the AudioContext from a host gesture. On segment start, determine the next pending cue, then schedule only the audio interval from the current offset to that cue using the audio clock. For the final segment, play to the buffer end. Compute the cursor from the segment’s starting offset and AudioContext.currentTime. Animation frames update the display only. A delayed UI callback must never allow the hidden word to play.

At a scheduled boundary, pin the cursor to the cut and enter guessing. Reveal marks that cue consumed and creates the next segment at the same offset. On manual pause, capture the clamped position, invalidate the old segment callback, then stop it. If the boundary was already reached, enter guessing. Invalidate callbacks on restart, unmount or song change. Handle a suspended audio context or lost output by preserving the cursor and exposing a user-gesture resume. If resume fails after reveal, keep the answer visible and allow retry without consuming the next challenge. Avoid unrestricted seeking in game mode. Provide seek only in the separate import preview.

### Module 5 — Observable state and controls

| State | Host sees | Event and result |
|---|---|---|
| Ready | Song details, playable challenge count, Start | Start unlocks audio and arms the first scheduled cut. |
| Playing | Previous/current lyrics, planned masks, Pause | Manual pause preserves offset. Scheduled cut freezes the selected line and focuses Reveal & continue. |
| Manually paused | Resume, Exit | Resume continues the same segment and keeps the same future cut. |
| Guessing | Masked line, challenge number, Reveal & continue | First valid activation reveals the phrase and starts playback. Ignore duplicate clicks and held-key repeats. |
| Finished | Challenges completed, Play again, Choose another song | Replay creates a new session. Choose another releases audio resources. |

Keep answer text out of the rendered stage and accessibility tree until reveal, including upcoming-line previews, tooltips and ARIA labels. Earlier occurrences that have already played may remain visible as ordinary lyrics. Make blanks distinguishable without color, use high contrast and screen-readable button labels, and keep the current line readable at 1280×720 and at 200% browser zoom. Keyboard shortcuts should never intercept typing into an input.

## 4. Verification and definition of done

| Check | Evidence the agent must produce |
|---|---|
| First-time and returning host | Import a recording and lyrics, reload, paste its full link with a share parameter, and play from saved assets with external traffic blocked. Test an unknown link and an album link. |
| Parsers and planner | Unit tests for invalid ranges, mismatched duration, punctuation, repeated LRC timestamps, offsets, same-seed replay, reduced challenge count and a layout where greedy selection would miss a feasible set. |
| Audio boundary | Render a synthetic signal in an OfflineAudioContext with an identifiable tone starting exactly at a challenge boundary. Assert silence beyond the scheduled cut and that resume begins with the expected sample sequence within one sample at the test sample rate. Also test an actual interactive AudioContext in a browser. |
| One-button reveal | Browser test starts the original demo, sees blanks, reaches a silent challenge, waits, activates Reveal & continue and observes the exact words plus advancing playback. Verify each challenge fires once and the outro finishes. |
| Race conditions | Pause immediately before a cut, double-click reveal, exit while guessing, switch songs and simulate delayed UI updates. A previous session callback must never advance a new game. |
| Real host check | On desktop Chrome or Edge, listen through one word-timed and one line-timed cut. Check the first hidden syllable is inaudible before reveal, then audible after it. Record browser, fixture and result. Mark a hardware listening check pending if only automated audio evidence is available. |
| Delivery | App starts from the documented commands on a clean checkout. Production build, typecheck, unit and browser tests pass or failures are reproduced and explained. Demo ships with usable vocals, lyrics and no external credentials. |

Keep the source fixtures, tests and demo reproducible. Prioritize the playable vertical slice over adding screens. A mock player, a lyrics slideshow or a UI timer that mutes the song after a word has started does not satisfy the audio acceptance test.

## 5. Copy-ready implementation agent prompt

```text
Implement the music game specified in Lyric_Game_Implementation_Plan.md. Read the complete plan and the repository's AGENTS.md if present. Inspect the current project, reuse compatible code, and build the working application through all six modules in order. Make routine implementation decisions yourself.

Start with the original playable demo and a working scheduled audio cut. Then connect the importer, persistent catalog, randomized challenges and host interface. Treat a pasted Spotify track URL as a local lookup key. All playback and lyric timing must come from independent bundled or host-imported assets. For a known song, a paste should be enough to reach Ready. For an unknown song, guide the host through setup and remember it for next time.

The central acceptance test is audible. The recording stops before the first hidden word, stays silent while the player guesses, and one press of Reveal & continue both displays the exact lyric and resumes the recording from that word. Handle line-only timestamps using the whole-line rule. Preserve the selected challenges across pause and resume.

Run the plan's verification matrix, fix reproducible failures, and test the full host flow in the target browser where available. Ship the application, original demo, import examples for LRC and word-timed JSON, focused automated tests and a README with exact setup and run commands. Finish with the launch command, test results, and any checks you could not perform. Continue through implementation and verification without stopping at a scaffold or returning another plan.
```
