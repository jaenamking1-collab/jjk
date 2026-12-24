// 실행: node --test worker.test.mjs — KIND 를 흉내 내 요청 수와 거절(403) 때 응답을 본다.
import test from 'node:test';
import assert from 'node:assert';
import w from './worker.js';

const REPORT = 'ETF이익금분배신고(분배금안내)(일괄공시)';
let hits = [], block = false;
const store = new Map();
const kv = { get: async (k) => store.has(k) ? JSON.parse(store.get(k)) : null, put: async (k, v) => { store.set(k, v); } };
globalThis.caches = { default: { match: async () => undefined, put: async () => {} } };
globalThis.fetch = async (url, init) => {
  hits.push(url);
  if (block) return new Response('no', { status: 403 });
  if (url.includes('disclosurebystocktype')) {
    const b = init.body.get('etfIsuSrtNm');
    return new Response(`<td class="txc">2026-12-11 16:29</td> <td><a title='${b} A'></a><a onclick="openDisclsViewer('111','')" title='${REPORT}'>`);
  }
  if (url.includes('method=search&')) return new Response(`<option value='222|Y' selected`);
  if (url.includes('searchContents')) return new Response(`setPath('','https://kind.krx.co.kr/external/x.htm'`);
  return new Response(['KODEX', 'SOL'].map(b => `<td>KR7123456009</td><td>${b} A&amp;B</td><td>2026-12-15</td><td>2026-12-17</td><td>1,234</td>`).join(''));
};
const get = async p => { const jobs = []; const r = await w.fetch(new Request('https://x' + p), { DOCS: kv }, { waitUntil: x => jobs.push(x) }); await Promise.all(jobs); return [r.status, await r.json()]; };

test('같은 문서는 한 번만 받고, 거절당하면 마지막 성공분을 준다', async () => {
  let [s, d] = await get('/kodex');
  assert.equal(s, 200); assert.equal(hits.length, 4);
  assert.deepEqual(d.items[0].rows, [{ ticker: '123456', name: 'KODEX A&B', record: '2026-12-15', pay: '2026-12-17', amount: 1234 }]);
  assert.equal(d.items[0].title, 'KODEX ETF 2026년 12월 중순 분배금 지급 안내');
  hits = []; [s, d] = await get('/sol');           // 다른 운용사, 같은 문서 → 목록 1번만
  assert.equal(hits.length, 1); assert.equal(d.items[0].rows[0].name, 'SOL A&B');
  block = true; [s, d] = await get('/sol');
  assert.equal(s, 200); assert.equal(d.stale, true); assert.match(d.error, /403/); assert.equal(d.items.length, 1);
  [s, d] = await get('/ace');                       // 저장분도 없으면 실패를 숨기지 않는다
  assert.equal(s, 502);
});
