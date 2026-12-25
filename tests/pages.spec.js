import { readFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';
import { GUIDES, PAGES } from '../scripts/build-pages.mjs';

// Reduces Markdown, licence text and rendered pages to bare words so they can be compared.
const words = (text) => text.match(/[\p{L}\p{N}]+/gu).join(' ');
const plain = (source, file) => (file.endsWith('.md')
  ? source.replace(/^```\w*$/gm, '').replace(/\[((?:`[^`]*`|[^\]])*)\]\([^)]+\)/g, '$1').replace(/^\d+\. /gm, '').replace(/\*\*/g, '').replace(/^\|[-| :]+\|$/gm, '')
  : source);

for (const [name, title, file] of PAGES) {
  test(`${name} keeps every word and reads well on a phone`, async ({ page, request }) => {
    await page.setViewportSize({ width: 375, height: 667 });
    await page.goto(`/${name}`);
    await expect(page).toHaveTitle(`${title} · Grab`);
    const shown = words(await page.locator('article').evaluate((element) => [...element.querySelectorAll('h1, h2, p, li, pre, th, td')].map((item) => item.textContent).join('\n')));
    const source = words(plain(readFileSync(file, 'utf8'), file));
    if (file.endsWith('.md')) expect(shown).toBe(source);
    else expect(shown.endsWith(source)).toBe(true); // after the page's own heading and text-file link

    const layout = await page.evaluate(() => ({
      overflow: document.documentElement.scrollWidth - innerWidth,
      font: parseFloat(getComputedStyle(document.querySelector('article p')).fontSize),
      back: document.querySelector('.back').getBoundingClientRect().height,
    }));
    expect(layout.overflow).toBeLessThanOrEqual(0);
    expect(layout.font).toBeGreaterThanOrEqual(16);
    expect(layout.back).toBeGreaterThanOrEqual(44);

    const links = await page.locator('a[href^="/"]').evaluateAll((all) => [...new Set(all.map((link) => link.getAttribute('href')))]);
    for (const link of links) {
      const response = await request.get(link);
      expect(response.status(), link).toBe(200);
      expect(link).not.toMatch(/\.md$/);
      const [path, id] = link.split('#');
      if (id) expect(await (await request.get(path)).text()).toContain(`id="${id}"`);
    }
    await page.getByRole('link', { name: 'Back to Grab' }).click();
    await expect(page.getByLabel('X post link')).toBeVisible();
  });
}

test('the app links to every main supporting page', async ({ page }) => {
  await page.goto('/');
  for (const [link, heading] of [['Privacy', /privacy/i], ['Terms of Use', /terms of use/i], ['Licences', /notices|licen/i], ['FFmpeg Source', /source/i]]) {
    await page.goto('/');
    await page.getByRole('navigation').getByRole('link', { name: link }).click();
    await expect(page.locator('article h1')).toHaveText(heading);
  }
});

test('the home page explains itself and links to every guide, without moving the downloader', async ({ page }) => {
  await page.goto('/');
  for (const [slug, label] of GUIDES) {
    await page.goto('/');
    await page.getByRole('navigation', { name: 'Guides' }).getByRole('link', { name: label }).click();
    await expect(page).toHaveURL(new RegExp(`/${slug}$`));
    await expect(page.locator('article h1')).toBeVisible();
  }
  await page.goto('/');
  const [app, about] = await Promise.all(['main.app', '.about'].map((selector) => page.locator(selector).boundingBox()));
  expect(about.y).toBeGreaterThanOrEqual(app.y + app.height - 1);
});

test('unknown addresses are reported as missing, and crawlers get real files', async ({ request }) => {
  const missing = await request.get('/no-such-page');
  expect(missing.status()).toBe(404);
  expect(await missing.text()).toContain('Page not found');
  expect(await (await request.get('/robots.txt')).text()).toContain('Sitemap:');
  expect(await (await request.get('/sitemap.xml')).text()).toContain('<urlset');
  const image = await request.get('/og.png');
  expect(image.headers()['content-type']).toBe('image/png');
});
