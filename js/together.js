import { createRateLimiter } from './ratelimit.js';
import {
  CLOCK_ACCEPT_GAP_MS, PLAYING_APPLY_GAP_MS, SETTINGS_APPLY_GAP_MS, STALE_CLOCK_SECONDS, codeFromHash, connectToRelay, createLatencyEstimator, createLatestGate, projectClock, roomLinkFor, syncUrlFor,
} from './sync.js';
import { formatRoomCode, normalizeRoomCode, parseServerMessage } from './syncprotocol.js';

const HEARTBEAT_MS = 1000;
const PING_MS = 5000;
const SEND_GAP_MS = 200;
const COPIED_NOTE_MS = 3000;
const NOTICE_VISIBLE_MS = 10000;
const MESSAGES = Object.freeze({
  connecting: 'Connecting to the watch together service...',
  unavailable: 'Watch together is not available right now: the sync service could not be reached. Everything else works as normal.',
  offline: 'You are offline. Watch together needs the internet. Everything else works offline.',
  lost: 'The connection for watching together was lost.',
  hosting: 'Share the link or the code. Anyone who opens it follows along.',
  following: 'You are following. Your own settings are paused until you stop following.',
  badCode: 'That does not look like a room code. It has 10 letters and numbers.',
  left: 'You left watching together.',
});
const OWN_SETTINGS_BACK = ' Your own settings are back.';
const END_TEXT = Object.freeze({
  'host-left': 'The host stopped sharing.',
  expired: 'The room ended after 6 hours.',
  closed: 'The room was closed.',
});
const ERROR_TEXT = Object.freeze({
  'no-room': 'That room was not found. It may have ended.',
  full: 'That room is full. A room holds up to 8 people.',
  busy: 'Watch together is busy right now. Try again in a few minutes.',
  'slow-down': 'Too many tries. Wait a minute and try again.',
  invalid: 'Something went wrong. Try again.',
});

export function createTogether({ byId, hostState, followSettings, followPlaying, startFollowing, stopFollowing, onRoleChange, onLinkJoinFailed = () => {}, location = globalThis.location, history = globalThis.history }) {
  let connection = null;
  let wanted = null;
  let role = null;
  let code = null;
  let count = 0;
  let clockSample = null;
  let sendTimer = null;
  let heartbeat = null;
  let pingSentAt = null;
  let latency = createLatencyEstimator();
  let copiedTimer = null;
  let noticeTimer = null;
  let joiningFromLink = false;
  const mayAcceptClock = createRateLimiter(CLOCK_ACCEPT_GAP_MS);
  const settingsGate = createLatestGate(SETTINGS_APPLY_GAP_MS, (settings) => followSettings(settings));
  const playingGate = createLatestGate(PLAYING_APPLY_GAP_MS, (playing) => followPlaying(playing));
  let received = 0;
  let lookOnly = false;

  function report(text) {
    byId('together-status').textContent = text;
    byId('together-notice').textContent = text;
    byId('together-notice').hidden = !text;
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => {
      byId('together-notice').textContent = '';
      byId('together-notice').hidden = true;
    }, NOTICE_VISIBLE_MS);
  }

  function keepFocusOnAVisibleControl(inRoom) {
    const focused = globalThis.document.activeElement;
    if (inRoom && focused === byId('together')) return byId('together-leave');
    if (!inRoom && focused === byId('together-leave')) return byId('together');
    return null;
  }

  function render() {
    const inRoom = role !== null;
    const refocus = keepFocusOnAVisibleControl(inRoom);
    byId('together-bar').hidden = !inRoom;
    byId('together').hidden = inRoom;
    byId('together-chip').textContent = inRoom ? `Watching together, ${count} ${count === 1 ? 'person' : 'people'}` : '';
    byId('together-leave').textContent = role === 'follower' ? 'Stop following' : 'Leave';
    byId('together-leave').setAttribute('aria-label', role === 'follower' ? 'Stop following' : 'Leave watching together');
    byId('together-follow-note').hidden = role !== 'follower';
    byId('together-time-note').hidden = role !== 'follower' || !lookOnly;
    const sharing = role === 'host';
    byId('together-code').hidden = !sharing;
    byId('together-code').textContent = sharing ? `Room code ${formatRoomCode(code)}` : '';
    byId('together-link').hidden = !sharing;
    byId('together-link').value = sharing ? roomLinkFor(location, code) : '';
    byId('together-copy').hidden = !sharing;
    byId('together-join-row').hidden = inRoom;
    refocus?.focus();
  }

  function clearHash() {
    if (!codeFromHash(location.hash)) return;
    history.replaceState(null, '', `${location.pathname}${location.search}`);
  }

  function stopTimers() {
    clearTimeout(sendTimer);
    clearInterval(heartbeat);
    sendTimer = null;
    heartbeat = null;
    pingSentAt = null;
    settingsGate.cancel();
    playingGate.cancel();
  }

  function finish(message) {
    const wasFollowing = role === 'follower';
    const linkJoinFailed = joiningFromLink && role === null;
    joiningFromLink = false;
    stopTimers();
    connection = null;
    wanted = null;
    role = null;
    code = null;
    count = 0;
    clockSample = null;
    lookOnly = false;
    clearHash();
    if (wasFollowing) stopFollowing();
    render();
    onRoleChange(null);
    report(wasFollowing ? `${message}${OWN_SETTINGS_BACK}` : message);
    if (linkJoinFailed) onLinkJoinFailed(message);
  }

  function sendState() {
    clearTimeout(sendTimer);
    sendTimer = null;
    if (role !== 'host') return;
    const state = hostState();
    if (state) connection.send({ type: 'state', ...state });
  }

  function notifyChange() {
    if (role !== 'host' || sendTimer !== null) return;
    sendTimer = setTimeout(sendState, SEND_GAP_MS);
  }

  function sendPing() {
    pingSentAt = globalThis.performance.now();
    connection.send({ type: 'ping' });
  }

  function acceptPong() {
    if (pingSentAt === null) return;
    latency.add((globalThis.performance.now() - pingSentAt) / 1000);
    pingSentAt = null;
  }

  function enterRoom(message) {
    role = message.role;
    code = message.code;
    count = message.count;
    lookOnly = false;
    if (role === 'host') {
      heartbeat = setInterval(sendState, HEARTBEAT_MS);
      sendState();
      report(MESSAGES.hosting);
    } else {
      latency = createLatencyEstimator();
      heartbeat = setInterval(sendPing, PING_MS);
      sendPing();
      startFollowing();
      report(MESSAGES.following);
    }
    render();
    onRoleChange(role);
  }

  function acceptState(message) {
    received += 1;
    settingsGate.push(message.settings);
    playingGate.push(message.playing);
    if (clockSample === null || mayAcceptClock()) clockSample = { clock: message.clock, playing: message.playing, receivedAt: globalThis.performance.now() };
  }

  function handle(message) {
    if (!message) return;
    if (message.type === 'room' && role === null) enterRoom(message);
    else if (message.type === 'count' && role !== null) {
      const grew = message.count > count;
      count = message.count;
      render();
      if (grew) sendState();
    } else if (message.type === 'state' && role === 'follower') acceptState(message);
    else if (message.type === 'pong' && role === 'follower') acceptPong();
    else if (message.type === 'ended') leave(END_TEXT[message.reason]);
    else if (message.type === 'error') leave(ERROR_TEXT[message.reason]);
  }

  const receiveText = (text) => handle(parseServerMessage(text));

  function connect(request, { fromLink = false } = {}) {
    if (connection) return;
    if (globalThis.navigator?.onLine === false) {
      report(MESSAGES.offline);
      return;
    }
    joiningFromLink = fromLink;
    wanted = request;
    report(MESSAGES.connecting);
    connection = connectToRelay(syncUrlFor(location), {
      onOpen: () => connection?.send(wanted),
      onMessage: receiveText,
      onClose: (opened) => {
        if (!connection) return;
        finish(opened && role !== null ? MESSAGES.lost : MESSAGES.unavailable);
      },
    });
  }

  function leave(message = MESSAGES.left) {
    if (!connection) return;
    connection.send({ type: 'leave' });
    connection.close();
    finish(message);
  }

  function joinFromBox() {
    const typed = normalizeRoomCode(byId('together-join-code').value);
    if (!typed) {
      report(MESSAGES.badCode);
      return;
    }
    byId('together-join-code').value = '';
    connect({ type: 'join', code: typed });
  }

  async function copyLink() {
    const link = byId('together-link').value;
    try {
      await globalThis.navigator.clipboard.writeText(link);
      report('Link copied.');
    } catch (error) {
      byId('together-link').select();
      report('Copying was refused by the browser. The link is selected, so copy it yourself.');
      console.warn('Copying the link was refused', error);
    }
    clearTimeout(copiedTimer);
    copiedTimer = setTimeout(() => role === 'host' && report(MESSAGES.hosting), COPIED_NOTE_MS);
  }

  function joinFromHash() {
    const linked = codeFromHash(location.hash);
    if (!linked || code === linked) return;
    if (connection) leave();
    connect({ type: 'join', code: linked }, { fromLink: true });
  }

  function clockTarget(now) {
    if (role !== 'follower' || lookOnly || !clockSample) return null;
    const sinceArrival = (now - clockSample.receivedAt) / 1000;
    if (sinceArrival > STALE_CLOCK_SECONDS) return null;
    const age = sinceArrival + latency.oneWay();
    return { ...projectClock(clockSample.clock, age, clockSample.playing), pulseMatters: clockSample.clock.pulseRate > 0 };
  }

  function followLookOnly() {
    if (role !== 'follower') return;
    lookOnly = true;
    render();
  }

  function wire(openPanel) {
    byId('together').addEventListener('click', () => {
      openPanel();
      connect({ type: 'host' });
    });
    byId('together-leave').addEventListener('click', () => leave());
    byId('together-copy').addEventListener('click', copyLink);
    byId('together-join').addEventListener('click', joinFromBox);
    globalThis.addEventListener('hashchange', joinFromHash);
    render();
    joinFromHash();
  }

  return {
    wire,
    leave,
    notifyChange,
    clockTarget,
    followLookOnly,
    receiveText,
    isFollowing: () => role === 'follower',
    role: () => role,
    stats: () => ({ role, count, lookOnly, received, settingsApplied: settingsGate.applied(), playingApplied: playingGate.applied() }),
  };
}
