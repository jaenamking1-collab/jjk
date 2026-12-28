// 보유 종목 위험 알림 판정 점검. 실행: node tools/test_risk_alert.js
const fs = require('fs'), assert = require('assert'), path = require('path');
const src = fs.readFileSync(path.join(__dirname, '..', 'Code.gs'), 'utf8');
const i = src.indexOf('const RISK_AUM ='), j = src.indexOf('\nfunction guessProvider', i);
assert.ok(i >= 0 && j > i, '위험 알림 코드를 못 찾음');
const step = new Function(src.slice(i, j) + '\nreturn _riskAumStep;')();

const held = { A: '가', B: '나', R: '리츠' }, st = {};
const run = (a, b) => step(st, held, [{ itemcode: 'A', marketSum: a }].concat(b == null ? [] : [{ itemcode: 'B', marketSum: b }]));
assert.deepStrictEqual(run(8146, 937), []);                       // 정상. 목록에 없는 리츠는 조용
assert.deepStrictEqual(run(199, 937), ['가(A): 순자산 199억']);
assert.deepStrictEqual(run(190, 937), []);                        // 같은 단계는 한 번만
assert.deepStrictEqual(run(210, 937), []);                        // 경계에서 오르내려도
assert.deepStrictEqual(run(195, 937), []);                        // 다시 안 울린다
assert.strictEqual(run(49, 937).length, 1);                       // 50억 밑은 한 번 더
assert.deepStrictEqual(run(60, 937), []);
assert.deepStrictEqual(run(260, 937), []);                        // 회복
assert.strictEqual(run(150, 937).length, 1);                      // 다시 떨어지면 알림
assert.deepStrictEqual(run(0, 937), []);    // 값이 0·빈칸이면 판정 안 함
assert.deepStrictEqual(run('', 937), []);
assert.deepStrictEqual(run(150, null), ['나(B): 상장 ETF 목록에서 사라짐']);
assert.deepStrictEqual(run(150, null), []);
assert.deepStrictEqual(run(150, 937), []);

// 전체 흐름: 발송이 실패하면 상태를 남기지 않아 다음 날 다시 보낸다. 목록이 줄어든 날은 '사라짐'으로 읽지 않는다
const all = Array.from({ length: 1000 }, (_, k) => ({ itemcode: 'T' + k, marketSum: 500 }));
let extra = [];
const logs = [], sent = [], db = {}, mk = (list, ok, qty) => new Function('PropertiesService', 'getHoldings', 'UrlFetchApp', 'sendKakaoMemo', '_getOrCreateSheet', '_addAlert', 'console',
  src.slice(i, j) + '\nreturn checkRiskAlerts;')(
  { getScriptProperties: () => ({ getProperty: k => db[k], setProperties: o => Object.assign(db, o) }) },
  () => [{ ticker: 'A', name: '가', currency: 'KRW', quantity: qty }].concat(extra).concat([{ ticker: '357120', name: '리츠', currency: 'KRW', quantity: 3 }, { ticker: 'SPYI', name: 'x', currency: 'USD', quantity: 1 }]),
  { fetch: () => ({ getResponseCode: () => 200, getContentText: () => JSON.stringify({ result: { etfItemList: list } }) }) },
  m => { sent.push(m); return ok; }, () => null, () => {}, { log: m => logs.push(m) })();
const A = m => all.concat({ itemcode: 'A', marketSum: m });
mk(A(120), false, 5); assert.strictEqual(sent.length, 1); assert.ok(!db.RISK_LAST_OK);
mk(A(120), true, 5); assert.strictEqual(sent.length, 2); assert.ok(db.RISK_LAST_OK);
mk(A(120), true, 5); assert.strictEqual(sent.length, 2);
delete db.RISK_LAST_OK; mk(all.slice(0, 300), true, 5); assert.strictEqual(sent.length, 2); assert.ok(!db.RISK_LAST_OK);
mk(all, true, 0); assert.strictEqual(sent.length, 2);              // 다 판 종목은 보지 않는다
mk(all, true, 5); assert.ok(/사라짐/.test(sent[2]));

// ETF 아닌 새 종목: 처음 있던 것은 조용, 새로 산 것만 한 번, 발송 실패면 다시
assert.strictEqual(db.RISK_STOCKS, '["357120"]'); sent.length = 0;
extra = [{ ticker: '005930', name: '새주식', currency: 'KRW', quantity: 1 }, { ticker: 'T5', name: 'ETF', currency: 'KRW', quantity: 1 }];
mk(A(500), false, 5); assert.strictEqual(sent.length, 1); assert.ok(/새주식\(005930\)/.test(sent[0])); assert.ok(!/리츠\(|ETF\(/.test(sent[0]));
mk(A(500), true, 5); assert.strictEqual(sent.length, 2);
mk(A(500), true, 5); assert.strictEqual(sent.length, 2);
console.log('위험 알림 판정 정상');
