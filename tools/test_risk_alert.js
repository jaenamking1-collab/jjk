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
let dart = null;   // 공시 응답(null = 열쇠 없음)
const logs = [], sent = [], db = {}, mk = (list, ok, qty) => new Function('PropertiesService', 'getHoldings', 'UrlFetchApp', 'sendKakaoMemo', '_getOrCreateSheet', '_addAlert', 'console', 'Utilities', '_isOffDay',
  src.slice(i, j) + '\nreturn checkRiskAlerts;')(
  { getScriptProperties: () => ({ getProperty: k => db[k], setProperties: o => Object.assign(db, o) }) },
  () => [{ ticker: 'A', name: '가', currency: 'KRW', quantity: qty }, { ticker: '357120', name: '리츠', currency: 'KRW', quantity: 3 }, { ticker: 'SPYI', name: 'x', currency: 'USD', quantity: 1 }],
  { fetch: u => /opendart/.test(u) ? dart(u) : ({ getResponseCode: () => 200, getContentText: () => JSON.stringify({ result: { etfItemList: list } }) }) },
  m => { sent.push(m); return ok; }, () => null, () => {}, { log: m => logs.push(m) },
  { formatDate: d => new Date(d.getTime() + 9 * 3600e3).toISOString().slice(0, 10).replace(/-/g, '') }, d => d.getDay() % 6 === 0)();
const A = m => all.concat({ itemcode: 'A', marketSum: m });
mk(A(120), false, 5); assert.strictEqual(sent.length, 1); assert.ok(!db.RISK_LAST_OK);
mk(A(120), true, 5); assert.strictEqual(sent.length, 2); assert.ok(db.RISK_LAST_OK);
mk(A(120), true, 5); assert.strictEqual(sent.length, 2);
delete db.RISK_LAST_OK; mk(all.slice(0, 300), true, 5); assert.strictEqual(sent.length, 2); assert.ok(!db.RISK_LAST_OK);
mk(all, true, 0); assert.strictEqual(sent.length, 2);              // 다 판 종목은 보지 않는다
mk(all, true, 5); assert.ok(/사라짐/.test(sent[2]));

// 공시 제목: 코람코라이프인프라리츠 2026-05~12, 시장 전체 2026-12-22 실제 제목(OpenDART)
const title = new Function(src.slice(i, j) + '\nreturn _riskTitle;')();
const yes = ['주요사항보고서(전환사채권발행결정)', '주요사항보고서(유상증자결정)', '주권매매거래정지              (상장폐지 사유발생)', '기타시장안내(관리종목지정우려종목)              (거래량 미달)'];
const no = ['임원ㆍ주요주주특정증권등소유상황보고서', '부동산투자회사부동산처분              ', '부동산투자회사자금차입              ', '[기재정정]부동산투자회사자금차입              ',
  '주요사항보고서(자기전환사채만기전취득결정)', '최대주주변경              ', '풍문또는보도에대한해명(미확정)              ', '부동산투자회사금전배당결정              ',
  '현금ㆍ현물배당을위한주주명부폐쇄(기준일)결정              ', '감사보고서제출              ', '사업보고서 (2026.05)', '[기재정정]주요사항보고서(유상증자결정)',
  '타인에대한채무보증결정(자회사의 주요경영사항)              ', '유상증자결정(종속회사의주요경영사항)', '사채권자집회소집              ', '주권매매거래정지해제'];
yes.forEach(t => assert.ok(title(t), t)); no.forEach(t => assert.ok(!title(t), t));

// 공시 흐름: 두 쪽짜리 응답, 보유 종목만, 같은 접수번호는 한 번, 발송 실패·오류면 다시, 열쇠는 로그에 안 남는다
const KEY = 'a'.repeat(40), row = (code, nm, no) => ({ corp_name: '회사' + code, stock_code: code, report_nm: nm, rcept_no: no, rcept_dt: '20261222' });
const resp = o => ({ getResponseCode: () => 200, getContentText: () => JSON.stringify(o) });
const pages = { Y1: [row('005930', yes[0], '1'), row('357120', no[2], '2')], Y2: [row('357120', yes[0], '3')] };
const good = u => { const c = /corp_cls=(\w)/.exec(u)[1], p = /page_no=(\d+)/.exec(u)[1]; return c === 'K' ? resp({ status: '013' }) : resp({ status: '000', total_page: 2, list: pages[c + p] }); };
db.DART_KEY = KEY; sent.length = 0; dart = good;
mk(A(500), false, 5); assert.strictEqual(sent.length, 1); assert.ok(!db.DART_LAST_OK);
mk(A(500), true, 5); assert.strictEqual(sent.length, 2); assert.ok(db.DART_LAST_OK);
assert.strictEqual(sent[1], '📢 보유 종목 공시\n회사357120: 주요사항보고서(전환사채권발행결정) (12/22)\nhttps://dart.fss.or.kr/dsaf001/main.do?rcpNo=3');
mk(A(500), true, 5); assert.strictEqual(sent.length, 2);
const okAt = db.RISK_LAST_OK = 'x'; delete db.DART_LAST_OK;
dart = u => { throw new Error('Address unavailable: ' + u); };
mk(A(500), true, 5); assert.ok(!db.DART_LAST_OK); assert.notStrictEqual(db.RISK_LAST_OK, okAt);   // 공시가 죽어도 순자산은 본다
dart = () => resp({ status: '010', message: '등록되지 않은 인증키입니다.' });
mk(A(500), true, 5); assert.ok(logs.some(l => /010/.test(l))); assert.ok(!logs.some(l => String(l).includes(KEY)));
console.log('위험 알림 판정 정상');
