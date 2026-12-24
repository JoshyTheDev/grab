import { readFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';

const read = (name) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url));
// WebKit's Linux build sometimes misreads a Blob video over 2 MiB; see scripts/make-fixtures.mjs.
let fixture;
test.beforeEach(({ browserName }) => {
  const webkit = browserName === 'webkit';
  fixture = read(webkit ? 'under-2mib.mp4' : 'larger.mp4');
  if (webkit) expect(fixture.byteLength).toBeLessThan(2 * 1048576);
});
const video = 'https://video.twimg.com/xgrab-test/one.mp4';
const cors = { 'access-control-allow-origin': '*' };

const stored = (page) => page.evaluate(async () => {
  try {
    const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('downloads', { create: true });
    const names = [];
    for await (const name of folder.keys()) names.push(name);
    return names;
  } catch { return null; } // this browser has no disk storage in a test profile
});

async function mock(page, media) {
  // The first lookup service is down here, so these tests cover the fallback and never leave this machine.
  await page.route('https://api.fxtwitter.com/**', (route) => route.fulfill({ status: 500, headers: { 'access-control-allow-origin': '*' }, body: '' }));
  await page.route('https://api.vxtwitter.com/**', (route) => route.fulfill({ contentType: 'application/json', headers: cors, body: JSON.stringify({ mediaURLs: [video] }) }));
  await page.route('https://video.twimg.com/**', media);
}
const good = (route) => route.fulfill({ contentType: 'video/mp4', headers: { ...cors, 'content-length': String(fixture.byteLength) }, body: fixture });

async function get(page) {
  await page.getByLabel('X post link').fill('https://x.com/testuser/status/1234567890123456789');
  await page.getByRole('button', { name: 'Get media' }).click();
  await page.getByRole('button', { name: 'Get MP4' }).click();
}

test('keeps one temporary file at a time and saves exact bytes from it', async ({ page }) => {
  await mock(page, good);
  await page.goto('/?diagnostics=1');
  await get(page);
  await expect(page.getByText(/MP4 is ready/)).toBeVisible();
  const files = await stored(page);
  if (files) expect(files).toHaveLength(1);
  await expect(page.locator('#diagnostic-log')).toContainText(files ? '"kind":"disk"' : '"kind":"memory"');
  await page.getByLabel('X post link').fill('https://x.com/testuser/status/99');
  await page.getByRole('button', { name: 'Get media' }).click();
  await page.getByRole('button', { name: 'Get MP4' }).click();
  await expect(page.getByRole('button', { name: 'Download MP4' })).toBeVisible();
  if (files) await expect.poll(async () => (await stored(page)).length).toBe(1);
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download MP4' }).click()]);
  expect(readFileSync(await download.path()).equals(fixture)).toBe(true);
});

test('removes abandoned files on the next visit but not files another tab is using', async ({ page, context }) => {
  await mock(page, good);
  await page.goto('/');
  test.skip((await stored(page)) === null, 'No disk storage in this test profile.');
  await page.evaluate(async () => (await (await navigator.storage.getDirectory()).getDirectoryHandle('downloads')).getFileHandle('abandoned', { create: true }));
  await get(page);
  await expect(page.getByText(/MP4 is ready/)).toBeVisible();
  const second = await context.newPage();
  await second.goto('/');
  await expect.poll(async () => (await stored(page)).includes('abandoned')).toBe(false);
  expect(await stored(page)).toHaveLength(1);
});

test('without disk storage, refuses a video over the memory limit before downloading it', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(StorageManager.prototype, 'getDirectory', { value: undefined }));
  await page.addInitScript(() => {
    const real = window.fetch;
    window.fetch = async (url, init) => {
      if (!String(url).includes('video.twimg.com')) return real(url, init);
      const response = new Response(new ReadableStream({ pull() { window.__read = true; } }, { highWaterMark: 0 }), { headers: { 'content-type': 'video/mp4', 'content-length': '900000000' } });
      Object.defineProperty(response, 'url', { value: url });
      return response;
    };
  });
  await mock(page, good);
  await page.goto('/');
  await get(page);
  await expect(page.getByText(/This file is 900 MB, but without disk storage/)).toBeVisible();
  expect(await page.evaluate(() => Boolean(window.__read))).toBe(false);
  await expect(page).toHaveURL(/127\.0\.0\.1/);
  await expect(page.locator('#cdn-link')).toHaveAttribute('href', video);
});

test('a long video still downloads as MP4 while GIF explains its own limit', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(HTMLMediaElement.prototype, 'duration', { get: () => 1200 }));
  await mock(page, good);
  await page.goto('/');
  await get(page);
  await expect(page.getByText(/MP4 is ready/)).toBeVisible();
  test.skip((await page.locator('#status').textContent()).includes('cannot preview'), 'This browser build cannot decode the fixture.');
  await expect(page.locator('#details')).toContainText('20:00');
  await page.getByRole('button', { name: 'GIF', exact: true }).click();
  await page.getByRole('button', { name: 'Convert to GIF' }).click();
  await expect(page.getByText(/GIFs work for videos up to 5:00 long/)).toBeVisible();
  await page.getByRole('button', { name: 'MP4', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Download MP4' })).toBeEnabled();
});

test('nothing moves when the button turns into progress', async ({ page }) => {
  await mock(page, async (route) => { await new Promise((done) => { setTimeout(done, 1500); }); await good(route).catch(() => {}); });
  await page.goto('/');
  // Where the layout puts it, once anything still gliding there has arrived.
  const footer = () => page.locator('footer').evaluate(async (element) => {
    await new Promise(requestAnimationFrame);
    await Promise.allSettled(element.getAnimations().map(({ finished }) => finished));
    return element.getBoundingClientRect().top;
  });
  await page.getByLabel('X post link').fill('https://x.com/testuser/status/1234567890123456789');
  await page.getByRole('button', { name: 'Get media' }).click();
  await expect(page.getByRole('button', { name: 'Get MP4' })).toBeVisible();
  const before = await footer();
  await page.getByRole('button', { name: 'Get MP4' }).click();
  await expect(page.getByRole('button', { name: 'Cancel' })).toBeVisible();
  expect(await footer()).toBe(before);
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('button', { name: 'Get MP4' })).toBeVisible();
  expect(await footer()).toBe(before);
});
