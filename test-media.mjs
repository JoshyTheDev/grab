import test from 'node:test';
import assert from 'node:assert/strict';
import { confirmSize, downloadMedia } from './src/media.js';
import { lookupPost } from './src/resolvers/index.js';
import { imageFormat } from './src/saving.js';

const post = { id: '1234567890123456789', attachment: 1 };
const mediaUrl = 'https://video.twimg.com/ext_tw_video/123/pu/vid/test.mp4';

function response(url, { status = 200, body = '{}', headers = {} } = {}) {
  const result = new Response(body, { status, headers: { 'content-type': 'application/json', ...headers } });
  Object.defineProperty(result, 'url', { value: url });
  return result;
}

function okMedia(url = mediaUrl, body = new Uint8Array([1, 2, 3, 4])) {
  return response(url, { body, headers: { 'content-type': 'video/mp4', 'content-length': String(body.byteLength) } });
}

function fakeStore(limit = 64) {
  const store = { kind: 'memory', limit, chunks: [], removed: 0, async write(chunk) { store.chunks.push(...chunk); }, async finish() { return new Blob([new Uint8Array(store.chunks)]); }, async remove() { store.removed += 1; } };
  return store;
}

// Sends the given bytes, then drops the connection unless they reach the promised length.
function partialMedia(url, bytes, { status = 200, length }) {
  const body = new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(bytes)); setTimeout(() => controller.error(new TypeError('dropped')), 5); } });
  return response(url, { status, body, headers: { 'content-type': 'video/mp4', 'content-length': String(length) } });
}

const metadata = (url) => response(url, { body: JSON.stringify({ mediaURLs: [mediaUrl] }) });

// What the page does: look the post up, then download the chosen file. FxTwitter is down
// here unless a test answers for it.
async function resolveAndDownload(target, { fetchImpl, resolverTimeoutMs, ...options }) {
  const fetching = async (url, init) => (url.includes('api.fxtwitter.com') ? response(url, { status: 500 }) : fetchImpl(url, init));
  const look = async () => (await lookupPost(target, { ...options, fetchImpl: fetching, timeoutMs: resolverTimeoutMs }))[target.attachment - 1].variants[0].url;
  return downloadMedia(await look(), { ...options, kind: 'video', fetchImpl: fetching, refresh: look });
}

const baseOptions = {
  signal: new AbortController().signal,
  resolverTimeoutMs: 1000,
  stallTimeoutMs: 1000,
  retryDelayMs: 1,
  maxMetadataBytes: 4096,
  openStore: async () => fakeStore(),
  onPhase() {},
};

test('downloads selected MP4 and reports byte progress', async () => {
  const calls = [];
  const progress = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    if (url.includes('api.vxtwitter.com')) return response(url, { body: JSON.stringify({ mediaURLs: [mediaUrl] }) });
    return okMedia(url);
  };
  const result = await resolveAndDownload(post, { ...baseOptions, fetchImpl, onProgress: (loaded, total) => progress.push([loaded, total]) });
  assert.equal(result.bytes, 4);
  assert.deepEqual(progress.at(-1), [4, 4]);
  assert.ok(calls.every(({ init }) => init.credentials === 'omit' && init.redirect === 'error'));
});

test('refreshes metadata once when the CDN says the media URL expired', async () => {
  let resolverCalls = 0;
  let mediaCalls = 0;
  let lastUrl;
  const secondUrl = 'https://video.twimg.com/renewed.mp4';
  const fetchImpl = async (url) => {
    if (url.includes('api.vxtwitter.com')) {
      resolverCalls += 1;
      return response(url, { body: JSON.stringify({ mediaURLs: [resolverCalls === 1 ? mediaUrl : secondUrl] }) });
    }
    mediaCalls += 1;
    lastUrl = url;
    return mediaCalls === 1 ? response(url, { status: 403, body: '' }) : okMedia(url);
  };
  const result = await resolveAndDownload(post, { ...baseOptions, fetchImpl });
  assert.equal(result.bytes, 4);
  assert.equal(resolverCalls, 2);
  assert.equal(mediaCalls, 2);
  assert.equal(lastUrl, secondUrl);
});

test('reports unavailable and malformed metadata without fetching media', async () => {
  let mediaCalls = 0;
  const unavailable = await resolveAndDownload(post, {
    ...baseOptions,
    fetchImpl: async (url) => response(url, { status: 404, body: '' }),
  }).catch((error) => error);
  assert.match(unavailable.message, /unavailable|not public/);

  const malformed = await resolveAndDownload(post, {
    ...baseOptions,
    fetchImpl: async (url) => {
      if (url.includes('api.vxtwitter.com')) return response(url, { body: JSON.stringify({ mediaURLs: 'bad' }) });
      mediaCalls += 1;
      return okMedia(url);
    },
  }).catch((error) => error);
  assert.match(malformed.message, /invalid media list/);
  assert.equal(mediaCalls, 0);

  const noVideos = await resolveAndDownload(post, {
    ...baseOptions,
    fetchImpl: async (url) => response(url, { body: JSON.stringify({ mediaURLs: [] }) }),
  }).catch((error) => error);
  assert.match(noVideos.message, /No photos, videos or GIFs/);
});

test('rejects unsafe resolver URLs before any media request', async () => {
  let mediaCalls = 0;
  await assert.rejects(resolveAndDownload(post, {
    ...baseOptions,
    fetchImpl: async (url) => {
      if (url.includes('api.vxtwitter.com')) return response(url, { body: JSON.stringify({ mediaURLs: ['https://127.0.0.1/private.mp4'] }) });
      mediaCalls += 1;
      return okMedia(url);
    },
  }), /trusted media servers/);
  assert.equal(mediaCalls, 0);
});

test('stops at the store limit even when the size is not announced, and removes the file', async () => {
  const store = fakeStore(3);
  const result = await resolveAndDownload(post, {
    ...baseOptions,
    openStore: async (total) => { assert.equal(total, null); return store; },
    fetchImpl: async (url) => url.includes('api.vxtwitter.com')
      ? metadata(url)
      : response(url, { body: new Uint8Array([1, 2, 3, 4]), headers: { 'content-type': 'video/mp4' } }),
  }).catch((error) => error);
  assert.equal(result.name, 'TooLargeError');
  assert.equal(result.mediaUrl, mediaUrl);
  assert.equal(store.removed, 1);
});

test('continues a dropped download from the last byte received', async () => {
  const ranges = [];
  const phases = [];
  const store = fakeStore();
  const result = await resolveAndDownload(post, {
    ...baseOptions,
    openStore: async () => store,
    onPhase: (phase) => phases.push(phase),
    fetchImpl: async (url, init) => {
      if (url.includes('api.vxtwitter.com')) return metadata(url);
      ranges.push(init.headers?.Range);
      if (ranges.length === 1) return partialMedia(url, [1, 2], { length: 5 });
      if (ranges.length === 2) return partialMedia(url, [3], { status: 206, length: 3 });
      return response(url, { status: 206, body: new Uint8Array([4, 5]), headers: { 'content-type': 'video/mp4', 'content-length': '2' } });
    },
  });
  assert.deepEqual(ranges, [undefined, 'bytes=2-', 'bytes=3-']);
  assert.deepEqual([...new Uint8Array(await result.blob.arrayBuffer())], [1, 2, 3, 4, 5]);
  assert.equal(phases.filter((phase) => phase === 'resume').length, 2);
  assert.equal(store.removed, 0);
});

test('never joins mismatched parts, and gives up after repeated drops', async () => {
  for (const [next, message, calls] of [
    [(url) => okMedia(url, new Uint8Array([1, 2, 3, 4, 5])), /would not continue/, 2],
    [(url) => response(url, { status: 206, body: new Uint8Array(3), headers: { 'content-type': 'video/mp4', 'content-length': '3', 'content-range': 'bytes 1-3/5' } }), /would not continue/, 2],
    [(url) => response(url, { status: 206, body: new Uint8Array(9), headers: { 'content-type': 'video/mp4', 'content-length': '9' } }), /would not continue/, 2],
    [() => { throw new TypeError('offline'); }, /Check your connection/, 6],
  ]) {
    const store = fakeStore();
    let count = 0;
    const error = await resolveAndDownload(post, {
      ...baseOptions,
      openStore: async () => store,
      fetchImpl: async (url) => {
        if (url.includes('api.vxtwitter.com')) return metadata(url);
        count += 1;
        return count === 1 ? partialMedia(url, [1, 2], { length: 5 }) : next(url);
      },
    }).catch((reason) => reason);
    assert.match(error.message, message);
    assert.equal(count, calls);
    assert.equal(store.removed, 1);
  }
});

test('maps resolver outages and cancellation to actionable errors', async () => {
  const outage = await resolveAndDownload(post, {
    ...baseOptions,
    fetchImpl: async () => { throw new TypeError('Failed to fetch'); },
  }).catch((error) => error);
  assert.match(outage.message, /Could not reach vxTwitter/);

  const controller = new AbortController();
  const interrupted = resolveAndDownload(post, {
    ...baseOptions,
    signal: controller.signal,
    fetchImpl: async (url, init) => {
      if (url.includes('api.vxtwitter.com')) return response(url, { body: JSON.stringify({ mediaURLs: [mediaUrl] }) });
      return new Promise((resolve, reject) => init.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true }));
    },
  });
  setTimeout(() => controller.abort(), 10);
  await assert.rejects(interrupted, /Request cancelled/);
});

test('retries one resolver server failure and rejects rate limits clearly', async () => {
  let resolverCalls = 0;
  const result = await resolveAndDownload(post, {
    ...baseOptions,
    fetchImpl: async (url) => {
      if (url.includes('api.vxtwitter.com')) {
        resolverCalls += 1;
        return resolverCalls === 1 ? response(url, { status: 503, body: '' }) : response(url, { body: JSON.stringify({ mediaURLs: [mediaUrl] }) });
      }
      return okMedia(url);
    },
  });
  assert.equal(result.bytes, 4);
  assert.equal(resolverCalls, 2);

  const limited = await resolveAndDownload(post, {
    ...baseOptions,
    fetchImpl: async (url) => response(url, { status: 429, body: '' }),
  }).catch((error) => error);
  assert.match(limited.message, /rate-limiting/);
});

test('times out a stalled video request and bounds oversized metadata', async () => {
  const timedOut = await resolveAndDownload(post, {
    ...baseOptions,
    stallTimeoutMs: 15,
    fetchImpl: async (url, init) => {
      if (url.includes('api.vxtwitter.com')) return response(url, { body: JSON.stringify({ mediaURLs: [mediaUrl] }) });
      return new Promise((resolve, reject) => init.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true }));
    },
  }).catch((error) => error);
  assert.match(timedOut.message, /download timed out/);

  const oversized = await resolveAndDownload(post, {
    ...baseOptions,
    maxMetadataBytes: 8,
    fetchImpl: async (url) => response(url, { body: JSON.stringify({ mediaURLs: [mediaUrl] }) }),
  }).catch((error) => error);
  assert.match(oversized.message, /metadata response is unexpectedly large/);
});

const fx = (all) => ({ code: 200, tweet: { media: { all } } });
const lookup = (answers, target = post) => {
  const asked = [];
  const fetchImpl = async (url) => {
    const service = url.includes('fxtwitter') ? 'fx' : 'vx';
    asked.push(service);
    const answer = answers[service];
    return typeof answer === 'number' ? response(url, { status: answer }) : response(url, { body: JSON.stringify(answer) });
  };
  return lookupPost(target, { fetchImpl, timeoutMs: 1000, maxMetadataBytes: 65536 }).then((items) => ({ items, asked }), (error) => ({ error, asked }));
};

test('reads every media type and variant, and asks the second service only when needed', async () => {
  const mp4 = (size) => ({ url: `https://video.twimg.com/ext/pu/vid/avc1/${size}/a.mp4`, bitrate: 1000, content_type: 'video/mp4' });
  const media = [
    { type: 'photo', url: 'https://pbs.twimg.com/media/A.jpg', width: 10, height: 20 },
    { type: 'video', url: mp4('1280x720').url, duration: 4, variants: [mp4('480x270'), { url: 'https://video.twimg.com/a.m3u8', content_type: 'application/x-mpegURL' }, mp4('1280x720')] },
    { type: 'gif', url: 'https://video.twimg.com/tweet_video/a.mp4', variants: [] },
    { type: 'poll' },
  ];
  const { items, asked } = await lookup({ fx: fx(media) });
  assert.deepEqual(asked, ['fx']);
  assert.deepEqual(items.map(({ type, variants }) => [type, variants.length]), [['photo', 1], ['video', 2], ['gif', 1]]);
  assert.equal(items[0].variants[0].url, 'https://pbs.twimg.com/media/A.jpg?name=orig');
  assert.equal(items[1].variants[0].height, 720);

  const vx = { mediaURLs: [mediaUrl, 'https://pbs.twimg.com/media/B.png'], media_extended: [{ type: 'gif' }, { type: 'image' }] };
  for (const broken of [500, 404, { code: 404 }]) {
    const fallback = await lookup({ fx: broken, vx });
    assert.deepEqual(fallback.asked, ['fx', 'vx']);
    assert.deepEqual(fallback.items.map(({ type }) => type), ['gif', 'photo']);
  }
});

test('explains private, empty and missing attachments', async () => {
  const locked = await lookup({ fx: { code: 401 } });
  assert.match(locked.error.message, /private/);
  assert.deepEqual(locked.asked, ['fx']);
  assert.match((await lookup({ fx: fx([]) })).error.message, /No photos, videos or GIFs/);
  assert.match((await lookup({ fx: fx([{ type: 'photo', url: 'https://pbs.twimg.com/media/A.jpg' }]) }, { ...post, attachment: 3 })).error.message, /Attachment 3 was not found. This post has 1/);
  assert.match((await lookup({ fx: 404, vx: 503 })).error.message, /unavailable, is not public/);
});

test('images come only from the image server, as images', async () => {
  const url = 'https://pbs.twimg.com/media/A.jpg?name=orig';
  const get = (address, type) => downloadMedia(address, { ...baseOptions, kind: 'image', fetchImpl: async (requested) => response(requested, { body: new Uint8Array(4), headers: { 'content-type': type } }) });
  assert.equal((await get(url, 'image/jpeg')).bytes, 4);
  await assert.rejects(get(url, 'text/html'), /did not return an image/);
  await assert.rejects(get(mediaUrl, 'image/jpeg'), /trusted media servers/);
});

test('image extensions follow the file contents', () => {
  const bytes = (...parts) => Uint8Array.from(parts.flatMap((part) => (typeof part === 'string' ? [...part].map((c) => c.charCodeAt(0)) : part)));
  assert.equal(imageFormat(bytes([0xff, 0xd8, 0xff, 0xe0])).extension, 'jpg');
  assert.equal(imageFormat(bytes([0x89], 'PNG')).extension, 'png');
  assert.equal(imageFormat(bytes('RIFF', [1, 2, 3, 4], 'WEBP')).extension, 'webp');
  assert.equal(imageFormat(bytes('<html>')), null);
});

test('exact sizes come from a HEAD request, and unknown ones stay unknown', async () => {
  const head = (reply) => confirmSize(mediaUrl, { fetchImpl: async (url, init) => { assert.equal(init.method, 'HEAD'); return reply(url); } });
  assert.equal(await head((url) => response(url, { body: null, headers: { 'content-length': '1728081' } })), 1728081);
  assert.equal(await head((url) => response(url, { body: null })), null);
  assert.equal(await head((url) => response(url, { status: 403 })), null);
  assert.equal(await head(() => { throw new TypeError('offline'); }), null);
});

test('ignores nested and self quotes and skips playlist-only broadcasts', async () => {
  const photo = { type: 'photo', url: 'https://pbs.twimg.com/media/a.jpg' };
  const playlist = { type: 'video', url: 'https://video.twimg.com/replay/index.m3u8' };
  const options = { ...baseOptions, timeoutMs: 1000 };
  const lookup = (tweet) => lookupPost(post, {
    ...options,
    fetchImpl: async (url) => response(url, { body: JSON.stringify({ code: 200, tweet }) }),
  });
  const result = await lookup({ media: { all: [playlist] }, quote: {
    id: '456', media: { all: [photo] }, quote: { id: '789', media: { all: [photo] } },
  } });
  assert.deepEqual(result.map(({ type, sourceId }) => [type, sourceId]), [['photo', '456']]);
  await assert.rejects(lookup({ quote: { id: post.id, media: { all: [photo] } } }), /No photos/);
});

test('rejects a partial CDN response to a fresh request', async () => {
  await assert.rejects(downloadMedia(mediaUrl, {
    ...baseOptions, kind: 'video',
    fetchImpl: async (url) => response(url, {
      status: 206, body: new Uint8Array([1, 2, 3]),
      headers: { 'content-type': 'video/mp4', 'content-range': 'bytes 5-7/8' },
    }),
  }), /partial file without a resume request/);
});

test('rejects a resolver variant list large enough to fan out CDN probes', async () => {
  const { resolveFxTwitter } = await import('./src/resolvers/fxtwitter.js');
  const variants = Array.from({ length: 33 }, (_, i) => ({
    content_type: 'video/mp4', url: `https://video.twimg.com/${100 + i}x720/test.mp4`,
  }));
  await assert.rejects(resolveFxTwitter(post, {
    timeoutMs: 1000, maxMetadataBytes: 16384,
    fetchImpl: async () => Response.json({ code: 200, tweet: { media: { all: [{ type: 'video', variants }] } } }),
  }), /too many media variants/);
});
