import { readFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';

const fixture = readFileSync(new URL('./fixtures/tiny.mp4', import.meta.url));
const cors = { 'access-control-allow-origin': '*' };
const video = 'https://video.twimg.com/grab-test/a.mp4';
const theme = (page) => page.evaluate(() => document.documentElement.dataset.theme || 'split');
const stored = (page) => page.evaluate(() => localStorage.getItem('grab-design'));

// Starts from the default design, however the rest of the suite is being run.
async function reset(page) {
  await page.goto('/');
  await page.evaluate(() => localStorage.removeItem('grab-design'));
  await page.reload();
}
async function pick(page, name) {
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('radio', { name }).check();
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  await expect(page.locator('#settings')).toBeHidden();
}
async function mock(page, answer = async () => {}) {
  await page.route('https://api.fxtwitter.com/**', async (route) => {
    await answer();
    await route.fulfill({ headers: cors, json: { code: 200, tweet: { media: { all: [{ type: 'video', url: video }] } } } }).catch(() => {});
  });
  await page.route('https://video.twimg.com/**', (route) => route.fulfill({ headers: cors, contentType: 'video/mp4', body: fixture }));
}
async function find(page) {
  await page.getByLabel('X post link').fill('https://x.com/testuser/status/123');
  await page.getByRole('button', { name: 'Get media' }).click();
}

test('the chosen design persists, reaches the supporting pages, and is forgotten again', async ({ page }) => {
  await reset(page);
  expect(await theme(page)).toBe('split');
  expect(await stored(page)).toBeNull();
  await expect(page.locator('.stage > .mark-gr')).toBeVisible();
  await expect(page.locator('.stage > .mark-scan')).toBeHidden();

  await pick(page, 'Retro');
  expect(await stored(page)).toBe('retro');
  await expect(page.locator('.stage > .mark-scan')).toBeVisible();
  await expect(page.locator('.stage > .mark-gr')).toBeHidden();
  await expect(page.locator('meta[name=theme-color]')).toHaveAttribute('content', '#1a20c4');
  await page.reload();
  expect(await theme(page)).toBe('retro');
  await expect(page.locator('input[value=retro]')).toBeChecked();
  await page.goto('/privacy.html');
  expect(await theme(page)).toBe('retro');
  await expect(page.locator('body')).toHaveCSS('font-family', /Space Mono/);

  await page.goto('/');
  await pick(page, 'Standard');
  expect(await stored(page)).toBeNull();
  await page.reload();
  expect(await theme(page)).toBe('split');
  await expect(page.locator('body')).toHaveCSS('font-family', /Geist Mono/);
});

test('the design can still be switched when storage is blocked', async ({ page }) => {
  await page.addInitScript(() => {
    for (const method of ['getItem', 'setItem', 'removeItem']) Storage.prototype[method] = () => { throw new DOMException('Blocked', 'SecurityError'); };
  });
  await page.goto('/');
  await pick(page, 'Retro');
  expect(await theme(page)).toBe('retro');
  await pick(page, 'Standard');
  expect(await theme(page)).toBe('split');
});

test('switching designs keeps the loaded media, and the page follows the real state', async ({ page }) => {
  let answer;
  const gate = new Promise((resolve) => { answer = resolve; });
  await mock(page, () => gate);
  await reset(page);
  const root = page.locator('html');
  await find(page);
  await expect(root).toHaveAttribute('data-busy', '');
  await expect(root).not.toHaveAttribute('data-holding', '');
  answer();
  await page.getByRole('button', { name: 'Get MP4' }).click();
  await expect(page.getByRole('button', { name: 'Download MP4' })).toBeVisible();
  await expect(root).toHaveAttribute('data-holding', '');
  await expect(root).not.toHaveAttribute('data-busy', '');
  await pick(page, 'Retro');
  await expect(page.getByRole('button', { name: 'Download MP4' })).toBeVisible();
  await expect(root).not.toHaveAttribute('data-saved', '');
  await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download MP4' }).click()]);
  await expect(root).toHaveAttribute('data-saved', '');
  await page.getByLabel('X post link').fill('https://x.com/testuser/status/9');
  await expect(root).not.toHaveAttribute('data-holding', '');
  await expect(root).not.toHaveAttribute('data-saved', '');
});

for (const design of ['split', 'retro']) {
  test(`${design} fits every screen with comfortable touch targets`, async ({ page }) => {
    let answer;
    await mock(page, () => new Promise((resolve) => { answer = resolve; }));
    await reset(page);
    if (design === 'retro') await pick(page, 'Retro');
    const check = async () => {
      for (const [width, height] of [[320, 568], [393, 660], [430, 760], [768, 1024], [1280, 720], [1920, 1080]]) {
        await page.setViewportSize({ width, height });
        const problems = await page.evaluate(() => {
          const found = [];
          if (document.documentElement.scrollWidth > innerWidth) found.push('scrolls sideways');
          for (const element of document.querySelectorAll('button, summary, select, input')) {
            const box = element.getBoundingClientRect();
            if (!box.width || !element.checkVisibility()) continue;
            if (box.height < 43.5) found.push(`${element.id || element.textContent} is ${box.height}px tall`);
            if (element.matches('input, select') && parseFloat(getComputedStyle(element).fontSize) < 16) found.push(`${element.id} would zoom on iOS`);
          }
          const progress = document.querySelector('#progress').getBoundingClientRect();
          const cancel = document.querySelector('#cancel').getBoundingClientRect();
          if (progress.width && Math.abs(progress.y + progress.height / 2 - cancel.y - cancel.height / 2) > 1) found.push('progress and Cancel are on different lines');
          return found;
        });
        expect(problems, `${width}px`).toEqual([]);
      }
    };
    await check();
    await find(page);
    await expect(page.getByRole('button', { name: 'Cancel' })).toBeVisible();
    await check();
    answer();
    await expect(page.getByRole('button', { name: 'Get MP4' })).toBeVisible();
    await page.getByRole('button', { name: 'GIF', exact: true }).click();
    await page.locator('#gif-options summary').click();
    await check();
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await check();
  });

  test(`${design} stays still when reduced motion is requested`, async ({ page }) => {
    let answer;
    await mock(page, () => new Promise((resolve) => { answer = resolve; }));
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await reset(page);
    if (design === 'retro') await pick(page, 'Retro');
    await find(page);
    await expect(page.getByRole('button', { name: 'Cancel' })).toBeVisible();
    expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);
    answer();
    await expect(page.getByRole('button', { name: 'Get MP4' })).toBeVisible();
    expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);
  });
}

for (const design of ['split', 'retro']) {
  test(`${design} moves only after the work is done, and settles completely`, async ({ page }) => {
    await mock(page);
    await reset(page);
    if (design === 'retro') await pick(page, 'Retro');
    await find(page);
    await page.getByRole('button', { name: 'Get MP4' }).click();
    const save = page.getByRole('button', { name: 'Download MP4' });
    await expect(save).toBeVisible();
    // The download is requested in the same task as the tap; the answering motion follows it.
    const order = await save.evaluate((button) => new Promise((resolve) => {
      const seen = [];
      const click = HTMLAnchorElement.prototype.click;
      HTMLAnchorElement.prototype.click = function () { seen.push(document.documentElement.dataset.pulse || 'still'); click.call(this); };
      button.click();
      resolve([...seen, document.documentElement.dataset.pulse]);
    }));
    expect(order).toEqual(['still', 'export']);
    // Nothing keeps running once the page is at rest.
    await expect.poll(() => page.evaluate(() => document.getAnimations().length + document.querySelectorAll('.curtain').length)).toBe(0);
    await expect(page.locator('html')).not.toHaveAttribute('data-pulse');

    // The dialog plays its exit, closes, and hands focus back without scrolling.
    await page.evaluate(() => scrollTo(0, 60));
    const before = await page.evaluate(() => scrollY);
    await page.evaluate(() => { document.getElementById('settings-open').focus({ preventScroll: true }); document.getElementById('settings-open').click(); });
    const done = page.getByRole('button', { name: 'Done', exact: true });
    await expect(done).toBeVisible();
    expect(await done.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    await page.keyboard.press('Escape');
    await expect(page.locator('#settings')).toBeHidden();
    await expect(page.locator('#settings-open')).toBeFocused();
    expect(await page.evaluate(() => scrollY)).toBe(before);
  });
}
