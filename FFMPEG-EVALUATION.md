# FFmpeg core evaluation

This is a local engineering comparison on the Chromium build available in the development environment. The input was the checked-in synthetic H.264 MP4 fixture, 1920×1080, 4 seconds, 7,576,105 bytes. GIF settings were 480 pixels wide and 12 fps. RSS is the renderer process RSS sampled from the host every 20 ms; it includes the browser process baseline and is not a portable per-WASM heap measurement. Timings are single-run observations and will vary by device and browser.

| Measurement | Current `@ffmpeg/core` 0.13.0 | Reduced local build |
| --- | ---: | ---: |
| Gzip WASM served | 12,233,693 bytes (11.67 MiB) | 5,151,147 bytes (4.91 MiB) |
| Uncompressed WASM | 34,716,119 bytes (33.09 MiB) | 11,764,851 bytes (11.22 MiB) |
| Browser core initialization to input preparation | 265 ms | 241 ms |
| Conversion after initialization | 1,286 ms | 1,804 ms |
| Total click to finished GIF | 1,551 ms | 2,045 ms |
| Peak renderer RSS | 367 MiB | 472 MiB |
| Output | 696,415-byte GIF, 480×270, 48 frames, 4.00 s | Identical bytes and SHA-256 |

The reduced core cuts transferred WASM by 57.9% and raw WASM by 66.1%. In this run, it used 105 MiB more peak renderer RSS and converted 40% more slowly. The GIF output was byte-identical. RSS and timing are not enough to claim universal differences, but they do not justify replacing the current core for a bundle-only saving. Retain the upstream core unless a repeatable, broader device benchmark establishes an acceptable memory and speed tradeoff.

## OOM cause and components

The first reduced build omitted FFmpeg's `null` and `format` filters. Its GIF filter graph failed with FFmpeg `-48` (out of memory) on the 1080p input. Adding both filters allowed the same 1080p conversion to complete. The existing upstream core also completed the same conversion. This points to the incomplete filter graph configuration, not a necessary larger WASM heap, as the reproducible cause. The current web regression test covers this fixture and probes the generated GIF with ffprobe.

The app decodes only the first video stream and explicitly maps `0:v:0` with `-an`; it does not need an audio decoder or encoder for GIF output. The successful reduced prototype enabled MOV/Matroska/WebM demuxers, file protocol, H.264/HEVC/VP9/AV1/MPEG-4/MJPEG/ProRes decoders (plus FFmpeg's selected H.263 dependency), their parsers, GIF encoder/muxer, and `null`, `format`, `fps`, `scale`, `split`, `palettegen`, and `paletteuse` filters. It disabled network protocols and all other encoders, including x264. FFmpeg's shared utility, codec, format, filter, scaling, and resampling libraries remain part of the core build; no resampling is used by the app.

The upstream single-threaded core contains the broader feature set in its pinned recipe: x264, libvpx, LAME, Ogg, Theora, Vorbis, Opus, zlib, libwebp, FreeType, FriBidi, HarfBuzz, libass, zimg and dav1d. x264 is a GPL component; x265 is only added by the upstream multithreaded build. Removing x264 and building FFmpeg without `--enable-gpl` makes the prototype report LGPL-2.1-or-later. That is a software-licence result, not a patent clearance: H.264 and other codec patent exposure must be assessed separately for the operator and distribution model.

## Reproduction

The reduced prototype was built from ffmpeg.wasm tag `v0.13.0` / commit `446408e72652486ca7f759ee777440e93cc81d40`, FFmpeg `946fcce07b6dcd0331c8cc609192aeff5e1924f8` (n9.0.2), and Emscripten 6.0.10. It used the upstream ffmpeg.wasm patches, bindings, and single-threaded Asyncify linker flags, with this FFmpeg configure selection:

```text
--disable-everything
--enable-avcodec --enable-avformat --enable-swscale --enable-avutil
--enable-avfilter --enable-swresample
--enable-demuxer=mov,matroska,webm --enable-protocol=file
--enable-decoder=h264,hevc,vp9,av1,mpeg4,mjpeg,prores
--enable-parser=h264,hevc,vp9,av1,mpeg4video,mjpeg
--enable-encoder=gif --enable-muxer=gif
--enable-filter=null,format,fps,scale,split,palettegen,paletteuse
```

The app continues to load its current core only after GIF conversion is requested. The MP4-only regression asserts that no WASM request occurs. Build assets are regenerated from the pinned `@ffmpeg/core` package by `npm run build`.

## Existing limits

For the 7.22 MiB fixture, the current core renderer was 203 MiB RSS before conversion and peaked at 367 MiB, a 164 MiB observed increase. The reduced core peaked at 472 MiB, a 269 MiB increase. The configured estimate for that input is 310 MiB (three input-sized copies plus a 256 MiB WASM reserve and 32 MiB output allowance). One desktop sample cannot validate a cross-device worst case, but it supports keeping the existing admission estimate as a conservative budget rather than raising the 64 MiB input ceiling.

The 300-second duration ceiling is not a direct memory measurement. It bounds conversion time and output growth: at 15 fps, a 5-minute clip can produce 4,500 GIF frames, and output is separately capped at 32 MiB. The 64 MiB, 300-second, and 32 MiB values remain configurable; this pass did not establish safe higher values for low-memory mobile browsers. A defensible increase needs repeated measurements across real mobile devices and longer, higher-resolution clips. The 720-pixel and 15-fps caps are conversion-work controls, not FFmpeg input limitations.
