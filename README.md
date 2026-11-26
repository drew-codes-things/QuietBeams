<div align="center">

# Quiet Beams

**Calm beams of light, ambient wallpaper and ring bars that can follow your music. Presets for autistic, ADHD and AuDHD users, an optional capped strobe for parties only, and everything runs in your browser.**

[![JavaScript](https://img.shields.io/badge/javascript-drew?style=flat-square&logo=javascript&logoColor=white&color=F7DF1E&labelColor=333)](https://developer.mozilla.org/docs/Web/JavaScript)
[![Canvas](https://img.shields.io/badge/canvas%202D-drew?style=flat-square&logo=html5&logoColor=white&color=E34F26)](https://developer.mozilla.org/docs/Web/API/Canvas_API)
[![Web Audio](https://img.shields.io/badge/web%20audio-drew?style=flat-square&logo=googlechrome&logoColor=white&color=4285F4)](https://developer.mozilla.org/docs/Web/API/Web_Audio_API)
[![No build step](https://img.shields.io/badge/build%20step-none-drew?style=flat-square&color=555)](deploy/README.md)
[![License](https://img.shields.io/badge/license-MIT-green?style=flat-square)](LICENSE)

</div>

![Ring bars style with a centre picture, drifting particles and the controls hidden](screenshot.png)

| Lasers | Ambient wallpaper | Ring bars |
|---|---|---|
| ![Lasers on a phone](shots/phone-lasers.png) | ![Ambient wallpaper on a phone](shots/phone-ambient.png) | ![Ring bars on a phone](shots/phone-rings.png) |

---

## Overview

Quiet Beams is a static website: plain HTML, CSS and JavaScript on Canvas 2D, no backend (apart from an optional tiny relay for Watch together), no build step, no account. It works offline after the first visit and can be added to a phone's home screen.

It is a comfort tool, not a treatment. Read [RESEARCH.md](RESEARCH.md) for the sources behind each preset and the flash-safety limits.

- **Three picture styles.** Lasers (slow soft beams), Ambient wallpaper (flowing colour fields, optional picture of your own) and Ring bars (a glowing, mirrored spectrum ring around an optional centre picture, or a mirrored full width bar or a centre line).
- **Follows your music, gently.** The light reacts to bass, loudness and treble from the built-in sound, your microphone, the sound of a tab or computer, or a music file. The reaction is smoothed, hard capped and never beats like a strobe. An optional Follow the music switch, for Party and Seeking only, also changes the pattern and colours gently when the music changes.
- **Presets for how you feel.** Calm, Autistic, ADHD, AuDHD, Focus, Seeking and Party, each with a plain explanation of why it is set that way.
- **Controls that help.** Reaction strength, warmth, beam thickness, motion amount, background dimness (down to pure black), Predictable mode, Freeze colours, a sound volume limit, a session timer with a soft fade-out, a Focus timer with gentle cues, a Calm down button, Hide all, and your own saved presets.
- **Watch together (optional).** Press Watch together to get a room code and a link. Anyone who opens the link sees the same show at the same time, drawn on their own device with their own safety limits. Off until you start it.
- **Record a clip.** Record the picture and sound in the page as MP4 or WebM, 9:16, 1:1, 16:9 or the window size, and download or share it. Nothing is uploaded.
- **Phones and tablets.** Touch targets of 44 px, a bottom sheet for the settings, safe areas, lighter drawing on small or slow devices, and a full screen fallback for iPhone.

## Presets

| Preset | Speed | Brightness | Colours | Beams | Motion | Reaction | For |
|---|---|---|---|---|---|---|---|
| Calm | 0.2 | 0.3 | Ocean | 4 | Sweep | 0.2 | Winding down or sleep |
| Autistic | 0.25 | 0.28 | Cool muted | 3 | Sweep | 0.15 | Low stimulation, predictable, soft and muted |
| ADHD | 0.6 | 0.5 | Ember and teal | 6 | Drift | 0.5 | Gentle, always changing movement with a steady soft rhythm |
| AuDHD | 0.4 | 0.32 | Cool muted | 4 | Sweep | 0.35 | Soft and predictable, with a little slow, regular change |
| Focus | 0.3 | 0.35 | Warm glow | 3 | Wave | 0.2 | Dim, warm and mostly steady background light |
| Seeking | 0.9 | 0.65 | Aurora | 10 | Orbit | 0.6 | Richer and livelier, still smooth |
| Party | 1.2 | 0.75 | Vivid | 12 | Fan | 0.6 | Bright, colourful and rhythmic, capped under the flash limit |

Everything can be changed in the Adjust panel. On the system "reduce motion" setting the app starts paused on Calm, caps the reaction and turns particles off.

## Sound sources

Open Adjust, then Music and sound, and pick a source.

| Source | What it does |
|---|---|
| Off / built-in calm sound | The soft pad or brown noise (off by default). The light follows it when it is on. |
| Microphone | The light follows your room. Needs your permission and https. |
| This computer's sound, a tab or an app window | You pick what to share in the browser's own dialog. The shared picture is thrown away at once and only the sound is used. |
| A music file | Pick a file from your device. It plays in the page. |

Nothing you play, share or say is recorded, saved or uploaded. Sound is only analysed to move the light. Watch together does not share sound.

### Browser support for sharing sound

| Browser and system | Whole computer sound | One tab or window | Microphone | Music file |
|---|---|---|---|---|
| Chrome or Edge on Windows and ChromeOS | Yes (entire screen, tick "Share system audio") | Yes (tick "Share tab audio") | Yes | Yes |
| Chrome or Edge on macOS and Linux | No | Tab sound only | Yes | Yes |
| Firefox | No | No | Yes | Yes |
| Safari on macOS | No | No | Yes | Yes |
| Phones and tablets (Android, iPhone, iPad) | No (the option is hidden) | No | Yes | Yes |

On a phone audio starts only after your first tap, as browsers require.

## Watch together

Press **Watch together** on the bar, or **Host a shared show** on the start screen. You get a room code such as `7KQ2M-X9DPA` and a link ending in `#sync=` and the code. Send the link, or the code, which the other person types after pressing **Join with a code** on the start screen (or under Adjust, then Watch together). Up to 8 people can watch in one room.

| Shared | Stays on each device |
|---|---|
| Preset, colours, motion, beams, speed, brightness and the other look sliders, picture style, ring options and the strobe setting | Sound, the microphone, shared tab sound, music files and the music reactions |
| Play and pause, and the scene clock, so the beams are in the same place | Pictures, volume, reaction strength, hide and full screen |
| Follow the music changes made by the host (the follower's own Follow the music stays off while following) | Every safety limit: the flash limiter, the brightness caps, the reduced motion setting and the strobe ban of the follower's own preset, so a follower whose own preset is Calm, Autistic, ADHD, AuDHD or Focus never strobes. Even a Party or Seeking follower keeps the strobe off until it presses Allow strobe here and accepts the seizure warning on that device, and that allowance lasts for that room only. H stops the strobe on that device, withdraws the allowance and keeps it off after following ends. When following ends your own strobe is always back at 0, so it never restarts by itself; moving the slider up again needs no new warning if you had accepted it before the room |

Each device draws the picture itself; the relay only passes a few numbers from the host to the others and never a picture. While you follow someone, your own look settings are paused and greyed out, and come back when you press **Stop following** (or **Calm down**, which also stops following). A follower whose device asks for reduced motion stays paused until they press Play themselves. A device that is too slow to keep exact time with the host follows the look, play and pause only, and says so. When music plays, the light can differ a little because each device follows its own sound.

Watch together needs the internet and the small relay described in [deploy/README.md](deploy/README.md). Without it everything else works as before, offline too, and the button says that sync is not available.

## Pictures and full screen

- A background picture and a centre picture are read from your device and never uploaded. They are drawn with an opacity that keeps them under the brightness cap.
- Full screen has a button in every style, the F key and a double click. On iPhone, where a page cannot go full screen, the picture fills the window and the controls hide; use Share, then Add to Home Screen for true full screen. Controls hide after 3 seconds of no movement in full screen, and a tap shows the exit button.

## Recording and posting

Press Record (or open Adjust, then Record a clip, for the options): shape (9:16 vertical for TikTok, Reels and Shorts, 1:1, 16:9 or the window), length (15, 30, 60 seconds or free), a 3, 2, 1 countdown that does not flash, an optional small watermark text, and whether to include the microphone. The controls are never in the clip. Stop gives a preview with Download, Share (where your browser allows it) and Record again. The clip stays on your device. Nothing is uploaded.

| Browser | Format you get | Share sheet |
|---|---|---|
| Chrome 126 and later, Edge | MP4 (H.264 and AAC), older versions WebM (VP9 or VP8 and Opus) | Android, Windows, ChromeOS |
| Safari on macOS and iOS | MP4 | Yes |
| Firefox | WebM | Not on desktop |

The app shows which format your browser will give before you record. Posting: download the file (or use Share on a phone) and upload it in TikTok, Instagram or YouTube yourself.

## Safety

Nothing here flashes more than 3 times a second, and the safety layer applies to every style and every sound input:

- the strobe is off by default and only available in Party and Seeking; Calm, Autistic, ADHD, AuDHD and Focus force it to 0, and so does the system reduced motion setting. Turning it on shows a seizure warning with OK and Cancel the first time on each visit to the page (a saved strobe is switched off when the page loads, and a saved preset with a strobe asks first). Escape closes the warning like Cancel. The flash never goes above the brightness setting. It flashes at most once a second, preferably on a beat, and while it is on the beam limiter allows one pass fewer at every spot, so a spot never sees more than 3 flashes a second from beams and strobe together. Calm down and the H key turn it off;
- apart from the strobe there are only slow eased changes, and style, preset, palette and motion changes crossfade;
- the audio reaction is smoothed with an attack and a release, rate limited, and capped (the reaction setting scales the beam brightness setting by at most 20 percent, which is a larger step in light output because the screen is not linear, and every pixel is then hard capped at the brightness setting);
- trails are normalised for frame time, so brightness is the same at 30, 60, 144 and 240 frames per second, and long frames are clipped;
- held keys act once, and panel, pause, full screen, sound and preset keys are rate limited;
- no palette contains saturated red, and pictures are capped in brightness.

`npm test` and `npm run test:browser` check this with a 120 BPM kick drum and white noise bursts in every style and preset, on real canvas pixels in headless Chrome, and on the frames of a recorded clip. These checks do not replace clinical testing with a tool such as PEAT or the Harding test. Anyone with photosensitive epilepsy should talk to their clinician before use, and everyone should stop if they feel unwell. Details and sources are in [RESEARCH.md](RESEARCH.md).

## Keys

Space pause, F full screen, 1 to 7 presets, arrow keys speed and brightness, M sound, H hide controls and stop the strobe (not while typing in a box). Holding a key acts once, and the arrow keys are the only keys that repeat.

## Run

    python3 -m http.server 8080

Then open http://localhost:8080/ . Microphone and shared sound work on localhost and on https sites.

## Host it

Any static host works. Copy the files listed in [deploy/files.txt](deploy/files.txt) (`deploy/copy.sh DEST` does it) and serve them over https. [deploy/README.md](deploy/README.md) lists what the page needs from the host (headers, content security policy, permissions) and has a Caddy example for https://quietbeams.drew-gnr.xyz/.

## Tests

    npm run check
    npm test
    npm run test:browser

`npm test` also checks the watch together protocol, the clamping of everything a host sends, the follower clock and the relay limits (`tests/sync.test.mjs`, `tests/relay.test.mjs`), and `tests/sync.browser.test.mjs` runs two Chrome pages through a real relay and compares their pixels. `npm test` simulates every preset, style and slider extreme with a kick drum and noise bursts and checks flashes per second, the caps, settings, audio, timers, the service worker and the deploy list. `npm run test:browser` needs Google Chrome, drives it headless, measures real canvas pixels at desktop and phone sizes with touch emulation, records a clip and writes screenshots to `shots/`.

## Credits

- **Research** behind the presets, the flash limits and the extra controls: see [RESEARCH.md](RESEARCH.md), with thanks to the Epilepsy Society, the Epilepsy Foundation review by Fisher et al., MDN, Tomchek and Dunn, Nair et al., and the other authors it cites.
- **Ring bars** is inspired by the Web Audio analyser bars of [Laserline](https://github.com/waffles-888/Laserline) (MIT) and by Avee Player style rings. No code or assets were copied; this version is written from scratch.
- **Ambient wallpaper** is inspired by audio reactive wallpapers such as those on Lively Wallpaper.
- **Fonts** are Anton, Archivo and Space Mono, served from this site (SIL Open Font License, see [fonts/LICENSE-anton.txt](fonts/LICENSE-anton.txt), [fonts/LICENSE-archivo.txt](fonts/LICENSE-archivo.txt) and [fonts/LICENSE-space-mono.txt](fonts/LICENSE-space-mono.txt)).

## License

MIT, see [LICENSE](LICENSE).
