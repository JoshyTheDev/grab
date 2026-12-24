import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { attribute } from './src/attribution.js';
import worker, { validReport } from './stats/worker.js';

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

test('statistics reject unexpected fields, oversized requests and other origins', async () => {
  const valid = { mp4: 1, gif: 0, image: 1, bytes: 100 };
  assert.ok(validReport(valid));
  for (const bad of [{ ...valid, postId: '123' }, { ...valid, bytes: Infinity }, { ...valid, mp4: -1 }, { ...valid, image: 20 }]) {
    assert.equal(validReport(bad), false);
  }
  let writes = 0;
  const env = {
    RATE: { limit: async () => ({ success: true }) },
    DB: { prepare: (sql) => ({ bind: (...args) => ({ run: async () => {
      assert.match(sql, /^UPDATE totals/);
      assert.deepEqual(args.slice(0, 4), [1, 0, 1, 100]);
      return { meta: { changes: ++writes === 1 ? 1 : 0 } };
    } }) }) },
  };
  const post = (body, origin = 'https://grab.astronode.net') => worker.fetch(new Request('https://grab.astronode.net/api/stats', {
    method: 'POST', body, headers: { Origin: origin, 'Content-Type': 'application/json', 'CF-Connecting-IP': '192.0.2.1' },
  }), env);
  assert.equal((await post(JSON.stringify(valid), 'https://example.com')).status, 403);
  assert.equal((await post(' '.repeat(257))).status, 413);
  assert.equal((await post(JSON.stringify(valid))).status, 204);
  assert.equal((await post(JSON.stringify(valid))).status, 429);
});

test('rate-limits polling before accessing D1 and returns a non-cacheable outage', async () => {
  const request = new Request('https://grab.astronode.net/api/stats', {
    headers: { 'CF-Connecting-IP': '192.0.2.1' },
  });
  let reads = 0;
  const DB = { prepare: () => ({ first: async () => { reads++; throw new Error('quota'); } }) };
  const limited = await worker.fetch(request, { DB, RATE: { limit: async ({ key }) => {
    assert.equal(key, 'GET:192.0.2.1');
    return { success: false };
  } } });
  assert.equal(limited.status, 429);
  assert.equal(reads, 0);
  const unavailable = await worker.fetch(request, { DB, RATE: { limit: async () => ({ success: true }) } });
  assert.equal(unavailable.status, 503);
  assert.equal(unavailable.headers.get('Cache-Control'), 'no-store');
  assert.equal(reads, 1);
});
