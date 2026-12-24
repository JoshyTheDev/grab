import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { attribute } from './src/attribution.js';
import worker, { DAILY, validReport } from './stats/worker.js';

test('attribution preserves decodable media frames and produces a real MP4 comment', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'grab-release-'));
  try {
    for (const [ext, type] of [['mp4', 'video/mp4'], ['jpg', 'image/jpeg'], ['png', 'image/png'], ['gif', 'image/gif']]) {
      const original = join(dir, 'before.' + ext);
      const tagged = join(dir, 'after.' + ext);
      const opts = ext === 'mp4' ? ['-c', 'copy'] : ext === 'gif' ? [] : ['-frames:v', '1'];
      execFileSync('ffmpeg', ['-v', 'error', '-i', 'tests/fixtures/tiny.mp4', ...opts, original]);
      const input = new Blob([readFileSync(original)], { type });
      const bytes = Buffer.from(await (await attribute(input, type)).arrayBuffer());
      assert.ok(bytes.includes('Exported using Grab by Astronode'));
      assert.ok(bytes.length - input.size < 256);
      writeFileSync(tagged, bytes);
      const hash = (file) => execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-f', 'hash', '-']).toString();
      assert.equal(hash(original), hash(tagged));
      if (ext === 'mp4') assert.match(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format_tags=comment', tagged]).toString(), /comment=Exported using Grab/);
    }
    const fastStart = new Blob([readFileSync('tests/fixtures/tiny.mp4')]);
    assert.equal(await attribute(fastStart, 'video/mp4'), fastStart);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

const allow = { limit: async () => ({ success: true }) };

function statistics() {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync('stats/schema.sql', 'utf8'));
  const env = { READS: allow, WRITES: allow, DB: { prepare: (sql) => ({
    first: async () => db.prepare(sql).get() ?? null,
    bind: (...args) => ({ run: async () => ({ meta: { changes: db.prepare(sql).run(...args).changes } }) }),
  }) } };
  return { db, env, totals: () => ({ ...db.prepare('SELECT mp4, gif, image, bytes FROM totals').get() }) };
}

const post = (env, body, origin = 'https://grab.astronode.net') => worker.fetch(new Request('https://grab.astronode.net/api/stats', {
  method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body),
  headers: { Origin: origin, 'Content-Type': 'application/json', 'CF-Connecting-IP': '192.0.2.1' },
}), env).then((response) => response.status);

const one = { mp4: 1, gif: 0, image: 0, bytes: 1000 };

test('statistics accept only the shape and size of one real export', () => {
  const MiB = 1048576;
  for (const good of [one, { mp4: 0, gif: 1, image: 0, bytes: 128 * MiB }, { mp4: 0, gif: 0, image: 8, bytes: 800 }]) {
    assert.equal(validReport(good), true);
  }
  for (const bad of [
    null, [], { ...one, postId: '123' }, { ...one, bytes: Infinity }, { ...one, bytes: 99 }, { ...one, bytes: 1024 * MiB + 1 },
    { ...one, mp4: -1 }, { ...one, mp4: 2 }, { ...one, mp4: 0 }, { ...one, image: 1 }, { ...one, mp4: 1.5 },
    { mp4: 0, gif: 0, image: 9, bytes: 9000 }, { mp4: 0, gif: 1, image: 0, bytes: 129 * MiB },
    { mp4: 0, gif: 0, image: 1, bytes: 33 * MiB },
  ]) assert.equal(validReport(bad), false, JSON.stringify(bad));
});

test('statistics refuse other origins and oversized bodies before writing', async () => {
  const { env, totals } = statistics();
  assert.equal(await post(env, one, 'https://example.com'), 403);
  assert.equal(await post(env, ' '.repeat(257)), 413);
  assert.equal(await post(env, '{'), 400);
  assert.equal(totals().mp4, 0);
  assert.equal(await post(env, one), 204);
  assert.deepEqual(totals(), one);
});

test('each daily budget stops further writes and resets the next day, in real SQL', async () => {
  const today = new Date().toISOString().slice(0, 10);
  for (const [column, limit, step] of [['writes', DAILY.reports, 1], ['day_files', DAILY.files, 1], ['day_bytes', DAILY.bytes, one.bytes]]) {
    const { db, env, totals } = statistics();
    db.prepare(`UPDATE totals SET day = ?, ${column} = ?`).run(today, limit - step);
    assert.equal(await post(env, one), 204, column);
    assert.equal(await post(env, one), 429, column);
    assert.equal(totals().mp4, 1);
    db.prepare("UPDATE totals SET day = '2000-01-01'").run();
    assert.equal(await post(env, one), 204, column);
  }
});

test('the upgrade file brings the first schema to the current one', () => {
  const columns = (db) => db.prepare('PRAGMA table_info(totals)').all().map((column) => column.name);
  const current = statistics().db;
  const old = new DatabaseSync(':memory:');
  old.exec(readFileSync('stats/schema.sql', 'utf8').replace(/,\s*day_files[^,]*,\s*day_bytes[^\n]*/, ''));
  assert.ok(!columns(old).includes('day_files'));
  old.exec(readFileSync('stats/upgrade-1.1.0.sql', 'utf8'));
  assert.deepEqual(columns(old), columns(current));
});

test('rate limits are applied before D1, and an outage is not cacheable', async () => {
  const headers = { 'CF-Connecting-IP': '192.0.2.1' };
  const request = () => new Request('https://grab.astronode.net/api/stats', { headers });
  let queries = 0;
  const DB = { prepare: () => { queries += 1; throw new Error('quota'); } };
  const refuse = { limit: async ({ key }) => { assert.equal(key, '192.0.2.1'); return { success: false }; } };
  assert.equal((await worker.fetch(request(), { DB, READS: refuse, WRITES: allow })).status, 429);
  assert.equal(await post({ DB, READS: allow, WRITES: refuse }, one), 429);
  assert.equal(queries, 0);
  const unavailable = await worker.fetch(request(), { DB, READS: allow, WRITES: allow });
  assert.equal(unavailable.status, 503);
  assert.equal(unavailable.headers.get('Cache-Control'), 'no-store');
});
