// 분배 날짜 오독 점검. 실행: node tools/test_date_odd.js
const fs = require('fs'), assert = require('assert'), path = require('path');
const src = fs.readFileSync(path.join(__dirname, '..', 'Code.gs'), 'utf8');
const cut = (a, b) => { const i = src.indexOf(a), j = src.indexOf(b, i); assert.ok(i >= 0 && j > i, a + ' 를 못 찾음'); return src.slice(i, j); };
const lib = cut('const KR_HOLIDAYS', '// IRP 기준가 감시용') + cut('const PAY_T1_FROM', '// 6개 운용사 파싱 후');
const { _dateOdd, _dateOddStep } = new Function(lib + '\nreturn { _dateOdd, _dateOddStep };')();

const T = new Date(2026, 11, 28, 16);
const it = (cycle, rec, pay, x) => Object.assign({ ticker: 'A', cycle, sched: { '공시일': '12월 28일', '기준일': rec, '지급일': pay } }, x);
const kind = (record, pay, t) => ({ record, pay, items: [{ ticker: t || 'A' }] });
const odd = (s, i, k, d) => _dateOdd(s, [].concat(i), k || [], d || T).map(o => o.text);

// 정상 8곳(공시 없이 계산) — 해 넘김 포함
const PAY = { kodex: '1월 4일', tiger: '1/4', ace: '1월 4일', sol: '1/4', plus: '1월 5일', rise: '1/5', hanaro: '1/5', kiwoom: '1월 5일' };
Object.keys(PAY).forEach(s => {
  assert.deepStrictEqual(odd(s, it('월말', '12월 30일', PAY[s])), [], s);
  assert.deepStrictEqual(odd(s, it('월중', '12/15', s === 'sol' ? '12/16' : '12/17')), [], s);
  // 하루 틀린 기준일·지급일은 8곳 모두 잡는다
  assert.strictEqual(odd(s, it('월말', '12월 29일', PAY[s])).length, 1, s);
  assert.strictEqual(odd(s, it('월말', '12월 30일', PAY[s] === '1월 4일' || PAY[s] === '1/4' ? '1/5' : '1/4')).length, 1, s);
  assert.strictEqual(odd(s, it('월중', '12/14', s === 'sol' ? '12/16' : '12/17')).length, 1, s);
});
assert.deepStrictEqual(odd('rise', it('월중', '1/15', '1/18'), [], new Date(2027, 0, 13)), []);   // RISE 는 이 기준일부터 하루
// 2026-12-28 ACE 실제 오독: 71종목이 한 줄로
assert.deepStrictEqual(odd('ace', Array.from({ length: 71 }, () => it('월말', '1월 4일', '1월 4일'))), ['ACE 월말 71종목 날짜 의심 — 기준일 읽음 1/4, 계산 12/30']);
// 해가 바뀐 뒤 12월 회차를 봐도 같다
assert.deepStrictEqual(odd('ace', it('월말', '12/30', '1/4'), [], new Date(2027, 0, 3)), []);

// 공시가 계산보다 우선 — 양쪽 방향
assert.deepStrictEqual(odd('kiwoom', it('월중', '12/9', '12/14'), [kind('2026-12-09', '2026-12-14')]), []);
assert.deepStrictEqual(odd('ace', it('월말', '12/30', '1/4'), [kind('2026-12-30', '2027-01-05')]), ['ACE 월말 1종목 날짜 의심 — 지급일 읽음 1/4, 거래소 공시 1/5']);
assert.strictEqual(odd('ace', it('월말', '1/4', '1/4'), [kind('2026-12-30', '2027-01-04')]).length, 1);
assert.deepStrictEqual(odd('ace', it('월말', '12/30', '1/4'), [kind('2026-11-30', '2026-12-02'), kind('2026-12-30', '2027-01-05', 'B')]), []);   // 지난 회차·다른 종목 공시는 안 본다

// 보지 않는 것: 12/9 _side, 지난 회차, 빈칸, 공시 없는 월초 회차
['ace', 'kiwoom', 'rise'].forEach(s => assert.deepStrictEqual(odd(s, it('월중', '12/9', '12/11', { _side: true })), []));
assert.deepStrictEqual(odd('ace', [it('월말', '1/4', '1/4', { hist: true }), it('월말', '', '1/4'), it('월말', '12/30', ''), it('월중', '12/9', '12/11'), { ticker: 'A', cycle: '월말' }]), []);

// 표식: 한 번만, 근거가 바뀌어도 한 번만, 옛것은 10개까지, 지금 걸린 것은 다 남긴다
const o1 = _dateOdd('ace', [it('월말', '1/4', '1/4')], [], T), s1 = _dateOddStep(null, o1);
assert.strictEqual(s1.send.length, 1);
assert.strictEqual(_dateOddStep(s1.state, _dateOdd('ace', [it('월말', '1/4', '1/4')], [kind('2026-12-30', '2027-01-04')], T)).send.length, 0);
const many = Array.from({ length: 15 }, (_, i) => ({ mark: 'm' + i }));
assert.strictEqual(_dateOddStep(_dateOddStep('', many).state, many).send.length, 0);
assert.strictEqual(JSON.parse(_dateOddStep(JSON.stringify(many.map(x => x.mark)), o1).state).length, 10);

// 실제 checkAndLogAlerts 흐름: 발송 실패면 표식을 안 남겨 다시 보내고, 성공하면 한 번으로 끝. 점검이 오류를 내도 나머지는 돈다
const body = "const CacheService = { getScriptCache: () => ({ get: () => null }) };\n" + cut('function _newNoticeFirst(', 'function checkAndLogAlerts()') + cut('function checkAndLogAlerts()', '// 화면에 줄 알림 목록 반환');
const db = {}, sent = [], logged = [];
let bad = true, fail = false, boom = false;
class D extends Date { constructor(...a) { super(...(a.length ? a : [T])); } }
const range = { getValue: () => 'contentHash', setValue() {}, getValues: () => [], setValues() {}, clearContent() {} };
const run = () => new Function('Date', 'PropertiesService', '_getOrCreateSheet', 'getDistribution', '_fingerprint', '_addAlert', '_kindRounds', '_alertStaleCycle', '_notifyKakao', 'Utilities', 'ISSUER_NOTICE_URL', 'console',
  lib + cut('function _fbStep(', '// ── 분배 날짜 오독 점검') + body + '\nreturn checkAndLogAlerts();')(
  D, { getScriptProperties: () => ({ getProperty: k => db[k] || null, setProperty: (k, v) => { db[k] = v; }, setProperties: o => Object.assign(db, o), deleteProperty: k => { delete db[k]; } }) },
  () => ({ getRange: () => range, getLastRow: () => 1 }),
  s => ({ items: [s === 'ace' && bad ? it('월말', '1/4', '1/4') : it('월말', '12/30', PAY[s])] }),
  () => ({ hasItems: true, pubDate: '12월 28일' }),
  (sh, l, k, m) => { if (logged.includes(m)) return false; logged.push(m); return true; },
  () => { if (boom) throw new Error('x'); return []; }, () => {},
  m => { if (fail) throw new Error('발송 실패'); sent.push(m.join('\n')); }, { formatDate: () => '' }, {}, { log() {} });
fail = true; assert.strictEqual(run().accepted, false); assert.ok(!db.dateOdd_ace); assert.strictEqual(logged.length, 1);
fail = false; run(); assert.strictEqual(sent.length, 1); assert.ok(/ACE 월말 1종목.*12\/30/.test(sent[0])); assert.ok(db.dateOdd_ace);
run(); assert.strictEqual(sent.length, 1);
delete db.dateOdd_ace; boom = true; assert.strictEqual(run().accepted, true); assert.strictEqual(sent.length, 1);
boom = false; bad = false; run(); assert.strictEqual(sent.length, 1);
console.log('날짜 오독 점검 통과');
