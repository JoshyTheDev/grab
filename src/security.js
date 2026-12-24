const X_HOSTS = new Set(['x.com', 'www.x.com', 'twitter.com', 'www.twitter.com']);
export const VIDEO_HOST = 'video.twimg.com';
export const IMAGE_HOST = 'pbs.twimg.com';
export const MAX_ATTACHMENTS = 20;
const MAX_ID_LENGTH = 22;

export function parseXPost(value) {
  let url;
  try { url = new URL(value); }
  catch { throw new Error('Enter a valid X post URL.'); }

  if (url.protocol !== 'https:' || !X_HOSTS.has(url.hostname.toLowerCase()) || url.username || url.password || url.port) {
    throw new Error('Use an HTTPS x.com or twitter.com post URL.');
  }

  const broadcast = url.pathname.match(/^\/i\/broadcasts\/([a-zA-Z0-9]{13,32})\/?$/);
  if (broadcast) return { id: broadcast[1], broadcast: true };

  const match = url.pathname.match(/^\/(?:[^/]+\/status|i\/(?:web\/)?status)\/(\d{1,22})(?:\/(?:video|photo)\/([1-9]\d*))?\/?$/);
  const attachment = Number(match?.[2] || 1);
  if (!match || match[1].length > MAX_ID_LENGTH || attachment > MAX_ATTACHMENTS) {
    throw new Error('That does not look like a supported X post URL.');
  }
  return { id: match[1], attachment };
}

export function validateMediaUrl(value, host = VIDEO_HOST) {
  let url;
  try { url = new URL(value); }
  catch { throw new Error('Resolver returned an invalid media URL.'); }
  if (url.protocol !== 'https:' || url.hostname.toLowerCase() !== host || url.port || url.username || url.password || url.hash) {
    throw new Error('Resolver returned a URL outside X’s trusted media servers.');
  }
  return url;
}

const positive = (value) => (Number.isFinite(value) && value > 0 ? value : null);

function text(value) {
  if (typeof value !== 'string' || value.length > 4096) throw new Error('The public metadata service returned a malformed attachment.');
  return value;
}

// X's largest public rendition of a photo is requested with name=orig.
function photoUrl(value) {
  const url = validateMediaUrl(text(value), IMAGE_HOST);
  if (url.pathname.startsWith('/media/')) url.searchParams.set('name', 'orig');
  return url.href;
}

// The resolution named in the file's own address. The size reported for the post is not
// used, because X often delivers something smaller than what was uploaded.
function variantSize(url) {
  const match = url.pathname.match(/\/(\d{2,5})x(\d{2,5})\//);
  return match ? { width: Number(match[1]), height: Number(match[2]) } : { width: null, height: null };
}

// "1080p" means the shorter side, so portrait, landscape and square are named alike.
export const resolutionLabel = ({ width, height }) => (width && height ? `${Math.min(width, height)}p` : '');

// One variant per resolution, best first: H.264 plays everywhere, then the higher bitrate.
function rankVariants(list) {
  const h264 = (variant) => (variant.codec ? /h\.?264|avc/i.test(variant.codec) : !/\/(hevc|hvc1|hev1|vp9|av1|av01)\//.test(variant.url));
  const variants = list.map(({ url: value, bitrate, codec }) => {
    const url = validateMediaUrl(text(value));
    return { url: url.href, bitrate: positive(bitrate), codec, ...variantSize(url) };
  }).sort((a, b) => b.width * b.height - a.width * a.height || h264(b) - h264(a) || b.bitrate - a.bitrate);
  const seen = new Set();
  return variants.filter((variant) => {
    const label = resolutionLabel(variant);
    if (seen.has(label)) return false;
    seen.add(label);
    return true;
  });
}

// Validated description of one attachment: { type, thumb, duration, variants }.
export function mediaItem({ type, url, thumb, width, height, duration, variants }) {
  if (type === 'photo') {
    const full = photoUrl(url);
    const small = new URL(full);
    if (small.searchParams.has('name')) small.searchParams.set('name', 'medium');
    return { type, thumb: small.href, duration: null, variants: [{ url: full, bitrate: null, width: positive(width), height: positive(height) }] };
  }
  let preview = '';
  try { preview = validateMediaUrl(thumb, IMAGE_HOST).href; } catch { /* the preview picture is optional */ }
  return { type, thumb: preview, duration: positive(duration), variants: rankVariants(variants) };
}

export function safeFilename(value, extension) {
  const base = String(value || 'xgrab').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80).replace(/\.(mp4|gif|jpg|png|webp)$/i, '');
  return `${base || 'xgrab'}.${extension}`;
}

export function isPlaylist(url) {
  return typeof url === 'string' && /\.(?:m3u8|mpd)(?:[?#]|$)/i.test(url);
}
