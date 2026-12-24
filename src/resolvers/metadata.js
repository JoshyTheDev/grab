// Shared by the metadata services: one bounded, anonymous JSON request.
function timedController(parentSignal, timeoutMs) {
  const controller = new AbortController();
  const onParentAbort = () => controller.abort(parentSignal.reason || new DOMException('Cancelled', 'AbortError'));
  if (parentSignal?.aborted) onParentAbort();
  else parentSignal?.addEventListener('abort', onParentAbort, { once: true });
  const timeoutId = setTimeout(() => controller.abort(new DOMException('Timed out', 'TimeoutError')), timeoutMs);
  return {
    signal: controller.signal,
    dispose() {
      clearTimeout(timeoutId);
      parentSignal?.removeEventListener('abort', onParentAbort);
    },
  };
}

async function readBoundedJson(response, maxBytes, signal) {
  if (!response.body) throw new Error('The public metadata service returned an empty response.');
  const reader = response.body.getReader();
  const chunks = [];
  let received = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.byteLength;
      if (received > maxBytes) {
        await reader.cancel();
        throw new Error('The public metadata response is unexpectedly large.');
      }
      chunks.push(value);
    }
  } finally {
    try { reader.releaseLock(); } catch { /* stream already released */ }
  }
  if (signal.aborted) throw signal.reason || new Error('Metadata request cancelled.');
  const bytes = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
  catch { throw new Error('The public metadata service did not return valid JSON.'); }
}

export const unavailable = () => Object.assign(new Error('That post is unavailable, is not public, or has no public media.'), { unavailable: true });

function statusError(status) {
  if (status === 401 || status === 404) return unavailable();
  if (status === 429) return new Error('The public metadata service is rate-limiting requests. Wait a little and try again.');
  if (status >= 500) return new Error('The public metadata service is temporarily unavailable. Try again later.');
  return new Error(`The public metadata service returned HTTP ${status}.`);
}

export async function fetchMetadata(url, { service, attempts, fetchImpl, signal, timeoutMs, maxMetadataBytes }) {
  for (let attempt = 1; ; attempt += 1) {
    const timed = timedController(signal, timeoutMs);
    try {
      const response = await fetchImpl(url, {
        credentials: 'omit', mode: 'cors', redirect: 'error', referrerPolicy: 'no-referrer', signal: timed.signal,
      });
      if (response.ok) return await readBoundedJson(response, maxMetadataBytes, timed.signal);
      if (response.status < 500 || attempt >= attempts) throw statusError(response.status);
    } catch (error) {
      if (signal?.aborted) throw new Error('Request cancelled. No partial file was kept.');
      if (timed.signal.aborted) throw new Error('The metadata request timed out. Check your connection and try again.');
      if (!(error instanceof TypeError)) throw error;
      if (attempt >= attempts) throw new Error(`Could not reach ${service} to look up the post. Check your connection or content blocker, then try again.`);
    } finally {
      timed.dispose();
    }
  }
}
