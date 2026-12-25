# Grab by Astronode

A static, account-free client for saving videos, GIFs and images from public X posts. Media goes straight from X to your browser. There is no homelab dependency, advertising or visitor tracking. The one server-side part is a small optional [statistics Worker](stats/worker.js) that keeps aggregate export totals, and receives reports unless you turn that off in Settings.

The original Python CLI/FastAPI edition remains a separate self-hostable application. This standalone repository contains only the browser edition.

## Run and verify locally

Requirements: Node.js 22 or newer, npm, FFmpeg/ffprobe for test fixture verification, OpenSSL for the test network guard, and Playwright browser runtimes for Chromium, Firefox, and WebKit.

```sh
npm ci
npm run dev
```

The local Vite server binds to `127.0.0.1:4173`. To run the production build, bundle guard, unit tests, and all browser projects:

```sh
npm test
```

For a clean machine, install the test browsers first with `npx playwright install chromium firefox webkit`, and generate the synthetic test videos with `node scripts/make-fixtures.mjs`. Run the Retro design with `GRAB_DESIGN=retro npx playwright test`. Linux WebKit may also need the distribution dependencies listed by Playwright's `install-deps` command. Browser tests use synthetic local media fixtures and simulated resolver/CDN responses; they do not load-test X or vxTwitter. Playwright's WebKit on Linux sometimes refuses an intact video and plays it on the next try, so CI retries the WebKit projects up to twice and reports those runs as flaky.

## Search and guide pages

The guides are Markdown in [content/](content/), turned into pages by `scripts/build-pages.mjs` alongside the legal pages. Titles and descriptions are in its `PAGES` list; the home page's are in `index.html`. Keep the guides true to what the app does. `test-seo.mjs` checks addresses, the sitemap and structured data.

## Static architecture

1. The page accepts `x.com` and `twitter.com` status links. Appending `/video/N` or `/photo/N` selects attachment N.
2. The browser sends the post ID to `api.fxtwitter.com`, which lists every attachment and video variant. If that fails it asks `api.vxtwitter.com`, which gives only the best video URL, so no quality choice appears. No cookies or credentials are sent.
3. Every returned URL is validated, and files come directly from `video.twimg.com` or `pbs.twimg.com`. No media passes through the host.
4. The controls follow the attachment. Videos offer MP4 or GIF and a quality; native GIFs start on GIF; photos download as delivered (`name=orig`), one at a time or all together.
5. Files stream chunk by chunk into the browser's private disk storage, and preview, saving and conversion read from there. A dropped connection resumes where it stopped. Up to 1 GB is kept for reuse, oldest deleted first.
6. GIF conversion uses the browser's video decoder and a small encoder in a Web Worker; a locally hosted FFmpeg WASM core loads only if that fails. A video the browser cannot preview is still converted: both converters read the file itself. WebKit on Linux never starts FFmpeg automatically, because compiling it there takes over 16 GB of memory and the tab is killed.

Facts the design relies on:

- X does not publish the original file of a GIF, only a silent MP4. The **Original** preset copies that MP4's size and speed, up to 1280 px and 50 fps, and drops to 480 px if the result passes the output limit.
- Resolution labels come from the file's own address (the shorter side), because the size reported for a post is often that of the upload rather than of the file X serves.
- File sizes are X's own, from a `HEAD` request. "about" marks an estimate from the bitrate, used only when that fails.
- A GIF from an ordinary video uses the smallest variant at least 1.5 times as wide as the GIF, or one already downloaded.

The resolver has a timeout; a video download is stopped only when no data arrives for 30 seconds, so long downloads are fine. The resolver gets one retry for network/5xx failures. A CDN 401/403/404/410 causes one metadata refresh and media retry. Rate limits, malformed JSON, unavailable posts, CORS failures, and expired links produce specific messages.

Direct browser-to-X metadata endpoint tests and why an adapter is still needed are documented in [resolver research](RESOLVER-RESEARCH.md).

### Resource budgets

MP4 downloads and GIF conversion have separate limits. Build-time settings are in `.env.example` (`VITE_XGRAB_*`).

| | Limit | Why |
|---|---|---|
| MP4 with disk storage (HTTPS) | the browser's free storage, checked before downloading | Page memory stays flat at any size; 4.7 GB was saved intact in Chromium and 2.2 GB in Firefox |
| MP4 without it (plain HTTP, some private windows) | half the memory budget, 402 MB by default | Held in memory, WebKit used about twice the video's size |
| iOS share sheet | a third of the budget, 268 MB by default | WebKit's source copies a shared file about three times; larger files go to Files instead |
| GIF from a video | 5-minute source, 32 MiB output, 720 px, 15 fps | A detailed 3:16 clip at Balanced already lands around 32 MB |

There is no MP4 duration limit. Quality is never reduced: the resolver's MP4 is saved byte for byte. The temporary file is deleted when another video is loaded, on cancel, on error, and on the next visit if a tab was closed. The memory budget is 768 MiB, or less when the browser reports a small device.

A single active operation is allowed. Temporary FFmpeg files are removed after conversion; cancellation terminates the worker and releases its in-memory filesystem. Blob URLs are revoked when media changes and on page exit.

Browsers do not expose a portable way for a webpage to impose a hard process-RSS cap. Grab enforces the limits above and rejects FFmpeg conversions whose conservative working-set estimate exceeds the configured/device-aware budget. This is not a kernel-enforced memory ceiling; the browser or OS may still terminate a tab under system pressure. `navigator.deviceMemory` is missing or rounded in some browsers, so unknown devices use the configured default budget.

### Saving on iPhone

Over HTTPS, **Download** opens the iOS share sheet with the real file (Save Video or Save Images, Save to Files, apps). Tap again to reopen it; nothing is fetched or converted twice. Where file sharing is unavailable, including plain-HTTP pages, and for videos over the share limit, the button downloads the file normally, and MP4 on plain HTTP also gets a link to X's copy. In-app browsers may ignore downloads; use Safari. Desktop always downloads. A share-menu Shortcut lives in [shortcut/](shortcut/README.md).

### GIF conversion (experimental browser-native pipeline)

Fast is 360 px/8 fps, Balanced 480 px/12 fps, High 720 px/15 fps with a palette per frame. Fast and Balanced reuse one palette until the picture stops fitting it.

Frames come from WebCodecs on HTTPS or localhost. Browsers hide WebCodecs from plain-HTTP pages, so a LAN address uses a muted `<video>` played at 2x instead. FFmpeg WASM remains the fallback. Force a route with `?engine=webcodecs|video|seek|ffmpeg`; compare all of them on a device with `?diagnostics=1`, load a video, choose GIF, then **Compare GIF converters**.

## Security and privacy

- URL parser allows only X/Twitter post hosts and an exact status/attachment path.
- Every resolver attachment is checked against HTTPS `video.twimg.com` or `pbs.twimg.com`; redirects are rejected and the response's final URL is checked.
- Metadata is size bounded and structurally validated; the media stream is counted while downloading, including when `Content-Length` is absent.
- No user value is interpolated into shell commands or paths. Output names use only a normalized numeric status ID.
- Cloudflare Pages `_headers` carries CSP, frame restrictions, no-referrer, MIME sniffing protection, transport security, and restrictive device permissions. No external JS, CSS, fonts, or analytics are loaded.
- See [Privacy](legal/PRIVACY.md) for the data flows and hosting-provider disclosures.
- `npm audit` and the lockfile protect the pinned build/runtime dependency graph. Third-party metadata remains a trust and availability dependency.

## Licensing

The local FFmpeg core is declared **GPL-2.0-or-later**; the `@ffmpeg/ffmpeg` wrapper is MIT. GPL-enabled codec components are linked into the core, so the wrapper's MIT licence does not remove the core's GPL obligations. The deployed output includes both licence texts, notices, and a corresponding-source offer at `/licences.html` and `/source.html`. `scripts/build-pages.mjs` generates those pages, `/privacy.html`, `/terms.html` and the licence pages from `legal/*.md` and `public/licenses/`; edit the sources, not the generated files.

Grab's own code is licensed **GPL-2.0-or-later**; see [LICENSE](LICENSE). The Python edition's licence is a separate decision.

The reduced-core experiment and its measured tradeoffs are recorded in [FFmpeg evaluation](FFMPEG-EVALUATION.md). It is not the distributed core: it used more peak renderer memory and converted more slowly in the measured 1080p case, despite a smaller download.

## Deployment

The public site is https://grab.astronode.net, on Cloudflare Pages with a statistics Worker and D1 database, all on Free plans. See [deployment and rollback](DEPLOYMENT.md).

The private preview keeps its existing activity history. Browser storage is scoped to an origin, so the public domain starts with fresh preferences and activity.

## Worldwide totals

The public site shows how many files people have exported. Reporting is **on by default**, and turning it off in Settings is remembered on that device. A report is four numbers (videos, GIFs, images, bytes) with no post, user or device identifier. Remembering local activity on the device is a separate setting, off by default.

The totals count exports handed to a browser or share sheet, **not confirmed saves or exact downloads**. They miss people who turn reporting off, iOS downloads outside the share sheet, and anything over a limit. A desktop download still counts if you then cancel a Save dialog. Anyone can send a false report.

| Safeguard in [stats/worker.js](stats/worker.js) | Limit |
|---|---|
| One report | 1 video up to 1 GiB, 1 GIF up to 128 MiB, or up to 8 images totalling no more than 32 MiB per image |
| All reports in one UTC day | 20,000 reports, 30,000 files and 1 TiB, checked in the same statement that writes |
| One connecting IP, per Cloudflare location (approximate) | 10 reports and 30 reads a minute |
| Page | Reads only while the totals are visible, every 5 minutes, backing off to hourly on failure |

Downloads never wait for or depend on the statistics service. Setup is in [DEPLOYMENT.md](DEPLOYMENT.md).

Export comments are available for JPEG, PNG, GIF and compatible MP4s with a terminal metadata box. Existing MP4 comments, other MP4 layouts and WebP are exported unchanged. The preference to disable attribution keeps original downloads byte for byte. Converted GIFs are still generated locally.

## Licence

Grab’s own code is licensed under the [GNU General Public License, version 2](LICENSE)
or, at your option, any later version. Third-party components retain their own
licences. See the [third-party notices](legal/THIRD_PARTY_NOTICES.md) and
[FFmpeg corresponding source](legal/SOURCE_OFFER.md).
