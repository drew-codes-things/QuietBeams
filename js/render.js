const GLOW_PASSES = Object.freeze([
  { widthScale: 6, alpha: 0.07 },
  { widthScale: 2.4, alpha: 0.18 },
  { widthScale: 1, alpha: 0.5 },
]);
const BEAM_LENGTH = 1.3;
const TRAIL_SECONDS = 0.09;
const REFERENCE_FRAME_SECONDS = 1 / 60;

export const GLOW_WIDTH_SCALES = GLOW_PASSES.map((pass) => pass.widthScale);

export function trailAlpha(elapsedSeconds) {
  return 1 - Math.exp(-elapsedSeconds / TRAIL_SECONDS);
}

const DEPOSIT_GAIN = 1 / trailAlpha(REFERENCE_FRAME_SECONDS);

function strokeWithAlpha(context, totalAlpha) {
  for (let remaining = totalAlpha; remaining > 0.0005; remaining -= 1) {
    context.globalAlpha = Math.min(1, remaining);
    context.stroke();
  }
}

export function capLight(context, width, height, level) {
  const channel = Math.round(Math.min(1, Math.max(0, level)) * 255);
  context.globalAlpha = 1;
  context.globalCompositeOperation = 'destination-over';
  context.fillStyle = 'rgb(0, 0, 0)';
  context.fillRect(0, 0, width, height);
  context.globalCompositeOperation = 'darken';
  context.fillStyle = `rgb(${channel}, ${channel}, ${channel})`;
  context.fillRect(0, 0, width, height);
  context.globalCompositeOperation = 'source-over';
}

export function drawFrame(context, width, height, frame, fadeAlpha) {
  const [red, green, blue] = frame.background;
  context.globalCompositeOperation = 'source-over';
  context.globalAlpha = 1;
  context.fillStyle = `rgba(${red}, ${green}, ${blue}, ${fadeAlpha})`;
  context.fillRect(0, 0, width, height);
  context.globalCompositeOperation = 'lighter';
  const depositScale = fadeAlpha * DEPOSIT_GAIN;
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
      context.lineWidth = beam.width * shortSide * pass.widthScale;
      context.beginPath();
      context.moveTo(startX, startY);
      context.lineTo(startX + beam.dx * length, startY + beam.dy * length);
      strokeWithAlpha(context, beam.intensity * pass.alpha * depositScale);
    }
  }
  context.globalAlpha = 1;
  context.globalCompositeOperation = 'source-over';
  capLight(context, width, height, frame.lightCap);
}

export const openOpaqueContext = (canvas) => canvas.getContext('2d', { alpha: false });

export function resizeKeepingPicture(canvas, width, height) {
  const snapshot = globalThis.document.createElement('canvas');
  snapshot.width = canvas.width;
  snapshot.height = canvas.height;
  snapshot.getContext('2d').drawImage(canvas, 0, 0);
  canvas.width = width;
  canvas.height = height;
  const context = openOpaqueContext(canvas);
  context.fillStyle = 'rgb(0, 0, 0)';
  context.fillRect(0, 0, width, height);
  context.drawImage(snapshot, 0, 0, width, height);
}
