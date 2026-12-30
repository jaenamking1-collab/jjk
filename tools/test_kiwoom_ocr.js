// KIWOOM 공지 그림 글자 → 종목코드·분배율 점검. 실행: node tools/test_kiwoom_ocr.js (Code.gs 의 실제 함수를 떼어 돌린다)
const fs = require('fs'), assert = require('assert'), path = require('path');
const src = fs.readFileSync(path.join(__dirname, '..', 'Code.gs'), 'utf8').replace(/\r/g, '');
const cut = n => { const i = src.indexOf('function ' + n + '('), j = src.indexOf('\n}\n', i) + 3; assert.ok(i >= 0 && j > i, n + ' 를 못 찾음'); return src.slice(i, j); };
const { fix, rates, amts } = new Function(cut('_kwwFixCodes') + cut('_kwwRates') + cut('_kwwAmts') + 'return { fix: _kwwFixCodes, rates: _kwwRates, amts: _kwwAmts };')();
// 2026-12-28 실제: 목록에 없는 새 종목 둘의 다섯째 글자를 숫자로 읽었다.
const kind = [{ ticker: '0207Z0', name: 'KIWOOM 미국우주데이터센터인프라', amount: 7 }, { ticker: '0247S0', name: 'KIWOOM 글로벌MLCC&AI기판TOP4+', amount: 5 },
  { ticker: '460270', name: 'KIWOOM 미국달러SOFR금리액티브(합성)', amount: 5 }, { ticker: '459790', name: 'KIWOOM 미국성장기업30액티브', amount: 60 }];
const names = { '460270': 'KIWOOM 미국달러SOFR금리액티브(합성)' };
assert.deepStrictEqual(fix(['020720', '024750', '460270'], [7, 5, 5], names, kind), ['0207Z0', '0247S0', '460270']);
assert.strictEqual(names['0207Z0'], 'KIWOOM 미국우주데이터센터인프라');
// 금액이 다르거나 공시가 아직 없으면 건드리지 않는다.
assert.deepStrictEqual(fix(['020720'], [8], {}, kind), ['020720']);
assert.deepStrictEqual(fix(['020720'], [7], {}, []), ['020720']);
// 후보가 둘이면 고르지 않는다.
assert.deepStrictEqual(fix(['020720'], [7], {}, [kind[0], { ticker: '0207S0', name: 'x', amount: 7 }]), ['020720']);
assert.deepStrictEqual(rates('181원 1.28% 58원 1. 18% 1,273원 1.06%'), [1.28, 1.18, 1.06]);
// 2026-12-29 실제: 고쳐 올린 그림에서 첫 줄 '원' 이 빠졌다(1,711원 → 1,711).
assert.deepStrictEqual(amts('476450 |KIWOOM 머니마켓액티브 1,711 3.20% 130730 |KIWOOM 단기자금 2,725원 2.62% 122260 KIWOOM 통안채 1년 2,654원 2.52% '
  + '0279A0 KIWOOM 미국반도체TOP10커버드콜 221원 2.00% 230480 KIWOOM 미국달러선물인버스2X 58원 1. 18% 0216K0 KIWOOM 미국우주테크TOP2채권혼합 50 10 0.12%'),
  [1711, 2725, 2654, 221, 58, 10]);
// 금액이 통째로 빠지면 종목명 숫자를 금액으로 삼지 않는다(개수가 어긋나 거래소 공시로 넘어간다).
assert.deepStrictEqual(amts('0190M0 KIWOOM 미국TOP10 0.09% 5원 0.08%'), [5]);
// 2026-12-30 실제: 키움 자료가 1,273원을 127원으로 적고(분배율은 1.07%) 1원짜리 종목을 빠뜨렸다 → 거래소 공시로 바로잡는다.
const vs = (items, rounds, navs) => new Function('_kindRounds', '_rateFixer', 'getNavMap', '_mdOfSched', 'console', cut('_kwwVsKind') + 'return _kwwVsKind;')(
  () => rounds, () => ({ rate: x => navs[x.ticker] ? Math.round(x.amount / navs[x.ticker] * 10000) / 100 : null, save: () => {} }), () => ({ navs }),
  new Function(cut('_mdOfSched') + 'return _mdOfSched;')(), { log: () => {} })(items);
const row = (ticker, amount, rate, base, more) => Object.assign({ name: ticker, ticker, amount, rate, cycle: '월말', sched: { '기준일': base, '지급일': '1월 5일' } }, more);
const kr = (record, items) => ({ cycle: '월말', record, pay: '2027-01-05', items: items.map(([ticker, amount]) => ({ ticker, name: 'K' + ticker, amount })) });
const nv = { '430500': 119000, '253230': 106, '476450': 51700 };
const dec = [kr('2026-12-30', [['476450', 1711], ['430500', 1273], ['253230', 1]])];
let v = vs([row('476450', 1711, 3.31, '12월 30일', { prevAmount: 5 }), row('430500', 127, 1.07, '12월 30일'), row('430500', 7, 0.1, '11월 30일', { hist: true })], dec, nv);
assert.deepStrictEqual(v.map(x => [x.ticker, x.amount, x.rate]), [['476450', 1711, 3.31], ['430500', 1273, 1.07], ['253230', 1, 0.94], ['430500', 7, 0.1]]);
assert.ok(!('prevAmount' in v[2]) && !v[2].hist && v[2].sched['지급일'] === '1월 5일');
// 키움 금액이 분배율과 맞으면(공시 쪽이 틀리거나 옛것) 그대로, NAV 를 모르면 그대로, 아직 일부만 올라온 회차엔 끼워 넣지 않는다.
assert.strictEqual(vs([row('430500', 1273, 1.07, '12월 30일')], [kr('2026-12-30', [['430500', 127]])], nv)[0].amount, 1273);
assert.strictEqual(vs([row('430500', 127, 1.07, '12월 30일')], [kr('2026-12-30', [['430500', 1273]])], {})[0].amount, 127);
assert.strictEqual(vs([row('430500', 1273, 1.07, '12월 30일')], dec, nv).length, 1);
console.log('ok');
