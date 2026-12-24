function positiveNumber(value, fallback, max = Number.MAX_SAFE_INTEGER) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.min(number, max) : fallback;
}

// Only a file on this site or a real iCloud Shortcuts link; anything else hides the section.
export function shortcutUrl(value) {
  return /^(\/[\w-]+\.shortcut|https:\/\/www\.icloud\.com\/shortcuts\/[0-9a-f]{32})$/.test(value || '') ? value : '';
}

const env = import.meta.env || {};
export const CONFIG = Object.freeze({
  maxGifSourceSeconds: positiveNumber(env.VITE_XGRAB_MAX_GIF_SOURCE_SECONDS, 300, 1800),
  maxGifOutputBytes: positiveNumber(env.VITE_XGRAB_MAX_GIF_MIB, 32, 128) * 1048576,
  maxGifWidth: positiveNumber(env.VITE_XGRAB_MAX_GIF_WIDTH, 720, 1280),
  maxGifFps: positiveNumber(env.VITE_XGRAB_MAX_GIF_FPS, 15, 30),
  // Native GIF posts keep their own size and speed up to these.
  maxOriginalGifWidth: 1280,
  maxOriginalGifFps: 50,
  // Downloaded files kept so that switching back is instant; the oldest go first.
  maxKeptBytes: 1024 * 1048576,
  workingMemoryMiB: positiveNumber(env.VITE_XGRAB_WORKING_MEMORY_MIB, 768, 2048),
  wasmMemoryReserveMiB: positiveNumber(env.VITE_XGRAB_WASM_MEMORY_ESTIMATE_MIB, 256, 1024),
  resolverTimeoutMs: positiveNumber(env.VITE_XGRAB_RESOLVER_TIMEOUT_MS, 15000, 60000),
  stallTimeoutMs: positiveNumber(env.VITE_XGRAB_STALL_TIMEOUT_MS, 30000, 300000),
  mediaTimeoutMs: positiveNumber(env.VITE_XGRAB_MEDIA_TIMEOUT_MS, 120000, 600000),
  maxMetadataBytes: 2 * 1048576,
  shortcutUrl: shortcutUrl(env.VITE_XGRAB_SHORTCUT_URL),
});

export function effectiveMemoryBudgetMiB(deviceMemoryGiB) {
  if (!Number.isFinite(deviceMemoryGiB) || deviceMemoryGiB <= 0) return CONFIG.workingMemoryMiB;
  return Math.min(CONFIG.workingMemoryMiB, Math.max(192, Math.floor(deviceMemoryGiB * 256)));
}

// Largest video kept when there is no disk storage. Measured cost in memory: about twice
// the video's size in WebKit, once in Chromium and Firefox.
export const memoryVideoLimit = (deviceMemoryGiB) => effectiveMemoryBudgetMiB(deviceMemoryGiB) * 1048576 / 2;

// iOS copies a shared file into memory three times (two buffers in the page and one sent
// to the share sheet), so larger videos are downloaded instead, straight from disk.
export const shareLimit = (deviceMemoryGiB) => effectiveMemoryBudgetMiB(deviceMemoryGiB) * 1048576 / 3;

// WebKit on Linux goes on compiling FFmpeg's WebAssembly after a conversion and takes over
// 16 GB, until the tab is killed. Ending the FFmpeg worker does not stop it.
export function ffmpegExhaustsMemory(userAgent) {
  return /\(X11;[^)]*Linux/.test(userAgent) && /AppleWebKit\//.test(userAgent) && !/Chrom(e|ium)\//.test(userAgent);
}

export function estimatedConversionMiB(inputBytes) {
  const inputMiB = inputBytes / 1048576;
  // Account for the kept input Blob, an FFmpeg input copy, a WASM filesystem
  // copy, the core's approximate heap reserve, and the bounded output Blob.
  return Math.ceil(inputMiB * 3 + CONFIG.wasmMemoryReserveMiB + CONFIG.maxGifOutputBytes / 1048576);
}
