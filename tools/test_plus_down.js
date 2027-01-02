// 한화 사이트가 응답하지 않을 때 기다리는 횟수(2027-01-02, 5번 260초). 실행: node tools/test_plus_down.js [Code.gs 경로]
const fs = require('fs'), assert = require('assert'), path = require('path');
const src = fs.readFileSync(process.argv[2] || path.join(__dirname, '..', 'Code.gs'), 'utf8').replace(/\r/g, '');
const fn = n => { const i = src.indexOf('function ' + n + '('), j = src.indexOf('\n}\n', i); assert.ok(i >= 0 && j > i, n + ' 를 못 찾음'); return src.slice(i, j + 3); };
const make = site => {
  let now = 0; const hits = [], store = {};
  const res = (code, t) => ({ getResponseCode: () => code, getContentText: () => t });
  const get = new Function('CacheService', 'UrlFetchApp', 'Utilities', 'Date', 'console', fn('_plusMirrorGet') + fn('_plusGet') + 'return _plusGet;')(
    { getScriptCache: () => ({ get: k => store[k] || null, put: (k, v, ttl) => { store[k] = v; store.ttl = ttl; } }) },
    { fetch: u => { if (/github/.test(u)) return res(200, '사본:' + u.split('/').pop()); hits.push(u); const r = site(hits.length); now += r.ms; if (r.err) throw new Error(r.err); return res(r.code, r.t || ''); } },
    { sleep: ms => { now += ms; } }, { now: () => now }, { log() {} });
  return { get, hits, store, ms: () => now };
};
const L = 'https://www.plusetf.co.kr/customer/notice/list', D = 'https://www.plusetf.co.kr/customer/notice/detail?n=';
// ① 응답이 없으면 한 번만 기다리고, 뒤이은 상세·공지 목록은 사이트를 안 친다
let t = make(() => ({ ms: 50000, err: 'Timeout' }));
assert.deepStrictEqual(t.get(L), { html: '사본:list.html', relay: true });
assert.strictEqual(t.get(D + '30833').html, '사본:detail_30833.html'); t.get(D + '30832'); t.get(L);
assert.strictEqual(t.hits.length, 1); assert.ok(t.ms() < 60000); assert.strictEqual(t.store.ttl, 10800);
// ② 바로 난 오류는 한 번 더 해 보고 되면 사이트 것을 쓴다
t = make(n => n === 1 ? { ms: 100, err: 'DNS' } : { ms: 200, code: 200, t: '원본' });
assert.deepStrictEqual(t.get(L), { html: '원본', relay: false }); assert.ok(!t.store.plusSiteDown);
// ③ 차단 페이지(403)를 원본으로 쓰지 않는다
t = make(() => ({ ms: 100, code: 403, t: '차단' })); assert.strictEqual(t.get(L).relay, true); assert.strictEqual(t.hits.length, 2);
// ④ 표시가 풀리면 다시 사이트부터
t = make(n => n === 1 ? { ms: 50000, err: 'Timeout' } : { ms: 200, code: 200, t: '원본' });
t.get(L); delete t.store.plusSiteDown; assert.strictEqual(t.get(L).html, '원본');
// ⑤ PLUS 를 읽는 곳은 모두 _plusGet 을 거친다
assert.strictEqual((src.match(/_plusMirrorGet\(/g) || []).length, 2, '_plusGet 밖에서 사본을 읽는 곳이 있다');
assert.ok(!/UrlFetchApp\.fetch\('https:\/\/(www\.)?plusetf/.test(src));
console.log('OK — PLUS 사이트 막힘 5가지 통과');
