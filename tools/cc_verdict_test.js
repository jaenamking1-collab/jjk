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

// ── 재투자 월 분배금 판정(_incomeVerdict) ──
const s2 = src.indexOf('function _incomeVerdict(');
const _incomeVerdict = new Function(src.slice(s2, s2 + src.slice(s2).search(/\r?\n\}\r?\n/)) + '\n}\nreturn _incomeVerdict;')();
const DAY = 86400, M0 = Date.UTC(2024, 0, 15) / 1000;
// 30일마다 한 번 분배, 가격 경로 price(i)·주당 분배금 dps(i)
const mk = (n, price, dps) => Array.from({ length: n }, (_, i) => ({ t: M0 + i * 30.44 * DAY, c: price(i), d: i ? dps(i) : 0 }));
// 가격 그대로·분배율 1%/월 → 재투자로 보유 주가 늘어 월 분배금 증가 → 키우는 중
assert.strictEqual(_incomeVerdict(mk(30, () => 100, () => 1)).verdict, '키우는 중');
// 가격이 매달 3% 빠지고 분배도 같이 줄면(분배율 1%) → 재투자해도 월 분배금 감소 → 제살깎기
assert.strictEqual(_incomeVerdict(mk(30, i => 100 * Math.pow(0.97, i), i => Math.pow(0.97, i))).verdict, '제살깎기');
// 분배 이력이 짧으면 보류
assert.strictEqual(_incomeVerdict(mk(8, () => 100, () => 1)).verdict, '판정 보류');
// 야후가 한 달을 빠뜨려도 판정이 흔들리지 않는다(빠진 달은 평균으로 메움)
const gap = mk(30, () => 100, () => 1); gap[10].d = 0;
assert.ok(Math.abs(_incomeVerdict(gap).gi - _incomeVerdict(mk(30, () => 100, () => 1)).gi) < 0.02);
// 기준일을 말일→15일로 바꿔 한 달에 두 회차가 들어가도(2026-12-13 490600) 앞 창이 부풀지 않는다
// (가격 고정·분배 동일 → 재투자로 조금씩 늘어야 정상. 두 회차 달이 앞 창에 있으면 옛 방식은 ×0.9 대로 떨어졌다)
const flat = mk(8, () => 100, () => 0.2).map(b => Object.assign(b, { t: b.t + 14 * DAY }));   // 말일 분배락(다음 달 몫)
const shifted = flat.concat(Array.from({ length: 22 }, (_, i) => ({ t: flat[7].t + (15 + 30.44 * i) * DAY, c: 100, d: 0.2 })));   // 그다음 15일 분배락
assert.ok(_incomeVerdict(shifted).gi >= 1, '두 회차 달 때문에 제살깎기로 나오면 안 됨: ' + _incomeVerdict(shifted).gi);
// 매주 분배(한 달 4~5회)도 주기(7일)로 나눠 월 몫으로 센다
const weekly = Array.from({ length: 130 }, (_, i) => ({ t: M0 + i * 7 * DAY, c: 100, d: i ? 0.25 : 0 }));
assert.strictEqual(_incomeVerdict(weekly).verdict, '키우는 중');
// 월 1회 → 매주로 바꾸며 주당 금액이 크게 준 경우(TSLY)는 회차 수가 늘어도 제살깎기여야 한다
const toWeekly = mk(14, () => 100, () => 1).concat(Array.from({ length: 60 }, (_, i) => ({ t: M0 + (14 * 30.44 + 7 * (i + 1)) * DAY, c: 100, d: 0.15 })));
assert.strictEqual(_incomeVerdict(toWeekly).verdict, '제살깎기');
console.log('income_verdict_test 통과 7/7');
