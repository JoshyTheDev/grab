import { GifWriter, frameDelay } from './encoder.js';

let writer;
let job;
let timing;

function start(options, width, height) {
  job = options;
  timing = { decodeMs: 0, readMs: 0, encodeMs: 0 };
  writer = new GifWriter(width, height, options);
}

function encode(rgba, index) {
  const began = performance.now();
  writer.add(rgba, frameDelay(index, job.fps));
  timing.encodeMs += performance.now() - began;
  if (writer.size > job.maxBytes) throw Object.assign(new Error(`GIF output exceeds the configured ${Math.floor(job.maxBytes / 1048576)} MiB limit. Use a smaller width, lower FPS or shorter clip.`), { final: true });
  postMessage({ type: 'progress', done: index + 1, total: job.total });
}

function finish() {
  const bytes = writer.finish();
  postMessage({ type: 'done', bytes, stats: { ...timing, frames: writer.frames, palettes: writer.palettes } }, [bytes.buffer]);
}

// Decodes once, in order, and hands over the frame on screen at each requested time.
// The decoder is flushed only at the very end: WebKit repeats stale pictures when it is
// fed again after a flush without a reset, which is what sample helpers do at keyframes.
async function framesAt(sink, config, times, use) {
  let held; let next = 0; let failure;
  const emitHeld = () => { use(held, next); next += 1; };
  const decoder = new VideoDecoder({
    output(frame) {
      try {
        if (failure || next >= times.length) { frame.close(); return; }
        const time = frame.timestamp / 1e6;
        while (held && next < times.length && times[next] < time) emitHeld();
        held?.close();
        held = frame;
      } catch (error) { failure = error; if (held !== frame) frame.close(); }
    },
    error(error) { failure ||= error; },
  });
  try {
    decoder.configure(config);
    for await (const packet of sink.packets()) {
      if (failure || next >= times.length) break;
      decoder.decode(packet.toEncodedVideoChunk());
      while (!failure && decoder.decodeQueueSize > 4) await new Promise((done) => { setTimeout(done, 2); });
    }
    if (!failure && next < times.length) await decoder.flush();
    if (failure) throw failure;
    if (!held) throw new Error('A video frame could not be decoded.');
    while (next < times.length) emitHeld();
  } finally {
    held?.close();
    if (decoder.state !== 'closed') decoder.close();
  }
}

async function decodeBlob(blob, options) {
  const { FORMATS, BlobSource, Input, EncodedPacketSink } = await import('./demux.js');
  const input = new Input({ source: new BlobSource(blob), formats: FORMATS });
  const track = await input.getPrimaryVideoTrack();
  const config = await track?.getDecoderConfig();
  // drawImage ignores container rotation; the <video> route applies it.
  if (!config || track.rotation || !(await VideoDecoder.isConfigSupported(config)).supported) throw new Error('WebCodecs cannot decode this video.');
  const { width, height } = options;
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext('2d', { willReadFrequently: true, alpha: false });
  const sink = new EncodedPacketSink(track);
  const origin = await track.getFirstTimestamp();
  start(options, width, height);

  const read = (frame) => {
    const began = performance.now();
    context.drawImage(frame, 0, 0, width, height);
    const { data } = context.getImageData(0, 0, width, height);
    timing.readMs += performance.now() - began;
    return data;
  };
  const began = performance.now();
  if (options.palette === 'global') {
    const frames = [];
    await framesAt(sink, config, Array.from({ length: 8 }, (_, i) => origin + (i + 0.5) * options.duration / 8), (frame) => frames.push(read(frame)));
    writer.prime(frames);
  }
  await framesAt(sink, config, Array.from({ length: options.total }, (_, i) => origin + i / options.fps + 1e-4), (frame, index) => encode(read(frame), index));
  // Decoding overlaps the other stages, so this is the time spent waiting for it.
  timing.decodeMs = performance.now() - began - timing.readMs - timing.encodeMs;
  finish();
}

const handlers = {
  blob: ({ blob, options }) => decodeBlob(blob, options),
  start: ({ options }) => start(options, options.width, options.height),
  frame: ({ rgba, index }) => encode(new Uint8ClampedArray(rgba), index),
  finish,
};
onmessage = async ({ data }) => {
  try { await handlers[data.type](data); }
  catch (error) { postMessage({ type: 'error', message: String(error?.message || error), final: Boolean(error?.final) }); }
};
