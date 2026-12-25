import { createReadStream } from 'node:fs';
import { access, readFile, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, resolve, sep } from 'node:path';

const root = resolve('dist');
await access(resolve(root, 'index.html'));
const headerFile = await readFile(resolve(root, '_headers'), 'utf8');
const groups = [];
let group = null;
for (const line of headerFile.split(/\r?\n/)) {
  if (!line.trim()) continue;
  if (!/^\s/.test(line)) {
    group = { pattern: line.trim(), headers: {} };
    groups.push(group);
  } else if (group) {
    const colon = line.indexOf(':');
    if (colon > -1) group.headers[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim();
  }
}

const mime = new Map([
  ['.html', 'text/html; charset=utf-8'], ['.js', 'text/javascript; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'], ['.svg', 'image/svg+xml'], ['.txt', 'text/plain; charset=utf-8'],
  ['.xml', 'application/xml'], ['.png', 'image/png'], ['.wasm', 'application/wasm'], ['.gz', 'application/octet-stream'],
]);
const server = createServer(async (request, response) => {
  if (!['GET', 'HEAD'].includes(request.method || '')) { response.writeHead(405).end(); return; }
  let url;
  try { url = new URL(request.url || '/', 'http://127.0.0.1'); }
  catch { response.writeHead(400).end(); return; }
  let pathname;
  try { pathname = decodeURIComponent(url.pathname); }
  catch { response.writeHead(400).end(); return; }
  if (pathname.endsWith('/')) pathname += 'index.html';
  let file = resolve(root, `.${pathname}`);
  if (file !== root && !file.startsWith(`${root}${sep}`)) { response.writeHead(403).end(); return; }
  // As Cloudflare Pages does: "/name" serves name.html, and anything unknown gets 404.html.
  const found = (path) => stat(path).then((info) => (info.isFile() ? info : null), () => null);
  let status = 200;
  let info = await found(file);
  if (!info && (info = await found(`${file}.html`))) file = `${file}.html`;
  if (!info) { status = 404; file = resolve(root, '404.html'); info = await found(file); }
  if (!info) { response.writeHead(404).end(); return; }

  const headers = { 'content-type': mime.get(extname(file)) || 'application/octet-stream', 'content-length': String(info.size) };
  for (const item of groups) {
    const matches = item.pattern === '/*' || item.pattern === pathname;
    if (matches) Object.assign(headers, item.headers);
  }
  // Browsers apply HSTS only on real HTTPS deployments; emitting it from a
  // local HTTP fixture can make WebKit rewrite 127.0.0.1 requests to HTTPS.
  delete headers['strict-transport-security'];
  // Pages is HTTPS-only, while the test server is intentionally localhost HTTP.
  headers['content-security-policy'] = headers['content-security-policy']?.replace('; upgrade-insecure-requests', '');
  response.writeHead(status, headers);
  if (request.method === 'HEAD') response.end(); else createReadStream(file).pipe(response);
});

const host = '127.0.0.1';
const port = Number(process.env.TEST_PORT || 4173);
server.listen(port, host, () => process.stdout.write(`Static test server at http://${host}:${port}\n`));
