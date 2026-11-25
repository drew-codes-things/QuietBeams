import { ASPECTS, COUNTDOWN_SECONDS, LENGTH_CHOICES, cleanWatermark, createRecorder, drawWatermark, pickFormat, targetSize } from './recorder.js';
import { createRenderer } from './renderer.js';
import { formatClock } from './timers.js';

const COUNTDOWN_STEP_MS = 1000;

export function createRecordingUi({ byId, stage, getMedia, repaint }) {
  let session = null;
  let recorder = null;
  let countdownTimer = null;
  let previewUrl = null;
  const format = pickFormat();

  function fillOptions() {
    const aspect = byId('record-aspect');
    Object.entries(ASPECTS).forEach(([id, entry]) => aspect.append(new Option(entry.label, id)));
    const length = byId('record-length');
    LENGTH_CHOICES.forEach((seconds) => length.append(new Option(seconds ? `${seconds} seconds` : 'Free (stop yourself)', String(seconds))));
    byId('record-format').textContent = format
      ? `You will get a ${format.label} file.`
      : 'This browser cannot record video. Try a recent Chrome, Edge, Firefox or Safari.';
    byId('record').disabled = !format;
  }

  function setButton(recording) {
    const button = byId('record');
    button.textContent = recording ? 'Stop' : 'Record';
    button.setAttribute('aria-label', recording ? 'Stop recording' : 'Record a clip');
    button.setAttribute('aria-pressed', String(recording));
  }

  function clearSession() {
    clearTimeout(countdownTimer);
    countdownTimer = null;
    session = null;
    recorder = null;
    byId('recording-badge').hidden = true;
    byId('countdown').hidden = true;
    setButton(false);
  }

  function closePreview() {
    byId('preview').hidden = true;
    byId('preview-video').removeAttribute('src');
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = null;
  }

  function showPreview(blob, usedFormat) {
    closePreview();
    previewUrl = URL.createObjectURL(blob);
    const name = `quiet-beams-${new Date().toISOString().replace(/[:.]/g, '-')}.${usedFormat.extension}`;
    byId('preview-video').src = previewUrl;
    const download = byId('preview-download');
    download.href = previewUrl;
    download.download = name;
    byId('preview-note').textContent = `${usedFormat.label}, ${(blob.size / 1048576).toFixed(1)} MB. It is only on this device until you download or share it.`;
    const file = new File([blob], name, { type: blob.type });
    const canShare = Boolean(navigator.canShare && navigator.canShare({ files: [file] }));
    const shareButton = byId('preview-share');
    shareButton.hidden = !canShare;
    shareButton.onclick = () => navigator.share({ files: [file], title: 'Quiet Beams' }).catch((error) => {
      if (error.name !== 'AbortError') byId('preview-note').textContent = `Sharing failed: ${error.message}`;
    });
    byId('preview').hidden = false;
    byId('preview-download').focus();
    document.dispatchEvent(new CustomEvent('quietbeams:clip', { detail: blob }));
  }

  function beginRecording(limitSeconds) {
    byId('countdown').hidden = true;
    recorder = createRecorder({
      canvas: session.canvas,
      onTick: (seconds) => { byId('recording-time').textContent = formatClock(seconds); },
      onStop: (blob, usedFormat) => {
        clearSession();
        showPreview(blob, usedFormat);
      },
    });
    byId('recording-time').textContent = formatClock(0);
    byId('recording-badge').hidden = false;
    recorder.start(limitSeconds);
  }

  function runCountdown(remaining, limitSeconds) {
    if (remaining === 0) {
      beginRecording(limitSeconds);
      return;
    }
    const label = byId('countdown');
    label.textContent = String(remaining);
    label.hidden = false;
    countdownTimer = setTimeout(() => runCountdown(remaining - 1, limitSeconds), COUNTDOWN_STEP_MS);
  }

  function start() {
    if (!format) return;
    closePreview();
    const size = targetSize(byId('record-aspect').value, stage.width, stage.height);
    const canvas = globalThis.document.createElement('canvas');
    const renderer = createRenderer(canvas, getMedia);
    renderer.resize(size.width, size.height);
    const watermark = byId('record-watermark-on').checked ? cleanWatermark(byId('record-watermark').value) : '';
    session = { canvas, renderer, watermark };
    setButton(true);
    repaint();
    const limitSeconds = Number(byId('record-length').value);
    runCountdown(byId('record-countdown').checked ? COUNTDOWN_SECONDS : 0, limitSeconds);
  }

  function toggle() {
    if (recorder && recorder.isRecording()) recorder.stop();
    else if (session) clearSession();
    else start();
  }

  function paint(scene, fade) {
    if (!session) return;
    session.renderer.paint(scene, fade);
    if (session.watermark) drawWatermark(session.canvas.getContext('2d'), session.canvas.width, session.canvas.height, session.watermark);
  }

  fillOptions();
  byId('preview-close').addEventListener('click', closePreview);
  byId('preview').addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    closePreview();
    byId('record').focus();
  });
  byId('preview-again').addEventListener('click', () => {
    closePreview();
    start();
  });

  return { toggle, paint, isBusy: () => Boolean(session), recordCanvas: () => (session ? session.canvas : null) };
}
