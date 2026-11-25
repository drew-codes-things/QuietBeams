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
| At most 3 flashes per second | There is no strobe at all. The only rhythmic change is a soft brightness swell, capped at 1.5 cycles per second (`LIMITS.pulseHz`) after the speed slider is applied, so even the Party preset at maximum speed stays at or under half the allowed rate. |
| Small luminance swings | Swell depth is capped at 30 percent of a beam's own brightness (`LIMITS.pulseDepth`). Beams are thin lines on a dark ground, so whole-screen luminance moves far less than the 10 percent flash step. |
| No saturated red | No palette contains saturated red. Warm palettes use amber and soft coral. |
| No sudden changes | Every setting, including preset, palette, motion style and beam count, is eased over about 1.2 seconds. Changing preset blends rather than cuts. Changing motion style crossfades each beam's brightness instead of turning it, so no beam swings in one frame. A long frame (tab switch, lag) is clipped to 0.1 s for both the scene and the light trail, and the trail is normalised for frame time, so brightness is the same at 30, 60, 144 and 240 frames per second and a stall or a returning tab adds no extra light. |
| Slow colour change | Colour cycling is capped at 0.02 cycles per second after the speed slider is applied, and changing the beam count does not move beams along the palette. |
| Held keys and rapid input | A held key acts once (only the arrow keys repeat). Hiding or showing the controls, Pause, fullscreen, sound and preset keys are rate limited, and resizing the window repaints at the steady brightness after a short pause, so no input can make the screen or the panel flash more than 3 times a second. |
| Slider ranges | Speed 0.1 to 1.5, brightness 0.1 to 0.8 (never full white), beams 1 to 16. Values from storage are type checked and clamped to the same ranges. |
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
| Party | Speed 1.2, brightness 0.75, vivid colours, 12 beams, fan, 1.5 Hz swell at 30 percent | Social, energetic look. It sits at the top of what the app allows, which is still at most half of the 3 per second limit, and it has no strobe. |

## 5. Design notes

- The user is in control: every preset can be tuned, nothing starts with sound, and the first start respects the system reduced motion setting by starting paused on Calm.
- Settings are stored only in the browser's localStorage and nothing is sent anywhere.
- The idea (a calm, large, beams-of-light screen) is common. This app's look, text and code are original.
