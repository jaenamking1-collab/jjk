// 커버드콜 판정(_ccVerdict, Code.gs) 시험. 실행: node tools/cc_verdict_test.js
const fs = require('fs'), assert = require('assert');
const src = fs.readFileSync(__dirname + '/../Code.gs', 'utf8');
const start = src.indexOf('function _ccVerdict(');
const end = src.slice(start).search(/\r?\n\}\r?\n/);   // 함수 끝(맨 앞 칸의 })
const _ccVerdict = new Function(src.slice(start, start + end) + '\n}\nreturn _ccVerdict;')();

// 주간 총수익 배열 → 주봉 [{t,c,d}] (끝에 진행 중인 주 하나를 덧붙인다 — 판정에서 빠지는지도 본다)
const bars = rets => { let c = 100; const out = [{ t: 0, c: c, d: 0 }]; rets.forEach((r, i) => { c *= 1 + r; out.push({ t: i + 1, c: c, d: 0 }); }); out.push({ t: rets.length + 1, c: c * 2, d: 0 }); return out; };
const bench = Array.from({ length: 60 }, (_, i) => (i % 2 ? -0.02 : 0.03));

// 지수와 똑같음 → 유지
assert.strictEqual(_ccVerdict(bars(bench), bars(bench)).verdict, '유지');
// 오를 땐 1/3만, 내릴 땐 다 맞음 → 2년·1년 모두 새 돈 멈춤 → 교체 후보
assert.strictEqual(_ccVerdict(bars(bench.map(b => b > 0 ? b / 3 : b)), bars(bench)).verdict, '교체 후보');
// 오를 땐 70%, 내릴 땐 60%만 → 방어가 포기보다 큼 → 유지
assert.strictEqual(_ccVerdict(bars(bench.map(b => b > 0 ? b * 0.7 : b * 0.6)), bars(bench)).verdict, '유지');
// 오를 땐 50%, 내릴 땐 85% → 지켜보기
assert.strictEqual(_ccVerdict(bars(bench.map(b => b > 0 ? b * 0.5 : b * 0.85)), bars(bench)).verdict, '지켜보기');
// 반년 미만 → null
assert.strictEqual(_ccVerdict(bars(bench.slice(0, 20)), bars(bench.slice(0, 20))), null);
// 분배금(d)은 총수익에 들어간다: 가격은 매주 1% 덜 오르지만 같은 주에 그만큼 분배 → 지수와 같음
const f = bars(bench); for (let i = 1; i < f.length - 1; i++) { f[i].d = f[i - 1].c * 0.01; }
const g = bars(bench.map(b => b - 0.01)); g.forEach((x, i) => { if (i > 0 && i < g.length - 1) x.d = g[i - 1].c * 0.01; });
assert.strictEqual(_ccVerdict(g, bars(bench)).verdict, '유지');
console.log('cc_verdict_test 통과 6/6');
