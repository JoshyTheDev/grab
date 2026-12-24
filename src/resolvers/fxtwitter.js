import { mediaItem, isPlaylist, MAX_ATTACHMENTS } from '../security.js';
import { fetchMetadata, unavailable } from './metadata.js';

// The only service found that lists every video variant. Its operators document the API for
// use by other projects: https://docs.fxembed.com/api/introduction/
export async function resolveFxTwitter(post, options) {
  const data = await fetchMetadata(`https://api.fxtwitter.com/Twitter/status/${post.id}`, { ...options, service: 'FxTwitter', attempts: 1 });
  if (data?.code === 401) throw Object.assign(new Error('That post is private, so xgrab cannot open it.'), { final: true });
  if (data?.code !== 200 || !data.tweet || typeof data.tweet !== 'object') throw unavailable();
  const { tweet } = data;
  const quote = tweet.quote;
  const quoted = typeof quote?.id === 'string' && /^\d{1,22}$/.test(quote.id) && quote.id !== post.id;
  return [...attachments(tweet), ...(quoted ? attachments(quote).map((item) => ({ ...item, quoted: true, sourceId: quote.id })) : [])];
}

function attachments(tweet) {
  const all = tweet.media?.all ?? [];
  if (!Array.isArray(all) || all.length > MAX_ATTACHMENTS) throw new Error('The public metadata service returned an invalid media list.');
  return all.filter((entry) => ['photo', 'video', 'gif'].includes(entry?.type)).flatMap((entry) => {
    // Each surviving variant can trigger a CDN size probe.
    if ([entry.variants, entry.formats].some((list) => Array.isArray(list) && list.length > 32)) {
      throw new Error('The public metadata service returned too many media variants.');
    }
    const codecs = new Map((Array.isArray(entry.formats) ? entry.formats : []).map((format) => [format?.url, format?.codec]));
    const variants = (Array.isArray(entry.variants) ? entry.variants : [])
      .filter((variant) => variant?.content_type === 'video/mp4' && !isPlaylist(variant.url))
      .map((variant) => ({ url: variant.url, bitrate: variant.bitrate, codec: codecs.get(variant.url) }));
    if (entry.type !== 'photo' && !variants.length && isPlaylist(entry.url)) return [];
    return [mediaItem({ ...entry, thumb: entry.thumbnail_url, variants: variants.length ? variants : [{ url: entry.url }] })];
  });
}
