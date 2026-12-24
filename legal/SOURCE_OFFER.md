# FFmpeg WASM corresponding-source offer

This static application distributes `@ffmpeg/core` 0.13.0. The package declares GPL-2.0-or-later. This owner-prepared corresponding-source bundle contains FFmpeg and the exact source revisions pinned by the upstream single-threaded build recipe. Grab does not modify the distributed core.

## Source and build identity

- `ffmpeg.wasm`: tag `v0.13.0`, commit `446408e72652486ca7f759ee777440e93cc81d40`.
- FFmpeg: n9.0.2, commit `946fcce07b6dcd0331c8cc609192aeff5e1924f8`.
- The archive includes upstream `Dockerfile`, build scripts, patches, bindings and component sources. It includes x264, libvpx, LAME, Ogg, Theora, Vorbis, Opus, zlib, libwebp, FreeType, FriBidi, HarfBuzz, libass, zimg and dav1d at the versions pinned by the Dockerfile. The Opus release tarball is included with its upstream SHA-256 verified against the pinned checksum.
- The exact FFmpeg build configuration is in `FFMPEG-EVALUATION.md` in this repository. The bundled core itself is the unmodified upstream `@ffmpeg/core` package.

## Download the archive

The compressed archive is 91,741,072 bytes and is split into five static assets so each file stays below the Cloudflare Pages per-file asset limit:

- [`ffmpeg-source.tar.gz.part00`](source/ffmpeg-source.tar.gz.part00)
- [`ffmpeg-source.tar.gz.part01`](source/ffmpeg-source.tar.gz.part01)
- [`ffmpeg-source.tar.gz.part02`](source/ffmpeg-source.tar.gz.part02)
- [`ffmpeg-source.tar.gz.part03`](source/ffmpeg-source.tar.gz.part03)
- [`ffmpeg-source.tar.gz.part04`](source/ffmpeg-source.tar.gz.part04)

On Linux/macOS, concatenate in numeric order and verify the complete archive:

```sh
cat ffmpeg-source.tar.gz.part00 ffmpeg-source.tar.gz.part01 ffmpeg-source.tar.gz.part02 ffmpeg-source.tar.gz.part03 ffmpeg-source.tar.gz.part04 > ffmpeg-core-corresponding-source.tar.gz
printf '%s  %s\n' 'efb6aaf527f4e00ae807213351d68795303d09f196d67176147cb5c5dccda3ff' 'ffmpeg-core-corresponding-source.tar.gz' | sha256sum -c -
tar -xzf ffmpeg-core-corresponding-source.tar.gz
```

On Windows PowerShell:

```powershell
$parts = 0..4 | ForEach-Object { "ffmpeg-source.tar.gz.part{0:D2}" -f $_ }
$stream = [System.IO.File]::Create('ffmpeg-core-corresponding-source.tar.gz')
try { foreach ($part in $parts) { $input = [System.IO.File]::OpenRead($part); try { $input.CopyTo($stream) } finally { $input.Dispose() } } } finally { $stream.Dispose() }
Get-FileHash ffmpeg-core-corresponding-source.tar.gz -Algorithm SHA256
```

Complete archive SHA-256: `efb6aaf527f4e00ae807213351d68795303d09f196d67176147cb5c5dccda3ff`.

The un-split archive is also prepared locally at `source-offer/ffmpeg-core-corresponding-source.tar.gz` for review. The source offer must be deployed beside the core binary so recipients can download matching source from the same site.

## Notices and patent scope

See [third-party notices](THIRD_PARTY_NOTICES.md) and [licence texts](LICENCE_TEXTS.md). FFmpeg's [official legal checklist](https://ffmpeg.org/legal.html) calls for exact corresponding source and a recorded build configuration; this archive provides those for the distributed core. x264 is GPL-2.0 and its [licensing information](https://x264.org/licensing/) says H.264 use will likely require a patent licence. Removing a GPL component or building an LGPL core would not by itself establish patent clearance. This offer does not grant codec patent rights and does not choose a licence for Grab's own code.
