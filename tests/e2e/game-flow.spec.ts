import { expect, Page, test } from '@playwright/test';

const SAMPLE_WAV = 'samples/evening-rain-sample.wav';
const SAMPLE_LRC = 'samples/evening-rain-line-timed.lrc';

async function blockExternalTraffic(page: Page) {
  await page.route('**/*', (route) => {
    const url = route.request().url();
    if (
      url.startsWith('http://127.0.0.1:5173') ||
      url.startsWith('http://localhost:5173') ||
      url.startsWith('blob:') ||
      url.startsWith('data:')
    ) {
      return route.continue();
    }
    return route.abort('blockedbyclient');
  });
}

async function importSaUmaga(page: Page) {
  await page.getByRole('button', { name: 'Add a song' }).click();
  await page.getByLabel('Song title *').fill('Sa Umaga');
  await page.getByLabel('Artist *').fill('Fill the Chorus Studio');
  await page.getByLabel('Select audio file *').setInputFiles('public/demo/sa-umaga-demo.wav');
  await expect(page.getByText(/Decoded/i)).toBeVisible();
  await page.getByLabel('Upload .lrc, .srt, or .json file').setInputFiles('samples/sa-umaga-word-timed.json');
  await page.getByRole('button', { name: 'Save and pick blanks' }).click();
  await expect(page.getByTestId('manual-blank-picker')).toBeVisible();
  await page.reload();
}

test('the lyric panel stays anchored on pause and keeps the outgoing line through the handoff', async ({ page }) => {
  await blockExternalTraffic(page);
  await page.goto('/?seed=42');
  await importSaUmaga(page);
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await page.getByRole('button', { name: 'Start' }).click();

  const stage = page.locator('main.stage-shell');
  const lyrics = stage.locator('.lyrics-box');
  const currentLine = page.getByTestId('stage-current-line');
  await expect(currentLine).toHaveAttribute('data-line-index', '0');
  await currentLine.evaluate((line) => line.setAttribute('data-handoff-probe', 'true'));
  const playingTop = await lyrics.evaluate((box) => box.getBoundingClientRect().top);

  await page.keyboard.press('p');
  await expect(stage).toHaveAttribute('data-phase', 'paused');
  const pausedTop = await lyrics.evaluate((box) => box.getBoundingClientRect().top);
  expect(Math.abs(pausedTop - playingTop)).toBeLessThan(1);

  await page.keyboard.press('p');
  await expect(stage).toHaveAttribute('data-phase', 'playing');
  const crossfade = await page.waitForFunction(() => {
    const outgoing = document.querySelector('.stage-line-outgoing');
    const incoming = document.querySelector('[data-testid="stage-waiting"]');
    if (!outgoing || !incoming) return null;
    const [fadeOut] = outgoing.getAnimations();
    const [fadeIn] = incoming.getAnimations();
    if (!fadeOut?.effect || !fadeIn?.effect) return null;

    const outgoingDuration = fadeOut.effect.getComputedTiming().activeDuration;
    const incomingDuration = fadeIn.effect.getComputedTiming().activeDuration;
    if (typeof outgoingDuration !== 'number' || typeof incomingDuration !== 'number') return null;

    fadeOut.currentTime = outgoingDuration * 0.25;
    fadeIn.currentTime = incomingDuration * 0.25;
    const early = [outgoing, incoming].map((line) => Number(getComputedStyle(line).opacity));
    fadeOut.currentTime = outgoingDuration * 0.75;
    fadeIn.currentTime = incomingDuration * 0.75;
    const late = [outgoing, incoming].map((line) => Number(getComputedStyle(line).opacity));
    return { early, late, outgoingText: outgoing.textContent, ariaHidden: outgoing.getAttribute('aria-hidden') };
  }, undefined, { timeout: 7_000 });
  const result = await crossfade.jsonValue();
  if (!result) throw new Error('The lyric crossfade could not be measured.');
  const { early, late, outgoingText, ariaHidden } = result;
  expect(outgoingText).toContain('Pakinggan');
  expect(ariaHidden).toBe('true');
  expect(early[0]).toBeGreaterThan(late[0]);
  expect(early[1]).toBeLessThan(late[1]);
  await expect(lyrics.locator('.stage-line-outgoing')).toHaveCount(0);
  await expect(page.getByTestId('stage-waiting')).toContainText('Instrumental');
  await expect(page.getByTestId('stage-previous-line')).toHaveAttribute('data-handoff-probe', 'true');
});

test.describe('Fill the Chorus — end-to-end host & animated live stage flows', () => {
  test('Original word-timed demo: blanks hide answers, reactive stage bars move and settle, single keyboard press reveals & resumes, outro finishes', async ({
    page,
  }) => {
    await blockExternalTraffic(page);

    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto('/?seed=42');

    await importSaUmaga(page);
    await page.getByRole('button', { name: 'Play', exact: true }).click();

    // Wait for audio decode & Ready state (Random is default, Pick blanks is also available)
    const startBtn = page.getByRole('button', { name: 'Start' });
    await expect(startBtn).toBeVisible();
    await expect(page.getByRole('button', { name: 'Pick blanks' })).toBeVisible();
    await expect(page.getByTestId('ready-challenge-summary')).toContainText('3 challenges locked');

    // Start using keyboard Enter (Start is auto-focused)
    await expect(startBtn).toBeFocused();
    await page.keyboard.press('Enter');

    const stage = page.locator('main.stage-shell');
    await expect(stage).toHaveAttribute('data-phase', 'playing');

    // Decorative backdrop & spectrum must be excluded from accessibility tree and pointer events
    const backdrop = page.getByTestId('stage-backdrop');
    const spectrum = page.getByTestId('stage-spectrum-band');
    await expect(backdrop).toHaveAttribute('aria-hidden', 'true');
    await expect(spectrum).toHaveAttribute('aria-hidden', 'true');
    const pointerEvents = await spectrum.evaluate((el) => getComputedStyle(el).pointerEvents);
    expect(pointerEvents).toBe('none');

    // Observe real audio reactivity while playing before the first cut
    await expect
      .poll(
        async () => Number((await spectrum.getAttribute('data-peak-level')) ?? '0'),
        { timeout: 8_000 },
      )
      .toBeGreaterThan(0.12);

    // Play through all 3 challenges using keyboard only
    for (let challengeNum = 1; challengeNum <= 3; challengeNum += 1) {
      await expect(stage).toHaveAttribute('data-phase', 'guessing', { timeout: 20_000 });
      await expect(page.getByTestId('challenge-counter')).toContainText(
        `Challenge ${challengeNum} of 3`,
      );

      // Spectrum settles to inactive while guessing
      await expect(spectrum).toHaveAttribute('data-spectrum-active', 'false');

      // Blanks are visible and distinguishable
      const currentLine = page.getByTestId('stage-current-line');
      await expect(currentLine).toContainText('____');
      const maskedText = await currentLine.textContent();

      // Wait silently for 350ms and confirm it stays in guessing state
      await page.waitForTimeout(350);
      await expect(stage).toHaveAttribute('data-phase', 'guessing');

      // Held-key repeat must NOT trigger reveal
      await page.evaluate(() => {
        window.dispatchEvent(
          new KeyboardEvent('keydown', { key: ' ', code: 'Space', repeat: true, bubbles: true }),
        );
      });
      await expect(stage).toHaveAttribute('data-phase', 'guessing');

      // Reveal & continue button is auto-focused; activate with a single Space press
      const revealBtn = page.getByTestId('reveal-continue-btn');
      await expect(revealBtn).toBeFocused();
      await page.keyboard.press('Space');

      // Immediately transitions back to playing and reveals exact words
      await expect(stage).toHaveAttribute('data-phase', 'playing');
      await expect(page.getByTestId('lyric-revealed').first()).toBeVisible();
      const revealedText = await currentLine.textContent();
      expect(revealedText).not.toBe(maskedText);
      expect(revealedText).not.toContain('____');
    }

    // Outro finishes cleanly
    await expect(stage).toHaveAttribute('data-phase', 'finished', { timeout: 15_000 });
    await expect(page.getByTestId('finished-panel')).toContainText('3 challenges played!');
  });

  test('Evening Rain rehearsal (-100 ms and +100 ms), saved-song reload persistence, DOM secrecy, replay, and fresh reopen', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await blockExternalTraffic(page);
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto('/');

    await expect(page.getByRole('heading', { name: 'Song Catalog', exact: true })).toBeVisible({ timeout: 1500 });
    await expect(page.getByText('Local catalog lookup:', { exact: true })).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Find a song by Spotify track link' })).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Built-in playable demo' })).toHaveCount(0);

    await page.getByRole('button', { name: 'Add a song' }).click();
    await expect(page.getByRole('heading', { name: 'Set up this song' })).toBeVisible();

    const spotifyLink = page.getByLabel('Spotify track link (optional)');
    await spotifyLink.fill('https://open.spotify.com/album/4cOdK2wGLETKBW3PvgPWqT');
    await expect(page.getByRole('alert')).toContainText(/album/i);
    await spotifyLink.fill('https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT?si=initialShare123');

    // Upload matching WAV + line-timed LRC
    await page.getByLabel('Song title *').fill('Evening Rain');
    await page.getByLabel('Artist *').fill('Fill the Chorus Studio');
    await page.getByLabel('Select audio file *').setInputFiles(SAMPLE_WAV);
    await expect(page.getByText(/Decoded/i)).toBeVisible();

    await page.getByLabel('Upload .lrc, .srt, or .json file').setInputFiles(SAMPLE_LRC);
    await expect(page.getByText(/Validated 3 timed lines/i)).toBeVisible();
    // Valid file opens directly as readable lyrics, hiding raw LRC syntax behind Edit timed source
    await expect(page.getByTestId('import-readable-lyrics')).toBeVisible();
    await expect(page.getByLabel('Synchronized lyric preview')).toBeVisible();
    await expect(page.locator('#import-lyric-text')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Edit timed source' })).toBeVisible();

    // Save and pick blanks opens directly on the selectable lyric sheet
    await page.getByRole('button', { name: 'Save and pick blanks' }).click();
    await expect(page.getByTestId('manual-blank-picker')).toBeVisible();
    await expect(page.getByTestId('lyric-sheet')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Start' })).toBeDisabled();

    // Select the final two lines (lines 1 and 2) as one passage -> single 00:15.500 cut at default offset
    await page.getByTestId('sheet-line-select-1').click();
    await page.getByTestId('sheet-line-select-2').click();
    await expect(page.getByTestId('pending-selection-stop')).toContainText('00:15.500');
    await page.getByTestId('block-selection-btn').click();
    await expect(page.getByTestId('committed-block-stop-1')).toContainText('00:15.500 (0 ms)');
    await expect(page.getByTestId('manual-selected-count')).toContainText('1 block saved');

    // 4) Reload and reopen the saved song from the catalog in Random mode
    await page.reload();
    await expect(page.getByText('Evening Rain')).toBeVisible();
    await expect(page.getByText('Spotify linked')).toBeVisible();
    await page.getByRole('button', { name: 'Play', exact: true }).click();

    const startBtn = page.getByRole('button', { name: 'Start' });
    await expect(startBtn).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Evening Rain' })).toBeVisible();

    // 5) Open Pick blanks, pick ONLY line 1 (00:15.500), set -100 ms, toggle Random and back
    await page.getByRole('button', { name: 'Pick blanks' }).click();
    await expect(page.getByTestId('manual-blank-picker')).toBeVisible();
    await expect(startBtn).toBeDisabled();

    await page.getByTestId('sheet-line-select-1').click();
    // Pending selection disables Start and explains why
    await expect(startBtn).toBeDisabled();
    await expect(page.getByTestId('pending-start-notice')).toBeVisible();
    await page.getByTestId('block-selection-btn').click();
    await expect(page.getByTestId('manual-selected-count')).toContainText('1 block saved');

    // Nudge to -100 ms on block 1
    await page.getByTestId('offset-btn-1--100').click();
    await expect(page.getByTestId('committed-block-stop-1')).toContainText('00:15.400 (-100 ms)');

    // Toggle to Random and back to Pick blanks -> draft is preserved
    await page.getByRole('button', { name: 'Random' }).click();
    await expect(page.getByTestId('manual-blank-picker')).toHaveCount(0);
    await page.getByRole('button', { name: 'Pick blanks' }).click();
    await expect(page.getByTestId('committed-block-stop-1')).toContainText('00:15.400 (-100 ms)');
    await expect(startBtn).toBeEnabled();

    // 6) Run 1: Early cut (-100 ms -> 00:15.400)
    await startBtn.click();
    const stage = page.locator('main.stage-shell');
    await expect(stage).toHaveAttribute('data-phase', 'playing');

    // Picker must be completely unmounted and unrevealed answer absent from entire stage DOM & ARIA
    await expect(page.getByTestId('manual-blank-picker')).toHaveCount(0);
    await expect(stage.locator('input[type="checkbox"]')).toHaveCount(0);

    const checkNoAnswerLeak = async () => {
      const leakReport = await stage.evaluate((el) => {
        const text = el.textContent ?? '';
        const ariaTexts = Array.from(el.querySelectorAll('[aria-label], [title]'))
          .map((n) => `${n.getAttribute('aria-label') ?? ''} ${n.getAttribute('title') ?? ''}`)
          .join(' ');
        return { text, ariaTexts };
      });
      expect(leakReport.text).not.toContain('We hum the melody');
      expect(leakReport.ariaTexts).not.toContain('We hum the melody');
    };
    await checkNoAnswerLeak();

    // Wait for early cut at 00:15.400
    await expect(stage).toHaveAttribute('data-phase', 'guessing', { timeout: 22_000 });
    await checkNoAnswerLeak();
    await expect(page.getByTestId('challenge-counter')).toContainText('Challenge 1 of 1');
    await expect(page.getByTestId('stage-previous-line')).toContainText(
      'Softly the rain taps on the window pane',
    );
    await expect(page.getByTestId('stage-current-line')).toContainText('________');
    await expect(page.getByTestId('reveal-continue-btn')).toBeFocused();

    // Press Space once -> full line appears immediately and stays visible past 00:15.500
    await page.keyboard.press('Space');
    await expect(stage).toHaveAttribute('data-phase', 'playing');
    await expect(page.getByTestId('stage-current-line')).toContainText(
      'We hum the melody again and again',
    );
    await page.waitForTimeout(300);
    await expect(page.getByTestId('stage-current-line')).toContainText(
      'We hum the melody again and again',
    );

    // Third line plays normally and song finishes
    await expect(page.getByTestId('stage-current-line')).toContainText(
      'Waiting for the chorus in the quiet room',
      { timeout: 14_000 },
    );
    await expect(stage).toHaveAttribute('data-phase', 'finished', { timeout: 14_000 });
    await expect(page.getByTestId('finished-panel')).toContainText('1 challenge played!');

    // 7) Play again keeps manual draft available for editing; switch to +100 ms (00:15.600)
    await page.getByRole('button', { name: 'Play again' }).click();
    await expect(page.getByTestId('manual-blank-picker')).toBeVisible();
    await page.getByTestId('offset-btn-1-100').click();
    await expect(page.getByTestId('committed-block-stop-1')).toContainText('00:15.600 (+100 ms)');

    // Run 2: Late cut (+100 ms -> 00:15.600)
    await page.getByRole('button', { name: 'Start' }).click();
    await expect(stage).toHaveAttribute('data-phase', 'playing');
    await checkNoAnswerLeak();

    // Wait for late cut at 00:15.600
    await expect(stage).toHaveAttribute('data-phase', 'guessing', { timeout: 22_000 });
    await checkNoAnswerLeak();
    await expect(page.getByTestId('stage-current-line')).toContainText('________');

    // Reveal via click
    await page.getByTestId('reveal-continue-btn').click();
    await expect(stage).toHaveAttribute('data-phase', 'playing');
    await expect(page.getByTestId('stage-current-line')).toContainText(
      'We hum the melody again and again',
    );

    // 8) Exit to catalog and reopen saved song -> starts fresh setup (Random mode)
    await page.getByRole('button', { name: 'Exit' }).click();
    await expect(page.getByText('Evening Rain')).toBeVisible();
    await page.getByRole('button', { name: 'Play', exact: true }).first().click();
    await expect(page.getByRole('button', { name: 'Start' })).toBeVisible();
    await expect(page.getByTestId('manual-blank-picker')).toHaveCount(0);
  });

  test('Reduced motion, 200% zoom viewport, and start independent of visual animation frames', async ({
    page,
  }) => {
    await blockExternalTraffic(page);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    // 640x360 simulates 1280x720 at 200% browser zoom
    await page.setViewportSize({ width: 640, height: 360 });
    await page.goto('/?seed=42');

    await importSaUmaga(page);

    // Slow down requestAnimationFrame to confirm audio playback & cue firing do not depend on visual frames
    await page.evaluate(() => {
      const origRaf = window.requestAnimationFrame.bind(window);
      window.requestAnimationFrame = (cb) =>
        window.setTimeout(() => origRaf(cb), 250) as unknown as number;
    });

    await page.getByRole('button', { name: 'Play', exact: true }).click();
    const startBtn = page.getByRole('button', { name: 'Start' });
    await expect(startBtn).toBeVisible();
    await startBtn.click();

    const stage = page.locator('main.stage-shell');
    await expect(stage).toHaveAttribute('data-phase', 'playing');

    // Reduced motion keeps spectrum bars inactive at resting level
    const spectrum = page.getByTestId('stage-spectrum-band');
    await expect(spectrum).toHaveAttribute('data-spectrum-active', 'false');
    await expect(spectrum).toHaveAttribute('data-peak-level', '0.080');

    // First cue still fires cleanly despite throttled visual animation frames
    await expect(stage).toHaveAttribute('data-phase', 'guessing', { timeout: 20_000 });
    const revealBtn = page.getByTestId('reveal-continue-btn');
    await expect(revealBtn).toBeVisible();
    await expect(revealBtn).toBeFocused();

    // Pause/Exit while guessing works cleanly
    await page.getByRole('button', { name: 'Exit' }).click();
    await expect(page.getByRole('heading', { name: 'Song Catalog', exact: true })).toBeVisible();
  });

  test('Sa Umaga manual Pick blanks walkthrough: two independent stops on the same line ("umaga" and "ay aawit") hold until Reveal & continue', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await blockExternalTraffic(page);
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto('/');

    await importSaUmaga(page);
    await page.getByRole('button', { name: 'Play', exact: true }).click();
    const startBtn = page.getByRole('button', { name: 'Start' });
    await expect(startBtn).toBeVisible();

    // Open Pick blanks on the word-timed demo
    await page.getByRole('button', { name: 'Pick blanks' }).click();
    await expect(page.getByTestId('manual-blank-picker')).toBeVisible();
    await expect(startBtn).toBeDisabled();

    // Verify full displayed line keeps punctuation intact
    await expect(page.getByTestId('sheet-line-words-1')).toHaveText('Sa umaga, tayo ay aawit.');

    // Tap "umaga" directly on the lyric sheet, then Block selection
    await page.getByTestId('sheet-word-1-1').click();
    await expect(page.getByTestId('pending-selection-text')).toContainText('umaga');
    await expect(startBtn).toBeDisabled();
    await page.getByTestId('block-selection-btn').click();
    await expect(page.getByTestId('committed-block-1')).toContainText('umaga');
    await expect(page.getByTestId('committed-block-stop-1')).toContainText('00:11.400');

    // Tap "ay", then "aawit", then Block selection
    await page.getByTestId('sheet-word-1-3').click();
    await page.getByTestId('sheet-word-1-4').click();
    await expect(page.getByTestId('pending-selection-text')).toContainText('ay aawit');
    await page.getByTestId('block-selection-btn').click();
    await expect(page.getByTestId('committed-block-2')).toContainText('ay aawit');
    await expect(page.getByTestId('committed-block-stop-2')).toContainText('00:12.800');
    await expect(page.getByTestId('manual-selected-count')).toContainText('2 blocks saved');
    await expect(startBtn).toBeEnabled();

    // Start round
    await startBtn.click();
    const stage = page.locator('main.stage-shell');
    await expect(stage).toHaveAttribute('data-phase', 'playing');
    await expect(page.getByTestId('manual-blank-picker')).toHaveCount(0);

    // Stop 1 at 11.400 s: both "umaga" and "ay aawit" must be masked
    await expect(stage).toHaveAttribute('data-phase', 'guessing', { timeout: 20_000 });
    await expect(page.getByTestId('challenge-counter')).toContainText('Challenge 1 of 2');
    const currentLine = page.getByTestId('stage-current-line');
    await expect(currentLine).toHaveText('Sa ____, tayo ____ ____.');

    // Hold indefinitely past 12.800 s (wait 1.8 s) — stays at stop 1
    await page.waitForTimeout(1800);
    await expect(stage).toHaveAttribute('data-phase', 'guessing');
    await expect(page.getByTestId('challenge-counter')).toContainText('Challenge 1 of 2');
    await expect(currentLine).toHaveText('Sa ____, tayo ____ ____.');

    // First Reveal & continue: reveals ONLY "umaga", keeps "ay aawit" masked
    await page.getByTestId('reveal-continue-btn').click();
    await expect(stage).toHaveAttribute('data-phase', 'playing');
    await expect(currentLine).toHaveText('Sa umaga, tayo ____ ____.');

    // Stop 2 at 12.800 s: "ay aawit" still masked
    await expect(stage).toHaveAttribute('data-phase', 'guessing', { timeout: 10_000 });
    await expect(page.getByTestId('challenge-counter')).toContainText('Challenge 2 of 2');
    await expect(currentLine).toHaveText('Sa umaga, tayo ____ ____.');

    // Wait 1.0 s — stays at stop 2 until host presses Reveal & continue
    await page.waitForTimeout(1000);
    await expect(stage).toHaveAttribute('data-phase', 'guessing');
    await expect(currentLine).toHaveText('Sa umaga, tayo ____ ____.');

    // Second Reveal & continue: reveals "ay aawit" and finishes the song
    await page.getByTestId('reveal-continue-btn').click();
    await expect(stage).toHaveAttribute('data-phase', 'playing');
    await expect(currentLine).toHaveText('Sa umaga, tayo ay aawit.');

    await expect(stage).toHaveAttribute('data-phase', 'finished', { timeout: 35_000 });
    await expect(page.getByTestId('finished-panel')).toContainText('2 challenges played!');

    // Play again preserves the host's picks
    await page.getByRole('button', { name: 'Play again' }).click();
    await expect(page.getByTestId('committed-block-1')).toContainText('umaga');
    await expect(page.getByTestId('committed-block-2')).toContainText('ay aawit');
  });

  test('Sa Umaga multi-line passage ("ay" through "ako’y") + separate "kanta" block stops only at 12.800 s and 35.200 s', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await blockExternalTraffic(page);
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto('/');

    await importSaUmaga(page);
    await page.getByRole('button', { name: 'Play', exact: true }).click();
    await page.getByRole('button', { name: 'Pick blanks' }).click();
    await expect(page.getByTestId('lyric-sheet')).toBeVisible();

    // Block 1: multi-line passage from "ay" (line 1, word 3) through "ako’y" (line 2, word 2) using Shift+Click
    await page.getByTestId('sheet-word-1-3').click();
    await page.getByTestId('sheet-word-2-2').click({ modifiers: ['Shift'] });
    await page.getByTestId('block-selection-btn').click();
    await expect(page.getByTestId('committed-block-stop-1')).toContainText('00:12.800');

    // Block 2: "kanta" (line 3, word 4) at 35.200 s
    await page.getByTestId('sheet-word-3-4').click();
    await page.getByTestId('block-selection-btn').click();
    await expect(page.getByTestId('committed-block-stop-2')).toContainText('00:35.200');
    await expect(page.getByTestId('manual-selected-count')).toContainText('2 blocks saved');

    await page.getByRole('button', { name: 'Start' }).click();
    const stage = page.locator('main.stage-shell');
    const currentLine = page.getByTestId('stage-current-line');

    // Stop 1 at 12.800 s
    await expect(stage).toHaveAttribute('data-phase', 'guessing', { timeout: 20_000 });
    await expect(page.getByTestId('challenge-counter')).toContainText('Challenge 1 of 2');
    await expect(currentLine).toHaveText('Sa umaga, tayo ____ ____.');

    // Single reveal plays through line 1 AND crosses line 2 (21.500 s) without another stop!
    await page.getByTestId('reveal-continue-btn').click();
    await expect(stage).toHaveAttribute('data-phase', 'playing');
    await expect(currentLine).toHaveText('Sa umaga, tayo ay aawit.');

    // Line 2 appears revealed as playback reaches 21.500 s while staying in playing phase
    await expect(currentLine).toHaveText('Sa pag-ibig, ako’y laging masaya.', { timeout: 15_000 });
    await expect(stage).toHaveAttribute('data-phase', 'playing');

    // Stop 2 at 35.200 s for "kanta"
    await expect(stage).toHaveAttribute('data-phase', 'guessing', { timeout: 20_000 });
    await expect(page.getByTestId('challenge-counter')).toContainText('Challenge 2 of 2');
    await expect(currentLine).toHaveText('Sabay-sabay nating ituloy ang ____.');

    await page.getByTestId('reveal-continue-btn').click();
    await expect(currentLine).toHaveText('Sabay-sabay nating ituloy ang kanta.');
    await expect(stage).toHaveAttribute('data-phase', 'finished', { timeout: 10_000 });
    await expect(page.getByTestId('finished-panel')).toContainText('2 challenges played!');
  });

  test('Long mixed-timing sheet: backwards scroll selection, instrumental & repeated chorus rows, overlap preservation, keyboard-only, touch layout, and SRT import flow', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await blockExternalTraffic(page);
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto('/');

    // 1) Open import screen and test paste + invalid correction + Edit timed source + SRT
    await page.getByRole('button', { name: /add a song/i }).click();
    await page.getByLabel('Song title *').fill('SRT Rain Test');
    await page.getByLabel('Artist *').fill('Test Band');
    await page.getByLabel('Select audio file *').setInputFiles(SAMPLE_WAV);
    await expect(page.getByText(/Decoded/i)).toBeVisible();

    // Paste invalid text -> error surfaced alongside intact input
    const textarea = page.locator('#import-lyric-text');
    await textarea.fill('not valid lyrics at all');
    await expect(page.getByRole('alert')).toBeVisible();
    await expect(textarea).toHaveValue('not valid lyrics at all');

    // Replace with valid SRT -> stays open while editing, then Show readable lyrics works
    const srtContent = `1
00:00:02,000 --> 00:00:05,000
First SRT line here

2
00:00:07,000 --> 00:00:11,000
Second SRT line here
`;
    await textarea.fill(srtContent);
    await expect(page.getByText(/Validated 2 timed lines/i)).toBeVisible();
    await expect(textarea).toBeVisible(); // stays open while editing!
    await page.getByRole('button', { name: 'Show readable lyrics' }).click();
    await expect(page.getByTestId('import-readable-lyrics')).toBeVisible();
    await expect(textarea).toHaveCount(0);

    // Edit timed source reopens textarea with original SRT intact
    await page.getByRole('button', { name: 'Edit timed source' }).click();
    await expect(textarea).toHaveValue(srtContent);

    // Save and pick blanks opens directly on the sheet
    await page.getByRole('button', { name: 'Save and pick blanks' }).click();
    await expect(page.getByTestId('lyric-sheet')).toBeVisible();
    await expect(page.getByTestId('sheet-line-text-0')).toHaveText('First SRT line here');
    await expect(page.getByTestId('sheet-line-text-1')).toHaveText('Second SRT line here');

    // Picking blanks never alters saved lyrics when returning to catalog & reopening
    await page.getByTestId('sheet-line-select-0').click();
    await page.getByTestId('block-selection-btn').click();
    await page.getByRole('button', { name: 'Exit' }).click();
    await page.getByRole('button', { name: 'Play', exact: true }).first().click();
    await page.getByRole('button', { name: 'Pick blanks' }).click();
    await expect(page.getByTestId('sheet-line-text-0')).toHaveText('First SRT line here');
    await expect(page.getByTestId('manual-selected-count')).toContainText('0 blocks saved');

    // 2) Now import a long mixed-timing JSON fixture (12 cues: word-timed, instrumental, line-timed, repeated chorus)
    await page.getByRole('button', { name: 'Exit' }).click();
    await page.getByRole('button', { name: /add a song/i }).click();
    await page.getByLabel('Song title *').fill('Long Mixed Song');
    await page.getByLabel('Artist *').fill('Studio');
    await page.getByLabel('Select audio file *').setInputFiles(SAMPLE_WAV);
    await expect(page.getByText(/Decoded/i)).toBeVisible();

    const longMixedJson = JSON.stringify({
      version: 1,
      lines: [
        {
          startMs: 1000,
          endMs: 3000,
          text: 'Chorus line alpha beta',
          words: [
            { from: 0, to: 6, startMs: 1000 },
            { from: 7, to: 11, startMs: 1500 },
            { from: 12, to: 17, startMs: 2000 },
            { from: 18, to: 22, startMs: 2500 },
          ],
        },
        { startMs: 3500, endMs: 5000, text: '[Instrumental]' },
        { startMs: 5500, endMs: 7500, text: 'Line timed bridge only' },
        { startMs: 8000, endMs: 10000, text: 'Fourth filler cue' },
        { startMs: 10500, endMs: 12500, text: 'Fifth filler cue' },
        { startMs: 13000, endMs: 15000, text: 'Sixth filler cue' },
        { startMs: 15500, endMs: 17500, text: 'Seventh filler cue' },
        { startMs: 18000, endMs: 20000, text: 'Eighth filler cue' },
        { startMs: 20500, endMs: 22500, text: 'Ninth filler cue' },
        {
          startMs: 23000,
          endMs: 26000,
          text: 'Chorus line alpha beta',
          words: [
            { from: 0, to: 6, startMs: 23000 },
            { from: 7, to: 11, startMs: 23700 },
            { from: 12, to: 17, startMs: 24400 },
            { from: 18, to: 22, startMs: 25100 },
          ],
        },
        {
          startMs: 26500,
          endMs: 29500,
          text: 'Final closing words',
          words: [
            { from: 0, to: 5, startMs: 26500 },
            { from: 6, to: 13, startMs: 27400 },
            { from: 14, to: 19, startMs: 28400 },
          ],
        },
      ],
    });

    await page.getByLabel('Upload .lrc, .srt, or .json file').setInputFiles({
      name: 'long-mixed.json',
      mimeType: 'application/json',
      buffer: Buffer.from(longMixedJson, 'utf-8'),
    });
    await expect(page.getByTestId('import-readable-lyrics')).toBeVisible();
    await page.getByRole('button', { name: 'Save and pick blanks' }).click();
    await expect(page.getByTestId('lyric-sheet')).toBeVisible();

    // Instrumental row visible and ineligible (no margin button)
    await expect(page.getByTestId('sheet-row-1')).toContainText('[Instrumental]');
    await expect(page.getByTestId('sheet-line-select-1')).toHaveCount(0);

    // Line-timed cue shows the exact plan note
    await expect(page.getByTestId('sheet-row-2')).toContainText(
      'Whole line only · this cue has line timing',
    );

    // Block 1: select "alpha" ONLY on the SECOND identical chorus occurrence (line 9, word 2)
    await page.getByTestId('sheet-word-9-2').scrollIntoViewIfNeeded();
    await page.getByTestId('sheet-word-9-2').click();
    await page.getByTestId('block-selection-btn').click();
    await expect(page.getByTestId('sheet-word-9-2')).toHaveAttribute('data-committed-block', '1');
    // First chorus occurrence (line 0, word 2) must remain unmarked!
    await expect(page.getByTestId('sheet-word-0-2')).not.toHaveAttribute('data-committed-block');

    // Plain clicking two non-adjacent lyrics selects ONLY those two individually (never anything in between!)
    await page.getByTestId('sheet-line-select-3').click();
    await page.getByTestId('sheet-line-select-5').click();
    await expect(page.getByTestId('sheet-line-select-3')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('sheet-line-select-4')).toHaveAttribute('aria-pressed', 'false');
    await expect(page.getByTestId('sheet-line-select-5')).toHaveAttribute('aria-pressed', 'true');
    await page.getByTestId('cancel-selection-btn').click();

    // Backwards Shift+Click passage across scroll: click last word on line 10, scroll up, Shift+click line 6
    await page.getByTestId('sheet-word-10-2').scrollIntoViewIfNeeded();
    await page.getByTestId('sheet-word-10-2').click();
    await page.getByTestId('sheet-line-select-6').scrollIntoViewIfNeeded();
    await page.getByTestId('sheet-line-select-6').click({ modifiers: ['Shift'] });
    // Trying to commit line 6..line 10 overlaps committed block on line 9 -> rejected, block 1 preserved!
    await page.getByTestId('block-selection-btn').click();
    await expect(page.getByTestId('picker-commit-error')).toBeVisible();
    await expect(page.getByTestId('manual-selected-count')).toContainText('1 block saved');
    await expect(page.getByTestId('sheet-word-9-2')).toHaveAttribute('data-committed-block', '1');
    await page.getByTestId('cancel-selection-btn').click();

    // Valid backwards Shift+Click selection across scroll: line 8 -> line 4 -> commits as Block 1 (sorted before line 9)
    await page.getByTestId('sheet-line-select-8').scrollIntoViewIfNeeded();
    await page.getByTestId('sheet-line-select-8').click();
    await page.getByTestId('sheet-line-select-4').scrollIntoViewIfNeeded();
    await page.getByTestId('sheet-line-select-4').click({ modifiers: ['Shift'] });
    await page.getByTestId('block-selection-btn').click();
    await expect(page.getByTestId('manual-selected-count')).toContainText('2 blocks saved');

    // Remove block 1 -> block on line 9 stays intact!
    await page.getByTestId('remove-block-1').click();
    await expect(page.getByTestId('manual-selected-count')).toContainText('1 block saved');
    await expect(page.getByTestId('committed-block-1')).toContainText('alpha');

    // Keyboard-only path: focus roving target (line 0 margin), ArrowRight to word 0, Enter to select, Escape to cancel
    await page.getByTestId('sheet-line-select-0').scrollIntoViewIfNeeded();
    await page.getByTestId('sheet-line-select-0').focus();
    await page.keyboard.press('ArrowRight');
    await expect(page.getByTestId('sheet-word-0-0')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('pending-selection-text')).toContainText('Chorus');
    await expect(page.getByRole('button', { name: 'Start' })).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('pending-selection-text')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Start' })).toBeEnabled();

    // Touch-sized narrow layout (390x844): lyrics wrap without horizontal overflow and Block selection stays reachable
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByTestId('block-selection-btn')).toBeVisible();
    await expect(page.getByTestId('sheet-word-0-0')).toBeVisible();
  });
});
