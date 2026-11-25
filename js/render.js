const GLOW_PASSES = Object.freeze([
  { widthScale: 6, alpha: 0.07 },
  { widthScale: 2.4, alpha: 0.18 },
  { widthScale: 1, alpha: 0.5 },
]);
const BEAM_LENGTH = 1.3;
const TRAIL_SECONDS = 0.09;

export const GLOW_WIDTH_SCALES = GLOW_PASSES.map((pass) => pass.widthScale);

export function trailAlpha(elapsedSeconds) {
  return 1 - Math.exp(-elapsedSeconds / TRAIL_SECONDS);
}

export function drawFrame(context, width, height, frame, fadeAlpha) {
  const [red, green, blue] = frame.background;
  context.globalCompositeOperation = 'source-over';
  context.globalAlpha = 1;
  context.fillStyle = `rgba(${red}, ${green}, ${blue}, ${fadeAlpha})`;
  context.fillRect(0, 0, width, height);
  context.globalCompositeOperation = 'lighter';
  context.lineCap = 'round';
  const shortSide = Math.min(width, height);
  const length = Math.hypot(width, height) * BEAM_LENGTH;
  for (const beam of frame.beams) {
    const startX = beam.x * width;
    const startY = beam.y * height;
    const gradient = context.createLinearGradient(startX, startY, startX + beam.dx * length, startY + beam.dy * length);
    const color = beam.color.map(Math.round).join(', ');
    gradient.addColorStop(0, `rgba(${color}, 1)`);
    gradient.addColorStop(1, `rgba(${color}, 0)`);
    context.strokeStyle = gradient;
    for (const pass of GLOW_PASSES) {
      context.globalAlpha = Math.min(1, beam.intensity * pass.alpha);
      context.lineWidth = beam.width * shortSide * pass.widthScale;
      context.beginPath();
      context.moveTo(startX, startY);
      context.lineTo(startX + beam.dx * length, startY + beam.dy * length);
      context.stroke();
    }
  }
  context.globalAlpha = 1;
  context.globalCompositeOperation = 'source-over';
}
