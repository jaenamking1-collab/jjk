// =====================================================================
//  계산 한 곳 — portfolio.html(PC)과 m.html(폰)이 같이 쓴다 (2026-10-12).
//  서버는 평가금액·손익을 주지 않는다. 브라우저가 여기서 계산한다.
//  예전엔 두 파일이 같은 식을 따로 갖고 있어, 한쪽만 고치면 숫자가 조용히 갈렸다.
//  ⛔ 여기를 고치면 `node tools/calc_test.js` 를 돌린다(Actions calc-test 도 돈다).
//  공개 분배금공지(dist_notice.html)는 이 파일을 쓰지 않는다 — .assetsignore 로 공개 주소에서도 뺐다.
// =====================================================================
const Calc = (() => {
  const toKrw = (v, cur, rate) => cur === 'USD' ? v * rate : v;
  const ALLM = [1,2,3,4,5,6,7,8,9,10,11,12];

  // 받은 분배금 → 원화. 저장된 '그때 환율'(dividends 시트 rate 칸)이 있으면 그걸 쓴다.
  // 없으면 지금 환율로 떨어진다(rate 칸이 생기기 전의 옛 기록). 지난 달 합계가 오늘 환율에
  // 따라 매일 달라지던 것을 막는 것이 목적이다.
  // ⚠️ '앞으로 받을 예상'(투영)에는 쓰지 않는다 — 그건 오늘 환율이 맞다.
  function divKrw(amt, cur, rowRate, er) {
    const a = parseFloat(amt) || 0;
    return cur === 'USD' ? a * (parseFloat(rowRate) || er) : a;
  }

  // 원금(원화). 달러 종목은 산 날 환율로 고정한 krw_cost(holdings J열)가 있으면 그걸 쓴다 — 오늘 환율을
  // 곱하면 30일 전에 산 것의 원금이 매일 바뀐다(2026-10-20 사용자). 없으면 예전처럼 오늘 환율.
  function costKrw(h, rate) {
    const k = parseFloat(h.krw_cost) || 0;
    if (h.currency === 'USD' && k > 0) return k;
    return toKrw((parseFloat(h.avg_price) || 0) * (parseFloat(h.quantity) || 0), h.currency, rate);
  }

  // 종목 하나. 현재가가 없으면 매수평균가로 대신 계산한다(=손익 0, isLive=false).
  function holding(h, priceMap, rate) {
    const qty = parseFloat(h.quantity) || 0;
    const avg = parseFloat(h.avg_price) || 0;
    const live = priceMap[(h.ticker || '').toString().trim().toUpperCase()];
    const price = live || avg;
    const invest = costKrw(h, rate);
    const value  = toKrw(price * qty, h.currency, rate);
    return { qty, avg, price, isLive: !!live, invest, value, pl: value - invest };
  }

  // 계좌 보유원금·평가금액. 국내(원화)와 해외(USD)를 **나눠서**도 돌려준다.
  // 왜: 증권사 앱은 '국내 잔고'와 '해외 잔고'를 다른 화면에 둔다. 합쳐서만 보여주니
  // 키움 화면과 우리 계좌 행이 안 맞아 보여 사용자가 틀린 줄 알았다(2026-09-21).
  // ⛔ 시세 없는 종목은 '본전'으로 보이므로 이름을 모아 화면에 밝힌다(noPrice).
  function investValue(hs, priceMap, rate) {
    let invest = 0, value = 0, investDom = 0, valueDom = 0, investOvs = 0, valueOvs = 0;
    const noPrice = [], noPriceDom = [], noPriceOvs = [];
    (hs || []).forEach(x => {
      const c = holding(x, priceMap, rate);
      invest += c.invest; value += c.value;
      if (!c.isLive && c.qty > 0) {
        const nm = x.name || x.ticker || '(이름없음)';
        noPrice.push(nm); (x.currency === 'USD' ? noPriceOvs : noPriceDom).push(nm);
      }
      if (x.currency === 'USD') { investOvs += c.invest; valueOvs += c.value; }
      else                      { investDom += c.invest; valueDom += c.value; }
    });
    return { invest, value, investDom, valueDom, investOvs, valueOvs, noPrice, noPriceDom, noPriceOvs };
  }

  // 분배금 기록 → { holding_id: { 연도: { 월: 금액 } } }, 그리고 행별 '그때 환율'
  function byHolding(dividends) {
    const byH = {}, divRate = {};
    (dividends || []).forEach(d => {
      const hid = d.holding_id, y = parseInt(d.year), m = parseInt(d.month);
      if (!hid || !y || !m) return;
      (byH[hid] = byH[hid] || {});
      (byH[hid][y] = byH[hid][y] || {});
      byH[hid][y][m] = parseFloat(d.amount) || 0;
      divRate[hid + '_' + y + '_' + m] = d.rate;
    });
    return { byH, divRate };
  }

  // 1회 예상액 = **최근 3회** 평균. 올해 전체 평균은 연중 추가 매수 전(수량 적던 때)의 작은 금액이
  // 끌어내려 월배당 48종목 합계가 월 ~75만원 낮게 잡혔다(2026-09-27 실측, 사용자 결정 A).
  // vals 는 월 오름차순(연도 넘어가면 연도 오름차순)이라 뒤에서 3개가 가장 최근이다.
  function perPayOf(byH, h, year) {
    const thisYear = (byH[h.id] && byH[h.id][year]) || {};
    let vals = Object.values(thisYear).filter(v => v > 0);
    if (!vals.length) vals = Object.values(byH[h.id] || {}).flatMap(o => Object.values(o)).filter(v => v > 0);
    const recent = vals.slice(-3);
    return { thisYear, vals, perPay: recent.length ? recent.reduce((a,b)=>a+b,0) / recent.length : 0 };
  }

  // 종목별 연간 분배금 투영(원화) — 계좌 표의 '환산분배율'·폰 종목 '환산 연분배금'이 쓴다.
  // 반환: { holding_id: 연 투영액(원) }. 대시보드(projectMonths)와 **같은 지급월 판정·같은 환산**이다.
  // 2026-10-12 이전엔 지급월을 '과거 전 연도 합집합'으로 세고 USD 를 달러 그대로 더해,
  // 밀린 반기 리츠는 대시보드와 연 예상이 달랐고 해외 줄 환산분배율이 1% 아래로 나왔다(사용자 결정: 둘 다 고침).
  function projectAnnual(holdings, dividends, year, rate) {
    return projectMonths(holdings, dividends, year, rate).perH;
  }

  // 월별 투영(대시보드·폰 대시보드). 반환 금액은 전부 원화.
  //   proj    확정+예상 12칸 (지금 보유 종목만 — 판 종목을 넣으면 과거 지급월이 앞으로도 들어오는 것처럼 부푼다)
  //   actual  입력 확정만 12칸 (판 종목의 올해 입력분도 더한다 — 실제로 받은 돈이다)
  //   who     그 달 투영에 뭐가 얼마나 들어갔나(막대 툴팁)
  //   runInfo 보유 종목별 최근 1회 분배금·연 지급 횟수(보유 기준 예상)
  function projectMonths(holdings, dividends, year, rate) {
    const { byH, divRate } = byHolding(dividends);
    // 지급월 판정. 예전엔 '과거 전 연도 지급월의 union'이라, 지급월이 해마다 밀리는
    // 반기 리츠(롯데리츠 3→4월, 코람코 2→3월)가 연 2회인데 3개월로 잡혀 특정 달이 부풀었다.
    // → 올해 실제 지급월 + 직전 연도 스케줄. 단 직전 월이 올해 월과 ±1개월 내면 '밀린 것'으로 보고 제외.
    const payMonthsOf = (h) => {
      const cyc = h.div_cycle || '';
      if (/월|주/.test(cyc)) return ALLM;
      const hist = byH[h.id] || {};
      const thisY = Object.keys(hist[year] || {}).map(Number).filter(Boolean);
      const priors = Object.keys(hist).map(Number).filter(y => y < year).sort((a,b)=>b-a);
      const ref = priors.length ? Object.keys(hist[priors[0]]).map(Number).filter(Boolean) : [];
      const merged = [...thisY];
      // ±1개월 드리프트만 병합. 2개월 이상 밀리는 경우는 드물어 무시.
      ref.forEach(m => { if (!thisY.some(a => Math.abs(a - m) <= 1)) merged.push(m); });
      const ms = [...new Set(merged)].sort((a,b)=>a-b);
      if (ms.length) return ms;
      if (/분기/.test(cyc)) return [3,6,9,12];
      if (/반기/.test(cyc)) return [6,12];
      return [];
    };
    const proj = Array(12).fill(0), actual = Array(12).fill(0);
    const who = Array.from({length:12}, () => []);
    const runInfo = [], perH = {};
    (holdings || []).forEach(h => {
      const cur = h.currency;
      perH[h.id] = 0;   // 판 종목은 앞으로 안 나온다
      const held = (parseFloat(h.quantity) || 0) > 0;
      const { thisYear, vals, perPay } = perPayOf(byH, h, year);
      if (held) runInfo.push({ h, perPayK: toKrw(perPay, cur, rate), lastK: vals.length ? toKrw(vals[vals.length - 1], cur, rate) : 0, n: payMonthsOf(h).length });
      (held ? payMonthsOf(h) : []).forEach(m => {
        const act = thisYear[m] || 0;
        // 확정(입력)분은 받은 달 환율, 예상분만 오늘 환율 — 같은 달이 actual 과 proj 에서 다르게 나오던 것 수정(2026-11-09)
        const amtK = act > 0 ? divKrw(act, cur, divRate[h.id + '_' + year + '_' + m], rate) : toKrw(perPay, cur, rate);
        proj[m-1] += amtK; perH[h.id] += amtK;
        who[m-1].push({ name: h.name || h.ticker, amt: amtK, est: !(act > 0) });
      });
      // 확정(입력)은 지급월 제한 없이 실제 입력된 모든 월을 합산 → 앱 월합계와 일치
      Object.entries(thisYear).forEach(([mm, a]) => {
        const v = parseFloat(a) || 0;
        if (v > 0) actual[parseInt(mm)-1] += divKrw(v, cur, divRate[h.id + '_' + year + '_' + mm], rate);
      });
    });
    return { proj, actual, who, runInfo, byH, divRate, perH, annual: proj.reduce((a,b)=>a+b,0) };
  }

  // 받은 달 기준으로 옮기기(2026-11-18 사용자). 앱 기본은 번 달(기준월)이고, 월말 분배금은 다음 달 초에 들어온다
  // (KODEX 10월 월말분 → 11/3 지급). 더리치·미래에셋 앱·세금(지급일 귀속)은 받은 달로 센다 — 그래프 전환 버튼용.
  // 분기·반기·월초·월중은 이미 받은 달에 입력돼 있어 그대로 둔다. 12월 월말분은 다음 해 1월로 간다.
  function toPayMonth(holdings, dividends) {
    const end = {};
    (holdings || []).forEach(h => { if (/^월말/.test(h.div_cycle || '')) end[h.id] = true; });
    return (dividends || []).map(d => {
      if (!end[d.holding_id]) return d;
      let y = parseInt(d.year), m = parseInt(d.month) + 1;
      if (m > 12) { m = 1; y++; }
      return Object.assign({}, d, { year: y, month: m });
    });
  }

  // 지금 보유 기준 월 예상(대시보드 목표 카드 아래 한 줄). runInfo 는 projectMonths 의 것.
  //   월배당은 최근 공시 좌당 분배금 × 수량(일반 계좌는 종목 원천징수율을 뺀 세후),
  //   나머지는 입력 기준 한 달 치(분기·반기는 12달로 나눔). base = 입력 기준 한 달 치 합.
  //   perUnit: { 티커: 좌당 분배금 }, accClass(acc) → '일반'|'ISA'|…, taxOf(name) → 세율
  function goalRun(runInfo, perUnit, accounts, accClass, taxOf) {
    let run = 0, base = 0, fromNotice = 0;
    const noData = [];
    (runInfo || []).forEach(({ h, perPayK, lastK, n }) => {
      const qty = parseFloat(h.quantity) || 0;
      let t = String(h.ticker || '').trim().toUpperCase();
      if (h.currency !== 'USD' && /^\d{1,5}$/.test(t)) t = t.padStart(6, '0');
      const monthly = /월|주/.test(h.div_cycle || '');
      const acc = (accounts || []).find(a => a.id === h.account_id);
      const net = acc && accClass(acc) === '일반' ? 1 - taxOf(h.name) : 1;
      const b = monthly ? lastK : (perPayK > 0 && n > 0 ? perPayK * n / 12 : 0);
      base += b;
      if (monthly && perUnit[t]) { run += qty * perUnit[t] * net; fromNotice++; }
      else if (b > 0) run += b;
      else noData.push((h.name || h.ticker) + (acc ? ' (' + acc.name + ')' : ''));
    });
    return { run, base, fromNotice, noData };
  }

  // 보유분 실질손익 = 평가손익 + 그 보유분이 받은 누적분배금(세후, 전 기간). % 는 총매수금액 대비(2026-12-10 사용자 확정).
  function realPl(pl, cum, invest) {
    const v = (pl || 0) + (cum || 0);
    return { v, pct: invest > 0 ? v / invest * 100 : null };
  }

  // 평가+분배: 손익 + 받은 분배금 전부(전 기간). 월 분배금 = 지난 3개월 합 ÷ 3(월배당) / 12개월 합 ÷ 12(그 밖), 이번 달 제외.
  // months = 마이너스일 때 그 월 분배금으로 본전까지 몇 달(0 = 계산 못 함).
  function recover(h, divsAll, pl, er, now) {
    now = now || new Date();
    const nowIdx = now.getFullYear() * 12 + now.getMonth();
    const monthly = /주배당|월/.test((h.div_cycle || '').split('|')[0]);
    let cum = 0, last3 = 0, last12 = 0;
    (divsAll || []).forEach(d => {
      if (d.holding_id !== h.id) return;
      const a = divKrw(d.amount, d.currency, d.rate, er), ago = nowIdx - (Number(d.year) * 12 + Number(d.month) - 1);
      cum += a;
      if (ago >= 1 && ago <= 3) last3 += a;
      if (ago >= 1 && ago <= 12) last12 += a;
    });
    const v = (pl || 0) + cum, per = monthly ? last3 / 3 : last12 / 12;
    return { v, cum, per, months: v < 0 && per > 0 ? Math.ceil(-v / per) : 0 };
  }

  // 정리 우선 순위(2026-12-11 사용자): 월별 성과에서 주의·교체가 나온 종목 중 '지금은 마이너스지만 분배금까지 치면
  // 본전을 넘은 것'을 맨 위로 — 손해 없이 먼저 정리하고 리밸런싱하려고.
  // perfFlag: 등급 주의·경고, 또는 분배 판정 교체 후보·제살깎기.
  function perfFlag(p) {
    if (!p) return false;
    const vd = (p.inc || p.cc || {}).verdict;
    return p.grade === '주의' || p.grade === '경고' || vd === '교체 후보' || vd === '제살깎기';
  }
  // r: { flag, pl, v, invest, months } → 1 정리 1순위(마이너스·본전 넘음) / 2 정리 가능(플러스) / 3 본전 대기 / 4 나머지
  function cleanupGroup(r) {
    if (!r.flag) return 4;
    if (r.v >= 0) return r.pl < 0 ? 1 : 2;
    return 3;
  }
  function cleanupSort(rows) {
    const pc = (x, inv) => inv > 0 ? x / inv : 0;
    return rows.map(r => Object.assign({}, r, { g: cleanupGroup(r) })).sort((a, b) => a.g - b.g
      || (a.g === 1 ? pc(b.v, b.invest) - pc(a.v, a.invest)
        : a.g === 2 ? pc(b.pl, b.invest) - pc(a.pl, a.invest)
        : a.g === 3 ? (a.months || 9999) - (b.months || 9999)
        : pc(a.v, a.invest) - pc(b.v, b.invest)));
  }

  // ── 언제 팔면 이번 분배금까지 받나 (정리 우선, 2026-12-24 사용자: "월중 월말 배당시기를 알려줘야 해") ──
  // 분배락일(= 기준일 직전 영업일)부터는 팔아도 그 회차 분배금을 받는다. 그 전날까지 팔면 못 받는다.
  // 공지(getDistributionAll)에 날짜가 있으면 그것, 없으면 규칙(월중 15일·월말 말일, 휴장이면 직전 영업일)으로 '예정'.
  // 규칙은 portfolio.html distPlanner 와 같다. 휴장일 표도 같은 표다(calc_test 가 서로 같은지 본다).
  const HOLIDAYS = {
    '2026-1-1':'신정',      '2026-2-16':'설날',    '2026-2-17':'설날',   '2026-2-18':'설날',
    '2026-3-2':'삼일절(대체)', '2026-5-1':'근로자의날', '2026-5-5':'어린이날',
    '2026-5-25':'부처님오신날(대체)', '2026-6-3':'지방선거일', '2026-6-6':'현충일',
    '2026-7-17':'제헌절',   '2026-8-17':'광복절(대체)',
    '2026-9-24':'추석',     '2026-9-25':'추석',    '2026-9-26':'추석',
    '2026-10-5':'개천절(대체)', '2026-10-9':'한글날', '2026-12-25':'성탄절', '2026-12-31':'연말휴장',
    '2027-1-1':'신정',      '2027-2-6':'설날',     '2027-2-8':'설날',    '2027-2-9':'설날(대체)',
    '2027-3-1':'삼일절',    '2027-5-5':'어린이날', '2027-5-13':'부처님오신날',
    '2027-6-6':'현충일',    '2027-7-19':'제헌절(대체)', '2027-8-16':'광복절(대체)',
    '2027-9-14':'추석',     '2027-9-15':'추석',    '2027-9-16':'추석',
    '2027-10-4':'개천절(대체)', '2027-10-11':'한글날(대체)', '2027-12-25':'성탄절',
    '2027-12-27':'성탄절(대체)', '2027-12-31':'연말휴장'
  };
  const US_EX = { JEPQ:'1~3일', SPYI:'16~22일', AGNC:'27~31일' };   // 야후 배당락일 최근 8회 실측(2026-09-27, Code.gs _fixCyclesOnce)
  const CYC_COLOR = { '월초':['#fdba74','#7c2d12'], '월중':['#a5f3fc','#155e75'], '월말':['#c4b5fd','#4c1d95'] };
  const offDay = d => d.getDay() === 0 || d.getDay() === 6 || !!HOLIDAYS[d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate()];
  function prevBiz(d) { const x = new Date(d); do { x.setDate(x.getDate() - 1); } while (offDay(x)); return x; }
  const tkKey = t => { t = String(t || '').trim().toUpperCase(); return /^\d{1,5}$/.test(t) ? t.padStart(6, '0') : t; };
  // getDistributionAll 의 sources → { 티커: [일정…] }
  function distScheds(sources) {
    const out = {};
    Object.values(sources || {}).forEach(src => ((src && src.items) || []).forEach(it => {
      const s = it.sched && Object.keys(it.sched).length ? it.sched : src.schedule;
      if (it.ticker && s) (out[tkKey(it.ticker)] = out[tkKey(it.ticker)] || []).push(s);
    }));
    return out;
  }
  function sellTiming(h, scheds, now) {
    now = now || new Date();
    const Y = now.getFullYear(), M = now.getMonth(), today = new Date(Y, M, now.getDate()), DAY = 86400000;
    const label = (h.div_cycle || '').split('|')[0], usd = h.currency === 'USD', tk = tkKey(h.ticker);
    const day = s => {   // '12월 15일'·'12/15' → 날짜. 연도가 없어 오늘과 가까운 해로 본다
      const m = String(s || '').match(/(\d{1,2})\s*[월\/.]\s*(\d{1,2})/);
      if (!m) return null;
      const mo = +m[1] - 1;
      return new Date(mo - M > 6 ? Y - 1 : M - mo > 6 ? Y + 1 : Y, mo, +m[2]);
    };
    const cycOf = b => b.getDate() <= 20 ? '월중' : '월말';
    const rounds = {};
    (usd ? [] : (scheds && scheds[tk]) || []).forEach(s => {
      const base = day(s['기준일']);
      if (base) rounds[base.getFullYear() + '-' + base.getMonth() + cycOf(base)] = { base, ex: day(s['분배락일']) || prevBiz(base), notice: true };
    });
    const latest = Object.values(rounds).sort((a, b) => b.base - a.base)[0];
    const cyc = latest && /^월/.test(label || '월') ? cycOf(latest.base) : label;   // 공지가 라벨보다 맞다
    if (!usd && (cyc === '월중' || cyc === '월말')) for (let i = -1; i <= 2; i++) {
      const base = cyc === '월중' ? new Date(Y, M + i, 15) : new Date(Y, M + i + 1, 0);
      const k = base.getFullYear() + '-' + base.getMonth() + cyc;
      while (offDay(base)) base.setDate(base.getDate() - 1);
      if (!rounds[k]) rounds[k] = { base, ex: prevBiz(base), notice: false };
    }
    const all = Object.values(rounds).sort((a, b) => a.ex - b.ex);
    const next = all.find(r => r.ex >= today), past = all.filter(r => r.ex < today).pop();
    const md = d => (d.getMonth() + 1) + '/' + d.getDate() + '(' + '일월화수목금토'[d.getDay()] + ')', mon = r => (r.base.getMonth() + 1) + '월분';
    const out = { cyc: cyc || '-', color: CYC_COLOR[cyc] || ['#eef2ff', '#4f46e5'], ex: next ? next.ex : null, now: false, main: '', sub: '' };
    if (past && today - past.ex <= 7 * DAY) {   // 막 지나 이번 분배금은 이미 내 것 — 지금이 팔 때
      out.now = true; out.main = '지금 팔아도 받음'; out.sub = mon(past) + ' 확정(락일 ' + md(past.ex) + ')' + (next ? ' · 다음 ' + md(next.ex) : '');
    } else if (next) {
      const left = Math.round((next.ex - today) / DAY);
      out.now = !left; out.main = (left ? md(next.ex) : '오늘') + '부터 팔기'; out.sub = mon(next) + ' 받음' + (left ? ' · ' + left + '일 뒤' : '') + (next.notice ? '' : ' · 예정');
    } else if (usd && US_EX[tk]) { out.main = '매달 ' + US_EX[tk] + '쯤 배당락'; out.sub = '정확한 날은 공시 확인'; }
    else if (cyc === '무배당') { out.main = '언제든'; out.sub = '배당 없음'; }
    else if (cyc === '주배당') { out.main = '매주 배당락'; out.sub = '정확한 날은 공시 확인'; }
    else { out.main = '날짜 모름'; out.sub = '배당락일 공시 확인'; }
    return out;
  }

  // 성적표·계좌 그래프의 기준일 — PC(portfolio.html)와 폰(m.html) 계좌 그래프가 같은 날을 쓰게 여기 하나만 둔다(2026-12-16).
  // ⚠️ 거래내역을 새로 받아 두 시트를 다시 만들면 이 날짜를 그 거래내역의 마지막 날로 바꾼다.
  const SCORECARD_ASOF = '2026-09-28';
  // 기준일 달(9월)분인데 기준일 **뒤**(9/29~30)에 들어온 것 — 운용사 일정이 없는 개별 주식·리츠라 월말 회차로 못 가린다.
  // 증권사 입금내역으로 확인해 '보유 id|기준월'로 적는다(2026-11-29: 은경 키움 현대차·은경 IRP 이리츠코크렙 9/30, 재남 키움 일반 SCHD 9/29 입금).
  const SCORECARD_LATE_PAID = new Set(['1780297010393|2026-09', '1790638790643|2026-09', '1780296953100|2026-09']);

  return { realPl, divKrw, costKrw, holding, investValue, projectAnnual, projectMonths, goalRun, toPayMonth, recover, perfFlag, cleanupGroup, cleanupSort, distScheds, sellTiming, HOLIDAYS,
           SCORECARD_ASOF, SCORECARD_LATE_PAID };
})();
if (typeof module !== 'undefined') module.exports = Calc;   // node tools/calc_test.js 용
