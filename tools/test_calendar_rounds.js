// 달력 회차 대표·지급일 예정 자체 점검. 실행: node tools/test_calendar_rounds.js
// 앱(portfolio.html)과 공개 페이지(dist_notice.html)의 실제 코드를 떼어내 같은 자료를 먹인다. 두 결과가 같아야 한다.
const fs = require('fs'), assert = require('assert'), path = require('path');
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8').replace(/\r\n/g, '\n');   // 윈도우 PC 는 줄 끝이 CRLF 다
const fn = (src, name) => { const i = src.indexOf('\nfunction ' + name + '('); assert.ok(i >= 0, name + ' 없음'); return src.slice(i, src.indexOf('\n}\n', i) + 3); };
const parseDay = s => { const m = String(s || '').match(/(\d{1,2})월\s*(\d{1,2})일/) || String(s || '').match(/^(\d{1,2})\/(\d{1,2})/); return m ? { m: +m[1], d: +m[2] } : null; };
const hol = { '2026-12-25': 1, '2026-12-31': 1, '2027-1-1': 1 };
const S = (r, b, p) => ({ '분배락일': r, '기준일': b, '지급일': p });
const nov = S('11월 27일', '11월 30일', '12월 1일'), dec = S('12월 29일', '12월 30일', '1월 4일');
const mid = S('11월 12일', '11월 13일', '11월 17일'), old = S('11월 9일', '11월 10일', '11월 11일');
class D extends Date { constructor(...a) { a.length ? super(...a) : super(2026, 11, 25); } }
['portfolio.html', 'dist_notice.html'].forEach(f => {
  const src = read(f);
  const reps = new Function(fn(src, 'roundReps') + 'return roundReps;')();
  const cyc = s => { const b = parseDay(s['기준일'] || s['지급일']); return b ? (b.d <= 20 ? '월중' : '월말') : ''; };
  const key = s => { const b = parseDay(s['기준일']); return (b ? b.m : '') + '|' + cyc(s); };
  const run = l => reps(l.map(sched => ({ sched })), {}, s => s, () => true, key).map(r => r.key + ' ' + (r.sch['지급일'] || '')).sort();
  // SOL 12/25: 11월 월말이 앞에 있어도 12월 월말이 빠지면 안 된다
  assert.deepStrictEqual(run([nov, nov, dec]), ['11|월말 12월 1일', '12|월말 1월 4일'], f);
  // KODEX 11월: 옛 날짜 줄이 앞에 있어도 다수의 날짜를 쓴다
  assert.deepStrictEqual(run([old, mid, mid]), ['11|월중 11월 17일'], f);
  // 기준일 없는 줄은 같은 이름의 회차가 있으면 버린다
  assert.deepStrictEqual(run([{ '지급일': '12월 28일' }, dec]), ['12|월말 1월 4일'], f);
  const plan = new Function('HOLIDAYS', 'Date', fn(src, 'distPlanner') + 'return distPlanner;')(hol, D);
  const co = (name, s) => ({ name, data: { items: s.map(sched => ({ sched })) } });
  const m1 = S('12월 14일', '12월 15일', '12월 17일');
  const p = plan([co('RISE', [m1, S('12월 29일', '12월 30일', '1월 5일')]), co('PLUS', [m1]), co('TIGER', [m1, S('11월 27일', '11월 30일', '12월 2일')])], parseDay);
  // RISE 12/24 공지의 일정 표 그대로: 1월 중순 1/18, 1월 말 2/1. TIGER 12/18 공지: 12월말 1/4. PLUS 는 변경 공지 없음.
  assert.strictEqual(p('RISE', 1, '월중')['지급일'], '1월 18일', f);
  assert.strictEqual(p('RISE', 1, '월말')['지급일'], '2월 1일', f);
  assert.strictEqual(p('TIGER', 12, '월말')['지급일'], '1월 4일', f);
  assert.strictEqual(p('PLUS', 1, '월중')['지급일'], '1월 19일', f);
});
assert.strictEqual(fn(read('portfolio.html'), 'roundReps'), fn(read('dist_notice.html'), 'roundReps'), '두 화면의 roundReps 가 다르다');
// 서버: 기준일이 공시일보다 빠른 옛 줄은 같은 공시의 다수 일정으로 바뀐다
const gs = read('Code.gs');
const tidy = new Function(fn(gs, '_mdOfSched') + fn(gs, '_tidyRound') + 'return _tidyRound;')();
const K = (t, s) => ({ ticker: t, name: t, cycle: '월중', sched: Object.assign({ '공시일': '11월 11일' }, s) });
const o = tidy([K('A', { '기준일': '11월 10일', '지급일': '11월 11일' }), K('B', mid), K('C', mid)]);
assert.deepStrictEqual(o.map(x => x.sched['기준일'] + ' ' + x.sched['지급일']), Array(3).fill('11월 13일 11월 17일'));
assert.strictEqual(tidy([K('A', { '기준일': '11월 10일' })])[0].sched['기준일'], '11월 10일');   // 견줄 줄이 없으면 그대로
console.log('OK — 달력 회차·지급일 예정·기준일 바로잡기 통과');
