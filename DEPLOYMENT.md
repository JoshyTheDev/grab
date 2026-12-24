# Cloudflare Pages deployment and rollback

This guide prepares a static Pages deployment. It does not create a Cloudflare project or publish anything.

## Build configuration

The repo includes `wrangler.toml` with `pages_build_output_dir = "./dist"`. Cloudflare Pages project settings should be:

- Root directory: repository root.
- Framework preset: Vite (or no preset with the same settings).
- Build command: `npm ci && npm run build && npm run check:bundle`.
- Build output directory: `dist`.
- Node.js version: 22 or newer.
- Functions directory: none. The optional statistics Worker uses only the exact production /api/stats route.
- Free Pages currently permits 20,000 assets per site and 25 MiB per asset; this build's largest file is the compressed FFmpeg core, about 11.67 MiB. See Cloudflare's [Pages limits](https://developers.cloudflare.com/pages/platform/limits/).

Optional budget variables are build-time Vite values. Start from `.env.example`; define any changed `VITE_XGRAB_*` values in Pages build variables before building. These values are compiled into client JavaScript and are not secrets. Do not put credentials in them.

Before any actual public launch:

1. Review this release and approve the exact deployment.
2. Make the matching source repository/tag and FFmpeg corresponding-source offer available publicly with the binary, and choose the Grab code licence.
3. Create/configure the Pages project in the Cloudflare dashboard or deploy a reviewed build with a pinned Wrangler CLI. Keep analytics, Zaraz, Workers, Functions, and origin routing disabled.
4. Add grab.astronode.net in Pages Custom domains. Check that the subdomain is free, then follow Pages instructions for its CNAME and wait for HTTPS validation. Leave existing Astronode records alone.
5. Check response headers at the Pages hostname. In particular, verify CSP permits only the local app, `api.fxtwitter.com`, `api.vxtwitter.com`, `video.twimg.com`, and `pbs.twimg.com`; verify `/ffmpeg/ffmpeg-core.wasm.gz` is served with `Content-Type: application/wasm`, `Content-Encoding: gzip`, and `Cache-Control: ... no-transform`.
6. Smoke-test MP4 and GIF downloads, a `/video/2` post, cancellation, the notice/source links, and that no media response is served from the Pages hostname.

Cloudflare documents static asset requests as free and unlimited with no additional asset-storage charge ([static asset billing](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/)). Pages Free currently allows 500 builds/month, one concurrent build, and a 20-minute build timeout ([Pages limits](https://developers.cloudflare.com/pages/platform/limits/)). These published allowances can change. The site's MP4/GIF bytes are fetched from X's CDN and remain local/browser-side; they are not delivered by Cloudflare. Do not add a media proxy or route media through a Tunnel: Cloudflare says Free, Pro, and Business plans may take action against video-bit delivery through its network ([video delivery policy](https://developers.cloudflare.com/fundamentals/reference/policies-compliances/delivering-videos-with-cloudflare/)).

## Local release checks

```sh
npm ci
npx playwright install chromium firefox webkit
npm test
```

`npm test` builds the static output, checks Pages asset/header/licence constraints, runs unit tests, then runs desktop Chromium, Firefox and WebKit plus iPhone-sized WebKit emulation. `ffprobe` is used to validate synthetic downloaded MP4/GIF test outputs. For Android/mobile-sized browser emulation, use the Playwright device project and local synthetic fixtures; this is still emulation.

## Rollback

Pages keeps the current production deployment and the 100 most recent deployments; deployments older than 30 days are otherwise deleted. A rollback target must be a successful production deployment and must not have been deleted.

1. In Cloudflare Dashboard, open **Workers & Pages**, select the Pages project, then **Deployments**.
2. Under **All deployments**, use the target successful production deployment's menu and choose **Rollback to this deployment**.
3. Confirm. Re-check the live page, CSP, FFmpeg core headers, MP4/GIF flow, and notices.

The application has no database, queue state, or server to migrate during rollback. Keep a separate copy of each release's source offer/licence files so a deployment rollback does not make the corresponding source unavailable.

## Privacy and policy

Visitors need no Grab account. The owner still needs a Cloudflare account to administer Pages. The page has no analytics scripts or tracking pixels, but Cloudflare sees normal hosting request metadata and the lookup services receive public post IDs and visitor IPs as described in the privacy notice. Media never passes through the hosting origin or a home server.

## Optional worldwide totals

After approval, create a dedicated D1 database, apply `stats/schema.sql`, and fill in the ID in `stats/wrangler.toml`. Keep Workers Logs, request tracing, analytics and any optional log exports off. Confirm the platform and zone logging settings separately. Deploy the Worker on the exact `grab.astronode.net/api/stats` route, smoke-test it, then rebuild Pages with `VITE_GRAB_WORLDWIDE=true`. The private preview and pages.dev never submit. For rollback, remove the build flag and the Worker route. Media stays on the existing CDN-to-browser path.

Use the free plan to avoid automatic usage charges. The Worker stores one counter row, allows at most 20,000 writes per UTC day, caps each report, and rate-limits submissions using the transient connection IP at the edge. A burst can still exhaust the Workers Free request allowance or temporarily affect service. Public counters are estimates and can be manipulated. [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/) and [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/).

## Release gate and isolation

Prepare a clean repository snapshot with `sh scripts/prepare-release.sh /path/to/new-directory`. The export excludes Git history, local configuration, private legal notes, experiments, test recordings, unsigned Shortcuts and MP4 fixtures. The regression specs are included. Run media regressions from the private checkout with its fixture set. Release builds do not need the fixtures.

After approval, create the dedicated Pages project `grab` on Free. Leave `VITE_XGRAB_SHORTCUT_URL` and `VITE_GRAB_WORLDWIDE` unset for the first deployment. In Pages add `grab.astronode.net` under Custom domains and let Cloudflare create the proxied CNAME to the assigned Pages hostname (assigned `grab-963.pages.dev`). Verify the actual assigned target and zone inventory first. Do not change apex, mail, other services or tunnel records. Confirm HTTPS, absence of third-party analytics, headers, media flow and source parts before promoting the link.

For statistics approval separately, create only D1 `grab-stats`, initialize the singleton using `stats/schema.sql`, and deploy `grab-stats` from `stats/wrangler.toml` with its real D1 binding. Test writes locally or in a separate disposable database. Only the exact production statistics route belongs on the Pages hostname. Disable public Worker previews and optional request logging. Confirm the route works before enabling the production build flag. To disable statistics, remove the flag and only the statistics route. For a first-release rollback without a previous production deployment, detach only Grab's Pages custom domain and remove its dedicated DNS entry if still present.

Free-plan planning: up to 100,000 Worker calls per account per UTC day and 10 ms CPU per invocation. Each visible Grab tab uses roughly 30 polls per hour after its initial fetch. On an otherwise idle account, reserving 20,000 requests for one-file reports leaves roughly 80,000 polls, or 2,667 visible-tab hours per day before initial loads, rejected requests and other traffic. The daily write cap is 20,000 successful reports. D1 Free allows 5 million rows read and 100,000 rows written per day and 5 GB total. Workers ingress is the practical limit. These are shared allowances, not service reservations. Rate limits are per edge location and do not defend against distributed traffic or prevent invocations from consuming the free quota. D1 unavailability yields an uncached 503 and rate or write caps yield 429. Cloudflare may reject requests before the Worker runs. The client retains last-known totals or displays unavailable and never blocks media processing. Do not switch plans or enable paid products. Cost is expected to be $0 incremental only after verifying the account is on Free for these products.

Use narrowly scoped account and zone access for the approved changes. Keep management credentials outside the repository, deployment bundle and logs. Confirm Cloudflare's account and zone logging settings separately from the Worker's disabled observability. Do not use a tunnel for production.

The initial release uses the `grab` Pages Direct Upload project on branch `main`.
Build with `VITE_GRAB_WORLDWIDE=false VITE_XGRAB_SHORTCUT_URL= npm run build`,
then run `wrangler pages deploy dist --project-name grab --branch main`.
Leave the existing `grab` CNAME in place for normal updates. To revert an update,
select the previous successful production deployment in Pages and roll back.
To take the initial release offline on both hostnames, remove Grab’s custom
domain and its CNAME, then delete the dedicated Pages project.
