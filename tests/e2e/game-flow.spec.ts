import path from 'node:path';
import { expect, test } from '@playwright/test';

const SAMPLE_WAV = path.resolve('samples/evening-rain-sample.wav');
const SAMPLE_LRC = path.resolve('samples/evening-rain-line-timed.lrc');

test.describe('Fill the Chorus — end-to-end host & stage flows', () => {
  test('Original demo: blanks hide answers until reveal, single keyboard press reveals & resumes, outro finishes', async ({
    page,
  }) => {
    // Block all external network traffic
    await page.route('**/*', (route) => {
      const url = route.request().url();
      if (url.startsWith('http://127.0.0.1:5173') || url.startsWith('http://localhost:5173') || url.startsWith('blob:') || url.startsWith('data:')) {
        return route.continue();
      }
      return route.abort('blockedbyclient');
    });

    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto('/?seed=42');

    await page.getByRole('button', { name: 'Play demo' }).click();

    // Wait for audio decode & Ready state
    const startBtn = page.getByRole('button', { name: 'Start' });
    await expect(startBtn).toBeVisible();
    await expect(page.getByTestId('ready-challenge-summary')).toContainText('3 challenges locked');

    // Start using keyboard Enter (Start is auto-focused)
    await expect(startBtn).toBeFocused();
    await page.keyboard.press('Enter');

    const stage = page.locator('main.stage-shell');
    await expect(stage).toHaveAttribute('data-phase', 'playing');

    // Play through all 3 challenges using keyboard only
    for (let challengeNum = 1; challengeNum <= 3; challengeNum += 1) {
      await expect(stage).toHaveAttribute('data-phase', 'guessing', { timeout: 20_000 });
      await expect(page.getByTestId('challenge-counter')).toContainText(
        `Challenge ${challengeNum} of 3`,
      );

      // Blanks are visible and distinguishable
      const currentLine = page.getByTestId('stage-current-line');
      await expect(currentLine).toContainText('____');
      const maskedText = await currentLine.textContent();

      // Wait silently for 400ms and confirm it stays in guessing state
      await page.waitForTimeout(400);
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

  test('First-time & returning host: album rejection, unknown link setup, reload persistence, share-param hit, offline line-timed playback', async ({
    page,
  }) => {
    // Block all external network traffic
    await page.route('**/*', (route) => {
      const url = route.request().url();
      if (url.startsWith('http://127.0.0.1:5173') || url.startsWith('http://localhost:5173') || url.startsWith('blob:') || url.startsWith('data:')) {
        return route.continue();
      }
      return route.abort('blockedbyclient');
    });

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

    // 5) Start and verify line-timed whole-line challenge hides the entire line until Reveal & continue
    await startBtn.click();
    const stage = page.locator('main.stage-shell');
    await expect(stage).toHaveAttribute('data-phase', 'guessing', { timeout: 15_000 });

    const currentLine = page.getByTestId('stage-current-line');
    await expect(currentLine).toContainText('________');
    // Answer text must NOT be in the rendered line before reveal
    const beforeReveal = (await currentLine.textContent()) ?? '';
    expect(beforeReveal).not.toMatch(/Softly the rain|We hum the melody|Waiting for the chorus/i);

    await page.getByTestId('reveal-continue-btn').click();
    await expect(stage).toHaveAttribute('data-phase', 'playing');
    await expect(page.getByTestId('lyric-revealed').first()).toBeVisible();
  });
});
