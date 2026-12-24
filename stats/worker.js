const ORIGIN = 'https://grab.astronode.net';
const keys = ['mp4', 'gif', 'image', 'bytes'];
export function validReport(data) {
  if (!data || typeof data !== 'object' || Object.keys(data).length !== keys.length ||
      !keys.every((key) => Number.isSafeInteger(data[key]) && data[key] >= 0)) return false;
  const files = data.mp4 + data.gif + data.image;
  return files > 0 && files <= 20 && data.bytes >= files && data.bytes <= 2 ** 30;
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
  if (!ip || !(await env.RATE.limit({ key: `${request.method}:${ip}` })).success) return empty(429);
  if (reading) {
    const row = await env.DB.prepare('SELECT mp4, gif, image, bytes FROM totals WHERE id = 1').first();
    return row ? Response.json(row, { headers: { 'Cache-Control': 'public, max-age=60', 'X-Content-Type-Options': 'nosniff' } }) : empty(503);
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
  const result = await env.DB.prepare(`UPDATE totals SET
    mp4 = mp4 + ?, gif = gif + ?, image = image + ?, bytes = bytes + ?,
    writes = CASE WHEN day = ? THEN writes + 1 ELSE 1 END, day = ?
    WHERE id = 1 AND (day <> ? OR writes < 20000) AND bytes <= 9007199254740991 - ?`)
    .bind(data.mp4, data.gif, data.image, data.bytes, day, day, day, data.bytes).run();
  return empty(result.meta.changes ? 204 : 429);
}
