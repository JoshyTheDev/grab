# Third party notices

The browser edition distributes `@ffmpeg/core` as locally hosted `ffmpeg-core.js` and a gzip-compressed `ffmpeg-core.wasm`. The package declares **GPL-2.0-or-later**. The core is built with GPL-enabled FFmpeg and linked codec libraries. The FFmpeg WASM JavaScript wrapper `@ffmpeg/ffmpeg` is **MIT** licensed. The FFmpeg core licence applies regardless of the wrapper's MIT licence.

| Component | Pinned source | Licence / notice |
| --- | --- | --- |
| FFmpeg core | n9.0.2, commit `946fcce07b6dcd0331c8cc609192aeff5e1924f8` | LGPL-2.1-or-later base; this build is GPL-2.0-or-later because it enables x264 and `--enable-gpl`. |
| x264 | commit `b35605ace3ddf7c1a5d67a2eb553f034aef41d55` | GPL-2.0; x264 upstream also identifies possible H.264 patent licensing. |
| libvpx | 1.17.0, commit `6df3ec34557879fff673706f4a1d9fbd0f3a6f0e` | BSD 3-Clause. |
| LAME | 3.100, commit `2badea1974ae36cb8312afe99cff1e6b3b5decee` | LGPL-2.0; see its included COPYING file. |
| Ogg / Theora | 1.3.6 / 1.2.0, commits `be05b13e98b048f0b5a0f5fa8ce514d56db5f822` / `8e4808736e9c181b971306cc3f05df9e61354004` | BSD-style notices in each source tree. |
| Vorbis / Opus | 1.3.7 / 1.6.1, commits `0657aee69dec8508a0011f47f3b69d7538e9d262` / release archive SHA-256 `6ffcb593207be92584df15b32466ed64bbec99109f007c82205f0194572411a1` | BSD-style notices in each source tree. |
| zlib / libwebp | 1.3.2 / 1.6.0, commits `da607da739fa6047df13e66a2af6b8bec7c2a498` / `4fa21912338357f89e4fd51cf2368325b59e9bd9` | zlib / BSD 3-Clause. |
| FreeType / FriBidi | 2.14.3 / 1.0.17, commits `0a0221a1347e2f1e07c395263540026e9a0aa7c7` / `b93119f5fdc7ea47672cc304c1455ffa6dfe7536` | FreeType License (FTL) / LGPL-2.1-or-later. |
| HarfBuzz / libass | 14.5.0 / 0.17.5, commits `863d3f7787c6df18d20e4535c5906bf3eb803bd5` / `4a05d8127f525943ebf45fdc6497c9e665947f0d` | MIT / ISC. |
| zimg / dav1d | 3.0.6 / 1.5.4, commits `f819b14e8f39d1282400b0d9543e8ef73c1b2bbd` / `54706fc6bc0cdecab7e9593974a4039cc038fca7` | WTFPL-2 / BSD 2-Clause; see each included COPYING file. |
| `@ffmpeg/ffmpeg` | 0.13.0 | MIT; browser worker wrapper. |
| gifenc | 1.0.3 | [MIT](licenses/GIFENC-MIT.txt); GIF quantisation and encoding. |
| Mediabunny | 1.66.8, unmodified ([matching npm source package](https://registry.npmjs.org/mediabunny/-/mediabunny-1.66.8.tgz)) | [MPL-2.0](licenses/MEDIABUNNY-MPL-2.0.txt); MP4 demuxing for WebCodecs. |
| Vite | 8.4.5 | MIT; build tool only, not in runtime assets. |
| Playwright | 1.66.1 | Apache-2.0; test dependency only, not in runtime assets. |

## Full licence texts

- [GNU GPL 2.0](licenses/GPL-2.0.txt), which applies to the FFmpeg core
- [FFmpeg WASM wrapper, MIT](licenses/FFMPEG-WASM-MIT.txt)
- [gifenc, MIT](licenses/GIFENC-MIT.txt)
- [Mediabunny, MPL-2.0](licenses/MEDIABUNNY-MPL-2.0.txt)
- [Geist Mono, OFL 1.1](licenses/GEIST-MONO-OFL.txt)
- [Space Mono, OFL 1.1](licenses/SPACE-MONO-OFL.txt)
- [Jersey 10, OFL 1.1](licenses/JERSEY-10-OFL.txt)

## Notes on the table

The table lists the external libraries from the upstream single-threaded build recipe. The complete source snapshots and each project's license/copyright notices are included in the [corresponding-source archive](SOURCE_OFFER.md). The core includes x264 even though Grab's GIF path does not encode H.264. No codec patent licence is included with the npm package.

Core package integrity from the lockfile: `sha512-X1UxYeEXkfL26KLzw6sRw/fOq42rtNDHGyue1sX8gOTGVe5QHTaEgvD7Tu/fgQdoCqONrVHLaV2DZeK8xGJdPQ==`.

## Corresponding source

See the [FFmpeg source page](SOURCE_OFFER.md) for the exact upstream source release, build recipe, pinned FFmpeg revision, package archive, and build instructions corresponding to the distributed core.

## Grab browser-edition code

Grab’s own code is licensed under GNU GPL version 2 or, at your option, any later version. Third-party components retain their respective licences.

The wordmarks are drawn for Grab and use no font. The interface uses three fonts, each under the SIL Open Font License 1.1: [Geist Mono](licenses/GEIST-MONO-OFL.txt), [Space Mono](licenses/SPACE-MONO-OFL.txt) and [Jersey 10](licenses/JERSEY-10-OFL.txt). They are served from this site as Latin subsets in WOFF2 format.
