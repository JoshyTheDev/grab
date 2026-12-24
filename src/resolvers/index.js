import { MAX_ATTACHMENTS } from '../security.js';
import { resolveFxTwitter } from './fxtwitter.js';
import { resolveVxTwitter } from './vxtwitter.js';

// Adapter boundary: any anonymous, CORS-enabled source that returns the same items can be
// added here. The second service is asked only when the first cannot answer.
export async function lookupPost(post, options) {
  if (post.broadcast) {
    throw new Error('Grab cannot check or download standalone X broadcasts. Its metadata providers only support posts, and X may block browser access to replay streams. Open the broadcast on X to check its status.');
  }
  const errors = [];
  let items;
  for (const resolve of [resolveFxTwitter, resolveVxTwitter]) {
    try { items = await resolve(post, options); break; }
    catch (error) {
      if (options.signal?.aborted || error.final) throw error;
      errors.push(error);
    }
  }
  if (!items) throw errors.find((error) => error.unavailable) || errors.at(-1);
  if (!items.length) throw new Error('No photos, videos or GIFs were found in that post.');
  if (items.length > MAX_ATTACHMENTS) throw new Error('The public metadata service returned an invalid media list.');
  if (post.attachment > items.length) throw new Error(`Attachment ${post.attachment} was not found. This post has ${items.length}.`);
  return items;
}
