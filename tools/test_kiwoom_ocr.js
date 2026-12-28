// KIWOOM 공지 그림 글자 → 종목코드·분배율 점검. 실행: node tools/test_kiwoom_ocr.js (Code.gs 의 실제 함수를 떼어 돌린다)
const fs = require('fs'), assert = require('assert'), path = require('path');
const src = fs.readFileSync(path.join(__dirname, '..', 'Code.gs'), 'utf8').replace(/\r/g, '');
const cut = n => { const i = src.indexOf('function ' + n + '('), j = src.indexOf('\n}\n', i) + 3; assert.ok(i >= 0 && j > i, n + ' 를 못 찾음'); return src.slice(i, j); };
const { fix, rates } = new Function(cut('_kwwFixCodes') + cut('_kwwRates') + 'return { fix: _kwwFixCodes, rates: _kwwRates };')();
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
console.log('ok');
