// 네이버 수정주가 → 원래 종가 되돌리기(_unadjustBars, Code.gs) 시험. 실행: node tools/unadjust_test.js
// 왜: 네이버 차트는 분배금만큼 과거를 낮춘 수정주가라, 그대로 쓰고 분배를 더하면 두 번 들어간다(2026-12-12 475720).
const fs = require('fs'), assert = require('assert');
const src = fs.readFileSync(__dirname + '/../Code.gs', 'utf8');
const s = src.indexOf('function _unadjustBars(');
const e = src.slice(s).search(/\r?\n\}\r?\n/);
const _unadjustBars = new Function(src.slice(s, s + e) + '\n}\nreturn _unadjustBars;')();

// 원래 종가 100,102,99(분배락, 분배 3),101,98(분배락, 분배 2),97 → 네이버식 수정주가를 만든 뒤 되돌린다.
const days = ['20260105', '20260106', '20260107', '20260108', '20260109', '20260112'];
const raw = [100, 102, 99, 101, 98, 97];
const div = { 2: 3, 4: 2 };                                  // 봉 번호 → 그날 분배락 분배금
const adj = raw.slice();
Object.keys(div).map(Number).forEach(j => { const f = 1 - div[j] / raw[j - 1]; for (let i = 0; i < j; i++) adj[i] *= f; });
const xml = days.map((d, i) => `<item data="${d}|0|0|0|${adj[i].toFixed(4)}|1" />`).join('\n');
// 기준일 = 분배락 다음 거래일
const bars = _unadjustBars(xml, [['2026-01-08', 3], ['2026-01-12', 2]]);
bars.forEach((b, i) => assert.ok(Math.abs(b.c - raw[i]) < 1e-3, i + '번 봉 ' + b.c + ' ≠ ' + raw[i]));
assert.strictEqual(bars[2].d, 3); assert.strictEqual(bars[4].d, 2);
// 기준일이 마지막 봉 뒤 멀리(아직 락 전) → 붙이지 않는다
const b2 = _unadjustBars(xml, [['2026-01-20', 5]]);
assert.ok(b2.every(b => b.d === 0));
console.log('unadjust_test 통과 3/3');
