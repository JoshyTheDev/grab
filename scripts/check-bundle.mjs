import { readdir, stat, readFile } from 'node:fs/promises';
import { join } from 'node:path';

const root = 'dist';
const maxAssetBytes = 25 * 1024 * 1024;
const files = [];
async function walk(directory) {
  for (const item of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, item.name);
    if (item.isDirectory()) await walk(path);
    else files.push(path);
  }
}
await walk(root);
for (const file of files) {
  const size = (await stat(file)).size;
  if (size > maxAssetBytes) throw new Error(`${file} is ${size} bytes; Cloudflare Pages allows up to 25 MiB per asset.`);
}
if (files.some((file) => file.endsWith('/ffmpeg-core.wasm'))) throw new Error('An uncompressed FFmpeg WASM file would exceed the Pages asset limit.');
const wasmFile = files.find((file) => file.endsWith('/ffmpeg-core.wasm.gz'));
if (!wasmFile) throw new Error('The compressed FFmpeg WASM asset is missing.');
const wasmBytes = await readFile(wasmFile);
if (wasmBytes[0] !== 0x1f || wasmBytes[1] !== 0x8b) throw new Error('The FFmpeg WASM asset is not gzip-compressed.');
const headers = await readFile(join(root, '_headers'), 'utf8');
for (const required of ['Content-Security-Policy:', 'X-Content-Type-Options: nosniff', 'Referrer-Policy: no-referrer', 'Strict-Transport-Security: max-age=31536000', 'upgrade-insecure-requests', 'frame-ancestors \'none\'']) {
  if (!headers.includes(required)) throw new Error(`Missing required security header setting: ${required}`);
}
if (!headers.includes('Content-Type: application/wasm') || !headers.includes('Content-Encoding: gzip') || !headers.includes('no-transform')) {
  throw new Error('Compressed FFmpeg WASM response headers are incomplete.');
}
const csp = headers.match(/Content-Security-Policy:\s*([^\n]+)/)?.[1] || '';
if (!csp || /\*|'unsafe-inline'|'unsafe-eval'/.test(csp)) throw new Error('CSP contains an unsafe wildcard or script/style escape.');
const connect = csp.match(/connect-src ([^;]+)/)?.[1]?.split(/\s+/) || [];
for (const host of ["'self'", 'blob:', 'https://api.fxtwitter.com', 'https://api.vxtwitter.com', 'https://video.twimg.com', 'https://pbs.twimg.com']) {
  if (!connect.includes(host)) throw new Error(`CSP connect-src is missing ${host}.`);
}
for (const file of files) {
  if (/\.(mp4|gif)$/i.test(file)) throw new Error(`Media fixture or output leaked into static build: ${file}`);
  if (!file.endsWith('.wasm.gz') && !file.endsWith('.wasm')) {
    const content = await readFile(file, 'utf8').catch(() => '');
    if (/\/home\/joshy|\/Users\/|-----BEGIN (?:RSA )?PRIVATE KEY-----/.test(content)) {
      throw new Error(`Private path or credential marker found in ${file}.`);
    }
  }
}
for (const requiredFile of ['privacy.html', 'terms.html', 'licences.html', 'source.html', 'licence-gpl-2.0.html', 'licence-ffmpeg-wasm.html', 'licence-gifenc.html', 'licence-mediabunny.html', 'licenses/GPL-2.0.txt', 'licenses/FFMPEG-WASM-MIT.txt', 'licenses/GIFENC-MIT.txt', 'licenses/MEDIABUNNY-MPL-2.0.txt']) {
  if (!files.includes(join(root, requiredFile))) throw new Error(`Missing required notice asset: ${requiredFile}`);
}
const max = Math.max(...await Promise.all(files.map(async (file) => (await stat(file)).size)));
process.stdout.write(`Bundle check passed: ${files.length} files, max asset ${(max / 1048576).toFixed(2)} MiB.\n`);
const unfinished = (await Promise.all(['privacy.html', 'terms.html'].map(async (file) => ((await readFile(join(root, file), 'utf8')).match(/\[OWNER: [^\]]+\]/g) || [])))).flat();
if (unfinished.length) process.stdout.write(`Before publishing, fill in: ${[...new Set(unfinished)].join(' ')}\n`);
