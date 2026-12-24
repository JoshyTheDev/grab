// Saving files differs enough between iOS and everything else to live on its own.

export function isIOS(nav = navigator) {
  return /iPhone|iPad|iPod/.test(nav.userAgent) || (nav.platform === 'MacIntel' && nav.maxTouchPoints > 1);
}

// Safari itself always sends "Version/x"; the Google app, Chrome and in-app
// browsers on iOS do not, and may silently ignore Blob downloads.
export function isIOSInAppBrowser(nav = navigator) {
  return isIOS(nav) && !/Version\/[\d.]+.*Safari\//.test(nav.userAgent);
}

export function canShareFiles(files, nav = navigator) {
  // navigator.share only exists in secure contexts, so plain-HTTP LAN pages return false here.
  try { return typeof nav.share === 'function' && Boolean(nav.canShare?.({ files })); }
  catch { return false; }
}

// Must be called synchronously from a tap. Only `files` is passed: adding a title
// or text makes iOS treat it as a mixed share and drop "Save Video".
export async function shareFiles(files, nav = navigator) {
  try {
    await nav.share({ files });
    return 'shared';
  } catch (error) {
    if (error?.name === 'AbortError') return 'dismissed';
    if (error?.name === 'InvalidStateError') return 'already-open';
    throw error;
  }
}

// iOS shows video/mp4 Blobs in a player instead of saving them in some browsers.
// A generic type leaves "download" as the only option; the name keeps its extension.
export function downloadBlob(blob, ios) {
  return ios ? new Blob([blob], { type: 'application/octet-stream' }) : blob;
}

// The format is read from the file itself, so the name always matches the contents.
export function imageFormat(bytes) {
  const ascii = String.fromCharCode(...bytes.slice(0, 12));
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return { extension: 'jpg', type: 'image/jpeg' };
  if (ascii.startsWith('\x89PNG')) return { extension: 'png', type: 'image/png' };
  if (ascii.startsWith('RIFF') && ascii.endsWith('WEBP')) return { extension: 'webp', type: 'image/webp' };
  if (ascii.startsWith('GIF8')) return { extension: 'gif', type: 'image/gif' };
  return null;
}
