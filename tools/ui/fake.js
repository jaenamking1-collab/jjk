// 화면 점검용 가짜 자료 — 금액·수량은 전부 지어낸 값이다. 실제 자료를 넣지 말 것(공개 저장소).
// 분배 일정·공지만 이미 공개된 dist_snapshot.txt 를 쓴다.
const fs = require('fs'), path = require('path');
module.exports = function (root, nowIso) {
  const snap = JSON.parse(fs.readFileSync(path.join(__dirname, '../../dist_snapshot.txt'), 'utf8'));
  const now = new Date(nowIso), Y = now.getFullYear(), M = now.getMonth() + 1;
  let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const acc = [['a1', '재남 키움 일반', '일반'], ['a2', '은경 키움', '일반'], ['a3', '재남 IRP', 'IRP'], ['a4', '재남 ISA', 'ISA'], ['a5', '은경 연금저축', '연금저축'], ['a6', '은경 IRP', 'IRP']]
    .map(r => ({ id: r[0], name: r[1], type: r[2], broker: '키움' }));
  const pool = [];
  Object.values(snap.dist).forEach(d => { const it = (d.items || []).filter(i => !i.hist); pool.push(...it.slice(0, 6)); });
  const H = []; let id = 1;
  pool.slice(0, 36).forEach((p, i) => H.push({ id: 'h' + id++, account_id: acc[i % 6].id, ticker: p.ticker, name: p.name, avg_price: 9000 + Math.round(rnd() * 4000), quantity: 10 + Math.round(rnd() * 300), currency: 'KRW', div_cycle: (p.cycle || '월말') + '|커버드콜' }));
  [['JEPQ', 'JEPQ', 55, 12, 'USD', '월초|커버드콜'], ['O', 'Realty Income', 57, 8, 'USD', '월중|리츠'], ['088260', '이리츠코크렙', 5000, 30, 'KRW', '반기배당|리츠'], ['005380', '현대차', 200000, 3, 'KRW', '분기배당|주식'], ['152100', '판 종목', 100, 0, 'KRW', '월말|지수']]
    .forEach((r, i) => H.push({ id: 'h' + id++, account_id: acc[i % 2].id, ticker: r[0], name: r[1], avg_price: r[2], quantity: r[3], currency: r[4], div_cycle: r[5] }));
  H.forEach(h => { h.created_at = (Y - 1) + '-01-01'; h.krw_cost = 0; });
  const D = []; let n = 1;
  for (let y = Y - 2; y <= Y; y++) for (let m = 1; m <= (y === Y ? M - 1 : 12); m++) H.forEach((h, i) => {
    if (/반기|분기/.test(h.div_cycle) && m % 6) return;
    D.push({ id: n++, holding_id: h.id, year: y, month: m, amount: h.currency === 'USD' ? 4.5 + i % 3 : 1000 + (i * 137 + m * 31) % 9000, currency: h.currency, rate: h.currency === 'USD' ? 1400 : '' });
  });
  const day = k => new Date(now - k * 864e5 + 324e5).toISOString().slice(0, 10);
  const plog = [], price = {}, daily = {}, hlog = [];
  for (let i = 120; i >= 0; i--) acc.forEach((x, j) => plog.push({ date: day(i), datetime: day(i) + ' 16:00', time: '16:00', account_id: x.id, account_name: x.name, invested: 1e6 * (j + 1), value: 1e6 * (j + 1) + (120 - i) * 900 + Math.round(Math.sin(i / 5) * 20000), pl: 0, rate: 0 }));
  plog.forEach(p => { p.pl = p.value - p.invested; p.rate = p.pl / p.invested * 100; });
  H.forEach((h, i) => {
    price[h.ticker] = Array.from({ length: 30 }, (_, k) => Math.round(h.avg_price * (1 + Math.sin((k + i) / 4) * 0.05)));
    daily[h.ticker] = {}; for (let k = 90; k >= 0; k--) daily[h.ticker][day(k)] = Math.round(h.avg_price * (1 + Math.sin((k + i) / 9) * 0.05));
    hlog.push({ date: day(110) + ' 08:30:00', holding_id: h.id, account_id: h.account_id, ticker: h.ticker, name: h.name, quantity: h.quantity, avg_price: h.avg_price, currency: h.currency, kind: '기준' });
  });
  const months = []; for (let k = 14; k >= 1; k--) { const d = new Date(Y, M - 1 - k, 1); months.push({ ym: d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'), close: 10000 - k * 20, dist: 100 }); }
  const perf = H.filter(h => h.quantity && h.currency === 'KRW').slice(0, 30).map((h, i) => ({ ticker: h.ticker, name: h.name, gen: ['1세대', '2세대', '3세대', '커버드콜 아님'][i % 4], genType: '', score: i % 9 === 8 ? null : 30 + (i * 7) % 65, prevScore: 45, grade: ['경고', '주의', '보통', '양호', '매우양호'][i % 5], opinion: '예시 의견입니다', young: i % 9 === 8, basisYm: months[13].ym, m1: 0.03 - i / 200, m2: 1.01, m3: -0.01, window: 12, hist: [40, 45, 50, 48, 52].map((s, k) => ({ ym: months[9 + k].ym, score: s })), months }));
  const scr = pool.concat(pool).slice(0, 80).map((p, i) => ({ ticker: p.ticker, name: p.name, provider: p.name.split(' ')[0], category: ['미국주식', '국내주식', '채권', '리츠'][i % 4], baseIndex: '예시 지수', divRate: 4 + (i % 12), divPay: p.amount || 50, divPayDt: day(20).replace(/-/g, ''), price: 9000 + i * 10, change: (i % 7) - 3, wk: 0.5, mo: 1.2, yld1y: 8, expense: 0.3, aum: 1000 + i * 50, deviation: 0.05, buyInd: 1e8, buyFor: -2e7, buyOrg: 3e7, listedDate: '20230101', top5: [{ n: '예시', w: 10 }] }));
  const alerts = [{ row: 2, time: day(0) + ' 08:00', source: 'KODEX', kind: '공지변경', message: '예시 알림', level: '경고', status: '' }];
  const R = {
    getAccounts: acc, getHoldings: H, getStockList: H.map(h => ({ ticker: h.ticker, name: h.name })), getAlerts: { success: true, alerts }, getExchangeRate: { rate: 1400 },
    getLivePrices: { success: true, prices: Object.fromEntries(H.map((h, i) => [h.ticker, { current: +(h.avg_price * (0.93 + (i % 15) / 100)).toFixed(2), change: (i % 7) - 3 }])) },
    getSheetData: { success: true, items: H.map(h => ({ account: acc.find(a => a.id === h.account_id).name, ticker: h.ticker, name: h.name, quantity: h.quantity, avg_price: h.avg_price, current: h.avg_price, currency: h.currency, change: 1 })) },
    getPriceLog: { success: true, items: price }, getPriceDaily: { success: true, items: daily }, getPortfolioLog: { success: true, items: plog }, getHoldingLog: { success: true, items: hlog },
    getAccountSummary: acc.map((a, i) => ({ account_id: a.id, name: a.name, deposit: 1e6 * (i + 1), transfer: 0, buy: 1.2e6, sell: 2e5, realized: 1e4 * (i - 2), inkind: 0, div: 3e5, interest: 1000, div12: 2e5, tax: 2e4, cash: 5e4, cash_usd: i < 2 ? 12 : 0 })),
    getAccountFlows: acc.flatMap(a => [{ account_id: a.id, date: (Y - 1) + '-01-10', amount: -8e5 }, { account_id: a.id, date: (Y - 1) + '-06-10', amount: -2e5 }]), getExtDeposits: [],
    getSavings: [1, 2, 3].map(i => ({ id: 's' + i, name: '예시 적금 ' + i, principal: 1e6 * i, mat_rate: 3.5, mat_date: day(-60 * i), mat_amount: 1.03e6 * i, early_rate: 1, early_date: '', early_amount: '', created_at: '', memo: '', join_date: day(300) })),
    getCostBasis: {}, getNavMap: { success: true, navs: Object.fromEntries(H.map(h => [h.ticker, h.avg_price * 1.001])) },
    getPerfScores: { success: true, items: perf, meta: { lastOk: now.toISOString() }, staleHours: 2, nowYm: Y + '-' + String(M).padStart(2, '0'), builtAt: now.toISOString() },
    getTaxRates: [], getPensionPlan: { success: true, cfg: null }, getDistributionAll: { success: true, sources: snap.dist }, getDistributionMonth: { success: true, sources: {} },
    getEtfNoticesAll: { success: true, sources: snap.notices || {} }, getEtfScreener: { success: true, date: day(0), items: scr }, getDivSheetData: { success: true, items: [] }, getApt: { success: false },
    hitCounter: { success: true, today: 3, total: 100, wd: now.toISOString() }, getNoticeChanges: { success: true, items: [] },
  };
  return (a, q) => {
    if (a === 'getBootstrap') return { rate: 1400, accounts: acc, holdings: H, divsAll: D, stockList: R.getStockList, alerts: R.getAlerts };
    if (a === 'getDividends') return q.get('year') ? D.filter(d => String(d.year) === q.get('year')) : D;
    if (a === 'getDistribution') return snap.dist[q.get('source')] || { success: false };
    if (a === 'getEtfNotices') return (snap.notices || {})[q.get('source')] || { success: true, notices: [] };
    return R[a] || { success: true, items: [] };
  };
};
