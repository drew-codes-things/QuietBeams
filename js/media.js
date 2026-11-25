import { srgbToLinear } from './engine.js';

export const MAX_IMAGE_BYTES = 25 * 1024 * 1024;
const MAX_IMAGE_SIDE = 960;
export const IMAGE_MEAN_SHARE = 0.35;
const MIN_LUMINANCE = 0.01;

export class ImageError extends Error {}

export async function decodeImageFile(file) {
  if (!file || !String(file.type).startsWith('image/')) throw new ImageError('Choose an image file (PNG, JPEG, WebP or GIF).');
  if (file.size > MAX_IMAGE_BYTES) throw new ImageError('That image is larger than 25 MB.');
  try {
    return await createImageBitmap(file);
  } catch {
    throw new ImageError('That image could not be read.');
  }
}

const LINEAR_LEVELS = Float32Array.from({ length: 256 }, (_, level) => srgbToLinear(level));

function measureLight(canvas) {
  const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
  let total = 0;
  let peak = 0;
  for (let index = 0; index < data.length; index += 4) {
    const light = 0.2126 * LINEAR_LEVELS[data[index]] + 0.7152 * LINEAR_LEVELS[data[index + 1]] + 0.0722 * LINEAR_LEVELS[data[index + 2]];
    total += light;
    if (light > peak) peak = light;
  }
  return { mean: total / (data.length / 4), peak };
}

export function prepareImage(bitmap, blurPixels = 0) {
  const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = globalThis.document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const context = canvas.getContext('2d');
  if (blurPixels > 0 && 'filter' in context) context.filter = `blur(${Math.round(blurPixels * scale)}px)`;
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const { mean, peak } = measureLight(canvas);
  return { canvas, mean: Math.max(MIN_LUMINANCE, mean), peak: Math.max(MIN_LUMINANCE, peak) };
}

export function imageAlpha(image, brightness, dim) {
  const ceiling = srgbToLinear(Math.min(1, Math.max(0, brightness)) * 255);
  const meanAllowed = (IMAGE_MEAN_SHARE * ceiling) / image.mean;
  const peakAllowed = ceiling / image.peak;
  return Math.min(1, meanAllowed, peakAllowed) * (1 - dim);
}

export function drawCover(context, image, width, height, zoom = 1) {
  const scale = Math.max(width / image.width, height / image.height) * zoom;
  const drawWidth = image.width * scale;
  const drawHeight = image.height * scale;
  context.drawImage(image, (width - drawWidth) / 2, (height - drawHeight) / 2, drawWidth, drawHeight);
}
