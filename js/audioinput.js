import { getAudioHub } from './audiocontext.js';

export const SOURCE_IDS = Object.freeze(['builtin', 'mic', 'display', 'file']);
export const SOURCE_LABELS = Object.freeze({
  builtin: 'Off / built-in calm sound',
  mic: 'Microphone',
  display: "This computer's sound, a tab or an app window",
  file: 'A music file',
});

const RAW_AUDIO_CONSTRAINTS = Object.freeze({ echoCancellation: false, noiseSuppression: false, autoGainControl: false });

export class SourceError extends Error {}
export class SourceSupersededError extends SourceError {}

function stopTracks(stream) {
  stream.getTracks().forEach((track) => track.stop());
}

export function createAudioInput({ getHub = getAudioHub, mediaDevices = globalThis.navigator?.mediaDevices } = {}) {
  let active = null;
  let onEnded = () => {};
  let generation = 0;
  const elementNodes = new WeakMap();

  function release() {
    generation += 1;
    if (!active) return;
    const { nodes, stream, element, url } = active;
    nodes.forEach((node) => node.disconnect());
    if (stream) stopTracks(stream);
    if (element) {
      element.pause();
      element.removeAttribute('src');
      element.load();
    }
    if (url) URL.revokeObjectURL(url);
    active = null;
  }

  function requireHub() {
    const hub = getHub();
    if (!hub) throw new SourceError('This browser has no Web Audio.');
    if (hub.context.state === 'suspended') hub.context.resume();
    return hub;
  }

  function attachStream(hub, stream, recordLevel) {
    const node = hub.context.createMediaStreamSource(stream);
    const toRecording = hub.context.createGain();
    toRecording.gain.value = recordLevel;
    node.connect(hub.analysisBus);
    node.connect(toRecording);
    toRecording.connect(hub.recordBus);
    return { node, toRecording };
  }

  async function startMic({ includeInRecording = false } = {}) {
    if (!mediaDevices?.getUserMedia) throw new SourceError('This browser cannot use a microphone here. It needs https or localhost.');
    const hub = requireHub();
    release();
    const mine = generation;
    let stream;
    try {
      stream = await mediaDevices.getUserMedia({ audio: RAW_AUDIO_CONSTRAINTS });
    } catch (error) {
      throw new SourceError(`The microphone was not allowed or not found (${error.name || 'error'}).`);
    }
    if (mine !== generation) {
      stopTracks(stream);
      throw new SourceSupersededError('A newer sound choice replaced the microphone request.');
    }
    const { node, toRecording } = attachStream(hub, stream, includeInRecording ? 1 : 0);
    active = { kind: 'mic', stream, nodes: [node, toRecording], toRecording };
    stream.getAudioTracks().forEach((track) => track.addEventListener('ended', () => { release(); onEnded('The microphone stopped.'); }));
  }

  async function startDisplay() {
    if (!mediaDevices?.getDisplayMedia) throw new SourceError('This browser cannot share computer or tab sound.');
    const hub = requireHub();
    release();
    const mine = generation;
    let shared;
    try {
      shared = await mediaDevices.getDisplayMedia({ video: true, audio: RAW_AUDIO_CONSTRAINTS });
    } catch (error) {
      throw new SourceError(`Sharing was cancelled or blocked (${error.name || 'error'}).`);
    }
    if (mine !== generation) {
      stopTracks(shared);
      throw new SourceSupersededError('A newer sound choice replaced the sharing request.');
    }
    shared.getVideoTracks().forEach((track) => track.stop());
    const audioTracks = shared.getAudioTracks();
    if (audioTracks.length === 0) {
      stopTracks(shared);
      throw new SourceError('No sound was shared. Choose a tab or the entire screen and tick the share audio box.');
    }
    const stream = new MediaStream(audioTracks);
    const { node, toRecording } = attachStream(hub, stream, 1);
    active = { kind: 'display', stream, nodes: [node, toRecording] };
    audioTracks.forEach((track) => track.addEventListener('ended', () => { release(); onEnded('Sharing stopped.'); }));
  }

  async function startFile(file, element) {
    if (!file) throw new SourceError('Choose an audio file first.');
    const hub = requireHub();
    release();
    const url = URL.createObjectURL(file);
    element.src = url;
    element.loop = true;
    const node = elementNodes.get(element) || hub.context.createMediaElementSource(element);
    elementNodes.set(element, node);
    node.connect(hub.master);
    active = { kind: 'file', element, url, nodes: [node] };
    try {
      await element.play();
    } catch (error) {
      throw new SourceError(`The file could not be played (${error.name || 'error'}).`);
    }
  }

  return {
    startMic,
    startDisplay,
    startFile,
    stop: release,
    setIncludeMic(include) {
      if (active && active.toRecording) active.toRecording.gain.value = include ? 1 : 0;
    },
    activeKind: () => (active ? active.kind : 'builtin'),
    setEndedHandler: (handler) => { onEnded = handler; },
  };
}
