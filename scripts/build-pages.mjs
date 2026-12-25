// Turns content/*.md, legal/*.md and the licence texts into styled pages. Vite then treats the pages as
// extra entry points, so they share the app's stylesheet. Supports only the Markdown those
// files use, and tests/pages.spec.js checks that no text is lost.
import { MARKS } from './marks.mjs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';

export const SITE = 'https://grab.astronode.net';

const escape = (text) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

const LINKS = {
  'PRIVACY.md': '/privacy', 'TERMS.md': '/terms', 'THIRD_PARTY_NOTICES.md': '/licences', 'SOURCE_OFFER.md': '/source', 'LICENCE_TEXTS.md': '/licences#full-licence-texts',
  'licenses/GPL-2.0.txt': '/licence-gpl-2.0', 'licenses/FFMPEG-WASM-MIT.txt': '/licence-ffmpeg-wasm',
  'licenses/GIFENC-MIT.txt': '/licence-gifenc', 'licenses/MEDIABUNNY-MPL-2.0.txt': '/licence-mediabunny',
  'licenses/GEIST-MONO-OFL.txt': '/licence-geist-mono', 'licenses/SPACE-MONO-OFL.txt': '/licence-space-mono',
  'licenses/JERSEY-10-OFL.txt': '/licence-jersey-10',
};
function href(target) {
  if (LINKS[target]) return LINKS[target];
  if (/^\/[a-z0-9-]*$/.test(target)) return target; // a page on this site
  if (/^https:\/\//.test(target)) return target;
  if (/^source\/[\w.-]+$/.test(target)) return `/${target}`;
  throw new Error(`Unknown link target in a page: ${target}`);
}

function inline(text) {
  return text.split(/(`[^`]+`(?!\]))/).map((part) => {
    if (/^`[^`]+`$/.test(part)) return `<code>${escape(part.slice(1, -1))}</code>`;
    return escape(part)
      .replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, label, target) => `<a href="${href(target)}"${target.startsWith('https:') ? ' rel="noreferrer"' : ''}>${label}</a>`)
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  }).join('');
}

const slug = (text) => text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

export function markdown(source) {
  const out = [];
  for (const block of source.trim().split(/\n{2,}(?=(?:[^`]|`(?!``))*(?:```[^]*?```(?:[^`]|`(?!``))*)*$)/)) {
    const lines = block.split('\n');
    const heading = block.match(/^(#{1,2}) (.+)$/);
    if (heading) out.push(`<h${heading[1].length} id="${slug(heading[2])}">${inline(heading[2])}</h${heading[1].length}>`);
    else if (lines[0].startsWith('```')) out.push(`<pre tabindex="0"><code>${escape(lines.slice(1, -1).join('\n'))}</code></pre>`);
    else if (lines[0].startsWith('- ')) {
      if (!lines.every((line) => line.startsWith('- '))) throw new Error(`Unsupported list: ${lines[0]}`);
      out.push(`<ul>${lines.map((line) => `<li>${inline(line.slice(2))}</li>`).join('')}</ul>`);
    } else if (lines[0].startsWith('1. ')) {
      if (!lines.every((line) => /^\d+\. /.test(line))) throw new Error(`Unsupported list: ${lines[0]}`);
      out.push(`<ol>${lines.map((line) => `<li>${inline(line.replace(/^\d+\. /, ''))}</li>`).join('')}</ol>`);
    } else if (lines[0].startsWith('| ')) {
      const cells = (line, tag) => `<tr>${line.slice(1, -1).split('|').map((cell) => `<${tag}>${inline(cell.trim())}</${tag}>`).join('')}</tr>`;
      out.push(`<table><thead>${cells(lines[0], 'th')}</thead><tbody>${lines.slice(2).map((line) => cells(line, 'td')).join('')}</tbody></table>`);
    } else if (/^(#|>|\d+\. |\* )/.test(block)) throw new Error(`Unsupported Markdown: ${lines[0]}`);
    else out.push(`<p>${inline(lines.join(' '))}</p>`);
  }
  return out.join('\n');
}

// Licence files are hard-wrapped for 80 columns, which is unreadable on a phone. Only the
// wrapping changes; every word stays, and each page links to the untouched text file.
export function licence(source) {
  const unboxed = source.split('\n').filter((line) => !/^\*{20,}$/.test(line)).map((line) => line.replace(/^\*(.*)\*$/, '$1').trimEnd()).join('\n');
  return unboxed.split(/\n\s*\n/).filter((block) => block.trim()).map((block) => {
    const lines = block.split('\n').filter((line) => line.trim());
    if (lines.length > 1 && /^\s*[-=]{4,}$/.test(lines.at(-1))) return `<h2>${escape(lines.slice(0, -1).map((line) => line.trim()).join(' '))}</h2>`;
    if (lines.length <= 2 && lines.every((line) => /^ {12,}\S/.test(line))) return `<h2>${escape(lines.map((line) => line.trim()).join(' '))}</h2>`;
    // A line that stops although the next word would have fitted was broken on purpose.
    return `<p>${lines.map((line, i) => {
      const next = lines[i + 1]?.trim().split(' ')[0];
      const text = escape(line.trim());
      return next ? text + (line.length + next.length < 70 ? '<br />\n' : ' ') : text;
    }).join('')}</p>`;
  }).join('\n');
}

// Pages are served without ".html"; these are their one true addresses.
export const address = (name) => `${SITE}/${name.replace(/\.html$/, '')}`;

const jsonLd = (data) => `<script type="application/ld+json">${JSON.stringify(data).replaceAll('<', '\\u003c')}</script>`;

function head(name, title, { description, index = true, guide }) {
  const full = `${title} · Grab`;
  const tags = [`<title>${escape(full)}</title>`];
  if (description) tags.push(`<meta name="description" content="${escape(description)}" />`);
  if (!index) return [...tags, '<meta name="robots" content="noindex" />'].join('\n    ');
  tags.push(`<link rel="canonical" href="${address(name)}" />`);
  if (description) {
    tags.push(
      `<meta property="og:type" content="${guide ? 'article' : 'website'}" />`,
      '<meta property="og:site_name" content="Grab by Astronode" />',
      `<meta property="og:title" content="${escape(title)}" />`,
      `<meta property="og:description" content="${escape(description)}" />`,
      `<meta property="og:url" content="${address(name)}" />`,
      `<meta property="og:image" content="${SITE}/og.png" />`,
      '<meta property="og:image:width" content="1200" />',
      '<meta property="og:image:height" content="630" />',
      '<meta property="og:image:alt" content="Grab by Astronode: X video and GIF downloader" />',
      '<meta name="twitter:card" content="summary_large_image" />',
    );
  }
  if (guide) tags.push(jsonLd({ '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: [
    { '@type': 'ListItem', position: 1, name: 'Grab', item: `${SITE}/` },
    { '@type': 'ListItem', position: 2, name: title, item: address(name) },
  ] }));
  return tags.join('\n    ');
}

const layout = (name, title, meta, body) => `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
    <meta name="referrer" content="no-referrer" />
    <meta name="theme-color" content="#f1f1ef" />
    <script src="/theme.js"></script>
    <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
    <link rel="icon" href="/favicon.png" type="image/png" />
    <link rel="apple-touch-icon" href="/apple-touch-icon.png" />
    ${head(name, title, meta)}
    <link rel="stylesheet" href="/src/style.css" />
  </head>
  <body>
    <main class="page">
      <header><a class="back" href="/" aria-label="Back to Grab">${MARKS.gr}${MARKS.scan}<span class="back-label">Back</span>${MARKS.ab}</a></header>
      <article>
${body}
      </article>
      <footer>${meta.guide ? GUIDE_NAV(name) : ''}<nav aria-label="Supporting pages"><a href="/privacy">Privacy</a><a href="/terms">Terms of Use</a><a href="/licences">Licences</a><a href="/source">FFmpeg Source</a></nav></footer>
    </main>
  </body>
</html>
`;

export const GUIDES = [
  ['download-x-video-iphone', 'Save X videos on iPhone'],
  ['save-x-gif-iphone', 'Save X GIFs on iPhone'],
  ['download-x-video-android-computer', 'Android, Windows and Mac'],
  ['x-video-not-saving', 'Fix a video that will not save'],
];
const GUIDE_NAV = (current) => `<nav aria-label="Guides">${GUIDES.filter(([slug]) => `${slug}.html` !== current)
  .map(([slug, label]) => `<a href="/${slug}">${label}</a>`).join('')}</nav>`;

// [file written, title, source, head metadata]
export const PAGES = [
  ['download-x-video-iphone.html', 'Download X (Twitter) videos on iPhone', 'content/download-x-video-iphone.md', { guide: true,
    description: 'Save a video from a public X (Twitter) post to Photos on iPhone using Safari. Step-by-step, with no app or account.' }],
  ['save-x-gif-iphone.html', 'Save a GIF from X (Twitter) on iPhone', 'content/save-x-gif-iphone.md', { guide: true,
    description: 'Turn an X (Twitter) GIF into a real .gif file and save it to Photos on iPhone. Converted on your own device.' }],
  ['download-x-video-android-computer.html', 'Download X videos on Android, PC and Mac', 'content/download-x-video-android-computer.md', { guide: true,
    description: 'Download videos, GIFs and images from public X (Twitter) posts in the browser on Android, Windows, Mac or Linux.' }],
  ['x-video-not-saving.html', 'X video not saving? Fixes for iPhone and more', 'content/x-video-not-saving.md', { guide: true,
    description: 'Fixes for X (Twitter) videos that will not download: in-app browsers, files missing from Photos, unavailable posts.' }],
  ['privacy.html', 'Privacy', 'legal/PRIVACY.md', { description: 'What Grab by Astronode sends, what it keeps on your device and what it counts.' }],
  ['terms.html', 'Terms of Use', 'legal/TERMS.md', { description: 'The terms for using Grab by Astronode, and how to make a copyright complaint.' }],
  ['licences.html', 'Licences', 'legal/THIRD_PARTY_NOTICES.md', {}],
  ['source.html', 'FFmpeg source', 'legal/SOURCE_OFFER.md', {}],
  ['licence-gpl-2.0.html', 'GNU General Public License 2.0', 'public/licenses/GPL-2.0.txt', { index: false }],
  ['licence-ffmpeg-wasm.html', 'FFmpeg WASM wrapper licence', 'public/licenses/FFMPEG-WASM-MIT.txt', { index: false }],
  ['licence-gifenc.html', 'gifenc licence', 'public/licenses/GIFENC-MIT.txt', { index: false }],
  ['licence-mediabunny.html', 'Mediabunny licence', 'public/licenses/MEDIABUNNY-MPL-2.0.txt', { index: false }],
  ['licence-geist-mono.html', 'Geist Mono licence', 'public/licenses/GEIST-MONO-OFL.txt', { index: false }],
  ['licence-space-mono.html', 'Space Mono licence', 'public/licenses/SPACE-MONO-OFL.txt', { index: false }],
  ['licence-jersey-10.html', 'Jersey 10 licence', 'public/licenses/JERSEY-10-OFL.txt', { index: false }],
  ['404.html', 'Page not found', 'content/404.md', { index: false }],
];

export async function buildPages(folder) {
  await mkdir(folder, { recursive: true });
  for (const [name, title, file, meta] of PAGES) {
    const source = await readFile(file, 'utf8');
    const body = file.endsWith('.md') ? markdown(source)
      : `<h1>${escape(title)}</h1>\n<p><a href="/${file.replace('public/', '')}">Original text file</a></p>\n${licence(source)}`;
    await writeFile(`${folder}/${name}`, layout(name, title, meta, body));
  }
}
