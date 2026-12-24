import { IMAGE_HOST, VIDEO_HOST, validateMediaUrl } from './security.js';
import { TooLargeError } from './storage.js';

const cancelled = () => new Error('Request cancelled. No partial file was kept.');
const MAX_RETRIES = 5;
const KINDS = {
  video: { host: VIDEO_HOST, types: ['video/mp4', 'application/octet-stream', 'video/x-m4v'], expected: 'an MP4 video' },
  image: { host: IMAGE_HOST, types: ['image/jpeg', 'image/png', 'image/webp', 'image/gif'], expected: 'an image' },
};

function pause(ms, signal) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
  });
}

function checkResponse(response, kind) {
  const { host, types, expected } = KINDS[kind];
  if (response.type === 'opaque') throw new Error('The X CDN response is opaque because browser CORS access is disabled.');
  if (!response.url || validateMediaUrl(response.url, host).hostname !== host) {
    throw new Error('The X CDN redirected to an untrusted destination.');
  }
  const contentType = (response.headers.get('content-type') || '').split(';', 1)[0].trim().toLowerCase();
  if (!types.includes(contentType)) {
    throw new Error(`The X CDN did not return ${expected}. The post may have changed or the link may have expired.`);
  }
  if (!response.body) throw new Error('The X CDN returned an empty response.');
}

// Streams the file into a store chunk by chunk. There is no overall time limit, only a
// stall limit, and a dropped connection continues from the last byte received.
async function downloadCandidate(url, { kind, fetchImpl, signal, stallTimeoutMs, retryDelayMs = 500, openStore, onProgress, onPhase }) {
  const trustedUrl = validateMediaUrl(url, KINDS[kind].host);
  let store;
  let received = 0;
  let total = null;
  let failures = 0;
  try {
    while (true) {
      const controller = new AbortController();
      const onAbort = () => controller.abort();
      signal?.addEventListener('abort', onAbort, { once: true });
      if (signal?.aborted) onAbort();
      let stalled = false;
      let timer;
      const alive = () => { clearTimeout(timer); timer = setTimeout(() => { stalled = true; controller.abort(); }, stallTimeoutMs); };
      const resumedAt = received;
      let reader;
      let fatal = false; // set around our own checks and storage; only network failures are retried
      try {
        alive();
        const response = await fetchImpl(trustedUrl.href, {
          credentials: 'omit', mode: 'cors', redirect: 'error', referrerPolicy: 'no-referrer', cache: 'no-store', signal: controller.signal,
          ...(received ? { headers: { Range: `bytes=${received}-` } } : {}),
        });
        if (!response.ok) {
          if (!received) return { status: response.status };
          throw new Error(`The X media server returned HTTP ${response.status}.`);
        }
        fatal = true;
        checkResponse(response, kind);
        if (!received && response.status !== 200) {
          throw new Error('X returned a partial file without a resume request. Try again.');
        }
        const rawLength = response.headers.get('content-length');
        const length = rawLength && /^\d+$/.test(rawLength) ? Number(rawLength) : null;
        const rawRange = response.headers.get('content-range');
        const range = rawRange?.match(/^bytes (\d+)-(\d+)\/(\d+|\*)$/i);
        const wrongRange = rawRange && (!range || Number(range[1]) !== received ||
          Number(range[2]) < received || (length !== null && Number(range[2]) - received + 1 !== length) ||
          (total !== null && range[3] !== '*' && Number(range[3]) !== total));
        if (received && (response.status !== 206 || wrongRange || (total !== null && length !== null && length !== total - received))) {
          throw new Error('The connection dropped and X would not continue the download. Try again.');
        }
        if (!store) {
          total = length;
          store = await openStore(total);
        }
        reader = response.body.getReader();
        while (true) {
          fatal = false;
          const { done, value } = await reader.read();
          fatal = true;
          if (done) break;
          alive();
          received += value.byteLength;
          if (total !== null && received > total) throw new Error('X sent more data than expected. Try again.');
          if (received > store.limit) throw new TooLargeError(total, store.limit, store.kind === 'disk');
          await store.write(value);
          onProgress?.(received, total);
        }
        if (total !== null && received < total) { fatal = false; throw new TypeError('The connection closed early.'); }
        if (received === 0) throw new Error('The X CDN returned an empty file.');
        const blob = await store.finish();
        if (signal?.aborted) throw cancelled();
        return { blob, bytes: received, store };
      } catch (error) {
        if (signal?.aborted) throw cancelled();
        if (fatal) throw error?.name === 'QuotaExceededError' ? new Error('There is not enough free space for this file. Free up some space and try again.') : error;
        failures = received > resumedAt ? 1 : failures + 1;
        if (!received || failures > MAX_RETRIES) {
          if (stalled) throw new Error('The download timed out. Check your connection and try again.');
          if (error instanceof TypeError) throw new Error('Could not download it from X. Check your connection or content blocker, then try again.');
          throw error;
        }
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        controller.abort();
        reader?.cancel().catch(() => {});
      }
      onPhase?.('resume');
      await pause(retryDelayMs * 2 ** (failures - 1), signal);
      if (signal?.aborted) throw cancelled();
    }
  } catch (error) {
    await store?.remove();
    error.mediaUrl = trustedUrl.href;
    throw error;
  }
}

// refresh() looks the post up again and returns a new address, for links that have expired.
export async function downloadMedia(url, { refresh, ...options }) {
  let result = await downloadCandidate(url, options);
  if (result.status && [401, 403, 404, 410].includes(result.status)) {
    options.onPhase?.('refresh');
    result = await downloadCandidate(await refresh(), options);
  }
  if (result.status) {
    if (result.status === 429) throw new Error('The X media server is rate-limiting requests. Wait a little and try again.');
    if ([401, 403, 404, 410].includes(result.status)) throw new Error('X no longer serves this file. The post may be unavailable, access-restricted, or the media may have expired.');
    if (result.status >= 500) throw new Error('The X media server is temporarily unavailable. Try again later.');
    throw new Error(`The X media server returned HTTP ${result.status}.`);
  }
  return result;
}

// Asks X for a file's exact size without downloading it. Returns null when X does not say.
export async function confirmSize(url, { fetchImpl, signal }) {
  try {
    const response = await fetchImpl(validateMediaUrl(url).href, { method: 'HEAD', credentials: 'omit', mode: 'cors', redirect: 'error', referrerPolicy: 'no-referrer', signal });
    return response.ok ? Number(response.headers.get('content-length')) || null : null;
  } catch { return null; }
}
