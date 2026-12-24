import test from 'node:test';
import assert from 'node:assert/strict';
import { shortcutUrl, effectiveMemoryBudgetMiB, estimatedConversionMiB, memoryVideoLimit, shareLimit, ffmpegExhaustsMemory } from './src/config.js';

test('memory admission shrinks on devices with less reported memory', () => {
  assert.equal(effectiveMemoryBudgetMiB(1), 256);
  assert.equal(effectiveMemoryBudgetMiB(2), 512);
  assert.equal(effectiveMemoryBudgetMiB(undefined), 768);
});

test('working-set estimate accounts for input copies, core reserve and output cap', () => {
  assert.equal(estimatedConversionMiB(1024 * 1024), 291);
  assert.ok(estimatedConversionMiB(64 * 1024 * 1024) < effectiveMemoryBudgetMiB(4));
});

test('in-memory and shared videos stay within the memory budget once copied', () => {
  for (const device of [1, 4, undefined]) {
    const budget = effectiveMemoryBudgetMiB(device) * 1048576;
    assert.ok(memoryVideoLimit(device) * 2 <= budget);
    assert.ok(shareLimit(device) * 3 <= budget);
  }
});

test('the Shortcut section only accepts a local file or a real iCloud link', () => {
  for (const good of ['/xgrab.shortcut', `https://www.icloud.com/shortcuts/${'a1'.repeat(16)}`]) assert.equal(shortcutUrl(good), good);
  for (const bad of [undefined, '', 'javascript:alert(1)', '//evil.example/x.shortcut', 'https://www.icloud.com/shortcuts/example']) assert.equal(shortcutUrl(bad), '');
});

test('only WebKit on desktop Linux is kept away from FFmpeg', () => {
  const webkit = 'AppleWebKit/605.1.15 (KHTML, like Gecko)';
  assert.ok(ffmpegExhaustsMemory(`Mozilla/5.0 (X11; Linux x86_64) ${webkit} Version/18.0 Safari/605.1.15`));
  assert.ok(ffmpegExhaustsMemory(`Mozilla/5.0 (X11; Ubuntu; Linux x86_64) ${webkit} Version/18.0 Safari/605.1.15`));
  assert.ok(!ffmpegExhaustsMemory('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36'));
  assert.ok(!ffmpegExhaustsMemory('Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0'));
  assert.ok(!ffmpegExhaustsMemory(`Mozilla/5.0 (Linux; Android 15) ${webkit} Chrome/140.0 Mobile Safari/537.36`));
  assert.ok(!ffmpegExhaustsMemory(`Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ${webkit} Version/18.0 Safari/605.1.15`));
});
