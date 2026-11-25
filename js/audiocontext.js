let hub = null;

export function getAudioHub() {
  if (hub) return hub;
  const AudioContextClass = globalThis.AudioContext || globalThis.webkitAudioContext;
  if (!AudioContextClass) return null;
  const context = new AudioContextClass();
  const master = context.createGain();
  const analysisBus = context.createGain();
  const recordBus = context.createGain();
  const analyser = context.createAnalyser();
  analyser.fftSize = 2048;
  analyser.smoothingTimeConstant = 0.5;
  master.connect(context.destination);
  master.connect(analysisBus);
  master.connect(recordBus);
  analysisBus.connect(analyser);
  hub = { context, master, analysisBus, recordBus, analyser, recordDestination: null };
  return hub;
}

export function getRecordStream(hubToUse = getAudioHub()) {
  if (!hubToUse) return null;
  if (!hubToUse.recordDestination) {
    hubToUse.recordDestination = hubToUse.context.createMediaStreamDestination();
    hubToUse.recordBus.connect(hubToUse.recordDestination);
  }
  return hubToUse.recordDestination.stream;
}

export const existingAudioHub = () => hub;

export function unlockAudio() {
  const current = getAudioHub();
  if (!current) return;
  const { context } = current;
  if (context.state !== 'running') context.resume().catch((error) => console.warn('Audio could not start yet', error));
  const silence = context.createBuffer(1, 1, context.sampleRate);
  const source = context.createBufferSource();
  source.buffer = silence;
  source.connect(context.destination);
  source.start(0);
}

export function resumeAudioIfStopped() {
  if (hub && hub.context.state !== 'running') hub.context.resume().catch((error) => console.warn('Audio could not resume', error));
}
