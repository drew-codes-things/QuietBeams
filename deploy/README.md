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
| `connect-src 'self'` | the page never contacts any other server and uploads nothing |

`deploy/Caddyfile.example` has all of this as a Caddy site block. The same content security policy is also in a `<meta>` tag in `index.html`, so it still applies on a host that cannot set headers, but headers are preferred (they also allow `frame-ancestors`).

## Paths and the service worker

All paths are relative (`js/app.js`, `sw.js`, `manifest.webmanifest`, `fonts/...`), so the site works at the root of a domain or in a sub folder. The service worker registers as `sw.js` and its scope is the folder it is served from, which is `/` on the live site. The manifest `start_url` and `scope` are `./`.

## Releasing an update

1. Change `version` in `package.json` and `RELEASE` in `sw.js` to the same new number (a test checks that they match).
2. Run `npm run check`, `npm test` and `npm run test:browser`.
3. Run `deploy/copy.sh` again.

The service worker is network first for every file and names its cache after the release, so a returning visitor gets the new files on the next load and the old cache is deleted when the new worker activates. Keep `sw.js`, `index.html` and the `js/` files on `Cache-Control: no-cache` (the example does).
