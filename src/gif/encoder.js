import { GIFEncoder, quantize } from 'gifenc';

const BAYER = [0, 32, 8, 40, 2, 34, 10, 42, 48, 16, 56, 24, 50, 18, 58, 26, 12, 44, 4, 36, 14, 46, 6, 38, 60, 28, 52, 20, 62, 30, 54, 22, 3, 35, 11, 43, 1, 33, 9, 41, 51, 19, 59, 27, 49, 17, 57, 25, 15, 47, 7, 39, 13, 45, 5, 37, 63, 31, 55, 23, 61, 29, 53, 21];
const CLEAR = 255; // reserved index for "same as the previous frame"
const SAMPLE_PIXELS = 24000;

const clamp = (value) => (value < 0 ? 0 : value > 255 ? 255 : value);

// palette: 'adaptive' keeps one palette until frames stop fitting it (scene changes),
// 'frame' builds one per frame, 'global' uses only the palette given to prime().
export class GifWriter {
  constructor(width, height, { palette = 'adaptive', dither = 6, hold = 24 } = {}) {
    Object.assign(this, { width, height, mode: palette, hold });
    this.gif = GIFEncoder({ initialCapacity: 1 << 20 });
    this.indexes = new Uint8Array(width * height);
    this.shown = new Uint32Array(width * height);
    this.lut = new Int16Array(65536);
    this.offsets = Float32Array.from(BAYER, (value) => ((value + 0.5) / 64 - 0.5) * dither);
    this.palettes = 0;
    this.frames = 0;
  }

  get size() { return this.gif.stream.bytesView().byteLength; }

  sample(frames) {
    const each = Math.floor(SAMPLE_PIXELS / frames.length);
    const out = new Uint32Array(each * frames.length);
    frames.forEach((frame, n) => {
      const pixels = new Uint32Array(frame.buffer, frame.byteOffset, frame.byteLength >> 2);
      const step = pixels.length / each;
      for (let i = 0; i < each; i += 1) out[n * each + i] = pixels[Math.floor(i * step)];
    });
    return new Uint8Array(out.buffer);
  }

  prime(frames) {
    const sample = this.sample(frames);
    this.colors = quantize(sample, CLEAR, { format: 'rgb565' });
    this.table = this.colors.slice();
    while (this.table.length < 256) this.table.push([0, 0, 0]);
    this.lut.fill(-1);
    this.palettes += 1;
    this.fit = this.error(sample);
  }

  nearest(key) {
    // Centre of the RGB565 cell, so truncation does not darken the picture.
    const r = ((key >> 11) << 3) + 4; const g = (((key >> 5) & 63) << 2) + 2; const b = ((key & 31) << 3) + 4;
    const { colors } = this;
    let best = 0; let distance = Infinity;
    for (let i = 0; i < colors.length; i += 1) {
      const color = colors[i];
      const dr = color[0] - r; const dg = color[1] - g; const db = color[2] - b;
      const d = dr * dr + dg * dg + db * db;
      if (d < distance) { distance = d; best = i; }
    }
    this.lut[key] = best;
    return best;
  }

  error(sample) {
    let total = 0;
    for (let i = 0; i < sample.length; i += 4) {
      const r = sample[i]; const g = sample[i + 1]; const b = sample[i + 2];
      const key = ((r >> 3) << 11) | ((g >> 2) << 5) | (b >> 3);
      const color = this.colors[this.lut[key] < 0 ? this.nearest(key) : this.lut[key]];
      total += (color[0] - r) ** 2 + (color[1] - g) ** 2 + (color[2] - b) ** 2;
    }
    return total / (sample.length / 4);
  }

  add(rgba, delay) {
    if (!this.colors || this.mode === 'frame') this.prime([rgba]);
    else if (this.mode === 'adaptive' && this.error(this.sample([rgba])) > this.fit * 1.5 + 12) this.prime([rgba]);

    const { width, height, indexes, shown, lut, offsets, colors, hold } = this;
    const opaque = this.frames === 0;
    for (let y = 0, p = 0, i = 0; y < height; y += 1) {
      const row = (y & 7) << 3;
      for (let x = 0; x < width; x += 1, p += 1, i += 4) {
        const r = rgba[i]; const g = rgba[i + 1]; const b = rgba[i + 2];
        const offset = offsets[row | (x & 7)];
        const key = ((clamp(r + offset) >> 3) << 11) | ((clamp(g + offset) >> 2) << 5) | (clamp(b + offset) >> 3);
        let index = lut[key];
        if (index < 0) index = this.nearest(key);
        const color = colors[index];
        if (!opaque) {
          // Keep the old pixel when it is about as close to the source as the new one.
          const old = shown[p];
          const or = (old >> 16) - r; const og = ((old >> 8) & 255) - g; const ob = (old & 255) - b;
          const nr = color[0] - r; const ng = color[1] - g; const nb = color[2] - b;
          if (or * or + og * og + ob * ob <= nr * nr + ng * ng + nb * nb + hold) { indexes[p] = CLEAR; continue; }
        }
        indexes[p] = index;
        shown[p] = (color[0] << 16) | (color[1] << 8) | color[2];
      }
    }
    this.gif.writeFrame(indexes, width, height, {
      // Frames without their own table use the first one, so later palettes must be repeated.
      palette: opaque || this.palettes > 1 ? this.table : undefined,
      delay, dispose: 1, repeat: 0, transparent: !opaque, transparentIndex: CLEAR,
    });
    this.frames += 1;
  }

  finish() {
    this.gif.finish();
    return this.gif.bytes();
  }
}

// GIF delays are whole centiseconds; spread the rounding so playback speed stays right.
export const frameDelay = (index, fps) => (Math.round((index + 1) * 100 / fps) - Math.round(index * 100 / fps)) * 10;
