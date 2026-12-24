// 해가 바뀌는 날 자체 점검. 실행: node tools/test_newyear.js [Code.gs 경로]
// Code.gs 의 실제 코드를 떼어 2027년 1월 시각으로 돌려 본다(2026-12-24 점검에서 찾은 두 가지).
const fs = require('fs'), assert = require('assert'), path = require('path');
const src = fs.readFileSync(process.argv[2] || path.join(__dirname, '..', 'Code.gs'), 'utf8').replace(/\r/g, '');
const cut = (a, b) => { const i = src.indexOf(a), j = src.indexOf(b, i); assert.ok(i >= 0 && j > i, a + ' 를 못 찾음'); return src.slice(i, j); };
const at = iso => class extends Date { constructor(...a) { a.length ? super(...a) : super(iso); } };

// ① 시트에 '2027년' 칸이 없으면 2026년 금액을 2027년 것으로 주지 않는다
const G = 6, blank = () => Array(20).fill('');
const head = blank(); head[G] = '2026년';
const row = blank(); row[0] = '은경 키움'; row[1] = '005930'; row[G] = 1000;
const book = rows => ({ openById: () => ({ getSheetByName: n => n === '분배금' ? { getDataRange: () => ({ getValues: () => rows }) } : null }) });
const read = (iso, year, rows) => new Function('SpreadsheetApp', 'Date', cut('function getDivSheetData', '\n}\n') + '\n}\nreturn getDivSheetData(' + JSON.stringify(year) + ');')(book(rows), at(iso));
const rows = [head, blank(), blank(), row];
assert.strictEqual(read('2026-12-24T03:00:00Z', '2026', rows).items[0].m1, 1000);
const ny = read('2027-01-02T03:00:00Z', '2027', rows);
assert.deepStrictEqual(ny.items, [], '2027년 칸이 없는데 2026년 금액이 나왔다');
assert.match(ny.error, /2027년/);
assert.strictEqual(read('2027-01-02T03:00:00Z', '2026', rows).items[0].m1, 1000);   // 지난해 칸은 그대로 읽힌다

// ② 배당률 계산의 회차에 해가 맞게 붙는다: 1월에 보는 12월 회차 = 지난해
const it = (t, base) => ({ ticker: t, amount: 100, sched: { '기준일': base, '분배락일': base } });
const months = { 1: [it('A', '1월 15일')], 12: [it('A', '12월 30일')] };
const roundsAt = (y, m) => new Function('getDistributionMonth', '_dsTick', 'Utilities', 'now', 'tz',
  cut('function _mdOfSched', '\n}\n') + '\n}\n' + cut("  const cy = +Utilities.formatDate(now, tz, 'yyyy'), nowM", '  const p2 = n') + '\nreturn Object.keys(rounds).sort();')(
  k => ({ sources: { x: { items: months[k] || [] } } }), t => t, { formatDate: (d, z, f) => f === 'yyyy' ? String(y) : String(m) }, null, '');
assert.deepStrictEqual(roundsAt(2027, 1), ['A|2026|12', 'A|2027|1']);
assert.deepStrictEqual(roundsAt(2026, 12), ['A|2026|1', 'A|2026|12']);
console.log('OK — 해 넘김 6가지 통과');
