// Compare GIF filter graphs in the real WASM core with identical input and output settings.
// node scripts/bench-gif.mjs <video.mp4> [chromium|webkit] [runs]   (needs a current `npm run build`)
import { execFileSync, spawn } from 'node:child_process';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, basename } from 'node:path';
import playwright from '@playwright/test';

const [input, engineName = 'webkit', runs = '3'] = process.argv.slice(2);
const W = 480; const FPS = 12;
const scale = (flags) => `fps=${FPS},scale=${W}:-1:flags=${flags}`;
const graph = ({ flags = 'lanczos', pre = '', pick = '', gen = '', use = '' } = {}) => `${scale(flags)}${pre},split[v][p];[p]${pick}palettegen${gen}[pal];[v][pal]paletteuse${use}`;
const sampled = "select='not(mod(n,6))',";
const stages = {
  'decode': ['-f', 'null', '-'],
  'decode+scale': ['-vf', scale('lanczos'), '-f', 'null', '-'],
  'decode+scale+palettegen': ['-vf', `${scale('lanczos')},palettegen`, '-f', 'null', '-'],
  'all but GIF encoding': ['-vf', graph(), '-f', 'null', '-'],
};
const bayer = (n) => `=dither=bayer:bayer_scale=${n}:diff_mode=rectangle`;
// name: [filter graph, extra decoder options]
const gifs = {
  original: [graph()],
  'sampled palette': [graph({ pick: sampled })],
  'sampled, bayer 3': [graph({ pick: sampled, use: bayer(3) })],
  'sampled, bayer 4': [graph({ pick: sampled, use: bayer(4) })],
  'sampled, bayer 5': [graph({ pick: sampled, use: bayer(5) })],
  'sampled, no dither': [graph({ pick: sampled, use: '=dither=none:diff_mode=rectangle' })],
  'sampled, bayer 4, bilinear': [graph({ flags: 'bilinear', pick: sampled, use: bayer(4) })],
  'sampled, bayer 4, deblock refs only': [graph({ pick: sampled, use: bayer(4) }), ['-skip_loop_filter', 'noref']],
  'sampled, bayer 4, no deblock': [graph({ pick: sampled, use: bayer(4) }), ['-skip_loop_filter', 'all']],
};
const server = spawn(process.execPath, ['scripts/serve-dist.mjs'], { env: { ...process.env, TEST_PORT: '4199' }, stdio: 'ignore' });
await new Promise((done) => setTimeout(done, 500));
const browser = await playwright[engineName].launch();
try {
  const page = await browser.newPage();
  await page.route('**/bench-lib/*', async (route) => route.fulfill({ contentType: 'text/javascript', body: await readFile(join('node_modules/@ffmpeg/ffmpeg/dist/esm', basename(new URL(route.request().url()).pathname))) }));
  await page.route('**/bench.mp4', async (route) => route.fulfill({ contentType: 'video/mp4', body: await readFile(input) }));
  await page.goto('http://127.0.0.1:4199/');
  await page.evaluate(async () => {
    const { FFmpeg } = await import('/bench-lib/index.js');
    const wasm = await (await fetch('/ffmpeg/ffmpeg-core.wasm.gz')).blob();
    const engine = new FFmpeg();
    await engine.load({ coreURL: '/ffmpeg/ffmpeg-core.js', wasmURL: URL.createObjectURL(wasm) });
    await engine.writeFile('in.mp4', new Uint8Array(await (await fetch('/bench.mp4')).arrayBuffer()));
    window.bench = async (args, output, decoder = []) => {
      const began = performance.now();
      const code = await engine.exec([...decoder, '-i', 'in.mp4', '-map', '0:v:0', '-an', ...args]);
      const ms = performance.now() - began;
      if (code) throw new Error(`exit ${code}: ${args}`);
      if (!output) return { ms };
      const bytes = await engine.readFile(output);
      await engine.deleteFile(output);
      let binary = ''; for (let i = 0; i < bytes.length; i += 32768) binary += String.fromCharCode(...bytes.subarray(i, i + 32768));
      return { ms, gif: btoa(binary) };
    };
  });
  const directory = await mkdtemp(join(tmpdir(), 'xgrab-bench-'));
  const rows = Object.fromEntries([...Object.keys(stages), ...Object.keys(gifs)].map((name) => [name, { times: [] }]));
  for (let run = 0; run < Number(runs); run += 1) {
    for (const [name, args] of Object.entries(stages)) rows[name].times.push((await page.evaluate((a) => window.bench(a), args)).ms);
    for (const [name, [filter, decoder]] of Object.entries(gifs)) {
      const { ms, gif } = await page.evaluate(([a, d]) => window.bench(a, 'out.gif', d), [['-vf', filter, '-loop', '0', 'out.gif'], decoder]);
      rows[name].times.push(ms);
      if (run) continue;
      const path = join(directory, `${name.replace(/\W+/g, '-')}.gif`);
      await writeFile(path, Buffer.from(gif, 'base64'));
      const log = execFileSync('bash', ['-c', `ffmpeg -hide_banner -i "$1" -i "$2" -filter_complex "[0:v]${scale('lanczos')},settb=1/${FPS},setpts=N,format=rgb24[a];[1:v]settb=1/${FPS},setpts=N,format=rgb24[b];[a][b]ssim" -f null - 2>&1`, '_', input, path], { encoding: 'utf8' });
      rows[name].ssim = Number(log.match(/All:([\d.]+)/)?.[1]).toFixed(3);
      rows[name].MiB = (Buffer.byteLength(gif, 'base64') / 1048576).toFixed(2);
    }
  }
  const median = (list) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)];
  console.log(engineName, basename(input), `${runs} runs, median ms; GIFs in ${directory}`);
  console.table(Object.fromEntries(Object.entries(rows).map(([name, { times, ...rest }]) => [name, { ms: Math.round(median(times)), ...rest }])));
} finally {
  await browser.close();
  server.kill();
}
