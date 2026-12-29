// 거래소 공시(KIND) 예비 길 자체 점검. 실행: node tools/test_kind_fill.js
// Code.gs 의 실제 fetchDist_plus 를 떼어, 한화 사이트·PC 사본이 옛 회차에 멈춘 상황을 먹여 본다.
const fs = require('fs'), assert = require('assert'), path = require('path');
const src = fs.readFileSync(path.join(__dirname, '..', 'Code.gs'), 'utf8');
const cut = (a, b) => { const i = src.indexOf(a), j = src.indexOf(b, i); assert.ok(i >= 0 && j > i, a + ' 를 못 찾음'); return src.slice(i, j); };
const code = cut('function _kindPick', '\n// 8곳의 공시 회차');
const kind = [   // 2026-11-11 실제 중계 응답(_kindRounds 모양)
  { cycle: '월중', std: '20261113', pub: '2026-11-11', record: '2026-11-13', pay: '2026-11-17',
    items: [{ ticker: '494420', name: 'PLUS 미국배당증가성장주데일리커버드콜', amount: 102 }, { ticker: '0132K0', name: 'PLUS 테슬라위클리커버드콜채권혼합', amount: 160 }] },
  { cycle: '월말', std: '20261030', pub: '2026-10-28', record: '2026-10-30', pay: '2026-11-03', items: [{ ticker: '152100', name: 'PLUS 200', amount: 665 }] },
];
const it = (cycle, base, ticker) => ({ ticker, name: 'x', amount: 1, rate: 1, cycle, sched: { '기준일': base } });
const fill = (source, site, ks, saved) => new Function('_kindRounds', '_isOffDay', 'getNavMap', '_stageLog', 'readDistCache', 'console',
  code + '\nreturn _kindFill;')(() => ks, d => d.getDay() % 6 === 0, () => ({ navs: { '494420': 10000 } }), () => {}, () => saved ? { payload: { items: saved } } : null, console)(source, site);
const run = site => fill('plus', site, kind);

// ① 사이트가 10월 회차에 멈춤 → 월중만 공시로 바뀌고 월말(같은 회차)은 사이트 것 그대로
let r = run({ success: true, items: [it('월중', '10월 15일', 'a'), it('월말', '10월 30일', 'b')], schedule: {} });
assert.strictEqual(r._fallback, 'kind');
assert.deepStrictEqual(r.items.filter(x => x.cycle === '월중').map(x => x.ticker), ['494420', '0132K0']);
assert.deepStrictEqual(r.items.find(x => x.ticker === '494420').sched, { '공시일': '11월 11일', '분배락일': '11월 12일', '기준일': '11월 13일', '지급일': '11월 17일' });
assert.strictEqual(r.items.find(x => x.ticker === '494420').rate, 1.02);
assert.strictEqual(r.items.find(x => x.ticker === '0132K0').rate, null);
assert.deepStrictEqual(r.items.filter(x => x.cycle === '월말').map(x => x.ticker), ['b']);
// ② 사이트가 이미 같은 회차를 읽음 → 손대지 않는다(운용사 원본이 이긴다)
const ok = { success: true, items: [it('월중', '11월 13일', 'a'), it('월말', '10월 30일', 'b')], schedule: {} };
assert.strictEqual(run(ok), ok);
// ③ 사이트 통째 실패(0건) → 공시의 두 회차로
r = run({ items: [], error: 'PLUS: Address unavailable' });
assert.strictEqual(r.items.length, 3);
// ④ 해 넘김: 사이트가 1월 15일 회차를 갖고 있는데 공시는 12월 회차 → 사이트가 더 새것
kind[0] = { cycle: '월중', std: '20261215', pub: '2026-12-11', record: '2026-12-15', pay: '2026-12-17', items: [{ ticker: 'k', name: 'k', amount: 1 }] };
const jan = { success: true, items: [it('월중', '1월 15일', 'a'), it('월말', '10월 30일', 'b')], schedule: {} };
assert.strictEqual(run(jan), jan);

// ⑤ 2026-12-24 PLUS: 공지(12/24)는 읽었는데 기준일이 빔 + 공시는 아직 11월 회차 → 12월 것을 11월 것으로 덮으면 안 된다
const R = (record, pub, pay, n, extra) => ({ cycle: +record.slice(8) <= 20 ? '월중' : '월말', std: record.replace(/-/g, ''), pub, record, pay,
  items: Array.from({ length: n }, (_, i) => ({ ticker: 'T' + i, name: 'x', amount: 9 })).concat(extra || []) });
const nov = R('2026-11-30', '2026-11-26', '2026-12-02', 13), dec = R('2026-12-30', '2026-12-28', '2027-01-05', 22);
const blank = () => ({ success: true, schedule: {}, items: Array.from({ length: 22 }, (_, i) => ({ ticker: 'T' + i, amount: 5, rate: 0.5, cycle: '월말', sched: { '공시일': '12월 24일' } })) });
r = fill('plus', blank(), [nov]);
assert.ok(!r._fallback && !r._kindSched && r.items.length === 22 && !r.items[0].sched['기준일']);
// ⑥ 다음 영업일에 공시가 나오면 날짜만 채운다(금액·분배율·공시일은 운용사 것 그대로)
r = fill('plus', blank(), [dec, nov]);
assert.strictEqual(r._kindSched, 22); assert.ok(!r._fallback);
assert.deepStrictEqual(r.items[0].sched, { '공시일': '12월 24일', '분배락일': '12월 29일', '기준일': '12월 30일', '지급일': '1월 5일' });
assert.strictEqual(r.items[0].amount, 5); assert.strictEqual(r.items[0].rate, 0.5);
// ⑦ KODEX: 종목 하나짜리 12/23 분기 공시가 11/30 월말 29종목을 밀어내면 안 된다. 묶음 공시(12/30)가 나오면 바뀐다
const one = R('2026-12-23', '2026-12-21', '2026-12-28', 1), k29 = { success: true, schedule: {}, items: Array.from({ length: 29 }, (_, i) => ({ ticker: 'T' + i, amount: 9, cycle: '월말', sched: { '기준일': '11월 30일', '지급일': '12월 2일' } })) };
assert.strictEqual(fill('kodex', k29, [one, R('2026-11-30', '2026-11-26', '2026-12-02', 29)]), k29);
r = fill('kodex', k29, [R('2026-12-30', '2026-12-28', '2027-01-05', 30), one]);
assert.strictEqual(r._fallback, 'kind'); assert.strictEqual(r.items.length, 30);
// ⑧ 한 번 접속 실패(0건): 저장분과 같은 회차면 실패를 그대로 돌려줘 예전 길로, 새 회차가 나왔으면 저장분 + 공시
const fail = { items: [], error: 'timeout' }, mid = { ticker: 'M', amount: 1, cycle: '월중', sched: { '기준일': '12월 15일' } };
assert.strictEqual(fill('hanaro', fail, [nov], k29.items), fail);
r = fill('hanaro', fail, [dec], k29.items.concat(mid));
assert.strictEqual(r.items.length, 23); assert.ok(r.items.some(x => x.ticker === 'M'));
// HANARO: 12월 월중만 주는 결과에 지난 11월 월말 공시를 끼워 넣지 않는다. 반대로 월말만 있고 더 새 월중이 나왔으면 채운다
const han = { success: true, schedule: {}, items: [mid] };
assert.strictEqual(fill('hanaro', han, [nov]), han);
assert.strictEqual(fill('hanaro', { success: true, schedule: {}, items: k29.items.slice(0, 3) }, [R('2026-12-15', '2026-12-11', '2026-12-17', 2)])._fallback, 'kind');

// ⑩ 따로 나온 작은 회차(2026-12-25 ACE·KIWOOM 국고채3년, 기준 12/9): 본 회차가 있을 때만 맨 뒤에 붙인다
const side = (source, items, ks) => new Function('_kindRounds', '_isOffDay', 'getNavMap', '_mdOfSched', 'console', cut('const KIND_SIDE_SOURCES', '\n// 8곳의 공시 회차') + '\nreturn _kindSide;')(
  () => ks, d => d.getDay() % 6 === 0, () => ({ navs: { T0: 900 } }), new Function(cut('function _mdOfSched', '\nfunction _attachPrevAmount') + '\nreturn _mdOfSched;')(), console)(source, { success: true, items });
const main4 = () => ['a', 'b', 'c', 'd'].map(t => it('월중', '12월 15일', t)), s9 = R('2026-12-09', '2026-12-07', '2026-12-11', 1), m15 = R('2026-12-15', '2026-12-11', '2026-12-17', 4);
r = side('ace', main4(), [m15, s9]);
assert.strictEqual(r.items.length, 5);
assert.deepStrictEqual(r.items[4], { name: 'x', ticker: 'T0', amount: 9, rate: 1, cycle: '월중', _side: true, sched: { '공시일': '12월 7일', '분배락일': '12월 8일', '기준일': '12월 9일', '지급일': '12월 11일' } });
assert.strictEqual(side('ace', [it('월말', '11월 30일', 'a'), it('월말', '11월 30일', 'b')], [s9]).items.length, 2);   // 본 회차 공지 전 → 안 붙인다
assert.strictEqual(side('kiwoom', main4().concat(it('월중', '12월 9일', 'T0')), [s9]).items.length, 5);               // 운용사 자료에 이미 있음
assert.strictEqual(side('sol', main4(), [s9]).items.length, 4);                                                     // 정한 네 곳만
// 2026-12-26 추가: RISE 월초 5종목(본 회차 21종목), KODEX 배당귀족커버드콜 1종목(기준 12/23 '월말' — 월말 본 공지가 난 뒤에만)
const many = (n, c, d) => Array.from({ length: n }, (_, i) => it(c, d, 'M' + i));
r = side('rise', many(21, '월중', '12월 15일'), [R('2026-12-15', '2026-12-11', '2026-12-17', 16), R('2026-12-09', '2026-12-07', '2026-12-11', 5)]);
assert.strictEqual(r.items.filter(x => x._side && x.sched['지급일'] === '12월 11일').length, 5); assert.strictEqual(r.items.length, 26);
const s23 = R('2026-12-23', '2026-12-21', '2026-12-28', 1);
assert.strictEqual(side('kodex', many(32, '월중', '12월 15일').concat(many(29, '월말', '11월 30일')), [s23]).items.length, 61);
r = side('kodex', many(32, '월중', '12월 15일').concat(many(30, '월말', '12월 30일')), [s23]);
assert.deepStrictEqual([r.items.length, r.items[62].cycle, r.items[62]._side, r.items[62].sched['분배락일']], [63, '월말', true, '12월 22일']);
assert.strictEqual(side('kiwoom', main4().map(x => Object.assign(x, { hist: true })), [s9]).items[4].hist, true);     // 지난달 회차면 이것도 지난 회차

// ⑪ 지급이 끝난 회차의 분배율은 고정(2026-12-29). 지급 전엔 따라가고, NAV 를 못 받으면 마지막 값, 금액이 고쳐지면 새로 계산
const props = {}, P = { getScriptProperties: () => ({ getProperty: k => props[k] || null, setProperty: (k, v) => { props[k] = v; } }) };
const fixRate = (today, nav, amount, record) => {
  const D = class extends Date { static now() { return Date.parse(today + 'T12:00:00+09:00'); } };
  const f = new Function('PropertiesService', 'getNavMap', 'Date', 'console', cut('function _rateFixer', '\n// 8곳의 공시 회차') + '\nreturn _rateFixer;')(P, () => ({ navs: nav ? { T0: nav } : {} }), D, console)('rise');
  const v = f.rate({ ticker: 'T0', amount: amount || 9 }, record || '2026-12-09', '2026-12-11'); f.save(); return v;
};
assert.deepStrictEqual([fixRate('2026-12-10', 900), fixRate('2026-12-11', 1000), fixRate('2026-12-12', 800), fixRate('2026-12-29', 0), fixRate('2026-12-29', 900, 18)], [1, 0.9, 0.9, 0.9, 2]);
assert.strictEqual(Object.keys(JSON.parse(props.rateFix_rise)).length, 2);
fixRate('2027-04-01', 900, 9, '2027-03-30');
assert.deepStrictEqual(Object.keys(JSON.parse(props.rateFix_rise)), ['2027-03-30|T0|9']);   // 100일 지난 것은 비운다

// ⑨ 대체 자료 알림: 두 번 연속일 때 한 번만, 원본으로 두 번 연속 돌아온 뒤 또 넘어가면 다시
const step = new Function(cut('function _fbStep', '\n// 6개 운용사 파싱 후') + '\nreturn _fbStep;')();
let st = ''; const seq = 'bb.bbb..bb.b'.split('').map(c => { const o = step(st, c === 'b' ? { _fallback: 'blog' } : {}); st = o.state; return o.send ? 1 : 0; }).join('');
assert.strictEqual(seq, '010000000100');
assert.strictEqual(step('1,0,0', { fallback: true, _fallback: 'news' }).send, false);   // 뉴스 우회는 따로 알림이 있다
console.log('OK — 거래소 공시 보충 8가지 + 따로 나온 회차 8가지 + 분배율 고정 + 대체 자료 알림 통과');
