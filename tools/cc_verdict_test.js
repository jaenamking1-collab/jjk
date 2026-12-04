// 커버드콜 판정(_ccVerdict, Code.gs) 시험. 실행: node tools/cc_verdict_test.js
// 입력은 일봉 [{t,c,d}] 이지만 시험에서는 한 봉 = 한 주로 넣는다(주 단위 묶음이 그대로 주간 수익률이 된다).
const fs = require('fs'), assert = require('assert');
const src = fs.readFileSync(__dirname + '/../Code.gs', 'utf8');
const start = src.indexOf('function _ccVerdict(');
const end = src.slice(start).search(/\r?\n\}\r?\n/);   // 함수 끝(맨 앞 칸의 })
const _ccVerdict = new Function(src.slice(start, start + end) + '\n}\nreturn _ccVerdict;')();

const WK = 7 * 86400, T0 = 1735516800;                 // 2024-12-30(월) 00:00 UTC
// 주간 총수익 배열 → 봉(끝에 진행 중인 주 하나를 덧붙인다 — 판정에서 빠지는지도 본다)
const bars = rets => { let c = 100; const out = [{ t: T0, c: c, d: 0 }]; rets.forEach((r, i) => { c *= 1 + r; out.push({ t: T0 + (i + 1) * WK, c: c, d: 0 }); }); out.push({ t: T0 + (rets.length + 1) * WK, c: c * 2, d: 0 }); return out; };
const bench = Array.from({ length: 60 }, (_, i) => (i % 2 ? -0.02 : 0.03));
const V = (f, b) => _ccVerdict(bars(f), bars(b));

// 지수와 똑같음 → 유지
assert.strictEqual(V(bench, bench).verdict, '유지');
// 오를 땐 1/3만, 내릴 땐 다 맞음 → 2년·1년 모두 새 돈 멈춤 → 교체 후보
assert.strictEqual(V(bench.map(b => b > 0 ? b / 3 : b), bench).verdict, '교체 후보');
// 오를 때·내릴 때 85%씩 → 연 차이 −2~−5%p(−4.3), 방어 있음 → 지켜보기
const mid = V(bench.map(b => b > 0 ? b * 0.85 : b * 0.85), bench);
assert.ok(mid.gap < -0.02 && mid.gap >= -0.05, '지켜보기 구간이어야 함: ' + mid.gap);
assert.strictEqual(mid.verdict, '지켜보기');
// 방어가 있어도 연 5%p 넘게 뒤처지면 새 돈 멈춤 쪽(2년·1년 모두면 교체 후보) — GPT 4차 검증: 연 차이를 독립 기준으로
assert.strictEqual(V(bench.map(b => b > 0 ? b * 0.8 : b * 0.85), bench).verdict, '교체 후보');
// 반년 미만 → null
assert.strictEqual(V(bench.slice(0, 20), bench.slice(0, 20)), null);
// 분배금(d)은 분배락일 종가로 재투자된다: 가격은 매주 1% 덜 오르지만 같은 날 그만큼 분배 → 지수와 같음
const g = bars(bench.map(b => (1 + b) / 1.01 - 1)); g.forEach((x, i) => { if (i > 0 && i < g.length - 1) x.d = x.c * 0.01; });
const same = _ccVerdict(g, bars(bench));
assert.ok(Math.abs(same.gap) < 1e-9, '분배 재투자 후 차이 0 이어야 함: ' + same.gap);
// 최대낙폭: 기준 −10%·−1% → −10.9%
const dd = V([0.1, ...Array(30).fill(0), -0.12, 0.02, ...Array(5).fill(0)], [0.1, ...Array(30).fill(0), -0.10, -0.01, ...Array(5).fill(0)]);
assert.ok(Math.abs(dd.mddB + 0.109) < 1e-9 && Math.abs(dd.mddF + 0.12) < 1e-9, '낙폭 ' + dd.mddF + ' / ' + dd.mddB);
console.log('cc_verdict_test 통과 7/7');
