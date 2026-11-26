# Research behind the presets

Quiet Beams is a comfort tool, not a treatment. Nothing here is medical advice, and no claim is made that any preset treats, cures or improves autism, ADHD or any other condition. The evidence below is mixed in quality, and where it is weak this page says so. People differ a lot, so every preset can be adjusted.

## 1. Safety first (applies to every preset and every slider)

What the standards say:

- WCAG 2.3.1 passes content with no more than three flashes in any one-second period, or flashes below the general and red flash thresholds. A general flash is a pair of opposing changes in relative luminance of 10 percent or more of the maximum, where the darker image is below 0.80. A red flash is a pair of opposing transitions involving saturated red. The area rule is 25 percent of any 10 degree field of view. ([W3C Understanding 2.3.1](https://www.w3.org/WAI/WCAG21/Understanding/three-flashes-or-below-threshold.html))
- Photosensitive epilepsy is most often triggered by flashing between about 3 and 30 times a second, with the highest risk around 15 to 25 Hz. Sensitivity below 3 Hz is uncommon. ([Epilepsy Society, photosensitive epilepsy](https://epilepsysociety.org.uk/node/3176), [Fisher et al. 2022, Epilepsy Foundation review](https://repository.essex.ac.uk/34275/1/Epilepsia%20-%202022%20-%20Fisher%20-%20Visually%20sensitive%20seizures%20An%20updated%20review%20by%20the%20Epilepsy%20Foundation.pdf))
- Saturated red flashing and high contrast stripes are riskier than other patterns (same Fisher review).
- The MDN guide to seizure-safe web design summarises the same rules for developers. ([MDN](https://developer.mozilla.org/en-US/docs/Web/Accessibility/Guides/Seizure_disorders))

What the app does about it:

| Rule | How it is applied |
|---|---|
| At most 3 flashes per second | The strobe is off by default and only allowed in Party and Seeking (every other preset and the reduced motion setting force it to 0). It needs consent on each device: a saved strobe is switched off when the page loads, a saved preset with a strobe and a host's strobe both wait for the seizure warning to be accepted on that device, and Follow the music (pattern and colour changes on phrase changes, at most every 20 seconds) is likewise limited to Party and Seeking. It flashes at most once a second and, while it is on, the beam limiter allows one pass fewer per spot per second, so beams and strobe together stay under the limit. Apart from the strobe, the only rhythmic change is a soft brightness swell, capped at 1.2 cycles per second (`LIMITS.pulseHz`) after the speed slider is applied, so the swell stays under the allowed rate. Moving beams are held by a limiter that slows the scene whenever beams would sweep over the same spot more than about twice a second, and a hard cap keeps every pixel at or under the brightness setting, strobe flash included. |
| Small luminance swings | Swell depth is capped at 30 percent of a beam's own brightness (`LIMITS.pulseDepth`). Beams are thin lines on a dark ground, so whole-screen luminance moves far less than the 10 percent flash step. |
| No saturated red | No palette contains saturated red. Warm palettes use amber and soft coral. |
| No sudden changes | Every setting, including preset, palette, motion style and beam count, is eased over about 1.2 seconds. Changing preset blends rather than cuts. Changing motion style crossfades each beam's brightness instead of turning it, so no beam swings in one frame. A long frame (tab switch, lag) is clipped to 0.1 s for both the scene and the light trail, and the trail is normalised for frame time, so brightness is the same at 30, 60, 144 and 240 frames per second and a stall or a returning tab adds no extra light. |
| Slow colour change | Colour cycling is capped at 0.02 cycles per second after the speed slider is applied, and changing the beam count does not move beams along the palette. |
| Held keys and rapid input | A held key acts once (only the arrow keys repeat). Hiding or showing the controls, Pause, fullscreen, sound and preset keys are rate limited, and resizing the window repaints at the steady brightness after a short pause, so no input can make the screen or the panel flash more than 3 times a second. |
| Slider ranges | Speed 0.1 to 1.2, brightness 0.1 to 0.8 (every pixel is hard capped at the setting, so a pixel is never full white), beams 1 to 16. Values from storage are type checked and clamped to the same ranges. |
| Stripe patterns | Beams are soft and few. The highest beam count is 16 and they are blurred, not hard-edged parallel stripes. |

How this is checked: `npm test` simulates every preset at the slider extremes (and all motion and palette combinations for Party) and counts flashes per second at the WCAG 10 percent step and at a much stricter step. `npm run test:browser` does the same on real canvas pixels in headless Chrome, and also counts synchronous flashes over a 426 by 320 window at 1280 by 720 while the window is resized at 5 Hz, Space and Enter are held, the main thread stalls for 120 ms and a tab returns. See README for how to run them. These checks do not replace clinical testing with a tool such as PEAT or the Harding test. Anyone with photosensitive epilepsy should talk to their clinician before use, and everyone should stop if they feel unwell.

## 2. Autism (the "Autistic" preset)

What the research says:

- Sensory differences are common in autism and come in three overlapping patterns: over-responsive, under-responsive, and sensory seeking. A person can have different patterns in different senses or on different days. ([Tomchek and Dunn 2007, Short Sensory Profile in children with and without autism](https://pubmed.ncbi.nlm.nih.gov/17436841/), [review of sensory response patterns in autism](https://pmc.ncbi.nlm.nih.gov/articles/PMC3207504))
- Light sensitivity (photophobia) and discomfort with flashing or sudden light-dark changes are described in autistic people. ([Pupillometry study of bright and dark stimuli in autism](https://www.ncbi.nlm.nih.gov/pmc/articles/PMC11960875/)) Brain-response studies also show stronger responses to visual input across contrast levels. ([Neurophysiological hyperresponsivity in autism](https://www.ncbi.nlm.nih.gov/pmc/articles/PMC4976475/), [MEG study of bright stimuli](https://www.ncbi.nlm.nih.gov/pmc/articles/PMC6570891/))
- Colour: in a parent and carer survey, pastel, muted and neutral shades were judged the least distracting and most calming, and dark or intense ones were linked with agitation. This is a small, non-clinical survey, so treat it as a hint, not a rule. ([Nair et al. 2022, Frontiers in Psychiatry](https://www.frontiersin.org/journals/psychiatry/articles/10.3389/fpsyt.2022.1042641/full)) Preferences vary widely between individuals.
- Sensory rooms and multisensory environments are widely used, but reviews find the evidence for specific benefits is limited and of mixed quality. Their best supported role is as a leisure or comfort option. ([Systematic review of multisensory environments in autism, 2025](https://www.ncbi.nlm.nih.gov/pmc/articles/PMC12255839/)) Practice guidance starts dim, keeps things predictable and lets the person lead. A study of autistic children found that having control over sensory changes mattered. ([Control of sensory changes in multisensory environments](https://pubmed.ncbi.nlm.nih.gov/34693744/))
- Practitioner and community guidance (not peer reviewed) repeats the same themes: soft low lighting, no flicker, a clutter-free visual field, predictability. ([Unique Care Services sensory room guide](https://uniquecs.co.uk/blog/calming-sensory-room-ideas-for-autism/))

How each parameter of the Autistic preset follows:

| Parameter | Value | Reason |
|---|---|---|
| Speed | 0.25 | Slow, easy to track movement, no sudden changes. |
| Brightness | 0.28 | Low light output because of photophobia and brightness sensitivity. |
| Palette | Cool muted (dusty teal, blue, lavender) | Muted, cool, low saturation colours were judged calming and least distracting. |
| Beams | 3 | Few objects, an uncluttered visual field. |
| Motion | Sweep | Smooth, repeating, predictable arcs. Nothing jumps or crosses at random. |
| Swell and colour cycling | Off | No rhythmic brightness change and no colour change over time, so nothing needs to be anticipated. |
| Softness | 1.8 | Wide soft beams instead of sharp lines, lower edge contrast. |
| Background | Dark slate (18, 24, 30) | A very dark grey rather than pure black reduces the contrast between beam and ground. |
| Sound | Off. If switched on, a very quiet low pad | Sound is a separate sensory load, so it is never automatic. |

Seeking needs: some autistic people are under-responsive or sensory seeking and may find the calm preset too bland. That is why the same panel can raise speed, brightness and beam count, and why the **Seeking** preset exists. The Autistic preset is the gentle starting point, not a claim about what every autistic person needs.

## 3. ADHD (the "ADHD" preset)

What the research says:

- The optimal stimulation view proposes that restlessness and stimulation seeking partly work to keep arousal at a comfortable level, so too little and too much stimulation are both unhelpful. ([Barkley 1997, discussing Zentall's optimal stimulation theory](https://sciences.ucf.edu/psychology/childrenslearningclinic/wp-content/uploads/sites/24/2013/08/Barkley-1997-Psych-Bulletin.pdf), [Antrop et al. on stimulation seeking and hyperactivity](https://www.cambridge.org/core/journals/journal-of-child-psychology-and-psychiatry-and-allied-disciplines/article/stimulation-seeking-and-hyperactivity-in-children-with-adhd/74648BB9625512ADF7B3C41517520872)) This is a theory with mixed support, as Barkley himself notes when he argues for inhibition as the core problem.
- The moderate brain arousal model says moderate background stimulation can help people with ADHD traits perform better, and too much or too little hurts. ([Sikstrom and Soderlund 2007, Psychological Review](https://www.gu.se/sites/default/files/2022-11/GS%20Psych%20Rev.pdf), [Soderlund et al. 2007, noise and ADHD](https://acamh.onlinelibrary.wiley.com/doi/abs/10.1111/j.1469-7610.2007.01749.x))
- A 2024 meta-analysis of 13 studies found a small benefit of white or pink noise on task performance in people with ADHD or ADHD symptoms (g about 0.25), and a negative effect in people without ADHD. It noted weak controls, so placebo effects cannot be ruled out, and it found no studies of brown noise. ([Nigg et al. 2024, JAACAP](https://pubmed.ncbi.nlm.nih.gov/38428577/)) A 2024 paper challenges the stochastic resonance explanation and suggests general arousal. ([Neuropsychologia 2024](https://www.sciencedirect.com/science/article/abs/pii/S0028393224001763))
- Delay aversion and reward processing accounts suggest waiting and understimulating tasks feel aversive. ([Wilbertz et al. 2013](https://www.psychologie.uni-freiburg.de/abteilungen/psychobio/team/publikationen/wilbertztrueg2013), [Broyd et al. 2012](https://clok.uclan.ac.uk/id/eprint/14176/1/Broyd%20et%20al%2C%202012_authors%20copy.pdf)) This supports gentle continuous variation over a static scene.
- What is not well evidenced: that any particular colour palette helps ADHD, or that visual displays improve focus. The warm, varied palette here is a design choice following "moderate novelty", not a research finding. Treat any claim of benefit as unproven.

How each parameter of the ADHD preset follows:

| Parameter | Value | Reason |
|---|---|---|
| Speed | 0.6 | Moderate, noticeably alive but not fast. |
| Brightness | 0.5 | Mid level: enough to hold interest, not enough to dominate. |
| Palette | Ember and teal (amber, teal, rose, soft blue) | Warmer and more varied than the autistic preset, to give gentle novelty. No saturated red. |
| Colour cycling | 0.01 cycles per second | Slow continuous change (about 100 seconds per cycle), never an abrupt change. |
| Beams | 6 | Enough for variety, not a crowd. |
| Motion | Drift | Beams wander on slow incommensurate paths, so the scene never exactly repeats and never jumps. Continuous gentle variation instead of discrete events. |
| Swell | 0.5 Hz, 12 percent depth | A soft, regular rhythm (one slow breath every 2 seconds) as a steady anchor, far below any flash limit. |
| Sound | Off. If switched on, soft low brown-style noise at low volume | Background noise is the best studied aid, but the evidence is small and mixed, so it is optional. The sound is a gentle brown noise, which has not itself been studied in ADHD, and it can be turned off. |

What hurts, and so is avoided here: chaotic multi-direction motion, sudden events (flashes, cuts, bursts) and high intensity.

## 4. Other presets

| Preset | Parameters | Justification |
|---|---|---|
| Calm | Speed 0.2, brightness 0.3, ocean blues, 4 beams, sweep, no swell | Slow, dim, cool light for winding down. Low arousal is the goal. This is a design choice following the same low, slow, cool principles as the Autistic preset, and no sleep claim is made. |
| Focus | Speed 0.3, brightness 0.35, warm glow, 3 beams, wave, no swell, soft brown-style noise if sound is on | Low novelty, steady and warm so it fades into the background while working. The noise option follows the moderate arousal model above (weak evidence). |
| Seeking | Speed 0.9, brightness 0.65, aurora colours, 10 beams, orbit, 0.4 Hz swell at 15 percent | For people who are under-responsive or sensory seeking and find calm presets dull. Richer and livelier, still smooth and well inside the flash limit. |
| AuDHD | Speed 0.4, brightness 0.32, cool muted colours with a very slow colour drift, 4 beams, sweep, 0.25 Hz swell at 6 percent, reaction 0.35, no particles | For people who are both autistic and ADHD. There is no direct study of light settings for this group, so this is a blend of the two presets above, not a research finding. It keeps the Autistic comfort choices (muted colours, predictable sweep motion, a dim background, no particles or sudden changes) because of the light sensitivity and predictability evidence in section 2, and adds a little of the moderate novelty from section 3 (slightly faster, one more beam, a slow regular swell on a fixed 4 second cycle and a middling reaction) following the moderate arousal model, whose evidence is weak. It uses the Lasers style like its two neighbours; the notes give no reason to prefer another style. |
| Party | Speed 1.2, brightness 0.75, vivid colours, 12 beams, fan, 1.2 Hz swell at 30 percent | Social, energetic look. It sits at the top of what the app allows, and a limiter slows beam motion whenever beams would sweep over the same spot more than about twice a second. Its strobe is off by default; see the first table. |

## 5. Design notes

- The user is in control: every preset can be tuned, nothing starts with sound, and the first start respects the system reduced motion setting by starting paused on Calm.
- Settings are stored only in the browser's localStorage and nothing is sent anywhere, unless you start Watch together, which sends the look settings, play and pause and the scene clock to the people in your room through the relay.
- The idea (a calm, large, beams-of-light screen) is common. This app's look, text and code are original.

## 6. Audio reactive light, picture styles and the extra controls

The evidence for specific light settings in autism and ADHD is thin, and most colour and lighting advice comes from design guides, not controlled studies. What is consistent is control, choice and predictability, so every extra control here is opt in and eased. Nothing below claims a treatment effect.

What the research and practice guidance say:

- A 2025 survey of autistic adults about calming spaces found that an individual approach matters and that being able to customise the surroundings, with music, nature and solitude, was valued, while projected wall visuals were not rated especially helpful. This is why the app opens on gentle presets, keeps reaction low and lets people change or turn off each effect. ([University of South Australia summary of the study](https://unisa.edu.au/media-centre/Releases/2025/one-size-fits-all-approach-does-not-work-for-autistic-adults), [Autism in Adulthood paper record](https://pmc.ncbi.nlm.nih.gov/articles/PMC10726197))
- Giving autistic children control over sensory changes may create better conditions for learning, and an unpredictable world may raise cognitive load and a feeling of sensory overload. This is the reason for Predictable mode (no random drift, no colour cycling, no swell, no particles) and Freeze colours. ([Poulsen et al. 2024, UCL Discovery](https://discovery.ucl.ac.uk/10205392/1/Poulsen%20et%20al%202024.pdf))
- Practice guidance for autistic people's housing suggests diffused light and plain neutral surfaces, and design guides suggest calm blues and greens and avoiding stimulating colours. This is non-peer-reviewed and a single calming palette will not suit everyone, so Warmth, Background dimness (down to pure black) and Beam thickness are sliders and the default presets for Calm and Autistic are muted. ([Local Government Association, sight and sensory needs](https://www.local.gov.uk/our-support/partners-care-and-health/autistic-and-learning-disabilities/autistic/housing/sight))
- Decreased sound tolerance is very common in autism and varies by person and by kind of sound. Researchers do not agree on a single safe volume, so the app does not pick one. It starts quiet, never starts sound by itself, and has a Sound volume limit that caps everything the page plays. ([A review of decreased sound tolerance in autism, 2021](https://eld.bl.uk/catalog/100160013203_0x000001))
- Time blindness is a term used for the difficulty of sensing time passing in ADHD, and visible timers and cycles of work and break are widely recommended. There are no good trials of the Pomodoro method in ADHD, and the usual 25 and 5 minute split is often shortened by people who use it. The Focus timer offers 25 minutes of work and 5 minutes of break with a shown countdown and a soft chime, no alarm and no flashing. ([Understood on time blindness](https://www.understood.org/en/articles/adhd-time-blindness), [Psych Central, adapting the Pomodoro technique for ADHD](https://psychcentral.com/blog/how-big-is-your-tomato-how-i-adapt-the-pomodoro-technique-for-my-adhd-brain/))

How audio reactivity stays inside the flash limits:

| Rule | How it is applied |
|---|---|
| Smoothed, never a beat flash | Bass, loudness and treble are followed with a 0.35 s attack and a 1 s release, and no value may move faster than 0.8 per second. A 2 Hz kick is attenuated to a gentle swell. |
| Hard caps | The reaction can lift the brightness setting by at most 20 percent (12 percent from bass, 8 percent from loudness), speed by at most 30 percent and beam spread by at most 40 percent. Together the lifted brightness and the wider spread give more light output, measured with Reaction strength at 1: about 55 percent at the Party defaults (15 percent from brightness and 34 percent from spread), 60 to 66 percent at the Calm defaults (split about equally between the two) and about 100 percent for Seeking at full reaction. Brightness is then clamped to the same 0.8 limit as the slider, and speed to 1.2. |
| Strength is yours | Reaction strength is a slider from 0 to 1. Calm 0.2, Autistic 0.15, Focus 0.2, AuDHD 0.35, ADHD 0.5, Seeking and Party 0.6. Under the system reduced motion setting it is capped at 0.2 and particles are off. |
| Pictures are capped | A background or centre picture is drawn with an opacity that keeps its average luminance at or under 35 percent of the brightness setting, so a white photo cannot flash or glare. |
| Style changes are eased | Switching between Lasers, Ambient wallpaper and Ring bars crossfades over about 1.2 seconds. |
| Tested | `npm test` feeds a 120 BPM kick and 8 Hz white noise bursts into every style and preset, at full reaction, and counts flashes per second and the brightness caps. `npm run test:browser` repeats this on real canvas pixels and on the frames of a recorded clip. |

Nothing you play or say leaves the page. Sound from the microphone, a shared tab or a file is only analysed in the page to move the light. A clip is only recorded when you press Record, and it stays on your device.

## 7. Watch together

Watch together lets one person (the host) share the show with up to 7 others. The safety rules above stay local to every device, because a host is just another source of setting changes:

| Rule | How it is applied |
|---|---|
| Followers draw their own frames | The relay passes only the look settings, play and pause, and a scene clock (time, colour and swell phase, and the host's music speed lift, which is capped at the same 30 percent a local sound can give). Each device renders the picture with its own flash limiter, brightness caps and red share cap. No frame is ever sent. |
| Nothing a local user could not set | Everything a host sends is checked on the relay and again in the page with the same function that checks stored settings: numbers are snapped and clamped to the slider ranges, names must be known presets, palettes, motions and styles, and unknown fields are dropped. Clock rates are capped at the speed, colour and swell limits. |
| Rapid changes from a host | The follower applies at most one look change every 0.5 s and one play or pause change a second, always ending on the latest, and every change then eases over about 1.2 s as it does locally. A host clicking Party and Calm every 100 ms, or play and pause every 100 ms, is tested on real follower pixels. |
| Catching up never flashes | A follower steers its clock by at most 10 percent: slowing down is applied after its own limiter, and speeding up stays under the speed cap and is still slowed by the limiter. A big gap (for example on joining) is closed by dimming the light to about 12 percent, holding it dark for one second (the limiter window), moving the clock and fading back, at most once every 20 s (every 30 s while the follower's own limiter is slowing the show). A device that would need a third jump within two minutes stops chasing the clock: it keeps following the look and play and pause, and says that it cannot keep exact time. |
| Reduced motion wins | A follower whose device asks for reduced motion keeps its own reaction cap and no particles, starts paused, and a host pressing Play never starts it; only the follower's own Play does. Pause from the host always applies. |
| Sound stays local | Sound and music reactions are never shared, so each device still follows only its own sound. |

The relay itself is public and has no login, so it is limited: random room codes of 50 bits, 8 people a room, 2 KB messages, rate limits per connection and per address, rooms that end with their host or after 6 hours, an Origin check, total caps, no free text and no storage. Details are in `deploy/README.md`.
