import { relativeLuminance } from './engine.js';

export const MAX_IMAGE_BYTES = 25 * 1024 * 1024;
const MAX_IMAGE_SIDE = 960;
const SAMPLE_SIDE = 16;
export const IMAGE_LUMINANCE_SHARE = 0.35;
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

function meanLuminance(canvas) {
  const probe = globalThis.document.createElement('canvas');
  probe.width = SAMPLE_SIDE;
  probe.height = SAMPLE_SIDE;
  const context = probe.getContext('2d', { willReadFrequently: true });
  context.drawImage(canvas, 0, 0, SAMPLE_SIDE, SAMPLE_SIDE);
  const { data } = context.getImageData(0, 0, SAMPLE_SIDE, SAMPLE_SIDE);
  let total = 0;
  for (let index = 0; index < data.length; index += 4) total += relativeLuminance(data[index], data[index + 1], data[index + 2]);
  return total / (data.length / 4);
}

export function prepareImage(bitmap, blurPixels = 0) {
  const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = globalThis.document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const context = canvas.getContext('2d');
  if (blurPixels > 0 && 'filter' in context) context.filter = `blur(${Math.round(blurPixels * scale)}px)`;
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return { canvas, luminance: Math.max(MIN_LUMINANCE, meanLuminance(canvas)) };
}

export function imageAlpha(luminance, brightness, dim) {
  const allowed = (IMAGE_LUMINANCE_SHARE * brightness) / Math.max(MIN_LUMINANCE, luminance);
  return Math.min(1, allowed) * (1 - dim);
}

export function drawCover(context, image, width, height, zoom = 1) {
  const scale = Math.max(width / image.width, height / image.height) * zoom;
  const drawWidth = image.width * scale;
  const drawHeight = image.height * scale;
  context.drawImage(image, (width - drawWidth) / 2, (height - drawHeight) / 2, drawWidth, drawHeight);
}
