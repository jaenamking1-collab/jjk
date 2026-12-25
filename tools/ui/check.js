// 앱 화면 점검·측정 — 가짜 자료로 모든 탭을 실제 크롬에 띄운다(서버는 안 부른다).
//   --mode fail(서버 죽음)|empty(빈 자료)  --click(탭마다 보이는 단추·줄을 다 눌러 본다, 저장은 가짜로 성공)
//   node tools/ui/check.js <결과폴더> [--root 다른사본폴더] [--shots] [--date 2026-12-25] [--only portfolio|m|dist_notice]  (전체 약 20초)
// 나오는 것: 첫 화면·탭 전환 시간, 받은 용량, 콘솔 오류, 탭별 서버 호출, 탭별 글자(<결과폴더>/*.txt — 고치기 전후 diff 로 숫자 대조), --shots 면 캡처.
// playwright-core 가 있어야 한다(없으면 NODE_PATH 로 위치를 준다). push 시험(calc-test.yml)에는 안 들어간다.
const { chromium } = require('playwright-core'), fs = require('fs'), http = require('http'), path = require('path'), zlib = require('zlib');
const A = process.argv.slice(2), opt = (k, d) => { const i = A.indexOf('--' + k); return i < 0 ? d : A[i + 1]; };
const OUT = A[0], ROOT = path.resolve(opt('root', path.join(__dirname, '../..'))), SHOTS = A.includes('--shots'), DATE = opt('date', '2026-12-25'), ONLY = opt('only', ''), MODE = opt('mode', ''), CLICK = A.includes('--click');
fs.mkdirSync(OUT, { recursive: true });
const reply = require('./fake.js')(ROOT, DATE + 'T10:00:00+09:00');
const MIME = { html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', json: 'application/json', css: 'text/css', png: 'image/png', webmanifest: 'application/json', txt: 'text/plain; charset=utf-8', woff2: 'font/woff2' };
const srv = http.createServer((q, r) => {
  const f = path.join(ROOT, decodeURIComponent(q.url.split('?')[0]));
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || !fs.statSync(f).isFile()) { r.statusCode = 404; return r.end(); }
  const ext = path.extname(f).slice(1); r.setHeader('content-type', MIME[ext] || 'application/octet-stream');
  if (/html|js|css|json|txt/.test(ext)) { r.setHeader('content-encoding', 'gzip'); r.end(zlib.gzipSync(fs.readFileSync(f))); } else r.end(fs.readFileSync(f));   // GitHub Pages 처럼 압축
});
const TABS = { portfolio: ['accounts', 'dashboard', 'holdings', 'dividends', 'scorecard', 'pension', 'screener', 'distributions', 'excel', 'savings'], m: ['home', 'stocks', 'divs', 'dash', 'cleanup', 'perf', 'screener', 'savings', 'more'], dist_notice: ['main'] };
srv.listen(0, async () => {
  const b = await chromium.launch({ channel: 'chrome', headless: true });
  // 세 화면을 나란히 띄운다. 시간을 정밀하게 비교할 때만 --only 로 하나씩 잰다.
  await Promise.all(['portfolio', 'm', 'dist_notice'].filter(f => !ONLY || ONLY === f).map(async f => {
    const c = await b.newContext({ viewport: f === 'm' ? { width: 400, height: 850 } : { width: 1600, height: 1000 }, timezoneId: 'Asia/Seoul', serviceWorkers: 'block' });
    const p = await c.newPage(), errs = [], calls = {}; let where = '시작', bytes = {}, reqs = {};
    const cdp = await c.newCDPSession(p); await cdp.send('Network.enable'); const urls = {};
    cdp.on('Network.responseReceived', e => { urls[e.requestId] = e.response.url; });
    cdp.on('Network.loadingFinished', e => { const u = urls[e.requestId] || ''; if (/^data:|macros/.test(u) || !u) return; const k = u.includes('127.0.0.1') ? path.basename(u.split('?')[0]) : new URL(u).host + ' ' + path.extname(u.split('?')[0]); bytes[k] = (bytes[k] || 0) + e.encodedDataLength; reqs[k] = (reqs[k] || 0) + 1; });
    p.on('pageerror', async e => errs.push(where + '[' + await p.evaluate(() => window.__click || '').catch(() => '') + ']: ' + e.message + ' @' + ((e.stack || '').match(/(?:html|js[^:]*):(\d+)/) || [])[1]));
    p.on('console', m => { if (m.type() === 'error' && !/404/.test(m.text())) errs.push(where + ' 콘솔: ' + m.text().slice(0, 160)); });
    p.on('dialog', x => x.dismiss());
    // 날짜만 고정한다 — playwright 의 clock 은 performance 까지 바꿔 시간을 못 잰다
    await p.addInitScript(F => { const R = Date; window.Date = class extends R { constructor(...a) { if (a.length) super(...a); else super(F); } static now() { return F; } }; }, new Date(DATE + 'T10:00:00+09:00').getTime());
    await p.addInitScript(() => { try { sessionStorage.setItem('jjk_token', 'x'); } catch (e) {} });
    await p.route('**/macros/**', r => {
      const u = new URL(r.request().url()), a = u.searchParams.get('action') || 'POST';
      calls[where] = calls[where] || []; calls[where].push(a);
      const h = { 'access-control-allow-origin': '*' };
      if (MODE === 'fail' && where !== '시작') return r.fulfill({ status: 404, headers: h, body: 'x' });
      if (MODE === 'empty') { const o = a === 'POST' ? { success: true } : reply(a, u.searchParams), z = v => Array.isArray(v) ? [] : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, z(x)])) : v; return r.fulfill({ contentType: 'application/json', headers: h, body: JSON.stringify(z(o)) }); }
      r.fulfill({ contentType: 'application/json', headers: h, body: a === 'POST' ? '{"success":true}' : JSON.stringify(reply(a, u.searchParams)) });
    });
    // 고정 대기 대신 화면이 0.4초 동안 안 바뀌고 '불러오는 중'이 없으면 넘어간다(최대 4초)
    const settle = () => p.evaluate(() => new Promise(ok => { const t0 = performance.now(); let last = '', same = 0; const h = setInterval(() => { const x = document.body.innerHTML.length + document.body.innerText; same = x === last ? same + 1 : 0; last = x; if ((same >= 4 && !/불러오는 중|갱신 중/.test([...document.querySelectorAll('.loading,.spinner')].filter(e => e.offsetParent).map(e => e.textContent || '불러오는 중').join())) || performance.now() - t0 > 4000) { clearInterval(h); document.fonts.ready.then(() => requestAnimationFrame(() => ok())); } }, 100); }));
    const t0 = Date.now();
    await p.goto('http://127.0.0.1:' + srv.address().port + '/' + f + '.html' + (f === 'portfolio' ? '?pc=1' : ''), { waitUntil: 'load' });
    const load = Date.now() - t0;
    await settle(); await p.evaluate(() => document.fonts.ready.then(() => 0));
    const perf = await p.evaluate(() => { const n = performance.getEntriesByType('navigation')[0], fc = performance.getEntriesByName('first-contentful-paint')[0]; return { fcp: fc && Math.round(fc.startTime), dcl: Math.round(n.domContentLoadedEventEnd), load: Math.round(n.loadEventEnd), nodes: document.querySelectorAll('*').length, fonts: [...document.fonts].filter(x => x.status === 'loaded').length }; });
    const first = Object.values(bytes).reduce((a, x) => a + x, 0), firstBytes = JSON.stringify(Object.fromEntries(Object.entries(bytes).map(([k, v]) => [k + ' ×' + reqs[k], Math.round(v / 1024) + 'KB'])));
    const times = {}, bad = [];
    if (CLICK) await p.route('**/*', r => r.request().isNavigationRequest() && r.request().frame() === p.mainFrame() ? (p.evaluate(() => window.__click).then(k => console.log('  화면 이동 시도', f, where, k), () => 0), r.abort()) : r.fallback());
    for (const t of TABS[f]) {
      where = t;
      if (t !== 'main') times[t] = await p.evaluate(async ([f, t]) => {
        const a = performance.now();
        if (f === 'portfolio') { const btn = [...document.querySelectorAll('.tab')].find(x => (x.getAttribute('onclick') || '').includes("'" + t + "'")); btn.click(); } else go(t);
        document.body.offsetHeight; const sync = performance.now() - a;
        await new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));
        return Math.round(sync) + '/' + Math.round(performance.now() - a);
      }, [f, t]).catch(e => { errs.push(t + ' 호출: ' + e.message.split('\n')[0]); return '-'; });
      await settle();
      const x = await p.evaluate(() => { const b = document.getElementById('refreshBadge'); if (b) b.remove(); return document.body.innerText; });   // 안 보이는 '갱신 중' 배지는 뺀다
      fs.writeFileSync(path.join(OUT, f + '_' + t + '.txt'), x);
      const m = x.match(/.{0,25}(NaN|undefined|Infinity|Invalid Date|\[object).{0,15}/g); if (m) bad.push(t + ': ' + m.slice(0, 3).join(' / '));
      if (CLICK) {
        const names = await p.evaluate(async t => {
          const root = document.getElementById('tab-' + t) || document.querySelector('main') || document.body, done = [], seen = new Set();
          window.confirm = () => false; window.prompt = () => null; window.alert = m => { done.push('안내:' + String(m).slice(0, 60)); }; window.open = () => null;
          for (let n = 0; n < 90; n++) {
            const el = [...root.querySelectorAll('button,[onclick],summary,select,input[type=range],input[type=checkbox]')].find(e => { const k = e.outerHTML.slice(0, 160); return e.offsetParent && !seen.has(k) && !e.disabled && !/logout|location|\.click\(\)/.test(e.getAttribute('onclick') || ''); });
            if (!el) break; seen.add(el.outerHTML.slice(0, 160)); const label = (el.textContent || el.id || el.tagName).trim().slice(0, 14); window.__click = label;
            if (el.tagName === 'SELECT') { el.selectedIndex = Math.min(1, el.options.length - 1); el.dispatchEvent(new Event('change', { bubbles: true })); } else el.click();
            await new Promise(r => setTimeout(r, 25)); done.push(label);
            document.querySelectorAll('.modal.active,.modal.show,.modal-overlay.active,.modal-overlay.open,.modal-bg.open').forEach(x => x.classList.remove('active', 'show', 'open'));
          }
          return done;
        }, t).catch(e => { errs.push(t + ' 누르기: ' + e.message.split('\n')[0]); return []; });
        await settle(); console.log('  누름', f, t, names.length, '개', names.filter(x => /^안내/.test(x)).join(' | '));
      }
      if (SHOTS) await p.screenshot({ path: path.join(OUT, f + '_' + t + '.png'), fullPage: A.includes('--full') });
    }
    console.log(`\n■ ${f}  첫 그림 ${perf.fcp}ms · DCL ${perf.dcl}ms · load ${perf.load}ms · 요소 ${perf.nodes} · 글꼴 ${perf.fonts} · 처음 받은 양 ${Math.round(first / 1024)}KB\n  ${firstBytes}`);
    console.log('  탭 전환(그리기까지/다음 화면까지 ms)', JSON.stringify(times));
    console.log('  서버 호출', Object.entries(calls).map(([k, v]) => k + ':' + v.join(',')).join(' | '));
    console.log('  오류', JSON.stringify([...new Set(errs)].slice(0, 10)), '이상 글자', JSON.stringify(bad));
    await c.close();
  }));
  await b.close(); srv.close();
});
