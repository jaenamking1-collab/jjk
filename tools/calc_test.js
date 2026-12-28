// calc.js 검사 — `node tools/calc_test.js`. Actions(calc-test.yml)도 푸시마다 돌린다.
// ① 가짜 보유·분배 데이터(실제 금액 아님 — 저장소가 공개다)로 낸 숫자가 기록된 정답과 같은지
// ② PC·폰 화면이 둘 다 calc.js 를 불러 쓰고, 계산식을 다시 따로 갖고 있지 않은지
// 정답을 일부러 바꿨을 때만: node tools/calc_test.js --update
const fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..');
const Calc = require(path.join(root, 'calc.js'));
const goldenPath = path.join(__dirname, 'calc_golden.json');

const RATE = 1400, YEAR = 2026;
const holdings = [
  { id:'h1', account_id:'a1', ticker:'KR1',  name:'월배당A', quantity:'100', avg_price:'10000', currency:'KRW', div_cycle:'월' },
  { id:'h2', account_id:'a1', ticker:'us1 ', name:'미국B',   quantity:'10',  avg_price:'20',    currency:'USD', div_cycle:'월' },
  { id:'h3', account_id:'a2', ticker:'KR3',  name:'반기리츠', quantity:'50',  avg_price:'5000',  currency:'KRW', div_cycle:'반기' },
  { id:'h4', account_id:'a2', ticker:'KR4',  name:'시세없음', quantity:'7',   avg_price:'3000',  currency:'KRW', div_cycle:'분기' },
  { id:'h5', account_id:'a2', ticker:'KR5',  name:'판종목',   quantity:'0',   avg_price:'8000',  currency:'KRW', div_cycle:'월' },
];
const priceMap = { KR1: 10500, US1: 22, KR3: 4800, KR5: 9000 };
const dv = (h, y, m, amount, rate) => ({ holding_id:h, year:y, month:m, amount:String(amount), rate, currency: h === 'h2' ? 'USD' : 'KRW' });
const dividends = [
  dv('h1',2026,1,700), dv('h1',2026,2,720), dv('h1',2026,3,750), dv('h1',2026,4,800),
  dv('h2',2026,1,1.5,'1350'), dv('h2',2026,2,1.6,''), dv('h2',2026,3,1.7),
  dv('h3',2025,3,1500), dv('h3',2025,9,1500), dv('h3',2026,4,1600),   // 3월→4월로 밀린 반기 리츠
  dv('h4',2025,3,200), dv('h4',2025,6,210),
  dv('h5',2026,1,500), dv('h5',2026,2,500),
];

const months = Calc.projectMonths(holdings, dividends, YEAR, RATE);
const result = {
  investValue: Calc.investValue(holdings, priceMap, RATE),
  holdings: holdings.map(h => Calc.holding(h, priceMap, RATE)),
  projectAnnual: Calc.projectAnnual(holdings, dividends, YEAR, RATE),
  projectMonths: { proj: months.proj, actual: months.actual, annual: months.annual,
                   runInfo: months.runInfo.map(x => [x.h.id, x.perPayK, x.lastK, x.n]) },
  divKrw: dividends.map(d => Calc.divKrw(d.amount, d.currency, d.rate, RATE)),
  goalRun: Calc.goalRun(months.runInfo, { KR1: 80 }, [{ id:'a1', name:'일반' }, { id:'a2', name:'ISA' }],
                        a => a.name, () => 0.154),
};
const round = o => JSON.parse(JSON.stringify(o, (k, v) => typeof v === 'number' ? Math.round(v * 1e6) / 1e6 : v));

let fail = 0;
const bad = msg => { console.log('❌ ' + msg); fail++; };
if (process.argv.includes('--update')) {
  fs.writeFileSync(goldenPath, JSON.stringify(round(result), null, 1) + '\n');
  console.log('정답 갱신: ' + goldenPath);
} else {
  const want = JSON.parse(fs.readFileSync(goldenPath, 'utf8')), got = round(result);
  Object.keys(want).forEach(k => { if (JSON.stringify(want[k]) !== JSON.stringify(got[k]))
    bad(`${k} 값이 바뀌었다\n   정답 ${JSON.stringify(want[k]).slice(0, 400)}\n   지금 ${JSON.stringify(got[k]).slice(0, 400)}`); });
}

// ①-2 달러 원금은 산 날 환율로 고정한 krw_cost 를 쓰고, 오늘 환율이 바뀌어도 그대로다(2026-10-20)
{
  const h = { quantity:'10', avg_price:'20', currency:'USD', krw_cost:'270000', ticker:'US1' };
  const a = Calc.holding(h, priceMap, 1400), b = Calc.holding(h, priceMap, 1500);
  if (a.invest !== 270000 || b.invest !== 270000) bad('krw_cost 가 있는데 원금이 오늘 환율로 바뀐다');
  if (Calc.costKrw({ quantity:'10', avg_price:'20', currency:'USD' }, 1400) !== 280000) bad('krw_cost 없는 달러 종목은 오늘 환율이어야 한다');
}

// 보유분 실질손익: 평가손익 + 누적분배금, % 는 총매수 대비, 총매수 0 이면 % 없음
{
  const r = Calc.realPl(-20000, 30000, 1000000);
  if (r.v !== 10000 || r.pct !== 1) bad('실질손익(평가손익+누적분배금)·% 가 틀렸다');
  if (Calc.realPl(500, 0, 0).pct !== null) bad('총매수 0 인데 실질손익 % 가 나온다');
}

// 받은 달 전환: 월말만 다음 달로, 12월 월말은 다음 해 1월로, 나머지는 그대로
{
  const hs = [{ id:'e', div_cycle:'월말|AI' }, { id:'m', div_cycle:'월중' }];
  const p = Calc.toPayMonth(hs, [{ holding_id:'e', year:2025, month:12, amount:'1' }, { holding_id:'e', year:2026, month:10, amount:'1' }, { holding_id:'m', year:2026, month:10, amount:'1' }]);
  if (p[0].year !== 2026 || p[0].month !== 1) bad('12월 월말분이 다음 해 1월로 안 간다');
  if (p[1].month !== 11) bad('10월 월말분이 11월로 안 간다');
  if (p[2].month !== 10) bad('월중이 옮겨졌다');
}

// 평가+분배·본전 개월 / 정리 우선 순위(2026-12-11)
{
  const now = new Date(2026, 4, 15);   // 5월 — 2~4월이 '지난 3개월'
  const r = Calc.recover(holdings[0], dividends, -5000, RATE, now);   // h1 받은 합 2970, 최근 3개월 (720+750+800)/3
  if (r.v !== -2030 || Math.round(r.per) !== 757 || r.months !== 3) bad('평가+분배·본전 개월이 틀렸다 ' + JSON.stringify(r));
  if (!Calc.perfFlag({ grade:'주의' }) || !Calc.perfFlag({ grade:'양호', inc:{ verdict:'교체 후보' } }) || Calc.perfFlag({ grade:'보통', inc:{ verdict:'유지' } })) bad('주의·교체 판정이 틀렸다');
  const s = Calc.cleanupSort([
    { id:'keep', flag:false, pl:-10, v:-5, invest:100 },
    { id:'wait', flag:true, pl:-30, v:-20, invest:100, months:5 },
    { id:'plus', flag:true, pl:10, v:20, invest:100 },
    { id:'best2', flag:true, pl:-5, v:2, invest:100 },
    { id:'best1', flag:true, pl:-8, v:9, invest:100 },
  ]).map(x => x.id).join(',');
  if (s !== 'best1,best2,plus,wait,keep') bad('정리 우선 순서가 틀렸다: ' + s);
}

// 정리 우선 '배당 시기'(2026-12-24) — 분배락일부터 팔면 그 회차 분배금을 받는다
{
  const T = (cyc, sch, now, x) => Calc.sellTiming(Object.assign({ ticker:'475080', currency:'KRW', div_cycle:cyc }, x), sch ? { '475080':sch } : null, now);
  const is = (r, main, sub, w) => { if (r.main !== main || r.sub !== sub) bad('배당 시기 ' + w + ': ' + r.main + ' / ' + r.sub); };
  const d24 = new Date(2026, 11, 24, 15);
  is(T('월말|IT', null, d24), '12/29(화)부터 팔기', '12월분 받음 · 5일 뒤 · 예정', '월말(연말휴장)');
  is(T('월말', [{ '기준일':'12월 30일', '분배락일':'12월 29일' }], d24), '12/29(화)부터 팔기', '12월분 받음 · 5일 뒤', '월말 공지');
  is(T('월중', [{ '기준일':'12/15' }], d24), '1/14(목)부터 팔기', '1월분 받음 · 21일 뒤 · 예정', '월중 해 넘김');
  is(T('월중', null, new Date(2026, 11, 14, 9)), '오늘부터 팔기', '12월분 받음 · 예정', '락일 당일');
  is(T('월중', null, new Date(2026, 11, 16)), '지금 팔아도 받음', '12월분 확정(락일 12/14(월)) · 다음 1/14(목)', '락일 직후');
  is(T('월말', null, new Date(2027, 0, 4)), '지금 팔아도 받음', '12월분 확정(락일 12/29(화)) · 다음 1/28(목)', '새해');
  is(T('월말', null, d24, { ticker:'AGNC', currency:'USD' }), '매달 27~31일쯤 배당락', '정확한 날은 공시 확인', '달러');
  is(T('분기배당', null, d24), '날짜 모름', '배당락일 공시 확인', '분기');
  // 실제 공지(공개 예비본) 모양을 읽을 수 있는가
  const dist = JSON.parse(fs.readFileSync(path.join(root, 'dist_snapshot.txt'), 'utf8')).dist;
  if (!Object.keys(Calc.distScheds(dist)).length) bad('공지에서 배당 시기를 하나도 못 읽었다');
  // 휴장일 표 네 곳이 같은가
  [['portfolio.html', 'HOLIDAYS'], ['dist_notice.html', 'HOLIDAYS'], ['Code.gs', 'KR_HOLIDAYS']].forEach(([f, n]) => {
    const t = new Function('return ' + fs.readFileSync(path.join(root, f), 'utf8').match(new RegExp('const ' + n + ' = (\\{[\\s\\S]*?\\n\\});'))[1])();
    const k = o => JSON.stringify(Object.keys(o).sort());
    if (k(t) !== k(Calc.HOLIDAYS)) bad('휴장일 표가 calc.js 와 다르다: ' + f);
  });
}

// 은경 저축 회전식(2026-12-27) — 금액은 전부 가짜(100만·1천만 원)다
{
  const S = Calc.savings, eq = (a, b, w) => { if (JSON.stringify(a) !== JSON.stringify(b)) bad('저축 ' + w + ': ' + JSON.stringify(a) + ' ≠ ' + JSON.stringify(b)); };
  // 기본식: 월복리 3% 1년 = 30,415원, 소득세 4,250 + 지방세 420(각각 10원 미만 버림)
  eq([S.interest(1000000, 3, 12, 0), S.tax(30415), S.gross(30415 - 4670), S.interest(1000000, 3, 12, 0, true)], [30415, 4670, 30415, 30000], '이자·세금');
  for (let g = 1; g < 60000; g += 7) if (Math.abs(S.gross(g - S.tax(g)) - g) > 20) { bad('세후 → 세전 되짚기가 어긋난다 ' + g); break; }
  const T = '2026-12-27', U = '2027-12-31', base = { id:'s1', principal:1000000, mat_rate:3, now_rate:3, mat_date:'2028-06-10', created_at:'2026-01-05T00:00:00Z', kind:'회전식', roll_months:12, tax_when:'회전 때', status:'보유' };
  const plan = (o, recs, t) => S.plan({ ...base, ...o }, recs || [], t || T, U), ev = p => p.events.map(e => e.date + e.type + (e.taxable || 0));
  // 회전 때 과세: 세후로 굴러간다. 가입일이 없으면 만기에서 거꾸로 — 적은 날(1/5) 바로 앞 회전일부터
  let p = plan({});
  eq(ev(p), ['2026-06-10회전30415', '2027-06-10회전' + S.interest(1025745, 3, 12, 0), '2028-06-10만기' + p.events[2].gross], '회전 때 과세');
  eq([p.next, p.final, p.due.length, p.years[2026].lo, p.years[2026].hi], ['2027-06-10', '2028-06-10', 1, 30415, 30415], '다음 회전일·확인 필요');
  // 해지 때 과세: 회전에선 0, 만기에 한꺼번에. 세전으로 굴러간다
  p = plan({ tax_when:'해지 때' });
  eq([p.years[2026].hi, p.years[2027].hi, p.events[1].before], [0, 0, 1030415], '해지 때 과세');
  eq(p.years[2028].hi, p.events.reduce((a, e) => a + e.gross, 0), '해지 때 몰아서');
  // 이자를 끝에 한꺼번에 받는 예금은 지난 회전을 '확인할 이자'로 부르지 않는다. 세금 시점을 모르면 부른다
  { const old = { ...base, tax_when:'해지 때', join_date:'2024-07-29', mat_date:'2027-07-29' }, at = s => Calc.savings.plan(s, [], '2026-12-27', '2028-12-31').due.length;
    eq([at(old), at({ ...old, tax_when:'모름' })], [0, 2], '만기 일괄은 지난 회전 확인 없음'); }
  // 모름: 둘 다 계산해 범위. 확인한 기록에 세금이 있으면 그걸로 정해진다
  p = plan({ tax_when:'모름' }); eq([p.years[2026].lo, p.years[2026].hi, p.taxUnknown], [0, 30415, true], '모름은 범위');
  const rec = { id:'r1', saving_id:'s1', date:'2026-06-11', type:'회전', rate:4, gross:31000, tax:4760, state:'확인' };
  p = plan({ tax_when:'모름' }, [rec]);
  eq([p.years[2026], p.taxUnknown, p.due.length, p.events[1].before, p.events[1].rate], [{ lo:31000, hi:31000, doneLo:31000, doneHi:31000, restLo:0, restHi:0, open:0 }, false, 0, 1026240, 4], '확인 기록이 우선·새 금리');
  p = plan({ tax_when:'모름' }, [{ ...rec, tax:0 }]); eq([p.years[2026].hi, p.events[1].before], [0, 1031000], '세금 안 뗀 기록');
  // 회전식의 지금 금리: 첫 기록 전은 '지금금리' 칸, 그 뒤는 마지막 회전에서 정해진 금리. 이자에서 이율을 되짚는다
  p = plan({ now_rate:2, mat_date:'2027-06-10' }, [], '2026-02-01'); eq([p.rateNow, p.events[0].gross], [2, S.interest(1000000, 2, 12, 0)], '지금 금리');
  p = plan({ now_rate:2 }, [rec]); eq([p.rateNow, p.rateRec.id, p.events[1].rate], [4, 'r1', 4], '회전 뒤 지금 금리');
  eq(+S.rateOf(1000000, 30415, 12).toFixed(2), 3, '이율 역산');
  // 회전식은 옛 만기이율·만기금액을 쓰지 않는다. 구간 이율이 없으면 자료 부족으로 알린다
  eq(plan({ mat_rate:9, mat_amount:9999999 }).events, plan({}).events, '회전식은 만기이율·만기금액을 안 쓴다');
  p = plan({ now_rate:'' }); eq([p.rateNow, p.missing, p.nextNet], [null, true, null], '회전식 이율 없음');
  // 다음 회전일에 받을 세후 이자, 가까운 순
  p = plan({}, [{ ...rec, gross:30415, tax:4670, rate:4 }]); let g4 = S.interest(1025745, 4, 12, 0); eq([p.nextNet, p.sortDate], [g4 - S.tax(g4), '2027-06-10'], '다음 회전일 이자');
  p = plan({ mat_date:'2027-06-10' }, [{ ...rec, gross:30415, tax:4670 }]); eq([p.next, p.final, p.nextNet], ['2027-06-10', '2027-06-10', g4 - S.tax(g4)], '마지막 회차 이자');
  // 마지막 회차를 회전 예정으로 적으면 만기 한 건으로 합친다(두 번 세지 않는다). 날짜는 기록, 최종 만기는 시트 날짜
  p = plan({ mat_date:'2027-05-21' }, [rec, { id:'r9', saving_id:'s1', date:'2027-06-11', type:'회전', rate:'', gross:40000, tax:6160, state:'추정' }]);
  eq([ev(p), p.next, p.final, p.nextNet, p.due.length], [['2026-06-11회전31000', '2027-06-11만기40000'], '2027-06-11', '2027-05-21', 33840, 0], '최종 만기와 다른 마지막 회전일');
  // 만기일에 '회전·확인'으로 적어도 이자는 한 번만 센다(2026-12-27 독립 검증에서 두 배로 나옴)
  { const M = { mat_date:'2027-06-10' }, at = (o, r) => { const q = S.plan({ ...base, ...M, ...o }, [{ id:'e', saving_id:'s1', type:'회전', rate:'', date:'2027-06-10', gross:30415, tax:4670, state:'확인', ...r }], '2027-07-02', '2028-12-31'); return [q.events.filter(e => e.date >= '2027').map(e => e.type).join(), q.years[2027].hi, q.roll]; };
    eq([at({}), at({}, { date:'2027-06-30' }), at({ kind:'만기형' })], [['만기', 30415, ''], ['만기', 30415, ''], ['만기', 30415, '']], '만기일의 확인한 회전은 한 건');
    eq(at({ tax_when:'해지 때' }, { tax:0 }), ['만기', 60830, ''], '만기 일괄 과세면 미룬 이자까지'); }
  eq([plan({}).roll, plan({ mat_date:'2027-06-10' }).roll, plan({ mat_date:'2027-06-10' }).next], ['2027-06-10', '', '2027-06-10'], '마지막 회차는 회전일이 아니라 만기');
  eq(plan({}).sortDate, '2027-06-10', '확인이 밀려도 다음 회전일로 세운다');
  // 만기 20일 전에 회전이 있으면 따로 센다: 회전 이자 + 남은 20일치. 휴일로 열흘 안쪽 밀린 만기만 회전과 한 건이다
  { const N = { join_date:'2025-06-10', mat_date:'2027-06-30' }, g2 = S.interest(1025745, 3, 12, 0), p2 = 1025745 + g2 - S.tax(g2), g3 = S.interest(p2, 3, 0, 20);
    const at = (o, r, t) => plan({ ...N, ...o }, (r || []).map((x, i) => ({ id:'n' + i, saving_id:'s1', type:'회전', rate:'', gross:'', tax:'', state:'추정', ...x })), t), days = q => q.events.map(e => e.date + e.type).join(' ');
    let q = at({}); eq([ev(q), q.roll, q.final], [['2026-06-10회전30415', '2027-06-10회전' + g2, '2027-06-30만기' + g3], '2027-06-10', '2027-06-30'], '만기 20일 전 회전');
    q = at({}, [], '2027-06-15'); eq([q.roll, q.next, q.nextNet], ['', '2027-06-30', g3 - S.tax(g3)], '그 회전이 지나면 만기만');
    eq(days(at({ mat_date:'2027-06-17' })), '2026-06-10회전 2027-06-17만기', '휴일로 이레 밀린 만기는 한 건');
    q = at({ roll_months:1, mat_date:'2025-08-30' }); eq([days(q), q.events[2].gross], ['2025-07-10회전 2025-08-10회전 2025-08-30만기', S.interest(q.events[2].before, 3, 0, 20)], '한 달 회전도 남은 날만큼만');
    // 기록은 더 가까운 쪽에 붙는다. 만기 기록이 있어도 앞 회전은 남는다
    eq(days(at({}, [{ date:'2027-06-30', gross:1700, tax:260, state:'확인' }])), '2026-06-10회전 2027-06-10회전 2027-06-30만기', '만기일 기록이 앞 회전을 옮기지 않는다');
    eq(days(at({}, [{ date:'2027-06-14' }])), '2026-06-10회전 2027-06-14회전 2027-06-30만기', '며칠 밀린 회전은 회전에');
    eq(days(at({}, [{ date:'2027-06-30', type:'만기', gross:1700, tax:260, state:'확인' }])), '2026-06-10회전 2027-06-10회전 2027-06-30만기', '만기를 확인해도 앞 회전은 남는다');
    eq(days(at({ mat_date:'', final_state:'미확인' }, [{ date:'2027-06-14', type:'만기', gross:1700, tax:260, state:'확인' }])), '2026-06-10회전 2027-06-14만기', '회전일에서 며칠 밀려 끝난 것은 한 건'); }
  // 이자를 통장으로 받으면 원금 그대로
  p = plan({ int_pay:'통장으로 받음', tax_when:'모름' }); eq([p.events[1].before, p.years[2027].lo], [1000000, 30415], '통장 수령');
  // 최종 만기를 모르면 계속 회전한다
  p = plan({ mat_date:'2026-12-30', final_state:'미확인' }); eq([p.next, p.final, p.events.map(e => e.type).join('')], ['2026-12-30', '', '회전회전'], '최종 만기 미확인');
  // 회전식인지 모르면 만기형·회전식을 모두 넣은 범위
  p = plan({ kind:'', mat_amount:1080000 }); eq([p.unsure, p.years[2026].lo, p.years[2026].hi, p.next], [true, 0, 30415, ''], '종류 미확인');
  // 만기형: 세후 만기금액 → 세전
  p = plan({ kind:'만기형', mat_date:'2027-03-01', mat_amount:1000000 + 30415 - 4670 }); eq([ev(p), p.next, p.final], [['2027-03-01만기30415'], '', '2027-03-01'], '만기형');
  // 중간 해지: 그 뒤 회전은 없고, 종료해도 그해 합계에 남는다
  p = plan({ status:'종료', end_date:'2026-09-01' }, [{ ...rec }, { id:'r2', saving_id:'s1', date:'2026-09-01', type:'해지', gross:5000, tax:760, state:'확인' }]);
  eq([p.events.length, p.years[2026].hi, p.ended, p.due.length], [2, 36000, true, 0], '중간 해지');
  // 말일 가입: 28일로 굳지 않는다
  eq(S.rollDates({ join_date:'2026-01-31', mat_date:'2026-06-30', roll_months:1 }, [], U), ['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30', '2026-05-31'], '말일 가입');
  // 순서를 바꿔도 기록은 자기 예금에 남고, 합계는 그대로. 과세 배당을 더해 2천만 원과 견준다
  const two = [{ ...base }, { ...base, id:'s2', principal:2000000 }], divs = [{ year:2026, amount:19960000, state:'추정' }];
  const a = S.summary(two, [rec], divs, T), b = S.summary([two[1], two[0]], [rec], divs, T);
  const noItems = m => m.years.map(({ items, ...o }) => [o, items.length]);
  eq(noItems(a), noItems(b), '순서 바꾸기'); eq(b.plans[1].p.years[2026].hi, 31000, '순서 바꾼 뒤 기록');
  eq([a.years[0].lo, a.years[0].over, a.years[0].leftLo], [31000 + S.interest(2000000, 3, 12, 0), 2, 20000000 - 19960000 - a.years[0].lo], '2천만 원 초과');
  eq(S.summary([{ id:'x', name:'빈', mat_date:'0000-00-00', status:'보유' }], [], [], T).missing.length, 1, '자료 없는 예금 알림');

  // ── 연도별 합산(2026-12-27): 실제 들어온 날(없으면 회전일)이 든 해에 세전으로 센다 ──
  // 어떤 자료든 연도 합계 = 목록 누적의 마지막 값, 이미 + 앞으로 = 합계(범위가 아닐 때)
  const sumOf = (list, recs, t, dv) => S.summary(list, recs || [], dv || [], t || T), yOf = (m, y) => m.years.concat(m.more).find(o => o.year === y);
  const check = (m, w) => { m.years.concat(m.more).forEach(o => { const z = o.items[o.items.length - 1] || { cumLo:0, cumHi:0 }; eq([z.cumLo, z.cumHi], [o.lo, o.hi], w + ' ' + o.year + ' 누적 끝');
    if (o.items.every(i => i.lo === i.hi)) eq(o.doneLo + o.restLo, o.lo, w + ' ' + o.year + ' 이미+앞으로');
    if (o.items.some((i, k) => k && i.date < o.items[k - 1].date)) bad('저축 목록이 날짜순이 아니다 ' + w); }); return m; };
  const J = { ...base, int_pay:'통장으로 받음', mat_date:'2028-01-02', created_at:'2026-02-01T00:00:00Z' };   // 해마다 1/2 회전, 이자는 통장
  let m = check(sumOf([J]), '1/2 회전'); eq([yOf(m, 2026).hi, yOf(m, 2027).hi, yOf(m, 2028).hi], [0, 30415, 30415], '1/2 회전은 새해에');
  const jr = { id:'j', saving_id:'s1', date:'2027-01-02', type:'회전', rate:'', gross:'', tax:'', state:'추정' };
  m = check(sumOf([J], [{ ...jr, paid_date:'2026-12-31' }]), '연말 입금'); eq([yOf(m, 2026).hi, yOf(m, 2027).hi, m.plans[0].p.next], [30415, 0, '2027-01-02'], '들어온 날이 전년이면 전년에, 다음 회전일은 그대로');
  m = check(sumOf([J], [{ ...jr, paid_date:'' }]), '빈 날'); eq([yOf(m, 2026).hi, yOf(m, 2027).hi], [0, 30415], '비어 있으면 회전일');
  m = check(sumOf([J], [{ ...jr, date:'2026-01-02', gross:31000, tax:4760, rate:3, state:'확인', paid_date:'2025-12-31' }]), '지난해 입금');
  eq([yOf(m, 2025).hi, yOf(m, 2026).hi, yOf(m, 2027).hi, m.plans[0].p.rateNow, m.years.map(o => o.year)], [31000, 0, 30415, 3, [2026, 2027]], '전년에 들어온 확인분은 전년에만');
  const D = { ...base, mat_date:'2027-12-30', int_pay:'통장으로 받음', created_at:'2026-02-01T00:00:00Z' };
  m = check(sumOf([D]), '12/30 회전'); eq([yOf(m, 2026).hi, yOf(m, 2026).doneHi, yOf(m, 2026).restHi, yOf(m, 2027).hi], [30415, 0, 30415, 30415], '12/30 은 그해, 아직이면 앞으로');
  m = check(sumOf([D], [], '2026-12-30'), '당일'); eq([yOf(m, 2026).doneHi, yOf(m, 2026).restHi], [30415, 0], '당일부터 이미 과세');
  // 회전일 전에 먼저 들어온 이자: 들어온 날부터 확인할 수 있고, 확인하면 다음 회차로 넘어간다
  m = sumOf([J], [{ ...jr, paid_date:'2026-12-31' }], '2026-12-31'); eq([m.plans[0].p.due.length, yOf(m, 2026).doneHi], [1, 30415], '먼저 들어오면 확인 대상');
  m = check(sumOf([J], [{ ...jr, paid_date:'2026-12-31', gross:30415, tax:4670, rate:4, state:'확인' }], '2026-12-31'), '먼저 확인'); eq([m.plans[0].p.due.length, m.plans[0].p.next, m.plans[0].p.rateNow], [0, '2028-01-02', 4], '먼저 확인하면 다음 회차');
  // 만기 일괄 과세: 회전 해에는 0, 만기 해에 전부
  m = check(sumOf([{ ...base, tax_when:'해지 때' }]), '만기 일괄'); eq([yOf(m, 2026).hi, yOf(m, 2027).hi, yOf(m, 2028).hi, yOf(m, 2028).items.length], [0, 0, m.plans[0].p.events.reduce((a, e) => a + e.gross, 0), 1], '만기 해에 한꺼번에');
  // 모름은 두 가정의 누적을 따로 세어 범위로. 종류 모름·만기형·종료와 섞어도 누적 끝 = 합계
  m = check(sumOf([{ ...base, tax_when:'모름' }, { ...D, id:'s2' }, { ...base, id:'s3', kind:'', mat_amount:1080000 }, { ...base, id:'s4', kind:'만기형', mat_date:'2027-03-01', mat_amount:1025745 },
    { ...base, id:'s5', status:'종료', end_date:'2026-09-01' }], [{ id:'z', saving_id:'s5', date:'2026-09-01', type:'해지', gross:5000, tax:760, state:'확인' }], T, [{ year:2026, amount:1000, state:'확인' }]), '섞음');
  eq([yOf(m, 2026).lo, yOf(m, 2026).hi, yOf(m, 2026).sumHi, yOf(m, 2026).leftLo], [30415 * 2 + 5000, 30415 * 4 + 5000, 30415 * 4 + 6000, 20000000 - 30415 * 4 - 6000], '모름은 범위');
  eq(m.more.map(o => o.year), [2028], '최종 만기까지의 해는 따로 볼 수 있다');
  eq(sumOf([D], [], '2027-02-01', [{ year:2026, amount:1, state:'추정' }]).years.map(o => o.year), [2026, 2027, 2028], '1~5월에는 지난해도 위에 보인다');
  for (let i = 0; i < 12; i++) check(sumOf([{ ...base, tax_when:'모름', roll_months:1 + i, mat_date:'2027-' + String(i + 1).padStart(2, '0') + '-28' }, { ...J, id:'s2' }], [{ ...jr, saving_id:'s2', paid_date:'2026-12-31' }]), '주기 ' + (i + 1));

  // 목표(기한까지 줄 돈): 금액·날짜는 전부 가짜. 2027-06-15 는 화요일, 2027-06-13 은 일요일, 2027-02-09 는 설 연휴
  { const F = (id, mat, o) => ({ ...base, id, name:id, kind:'만기형', principal:1000000, mat_date:mat, mat_amount:1025745, ...o });
    const goal = (g, list) => S.summary(list, [], [], T, [{ id:'g', name:'목표', date:'2027-06-15', amount:1500000, ...g }]).goals[0], ids = l => l.map(i => i.s.id);
    const abc = [F('다음날', '2027-06-16'), F('당일', '2027-06-15'), F('전날', '2027-06-14')];
    let o = goal({}, abc);
    eq([ids(o.items), ids(o.late), o.items.map(i => i.cum), o.sum, o.left, o.reach.date, o.reach.s.id, o.due, o.moved], [['전날', '당일'], ['다음날'], [1000000, 2000000], 2000000, 500000, '2027-06-15', '당일', '2027-06-15', false], '목표 기한 앞뒤');
    eq([o.net, o.netMiss], [1025745 * 2, false], '목표 만기 세후');
    eq(goal({}, [F('a', '2026-12-30'), F('b', '2027-05-15'), F('c', '2027-05-16')]).items.map(i => i.months), [5, 1, 0], '다시 맡길 수 있는 달 수');
    o = goal({ date:'2027-06-13' }, [F('금', '2027-06-11'), F('토', '2027-06-12'), F('일', '2027-06-13')]);
    eq([o.due, o.moved, ids(o.items), ids(o.late), o.left], ['2027-06-11', true, ['금'], ['토', '일'], -500000], '목표 기한이 일요일이면 금요일까지, 모자람');
    eq([goal({ date:'2027-02-09' }, []).due, goal({ date:'2031-05-04' }, []).due], ['2027-02-05', '2031-05-02'], '목표 기한 연휴·표에 없는 해');
    // 휴일 표 2028년 + 노동절 대체공휴일(2027-05-03). 연말휴장은 증시만 쉬고 은행은 여니 기한을 당기지 않는다(2028-12-31 은 일요일이라 금요일로)
    eq(['2028-08-15', '2028-10-04', '2027-05-03', '2026-12-31', '2027-12-31', '2028-12-31', '2028-12-29'].map(date => goal({ date }, []).due),
      ['2028-08-14', '2028-09-29', '2027-04-30', '2026-12-31', '2027-12-31', '2028-12-29', '2028-12-29'], '목표 기한 2028년 공휴일·연말');
    eq([o.reach, goal({}, []).left], [null, -1500000], '목표를 못 넘으면 넘는 날이 없다');
    o = goal({ cash:'600,000' }, [F('전날', '2027-06-14'), F('모름', ''), F('원금없음', '2027-01-04', { principal:'' }), F('끝', '2027-01-04', { status:'종료', end_date:'2026-12-01' }), F('회전만', '2027-01-04', { kind:'회전식', final_state:'미확인' })]);
    eq([ids(o.items), o.unknown.map(s => s.id), o.sum, o.left, o.items[0].cum], [['전날'], ['모름', '원금없음', '회전만'], 1000000, 100000, 1600000], '목표 현금·만기일 모름·종료');
    o = goal({ cash:1500000 }, []); eq([o.reach.date, o.reach.s, o.left], ['', null, 0], '현금만으로 채움');
    o = goal({}, [F('회전식', '2028-06-10', { kind:'회전식', tax_when:'회전 때' })]); eq([o.items.length, ids(o.late)], [0, ['회전식']], '회전식은 회전일이 아니라 최종 만기');
    o = goal({}, [F('회전', '2028-06-10', { kind:'회전식' }), F('끝물', '2027-01-04', { kind:'회전식' }), F('만기', '2027-01-05'), F('모름', '2027-01-06', { kind:'' })]);
    eq(o.items.concat(o.late).map(i => [i.s.id, i.kind, i.roll]), [['끝물', '회전식', ''], ['만기', '만기형', ''], ['모름', '종류 확인', ''], ['회전', '회전식', '2027-06-10']], '목표 표의 종류·다음 회전일');
    // 세금을 회전 때 떼든 만기에 몰아 떼든, 통장으로 받든 만기에 받을 돈이 맞다
    const run = q => { const x = goal({ date:'2028-12-29' }, [F('r', '2028-06-10', { kind:'회전식', mat_amount:'', ...q })]), v = x.items[0].net, y = S.plan(F('r', '2028-06-10', { kind:'회전식', mat_amount:'', ...q }), [], T, '2029-12-31'); return [v, y]; };
    let [v, y] = run({ tax_when:'회전 때' }); eq(v, 1000000 + y.events.reduce((a, e) => a + e.net, 0), '만기 세후 · 회전 때');
    [v, y] = run({ tax_when:'해지 때' }); { const g = y.events.reduce((a, e) => a + e.gross, 0); eq(v, 1000000 + g - S.tax(g), '만기 세후 · 해지 때'); }
    [v, y] = run({ int_pay:'통장으로 받음' }); eq(v, 1000000 + y.events[y.events.length - 1].net, '만기 세후 · 통장으로');
    eq(run({ tax_when:'모름' })[0], Math.min(run({ tax_when:'회전 때' })[0], run({ tax_when:'해지 때' })[0]), '만기 세후 · 모름은 작은 쪽');
    o = goal({}, [F('이율없음', '2027-06-14', { mat_rate:'', mat_amount:'' })]); eq([o.net, o.netMiss], [1000000, true], '이자를 모르면 원금만');
    eq([goal({ date:'' }, abc).ok, goal({ amount:'' }, abc).ok, S.summary(abc, [], [], T).goals], [false, false, []], '빈 목표');
    // 종료한 예금: '현금'이라고 적은 것만 원금을 더한다. 안 적은 것은 새 기능 뒤(12/28~)에 끝난 것만 묻는다
    const E = (id, use, end) => F(id, '2027-01-04', { status:'종료', end_date:end || '2026-12-28', end_use:use }), ends = [E('현금', '현금'), E('다시', '다시 맡김'), E('썼음', '썼음'), E('빈칸', ''), E('옛것', '', '2026-12-27')];
    o = goal({ cash:300000 }, ends.concat(abc)); eq([o.kept, ids(o.keptList), o.left, o.items[0].cum, o.net], [1000000, ['현금'], 1800000, 2300000, 1300000 + 1025745 * 2], '끝난 돈은 현금만 목표에');
    eq(S.summary(ends.concat(abc), [], [], T).askUse.map(s => s.id), ['빈칸'], '끝난 돈 묻기');
    eq(goal({ amount:1000000 }, [E('현금', '현금')]).reach, { date:'', s:null }, '끝난 돈만으로 채움');
  }
  // 없는 날짜 / 한 회차에 기록이 둘 / 적은 날이 없는 예금
  eq(['2027-02-31', '2027-02-28', '2028-02-29', '2027-04-31', '0000-00-00'].map(S.day), ['', '2027-02-28', '2028-02-29', '', ''], '없는 날짜');
  { const R = (date, o) => ({ id:date, saving_id:'s1', type:'회전', state:'추정', date, ...o }), sure = { state:'확인', gross:30415, tax:4670 };
    const got = (o, rs) => plan(o, rs, '2027-05-20').events.filter(e => e.date > '2027').map(e => e.date + e.type + e.state).join();
    [[[R('2027-06-01'), R('2027-06-11')], '2027-06-11회전추정'], [[R('2027-06-01'), R('2027-06-11', sure)], '2027-06-11회전확인'], [[R('2027-06-01', sure), R('2027-06-11')], '2027-06-01회전확인'], [[R('2027-06-15'), R('2027-06-05')], '2027-06-05회전추정']]
      .forEach(([rs, w]) => [rs, rs.slice().reverse()].forEach(x => eq(got({}, x), w + ',2028-06-10만기추정', '같은 회차 기록 둘')));
    eq(got({ mat_date:'2027-06-30', join_date:'2025-06-10' }, [R('2027-06-09'), R('2027-06-13')]), '2027-06-09회전추정,2027-06-30만기추정', '밀려난 예정 기록이 만기를 옮기지 않는다');
    eq(got({ mat_date:'2027-06-10' }, [R('2027-06-01'), R('2027-06-11')]), '2027-06-11만기추정', '만기에 붙는 기록도 가까운 것');
    p = plan({ created_at:'' }); eq([p.next, p.events.length], ['2027-06-10', 2], '적은 날이 없으면 오늘부터 센다'); }
  // 해 넘김: 1월 초 회전은 전년, 12월 말 만기는 다음 해로 옮겨 본다. 새로 2천만 원을 넘을 때만 warn
  { const A = { ...base, mat_date:'2028-01-02' }, B = { ...base, id:'s2', kind:'만기형', principal:1000000, mat_date:'2026-12-30', mat_amount:1025745, now_rate:'' }, g = 30415;
    const sh = (list, d26, d27, rs) => S.summary(list, rs || [], [{ year:2026, amount:d26 }, { year:2027, amount:d27 }], T).shifts.map(x => [x.s.id, x.from, x.to, x.v, x.fromLeft, x.toLeft, x.warn]);
    let r = sh([B], 0, 20000000 - g + 1); eq(r, [['s2', 2026, 2027, g, 20000000, -1, true]], '12월 말 만기를 새해에 찾으면');
    eq(sh([B], 0, 20000000 - g)[0].slice(5), [0, false], '딱 2천만 원은 안 넘는다');
    r = sh([A], 20000001 - g, 0).filter(x => x[1] === 2027); eq(r.map(x => [x[2], x[6]]), [[2026, true]], '1월 초 이자가 전년에 들어오면');
    eq(sh([A], 20000001, 0).filter(x => x[6]), [], '이미 넘은 해는 새 경고가 아니다');
    eq(sh([{ ...B, mat_date:'2026-12-24' }, { ...A, mat_date:'2028-01-06' }], 0, 0), [], '연말·연초가 아니면 없다');
    eq(sh([A], 0, 0, [{ id:'r', saving_id:'s1', date:'2027-01-02', paid_date:'2026-12-31', type:'회전', state:'추정' }]).filter(x => x[1] === 2027 && x[2] === 2026).length, 0, '들어온 날을 적었으면 없다'); }

  // 📢 만기 알림: 반년 안의 만기·회전과 지난 만기만, 가까운 순. 회전식은 최종 만기가 아니라 다음 회전일
  eq(S.summary([['a', '2027-06-28'], ['b', '2027-06-29'], ['c', '2027-03-28'], ['d', '2027-01-26'], ['e', '2026-12-27'], ['f', '2026-12-20'], ['h', '2027-01-04', { status:'종료' }], ['j', ''], ['i', '2028-06-10', { kind:'회전식' }]]
    .map(([id, mat, o]) => ({ ...base, id, kind:'만기형', mat_date:mat, ...o })), [], [], T).alerts.map(x => x.s.id + x.level + x.type + x.text), ['f0만기12/20 · 7일 지남', 'e1만기12/27 · 오늘', 'd1만기1/26 · 30일 남음', 'c2만기3/28 · 91일 남음', 'i3회전6/10 · 165일 남음', 'a3만기6/28 · 183일 남음'], '만기 알림');

  // 📢 공지 묶음: 만기 / 회전만기 / 이자 입금 예정(오늘~5일 안, 확인한 것·해지 때 받는 회전·종료한 예금은 빼고, 적어 둔 '실제 들어온 날' 기준)
  {
    const N = (list, recs) => S.summary(list.map(([id, mat, o]) => ({ ...base, id, kind:'만기형', mat_date:mat, ...o })), recs || [], [], T).news.map(g => g.name + ':' + g.list.map(x => x.s.id).join());
    const R = { kind:'회전식', roll_months:12, tax_when:'회전 때', now_rate:3, mat_amount:'' };
    eq(N([['a', '2027-01-01'], ['b', '2027-01-02'], ['c', '2026-12-27'], ['r', '2029-01-01', R], ['q', '2029-01-01', { ...R, tax_when:'해지 때' }], ['x', '2027-01-01', { status:'종료' }]]),
      ['만기:c,a,b', '회전만기:r,q', '이자 입금 예정:c,a,r'], '공지 묶음');
    eq(N([['r', '2029-01-01', R]], [{ id:'1', saving_id:'r', date:'2027-01-01', type:'회전', state:'확인', gross:100, tax:15, paid_date:'2026-12-27' }]), [], '확인한 이자는 예정에 없다');
    eq(N([['r', '2029-01-10', R]], [{ id:'1', saving_id:'r', date:'2027-01-10', type:'회전', state:'추정', paid_date:'2026-12-30' }]), ['회전만기:r', '이자 입금 예정:r'], '들어온 날을 적어 두면 그날 기준');
    eq(N([['z', '2028-01-01']]), [], '빈 공지');
    // 지난 이자는 예정에서 빠지고 '확인할 이자'(p.due)로 간다. 어제 회전·적어 둔 입금일이 어제·어제 만기
    const G = (list, recs) => { const x = S.summary(list.map(([id, mat, o]) => ({ ...base, id, kind:'만기형', mat_date:mat, ...o })), recs || [], [], T), g = x.news.find(n => n.name === '이자 입금 예정'); return [g ? g.list.map(i => i.s.id + ':' + i.to).join() : '', x.plans.filter(i => i.p.due.length).map(i => i.s.id).join()]; };
    eq(G([['r', '2028-12-26', R], ['m', '2026-12-26']]), ['', 'r,m'], '지난 이자는 확인할 이자로');
    eq(G([['r', '2029-01-10', R]], [{ id:'1', saving_id:'r', date:'2027-01-10', type:'회전', state:'추정', paid_date:'2026-12-26' }]), ['', 'r'], '적어 둔 입금일이 지나도 확인할 이자로');
    eq(G([['r', '2028-12-27', R]]), ['r:', 'r'], '오늘 들어올 이자는 둘 다');
    // 받는 방식: 만기·통장 수령은 통장으로, 원금에 합침은 원금으로, 안 적혀 있으면 비운다
    eq(G([['a', '2029-01-01', { ...R, int_pay:'통장으로 받음' }], ['b', '2029-01-01', { ...R, int_pay:'원금에 합침' }], ['c', '2029-01-01', { ...R, int_pay:'' }], ['d', '2027-01-01', { int_pay:'원금에 합침' }], ['e', '2027-01-01', { ...R, int_pay:'원금에 합침' }]])[0],
      'a:통장으로,b:원금으로,c:,d:통장으로,e:통장으로', '이자 받는 방식');
    eq(S.summary([{ ...base, ...R, mat_date:'2029-01-01', int_pay:'원금에 합침' }, { ...base, ...R, id:'s2', mat_date:'2029-01-01' }], [], [], T).news[1].list.map(i => i.text), ['1/1 · 5일 남음 · 원금으로', '1/1 · 5일 남음'], '받는 방식 글');
  }

  // Code.gs 의 회전일 계산(알림용)이 여기와 같은가 + 서버 저장 함수(가짜 시트)
  const gs = fs.readFileSync(path.join(root, 'Code.gs'), 'utf8'), cut = (x, y) => gs.slice(gs.indexOf(x), gs.indexOf(y));
  const tabs = {}, sheet = rows => ({ rows, getDataRange: () => ({ getValues: () => rows.map(r => r.slice()) }), getLastRow: () => rows.length, getMaxColumns: () => 40,
    appendRow: r => rows.push(r.map(clean)), deleteRow: n => rows.splice(n - 1, 1), copyTo: () => ({ setName: n => { tabs[n] = sheet(rows.map(r => r.slice())); } }),
    getRange: (r, c, h = 1, w = 1) => ({ getValue: () => (rows[r - 1] || [])[c - 1], setValue: v => { rows[r - 1][c - 1] = clean(v); },
      getValues: () => rows.slice(r - 1, r - 1 + h).map(x => Array.from({ length: w }, (_, i) => x[c - 1 + i] ?? '')),
      setValues: vs => vs.forEach((v, i) => { rows[r - 1 + i] = rows[r - 1 + i] || []; v.forEach((q, j) => { rows[r - 1 + i][c - 1 + j] = clean(q); }); }) }) });
  const clean = v => typeof v === 'string' && v[0] === "'" ? v.slice(1) : v;
  const ss = { getSheetByName: n => tabs[n] || null, insertSheet: n => (tabs[n] = sheet([])) };
  const srv = new Function('SpreadsheetApp', 'Utilities', 'LockService', 'SHEET_ID', cut('// ── 은경 저축 ──', '// ── 만기 알림 이메일 ──') + cut('// 회전 알림: 30일 전', '// 실제 발송(트리거') + cut('function importSavings(', '// 진단: 금액 없이')
    + 'function deleteRowById(n, id) { const s = SpreadsheetApp.openById().getSheetByName(n), r = s.getDataRange().getValues(); for (let i = r.length - 1; i > 0; i--) if (String(r[i][0]) === String(id)) return s.deleteRow(i + 1); }'
    + 'return { getSavingsAll, getSavings, addSaving, updateSaving, orderSavings, saveSavingRoll, closeSaving, reopenSaving, deleteSaving, saveTaxDiv, saveSavingGoal, deleteSavingGoal, importSavings, _svRollDates, _svRollAlerts };')(
    { openById: id => id === 'in' ? { getSheets: () => [tabs.in] } : ss, flush() {} }, { formatDate: d => d.toISOString().slice(0, 10) }, { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) }, 'x');
  [{ join_date:'2025-06-10', mat_date:'2027-06-30' }, { join_date:'2025-06-10', mat_date:'2027-06-17' }, {}, { join_date:'2025-08-31', roll_months:6 }, { mat_date:'2026-12-30', final_state:'미확인' }, { mat_date:'2027-02-28', roll_months:1 }, { join_date:'2026-01-31', mat_date:'2026-06-30', roll_months:1 }, { mat_date:'0000-00-00' }]
    .forEach((o, i) => [[], [rec]].forEach(rs => eq(srv._svRollDates({ ...base, ...o }, rs, U), S.rollDates({ ...base, ...o }, rs, U), 'Code.gs 회전일 ' + i)));
  [{ created_at:'' }, { mat_date:'2027-02-31' }, { created_at:'', mat_date:'2026-06-10' }].forEach((o, i) => eq(srv._svRollDates({ ...base, ...o }, [], U, T), S.rollDates({ ...base, ...o }, [], U, T), 'Code.gs 회전일 · 적은 날 없음 ' + i));
  { const R = (date, o) => ({ saving_id:'s1', type:'회전', state:'추정', date, ...o }), b = { ...base, final_state:'' };   // 같은 회차 기록 둘: 화면과 메일이 같은 날
    [[R('2027-06-01'), R('2027-06-11')], [R('2027-06-15'), R('2027-06-05')], [R('2027-06-05'), R('2027-06-15')]].forEach(rs => eq(srv._svRollAlerts([b], rs, '2027-05-20').map(a => a.date), [S.plan(b, rs, '2027-05-20', U).next], '회전 메일 날짜 = 화면')); }
  // 만기 20일 전 회전도 메일로 알린다. 만기일에 적은 기록이 그 날짜를 옮기지 않는다
  { const N = { ...base, join_date:'2025-06-10', mat_date:'2027-06-30' }, at = (r, t) => srv._svRollAlerts([N], r.map(x => ({ saving_id:'s1', type:'회전', state:'추정', ...x })), t).map(x => x.date + ' ' + x.bucket).join();
    eq([at([], '2027-05-20'), at([{ date:'2027-06-30' }], '2027-05-20'), at([{ date:'2027-06-30', state:'확인' }], '2027-06-05'), at([{ date:'2027-06-10', state:'확인' }], '2027-06-10')], ['2027-06-10 30일 전', '2027-06-10 30일 전', '2027-06-10 7일 전', ''], '만기 20일 전 회전 메일'); }
  // 옛 탭(12칸) → 사본을 남기고 오른쪽만 늘어난다
  const old = [['id','계좌명','원금','만기이율','만기날짜','만기시금액','중도해지이율','중도해지일','중도해지금액','created_at','','가입일'],
    [11, '가', 1000000, 3, '2028-06-10', 1090000, 1.5, '2026-08-14', 1005000, '2026-01-05T00:00:00Z', '메모', ''], [22, '나', 2000000, 3, '2028-07-10', '', '', '', '', '2026-01-05T00:00:00Z', '', '']];
  tabs['은경저축'] = sheet(old.map(r => r.slice()));
  srv.getSavingsAll();
  eq(Object.keys(tabs).filter(n => n.startsWith('은경저축_사본_')).length, 1, '사본 탭');
  eq(tabs['은경저축'].rows.slice(1).map(r => r.slice(0, 12)), old.slice(1), '기존 칸 그대로');
  eq(!!srv.updateSaving({ id:'11', name:'바꿈', principal:1 }).error, true, '옛 화면 저장 거절');
  srv.updateSaving({ v:2, id:'11', kind:'회전식', roll_months:12 });
  eq(tabs['은경저축'].rows[1].slice(0, 14), old[1].concat(['회전식', 12]), '보낸 칸만 고친다');
  // 없는 날짜는 적지 않는다. 빈칸과 옛 '0000-00-00' 은 받는다
  { const keep = JSON.stringify(tabs['은경저축'].rows), D = '2027-02-31', no = x => !!x.error;
    eq([no(srv.updateSaving({ v:2, id:'11', mat_date:D })), no(srv.addSaving({ name:'다', mat_date:D })), no(srv.saveSavingRoll({ saving_id:'11', date:D, type:'회전', state:'추정' })), no(srv.saveSavingRoll({ saving_id:'11', date:'2027-02-28', paid_date:D, type:'회전', state:'추정' })), no(srv.closeSaving({ saving_id:'11', date:'2026-09-01', type:'만기', state:'확인', end_use:'몰라' }))], [true, true, true, true, true], '없는 날짜·끝난돈 거절');
    eq(JSON.stringify(tabs['은경저축'].rows), keep, '거절하면 그대로');
    eq([no(srv.updateSaving({ v:2, id:'22', join_date:'0000-00-00' })), no(srv.updateSaving({ v:2, id:'22', join_date:'' }))], [false, false], '날짜 없음은 받는다'); }
  const r1 = srv.saveSavingRoll({ saving_id:'11', date:'2026-06-10', type:'회전', gross:30415, tax:4670, state:'확인' });
  eq(srv.saveSavingRoll({ saving_id:'11', date:'2026-06-10', type:'회전', gross:30415, tax:4670, state:'확인' }).id, r1.id, '두 번 눌러도 한 줄');
  // 실제 들어온 날(2026-12-27): 열 번째 칸. 새 칸을 모르는 옛 화면이 저장해도 지워지지 않는다. ''를 보내면 지운다
  const paid = () => srv.getSavingsAll().rolls.find(r => r.id === r1.id).paid_date, one = { id:r1.id, saving_id:'11', date:'2026-06-10', type:'회전', gross:30415, tax:4670, state:'확인' };
  eq(paid(), '', '들어온 날은 비어 시작한다');
  srv.saveSavingRoll({ ...one, paid_date:'2026-06-09' }); eq(paid(), '2026-06-09', '들어온 날 저장');
  srv.saveSavingRoll(one); eq(paid(), '2026-06-09', '옛 화면이 저장해도 들어온 날이 남는다');
  eq(!!srv.saveSavingRoll({ ...one, paid_date:'6월' }).error, true, '들어온 날 모양 확인');
  srv.saveSavingRoll({ ...one, paid_date:'' }); eq(paid(), '', '들어온 날 지우기');
  // 이미 있는 9칸 탭: 사본을 남기고 오른쪽에 머리글만 붙는다
  const nine = [['id','예금id','날짜','구분','적용금리','세전이자','세금','상태','적은날'], ['r1','11','2026-06-10','회전',3,30415,4670,'확인','x']], keepRolls = tabs['은경저축회전'];
  tabs['은경저축회전'] = sheet(nine.map(r => r.slice()));
  eq([srv.getSavingsAll().rolls[0].paid_date, tabs['은경저축회전'].rows[0][9], tabs['은경저축회전'].rows[1]], ['', '들어온날', nine[1]], '옛 회전 탭에 칸 더하기');
  eq(Object.keys(tabs).filter(n => n.startsWith('은경저축회전_사본_')).map(n => tabs[n].rows), [nine], '회전 탭 사본');
  srv.getSavingsAll(); tabs['은경저축회전'] = keepRolls;
  srv.orderSavings(['22', '11']);
  let all = srv.getSavingsAll();
  eq([all.savings.map(s => s.id + s.name), all.rolls.map(r => r.saving_id)], [['22나', '11가'], ['11']], '순서 바꾼 뒤 기록 주인');
  srv.updateSaving({ v:2, id:'22', kind:'회전식', roll_months:12 }); all = srv.getSavingsAll();
  eq(srv._svRollAlerts(all.savings, all.rolls, '2026-07-01').map(a => a.s.id + a.date + a.bucket), ['222026-07-1030일 전'], '회전 30일 전');
  eq(['2026-07-03', '2026-07-10', '2026-07-12', '2026-07-17', '2026-08-01'].map(d => srv._svRollAlerts(all.savings, all.rolls, d).map(a => a.bucket).join()), ['7일 전', '당일', '', '확인 필요', ''], '회전 알림 시점');
  { const mv = { id:'m', saving_id:'22', date:'2026-07-13', type:'회전', state:'추정' }, al = (d, r) => srv._svRollAlerts(all.savings.filter(s => s.id === '22'), r, d).map(a => a.date + a.bucket).join();   // 휴일로 밀린 날을 적어 두면 화면처럼 그 날로 알린다
    eq([al('2026-07-10', [mv]), al('2026-07-13', [mv]), al('2026-07-13', [{ ...mv, state:'확인' }])], ['2026-07-137일 전', '2026-07-13당일', ''], '옮겨 적은 회전일로 알림'); }
  srv.closeSaving({ saving_id:'11', date:'2026-09-01', type:'해지', gross:5000, tax:760, state:'확인' });
  eq([srv.getSavings().map(s => s.id), srv.getSavingsAll().savings.length], [['22'], 2], '종료해도 줄은 남는다');
  { const use = () => srv.getSavingsAll().savings.find(s => s.id === '11').end_use;   // 끝난돈: 옛 화면은 안 보내니 빈칸, 나중에 고를 수 있다
    eq(use(), '', '끝난돈을 안 보내면 빈칸'); srv.updateSaving({ v:2, id:'11', end_use:'썼음' }); eq(use(), '썼음', '끝난돈 나중에 고르기');
    srv.closeSaving({ saving_id:'11', date:'2026-09-01', type:'해지', gross:5000, tax:760, state:'확인', end_use:'현금' }); eq([use(), srv.getSavingsAll().rolls.length], ['현금', 2], '끝난돈 저장');
    srv.reopenSaving('11'); eq(use(), '', '되돌리면 끝난돈도 비운다'); srv.closeSaving({ saving_id:'11', date:'2026-09-01', type:'해지', state:'확인' }); }
  srv.reopenSaving('11'); eq([srv.getSavings().length, srv.getSavingsAll().rolls.length], [2, 1], '되돌리기');
  srv.saveTaxDiv({ year:2026, amount:100, state:'추정' }); srv.saveTaxDiv({ year:2026, amount:200, state:'확인' });
  eq(srv.getSavingsAll().divs, [{ year:2026, amount:200, state:'확인', memo:'' }], '과세 배당은 해마다 한 줄');
  // 목표 저장·고치기·삭제. 잘못된 값은 적지 않고, 안 보낸 칸은 그대로 둔다
  eq(srv.getSavingsAll().goals, [], '목표는 비어 시작한다');
  const g1 = srv.saveSavingGoal({ name:'목표', date:'2027-06-15', amount:1500000 });
  srv.saveSavingGoal({ id:g1.id, cash:300000, memo:'메모' });
  eq(srv.getSavingsAll().goals, [{ id:g1.id, name:'목표', date:'2027-06-15', amount:1500000, cash:300000, memo:'메모' }], '목표 저장·고치기');
  eq([{ name:'', date:'2027-06-15', amount:1 }, { name:'가', date:'2027-02-30', amount:1 }, { name:'가', date:'', amount:1 }, { name:'가', date:'2027-06-15', amount:0 }, { name:'가', date:'2027-06-15', amount:1, cash:-1 }, { id:'없음', name:'가', date:'2027-06-15', amount:1 }].map(d => !!srv.saveSavingGoal(d).error), [true, true, true, true, true, true], '목표 거절');
  // 옮기기: 시험은 적지 않고, 두 번 돌려도 한 줄이며, 예금 줄은 그대로다
  const keepS = JSON.stringify(tabs['은경저축'].rows), log = console.log; console.log = () => {};
  tabs.in = sheet([['구분', '내용'], ['목표', JSON.stringify({ name:'둘째', date:'2028-06-15', amount:2000000 })], ['목표', JSON.stringify({ name:'틀림', date:'2028-06-15' })]]);
  const im = ['in:dry', 'in', 'in'].map(a => { const r = srv.importSavings(a); return [r.n.목표, r.n.건너뜀, r.n.오류, srv.getSavingsAll().goals.length]; }); console.log = log;
  eq(im, [[1, 0, 1, 1], [1, 0, 1, 2], [0, 1, 1, 2]], '목표 옮기기'); eq(JSON.stringify(tabs['은경저축'].rows), keepS, '목표를 넣어도 예금 줄은 그대로');
  srv.deleteSavingGoal(g1.id); eq(srv.getSavingsAll().goals.map(g => g.name), ['둘째'], '목표 삭제');
  srv.deleteSaving('11'); eq([srv.getSavingsAll().savings.length, srv.getSavingsAll().rolls.length], [1, 0], '삭제는 기록까지');
  // 화면은 중도해지 칸을 보여 주지도 보내지도 않는다
  ['portfolio.html', 'm.html'].forEach(f => { if (/early_|중도 ?해지 ?(이율|금액|금리)/.test(fs.readFileSync(path.join(root, f), 'utf8'))) bad(f + ' 에 중도해지 칸이 남아 있다'); });
}

// 매매로 들고난 돈(계좌 그래프 예수금, 2026-12-28) — 가짜 값
{
  const px = { AA: { '2026-10-02': 100, '2026-12-01': 200 } }, P = (quantity, avg_price) => ({ quantity, avg_price });
  const t = (w, got, amt, chk) => { if (!got || Math.abs(got.amt - amt) > 1e-6 || !!got.chk !== chk) bad(`tradeCash ${w}: ${JSON.stringify(got)} ≠ ${amt}`); };
  t('매수 = 원금 변화', Calc.tradeCash('AA', P(10, 90), 20, 95, '2026-10-02', px, 200), -1000, false);
  t('평단 정정이 섞인 매수 = 늘어난 수량×그날 종가', Calc.tradeCash('AA', P(10, 200), 12, 150, '2026-10-02', px, 200), -200, false);
  t('매도 = 판 날 종가(지금 시세 아님)', Calc.tradeCash('AA', P(10, 90), 4, 90, '2026-10-03', px, 200), 600, false);
  t('종가 기록이 멀면 지금 시세', Calc.tradeCash('AA', P(10, 90), 4, 90, '2026-10-20', px, 210), 1260, false);
  t('처음 나타난 종목은 확인 대상', Calc.tradeCash('AA', null, 10, 100, '2026-10-02', px, 200), -1000, true);
  t('전량 매도는 확인 대상', Calc.tradeCash('AA', P(10, 90), 0, 90, '2026-10-02', px, 200), 1000, true);
  t('현금 줄은 넣고 뺀 돈', Calc.tradeCash('CASH-KRW', P(1, 500), 1, 300, '2026-10-02', px, 0), 200, true);
  if (Calc.tradeCash('AA', P(10, 90), 10, 95, '2026-10-02', px, 200)) bad('tradeCash: 평단만 고친 것은 매매가 아니다');
}

// ② 화면 파일 구조
['portfolio.html', 'm.html'].forEach(f => {
  const src = fs.readFileSync(path.join(root, f), 'utf8');
  if (!/<script src="calc\.js(\?v=\d+)?"><\/script>/.test(src)) bad(`${f} 가 calc.js 를 불러오지 않는다`);
  if (/payMonthsOf *=|function payMonthsOf|vals\.slice\(-3\)/.test(src)) bad(`${f} 에 투영 계산식이 다시 생겼다 — calc.js 로 옮길 것`);
});
['portfolio.html', 'm.html', 'tools/ipad-deck/deck_asset.js'].forEach(f => { if (!/Calc\.tradeCash\(/.test(fs.readFileSync(path.join(root, f), 'utf8'))) bad(f + ' 가 매매 금액을 calc.js tradeCash 로 계산하지 않는다'); });
const pub = fs.readFileSync(path.join(root, 'dist_notice.html'), 'utf8');
if (/calc\.js/.test(pub)) bad('dist_notice.html(공개 페이지)가 calc.js 를 부른다 — 공개 주소엔 이 파일이 없다');

console.log(fail ? `실패 ${fail}건` : '✅ 계산 검사 통과');
process.exit(fail ? 1 : 0);
