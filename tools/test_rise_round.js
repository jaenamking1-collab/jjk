// RISE 공시일이 같은 달 '초' 공지와 '중순' 공지를 섞지 않는지 점검. 실행: node tools/test_rise_round.js [다른 Code.gs]
// 2026-12-10 17:59 실제 상황: KB 목록엔 '12월 중순'(12/9)이 떴는데 블로그는 아직 '12월 초' 글만 있었다(중순 글은 18:34)
// → 월초 5종목(기준 12/9, 공시 12/4)에 12/9 가 붙어 '새 공지 5종목' 알림이 잘못 나갔다.
const fs = require('fs'), assert = require('assert'), path = require('path');
const src = fs.readFileSync(process.argv[2] || path.join(__dirname, '..', 'Code.gs'), 'utf8');
const cut = (a, b) => { const i = src.indexOf(a), j = src.indexOf(b, i); assert.ok(i >= 0 && j > i, a + ' 를 못 찾음'); return src.slice(i, j); };
const code = cut('function _riseFillNotice', '\n// RISE 네이버 블로그(riseetf)의') + cut('function _riseBlogItems', '\n// RISE 블로그 글 목록');

const POST = {   // 실제 블로그 글: [제목, 올라온 때, 기준일, 종목 수]
  dec중: ['RISE ETF 12월 중순 분배금 지급 안내', 'Thu, 10 Dec 2026 18:34:38 +0900', '20261215', 21],
  dec초: ['RISE ETF 12월 초 분배금 지급 안내', 'Fri, 04 Dec 2026 17:33:47 +0900', '20261209', 5],
  nov말: ['RISE ETF 11월 말 분배금 지급 안내', 'Wed, 25 Nov 2026 17:40:23 +0900', '20261130', 16],
  nov중: ['RISE ETF 11월 중순 분배금 지급 안내', 'Tue, 10 Nov 2026 18:15:34 +0900', '20261113', 6],
};
const md = d => Number(d.slice(4, 6)) + '월 ' + Number(d.slice(6, 8)) + '일';
const KB = {   // 실제 KB 게시판 등록일(12/10 엔 'RISE ETF' 없이 올라왔다)
  dec중: { title: '12월 중순 분배금 지급 안내', date: '2026.12.09' }, dec초: { title: 'RISE ETF 12월 초 분배금 지급 안내', date: '2026.12.04' },
  nov말: { title: 'RISE ETF 11월 말 분배금 지급 안내', date: '2026.11.25' }, nov중: { title: 'RISE ETF 11월 중순 분배금 지급 안내', date: '2026.11.10' },
};
const load = new Function('UrlFetchApp', 'Utilities', '_riseParsePost', '_readLastNotices', '_distCacheSheet', 'console', code + '\nreturn { _riseBlogItems, _riseFillNotice };');
const make = (posts, kb) => load(
  { fetch: () => ({ getResponseCode: () => 200, getContentText: () => posts.map(k =>
    `<item><title><![CDATA[${POST[k][0]}]]></title><link>https://blog.naver.com/riseetf/${100000 + Object.keys(POST).indexOf(k)}</link><pubDate>${POST[k][1]}</pubDate></item>`).join('') }) },
  { formatDate: d => new Date(+d + 9 * 3600000).toISOString().slice(0, 10).replace(/-/g, '') },
  no => { const [, , std, n] = Object.values(POST)[no - 100000]; return { std, sched: { '기준일': md(std) }, items: Array.from({ length: n }, (_, i) => ({ ticker: std + i })) }; },
  () => ({ items: kb.map(k => KB[k]) }), () => ({ getDataRange: () => ({ getValues: () => [] }) }), console);
// 결과를 '기준일 공시일' → 종목 수로 센다
const count = items => items.reduce((o, it) => { const k = it.sched['기준일'] + ' 공시 ' + it.sched['공시일']; o[k] = (o[k] || 0) + 1; return o; }, {});
const run = (posts, kb) => { const f = make(posts, kb), b = f._riseBlogItems(); f._riseFillNotice(b.items);
  b.items.forEach(it => assert.deepStrictEqual(Object.keys(it).filter(k => k[0] === '_' && k !== '_std'), [], '내부용 칸이 응답에 남음')); return count(b.items); };
const 초 = { '12월 9일 공시 12월 4일': 5 }, 중 = { '12월 15일 공시 12월 9일': 21 }, 말 = { '11월 30일 공시 11월 25일': 16 };
let bad = 0;
const t = (name, got, want) => { try { assert.deepStrictEqual(got(), want); console.log('  ✅ ' + name); } catch (e) { bad++; console.log('  ❌ ' + name + '\n' + e.message); } };

t('① 12월 초만', () => run(['dec초', 'nov말', 'nov중'], ['dec초', 'nov말', 'nov중']), { ...초, ...말 });
t('② 게시판엔 초+중순, 종목은 아직 초(12/10 17:59)', () => run(['dec초', 'nov말', 'nov중'], ['dec중', 'dec초', 'nov말', 'nov중']), { ...초, ...말 });
t('③ 게시판에 초 글이 없으면 블로그 날짜', () => run(['dec초', 'nov말'], ['dec중', 'nov말']), { ...초, ...말 });
t('④ 초+중순 모두 있음 — 지금처럼 중순 21종목', () => run(['dec중', 'dec초', 'nov말', 'nov중'], ['dec중', 'dec초', 'nov말', 'nov중']), { ...중, ...말 });
t('⑤ 평소 중순만 있는 달 + 월말', () => run(['nov말', 'nov중'], ['nov말', 'nov중']), { ...말, '11월 13일 공시 11월 10일': 6 });
// ⑥ 예탁결제원 자료(글 제목 없음) — 기준일의 '일'로 가른다
t('⑥ 예탁결제원: 제목 없이 초·중순·말', () => {
  const its = ['20261209', '20261215', '20261130'].map(s => ({ cycle: s.slice(6) <= '20' ? '월중' : '월말', sched: { '기준일': md(s) }, _std: s }));
  make([], ['dec중', 'dec초', 'nov말'])._riseFillNotice(its); return count(its);
}, { '12월 9일 공시 12월 4일': 1, '12월 15일 공시 12월 9일': 1, '11월 30일 공시 11월 25일': 1 });
if (bad) { console.log('실패 ' + bad + '가지'); process.exit(1); }
console.log('OK — RISE 초·중순·말 구분 6가지 통과');
