// 페이지 안에서 도는 부분 — 글 덩어리를 모아 보내고, 돌아온 한글을 끼워 넣고, 끄면 되돌린다.
(() => {
  if (globalThis.__webko) return; globalThis.__webko = true;

  const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEXTAREA', 'CODE', 'PRE', 'KBD', 'SAMP', 'TEMPLATE', 'IFRAME', 'OBJECT', 'EMBED', 'CANVAS', 'VIDEO', 'AUDIO', 'SELECT', 'MATH', 'HEAD']);
  const LETTER = /\p{L}/u, HAN = /\p{Script=Han}/gu, KANA = /[\p{Script=Hiragana}\p{Script=Katakana}]/gu, HANGUL = /\p{Script=Hangul}/gu;
  const ICON = /icon|symbol|glyph/i;
  const count = (s, re) => (s.match(re) || []).length;
  const send = (m) => chrome.runtime.sendMessage(m).catch(() => undefined);

  let firstDone = () => {}, textFirst = Promise.resolve(); // 그림은 보이는 글이 끝난 다음에
  let on = false, big = false, gen = 0, koreanPage = false, latin = '', cjk = 'zh', shown = false;
  let text = new WeakMap(), attrs = new WeakMap(), pics = new Map();   // 원래 값 보관
  let values = [];
  const extras = new Set(); // 번역하며 새로 붙인 글 조각
  let textRefs = [], attrRefs = [], failed = new Set(), needs = new Set();
  const roots = new Map(); // 살피는 뿌리(문서·그림자) → 감시자

  // ───────── 글 모으기 ─────────
  const isIcon = (el) => ICON.test(el.className?.baseVal ?? el.className ?? '') && el.childElementCount === 0 && ICON.test(getComputedStyle(el).fontFamily);

  /** 줄 안에서 이어지는 글끼리 한 덩어리로 묶는다. 굵은 글씨·링크로 문장이 끊기지 않게 */
  function collect(root, out, elements) {
    let run = [], sp = new Set();
    const flush = (box) => {
      if (run.length) {
        // 링크·단추만 나란히 있는 메뉴면 하나씩 따로. 링크 밖에 글자가 있으면(span 으로 감쌌어도) 문장이다
        const menu = run.length > 1 && run.every((n) => n.parentNode !== box && (n.parentElement.closest('a,button') || !LETTER.test(n.data)));
        if (menu) for (const n of run) out.push({ box: n.parentElement, nodes: [n], sp: new Set() }); else out.push({ box, nodes: run, sp });
      }
      run = []; sp = new Set();
    };
    const walk = (el, box) => {
      for (const c of el.childNodes) {
        if (c.nodeType === 3) { if (extras.has(c)) continue; if (c.data.trim()) run.push(c); else if (run.length) sp.add(run.length); continue; }
        if (c.nodeType !== 1) continue;
        if (c.tagName === 'BR' || c.tagName === 'HR') { flush(box); continue; }
        elements.push(c);
        if (SKIP.has(c.tagName.toUpperCase()) || c.isContentEditable || isIcon(c)) { if (c.isContentEditable) flush(box); continue; }
        const inline = getComputedStyle(c).display === 'inline';
        if (!inline) flush(box);
        const sh = c instanceof HTMLElement ? c.shadowRoot || chrome.dom?.openOrClosedShadowRoot?.(c) : null; // 벡터 그림에 물으면 오류가 난다
        if (sh) { flush(box); watch(sh); walk(sh, c); flush(c); }
        walk(c, inline ? box : c);
        if (!inline) flush(c);
      }
    };
    const el = root.nodeType === 1 ? root : root.host || root.body || root;
    if (root.nodeType === 1 && (SKIP.has(root.tagName.toUpperCase()) || root.isContentEditable || root.closest('code,pre,textarea,[contenteditable=""],[contenteditable="true"]'))) return;
    if (root.nodeType === 1) elements.push(root);
    walk(root, el); flush(el);
  }

  const orig = (n) => { const e = text.get(n); return e && n.data === e.ko ? e.orig : n.data; };
  const done = (n) => { const e = text.get(n); return !!e && n.data === e.ko; };

  /** 한자만 있는 글이 일본어인지 중국어인지: 가까운 둘레부터 넓혀 가며 가나가 섞였는지 본다 */
  const near = new WeakMap();
  function hanHint(node) {
    for (let p = node.parentElement, i = 0; p && i < 12; p = p.parentElement, i++) {
      let r = near.get(p);
      if (r === undefined) {
        const s = p.textContent.slice(0, 4000), k = count(s, KANA), h = count(s, HAN);
        r = k + h < 24 ? null : k / (k + h) > 0.08 ? 'ja' : 'zh';
        near.set(p, r);
      }
      if (r) return r;
    }
    return cjk;
  }

  const TAGGED = /<\s*(\/?)\s*[aA]\s*(\d+)\s*>/g;
  const clean = (s) => s.replace(/[<>]/g, (c) => (c === '<' ? '‹' : '›')).replace(/\s+/g, ' ');

  function build(run) {
    const src = run.nodes.map(orig);
    if (run.nodes.length === 1) return clean(src[0]).trim();
    return run.nodes.map((n, i) => (run.sp.has(i) ? ' ' : '') + (n.parentNode === run.box ? clean(src[i]) : `<a${i}>${clean(src[i])}</a${i}>`)).join('').trim();
  }

  const sig = (run) => run.nodes.filter((n) => LETTER.test(orig(n))).map(orig).join('\n'); // 시계 숫자가 바뀌는 것은 같은 글로 본다

  /** 꼬리표가 붙은 번역을 원래 글 자리들로 나눈다. 순서가 바뀌었거나 꼬리표가 깨졌으면 null */
  function split(run, ko) {
    const tagged = run.nodes.map((n) => n.parentNode !== run.box), res = run.nodes.map(() => ''), tail = {};
    const fixed = run.nodes.map((n, i) => tagged[i] && !LETTER.test(orig(n))); // 시계처럼 손대지 않는 칸
    let pos = 0, open = -1, last = -1, bad = false; const seen = [];
    const put = (s) => {
      if (!s) return;
      if (open >= 0) { res[open] += s; return; }
      if (!s.trim()) { if (last >= 0 && !run.sp.has(last + 1)) res[last] += s; return; }
      const slot = last + 1 < tagged.length && !tagged[last + 1] ? last + 1 : last >= 0 ? last : 0;
      if (last < 0 && fixed[0]) { bad = true; return; }
      if (tagged[slot] && last >= 0) { tail[slot] = (tail[slot] || '') + s; return; } // 링크 뒤에 글 자리가 없으면 새로 붙인다
      res[slot] = slot === 0 && last < 0 && tagged[0] ? s + res[0] : res[slot] + s;
      if (slot > last) last = slot;
    };
    for (const m of ko.matchAll(TAGGED)) {
      put(ko.slice(pos, m.index)); pos = m.index + m[0].length;
      const i = +m[2];
      if (m[1]) { if (open !== i) return null; open = -1; last = i; }
      else { if (open >= 0 || !tagged[i] || seen.some((x) => x >= i)) return null; open = i; seen.push(i); }
    }
    if (open >= 0) return null;
    put(ko.slice(pos));
    return !bad && seen.length === tagged.filter(Boolean).length ? { res, tail } : null;
  }

  function write(n, ko) {
    if (!LETTER.test(orig(n)) && /\d/.test(orig(n))) return;           // 숫자·시계는 건드리지 않는다
    const old = text.get(n), o = orig(n);
    if (!old) textRefs.push(new WeakRef(n));
    text.set(n, { orig: o, ko, hits: (old?.hits || 0) + 1 });
    if (n.data !== ko) n.data = ko;
  }
  const topOf = (box, n) => { while (n && n.parentNode !== box) n = n.parentNode; return n; };

  /** 링크·시계 바로 뒤에 글 조각을 붙인다(끄면 떼어 낸다) */
  function append(run, n, s) {
    const at = run.tops[run.nodes.indexOf(n)];
    if (at?.parentNode !== run.box) return;
    const t = document.createTextNode(s); extras.add(t); at.after(t); (run.box.__webkoTail ||= []).push(t);
  }
  const pad = (o, s) => (o.match(/^\s*/)[0] && ' ') + s.trim() + (o.match(/\s*$/)[0] && ' ');

  /** 페이지가 바꾼 것은 챙기고, 우리가 바꾼 것은 감시에서 뺀다 */
  function quiet(fn) {
    for (const [, ob] of roots) onMutations(ob.takeRecords());
    fn();
    for (const [, ob] of roots) ob.takeRecords();
  }

  const inView = (el) => { const r = el.getBoundingClientRect?.(); return r && r.width && r.bottom > -100 && r.top < innerHeight + 100 ? 0 : 1; };

  async function ask(items) {
    const m = { t: 'tr', items, latin };
    let r = await send(m);
    if (!r) { await send({ t: 'wake' }); r = await send(m); }
    return r?.out || items.map(() => ({ err: 'dead' }));
  }

  /** 번역 하나를 글 자리들에 넣는다. 자리에 안 맞으면 false */
  function place(r, ko) {
    if (r.nodes.length === 1) { write(r.nodes[0], pad(orig(r.nodes[0]), ko)); return true; }
    const parts = split(r, ko);
    if (!parts) return false;
    for (const t of r.box.__webkoTail || []) { t.remove(); extras.delete(t); }
    r.box.__webkoTail = null;
    const { res, tail } = parts, z = res.length - 1, first = orig(r.nodes[0]), end = orig(r.nodes[z]);
    res[0] = (/^\s/.test(first) ? ' ' : '') + res[0].trimStart(); res[z] = res[z].trimEnd() + (/\s$/.test(end) ? ' ' : '');
    r.nodes.forEach((n, k) => { write(n, res[k]); if (tail[k]) append(r, n, tail[k]); });
    return true;
  }
  const gone = (r) => r.nodes.some((n, k) => !n.isConnected && r.words[k]) || sig(r) !== r.was; // 갈아 끼우는 시계 숫자는 사라져도 된다

  // ───────── 긴 문장 다시 옮기기(큰 번역기) ─────────
  // 화면에 보이는 것만 부탁한다. 답이 어긋나거나 번역기가 쉬면 지금 번역을 그대로 둔다
  const waiting = new Map(); let line = [], hands = 0; // 상자 → 그 안의 긴 글
  const eye = new IntersectionObserver((es) => {
    for (const e of es) if (e.isIntersecting) { eye.unobserve(e.target); line.push(...(waiting.get(e.target) || [])); waiting.delete(e.target); }
    while (hands < 4 && line.length) { hands++; better().finally(() => hands--); }
  });
  function lookAgain(r) { if (!waiting.has(r.box)) waiting.set(r.box, []); waiting.get(r.box).push(r); eye.observe(r.box); }
  async function better() {
    for (let r; (r = line.shift());) {
      const my = gen;
      if (!on || gone(r)) continue;
      if (inView(r.box)) { lookAgain(r); continue; }     // 그사이 화면 밖으로 나갔다
      const o = await send({ t: 'big', k: r.k });
      if (my !== gen) continue;
      if (o?.rest) { if (!/none|error/.test(o.rest) || (r.tries = (r.tries || 0) + 1) < 4) setTimeout(() => my === gen && lookAgain(r), 60000); }
      else if (o?.ko && !gone(r)) quiet(() => place(r, o.ko));
      report();
    }
  }

  async function translateRuns(runs, whole = true) {
    const my = gen;
    runs = runs.filter((r) => r.nodes.some((n) => LETTER.test(n.data) && !done(n)) && !r.nodes.some((n) => (text.get(n)?.hits || 0) > 20));
    if (!runs.length) return firstDone();
    runs = runs.map((r) => ({ ...r, src: build(r), was: sig(r), words: r.nodes.map((n) => LETTER.test(orig(n))), tops: r.nodes.map((n) => topOf(r.box, n)), v: inView(r.box) })).sort((a, b) => a.v - b.v);
    for (const r of runs) r.hint = HAN.test(r.src) ? hanHint(r.nodes[0]) : undefined, HAN.lastIndex = 0;
    // 보이는 곳은 조금씩 바로바로, 나머지는 크게
    const seenRuns = runs.filter((r) => !r.v), later = runs.filter((r) => r.v), batches = [];
    for (let i = 0; i < seenRuns.length; i += 8) batches.push(seenRuns.slice(i, i + 8));
    let front = batches.length; if (!front) firstDone();
    for (let i = 0; i < later.length; i += 24) batches.push(later.slice(i, i + 24));
    const work = async () => {
      for (let b; (b = batches.shift());) {
        const out = await ask(b.map((r) => ({ s: r.src, hint: r.hint })));
        if (my !== gen) return;
        const again = [], long = [];
        quiet(() => b.forEach((r, i) => {
          const o = out[i];
          if (gone(r)) return;                     // 그사이 페이지가 글을 바꿨다 → 감시자가 다시 보낸다
          if (o.need) needs.add(o.need);
          if (o.err || o.need) { failed.add(r.box); return; }
          failed.delete(r.box);
          if (o.skip) return;
          if (whole && big && o.k) long.push({ ...r, k: o.k });
          if (place(r, o.ko) || (o.small && place(r, o.small))) return;
          for (const n of r.nodes) if (LETTER.test(n.data)) again.push({ box: r.box, nodes: [n], sp: new Set() });
        }));
        if (--front === 0) firstDone();
        if (again.length) await translateRuns(again, false);
        if (my === gen) long.forEach(lookAgain);
        report();
      }
    };
    await Promise.all([work(), work()]);
  }

  // 입력 칸 안내말·단추 이름·풍선 도움말
  async function translateAttrs(els) {
    const my = gen, list = [];
    for (const el of els) {
      const names = ['title', 'placeholder'];
      if (el.tagName === 'INPUT' && /^(submit|button|reset)$/.test(el.type)) names.push('value');
      for (const a of names) {
        const v = el.getAttribute?.(a);
        if (v && LETTER.test(v) && attrs.get(el)?.[a]?.ko !== v) list.push({ el, a, v });
      }
      if (el.tagName === 'SELECT') for (const op of el.options) if (LETTER.test(op.text) && !op.firstElementChild && op.firstChild && !done(op.firstChild)) list.push({ node: op.firstChild, v: op.text, el: op });
    }
    for (let i = 0; i < list.length; i += 30) {
      const b = list.slice(i, i + 30), out = await ask(b.map((x) => ({ s: clean(x.v).trim(), hint: hanHint(x.el) })));
      if (my !== gen) return;
      quiet(() => b.forEach((x, k) => {
        if (!out[k].ko) return;
        if (x.node) { if (!x.el.hasAttribute('value')) { x.el.setAttribute('value', x.el.value); values.push(new WeakRef(x.el)); } write(x.node, out[k].ko); return; } // 글이 곧 값인 항목은 값을 적어 두고 바꾼다
        if (x.el.getAttribute(x.a) !== x.v) return;
        if (!attrs.has(x.el)) { attrs.set(x.el, {}); attrRefs.push(new WeakRef(x.el)); }
        attrs.get(x.el)[x.a] = { orig: x.v, ko: out[k].ko };
        x.el.setAttribute(x.a, out[k].ko);
      }));
    }
  }

  // ───────── 그림 ─────────
  const seen = new IntersectionObserver((es) => { for (const e of es) if (e.isIntersecting) { seen.unobserve(e.target); picture(e.target); } }, { rootMargin: '400px' });
  const bgUrl = (el) => { const m = /^url\("([^"]+)"\)$/.exec(getComputedStyle(el).backgroundImage); return m && m[1]; };

  function findPictures(els) {
    if (koreanPage) return;
    for (const el of els) if (!pics.has(el) && (el.tagName === 'IMG' || (el.namespaceURI?.endsWith('xhtml') && bgUrl(el)))) seen.observe(el);
  }

  const asData = (blob) => new Promise((r) => { const f = new FileReader(); f.onload = () => r(f.result); f.readAsDataURL(blob); });

  async function picture(el) {
    const my = gen, isImg = el.tagName === 'IMG';
    if (!on || !el.isConnected) return;
    if (isImg && !(el.complete && el.naturalWidth)) { el.addEventListener('load', () => on && picture(el), { once: true }); return; }
    const src = isImg ? el.currentSrc || el.src : bgUrl(el), box = el.getBoundingClientRect();
    if (!src || /\.gif($|\?)/i.test(src) || box.width < 60 || box.height < 20) return;
    if (pics.get(el)?.src === src) return;
    const p = { src, shown: false }; pics.set(el, p);
    let url = src;
    if (/^(blob|data):/.test(src)) try { url = await asData(await (await fetch(src)).blob()); } catch { return; }
    await textFirst; if (my !== gen) return;
    const r = await send({ t: 'img', url, latin, hint: hanHint(el) });
    if (my !== gen || pics.get(el) !== p) return;
    if (r?.need) needs.add(r.need);
    p.missed = r?.missed || 0; p.err = r?.err;
    if (r?.data) {
      const blob = await (await fetch(r.data).catch(() => null))?.blob().catch(() => null) || toBlob(r.data);
      p.blob = URL.createObjectURL(blob); p.density = isImg ? r.w / (el.naturalWidth || r.w) : 1; p.isImg = isImg;
      p.n = r.n;
      quiet(() => paint(el, p));
    }
    report();
  }
  const toBlob = (d) => { const [h, b] = d.split(','), s = atob(b), u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return new Blob([u], { type: /:(.*?);/.exec(h)[1] }); };

  /** 원본 주소는 그대로 두고, 보이는 모습만 한글판으로 바꾼다 */
  function paint(el, p) {
    if (!p.blob || p.shown) return;
    p.had = el.hasAttribute('style');
    if (blocked) {
      if (!p.isImg) { p.missed += p.n; URL.revokeObjectURL(p.blob); p.blob = null; report(); return; }
      p.set = [[el, 'src', p.blob], [el, 'srcset', Math.abs(p.density - 1) > 0.02 ? `${p.blob} ${p.density}x` : null]];
      if (el.parentElement?.tagName === 'PICTURE') for (const s of el.parentElement.querySelectorAll('source')) p.set.push([s, 'srcset', null]);
      p.set = p.set.map(([e, a, v]) => { const was = e.getAttribute(a); if (v === null) e.removeAttribute(a); else e.setAttribute(a, v); return [e, a, was]; });
      p.shown = true; return;
    }
    const k = p.isImg ? 'content' : 'background-image';
    p.prev = [el.style.getPropertyValue(k), el.style.getPropertyPriority(k)];
    el.style.setProperty(k, p.isImg ? `image-set(url("${p.blob}") ${p.density}x)` : `url("${p.blob}")`, 'important');
    p.shown = true;
  }
  function unpaint(el, p) {
    if (!p.shown) return;
    if (p.set) { for (const [e, a, was] of p.set) if (was === null) e.removeAttribute(a); else e.setAttribute(a, was); p.set = null; p.shown = false; return; }
    const k = p.isImg ? 'content' : 'background-image';
    if (p.prev[0]) el.style.setProperty(k, ...p.prev); else el.style.removeProperty(k);
    if (!p.had && !el.getAttribute('style')) el.removeAttribute('style');
    p.shown = false;
  }

  // 바깥 그림을 막아 둔 사이트: 모습 바꾸기 대신 주소를 바꾼다(확장이 바꾼 주소는 막히지 않는다)
  let blocked = false;
  document.addEventListener('securitypolicyviolation', (e) => {
    if (blocked || !on || !/^blob/.test(e.blockedURI) || !/img-src|default-src/.test(e.effectiveDirective)) return;
    const mine = [...pics].filter(([, p]) => p.shown);
    quiet(() => { for (const [el, p] of mine) unpaint(el, p); blocked = true; for (const [el, p] of mine) paint(el, p); });
  });

  // 그림 위에 마우스를 잠깐 올려 두면 원래 그림
  let rest, peek;
  addEventListener('mousemove', (e) => {
    if (!on || !pics.size) return;
    clearTimeout(rest);
    const at = () => document.elementsFromPoint(e.clientX, e.clientY).find((x) => pics.get(x)?.blob);
    if (peek && at() !== peek) { const p = pics.get(peek), el = peek; peek = null; if (p) quiet(() => paint(el, p)); }
    if (!peek) rest = setTimeout(() => { const el = on && at(); if (el) { peek = el; quiet(() => unpaint(el, pics.get(el))); } }, 600);
  }, { passive: true, capture: true });

  // ───────── 바뀌는 내용 따라가기 ─────────
  let dirty = new Set(), timer;
  function onMutations(recs) {
    for (const m of recs) {
      if (m.type === 'characterData') { if (LETTER.test(m.target.data) && !done(m.target) && m.target.parentElement) dirty.add(m.target.parentElement); }
      else if (m.type === 'attributes') { const p = pics.get(m.target); if (p && !p.shown) pics.delete(m.target); else if (p) { quietDrop(m.target, p); } dirty.add(m.target); }
      else for (const n of m.addedNodes) { const e = n.nodeType === 1 ? n : n.nodeType === 3 && LETTER.test(n.data) ? n.parentElement : null; if (e) dirty.add(e); }
    }
    if (dirty.size && !timer) timer = setTimeout(() => { timer = 0; const d = [...dirty]; dirty = new Set(); if (on) scan(d); }, 150);
  }
  function quietDrop(el, p) { unpaint(el, p); if (p.blob) URL.revokeObjectURL(p.blob); pics.delete(el); }

  function watch(root) {
    if (roots.has(root)) return;
    const ob = new MutationObserver(onMutations);
    ob.observe(root, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['src', 'srcset'] });
    roots.set(root, ob);
  }

  /** 고친 곳에서 가장 가까운 덩어리 상자까지 올라가 다시 훑는다 */
  const boxOf = (el) => { while (el.parentElement && getComputedStyle(el).display === 'inline') el = el.parentElement; return el; };

  function scan(list) {
    const tops = new Set(list.filter((e) => e.isConnected).map(boxOf));
    const runs = [], els = [];
    for (const e of tops) { let p = e.parentElement, inner = false; while (p) { if (tops.has(p)) { inner = true; break; } p = p.parentElement; } if (!inner) try { collect(e, runs, els); } catch (x) { console.warn('모두 한글', x); failed.add(e); } } // 멈춘 곳도 못 한 곳으로 센다
    findPictures(els);
    translateRuns(runs).then(() => translateAttrs(els)).catch((x) => { console.warn('모두 한글', x); failed.add(document.body); }).then(report);
  }

  // ───────── 켜고 끄기 ─────────
  function start() {
    if (on || !document.body) return;
    on = true; gen++; textFirst = Promise.race([new Promise((r) => { firstDone = r; }), new Promise((r) => setTimeout(r, 6000))]);
    const s = (document.body.innerText || '').slice(0, 20000), ko = count(s, HANGUL), all = count(s, /\p{L}/gu);
    koreanPage = ko / (all || 1) > 0.4;
    latin = (s.match(/[\p{Script=Latin}\s,.']{20,}/gu) || []).join(' ').slice(0, 1500);
    cjk = count(s, KANA) > 0.08 * (count(s, KANA) + count(s, HAN)) && count(s, KANA) ? 'ja' : 'zh';
    watch(document);
    scan([document.body]);
    title();
  }
  async function title() {
    const v = document.title, my = gen; if (!LETTER.test(v)) return;
    const [o] = await ask([{ s: clean(v), hint: cjk }]);
    if (my === gen && o?.ko && document.title === v) quiet(() => { document.title = o.ko; titleWas = { orig: v, ko: o.ko }; });
  }
  let titleWas;

  function stop() {
    if (!on) return;
    mark(false); on = false; gen++; clearTimeout(rest); clearTimeout(timer); timer = 0; dirty = new Set(); peek = null;
    for (const [, ob] of roots) ob.disconnect();
    roots.clear(); seen.disconnect(); eye.disconnect(); waiting.clear(); line = [];
    for (const t of extras) t.remove();
    extras.clear();
    for (const w of textRefs) { const n = w.deref(), e = n && text.get(n); if (e && n.data === e.ko) n.data = e.orig; }
    for (const w of attrRefs) { const el = w.deref(), e = el && attrs.get(el); if (e) for (const a in e) if (el.getAttribute(a) === e[a].ko) el.setAttribute(a, e[a].orig); }
    for (const [el, p] of pics) quietDrop(el, p);
    if (titleWas && document.title === titleWas.ko) document.title = titleWas.orig;
    for (const w of values) w.deref()?.removeAttribute('value');
    values = []; titleWas = null; text = new WeakMap(); attrs = new WeakMap(); textRefs = []; attrRefs = []; failed = new Set(); needs = new Set();
  }

  // ───────── 못 한 곳 ─────────
  let rt;
  function report() {
    clearTimeout(rt);
    rt = setTimeout(() => {
      if (!on) return;
      for (const el of failed) if (!el.isConnected) failed.delete(el);
      let img = 0; for (const [el, p] of pics) if (!el.isConnected) quietDrop(el, p); else if (p.missed) img++;
      send({ t: 'count', text: failed.size, img, needs: [...needs] });
    }, 300);
  }
  let marks = [];
  function mark(v) {
    shown = v;
    quiet(() => {
      for (const [el, o, had] of marks) { el.style.outline = o; if (!had && !el.getAttribute('style')) el.removeAttribute('style'); }
      marks = [];
      if (v) for (const el of [...failed, ...[...pics].filter(([, p]) => p.missed).map(([e]) => e)]) { marks.push([el, el.style.outline, el.hasAttribute('style')]); el.style.outline = '3px dashed #ff5a1f'; }
    });
    if (v) marks[0]?.[0].scrollIntoView({ block: 'center', behavior: 'smooth' });
  }

  chrome.runtime.onMessage.addListener((m, _s, reply) => {
    if (m.t === 'set') { big = m.big; m.on ? start() : stop(); }
    else if (m.t === 'mark') mark(!shown);
    else if (m.t === 'ping') reply(true);
  });
  send({ t: 'state' }).then((r) => { if (r?.on) { big = r.big; start(); } });
})();
