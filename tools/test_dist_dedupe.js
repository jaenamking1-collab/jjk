// 겹친 회차 줄 정리와 탭 이름 겹침(2027-01-02). 실행: node tools/test_dist_dedupe.js [Code.gs 경로]
const fs = require('fs'), assert = require('assert'), path = require('path');
const src = fs.readFileSync(process.argv[2] || path.join(__dirname, '..', 'Code.gs'), 'utf8').replace(/\r/g, '');
const i = src.indexOf('function _dropDupDistRows('), code = src.slice(i, src.indexOf('\n}\n', i) + 3);
const it = (t, a) => ({ ticker: t, amount: a, sched: { '기준일': '12월 30일' } });
const row = (s, k, at, ...items) => [s, JSON.stringify({ items }), at, k], K = '2026-12-말';
const run = (rows, arg) => {
  rows = [['source'], ...rows]; let held = 0;
  const sh = { getDataRange: () => ({ getValues: () => rows.map(r => r.slice()) }), deleteRow: n => rows.splice(n - 1, 1) };
  const r = new Function('LockService', 'SpreadsheetApp', '_distCacheSheet', 'console', code + 'return _dropDupDistRows;')(
    { getScriptLock: () => ({ tryLock: () => ++held, releaseLock: () => held-- }) }, { flush() {} }, () => sh, { log() {} })(arg);
  assert.strictEqual(held, 0); return { r, rows: rows.slice(1) };
};
const a = it('A', 1), b = it('B', 2), old = new Date('2026-12-25T00:38:00+09:00');
const base = [row('rise', K, old, a), row('plus', K, '2026-12-31 19:57', a, b), row('plus', K, old, a, b), row('plus', K, old, a, b), row('plus', '2027-01-중', old, a)];
// ① 가장 나중 줄만 남고 다른 운용사·회차는 그대로
let t = run(base, 'plus:' + K); assert.strictEqual(t.r.removed, 2); assert.deepStrictEqual(t.rows, [base[0], base[1], base[4]]);
// ② 줄 순서가 거꾸로여도 나중에 저장된 줄을 남긴다
t = run([base[2], base[1]], 'plus:' + K); assert.deepStrictEqual(t.rows, [base[1]]);
// ③ 지울 줄에만 있는 내용(금액이 다름)이 있으면 안 지운다
const odd = [base[1], row('plus', K, old, a, it('B', 3))];
t = run(odd, 'plus:' + K); assert.strictEqual(t.r.success, false); assert.deepStrictEqual(t.rows, odd);
// ④ 겹친 줄이 없으면 그대로
assert.strictEqual(run([base[1]], 'plus:' + K).r.removed, 0);
// ⑤ 운용사 저장분 탭을 다른 용도로 여는 곳이 없다
assert.ok(!/_getOrCreateSheet\('분배캐시'/.test(src), "'분배캐시' 탭을 다른 용도로 연다");
console.log('OK — 겹친 줄 정리 5가지 통과');
