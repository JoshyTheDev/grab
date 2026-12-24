const ORIGIN = 'https://grab.astronode.net';
const keys = ['mp4', 'gif', 'image', 'bytes'];
const MiB = 1024 ** 2;
// One report is one export: one video, one GIF, or the images of a post and its quoted post.
const MOST = { mp4: { files: 1, bytes: 1024 * MiB }, gif: { files: 1, bytes: 128 * MiB }, image: { files: 8, bytes: 32 * MiB } };
const SMALLEST_FILE = 100;
// What everyone together can add in one UTC day. It bounds what forged reports can do.
export const DAILY = { reports: 20_000, files: 30_000, bytes: 1024 ** 4 };

export function validReport(data) {
  if (!data || typeof data !== 'object' || Object.keys(data).length !== keys.length ||
      !keys.every((key) => Number.isSafeInteger(data[key]) && data[key] >= 0)) return false;
  const kinds = Object.keys(MOST).filter((kind) => data[kind] > 0);
  if (kinds.length !== 1) return false;
  const files = data[kinds[0]];
  const most = MOST[kinds[0]];
  return files <= most.files && data.bytes >= files * SMALLEST_FILE && data.bytes <= files * most.bytes;
}

const empty = (status) => new Response(null, {
  status,
  headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
});

export default {
  async fetch(request, env) {
    try { return await handle(request, env); }
    catch { return empty(503); } // quota, missing binding or service outage
  },
};

async function handle(request, env) {
  const url = new URL(request.url);
  if (url.origin !== ORIGIN || url.pathname !== '/api/stats' || url.search) return new Response(null, { status: 404 });
  const reading = request.method === 'GET';
  if (!reading && (request.method !== 'POST' || request.headers.get('Origin') !== ORIGIN ||
      request.headers.get('Content-Type') !== 'application/json')) return empty(403);
  const ip = request.headers.get('CF-Connecting-IP');
  const limiter = reading ? env.READS : env.WRITES;
  if (!ip || !(await limiter.limit({ key: ip })).success) return empty(429);
  if (reading) {
    const row = await env.DB.prepare('SELECT mp4, gif, image, bytes FROM totals WHERE id = 1').first();
    return row ? Response.json(row, { headers: { 'Cache-Control': 'public, max-age=300', 'X-Content-Type-Options': 'nosniff' } }) : empty(503);
  }
  if (Number(request.headers.get('Content-Length')) > 256) return empty(413);
  const reader = request.body?.getReader();
  if (!reader) return new Response(null, { status: 400 });
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let body = '';
  let bytes = 0;
  let data;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 256) return new Response(null, { status: 413 });
      body += decoder.decode(value, { stream: true });
    }
    data = JSON.parse(body + decoder.decode());
  } catch { return new Response(null, { status: 400 }); }
  finally { reader.cancel().catch(() => {}); }
  if (!validReport(data)) return new Response(null, { status: 400 });

  const day = new Date().toISOString().slice(0, 10);
  const files = data.mp4 + data.gif + data.image;
  // One statement, so the daily budgets cannot be overrun by reports arriving together.
  const result = await env.DB.prepare(`UPDATE totals SET
    mp4 = mp4 + ?1, gif = gif + ?2, image = image + ?3, bytes = bytes + ?4,
    writes = CASE WHEN day = ?5 THEN writes + 1 ELSE 1 END,
    day_files = CASE WHEN day = ?5 THEN day_files + ?6 ELSE ?6 END,
    day_bytes = CASE WHEN day = ?5 THEN day_bytes + ?4 ELSE ?4 END,
    day = ?5
    WHERE id = 1 AND bytes <= 9007199254740991 - ?4
      AND (day <> ?5 OR (writes < ?7 AND day_files + ?6 <= ?8 AND day_bytes + ?4 <= ?9))`)
    .bind(data.mp4, data.gif, data.image, data.bytes, day, files, DAILY.reports, DAILY.files, DAILY.bytes).run();
  return empty(result.meta.changes ? 204 : 429);
}
