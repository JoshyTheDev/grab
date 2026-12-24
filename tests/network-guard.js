// No test may send a request to a real server. Every browser uses this local proxy for
// anything that is not on this machine. The proxy answers 403 itself and forwards nothing,
// and the run fails if a request arrived. Route interception alone is not enough: WebKit
// releases a request that a test left unanswered to the network when its page closes.
//
// A connection with no request on it is allowed, because browsers preconnect. Telling the
// two apart needs the proxy to end TLS itself, with a certificate made for this run; the
// browsers accept it through ignoreHTTPSErrors in playwright.config.js.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const GUARD_PORT = 4174;

function certificate() {
  const dir = mkdtempSync(join(tmpdir(), 'grab-guard-'));
  try {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=grab-test-guard',
      '-keyout', join(dir, 'key.pem'), '-out', join(dir, 'cert.pem')], { stdio: 'ignore' });
    return { key: readFileSync(join(dir, 'key.pem')), cert: readFileSync(join(dir, 'cert.pem')) };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

const listen = (server, port) => new Promise((done, fail) => server.once('error', fail).listen(port, '127.0.0.1', done));

export default async function guard() {
  const reached = [];
  const sockets = new Set();
  const track = (socket) => { sockets.add(socket); socket.on('error', () => {}); socket.on('close', () => sockets.delete(socket)); };
  const record = (request, scheme) => {
    const url = request.url.startsWith('/') ? `${scheme}://${request.headers.host}${request.url}` : request.url;
    reached.push(`${request.method} ${url}`);
  };
  // Ordinary requests and WebSocket upgrades both count.
  const refusing = (server, scheme) => server
    .on('request', (request, response) => { record(request, scheme); response.writeHead(403).end(); })
    .on('upgrade', (request, socket) => { record(request, scheme); socket.end('HTTP/1.1 403 Forbidden\r\n\r\n'); })
    .on('connection', track);

  const secure = refusing(https.createServer(certificate()), 'https');
  const plain = refusing(http.createServer(), 'http');
  const inner = refusing(http.createServer(), 'http'); // unencrypted traffic inside a tunnel
  await listen(secure, 0);
  await listen(inner, 0);

  plain.on('connect', (request, socket, head) => {
    const through = (first) => {
      // 0x16 starts a TLS handshake.
      const up = connect((first[0] === 0x16 ? secure : inner).address().port, '127.0.0.1', () => {
        up.write(first);
        socket.pipe(up).pipe(socket);
      });
      track(up);
      socket.on('close', () => up.destroy());
    };
    socket.write('HTTP/1.1 200 OK\r\n\r\n');
    if (head.length) through(head);
    else socket.once('data', (first) => { socket.pause(); through(first); });
  });
  await listen(plain, GUARD_PORT);

  return async () => {
    for (const socket of sockets) socket.destroy();
    await Promise.all([plain, secure, inner].map((server) => new Promise((done) => server.close(done))));
    if (reached.length) throw new Error(`Test requests tried to leave this machine (refused):\n${reached.join('\n')}`);
  };
}
