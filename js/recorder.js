import { getAudioHub, getRecordStream } from './audiocontext.js';

export const ASPECTS = Object.freeze({
  vertical: { label: '9:16 vertical (TikTok, Reels, Shorts)', width: 1080, height: 1920 },
  square: { label: '1:1 square', width: 1080, height: 1080 },
  wide: { label: '16:9 wide', width: 1920, height: 1080 },
  window: { label: 'Current window', width: 0, height: 0 },
});
export const LENGTH_CHOICES = Object.freeze([0, 15, 30, 60]);
export const COUNTDOWN_SECONDS = 3;
export const FRAME_RATE = 60;
export const WATERMARK_MAX_LENGTH = 40;

const FORMAT_CANDIDATES = Object.freeze([
  { mime: 'video/mp4;codecs=avc1.42E01E,mp4a.40.2', extension: 'mp4', label: 'MP4 (H.264 and AAC)' },
  { mime: 'video/mp4', extension: 'mp4', label: 'MP4' },
  { mime: 'video/webm;codecs=vp9,opus', extension: 'webm', label: 'WebM (VP9 and Opus)' },
  { mime: 'video/webm;codecs=vp8,opus', extension: 'webm', label: 'WebM (VP8 and Opus)' },
  { mime: 'video/webm', extension: 'webm', label: 'WebM' },
]);

export function pickFormat(recorderClass = globalThis.MediaRecorder) {
  if (!recorderClass || typeof recorderClass.isTypeSupported !== 'function') return null;
  return FORMAT_CANDIDATES.find((candidate) => recorderClass.isTypeSupported(candidate.mime)) || null;
}

export function targetSize(aspectId, windowWidth, windowHeight) {
  const aspect = ASPECTS[aspectId] || ASPECTS.wide;
  if (aspectId === 'window') return { width: Math.max(2, windowWidth - (windowWidth % 2)), height: Math.max(2, windowHeight - (windowHeight % 2)) };
  return { width: aspect.width, height: aspect.height };
}

export function cleanWatermark(text) {
  return String(text || '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, WATERMARK_MAX_LENGTH);
}

export function drawWatermark(context, width, height, text) {
  const clean = cleanWatermark(text);
  if (!clean) return;
  const size = Math.round(Math.min(width, height) * 0.03);
  context.save();
  context.globalAlpha = 0.55;
  context.fillStyle = 'rgb(200, 205, 215)';
  context.font = `${size}px system-ui, sans-serif`;
  context.textAlign = 'right';
  context.textBaseline = 'bottom';
  context.fillText(clean, width - size, height - size);
  context.restore();
}

export function createRecorder({ canvas, includeAudio = true, onTick = () => {}, onStop = () => {}, getHub = getAudioHub }) {
  const format = pickFormat();
  if (!format) throw new Error('This browser cannot record video.');
  const tracks = canvas.captureStream(FRAME_RATE).getVideoTracks();
  const audioStream = includeAudio ? getRecordStream(getHub()) : null;
  const stream = new MediaStream([...tracks, ...(audioStream ? audioStream.getAudioTracks() : [])]);
  const recorder = new MediaRecorder(stream, { mimeType: format.mime, videoBitsPerSecond: 8_000_000 });
  const chunks = [];
  let startedAt = 0;
  let limitMilliseconds = 0;
  let timer = null;
  recorder.addEventListener('dataavailable', (event) => {
    if (event.data.size > 0) chunks.push(event.data);
  });
  recorder.addEventListener('stop', () => {
    clearInterval(timer);
    tracks.forEach((track) => track.stop());
    onStop(new Blob(chunks, { type: format.mime.split(';')[0] }), format);
  });
  return {
    format,
    start(limitSeconds) {
      limitMilliseconds = limitSeconds * 1000;
      startedAt = performance.now();
      recorder.start(1000);
      timer = setInterval(() => {
        const elapsed = performance.now() - startedAt;
        onTick(elapsed / 1000);
        if (limitMilliseconds && elapsed >= limitMilliseconds) recorder.stop();
      }, 250);
    },
    stop() {
      if (recorder.state !== 'inactive') recorder.stop();
    },
    isRecording: () => recorder.state === 'recording',
  };
}
