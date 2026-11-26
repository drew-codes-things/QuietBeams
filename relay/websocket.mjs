import { createHash } from 'node:crypto';

const HANDSHAKE_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const KEY_BYTES = 16;
const SUPPORTED_VERSION = '13';
const OPCODES = Object.freeze({ continuation: 0x0, text: 0x1, binary: 0x2, close: 0x8, ping: 0x9, pong: 0xa });
const FIN_BIT = 0x80;
const RESERVED_BITS = 0x70;
const OPCODE_BITS = 0x0f;
const MASK_BIT = 0x80;
const LENGTH_BITS = 0x7f;
const SIXTEEN_BIT_LENGTH = 126;
const SIXTY_FOUR_BIT_LENGTH = 127;
const MAX_CONTROL_PAYLOAD = 125;
const MASK_BYTES = 4;
const CLOSE_GRACE_MS = 1000;
export const CLOSE_CODES = Object.freeze({ normal: 1000, protocol: 1002, unsupported: 1003, badData: 1007, policy: 1008, tooBig: 1009 });

export function acceptKeyFor(request) {
  const key = request.headers['sec-websocket-key'];
  const isUpgrade = (request.headers.upgrade || '').toLowerCase() === 'websocket';
  const versionOk = request.headers['sec-websocket-version'] === SUPPORTED_VERSION;
  if (request.method !== 'GET' || !isUpgrade || !versionOk || typeof key !== 'string') return null;
  if (Buffer.from(key, 'base64').length !== KEY_BYTES) return null;
  return createHash('sha1').update(key + HANDSHAKE_GUID).digest('base64');
}

export function refuseUpgrade(socket, status, reason) {
  const body = `${reason}\n`;
  socket.end(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nContent-Type: text/plain\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
}

export function completeUpgrade(socket, acceptKey) {
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${acceptKey}\r\n\r\n`);
}

function frame(opcode, payload) {
  const length = payload.length;
  const header = length < SIXTEEN_BIT_LENGTH ? Buffer.from([FIN_BIT | opcode, length]) : Buffer.from([FIN_BIT | opcode, SIXTEEN_BIT_LENGTH, length >> 8, length & 0xff]);
  return Buffer.concat([header, payload]);
}

function readHeader(buffer) {
  if (buffer.length < 2) return null;
  const first = buffer[0];
  const second = buffer[1];
  const shortLength = second & LENGTH_BITS;
  let offset = 2;
  let length = shortLength;
  if (shortLength === SIXTEEN_BIT_LENGTH) {
    if (buffer.length < offset + 2) return null;
    length = buffer.readUInt16BE(offset);
    offset += 2;
  } else if (shortLength === SIXTY_FOUR_BIT_LENGTH) {
    length = Infinity;
  }
  return { fin: Boolean(first & FIN_BIT), reserved: first & RESERVED_BITS, opcode: first & OPCODE_BITS, masked: Boolean(second & MASK_BIT), length, offset };
}

function unmask(buffer, start, length) {
  const mask = buffer.subarray(start, start + MASK_BYTES);
  const payload = Buffer.from(buffer.subarray(start + MASK_BYTES, start + MASK_BYTES + length));
  for (let index = 0; index < payload.length; index += 1) payload[index] ^= mask[index % MASK_BYTES];
  return payload;
}

export function createPeer(socket, { maxPayloadBytes, maxBacklogBytes = Infinity, onText, onFrame, onClose }) {
  let buffered = Buffer.alloc(0);
  let closing = false;
  let closed = false;
  const textDecoder = new TextDecoder('utf-8', { fatal: true });

  function finish() {
    if (closed) return;
    closed = true;
    socket.destroy();
    onClose();
  }

  function close(code, reason = '') {
    if (closing) return;
    closing = true;
    const payload = Buffer.alloc(2 + Buffer.byteLength(reason));
    payload.writeUInt16BE(code, 0);
    payload.write(reason, 2);
    socket.end(frame(OPCODES.close, payload));
    setTimeout(finish, CLOSE_GRACE_MS).unref();
  }

  function write(opcode, payload) {
    if (closing || closed) return;
    if (socket.writableLength > maxBacklogBytes) {
      close(CLOSE_CODES.policy, 'too slow');
      return;
    }
    socket.write(frame(opcode, payload));
  }

  function sendText(text) {
    write(OPCODES.text, Buffer.from(text));
  }

  function ping() {
    write(OPCODES.ping, Buffer.alloc(0));
  }

  function refusalFor(header) {
    if (header.reserved || !header.masked) return [CLOSE_CODES.protocol, 'bad frame'];
    const control = header.opcode >= OPCODES.close;
    if (control && (!header.fin || header.length > MAX_CONTROL_PAYLOAD)) return [CLOSE_CODES.protocol, 'bad control frame'];
    if (header.length > maxPayloadBytes) return [CLOSE_CODES.tooBig, 'message too big'];
    if (header.opcode === OPCODES.binary) return [CLOSE_CODES.unsupported, 'text only'];
    if (header.opcode === OPCODES.continuation || (header.opcode === OPCODES.text && !header.fin)) return [CLOSE_CODES.policy, 'no fragments'];
    if (!Object.values(OPCODES).includes(header.opcode)) return [CLOSE_CODES.protocol, 'unknown opcode'];
    return null;
  }

  function handleFrame(opcode, payload) {
    if (opcode === OPCODES.close) {
      close(CLOSE_CODES.normal);
      return;
    }
    if (opcode === OPCODES.ping) {
      write(OPCODES.pong, payload);
      return;
    }
    if (opcode !== OPCODES.text) return;
    let text;
    try {
      text = textDecoder.decode(payload);
    } catch {
      close(CLOSE_CODES.badData, 'not utf-8');
      return;
    }
    onText(text);
  }

  function consume() {
    while (!closing) {
      const header = readHeader(buffered);
      if (!header) return;
      const refusal = refusalFor(header);
      if (refusal) {
        close(...refusal);
        return;
      }
      const total = header.offset + MASK_BYTES + header.length;
      if (buffered.length < total) return;
      const payload = unmask(buffered, header.offset, header.length);
      buffered = buffered.subarray(total);
      if (!onFrame()) return;
      handleFrame(header.opcode, payload);
    }
  }

  socket.on('data', (chunk) => {
    if (closing) return;
    buffered = buffered.length ? Buffer.concat([buffered, chunk]) : chunk;
    consume();
  });
  socket.on('end', finish);
  socket.on('close', finish);
  socket.on('error', finish);
  socket.setNoDelay(true);

  return { sendText, close, ping, feed: (chunk) => socket.emit('data', chunk), isOpen: () => !closing && !closed };
}
