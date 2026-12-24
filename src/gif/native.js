// Browser-native GIF conversion. The browser's own (hardware) decoder supplies frames,
// a worker quantises and encodes them. Two frame sources:
//   webcodecs  exact and off the main thread, but browsers expose it only on HTTPS/localhost
//   video      a muted <video> played through a canvas; works on plain HTTP
export const webCodecsAvailable = () => typeof VideoDecoder === 'function' && typeof OffscreenCanvas === 'function';

const PLAYBACK_RATE = 2; // iOS may skip to keyframes above 2x
const MAX_QUEUE = 6;

function once(target, name, signal, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const settle = (action, value) => { clearTimeout(timer); target.removeEventListener(name, ok); target.removeEventListener('error', bad); signal.removeEventListener('abort', stop); action(value); };
    const ok = () => settle(resolve);
    const bad = () => settle(reject, new Error('The browser could not decode this video.'));
    const stop = () => settle(reject, new Error('Conversion cancelled.'));
    const timer = setTimeout(() => settle(reject, new Error(`The video decoder stopped responding (${name}).`)), timeoutMs);
    target.addEventListener(name, ok); target.addEventListener('error', bad); signal.addEventListener('abort', stop);
  });
}

async function feedFromVideo({ url, options, send, queue, signal, stats, seekOnly }) {
  const { width, height, fps, total, duration } = options;
  const video = document.createElement('video');
  Object.assign(video, { muted: true, playsInline: true, preload: 'auto', src: url });
  video.setAttribute('aria-hidden', 'true');
  video.className = 'gif-source'; // iOS only presents frames for elements that are in the page
  document.body.append(video);
  const canvas = document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  const context = canvas.getContext('2d', { willReadFrequently: true, alpha: false });
  let next = 0;
  const target = (index) => Math.min(index / fps, Math.max(0, duration - 0.001));
  const grab = () => {
    const began = performance.now();
    context.drawImage(video, 0, 0, width, height);
    const { data } = context.getImageData(0, 0, width, height);
    stats.readMs += performance.now() - began;
    return data;
  };
  const emit = (data) => { send(data, next); next += 1; };
  const drain = async () => { while (queue() >= MAX_QUEUE) { if (signal.aborted) throw new Error('Conversion cancelled.'); await new Promise((done) => setTimeout(done, 4)); } };
  const seekNext = async () => {
    await drain();
    // Aim inside the wanted frame, not at its edge.
    const time = Math.min(target(next) + 0.004, duration - 0.001);
    if (Math.abs(video.currentTime - time) > 0.0005) {
      const seeked = once(video, 'seeked', signal);
      const presented = video.requestVideoFrameCallback ? new Promise((done) => { video.requestVideoFrameCallback(done); setTimeout(done, 120); }) : null;
      video.currentTime = time;
      await seeked;
      await presented;
    }
    stats.seeks += 1;
    emit(grab());
  };

  // Resolves at the end, or early when frames were missed or playback is refused.
  const playThrough = () => new Promise((resolve, reject) => {
    let done = false;
    let timer;
    const end = (action, value) => { if (done) return; done = true; clearTimeout(timer); video.pause(); action(value); };
    const watchdog = () => { clearTimeout(timer); timer = setTimeout(() => end(resolve, 'stalled'), 1500); };
    const onFrame = async (_, { mediaTime }) => {
      if (done) return;
      if (signal.aborted) return end(reject, new Error('Conversion cancelled.'));
      watchdog();
      try {
        // A target is served by the first presented frame at or just past it. Half a
        // source frame of tolerance matches how the seek path rounds.
        const tolerance = 0.5 / fps;
        if (next < total && mediaTime >= target(next) - 0.002) {
          if (mediaTime > target(next) + tolerance + 0.02) { stats.misses += 1; return end(resolve, 'missed'); }
          emit(grab());
          if (queue() >= MAX_QUEUE) { video.pause(); await drain(); if (!done) await video.play(); }
        }
        if (next >= total) return end(resolve, 'complete');
        video.requestVideoFrameCallback(onFrame);
      } catch (error) { end(signal.aborted ? reject : resolve, signal.aborted ? error : 'refused'); }
    };
    video.addEventListener('ended', () => end(resolve, 'ended'), { once: true });
    video.requestVideoFrameCallback(onFrame);
    watchdog();
    video.playbackRate = PLAYBACK_RATE;
    video.play().catch(() => end(resolve, 'refused'));
  });

  try {
    if (video.readyState < 2) { const loaded = once(video, 'loadeddata', signal); video.load(); await loaded; }
    let sequential = !seekOnly && typeof video.requestVideoFrameCallback === 'function';
    while (next < total) {
      if (signal.aborted) throw new Error('Conversion cancelled.');
      await seekNext(); // also repairs whatever playback missed
      if (!sequential || next >= total) continue;
      const before = next;
      const outcome = await playThrough();
      // Playback that keeps failing is slower than stepping frame by frame.
      if (outcome === 'refused' || outcome === 'ended' || next - before < 4) sequential = false;
    }
  } finally {
    video.pause();
    video.removeAttribute('src');
    video.load();
    video.remove();
    canvas.width = 0;
  }
}

export function gifDimensions(videoWidth, videoHeight, width) {
  return { width, height: Math.max(1, Math.round(width * videoHeight / videoWidth)) };
}

// source: 'auto' | 'webcodecs' | 'video' | 'seek'
export async function convertNative({ blob, url, videoWidth, videoHeight, duration, width, fps, palette, dither, maxBytes, source = 'auto', signal, onProgress }) {
  const total = Math.max(1, Math.round(duration * fps));
  const options = { ...gifDimensions(videoWidth, videoHeight, width), fps, total, duration, palette, dither, maxBytes };
  const attempt = async (kind) => {
    const began = performance.now();
    const stats = { source: kind, readMs: 0, seeks: 0, misses: 0 };
    const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
    let sent = 0; let encoded = 0; let failure;
    const feed = new AbortController();
    const abort = () => feed.abort();
    signal.addEventListener('abort', abort);
    if (signal.aborted) abort();
    try {
      const result = new Promise((resolve, reject) => {
        const fail = (error) => { failure = error; feed.abort(); reject(error); };
        signal.addEventListener('abort', () => fail(new Error('Conversion cancelled.')), { once: true });
        worker.onerror = (event) => { event.preventDefault(); fail(new Error(event.message || 'The GIF worker could not start.')); };
        worker.onmessage = ({ data }) => {
          if (data.type === 'progress') { encoded = data.done; onProgress?.(data.done, data.total); }
          else if (data.type === 'done') resolve(data);
          else fail(Object.assign(new Error(data.message), { final: data.final }));
        };
      });
      result.catch(() => {}); // observed below; the feeder may reject first
      if (kind === 'webcodecs') worker.postMessage({ type: 'blob', blob, options });
      else {
        worker.postMessage({ type: 'start', options });
        await feedFromVideo({
          url, options, stats, signal: feed.signal, seekOnly: kind === 'seek', queue: () => sent - encoded,
          send(data, index) { sent += 1; worker.postMessage({ type: 'frame', rgba: data.buffer, index }, [data.buffer]); },
        }).catch((error) => { throw failure || error; });
        worker.postMessage({ type: 'finish' });
      }
      const { bytes, stats: inner } = await result;
      return { bytes, height: options.height, stats: { ...stats, ...inner, readMs: stats.readMs + inner.readMs, totalMs: performance.now() - began } };
    } finally {
      signal.removeEventListener('abort', abort);
      worker.terminate();
    }
  };
  // The frames are decoded in a worker, so ask here rather than leave it to fail there.
  if (source === 'webcodecs' && !webCodecsAvailable()) throw new Error('This browser has no WebCodecs.');
  if (source !== 'auto') return attempt(source);
  if (webCodecsAvailable()) {
    try { return await attempt('webcodecs'); }
    catch (error) { if (signal.aborted || error.final) throw error; }
  }
  return attempt('video');
}
