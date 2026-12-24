import { readFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';

const fixture = readFileSync(new URL('./fixtures/tiny.mp4', import.meta.url));
const video = 'https://video.twimg.com/xgrab-test/one.mp4';
const GSA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 27_2_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) GSA/451.3 Mobile/15E148 Safari/604.1';
const SAFARI = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';

async function open(page, { userAgent, share }) {
  await page.addInitScript(({ userAgent, share }) => {
    Object.defineProperty(navigator, 'userAgent', { configurable: true, value: userAgent });
    window.__shares = [];
    const define = (name, value) => Object.defineProperty(navigator, name, { configurable: true, value });
    define('canShare', share ? (data) => data.files?.length === 1 : undefined);
    define('share', share ? async (data) => {
      const file = data.files[0];
      window.__shares.push({ keys: Object.keys(data), name: file.name, type: file.type, size: file.size, active: navigator.userActivation?.isActive ?? true });
      if (share !== 'ok') throw new DOMException('x', share);
    } : undefined);
  }, { userAgent, share });
  // The first lookup service is down here, so these tests cover the fallback and never leave this machine.
  await page.route('https://api.fxtwitter.com/**', (route) => route.fulfill({ status: 500, headers: { 'access-control-allow-origin': '*' }, body: '' }));
  await page.route('https://api.vxtwitter.com/Twitter/status/*', (route) => route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ mediaURLs: [video] }) }));
  await page.route('https://video.twimg.com/**', (route) => route.fulfill({ status: 200, contentType: 'video/mp4', headers: { 'access-control-allow-origin': '*' }, body: fixture }));
  await page.goto('/');
  await page.getByLabel('X post link').fill('https://x.com/testuser/status/1234567890123456789');
  await page.getByRole('button', { name: 'Get media' }).click();
  await page.getByRole('button', { name: 'Get MP4' }).click();
  await expect(page.getByText(/MP4 is ready/)).toBeVisible();
}

const countDownloads = (page) => { const seen = []; page.on('download', (item) => seen.push(item)); return seen; };
const shares = (page) => page.evaluate(() => window.__shares);

test('iOS Download shares only the real MP4, inside the tap, and can reopen', async ({ page }) => {
  let fetches = 0;
  page.on('request', (request) => { if (request.url() === video && request.method() === 'GET') fetches += 1; });
  const downloads = countDownloads(page);
  await open(page, { userAgent: SAFARI, share: 'ok' });
  await expect(page.locator('button.primary')).toHaveCount(1);
  await expect(page.getByRole('button', { name: /share|photos/i })).toHaveCount(0);
  await page.getByRole('button', { name: 'Download MP4' }).click();
  await page.getByRole('button', { name: 'Download MP4' }).click();
  await expect.poll(async () => (await shares(page)).length).toBe(2);
  const expected = { keys: ['files'], name: 'grab-1234567890123456789.mp4', type: 'video/mp4', size: fixture.byteLength, active: true };
  expect(await shares(page)).toEqual([expected, expected]);
  expect(fetches).toBe(1);
  expect(downloads).toHaveLength(0);
  await expect(page.locator('#cdn-help')).toBeHidden();
});

test('iOS Download shares the converted GIF and reopens it without converting again', async ({ page }) => {
  await open(page, { userAgent: SAFARI, share: 'ok' });
  test.skip((await page.locator('#status').textContent()).includes('cannot preview'), 'This browser build cannot decode the fixture.');
  await page.getByRole('button', { name: 'GIF', exact: true }).click();
  await page.getByRole('button', { name: 'Convert to GIF' }).click();
  await expect(page.getByText(/GIF is ready/)).toBeVisible({ timeout: 30000 });
  await page.getByRole('button', { name: 'Download GIF' }).click();
  await page.getByRole('button', { name: 'MP4', exact: true }).click();
  await page.getByRole('button', { name: 'GIF', exact: true }).click();
  await page.getByRole('button', { name: 'Download GIF' }).click();
  await expect.poll(async () => (await shares(page)).length).toBe(2);
  const [first, second] = await shares(page);
  expect(first).toMatchObject({ name: 'grab-1234567890123456789.gif', type: 'image/gif', active: true });
  expect(first.size).toBeGreaterThan(1000);
  expect(second).toEqual(first);
});

for (const name of ['AbortError', 'InvalidStateError']) {
  test(`share sheet ${name} causes no download or error`, async ({ page }) => {
    const downloads = countDownloads(page);
    await open(page, { userAgent: SAFARI, share: name });
    const before = await page.locator('#status').textContent();
    await page.getByRole('button', { name: 'Download MP4' }).click();
    await page.waitForTimeout(500);
    expect(await shares(page)).toHaveLength(1);
    expect(downloads).toHaveLength(0);
    await expect(page.locator('#activity [data-stat="files"]')).toHaveText('0');
    await expect(page.locator('#result')).not.toHaveClass(/error/);
    await expect(page.locator('#status')).toHaveText(before);
    await expect(page.getByRole('button', { name: 'Download MP4' })).toBeEnabled();
  });
}

test('a refused share falls back to a normal download', async ({ page }) => {
  await open(page, { userAgent: SAFARI, share: 'NotAllowedError' });
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download MP4' }).click()]);
  expect(readFileSync(await download.path()).equals(fixture)).toBe(true);
});

test('desktop downloads normally even when it can share files', async ({ page }) => {
  await open(page, { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15', share: 'ok' });
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download MP4' }).click()]);
  expect(download.suggestedFilename()).toBe('grab-1234567890123456789.mp4');
  expect(await shares(page)).toHaveLength(0);
});

test('diagnostic controls exist only with the diagnostics parameter', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#diagnostics')).toHaveCount(0);
  await page.goto('/?diagnostics=1');
  await expect(page.locator('#diagnostics')).toBeVisible();
});

test('iOS over HTTP downloads intact bytes and offers the CDN fallback', async ({ page }) => {
  await open(page, { userAgent: GSA, share: null });
  await expect(page.getByRole('link', { name: 'Open the video on X’s server' })).toHaveAttribute('href', video);
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download MP4' }).click()]);
  expect(download.suggestedFilename()).toBe('grab-1234567890123456789.mp4');
  expect(readFileSync(await download.path()).equals(fixture)).toBe(true);
  await expect(page.getByText(/open the page in Safari/)).toBeVisible();
});

test('media survives a back/forward-cache pagehide', async ({ page }) => {
  await open(page, { userAgent: SAFARI, share: null });
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })));
  await expect(page.locator('video')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Download MP4' })).toBeEnabled();
});

// Reports a different size for the file being saved, without needing a huge fixture.
const pretendSize = (page, mib) => page.evaluate((size) => Object.defineProperty(File.prototype, 'size', { configurable: true, get: () => size }), mib * 1048576);

test('a video too large for the share sheet is downloaded instead, without leaving the page', async ({ page }) => {
  await open(page, { userAgent: SAFARI, share: 'ok' });
  await pretendSize(page, 300);
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download MP4' }).click()]);
  expect(readFileSync(await download.path()).equals(fixture)).toBe(true);
  expect(await shares(page)).toHaveLength(0);
  await expect(page.getByText(/look in Files/)).toBeVisible();
  await expect(page.locator('#cdn-help')).toBeHidden();
  await expect(page.getByRole('button', { name: 'Download MP4' })).toBeEnabled();
});

test('a large shareable video still shares, and offers Files as a way out', async ({ page }) => {
  await open(page, { userAgent: SAFARI, share: 'AbortError' });
  await expect(page.locator('#download-help')).toBeHidden();
  await pretendSize(page, 140);
  await page.getByRole('button', { name: 'GIF', exact: true }).click();
  await page.getByRole('button', { name: 'MP4', exact: true }).click();
  await page.getByRole('button', { name: 'Download MP4' }).click();
  await expect.poll(async () => (await shares(page)).length).toBe(1);
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Save to Files instead' }).click()]);
  expect(readFileSync(await download.path()).equals(fixture)).toBe(true);
});

test('activity counts repeated confirmed exports, persists and can be reset', async ({ page }) => {
  await open(page, { userAgent: SAFARI, share: 'ok' });
  await expect(page.locator('#activity [data-stat="files"]')).toHaveText('0');
  const download = page.getByRole('button', { name: 'Download MP4' });
  await download.click();
  await download.click();
  await expect(page.locator('#activity [data-stat="files"]')).toHaveText('2');
  await page.reload();
  await expect(page.locator('#activity [data-stat="mp4"]')).toHaveText('2');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Reset activity' }).click();
  await expect(page.getByRole('dialog').getByRole('status')).toHaveText('Activity reset.');
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  await expect(page.locator('#activity [data-stat="files"]')).toHaveText('0');
});

test('activity recognises broadcast links without misreporting them as unavailable', async ({ page }) => {
  const requests = [];
  page.on('request', (request) => { if (request.url().startsWith('https:')) requests.push(request.url()); });
  await page.goto('/');
  await page.getByLabel('X post link').fill('https://x.com/i/broadcasts/2YRrVkRznZoApm');
  await page.getByRole('button', { name: 'Get media' }).click();
  await expect(page.getByRole('status')).toContainText('cannot check or download standalone X broadcasts');
  expect(requests).toEqual([]);
});
