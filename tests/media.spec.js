import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';

const small = readFileSync(new URL('./fixtures/tiny.mp4', import.meta.url));
const large = readFileSync(new URL('./fixtures/larger.mp4', import.meta.url));
const cors = { 'access-control-allow-origin': '*' };
const mb = (file) => `${(file.length / 1e6).toFixed(1)} MB`;
const vid = (size) => `https://video.twimg.com/ext/pu/vid/avc1/${size}/a.mp4`;
const variant = (size, bitrate) => ({ url: vid(size), bitrate, content_type: 'video/mp4' });
const image = (color, codec) => execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `color=${color}:s=64x48`, '-frames:v', '1', '-f', 'image2pipe', '-c:v', codec, '-']);
const jpg = image('red', 'mjpeg');
const png = image('blue', 'png');

const VIDEO = { type: 'video', url: vid('1920x1080'), duration: 4, width: 3840, height: 2160, thumbnail_url: 'https://pbs.twimg.com/amplify_video_thumb/1/img/v.jpg', variants: [variant('640x360', 800000), variant('1280x720', 2000000), variant('1920x1080', 8000000)] };
const GIF = { type: 'gif', url: 'https://video.twimg.com/tweet_video/g.mp4', width: 999, height: 999, variants: [{ url: 'https://video.twimg.com/tweet_video/g.mp4', bitrate: 0, content_type: 'video/mp4' }] };
const photo = (name) => ({ type: 'photo', url: `https://pbs.twimg.com/media/${name}`, width: 64, height: 48 });

// Answers as FxTwitter and X would. Everything else outside this machine is refused.
async function open(page, all, { share, head = true, quote } = {}) {
  const seen = [];
  await page.route(/^https:/, (route) => {
    const request = route.request();
    const url = new URL(request.url());
    seen.push(`${request.method()} ${url.hostname}${url.pathname}${url.search}`);
    if (url.hostname === 'api.fxtwitter.com') return route.fulfill({ json: { code: 200, tweet: { media: { all }, quote } }, headers: cors });
    if (url.hostname === 'video.twimg.com') {
      if (request.method() === 'HEAD' && !head) return route.abort();
      const body = url.pathname.includes('1920x1080') ? large : small;
      return route.fulfill({ contentType: 'video/mp4', headers: { ...cors, 'content-length': String(body.length) }, body: request.method() === 'HEAD' ? '' : body });
    }
    if (url.hostname === 'pbs.twimg.com') return route.fulfill(url.pathname.includes('/B.') ? { contentType: 'image/png', headers: cors, body: png } : { contentType: 'image/jpeg', headers: cors, body: jpg });
    return route.abort();
  });
  const local = [];
  page.on('request', (request) => { if (request.url().startsWith('http://127.0.0.1')) local.push(new URL(request.url()).pathname); });
  if (share !== undefined) await page.addInitScript((mode) => {
    Object.defineProperty(navigator, 'userAgent', { configurable: true, value: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1' });
    window.__shares = [];
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: ({ files }) => mode === 'many' || files.length === 1 });
    Object.defineProperty(navigator, 'share', { configurable: true, value: async ({ files }) => { window.__shares.push({ active: navigator.userActivation?.isActive ?? true, files: files.map(({ name, type, size }) => [name, type, size]) }); } });
  }, share);
  await page.goto('/');
  await page.getByLabel('X post link').fill('https://x.com/testuser/status/123');
  await page.getByRole('button', { name: 'Get media' }).click();
  const files = () => seen.filter((line) => line.startsWith('GET video.') || (line.startsWith('GET pbs.') && line.includes('name=orig')));
  return { seen, local, files };
}

const button = (page, name) => page.getByRole('button', { name, exact: true });
const asDesktop = (page) => page.addInitScript(() => Object.defineProperty(navigator, 'userAgent', { configurable: true, value: 'Mozilla/5.0 (X11; Linux x86_64)' }));
async function save(page, name) {
  const [download] = await Promise.all([page.waitForEvent('download'), button(page, name).click()]);
  return { name: download.suggestedFilename(), bytes: readFileSync(await download.path()) };
}

test('quality: real variants only, chosen before downloading, and kept for reuse', async ({ page }) => {
  const { files } = await open(page, [VIDEO]);
  await expect(button(page, 'Get MP4')).toBeVisible();
  await expect(page.locator('#attachments')).toBeHidden();
  await expect(page.locator('#gif-options')).toBeHidden();
  expect(files()).toEqual([]);
  const quality = page.locator('#quality');
  await expect(quality).toHaveValue('0');
  await expect(quality.locator('option')).toHaveText([`Best available, 1080p, ${mb(large)}`, `720p, ${mb(small)}`, `360p, ${mb(small)}`]);
  await expect(page.locator('#details')).toHaveText(`0:04, 1920 × 1080, ${mb(large)}`); // not the 4K the post claims

  await quality.selectOption('1');
  await button(page, 'Get MP4').click();
  expect((await save(page, 'Download MP4')).bytes.equals(small)).toBe(true);
  expect(files()).toEqual(['GET video.twimg.com/ext/pu/vid/avc1/1280x720/a.mp4']);
  await quality.selectOption('0');
  await button(page, 'Get MP4').click();
  expect((await save(page, 'Download MP4')).bytes.equals(large)).toBe(true);
  await quality.selectOption('1');
  expect((await save(page, 'Download MP4')).bytes.equals(small)).toBe(true);
  expect(files()).toHaveLength(2);
});

test('quality: sizes are marked as estimates until X confirms them', async ({ page }) => {
  await open(page, [VIDEO], { head: false });
  await expect(page.locator('#quality option')).toHaveText(['Best available, 1080p, about 4.0 MB', '720p, about 1.0 MB', '360p, about 0.4 MB']);
  await expect(page.locator('#details')).toHaveText('0:04, 1920 × 1080, about 4.0 MB');
});

test('quality: hidden for a single variant and for GIF output, which uses a small source', async ({ page }) => {
  const { files } = await open(page, [VIDEO, { ...VIDEO, variants: [variant('1280x720', 1)] }]);
  await expect(page.locator('#quality-row')).toBeVisible();
  await button(page, 'GIF').click();
  await expect(page.locator('#quality-row')).toBeHidden();
  await expect(page.locator('#gif-summary')).toHaveText('Balanced');
  await button(page, 'Convert to GIF').click();
  await expect(page.locator('#status')).toHaveText(/ready|cannot/, { timeout: 30000 });
  expect(files()).toEqual(['GET video.twimg.com/ext/pu/vid/avc1/1280x720/a.mp4']);
  await button(page, 'Video 2 of 2').click();
  await expect(button(page, 'Get MP4')).toBeVisible();
  await expect(page.locator('#quality-row')).toBeHidden();
});

test('a GIF post starts as a GIF at its own size and speed, and can be saved as MP4', async ({ page }) => {
  await asDesktop(page);
  await open(page, [GIF]);
  await expect(page.locator('#gif-mode')).toHaveAttribute('aria-pressed', 'true');
  await expect(button(page, 'Convert to GIF')).toBeVisible();
  test.skip((await page.locator('#status').textContent()).includes('cannot preview'), 'This browser build cannot decode the fixture.');
  await expect(page.locator('#gif-summary')).toHaveText('Original');
  await button(page, 'Convert to GIF').click();
  await expect(button(page, 'Download GIF')).toBeVisible({ timeout: 30000 });
  await expect(page.locator('#picture')).toBeVisible();
  const gif = await save(page, 'Download GIF');
  const probe = (input) => execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v', '-show_entries', 'stream=width,height,avg_frame_rate', '-of', 'csv=p=0', '-'], { input, encoding: 'utf8' }).trim().split(',');
  const [width, height, rate] = probe(gif.bytes);
  const source = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v', '-show_entries', 'stream=width,height,avg_frame_rate', '-of', 'csv=p=0', 'tests/fixtures/tiny.mp4'], { encoding: 'utf8' }).trim().split(',');
  const number = (value) => { const [a, b = 1] = value.split('/').map(Number); return a / b; };
  expect([width, height]).toEqual(source.slice(0, 2));
  expect(Math.abs(number(rate) - number(source[2]))).toBeLessThan(1.5);
  await button(page, 'MP4').click();
  expect((await save(page, 'Download MP4')).bytes.equals(small)).toBe(true);
});

test('one image is saved untouched, with no video controls or converter', async ({ page }) => {
  await asDesktop(page);
  const { local, files } = await open(page, [photo('A.jpg')]);
  await expect(button(page, 'Download image')).toBeVisible();
  for (const id of ['formats', 'quality-row', 'gif-options', 'attachments', 'preview']) await expect(page.locator(`#${id}`)).toBeHidden();
  await expect(page.locator('#picture')).toBeVisible();
  expect(await page.locator('#picture').evaluate((element) => element.naturalWidth)).toBe(64);
  await expect(page.locator('#details')).toHaveText(/^64 × 48, /);
  const saved = await save(page, 'Download image');
  expect(saved.name).toBe('grab-123.jpg');
  expect(saved.bytes.equals(jpg)).toBe(true);
  expect(files()).toEqual(['GET pbs.twimg.com/media/A.jpg?name=orig']);
  expect(local.filter((path) => /ffmpeg|demux|native|gif-timing|worker/.test(path) && !/storage/.test(path))).toEqual([]);
});

test('several images: one at a time or all, named by their real format', async ({ page }) => {
  await asDesktop(page);
  // The second is a PNG behind a misleading address.
  const { files } = await open(page, [photo('A.jpg'), photo('B.jpg'), photo('C.jpg')]);
  await expect(page.locator('#attachment-label')).toHaveText('This post has 3 images');
  await expect(button(page, 'Download image')).toBeVisible();
  expect(files()).toHaveLength(1);
  await button(page, 'Image 2 of 3').click();
  const second = await save(page, 'Download image');
  expect(second.name).toBe('grab-123-2.png');
  expect(second.bytes.equals(png)).toBe(true);
  const names = [];
  page.on('download', (download) => names.push(download.suggestedFilename()));
  await button(page, 'All 3 images').click();
  await button(page, 'Download 3 images').click();
  await expect.poll(() => names).toEqual(['grab-123-1.jpg', 'grab-123-2.png', 'grab-123-3.jpg']);
  await expect(page.locator('#activity [data-stat="image"]')).toHaveText('4');
  expect(files()).toHaveLength(3);
});

test('a mixed post shows only what suits the chosen attachment', async ({ page }) => {
  await open(page, [photo('A.jpg'), VIDEO, GIF, photo('B.png')]);
  await expect(page.locator('#attachment-label')).toHaveText('This post has 4 attachments');
  await expect(button(page, 'Download image')).toBeVisible();
  await expect(page.locator('#formats')).toBeHidden();
  await button(page, 'Video 2 of 4').click();
  await expect(button(page, 'Get MP4')).toBeVisible();
  await expect(page.locator('#quality-row')).toBeVisible();
  await button(page, 'GIF 3 of 4').click();
  await expect(button(page, 'Convert to GIF')).toBeVisible();
  await expect(page.locator('#quality-row')).toBeHidden();
  await button(page, 'All 2 images').click();
  await expect(button(page, 'Download 2 images')).toBeVisible();
  await expect(page.locator('#formats')).toBeHidden();
});

test('iOS shares all images in one sheet, inside the tap', async ({ page }) => {
  await open(page, [photo('A.jpg'), photo('B.png')], { share: 'many' });
  await button(page, 'All 2 images').click();
  await button(page, 'Download 2 images').click();
  await expect.poll(() => page.evaluate(() => window.__shares)).toEqual([{ active: true, files: [['grab-123-1.jpg', 'image/jpeg', jpg.length], ['grab-123-2.png', 'image/png', png.length]] }]);
  await expect(page.locator('#activity [data-stat="image"]')).toHaveText('2');
});

test('iOS explains when images cannot be shared together', async ({ page }) => {
  await open(page, [photo('A.jpg'), photo('B.png')], { share: 'one' });
  await button(page, 'All 2 images').click();
  await button(page, 'Download 2 images').click();
  await expect(page.getByText(/one at a time/)).toBeVisible();
  await button(page, 'Image 2 of 2').click();
  await button(page, 'Download image').click();
  await expect.poll(() => page.evaluate(() => window.__shares.length)).toBe(1);
});

test('pasting a post link looks it up straight away', async ({ page }) => {
  const { seen } = await open(page, [VIDEO]);
  await expect(button(page, 'Get MP4')).toBeVisible();
  await page.getByLabel('X post link').evaluate((input) => {
    input.value = 'https://x.com/testuser/status/456';
    input.dispatchEvent(new InputEvent('input', { inputType: 'insertFromPaste', bubbles: true }));
  });
  await expect.poll(() => seen.some((line) => line.endsWith('/status/456'))).toBe(true);
});

test('shows main and quoted media and preserves quoted video qualities', async ({ page }) => {
  const { seen } = await open(page, [photo('A.jpg')], { quote: { id: '456', media: { all: [VIDEO] } } });
  await expect(button(page, 'Image 1 of 2, Main post')).toBeVisible();
  await button(page, 'Video 2 of 2, Quoted post').click();
  await expect(page.locator('#quality option')).toHaveCount(3);
  await expect(page.locator('#details')).toContainText('Quoted post');
  expect(seen.filter((request) => request.includes('api.fxtwitter.com'))).toHaveLength(1);
});

test('selects a quoted GIF automatically when the main post has no media', async ({ page }) => {
  await open(page, [], { quote: { id: '456', media: { all: [GIF] } } });
  await expect(page.locator('#gif-mode')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#details')).toContainText('Quoted post');
});

test('export attribution defaults on and can be disabled for an exact original', async ({ page }) => {
  await asDesktop(page);
  await page.addInitScript(() => localStorage.removeItem('grab-attribution'));
  await open(page, [photo('A.jpg')]);
  const tagged = await save(page, 'Download image');
  expect(tagged.bytes.includes('Exported using Grab by Astronode')).toBe(true);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('switch', { name: /Add a Grab export note/ }).uncheck();
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  const raw = await save(page, 'Download image');
  expect(raw.bytes.equals(jpg)).toBe(true);
});

test('starts another link after an image, an MP4 and a GIF without reloading', async ({ page }) => {
  await asDesktop(page);
  let attachment = [photo('A.jpg')];
  const { files } = await open(page, attachment);
  await expect(button(page, 'New link')).toBeVisible();
  expect((await save(page, 'Download image')).bytes.equals(jpg)).toBe(true);
  expect((await save(page, 'Download image')).bytes.equals(jpg)).toBe(true);
  expect(files()).toHaveLength(1);

  const field = page.getByLabel('X post link');
  await button(page, 'New link').click();
  await expect(field).toBeFocused();
  await expect(field).toHaveValue('');
  await expect(page.locator('#media')).toBeHidden();
  await expect(page.locator('html')).not.toHaveAttribute('data-holding');

  attachment.splice(0, 1, VIDEO);
  await field.fill('https://x.com/test/status/124');
  await button(page, 'Get media').click();
  await page.locator('#quality').selectOption('1');
  await button(page, 'Get MP4').click();
  expect((await save(page, 'Download MP4')).bytes.equals(small)).toBe(true);

  attachment.splice(0, 1, GIF);
  await field.fill('https://x.com/test/status/125');
  await expect(page.locator('#media')).toBeHidden();
  await button(page, 'Get media').click();
  await button(page, 'Convert to GIF').click();
  await expect(button(page, 'Download GIF')).toBeVisible({ timeout: 30000 });
  expect((await save(page, 'Download GIF')).bytes.subarray(0, 3).toString()).toBe('GIF');
  await expect(page.locator('#activity [data-stat="files"]')).toHaveText('4');
  expect(files()).toHaveLength(3);
  await button(page, 'New link').click();
  await expect(field).toHaveValue('');
});
