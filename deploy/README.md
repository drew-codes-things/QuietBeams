# Deploying Quiet Beams

Quiet Beams is a static site. There is no build step. Copy the files in `deploy/files.txt` to the web root, for example `/srv/visualiser` for https://quietbeams.drew-gnr.xyz/.

    deploy/copy.sh /srv/visualiser

The `tests/`, `shots/`, `node_modules/`, any hidden folders, README, RESEARCH and package files are not needed on the server.

## What the page needs

| Need | Why |
|---|---|
| https (or localhost) | microphone (`getUserMedia`), shared sound (`getDisplayMedia`), the service worker, and `navigator.share` all require a secure context |
| `Permissions-Policy: microphone=(self), display-capture=(self), fullscreen=(self)` | the page asks for the microphone, for a tab or screen to take sound from, and for full screen |
| `script-src 'self'` | there are no inline scripts and no inline styles, so no `unsafe-inline` is needed |
| `media-src 'self' blob:` and `img-src 'self' blob: data:` | recordings are previewed from a `blob:` URL and music files and pictures are read from the device |
| `worker-src 'self'`, `manifest-src 'self'` | the service worker `sw.js` and `manifest.webmanifest` |
| `MediaRecorder` in the browser | the Record button. Without it the button is disabled and says why |
| `connect-src 'self' wss://quietbeams.drew-gnr.xyz` | the page never contacts any other server and uploads nothing; the only connection it makes is the optional Watch together WebSocket to `/sync` on its own host (named in full as well as `'self'`, in case a browser does not treat `'self'` as covering `wss:`) |

`deploy/Caddyfile.example` has all of this as a Caddy site block. The same content security policy is also in a `<meta>` tag in `index.html`, so it still applies on a host that cannot set headers, but headers are preferred (they also allow `frame-ancestors`).

## Paths and the service worker

All paths are relative (`js/app.js`, `sw.js`, `manifest.webmanifest`, `fonts/...`), so the site works at the root of a domain or in a sub folder. The service worker registers as `sw.js` and its scope is the folder it is served from, which is `/` on the live site. The manifest `start_url` and `scope` are `./`.

## Releasing an update

1. Change `version` in `package.json` and `RELEASE` in `sw.js` to the same new number (a test checks that they match).
2. Run `npm run check`, `npm test` and `npm run test:browser`.
3. Run `deploy/copy.sh` again.

The service worker is network first for every file and names its cache after the release, so a returning visitor gets the new files on the next load and the old cache is deleted when the new worker activates. Keep `sw.js`, `index.html` and the `js/` files on `Cache-Control: no-cache` (the example does).

## Watch together relay (optional)

Watch together needs a small WebSocket relay on the same host, at the path `/sync`. Without it the site works exactly as before and the Watch together button says that sync is unavailable. The relay is plain Node.js (18 or later) with no dependencies, and it shares `js/syncprotocol.js` with the page, so the server checks every message with the same rules and the same slider ranges as the page.

1. Copy the relay files (the list is `deploy/relay-files.txt`):

        deploy/copy.sh /opt/quiet-beams-relay deploy/relay-files.txt

2. Install and start the service (`deploy/quiet-beams-relay.service`, which runs as a throwaway system user with a read-only file system and 128 MB of memory):

        sudo cp deploy/quiet-beams-relay.service /etc/systemd/system/
        sudo systemctl daemon-reload
        sudo systemctl enable --now quiet-beams-relay

3. Add the route to the Caddy site block, before `file_server`, and the `servers` block to Caddy's global options (both are in `deploy/Caddyfile.example`), then reload Caddy:

        reverse_proxy /sync 127.0.0.1:8790 {
            header_up X-Forwarded-For {client_ip}
        }

4. Replace `TUNNEL_CONNECTOR_ADDRESS` in the global options with the address the Cloudflare tunnel connector uses to reach Caddy (an address or a CIDR range). Caddy then takes the visitor address from `Cf-Connecting-Ip` only on requests from the tunnel, so LAN visitors, who reach Caddy directly, keep their own address and cannot fake one.

The content security policy names the WebSocket host explicitly: `connect-src 'self' wss://quietbeams.drew-gnr.xyz`. If the site moves to another host name, change it in `index.html` and in the Caddy header.

| Setting | Default | Meaning |
|---|---|---|
| `RELAY_PORT` | 8790 | port on 127.0.0.1 |
| `RELAY_HOST` | 127.0.0.1 | keep it on loopback, behind Caddy |
| `RELAY_ORIGINS` | https://quietbeams.drew-gnr.xyz | comma separated list of page origins allowed to connect |
| `RELAY_IP_HEADER` | x-forwarded-for | header that carries the visitor address, trusted only from loopback; the last address in it is used |

The per-address limits need the visitor's real address. Without the `servers` block above, every visitor arriving through the tunnel looks like the tunnel connector and the per-address limits act as one shared limit. With it, Caddy passes its `{client_ip}` (the `Cf-Connecting-Ip` value for tunnel requests, the real address for LAN requests) as the only `X-Forwarded-For` value. The relay keeps `RELAY_IP_HEADER=x-forwarded-for` and reads the header only when the connection comes from loopback.

Limits (see `DEFAULT_LIMITS` in `relay/relay.mjs`): room codes of 10 characters from 32 (50 random bits), 8 people per room, 2 KB per message, 10 messages a second per connection (bursts of 20), 16 open connections and 30 new connections a minute per address, 10 new rooms and 20 join attempts a minute per address, 200 rooms and 500 connections in total, a room ends when its host leaves or after 6 hours, a connection that has not hosted or joined after 15 seconds is closed, silent connections are closed after two missed pings (30 s apart). Messages are only relayed from the host to the followers, are rebuilt from checked fields (no free text, so nothing can be used as a chat or message board), and nothing is stored. The log has a startup line and, every 10 minutes when they change, counts of rooms, connections, rooms opened, refused upgrades, connections closed for abuse and the number of distinct addresses seen (a count of 1 with several people connected means the proxy is not passing the real address). IPv6 addresses share one set of limits per /64. A follower whose socket backs up past 64 KB is closed with 1008. No codes, addresses or messages are logged.
