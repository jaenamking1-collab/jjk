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
  // 2028년은 천문연 달력(astro.kasi.re.kr calendarData?year=2028)에서 옮겼다(2026-12-27). 2027년 6월쯤 2028년 월력요항이 나오면 대조할 것.
  const HOLIDAYS = {
    '2026-1-1':'신정',      '2026-2-16':'설날',    '2026-2-17':'설날',   '2026-2-18':'설날',
    '2026-3-2':'삼일절(대체)', '2026-5-1':'근로자의날', '2026-5-5':'어린이날',
    '2026-5-25':'부처님오신날(대체)', '2026-6-3':'지방선거일', '2026-6-6':'현충일',
    '2026-7-17':'제헌절',   '2026-8-17':'광복절(대체)',
    '2026-9-24':'추석',     '2026-9-25':'추석',    '2026-9-26':'추석',
    '2026-10-5':'개천절(대체)', '2026-10-9':'한글날', '2026-12-25':'성탄절', '2026-12-31':'연말휴장',
    '2027-1-1':'신정',      '2027-2-6':'설날',     '2027-2-8':'설날',    '2027-2-9':'설날(대체)',
    '2027-3-1':'삼일절',    '2027-5-3':'노동절(대체)', '2027-5-5':'어린이날', '2027-5-13':'부처님오신날',
    '2027-6-6':'현충일',    '2027-7-19':'제헌절(대체)', '2027-8-16':'광복절(대체)',
    '2027-9-14':'추석',     '2027-9-15':'추석',    '2027-9-16':'추석',
    '2027-10-4':'개천절(대체)', '2027-10-11':'한글날(대체)', '2027-12-25':'성탄절',
    '2027-12-27':'성탄절(대체)', '2027-12-31':'연말휴장',
    '2028-1-1':'신정',      '2028-1-26':'설날',    '2028-1-27':'설날',   '2028-1-28':'설날',
    '2028-3-1':'삼일절',    '2028-4-12':'국회의원선거일', '2028-5-1':'노동절', '2028-5-2':'부처님오신날', '2028-5-5':'어린이날',
    '2028-6-6':'현충일',    '2028-7-17':'제헌절',  '2028-8-15':'광복절',
    '2028-10-2':'추석',     '2028-10-3':'추석',    '2028-10-4':'추석',   '2028-10-5':'개천절(대체)', '2028-10-9':'한글날',
    '2028-12-25':'성탄절',  '2028-12-29':'연말휴장'
  };
  const US_EX = { JEPQ:'1~3일', SPYI:'16~22일', AGNC:'27~31일' };   // 야후 배당락일 최근 8회 실측(2026-09-27, Code.gs _fixCyclesOnce)
  const CYC_COLOR = { '월초':['#fdba74','#7c2d12'], '월중':['#a5f3fc','#155e75'], '월말':['#c4b5fd','#4c1d95'] };
  const offDay = d => d.getDay() === 0 || d.getDay() === 6 || !!HOLIDAYS[d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate()];
  const bankOff = d => offDay(d) && (d.getDay() % 6 === 0 || HOLIDAYS[d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate()] !== '연말휴장');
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

  // 매매 한 건에 들고난 돈(그 종목 통화, 매수 −, 매도 +) — PC·폰·버튼판 계좌 그래프 공용(2026-12-28).
  // 성적표 rollScorecard 의 step 과 같은 규칙이다. 한쪽을 고치면 같이 고친다.
  //   매수 = 원금(수량×평단) 변화. 단 평단 정정이 섞여 한 주당 값이 그날 종가와 30% 넘게 다르거나 0 이하면 늘어난 수량 × 그날 종가.
  //   매도 = 줄어든 수량 × 판 날 종가. 종가 기록이 앞뒤 5일 안에 없을 때만 지금 시세(없으면 평단).
  // dayPx = getPriceDaily 의 items({티커: {날짜: 종가}}). chk = 다시 등록한 기록일 수 있어 평가액 변화로 확인할 것(처음 나타난 종목·전량 매도·펀드/현금 줄).
  const pxOnDay = (dayPx, ticker, date) => {
    const m = (dayPx || {})[ticker]; if (!m) return 0;
    const d0 = new Date(date).getTime(); let best = 0, gap = Infinity;
    Object.keys(m).sort().forEach(k => { const g = Math.abs(new Date(k).getTime() - d0); if (g < gap) { gap = g; best = m[k]; } });
    return gap <= 5 * 86400000 ? best : 0;
  };
  function tradeCash(ticker, prev, q, a, date, dayPx, curPx) {
    const pq = prev ? +prev.quantity || 0 : 0, pa = prev ? +prev.avg_price || 0 : 0, book = q * a - pq * pa;
    if (/^(F|B|D|CASH)-/i.test(ticker)) return book ? { amt: -book, kind: book > 0 ? 'buy' : 'sell', chk: true } : null;
    if (q === pq) return null;
    const px = pxOnDay(dayPx, ticker, date);
    if (q < pq) return { amt: (pq - q) * (px || curPx || pa), kind: 'sell', chk: !q };
    const dq = q - pq, fix = book <= 0 || (px && Math.abs(book / dq / px - 1) > 0.3);
    return { amt: -(fix ? dq * (px || curPx || a) : book), kind: 'buy', chk: !prev };
  }

  // ── 은경 저축(회전식 예금) — PC·폰 공용 (2026-12-27, docs/superpowers/specs/2026-12-27-savings-rollover-design.md) ──
  // 회전식 = 계약은 3년인데 1년마다 이자가 확정되고 금리가 바뀌는 예금. 회전일마다 기록(은경저축회전 탭)이 한 줄씩 쌓인다.
  // 기록의 '적용 금리'는 **그날부터 새로 적용되는** 금리다. '세전 이자'는 그날 끝난 기간의 이자다.
  // paid_date = 이자가 실제로 들어온 날(과세일). 연도 합산만 이 날을 쓰고(비면 회전일), 회차·다음 회전일·알림은 회전일(date)을 쓴다.
  // ⛔ 회전일 계산(svAdd·rollDates)은 Code.gs 의 _svAdd·_svRollDates 와 같아야 한다(calc_test 가 대조한다).
  const SV_LIMIT = 20000000;   // 금융소득종합과세 기준(이자+배당, 세전)
  const svN = v => { const n = parseFloat(String(v == null ? '' : v).replace(/[,%\s]/g, '')); return isFinite(n) ? n : null; };
  // 없는 날짜(2월 31일)는 빈칸으로 본다
  const svDay = v => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v == null ? '' : v).trim()); return m && +m[1] >= 2000 && +m[2] >= 1 && +m[2] <= 12 && +m[3] >= 1 && svAdd(m[0], 0) === m[0] ? m[0] : ''; };
  const svMs = d => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10));
  const svGap = (a, b) => Math.round((svMs(b) - svMs(a)) / 86400000);   // a → b 일수
  // 말일 가입은 그 달 말일로 맞춘다(1/31 + 1개월 = 2/28). 늘 처음 날짜에서 세어야 28일로 굳지 않는다.
  function svAdd(d, months) {
    const t = +d.slice(0, 4) * 12 + (+d.slice(5, 7) - 1) + months, y = Math.floor(t / 12), m = t - y * 12;
    const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
    return y + '-' + String(m + 1).padStart(2, '0') + '-' + String(Math.min(+d.slice(8, 10), last)).padStart(2, '0');
  }
  const svTax = g => { const a = Math.floor(g * 14 / 100 / 10) * 10; return a + Math.floor(a / 10 / 10) * 10; };   // 소득세 14% + 그 10% 지방세, 각각 10원 미만 버림
  // 세후 → 세전. 은행이 세후 입금액만 알려 줄 때. 버림 때문에 ÷0.846 은 몇 원 어긋나 원 단위로 되짚는다.
  function svGross(net) {
    const n = Math.round(net);
    if (!(n > 0)) return 0;
    const mid = n / 0.846;   // 같은 세후가 되는 세전이 둘일 수 있다(버림이 바뀌는 자리) → 0.846 으로 나눈 값에 가까운 쪽
    let best = 0;
    for (let g = Math.max(n, Math.floor(mid) - 40), end = g + 80; g < end; g++) if (g - svTax(g) === n && (!best || Math.abs(g - mid) < Math.abs(best - mid))) best = g;
    return best || Math.round(mid);
  }
  function svInterest(p, rate, months, days, simple) {
    const r = rate / 100, v = p * (simple ? r * months / 12 : Math.pow(1 + r / 12, months) - 1);
    return Math.floor(v + (days ? (p + v) * r * days / 365 : 0) + 1e-6);
  }
  // 받은 이자 → 연 이율(월복리는 달마다, 단리는 그대로). 세후 금액만 알 때 금리를 되짚어 보여 준다
  const svRateOf = (p, gross, months, simple) => p > 0 && gross > 0 && months > 0 ? (simple ? gross / p / months * 12 : (Math.pow(1 + gross / p, 1 / months) - 1) * 12) * 100 : null;
  // 첫 회전 기록 전까지의 금리. 회전식은 회전마다 금리가 바뀌므로 가입 때 적은 만기이율·만기금액을 쓰지 않는다(2026-12-27 사용자)
  const svRate0 = s => svN(svRolling(s) ? s.now_rate : s.mat_rate);
  // 회전 기록이 예정일과 며칠 어긋나도(휴일) 같은 회차로 본다
  const svTol = roll => Math.min(46, Math.floor(roll * 30 / 2) - 1);
  // 만기가 회전일에서 며칠 안쪽으로 밀린 것(긴 연휴)만 같은 회차다. 그보다 벌어지면 회전 뒤 며칠을 더 맡기는 것이라 따로 센다
  const svNearEnd = roll => Math.min(10, svTol(roll));
  const svRolling = s => String(s.kind || '').indexOf('회전식') === 0;
  const svRoll = s => { const n = Math.round(svN(s.roll_months) || 0); return n > 0 ? n : 12; };

  // 회전 예정일 [시작, 회전1, 회전2, …] — 가입일이 있으면 거기서 앞으로, 없으면 만기날짜에서 거꾸로 센다.
  // 시작 = 지금 원금이 들어간 날. 가입일이 없으면 '이 예금을 앱에 적은 날(또는 첫 회전 기록)' 바로 앞의 회전일로 본다. 적은 날도 없으면 오늘.
  function rollDates(s, recs, until, today = new Date().toISOString().slice(0, 10)) {
    const roll = svRoll(s), tol = svTol(roll), join = svDay(s.join_date), mat = svDay(s.mat_date), open = s.final_state === '미확인';
    const out = [];
    if (mat && !open) until = mat;   // 최종 만기를 아는 예금은 끝까지 센다
    if (join) {
      for (let k = 0; k < 600; k++) { const d = svAdd(join, roll * k); if (d > until) break; out.push(d); }
    } else if (mat) {
      let ref = svDay(s.created_at) || today;
      (recs || []).forEach(r => { const d = svDay(r.date); if (d && r.type === '회전' && svGap(ref, d) - tol < 0) ref = new Date(svMs(d) - tol * 86400000).toISOString().slice(0, 10); });
      let k = 0;
      while (k < 600 && svAdd(mat, -roll * k) > ref) k++;
      for (; k > -600; k--) { const d = svAdd(mat, -roll * k); if (d > until) break; out.push(d); }
    }
    // 최종 만기를 넘지 않는다. 만기 바로 앞(휴일로 며칠 밀린 것)은 만기와 같은 회차다.
    return mat && !open ? out.filter((d, i) => !i || svGap(d, mat) > svNearEnd(roll)) : out;
  }

  // 한 가지 가정(회전식인가, 세금을 언제 떼나)으로 끝까지 계산한다.
  function svRun(s, recs, rolling, atRoll, until, today) {
    const mat = svDay(s.mat_date), open = rolling && s.final_state === '미확인', payout = s.int_pay === '통장으로 받음', simple = s.int_kind === '단리';
    const ended = s.status === '종료' ? (svDay(s.end_date) || mat) : '', roll = svRoll(s), tol = svTol(roll), near = svNearEnd(roll);
    const used = new Set(), ev = [];
    let start = svDay(s.join_date);
    if (rolling) {
      const ds = rollDates(s, recs, until, today);
      start = ds[0] || '';
      ds.slice(1).forEach(d => ev.push({ date: d, type: '회전', months: roll, days: 0 }));
    }
    if (mat && !open) {
      const e = { date: mat, type: '만기' }, from = ev.length ? ev[ev.length - 1].date : start;
      const late = rolling && from ? svGap(svAdd(from, roll), mat) : -1;
      if (late >= 0 && late <= near) { e.months = roll; e.days = 0; }
      else if (from && from < mat) { let n = 0; while (svAdd(from, n + 1) <= mat) n++; e.months = n; e.days = svGap(svAdd(from, n), mat); }
      ev.push(e);
    }
    // 기록 붙이기: 가장 가까운 회차 하나에만. 만기·해지 기록은 그 예금의 끝이다.
    const close = recs.filter(r => r.type !== '회전' && svDay(r.date)).sort((a, b) => a.date < b.date ? 1 : -1)[0];
    const endAt = close ? svDay(close.date) : ended;
    let list = endAt ? ev.filter(e => e.type === '회전' && svGap(e.date, endAt) > (close ? near : -1)) : ev.slice();
    // 한 회차에 기록이 둘이면 확인한 것, 그다음 예정일에 가까운 것이 갖는다(Code.gs 회전 알림과 같은 기준)
    const far = (r, l) => Math.min(9999, ...l.map(d => Math.abs(svGap(d, svDay(r.date))))), due = list.map(e => e.date), slots = list.filter(e => e.type === '회전').map(e => e.date), est = r => r.state === '확인' ? 0 : 1;
    recs.filter(r => r.type === '회전' && svDay(r.date)).sort((a, b) => est(a) - est(b) || far(a, due) - far(b, due) || (a.date < b.date ? -1 : 1)).forEach(r => {
      // 만기에 더 가까운 기록은 만기 것이다(만기 직전 회전을 만기일로 옮기지 않는다)
      const d = svDay(r.date), toEnd = Math.min(...list.filter(e => e.type === '만기' && !e.rec).map(e => Math.abs(svGap(e.date, d))));
      const hit = list.filter(e => e.type === '회전' && !used.has(e) && Math.abs(svGap(e.date, d)) <= Math.min(tol, toEnd))
        .sort((a, b) => Math.abs(svGap(a.date, d)) - Math.abs(svGap(b.date, d)))[0];
      // 마지막 회차를 회전으로 적어 둔 것(예정이든 확인이든)은 만기 한 건으로 본다 — 따로 두면 같은 이자를 두 번 센다. 금액·날짜는 기록을 따른다(최종 만기와 며칠 달라도)
      // 자리를 뺏긴 예정 기록이 만기로 넘어가지는 않는다
      const lost = !hit && r.state !== '확인' && far(r, slots) <= Math.min(tol, toEnd);
      const fin = hit || endAt || lost ? null : list.filter(e => e.type === '만기' && !e.rec && Math.abs(svGap(e.date, d)) <= (rolling ? tol : r.state === '확인' ? 0 : -1))[0];
      if (hit) { used.add(hit); hit.rec = r; hit.date = d; }
      else if (fin) { fin.rec = r; fin.date = d; }
      else if (r.state === '확인') list.push({ date: d, type: '회전', rec: r });   // 확인한 기록은 예정에 없어도 버리지 않는다
    });
    if (endAt) list.push(close ? { date: endAt, type: close.type, rec: close } : { date: endAt, type: mat && endAt >= mat ? '만기' : '해지' });
    list.sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : 0);

    let p = svN(s.principal) || 0, rate = svRate0(s), deferred = 0;
    list.forEach(e => {
      const r = e.rec || {}, sure = r.state === '확인', last = e.type !== '회전', all = sure && !(last && r.type === '회전');   // all = 만기 기록이라 미룬 이자까지 다 든 금액. 회전으로 적은 만기는 그 회차 이자뿐이다
      e.before = p; e.rate = rate; e.state = sure ? '확인' : '추정';
      let g = svN(r.gross);
      if (g == null && last && !rolling && !close && svN(s.mat_amount) && e.date === mat) g = svGross(svN(s.mat_amount) - p);
      if (g == null && p && rate != null && e.months != null) g = svInterest(p, rate, e.months, e.days, simple);
      e.gross = g;   // null = 계산할 자료가 없다
      e.gotRate = e.months ? svRateOf(p, g, e.months + (e.days || 0) / 30.4, simple) : null;
      const recTax = svN(r.tax);
      const taxed = last || payout || (sure && recTax != null ? recTax > 0 : atRoll);
      e.taxable = g == null ? null : !taxed ? 0 : last && !all ? g + deferred : g;
      e.tax = !taxed || g == null ? 0 : recTax != null && (all || (e.taxable === g && recTax > 0)) ? recTax : svTax(e.taxable);
      e.net = g == null ? null : (last ? e.taxable : g) - e.tax;
      if (g != null) {
        if (taxed && !last) p = payout ? p : p + g - e.tax;
        else if (!last) { p += g; deferred += g; }
      }
      e.after = p;
      if (svN(r.rate) != null) rate = svN(r.rate);
      e.newRate = last ? null : rate;
      e.paid = svDay(r.paid_date) || e.date;
    });
    return list;
  }

  // 예금 한 개 → 화면에 쓸 값. today·until 은 'YYYY-MM-DD'. years = { 2026: {lo, hi, open(확인 전 건수)} }
  function savingPlan(s, allRecs, today, until) {
    const recs = (allRecs || []).filter(r => String(r.saving_id) === String(s.id));
    const unsure = !svRolling(s) && s.kind !== '만기형', mat = svDay(s.mat_date), ended = s.status === '종료';
    // 세금 시점: 정해 둔 값 → 통장 수령(늘 그때 뗀다) → 확인한 기록에 세금이 있었는지 → 그래도 모르면 둘 다 계산
    const seen = recs.filter(r => r.type === '회전' && r.state === '확인' && svN(r.tax) != null).map(r => svN(r.tax) > 0);
    const modes = s.int_pay === '통장으로 받음' || s.tax_when === '회전 때' ? [true] : s.tax_when === '해지 때' ? [false]
      : seen.length ? [seen[seen.length - 1]] : [true, false];
    const runs = [];
    if (!svRolling(s)) runs.push(svRun(s, recs, false, true, until, today));
    if (svRolling(s) || unsure) modes.forEach(m => runs.push(svRun(s, recs, true, m, until, today)));
    // 연도별: 과세되는 날(e.paid)의 해에 세전으로 센다. 가정이 둘이면 각각 세어 작은 쪽·큰 쪽. done = 이미 과세, rest = 앞으로
    const isDone = e => e.paid <= today || e.state === '확인';
    const years = {}, sums = runs.map(ev => {
      const o = {};
      ev.forEach(e => {
        const y = +e.paid.slice(0, 4), c = o[y] = o[y] || { v: 0, done: 0, open: 0 };
        c.v += e.taxable || 0; if (isDone(e)) c.done += e.taxable || 0;
        if (e.state !== '확인' && (e.taxable || e.gross == null)) c.open++;
      });
      return o;
    });
    sums.forEach(o => Object.keys(o).forEach(y => { years[y] = {}; }));
    Object.keys(years).forEach(y => {
      const of = f => sums.map(o => o[y] ? f(o[y]) : 0), lo = f => Math.min(...of(f)), hi = f => Math.max(...of(f));
      years[y] = { lo: lo(c => c.v), hi: hi(c => c.v), doneLo: lo(c => c.done), doneHi: hi(c => c.done), restLo: lo(c => c.v - c.done), restHi: hi(c => c.v - c.done), open: hi(c => c.open) };
    });
    const events = runs[0] || [], rollEv = svRolling(s) ? events.filter(e => e.type === '회전' && e.date >= today && e.state !== '확인')[0] : null;
    const finalDate = s.final_state === '미확인' && svRolling(s) ? '' : mat;
    const fin = finalDate ? (events.filter(e => e.type !== '회전').pop() || {}).date || finalDate : '';
    const next = ended || !svRolling(s) ? '' : rollEv ? rollEv.date : fin >= today ? fin : '';
    // 이자를 해지·만기에 한꺼번에 받는 예금은 지난 회전에 들어온 돈이 없으니 확인할 것도 없다(웰컴, 2026-12-27)
    const late = modes.length === 1 && !modes[0];
    const due = ended ? [] : events.filter(e => (e.date <= today || e.paid <= today) && e.state !== '확인' && !(late && e.type === '회전'));   // 회전일보다 먼저 들어온 이자도 바로 확인할 수 있다
    const nextEv = next ? rollEv || events.filter(e => e.type !== '회전').pop() : null;   // 다음 회전일(마지막 회차면 만기)에 받을 이자
    const gone = events.filter(e => e.type === '회전' && (e.date <= today || e.state === '확인')).pop();   // 지금 금리 = 마지막으로 지난 회전에서 정해진 금리
    return {
      rateNow: gone ? gone.newRate : svRate0(s), rateRec: gone && gone.rec ? gone.rec : null,
      roll: nextEv && nextEv.type === '회전' ? next : '',   // 화면의 '다음 회전일'. 회전식인데 비면 회전이 끝나 만기만 남은 것
      rolling: svRolling(s), unsure, ended, taxUnknown: modes.length > 1 && !ended && (svRolling(s) || unsure),
      events, runs, isDone, years, next, final: finalDate, finalUnknown: svRolling(s) && s.final_state === '미확인',
      due, late, nextEv: nextEv || (!svRolling(s) && !unsure && !ended ? events[events.length - 1] : null), nextNet: nextEv ? nextEv.net : null,
      sortDate: next || '9999',   // 회전일 가까운 순. 지난 회전 확인은 배지·알림판이 알린다
      missing: !events.length || events.some(e => e.gross == null),   // 이자를 계산할 자료가 모자란다
    };
  }

  // 📢 만기 알림: 반년(183일) 안에 만기·회전이 오거나 만기가 지난 보유 예금. level 1 = 한 달, 2 = 석 달, 3 = 여섯 달, 0 = 지남
  function svAlerts(plans, today) {
    return plans.filter(({ p }) => !p.ended).map(({ s, p }) => {
      const date = p.rolling ? p.next || p.final : p.final;
      if (!date) return null;
      const days = svGap(today, date), type = p.roll ? '회전' : '만기';
      return days > 183 ? null : { s, date, days, type, level: days < 0 ? 0 : days <= 30 ? 1 : days <= 91 ? 2 : 3, text: svWhen(date, days) };
    }).filter(Boolean).sort((a, b) => a.days - b.days);
  }
  const svWhen = (d, days) => +d.slice(5, 7) + '/' + +d.slice(8, 10) + ' · ' + (days < 0 ? -days + '일 지남' : days ? days + '일 남음' : '오늘');
  const svTo = (s, e) => e.type !== '회전' || s.int_pay === '통장으로 받음' ? '통장으로' : s.int_pay === '원금에 합침' ? '원금으로' : '';
  // 이자 입금 예정: 오늘부터 5일 안에 들어올 이자(2026-12-27 사용자). 이자를 해지 때 한꺼번에 받는 예금의 회전은 들어오는 돈이 없어 뺀다. net 은 세후 예상(자료가 모자라면 null). to = 받는 방식: 만기·통장 수령은 '통장으로', 원금에 합치면 '원금으로', 안 적혀 있으면 빈칸(단정하지 않는다)
  function svIncoming(plans, today) {
    return plans.filter(({ p }) => !p.ended).flatMap(({ s, p }) => p.events.filter(e => e.state !== '확인' && !(p.late && e.type === '회전')).map(e => ({ s, date: e.paid, days: svGap(today, e.paid), level: 'i', net: e.net, to: svTo(s, e) })))
      .filter(x => x.days >= 0 && x.days <= 5).map(x => ({ ...x, text: svWhen(x.date, x.days) + (x.to && ' · ' + x.to) })).sort((a, b) => a.days - b.days);
  }
  // 📢 공지 묶음(PC·폰 공용): 만기 / 회전만기 / 이자 입금 예정. 빈 묶음은 뺀다
  function svNews(plans, today) {
    const al = svAlerts(plans, today);
    return [['만기', al.filter(a => a.type === '만기')], ['회전만기', al.filter(a => a.type === '회전')], ['이자 입금 예정', svIncoming(plans, today)]].filter(g => g[1].length).map(([name, list]) => ({ name, list }));
  }

  // 목표(기한까지 줄 돈) — 기한 안에 최종 만기가 되는 보유 예금의 원금 + 따로 둔 현금 - 필요한 돈 (2026-12-27 사용자)
  // 기한이 주말·휴일이면 앞 영업일까지로 센다. HOLIDAYS 에 없는 해(2029~)는 주말만 걸러진다.
  // '연말휴장'은 증시만 쉬고 은행은 여는 날이라 여기서는 쉬는 날로 세지 않는다(2026-12-27).
  // 회전식도 최종 만기일로 본다. 만기일·원금을 모르면 합치지 않고 unknown 으로, 종료한 예금은 '끝난돈'이 현금인 것만 원금을 더한다(kept, 이미 현금이라 기한은 안 본다).
  function svGoal(g, plans) {
    const date = svDay(g.date), amount = svN(g.amount), cash = svN(g.cash) || 0;
    const o = { g, date, amount, cash, kept: 0, keptList: [], ok: !!date && amount > 0, due: date, moved: false, items: [], late: [], unknown: [], sum: 0, left: null, reach: null, net: cash, netMiss: false };
    if (!o.ok) return o;
    const d = new Date(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10));
    while (bankOff(d)) d.setDate(d.getDate() - 1);
    o.due = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    o.moved = o.due !== date;
    plans.filter(({ s, p }) => p.ended && s.end_use === '현금').forEach(({ s }) => { const v = svN(s.principal) || 0; o.kept += v; o.keptList.push({ s, v }); });
    o.net += o.kept;
    plans.filter(({ p }) => !p.ended).forEach(({ s, p }) => {
      const v = svN(s.principal);
      if (!p.final || !(v > 0)) { o.unknown.push(s); return; }
      // 만기 때 통장에 들어올 돈(세후). 세금 떼는 때를 모르면 작은 쪽, 이자를 모르면 원금만
      const pays = p.runs.map(ev => ev.filter(e => e.type !== '회전').pop()).map(e => e && e.gross != null ? e.before + e.gross - e.tax : null);
      const known = pays.length && pays.every(x => x != null);
      let m = 0; while (m < 600 && svAdd(p.final, m + 1) <= o.due) m++;   // 만기 뒤 기한까지 다시 맡길 수 있는 달 수
      (p.final <= o.due ? o.items : o.late).push({ s, date: p.final, v, net: known ? Math.min(...pays) : v, known, months: m,
        kind: p.unsure ? '종류 확인' : p.rolling ? '회전식' : '만기형', roll: p.roll });
    });
    [o.items, o.late].forEach(l => l.sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    let cum = cash + o.kept;
    if (cum >= amount) o.reach = { date: '', s: null };   // 현금만으로 이미 된다
    o.items.forEach(i => {
      o.sum += i.v; cum += i.v; i.cum = cum; o.net += i.net;
      if (!i.known) o.netMiss = true;
      if (!o.reach && cum >= amount) { o.reach = { date: i.date, s: i.s }; i.reach = true; }
    });
    o.left = cum - amount;
    return o;
  }

  // 해 넘김: 아직 확인 안 된 이자가 다른 해에 들어오면 두 해의 남은 금액이 어떻게 바뀌나(하나씩 따로 셈한다)
  // 1/1~1/5 예정 → 은행이 며칠 먼저 넣으면 전년. 12/25~12/31 만기 → 새해에 찾으면 다음 해. warn = 그 때문에 새로 2천만 원을 넘는다
  function svShifts(plans, year) {
    const out = [];
    plans.filter(({ p }) => !p.ended).forEach(({ s, p }) => {
      const at = {};
      p.runs.forEach(ev => ev.forEach(e => {
        if (e.state === '확인' || !(e.taxable > 0) || (e.rec && svDay(e.rec.paid_date))) return;
        const y = +e.paid.slice(0, 4), md = e.paid.slice(5), early = md <= '01-05', late = e.type !== '회전' && md >= '12-25';
        if (!early && !late) return;
        const x = at[e.paid] = at[e.paid] || { s, date: e.paid, early, from: y, to: early ? y - 1 : y + 1, v: 0 };
        x.v = Math.max(x.v, e.taxable);
      }));
      out.push(...Object.values(at));
    });
    return out.map(x => { const a = year(x.from), b = year(x.to); return { ...x, fromLeft: a.leftLo + x.v, toLeft: b.leftLo - x.v, warn: b.leftLo >= 0 && b.leftLo - x.v < 0 }; })
      .sort((a, b) => b.warn - a.warn || a.toLeft - b.toLeft);
  }

  // 종료할 때 그 돈을 어떻게 했는지 안 적은 예금. 이 칸이 생기기 전에 끝난 것은 묻지 않는다
  const SV_ASK_FROM = '2026-12-28';
  const svAskUse = s => s.status === '종료' && !s.end_use && svDay(s.end_date) >= SV_ASK_FROM;

  // 전체 → 연도별 이자·과세 배당·합계·남은 금액. divs = [{year, amount, state}], goals = [{id, name, date, amount, cash, memo}]
  function savingsSummary(list, recs, divs, today, goals) {
    // 최종 만기를 아는 예금의 마지막 해까지 본다. 그 뒤 두 달은 '전년 말에 먼저 들어온 1월 회전' 때문에 더 센다
    const y0 = +today.slice(0, 4), last = Math.min(y0 + 10, Math.max(y0 + 1, ...list.map(s => s.status === '종료' ? 0 : +svDay(s.mat_date).slice(0, 4))));
    const until = svAdd(last + '-12-31', 2);
    const plans = list.map(s => ({ s, p: savingPlan(s, recs, today, until) }));
    // 날짜순 목록. 같은 예금·같은 날은 한 줄. 누적은 예금마다 가정별로 따로 쌓아 작은 쪽·큰 쪽을 더한다 → 마지막 누적 = 연도 합계
    const itemsOf = y => {
      const rows = {}, cum = plans.map(({ p }) => p.runs.map(() => 0)), tot = f => cum.reduce((a, c) => a + (c.length ? f(...c) : 0), 0);
      plans.forEach(({ s, p }, i) => p.runs.forEach((ev, k) => ev.forEach(e => {
        if (+e.paid.slice(0, 4) !== y || !(e.taxable || e.gross == null)) return;
        const r = rows[e.paid + '|' + i] = rows[e.paid + '|' + i] || { s, i, date: e.paid, type: e.type, v: p.runs.map(() => 0), open: false, miss: false, done: true };
        r.v[k] += e.taxable || 0;
        if (e.state !== '확인') r.open = true; if (e.gross == null) r.miss = true; if (!p.isDone(e)) r.done = false;
      })));
      return Object.values(rows).sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : a.i - b.i).map(r => {
        r.v.forEach((v, k) => { cum[r.i][k] += v; });
        return { s: r.s, unsure: plans[r.i].p.unsure, date: r.date, type: r.type, open: r.open, miss: r.miss, done: r.done, lo: Math.min(...r.v), hi: Math.max(...r.v), cumLo: tot(Math.min), cumHi: tot(Math.max) };
      });
    };
    const year = y => {
      const o = { year: y, lo: 0, hi: 0, doneLo: 0, doneHi: 0, restLo: 0, restHi: 0, open: 0, div: null, divState: '', items: itemsOf(y) };
      plans.forEach(({ p }) => { const c = p.years[y]; if (c) ['lo', 'hi', 'doneLo', 'doneHi', 'restLo', 'restHi', 'open'].forEach(k => { o[k] += c[k]; }); });
      const d = (divs || []).filter(x => +x.year === y)[0];
      if (d && svN(d.amount) != null) { o.div = svN(d.amount); o.divState = d.state || '추정'; if (o.divState !== '확인') o.open++; }
      o.sumLo = o.lo + (o.div || 0); o.sumHi = o.hi + (o.div || 0);
      o.leftLo = SV_LIMIT - o.sumHi; o.leftHi = SV_LIMIT - o.sumLo;
      o.over = o.sumLo > SV_LIMIT ? 2 : o.sumHi > SV_LIMIT ? 1 : 0;   // 2 = 넘는다, 1 = 넘을 수 있다
      return o;
    };
    // 위에 늘 보이는 해 = 올해·내년(1~5월에는 종합소득세 신고 전이라 지난해도). 나머지 해는 more
    const all = [];
    for (let y = y0 - 1; y <= last; y++) { const o = year(y); if (y >= y0 || o.hi || o.div) all.push(o); }
    const main = o => o.year === y0 || o.year === y0 + 1 || (o.year < y0 && +today.slice(5, 7) <= 5);
    return { plans, years: all.filter(main), more: all.filter(o => !main(o)), y0, until, missing: plans.filter(x => x.p.missing).map(x => x.s), alerts: svAlerts(plans, today), news: svNews(plans, today), goals: (goals || []).map(g => svGoal(g, plans)),
      shifts: svShifts(plans, year).filter(x => all.some(o => o.year === x.from) && all.some(o => o.year === x.to)), askUse: list.filter(svAskUse) };
  }
  const savings = { LIMIT: SV_LIMIT, num: svN, day: svDay, gap: svGap, add: svAdd, tax: svTax, gross: svGross, interest: svInterest, rateOf: svRateOf, rollDates, plan: savingPlan, summary: savingsSummary };

  return { realPl, divKrw, costKrw, holding, investValue, projectAnnual, projectMonths, goalRun, toPayMonth, recover, perfFlag, cleanupGroup, cleanupSort, distScheds, sellTiming, HOLIDAYS,
           SCORECARD_ASOF, SCORECARD_LATE_PAID, tradeCash, savings };
})();
if (typeof module !== 'undefined') module.exports = Calc;   // node tools/calc_test.js 용
