export const PIXEL_PROBE = `
globalThis.probe = (() => {
  const W = 128, H = 72, WIN_W = 43, WIN_H = 32, BUCKET = 3, AREA_SHARE = 0.25, STEP = 0.1;
  const small = document.createElement('canvas'); small.width = W; small.height = H;
  const sc = small.getContext('2d', { willReadFrequently: true });
  const stage = document.getElementById('stage');
  const lin = (v) => { const u = v / 255; return u <= 0.04045 ? u / 12.92 : ((u + 0.055) / 1.055) ** 2.4; };
  let frames = [], times = [], running = false;
  const grid = (source) => {
    sc.clearRect(0, 0, W, H);
    sc.drawImage(source, 0, 0, W, H);
    const d = sc.getImageData(0, 0, W, H).data;
    const f = new Float32Array(W * H);
    for (let i = 0; i < W * H; i += 1) f[i] = 0.2126 * lin(d[4 * i]) + 0.7152 * lin(d[4 * i + 1]) + 0.0722 * lin(d[4 * i + 2]);
    return f;
  };
  const loop = (t) => { if (!running) return; frames.push(grid(stage)); times.push(t / 1000); requestAnimationFrame(loop); };
  const analyse = () => {
    const n = frames.length;
    const buckets = Math.ceil(n / BUCKET);
    const masks = Array.from({ length: buckets }, () => new Uint8Array(W * H));
    for (let i = 0; i < W * H; i += 1) {
      let extreme = frames[0][i], direction = 0;
      for (let k = 1; k < n; k += 1) {
        const v = frames[k][i];
        let swung = false;
        if (direction === 0) { if (Math.abs(v - extreme) >= STEP) { direction = Math.sign(v - extreme); extreme = v; swung = true; } }
        else if ((v - extreme) * direction > 0) extreme = v;
        else if ((extreme - v) * direction >= STEP) { direction = -direction; extreme = v; swung = true; }
        if (swung) masks[Math.floor(k / BUCKET)][i] = 1;
      }
    }
    const windowsX = Math.floor((W - WIN_W) / 2) + 1, windowsY = Math.floor((H - WIN_H) / 2) + 1;
    const hits = Array.from({ length: windowsX * windowsY }, () => []);
    let biggestShare = 0, wholeScreenEvents = [];
    const table = new Int32Array((W + 1) * (H + 1));
    for (let b = 0; b < buckets; b += 1) {
      let total = 0;
      for (let y = 0; y < H; y += 1) { let row = 0; for (let x = 0; x < W; x += 1) { row += masks[b][y * W + x]; table[(y + 1) * (W + 1) + x + 1] = table[y * (W + 1) + x + 1] + row; } }
      total = table[H * (W + 1) + W];
      if (total / (W * H) >= AREA_SHARE) wholeScreenEvents.push(b);
      for (let wy = 0; wy < windowsY; wy += 1) for (let wx = 0; wx < windowsX; wx += 1) {
        const x0 = wx * 2, y0 = wy * 2, x1 = x0 + WIN_W, y1 = y0 + WIN_H;
        const sum = table[y1 * (W + 1) + x1] - table[y0 * (W + 1) + x1] - table[y1 * (W + 1) + x0] + table[y0 * (W + 1) + x0];
        const share = sum / (WIN_W * WIN_H);
        biggestShare = Math.max(biggestShare, share);
        if (share >= AREA_SHARE) { const list = hits[wy * windowsX + wx]; if (list[list.length - 1] !== b - 1 || list.merged) list.push(b); else { list.push(b); list.runs = (list.runs || 0) + 1; } }
      }
    }
    const timeOf = (b) => times[Math.min(b * BUCKET, n - 1)];
    let worstPerSecond = 0;
    for (const list of hits) {
      const events = list.filter((b, index) => index === 0 || list[index - 1] !== b - 1).map(timeOf);
      for (let a = 0; a < events.length; a += 1) { let c = 0; while (a + c < events.length && events[a + c] - events[a] < 1) c += 1; worstPerSecond = Math.max(worstPerSecond, c); }
    }
    const mean = frames.map((f) => f.reduce((a, b) => a + b, 0) / f.length);
    const gaps = times.slice(1).map((t, i) => (t - times[i]) * 1000);
    const round = (v) => Number(v.toFixed(4));
    return {
      frames: n, maxGapMs: round(Math.max(0, ...gaps)), meanLumMin: round(Math.min(...mean)), meanLumMax: round(Math.max(...mean)),
      biggestShareOfA426x320WindowSwingingTogether: round(biggestShare),
      synchronousTransitionsPerSecondOver25PercentOfWindow: worstPerSecond,
      synchronousFlashesPerSecond: worstPerSecond / 2,
    };
  };
  return {
    start() { frames = []; times = []; running = true; requestAnimationFrame(loop); },
    stop() { running = false; return analyse(); },
    meanNow() { const f = grid(stage); return f.reduce((a, b) => a + b, 0) / f.length; },
    key(key, repeat) { document.dispatchEvent(new KeyboardEvent('keydown', { key, repeat: Boolean(repeat), bubbles: true })); },
  };
})();
`;
