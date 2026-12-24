import { attribute } from './attribution.js';
import { recordExport, reportExports } from './activity.js';
import { pulse, showProgress, showState } from './design.js';
import { CONFIG, effectiveMemoryBudgetMiB, estimatedConversionMiB, memoryVideoLimit, shareLimit, ffmpegExhaustsMemory } from './config.js';
import { convertNative } from './gif/native.js';
import { confirmSize, downloadMedia } from './media.js';
import { lookupPost } from './resolvers/index.js';
import { canShareFiles, downloadBlob, imageFormat, isIOS, isIOSInAppBrowser, shareFiles } from './saving.js';
import { parseXPost, resolutionLabel, safeFilename } from './security.js';
import { availableDisk, clearAbandoned, openStore } from './storage.js';

const byId = (id) => document.getElementById(id);
const form = byId('post-form');
const input = byId('post-url');
const primaryButton = byId('primary');
const mediaEl = byId('media');
const choicesEl = byId('choices');
const attachmentsEl = byId('attachments');
const attachmentList = byId('attachment-list');
const formatsEl = byId('formats');
const qualityRow = byId('quality-row');
const qualityInput = byId('quality');
const cancelButton = byId('cancel');
const cdnLink = byId('cdn-link');
const cdnHelp = byId('cdn-help');
const downloadHelp = byId('download-help');
const mp4Mode = byId('mp4-mode');
const gifMode = byId('gif-mode');
const gifOptions = byId('gif-options');
const presetInput = byId('preset');
const widthInput = byId('width');
const fpsInput = byId('fps');
const statusEl = byId('status');
const detailsEl = byId('details');
const resultEl = byId('result');
const progress = byId('progress');
const preview = byId('preview');
const picture = byId('picture');
const diagnosticsPanel = byId('diagnostics');
const diagnosticLog = byId('diagnostic-log');
const benchmarkButton = byId('benchmark-gif');
const diagnosticMode = location.hostname !== 'grab.astronode.net' && new URLSearchParams(location.search).has('diagnostics');
const diagnosticEvents = [];
// ?engine=ffmpeg skips the native converter; ?engine=webcodecs|video|seek forces one native route.
const engineChoice = new URLSearchParams(location.search).get('engine') || 'auto';

function diagnose(stage, data = {}) {
  if (!diagnosticMode) return;
  const event = { at: new Date().toISOString(), elapsedMs: Math.round(performance.now()), stage, ...data };
  diagnosticEvents.push(event);
  if (diagnosticEvents.length > 300) diagnosticEvents.shift();
  diagnosticLog.textContent = diagnosticEvents.map((item) => `${item.elapsedMs}ms ${item.stage}${Object.keys(item).length > 3 ? ` · ${JSON.stringify(Object.fromEntries(Object.entries(item).filter(([key]) => !['at', 'elapsedMs', 'stage'].includes(key))))}` : ''}`).join('\n');
  diagnosticLog.scrollTop = diagnosticLog.scrollHeight;
}

function errorInfo(error) {
  return { name: error?.name || typeof error, message: String(error?.message || error).slice(0, 1200) };
}

if (diagnosticMode) {
  diagnosticsPanel.hidden = false;
  const capabilities = {
    secureContext: window.isSecureContext,
    crossOriginIsolated: window.crossOriginIsolated,
    wasm: typeof WebAssembly === 'object',
    wasmInstantiate: typeof WebAssembly?.instantiate === 'function',
    worker: typeof Worker === 'function',
    decompressionStream: typeof DecompressionStream === 'function',
    userAgent: navigator.userAgent,
    webShare: typeof navigator.share === 'function',
    inAppBrowser: isIOSInAppBrowser(),
    wasmValidation: typeof WebAssembly === 'object' && WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0])),
  };
  if (typeof navigator.deviceMemory === 'number') capabilities.deviceMemoryGiB = navigator.deviceMemory;
  diagnose('diagnostics-start', capabilities);
  window.addEventListener('error', (event) => diagnose('window-error', { ...errorInfo(event.error || event.message), source: event.filename ? new URL(event.filename).pathname : undefined, line: event.lineno }));
  window.addEventListener('unhandledrejection', (event) => diagnose('unhandled-rejection', errorInfo(event.reason)));
  byId('save-diagnostics').addEventListener('click', () => {
    const report = { app: 'Grab diagnostics', capturedAt: new Date().toISOString(), capabilities, events: diagnosticEvents };
    const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' }));
    const link = document.createElement('a'); link.href = url; link.download = 'grab-gif-diagnostics.json'; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
  byId('clear-diagnostics').addEventListener('click', () => { diagnosticEvents.length = 0; diagnose('diagnostics-cleared'); });
} else {
  diagnosticsPanel.remove();
}

let activeOperation = null;
let selectedFormat = 'mp4';
const ORDERED = '=dither=bayer:bayer_scale=5:diff_mode=rectangle';
const GIF_PRESETS = Object.freeze({
  // Error-diffusion dithering is the slowest stage by far (scripts/bench-gif.mjs), so only High uses it.
  fast: { width: 360, fps: 8, paletteFps: 1, scale: 'bilinear', use: ORDERED, decoder: ['-skip_loop_filter', 'all'] },
  balanced: { width: 480, fps: 12, paletteFps: 2, scale: 'lanczos', use: ORDERED, decoder: [] },
  high: { width: 720, fps: 15, paletteFps: 0, scale: 'lanczos', use: '', decoder: [] },
});
const ALL = 'all'; // selected instead of an index when every photo is wanted
let items = []; // what the post contains, from the lookup
let selected = 0;
let post = null;
let quality = 0; // index into the selected video's variants, best first
let downloads = []; // files fetched so far: { key, blob, store, url, ... }, oldest first
let outputBlobUrl = '';
let outputBlob = null;
let attributedOutput = null;
let outputCaption = '';
let failedUrl = '';
let downloadUrl = '';
const retiredDownloads = new Map();
let loadedLink = '';
let exported = false; // the current choice has been handed to the browser or share sheet
let lookupController = new AbortController();
const ios = isIOS();

// 'working' shows progress; 'notice' and 'error' show text; 'idle' and 'ready' are only
// announced to screen readers, because the preview and button already say it.
function setState(message, state = 'idle', percent = null) {
  statusEl.textContent = message;
  for (const name of ['working', 'notice', 'error']) resultEl.classList.toggle(name, state === name);
  progress.hidden = state !== 'working';
  if (typeof percent === 'number') progress.value = Math.max(0, Math.min(100, percent));
  else progress.removeAttribute('value');
  showProgress(state === 'working' ? percent : null);
  if (state === 'error') pulse('error');
}

function setBusy(busy) {
  const active = document.activeElement;
  form.classList.toggle('busy', busy);
  if (busy) byId('new-link').hidden = true;
  primaryButton.hidden = busy;
  cancelButton.hidden = !busy;
  for (const control of [mp4Mode, gifMode, qualityInput, presetInput, widthInput, fpsInput, ...attachmentList.children]) control.disabled = busy;
  if (benchmarkButton) benchmarkButton.disabled = busy || !videoFile();
  // The two buttons share one place, so keyboard focus follows.
  if (busy && active === primaryButton) cancelButton.focus({ preventScroll: true });
  if (!busy && active === cancelButton) primaryButton.focus({ preventScroll: true });
}

const megabytes = (bytes) => `${(bytes / 1e6).toFixed(1)} MB`;

function duration(value) {
  const seconds = Math.max(1, Math.round(value));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

const item = () => items[selected];
const photoIndexes = () => items.flatMap((entry, index) => (entry.type === 'photo' ? [index] : []));
const find = (index, variant) => downloads.find((file) => file.key === `${index}:${variant}`);

// A GIF is at most 720 pixels wide, so an ordinary video is fetched for it at the smallest
// size that still leaves half as much again to scale down from.
function gifVariants() {
  const wanted = Number(widthInput.value) * 1.5;
  const enough = item().variants.flatMap((variant, index) => (index === 0 || variant.width >= wanted ? [index] : []));
  return enough.reverse();
}

// The downloaded video behind the current choice, if there is one.
function videoFile() {
  if (selected === ALL || !item() || item().type === 'photo') return null;
  if (selectedFormat === 'mp4') return find(selected, quality) || null;
  return gifVariants().map((variant) => find(selected, variant)).find(Boolean) || null;
}

// Everything the primary button would save, or null while something is still missing.
function readyFiles() {
  if (selected === ALL) {
    const files = photoIndexes().map((index) => find(index, 0));
    return files.every(Boolean) ? files : null;
  }
  if (!item()) return null;
  if (item().type === 'photo') return find(selected, 0) ? [find(selected, 0)] : null;
  if (selectedFormat === 'gif') return outputBlob ? [{ blob: outputBlob, attributed: attributedOutput, url: outputBlobUrl, name: fileName(selected, 'gif'), type: 'image/gif' }] : null;
  return videoFile() ? [videoFile()] : null;
}

function fileName(index, extension) {
  return safeFilename(items.length > 1 ? `grab-${post.id}-${index + 1}` : `grab-${post.id}`, extension);
}

function sizeText(variant) {
  if (variant.bytes) return megabytes(variant.bytes);
  const seconds = item().duration;
  return variant.bitrate && seconds ? `about ${megabytes(variant.bitrate * seconds / 8)}` : '';
}

function caption() {
  if (selected === ALL) {
    const files = readyFiles();
    return files ? `${files.length} images, ${megabytes(files.reduce((sum, file) => sum + file.blob.size, 0))}` : '';
  }
  if (!item()) return '';
  if (selectedFormat === 'gif' && item().type !== 'photo' && outputBlob) return outputCaption;
  const variant = item().variants[quality] || item().variants[0];
  const file = item().type === 'photo' ? find(selected, 0) : videoFile();
  const { width, height } = file?.width ? file : variant;
  const seconds = file?.duration ?? item().duration;
  const gif = selectedFormat === 'gif';
  return [
    item().quoted ? 'Quoted post' : '',
    seconds ? duration(seconds) : '',
    width && height && (file || !gif) ? `${width} × ${height}` : '',
    file ? megabytes(file.blob.size) : gif ? '' : sizeText(variant),
  ].filter(Boolean).join(', ');
}

function setImage(url) {
  picture.hidden = !url;
  if (!url) picture.removeAttribute('src');
  else if (picture.getAttribute('src') !== url) picture.src = url;
}

// Reserves the preview's place before it loads, so nothing below it moves later.
function reserveMedia() {
  const file = selected === ALL ? null : videoFile();
  const { width, height } = file?.width ? file : item()?.variants?.[0] || {};
  mediaEl.toggleAttribute('data-sized', Boolean(width && height));
  if (width && height) mediaEl.style.setProperty('--ratio', width / height);
}

function displayPreview() {
  reserveMedia();
  detailsEl.textContent = caption();
  const file = videoFile();
  const showGif = selectedFormat === 'gif' && outputBlobUrl;
  const showVideo = !showGif && file && file.duration !== null;
  if (showVideo) {
    if (preview.getAttribute('src') !== file.url) preview.src = file.url;
    if (item().thumb) preview.poster = item().thumb;
  } else preview.pause();
  preview.hidden = !showVideo;
  if (showVideo || selected === ALL || !item()) setImage('');
  else if (showGif) setImage(outputBlobUrl);
  // Decoding a very large photo only to preview it could exhaust a phone.
  else if (item().type === 'photo' && find(selected, 0) && item().variants[0].width * item().variants[0].height <= 40e6) setImage(find(selected, 0).url);
  else setImage(item().thumb);
  picture.alt = showGif ? 'GIF preview' : 'Preview';
}

function dropOutput() {
  if (outputBlobUrl) URL.revokeObjectURL(outputBlobUrl);
  outputBlobUrl = '';
  outputBlob = null;
  attributedOutput = null;
}

function releaseFile(file) {
  URL.revokeObjectURL(file.url);
  downloads = downloads.filter((other) => other !== file);
  // A save may still be copying the file, so give it time before deleting it.
  setTimeout(file.store.remove, file.saved ? 120000 : 0);
}

function deferDownloadRevocation(url) {
  retiredDownloads.set(url, setTimeout(() => {
    URL.revokeObjectURL(url);
    retiredDownloads.delete(url);
  }, 120000));
}

function retireDownloadUrl() {
  const url = downloadUrl;
  downloadUrl = '';
  // Safari may still be waiting for the user to accept its download prompt.
  if (url) deferDownloadRevocation(url);
}

function resetLink() {
  releaseCurrentMedia();
  loadedLink = '';
  post = null;
  exported = false;
  setState('');
  updateAction();
}

function releaseCurrentMedia() {
  lookupController.abort();
  lookupController = new AbortController();
  preview.removeAttribute('src');
  preview.removeAttribute('poster');
  preview.hidden = true;
  setImage('');
  dropOutput();
  if (downloadUrl) retireDownloadUrl();
  failedUrl = '';
  for (const file of downloads) releaseFile(file);
  items = [];
  detailsEl.textContent = '';
  try { preview.load(); } catch { /* older engines may not implement load after clearing src */ }
}

// Deletes the oldest files until the next one fits. Files in `keep` are still needed.
async function makeRoom(total, keep) {
  const disk = await availableDisk();
  let kept = downloads.reduce((sum, file) => sum + file.blob.size, 0);
  let free = disk;
  const memory = memoryVideoLimit(navigator.deviceMemory);
  for (const file of [...downloads]) {
    if (keep.includes(file)) continue;
    if (total !== null && kept + total <= CONFIG.maxKeptBytes &&
        ((disk && total <= free) || kept + total <= memory)) break;
    kept -= file.blob.size;
    if (file.store.kind === 'disk') free += file.blob.size;
    releaseFile(file);
  }
  return kept;
}

function timeoutSignal(parentSignal, timeoutMs) {
  const controller = new AbortController();
  const onAbort = () => controller.abort(parentSignal.reason || new DOMException('Cancelled', 'AbortError'));
  if (parentSignal.aborted) onAbort();
  else parentSignal.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => controller.abort(new DOMException('Timed out', 'TimeoutError')), timeoutMs);
  return { signal: controller.signal, close: () => { clearTimeout(timer); parentSignal.removeEventListener('abort', onAbort); } };
}

function inspectDuration(url, signal) {
  return new Promise((resolve, reject) => {
    diagnose('video-metadata-inspection-start');
    const timer = setTimeout(() => finish(null, null), 15000);
    const onAbort = () => finish(new Error('Request cancelled. No partial file was kept.'));
    const onLoaded = () => {
      const duration = preview.duration;
      diagnose('video-metadata-loaded', { durationSeconds: Number.isFinite(duration) ? duration : null, videoWidth: preview.videoWidth, videoHeight: preview.videoHeight, readyState: preview.readyState });
      if (!Number.isFinite(duration) || duration <= 0) finish(new Error('The downloaded file did not contain usable video timing.'));
      else finish(null, duration);
    };
    const onError = () => {
      diagnose('video-metadata-error', { mediaErrorCode: preview.error?.code ?? null, mediaErrorMessage: preview.error?.message ?? null, networkState: preview.networkState, readyState: preview.readyState });
      finish(null, null);
    };
    function finish(error, duration) {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      preview.removeEventListener('loadedmetadata', onLoaded);
      preview.removeEventListener('error', onError);
      if (error) reject(error); else resolve(duration);
    }
    signal.addEventListener('abort', onAbort, { once: true });
    preview.addEventListener('loadedmetadata', onLoaded, { once: true });
    preview.addEventListener('error', onError, { once: true });
    if (item().thumb) preview.poster = item().thumb;
    setImage('');
    preview.src = url;
    preview.hidden = false;
    preview.load();
  });
}

function networkFailureMessage(error) {
  if (error instanceof TypeError) return 'Something went wrong while preparing this file. Reload the page and try again.';
  return error instanceof Error && error.message ? error.message : 'Something went wrong while preparing this file.';
}

const lookupOptions = (signal) => ({ fetchImpl: fetch, signal, timeoutMs: CONFIG.resolverTimeoutMs, maxMetadataBytes: CONFIG.maxMetadataBytes });

// True once the field holds something other than the link that is loaded.
const linkChanged = () => input.value.trim() !== loadedLink;

// Runs one cancellable step with its progress shown in place of the button.
async function run(kind, message, action) {
  const operation = { kind, controller: new AbortController(), cancelled: false };
  activeOperation = operation;
  failedUrl = '';
  exported = false;
  setBusy(true);
  setState(message, 'working');
  reflect();
  let done = false;
  try {
    await action(operation);
    operation.controller.signal.throwIfAborted?.();
    done = true;
  } catch (error) {
    diagnose(`${kind}-failed`, errorInfo(error));
    if (operation.cancelled) setState('Cancelled');
    else setState(networkFailureMessage(error), 'error');
    // Offered as a choice only; the page never navigates there itself.
    if (!operation.cancelled && error?.name === 'TooLargeError') failedUrl = error.mediaUrl;
  } finally {
    activeOperation = null;
    setBusy(false);
    if (!input.value.trim()) resetLink();
    else {
      displayPreview();
      updateAction();
    }
  }
  return done && !linkChanged();
}

// Looks up what the post contains. Nothing but previews is downloaded here.
async function findMedia() {
  const link = input.value.trim();
  let parsed;
  diagnose('post-url-validation-start');
  try {
    if (!link) throw new Error('Paste an X link first');
    parsed = parseXPost(link);
  } catch (error) { setState(networkFailureMessage(error), 'error'); input.focus({ preventScroll: true }); return; }
  diagnose('post-url-validation-success', { attachment: parsed.attachment });
  releaseCurrentMedia();
  loadedLink = link;
  post = parsed;
  const found = await run('lookup', 'Looking up the post', async (operation) => {
    items = await lookupPost(parsed, lookupOptions(operation.controller.signal));
    diagnose('lookup-finished', { items: items.map(({ type, variants }) => `${type}×${variants.length}`) });
    drawAttachments();
    applySelection(parsed.attachment - 1);
    setState('');
  });
  if (found) await fetchSmallMedia();
}

function drawAttachments() {
  const photos = photoIndexes();
  const kinds = new Set(items.map(({ type }) => type));
  const noun = kinds.size > 1 ? 'attachments' : { photo: 'images', gif: 'GIFs', video: 'videos' }[items[0].type];
  byId('attachment-label').textContent = `This post has ${items.length} ${noun}`;
  attachmentsEl.hidden = items.length < 2;
  const button = (value, label) => {
    const element = document.createElement('button');
    element.type = 'button';
    element.setAttribute('aria-label', label);
    element.addEventListener('click', () => choose(value));
    element.value = value;
    return element;
  };
  const hasQuote = items.some(({ quoted }) => quoted);
  const tiles = items.map((entry, index) => {
    const tile = button(index, `${{ photo: 'Image', gif: 'GIF', video: 'Video' }[entry.type]} ${index + 1} of ${items.length}`);
    if (entry.thumb) {
      const image = document.createElement('img');
      const url = new URL(entry.thumb);
      url.searchParams.set('name', 'small');
      Object.assign(image, { alt: '', src: url.href });
      tile.append(image);
    }
    if (entry.type !== 'photo') tile.append(Object.assign(document.createElement('span'), { textContent: entry.type === 'gif' ? 'GIF' : entry.duration ? duration(entry.duration) : 'Video' }));
    if (hasQuote) {
      const origin = entry.quoted ? 'Quoted post' : 'Main post';
      tile.setAttribute('aria-label', tile.getAttribute('aria-label') + ', ' + origin);
      tile.append(Object.assign(document.createElement('span'), { textContent: origin, className: 'attachment-origin' }));
    }
    return tile;
  });
  if (photos.length > 1) {
    const all = button(ALL, `All ${photos.length} images`);
    all.textContent = `All ${photos.length} images`;
    tiles.push(all);
  }
  attachmentList.replaceChildren(...tiles);
}

// Sets everything that depends on which attachment is chosen.
function applySelection(value) {
  selected = value;
  quality = 0;
  dropOutput();
  for (const tile of attachmentList.children) tile.setAttribute('aria-pressed', String(tile.value === String(value)));
  const type = value === ALL ? 'photo' : item().type;
  formatsEl.hidden = type === 'photo';
  if (type !== 'photo') {
    const original = presetInput.querySelector('[value=original]');
    if (type === 'gif' && !original) presetInput.prepend(new Option('Original', 'original'));
    if (type !== 'gif') original?.remove();
    applyPreset(type === 'gif' ? 'original' : 'balanced');
  }
  if (type === 'video') { drawQualities(); confirmSizes(item()); }
  setFormat(type === 'gif' ? 'gif' : 'mp4');
}

async function choose(value) {
  if (activeOperation || String(selected) === String(value)) return;
  applySelection(value);
  await fetchSmallMedia();
}

function drawQualities() {
  const { variants } = item();
  qualityInput.replaceChildren(...variants.map((variant, index) => {
    const label = resolutionLabel(variant);
    if (index === 0) return new Option(['Best available', label, sizeText(variant)].filter(Boolean).join(', '), 0);
    return new Option([label, sizeText(variant)].filter(Boolean).join(', '), index);
  }));
  qualityInput.value = String(quality);
}

// Replaces estimates with the exact sizes X reports, once per video.
async function confirmSizes(video) {
  if (video.sized) return;
  video.sized = true;
  const { signal } = lookupController;
  await Promise.all(video.variants.map(async (variant) => { variant.bytes = await confirmSize(variant.url, { fetchImpl: fetch, signal }); }));
  if (signal.aborted || item() !== video) return;
  drawQualities();
  detailsEl.textContent = caption();
}

// Photos and native GIFs are small and offer no quality choice, so they load right away.
async function fetchSmallMedia() {
  if (selected !== ALL && item().type === 'video') return;
  if (selected !== ALL && find(selected, 0)) return;
  await fetchSelected();
}

async function fetchSelected() {
  const wanted = selected === ALL ? photoIndexes().map((index) => [index, 0])
    : [[selected, item().type === 'photo' ? 0 : selectedFormat === 'mp4' ? quality : gifVariants()[0]]];
  return run('download', 'Downloading', async (operation) => {
    const keep = [];
    for (const [step, [index, variant]] of wanted.entries()) {
      const prefix = wanted.length > 1 ? `Downloading image ${step + 1} of ${wanted.length}` : '';
      const file = find(index, variant) || await fetchFile(index, variant, operation, keep, prefix);
      keep.push(file);
    }
    const kind = selected === ALL ? 'Images are' : item().type === 'photo' ? 'Image is' : 'MP4 is';
    if (keep[0].duration === null) setState('MP4 is ready, but this browser cannot preview it', 'notice');
    else setState(`${kind} ready`, 'ready');
  });
}

// Downloads one attachment into temporary storage and checks that it is what it claims.
async function fetchFile(index, variantIndex, operation, keep, prefix) {
  const entry = items[index];
  const { signal } = operation.controller;
  const photo = entry.type === 'photo';
  const variant = entry.variants[variantIndex];
  let bucket = -1;
  const { blob, store } = await downloadMedia(variant.url, {
    kind: photo ? 'image' : 'video',
    fetchImpl: fetch,
    signal,
    stallTimeoutMs: CONFIG.stallTimeoutMs,
    async refresh() {
      const fresh = (await lookupPost(post, lookupOptions(signal)))[index];
      const match = fresh?.type === entry.type && fresh.sourceId === entry.sourceId && (photo
        ? fresh.variants[0]
        : fresh.variants.find(({ width, height, codec }) =>
          width === variant.width && height === variant.height && codec === variant.codec));
      if (!match) throw new Error('This post has changed. Find it again to see what it contains now.');
      variant.url = match.url;
      return match.url;
    },
    async openStore(total) {
      const kept = await makeRoom(total, keep);
      const opened = await openStore(total, { memoryLimit: Math.max(0, memoryVideoLimit(navigator.deviceMemory) - kept) });
      diagnose('media-store', { kind: opened.kind, limitBytes: Math.floor(opened.limit), totalBytes: total });
      return opened;
    },
    onPhase(phase) {
      diagnose(`media-phase-${phase}`);
      setState({ refresh: 'Link expired, trying again', resume: 'Connection lost, resuming' }[phase], 'working');
    },
    onProgress(loaded, total) {
      const amount = total ? `Downloading ${(loaded / 1e6).toFixed(1)} of ${megabytes(total)}` : `Downloading ${megabytes(loaded)}`;
      setState(prefix || amount, 'working', total ? Math.min(99, loaded / total * 100) : null);
      const step = Math.floor(loaded / (2 * 1048576));
      if (step !== bucket) { bucket = step; diagnose('media-download-progress', { loadedBytes: loaded, totalBytes: total }); }
    },
  });
  const file = { key: `${index}:${variantIndex}`, blob, store, url: '', cdnUrl: variant.url, saved: false };
  downloads.push(file); // first, so that a late cancel still removes the file
  try {
    const start = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
    if (photo) {
      const format = imageFormat(start);
      if (!format) throw new Error('X did not return a supported image.');
      Object.assign(file, { type: format.type, name: fileName(index, format.extension) });
      // The type makes the preview and the saved file agree; it copies nothing.
      file.url = URL.createObjectURL(new Blob([blob], { type: format.type }));
    } else {
      if (String.fromCharCode(...start.slice(4, 8)) !== 'ftyp') throw new Error('The X CDN response is not a valid MP4 container.');
      Object.assign(file, { type: 'video/mp4', name: fileName(index, 'mp4') });
      file.url = URL.createObjectURL(blob);
      file.duration = await inspectDuration(file.url, signal);
      Object.assign(file, { width: preview.videoWidth, height: preview.videoHeight });
      if (entry.type === 'gif' && file.duration) await readOriginalGif(file);
      if (file.duration === null) await readContainer(file, entry.type);
    }
    file.attributed = await attribute(blob, file.type).catch(() => blob);
    signal.throwIfAborted?.();
    diagnose('download-and-inspection-finished', { bytes: blob.size, type: file.type, durationSeconds: file.duration, width: file.width });
    return file;
  } catch (error) {
    releaseFile(file);
    throw error;
  }
}

// Without a preview there is no timing from the browser, so it is read from the file.
async function readContainer(file, kind) {
  try {
    const { seconds, width, height } = await (await import('./gif-timing.js')).videoInfo(file.blob);
    // The browser's converter needs the picture size too.
    Object.assign(file, { containerSeconds: seconds, width, height });
    if (kind === 'gif') await readOriginalGif(file);
  } catch (error) { diagnose('gif-timing-failed', errorInfo(error)); }
}

// X keeps only an MP4 of an uploaded GIF. "Original" copies that MP4's size and speed.
async function readOriginalGif(file) {
  let rate = 0;
  try { rate = await (await import('./gif-timing.js')).frameRate(file.blob); }
  catch (error) { diagnose('gif-timing-failed', errorInfo(error)); }
  file.original = {
    width: Math.min(file.width, CONFIG.maxOriginalGifWidth),
    fps: Math.min(Number(rate.toFixed(2)) || CONFIG.maxGifFps, CONFIG.maxOriginalGifFps),
  };
  applyPreset(presetInput.value);
}

function currentGifSettings() {
  if (presetInput.value === 'original' && videoFile()?.original) return { ...videoFile().original, preset: 'original' };
  const width = Number(widthInput.value);
  const fps = Number(fpsInput.value);
  if (!Number.isInteger(width) || width < 64 || width > CONFIG.maxGifWidth) {
    throw new Error(`GIF width must be between 64 and ${CONFIG.maxGifWidth} pixels.`);
  }
  if (!Number.isInteger(fps) || fps < 1 || fps > CONFIG.maxGifFps) {
    throw new Error(`GIF frame rate must be between 1 and ${CONFIG.maxGifFps} fps.`);
  }
  return { width, fps, preset: presetInput.value };
}

function applyPreset(name) {
  presetInput.value = name;
  const values = name === 'original' ? videoFile()?.original : GIF_PRESETS[name];
  if (!values) return;
  widthInput.value = String(values.width);
  fpsInput.value = String(values.fps);
}

function changeGif() {
  dropOutput();
  displayPreview();
  updateAction();
}

function gifFilter(settings) {
  const preset = GIF_PRESETS[settings.preset] || GIF_PRESETS.balanced;
  const base = `fps=${settings.fps},scale=${settings.width}:-1:flags=${preset.scale},split[v][p]`;
  const sampleEvery = preset.paletteFps > 0 ? Math.max(1, Math.round(settings.fps / preset.paletteFps)) : 0;
  const palette = sampleEvery
    ? `[p]select='not(mod(n,${sampleEvery}))',palettegen[pal]`
    : '[p]palettegen[pal]';
  return `${base};${palette};[v][pal]paletteuse${preset.use}`;
}

const attribution = byId('export-attribution');
try { attribution.checked = localStorage.getItem('grab-attribution') !== 'off'; } catch {}
attribution.addEventListener('change', () => {
  try { localStorage.setItem('grab-attribution', attribution.checked ? 'on' : 'off'); } catch {}
  updateAction();
});
const exportBlob = (file) => attribution.checked ? file.attributed || file.blob : file.blob;
const asFile = (file) => new File([exportBlob(file)], file.name, { type: file.type });

// Sharing costs iOS several copies in memory; above the limit files are downloaded.
const shouldShare = (files) => ios && files.reduce((sum, file) => sum + file.size, 0) <= shareLimit(navigator.deviceMemory) && canShareFiles(files);

function updateSaving() {
  const ready = activeOperation ? null : readyFiles();
  const files = ready?.map(asFile);
  const single = files?.length === 1 && ready[0].cdnUrl;
  // Without the share sheet (plain HTTP), or when a file does not fit, offer X's own copy.
  const url = activeOperation || linkChanged() ? '' : failedUrl || (single && ios && !canShareFiles(files) ? ready[0].cdnUrl : '');
  cdnHelp.hidden = !url;
  if (url) cdnLink.href = url; else cdnLink.removeAttribute('href');
  cdnLink.textContent = `Open the ${item()?.type === 'photo' ? 'image' : 'video'} on X’s server`;
  // iOS reports a failed share of a big file as if it had been dismissed.
  downloadHelp.hidden = !(single && !linkChanged() && files[0].size > 64 * 1048576 && shouldShare(files));
}

function nextStep() {
  if (!items.length || linkChanged()) return 'find';
  if (readyFiles()) return 'save';
  return selected !== ALL && item().type !== 'photo' && selectedFormat === 'gif' ? 'convert' : 'get';
}

function updateAction() {
  updateSaving();
  const step = nextStep();
  const gif = selectedFormat === 'gif';
  byId('new-link').hidden = !items.length || linkChanged() || Boolean(activeOperation);
  choicesEl.hidden = !items.length || linkChanged();
  mediaEl.hidden = !activeOperation && linkChanged();
  reflect();
  const single = item();
  qualityRow.hidden = !(single?.type === 'video' && !gif && single.variants.length > 1);
  gifOptions.hidden = !(single && single.type !== 'photo' && gif);
  byId('gif-summary').textContent = presetInput.value === 'custom'
    ? `${widthInput.value || '–'} px, ${fpsInput.value || '–'} fps`
    : presetInput.selectedOptions[0]?.textContent;
  const noun = selected === ALL ? `${photoIndexes().length} images` : single?.type === 'photo' ? 'image' : gif ? 'GIF' : 'MP4';
  primaryButton.textContent = { find: 'Get media', get: `Get ${noun}`, convert: 'Convert to GIF', save: `Download ${noun}` }[step];
}

// Tells the page what the downloader is doing, so that the wordmark can react to it.
function reflect() {
  showState({ busy: Boolean(activeOperation), holding: items.length > 0 && !linkChanged(), saved: exported });
}

// Runs after the file has been handed over, so it can never hold a save up.
function celebrate(owner) {
  if (owner !== post || linkChanged() || activeOperation) return;
  setState('Export handed off', 'notice');
  exported = true;
  reflect();
  pulse('export');
}

async function runPrimary() {
  if (activeOperation) return;
  // Saving must stay synchronous with the tap or iOS refuses the share sheet.
  switch (nextStep()) {
    case 'save': saveCurrent(); break;
    case 'find': await findMedia(); break;
    case 'get': await fetchSelected(); break;
    default: if (videoFile() || await fetchSelected()) await convertGif();
  }
}

async function loadFFmpeg(operation) {
  operation.phase = 'wasm';
  setState('Loading the backup converter', 'working');
  const { FFmpeg } = await import('@ffmpeg/ffmpeg');
  diagnose('ffmpeg-module-imported');
  if (operation.controller.signal.aborted) throw new Error('Conversion cancelled.');
  const engine = new FFmpeg();
  operation.engine = engine;
  const originalCreateWorker = engine.createWorker.bind(engine);
  engine.createWorker = (...args) => {
    diagnose('ffmpeg-worker-create-start');
    const worker = originalCreateWorker(...args);
    diagnose('ffmpeg-worker-created', { crossOriginIsolated: window.crossOriginIsolated });
    worker.addEventListener('error', (event) => diagnose('ffmpeg-worker-error-event', { message: event.message, filename: event.filename ? new URL(event.filename).pathname : undefined, line: event.lineno, column: event.colno }));
    worker.addEventListener('message', (event) => diagnose('ffmpeg-worker-message', { type: event.data?.type ?? typeof event.data, id: event.data?.id ?? null }));
    const originalPostMessage = worker.postMessage.bind(worker);
    worker.postMessage = (message, transfer) => {
      diagnose('ffmpeg-worker-command', { type: message?.type ?? typeof message, id: message?.id ?? null, payloadBytes: message?.data?.data?.byteLength ?? message?.data?.byteLength ?? null });
      return originalPostMessage(message, transfer);
    };
    return worker;
  };
  engine.on('progress', ({ progress: amount }) => {
    if (!activeOperation || activeOperation !== operation) return;
    diagnose('ffmpeg-conversion-progress', { ratio: amount });
    if (amount > 0) {
      operation.hasOutputProgress = true;
      setState(`Writing GIF, ${Math.round(Math.max(0, Math.min(1, amount)) * 100)}%`, 'working', amount * 100);
    } else {
      setState('Choosing GIF colours', 'working');
    }
  });
  engine.on('log', ({ type, message }) => diagnose('ffmpeg-log', { type, message: String(message).slice(0, 700) }));
  engine.on('log', ({ message }) => { operation.lastFFmpegLog = String(message); });

  const timed = timeoutSignal(operation.controller.signal, CONFIG.mediaTimeoutMs);
  try {
    const packed = await fetch('/ffmpeg/ffmpeg-core.wasm.gz', { credentials: 'omit', signal: timed.signal, cache: 'force-cache' });
    if (!packed.ok) throw new Error('The local FFmpeg WASM file could not be loaded. Reload the page and try again.');
    const coreLength = Number(packed.headers.get('content-length') || 0);
    if (coreLength > 20 * 1048576) throw new Error('The local FFmpeg core exceeded its expected size and was not loaded.');
    if (!('DecompressionStream' in window)) throw new Error('This browser does not support the local compressed FFmpeg loader.');
    const packedBytes = await readBoundedBytes(packed.body, 48 * 1048576, timed.signal);
    if (operation.controller.signal.aborted) throw new Error('Conversion cancelled.');
    const compressed = packedBytes[0] === 0x1f && packedBytes[1] === 0x8b;
    const wasmBytes = compressed
      ? await readBoundedBytes(new Blob([packedBytes]).stream().pipeThrough(new DecompressionStream('gzip')), 48 * 1048576, timed.signal)
      : packedBytes;
    diagnose('ffmpeg-core-bytes-ready', { compressedBytes: packedBytes.byteLength, wasmBytes: wasmBytes.byteLength, compressed });
    operation.wasmBlobUrl = URL.createObjectURL(new Blob([wasmBytes], { type: 'application/wasm' }));
    diagnose('ffmpeg-initialization-start');
    await engine.load({ coreURL: '/ffmpeg/ffmpeg-core.js', wasmURL: operation.wasmBlobUrl });
    diagnose('ffmpeg-initialization-success');
    if (operation.controller.signal.aborted) throw new Error('Conversion cancelled.');
    return engine;
  } catch (error) {
    diagnose('ffmpeg-initialization-failed', errorInfo(error));
    if (timed.signal.aborted && !operation.cancelled) throw new Error('Loading FFmpeg took too long. Check your connection and try again.');
    throw error;
  } finally {
    timed.close();
  }
}

async function readBoundedBytes(stream, maxBytes, signal) {
  if (!stream) throw new Error('The local FFmpeg file response had no body.');
  const reader = stream.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error('The local FFmpeg core exceeded its expected size and was not loaded.');
      }
      chunks.push(value);
    }
  } finally {
    try { reader.releaseLock(); } catch { /* reader has already released its lock */ }
  }
  const output = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { output.set(chunk, offset); offset += chunk.byteLength; }
  if (signal.aborted) throw new Error('Conversion cancelled.');
  return output;
}

function conversionMemoryCheck(blob) {
  const budget = effectiveMemoryBudgetMiB(navigator.deviceMemory);
  const estimate = estimatedConversionMiB(blob.size);
  if (estimate > budget) {
    throw new Error(`GIF conversion needs an estimated ${estimate} MiB working memory; this browser budget is ${budget} MiB. Try a shorter or smaller video, or use MP4.`);
  }
  return { budget, estimate };
}

function runNative(settings, operation, source) {
  const file = videoFile();
  return convertNative({
    blob: file.blob, url: file.url, videoWidth: file.width, videoHeight: file.height, duration: file.duration ?? file.containerSeconds,
    width: settings.width, fps: settings.fps, palette: settings.preset === 'high' ? 'frame' : 'adaptive',
    maxBytes: CONFIG.maxGifOutputBytes, source, signal: operation.controller.signal,
    onProgress(done, total) {
      if (activeOperation === operation) setState(`Converting frame ${done} of ${total}`, 'working', done / total * 100);
    },
  });
}

async function convertFFmpeg(settings, operation) {
  const memory = conversionMemoryCheck(videoFile().blob);
  diagnose('gif-memory-estimate', memory);
  const engine = await loadFFmpeg(operation);
  operation.phase = 'convert';
  setState('Reading the video', 'working');
  const inputData = new Uint8Array(await videoFile().blob.arrayBuffer());
  if (operation.cancelled) throw new Error('Conversion cancelled.');
  await engine.writeFile('xgrab-input.mp4', inputData);
  if (operation.cancelled) throw new Error('Conversion cancelled.');
  setState('Choosing GIF colours', 'working');
  // One byte over the limit, so an output FFmpeg had to cut short is seen as too large.
  const exitCode = await engine.exec([
    ...(GIF_PRESETS[settings.preset]?.decoder || []), '-i', 'xgrab-input.mp4', '-map', '0:v:0', '-an', '-vf', gifFilter(settings), '-loop', '0', '-fs', String(CONFIG.maxGifOutputBytes + 1), 'xgrab-output.gif',
  ], CONFIG.mediaTimeoutMs);
  diagnose('ffmpeg-exec-finished', { exitCode });
  if (operation.cancelled) throw new Error('Conversion cancelled.');
  if (exitCode !== 0) throw new Error('FFmpeg could not convert this clip. Try a shorter clip or lower width and frame rate.');
  const output = await engine.readFile('xgrab-output.gif');
  if (output.byteLength > CONFIG.maxGifOutputBytes) throw Object.assign(new Error(`GIF output exceeds the configured ${Math.floor(CONFIG.maxGifOutputBytes / 1048576)} MiB limit. Use a smaller width, lower FPS or shorter clip.`), { final: true });
  return output;
}

function stopFFmpeg(operation) {
  // The worker owns its in-memory filesystem, so terminating it frees every file.
  try { operation.engine?.terminate(); } catch { /* already terminated by cancellation */ }
  operation.engine = null;
  if (operation.wasmBlobUrl) URL.revokeObjectURL(operation.wasmBlobUrl);
  operation.wasmBlobUrl = '';
}

// Tries the browser's own converter first, then FFmpeg.
async function makeGif(settings, operation) {
  if (engineChoice !== 'ffmpeg') {
    // Without a preview the video cannot be played, but WebCodecs can still read the file itself.
    const source = videoFile().duration === null ? 'webcodecs' : engineChoice;
    try {
      setState('Reading the video', 'working');
      const { bytes, stats } = await runNative(settings, operation, source);
      diagnose('gif-native-finished', { ...stats, outputBytes: bytes.byteLength });
      return { output: bytes, converter: stats.source === 'webcodecs' ? 'WebCodecs' : 'browser video decoder' };
    } catch (error) {
      diagnose('gif-native-failed', errorInfo(error));
      if (operation.cancelled || error.final) throw error;
      if (ffmpegExhaustsMemory(navigator.userAgent)) throw new Error('This browser cannot turn this video into a GIF: the backup converter would run it out of memory. Try Chrome or Firefox, or download the MP4.');
      setState('Loading the backup converter', 'working');
    }
  }
  // A second attempt at a smaller size must not leave the first converter running.
  try { return { output: await convertFFmpeg(settings, operation), converter: 'FFmpeg' }; }
  finally { stopFFmpeg(operation); }
}

async function convertGif() {
  const file = videoFile();
  if (activeOperation || !file) return;
  // A video the browser would not preview has no duration, but it can still be converted.
  const seconds = file.duration ?? file.containerSeconds;
  if (!seconds) {
    setState('This browser cannot turn this video into a GIF. You can still download the MP4.', 'error');
    return;
  }
  if (seconds > CONFIG.maxGifSourceSeconds) {
    setState(`GIFs work for videos up to ${duration(CONFIG.maxGifSourceSeconds)} long. You can still download the MP4.`, 'error');
    return;
  }
  let settings;
  try { settings = currentGifSettings(); }
  catch (error) { gifOptions.open = true; setState(networkFailureMessage(error), 'error'); return; }

  diagnose('gif-conversion-start', { inputBytes: file.blob.size, durationSeconds: seconds, ...settings, engineChoice });
  const began = performance.now();
  let active;
  await run('gif-conversion', 'Reading the video', async (operation) => {
    active = operation;
    try {
      let result;
      let reduced = false;
      try { result = await makeGif(settings, operation); }
      catch (error) {
        if (!error.final || settings.preset !== 'original' || operation.cancelled) throw error;
        const smaller = { width: Math.min(settings.width, GIF_PRESETS.balanced.width), fps: Math.min(settings.fps, GIF_PRESETS.balanced.fps), preset: 'balanced' };
        // A small, slow GIF has nothing to give up; converting it again would only fail again.
        if (smaller.width === settings.width && smaller.fps === settings.fps) throw error;
        settings = smaller;
        reduced = true;
        result = await makeGif(settings, operation);
      }
      if (operation.cancelled) throw new Error('Conversion cancelled.');
      dropOutput();
      outputBlob = new Blob([result.output], { type: 'image/gif' });
      attributedOutput = await attribute(outputBlob, 'image/gif').catch(() => outputBlob);
      if (operation.cancelled) throw new Error('Conversion cancelled.');
      outputBlobUrl = URL.createObjectURL(outputBlob);
      outputCaption = `${settings.width} px, ${settings.fps} fps, ${megabytes(outputBlob.size)}`;
      diagnose('gif-conversion-finished', { converter: result.converter, seconds: Number(((performance.now() - began) / 1000).toFixed(1)), bytes: outputBlob.size });
      if (reduced) setState(`GIF is ready at ${settings.width} px, because the original size came out too large`, 'notice');
      else setState('GIF is ready', 'ready');
    } finally { stopFFmpeg(active); }
  });
}

async function benchmarkGif() {
  if (!diagnosticMode || activeOperation || !videoFile() || videoFile().duration === null) return;
  let settings;
  try { settings = currentGifSettings(); }
  catch (error) { diagnose('benchmark-rejected', errorInfo(error)); return; }
  const operation = { kind: 'benchmark', controller: new AbortController(), phase: 'benchmark', cancelled: false, engine: null, wasmBlobUrl: '' };
  activeOperation = operation;
  setBusy(true);
  const rows = [];
  const note = byId('benchmark-note');
  const header = `${settings.width}px ${settings.fps}fps · ${videoFile().duration.toFixed(1)}s clip · ${window.isSecureContext ? 'HTTPS' : 'HTTP (no WebCodecs)'}`;
  const show = () => { note.textContent = [header, ...rows.map((row) => (row.error ? `${row.name}: ${row.error}` : `${row.name}: ${(row.ms / 1000).toFixed(2)} s · ${(row.bytes / 1048576).toFixed(2)} MiB${row.detail || ''}`))].join('\n'); };
  const measure = async (name, action) => {
    if (operation.cancelled) return;
    setState(`Benchmarking ${name}…`, 'working');
    const began = performance.now();
    try {
      const { bytes, stats } = await action();
      const row = { name, ms: Math.round(performance.now() - began), bytes: bytes.byteLength, stats };
      if (stats) row.detail = ` · read ${Math.round(stats.readMs)} encode ${Math.round(stats.encodeMs)} ms${stats.source === 'webcodecs' ? ` decode ${Math.round(stats.decodeMs)}` : ` · ${stats.seeks} seeks`}`;
      rows.push(row);
    } catch (error) { rows.push({ name, error: errorInfo(error).message }); }
    diagnose('benchmark-row', rows.at(-1));
    show();
  };
  try {
    show();
    for (const [name, source] of [['WebCodecs', 'webcodecs'], ['Video playback', 'video'], ['Video seeking', 'seek']]) await measure(name, () => runNative(settings, operation, source));
    await measure('FFmpeg (incl. startup)', async () => ({ bytes: await convertFFmpeg(settings, operation) }));
    window.__xgrabBenchmarkResults = rows;
    setState(operation.cancelled ? 'Benchmark cancelled.' : 'Benchmark finished. Results are below.', 'notice');
  } finally {
    stopFFmpeg(operation);
    activeOperation = null;
    setBusy(false);
    updateAction();
  }
}

function saveThroughBrowser(file, url, owner) {
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = file.name;
  anchor.hidden = true;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  recordExport([file]);
  celebrate(owner);
  diagnose('download-requested', { bytes: file.size, type: file.type, inAppBrowser: isIOSInAppBrowser() });
}

async function downloadCurrent() {
  const ready = readyFiles();
  if (!ready || activeOperation) return;
  const owner = post;
  if (ios && ready.length > 1) {
    setState('These images cannot be shared together here. Choose them one at a time instead.', 'notice');
    return;
  }
  for (const file of ready) file.saved = true;
  if (!ios) {
    const handed = [];
    for (const [index, file] of ready.entries()) {
      // Browsers drop downloads that start at the same moment.
      if (index) await new Promise((done) => { setTimeout(done, 400); });
      const blob = exportBlob(file);
      const url = blob === file.blob && ready.length === 1 ? file.url : URL.createObjectURL(blob);
      if (url !== file.url) deferDownloadRevocation(url);
      handed.push(asFile(file));
      saveThroughBrowser(handed.at(-1), url, owner);
    }
    reportExports(handed);
    return;
  }
  // iOS reads the Blob only after its own "Download?" prompt is accepted, so this
  // URL stays alive until the next download or until the media is replaced. The page
  // never learns the answer, so this export is not added to the worldwide totals.
  const file = asFile(ready[0]);
  retireDownloadUrl();
  downloadUrl = URL.createObjectURL(downloadBlob(file, true));
  saveThroughBrowser(file, downloadUrl, owner);
  // The page cannot observe whether iOS saved the file, so do not claim it did.
  setState(isIOSInAppBrowser()
    ? 'Download requested. If nothing appeared, this app’s browser blocks downloads: open the page in Safari.'
    : 'Download requested. Confirm the prompt, then look in Files › Downloads.', 'notice');
}

// One button: the share sheet on iOS where the browser offers it, a normal download
// everywhere else. The files are kept, so tapping again needs no new work.
async function saveCurrent() {
  const ready = readyFiles();
  if (activeOperation || !ready) return;
  const owner = post;
  const files = ready.map(asFile);
  if (!shouldShare(files)) { downloadCurrent(); return; }
  for (const file of ready) file.saved = true;
  diagnose('share-requested', { files: files.length, bytes: files.reduce((sum, file) => sum + file.size, 0), type: files[0].type });
  try {
    const outcome = await shareFiles(files);
    if (outcome === 'shared') { recordExport(files); reportExports(files); celebrate(owner); }
    diagnose(`share-${outcome}`);
  } catch (error) {
    diagnose('share-failed', errorInfo(error));
    // The media may have been replaced while the sheet was pending.
    if (!activeOperation && owner === post && !linkChanged() && readyFiles()?.[0].name === files[0].name) downloadCurrent();
  }
}

function setFormat(format) {
  if (resultEl.classList.contains('notice') || resultEl.classList.contains('error')) setState('');
  selectedFormat = format;
  exported = false;
  const gif = format === 'gif';
  gifMode.classList.toggle('selected', gif);
  mp4Mode.classList.toggle('selected', !gif);
  gifMode.setAttribute('aria-pressed', String(gif));
  mp4Mode.setAttribute('aria-pressed', String(!gif));
  displayPreview();
  updateAction();
}

function cancelCurrent() {
  const operation = activeOperation;
  if (!operation) return;
  operation.cancelled = true;
  operation.controller.abort(new DOMException('Cancelled by user', 'AbortError'));
  if (operation.engine) {
    try { operation.engine.terminate(); } catch { /* conversion worker is already stopped */ }
  }
}

form.addEventListener('submit', (event) => event.preventDefault());
primaryButton.addEventListener('click', runPrimary); // Enter in a field clicks it too
byId('new-link').addEventListener('click', () => {
  if (activeOperation) return;
  input.value = '';
  input.removeAttribute('title');
  input.focus({ preventScroll: true });
  resetLink();
});
input.addEventListener('input', (event) => {
  input.title = input.value.trim();
  if (activeOperation) {
    if (linkChanged()) cancelCurrent();
    return;
  }
  if (!input.value.trim()) { resetLink(); return; }
  setState('');
  exported = false;
  updateAction();
  // Pasting a post link is already the request, so it saves a tap.
  if (event.inputType !== 'insertFromPaste' || activeOperation || nextStep() !== 'find') return;
  try { parseXPost(input.value.trim()); } catch { return; }
  findMedia();
});
qualityInput.addEventListener('change', () => { quality = Number(qualityInput.value); setState(''); displayPreview(); updateAction(); });
cancelButton.addEventListener('click', cancelCurrent);
benchmarkButton?.addEventListener('click', benchmarkGif);
mp4Mode.addEventListener('click', () => setFormat('mp4'));
gifMode.addEventListener('click', () => setFormat('gif'));
presetInput.addEventListener('change', () => { applyPreset(presetInput.value); changeGif(); });
for (const setting of [widthInput, fpsInput]) setting.addEventListener('input', () => {
  presetInput.value = 'custom';
  changeGif();
});
window.addEventListener('pagehide', (event) => {
  // A page kept in the back/forward cache (e.g. after opening the CDN link) must keep its media.
  if (event.persisted) return;
  cancelCurrent();
  releaseCurrentMedia();
  for (const [url, timer] of retiredDownloads) {
    clearTimeout(timer);
    URL.revokeObjectURL(url);
  }
  retiredDownloads.clear();
});

if (CONFIG.shortcutUrl) {
  byId('shortcut-link').href = CONFIG.shortcutUrl;
  byId('shortcut').hidden = false;
}
widthInput.max = String(CONFIG.maxGifWidth);
fpsInput.max = String(CONFIG.maxGifFps);
clearAbandoned();
const settings = byId('settings');
const settingsOpen = byId('settings-open');
settingsOpen.addEventListener('click', () => {
  byId('settings-status').textContent = '';
  settings.showModal();
});
// The dialog closes after its short exit animation; Safari cannot animate one that has
// already closed. Without motion there is nothing to wait for.
async function closeSettings(event) {
  if (!event.cancelable) return;
  event.preventDefault();
  if (settings.classList.contains('closing')) return;
  settings.classList.add('closing');
  await Promise.allSettled(settings.getAnimations().map(({ finished }) => finished));
  settings.close();
}
settings.addEventListener('cancel', closeSettings);
settings.querySelector('form').addEventListener('submit', closeSettings);
settings.addEventListener('close', () => { settings.classList.remove('closing'); settingsOpen.focus({ preventScroll: true }); });
downloadHelp.querySelector('button').addEventListener('click', downloadCurrent);
// Reading a supporting page must not throw away loaded media.
document.addEventListener('click', (event) => {
  const link = event.target.closest?.('footer a');
  if (link && (items.length || activeOperation)) link.target = '_blank';
}, true);
setBusy(false);
updateAction();
