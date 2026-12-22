// 공지 속 '분배 일정 변경·특별분배' 안내를 빠짐없이 띄우는지 점검. 실행: node tools/test_note_change.js
// Code.gs 의 실제 거르기(_chgSents·_chgUntil·NOTICE_KEEP_RE)와 두 화면의 제목 거르기·예정 계산을 그대로 떼어 돌린다.
const fs = require('fs'), assert = require('assert'), path = require('path');
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8').replace(/\r\n/g, '\n');
const gs = read('Code.gs');
const fn = (src, name) => { const i = src.indexOf('\nfunction ' + name + '('), j = src.indexOf('\n}', i); assert.ok(i >= 0 && j > i, name + ' 를 못 찾음'); return src.slice(i, j + 2); };
const { _chgSents, _chgUntil } = new Function(fn(gs, '_chgSents') + fn(gs, '_chgUntil') + '\nreturn { _chgSents, _chgUntil };')();
const keep = new Function('return ' + gs.match(/const NOTICE_KEEP_RE = (.+);/)[1])();

// ── ① 본문: 뜨는 것(실제 공지) ──
const tiger = '안녕하세요. 미래에셋자산운용입니다. \n항상 TIGER ETF를 이용해 주셔서 감사합니다. \n2027년부터 TIGER ETF의 분배금 지급일이 하루 앞당겨집니다. \n1. 변경 내용 \n- 변경 : 지급기준일 + 2영업일 → 지급기준일 + 1영업일 \n- 지급기준일은 변경 없이 기존과 동일합니다. ';
assert.deepStrictEqual(_chgSents(tiger), ['2027년부터 TIGER ETF의 분배금 지급일이 하루 앞당겨집니다.']);
assert.strictEqual(_chgSents('[안내] PLUS 200커버드콜액티브 분배금 지급기준일 변경 → 2026년 12월부터 분배금 지급기준일이 매월 15일로 변경됩니다. 종목명').length, 1);
assert.strictEqual(_chgSents("안녕하세요 , TIGER ETF 입니다 . 'TIGER 미국 S&P500 타겟데일리커버드콜 ETF(482730)' 의 분배 정책이 아래와 같이 변경됨을 안내드립니다 . 투자자 여러분께서는 참고 바랍니다 .").length, 1);
assert.strictEqual(_chgSents('안녕하세요, HANARO ETF입니다. 아래 채권형 ETF 4종의 분배 정책이 아래와 같이 변경됨을 안내드립니다. ').length, 1);
// 2026-11-16 TIGER 779(실제): ETF 분배재원이 되는 특별배당
assert.strictEqual(_chgSents('코람코더원리츠 특별배당금은 ETF의 향후 분배재원으로 활용하여 균등 분배할 예정입니다').length, 1);
// 예문(실제 '특별분배' 공지는 2026-12-22 현재 8개사에서 못 찾음)
assert.strictEqual(_chgSents('○○ 고배당 ETF는 12월에 특별분배금 150원을 지급합니다.').length, 1);
assert.strictEqual(_chgSents('해당 종목은 추가 분배를 실시할 예정입니다.').length, 1);
assert.strictEqual(_chgSents('○○ 커버드콜 ETF가 1월부터 월중 분배로 전환됩니다.').length, 1);

assert.strictEqual(_chgSents('지급일이 하루 앞당겨져 분배금을 더 빨리 지급받을 수 있습니다.').length, 1);

// ── ② 본문: 안 뜨는 것 ──
['상기 일정은 시장 상황에 따라 변경될 수 있습니다.', '분배금 지급일은 판매사 사정에 따라 변경될 수 있습니다.', '지급기준일은 변경 없이 기존과 동일합니다.',
 '삼성전자가 특별배당을 지급할 예정입니다.', '삼성전자 특별배당 수혜가 기대되는 ETF, 분배금도 함께 지급합니다.', '특별분배 인증 이벤트에 참여하면 경품을 지급합니다.',
 '특별분배금이 지급되지 않을 수 있습니다.', '저작물은 영리적 사용 불가 내용 변경 불가', '분배금 지급기준일 : 2026년 12월 15일 분배금을 지급합니다.',
].forEach(s => assert.deepStrictEqual(_chgSents(s), [], '떠선 안 됨: ' + s));

// ── ③ 띄우는 마감 ──
const until = (date, text) => { const d = new Date(_chgUntil({ date, text })); return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate(); };
assert.strictEqual(until('2026.12.18', _chgSents(tiger)[0]), '2027-2-1');            // 첫 적용 지급 1/4 을 넘겨 1월 말까지
assert.strictEqual(until('2026.11.10', '2026년 12월부터 매월 15일로 변경됩니다.'), '2027-1-1');
assert.strictEqual(until('2026.12.18', '12월말 분배금부터 지급일이 앞당겨집니다.'), '2027-1-17'); // 공지일+30일이 더 늦다
assert.strictEqual(until('2026.12.18', '2027년 1월 지급분부터 앞당겨집니다.'), '2027-2-1');
assert.strictEqual(until('2026.11.19', '지급일이 앞당겨집니다. (2025년부터 적용)'), '2026-12-19');

// ── ④ 제목: 목록에 남고, 두 화면의 📌 공지사항에 뜬다 ──
const show = ['TIGER ETF가 2027년부터 분배금을 하루 앞당겨 드립니다', 'TIGER 미국S&P500타겟데일리커버드콜 ETF 월중 분배 전환 안내', 'HANARO 머니마켓액티브 등 4종 분배금 지급기준일 변경 안내',
  'TIGER 리츠부동산인프라, TIGER 리츠부동산인프라채권 - 코람코더원리츠 특별배당금 관련 안내', '○○ ETF 특별분배금 지급 안내'];
const hide = ['TIGER ETF 2026년 12월 중순 분배금 지급 안내', "('26.12월_월중배당) Kodex ETF 분배금 공지 (32종)", '새해는 월초 분배로 시작! SOL 200타겟위클리커버드콜 ETF(0167B0) 순매수 인증 이벤트', '특별분배 인증 이벤트 당첨자 발표'];
show.forEach(t => assert.ok(keep.test(t), '목록에서 빠짐: ' + t));
assert.ok(!keep.test('삼성전자 특별배당 수혜주는?'));
['portfolio.html', 'dist_notice.html'].forEach(f => {
  const html = read(f), issue = new Function('return ' + html.match(/const DIST_ISSUE_RE = (.+);/)[1])();
  show.forEach(t => assert.ok(issue.test(t), f + ' 공지사항에서 빠짐: ' + t));
  hide.forEach(t => assert.ok(!issue.test(t), f + ' 떠선 안 됨: ' + t));
  // ── ⑤ TIGER 지급일 예정: 12월말 분배부터 기준일+1영업일(공지 예시와 같아야 한다), 다른 운용사는 그대로 ──
  const hol = html.match(/const HOLIDAYS = \{[\s\S]*?\n\};/)[0];
  const D = class extends Date { constructor(...a) { a.length ? super(...a) : super(2026, 11, 22); } };
  const parseDay = s => { const m = String(s || '').match(/(\d{1,2})월\s*(\d{1,2})일/); return m ? { m: +m[1], d: +m[2] } : null; };
  const past = [{ sched: { '기준일': '12월 15일', '지급일': '12월 17일' } }, { sched: { '기준일': '11월 30일', '지급일': '12월 2일' } }];
  const plan = new Function('Date', 'P', 'A', hol + fn(html, 'distPlanner') + '\nreturn distPlanner(A, P);')(D, parseDay, ['TIGER', 'RISE'].map(name => ({ name, data: { items: past } })));
  assert.deepStrictEqual([plan('TIGER', 12, '월말')['기준일'], plan('TIGER', 12, '월말')['지급일'], plan('TIGER', 1, '월중')['지급일'], plan('TIGER', 1, '월말')['지급일']], ['12월 30일', '1월 4일', '1월 18일', '2월 1일'], f);
  assert.strictEqual(plan('RISE', 12, '월말')['지급일'], '1월 5일');
});
// ── ⑥ TIGER 목록: 미래에셋이 막힌 채 30분 캐시가 비어도 묶음 응답이 옛 목록(10/13)으로 돌아가지 않는다(2026-12-22) ──
{
  const cache = {}, prop = { lastN_tiger: JSON.stringify({ items: [{ title: '옛 목록', date: '2026.10.13' }], savedAt: '2026-10-27 17:27' }) };
  const env = { CacheService: { getScriptCache: () => ({ get: k => cache[k] || null, put: (k, v) => { cache[k] = v; }, getAll: ks => Object.fromEntries(ks.filter(k => cache[k]).map(k => [k, cache[k]])) }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => prop[k] || null, setProperty: (k, v) => { prop[k] = v; } }) },
    UrlFetchApp: { fetch: () => ({ getContentText: () => '<html>차단</html>', getResponseCode: () => 403 }) }, Utilities: { formatDate: () => '2026-12-22 16:26' },
    _tigerRelay: () => ({ items: [{ title: show[0], date: '2026.12.18', url: 'u' }], savedAt: '2026-12-22 16:26' }), DIST_SOURCE_IDS: ['tiger'], _LASTN_MAX: 12, _noticeChanges: () => [] };
  const f = new Function(...Object.keys(env), ['getEtfNotices', '_saveLastNotices', '_readLastNotices', 'getEtfNoticesAll'].map(n => fn(gs, n)).join('') + '\nreturn { getEtfNotices, getEtfNoticesAll };')(...Object.values(env));
  f.getEtfNotices('tiger'); delete cache.notices_v2_tiger;
  assert.strictEqual(f.getEtfNoticesAll().sources.tiger.items[0].date, '2026.12.18');
}
console.log('OK — 변경·특별분배 안내 본문·마감·제목·TIGER 예정일·목록 유지 통과');
