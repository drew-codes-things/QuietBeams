import { connect as connectTcp } from 'node:net';
import { randomBytes } from 'node:crypto';

const WAIT_MS = 3000;

export function maskedFrame(opcode, payload, { fin = true, masked = true, lengthOverride = null } = {}) {
  const data = Buffer.from(payload);
  const length = lengthOverride ?? data.length;
  let header;
  if (length < 126) header = Buffer.from([(fin ? 0x80 : 0) | opcode, (masked ? 0x80 : 0) | length]);
  else if (length < 65536) header = Buffer.from([(fin ? 0x80 : 0) | opcode, (masked ? 0x80 : 0) | 126, length >> 8, length & 0xff]);
  else {
    header = Buffer.alloc(10);
    header[0] = (fin ? 0x80 : 0) | opcode;
    header[1] = (masked ? 0x80 : 0) | 127;
    header.writeBigUInt64BE(BigInt(length), 2);
  }
  if (!masked) return Buffer.concat([header, data]);
  const mask = randomBytes(4);
  const body = Buffer.from(data);
  for (let index = 0; index < body.length; index += 1) body[index] ^= mask[index % 4];
  return Buffer.concat([header, mask, body]);
}

function parseServerFrames(buffer, onFrame) {
  let rest = buffer;
  while (rest.length >= 2) {
    let length = rest[1] & 0x7f;
    let offset = 2;
    if (length === 126) {
      if (rest.length < 4) break;
      length = rest.readUInt16BE(2);
      offset = 4;
    }
    if (rest.length < offset + length) break;
    onFrame(rest[0] & 0x0f, rest.subarray(offset, offset + length));
    rest = rest.subarray(offset + length);
  }
  return rest;
}

export function openSocket(port, { origin = 'http://allowed.test', path = '/sync', headers = {}, key = randomBytes(16).toString('base64') } = {}) {
  return new Promise((resolve, reject) => {
    const socket = connectTcp(port, '127.0.0.1');
    const lines = [`GET ${path} HTTP/1.1`, `Host: 127.0.0.1:${port}`, 'Upgrade: websocket', 'Connection: Upgrade', `Sec-WebSocket-Key: ${key}`, 'Sec-WebSocket-Version: 13'];
    if (origin) lines.push(`Origin: ${origin}`);
    for (const [name, value] of Object.entries(headers)) lines.push(`${name}: ${value}`);
    socket.write(`${lines.join('\r\n')}\r\n\r\n`);
    let buffered = Buffer.alloc(0);
    let upgraded = false;
    const messages = [];
    const waiters = [];
    let closeInfo = null;
    const closeWaiters = [];
    const settleClose = (info) => {
      if (closeInfo) return;
      closeInfo = info;
      closeWaiters.splice(0).forEach((waiter) => waiter(info));
      waiters.splice(0).forEach((waiter) => waiter.resolve(null));
    };
    const deliver = (message) => {
      const waiter = waiters.shift();
      if (waiter) waiter.resolve(message);
      else messages.push(message);
    };
    const client = {
      send: (text) => socket.write(maskedFrame(0x1, text)),
      sendJson: (value) => socket.write(maskedFrame(0x1, JSON.stringify(value))),
      sendRaw: (bytes) => socket.write(bytes),
      next(timeout = WAIT_MS) {
        if (messages.length) return Promise.resolve(messages.shift());
        if (closeInfo) return Promise.resolve(null);
        return new Promise((done, fail) => {
          const timer = setTimeout(() => fail(new Error('no message arrived')), timeout);
          waiters.push({ resolve: (value) => { clearTimeout(timer); done(value); } });
        });
      },
      pending: () => messages.length,
      closed(timeout = WAIT_MS) {
        if (closeInfo) return Promise.resolve(closeInfo);
        return new Promise((done, fail) => {
          const timer = setTimeout(() => fail(new Error('the socket stayed open')), timeout);
          closeWaiters.push((info) => { clearTimeout(timer); done(info); });
        });
      },
      end: () => socket.destroy(),
      pings: 0,
    };
    socket.on('data', (chunk) => {
      buffered = Buffer.concat([buffered, chunk]);
      if (!upgraded) {
        const end = buffered.indexOf('\r\n\r\n');
        if (end < 0) return;
        const head = buffered.subarray(0, end).toString();
        const status = Number(head.split(' ')[1]);
        buffered = buffered.subarray(end + 4);
        if (status !== 101) {
          socket.destroy();
          resolve({ refused: status });
          return;
        }
        upgraded = true;
        resolve(client);
      }
      buffered = parseServerFrames(buffered, (opcode, payload) => {
        if (opcode === 0x1) deliver(JSON.parse(payload.toString()));
        else if (opcode === 0x9) {
          client.pings += 1;
          socket.write(maskedFrame(0xa, payload));
        } else if (opcode === 0x8) settleClose({ code: payload.length >= 2 ? payload.readUInt16BE(0) : null, reason: payload.subarray(2).toString() });
      });
    });
    socket.on('error', (error) => (upgraded ? settleClose({ code: null, reason: error.message }) : reject(error)));
    socket.on('close', () => (upgraded ? settleClose(closeInfo || { code: null, reason: 'socket closed' }) : resolve({ refused: 'closed' })));
  });
}
