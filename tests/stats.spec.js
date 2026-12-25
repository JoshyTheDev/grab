// Worldwide statistics, end to end: the built page under its production hostname, the real
// Worker, and the real schema in SQLite. network-guard.js fails the run if anything gets out.
// Needs a build made with VITE_GRAB_WORLDWIDE=true, as `npm test` does.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { test, expect } from '@playwright/test';
import worker from '../stats/worker.js';

const ORIGIN = 'https://grab.astronode.net';
const LOCAL = 'http://127.0.0.1:4173';
const fixture = readFileSync(new URL('./fixtures/tiny.mp4', import.meta.url));
const jpg = execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=red:s=64x48', '-frames:v', '1', '-f', 'image2pipe', '-c:v', 'mjpeg', '-']);
const cors = { 'access-control-allow-origin': '*' };
const video = { type: 'video', url: 'https://video.twimg.com/a.mp4', duration: 1, width: 64, height: 48, variants: [{ url: 'https://video.twimg.com/a.mp4', bitrate: 1, content_type: 'video/mp4' }] };
const photo = (name) => ({ type: 'photo', url: `https://pbs.twimg.com/media/${name}.jpg`, width: 64, height: 48 });
const DESKTOP = 'Mozilla/5.0 (X11; Linux x86_64)';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';

// Requests a test deliberately leaves unanswered. They are aborted before the page closes,
// because WebKit would otherwise send them to the real host.
const held = [];
const hold = (route) => { held.push(route); };
// A test can also end while a reply is still being prepared, so those are waited for,
// but not for ever.
const answering = new Set();
const REPLY_LIMIT = 5000;
async function finished(replies, limit) {
  let timer;
  const late = new Promise((_, fail) => { timer = setTimeout(() => fail(new Error(`A reply was still being prepared after ${limit} ms`)), limit); });
  try { await Promise.race([Promise.allSettled(replies), late]); } finally { clearTimeout(timer); }
}
test.afterEach(async ({ context }) => {
  // WebKit releases a request still being intercepted when its page closes, such as a totals
  // read begun as the test ended. Offline, it goes nowhere.
  await context.setOffline(true);
  await Promise.all(held.splice(0).map((route) => route.abort().catch(() => {})));
  const replies = [...answering];
  answering.clear(); // so that one stuck reply does not fail the tests after this one
  await finished(replies, REPLY_LIMIT);
});

test('teardown stops waiting for a reply that never finishes', async () => {
  await expect(finished([new Promise(() => {})], 100)).rejects.toThrow('still being prepared after 100 ms');
});

function database() {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../stats/schema.sql', import.meta.url), 'utf8'));
  return {
    totals: () => ({ ...db.prepare('SELECT mp4, gif, image, bytes FROM totals').get() }),
    DB: { prepare: (sql) => ({
      first: async () => db.prepare(sql).get() ?? null,
      bind: (...args) => ({ run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...args).changes) } }) }),
    }) },
    READS: { limit: async () => ({ success: true }) },
    WRITES: { limit: async () => ({ success: true }) },
  };
}

// `api` replaces the Worker to imitate an outage, `share` imitates an iPhone share sheet, and
// `holdVideo` keeps a download running so that it can be cancelled.
async function open(page, { media = [video], userAgent = DESKTOP, share, api, reveal = true, holdVideo } = {}) {
  const store = database();
  const calls = [];
  await page.addInitScript(({ userAgent, share }) => {
    const define = (name, value) => Object.defineProperty(navigator, name, { configurable: true, value });
    define('userAgent', userAgent);
    define('canShare', share ? () => true : undefined);
    define('share', share ? async () => { if (share !== 'ok') throw new DOMException('x', share); } : undefined);
  }, { userAgent, share });
  // The suite's Retro setting is stored for the local origin only, so repeat it here.
  if (process.env.GRAB_DESIGN === 'retro') await page.addInitScript(() => localStorage.setItem('grab-design', 'retro'));
  const answer = async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === ORIGIN && url.pathname === '/api/stats') {
      const method = request.method();
      calls.push({ method, body: request.postData() });
      if (api) return api(route);
      const response = await worker.fetch(new Request(url, {
        method, body: request.postData() ?? undefined,
        headers: { ...await request.allHeaders().then((all) => Object.fromEntries(Object.entries(all).filter(([name]) => !name.startsWith(':')))), 'CF-Connecting-IP': '192.0.2.1' },
      }), store);
      calls.at(-1).status = response.status;
      return route.fulfill({ status: response.status, headers: Object.fromEntries(response.headers), body: Buffer.from(await response.arrayBuffer()) });
    }
    if (url.origin === ORIGIN) return route.fulfill({ response: await route.fetch({ url: LOCAL + url.pathname + url.search }) });
    if (url.hostname === 'api.fxtwitter.com') return route.fulfill({ json: { code: 200, tweet: { media: { all: media } } }, headers: cors });
    if (url.hostname === 'video.twimg.com' && holdVideo && request.method() === 'GET') return hold(route);
    if (url.hostname === 'video.twimg.com') return route.fulfill({ contentType: 'video/mp4', headers: cors, body: fixture });
    if (url.hostname === 'pbs.twimg.com') return route.fulfill({ contentType: 'image/jpeg', headers: cors, body: jpg });
    return route.abort();
  };
  await page.route(/^https:/, (route) => {
    const reply = answer(route).finally(() => answering.delete(reply));
    answering.add(reply);
    return reply;
  });
  await page.goto(`${ORIGIN}/`);
  await expect(page.locator('#world-activity'), 'build with VITE_GRAB_WORLDWIDE=true').not.toHaveClass(/unconfigured/);
  // Totals are only fetched once they are on screen.
  if (reveal) await page.locator('#world-activity').scrollIntoViewIfNeeded();
  const posts = () => calls.filter((call) => call.method === 'POST');
  const gets = () => calls.filter((call) => call.method === 'GET');
  return { store, calls, posts, gets };
}

const button = (page, name) => page.getByRole('button', { name, exact: true });
const mine = (page, key = 'files') => page.locator(`#activity [data-stat="${key}"]`);
const everyone = (page, key = 'files') => page.locator(`#world-activity [data-stat="${key}"]`);
const consent = (page) => page.locator('#report-exports');

async function toggle(page, on) {
  await button(page, 'Settings').click();
  await page.getByRole('switch', { name: /worldwide export totals/ }).setChecked(on);
  await closeSettings(page);
}

// The dialog animates shut, and the page stays inert until it has.
async function closeSettings(page) {
  await button(page, 'Done').click();
  await expect(page.getByRole('dialog')).toBeHidden();
}

async function lookUp(page) {
  await page.getByLabel('X post link').fill('https://x.com/testuser/status/123');
  await button(page, 'Get media').click();
}

async function save(page, name) {
  const [download] = await Promise.all([page.waitForEvent('download'), button(page, name).click()]);
  return readFileSync(await download.path());
}

async function readyVideo(page) {
  await lookUp(page);
  await button(page, 'Get MP4').click();
  await expect(button(page, 'Download MP4')).toBeVisible();
}

test('reporting is on by default and the page says so', async ({ page }) => {
  const { posts, store } = await open(page);
  await expect(consent(page)).toBeChecked();
  await expect(page.locator('footer')).toContainText('unless you turn that off in Settings');
  await readyVideo(page);
  await save(page, 'Download MP4');
  await expect.poll(() => posts().map((post) => post.status)).toEqual([204]);
  expect(store.totals().mp4).toBe(1);
});

test('turning reporting off is remembered, and so is turning it back on', async ({ page }) => {
  const { posts } = await open(page);
  await toggle(page, false);
  await page.reload();
  await expect(consent(page)).not.toBeChecked();
  await readyVideo(page);
  await save(page, 'Download MP4');
  await expect(mine(page)).toHaveText('1');
  await page.waitForTimeout(500);
  expect(posts()).toEqual([]);
  await toggle(page, true);
  await page.reload();
  await expect(consent(page)).toBeChecked();
});

test('turning reporting off in another tab applies here at once', async ({ page }) => {
  await open(page);
  await page.evaluate(() => window.dispatchEvent(new StorageEvent('storage', { key: 'grab-report-exports', newValue: 'off' })));
  await expect(consent(page)).not.toBeChecked();
});

test('when storage is blocked reporting starts off, because "off" could not be kept', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(window, 'localStorage', { configurable: true, get() { throw new DOMException('blocked', 'SecurityError'); } }));
  const { posts } = await open(page);
  await expect(consent(page)).not.toBeChecked();
  await readyVideo(page);
  await save(page, 'Download MP4');
  await page.waitForTimeout(500);
  expect(posts()).toEqual([]);
});

test('a cancelled download is never counted', async ({ page }) => {
  const { posts } = await open(page, { holdVideo: true });
  await lookUp(page);
  await button(page, 'Get MP4').click();
  await button(page, 'Cancel').click();
  await expect(page.locator('#status')).toHaveText('Cancelled');
  await expect(mine(page)).toHaveText('0');
  expect(posts()).toEqual([]);
});

test('each repeated download sends only counts and bytes', async ({ page }) => {
  const { posts, store } = await open(page);
  await readyVideo(page);
  await save(page, 'Download MP4');
  await save(page, 'Download MP4');
  await expect.poll(() => posts().map((post) => post.status)).toEqual([204, 204]);
  for (const post of posts()) expect(JSON.parse(post.body)).toEqual({ mp4: 1, gif: 0, image: 0, bytes: fixture.length });
  expect(store.totals()).toEqual({ mp4: 2, gif: 0, image: 0, bytes: 2 * fixture.length });

});

test('a multi-image download sends one report for all its files', async ({ page }) => {
  const { posts, store } = await open(page, { media: [photo('A'), photo('B'), photo('C')] });
  await lookUp(page);
  await button(page, 'All 3 images').click();
  await button(page, 'Download 3 images').click();
  await expect.poll(() => store.totals().image).toBe(3);
  await expect(mine(page, 'image')).toHaveText('3');
  expect(posts()).toHaveLength(1);
});

test('a very large file is counted, and one above the report limit still downloads', async ({ page }) => {
  const { posts, store } = await open(page);
  await readyVideo(page);
  const pretend = (mib) => page.evaluate((size) => Object.defineProperty(File.prototype, 'size', { configurable: true, get: () => size }), mib * 1048576);
  await pretend(900);
  expect((await save(page, 'Download MP4')).equals(fixture)).toBe(true);
  await expect.poll(() => store.totals().bytes).toBe(900 * 1048576);
  await pretend(1500);
  expect((await save(page, 'Download MP4')).equals(fixture)).toBe(true);
  await expect.poll(() => posts().map((post) => post.status)).toEqual([204, 400]);
  expect(store.totals().mp4).toBe(1);
});

test('the iOS share sheet counts when completed and not when dismissed', async ({ page }) => {
  const done = await open(page, { userAgent: IPHONE, share: 'ok' });
  await readyVideo(page);
  await button(page, 'Download MP4').click();
  await expect.poll(() => done.store.totals().mp4).toBe(1);
});

test('a dismissed share sheet is never counted', async ({ page }) => {
  const { posts } = await open(page, { userAgent: IPHONE, share: 'AbortError' });
  await readyVideo(page);
  await button(page, 'Download MP4').click();
  await page.waitForTimeout(500);
  await expect(mine(page)).toHaveText('0');
  expect(posts()).toEqual([]);
});

test('an iOS download, which can still be cancelled, stays on this device', async ({ page }) => {
  const { posts } = await open(page, { userAgent: IPHONE });
  await readyVideo(page);
  await save(page, 'Download MP4');
  await expect(mine(page)).toHaveText('1');
  await page.waitForTimeout(500);
  expect(posts()).toEqual([]);
});

const outages = {
  'a server error': (route) => route.fulfill({ status: 503, body: '' }),
  'a rate limit': (route) => route.fulfill({ status: 429, body: '' }),
  'an exhausted Workers quota': (route) => route.fulfill({ status: 429, contentType: 'text/html', body: '<h1>error code: 1027</h1>' }),
  'a fail-open origin page': (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<h1>not statistics</h1>' }),
  'a network failure': (route) => route.abort(),
  'a request that never answers': hold,
};
for (const [name, api] of Object.entries(outages)) {
  test(`downloads work through ${name}`, async ({ page }) => {
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await open(page, { api });
    await readyVideo(page);
    expect((await save(page, 'Download MP4')).equals(fixture)).toBe(true);
    expect((await save(page, 'Download MP4')).equals(fixture)).toBe(true);
    await expect(mine(page)).toHaveText('2');
    await expect(page.locator('#result')).not.toHaveClass(/error/);
    await expect(everyone(page)).toHaveText('–');
    expect(errors).toEqual([]);
  });
}

const hide = (page, hidden) => page.evaluate((value) => {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => value });
  document.dispatchEvent(new Event('visibilitychange'));
}, hidden);

test('totals refresh every five minutes while on screen in a visible tab', async ({ page }) => {
  await page.clock.install();
  const { gets, store } = await open(page);
  await page.clock.runFor(1000);
  await expect(everyone(page)).toHaveText('0');
  await store.DB.prepare('UPDATE totals SET mp4 = mp4 + ?').bind(5).run();
  await page.clock.runFor(240_000);
  expect(gets()).toHaveLength(1);
  await page.clock.runFor(61_000);
  await expect(everyone(page)).toHaveText('5');
  await hide(page, true);
  const before = gets().length;
  await page.clock.runFor(3_600_000);
  expect(gets()).toHaveLength(before);
  await hide(page, false);
  await page.clock.runFor(1000);
  await expect.poll(() => gets().length).toBe(before + 1);
});

test('nothing is fetched while the totals are off screen', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 100 });
  const { gets } = await open(page, { reveal: false });
  await page.waitForTimeout(500);
  expect(gets()).toEqual([]);
  await page.locator('#world-activity').scrollIntoViewIfNeeded();
  await expect.poll(() => gets().length).toBe(1);
});

test('failed refreshes back off', async ({ page }) => {
  await page.clock.install();
  // Counted in the page: the fake clock can abort a request before it reaches the interceptor.
  await page.addInitScript(() => {
    window.__attempts = 0;
    const real = window.fetch;
    window.fetch = (url, options) => { if (url === '/api/stats') window.__attempts += 1; return real(url, options); };
  });
  await open(page, { api: (route) => route.fulfill({ status: 503, body: '' }) });
  await page.clock.runFor(1000);
  await expect(page.locator('#world-totals')).toHaveText('Worldwide totals could not be loaded');
  // Retries come 10, 20 and 40 minutes apart, then hourly, not every five.
  for (const [minutes, count] of [[9, 1], [2, 2], [18, 2], [3, 3], [36, 3], [5, 4], [55, 4], [7, 5]]) {
    await page.clock.runFor(minutes * 60_000);
    expect(await page.evaluate(() => window.__attempts), `after ${minutes} more minutes`).toBe(count);
  }
});

test('large totals fit the layout', async ({ page }, testInfo) => {
  await open(page, { api: (route) => route.fulfill({ json: { mp4: 8_400_123, gif: 1_250_456, image: 3_900_789, bytes: 812_300_000_000_000 } }) });
  await expect(everyone(page)).toHaveText('13,551,368');
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(1200);
  await page.screenshot({ path: testInfo.outputPath('large-totals.png'), fullPage: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  const spill = await page.locator('#world-activity').evaluate((section) => [...section.querySelectorAll('dd')].filter((dd) => dd.scrollWidth > dd.clientWidth + 1).map((dd) => dd.textContent));
  expect(spill).toEqual([]);
  // A heading and a long number can collide without either one overflowing.
  for (const width of [320, 393, 430, 600, 700, 768, 900, 1024, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    const collisions = await page.evaluate(() => [...document.querySelectorAll('.activity')].flatMap((section) => {
      const text = (element) => { const range = document.createRange(); range.selectNodeContents(element); return range.getBoundingClientRect(); };
      const items = [...section.querySelectorAll('h2, dt, dd')].map((element) => [element.textContent, text(element), element])
        .filter(([, box, element]) => box.width > 1 && element.checkVisibility() && getComputedStyle(element).clipPath === 'none');
      return items.flatMap(([a, x], index) => items.slice(index + 1)
        .filter(([, y]) => x.left < y.right - 1 && y.left < x.right - 1 && x.top < y.bottom - 4 && y.top < x.bottom - 4)
        .map(([b]) => `${a} / ${b}`));
    }));
    expect(collisions, `at ${width}px`).toEqual([]);
  }
  await expect(page.locator('input[name="design"][value="retro"]')).toBeChecked({ checked: process.env.GRAB_DESIGN === 'retro' });
});

// The site sends Referrer-Policy: no-referrer, and the Worker insists on a matching Origin.
// Over a real socket, because intercepted requests do not prove what a browser sends.
test('a same-origin report carries its Origin under a no-referrer policy', async ({ page }) => {
  let origin;
  const server = createServer((request, response) => {
    if (request.method === 'POST') origin = request.headers.origin;
    response.writeHead(200, { 'content-type': 'text/html', 'referrer-policy': 'no-referrer' }).end('<title>x</title>');
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    await page.goto(base);
    await page.evaluate(() => fetch('/api/stats', { method: 'POST', credentials: 'omit', redirect: 'error', keepalive: true, headers: { 'Content-Type': 'application/json' }, body: '{}' }));
    expect(origin).toBe(base);
  } finally { server.closeAllConnections(); server.close(); }
});
