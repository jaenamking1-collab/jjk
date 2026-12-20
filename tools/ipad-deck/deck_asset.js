// 버튼판 자산 탭 계산 — 앱(portfolio.html)과 **같은 calc.js** 로, 앱과 같은 순서로 계산한다.
// 입력(stdin): 백엔드 getDeck 응답 {accounts, holdings, dividends, prices, rate}
// 출력(stdout): 화면에 쓸 숫자만. 금액이 들어 있으니 로그·저장소에 남기지 않는다.
//   대시보드 loadDashboard  → goal(분배 목표), stats, month(월별 분배금 12칸)
//   포트폴리오 renderAccountStats → total(총 평가), owners(재남·은경), accounts(계좌별)
const Calc = require('../../calc.js');

let raw = '';
process.stdin.on('data', c => raw += c);
process.stdin.on('end', () => {
  const d = JSON.parse(raw);
  const rate = d.rate || 1450;
  const holdings = d.holdings || [], divs = d.dividends || [], accounts = d.accounts || [];
  const year = new Date().getFullYear();
  const up = t => (t || '').toString().trim().toUpperCase();

  // ── 대시보드(loadDashboard) ──
  const dashPrice = {};
  Object.keys(d.prices || {}).forEach(t => { dashPrice[up(t)] = d.prices[t]; });
  let costAll = 0, valued = 0, valuedCost = 0;
  holdings.forEach(h => {
    const qty = parseFloat(h.quantity) || 0, avg = parseFloat(h.avg_price) || 0;
    const costK = Calc.costKrw(h, rate);
    costAll += costK;
    const p = dashPrice[up(h.ticker)];
    const cur = (p && parseFloat(p.current)) ? parseFloat(p.current) : avg;
    valued += h.currency === 'USD' ? cur * qty * rate : cur * qty;
    valuedCost += costK;
  });
  const { proj, actual } = Calc.projectMonths(holdings, divs, year, rate);
  const annualProj = proj.reduce((a, b) => a + b, 0), annualActual = actual.reduce((a, b) => a + b, 0);
  const monthlyAvg = annualProj / 12, GOAL = 10000000;
  const T = new Date('2029-02-28'), S = new Date('2024-01-01'), now = new Date();
  const totalDays = Math.ceil((T - S) / 864e5), passed = Math.ceil((now - S) / 864e5), remain = Math.ceil((T - now) / 864e5);

  // ── 포트폴리오 탭(renderAccountStats) ──
  const pm = {};
  Object.keys(d.prices || {}).forEach(t => { const c = parseFloat(d.prices[t].current); if (c) pm[up(t)] = c; });
  const owners = { 재남: { invest: 0, value: 0 }, 은경: { invest: 0, value: 0 } };
  let tInv = 0, tVal = 0;
  const accs = accounts.map(a => {
    const h = holdings.filter(x => x.account_id === a.id);
    const r = Calc.investValue(h, pm, rate);
    tInv += r.invest; tVal += r.value;
    const owner = (a.name || '').includes('재남') ? '재남' : (a.name || '').includes('은경') ? '은경' : '';
    if (owner) { owners[owner].invest += r.invest; owners[owner].value += r.value; }
    return { name: a.name, owner, invest: Math.round(r.invest), value: Math.round(r.value), noPrice: r.noPrice.length };
  }).filter(a => a.invest || a.value);

  process.stdout.write(JSON.stringify({
    year,
    goal: { monthly: Math.round(monthlyAvg), goal: GOAL, pct: monthlyAvg / GOAL * 100, gap: Math.round(GOAL - monthlyAvg),
            dday: remain, timePct: Math.min(Math.max(passed / totalDays * 100, 0), 100) },
    stats: { cost: Math.round(costAll), value: Math.round(valued), pl: Math.round(valued - valuedCost),
             plPct: valuedCost ? (valued - valuedCost) / valuedCost * 100 : 0,
             annualActual: Math.round(annualActual), annualProj: Math.round(annualProj),
             yield: costAll ? annualProj / costAll * 100 : 0, priced: Object.keys(dashPrice).length },
    month: { proj: proj.map(Math.round), actual: actual.map(Math.round) },
    total: { invest: Math.round(tInv), value: Math.round(tVal) },
    owners: Object.keys(owners).map(k => ({ name: k, invest: Math.round(owners[k].invest), value: Math.round(owners[k].value) })),
    accounts: accs
  }));
});
