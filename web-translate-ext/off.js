// 보이지 않는 작업실 — 언어 알아내기, 번역(크롬 내장), 그림 글자 읽기와 한글 얹기. 밖으로 보내는 것은 없다.
import { WORDS } from './words.js';
import { improve, isLong, known, state as big } from './big.js';

const HAN = /\p{Script=Han}/gu, KANA = /[\p{Script=Hiragana}\p{Script=Katakana}]/gu, HANGUL = /\p{Script=Hangul}/gu, LATIN = /\p{Script=Latin}/gu, L = /\p{L}/gu;
const count = (s, re) => (s.match(re) || []).length;
const NOT_WORDS = /^(\S+@\S+|https?:\S+|www\.\S+|[\w-]+(\.[\w-]+)+|[@#]\S+|\p{L})$/u;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
/** 정해진 시간 안에 안 끝나면 포기한다 — 하나가 멈춰 뒤가 다 기다리는 일을 막는다 */
const within = (p, ms, what) => Promise.race([p, wait(ms).then(() => { throw new Error(what + ' 시간 초과'); })]);

// ───────── 언어 ─────────
let detector;
async function guess(s) {
  detector ||= LanguageDetector.create().catch(() => { detector = null; return null; });
  const d = await detector; if (!d) return [];
  const r = await d.detect(s).catch(() => []);
  return r[0] ? [r[0].detectedLanguage, r[0].confidence] : [];
}
const latinCache = new Map();
async function latinOf(sample) {
  if (!sample || sample.length < 60) return 'en';
  if (!latinCache.has(sample)) { if (latinCache.size > 50) latinCache.clear(); latinCache.set(sample, guess(sample).then(([l, c]) => (c > 0.7 && !/^(ko|ja|zh)/.test(l) ? l : 'en'))); }
  return latinCache.get(sample);
}
const TRAD = /[們這個來時會說對開關門問間為國學長東車馬語話請讀寫買賣錢錄選擇繼續隱權條戲獎勵領實際點擊頁觀體驗]/;

/** 글 하나의 언어. 번역할 필요가 없으면 null, 모르겠으면 '?' */
async function lang(raw, hint, latin) {
  const s = raw.replace(/<\/?a\d+>/g, ' ').trim(), all = count(s, L);
  if (!all || NOT_WORDS.test(s)) return null;
  if (count(s, HANGUL) / all >= 0.3) return null;
  if (count(s, KANA)) return 'ja';
  const han = count(s, HAN);
  if (han / all > 0.3) {
    if (han >= 8) { const [l, c] = await guess(s); if (c > 0.8 && /^(ja|zh)/.test(l)) return l === 'zh-Hans' ? 'zh' : l; }
    if (hint === 'ja') return 'ja';
    return TRAD.test(s) ? 'zh-Hant' : 'zh';
  }
  if (count(s, LATIN) / all > 0.6) {
    if (s.length >= 24) { const [l, c] = await guess(s); if (c > 0.6 && !/^(ko|ja|zh)/.test(l)) return l; }
    return latinOf(latin);
  }
  const [l, c] = await guess(s);
  return c > 0.4 ? l : '?';
}

// ───────── 번역 ─────────
const engines = new Map(), memo = new Map();
function engine(l) {
  if (!engines.has(l)) engines.set(l, (async () => {
    const a = await Translator.availability({ sourceLanguage: l, targetLanguage: 'ko' }).catch(() => 'unavailable');
    if (a === 'unavailable') return null;
    return within(Translator.create({ sourceLanguage: l, targetLanguage: 'ko' }), 12000, '번역기');
  })().catch((e) => { engines.delete(l); throw e; }));
  return engines.get(l);
}
const key = (s) => s.toLowerCase().replace(/[\s:：!.。…]+$/u, '').trim();

async function tr(s, hint, latin) {
  let l = await lang(s, hint, latin);
  if (!l) return { skip: true };
  const w = WORDS[key(s)];
  if (w) return { ko: w };
  if (l === '?') return count(s, L) < 4 ? { skip: true } : { err: 'lang' };
  if (/^[A-Z]{2,3}$/.test(s)) return { skip: true };          // ARP 같은 약자는 그대로
  const bare = s.replace(/<[^>]*>/g, '');
  if (l === 'en' && bare === bare.toUpperCase() && /\s/.test(bare.trim())) s = s.toLowerCase().replace(/[a-z](?![^<]*>)/, (c) => c.toUpperCase()); // 전부 대문자면 이름으로 오해한다
  const k = l + '\n' + s;
  /** 긴 문장이면 큰 번역기에 맡길 열쇠(k)를 같이 주고, 이미 옮겨 둔 것이 있으면 그것을 준다(small = 자리에 안 맞을 때 쓸 지금 번역) */
  const give = (ko) => { const b = known(k); return b ? { ko: b, small: ko } : isLong(s) && b !== false ? { ko, k } : { ko }; };
  if (memo.has(k)) return give(memo.get(k));
  for (let i = 0; i < 3; i++) try {
    const e = await engine(l);
    if (!e) { if (l !== 'en' && count(s, LATIN) > count(s, L) * 0.6) { l = 'en'; continue; } return { err: 'lang' }; }
    let ko = await within(e.translate(s), 15000, '번역');
    // 전부 대문자라 그대로 돌아온 말은 소문자로 한 번 더
    if (ko.trim() === s.trim() && s.length > 3 && s === s.toUpperCase() && s !== s.toLowerCase() && !s.includes('<a')) ko = await e.translate(s[0] + s.slice(1).toLowerCase());
    if (memo.size > 8000) memo.clear();
    memo.set(k, ko);
    return give(ko);
  } catch (e) {
    if (e.name === 'NotAllowedError') return { need: l };
    engines.delete(l); await wait(150 * (i + 1));
  }
  return { err: 'fail' };
}

// ───────── 그림 ─────────
let worker, seq = 0; const jobs = new Map();
function ocr(bmp) {
  if (!worker) {
    worker = new Worker('ocr.js', { type: 'module' });
    worker.onmessage = ({ data }) => { jobs.get(data.id)?.(data); jobs.delete(data.id); };
    worker.onerror = (e) => { for (const j of jobs.values()) j({ err: e.message || 'worker' }); jobs.clear(); worker = null; };
  }
  const id = ++seq;
  return within(new Promise((r) => { jobs.set(id, r); worker.postMessage({ id, bmp }, [bmp]); }), 20000, '그림 읽기')
    .catch((e) => { jobs.clear(); worker?.terminate(); worker = null; throw e; });
}

const script = (s) => (count(s, KANA) || count(s, HAN) ? 'cjk' : 'other');
/** 이어지는 줄끼리 한 문단으로 */
function paragraphs(items) {
  const out = [];
  for (const it of [...items].sort((a, b) => a.cy - b.cy)) {
    const p = out.find((o) => {
      const z = o.at(-1), r = z.h / it.h;
      if (it.vert || z.vert || Math.abs(z.a - it.a) > 0.06 || script(z.text) !== script(it.text) || r < 0.7 || r > 1.4 || z.text.length < 8) return false;
      const gap = it.cy - z.cy - (it.h + z.h) / 2, over = Math.min(it.cx + it.w / 2, z.cx + z.w / 2) - Math.max(it.cx - it.w / 2, z.cx - z.w / 2);
      const wide = Math.max(...o.map((x) => x.w));
      return gap < it.h * 0.5 && gap > -it.h * 0.6 && over > 0.6 * Math.min(it.w, z.w) && z.w > wide * 0.6;
    });
    if (p) p.push(it); else out.push([it]);
  }
  return out;
}

/** 문단을 감싸는 (기울기를 지킨) 네모 */
function around(ls) {
  const a = ls[0].a, c = Math.cos(a), s = Math.sin(a);
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const l of ls) { const u = l.cx * c + l.cy * s, v = l.cy * c - l.cx * s; x0 = Math.min(x0, u - l.w / 2); x1 = Math.max(x1, u + l.w / 2); y0 = Math.min(y0, v - l.h / 2); y1 = Math.max(y1, v + l.h / 2); }
  const u = (x0 + x1) / 2, v = (y0 + y1) / 2;
  return { cx: u * c - v * s, cy: u * s + v * c, w: x1 - x0, h: y1 - y0, a };
}

const lum = (c) => 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2];
const median = (xs) => { xs.sort((a, b) => a - b); return xs[xs.length >> 1] ?? 0; };

/** 네모 가장자리 색 = 바탕, 안쪽에서 바탕과 가장 다른 색 = 글자 */
function colors(g, r) {
  const n = 24, c = Math.cos(r.a), s = Math.sin(r.a), at = (u, v) => { const x = r.cx + u * c - v * s, y = r.cy + u * s + v * c; return [...g.getImageData(Math.max(0, Math.min(g.canvas.width - 1, x | 0)), Math.max(0, Math.min(g.canvas.height - 1, y | 0)), 1, 1).data]; };
  const ring = [], inner = [], bins = new Map();
  for (let i = 0; i <= n; i++) {
    const t = (i / n - 0.5) * 0.94;
    ring.push(at(t * r.w, -r.h * 0.36), at(t * r.w, r.h * 0.36));
    for (const v of [-0.2, -0.1, 0, 0.1, 0.2]) inner.push(at(t * r.w, v * r.h));
  }
  // 안쪽에 가장 많은 색 둘 가운데, 글자 둘레에 더 많이 보이는 쪽이 바탕
  const bin = (p) => p.map((x) => x >> 5).join();
  for (const p of [...inner, ...ring]) { const b = bin(p); if (!bins.has(b)) bins.set(b, []); bins.get(b).push(p); }
  const far = (p, q) => Math.abs(p[0] - q[0]) + Math.abs(p[1] - q[1]) + Math.abs(p[2] - q[2]) + Math.abs(p[3] - q[3]);
  const mid = (ps) => [0, 1, 2, 3].map((k) => median(ps.map((e) => e[k])));
  const top2 = [...bins.values()].sort((x, y) => y.length - x.length).slice(0, 2).map(mid);
  const votes = top2.map((q) => ring.filter((p) => far(p, q) < 90).length);
  let bg = top2.length > 1 && votes[1] > votes[0] ? top2[1] : top2[0];
  if ([...ring, ...inner].filter((p) => p[3] < 40).length > ring.length * 0.4) bg = [0, 0, 0, 0]; // 투명한 로고
  const d = (p) => Math.abs(p[0] - bg[0]) + Math.abs(p[1] - bg[1]) + Math.abs(p[2] - bg[2]);
  if (!bg[3]) { const solid = inner.filter((p) => p[3] > 200); return { bg, fg: solid.length ? mid(solid).slice(0, 3) : [255, 255, 255] }; }
  inner.sort((x, y) => d(y) - d(x));
  const top = inner.slice(0, 12); let fg = [0, 1, 2].map((k) => median(top.map((e) => e[k])));
  if (Math.abs(lum(fg) - lum(bg)) < 70) fg = lum(bg) > 128 ? [20, 20, 20] : [255, 255, 255];
  return { bg, fg };
}

function wrap(g, s, max) {
  const lines = []; let cur = '';
  for (const w of s.split(/\s+/)) {
    if (g.measureText(cur ? cur + ' ' + w : w).width <= max || !cur) cur = cur ? cur + ' ' + w : w; else { lines.push(cur); cur = w; }
  }
  if (cur) lines.push(cur);
  return lines;
}

function draw(g, r, ko, lineH) {
  const { bg, fg } = colors(g, r);
  g.save(); g.translate(r.cx, r.cy); g.rotate(r.a);
  g.beginPath(); g.roundRect(-r.w / 2, -r.h / 2, r.w, r.h, Math.min(r.h * 0.12, 8));
  if (bg[3]) { g.fillStyle = `rgb(${bg.slice(0, 3)})`; g.fill(); } else { g.save(); g.clip(); g.clearRect(-r.w / 2, -r.h / 2, r.w, r.h); g.restore(); }
  let size = Math.min(lineH * 0.78, r.h * 0.8), lines;
  for (; size > 5; size *= 0.93) {
    g.font = `700 ${size}px "Malgun Gothic", sans-serif`; lines = wrap(g, ko, r.w * 0.96);
    if (lines.length * size * 1.18 <= r.h && lines.every((x) => g.measureText(x).width <= r.w * 0.98)) break;
  }
  g.fillStyle = `rgb(${fg})`; g.textAlign = 'center'; g.textBaseline = 'middle';
  lines.forEach((x, i) => g.fillText(x, 0, (i - (lines.length - 1) / 2) * size * 1.18 + size * 0.04));
  g.restore();
}

async function bitmap(url) {
  const res = await fetch(url, { credentials: 'include', cache: 'force-cache' }).catch(() => fetch(url));
  if (!res.ok) throw new Error('그림 ' + res.status);
  const blob = await res.blob();
  if (/gif/.test(blob.type)) return null;
  if (!/svg/.test(blob.type)) return createImageBitmap(blob);
  const u = URL.createObjectURL(blob), im = new Image(); im.src = u;
  try { await im.decode(); const k = Math.min(4, Math.max(1, 800 / (im.naturalWidth || 800))); return await createImageBitmap(im, { resizeWidth: Math.round((im.naturalWidth || 300) * k), resizeHeight: Math.round((im.naturalHeight || 150) * k) }); }
  finally { URL.revokeObjectURL(u); }
}

/** 흐린 글씨가 자주 쓰는 말과 한두 글자만 다르면 그 말로 본다 (AATAR → avatar) */
const KEYS = Object.keys(WORDS).filter((k) => /^[a-z ]{5,}$/.test(k));
function nearest(t) {
  const s = key(t); if (!/^[a-z0-9 ]{4,}$/.test(s)) return null;
  for (const k of KEYS) {
    const max = k.length >= 8 ? 2 : 1; if (Math.abs(k.length - s.length) > max) continue;
    let row = Array.from({ length: k.length + 1 }, (_, i) => i);
    for (let i = 1; i <= s.length; i++) { const nx = [i]; for (let j = 1; j <= k.length; j++) nx[j] = Math.min(nx[j - 1] + 1, row[j] + 1, row[j - 1] + (s[i - 1] !== k[j - 1])); row = nx; }
    if (row[k.length] <= max) return k;
  }
  return null;
}

async function picture({ url, hint, latin }) {
  const bmp = await bitmap(url);
  if (!bmp || bmp.width < 40 || bmp.height < 16) return {};
  const c = new OffscreenCanvas(bmp.width, bmp.height), g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(bmp, 0, 0);
  const W = bmp.width, H = bmp.height, o = await ocr(bmp);
  if (o.err) return { err: o.err, missed: 1 };
  const words = o.items.filter((i) => count(i.text, L) >= 2 || /\p{Script=Han}/u.test(i.text));
  for (const i of words) if (i.score < 0.97 && i.score > 0.5) { const w = nearest(i.text); if (w) { i.text = w; i.score = 1; } }
  let good = words.filter((i) => i.score >= 0.88);
  // 반쯤만 읽힌 것은 '못 한 곳'. 아주 낮은 점수는 글자가 아닌 무늬로 본다
  const poor = words.filter((i) => i.score < 0.88 && i.score > 0.6 && count(i.text, L) >= 3);
  // 옆 글자를 못 읽었으면 한 덩어리 로고다. 반쪽만 바꾸면 더 이상하니 통째로 둔다
  const beside = (a, b) => Math.abs(a.cy - b.cy) < Math.min(a.h, b.h) * 0.5 && Math.abs(a.cx - b.cx) - (a.w + b.w) / 2 < 3 * Math.max(a.h, b.h);
  good = good.filter((i) => !poor.some((b) => beside(i, b)));
  let missed = poor.length, need, n = 0;
  for (const p of paragraphs(good)) {
    const s = p.map((x) => x.text).join(' '), t = await tr(s, hint, latin);
    if (t.need) need = t.need;
    if (t.err || t.need) { missed++; continue; }
    if (t.skip || !t.ko || t.ko.trim() === s.trim() || !/\p{Script=Hangul}/u.test(t.ko)) continue;
    draw(g, around(p), t.ko.trim(), median(p.map((x) => (x.vert ? x.w : x.h)))); n++;
  }
  if (!n) return { missed, need };
  const blob = await c.convertToBlob({ type: 'image/webp', quality: 0.92 });
  const data = await new Promise((r) => { const f = new FileReader(); f.onload = () => r(f.result); f.readAsDataURL(blob); });
  return { data, w: W, h: H, missed, need, n, ms: o.ms };
}

const shots = new Map(); let line = Promise.resolve();
function pictureOnce(m) {
  const k = m.url + '\n' + (m.hint || '');
  if (!shots.has(k)) {
    if (shots.size > 120) shots.delete(shots.keys().next().value);
    const p = line.then(() => within(picture(m), 40000, '그림')).catch((e) => { console.warn('모두 한글 그림', m.url.slice(0, 120), e); return { err: String(e?.message || e), missed: /시간 초과/.test(e?.message) ? 1 : 0 }; });
    line = p; shots.set(k, p);
    p.then((r) => { if (r.err || r.need) shots.delete(k); });
  }
  return shots.get(k);
}

chrome.runtime.onMessage.addListener((m, _s, reply) => {
  if (m.t === 'tr') { Promise.all(m.items.map((i) => tr(i.s, i.hint, m.latin))).then((out) => reply({ out })); return true; }
  if (m.t === 'big') {
    const small = memo.get(m.k);
    if (!small) { reply({}); return false; }
    improve(m.k, small, async (s, l) => (await engine(l))?.translate(s)).then((r) => { chrome.runtime.sendMessage({ t: 'bigstate', ...big }).catch(() => {}); reply(r); });
    return true;
  }
  if (m.t === 'img') { pictureOnce(m).then(reply); return true; }
  if (m.t === 'offping') { reply(true); return false; }
});
