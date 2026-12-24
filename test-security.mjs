import test from 'node:test';
import assert from 'node:assert/strict';
import { mediaItem, parseXPost, resolutionLabel, safeFilename, validateMediaUrl } from './src/security.js';

test('accepts X and Twitter status links and preserves attachment selection', () => {
  assert.deepEqual(parseXPost('https://x.com/alice/status/123456789/video/2?s=46'), { id: '123456789', attachment: 2 });
  assert.equal(parseXPost('https://x.com/alice/status/123456789/photo/3').attachment, 3);
  assert.equal(parseXPost('https://twitter.com/i/web/status/123456789').attachment, 1);
  assert.equal(parseXPost('https://www.x.com/i/status/123456789/').attachment, 1);
});

test('rejects unsafe, malformed, unsupported and excessive attachment URLs', () => {
  for (const value of [
    'http://x.com/alice/status/123', 'https://x.com@127.0.0.1/alice/status/123',
    'https://x.com:444/alice/status/123', 'https://notx.com/alice/status/123',
    'https://x.com/alice/status/123/video/21', 'https://x.com/alice/status/123/../../private',
    'https://x.com/alice/status/123/extra', 'https://x.com/alice/status/notanid',
  ]) assert.throws(() => parseXPost(value));
});

test('media URLs are pinned to the HTTPS X video CDN host', () => {
  assert.equal(validateMediaUrl('https://video.twimg.com/a.mp4?tag=12').hostname, 'video.twimg.com');
  for (const value of [
    'http://video.twimg.com/a.mp4', 'https://video.twimg.com.evil.test/a.mp4',
    'https://user@video.twimg.com/a.mp4', 'https://video.twimg.com:444/a.mp4',
    'https://127.0.0.1/a.mp4', 'https://video.twimg.com/a.mp4#fragment',
  ]) assert.throws(() => validateMediaUrl(value));
});

const video = (path, bitrate, codec) => ({ url: `https://video.twimg.com/ext/pu/vid/${path}/a.mp4`, bitrate, codec });

test('offers one real variant per resolution, best and most compatible first', () => {
  const { variants } = mediaItem({ type: 'video', variants: [
    video('avc1/480x270', 300), video('hevc/1280x720', 9000), video('avc1/1280x720', 2000), video('avc1/1280x720', 2500), video('avc1/1920x1080', 5000),
  ] });
  assert.deepEqual(variants.map(({ url, bitrate }) => [url.split('/').slice(-3, -1).join('/'), bitrate]), [['avc1/1920x1080', 5000], ['avc1/1280x720', 2500], ['avc1/480x270', 300]]);
  assert.equal(mediaItem({ type: 'video', variants: [{ url: 'https://video.twimg.com/tweet_video/a.mp4' }] }).variants.length, 1);
});

test('resolution labels suit landscape, portrait, square and unknown sizes', () => {
  assert.deepEqual([[1920, 1080], [1080, 1920], [720, 720], [1080, 1440], [null, null]].map(([width, height]) => resolutionLabel({ width, height })), ['1080p', '1080p', '720p', '1080p', '']);
});

test('photos use the original rendition, and every address is checked', () => {
  const photo = mediaItem({ type: 'photo', url: 'https://pbs.twimg.com/media/A.jpg', width: 100, height: 50 });
  assert.equal(photo.variants[0].url, 'https://pbs.twimg.com/media/A.jpg?name=orig');
  assert.equal(photo.thumb, 'https://pbs.twimg.com/media/A.jpg?name=medium');
  assert.equal(mediaItem({ type: 'gif', thumb: 'https://evil.test/a.jpg', variants: [{ url: 'https://video.twimg.com/a.mp4' }] }).thumb, '');
  assert.throws(() => mediaItem({ type: 'photo', url: 'https://evil.test/media/A.jpg' }), /trusted media servers/);
  assert.throws(() => mediaItem({ type: 'photo', url: 'https://video.twimg.com/a.jpg' }), /trusted media servers/);
  assert.throws(() => mediaItem({ type: 'video', variants: [{ url: 'https://evil.test/a.mp4' }] }), /trusted media servers/);
  assert.throws(() => mediaItem({ type: 'video', variants: [{ url: undefined }] }), /malformed/);
});

test('builds a safe download filename from a post id', () => {
  assert.equal(safeFilename('../../post id.mp4', 'gif'), '.._.._post_id.gif');
  assert.equal(safeFilename('123.mp4', 'gif'), '123.gif');
});
