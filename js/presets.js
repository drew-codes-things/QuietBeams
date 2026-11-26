export const PALETTES = Object.freeze({
  cool: [[86, 140, 150], [90, 120, 160], [130, 120, 165]],
  ocean: [[40, 120, 190], [60, 180, 190], [90, 150, 220]],
  warm: [[220, 150, 70], [200, 110, 90], [230, 180, 110]],
  ember: [[225, 140, 60], [60, 170, 170], [200, 110, 150], [110, 150, 210]],
  aurora: [[70, 200, 150], [90, 140, 220], [160, 110, 210]],
  vivid: [[0, 200, 255], [170, 80, 255], [255, 60, 180], [120, 230, 90], [255, 190, 40]],
  mono: [[200, 205, 215], [150, 160, 175]],
});

export const PALETTE_LABELS = Object.freeze({
  cool: 'Cool muted',
  ocean: 'Ocean',
  warm: 'Warm glow',
  ember: 'Ember and teal',
  aurora: 'Aurora',
  vivid: 'Vivid',
  mono: 'Soft white',
});

export const MOTION_LABELS = Object.freeze({
  sweep: 'Sweep',
  fan: 'Fan',
  orbit: 'Orbit',
  drift: 'Drift',
  wave: 'Wave',
});

export const PRESETS = Object.freeze([
  {
    id: 'calm',
    label: 'Calm',
    summary: 'Very slow, dim and cool, for winding down or sleep.',
    speed: 0.2, brightness: 0.3, palette: 'ocean', beams: 4, motion: 'sweep',
    pulseHz: 0, pulseDepth: 0, softness: 1.6, hueRate: 0.004,
    background: [8, 12, 20], soundKind: 'pad',
    reaction: 0.2, particles: false, warmth: 0.1, predictable: false,
  },
  {
    id: 'autistic',
    label: 'Autistic',
    summary: 'Low stimulation: slow, predictable, soft and muted. Turn it up in the panel if you want more.',
    speed: 0.25, brightness: 0.28, palette: 'cool', beams: 3, motion: 'sweep',
    pulseHz: 0, pulseDepth: 0, softness: 1.8, hueRate: 0,
    background: [18, 24, 30], soundKind: 'pad',
    reaction: 0.15, particles: false, warmth: 0.3, predictable: true,
  },
  {
    id: 'adhd',
    label: 'ADHD',
    summary: 'Gentle, always-changing movement with a steady soft rhythm. Moderate, never chaotic.',
    speed: 0.6, brightness: 0.5, palette: 'ember', beams: 6, motion: 'drift',
    pulseHz: 0.5, pulseDepth: 0.12, softness: 1.2, hueRate: 0.01,
    background: [10, 12, 16], soundKind: 'noise',
    reaction: 0.5, particles: true, warmth: 0, predictable: false,
  },
  {
    id: 'focus',
    label: 'Focus',
    summary: 'Dim, warm and mostly steady background light for working or reading.',
    speed: 0.3, brightness: 0.35, palette: 'warm', beams: 3, motion: 'wave',
    pulseHz: 0, pulseDepth: 0, softness: 1.5, hueRate: 0,
    background: [14, 12, 10], soundKind: 'noise',
    reaction: 0.2, particles: false, warmth: 0.3, predictable: false,
  },
  {
    id: 'seeking',
    label: 'Seeking',
    summary: 'Richer and livelier for people who want more sensory input, still smooth.',
    speed: 0.9, brightness: 0.65, palette: 'aurora', beams: 10, motion: 'orbit',
    pulseHz: 0.4, pulseDepth: 0.15, softness: 1, hueRate: 0.015,
    background: [8, 8, 14], soundKind: 'pad',
    reaction: 0.6, particles: true, warmth: 0, predictable: false, style: 'show', followMusic: true, strobeAllowed: true,
  },
  {
    id: 'party',
    label: 'Party',
    summary: 'Bright, colourful and rhythmic, with slow, eased motion. The strobe stays off unless you turn it on.',
    speed: 1.2, brightness: 0.75, palette: 'vivid', beams: 12, motion: 'fan',
    pulseHz: 1.2, pulseDepth: 0.3, softness: 0.9, hueRate: 0.02,
    background: [6, 4, 12], soundKind: 'pad',
    reaction: 0.6, particles: true, warmth: 0, predictable: false, style: 'show', followMusic: true, strobeAllowed: true,
  },
  {
    id: 'audhd',
    label: 'AuDHD',
    summary: 'Soft and predictable like Autistic, with a little slow, regular change to hold attention.',
    speed: 0.4, brightness: 0.32, palette: 'cool', beams: 4, motion: 'sweep',
    pulseHz: 0.25, pulseDepth: 0.06, softness: 1.6, hueRate: 0.004,
    background: [14, 18, 24], soundKind: 'pad',
    reaction: 0.35, particles: false, warmth: 0.2, predictable: false,
  },
]);

export const PRESET_BUTTON_ORDER = Object.freeze(['calm', 'autistic', 'adhd', 'audhd', 'focus', 'seeking', 'party']);

export const STYLE_LABELS = Object.freeze({
  lasers: 'Lasers',
  ambient: 'Ambient wallpaper',
  rings: 'Ring bars',
  show: 'Laser show',
});

export const RING_SHAPE_LABELS = Object.freeze({
  circle: 'Circle ring',
  wide: 'Mirrored full width',
  line: 'Centre line',
});

export const DEFAULT_PRESET_ID = 'calm';
export const REDUCED_MOTION_PRESET_ID = 'calm';
