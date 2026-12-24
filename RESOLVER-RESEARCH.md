# Anonymous resolver findings

The services sit behind [`src/resolvers/index.js`](src/resolvers/index.js), which returns validated attachments. Replacing one does not affect downloading, conversion, or the interface.

## Tested public browser endpoints

- `api.fxtwitter.com/Twitter/status/<id>` (used first) returns every attachment and MP4 variant with bitrates, and is CORS-readable. Its [documentation](https://docs.fxembed.com/api/introduction/) offers the API to other projects. It reports some public posts as missing, for example 1170041925560258560.
- `api.vxtwitter.com/Twitter/status/<id>` (fallback) is CORS-readable and found that post, but returns only the highest-quality video URL.
- `cdn.syndication.twimg.com/tweet-result?id=<id>&lang=en` returned 403 to an anonymous direct request. A request with the public token formula used by `react-tweet` still returned 403. The observed `Access-Control-Allow-Origin` was `https://platform.twitter.com`, so an Grab Pages origin cannot read the response even when the endpoint returns public data.
- X's official API is not an anonymous public metadata API; using it would require an application credential/product entitlement, which conflicts with the account-free, no-paid-service requirement.

There is therefore no dependable direct browser-to-X metadata endpoint verified for this app. An X embed can display a post, but it does not expose a supported browser-readable media metadata API. Without a permitted proxy or resolver, CORS prevents static JavaScript from discovering the signed CDN URLs. The app keeps the resolver behind a small adapter so another genuinely anonymous, CORS-enabled source can be swapped in later.

Tests cover the adapter's timeout, retry, malformed-response, unavailable-post, rate-limit, cancellation, and unsafe-media-URL behavior. Test fixtures never call public resolver services.

FxTwitter can include media in the immediate quoted post. Grab reads that embedded record in the same response, with main attachments first. It does not follow nested quotes or linked posts. vxTwitter's flat fallback may omit quoted media. Livestream replays are supported when the resolver offers a standalone public MP4. Playlist and live-stream capture are outside the downloader.
