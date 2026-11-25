export const SAMPLE_RATE = 22050;
const BEAT_SECONDS = 0.5;
const KICK_HZ = 55;
const KICK_DECAY = 0.12;
const BURST_SECONDS = 0.08;
const BURST_PERIOD_SECONDS = 0.125;

export function kickAt(seconds) {
  const sinceBeat = seconds % BEAT_SECONDS;
  return Math.exp(-sinceBeat / KICK_DECAY);
}

export function kickFeatures(seconds) {
  const hit = kickAt(seconds);
  return { bass: hit, level: 0.5 + 0.5 * hit, treble: 0.2 * hit, spectrum: new Float32Array(128).fill(hit) };
}

export function burstFeatures(seconds, random = Math.random) {
  const inBurst = seconds % BURST_PERIOD_SECONDS < BURST_SECONDS;
  const loud = inBurst ? 1 : 0;
  return { bass: loud, level: loud, treble: loud, spectrum: Float32Array.from({ length: 128 }, () => (inBurst ? random() : 0)) };
}

export function kickWav(seconds = 6, random = Math.random) {
  const count = Math.round(SAMPLE_RATE * seconds);
  const bytes = Buffer.alloc(44 + count * 2);
  bytes.write('RIFF', 0);
  bytes.writeUInt32LE(36 + count * 2, 4);
  bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(SAMPLE_RATE, 24);
  bytes.writeUInt32LE(SAMPLE_RATE * 2, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36);
  bytes.writeUInt32LE(count * 2, 40);
  for (let index = 0; index < count; index += 1) {
    const time = index / SAMPLE_RATE;
    const kick = Math.sin(2 * Math.PI * KICK_HZ * time) * kickAt(time);
    const hat = (random() * 2 - 1) * 0.15 * Math.exp(-((time % (BEAT_SECONDS / 2)) / 0.02));
    bytes.writeInt16LE(Math.round(Math.max(-1, Math.min(1, 0.7 * kick + hat)) * 32767), 44 + index * 2);
  }
  return bytes;
}

export const PAGE_SIGNALS = `
globalThis.testSignals = (() => {
  const spectrumOf = (fill) => Float32Array.from({ length: 128 }, (_, index) => fill(index));
  let seed = 7;
  const random = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
  return {
    kick: (seconds) => {
      const hit = Math.exp(-(seconds % 0.5) / 0.12);
      return { bass: hit, level: 0.5 + 0.5 * hit, treble: 0.2 * hit, spectrum: spectrumOf(() => hit) };
    },
    burst: (seconds) => {
      const loud = seconds % 0.125 < 0.08 ? 1 : 0;
      return { bass: loud, level: loud, treble: loud, spectrum: spectrumOf(() => (loud ? random() : 0)) };
    },
    quiet: () => ({ bass: 0, level: 0, treble: 0, spectrum: spectrumOf(() => 0) }),
  };
})();
`;

import { deflateSync } from 'node:zlib';

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type), data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const check = Buffer.alloc(4);
  check.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, check]);
}

export function gradientPng(size = 128) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const rows = [];
  for (let y = 0; y < size; y += 1) {
    const row = Buffer.alloc(1 + size * 3);
    for (let x = 0; x < size; x += 1) {
      const distance = Math.hypot(x - size / 2, y - size / 2) / (size / 2);
      row[1 + x * 3] = Math.round(180 * (1 - distance) + 40);
      row[2 + x * 3] = Math.round(120 * distance + 60);
      row[3 + x * 3] = Math.round(200 * (1 - distance / 2));
    }
    rows.push(row);
  }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]);
}
