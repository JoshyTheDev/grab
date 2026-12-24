// Writes the synthetic videos the tests use. They are generated, never committed.
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';

const video = (size, rate) => ['-f', 'lavfi', '-i', `testsrc2=size=${size}:rate=${rate}`];
const encode = ['-c:v', 'libx264', '-profile:v', 'baseline', '-pix_fmt', 'yuv420p', '-movflags', '+faststart'];
const make = (name, ...args) => execFileSync('ffmpeg', ['-v', 'error', '-y', ...args, `tests/fixtures/${name}`], { stdio: 'inherit' });

mkdirSync('tests/fixtures', { recursive: true });
make('tiny.mp4', ...video('160x90', 10), '-f', 'lavfi', '-i', 'sine', '-t', '2', ...encode, '-c:a', 'aac');
make('long.mp4', ...video('320x180', 5), '-t', '30', ...encode, '-b:v', '150k');
// Padded to a constant bitrate: over 5 MiB for the tests of larger downloads, and still easy to decode.
make('larger.mp4', ...video('1920x1080', 24), '-t', '4', ...encode, '-b:v', '15M', '-minrate', '15M', '-maxrate', '15M', '-bufsize', '15M', '-x264-params', 'nal-hrd=cbr');
