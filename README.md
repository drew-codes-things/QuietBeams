# Quiet Beams

A calm, full-screen display of slow moving beams of light, with presets and a small adjust panel. Plain HTML, CSS and JavaScript on Canvas 2D. No backend, no build step, works offline after the first visit.

It is a comfort tool, not a treatment. Read [RESEARCH.md](RESEARCH.md) for the sources behind each preset and the flash-safety limits.

## Run

    python3 -m http.server 8080

Then open http://localhost:8080/

## Presets

Calm, Autistic, ADHD, Focus, Seeking, Party. Adjust panel: speed, brightness, colours, beams, motion style, soft sound (off by default).

## Keys

Space pause, F fullscreen, 1 to 6 presets, arrow keys speed and brightness, M sound, H hide controls. Holding a key acts once, and the arrow keys are the only keys that repeat.

## Tests

    npm run check
    npm test
    npm run test:browser

`npm test` simulates every preset and the slider extremes and checks flashes per second, plus the engine, settings, audio and service worker rules. `npm run test:browser` needs Google Chrome, drives it headless, measures real canvas pixels and writes screenshots to `shots/`. Bump `version` in `package.json` and `RELEASE` in `sw.js` together for each release so returning users drop the old cache.
