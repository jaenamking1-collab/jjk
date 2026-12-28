// 버튼판 자산 탭 계산 — 앱(portfolio.html)과 **같은 calc.js** 로, 앱과 같은 순서로 계산한다.
// 입력(stdin): 백엔드 getDeck 응답 {accounts, holdings, dividends, prices, rate}
// 출력(stdout): 화면에 쓸 숫자만. 금액이 들어 있으니 로그·저장소에 남기지 않는다.
//   대시보드 loadDashboard  → goal(분배 목표), stats, month(월별 분배금 12칸)
//   포트폴리오 renderAccountStats → total(총 평가), owners(재남·은경), accounts(계좌별)
const Calc = require('../../calc.js');

let raw = '';
process.stdin.setEncoding('utf8');   // 조각(64KB)마다 따로 풀면 경계에 걸린 한글이 깨진다 — 2026-12-20 '은경 미래에셋 ISA' 줄이 딴 계좌가 돼 그날 그래프가 튐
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

  // ── 누적 수익률 그래프(앱 loadPlCash + renderPlChart 총합계, '일' 보기) ── full 자료가 있을 때만
  let pl = null;
  if (d.plLog && d.plLog.items && d.plLog.items.length) pl = plChart(d, rate, dashPrice, holdings, accounts, divs);
  if (pl) { pl.head = Math.round(valued + pl.cashCum); delete pl.cashCum; }

  process.stdout.write(JSON.stringify({
    pl,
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


// 앱 portfolio.html loadPlCash() 를 그대로 옮긴 것(state·window 값만 인자로). 바꿀 땐 앱 쪽과 같이 바꾼다.
function iso(d) { d = String(d || ''); if (/^\d{4}-\d\d-\d\d/.test(d)) return d.slice(0, 10);
  const t = new Date(d); return isNaN(t) ? d : t.getFullYear() + '-' + String(t.getMonth() + 1).padStart(2, '0') + '-' + String(t.getDate()).padStart(2, '0'); }

function plCash(d, er, dashPrice, holdings, accounts, divs) {
  const START = Calc.SCORECARD_ASOF, LATE = Calc.SCORECARD_LATE_PAID;
  const hlog = d.holdingLog || {}, sum = d.accSummary || [], extDeps = d.extDeps || [], distM = d.distM || {}, dayPx = (d.dayPx && d.dayPx.items) || {};
  const krw = (v, cur, r) => cur === 'USD' ? v * (r || er) : v;
  const accName = {}; accounts.forEach(a => accName[a.id.toString()] = a.name);
  const px = {}; Object.entries(dashPrice).forEach(([t, it]) => { const v = parseFloat(it && it.current); if (v) px[t] = v; });
  const ev = {}; const add = (accId, date, amt, kind, chk) => { const n = accName[String(accId)]; if (n && amt) (ev[n] = ev[n] || []).push({ date, amt, kind, chk }); };
  const rows = ((hlog && hlog.items) || []).map(r => Object.assign({}, r, { day: iso(r.date) })).sort((a, b) => a.day < b.day ? -1 : a.day > b.day ? 1 : 0);
  const lastOf = {}; rows.forEach((r, i) => lastOf[r.holding_id + '|' + r.day] = i);
  const at = {}, tkOf = {};
  rows.filter((r, i) => lastOf[r.holding_id + '|' + r.day] === i).forEach(r => {
    const p = at[r.holding_id]; at[r.holding_id] = r; tkOf[r.holding_id] = String(r.ticker || '').trim().toUpperCase();
    if (r.day <= START || r.kind === 'base') return;
    const t = Calc.tradeCash(tkOf[r.holding_id], p, +r.quantity || 0, +r.avg_price || 0, r.day, dayPx, px[tkOf[r.holding_id]]);   // 규칙은 calc.js
    if (t) add(r.account_id, r.day, krw(t.amt, r.currency), t.kind, t.chk);
  });
  const dayVal = {};
  ((d.plLog && d.plLog.items) || []).forEach(it => { const n = it.account_name, dd = iso(it.date), sl = Number(it.slot) || 16;
    const o = (dayVal[n] = dayVal[n] || {}); if (!o[dd] || sl >= o[dd].sl) o[dd] = { v: +it.value || 0, sl }; });
  Object.keys(ev).forEach(n => {
    const byDay = {}; ev[n].forEach(e => { byDay[e.date] = (byDay[e.date] || 0) + e.amt; });
    const dv = dayVal[n] || {}, ds = Object.keys(dv).sort();
    const bad = new Set(Object.keys(byDay).filter(dd => {
      const prev = ds.filter(x => x < dd).pop(), cur = ds.filter(x => x <= dd).pop();
      if (!prev || !cur || cur === prev) return true;
      const moved = dv[cur].v - dv[prev].v, trade = -byDay[dd];
      return !(Math.sign(moved) === Math.sign(trade) && Math.abs(moved) >= 0.4 * Math.abs(trade));
    }));
    ev[n] = ev[n].filter(e => !(e.chk && bad.has(e.date)));
  });
  const lateTk = new Set();
  Object.values((distM && distM.sources) || {}).forEach(v => (v.items || []).forEach(it => {
    const t = String((it.sched || {})['기준일'] || '');
    const x = t.match(/\d{4}[.\-\/]\d{1,2}[.\-\/](\d{1,2})/) || t.match(/\d{1,2}월\s*(\d{1,2})일/) || t.match(/^\d{1,2}\/(\d{1,2})/);
    if (x && +x[1] > 20) lateTk.add(String(it.ticker || '').trim().toUpperCase());
  }));
  const now = new Date(), tdy = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0') + '-' + String(now.getDate()).padStart(2, '0');
  const hById = {}; holdings.forEach(h => hById[h.id.toString()] = h);
  divs.forEach(dv => {
    const amt = parseFloat(dv.amount) || 0; if (!amt) return;
    const h = hById[String(dv.holding_id)], accId = h ? h.account_id : (at[dv.holding_id] || {}).account_id;
    const tk = h ? String(h.ticker || '').trim().toUpperCase() : tkOf[dv.holding_id];
    const y = +dv.year, m = +dv.month, ym = y + '-' + String(m).padStart(2, '0');
    if (ym < START.slice(0, 7) || ym > tdy.slice(0, 7)) return;
    if (ym === START.slice(0, 7) && !lateTk.has(tk) && !LATE.has(dv.holding_id + '|' + ym)) return;
    const end = ym + '-' + String(new Date(y, m, 0).getDate()).padStart(2, '0');
    add(accId, end < tdy ? end : tdy, krw(amt, dv.currency, parseFloat(dv.rate)), 'div');
  });
  // 외부 입금(앱 extDepEvents 와 같은 이름 맞추기)
  const key = s => String(s || '').replace(/\s/g, ''), accs = accounts.map(a => ({ k: key(a.name), id: a.id.toString() }));
  const idOf = nm => { const k = key(nm), hit = accs.find(a => a.k === k); if (hit) return hit.id;
    const pre = accs.filter(a => a.k.startsWith(k)); return pre.length === 1 ? pre[0].id : null; };
  (Array.isArray(extDeps) ? extDeps : []).map(x => ({ acc: idOf(x.account), date: String(x.date).slice(0, 10), amt: +x.amount || 0 }))
    .filter(x => x.acc && x.amt && x.date > START).forEach(x => add(x.acc, x.date, x.amt, 'dep'));
  const startCash = {}; sum.forEach(s => { const n = accName[String(s.account_id)]; if (n) startCash[n] = (+s.cash || 0) + (+s.cash_usd || 0) * er; });
  // 현금 = 기준일 예수금 + 그 뒤 들고난 돈 = 지금 예수금(2026-12-28). 예수금을 빼고 매수만 빼면 총합계가 표보다 작아진다.
  // 계좌요약에 없는 새 계좌(IRP)는 현금이 CASH-* 종목(평가금 안)이라 따로 더하지 않는다(성적표 s.fresh 와 같다).
  if (Object.keys(startCash).length) Object.keys(ev).forEach(n => { if (!(n in startCash)) delete ev[n]; });
  Object.entries(startCash).forEach(([n, v]) => (ev[n] = ev[n] || []).push({ date: '0000-00-00', amt: v, kind: 'base' }));
  const info = {};
  Object.keys(ev).forEach(n => { info[n] = { cum: ev[n].reduce((t, e) => t + e.amt, 0) }; });
  return { ev, info };
}

// 앱 renderPlChart 의 총합계(일 보기): 계좌마다 그날 가장 늦은 기록 + 기준일 뒤 현금, 빠진 날은 직전 값으로 잇는다.
function plChart(d, er, dashPrice, holdings, accounts, divs) {
  const cash = plCash(d, er, dashPrice, holdings, accounts, divs), items = d.plLog.items;
  const byAcc = {};
  items.forEach(it => {
    const acc = it.account_name || it.account_id, k = iso(it.date), v = parseFloat(it.value) || 0, slot = Number(it.slot) || 16;
    if (!byAcc[acc]) byAcc[acc] = {};
    const prev = byAcc[acc][k];
    if (!prev || k > prev._d || (k === prev._d && slot > prev._slot)) byAcc[acc][k] = { v, _d: k, _slot: slot };
  });
  Object.keys(byAcc).forEach(acc => { const es = cash.ev[acc]; if (!es) return;
    Object.values(byAcc[acc]).forEach(c => { c.v += es.reduce((t, e) => t + (e.date <= c._d ? e.amt : 0), 0); }); });
  const allKeys = [...new Set(items.map(it => iso(it.date)))].sort()
    .filter(k => { const g = new Date(k + 'T00:00:00').getDay(); return g !== 0 && g !== 6; });
  const keys = allKeys;          // 전부 보낸다 — 아이패드에서 손가락으로 늘리고 줄이고 옮긴다(처음엔 최근 22일)
  const recent = allKeys.slice(-3), lastAll = allKeys[allKeys.length - 1], span = {};
  Object.keys(byAcc).forEach(a => { const ks = Object.keys(byAcc[a]).sort();
    span[a] = { first: ks[0], last: recent.some(k => byAcc[a][k]) ? lastAll : ks[ks.length - 1] }; });
  const est = [];
  const pts = keys.map(k => {
    let s = 0, e = false;
    for (const a of Object.keys(byAcc)) {
      if (k < span[a].first || k > span[a].last) continue;
      let c = byAcc[a][k];
      if (!c) { const pk = Object.keys(byAcc[a]).filter(x => x < k).sort().pop(); if (!pk) return null; c = byAcc[a][pk]; e = true; }
      s += c.v;
    }
    if (e) est.push(k);
    return Math.round(s);
  });
  let lastSlot = 0; Object.values(byAcc).forEach(m => { if (m[lastAll]) lastSlot = Math.max(lastSlot, m[lastAll]._slot || 16); });
  // 점검용(deck-check.yml, DECK_DEBUG=1 일 때만): 날짜·종류별 현금 합 — 화면엔 안 쓴다
  const dbg = process.env.DECK_DEBUG ? (() => { const o = {}; Object.values(cash.ev).forEach(es => es.forEach(e => { const k = e.date + '|' + e.kind; o[k] = (o[k] || 0) + e.amt; }));
    const acc = {}; Object.keys(byAcc).forEach(a => { acc[a] = {}; Object.keys(byAcc[a]).forEach(k => acc[a][k] = byAcc[a][k].v); });
    const ev = {}; Object.keys(cash.ev).forEach(a => ev[a] = cash.ev[a].map(e => e.date + '|' + e.kind + '|' + e.amt));
    return { cash: o, acc, ev }; })() : undefined;
  return { keys, pts, est, lastSlot, cashCum: Object.values(cash.info).reduce((t, x) => t + x.cum, 0), dbg };
}
