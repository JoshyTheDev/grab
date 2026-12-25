# Deployment and rollback

The public site is https://grab.astronode.net. Everything runs on Cloudflare Free plans:

| Part | What it is |
|---|---|
| Pages project `grab` (Direct Upload, branch `main`) | The static site. Pushing to GitHub does not deploy it |
| Worker `grab-stats` | Only on the route `grab.astronode.net/api/stats`. No `workers.dev` or preview address, logs off |
| D1 database `grab-stats` | One row of totals |

You need Node.js 22.13 or newer, FFmpeg and Wrangler 4.36 or newer, signed in with `wrangler login`. No secrets are stored in this repository. The database ID in `stats/wrangler.toml` is an identifier, not a credential.

## Check before deploying

```sh
npm ci
npx playwright install chromium firefox webkit
node scripts/make-fixtures.mjs
npm test
GRAB_DESIGN=retro npx playwright test
```

[CI](.github/workflows/ci.yml) runs the same on every push to `main`.

## Set up your own copy

1. Change the hostname in `stats/wrangler.toml`, `stats/worker.js` (`ORIGIN`), `src/activity.js` and `tests/stats.spec.js`. For search engines, also change `SITE` in `scripts/build-pages.mjs`, the addresses in `index.html`, `public/robots.txt` and `public/sitemap.xml`, and the `pages.dev` rules in `public/_headers`.
2. Create the database with `wrangler d1 create grab-stats` and put its ID in `stats/wrangler.toml`.
3. In `stats/`, run `wrangler d1 execute grab-stats --remote --file schema.sql`, then `wrangler deploy`.
4. Create a Pages project, add your hostname as its custom domain, and deploy the site as below.

## Deploy

```sh
(cd stats && wrangler deploy)
VITE_GRAB_WORLDWIDE=true VITE_XGRAB_SHORTCUT_URL= npm run build && npm run check:bundle
wrangler pages deploy dist --project-name grab --branch main
```

A database created by the first Worker (before 1.1.0) needs `wrangler d1 execute grab-stats --remote --file upgrade-1.1.0.sql`, run once in `stats/` before the new Worker.

Without `VITE_GRAB_WORLDWIDE=true` the site has no reporting. Other build settings are in `.env.example`; they end up in the public JavaScript, so never put secrets there.

After deploying, check the CSP and security headers, that `/ffmpeg/ffmpeg-core.wasm.gz` arrives as `application/wasm` with `Content-Encoding: gzip`, that MP4 and GIF exports work, and that `/api/stats` returns four numbers. Test reporting with reporting switched off or with requests intercepted, so the public totals are not inflated.

## Search engines

The sitemap is `https://grab.astronode.net/sitemap.xml`, and `robots.txt` points to it. Cloudflare prepends its own managed rules to `robots.txt`. After changing a page, update its `lastmod` in `public/sitemap.xml`.

Bing and other IndexNow search engines can be told about changed pages without an account. The key is public by design and is the file `public/9650ae395b0a2b08800286371ce416f1.txt`:

```sh
curl 'https://api.indexnow.org/indexnow?url=https://grab.astronode.net/&key=9650ae395b0a2b08800286371ce416f1'
```

Google Search Console needs a one-off setup by the site owner: add `grab.astronode.net` as a property, verify it, submit the sitemap, then use **URL inspection → Request indexing** for the home page and each guide.

## Roll back

- **Site:** in Cloudflare, open the `grab` Pages project, then Deployments, and choose **Rollback** on an earlier production deployment. `ae9175f4` is v1.0.0, which has no reporting and never calls the Worker.
- **Worker:** `wrangler rollback --name grab-stats`, or choose an earlier version in the dashboard. The added columns do not affect the first Worker.
- **Switch statistics off:** roll the site back or rebuild without `VITE_GRAB_WORLDWIDE`, then remove only the `/api/stats` route. Keep the database to keep the totals.
- **Reset forged totals:** `wrangler d1 execute grab-stats --remote --command "UPDATE totals SET mp4=0, gif=0, image=0, bytes=0"`, or restore with D1 Time Travel (7 days on Free).

## Free allowances

Checked against Cloudflare's documentation on 2026-12-24: Workers allows 100,000 requests a day per account and 10 ms of CPU each; D1 allows 5 million rows read and 100,000 written a day, and 5 GB; static Pages requests do not count. See [Workers limits](https://developers.cloudflare.com/workers/platform/limits/) and [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/). Allowances reset at 00:00 UTC.

A visit costs about one read and one report per export, and each report writes one row. Worker requests run out first. A tab left with the totals visible makes about 12 requests an hour. When a limit is reached, `/api/stats` fails, the page says so or keeps the last numbers, and downloads carry on. Rate limits run inside the Worker, so a flood can still use up the request allowance. Do not add a paid plan to work around that.

Do not proxy media through Cloudflare or a tunnel: it goes straight from X to the browser.
