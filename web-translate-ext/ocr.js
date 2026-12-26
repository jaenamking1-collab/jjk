// 그림 글자 읽기 — PP-OCRv6 모델(찾기 + 읽기)을 PC 안에서 돌린다. 워커로 실행.
import * as ort from './lib/ort.wasm.min.mjs';
ort.env.wasm.wasmPaths = new URL('./lib/', import.meta.url).href;
ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;

let ready;
const load = (size) => ready ||= (async () => {
  const u = (f) => new URL('./models/' + f, import.meta.url).href;
  const [det, rec, chars] = await Promise.all([
    ort.InferenceSession.create(u(`det-${size}.onnx`)), ort.InferenceSession.create(u(`rec-${size}.onnx`)),
    fetch(u(`chars-${size}.json`)).then((r) => r.json())]);
  return { det, rec, chars: ['', ...chars, ' '] };
})();

const canvas = (w, h) => new OffscreenCanvas(w, h).getContext('2d', { willReadFrequently: true });

/** 픽셀 → 모델 입력(파랑·초록·빨강 순) */
function tensor(g, w, h, mean, std) {
  const d = g.getImageData(0, 0, w, h).data, n = w * h, out = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) out[c * n + i] = (d[i * 4 + 2 - c] / 255 - mean[c]) / std[c];
  return new ort.Tensor('float32', out, [1, 3, h, w]);
}

/** 점들을 감싸는 가장 작은 기운 네모 */
function minRect(pts) {
  pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const turn = (a, b, p) => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
  const half = (ps) => {
    const r = [];
    for (const p of ps) { while (r.length > 1 && turn(r.at(-2), r.at(-1), p) <= 0) r.pop(); r.push(p); }
    r.pop();
    return r;
  };
  const hull = [...half(pts), ...half([...pts].reverse())];
  let best;
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i], b = hull[(i + 1) % hull.length], t = Math.atan2(b[1] - a[1], b[0] - a[0]), c = Math.cos(t), s = Math.sin(t);
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const [x, y] of hull) {
      const u = x * c + y * s, v = y * c - x * s;
      x0 = Math.min(x0, u); x1 = Math.max(x1, u); y0 = Math.min(y0, v); y1 = Math.max(y1, v);
    }
    const w = x1 - x0, h = y1 - y0;
    if (!best || w * h < best.w * best.h) { const u = (x0 + x1) / 2, v = (y0 + y1) / 2; best = { cx: u * c - v * s, cy: u * s + v * c, w, h, a: t }; }
  }
  if (!best) return null;
  while (best.a > Math.PI / 4) { best.a -= Math.PI / 2; [best.w, best.h] = [best.h, best.w]; }
  while (best.a <= -Math.PI / 4) { best.a += Math.PI / 2; [best.w, best.h] = [best.h, best.w]; }
  return best;
}

/** 글자 확률 지도 → 글줄 네모들 */
function boxes(p, w, h) {
  const seen = new Uint8Array(w * h), out = [], st = [];
  for (let i = 0; i < p.length; i++) {
    if (seen[i] || p[i] < 0.2) continue;
    seen[i] = 1; st.push(i);
    let n = 0, sum = 0;
    const rows = new Map();
    while (st.length) {
      const k = st.pop(), x = k % w, y = (k / w) | 0;
      n++; sum += p[k];
      const r = rows.get(y);
      if (!r) rows.set(y, [x, x]); else { if (x < r[0]) r[0] = x; if (x > r[1]) r[1] = x; }
      for (let dy = -1; dy < 2; dy++) for (let dx = -1; dx < 2; dx++) {
        const X = x + dx, Y = y + dy, j = Y * w + X;
        if (X >= 0 && Y >= 0 && X < w && Y < h && !seen[j] && p[j] >= 0.2) { seen[j] = 1; st.push(j); }
      }
    }
    if (n < 12 || sum / n < 0.45) continue;
    const pts = [];
    for (const [y, [a, b]] of rows) pts.push([a, y], [b + 1, y], [a, y + 1], [b + 1, y + 1]);
    const r = minRect(pts);
    if (!r || Math.min(r.w, r.h) < 3) continue;
    const d = (r.w * r.h * 1.4) / (2 * (r.w + r.h));
    r.w += 2 * d; r.h += 2 * d;
    out.push(r);
  }
  return out;
}

/** 투명한 그림은 글자가 밝으면 어두운 바탕에 올려야 읽힌다 */
function backdrop(bmp) {
  const g = canvas(32, 32);
  g.drawImage(bmp, 0, 0, 32, 32);
  const px = g.getImageData(0, 0, 32, 32).data;
  let al = 0, lum = 0;
  for (let i = 0; i < px.length; i += 4) { al += px[i + 3]; lum += px[i + 3] * (px[i] + px[i + 1] + px[i + 2]) / 3; }
  return al < 0.95 * 255 * 1024 && lum / (al || 1) > 128 ? '#000' : '#fff';
}

/** 그림 → [{text, score, cx, cy, w, h, a, vert}] (좌표는 원본 그림 픽셀, a 는 기울기) */
export async function read(bmp, { size = 'small', maxSide = 1600 } = {}) {
  const { det, rec, chars } = await load(size), W = bmp.width, H = bmp.height, long = Math.max(W, H);
  const k = long < 640 ? Math.min(3, 640 / long) : Math.min(1, maxSide / long);
  const w = Math.max(32, Math.round(W * k / 32) * 32), h = Math.max(32, Math.round(H * k / 32) * 32);
  const bg = backdrop(bmp), g = canvas(w, h);
  g.fillStyle = bg; g.fillRect(0, 0, w, h);
  g.imageSmoothingQuality = 'high'; g.drawImage(bmp, 0, 0, w, h);
  const o = await det.run({ [det.inputNames[0]]: tensor(g, w, h, [0.485, 0.456, 0.406], [0.229, 0.224, 0.225]) });
  const res = [];
  for (const b of boxes(o[det.outputNames[0]].data, w, h)) {
    const sx = W / w, sy = H / h, r = { cx: b.cx * sx, cy: b.cy * sy, w: b.w * sx, h: b.h * sy, a: b.a };
    const vert = r.h > r.w * 1.5, lw = vert ? r.h : r.w, lh = vert ? r.w : r.h, s = 48 / lh;
    const rw = Math.min(3200, Math.max(48, Math.ceil(lw * s))), q = canvas(rw, 48);
    q.fillStyle = bg; q.fillRect(0, 0, rw, 48); q.imageSmoothingQuality = 'high';
    q.translate(rw / 2, 24); q.scale(rw / lw, s); q.rotate(-(r.a + (vert ? Math.PI / 2 : 0))); q.translate(-r.cx, -r.cy);
    q.drawImage(bmp, 0, 0);
    const y = (await rec.run({ [rec.inputNames[0]]: tensor(q, rw, 48, [0.5, 0.5, 0.5], [0.5, 0.5, 0.5]) }))[rec.outputNames[0]];
    const [, T, C] = y.dims, d = y.data;
    let text = '', last = 0, sc = 0, n = 0;
    for (let t = 0; t < T; t++) {
      let m = 0, v = -1;
      for (let c = 0; c < C; c++) if (d[t * C + c] > v) { v = d[t * C + c]; m = c; }
      if (m && m !== last) { text += chars[m] ?? ''; sc += v; n++; }
      last = m;
    }
    if (n) res.push({ text: text.trim(), score: sc / n, ...r, vert });
  }
  return res;
}

if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) self.onmessage = async ({ data: { id, blob, opt } }) => {
  try {
    const bmp = await createImageBitmap(blob), t0 = performance.now(), items = await read(bmp, opt);
    self.postMessage({ id, items, w: bmp.width, h: bmp.height, ms: Math.round(performance.now() - t0), th: ort.env.wasm.numThreads });
  } catch (e) { self.postMessage({ id, err: String(e?.message || e) }); }
};
