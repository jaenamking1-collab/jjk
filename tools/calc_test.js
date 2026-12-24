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

// ② 화면 파일 구조
['portfolio.html', 'm.html'].forEach(f => {
  const src = fs.readFileSync(path.join(root, f), 'utf8');
  if (!/<script src="calc\.js(\?v=\d+)?"><\/script>/.test(src)) bad(`${f} 가 calc.js 를 불러오지 않는다`);
  if (/payMonthsOf *=|function payMonthsOf|vals\.slice\(-3\)/.test(src)) bad(`${f} 에 투영 계산식이 다시 생겼다 — calc.js 로 옮길 것`);
});
const pub = fs.readFileSync(path.join(root, 'dist_notice.html'), 'utf8');
if (/calc\.js/.test(pub)) bad('dist_notice.html(공개 페이지)가 calc.js 를 부른다 — 공개 주소엔 이 파일이 없다');

console.log(fail ? `실패 ${fail}건` : '✅ 계산 검사 통과');
process.exit(fail ? 1 : 0);
