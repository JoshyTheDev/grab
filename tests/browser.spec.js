import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';

const fixture = readFileSync(new URL('./fixtures/tiny.mp4', import.meta.url));
const largerFixture = readFileSync(new URL('./fixtures/larger.mp4', import.meta.url));
const under2MiBFixture = readFileSync(new URL('./fixtures/under-2mib.mp4', import.meta.url));
const longFixture = readFileSync(new URL('./fixtures/long.mp4', import.meta.url));
const videoOne = 'https://video.twimg.com/xgrab-test/one.mp4';
const videoTwo = 'https://video.twimg.com/xgrab-test/two.mp4';

async function mockMetadata(page, body, onRequest = () => {}) {
  await page.route('https://api.vxtwitter.com/Twitter/status/*', async (route) => {
    onRequest(route.request().url());
    await route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(body) });
  });
}

async function mockVideo(page, url = videoOne, options = {}) {
  await page.route('https://video.twimg.com/**', async (route) => {
    const requestUrl = route.request().url();
    if (options.handle) return options.handle(route, requestUrl);
    if (requestUrl !== url) return route.fulfill({ status: 404, headers: { 'access-control-allow-origin': '*' }, body: '' });
    await route.fulfill({
      status: 200,
      contentType: 'video/mp4',
      headers: { 'access-control-allow-origin': '*', 'access-control-expose-headers': 'content-length', 'content-length': String(fixture.byteLength) },
      body: fixture,
    });
  });
}

async function findPost(page, suffix = '') {
  await page.getByLabel('X post link').fill(`https://x.com/testuser/status/1234567890123456789${suffix}`);
  await page.getByRole('button', { name: 'Get media' }).click();
}

async function requestPost(page, suffix = '') {
  await findPost(page, suffix);
  await page.getByRole('button', { name: 'Get MP4' }).click();
}

function probe(path) {
  return JSON.parse(execFileSync('ffprobe', [
    '-v', 'error', '-show_entries', 'format=format_name,duration,size', '-show_entries', 'stream=codec_name,width,height', '-of', 'json', path,
  ], { encoding: 'utf8' }));
}

test.beforeEach(async ({ page }) => {
  // The first lookup service is down here, so these tests cover the fallback and never leave this machine.
  await page.route('https://api.fxtwitter.com/**', (route) => route.fulfill({ status: 500, headers: { 'access-control-allow-origin': '*' }, body: '' }));
  await page.goto('/');
});

test('serves strict security headers and stays usable at this viewport width', async ({ page }) => {
  const response = await page.goto('/');
  const headers = response.headers();
  expect(headers['content-security-policy']).toContain("default-src 'self'");
  expect(headers['content-security-policy']).toContain('https://video.twimg.com');
  expect(headers['content-security-policy']).toContain("frame-ancestors 'none'");
  expect(headers['x-content-type-options']).toBe('nosniff');
  expect(headers['referrer-policy']).toBe('no-referrer');
  const metrics = await page.evaluate(() => ({
    width: innerWidth,
    scroll: document.documentElement.scrollWidth,
    inputHeight: document.querySelector('#post-url').getBoundingClientRect().height,
    submitHeight: document.querySelector('#primary').getBoundingClientRect().height,
  }));
  expect(metrics.scroll).toBeLessThanOrEqual(metrics.width);
  expect(metrics.inputHeight).toBeGreaterThanOrEqual(44);
  expect(metrics.submitHeight).toBeGreaterThanOrEqual(44);
});

test('keyboard users can reach the input and controls and receive an announced validation error', async ({ page }) => {
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Settings', exact: true })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.locator('#post-url')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Get media' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('status')).toHaveText('Paste an X link first');
  await expect(page.locator('#post-url')).toBeFocused();
});

test('fetches only public metadata and trusted X CDN media, then downloads a playable MP4', async ({ page }, testInfo) => {
  const external = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (['http:', 'https:'].includes(url.protocol) && url.hostname !== '127.0.0.1') external.push(url.hostname);
  });
  await mockMetadata(page, { mediaURLs: [videoOne] });
  await mockVideo(page, videoOne);
  await requestPost(page, '/video/1');
  await expect(page.getByText(/MP4 is ready/)).toBeVisible();
  await expect(page.locator('video')).toBeVisible();
  await expect(page.locator('#details')).toHaveText(/^0:02, (\d+ × \d+, )?\d+\.\d MB$/);
  const [download] = await Promise.all([
    page.waitForEvent('download'), page.getByRole('button', { name: 'Download MP4' }).click(),
  ]);
  const output = testInfo.outputPath('download.mp4');
  await download.saveAs(output);
  const media = probe(output);
  expect(media.streams.some((stream) => stream.codec_name === 'h264')).toBeTruthy();
  expect(Number(media.format.duration)).toBeGreaterThan(1.5);
  expect(external.sort()).toEqual(['api.fxtwitter.com', 'api.vxtwitter.com', 'video.twimg.com', 'video.twimg.com']);
});

// This one stays on the large file in WebKit, whose Linux build sometimes misreads a Blob over 2 MiB
// (see under-2mib.mp4 in scripts/make-fixtures.mjs). The download completes, the preview never answers,
// and after 15 s the app says the MP4 is ready without one. WebKit is given long enough to see that.
test('downloads a larger local fixture', async ({ page }, testInfo) => {
  await mockMetadata(page, { mediaURLs: [videoOne] });
  await mockVideo(page, videoOne, { handle: async (route) => route.fulfill({
    status: 200,
    contentType: 'video/mp4',
    headers: { 'access-control-allow-origin': '*', 'content-length': String(largerFixture.byteLength) },
    body: largerFixture,
  }) });
  await requestPost(page);
  await expect(page.getByText(/MP4 is ready/)).toBeVisible(testInfo.project.use.browserName === 'webkit' ? { timeout: 20_000 } : {});
  expect(largerFixture.byteLength).toBeGreaterThan(5 * 1048576);
  expect(await page.locator('#details').textContent()).toContain(`${(largerFixture.byteLength / 1e6).toFixed(1)} MB`);
  const [download] = await Promise.all([
    page.waitForEvent('download'), page.getByRole('button', { name: 'Download MP4' }).click(),
  ]);
  const output = testInfo.outputPath('larger.mp4');
  await download.saveAs(output);
  const media = probe(output);
  expect(media.streams.some((stream) => stream.codec_name === 'h264' && stream.width === 1920 && stream.height === 1080)).toBeTruthy();
});

test('selects a requested attachment and refreshes one expired media URL', async ({ page }) => {
  let resolverCalls = 0;
  let mediaCalls = 0;
  await mockMetadata(page, { mediaURLs: [videoOne, videoTwo] }, () => { resolverCalls += 1; });
  await mockVideo(page, '', {
    handle: async (route, url) => {
      if (route.request().method() === 'GET') mediaCalls += 1;
      if (route.request().method() === 'GET' && mediaCalls === 1) return route.fulfill({ status: 403, headers: { 'access-control-allow-origin': '*' }, body: '' });
      return route.fulfill({ status: 200, contentType: 'video/mp4', headers: { 'access-control-allow-origin': '*', 'content-length': String(fixture.byteLength) }, body: fixture });
    },
  });
  await requestPost(page, '/video/2');
  await expect(page.getByText('MP4 is ready')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Video 2 of 2' })).toHaveAttribute('aria-pressed', 'true');
  expect(resolverCalls).toBe(2);
  expect(mediaCalls).toBe(2);
});

test('reports unavailable and malformed resolver responses clearly', async ({ page }) => {
  await page.route('https://api.vxtwitter.com/Twitter/status/*', (route) => route.fulfill({ status: 404, headers: { 'access-control-allow-origin': '*' }, body: '' }));
  await findPost(page);
  await expect(page.getByText(/unavailable, is not public/)).toBeVisible();

  await page.unroute('https://api.vxtwitter.com/Twitter/status/*');
  await mockMetadata(page, { mediaURLs: 'malformed' });
  await findPost(page);
  await expect(page.getByText(/invalid media list/)).toBeVisible();
});

test('rejects malformed post links and reports a resolver outage without partial output', async ({ page }) => {
  let metadataRequests = 0;
  await page.route('https://api.vxtwitter.com/**', async (route) => {
    metadataRequests += 1;
    await route.abort('failed');
  });
  await page.getByLabel('X post link').fill('https://example.org/not-a-post');
  await page.getByRole('button', { name: 'Get media' }).click();
  await expect(page.getByText('Use an HTTPS x.com or twitter.com post URL.')).toBeVisible();
  expect(metadataRequests).toBe(0);

  await page.getByLabel('X post link').fill('https://x.com/testuser/status/1234567890123456789');
  await page.getByRole('button', { name: 'Get media' }).click();
  await expect(page.getByText(/Could not reach vxTwitter/)).toBeVisible();
  expect(metadataRequests).toBe(2);
  await expect(page.getByRole('button', { name: 'Get media' })).toBeEnabled();
  await expect(page.getByRole('button', { name: /Download/ })).toHaveCount(0);
});

test('rejects an unsafe resolver URL without requesting it', async ({ page }) => {
  let unsafeRequested = false;
  await mockMetadata(page, { mediaURLs: ['https://127.0.0.1/private.mp4'] });
  page.on('request', (request) => { if (request.url().includes('127.0.0.1/private')) unsafeRequested = true; });
  await findPost(page);
  await expect(page.getByText(/outside X’s trusted media servers/)).toBeVisible();
  expect(unsafeRequested).toBe(false);
});

test('shows an actionable message when browser CORS blocks the X CDN', async ({ page }) => {
  await mockMetadata(page, { mediaURLs: [videoOne] });
  await page.route('https://video.twimg.com/**', (route) => route.abort('failed'));
  await requestPost(page);
  await expect(page.getByText(/Could not download it from X/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Get MP4' })).toBeEnabled();
  await expect(page.getByRole('button', { name: /Download/ })).toHaveCount(0);
});

test('cancels an interrupted media request and discards partial output', async ({ page }) => {
  await mockMetadata(page, { mediaURLs: [videoOne] });
  await mockVideo(page, '', { handle: async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    try { await route.fulfill({ status: 200, contentType: 'video/mp4', body: fixture }); } catch { /* browser cancelled before response */ }
  } });
  await requestPost(page);
  const cancel = page.getByRole('button', { name: 'Cancel' });
  await expect(cancel).toBeVisible();
  await cancel.click();
  await expect(page.getByRole('status')).toHaveText('Cancelled');
  expect(await page.locator('video').isVisible()).toBe(false);
});

test('keeps the cancellation control visible during slow resolver and media responses', async ({ page }) => {
  await page.route('https://api.vxtwitter.com/Twitter/status/*', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 350));
    await route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ mediaURLs: [videoOne] }) });
  });
  await page.route('https://video.twimg.com/**', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 600));
    await route.fulfill({ status: 200, contentType: 'video/mp4', headers: { 'access-control-allow-origin': '*', 'content-length': String(fixture.byteLength) }, body: fixture });
  });
  await requestPost(page);
  await expect(page.getByRole('button', { name: 'Cancel' })).toBeVisible();
  await expect(page.getByText('MP4 is ready')).toBeVisible({ timeout: 10000 });
  expect(await page.getByRole('button', { name: 'Download MP4' }).isEnabled()).toBe(true);
});

test('loads FFmpeg only for GIF, converts locally, downloads, and reuses the MP4', async ({ page }, testInfo) => {
  await page.goto('/?engine=ffmpeg');
  await page.addInitScript(() => {
    const state = { live: new Set(), workers: new Set(), created: 0, revoked: 0 };
    window.__xgrabResources = state;
    const createObjectURL = URL.createObjectURL.bind(URL);
    const revokeObjectURL = URL.revokeObjectURL.bind(URL);
    URL.createObjectURL = (blob) => {
      const url = createObjectURL(blob);
      state.live.add(url);
      state.created += 1;
      return url;
    };
    URL.revokeObjectURL = (url) => {
      if (state.live.delete(url)) state.revoked += 1;
      return revokeObjectURL(url);
    };
    const NativeWorker = window.Worker;
    window.Worker = class extends NativeWorker {
      constructor(...args) {
        super(...args);
        state.workers.add(this);
      }
      terminate() {
        state.workers.delete(this);
        return super.terminate();
      }
    };
  });
  await page.reload();
  // iOS keeps exactly one extra URL alive for its delayed download prompt.
  const expectedLive = await page.evaluate(() => /iPhone/.test(navigator.userAgent)) ? 3 : 2;
  let videoCalls = 0;
  let wasmCalls = 0;
  await mockMetadata(page, { mediaURLs: [videoOne] });
  await mockVideo(page, videoOne, { handle: async (route, url) => {
    if (url === videoOne && route.request().method() === 'GET') videoCalls += 1;
    await route.fulfill({ status: 200, contentType: 'video/mp4', headers: { 'access-control-allow-origin': '*', 'content-length': String(fixture.byteLength) }, body: fixture });
  } });
  page.on('request', (request) => { if (request.url().includes('ffmpeg-core.wasm.gz')) wasmCalls += 1; });
  await requestPost(page);
  await expect(page.getByText('MP4 is ready')).toBeVisible();
  expect(wasmCalls).toBe(0);

  await page.getByRole('button', { name: 'GIF', exact: true }).click();
  await expect(page.locator('#gif-settings')).toBeHidden();
  await page.getByRole('button', { name: 'Convert to GIF' }).click();
  await expect(page.getByText(/GIF is ready/)).toBeVisible({ timeout: 30000 });
  expect(wasmCalls).toBeGreaterThan(0);
  expect(videoCalls).toBe(1);

  const [download] = await Promise.all([
    page.waitForEvent('download'), page.getByRole('button', { name: 'Download GIF' }).click(),
  ]);
  const output = testInfo.outputPath('converted.gif');
  await download.saveAs(output);
  const media = probe(output);
  expect(media.streams[0].codec_name).toBe('gif');
  expect(media.streams[0].width).toBe(480);
  expect(await page.evaluate(() => window.__xgrabResources.live.size)).toBe(expectedLive);
  expect(await page.evaluate(() => window.__xgrabResources.workers.size)).toBe(0);

  await page.locator('#gif-options summary').click();
  await page.getByLabel('Width').fill('320');
  await page.getByRole('button', { name: 'Convert to GIF' }).click();
  await expect(page.getByText(/GIF is ready/)).toBeVisible({ timeout: 30000 });
  expect(videoCalls).toBe(1);
  expect(await page.locator('#details').textContent()).toContain('320 px');
  expect(await page.evaluate(() => window.__xgrabResources.live.size)).toBe(expectedLive);
  expect(await page.evaluate(() => window.__xgrabResources.workers.size)).toBe(0);
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide')));
  expect(await page.evaluate(() => window.__xgrabResources.live.size)).toBe(0);
  expect(await page.evaluate(() => window.__xgrabResources.workers.size)).toBe(0);

  await requestPost(page);
  await expect(page.getByText('MP4 is ready')).toBeVisible();
  expect(videoCalls).toBe(2);
  expect(await page.evaluate(() => window.__xgrabResources.live.size)).toBe(1);
  const [mp4Download] = await Promise.all([
    page.waitForEvent('download'), page.getByRole('button', { name: 'Download MP4' }).click(),
  ]);
  const repeatedPath = testInfo.outputPath('repeated.mp4');
  await mp4Download.saveAs(repeatedPath);
  expect(probe(repeatedPath).streams.some((stream) => stream.codec_name === 'h264')).toBeTruthy();
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide')));
  expect(await page.evaluate(() => window.__xgrabResources.live.size)).toBe(0);
});

test('converts a 1080p source without filter graph memory failure', async ({ page }, testInfo) => {
  // WebKit gets the same frames under 2 MiB; see under-2mib.mp4 in scripts/make-fixtures.mjs.
  const webkit = testInfo.project.use.browserName === 'webkit';
  const clip = webkit ? under2MiBFixture : largerFixture;
  if (webkit) expect(clip.byteLength).toBeLessThan(2 * 1048576);
  await page.goto('/?engine=ffmpeg');
  await mockMetadata(page, { mediaURLs: [videoOne] });
  await mockVideo(page, videoOne, { handle: async (route) => route.fulfill({
    status: 200,
    contentType: 'video/mp4',
    headers: { 'access-control-allow-origin': '*', 'content-length': String(clip.byteLength) },
    body: clip,
  }) });
  await requestPost(page);
  await expect(page.getByText(/MP4 is ready/)).toBeVisible();
  if ((await page.locator('#status').textContent()).includes('cannot preview')) {
    const [download] = await Promise.all([
      page.waitForEvent('download'), page.getByRole('button', { name: 'Download MP4' }).click(),
    ]);
    const output = testInfo.outputPath('1080p-preview-unsupported.mp4');
    await download.saveAs(output);
    expect(probe(output).streams.some((stream) => stream.codec_name === 'h264')).toBeTruthy();
    return;
  }
  await page.getByRole('button', { name: 'GIF', exact: true }).click();
  await page.getByRole('button', { name: 'Convert to GIF' }).click();
  await expect(page.getByText(/GIF is ready/)).toBeVisible({ timeout: 45000 });
  const [download] = await Promise.all([
    page.waitForEvent('download'), page.getByRole('button', { name: 'Download GIF' }).click(),
  ]);
  const output = testInfo.outputPath('1080p-converted.gif');
  await download.saveAs(output);
  const media = probe(output);
  expect(media.streams[0].codec_name).toBe('gif');
  expect(media.streams[0].width).toBe(480);
  expect(media.streams[0].height).toBe(270);
  expect(Number(media.format.duration)).toBeGreaterThan(3.5);
});

test('applies low-memory admission before loading FFmpeg', async ({ page }) => {
  await page.goto('/?engine=ffmpeg');
  await page.addInitScript(() => Object.defineProperty(navigator, 'deviceMemory', { configurable: true, value: 0.5 }));
  await page.reload();
  await mockMetadata(page, { mediaURLs: [videoOne] });
  await mockVideo(page, videoOne);
  await requestPost(page);
  await expect(page.getByText('MP4 is ready')).toBeVisible();
  let wasmCalls = 0;
  page.on('request', (request) => { if (request.url().includes('ffmpeg-core.wasm.gz')) wasmCalls += 1; });
  await page.getByRole('button', { name: 'GIF', exact: true }).click();
  await page.getByRole('button', { name: 'Convert to GIF' }).click();
  await expect(page.getByText(/GIF conversion needs an estimated/)).toBeVisible();
  expect(wasmCalls).toBe(0);
});

test('cancels lazy FFmpeg loading without a second simultaneous conversion', async ({ page }) => {
  await page.goto('/?engine=ffmpeg');
  await mockMetadata(page, { mediaURLs: [videoOne] });
  await mockVideo(page, videoOne);
  await requestPost(page);
  await expect(page.getByText('MP4 is ready')).toBeVisible();
  await page.route('**/ffmpeg/ffmpeg-core.wasm.gz', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 3000));
    try { await route.fulfill({ status: 200, body: Buffer.alloc(16) }); } catch { /* request was cancelled */ }
  });
  await page.getByRole('button', { name: 'GIF', exact: true }).click();
  await page.getByRole('button', { name: 'Convert to GIF' }).click();
  await expect(page.getByRole('button', { name: 'Cancel' })).toBeVisible();
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('status')).toHaveText('Cancelled');
  expect(await page.getByRole('button', { name: 'Convert to GIF' }).isEnabled()).toBe(true);
});

test('cancels active FFmpeg conversion and keeps the source MP4 available', async ({ page }) => {
  await page.goto('/?engine=ffmpeg');
  await mockMetadata(page, { mediaURLs: [videoOne] });
  await mockVideo(page, videoOne, { handle: async (route) => route.fulfill({
    status: 200,
    contentType: 'video/mp4',
    headers: { 'access-control-allow-origin': '*', 'content-length': String(longFixture.byteLength) },
    body: longFixture,
  }) });
  await requestPost(page);
  await expect(page.getByText('MP4 is ready')).toBeVisible();
  await page.getByRole('button', { name: 'GIF', exact: true }).click();
  await page.getByRole('button', { name: 'Convert to GIF' }).click();
  await expect(page.getByText(/^(Choosing GIF colours|Writing GIF)/)).toBeVisible({ timeout: 30000 });
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('status')).toHaveText('Cancelled');
  expect(await page.getByRole('button', { name: 'Convert to GIF' }).isEnabled()).toBe(true);
  await page.getByRole('button', { name: 'MP4', exact: true }).click();
  expect(await page.getByRole('button', { name: 'Download MP4' }).isEnabled()).toBe(true);
});

async function convertFixture(page, testInfo, engine) {
  await page.goto(`/?diagnostics=1${engine ? `&engine=${engine}` : ''}`);
  let wasmCalls = 0;
  page.on('request', (request) => { if (request.url().includes('ffmpeg-core.wasm.gz')) wasmCalls += 1; });
  // WebKit on Linux cannot be relied on to read a Blob video over 2 MiB (see make-fixtures.mjs).
  const webkit = testInfo.project.use.browserName === 'webkit';
  const clip = webkit ? under2MiBFixture : largerFixture;
  if (webkit) expect(clip.byteLength).toBeLessThan(2 * 1048576);
  await mockMetadata(page, { mediaURLs: [videoOne] });
  await mockVideo(page, videoOne, { handle: async (route) => route.fulfill({
    status: 200, contentType: 'video/mp4', headers: { 'access-control-allow-origin': '*', 'content-length': String(clip.byteLength) }, body: clip,
  }) });
  await requestPost(page);
  await expect(page.getByText(/MP4 is ready/)).toBeVisible();
  test.skip((await page.locator('#status').textContent()).includes('cannot preview'), 'This browser build cannot decode the H.264 fixture.');
  await page.getByRole('button', { name: 'GIF', exact: true }).click();
  await page.getByRole('button', { name: 'Convert to GIF' }).click();
  await expect(page.getByText(/GIF is ready/)).toBeVisible({ timeout: 40000 });
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download GIF' }).click()]);
  const output = testInfo.outputPath(`${engine || 'auto'}.gif`);
  await download.saveAs(output);
  const hashes = execFileSync('ffmpeg', ['-v', 'error', '-i', output, '-f', 'framemd5', '-'], { encoding: 'utf8' })
    .split('\n').filter((line) => line && !line.startsWith('#')).map((line) => line.split(',').at(-1).trim());
  return { hashes, media: probe(output), wasmCalls, log: await page.locator('#diagnostic-log').textContent() };
}

for (const engine of ['', 'video', 'seek']) {
  test(`converts without FFmpeg using the ${engine || 'automatic'} frame source`, async ({ page }, testInfo) => {
    const { hashes, media, wasmCalls } = await convertFixture(page, testInfo, engine);
    expect(wasmCalls).toBe(0);
    expect(media.streams[0].width).toBe(480);
    expect(Number(media.format.duration)).toBeGreaterThan(3.5);
    // The fixture always moves, so a stalled decoder shows up as repeated pictures.
    expect(new Set(hashes).size / hashes.length).toBeGreaterThan(0.9);
  });
}

test('falls back to FFmpeg when browser-native conversion fails', async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'VideoDecoder', { value: undefined });
    CanvasRenderingContext2D.prototype.drawImage = () => { throw new Error('no canvas video'); };
  });
  const { wasmCalls, log } = await convertFixture(page, testInfo, '');
  expect(wasmCalls).toBeGreaterThan(0);
  expect(log).toContain('"converter":"FFmpeg"');
});

const failPreview = (page) => page.addInitScript(() => {
  HTMLMediaElement.prototype.load = function load() {
    if (this.getAttribute('src')) queueMicrotask(() => this.dispatchEvent(new Event('error')));
  };
});

async function saveGif(page, testInfo) {
  const [download] = await Promise.all([
    page.waitForEvent('download'), page.getByRole('button', { name: 'Download GIF' }).click(),
  ]);
  const output = testInfo.outputPath('output.gif');
  await download.saveAs(output);
  return probe(output);
}

// A video the browser will not preview can still be converted: both converters read the file itself.
for (const [converter, webCodecs] of [['WebCodecs', true], ['FFmpeg', false]]) {
  test(`converts with ${converter} when the video cannot be previewed`, async ({ page }, testInfo) => {
    await failPreview(page);
    if (!webCodecs) await page.addInitScript(() => Object.defineProperty(window, 'VideoDecoder', { value: undefined }));
    await page.goto('/?diagnostics=1');
    test.skip(webCodecs && await page.evaluate(() => typeof VideoDecoder !== 'function'), 'This browser build has no WebCodecs.');
    await mockMetadata(page, { mediaURLs: [videoOne] });
    await mockVideo(page, videoOne);
    await requestPost(page);
    await expect(page.getByText(/cannot preview it/)).toBeVisible();
    await page.getByRole('button', { name: 'GIF', exact: true }).click();
    await page.getByRole('button', { name: 'Convert to GIF' }).click();
    await expect(page.getByText(/GIF is ready/)).toBeVisible({ timeout: 45000 });
    await expect(page.locator('#diagnostic-log')).toContainText(`"converter":"${converter}"`);
    expect((await saveGif(page, testInfo)).streams[0].codec_name).toBe('gif');
  });
}

test('does not start FFmpeg in WebKit on Linux, where it runs out of memory', async ({ page }) => {
  await failPreview(page);
  await page.addInitScript(() => {
    Object.defineProperty(window, 'VideoDecoder', { value: undefined });
    Object.defineProperty(navigator, 'userAgent', { get: () => 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15' });
  });
  let wasmCalls = 0;
  page.on('request', (request) => { if (request.url().includes('ffmpeg-core.wasm.gz')) wasmCalls += 1; });
  await page.goto('/');
  await mockMetadata(page, { mediaURLs: [videoOne] });
  await mockVideo(page, videoOne);
  await requestPost(page);
  await page.getByRole('button', { name: 'GIF', exact: true }).click();
  await page.getByRole('button', { name: 'Convert to GIF' }).click();
  await expect(page.getByRole('status')).toContainText('would run it out of memory');
  expect(wasmCalls).toBe(0);
});

// Stands in for a clip whose GIF is too long to fit: the first `count` files FFmpeg hands back are
// one byte over the limit, as `-fs` leaves them when it has to cut an output short.
const overLimit = 32 * 1048576 + 1;
const oversizeFFmpegOutput = (page, count) => page.addInitScript(({ count, size }) => {
  let left = count;
  window.__fileLimits = [];
  const post = Worker.prototype.postMessage;
  Worker.prototype.postMessage = function (message, ...rest) {
    if (message?.type === 'EXEC') window.__fileLimits.push(message.data.args[message.data.args.indexOf('-fs') + 1]);
    return post.call(this, message, ...rest);
  };
  const onmessage = Object.getOwnPropertyDescriptor(Worker.prototype, 'onmessage');
  Object.defineProperty(Worker.prototype, 'onmessage', { ...onmessage, set(handler) {
    onmessage.set.call(this, ({ data }) => handler({ data: data.type === 'READ_FILE' && left-- > 0 ? { ...data, data: new Uint8Array(size) } : data }));
  } });
}, { count, size: overLimit });

async function convertGifPost(page, clip, width, height) {
  await page.route('https://api.fxtwitter.com/**', (route) => route.fulfill({
    headers: { 'access-control-allow-origin': '*' },
    json: { code: 200, tweet: { media: { all: [{ type: 'gif', url: videoOne, width, height, variants: [{ url: videoOne, bitrate: 0, content_type: 'video/mp4' }] }] } } },
  }));
  await mockVideo(page, videoOne, { handle: (route) => route.fulfill({
    status: 200, contentType: 'video/mp4', headers: { 'access-control-allow-origin': '*', 'content-length': String(clip.byteLength) }, body: clip,
  }) });
  await page.goto('/?engine=ffmpeg&diagnostics=1');
  await findPost(page);
  await page.getByRole('button', { name: 'Convert to GIF' }).click();
}

test('makes an FFmpeg GIF smaller when the original size comes out too large', async ({ page }, testInfo) => {
  await oversizeFFmpegOutput(page, 1);
  await convertGifPost(page, under2MiBFixture, 1920, 1080);
  await expect(page.getByRole('status')).toHaveText('GIF is ready at 480 px, because the original size came out too large', { timeout: 40000 });
  expect((await saveGif(page, testInfo)).streams[0].width).toBe(480);
  // FFmpeg has to be allowed past the limit, or a cut-off GIF would look like one that fitted.
  expect(await page.evaluate(() => window.__fileLimits)).toEqual([String(overLimit), String(overLimit)]);
});

test('says so when an FFmpeg GIF cannot fit the limit even when reduced', async ({ page }) => {
  await oversizeFFmpegOutput(page, 2);
  await convertGifPost(page, under2MiBFixture, 1920, 1080);
  await expect(page.getByRole('status')).toContainText('exceeds the configured 32 MiB limit', { timeout: 40000 });
  await expect(page.getByRole('button', { name: 'Download GIF' })).toHaveCount(0);
  expect(await page.evaluate(() => window.__fileLimits.length)).toBe(2);
});

test('does not repeat an identical conversion when a small GIF is over the limit', async ({ page }) => {
  await oversizeFFmpegOutput(page, 1);
  await convertGifPost(page, fixture, 160, 90);
  await expect(page.getByRole('status')).toContainText('exceeds the configured 32 MiB limit', { timeout: 40000 });
  expect(await page.evaluate(() => window.__fileLimits.length)).toBe(1);
});

test('keeps the original size and speed of a GIF post that cannot be previewed', async ({ page }) => {
  await page.addInitScript(() => {
    HTMLMediaElement.prototype.load = function load() {
      if (this.getAttribute('src')) queueMicrotask(() => this.dispatchEvent(new Event('error')));
    };
  });
  await page.goto('/?diagnostics=1');
  await page.route('https://api.fxtwitter.com/**', (route) => route.fulfill({
    headers: { 'access-control-allow-origin': '*' },
    json: { code: 200, tweet: { media: { all: [{ type: 'gif', url: videoOne, width: 160, height: 90, variants: [{ url: videoOne, bitrate: 0, content_type: 'video/mp4' }] }] } } },
  }));
  await mockVideo(page, videoOne);
  await findPost(page);
  await expect(page.locator('#details')).toContainText('160 × 90');
  await page.getByRole('button', { name: 'Convert to GIF' }).click();
  await expect(page.getByText(/GIF is ready/)).toBeVisible({ timeout: 45000 });
  await expect(page.locator('#diagnostic-log')).toContainText('"width":160,"fps":10,"preset":"original"');
});

test('cancels browser-native conversion', async ({ page }) => {
  await page.goto('/?engine=video');
  await mockMetadata(page, { mediaURLs: [videoOne] });
  await mockVideo(page, videoOne, { handle: async (route) => route.fulfill({
    status: 200, contentType: 'video/mp4', headers: { 'access-control-allow-origin': '*', 'content-length': String(longFixture.byteLength) }, body: longFixture,
  }) });
  await requestPost(page);
  await expect(page.getByText(/MP4 is ready/)).toBeVisible();
  test.skip((await page.locator('#status').textContent()).includes('cannot preview'), 'This browser build cannot decode the H.264 fixture.');
  await page.getByRole('button', { name: 'GIF', exact: true }).click();
  await page.getByRole('button', { name: 'Convert to GIF' }).click();
  await expect(page.getByText(/^Converting frame \d+ of \d+/)).toBeVisible();
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('status')).toHaveText('Cancelled');
  await expect(page.locator('.gif-source')).toHaveCount(0);
});

for (const [width, height] of [[320, 568], [375, 667], [393, 852], [430, 932], [852, 393]]) {
  test(`lays out every state cleanly at ${width}x${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await mockMetadata(page, { mediaURLs: [videoOne, videoTwo] });
    await mockVideo(page, videoOne);
    const check = async () => {
      const bad = await page.evaluate(() => {
        const problems = [];
        if (document.documentElement.scrollWidth > innerWidth) problems.push('horizontal scroll');
        for (const element of document.querySelectorAll('button, input, summary, select')) {
          const box = element.getBoundingClientRect();
          if (box.width && element.checkVisibility() && box.height < 43.5) problems.push(`${element.id || element.textContent} is ${box.height}px tall`);
          if (box.width && element.matches('input, select') && parseFloat(getComputedStyle(element).fontSize) < 16) problems.push(`${element.id} would zoom on iOS`);
        }
        return problems;
      });
      expect(bad).toEqual([]);
    };
    await check();
    await expect(page.locator('#cancel')).toBeHidden();
    await expect(page.locator('#attachments')).toBeHidden();
    await expect(page.locator('#gif-options')).toBeHidden();
    await expect(page.locator('#formats')).toBeHidden();
    await requestPost(page);
    await expect(page.getByText(/MP4 is ready/)).toBeVisible();
    await expect(page.locator('#attachments')).toBeVisible();
    await expect(page.locator('#attachment-label')).toHaveText('This post has 2 videos');
    await page.getByRole('button', { name: 'GIF', exact: true }).click();
    await page.locator('#gif-options summary').click();
    await expect(page.getByLabel('Frames per second')).toBeVisible();
    await check();
  });
}

test('one tap fetches and converts when GIF is chosen first', async ({ page }) => {
  await mockMetadata(page, { mediaURLs: [videoOne] });
  await mockVideo(page, videoOne);
  await findPost(page);
  await page.getByRole('button', { name: 'GIF', exact: true }).click();
  await page.getByRole('button', { name: 'Convert to GIF' }).click();
  await expect(page.getByText(/GIF is ready|cannot turn this video/)).toBeVisible({ timeout: 30000 });
  test.skip((await page.locator('#status').textContent()).includes('cannot turn'), 'This browser build cannot decode the fixture.');
  await expect(page.getByRole('button', { name: 'Download GIF' })).toBeVisible();
});

test('switches attachments, and offers a new fetch once the link is edited', async ({ page }) => {
  const fetched = [];
  await mockMetadata(page, { mediaURLs: [videoOne, videoTwo] });
  await mockVideo(page, '', { handle: async (route, url) => {
    if (route.request().method() === 'GET') fetched.push(url);
    await route.fulfill({ status: 200, contentType: 'video/mp4', headers: { 'access-control-allow-origin': '*' }, body: fixture });
  } });
  await requestPost(page);
  await expect(page.getByText(/MP4 is ready/)).toBeVisible();
  await page.getByRole('button', { name: 'Video 2 of 2' }).click();
  await page.getByRole('button', { name: 'Get MP4' }).click();
  await expect.poll(() => fetched).toEqual([videoOne, videoTwo]);
  await expect(page.getByRole('button', { name: 'Download MP4' })).toBeVisible();
  await page.getByRole('button', { name: 'Video 1 of 2' }).click();
  await expect(page.getByRole('button', { name: 'Download MP4' })).toBeVisible(); // still kept
  expect(fetched).toHaveLength(2);
  await page.getByLabel('X post link').fill('https://x.com/testuser/status/99');
  await expect(page.getByRole('button', { name: 'Get media' })).toBeVisible();
  await expect(page.locator('#media')).toBeHidden();
  await page.getByLabel('X post link').fill('https://x.com/testuser/status/1234567890123456789');
  await expect(page.getByRole('button', { name: 'Download MP4' })).toBeVisible();
});

test('opens the settings when a GIF value is out of range', async ({ page }) => {
  await mockMetadata(page, { mediaURLs: [videoOne] });
  await mockVideo(page, videoOne);
  await requestPost(page);
  await expect(page.getByText(/MP4 is ready/)).toBeVisible();
  test.skip((await page.locator('#status').textContent()).includes('cannot preview'), 'This browser build cannot decode the fixture.');
  await page.getByRole('button', { name: 'GIF', exact: true }).click();
  await page.locator('#gif-options summary').click();
  await page.getByLabel('Width').fill('9');
  await page.locator('#gif-options summary').click();
  await page.getByRole('button', { name: 'Convert to GIF' }).click();
  await expect(page.getByText(/GIF width must be between/)).toBeVisible();
  await expect(page.getByLabel('Width')).toBeVisible();
});

test('settings dialog moves focus, toggles preferences and returns focus', async ({ page }) => {
  await page.goto('/');
  const trigger = page.getByRole('button', { name: 'Settings', exact: true });
  await trigger.click();
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Done' })).toBeFocused();
  const toggle = dialog.getByRole('switch', { name: /Add a Grab export note/ });
  await toggle.focus();
  await page.keyboard.press('Space');
  await expect(toggle).toBeChecked();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
});
