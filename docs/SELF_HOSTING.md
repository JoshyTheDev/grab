# Self-hosting Grab

Looking to host it yourself? Grab is a static website. You can build it once and serve it from any web server. There is no database, API key or account to set up.

Your server never handles the media. Each visitor's browser looks up posts through FxTwitter or vxTwitter and downloads files straight from X.

## What you need

- A computer on your home network that stays on, such as a Linux PC, mini server or Raspberry Pi
- Git, and Node.js 22.13 or newer with npm
- [Caddy](https://caddyserver.com/docs/install), to serve the site
- An internet connection on each device that uses it

The commands below are for Linux.

## 1. Build

```sh
git clone https://github.com/JoshyTheDev/grab.git
cd grab
npm ci
npm run build
sudo mkdir -p /srv/grab
sudo cp -r dist/. /srv/grab/
```

## 2. Serve it on your network

Add this block to your `Caddyfile`, usually `/etc/caddy/Caddyfile`:

```caddyfile
:8080 {
	root * /srv/grab
	encode zstd gzip

	header {
		Content-Security-Policy "default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; img-src 'self' blob: https://pbs.twimg.com; media-src 'self' blob:; font-src 'self'; connect-src 'self' blob: https://api.fxtwitter.com https://api.vxtwitter.com https://video.twimg.com https://pbs.twimg.com; worker-src 'self' blob:"
		Referrer-Policy "no-referrer"
		X-Content-Type-Options "nosniff"
		X-Frame-Options "DENY"
		Permissions-Policy "camera=(), microphone=(), geolocation=(), payment=(), usb=()"
	}

	try_files {path} {path}.html {path}/index.html
	file_server

	handle_errors {
		rewrite * /404.html
		file_server
	}
}
```

Reload Caddy:

```sh
sudo systemctl reload caddy
```

## 3. Open it

Find the server's address:

```sh
hostname -I
```

On a phone or computer on the same network, open `http://<that-address>:8080`, for example `http://192.168.1.50:8080`.

- Give the server a fixed address in your router (often called a DHCP reservation) so the link does not change.
- If the page does not load, allow port 8080 through the server's firewall.
- Do not forward the port on your router. This setup is for your home network only.

## Add HTTPS (recommended for iPhone)

Plain HTTP works, with limits: there is no iPhone share sheet, and large videos may not fit in memory.

[Tailscale Serve](https://tailscale.com/kb/1242/tailscale-serve) gives you an HTTPS address without opening any ports. Install Tailscale on the server and on your devices, sign them in to the same account, then run this on the server:

```sh
sudo tailscale serve --bg --https=443 localhost:8080
```

Open the `https://` address it prints. If it asks you to enable HTTPS certificates, follow the link it shows. The address also works away from home, but only for devices on your Tailscale network.

To turn it off:

```sh
sudo tailscale serve --bg --https=443 localhost:8080 off
```

## Update

```sh
git pull
npm ci
npm run build
sudo rm -rf /srv/grab.old
sudo mv /srv/grab /srv/grab.old
sudo cp -r dist /srv/grab
```

To roll back, swap `/srv/grab.old` back into place.

## Changing it

If you only use it at home, nothing needs changing. If you share a copy with others, update the privacy notice, terms and contact address in `legal/`, then rebuild.

## Differences from the official site

- Worldwide totals are off, and the page says they are unavailable. Enabling them needs a Cloudflare Worker and D1 database: see [Deployment](../DEPLOYMENT.md).
- **Remember activity on this device** is on by default.

## Licence

Grab is licensed under [GPL-2.0-or-later](../LICENSE). Keep the licence and source pages in your build, and if you change the code, make your source available to those who use your copy. See the [third-party notices](../legal/THIRD_PARTY_NOTICES.md).
