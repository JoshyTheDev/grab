import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PAGES, address, buildPages } from './scripts/build-pages.mjs';

const attr = (html, pattern) => html.match(pattern)?.[1];
const canonical = (html) => attr(html, /<link rel="canonical" href="([^"]+)"/);
const description = (html) => attr(html, /<meta name="description" content="([^"]+)"/);
const data = (html) => [...html.matchAll(/<script type="application\/ld\+json">([^]*?)<\/script>/g)].map((match) => JSON.parse(match[1]));

test('every indexable page has its own title, address and description, and is in the sitemap', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'grab-seo-'));
  try {
    await buildPages(dir);
    const pages = [['https://grab.astronode.net/', readFileSync('index.html', 'utf8')],
      ...PAGES.filter(([, , , meta]) => meta.index !== false).map(([name]) => [address(name), readFileSync(join(dir, name), 'utf8')])];
    for (const [url, html] of pages) assert.equal(canonical(html), url);
    const unique = (values) => assert.equal(new Set(values).size, values.length);
    unique(pages.map(([, html]) => attr(html, /<title>([^<]+)<\/title>/)));
    unique(pages.map(([, html]) => description(html)).filter(Boolean));
    for (const [, html] of pages) for (const block of data(html)) assert.equal(block['@context'], 'https://schema.org');

    const listed = [...readFileSync('public/sitemap.xml', 'utf8').matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1]);
    const known = pages.map(([url]) => url);
    for (const url of listed) assert.ok(known.includes(url), url);
    // Licence and source pages are reachable from the footer; they are not search landing pages.
    for (const url of known) assert.ok(listed.includes(url) || /\/(licences|source)$/.test(url), url);
    for (const [name, , , meta] of PAGES) if (meta.index === false) assert.match(readFileSync(join(dir, name), 'utf8'), /name="robots" content="noindex"/);
    assert.match(readFileSync('public/robots.txt', 'utf8'), /^Sitemap: https:\/\/grab\.astronode\.net\/sitemap\.xml$/m);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
