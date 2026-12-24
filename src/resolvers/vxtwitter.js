import { mediaItem, isPlaylist, MAX_ATTACHMENTS } from '../security.js';
import { fetchMetadata } from './metadata.js';

// The fallback. It gives only the best video URL, so no quality choice is offered.
export async function resolveVxTwitter(post, options) {
  const data = await fetchMetadata(`https://api.vxtwitter.com/Twitter/status/${post.id}`, { ...options, service: 'vxTwitter', attempts: 2 });
  if (!data || typeof data !== 'object' || !Array.isArray(data.mediaURLs) || data.mediaURLs.length > MAX_ATTACHMENTS) throw new Error('The public metadata service returned an invalid media list.');
  const extended = Array.isArray(data.media_extended) && data.media_extended.length === data.mediaURLs.length ? data.media_extended : [];
  return data.mediaURLs.flatMap((url, index) => {
    if (isPlaylist(url)) return [];
    const entry = extended[index] || {};
    const type = { image: 'photo', gif: 'gif', video: 'video' }[entry.type] || (/^https:\/\/pbs\.twimg\.com\//.test(url) ? 'photo' : 'video');
    return [mediaItem({ type, url, thumb: entry.thumbnail_url, width: entry.size?.width, height: entry.size?.height, duration: entry.duration_millis / 1000, variants: [{ url }] })];
  });
}
