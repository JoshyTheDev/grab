import { copyFile, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { gzipSync } from 'node:zlib';

const source = resolve('node_modules/@ffmpeg/core/dist/esm');
const target = resolve('public/ffmpeg');
await mkdir(target, { recursive: true });
await rm(resolve(target, 'ffmpeg-core.wasm'), { force: true });
await copyFile(resolve(source, 'ffmpeg-core.js'), resolve(target, 'ffmpeg-core.js'));
const wasm = await readFile(resolve(source, 'ffmpeg-core.wasm'));
const compressed = gzipSync(wasm, { level: 9 });
await writeFile(resolve(target, 'ffmpeg-core.wasm.gz'), compressed);
console.log(`Prepared FFmpeg core: JS ${(await stat(resolve(target, 'ffmpeg-core.js'))).size} bytes, compressed WASM ${compressed.byteLength} bytes`);
