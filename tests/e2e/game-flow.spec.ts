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

test.describe('Fill the Chorus — end-to-end host & animated live stage flows', () => {
  test('Original word-timed demo: blanks hide answers, reactive stage bars move and settle, single keyboard press reveals & resumes, outro finishes', async ({
    page,
  }) => {
    await blockExternalTraffic(page);

    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto('/?seed=42');

    await page.getByRole('button', { name: 'Play demo' }).click();

    // Wait for audio decode & Ready state (wholly word-timed demo stays in Random mode)
    const startBtn = page.getByRole('button', { name: 'Start' });
    await expect(startBtn).toBeVisible();
    await expect(page.getByRole('button', { name: 'Pick lines' })).toHaveCount(0);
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

    const lookupInput = page.getByRole('textbox', { name: 'Spotify track link' });
    const openBtn = page.getByRole('button', { name: 'Open song' });

    // 1) Album link rejected cleanly
    await lookupInput.fill('https://open.spotify.com/album/4cOdK2wGLETKBW3PvgPWqT');
    await openBtn.click();
    await expect(page.getByRole('alert')).toContainText(/album/i);

    // 2) Unknown track link opens Set up this song form prefilled
    await lookupInput.fill('https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT?si=initialShare123');
    await openBtn.click();
    await expect(page.getByRole('heading', { name: 'Set up this song' })).toBeVisible();

    // 3) Upload matching WAV + line-timed LRC
    await page.getByLabel('Song title *').fill('Evening Rain');
    await page.getByLabel('Artist *').fill('Fill the Chorus Studio');
    await page.getByLabel('Select audio file *').setInputFiles(SAMPLE_WAV);
    await expect(page.getByText(/Decoded/i)).toBeVisible();

    await page.getByLabel('Upload .lrc or .json file').setInputFiles(SAMPLE_LRC);
    await expect(page.getByText(/Validated 3 timed lines/i)).toBeVisible();
    await expect(page.getByLabel('Synchronized lyric preview')).toBeVisible();

    // Save and open song
    await page.getByRole('button', { name: 'Save and open song' }).click();
    await expect(page.getByRole('button', { name: 'Start' })).toBeVisible();

    // 4) Reload page and paste the SAME Spotify track link with a DIFFERENT share query
    await page.reload();
    await expect(page.getByText('Evening Rain')).toBeVisible();

    await page
      .getByRole('textbox', { name: 'Spotify track link' })
      .fill('https://open.spotify.com/intl-ph/track/4cOdK2wGLETKBW3PvgPWqT/?si=brandNewShare999');
    await page.getByRole('button', { name: 'Open song' }).click();

    // Lands straight on Ready stage from IndexedDB with zero external requests
    const startBtn = page.getByRole('button', { name: 'Start' });
    await expect(startBtn).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Evening Rain' })).toBeVisible();

    // 5) Open Pick lines, pick ONLY line 1 (00:15.500), set -100 ms, toggle Random and back
    await page.getByRole('button', { name: 'Pick lines' }).click();
    await expect(page.getByTestId('manual-blank-picker')).toBeVisible();
    await expect(startBtn).toBeDisabled();

    const row1Checkbox = page.locator('#manual-pick-line-1');
    await row1Checkbox.check();
    await expect(page.getByTestId('manual-selected-count')).toContainText('1 line selected');

    // Nudge to -100 ms while checkbox is focused -> checkbox keeps focus
    await row1Checkbox.focus();
    await page.getByTestId('offset-btn-1--100').click();
    await expect(row1Checkbox).toBeFocused();
    await expect(page.getByTestId('effective-stop-1')).toContainText('00:15.400 (-100 ms)');

    // Toggle to Random and back to Pick lines -> draft is preserved
    await page.getByRole('button', { name: 'Random' }).click();
    await expect(page.getByTestId('manual-blank-picker')).toHaveCount(0);
    await page.getByRole('button', { name: 'Pick lines' }).click();
    await expect(row1Checkbox).toBeChecked();
    await expect(page.getByTestId('effective-stop-1')).toContainText('00:15.400 (-100 ms)');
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
    await expect(page.locator('#manual-pick-line-1')).toBeChecked();
    await page.getByTestId('offset-btn-1-100').click();
    await expect(page.getByTestId('effective-stop-1')).toContainText('00:15.600 (+100 ms)');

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

    // Slow down requestAnimationFrame to confirm audio playback & cue firing do not depend on visual frames
    await page.evaluate(() => {
      const origRaf = window.requestAnimationFrame.bind(window);
      window.requestAnimationFrame = (cb) =>
        window.setTimeout(() => origRaf(cb), 250) as unknown as number;
    });

    await page.getByRole('button', { name: 'Play demo' }).click();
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
    await expect(page.getByRole('button', { name: 'Play demo' })).toBeVisible();
  });
});
