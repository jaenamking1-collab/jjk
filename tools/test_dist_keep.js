// 운용사 사이트가 멈춘 날·해가 바뀐 날의 분배 자료(2027-01-01). 실행: node tools/test_dist_keep.js [Code.gs 경로]
const fs = require('fs'), assert = require('assert'), path = require('path');
const src = fs.readFileSync(process.argv[2] || path.join(__dirname, '..', 'Code.gs'), 'utf8').replace(/\r/g, '');
const fn = n => { const i = src.indexOf('function ' + n + '('), j = src.indexOf('\n}\n', i); assert.ok(i >= 0 && j > i, n + ' 를 못 찾음'); return src.slice(i, j + 3); };
const it = (t, cyc, pub, base, pay, name) => ({ ticker: t, name: name || t, cycle: cyc, amount: 100, sched: { '공시일': pub, '기준일': base, '분배락일': base, '지급일': pay } });
const nov중 = it('A', '월중', '11월 10일', '11월 13일', '11월 17일'), nov말 = it('B', '월말', '11월 25일', '11월 30일', '12월 2일');
const dec중 = it('A', '월중', '12월 10일', '12월 15일', '12월 17일'), dec말 = it('B', '월말', '12월 24일', '12월 30일', '1월 5일', 'KODEX 미국S&P500');
const row = (key, ...items) => ['x', JSON.stringify({ items }), '', key];
const make = rows => new Function('ROWS', 'LOG', `
  const Utilities = { formatDate: () => '1' }, DIST_NAME_MAX = 60, currentCycleKey = () => '2027-01-중';
  const _distCacheSheet = () => ({ getDataRange: () => ({ getValues: () => ROWS }) }), _stageLog = (s, m) => LOG.push(m);
  ${['cycleRank', 'readDistCache', '_dropJunkItems', '_tidyRound', '_mdOfSched', '_attachPrevAmount', 'attachDistHistory', '_savedOverNews'].map(fn).join('\n')}
  return { attachDistHistory, _savedOverNews };`);
const run = rows => { const log = []; return Object.assign(make()([['h'], ...rows], log), { log }); };
const bases = r => r.items.map(x => (x.sched || {})['기준일'] || '없음');

// ① 같은 회차 줄이 겹쳐 있어도 두 달 전 월중까지 붙는다
const dup = [row('2026-12-말', dec중, dec말), row('2026-12-말', dec말), row('2026-12-중', dec중, nov말), row('2026-12-중', nov말), row('2026-11-말', nov말), row('2026-11-중', nov중)];
assert.ok(bases(run(dup).attachDistHistory('x', { items: [dec중, dec말] })).includes('11월 13일'), '11월 월중이 빠졌다');
// ② 이름이 &amp; 로 온 일정 없는 뉴스 줄은 버린다
const junk = { ticker: '', name: 'KODEX 미국S&amp;P500', amount: 1 };
assert.ok(!bases(run([]).attachDistHistory('x', { items: [junk, dec말] })).includes('없음'), '일정 없는 줄이 남았다');
// ③ 사이트가 멈추면 뉴스가 아니라 저장분(이미 섞인 뉴스 줄도 뺀다)
const saved = [row('2027-01-중', junk, dec중, dec말)];
const k = run(saved), r3 = k._savedOverNews('x', '502', { items: [junk], schedule: {} });
assert.deepStrictEqual(bases(r3).sort(), ['12월 15일', '12월 30일']);
assert.match(k.log[0], /저장분 유지/);
// ④ 뉴스가 더 새 회차(1월)면 뉴스를 쓰고, 지난 회차면 저장분, 저장분이 없으면 뉴스
assert.strictEqual(run(saved)._savedOverNews('x', '502', { items: [junk], schedule: { '기준일': '1월 15일' } }), null);
assert.ok(run(saved)._savedOverNews('x', '502', { items: [junk], schedule: { '기준일': '12월 15일' } }));
assert.strictEqual(run([])._savedOverNews('x', '502', { items: [junk] }), null);
console.log('OK — 저장분 유지·회차 세기 7가지 통과');
