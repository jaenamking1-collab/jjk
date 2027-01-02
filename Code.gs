const SHEET_ID = '1iNlOU1YBRyJ6redmVoLDE4q6VfnWqL22s32IQHdSKN8';

// ── 접근 토큰 ─────────────────────────────
// Script 속성 'APP_TOKEN'에 값을 넣으면, 아래 PUBLIC_ACTIONS를 제외한 모든 요청은
// 올바른 token 파라미터가 있어야 통과한다(개인 계좌·보유·분배 데이터 보호).
// 속성이 비어 있으면(미설정) 전부 허용 → 재배포 전까지 기존 앱이 끊기지 않음(하위호환).
// getDistribution·getEtfNotices는 공개 분배금 페이지(프록시)가 쓰므로 토큰 없이 허용.
// getPricesCsv 는 외부 '주식상황' 시트가 IMPORTDATA 로 부른다. 시트 수식에 토큰을 박으면
// 그 시트가 공유되는 순간 토큰이 새고, 그러면 계좌·보유·분배금 **쓰기까지** 열린다.
// 여기로 나가는 건 보유 티커와 공개 시세뿐이고 수량·금액·계좌는 안 나가므로 공개가 더 안전하다
// (2026-09-11 소유자 확인).
const PUBLIC_ACTIONS = ['getDistribution', 'getDistributionAll', 'getDistributionMonth', 'getEtfNotices', 'getEtfNoticesAll', 'hitCounter', 'getPricesCsv', 'getNoticeChanges', 'sendFeedback'];
// 오답 잠금: 공개 저장소의 지난 기록에 옛 비밀번호가 남아 있어, 값을 하나씩 넣어보는
// 자동 시도를 막는다. 서로 다른 오답이 5개 쌓이면 5분간 개인 액션을 전부 막는다
// (그동안은 맞는 비밀번호도 막힌다 — 맞았는지 알려주는 것 자체가 힌트라서).
// 같은 오답의 반복은 세지 않는다: 앱이 낡은 토큰으로 여러 번 부르는 경우와 구분하기 위해서다.
const AUTH_MAX_FAIL = 5;        // 봐주는 오답 개수
const AUTH_LOCK_SEC = 300;      // 잠기는 시간
const AUTH_WINDOW_SEC = 600;    // 오답을 세는 기간
// 아이패드 버튼판(tools/ipad-deck) 자산 탭 — 읽기 한 가지(getDeck)만 되는 별도 열쇠(2026-12-20).
// 열쇠는 집 PC ~/.ipad_deck.json 에만 있고 여기엔 SHA-256 지문만 둔다(43글자 무작위라 지문으로 되찾을 수 없다).
// 이 열쇠로는 getDeck 말고 아무것도 안 된다 — 앱 열쇠(APP_TOKEN)와 따로다.
const DECK_KEY_SHA = '33734019b37a17952afa587a2e2db244317091901e8200419fdb9a83f1c5b670';
function _deckKeyOk(key) {
  if (!key) return false;
  const d = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(key), Utilities.Charset.UTF_8);
  return d.map(b => ('0' + (b & 255).toString(16)).slice(-2)).join('') === DECK_KEY_SHA;
}
// 버튼판이 앱과 같은 calc.js 로 총평가·계좌별·분배 목표·월별 분배금을 계산할 원자료(금액 계산은 PC 에서).
function getDeck(full) {
  const out = { accounts: getAccounts(), holdings: getHoldings(), dividends: getDividends(),
                prices: (getLivePrices() || {}).prices || {}, rate: fetchExchangeRate() };
  // full: 누적 수익률 그래프 자료(앱 loadPortfolioLog·loadPlCash 와 같은 것) — 시트 읽기뿐, 버튼판이 한 시간에 한 번만 부른다.
  // distM 9 = 계좌성적표 기준일(SCORECARD_ASOF 2026-09-28)의 달 — 기준일이 바뀌면 같이 바꾼다
  if (full) Object.assign(out, { plLog: getPortfolioLog(), holdingLog: getHoldingLog(), accSummary: getAccountSummary(),
                                 extDeps: getExtDeposits(), distM: getDistributionMonth(9), dayPx: getPriceDaily('2026-08-01') });
  return out;
}

function _authOk(action, token) {
  if (action === 'getDeck' && _deckKeyOk(token)) return true;
  if (PUBLIC_ACTIONS.indexOf(action) !== -1) return true;
  const secret = PropertiesService.getScriptProperties().getProperty('APP_TOKEN');
  if (!secret) return true;           // 미설정 시 허용(하위호환)
  const cache = CacheService.getScriptCache();
  if (cache.get('authLock')) return false;
  if (token === secret) { cache.removeAll(['authFail', 'authLastBad']); return true; }
  const bad = String(token || '').slice(0, 64);
  if (cache.get('authLastBad') === bad) return false;
  cache.put('authLastBad', bad, AUTH_WINDOW_SEC);
  const n = Number(cache.get('authFail') || 0) + 1;
  if (n >= AUTH_MAX_FAIL) { cache.put('authLock', '1', AUTH_LOCK_SEC); cache.remove('authFail'); }
  else cache.put('authFail', String(n), AUTH_WINDOW_SEC);
  return false;
}
// 공개 액션 안에서 '주인만 되는 옵션'(예: getDistribution force)을 가를 때 쓴다. 오답 잠금 횟수는 세지 않는다.
function _tokenValid(token) {
  const secret = PropertiesService.getScriptProperties().getProperty('APP_TOKEN');
  return !!secret && token === secret;
}
function _unauthorized() {
  const body = CacheService.getScriptCache().get('authLock')
    ? { error: 'unauthorized', locked: true, wait: AUTH_LOCK_SEC }
    : { error: 'unauthorized' };
  return ContentService.createTextOutput(JSON.stringify(body))
    .setMimeType(ContentService.MimeType.JSON);
}

// ── 유지보수 함수 실행 (runMaint) ─────────────────────────────
// 왜: 진단·복구 함수는 편집기에서 ▶ 눌러야만 돌아서, 매번 소유자에게 부탁하고 로그를
// 복사해 붙여넣어 달라고 해야 했다. 웹앱은 이미 소유자 권한으로 도니 여기서 부르면 된다.
//
// 안전장치 세 개:
//   1) PUBLIC_ACTIONS 에 **넣지 않는다** → APP_TOKEN 이 있어야 통과한다.
//   2) 아래 화이트리스트에 적힌 함수만 부른다. 이름을 파라미터로 받아 아무거나 부르면
//      토큰이 새는 순간 시트를 통째로 지우는 코드까지 돌 수 있다.
//   3) 쓰기를 하는 함수는 dry 기본값을 두지 않는다 — 대신 여기 목록에서 골라 담는다.
// ⚠️ resetAllTriggers 는 여기서 도는지 **확인되지 않았다.** 트리거 설치는 스코프 재승인이
//    필요할 수 있어 실패할 수 있다. 실패하면 종전대로 편집기에서 ▶ 눌러야 한다.
const MAINT_ALLOW = [
  '_tokenExpSet', '_tokenExpCheck',
  'importSavings', '_diagSavings',
  'addDivYear', '_diagPortfolioLog', '_diagPriceDaily', '_addSoldHoldings', '_divAmountCheck', '_divCheckOk', 'onRelayPush', '_diagTriggers', '_diagRisk', 'checkRiskAlerts', '_diagDistAlert', '_diagNoticeLag', '_diagOcr', '_diagOcrText', '_diagGoogleKey',
  '_testNoticeWindow', 'rebuildPortfolioLogDay', 'resetAllTriggers', 'seedLastNotices', '_probeTiger', '_probeTigerKind', '_testKakaoLink', 'clearDistCache', '_diagAssetSheet', 'pushTrendData', 'fixAssetSheet', 'markInputCells', 'clearOldYellowCells', '_probePrice', '_fixSpyiPoison', '_diagDist', '_diagDistRows', '_diagScorecard', 'importSheetBlocks', 'updateFundNav', 'fixIrpRows', 'importDividends', 'fixDivSheetIrp', '_healImportData', 'buildPerfScores', '_diagSheetBreak', '_fillRowFormulas', '_backfillIrp', 'sendKakaoMemo', '_diagScoreRoll', '_diagScoreWeek', '_diagAccDay', '_diagPlTotal', '_diagGoalDelta', '_diagDivColors', '_diagPensionStart', '_ppWithdrawNote', '_ppSetFundAmt', 'restoreDivCycleColors', 'applyDivFixes', 'autoFillIrpDivs', '_diagSnapSlots', '_diagDivRate', 'fillMissingDivCycles', 'fixWeeklyYieldFormula', 'hideSoldDivRows', '_diagIrpPrices', '_probeSeibro', '_diagTaxRates', 'refreshKodexTax', '_diagTaxFormula', '_diagExtDeposits', '_addExtDepSheet', 'checkDistNotices', '_noticeVsData', '_diagMaturityAlertTo', 'fixDivSheetTotals', '_divSheetVsApp', '_syncDivRates', 'syncDivYield', '_fillPastDivFromApp', 'setKrwCost', 'aptRefresh', '_molitKeyOnce', '_diagApt', '_aptHistory', '_aptGeoBackfill', '_exaoneKeyOnce', '_exaoneKeyDrop', '_exaoneTest', '_exaoneNoticeTest', '_exaoneTigerTest', '_exaoneFallbackTest', '_tigerAiFill', '_deleteNoticeEvents', '_tgReadBack', '_testMail', 'sendDuetMail', 'tabWatch', '_tabAlert', '_hotelKeyInit', '_hotelKeyPut', '_hotelAlertTest', '_diagHotel', '_diagHotelSrc', '_seedDistHist', 'setDivCycle', '_holdReport', '_diagTabIds', '_diagDivSpike', '_diagKind', '_diagDateOdd', '_dropDupDistRows'
];

function runMaint(name, arg) {
  if (MAINT_ALLOW.indexOf(name) === -1) {
    return { success: false, error: '허용되지 않은 함수: ' + name, allowed: MAINT_ALLOW };
  }
  const fn = globalThis[name];
  if (typeof fn !== 'function') return { success: false, error: '함수를 찾을 수 없음: ' + name };

  // console.log 를 가로채 실행 로그를 응답에 실어 보낸다. Cloud Logging 에도 그대로 남긴다.
  // ⚠️ Apps Script 의 console.log 는 **단순 대입으로 안 바뀐다.** 비엄격 모드라 예외도 안 나서
  // 조용히 실패하고 로그가 빈 채로 '성공'이 찍힌다(2026-09-12 첫 시도가 정확히 그랬다).
  // 그래서 ①대입 ②defineProperty ③console 객체 통째 교체 순으로 시도하고, **탐침 한 줄로 검증**한다.
  const lines = [];
  const orig = console.log;
  const wrap = function() {
    lines.push(Array.prototype.slice.call(arguments).join(' '));
    try { orig.apply(console, arguments); } catch (e) {}
  };
  let restore = null;
  try { console.log = wrap; if (console.log === wrap) restore = function() { console.log = orig; }; } catch (e) {}
  if (!restore) {
    try {
      Object.defineProperty(console, 'log', { value: wrap, writable: true, configurable: true });
      if (console.log === wrap) restore = function() {
        Object.defineProperty(console, 'log', { value: orig, writable: true, configurable: true });
      };
    } catch (e) {}
  }
  if (!restore) {
    try {
      const realConsole = console;
      globalThis.console = { log: wrap, info: wrap, warn: wrap, error: wrap };
      if (console.log === wrap) restore = function() { globalThis.console = realConsole; };
    } catch (e) {}
  }
  // 탐침: 실제로 lines 에 들어가는지 확인한다. 안 들어가면 로그가 빈 이유를 응답에 적어 보낸다.
  const before = lines.length;
  try { console.log('[runMaint] 로그 가로채기 확인'); } catch (e) {}
  const captured = lines.length > before;
  lines.length = 0;

  const t0 = Date.now();
  let out = null, err = null;
  try { out = fn(arg); } catch (e) { err = String((e && e.stack) || e); }
  if (restore) { try { restore(); } catch (e) {} }

  return {
    success: !err, error: err, ran: name, arg: arg || null,
    ms: Date.now() - t0,
    captured: captured,
    result: out === undefined ? null : out,
    log: captured ? lines
                  : ['⚠ console.log 을 가로채지 못했다 — 로그는 Apps Script 실행 기록(Cloud Logging)에만 있다.']
  };
}

function doGet(e) {
  if (!e || !e.parameter) return ContentService.createTextOutput('ok');
  const _t0 = Date.now();   // t=1 이면 서버 실행 시간(ms)을 _ms 로 붙인다 — 느림이 서버 일인지 줄서기인지 가르는 용(2026-10-22)
  const action = e.parameter.action;
  if (!_authOk(action, e.parameter.token)) return _unauthorized();
  // 별도 프로젝트 '백엔드감시'(watchdog/)가 30분마다 wd=1 을 붙여 부른다 → 감시의 생존 표시(hitCounter 의 wd)
  if (e.parameter.wd === '1') try { PropertiesService.getScriptProperties().setProperty('WATCHDOG_AT', new Date().toISOString()); } catch (_) {}
  let result;
  try {
    switch(action) {
      case 'getBootstrap':    result = getBootstrap(e.parameter.year); break;
      case 'getAccounts':     result = getAccounts(); break;
      case 'getHoldings':     result = getHoldings(e.parameter.account_id); break;
      case 'getDividends':    result = getDividends(e.parameter.year, e.parameter.account_id); break;
      case 'getCostBasis':    result = getCostBasis(e.parameter.year); break;
      case 'getAccountSummary': result = getAccountSummary(); break;
      case 'getAccountFlows': result = getAccountFlows(); break;
      case 'getExtDeposits':  result = getExtDeposits(); break;
      case 'getHoldingLog': result = getHoldingLog(); break;
      case 'getSavings':      result = getSavings(); break;
      case 'getSavingsAll':   result = getSavingsAll(); break;
      case 'maturityAlertPreview': result = previewMaturityAlerts(); break;
      case 'getExchangeRate': result = { rate: fetchExchangeRate() }; break;
      case 'getStockInfo':    result = getStockInfo(e.parameter.ticker, e.parameter.currency); break;
      case 'getStockList':    result = getStockList(); break;
      case 'getStockPrice':   result = getStockPrice(e.parameter.ticker, e.parameter.currency); break;
      case 'getLivePrices':   result = getLivePrices(); break;
      case 'getDeck':         result = getDeck(e.parameter.full); break;
      // ⚠️ 유일하게 JSON 이 아닌 응답이다. 아래 공통 처리가 JSON.stringify 로 감싸버리면
      // IMPORTDATA 가 못 읽으므로 **여기서 바로 반환한다.**
      case 'getPricesCsv':
        return ContentService.createTextOutput(getPricesCsv(e.parameter.tickers))
                             .setMimeType(ContentService.MimeType.CSV);
      case 'getStockHistory': result = getStockHistory(e.parameter.ticker, e.parameter.currency, e.parameter.days); break;
      case 'getEtfNotices':   result = getEtfNotices(e.parameter.source); break;
      case 'getEtfNoticesAll': result = getEtfNoticesAll(); break;
      case 'getNoticeChanges': result = getNoticeChanges(); break;
      case 'sendFeedback':    result = sendFeedback(e.parameter.msg); break;
      // 공개 페이지 방문자 카운터: bump='1'이면 +1, 아니면 현재 값만 반환.
      // 누적(VISIT_COUNT)과 오늘(VISIT_TODAY, 날짜는 VISIT_TODAY_DATE로 판별해 자정에 리셋)을 함께 반환.
      case 'hitCounter': {
        const _p = PropertiesService.getScriptProperties();
        const _today = Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd');
        let _n = parseInt(_p.getProperty('VISIT_COUNT') || '0', 10);
        let _t = parseInt(_p.getProperty('VISIT_TODAY') || '0', 10);
        if (_p.getProperty('VISIT_TODAY_DATE') !== _today) _t = 0; // 날짜 바뀌면 오늘 카운트 리셋
        if (e.parameter.bump === '1') {
          _n += 1; _t += 1;
          _p.setProperties({ VISIT_COUNT: String(_n), VISIT_TODAY: String(_t), VISIT_TODAY_DATE: _today });
        } else if (_p.getProperty('VISIT_TODAY_DATE') !== _today) {
          _p.setProperties({ VISIT_TODAY: '0', VISIT_TODAY_DATE: _today }); // 표시만 해도 리셋은 저장
        }
        result = { count: _n, today: _t, wd: _p.getProperty('WATCHDOG_AT') || '' };
        break;
      }
      case 'getSheetData':    result = getSheetData(e.parameter.force === '1'); break;
      case 'getPriceLog':     result = getPriceLog(); break;
      case 'getPriceDaily':   result = getPriceDaily(e.parameter.from); break;
      case 'getEtfScreener':  result = getEtfScreener(); break;
      case 'getNavMap':       result = getNavMap(); break;
      case 'getPerfScores':   result = getPerfScores(); break;
      // force(강제 재수집)는 토큰이 맞을 때만. 공개 페이지는 프록시를 거치지 않고 여기를 바로 부르므로
      // 프록시의 force 제거로는 못 막는다 — 공개 요청은 저장된 결과만 받는다(2026-11-09 검토).
      case 'getDistribution': result = getDistribution(e.parameter.source, e.parameter.force === '1' && _tokenValid(e.parameter.token)); break;
      case 'getDistributionAll': result = getDistributionAll(); break;
      case 'getDistributionMonth': result = getDistributionMonth(e.parameter.m); break;
      case 'getDivSheetData': result = getDivSheetData(e.parameter.year); break;
      case 'getPortfolioLog': result = getPortfolioLog(); break;
      case 'getPensionPlan':  result = getPensionPlan(); break;
      case 'getAlerts':       result = getAlerts(e.parameter.limit ? parseInt(e.parameter.limit) : 30); break;
      case 'checkAlerts':     result = checkAndLogAlerts(); break;
      case 'markAlertRead':   result = markAlertRead(parseInt(e.parameter.row)); break;
      // 유지보수 함수 실행. 토큰 필요(PUBLIC_ACTIONS 에 없다) + 화이트리스트만.
      case 'runMaint':        result = runMaint(e.parameter.fn, e.parameter.arg); break;
      case 'getTaxRates':     result = getTaxRates(); break;   // 토큰 필요 — 보유 종목명이 드러난다
      case 'getApt':          result = getApt(true); break;    // 아파트 실거래(앱 '아파트 시세' 탭) — 비밀번호 필요
      default: result = { error: 'Unknown action' };
    }
  } catch(err) {
    result = { error: err.toString() };
  }
  if (e.parameter.t === '1' && result && typeof result === 'object' && !Array.isArray(result)) result._ms = Date.now() - _t0;
  const output = ContentService.createTextOutput(JSON.stringify(result));
  output.setMimeType(ContentService.MimeType.JSON);
  return output;
}

function doPost(e) {
  const data = JSON.parse(e.postData.contents);
  const action = data.action;
  const token = (e.parameter && e.parameter.token) || data.token;
  if (!_authOk(action, token)) return _unauthorized();
  let result;
  try {
    switch(action) {
      case 'addAccount':     result = addAccount(data); break;
      case 'updateAccount':  result = updateAccount(data); break;
      case 'deleteAccount':  result = deleteAccount(data.id); break;
      case 'addHolding':     result = addHolding(data); break;
      case 'updateHolding':  result = updateHolding(data); break;
      case 'deleteHolding':  result = deleteHolding(data.id); break;
      case 'saveDividend':   result = saveDividend(data); break;
      case 'savePensionPlan': result = savePensionPlan(data.cfg); break;
      case 'deleteDividend': result = deleteDividend(data.id); break;
      case 'addSaving':      result = addSaving(data); break;
      case 'updateSaving':   result = updateSaving(data); break;
      case 'deleteSaving':   result = deleteSaving(data.id); break;
      case 'orderSavings':   result = orderSavings(data.ids); break;
      case 'saveSavingRoll': result = saveSavingRoll(data); break;
      case 'deleteSavingRoll': result = deleteSavingRoll(data.id); break;
      case 'closeSaving':    result = closeSaving(data); break;
      case 'reopenSaving':   result = reopenSaving(data.id); break;
      case 'saveTaxDiv':     result = saveTaxDiv(data); break;
      case 'saveSavingGoal': result = saveSavingGoal(data); break;
      case 'deleteSavingGoal': result = deleteSavingGoal(data.id); break;
      default: result = { error: 'Unknown action' };
    }
  } catch(err) {
    result = { error: err.toString() };
  }
  return ContentService.createTextOutput(JSON.stringify(result)).setMimeType(ContentService.MimeType.JSON);
}

// ── 부팅 통합 조회 ─────────────────────────
// 첫 로딩이 느렸던 이유: 요청 1건당 왕복 고정비가 1.5~2초인데 부팅에 9건을 쐈고,
// 그중 7건이 같은 스프레드시트를 열어 서로 막는 바람에 프론트의 Promise.all이 무력화됐다
// (실측: 시트 액션 4건 병렬 12.6초 / 순차 14.5초 — 병렬 이득 없음. 시트 안 쓰는 액션은 병렬 잘 됨).
// 여기서 한 실행 안에 필요한 탭을 모두 읽어 한 번에 돌려준다. getSheetData는 다른
// 스프레드시트라 경합이 없으므로 프론트가 이 호출과 동시에 따로 친다(9왕복 → 2왕복).
// ⚠️ 응답을 키우지 마라. /exec 은 응답이 크면 배달에 실패해 **오래 매달린 끝에 404** 를 낸다
// (2026-09-12 실측: 160KB 응답이 3번 중 2번 113.2s·46.3s 404, 성공할 땐 3.4s).
// 그래서 예전에 같이 보내던 dividends(=divsAll 중 올해치)를 뺐다 — divsAll 안에 이미 들어 있고
// 올해치만 거르는 건 프론트가 한다(portfolio.html applyBootstrap). 48KB 가 그냥 중복이었다.
function getBootstrap(year) {
  const divsAll = getDividends();
  return {
    accounts:  getAccounts(),
    holdings:  getHoldings(),
    divsAll:   divsAll,
    stockList: getStockList(),
    rate:      fetchExchangeRate(),
    alerts:    getAlerts(30)
  };
}

// ── 원금월별 (분배율 분모) ─────────────────
// 왜: 분모로 '지금 이 순간의 원금'(avg_price×quantity)을 쓰면 연중 수량이 바뀐 종목은
// 지나간 달의 분배율까지 소급해서 틀린다. 거래내역에서 복원한 그달 말 원금을 쓴다.
// 데이터: 별도 시트 '원금월별' [holding_id, year, month, quantity, cost, currency].
// 원금은 매매가 있을 때만 바뀌므로 **바뀐 달만** 들어있다 → 그 다음 달부터는 이월해서 채운다.
// 이번 달 행은 앱 holdings 기준(증권사 동기화가 거래내역 다운로드보다 최신이라).
// 시트를 못 열면 {} → 프론트가 현재 원금으로 폴백하므로 앱이 깨지지 않는다.
// 매도로 이력이 끊긴 달엔 '0주' 행이 들어 있다 — 없으면 이월이 마지막 수량을 영원히 끌고 가서
// 2년 전에 판 종목이 올해 화면에 빈 줄로 뜬다.
const COST_SHEET_ID = '1DC8cBZkDm1yj0_VjbsNR3Ij4GeDPtyZv1UKrkpm-dF0';  // v3: 매도 종목 32개 + 0주 행 33개, 252행
function getCostBasis(year) {
  const y = parseInt(year, 10) || new Date().getFullYear();
  let rows;
  try {
    rows = SpreadsheetApp.openById(COST_SHEET_ID).getSheets()[0].getDataRange().getValues();
  } catch (e) {
    return {};
  }
  const state = {}, changes = [];
  for (let i = 1; i < rows.length; i++) {       // 시트는 연·월 오름차순
    const r = rows[i];
    if (!r[0]) continue;
    const v = { qty: r[3], cost: r[4], cur: r[5] };
    if (r[1] < y) state[r[0]] = v;              // 작년까지의 마지막 값 = 올해 1월 시작값
    else if (r[1] === y) changes.push({ id: r[0], month: r[2], v: v });
  }
  // 거래내역 복원은 2026-08 까지다. 그 뒤는 앱 보유변동(9/8~)으로 잇는다 — 없으면 9월부터 8월 수량이 그대로 이월돼 분모가 틀렸다(2026-12-22).
  getHoldingLog().items.sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : 0).forEach(function(r) {
    const v = { qty: r.quantity, cost: r.quantity * r.avg_price, cur: r.currency }, ry = +r.date.slice(0, 4);
    if (ry < y) state[r.holding_id] = v;
    else if (ry === y) changes.push({ id: r.holding_id, month: +r.date.slice(5, 7), v: v });
  });
  const out = {};
  for (let m = 1; m <= 12; m++) {
    changes.forEach(function(c) { if (c.month === m) state[c.id] = c.v; });
    for (const id in state) out[id + '_' + m] = state[id];
  }
  // 이번 달부터는 시트가 아니라 앱 holdings가 최신이다(증권사 동기화가 거래내역 다운로드보다 빠르다).
  // 이월값을 그대로 두면 오늘 추가매수한 만큼 분모가 모자라 이번 달 분배율이 부풀려진다.
  // 덤: 원금월별에 이력이 없는 신규 종목도 여기서 처음 등장하므로, 지나간 달이 '놓친 회차' 노랑으로 오칠되지 않는다.
  const now = new Date();
  if (y === now.getFullYear()) {
    getHoldings().forEach(function(h) {
      const v = { qty: h.quantity,
                  cost: (parseFloat(h.avg_price) || 0) * (parseFloat(h.quantity) || 0),
                  cur: h.currency };
      for (let m = now.getMonth() + 1; m <= 12; m++) out[h.id + '_' + m] = v;
    });
  }
  return out;
}

// ── 계좌요약 (계좌 성적표 탭) ───────────────
// 앱이 모르는 값 = 증권사 거래내역에서만 나오는 누적치: 순입금·계좌간이체·매매총액·실현손익·배당누적.
// 평가금액·보유원금은 프론트가 holdings와 현재가로 계산하므로 여기 없다.
// 시트 [account_id, name, deposit, transfer, buy, sell, realized, inkind, div, interest, div12, tax, cash, cash_usd].
// 못 열면 [] → 탭이 안내문을 띄운다.
// inkind = 타사대체입고(현물이관) 원가. 현금 입금은 아니지만 외부에서 들어온 자본이라 투자원금에 포함한다.
// v5: 2026-09-28 거래내역 기준(WORKLOG 187). 이 날짜는 portfolio.html 의 SCORECARD_ASOF 와 같아야 한다.
// ⚠️ 예수금은 기준일 **마감** 잔액이어야 한다 — v4 는 재남 ISA 만 그날 매수가 빠지기 전 잔액이라 예수금이 부풀었다(2026-12-28).
const SUMMARY_SHEET_ID = '1BWCYRvGMnoWQM-LLfNBoizyf6D0msIFj0kLs6OfcsGA';
function getAccountSummary() {
  let rows;
  try {
    rows = SpreadsheetApp.openById(SUMMARY_SHEET_ID).getSheets()[0].getDataRange().getValues();
  } catch (e) {
    return [];
  }
  return rows.slice(1).filter(function(r) { return r[0]; }).map(function(r) {
    return { account_id: r[0], name: r[1], deposit: r[2], transfer: r[3], buy: r[4],
             sell: r[5], realized: r[6], inkind: r[7], div: r[8], interest: r[9],
             div12: r[10], tax: r[11], cash: r[12], cash_usd: r[13] };
  });
}

// 외부 입금·출금(2026-10-13): 사용자가 "OO계좌에 개인돈 넣었다"고 말해 준 것. 성적표 투자원금·예수금, 계좌 그래프 현금에 들어간다.
// 그 전엔 '예수금보다 더 산 만큼'을 매수일에 입금으로 짐작했다 — 쌓인 분배금 예수금이 먼저 쓰여 투자원금이 덜 잡혔다.
// ⛔ 금액은 비공개 시트에만 둔다(저장소·로그 금지). 시트 [계좌이름, 날짜 yyyy-MM-dd, 금액(+입금 −출금), 메모].
// 2026-12-11: 사용자가 재남 키움 일반 올해 입금 전체(1/5~12/11, 18건)를 다시 불러 줘 시트 하나로 정리했다 —
// 그전 키움 기록(v2·11-04·11-17·12-11)은 날짜가 달랐다(11/4 → 실제 11/2, 11/17 700 → 11/9 500 + 11/17 200).
// 옛 시트는 등록이 남아 있어도 EXT_DEP_RETIRED 로 빼서 두 번 세지 않는다. IRP 두 장(11-30)은 그대로.
const EXT_DEP_SHEET_ID = '11tGVCDODsUWBOeP3r_b_hcQg5CLox4JHrz0OVc8v4eM';
const EXT_DEP_RETIRED = ['1V28M_daCPy-i62EuWj9GwUaht5G-jjGi78aSoQAYAlM', '1VKOfCpdrtdk019XCdzoCVrO0Nxb34tAHSwVsdnrAGLI',
  '1SnW3HGosmKAw2AsTIUY2nqOQN_IYOhr6HFdrHZKaPNg', '18T0cCN1_MQhT5zj8WmppjIIrZitkz6t0LQmolfO0TKU'];
// 2026-11-04: 커넥터는 줄을 못 더하니, 새 입금은 새 시트(같은 열)로 만들고 _addExtDepSheet <ID> 로 등록만 한다 — 배포 불필요.
function _extDepSheetIds() {
  const extra = (PropertiesService.getScriptProperties().getProperty('EXT_DEP_EXTRA') || '').split(',').filter(Boolean);
  return [EXT_DEP_SHEET_ID].concat(extra.filter(id => id !== EXT_DEP_SHEET_ID && EXT_DEP_RETIRED.indexOf(id) < 0));
}
function _addExtDepSheet(id) {
  id = String(id || '').trim();
  if (!/^[A-Za-z0-9_-]{25,}$/.test(id)) return { error: 'bad id' };
  const ids = _extDepSheetIds();
  if (ids.indexOf(id) < 0) PropertiesService.getScriptProperties().setProperty('EXT_DEP_EXTRA', ids.slice(1).concat(id).join(','));
  console.log('외부입금 시트 ' + _extDepSheetIds().length + '개, 기록 ' + getExtDeposits().length + '건');
  return { success: true };
}
function getExtDeposits() {
  let rows = [];
  _extDepSheetIds().forEach(id => {
    try { rows = rows.concat(SpreadsheetApp.openById(id).getSheets()[0].getDataRange().getValues().slice(1)); } catch (e) {}
  });
  return rows.filter(r => r[0] && Number(r[2])).map(r => ({
    account: String(r[0]).trim(),
    date: r[1] instanceof Date ? Utilities.formatDate(r[1], 'Asia/Seoul', 'yyyy-MM-dd') : String(r[1]).trim().slice(0, 10),
    amount: Number(r[2]) }));
}
// 확인용(runMaint): 건수와 계좌 이름이 맞는지만 — 금액은 찍지 않는다
function _diagExtDeposits() {
  const deps = getExtDeposits(), key = s => String(s).replace(/\s/g, '');
  const names = getAccounts().map(a => key(a.name));   // 프론트 extDepEvents 와 같은 규칙: 정확히 같거나, 앞부분이 맞는 계좌가 하나뿐
  const ok = nm => { const k = key(nm); return names.indexOf(k) >= 0 || names.filter(x => x.indexOf(k) === 0).length === 1; };
  const bad = deps.filter(d => !ok(d.account)).length, badDate = deps.filter(d => !/^\d{4}-\d\d-\d\d$/.test(d.date)).length;
  console.log(' | 외부입금 ' + deps.length + '건 · 계좌 이름 안 맞음 ' + bad + ' · 날짜 형식 틀림 ' + badDate);
  return { n: deps.length, badName: bad, badDate: badDate };
}

// 계좌별 현금흐름 (XIRR용). 투자자 관점 부호: 계좌에 넣은 돈 −, 빼낸 돈 +.
// 계좌간 이체는 양쪽에 반대 부호로 들어 있어 소계·합계에서 저절로 상쇄된다.
// 시트 [account_id, date, amount].
const FLOW_SHEET_ID = '12lsA_H3dvyQvCShdnuIaTd1dakIYtXsR7tAtQKZfx5I';  // v2: 2026-09-28 기준
function getAccountFlows() {
  let rows;
  try {
    rows = SpreadsheetApp.openById(FLOW_SHEET_ID).getSheets()[0].getDataRange().getValues();
  } catch (e) {
    return [];
  }
  return rows.slice(1).filter(function(r) { return r[0] && r[2]; }).map(function(r) {
    var d = r[1] instanceof Date ? Utilities.formatDate(r[1], 'Asia/Seoul', 'yyyy-MM-dd') : r[1].toString();
    return { account_id: r[0], date: d, amount: r[2] };
  });
}

// ── ACCOUNTS ──────────────────────────────
function getAccounts() {
  const sheet = getSheet('accounts');
  const rows = sheet.getDataRange().getValues();
  if (rows.length <= 1) return [];
  return rows.slice(1).filter(r => r[0]).map(r => ({ id: r[0], name: r[1], type: r[2], created_at: r[3] }));
}
function addAccount(data) {
  const sheet = getSheet('accounts');
  const id = new Date().getTime().toString();
  sheet.appendRow([id, data.name, data.type, new Date().toISOString()]);
  return { success: true, id };
}
function updateAccount(data) {
  const sheet = getSheet('accounts');
  const rows = sheet.getDataRange().getValues();
  for (let i = 1; i < rows.length; i++) {
    if (rows[i][0].toString() === data.id.toString()) {
      sheet.getRange(i+1, 2).setValue(data.name);
      sheet.getRange(i+1, 3).setValue(data.type);
      return { success: true };
    }
  }
  return { error: 'Not found' };
}
function deleteAccount(id) {
  deleteRowById('accounts', id);
  const sheet = getSheet('holdings');
  const rows = sheet.getDataRange().getValues();
  for (let i = rows.length - 1; i >= 1; i--) {
    if (rows[i][1].toString() === id.toString()) sheet.deleteRow(i+1);
  }
  return { success: true };
}

// ── HOLDINGS ──────────────────────────────
// 국내 종목코드는 6자리다. 시트엔 '88260'처럼 앞 0이 빠진 행이 섞여 있어 티커로 붙는
// 매칭(공지 지급일 표시 등)이 빗나간다. 읽을 때 채워주면 마이그레이션이 필요 없다.
function _padTicker(v) {
  const t = v != null ? v.toString().trim() : '';
  return /^[0-9]{1,5}$/.test(t) ? ('000000' + t).slice(-6) : t;
}
function getHoldings(account_id) {
  const sheet = getSheet('holdings');
  const rows = sheet.getDataRange().getValues();
  if (rows.length <= 1) return [];
  let data = rows.slice(1).filter(r => r[0]);
  if (account_id) data = data.filter(r => r[1].toString() === account_id.toString());
  return data.map(r => ({
    id: r[0],
    account_id: r[1],
    ticker: _padTicker(r[2]),
    name: r[3],
    avg_price: r[4],
    quantity: r[5],
    currency: r[6],
    div_cycle: r[7],
    created_at: r[8],
    krw_cost: parseFloat(r[9]) || 0
  }));
}
// J열 krw_cost = 달러 종목의 원화 원금(산 날 환율). 2026-10-20 사용자: 30일 전·50일 전 산 것을 오늘 환율로
// 계산하면 원금이 매일 바뀐다. 처음 값은 증권사 '원화 매입금액'(setKrwCost), 그 뒤 매수는 저장하는 날 환율로 더하고
// 매도는 수량 비율만큼 뺀다. 0이면 화면은 예전처럼 오늘 환율로 계산한다.
function _krwCostAfter(cur, oldQty, oldAvg, oldCost, qty, avg) {
  if (cur !== 'USD') return '';
  if (!oldCost) return oldQty ? '' : qty * avg * fetchExchangeRate();   // 기준값 없는 옛 종목은 그대로 둔다
  if (qty > oldQty) return oldCost + (qty * avg - oldQty * oldAvg) * fetchExchangeRate();
  if (qty < oldQty) return oldQty ? oldCost * qty / oldQty : 0;
  return oldCost;                                                       // 평단만 고침 = 원금 그대로
}
function addHolding(data) {
  const sheet = getSheet('holdings');
  const id = new Date().getTime().toString();
  const qty = parseFloat(data.quantity) || 0, avg = parseFloat(data.avg_price) || 0;
  sheet.appendRow([id, data.account_id, "'" + (data.ticker||'').toString().trim(), data.name, data.avg_price, data.quantity, data.currency, data.div_cycle, new Date().toISOString(),
    _krwCostAfter(data.currency, 0, 0, 0, qty, avg)]);
  return { success: true, id };
}
// 보내온 칸만 고친다. 폰(m.html)은 수량·평단만 보내는데, 예전엔 빠진 칸(티커·이름·통화)을 빈 값으로 덮었다.
function updateHolding(data) {
  const sheet = getSheet('holdings');
  const rows = sheet.getDataRange().getValues();
  for (let i = 1; i < rows.length; i++) {
    if (rows[i][0].toString() === data.id.toString()) {
      const r = rows[i].slice(0, 10); while (r.length < 10) r.push('');
      if (data.ticker !== undefined) r[2] = "'" + (data.ticker||'').toString().trim();
      if (data.name !== undefined) r[3] = data.name;
      if (data.avg_price !== undefined) r[4] = data.avg_price;
      if (data.quantity !== undefined) r[5] = data.quantity;
      if (data.currency !== undefined) r[6] = data.currency;
      if (data.div_cycle !== undefined) r[7] = data.div_cycle;
      if (data.ticker === undefined) r[2] = "'" + _padTicker(rows[i][2]);
      r[9] = _krwCostAfter(r[6], parseFloat(rows[i][5]) || 0, parseFloat(rows[i][4]) || 0, parseFloat(rows[i][9]) || 0,
        parseFloat(r[5]) || 0, parseFloat(r[4]) || 0);
      sheet.getRange(i+1, 3, 1, 8).setValues([r.slice(2, 10)]);
      return { success: true };
    }
  }
  return { error: 'Not found' };
}

// 증권사 '원화 매입금액'을 J열에 넣는다. arg = 비공개 시트 ID, 첫 탭 열: 앱계좌, 티커, 원화매입금액.
// 금액은 로그에 남기지 않는다(Actions 로그 공개) — 건수만.
function setKrwCost(sheetId) {
  const src = SpreadsheetApp.openById(sheetId).getSheets()[0].getDataRange().getValues().slice(1).filter(r => r[0] && r[1]);
  const accId = {}; getAccounts().forEach(a => accId[a.name.toString().trim()] = a.id.toString());
  const sheet = getSheet('holdings');
  if (!sheet.getRange(1, 10).getValue()) sheet.getRange(1, 10).setValue('krw_cost');
  const rows = sheet.getDataRange().getValues();
  let ok = 0; const miss = [];
  src.forEach(s => {
    const aid = accId[s[0].toString().trim()], t = s[1].toString().trim().toUpperCase(), v = parseFloat(String(s[2]).replace(/,/g, ''));
    const i = rows.findIndex((r, k) => k > 0 && r[1].toString() === aid && _padTicker(r[2]).toUpperCase() === t);
    if (i < 1 || !(v > 0)) { miss.push(s[0] + ' ' + t); return; }
    sheet.getRange(i + 1, 10).setValue(v); ok++;
  });
  console.log('원화 원금 넣음 ' + ok + '건' + (miss.length ? ' · 못 맞춤 ' + miss.join(', ') : ''));
  return { ok, miss };
}
function deleteHolding(id) { deleteRowById('holdings', id); return { success: true }; }

// ── DIVIDENDS ──────────────────────────────
function getDividends(year, account_id) {
  const sheet = getSheet('dividends');
  const rows = sheet.getDataRange().getValues();
  if (rows.length <= 1) return [];
  let data = rows.slice(1).filter(r => r[0]);
  if (year) data = data.filter(r => r[2].toString() === year.toString());
  return data.map(r => ({ id: r[0], holding_id: r[1], year: r[2], month: r[3], amount: r[4], currency: r[5], rate: r[6] || '' }));
}
// 연금플랜 설정(이름·연금액·개시연도·출생연도 등). 예전엔 portfolio.html 기본값에 박혀 공개 소스로
// 보였고 나머지는 브라우저 localStorage 에만 있었다 → 토큰이 있어야 읽고 쓰는 스크립트 속성으로 옮김(2026-11-09).
function getPensionPlan() {
  const s = PropertiesService.getScriptProperties().getProperty('PENSION_PLAN');
  return { success: true, cfg: s ? JSON.parse(s) : null };
}
// 연금플랜 개시년도 점검(maint 용). Actions 로그는 공개라 이름·금액은 찍지 않고 '구분·개시년도' 개수만 센다.
function _diagPensionStart() {
  const s = PropertiesService.getScriptProperties().getProperty('PENSION_PLAN');
  if (!s) { console.log('PENSION_PLAN 없음'); return { success: false }; }
  const c = JSON.parse(s), out = {};
  const tally = (label, list) => {
    const m = {};
    (list || []).forEach(x => { const k = (x.owner || '재남') === '재남' ? 'A' : 'B'; const y = x.startYear ? String(x.startYear) : '비어있음(지금부터 포함)'; m[k + ' ' + y] = (m[k + ' ' + y] || 0) + 1; });
    out[label] = m;
  };
  tally('연금계좌', c.pension); tally('기타연금', c.others);
  out['퇴직'] = c.retire || '-'; out['출생연도 입력'] = c.birthYear ? '있음' : '없음';
  out['공제회 시작'] = (c.ktcu && c.ktcu.start) || '-';
  console.log(JSON.stringify(out));
  return { success: true, result: out };
}
// 퇴직 목돈(퇴직수당·명퇴금) 행 메모에 인출 계획을 적는다(maint 1회용, 2026-12-04 사용자 결정). 로그엔 행 이름·바뀐 개수만.
function _ppWithdrawNote() {
  const NOTE = '연금저축 이체 → 55세부터 10년간 월 1만원 인출(연차 쌓기) → 11년차부터 필요액(퇴직소득세 40% 감면)';
  const s = PropertiesService.getScriptProperties().getProperty('PENSION_PLAN');
  if (!s) { console.log('PENSION_PLAN 없음'); return { success: false }; }
  const c = JSON.parse(s); let n = 0;
  (c.funds || []).forEach(f => {
    const hit = /퇴직수당|명퇴/.test(f.name || '');
    console.log((hit ? '✏️ ' : '   ') + (f.name || '(이름 없음)'));
    if (hit && (f.memo || '').indexOf(NOTE) < 0) { f.memo = (f.memo ? f.memo + ' · ' : '') + NOTE; n++; }
  });
  if (n) savePensionPlan(c);
  console.log('메모 바꾼 행 ' + n + '개');
  return { success: true, changed: n };
}
// 목돈 행 금액·메모 고치기(maint 용, 2026-12-04). 금액이 공개 로그에 안 남게 비공개 시트에서 읽는다(arg = 시트 ID).
// 시트 한 줄 = A 행 id(f-sahak-tw 등) · B 금액 · C 메모(비우면 그대로). 2026-12-04 명퇴금 행(f-myungtoe)은 같은 방식으로 추가했다.
function _ppSetFundAmt(sheetId) {
  const rows = SpreadsheetApp.openById(sheetId).getSheets()[0].getDataRange().getValues();
  const s = PropertiesService.getScriptProperties().getProperty('PENSION_PLAN');
  if (!s) { console.log('PENSION_PLAN 없음'); return { success: false }; }
  const c = JSON.parse(s); let n = 0;
  rows.forEach(r => {
    const f = (c.funds || []).find(x => x.id === String(r[0]).trim()), amt = Number(r[1]);
    if (!f || !(amt > 0)) { console.log('건너뜀: ' + r[0]); return; }
    f.amount = amt; if (String(r[2] || '').trim()) f.memo = String(r[2]).trim();
    console.log('고침: ' + f.name); n++;
  });
  const r = n ? savePensionPlan(c) : { success: false, error: '고칠 행 없음' };
  console.log('저장 ' + (r.success ? '✅ ' + n + '행' : '❌ ' + r.error));
  return r;
}
function savePensionPlan(cfg) {
  if (!cfg || typeof cfg !== 'object') return { success: false, error: 'cfg 없음' };
  const s = JSON.stringify(cfg);
  if (s.length > 8500) return { success: false, error: '설정이 너무 큼(' + s.length + ')' };
  PropertiesService.getScriptProperties().setProperty('PENSION_PLAN', s);
  return { success: true };
}
function saveDividend(data) {
  const sheet = getSheet('dividends');
  if (sheet.getRange(1, 7).getValue() !== 'rate') sheet.getRange(1, 7).setValue('rate');
  // USD 는 '받은 달'의 환율을 같이 남긴다. 안 남기면 과거 분배금이 볼 때마다 오늘 환율로
  // 다시 계산돼 지난 달 합계가 매일 달라진다. 지난 달 것을 나중에 입력하는 일이 많아
  // '오늘 환율'이 아니라 그 달 종가를 쓴다. 이미 값이 있으면 건드리지 않는다.
  const rate = data.currency === 'USD' ? monthlyUsdKrw(data.year, data.month) : '';
  const rows = sheet.getDataRange().getValues();
  for (let i = 1; i < rows.length; i++) {
    if (rows[i][1].toString() === data.holding_id.toString() &&
        rows[i][2].toString() === data.year.toString() &&
        rows[i][3].toString() === data.month.toString()) {
      sheet.getRange(i+1, 5).setValue(data.amount);
      sheet.getRange(i+1, 6).setValue(data.currency);
      if (rate && !rows[i][6]) sheet.getRange(i+1, 7).setValue(rate);
      return { success: true, updated: true };
    }
  }
  const id = new Date().getTime().toString();
  sheet.appendRow([id, data.holding_id, data.year, data.month, data.amount, data.currency, rate]);
  return { success: true, id };
}
function deleteDividend(id) { deleteRowById('dividends', id); return { success: true }; }

// ── 은경 저축 ──────────────────────────────
// 은경저축 = 예금 한 줄씩, 은경저축회전 = 회전·만기·해지 기록, 연도별과세배당 = 증권사 과세 배당(해마다 한 줄).
// 계산은 calc.js(Calc.savings) 가 한다. 설계 docs/superpowers/specs/2026-12-27-savings-rollover-design.md
const SV_COLS = ['id','name','principal','mat_rate','mat_date','mat_amount','early_rate','early_date','early_amount','created_at','memo','join_date',
  'kind','roll_months','tax_when','int_kind','int_pay','status','end_date','order','final_state','now_rate','end_use'];
const SV_HEAD = ['id','계좌명','원금','만기이율','만기날짜','만기시금액','중도해지이율','중도해지일','중도해지금액','created_at','비고','가입일',
  '종류','회전주기(개월)','세금시점','이자방식','이자받기','상태','종료일','순서','최종만기','지금금리','끝난돈'];   // 끝난돈 = 종료한 뒤 그 돈을 현금/다시 맡김/썼음(현금이면 목표에 더한다). 지금금리 = 회전식의 첫 회전 기록 전까지 금리(만기이율 칸은 옛 값 그대로 둔다)
const SV_DATES = { mat_date:1, early_date:1, join_date:1, end_date:1 };
const _svDayOk = v => /^\d{4}-\d{2}-\d{2}$/.test(String(v)) && _svAdd(String(v), 0) === String(v);   // 2월 31일 같은 없는 날짜를 막는다
const SV_USES = ['', '현금', '다시 맡김', '썼음'];
// 예금 칸 검사. 날짜 빈칸과 옛 '0000-00-00'(날짜 없음)은 그대로 받는다
function _svErr(d) {
  if (Object.keys(SV_DATES).some(k => d[k] && d[k] !== '0000-00-00' && !_svDayOk(d[k]))) return '없는 날짜입니다. 날짜를 확인해 주세요.';
  if (SV_USES.indexOf(d.end_use || '') < 0) return '끝난 돈을 확인해 주세요.';
  return '';
}
function getSavingsSheet() {
  const ss = SpreadsheetApp.openById(SHEET_ID);
  let sheet = ss.getSheetByName('은경저축');
  if (!sheet) {
    sheet = ss.insertSheet('은경저축');
    sheet.appendRow(SV_HEAD);
  } else if (sheet.getRange(1, SV_HEAD.length).getValue() !== SV_HEAD[SV_HEAD.length - 1]) {
    // 새 칸을 붙이는 날: 먼저 탭 사본을 남기고 오른쪽에만 더한다(앞 12칸은 그대로).
    const bak = '은경저축_사본_' + Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyyMMdd_HHmm');   // 같은 날 칸을 두 번 늘려도 새 사본이 남게 시각까지
    if (!ss.getSheetByName(bak)) sheet.copyTo(ss).setName(bak);
    if (sheet.getMaxColumns() < SV_HEAD.length) sheet.insertColumnsAfter(sheet.getMaxColumns(), SV_HEAD.length - sheet.getMaxColumns());
    sheet.getRange(1, 12, 1, SV_HEAD.length - 11).setValues([SV_HEAD.slice(11)]);
  }
  return sheet;
}
function _svTab(name, head) {
  const ss = SpreadsheetApp.openById(SHEET_ID);
  let sheet = ss.getSheetByName(name);
  if (!sheet) { sheet = ss.insertSheet(name); sheet.appendRow(head); }
  return sheet;
}
// 들어온날 = 이자가 실제로 들어와 과세된 날. 비어 있으면 회전일(날짜)과 같다. 연도 합산만 이 날을 쓰고 회차·알림은 '날짜'를 쓴다(2026-12-27)
const SV_ROLL_HEAD = ['id','예금id','날짜','구분','적용금리','세전이자','세금','상태','적은날','들어온날'];
function _svRollSheet() {
  const sheet = _svTab('은경저축회전', SV_ROLL_HEAD), n = SV_ROLL_HEAD.length;
  if (sheet.getRange(1, n).getValue() !== SV_ROLL_HEAD[n - 1]) {   // 9칸이던 탭: 사본을 남기고 맨 오른쪽에만 더한다
    const ss = SpreadsheetApp.openById(SHEET_ID), bak = '은경저축회전_사본_' + Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyyMMdd');
    if (!ss.getSheetByName(bak)) sheet.copyTo(ss).setName(bak);
    if (sheet.getMaxColumns() < n) sheet.insertColumnsAfter(sheet.getMaxColumns(), n - sheet.getMaxColumns());
    sheet.getRange(1, n).setValue(SV_ROLL_HEAD[n - 1]);
  }
  return sheet;
}
function _svDivSheet() { return _svTab('연도별과세배당', ['연도','금액','상태','메모']); }
function _svGoalSheet() { return _svTab('은경저축목표', ['id','이름','날짜','금액','따로둔현금','비고']); }   // 기한까지 줄 돈. 값은 시트에만 둔다
// 시트에서 손으로 고친 날짜 칸은 Date 로 온다 → 화면이 쓰는 'yyyy-MM-dd' 로 맞춘다
function _svStr(v) { return v instanceof Date ? Utilities.formatDate(v, 'Asia/Seoul', 'yyyy-MM-dd') : v == null ? '' : v; }
function _svLock(work) {   // 같은 줄을 동시에 고치지 않게
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) return { error: '다른 저장이 끝나지 않았습니다. 잠시 뒤 다시 눌러 주세요.' };
  try { const r = work(); SpreadsheetApp.flush(); return r; } finally { lock.releaseLock(); }
}

function _svAll() {
  const rows = getSavingsSheet().getDataRange().getValues();
  return rows.slice(1).filter(r => r[0]).map(function(r, i) {
    const o = {};
    SV_COLS.forEach(function(k, c) { o[k] = k === 'created_at' && r[c] instanceof Date ? r[c].toISOString() : _svStr(r[c]); });
    o.id = String(o.id);
    o._i = i;
    return o;
  }).sort((a, b) => (Number(a.order) || 9999) - (Number(b.order) || 9999) || a._i - b._i).map(o => { delete o._i; return o; });
}
function _svRolls() {
  return _svRollSheet().getDataRange().getValues().slice(1).filter(r => r[0]).map(r => ({
    id: String(r[0]), saving_id: String(r[1]), date: _svStr(r[2]), type: r[3], rate: r[4], gross: r[5], tax: r[6], state: r[7], paid_date: _svStr(r[9])
  }));
}
function _svGoals() {
  return _svGoalSheet().getDataRange().getValues().slice(1).filter(r => r[0]).map(r => ({ id: String(r[0]), name: String(r[1]), date: _svStr(r[2]), amount: r[3], cash: r[4], memo: r[5] }));
}
// 옛 화면용(배열) — 종료한 예금은 뺀다
function getSavings() { return _svAll().filter(s => s.status !== '종료'); }
function getSavingsAll() {
  return { savings: _svAll(), rolls: _svRolls(),
    divs: _svDivSheet().getDataRange().getValues().slice(1).filter(r => r[0]).map(r => ({ year: Number(r[0]), amount: r[1], state: r[2], memo: r[3] })),
    goals: _svGoals() };
}

function _svCell(k, v) { return v == null || v === '' ? '' : SV_DATES[k] ? "'" + v : v; }
function _svRowOf(sheet, id) {
  const ids = sheet.getRange(1, 1, sheet.getLastRow(), 1).getValues();
  for (let i = 1; i < ids.length; i++) if (String(ids[i][0]) === String(id)) return i + 1;
  return 0;
}
// 받은 칸만 고친다 — 안 보낸 칸(중도해지 옛 값 등)은 건드리지 않는다
function _svWrite(sheet, row, data) {
  SV_COLS.forEach(function(k, c) {
    if (k === 'id' || k === 'created_at' || !(k in data)) return;
    sheet.getRange(row, c + 1).setValue(_svCell(k, data[k]));
  });
}
function addSaving(data) {
  const err = _svErr(data);
  if (err) return { error: err };
  return _svLock(function() {
    const sheet = getSavingsSheet(), id = new Date().getTime().toString();
    const order = Math.max(0, ..._svAll().map(s => Number(s.order) || 0)) + 1;
    const o = Object.assign({ status: '보유', tax_when: '모름', int_kind: '월복리', int_pay: '원금에 합침', order: order }, data);
    sheet.appendRow(SV_COLS.map(k => k === 'id' ? id : k === 'created_at' ? new Date().toISOString() : _svCell(k, o[k])));
    return { success: true, id: id, order: order };
  });
}
const SV_OLD_SCREEN = '저축 화면이 새로 바뀌었습니다. 새로고침한 뒤 다시 고쳐 주세요.';
function updateSaving(data) {
  // 2026-12-27 전 화면은 모든 칸을 한꺼번에 보내고 ▲▼ 로 두 줄의 내용을 맞바꾼다 → 회전 기록이 다른 예금에 붙으므로 받지 않는다
  if (data.v !== 2) return { error: SV_OLD_SCREEN };
  const err = _svErr(data);
  if (err) return { error: err };
  return _svLock(function() {
    const sheet = getSavingsSheet(), row = _svRowOf(sheet, data.id);
    if (!row) return { error: '그 예금을 찾지 못했습니다. 새로고침해 주세요.' };
    _svWrite(sheet, row, data);
    return { success: true };
  });
}
// 순서 = 보이는 차례. id 와 내용은 그대로 두고 '순서' 칸만 바꾼다
function orderSavings(ids) {
  return _svLock(function() {
    const sheet = getSavingsSheet(), n = sheet.getLastRow() - 1;
    if (n < 1) return { success: true };
    const col = SV_COLS.indexOf('order') + 1, key = sheet.getRange(2, 1, n, 1).getValues(), rng = sheet.getRange(2, col, n, 1), cur = rng.getValues();
    rng.setValues(key.map(function(r, i) { const k = (ids || []).map(String).indexOf(String(r[0])); return [k < 0 ? cur[i][0] : k + 1]; }));
    return { success: true };
  });
}
function deleteSaving(id) {
  return _svLock(function() {
    deleteRowById('은경저축', id);
    const sheet = _svRollSheet(), rows = sheet.getDataRange().getValues();
    for (let i = rows.length - 1; i >= 1; i--) if (String(rows[i][1]) === String(id)) sheet.deleteRow(i + 1);
    return { success: true };
  });
}

// 회전·만기·해지 기록 한 줄. id 가 있으면 그 줄, 없으면 같은 예금·같은 날짜 줄을 고치고, 그것도 없으면 새로 적는다(두 번 눌러도 한 줄).
function _svPutRoll(d) {
  if (!_svDayOk(d.date)) return { error: '날짜를 확인해 주세요.' };
  if (['회전', '만기', '해지'].indexOf(d.type) < 0 || ['확인', '추정'].indexOf(d.state) < 0) return { error: '구분·상태를 확인해 주세요.' };
  if (d.paid_date && !_svDayOk(d.paid_date)) return { error: '들어온 날을 확인해 주세요.' };
  if (!_svRowOf(getSavingsSheet(), d.saving_id)) return { error: '그 예금을 찾지 못했습니다. 새로고침해 주세요.' };
  const sheet = _svRollSheet(), rows = sheet.getDataRange().getValues();
  let at = 0;
  for (let i = 1; i < rows.length; i++) {
    if (d.id ? String(rows[i][0]) === String(d.id) : String(rows[i][1]) === String(d.saving_id) && _svStr(rows[i][2]) === d.date) { at = i + 1; break; }
  }
  const id = at ? String(rows[at - 1][0]) : 'r' + new Date().getTime() + Math.floor(Math.random() * 1000);
  const n = v => v == null ? '' : v, paid = 'paid_date' in d ? d.paid_date : at ? _svStr(rows[at - 1][9]) : '';   // 안 보낸 화면은 적어 둔 날을 지우지 않는다
  sheet.getRange(at || sheet.getLastRow() + 1, 1, 1, SV_ROLL_HEAD.length)
    .setValues([[id, "'" + d.saving_id, "'" + d.date, d.type, n(d.rate), n(d.gross), n(d.tax), d.state, new Date().toISOString(), paid ? "'" + paid : '']]);
  return { success: true, id: id };
}
function saveSavingRoll(d) { return _svLock(function() { return _svPutRoll(d); }); }
function deleteSavingRoll(id) { return _svLock(function() { deleteRowById('은경저축회전', id); return { success: true }; }); }
// 종료: 기록 한 줄 + 상태를 한 번에. 줄은 지우지 않아 연간 합계에 남는다.
function closeSaving(d) {
  return _svLock(function() {
    if (d.type === '회전') return { error: '구분은 만기나 해지여야 합니다.' };
    const err = _svErr({ end_use: d.end_use });
    if (err) return { error: err };
    const r = _svPutRoll(d);
    if (r.error) return r;
    const sheet = getSavingsSheet();
    _svWrite(sheet, _svRowOf(sheet, d.saving_id), { status: '종료', end_date: d.date, end_use: d.end_use || '' });
    return r;
  });
}
function reopenSaving(id) {
  return _svLock(function() {
    const sheet = getSavingsSheet(), row = _svRowOf(sheet, id);
    if (!row) return { error: '그 예금을 찾지 못했습니다. 새로고침해 주세요.' };
    const rs = _svRollSheet(), rows = rs.getDataRange().getValues();
    for (let i = rows.length - 1; i >= 1; i--) if (String(rows[i][1]) === String(id) && rows[i][3] !== '회전') rs.deleteRow(i + 1);
    _svWrite(sheet, row, { status: '보유', end_date: '', end_use: '' });
    return { success: true };
  });
}
function saveTaxDiv(d) {
  return _svLock(function() {
    const y = Number(d.year);
    if (!(y >= 2020 && y <= 2100)) return { error: '연도를 확인해 주세요.' };
    const sheet = _svDivSheet(), row = _svRowOf(sheet, y) || sheet.getLastRow() + 1;
    sheet.getRange(row, 1, 1, 4).setValues([[y, d.amount == null ? '' : d.amount, d.state === '확인' ? '확인' : '추정', d.memo || '']]);
    return { success: true };
  });
}

// 목표 한 줄. id 가 있으면 그 줄을 고치고 없으면 새로 적는다. 안 보낸 칸은 그대로 둔다.
function _svGoalErr(g) {
  if (!String(g.name || '').trim()) return '이름을 적어 주세요.';
  const d = String(g.date || '');
  if (!_svDayOk(d)) return '기한을 확인해 주세요.';
  if (!(Number(g.amount) > 0)) return '필요한 돈을 확인해 주세요.';
  if (!(Number(g.cash || 0) >= 0)) return '따로 둔 현금을 확인해 주세요.';
  return '';
}
function saveSavingGoal(d) {
  return _svLock(function() {
    const sheet = _svGoalSheet(), row = d.id ? _svRowOf(sheet, d.id) : 0;
    if (d.id && !row) return { error: '그 목표를 찾지 못했습니다. 새로고침해 주세요.' };
    const g = Object.assign({ cash: '', memo: '' }, row ? _svGoals().filter(x => x.id === String(d.id))[0] : {});
    ['name', 'date', 'amount', 'cash', 'memo'].forEach(k => { if (k in d) g[k] = d[k] == null ? '' : d[k]; });
    const err = _svGoalErr(g);
    if (err) return { error: err };
    const id = row ? String(d.id) : 'g' + new Date().getTime() + Math.floor(Math.random() * 1000), text = v => v === '' ? '' : "'" + v;
    sheet.getRange(row || sheet.getLastRow() + 1, 1, 1, 6).setValues([[id, text(String(g.name).trim()), "'" + g.date, Number(g.amount), g.cash === '' ? '' : Number(g.cash), text(String(g.memo))]]);
    return { success: true, id: id };
  });
}
function deleteSavingGoal(id) { return _svLock(function() { deleteRowById('은경저축목표', id); return { success: true }; }); }

// 회전 예정일 — calc.js 의 svAdd·rollDates 와 같은 계산이다(calc_test 가 두 결과를 대조한다). 고치면 둘 다 고친다.
function _svAdd(d, months) {
  const t = +d.slice(0, 4) * 12 + (+d.slice(5, 7) - 1) + months, y = Math.floor(t / 12), m = t - y * 12;
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return y + '-' + String(m + 1).padStart(2, '0') + '-' + String(Math.min(+d.slice(8, 10), last)).padStart(2, '0');
}
function _svRollDates(s, recs, until, today = new Date().toISOString().slice(0, 10)) {
  const day = v => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v == null ? '' : v).trim()); return m && +m[1] >= 2000 && +m[2] >= 1 && +m[2] <= 12 && +m[3] >= 1 && _svAdd(m[0], 0) === m[0] ? m[0] : ''; };
  const ms = d => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)), gap = (a, b) => Math.round((ms(b) - ms(a)) / 86400000);
  const roll = Math.round(parseFloat(s.roll_months) || 0) || 12, tol = Math.min(46, Math.floor(roll * 30 / 2) - 1);
  const join = day(s.join_date), mat = day(s.mat_date), open = s.final_state === '미확인', out = [];
  if (mat && !open) until = mat;
  if (join) {
    for (let k = 0; k < 600; k++) { const d = _svAdd(join, roll * k); if (d > until) break; out.push(d); }
  } else if (mat) {
    let ref = day(s.created_at) || today;
    (recs || []).forEach(r => { const d = day(r.date); if (d && r.type === '회전' && gap(ref, d) - tol < 0) ref = new Date(ms(d) - tol * 86400000).toISOString().slice(0, 10); });
    let k = 0;
    while (k < 600 && _svAdd(mat, -roll * k) > ref) k++;
    for (; k > -600; k--) { const d = _svAdd(mat, -roll * k); if (d > until) break; out.push(d); }
  }
  return mat && !open ? out.filter((d, i) => !i || gap(d, mat) > Math.min(10, tol)) : out;   // 10 = calc.js svNearEnd
}

// ── 만기 알림 이메일 ─────────────────────────
// installMaturityTrigger()로 매일 1회 실행 → 만기 임박 저축 계좌를 이메일로 알림.
// 시점: 6개월·3개월·1개월 진입 시 각 1회 → 만기 7일 전부터 매일(7·6·…·1일) → 만기 당일.
// (계좌 + 만기일 + 시점) 조합마다 1회만 발송. 발송 이력은 Script 속성에 기록해 중복 방지.
// 수신 주소는 스크립트 속성 'MATURITY_ALERT_TO' 에만 둔다 — 공개 저장소라 코드에 적지 않는다(2026-10-16).
function _maturityAlertTo() {
  return PropertiesService.getScriptProperties().getProperty('MATURITY_ALERT_TO') || '';
}
// 진단: 속성에 든 주소 개수만 본다(주소 자체는 공개 Actions 로그에 남지 않게 돌려주지 않는다).
function _diagMaturityAlertTo() {
  return { success: true, count: _maturityAlertTo().split(',').filter(String).length };
}

// 오늘(KST) 자정 기준 만기까지 남은 일수. 날짜 형식 아니면 null.
function _matDaysLeft(matDate) {
  const raw = String(matDate == null ? '' : matDate).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
  const todayStr = Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd');
  const t = Date.parse(todayStr + 'T00:00:00Z');
  const m = Date.parse(raw + 'T00:00:00Z');
  if (isNaN(m) || isNaN(t)) return null;
  return Math.round((m - t) / 86400000);
}

// 남은 일수 → 알림 시점 라벨. 알림 불필요(6개월 초과)면 null.
function maturityBucket(days) {
  if (days <= 0)   return '만기일';
  if (days <= 7)   return days + '일';   // 7·6·5·4·3·2·1일: 마지막 주 매일
  if (days <= 30)  return '1개월';
  if (days <= 91)  return '3개월';
  if (days <= 183) return '6개월';
  return null;
}

function _matAlertBody(s, days, bucket) {
  const won = n => { const v = parseFloat(String(n == null ? '' : n).replace(/,/g, '')); return isFinite(v) && v ? Math.round(v).toLocaleString() + '원' : '-'; };
  const head = bucket === '만기일'
    ? (days < 0 ? '만기일이 ' + (-days) + '일 지났습니다.' : '오늘이 만기일입니다.')
    : '만기까지 ' + days + '일 남았습니다.';
  const lines = [head, '',
    '계좌: ' + (s.name || '-'),
    '원금: ' + won(s.principal),
    '만기일: ' + (s.mat_date || '-')];
  if (String(s.kind).indexOf('회전식') === 0) return lines.concat('지금 이율과 받을 이자는 앱의 은경 저축에서 확인해 주세요.').join('\n');   // 회전식의 만기이율·만기금액은 가입 때 값이라 안 맞는다
  if (s.mat_rate)   lines.push('만기이율: ' + s.mat_rate + '%');
  if (s.mat_amount) lines.push('만기시 금액: ' + won(s.mat_amount));
  return lines.join('\n');
}

// 회전 알림: 30일 전·7일 전·당일, 지나고도 확인 기록이 없으면 7일 뒤 한 번. 만기날짜와 같은 날은 위 만기 알림이 맡는다.
function _svRollAlerts(all, rolls, today) {
  const ms = d => Date.parse(d + 'T00:00:00Z'), until = new Date(ms(today) + 78 * 86400000).toISOString().slice(0, 10), out = [];   // 78 = 30일 전 알림 + 기록이 당겨질 수 있는 46일
  all.filter(s => s.status !== '종료' && String(s.kind).indexOf('회전식') === 0).forEach(function(s) {
    const recs = rolls.filter(r => r.saving_id === s.id), roll = Math.round(parseFloat(s.roll_months) || 0) || 12;
    const tol = Math.min(46, Math.floor(roll * 30 / 2) - 1);
    _svRollDates(s, recs, until, today).slice(1).forEach(function(d0) {
      const off = (r, d) => Math.abs(ms(r.date) - ms(d)), mine = r => r.type === '회전' && r.date && off(r, d0) <= tol * 86400000 && !(s.mat_date && s.final_state !== '미확인' && off(r, s.mat_date) < off(r, d0));   // 만기에 더 가까운 기록은 만기 것
      // 휴일로 밀려 다른 날로 적어 둔 예정 기록이 있으면 그 날짜로 알린다(화면과 같게)
      const est = recs.filter(r => r.state !== '확인' && mine(r)).sort((a, b) => off(a, d0) - off(b, d0) || (a.date < b.date ? -1 : 1))[0];
      const d = est ? est.date : d0;
      const days = Math.round((ms(d) - ms(today)) / 86400000);
      const sure = recs.some(r => r.state === '확인' && mine(r));
      if (sure || days > 30 || days < -14) return;
      const bucket = days > 7 ? '30일 전' : days > 0 ? '7일 전' : days === 0 ? '당일' : days <= -7 ? '확인 필요' : '';
      if (!bucket || (d === s.mat_date && days >= 0)) return;
      out.push({ s: s, date: d, days: days, bucket: bucket, key: s.id + '|' + d + '|회전' + bucket });
    });
  });
  return out;
}
function _svRollBody(a) {
  const s = a.s, won = n => { const v = parseFloat(String(n == null ? '' : n).replace(/,/g, '')); return isFinite(v) && v ? Math.round(v).toLocaleString() + '원' : '-'; };
  return [a.days > 0 ? '회전일까지 ' + a.days + '일 남았습니다.' : a.days === 0 ? '오늘이 회전일입니다.' : '회전일이 ' + (-a.days) + '일 지났는데 아직 확인 기록이 없습니다.', '',
    '계좌: ' + (s.name || '-'), '원금: ' + won(s.principal), '회전일: ' + a.date, '최종 만기: ' + (s.final_state === '미확인' ? '확인 필요' : s.mat_date || '-'), '',
    '앱의 은경 저축에서 그날 이자·세금·새 금리를 확인해 주세요.'].join('\n');
}

// 실제 발송(트리거·수동 실행). 조건 충족 + 미발송 건만 메일. 제목 예:[만기알림][SMART-1][6개월]
function sendMaturityAlerts() {
  const to = _maturityAlertTo();
  if (!to) return { success: false, error: "스크립트 속성 MATURITY_ALERT_TO 가 비어 있음" };
  const savings = getSavings();
  const props = PropertiesService.getScriptProperties();
  let sent; try { sent = JSON.parse(props.getProperty('sentMaturityAlerts') || '{}'); } catch(e) { sent = {}; }
  const outbox = [];
  savings.forEach(function(s) {
    const days = _matDaysLeft(s.mat_date);
    if (days == null) return;
    const bucket = maturityBucket(days);
    if (!bucket) return;
    const key = s.id + '|' + s.mat_date + '|' + bucket; // 만기일 포함 → 재예치 시 새 회차로 재알림
    if (sent[key]) return;
    const subject = '[만기알림][' + (s.name || '이름없음') + '][' + bucket + ']';
    _sendMail(to, subject, _matAlertBody(s, days, bucket));
    sent[key] = 1;
    outbox.push(subject);
  });
  const today = Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd'), all = _svAll();
  _svRollAlerts(all, _svRolls(), today).forEach(function(a) {
    if (sent[a.key]) return;
    const subject = '[회전알림][' + (a.s.name || '이름없음') + '][' + a.bucket + ']';
    _sendMail(to, subject, _svRollBody(a));
    sent[a.key] = 1;
    outbox.push(subject);
  });
  // 이력은 속성 하나에 9KB 까지만 들어간다 → 지금 만기날짜이거나 최근 60일 안의 것만 남긴다
  const from = Utilities.formatDate(new Date(Date.now() - 60 * 86400000), 'Asia/Seoul', 'yyyy-MM-dd'), keep = {};
  Object.keys(sent).forEach(function(k) { const x = k.split('|'); if (x[1] >= from || all.some(s => s.id === x[0] && s.mat_date === x[1])) keep[k] = 1; });
  if (outbox.length) props.setProperty('sentMaturityAlerts', JSON.stringify(keep));
  return { success: true, sent: outbox };
}

// 드라이런: 메일 안 보내고 '지금 보낼 대상'만 반환(테스트용, 계좌 데이터 포함이라 token 필요).
function previewMaturityAlerts() {
  const savings = getSavings();
  const props = PropertiesService.getScriptProperties();
  let sent; try { sent = JSON.parse(props.getProperty('sentMaturityAlerts') || '{}'); } catch(e) { sent = {}; }
  const rows = savings.map(function(s) {
    const days = _matDaysLeft(s.mat_date);
    const bucket = days == null ? null : maturityBucket(days);
    const key = bucket ? (s.id + '|' + s.mat_date + '|' + bucket) : null;
    return { name: s.name, mat_date: s.mat_date, days: days, bucket: bucket, willSend: !!(bucket && !sent[key]) };
  });
  _svRollAlerts(_svAll(), _svRolls(), Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd')).forEach(function(a) {
    rows.push({ name: a.s.name, mat_date: a.date, days: a.days, bucket: '회전 ' + a.bucket, willSend: !sent[a.key] });
  });
  return { toCount: _maturityAlertTo().split(',').filter(String).length, candidates: rows.filter(function(r){ return r.willSend; }), all: rows };
}

// 저축 자료 옮기기(금액은 비공개 시트로만). arg = '<시트ID>' 또는 '<시트ID>:dry'. 시트 열: 구분(칸·추가·기록·배당·목표), 내용(JSON).
// 여러 번 돌려도 같은 결과다(maint 는 세 번까지 다시 부른다). 로그에는 건수만 남긴다 — 공개 로그다.
function importSavings(arg) {
  const p = String(arg || '').split(':'), dry = p[1] === 'dry';
  const src = SpreadsheetApp.openById(p[0]).getSheets()[0].getDataRange().getValues().slice(1).filter(r => r[0]).map(r => ({ op: r[0], d: JSON.parse(r[1]) }));
  const sheet = getSavingsSheet(), old12 = () => sheet.getDataRange().getValues().slice(1).filter(r => r[0]).map(r => r.slice(0, 12).map(v => String(_svStr(v))));
  const before = old12(), n = { 칸: 0, 추가: 0, 기록: 0, 배당: 0, 목표: 0, 건너뜀: 0, 오류: 0 };
  const idOf = name => { const s = _svAll().filter(x => x.name === name); return s.length === 1 ? s[0].id : ''; };
  src.forEach(function(x) {
    const d = x.d;
    if (x.op === '추가') {
      if (idOf(d.name)) { n.건너뜀++; return; }
      if (!dry) { const r = addSaving(d); if (r.error) { n.오류++; return; } Utilities.sleep(5); }
    } else if (x.op === '배당') {
      if (_svRowOf(_svDivSheet(), d.year)) { n.건너뜀++; return; }
      if (!dry && saveTaxDiv(d).error) { n.오류++; return; }
    } else if (x.op === '목표') {   // 같은 이름이 있으면 건너뛴다 → 여러 번 돌려도 한 줄이고, 화면에서 고친 값을 덮지 않는다
      if (_svGoals().some(g => g.name === String(d.name || '').trim())) { n.건너뜀++; return; }
      if (_svGoalErr(d) || (!dry && saveSavingGoal(d).error)) { n.오류++; return; }
    } else {
      const id = idOf(d.name);
      if (!id && !(dry && x.op === '기록')) { n.오류++; return; }
      if (x.op === '칸') { if (!dry && updateSaving(Object.assign({}, d.set, { id: id, v: 2 })).error) { n.오류++; return; } }
      else if (x.op === '기록') { if (!dry && saveSavingRoll(Object.assign({}, d, { saving_id: id })).error) { n.오류++; return; } }
      else { n.오류++; return; }
    }
    n[x.op]++;
  });
  SpreadsheetApp.flush();
  const after = old12();
  let same = 0, diff = 0;
  before.forEach(function(r, i) { r.forEach(function(v, c) { if (after[i] && after[i][c] === v) same++; else diff++; }); });
  console.log((dry ? '[시험] ' : '') + Object.keys(n).map(k => k + ' ' + n[k]).join(' · '));
  console.log('기존 예금 ' + before.length + '줄 × 12칸: 같음 ' + same + ' · 다름 ' + diff + ' / 지금 예금 ' + after.length + '줄 · 기록 ' + _svRolls().length + '줄 · 목표 ' + _svGoals().length + '줄');
  return { success: !n.오류, n: n, same: same, diff: diff };
}
// 진단: 금액 없이 개수만. 사본 탭이 있으면 앞 12칸을 칸 단위로 대조한다.
function _diagSavings() {
  const a = getSavingsAll(), cnt = (l, k) => JSON.stringify(l.reduce((o, x) => { o[x[k] || '빈칸'] = (o[x[k] || '빈칸'] || 0) + 1; return o; }, {}));
  console.log('예금 ' + a.savings.length + ' 종류 ' + cnt(a.savings, 'kind') + ' 상태 ' + cnt(a.savings, 'status'));
  console.log('기록 ' + a.rolls.length + ' 구분 ' + cnt(a.rolls, 'type') + ' 상태 ' + cnt(a.rolls, 'state') + ' · 들어온날 적은 기록 ' + a.rolls.filter(r => r.paid_date).length + ' · 주인 없는 기록 ' + a.rolls.filter(r => !a.savings.some(s => s.id === r.saving_id)).length + ' · 배당 ' + a.divs.length + '해 · 목표 ' + a.goals.length);
  const ss = SpreadsheetApp.openById(SHEET_ID), bak = ss.getSheets().filter(s => s.getName().indexOf('은경저축_사본_') === 0).pop();   // 가장 최근 사본
  if (bak) {
    const now = {}; let same = 0; const diff = [];
    getSavingsSheet().getDataRange().getValues().slice(1).forEach(r => { now[String(r[0])] = r; });
    bak.getDataRange().getValues().slice(1).filter(r => r[0]).forEach(function(r) {
      const m = now[String(r[0])];
      for (let c = 0; c < 12; c++) if (m && String(_svStr(m[c])) === String(_svStr(r[c]))) same++; else diff.push(SV_HEAD[c]);
    });
    console.log('사본(' + bak.getName() + ')과 앞 12칸 대조: 같음 ' + same + ' · 다름 ' + diff.length + (diff.length ? ' (' + diff.join(',') + ')' : ''));
  } else console.log('사본 탭 없음');
  console.log('회전 알림 대상 ' + _svRollAlerts(a.savings, a.rolls, Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd')).map(x => x.bucket).join(',') + ' · 발송이력 ' + (PropertiesService.getScriptProperties().getProperty('sentMaturityAlerts') || '').length + '자');
  return { success: true };
}

// 하루 1회(오전 8시 KST) 트리거 설치 — 편집기에서 한 번만 실행하면 됨.
function installMaturityTrigger() {
  ScriptApp.getProjectTriggers().forEach(function(t) {
    if (t.getHandlerFunction() === 'sendMaturityAlerts') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('sendMaturityAlerts').timeBased().everyDays(1).atHour(8).create();
  return { success: true, msg: '매일 오전 8시(KST) 만기 알림 트리거 설치됨' };
}

// ── 환율 ──────────────────────────────────
// 그 달의 USD/KRW 종가. 분배금은 '받은 달'의 환율로 기록해야 지난 달 합계가 안 흔들린다.
// 이번 달은 아직 안 끝났으므로 지금 값이 나온다(그때 가서 확정된 값으로 덮지는 않는다 —
// 받은 시점 환율이라는 뜻에서 그 편이 맞다). 실패하면 오늘 환율로 떨어진다.
function monthlyUsdKrw(year, month) {
  const key = 'usdkrw_' + year + '_' + month;
  const cache = CacheService.getScriptCache();
  const hit = cache.get(key);
  if (hit) return parseFloat(hit);
  try {
    const url = 'https://query1.finance.yahoo.com/v8/finance/chart/USDKRW=X?interval=1mo&range=5y';
    const res = UrlFetchApp.fetch(url, { muteHttpExceptions: true, headers: { 'User-Agent': 'Mozilla/5.0' } });
    const r = JSON.parse(res.getContentText()).chart.result[0];
    const ts = r.timestamp, close = r.indicators.quote[0].close;
    for (let i = ts.length - 1; i >= 0; i--) {
      if (close[i] == null) continue;
      const d = new Date(ts[i] * 1000);
      // 월봉 시각은 UTC 기준이라 KST 로 보면 전달 말일이 될 수 있다 → KST 로 환산해 판정한다.
      const ym = Utilities.formatDate(d, 'Asia/Seoul', 'yyyy-M').split('-');
      if (Number(ym[0]) === Number(year) && Number(ym[1]) === Number(month)) {
        cache.put(key, String(close[i]), 21600);
        return Math.round(close[i] * 100) / 100;
      }
    }
  } catch(e) {}
  return fetchExchangeRate();
}
function fetchExchangeRate() {
  const cache = CacheService.getScriptCache();
  const hit = cache.get('exchange_rate');
  if (hit) return parseFloat(hit);
  try {
    const url = 'https://query1.finance.yahoo.com/v8/finance/chart/USDKRW=X?interval=1d&range=1d';
    const res = UrlFetchApp.fetch(url, { muteHttpExceptions: true, headers: { 'User-Agent': 'Mozilla/5.0' } });
    const json = JSON.parse(res.getContentText());
    const rate = json.chart.result[0].meta.regularMarketPrice;
    cache.put('exchange_rate', String(rate), 3600);
    const config = getSheet('config');
    const rows = config.getDataRange().getValues();
    for (let i = 1; i < rows.length; i++) {
      if (rows[i][0] === 'exchange_rate') { config.getRange(i+1, 2).setValue(rate); return rate; }
    }
    return rate;
  } catch(e) {
    const config = getSheet('config');
    const rows = config.getDataRange().getValues();
    for (let i = 1; i < rows.length; i++) { if (rows[i][0] === 'exchange_rate') return rows[i][1]; }
    return 1447;
  }
}

// ── 유틸 ──────────────────────────────────
// 스프레드시트 핸들은 실행 1회당 한 번만 연다. openById는 호출마다 수백ms~초 단위라
// 탭을 여러 개 읽는 getBootstrap에서 그대로 누적됐다. 전역은 실행 끝나면 사라진다.
let _ss = null;
function getSheet(name) {
  if (!_ss) _ss = SpreadsheetApp.openById(SHEET_ID);
  return _ss.getSheetByName(name);
}
function deleteRowById(sheetName, id) {
  const sheet = getSheet(sheetName);
  const rows = sheet.getDataRange().getValues();
  for (let i = rows.length - 1; i >= 1; i--) {
    if (rows[i][0].toString() === id.toString()) { sheet.deleteRow(i+1); return; }
  }
}

// KRW 티커 6자리 leading zero 보정 유틸
function padTicker(ticker, currency) {
  if (currency === 'KRW' && ticker && ticker.length < 6) {
    return ticker.padStart(6, '0');
  }
  return ticker;
}

function getStockInfo(ticker, currency) {
  ticker = padTicker(ticker, currency);
  try {
    if (currency === 'KRW') {
      const res = UrlFetchApp.fetch('https://polling.finance.naver.com/api/realtime/domestic/stock/' + ticker, { muteHttpExceptions: true });
      const json = JSON.parse(res.getContentText());
      if (json.datas && json.datas[0]) {
        const d = json.datas[0];
        return { name: d.stockName || d.itemName || d.name || '', success: true };
      }
    } else {
      const res = UrlFetchApp.fetch('https://query1.finance.yahoo.com/v8/finance/chart/' + ticker + '?interval=1d&range=1d', { muteHttpExceptions: true, headers: { 'User-Agent': 'Mozilla/5.0' } });
      const json = JSON.parse(res.getContentText());
      if (json.chart.result && json.chart.result[0]) return { name: json.chart.result[0].meta.longName || ticker, success: true };
    }
  } catch(e) {}
  return { success: false };
}

function getStockList() {
  const sheet = getSheet('stocks');
  const rows = sheet.getDataRange().getValues();
  if (rows.length <= 1) return [];
  return rows.slice(1).filter(r => r[0]).map(r => ({ ticker: r[0], name: r[1], currency: r[2], div_cycle: r[3] || '' }));
}

function getStockPrice(ticker, currency) {
  ticker = padTicker(ticker, currency);
  const cache = CacheService.getScriptCache();
  const cacheKey = 'price_' + ticker;
  const cached = cache.get(cacheKey);
  if (cached) return JSON.parse(cached);
  try {
    if (currency === 'KRW') {
      const res = UrlFetchApp.fetch('https://polling.finance.naver.com/api/realtime/domestic/stock/' + ticker, { muteHttpExceptions: true });
      const json = JSON.parse(res.getContentText());
      if (json.datas && json.datas[0]) {
        const d = json.datas[0];
        const stripComma = v => parseFloat((v||'0').toString().replace(/,/g,'')) || 0;
        const current = stripComma(d.closePrice || d.tradePrice);
        const diff    = stripComma(d.compareToPreviousClosePrice);
        const prev    = current - diff;
        const result  = { success: true, current, prev: prev > 0 ? prev : 0, change: parseFloat(d.fluctuationsRatio || 0) };
        cache.put(cacheKey, JSON.stringify(result), 21600);
        return result;
      }
    } else {
      const res = UrlFetchApp.fetch('https://query1.finance.yahoo.com/v8/finance/chart/' + ticker + '?interval=1d&range=1d', { muteHttpExceptions: true, headers: { 'User-Agent': 'Mozilla/5.0' } });
      const json = JSON.parse(res.getContentText());
      if (json.chart.result && json.chart.result[0]) {
        const meta = json.chart.result[0].meta;
        const result = { success: true, current: meta.regularMarketPrice, prev: meta.chartPreviousClose, change: ((meta.regularMarketPrice - meta.chartPreviousClose) / meta.chartPreviousClose * 100).toFixed(2) };
        cache.put(cacheKey, JSON.stringify(result), 21600);
        return result;
      }
    }
  } catch(e) {}
  return { success: false };
}

function getStockHistory(ticker, currency, days) {
  ticker = padTicker(ticker, currency);
  days = parseInt(days) || 5;
  const cache = CacheService.getScriptCache();
  const cacheKey = 'hist_' + ticker + '_' + days;
  const cached = cache.get(cacheKey);
  if (cached) return JSON.parse(cached);
  try {
    if (currency === 'KRW') {
      // ⚠️ 네이버 fchart(siseJson)를 쓰다가 2026-09-12 에 야후로 옮겼다. 네이버가 'Npay 증권'으로
      // 개편되면서 그 엔드포인트가 **헤더 행만 주고 데이터를 안 준다**(실측 70 bytes).
      // 이 함수가 조용히 빈 배열을 돌려주고 있었다 — _closeOnDate 와 같은 소스를 쓰도록 통일했다.
      const range = days <= 5 ? '5d' : days <= 30 ? '1mo' : days <= 90 ? '3mo' : '1y';
      const prices = _yahooDaily(_yahooSymbol(ticker, 'KRW'), range, 'Asia/Seoul')
        .slice(-days).map(r => r.close).filter(p => p > 0);
      const result = { success: true, prices };
      cache.put(cacheKey, JSON.stringify(result), 21600);
      return result;
    } else {
      const res = UrlFetchApp.fetch('https://query1.finance.yahoo.com/v8/finance/chart/' + ticker + '?interval=1d&range=' + days + 'd', { muteHttpExceptions: true, headers: { 'User-Agent': 'Mozilla/5.0' } });
      const json = JSON.parse(res.getContentText());
      if (json.chart.result && json.chart.result[0]) {
        const result = { success: true, prices: (json.chart.result[0].indicators.quote[0].close || []).filter(p => p != null) };
        cache.put(cacheKey, JSON.stringify(result), 21600);
        return result;
      }
    }
  } catch(e) {}
  return { success: false, prices: [] };
}

// ACE papi 공용 fetch: 브라우저형 헤더로 WAF 회피 시도. HTML이 오면 차단으로 보고 명시적 에러.
// (2026-07: papi가 Apps Script 요청에 HTML 차단 페이지를 반환하기 시작 — 원인 추정: 구글 IP/봇 필터)
function fetchAceApi(url) {
  const res = UrlFetchApp.fetch(url, { muteHttpExceptions: true, headers: {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
    'Accept': 'application/json, text/plain, */*',
    'Accept-Language': 'ko-KR,ko;q=0.9',
    'Referer': 'https://www.aceetf.co.kr/'
  }});
  const text = res.getContentText('UTF-8');
  if (text.trim().charAt(0) === '<') throw new Error('ACE API 차단 (HTTP ' + res.getResponseCode() + ', HTML 응답)');
  return JSON.parse(text);
}

function _kodexNoticeRows(html) {
  return [...html.matchAll(/notice-view\.do\?no=(\d+)[^"]*"[^>]*>([\s\S]*?)<\/a>/g)].map(m => {
    const inner = m[2].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(), date = (inner.match(/\d{4}\.\d{2}\.\d{2}/) || [''])[0];
    return { title: inner.replace(date, '').trim(), date: date, url: 'https://www.samsungfund.com/etf/lounge/notice-view.do?no=' + m[1] };
  });
}
// 분배금 분류 목록(items)에 다른 분류로 올라온 분배 변경·특별 글(more)을 최신순으로 끼운다. 시험 node tools/test_kodex_notice.js
function _kodexAddChanges(items, more, nowMs) {
  const out = items.slice();
  more.forEach(n => {
    if (!/분배|특별\s*배당/.test(n.title) || !/변경|정정|앞당|늦춰|늦추|미뤄|특별|추가|임시/.test(n.title) || /이벤트|퀴즈/.test(n.title)) return;
    const m = String(n.date).match(/(\d{4})\.(\d{2})\.(\d{2})/);
    if (!m || nowMs - new Date(+m[1], +m[2] - 1, +m[3]).getTime() > 45 * 864e5 || out.some(x => x.url === n.url)) return;
    const at = out.findIndex(x => String(x.date) < n.date);
    out.splice(at < 0 ? out.length : at, 0, n);
  });
  return out;
}

// ── ETF 공지 프록시 ──
function getEtfNotices(source) {
  // 5건이면 정기 월중·월말 공지만으로 두세 달치가 다 차서, 특별분배·정정 같은 비정기 건이
  // 목록 밖으로 밀려난다(분배탭 카드 하단 '특별 공지' 줄이 그걸 쓴다). 같은 요청 한 번에서
  // 더 파싱할 뿐이라 비용은 그대로다.
  const NOTICE_MAX = 20;
  // '분배금'만 남기면 **'분배 지급주기 변경 안내'처럼 회차가 통째로 바뀌는 공지가 통째로 걸러진다.**
  // 정작 제일 중요한 공지인데 앱 어디에도 안 나왔다 → '분배'로 넓힌다(분배금·분배주기·분배 지급 …).
  // '특별배당'은 분배라는 말 없이 올라오기도 한다(TIGER 2026-11-16 '…리츠 특별배당금 관련 안내') — 안내·공지 글만 남긴다.
  const NOTICE_KEEP_RE = /분배|특별\s*배당.*(안내|공지|지급)/;
  const cache = CacheService.getScriptCache();
  // ⚠️ **캐시 키를 올리지 마라.** 올리는 순간 6개사 캐시가 통째로 무효가 되고, 앱을 열 때마다
  // 서버측 스크랩 4건(kodex·ace·rise·sol)이 새로 돌면서 Apps Script 실행 줄에 서서
  // getBootstrap·getHoldings 까지 그 뒤에 밀린다 → **모든 메뉴가 빙빙 돈다**(WORKLOG 90·142).
  // 필터를 넓혀도 캐시는 TTL(2~6시간)로 알아서 갈린다. 키는 그대로 둔다.
  const cacheKey = 'notices_v2_' + source;
  const cached = cache.get(cacheKey);
  if (cached) return JSON.parse(cached);
  try {
    let items = [];
    let diag = '';   // '0건'일 때 상류가 무엇을 줬는지(응답 코드·길이) — 차단 페이지와 구조 변경을 가린다
    if (source === 'kodex') {
      const html = UrlFetchApp.fetch('https://www.samsungfund.com/etf/lounge/notice.do?category=DIVIDEND', { muteHttpExceptions: true }).getContentText('UTF-8');
      const matches = [...html.matchAll(/notice-view\.do\?no=(\d+)[^"]*"[^>]*>([\s\S]*?)<\/a>/g)];
      matches.slice(0, NOTICE_MAX).forEach(m => {
        const inner = m[2].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
        const date = (inner.match(/\d{4}\.\d{2}\.\d{2}/) || [''])[0];
        items.push({ title: inner.replace(date, '').trim(), date, url: 'https://www.samsungfund.com/etf/lounge/notice-view.do?no=' + m[1] });
      });
      // '분배금 지급일 변경 안내'(2026-12-24)는 분배금 분류가 아니라 전체 목록에만 올라와 빠졌다 → 전체 목록의 분배 변경·특별 글을 더한다.
      // 전체 목록은 첫 쪽(10건)뿐이라 곧 밀려난다 — 저장해 둔 목록의 변경 글도 45일까지 이어 쓴다.
      if (items.length) {
        let extra = [];
        try {
          const all = UrlFetchApp.fetch('https://www.samsungfund.com/etf/lounge/notice.do', { muteHttpExceptions: true }).getContentText('UTF-8');
          extra = _kodexNoticeRows(all);
        } catch (e) { console.log('KODEX 전체 공지 목록 실패 ' + e); }
        items = _kodexAddChanges(items, extra.concat((_readLastNotices('kodex') || {}).items || []), Date.now()).slice(0, NOTICE_MAX);
      }
    } else if (source === 'ace') {
      const json = fetchAceApi('https://papi.aceetf.co.kr/api/notices?categoryNo=61&page=1&searchValue=');
      (json.data || []).slice(0, NOTICE_MAX).forEach(n => items.push({ title: n.title || '', date: (n.regDate || '').replace(/-/g, '.'), url: 'https://www.aceetf.co.kr/cs/notice/' + n.id }));
    } else if (source === 'rise') {
      // KB 사이트가 막히면(해외 차단, 2026-10-05~) RISE 네이버 블로그 글 목록으로 대신한다.
      let rn = [];
      // KB 가 막혔으면 _riseGet 이 집 탭 사본을 읽는다(실패 기록 'riseSiteDown' 이 있으면 KB 는 건너뛰고 바로 사본).
      try { rn = _riseNotices(); } catch (e) { console.log('RISE 공지 KB·탭 사본 실패: ' + e); }
      if (!rn.length) rn = _riseBlogNotices();
      rn.forEach(n => {
        if (items.length >= NOTICE_MAX) return;
        if (!NOTICE_KEEP_RE.test(n.title)) return;
        items.push({ title: n.title, date: n.date, url: n.url || ('https://kbam.co.kr/support/notice/' + n.id) });
      });
    } else if (source === 'sol') {
      // SOL은 홈페이지가 아니라 네이버 블로그에 분배금 공지를 올린다(홈페이지는 늦거나 누락).
      // 그래서 목록도 블로그에서 받고, 클릭하면 블로그 글로 이동시킨다.
      _solNotices().filter(n => NOTICE_KEEP_RE.test(n.title) && !/이벤트/.test(n.title)).slice(0, NOTICE_MAX).forEach(n => items.push({
        title: n.title,
        date: String(n.date).slice(0, 10).replace(/-/g, '.'),
        url: n.logNo ? 'https://blog.naver.com/soletf/' + n.logNo : 'https://blog.naver.com/soletf'
      }));
    } else if (source === 'hanaro') {
      _hanaroNotices().filter(n => NOTICE_KEEP_RE.test(n.title)).slice(0, NOTICE_MAX).forEach(n => items.push({
        title: n.title, date: n.date.replace(/-/g, '.'), url: HANARO_BASE + '/customer/notice/' + n.id
      }));
    } else if (source === 'kiwoom') {
      const html = UrlFetchApp.fetch(KIWOOM_BASE + '/service/notice/KO05020101T', KIWOOM_OPT).getContentText('UTF-8');
      for (const m of html.matchAll(/fnDetail\('(\d+)'\);">([\s\S]*?)<\/a>\s*<\/td>\s*<td>([\d.]+)<\/td>/g)) {
        const title = m[2].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
        if (items.length >= NOTICE_MAX || !NOTICE_KEEP_RE.test(title)) continue;
        items.push({ title, date: m[3], url: KIWOOM_BASE + '/service/notice/KO05020102T?noticeNo=' + m[1] });
      }
    } else if (source === 'tiger') {
      // 서버측 파싱(브라우저 CORS 회피). 공개 프록시가 이 액션을 중계한다.
      const fd = 'firstIndex=0&listCnt=20&pageIndex=1&detailsKey=&q=';
      const res = UrlFetchApp.fetch('https://investments.miraeasset.com/tigeretf/ko/customer/notice/list.ajax', { method:'post', payload:fd, headers:{'Content-Type':'application/x-www-form-urlencoded','User-Agent':'Mozilla/5.0'}, muteHttpExceptions:true });
      const html = res.getContentText('UTF-8');
      diag = ' (HTTP ' + res.getResponseCode() + ', ' + html.length + '자, li ' + (html.split('<li').length - 1) + ', ' + html.slice(0, 120).replace(/\s+/g, ' ') + ')';
      html.split('<li').slice(1).forEach(b => {
        if (items.length >= NOTICE_MAX || !NOTICE_KEEP_RE.test(b)) return;
        const titleM = b.match(/class="txt"[^>]*>([\s\S]*?)<\//);
        if (!titleM) return;
        const title = titleM[1].replace(/<[^>]+>/g,'').replace(/\s+/g,' ').trim();
        if (!NOTICE_KEEP_RE.test(title)) return;
        const keyM = b.match(/'(\d+)'/);
        const dateM = b.match(/class="item-date"[^>]*>([\s\S]*?)<\//);
        items.push({ title, date: dateM ? dateM[1].replace(/<[^>]+>/g,'').trim() : '', url: keyM ? 'https://investments.miraeasset.com/tigeretf/ko/customer/notice/view.do?detailsKey=' + keyM[1] : '#' });
      });
    } else if (source === 'plus') {
      // 한화(plusetf) 는 구글 서버에서 자주 타임아웃·DNS 실패가 난다(2026-09-12·09-14 실측).
      // 한 번 실패했다고 포기하지 않고 www 없는 호스트로 한 번 더 친다 — 그래도 안 되면
      // catch 로 넘어가 _noticeFallback 이 마지막 성공분을 돌려준다.
      let html = '';
      const _plusUrls = ['https://www.plusetf.co.kr/customer/notice/list', 'https://plusetf.co.kr/customer/notice/list'];
      for (let i = 0; i < _plusUrls.length; i++) {
        try {
          html = UrlFetchApp.fetch(_plusUrls[i], { headers:{'User-Agent':'Mozilla/5.0'}, muteHttpExceptions:true }).getContentText('UTF-8');
          if (html) break;
        } catch(e) { if (i === _plusUrls.length - 1) { html = _plusMirrorGet('list.html'); var _plusViaPc = true; } }
      }
      const re = /href="(\/customer\/notice\/detail\?n=\d+)"[^>]*>([\s\S]*?)<\/a>/g;
      let m;
      while ((m = re.exec(html)) && items.length < NOTICE_MAX) {
        const txt = m[2].replace(/<[^>]+>/g,' ').replace(/\s+/g,' ').trim();
        if (!NOTICE_KEEP_RE.test(txt)) continue;
        const date = (txt.match(/\d{4}\.\d{2}\.\d{2}/) || [''])[0];
        items.push({ title: txt.replace(date,'').trim(), date, url: 'https://www.plusetf.co.kr' + m[1] });
      }
    }
    if (!items.length && source === 'tiger') {
      // 미래에셋이 구글 서버를 막는 동안 PC 가 받아 올린 목록(tools/tiger_relay.py)을 쓴다. 
      // 직접 읽기가 되살아나면 그 목록이 캐시·마지막 성공분을 덮는다.
      const rl = _tigerRelay();
      // 2026-11-05: 30분만 캐시에 넣는다 — 안 넣으면 묶음(getEtfNoticesAll)과 공개 예비본이 '마지막 성공분'(10/13)을
      // 내보내 10/28 공지가 첫 화면·예비본에서 빠졌다.
      // 2026-12-22: 그 30분이 지나면 공지창 밖(13~22일)엔 다시 채울 실행이 없어 묶음이 또 10/13 목록으로 돌아갔다 → 마지막 성공분에도 넣는다.
      if (rl) {
        const res = { success: true, items: rl.items, relay: true, savedAt: rl.savedAt, error: '0건' + diag };
        try { cache.put(cacheKey, JSON.stringify(res), 1800); } catch(e) {}
        _saveLastNotices(source, rl.items);
        return res;
      }
    }
    if (!items.length) return _noticeFallback(source, '0건' + diag);   // 상류는 응답했는데 못 읽은 경우
    const result = { success: true, items };
    if (source === 'plus' && _plusViaPc) result.relay = true;   // PC 사본으로 읽음 — tools/tiger_relay.py 가 이 표시를 보고 계속 올린다
    cache.put(cacheKey, JSON.stringify(result), distCacheTtlSec()); // 0건은 캐시 안 함(일시 실패 장기 캐시 방지)
    _saveLastNotices(source, items);
    return result;
  } catch(e) {
    return _noticeFallback(source, e.toString());
  }
}

// ── 공지 '마지막 성공분' 영구 보관 ────────────────────────────────────────────
// 왜: 스크립트캐시는 TTL(2~6시간)이라 상류가 그보다 오래 죽어 있으면 카드가 통째로 빈다.
// 그때 화면이 "9월 공지 아직 없음"이라고 써서 **공시를 낸 운용사를 안 냈다고 표시했다**
// (2026-09-14 PLUS. 한화 사이트가 구글 서버에서 타임아웃인데 화면은 '없음'이라고 했다).
// 없는 것과 못 읽은 것은 다른 상태다. 마지막으로 읽은 목록을 언제 읽었는지와 함께 남겨,
// 상류가 며칠 죽어도 지난 공지를 계속 보여주고 화면이 그 사실을 밝히게 한다.
const _LASTN_MAX = 12;   // 속성값 상한 9KB — 제목이 긴 KODEX 기준으로도 여유 있다
function _saveLastNotices(source, items) {
  try {
    PropertiesService.getScriptProperties().setProperty('lastN_' + source, JSON.stringify({
      items: items.slice(0, _LASTN_MAX),
      savedAt: Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd HH:mm')
    }));
  } catch(e) {}   // 저장 실패가 조회를 막으면 안 된다
}
function _readLastNotices(source) {
  try {
    const raw = PropertiesService.getScriptProperties().getProperty('lastN_' + source);
    if (!raw) return null;
    const v = JSON.parse(raw);
    return (v && (v.items || []).length) ? v : null;
  } catch(e) { return null; }
}
// 실패했을 때 돌려줄 응답. 마지막 성공분이 있으면 그걸 주되 fallback/savedAt 으로 밝힌다.
function _noticeFallback(source, err) {
  const last = _readLastNotices(source);
  const items = last ? last.items.slice() : [];
  const derived = _derivedNotice(source, items[0] && items[0].date);
  if (derived) items.unshift(derived);          // 저장분보다 새 회차가 있으면 맨 위에
  if (items.length) return { success: true, items: items, fallback: true, savedAt: last ? last.savedAt : '', error: err };
  return { success: false, items: [], error: err };
}

// 목록을 못 읽었는데 **분배 데이터에는 이번 회차가 들어와 있는** 경우를 메운다.
// 왜 필요한가: plusetf.co.kr 은 해외 IP 에서 DNS 조차 안 된다(2026-09-14 GitHub 러너 curl exit 6,
// 구글 서버에서도 간헐 실패). 반면 분배 데이터는 smarttoday 폴백이 있어 새 회차가 들어온다.
// 그러면 '공시가 났다는 사실'은 우리가 이미 아는 것이다 — 목록을 못 읽었다고 새 회차를 감추면
// 화면이 지난달 공지만 보여주게 된다. 공시일과 회차만으로 한 줄을 만들고 원문 목록으로 링크한다.
// (없는 공지를 지어내는 게 아니다. 공시일은 실제 파싱 결과에서 온다.)
function _derivedNotice(source, newestSavedDate) {
  try {
    const sc = readDistCache(source);
    const it = sc && sc.payload && (sc.payload.items || [])[0];
    const pub = it && it.sched && it.sched['공시일'];        // 예: '9월 10일'
    if (!pub || !sc.cycleKey) return null;
    const m = String(pub).match(/(\d{1,2})\s*월\s*(\d{1,2})\s*일/);
    if (!m) return null;
    const year = sc.cycleKey.slice(0, 4);
    const date = year + '.' + ('0' + m[1]).slice(-2) + '.' + ('0' + m[2]).slice(-2);
    if (newestSavedDate && date <= newestSavedDate) return null;   // 저장분이 이미 이 회차를 담고 있다
    const cyc = sc.cycleKey.slice(-1) === '중' ? '월중' : '월말';
    return { title: m[1] + '월 분배금 공지(' + cyc + ')', date: date,
             url: ISSUER_NOTICE_URL[source] || '#', derived: true };
  } catch(e) { return null; }
}
// 저장소를 지금 채운다(runMaint 전용). 스크립트캐시가 살아 있는 동안엔 스크랩이 안 돌아
// _saveLastNotices 가 안 불린다 — 배포 직후엔 보호막이 비어 있다는 뜻이라 한 번 태워 둔다.
// arg 로 운용사 하나만 지정할 수 있다(6곳을 한 실행에 돌리면 느린 곳 때문에 오래 걸릴 때).
// ⛔ **캐시를 먼저 지우지 마라.** 처음엔 `cache.remove()` 후 재스크랩으로 짰는데, 상류가 죽어
// 있던 PLUS 에서 **살아 있던 캐시까지 날려 아무것도 없는 상태로 만들었다**(2026-09-14 실제로
// 겪음). 캐시에 값이 있으면 그대로 저장소에 옮기고, **비어 있을 때만** 새로 긁는다.
// 잘못 들어간 분배 데이터를 지운다(runMaint 전용). 분배캐시 시트의 그 운용사 행 + 스크립트캐시
// (dist2_<source>, 폴백 결과를 통째로 담는 dist2_ALL)를 함께 비운다 — 셋 중 하나라도 남으면
// 다음 조회가 그걸 다시 집어 온다. 2026-09-15 에 PLUS 가 6월 기사를 물어 6월 금액을 9월 회차로
// 띄운 것을 걷어내려고 만들었다. 지운 뒤 다음 조회 때 새로 파싱된다.
// ⛔ **기본은 이번 회차 한 행만 지운다.** 처음 판은 그 운용사의 모든 행을 지웠는데, 만들자마자
// PLUS 에 돌려 **지난 회차 3행(8월 월중·8월 월말·7월 월말)까지 날렸다**(2026-09-15). 지난 회차는
// 다시 스크랩되지 않아 분배율 추이에서 영영 빈다. 잘못된 값은 늘 '이번 회차' 행에만 들어온다.
// 정말 전부 지워야 하면 'plus:all' 처럼 명시해라.
function clearDistCache(arg) {
  const [source, scope] = String(arg || '').split(':');
  if (!source) return { success: false, error: '운용사를 지정해라 (예: plus, plus:all)' };
  const cache = CacheService.getScriptCache();
  cache.remove('dist2_' + source);
  cache.remove('dist2_ALL');
  cache.remove('notices_v2_' + source);   // 공지 목록도 새로 받게(경로를 바꿨을 때 6시간 기다리지 않도록)
  const all = scope === 'all';
  const need = currentCycleKey();
  let removed = 0, kept = 0;
  try {
    const sh = _distCacheSheet();
    const rows = sh.getDataRange().getValues();
    for (let i = rows.length - 1; i >= 1; i--) {
      if (rows[i][0] !== source) continue;
      if (all || rows[i][3] === need) { sh.deleteRow(i + 1); removed++; }
      else kept++;
    }
  } catch(e) { return { success: false, error: e.toString() }; }
  console.log(' | ' + source + ': ' + (all ? '전체' : '이번 회차(' + need + ')') + ' ' + removed
    + '행 삭제 · 지난 회차 ' + kept + '행 유지 · dist2_' + source + '·dist2_ALL 비움');
  return { success: true, source: source, scope: all ? 'all' : need, rowsRemoved: removed, rowsKept: kept };
}

// 집 탭(·PC) 중계가 새 공지 사본을 올리면 relay-push.yml 이 부른다(runMaint, arg=운용사). 저장분을 버리고 그 운용사만
// 바로 새로 읽어 둔다 — 30분 감지 주기·중계본 30분 캐시를 기다리지 않게(2026-11-24 탭 공시 시간 10분 확인과 짝).
function onRelayPush(src) {
  const s = String(src || '').trim();
  if (DIST_SOURCE_IDS.indexOf(s) < 0) return { success: false, error: '운용사 이름이 아님: ' + s };
  const cache = CacheService.getScriptCache();
  ['tigerRelay', 'notices_v2_' + s, 'dist2_' + s, 'dist2_ALL'].forEach(k => cache.remove(k));
  let r = {};
  try { r = getDistribution(s, true) || {}; } catch (e) { r = { error: String(e) }; }
  try { getEtfNotices(s); } catch (e) { console.log(s + ' 공지 목록 실패 ' + e); }
  console.log(' | ' + s + ' 새로 읽음: ' + (r.items || []).length + '건 · ' + (r.title || r.error || ''));
  return { success: !!(r.items || []).length, n: (r.items || []).length };
}

function seedLastNotices(only) {
  const cache = CacheService.getScriptCache();
  const list = only ? [only] : DIST_SOURCE_IDS;
  const out = {};
  list.forEach(s => {
    const hit = cache.get('notices_v2_' + s);
    if (hit) {
      try {
        const v = JSON.parse(hit);
        if ((v.items || []).length) {
          _saveLastNotices(s, v.items);
          out[s] = { count: v.items.length, fromCache: true, error: '' };
          console.log(' | ' + s + ': ' + v.items.length + '건 ✅ (캐시에서 저장)');
          return;
        }
      } catch(e) {}
    }
    const r = getEtfNotices(s);
    out[s] = { count: (r.items || []).length, fallback: !!r.fallback, error: r.error || '' };
    console.log(' | ' + s + ': ' + out[s].count + '건' + (r.fallback ? ' (마지막 성공분으로 응답)' : '') + (r.error ? ' ⛔ ' + r.error : ' ✅'));
  });
  const p = PropertiesService.getScriptProperties().getProperties();
  console.log(' | 저장된 곳: ' + DIST_SOURCE_IDS.filter(s => p['lastN_' + s]).join(', '));
  return out;
}

// TIGER 목록을 구글 서버가 실제로 무엇으로 받는지 본다(runMaint 전용). 2026-10-29: 같은 요청이
// 우리 PC 에선 20건 나오는데 서버에선 '0건' → 응답 코드·길이·앞부분을 찍어 차단 페이지인지 가린다.
function _probeTiger() {
  const fd = 'firstIndex=0&listCnt=20&pageIndex=1&detailsKey=&q=';
  const r = UrlFetchApp.fetch('https://investments.miraeasset.com/tigeretf/ko/customer/notice/list.ajax', { method:'post', payload:fd, headers:{'Content-Type':'application/x-www-form-urlencoded','User-Agent':'Mozilla/5.0'}, muteHttpExceptions:true });
  const html = r.getContentText('UTF-8');
  const out = { code: r.getResponseCode(), len: html.length, li: html.split('<li').length - 1, head: html.slice(0, 400).replace(/\s+/g, ' ') };
  console.log(' | ' + JSON.stringify(out));
  return out;
}

// 6개사 공지를 한 실행에서 반환 — 스크립트캐시에 있는 것만 담고, 없는 곳은 stale:true로 표시만 한다.
// 왜: 프론트가 운용사별로 6번 치면 캐시 미스 1건이 10초씩 걸려 탭 진입이 11초가 됐다. 그렇다고 한 실행에서
// 6개사를 순차 스크랩하면 오히려 더 느리므로, stale인 곳만 프론트가 병렬로 개별 요청해 캐시를 채운다.
function getEtfNoticesAll() {
  let hits = {};
  // ⚠️ 키는 getEtfNotices의 cacheKey와 반드시 같아야 한다. **두 번 어긋났다.**
  // ① v3로 올렸을 때 여기를 안 고쳤고, ② 그 뒤 getEtfNotices만 v2로 되돌리고 여기는 v3로 남아
  // 2026-09-14까지 그대로였다. 어긋나면 벌크가 6개사 전부 stale로 나가고(= 프론트가 운용사별로
  // 6번 실시간 스크랩) 그때그때 느린 곳이 타임아웃 나 **열 때마다 다른 운용사가 빠진다.**
  // PC와 폰이 서로 다른 화면을 보여준 것이 이 증상이었다.
  const key = s => 'notices_v2_' + s;
  try { hits = CacheService.getScriptCache().getAll(DIST_SOURCE_IDS.map(key)) || {}; } catch(e) {}
  const sources = {};
  DIST_SOURCE_IDS.forEach(s => {
    let v = null;
    if (hits[key(s)]) { try { v = JSON.parse(hits[key(s)]); } catch(e) {} }
    if (v && (v.items || []).length) { sources[s] = v; return; }
    // 캐시에 없으면 마지막 성공분을 실어 보낸다 — 프론트는 이걸 화면에 띄운 채로 재조회하고,
    // 재조회가 실패해도 빈 카드 대신 이 값이 남는다. stale 은 그대로 둬야 재조회가 돈다.
    const last = _readLastNotices(s);
    sources[s] = last
      ? { items: last.items, stale: true, fallback: true, savedAt: last.savedAt }
      : { items: [], stale: true };
  });
  return { success: true, sources: sources, changes: _noticeChanges() };
}

// ── 분배금 공지 ──
function getDistribution(source, force) {
  const cache = CacheService.getScriptCache();
  const cacheKey = 'dist2_' + source;

  // 적응형 시트캐시: 이번 달 현재 회차를 이미 받았으면 파싱 스킵하고 시트값 반환
  if (!force) {
    const sc = readDistCache(source);
    if (sc && sc.payload) {
      const need = currentCycleKey();               // 예: '2026-06-말'
      const parsedItems = sc.payload.items || [];
      // 회차 일치 + 신선(TTL 내)할 때만 캐시 반환. 공시 임박 구간엔 2시간마다 재파싱해
      // 새로 올라온 공지(예: KODEX 월중)를 놓치지 않는다.
      if (parsedItems.length && sc.cycleKey === need) {
        const saved = sc.savedAt instanceof Date
          ? sc.savedAt
          : new Date(String(sc.savedAt).replace(' ', 'T') + ':00+09:00');
        if (!isNaN(saved) && (Date.now() - saved.getTime()) < distCacheTtlSec() * 1000) return attachDistHistory(source, sc.payload);
      }
    }
    const cached = cache.get(cacheKey);              // 스크립트캐시 폴백
    if (cached) return JSON.parse(cached);
  }
  let result;
  try {
    if (source === 'kodex') {
      result = _kindSide('kodex', _kindFill('kodex', fetchDist_kodex()));
      if (!result || !result.items || !result.items.length) {
        const kErr = result && result.error;
        const all = fetchDist_smarttoday(force);
        const kept = _savedOverNews('kodex', kErr, all[source]);
        if (kept) { cache.put(cacheKey, JSON.stringify(kept), 600); return kept; }
        result = all[source] || { items: [], error: 'KODEX 양쪽 실패' };
        _stageFb('kodex', kErr, result, '뉴스');
      } else {
        try {
          const all = fetchDist_smarttoday(force);
          const st = all['kodex'];
          if (st && st.schedule) {
            result.schedule = result.schedule || {};
            if (!result.schedule['공시일'] && st.schedule['공시일']) result.schedule['공시일'] = st.schedule['공시일'];
            if (!result.schedule['분배락일'] && st.schedule['분배락일']) result.schedule['분배락일'] = st.schedule['분배락일'];
          }
        } catch(e) {}
      }
      return finishDist(source, result, cache, cacheKey);
    }
    if (source === 'tiger') {
      result = fetchDist_tiger();
      if (!result || !result.items || !result.items.length) {
        const siteErr = (result && result.error) || 'TIGER 자사 파서 empty';
        let seiErr = '';
        try { result = _fetchDistTigerSeibro(force, siteErr); } catch(e) { seiErr = String(e && e.stack || e).slice(0, 300); console.log('TIGER SEIBRO 실패: ' + seiErr); result = null; }
        if (result && result.items && result.items.length) { _stageFb('tiger', siteErr, result, '예탁결제원'); return finishDist(source, result, cache, cacheKey); }
        if (!seiErr) seiErr = '예탁결제원 TIGER 0건';
        // 예탁결제원이 잠깐 안 될 때(2026-11-20 새벽 5시) 뉴스로 내려가면 기준일·분배락일이 빠진 채 캐시에 굳어
        // 공개 페이지 칸이 비었다. 같은 회차를 이미 예탁결제원·운용사 자료로 받아 뒀으면 그걸 그대로 쓴다.
        try {
          const sc = readDistCache(source);
          if (sc && sc.payload && (sc.payload.items || []).length && sc.cycleKey === currentCycleKey() && sc.payload._fallback !== 'news') {
            _stageLog('tiger', 'TIGER 자사 파서 실패(' + String(siteErr).slice(0, 60) + ') · 예탁결제원 실패(' + String(seiErr).slice(0, 40) + ') → 같은 회차 저장분 유지');
            return attachDistHistory(source, sc.payload);
          }
        } catch(e) {}
        const all = fetchDist_smarttoday(force);
        result = all[source] || { items: [], error: 'TIGER 양쪽 실패' };
        _stageFb('tiger', String(siteErr).slice(0, 50) + ' · 예탁결제원 ' + String(seiErr).slice(0, 25), result, '뉴스');
        // 뉴스로 내려간 이유를 응답에 남긴다(2026-11-20: 이유 없이 뉴스로 떨어져 기준일·분배락일 칸이 비었다)
        if (result.items && result.items.length) { result._fallback = 'news'; result._siteError = siteErr; result._seibroError = seiErr; }
      }
      return finishDist(source, result, cache, cacheKey);
    }
    if (source === 'ace') {
      result = _kindSide('ace', _kindFill('ace', fetchDist_ace()));
      if (!result || !result.items || !result.items.length) {
        const aErr = result && result.error;
        const all = fetchDist_smarttoday(force);
        const kept = _savedOverNews('ace', aErr, all[source]);
        if (kept) { cache.put(cacheKey, JSON.stringify(kept), 600); return kept; }
        result = all[source] || { items: [], error: 'ACE 양쪽 실패' };
        _stageFb('ace', aErr, result, '뉴스');
      }
      return finishDist(source, result, cache, cacheKey);
    }
    if (source === 'rise') {
      result = _kindSide('rise', _kindFill('rise', fetchDist_rise()));
      if (!result || !result.items || !result.items.length) {
        const rErr = result && result.error;
        const all = fetchDist_smarttoday(force);
        const kept = _savedOverNews('rise', rErr, all[source]);
        if (kept) { cache.put(cacheKey, JSON.stringify(kept), 600); return kept; }
        result = all[source] || { items: [], error: 'RISE 양쪽 실패' };
        _stageFb('rise', rErr, result, '뉴스');
      }
      return finishDist(source, result, cache, cacheKey);
    }
    if (source === 'plus') {
      result = fetchDist_plus();
      if (!result || !result.items || !result.items.length) {
        const plusErr = (result && result.error) || 'PLUS 자사 파서 empty';
        const all = fetchDist_smarttoday(force);
        const kept = _savedOverNews('plus', plusErr, all[source]);
        if (kept) { cache.put(cacheKey, JSON.stringify(kept), 600); return kept; }
        result = all[source] || { items: [], error: 'PLUS 양쪽 실패' };
        _stageFb('plus', plusErr, result, '뉴스');
        result._plusErr = plusErr; // 자사(OCR) 파서 실패 사유 보존 → API 응답으로 진단
      }
      return finishDist(source, result, cache, cacheKey);
    }
    // HANARO·KIWOOM 은 smarttoday 기사에 안 실린다 — 자사 파서만 쓴다.
    if (source === 'hanaro' || source === 'kiwoom') {
      result = _kindSide(source, _kindFill(source, source === 'hanaro' ? fetchDist_hanaro() : fetchDist_kiwoom()));
      return finishDist(source, result, cache, cacheKey);
    }
    const all = fetchDist_smarttoday(force);
    result = all[source];
    if (!result || !result.items || result.items.length === 0) {
      const fb = fetchDist_fallback(source);
      // 여기 오는 건 SOL 뿐이고, SOL 의 fetchDist_fallback 은 **자사 공식 블로그·홈페이지**다(뉴스가 아니다).
      // fallback 표시를 붙이면 '자사 파서 실패(뉴스 우회)' 알림이 정상인데도 나간다(2026-10-29 텔레그램).
      if (fb && fb.items && fb.items.length > 0) result = fb;
      else if (!result) result = { items: [], error: '기사/사이트 모두 실패' };
    }
    if (source === 'sol') result = _kindFill('sol', result);
    if (result && result.items && result.items.length > 0) {
      const sched = result.schedule || {};
      const need = ['공시일','분배락일','기준일','지급일'].some(k => !sched[k]);
      if (need) {
        try {
          const fb = fetchDist_fallback(source);
          if (fb && fb.schedule) {
            ['공시일','분배락일','기준일','지급일'].forEach(k => {
              if (!sched[k] && fb.schedule[k]) sched[k] = fb.schedule[k];
            });
            result.schedule = sched;
            result.merged = true;
          }
        } catch(e) {}
      }
    }
  } catch(e) {
    try {
      result = fetchDist_fallback(source) || { items: [], error: e.toString() };
      if (result.items && result.items.length) result.fallback = true;
    } catch(e2) {
      result = { items: [], error: e.toString() };
    }
  }
  return finishDist(source, result, cache, cacheKey);
}

// ── 적응형 분배캐시 유틸 ──
// 공시 임박 구간(매달 8~15일, 21일~말일)의 주간(08~20시 KST)엔 2시간마다 재파싱.
// 그 외에는 6시간(CacheService 최대 TTL). 야간엔 공지 올라올 일 없으니 길게.
function distCacheTtlSec() {
  const now = new Date();
  const h = parseInt(Utilities.formatDate(now, 'Asia/Seoul', 'H'), 10);
  const d = parseInt(Utilities.formatDate(now, 'Asia/Seoul', 'd'), 10);
  const noticeWindow = (d >= 8 && d <= 15) || d >= 21;
  const daytime = h >= 8 && h < 20;
  return (noticeWindow && daytime) ? 7200 : 21600;
}
function currentCycleKey() {
  const now = new Date();
  const ym = Utilities.formatDate(now, 'Asia/Seoul', 'yyyy-MM');
  const day = parseInt(Utilities.formatDate(now, 'Asia/Seoul', 'd'), 10);
  return ym + '-' + (day <= 20 ? '중' : '말');
}
// 분배캐시 시트에 남길 과거 회차 수. 월중·월말이 각각 한 회차라 24 = 약 1년치.
const DIST_KEEP_CYCLES = 24;
function _distCacheSheet() {
  const ss = SpreadsheetApp.openById(SHEET_ID);
  let sh = ss.getSheetByName('분배캐시');
  if (!sh) { sh = ss.insertSheet('분배캐시'); sh.appendRow(['source','payload','savedAt','cycleKey']); }
  return sh;
}
// 회차키 → 시간순 정렬용 숫자 ('2026-07-중' < '2026-07-말')
function cycleRank(key) {
  const m = String(key || '').match(/(\d{4})-(\d{2})-(중|말)/);
  if (!m) return -1;
  return (parseInt(m[1]) * 12 + parseInt(m[2])) * 2 + (m[3] === '말' ? 1 : 0);
}
// 분배캐시는 source당 회차별 여러 행(최근 3회차) — 읽기는 최신 회차 행.
// rows를 넘기면 시트를 다시 읽지 않는다(getDistributionAll이 6개사 몫을 1회 읽기로 처리).
function readDistCache(source, rows) {
  try {
    if (!rows) rows = _distCacheSheet().getDataRange().getValues();
    let best = null;
    for (let i = 1; i < rows.length; i++) {
      if (rows[i][0] !== source) continue;
      if (!best || cycleRank(rows[i][3]) > cycleRank(best.cycleKey)) {
        best = { raw: rows[i][1], savedAt: rows[i][2], cycleKey: rows[i][3], row: i + 1 };
      }
    }
    if (best) return { payload: JSON.parse(best.raw), savedAt: best.savedAt, cycleKey: best.cycleKey, row: best.row };
  } catch(e) {}
  return null;
}
// 회차 = 기준일의 '일'(20일 이하 월중). 기준일이 없을 때만 파서가 붙인 cycle 을 믿는다(TIGER 오분류 전례).
function _itemCycle(it) {
  const m = String(((it && it.sched) || {})['기준일'] || '').match(/(\d{1,2})\s*일|\d{1,2}\/(\d{1,2})/);
  const d = m ? parseInt(m[1] || m[2], 10) : 0;
  return d ? (d <= 20 ? '월중' : '월말') : ((it && it.cycle) || '');
}
// 회차를 '월중/월말'만으로 비교하면 옛 회차가 새 회차를 대신한다 — 2026-11-16 18:39 KODEX: 삼성 공지 읽기가 한 번
// 실패해 자사 API(10월 회차까지만)로 넘어갔는데, 10월 월중이 있다고 11월 월중 18종을 버려 공개 페이지에서 빠졌다.
// 그래서 같은 종류(월중/월말)의 **더 새 달** 회차가 새 결과에 없으면 옛 값을 이어 붙인다.
function _itemRoundMonth(it) {
  const md = _mdOfSched(((it && it.sched) || {})['기준일']);
  return md ? md.m : 0;
}
function _carryMissingCycles(payload, oldRaw) {
  try {
    const old = JSON.parse(oldRaw);
    const later = (a, b) => { const d = (a - b + 12) % 12; return d >= 1 && d <= 6; };   // a월이 b월보다 뒤(연말 넘김 포함)
    const have = new Set(), newest = {};                  // '월중'|'월말' → 새 결과의 가장 새 기준월
    (payload.items || []).filter(it => !it.hist).forEach(it => {
      const c = _itemCycle(it), m = _itemRoundMonth(it);
      have.add(c);
      if (m && (!newest[c] || later(m, newest[c]))) newest[c] = m;
    });
    const missing = it => {
      const c = _itemCycle(it);
      if (!c) return false;
      if (!have.has(c)) return true;
      const m = _itemRoundMonth(it);
      return !!(m && newest[c] && later(m, newest[c]));    // 옛 줄 회차가 새 결과보다 새 달이다
    };
    const carry = (old.items || []).filter(it => !it.hist && missing(it));
    if (carry.length) {
      payload.items = (payload.items || []).concat(carry);
      console.log('분배캐시: 이번 파싱에 없는 회차 ' + carry.length + '건을 이전 값으로 유지');
    }
  } catch(e) {}
}
// 읽기부터 쓰기까지 스크립트 잠금 안에서 한다 — 잠금이 없을 때 동시에 돈 실행들이 각자 '줄 없음'으로 보고
// 같은 회차 줄을 하나씩 추가했다(2026-12-25 PLUS 2026-12-말 3줄). 같은 잠금을 쓰는 곳은 _svLock(저축 저장)뿐이고 여기를 부르지 않는다.
function writeDistCache(source, payload, cycleKey) {
  const lock = LockService.getScriptLock();
  let locked = false;
  try {
    locked = lock.tryLock(20000);
    if (locked) SpreadsheetApp.flush();
    const sh = _distCacheSheet();
    const rows = sh.getDataRange().getValues();
    if (!locked) {   // 저장만 건너뛴다. 돌려줄 값에는 빠진 회차를 이어 붙여 화면이 비지 않게 한다
      console.log('분배캐시: ' + source + ' ' + cycleKey + ' 잠금을 못 얻어 저장 건너뜀');
      const old = rows.find((r, i) => i && r[0] === source && r[3] === cycleKey);
      if (old) _carryMissingCycles(payload, old[1]);
      return;
    }
    const now = Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd HH:mm');
    const rec = [source, JSON.stringify(payload), now, cycleKey];
    const mine = [];   // 같은 source의 다른 회차 행들
    for (let i = 1; i < rows.length; i++) {
      if (rows[i][0] !== source) continue;
      if (rows[i][3] === cycleKey) {
        // ⛔ 같은 회차 줄을 **통째로 덮으면 안 된다.** 이번 실행이 한 회차 글만 읽고(다른 글은 타임아웃)
        // 성공하면, 전에 읽어 둔 다른 회차가 지워진다. 2026-09-28 PLUS: 9/23 월말을 한 번 읽었는데
        // 그 뒤 plusetf.co.kr 타임아웃 실행이 월중만 들고 덮어써 월말이 사라졌다(달력 `PLUS?`, 표 '·').
        // 이번 결과에 **아예 없는 회차**만 옛 줄에서 이어 붙인다 — 있는 회차는 새 값이 이긴다.
        _carryMissingCycles(payload, rows[i][1]);
        sh.getRange(i + 1, 1, 1, 4).setValues([[source, JSON.stringify(payload), now, cycleKey]]);
        return;
      }
      mine.push({ row: i + 1, rank: cycleRank(rows[i][3]) });
    }
    sh.appendRow(rec);
    // source당 최근 1년치 회차 유지(월중·월말 각 12회 = 24) — 그보다 오래된 행만 삭제.
    // 화면에는 attachDistHistory가 이전 2회차만 붙이고, 나머지는 과거 조회용으로 시트에 남는다.
    if (mine.length > DIST_KEEP_CYCLES) {
      mine.sort((a, b) => b.rank - a.rank);
      mine.slice(DIST_KEEP_CYCLES).sort((a, b) => b.row - a.row).forEach(r => sh.deleteRow(r.row));
    }
  } catch(e) { console.log('분배캐시: ' + source + ' 저장 실패 — ' + e); }
  finally {
    if (locked) { try { SpreadsheetApp.flush(); } catch(e) { console.log('분배캐시: ' + source + ' 저장 실패 — ' + e); } lock.releaseLock(); }
  }
}
// 이전 회차(최근 2개) 종목을 items 뒤에 병합 — 지난 달 일정 표·공지 종목이 계속 보이게.
// 종목별 sched가 없으면 그 회차 대표 일정을 채워 현재 회차 일정과 섞이지 않게 한다.
// 종목명 상한. 실제 최장 종목명은 30자 안쪽이다('KODEX 금융고배당TOP10타겟위클리커버드콜' 26자).
// 파서가 표의 행 경계를 놓치면 본문·댓글·스크립트를 종목명에 통째로 삼킨 행이 만들어진다
// (2026-08-12 실측: SOL 29,206자). 그런 행은 화면·달력을 오염시키고 **분배캐시 시트에 굳어**
// 파서를 고친 뒤에도 계속 나온다 — 그래서 저장·병합 지점에서 버린다.
const DIST_NAME_MAX = 60;
function _dropJunkItems(items) {
  return (items || []).filter(it => {
    const n = String((it && it.name) || '');
    if (n.length > DIST_NAME_MAX) {
      console.log('분배 항목 폐기(종목명 ' + n.length + '자): ' + n.slice(0, 40));
      return false;
    }
    return true;
  });
}

// 한 회차 목록 정리(2026-12-16 사용자 요청: KODEX 11월 월중이 지난달 표에 섞여 있었다).
// 그림을 읽기(OCR) 전에 저장된 옛 줄과 다시 읽은 줄이 같은 회차 캐시에 함께 굳어
//   ① 같은 종목이 두 벌(옛 '기준 11/10 지급 11/11' + 맞는 '기준 11/13 지급 11/17')
//   ② 종목코드 없는 이름뿐인 중복 줄
//   ③ 같은 기준일인데 분배락일만 빈 줄 이 남았다.
// ① 같은 종목·회차·공시일이면 OCR 실측 > 칸이 더 찬 줄 하나만, ② 코드 있는 같은 이름이 있으면 이름뿐인 줄 버림,
// ③ 같은 회차·기준일 줄의 분배락일로 채운다.
// 이름 비교(nm)는 빈칸을 빼고 '&amp;' 를 '&' 로. 뉴스 기사 이름이 'KODEX 미국S&amp;P500…' 로 와서 같은 종목인 줄 모르고
// 일정 없는 줄이 섞여 KODEX 12월 월말 지급 칸이 비었다(2027-01-01).
function _tidyRound(items) {
  const nm = x => String(x || '').replace(/&amp;/g, '&').replace(/\s+/g, '');
  const F = ['공시일', '기준일', '분배락일', '지급일'];
  const score = it => (it.sched && it.sched._ocr ? 10 : 0) + F.filter(k => it.sched && it.sched[k]).length;
  const coded = new Set((items || []).filter(it => it.ticker).map(it => nm(it.name)));
  const best = {}, order = [];
  (items || []).forEach(it => {
    if (!it.ticker && coded.has(nm(it.name))) return;                         // ②
    const k = (it.ticker || nm(it.name)) + '|' + (it.cycle || '') + '|' + ((it.sched || {})['공시일'] || '');
    if (!(k in best)) { best[k] = it; order.push(k); }
    else if (score(it) > score(best[k])) best[k] = it;                        // ①
  });
  const out = order.map(k => best[k]);
  // ④ 기준일이 공시일보다 빠른 줄은 있을 수 없다(그림을 읽기 전 옛 날짜). 같은 회차·공시일의 가장 많은 일정으로 바꾼다
  //    (2026-12-25 KODEX 11월 월중 3종: 기준 11/10 → 거래소 공시와 같은 11/13).
  const early = s => { const a = _mdOfSched(s['공시일']), b = _mdOfSched(s['기준일']); return !!(a && b && a.m === b.m && b.d < a.d); };
  out.forEach(it => {
    if (!it.sched || !early(it.sched)) return;
    const cnt = {};
    out.forEach(o => { const s = o.sched; if (!s || o.cycle !== it.cycle || s['공시일'] !== it.sched['공시일'] || !s['기준일'] || early(s)) return;
      const k = s['기준일'] + '|' + (s['지급일'] || ''); (cnt[k] = cnt[k] || { s, n: 0 }).n++; });
    const top = Object.keys(cnt).map(k => cnt[k]).sort((a, b) => b.n - a.n)[0];
    if (top) it.sched = Object.assign({}, top.s);
  });
  const rak = {};
  out.forEach(it => { const s = it.sched || {}; if (s['기준일'] && s['분배락일']) rak[(it.cycle || '') + '|' + s['기준일']] = s['분배락일']; });
  out.forEach(it => { const s = it.sched; if (s && s['기준일'] && !s['분배락일']) { const r = rak[(it.cycle || '') + '|' + s['기준일']]; if (r) s['분배락일'] = r; } });   // ③
  return out;
}

function attachDistHistory(source, payload, rows) {
  try {
    if (!payload || !payload.items) return payload;
    // 병합의 단일 관문이다(getDistribution·getDistributionAll 둘 다 여기를 지난다).
    // 입력을 그대로 고치지 않도록 복사본에서 걸러낸다 — 캐시 시트에서 읽어온 객체일 수 있다.
    const base = JSON.parse(JSON.stringify(payload));
    base.items = _dropJunkItems(base.items);
    // 뉴스(스마트투데이) 대체 행은 종목코드·분배락·기준일이 없다. 자사 공지에서 읽은 같은 이름 종목이 있으면 버린다.
    // 2026-10-14: ACE 가 아침 한 번 사이트 실패 → 뉴스 4행이 정상 4행 앞에 섞여, 운용사별 일정·달력의 10월 월중이
    // 분배락·기준 '·'로 비었다(공개 페이지, 사용자 지적). 남는 뉴스 일정의 빈 칸도 같은 회차 정상 행으로 채운다.
    const nm = x => String(x || '').replace(/&amp;/g, '&').replace(/\s+/g, '');
    const withCode = base.items.filter(it => it.ticker);
    const named = new Set(withCode.map(it => nm(it.name)));
    base.items = base.items.filter(it => it.ticker || !named.has(nm(it.name)));
    const sc = base.schedule || {};
    const twin = withCode.find(it => it.sched && sc['지급일'] && it.sched['지급일'] === sc['지급일']);
    if (twin) ['공시일', '분배락일', '기준일', '지급일'].forEach(k => { if (!sc[k] && twin.sched[k]) sc[k] = twin.sched[k]; });
    const cur = currentCycleKey();
    if (!rows) rows = _distCacheSheet().getDataRange().getValues();
    const hist = [];
    for (let i = 1; i < rows.length; i++) {
      if (rows[i][0] !== source || rows[i][3] === cur) continue;
      hist.push({ rank: cycleRank(rows[i][3]), raw: rows[i][1] });
    }
    if (!hist.length) return base;
    hist.sort((a, b) => b.rank - a.rank);
    // 저장 '줄'이 아니라 '회차'로 센다 — 같은 회차 줄이 겹쳐 있으면 그만큼 앞 회차가 밀려난다
    // (2027-01-01 PLUS 11월 월중 5종목이 시트엔 있는데 지난달 표에서 빠졌다).
    const topCycles = n => { const rs = [...new Set(hist.map(h => h.rank))].slice(0, n); return hist.filter(h => rs.includes(h.rank)); };
    const out = base;
    const keyOf = (it, sched) => (it.ticker || it.name) + '|' + (it.cycle || '') + '|' + ((sched || {})['기준일'] || '');
    const seen = new Set(out.items.map(it => keyOf(it, it.sched)));
    // 같은 공지(공시일)를 일정 없이 읽었던 옛 캐시 행은 지난 회차가 아니다 — 기준일만 달라 위 키를 빠져나가
    // 같은 종목이 한 벌 더 붙었다(2026-10-29 PLUS 월말 22건).
    const pubKey = (it, sched) => (it.ticker || it.name) + '|' + (it.cycle || '') + '|' + ((sched || {})['공시일'] || '');
    const seenPub = new Set(out.items.map(it => pubKey(it, it.sched)));
    // 달 초엔 화면이 아직 지난달을 '이번 달'로 보여 준다(월말 지급일 다음 날까지) → 화면의 '지난달' = 두 달 전.
    // 2회차만 붙이면 그 두 달 전 월중이 빠져 공개 페이지 지난달 표가 '공시 전'으로 비고 smoke 경고가 매달 1일에 났다
    // (2026-11-01·12-01 '지난달 KODEX 10월 월중 빠짐'). 1~5일은 4회차(두 달치)를 붙인다.
    const keepN = parseInt(Utilities.formatDate(new Date(), 'Asia/Seoul', 'd'), 10) <= 5 ? 4 : 2;
    const histItems = [];
    topCycles(keepN).forEach(h => {
      let p; try { p = JSON.parse(h.raw); } catch(e) { return; }
      (p.items || []).forEach(it => {
        const sched = (it.sched && Object.keys(it.sched).length) ? it.sched : (p.schedule || {});
        const key = keyOf(it, sched);
        if (seen.has(key) || (sched['공시일'] && seenPub.has(pubKey(it, sched)))) return;
        seen.add(key);
        const copy = JSON.parse(JSON.stringify(it));
        copy.sched = sched;
        copy.hist = true;
        histItems.push(copy);
      });
    });
    // 지난 회차 캐시에 굳은 중복·빈 분배락일 정리 — 같은 회차가 캐시 여러 줄에 나뉘어 있어 **합친 뒤에** 한다(2026-12-16)
    _tidyRound(histItems).forEach(it => out.items.push(it));
    out.items = _dropJunkItems(out.items);   // 옛 회차 캐시에 굳은 쓰레기 행 제거
    _attachPrevAmount(out, topCycles(8));
    return out;
  } catch(e) { return payload; }
}
// 지난달들(←)을 열 때만 그 달 데이터를 따로 준다. 묶음 응답(getDistributionAll)은 직전 2회차만 실어서
// 6·7월은 화면에 올 길이 없었다(2026-10-01 요청). 분배캐시 시트엔 24회차(약 1년)가 남아 있다.
// m = 기준일(없으면 지급일)의 '월'. 같은 종목·회차·기준일은 최신 행 것만(정정 공지가 이긴다).
function getDistributionMonth(m) {
  m = parseInt(m, 10);
  if (!(m >= 1 && m <= 12)) return { success: false, error: 'm(월)을 1~12로' };
  const rows = _distCacheSheet().getDataRange().getValues();
  const sources = {};
  DIST_SOURCE_IDS.forEach(s => {
    const rs = [];
    for (let i = 1; i < rows.length; i++) if (rows[i][0] === s) rs.push({ rank: cycleRank(rows[i][3]), raw: rows[i][1] });
    rs.sort((a, b) => b.rank - a.rank);
    const items = [], seen = new Set();
    rs.forEach(h => {
      let p; try { p = JSON.parse(h.raw); } catch(e) { return; }
      (p.items || []).forEach(it => {
        const sched = (it.sched && Object.keys(it.sched).length) ? it.sched : (p.schedule || {});
        const md = _mdOfSched(sched['기준일'] || sched['지급일']);
        if (!md || md.m !== m) return;
        const key = (it.ticker || it.name) + '|' + (md.d <= 20 ? '중' : '말') + '|' + (sched['기준일'] || '');
        if (seen.has(key)) return;
        seen.add(key);
        const copy = JSON.parse(JSON.stringify(it));
        copy.sched = sched;
        delete copy.hist;
        items.push(copy);
      });
    });
    const out = { items: _dropJunkItems(_tidyRound(items)) };   // 캐시 여러 줄을 합친 뒤 중복·빈 분배락일 정리(attachDistHistory 와 같게)
    _attachPrevAmount(out, rs);
    out.items.forEach(it => { it.hist = true; });          // 화면은 지난 회차로 다룬다(현재 공지와 섞이지 않게)
    sources[s] = out;
  });
  return { success: true, month: m, sources };
}

// 이번 회차 종목마다 '지난달 같은 회차' 분배금을 prevAmount 로 붙인다(화면의 전달·전달비 칸).
// 왜: hist 는 직전 2회차만 실어 보내서 월중 종목은 지난달 월중이 안 실렸다 → 전달비가 대부분 '-'(2026-10-01 지적).
// 회차를 통째로 더 보내면 응답이 커진다(묶음 요청이 이미 가끔 깨진다) — 숫자 하나씩만 붙인다.
// 이미 붙어 있으면(KIWOOM 은 운용사 API 이력으로 직접 채운다) 건드리지 않는다.
function _mdOfSched(s) {
  const t = String(s || '');
  let m = t.match(/(\d{4})[.\-\/](\d{1,2})[.\-\/](\d{1,2})/);
  if (m) return { m: +m[2], d: +m[3] };
  m = t.match(/(\d{1,2})월\s*(\d{1,2})일/) || t.match(/^(\d{1,2})\/(\d{1,2})/);
  return m ? { m: +m[1], d: +m[2] } : null;
}
function _attachPrevAmount(out, histRows) {
  try {
    const keyOf = (it, sched) => {
      const md = _mdOfSched((sched || {})['기준일'] || (sched || {})['지급일']);
      return md ? (it.ticker || it.name) + '|' + (md.d <= 20 ? '중' : '말') + '|' + md.m : '';
    };
    const amt = {};
    const add = (it, sched) => {
      if (it.amount == null || it.amount === '') return;
      const k = keyOf(it, sched);
      if (k && amt[k] == null) amt[k] = Number(it.amount);     // 최신 행이 먼저 — 정정 공지가 이긴다
      // 이름으로도 둔다 — 지난달 코드가 OCR 오독(PLUS 0132K0→0132KO, 2026-11-11)이면 코드로는 짝이 안 맞아 전달 칸이 '-'였다.
      const kn = it.name ? keyOf({ name: it.name }, sched) : '';
      if (kn && amt[kn] == null) amt[kn] = Number(it.amount);
    };
    out.items.forEach(it => { if (it.hist) add(it, it.sched); });
    (histRows || []).forEach(h => {
      let p; try { p = JSON.parse(h.raw); } catch(e) { return; }
      (p.items || []).forEach(it => add(it, (it.sched && Object.keys(it.sched).length) ? it.sched : (p.schedule || {})));
    });
    out.items.forEach(it => {
      if (it.hist || it.prevAmount != null) return;
      const sched = (it.sched && Object.keys(it.sched).length) ? it.sched : (out.schedule || {});
      const md = _mdOfSched(sched['기준일'] || sched['지급일']);
      if (!md) return;
      const pm = md.m === 1 ? 12 : md.m - 1;
      const tail = '|' + (md.d <= 20 ? '중' : '말') + '|' + pm;
      let v = amt[(it.ticker || it.name) + tail];
      if (v == null && it.name) v = amt[it.name + tail];
      if (v != null && !isNaN(v)) it.prevAmount = v;
    });
  } catch(e) {}
}
// 파싱 결과 마무리: 시트캐시(회차별) 저장 → 이력 병합 → 스크립트캐시 → 반환
// 운용사 사이트가 멈췄을 때 뉴스로 덮지 않고 저장분을 쓴다. 뉴스에 저장분보다 새 회차가 있으면 null(뉴스를 쓴다).
// 2027-01-01: 삼성자산운용 사이트 502 → 일정 없는 뉴스 2종목이 KODEX 저장분에 섞였다. TIGER 는 위에서 따로 한다.
function _savedOverNews(source, siteErr, news) {
  const sc = readDistCache(source);
  const p = sc && sc.payload, ord = it => { const d = _mdOfSched(((it && it.sched) || {})['기준일']); return d ? d.m * 31 + d.d : 0; };
  const mine = ((p && p.items) || []).filter(it => it.ticker && ord(it));
  if (!mine.length) return null;
  const later = (a, b) => { const d = (a - b + 372) % 372; return d > 0 && d <= 186; };   // 연말 넘김 포함
  const top = mine.map(ord).reduce((a, b) => later(b, a) ? b : a);
  const ns = (news && news.schedule) || {}, nItems = (news && news.items) || [];
  const newer = nItems.some(it => { const o = ord(it) || ord({ sched: ns }); return o && later(o, top); });
  if (newer) return null;
  _stageLog(source, source.toUpperCase() + ' 자사 파서 실패(' + String(siteErr || '0건').slice(0, 80) + ') → 저장분 유지');
  p.items = p.items.filter(it => it.ticker);
  return attachDistHistory(source, p);
}
function finishDist(source, result, cache, cacheKey) {
  // 쓰레기 행을 캐시 시트에 굳히지 않는다(굳으면 파서를 고쳐도 계속 나온다).
  if (result && result.items && result.items.length) result.items = _dropJunkItems(result.items);
  if (result && result.items && result.items.length) {
    writeDistCache(source, result, currentCycleKey());
    result = attachDistHistory(source, result);
    cache.put(cacheKey, JSON.stringify(result), distCacheTtlSec());
  }
  return result;
}

// 6개사 분배 데이터를 한 실행에서 한꺼번에 반환.
// 왜: getDistribution(source)는 캐시 히트여도 readDistCache + attachDistHistory가 각각
// 분배캐시 시트를 통째로 읽어(=호출당 2회), 프론트가 6개사를 동시에 치면 시트 전체 읽기가
// 12회 발생해 3~20초씩 걸렸다. 여기선 시트를 1회만 읽고 6개사를 메모리에서 처리한다.
// 캐시가 없거나 오래된 source는 stale:true로 표시만 한다 — 한 실행에서 6개사를 스크랩하면
// 실행시간 제한에 걸리므로, 프론트가 그 source만 기존 getDistribution으로 개별 재요청한다.
const DIST_SOURCE_IDS = ['kodex', 'tiger', 'ace', 'plus', 'rise', 'sol', 'hanaro', 'kiwoom'];
function getDistributionAll() {
  let rows;
  try { rows = _distCacheSheet().getDataRange().getValues(); } catch(e) { rows = []; }
  const need = currentCycleKey();
  const ttlMs = distCacheTtlSec() * 1000;
  const sources = {};
  DIST_SOURCE_IDS.forEach(s => {
    // 신선도 판정은 getDistribution의 캐시 분기와 동일한 조건을 쓴다(동작 차이 방지).
    const sc = readDistCache(s, rows);
    let fresh = null;
    if (sc && sc.payload && (sc.payload.items || []).length && sc.cycleKey === need) {
      const saved = sc.savedAt instanceof Date
        ? sc.savedAt
        : new Date(String(sc.savedAt).replace(' ', 'T') + ':00+09:00');
      if (!isNaN(saved) && (Date.now() - saved.getTime()) < ttlMs) fresh = attachDistHistory(s, sc.payload, rows);
    }
    // 신선하지 않아도 **마지막 파싱 결과는 그대로 실어 보낸다**(stale 표시만 붙인다).
    // 예전엔 items를 버리고 stale만 보냈다 → 트리거가 멎어 캐시가 낡으면 시트에 멀쩡한 데이터가
    // 있는데도 화면이 통째로 백지였다(2026-08-27 실제 발생: 8/26치가 있는데 달력이 빈칸).
    // 프론트는 stale인 곳만 개별 재요청하므로 동작은 그대로고, 재요청이 실패해도 옛 데이터는 남는다.
    if (fresh) sources[s] = fresh;
    else {
      const last = (sc && sc.payload && (sc.payload.items || []).length)
        ? attachDistHistory(s, sc.payload, rows)
        : { items: [] };
      last.stale = true;
      sources[s] = last;
    }
    // 이 운용사 데이터가 **언제 파싱된 것인지**. 화면이 '데이터 기준 시각'을 띄우는 데 쓴다.
    // 덧붙이기만 하는 필드라 기존 응답 계약은 그대로다(모르는 화면은 그냥 무시한다).
    if (sc && sc.savedAt) sources[s].savedAt = String(sc.savedAt);
  });
  return { success: true, sources: sources };
}

function fetchDist_fallback(source) {
  switch(source) {
    case 'kodex': return fetchDist_kodex();
    case 'tiger': return fetchDist_tiger();
    case 'ace':   return fetchDist_ace();
    case 'plus':  return fetchDist_plus();
    case 'rise':  return fetchDist_rise();
    case 'sol':   return fetchDist_sol();
    case 'hanaro': return fetchDist_hanaro();
    case 'kiwoom': return fetchDist_kiwoom();
    default: return null;
  }
}

function fetchDist_smarttoday(force) {
  const cache = CacheService.getScriptCache();
  if (!force) {
    const cached = cache.get('dist2_ALL');
    if (cached) return JSON.parse(cached);
  }
  const BRANDS = {
    KODEX:{id:'kodex',label:'삼성자산운용'}, TIGER:{id:'tiger',label:'미래에셋자산운용'},
    ACE:{id:'ace',label:'한국투자신탁운용'}, RISE:{id:'rise',label:'KB자산운용'},
    PLUS:{id:'plus',label:'한화자산운용'}, SOL:{id:'sol',label:'신한자산운용'}
  };
  const out = {};
  let ids = [];
  for (let page = 1; page <= 2; page++) {
    try {
      const u = 'https://www.smarttoday.co.kr/ko-kr/articles?q=' + encodeURIComponent('분배금') + (page>1?'&page='+page:'');
      const h = UrlFetchApp.fetch(u, { muteHttpExceptions:true, headers:{'User-Agent':'Mozilla/5.0'} }).getContentText('UTF-8');
      ids = ids.concat([...h.matchAll(/\/ko-kr\/articles\/(\d+)/g)].map(m => m[1]));
    } catch(e) {}
  }
  ids = [...new Set(ids)];
  const found = {};
  for (const id of ids) {
    if (Object.keys(found).length >= 6) break;
    let html;
    try {
      html = UrlFetchApp.fetch('https://www.smarttoday.co.kr/ko-kr/articles/' + id, { muteHttpExceptions:true, headers:{'User-Agent':'Mozilla/5.0'} }).getContentText('UTF-8');
    } catch(e) { continue; }
    const titleM = html.match(/<title>([^<]+)<\/title>/);
    const title = titleM ? titleM[1] : '';
    if (!/월\s*배당\s*ETF.*분배금\s*내역|월중\s*배당\s*ETF.*분배금\s*내역/.test(title)) continue;
    const brand = Object.keys(BRANDS).find(b => new RegExp(b).test(title));
    if (!brand || found[brand]) continue;
    // ⛔ **몇 월 기사인지 반드시 본다.** 검색 결과가 최신순이 아니라, 브랜드만 맞으면 첫 기사를
    // 집는 바람에 2026-09-15 에 PLUS 가 **6월 기사**('…PLUS 월중 배당 ETF 6월 분배금 내역')를
    // 물어 **6월 금액을 9월 회차로** 공개 페이지에 띄웠다. 한화 홈페이지가 막혀 폴백밖에 없는
    // 운용사라 아무도 못 알아챘다. 이번 달·지난달까지만 받는다(월초엔 지난달 월말 회차가 현재다).
    // 맞는 기사가 없으면 빈 채로 두는 게 맞다 — 화면은 그때 '예정'으로 표시한다.
    const artM = title.match(/(\d{1,2})\s*월\s*분배금\s*내역/);
    if (artM) {
      const nowM = Number(Utilities.formatDate(new Date(), 'Asia/Seoul', 'M'));
      const prevM = nowM === 1 ? 12 : nowM - 1;
      const m = Number(artM[1]);
      if (m !== nowM && m !== prevM) continue;
    }
    found[brand] = { id, html, title };
  }
  Object.keys(BRANDS).forEach(brand => {
    const f = found[brand];
    if (!f) { out[BRANDS[brand].id] = { items:[], error:'최근 기사 없음', label:BRANDS[brand].label }; return; }
    const parsed = parseSmartTodayArticle(f.html);
    out[BRANDS[brand].id] = {
      success: true, items: parsed.items, schedule: parsed.schedule,
      title: f.title.replace(/^\[표\]\s*/, ''), label: BRANDS[brand].label,
      articleUrl: 'https://www.smarttoday.co.kr/ko-kr/articles/' + f.id
    };
  });
  cache.put('dist2_ALL', JSON.stringify(out), distCacheTtlSec());
  return out;
}

function parseSmartTodayArticle(html) {
  const items = [];
  const tableM = html.match(/<table[\s\S]*?<\/table>/);
  if (tableM) {
    const trs = [...tableM[0].matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)]
      .map(tr => [...tr[1].matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/g)]
        .map(c => c[1].replace(/<[^>]+>/g,'').replace(/&nbsp;/g,' ').replace(/&amp;/g,'&').trim()));
    if (trs.length >= 2) {
      const header = trs[0];
      const codeIdx = header.findIndex(h => /종목코드|코드/.test(h));
      const nameIdx = header.findIndex(h => /종목명/.test(h));
      const rateIdx = header.findIndex(h => /분배율/.test(h));
      const amtIdx  = header.findIndex(h => /분배금/.test(h));
      trs.slice(1).forEach(cells => {
        if (cells.length < 2) return;
        const ticker = codeIdx >= 0 ? (cells[codeIdx]||'').trim() : '';
        const name   = nameIdx >= 0 ? (cells[nameIdx]||'').trim() : cells[0];
        const rate   = rateIdx >= 0 ? (parseFloat((cells[rateIdx]||'').replace(/,/g,'')) || null) : null;
        const amount = amtIdx  >= 0 ? (parseFloat((cells[amtIdx]||'').replace(/,/g,''))  || null) : null;
        if (name && amount != null) items.push({ name, ticker, rate, amount });
      });
    }
  }
  const text = html.replace(/<[^>]+>/g,' ').replace(/&nbsp;/g,' ').replace(/\s+/g,' ');
  if (items.length === 0) {
    const re = /((?:SOL|KODEX|TIGER|ACE|RISE|PLUS|Kodex)[가-힣A-Za-z0-9()+&·]+?)(?:은|는|이|가)?\s*좌당\s*([\d,]+)\s*원/g;
    let m;
    while ((m = re.exec(text))) {
      const name = m[1].trim();
      const amount = parseFloat(m[2].replace(/,/g,'')) || null;
      if (name && amount != null && !items.some(it => it.name === name)) items.push({ name, ticker:'', rate:null, amount });
    }
  }
  const schedule = {};
  const pubM = html.match(/article:published_time"?\s*content="(\d{4})-(\d{2})-(\d{2})/);
  const pubMonth = pubM ? parseInt(pubM[2]) : (new Date().getMonth()+1);
  if (pubM) schedule['공시일'] = parseInt(pubM[2]) + '월 ' + parseInt(pubM[3]) + '일';
  const baseM = text.match(/지급기준일은\s*(\d{1,2})일/) || text.match(/(\d{1,2})일을?\s*기준일/) || text.match(/(\d{1,2})일이?\s*기준일/);
  if (baseM) schedule['기준일'] = pubMonth + '월 ' + baseM[1] + '일';
  let payM = text.match(/분배금은?\s*(\d{1,2})월\s*(\d{1,2})일\s*지급/) || text.match(/(\d{1,2})월\s*(\d{1,2})일\s*지급/);
  if (payM) {
    schedule['지급일'] = parseInt(payM[1]) + '월 ' + parseInt(payM[2]) + '일';
  } else {
    payM = text.match(/오는\s*(\d{1,2})일\s*분배금이\s*지급/)
        || text.match(/(\d{1,2})일\s*분배금이[^.]*입금/)
        || text.match(/분배금은?\s*(?:오는\s*)?(\d{1,2})일\s*지급/)
        || text.match(/(\d{1,2})일\s*분배금이\s*지급/);
    if (payM) schedule['지급일'] = pubMonth + '월 ' + payM[1] + '일';
  }
  return { items, schedule };
}

// 공지가 몰리는 날: 중순①은 10일 전후, 월말②는 25일부터 말일까지(28~29일 게시가 잦아 23일~월말 전체를 연다)
// 2026-10-13: 중순 창이 12일까지라 TIGER 10/13 공지를 하루 종일 못 봤다(사용자가 게시판 보고 알려 줌). 휴일로 밀리면 13~15일에도
// 올라온다(기준일 15일) → 16일까지 연다.
function _inNoticeWindow(day) { return (day >= 8 && day <= 16) || (day >= 23); }

// 트리거용(30분 간격). 공지 창 밖의 날·주간 09~18시 밖은 그냥 넘어가 쿼터를 아낀다.
// (OCR은 이미지 URL 캐시(ocrImageText)로 재사용되므로 폴링이 잦아도 Vision 호출은 새 이미지에만 나간다.)
function checkDistNotices() {
  const now = new Date();
  const day = Number(Utilities.formatDate(now, 'Asia/Seoul', 'd'));
  const hour = Number(Utilities.formatDate(now, 'Asia/Seoul', 'H'));
  // 공지 창 밖에도 공지 '목록'은 따뜻하게 둔다(2026-12-03 사용자: 공개 페이지에 운용사 무응답 ⚠️ 3곳).
  // 예전엔 여기서 그냥 돌아가 창 밖 날·저녁엔 목록을 아무도 새로 안 받았다 → 6시간 캐시가 비면 방문자가 열 때 서버가
  // 그 자리에서 국내 사이트를 받느라 20초를 넘겨, 사이트는 멀쩡한데 '무응답' 저장분으로 그려졌다.
  // 창 밖엔 07~22시 홀수 시각에만(8곳×8번, 하루 한도 2만 대비 미미), 무거운 대조·알림은 그대로 건너뛴다.
  if (!_inNoticeWindow(day) || hour < 9 || hour > 18) {
    if (hour >= 7 && hour <= 22 && hour % 2 === 1 && now.getMinutes() < 30) _refreshNoticeLists();
    return;
  }
  // 공지↔데이터 대조를 **맨 앞**에서 돌린다(2026-11-11). 맨 끝에 두었더니 8곳 강제 갱신 뒤라 6분 한도에 잘려
  // 10/13 한 번 말고는 알림을 낸 적이 없다 — SOL 11/10 공지를 0건으로 놓쳤는데도 조용했다. 목록은 직전 회차 캐시(≤2시간)를 쓴다.
  try { _noticeVsData(); } catch (e) { console.log('공지↔데이터 대조 실패 ' + e); }
  // TIGER 는 KIND 중계로 받는다 — 감지할 때만 저장분을 버리고 Worker 에도 새로 받게 한다(2026-11-05: 저장 두 겹이라
  // 예전 직접 받기(30분 안)보다 최대 1시간 늦던 것). 앱을 열 때는 저장분을 그대로 써 KIND 를 두드리지 않는다.
  _TIGER_KIND_FRESH = true;
  CacheService.getScriptCache().remove('tigerKind');
  // 공지 목록(notices_v2_)은 2시간 캐시라 분배 데이터보다 늦게 바뀌었다 — 2026-10-13 KODEX·TIGER·ACE 새 공지가
  // 분배 데이터엔 들어왔는데 화면의 공지 목록은 9/28 글이 최신으로 남아, 사용자가 게시판을 보고 먼저 알았다.
  // 그래서 30분마다 목록도 새로 받는다(배경 실행이라 앱 요청을 막지 않는다. 실패하면 마지막 성공분이 남는다).
  // ⛔ 무거운 분배 데이터(checkAndLogAlerts)보다 **먼저** 받는다(2026-12-28). 뒤에 두었더니 KIWOOM 12/28 이
  // 분배 데이터엔 11:13 에 들어왔는데 공지 목록엔 11:17 까지도 없었다 — 앞이 오래 걸릴수록 목록이 늦고, 6분 한도에 걸리면 아예 못 받는다.
  _refreshNoticeLists();
  return checkAndLogAlerts();
}
function _refreshNoticeLists() {
  const cache = CacheService.getScriptCache();
  DIST_SOURCE_IDS.forEach(s => { try { cache.remove('notices_v2_' + s); getEtfNotices(s); } catch (e) { console.log(s + ' 공지 목록 실패 ' + e); } });
}

// 끝에서 끝까지 대조(2026-10-13 사용자: "점검을 이리 많이 하는데 문제가 계속 나오는 건 제대로 확인을 안 하는 거 아냐?").
// 그동안의 점검은 '돌고 있나'만 봤다. 이건 **게시판에 올라온 분배금 공지 날짜**와 **앱 데이터의 최신 공시일**을 운용사마다 비교해,
// 게시판이 더 새로운 상태가 1시간 넘게 이어지면 캘린더로 한 번 알린다(같은 공지는 한 번만). 사용자가 게시판을 보고 먼저 아는 일을 막는다.
function _noticeVsData() {
  const props = PropertiesService.getScriptProperties(), now = new Date(), cache = CacheService.getScriptCache();
  const today = new Date(Utilities.formatDate(now, 'Asia/Seoul', 'yyyy/MM/dd'));
  const md = t => { const m = String(t || '').match(/(\d{1,2})\s*[월\/.]\s*(\d{1,2})/); if (!m) return null;
    let d = new Date(today.getFullYear(), +m[1] - 1, +m[2]); if (d - today > 180 * 864e5) d.setFullYear(d.getFullYear() - 1); return d; };
  const ymd = t => { const m = String(t || '').match(/(\d{4})[.\-\/](\d{1,2})[.\-\/](\d{1,2})/); return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null; };
  const lines = [], gaps = [];
  DIST_SOURCE_IDS.forEach(s => {
    let nts = []; try { nts = (JSON.parse(cache.get('notices_v2_' + s) || '{}').items) || []; } catch (e) {}
    // '안내_종목명' 꼴(ACE 국고채 3년 분기 공지, 3·6·9·12월 5~7일)은 파서가 일부러 빼는 단발 공지 — 대조에서도 뺀다(2026-12-08 오알림).
    // KODEX 도 묶음('Kodex ETF 분배금 공지') 말고 종목 하나짜리 분기 공지('('26.12월) KODEX 미국S&P500배당귀족커버드콜 … 공지')가 있다(2026-12-23 오알림).
    const n = nts.filter(x => /분배금/.test(x.title || '') && !/월\)\s*KODEX\s+(?!ETF)/i.test(x.title || '') && !/전환|변경|정정|상장폐지|안내_|앞당|늦춰|늦추|미뤄|(특별|추가|임시)\s*분배/.test(x.title || ''))
                 .map(x => ({ d: ymd(x.date), t: x.title })).filter(x => x.d && today - x.d <= 3 * 864e5)
                 .sort((a, b) => b.d - a.d)[0];
    const key = 'NVD_' + s;
    if (!n) { props.deleteProperty(key); return; }
    let pubs = []; try { pubs = (getDistribution(s).items || []).map(it => md((it.sched || {})['공시일'])).filter(Boolean); } catch (e) {}
    const dataPub = pubs.length ? new Date(Math.max.apply(null, pubs)) : null;
    if (dataPub && dataPub >= n.d) { props.deleteProperty(key); return; }
    const tag = Utilities.formatDate(n.d, 'Asia/Seoul', 'MM/dd');
    let st = {}; try { st = JSON.parse(props.getProperty(key) || '{}'); } catch (e) {}
    if (st.tag !== tag) st = { tag: tag, since: now.toISOString() };
    const mins = (now - new Date(st.since)) / 60000;
    // 파서가 남긴 '막힌 곳'(_stageLog) — 2026-11-26 부터 8곳 전부 기록한다. 없으면 마지막 실행이 정상 완료됐다는 뜻.
    const stage = props.getProperty('distStage_' + s) || '';
    gaps.push(s + ' ' + tag + '(' + Math.round(mins) + '분)' + (stage ? ' [' + stage + ']' : ''));
    if (mins >= 60 && !st.sent) {
      lines.push('⚠️ ' + s.toUpperCase() + ' 게시판엔 ' + tag + ' 분배금 공지가 있는데 앱 데이터는 '
        + (dataPub ? Utilities.formatDate(dataPub, 'Asia/Seoul', 'MM/dd') + ' 회차' : '없음') + ' — ' + Math.round(mins) + '분째 못 읽음.'
        + (stage ? ' 막힌 곳: ' + stage + '.' : ' 막힌 곳: 기록 없음(파서는 마지막 실행에서 정상 완료 — 비교 기준·캐시 쪽 확인).')
        + ' Claude 에게 "공지 못 읽는다"고 말해 주세요.');
      st.sent = true;
    }
    props.setProperty(key, JSON.stringify(st));
  });
  console.log(' | 공지↔데이터 대조: 어긋남 ' + gaps.length + (gaps.length ? ' — ' + gaps.join(', ') : '') + ' · 알림 ' + lines.length);
  if (lines.length) _notifyKakao(lines); // 캘린더 대신 텔레그램(카톡) 쪽으로(2026-11-13)
  return { gaps: gaps.length, sent: lines.length };
}

// 트리거 설정은 파일 맨 아래 '수동 실행' 섹션의 setupDistTriggers() 참고.

// 트리거용. checkAndLogAlerts가 6개 운용사를 강제 갱신하면서 신규공지·구조변경까지 감지해 알림로그에 남긴다.
// 분배캐시(분배캐시 시트) 선갱신 전용 — 사용자가 앱을 열기 전에 6개사 데이터를 미리 채워둔다.
// ⚠️ 예전엔 첫 줄이 `return checkAndLogAlerts();`라 아래 루프가 한 번도 실행되지 않았다(선갱신이 사실상
// 안 돌고 있었음). 게다가 공지 감지·카톡은 checkDistNotices(30분·공지창·09~18시)가 이미 같은
// checkAndLogAlerts를 돌리므로 완전한 중복이었다. → 여기서는 캐시 선갱신만 한다.
function refreshAllDistributions() {
  // ⚠️ 6개사 force 스크랩이라 실행이 수 분 단위로 길다. Apps Script는 긴 실행이 슬롯을 물면
  // 그동안 앱 요청이 전부 큐에 쌓이므로(2026-08-05 keepWarm 93초 사례), 트리거가 잘못된 주기로
  // 걸려 있어도 낮에는 절대 안 돌도록 함수 안에서도 새벽만 통과시킨다(checkDistNotices와 같은 방식).
  const hour = parseInt(Utilities.formatDate(new Date(), 'Asia/Seoul', 'H'), 10);
  if (hour < 3 || hour > 6) return;
  // ⚠️ 2026-10-11: RISE(KB 사이트 해외 차단 → 응답 없이 ~100초)에서 6분 실행 한도에 걸려 끝의 생존 신호를
  // 못 남겼고, 다음 날 '선갱신 27시간째 안 돎' 오경보가 났다. → RISE 를 맨 뒤로, 한 곳 끝날 때마다 신호를 남기고,
  // 4분 반이 지나면 남은 곳은 건너뛴다(앱을 열면 그때 채운다).
  const t0 = Date.now(), props = PropertiesService.getScriptProperties();
  DIST_SOURCE_IDS.filter(s => s !== 'rise').concat('rise').forEach(s => {
    if (Date.now() - t0 > 270000) { console.log(s, '시간 부족으로 건너뜀'); return; }
    try { getDistribution(s, true); } catch(e) { console.log(s, e); }
    // 파이프라인 생존 신호 — 파싱 결과와 무관하게 '돌았다'는 사실만 남긴다(distWatchdog가 이걸 본다).
    // 분배캐시 savedAt·_파서메타는 생존 신호로 못 쓴다: 전자는 파싱이 0건이면 안 써지고(새 회차 공지가
    // 아직 없는 매달 21~25일·1~7일이 그렇다), 후자는 공지창 밖(13~22일)엔 아예 안 돈다.
    props.setProperty('WD_LAST_REFRESH', new Date().toISOString());
  });
}
// ===== OCR 공용 함수 (Google Cloud Vision) =====
// 이미지 URL을 받아 OCR 텍스트 반환. 실패 시 '' 반환.
// 실패 사유는 _ocrDbg 에 남겨 호출측(fetchDist_plus 등)이 에러 응답에 실어 진단할 수 있게 한다.
var _ocrDbg = '';
function ocrImageText(imgUrl) {
  _ocrDbg = '';
  try {
    const key = PropertiesService.getScriptProperties().getProperty('VISION_API_KEY');
    if (!key) { _ocrDbg = 'no VISION_API_KEY'; return ''; }
    // 같은 이미지 URL은 재OCR하지 않고 캐시 재사용 → 폴링이 잦아도 Vision 호출은 '새 이미지'에만 나간다.
    const _oc = CacheService.getScriptCache();
    const _ock = 'ocr_' + Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, imgUrl));
    const _hit = _oc.get(_ock);
    if (_hit !== null) { _ocrDbg = 'cache hit len=' + _hit.length; return _hit; }
    const _kept = _ocrKept(_ock);
    if (_kept) { _oc.put(_ock, _kept, 21600); _ocrDbg = 'kept len=' + _kept.length; return _kept; }
    const resp = UrlFetchApp.fetch(imgUrl, { muteHttpExceptions: true, headers: { 'User-Agent': 'Mozilla/5.0' } });
    const code = resp.getResponseCode();
    const bytes = resp.getBlob().getBytes();
    if (code !== 200 || !bytes.length) {
      // 운용사가 그림 받기를 막으면 집 탭이 올린 같은 이름의 사본을 읽는다(2026-12-01~ 삼성 403, tools/tiger_relay.py relay_kodex).
      const rel = /samsungfund\.com/.test(imgUrl)
        ? 'https://raw.githubusercontent.com/jaenamking1-collab/jjk/main/kodex_relay/upload/' + String(imgUrl).split('/').pop().replace(/[^A-Za-z0-9._-]/g, '') : '';
      if (rel) {
        const r2 = UrlFetchApp.fetch(rel, { muteHttpExceptions: true });
        if (r2.getResponseCode() === 200 && r2.getBlob().getBytes().length) { const t = _ocrBytes(r2.getBlob().getBytes(), _ock); _ocrDbg = 'relay ' + _ocrDbg; return t; }
      }
      _ocrDbg = 'img fetch code=' + code + ' bytes=' + bytes.length + (rel ? ' · 탭 사본 없음' : '') + ' url=' + imgUrl; return '';
    }
    return _ocrBytes(bytes, _ock);
  } catch(e) { _ocrDbg = 'ocr exception ' + e; return ''; }
}
// 읽은 그림 글자를 스크립트 속성에 최근 40장까지 보관한다. CacheService 는 6시간이 최대라, 2026-11-26 에 읽었던
// KODEX 그림이 12-01 에 다시 필요할 때 삼성이 그림을 막아(403) 일정이 어림값(지급일 12/1, 실제 12/2)으로 떨어졌다.
function _ocrKeep(k, text) {
  try {
    if (!text || text.length > 8500) return;
    const p = PropertiesService.getScriptProperties();
    let idx = []; try { idx = JSON.parse(p.getProperty('ocrP_idx') || '[]'); } catch (e) {}
    idx = [k].concat(idx.filter(x => x !== k));
    idx.slice(40).forEach(x => p.deleteProperty('ocrP_' + x));
    p.setProperty('ocrP_' + k, text);
    p.setProperty('ocrP_idx', JSON.stringify(idx.slice(0, 40)));
  } catch (e) {}
}
function _ocrKept(k) { try { return PropertiesService.getScriptProperties().getProperty('ocrP_' + k); } catch (e) { return null; } }
// Vision 을 부르기 직전에 한 건 센다. 이달 950건이면 false(부르지 말 것). Vision 을 부르는 곳은 모두 이걸 거친다.
function _ocrCountOk() {
  const sp = PropertiesService.getScriptProperties();
  const mk = 'ocrN_' + Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM');
  const n = parseInt(sp.getProperty(mk) || '0', 10);
  if (n >= 950) { _ocrDbg = 'monthly cap ' + n; sp.setProperty('ocrQuota', mk.slice(5) + ' ' + n + '건 — 무료 한도 보호로 이달 OCR 중단'); return false; }
  sp.setProperty(mk, String(n + 1));
  if (n + 1 === 500 || n + 1 === 800) sp.setProperty('ocrQuota', mk.slice(5) + ' ' + (n + 1) + '건 사용 (무료 1,000건, 950건에서 자동 중단)');
  return true;
}
// 이미지 바이트 → Vision 글자. 무료 한도 보호·장애 표시·캐시는 여기 한 곳에서 한다(KIWOOM 공지처럼 본문에 박힌 그림도 쓴다).
function _ocrBytes(bytes, _ock) {
  try {
    const key = PropertiesService.getScriptProperties().getProperty('VISION_API_KEY');
    if (!key) { _ocrDbg = 'no VISION_API_KEY'; return ''; }
    const _oc = CacheService.getScriptCache();
    const _hit = _oc.get(_ock);
    if (_hit !== null) { _ocrDbg = 'cache hit len=' + _hit.length; return _hit; }
    // ⛔ 요금 안전장치: Vision 은 **월 1,000건까지 무료**다. 이 프로젝트가 쓴 건수를 세서
    // 500·800건에 카톡으로 미리 알리고(checkAndLogAlerts 가 ocrQuota 를 읽는다), 950건이면 이달은 더 안 부른다.
    // 그러면 결제 계정이 연결돼 있어도 청구가 생길 수 없다(2026-09-28 사용자: "결제 상황이 오기 전 알람부터").
    // 막히면 PLUS 는 달력 '예정'으로 버티고, 다음 달 1일에 저절로 풀린다.
    if (!_ocrCountOk()) return '';
    const b64 = Utilities.base64Encode(bytes);
    const payload = { requests: [{ image: { content: b64 }, features: [{ type: 'DOCUMENT_TEXT_DETECTION' }] }] };
    const res = UrlFetchApp.fetch('https://vision.googleapis.com/v1/images:annotate', {
      headers: { 'X-Goog-Api-Key': key }, // 주소에 실으면 통신 오류 문구(_ocrDbg)에 열쇠가 섞여 공개 로그로 샌다(2026-12-29)
      method: 'post', contentType: 'application/json', payload: JSON.stringify(payload), muteHttpExceptions: true
    });
    const json = JSON.parse(res.getContentText('UTF-8'));
    if (json.error) {
      _ocrDbg = 'vision err ' + JSON.stringify(json.error).slice(0, 180);
      // Vision 이 막히면 PLUS(표가 이미지)가 통째로 빈다. 7/7 에 이미 한 번 결제 미연결로 막혔고
      // 9/28 에 또 막혔는데(무료체험 종료 추정) **둘 다 사람이 화면을 보고서야 알았다.**
      // 알림 엔진(checkAndLogAlerts)이 이 표시를 보고 알린다.
      PropertiesService.getScriptProperties().setProperty('ocrDown', Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd HH:mm') + ' ' + (json.error.message || json.error.status || '').slice(0, 120));
      return '';
    }
    PropertiesService.getScriptProperties().deleteProperty('ocrDown');
    const r0 = json.responses && json.responses[0];
    if (r0 && r0.error) { _ocrDbg = 'vision resp err ' + JSON.stringify(r0.error).slice(0, 180); return ''; }
    const text = r0 && r0.fullTextAnnotation ? r0.fullTextAnnotation.text : '';
    _ocrDbg = 'ok textLen=' + (text ? text.length : 0);
    _oc.put(_ock, text, 21600); // 6시간(CacheService 최대 TTL) 동안 같은 이미지 재사용
    _ocrKeep(_ock, text);       // 6시간 뒤 운용사가 그림을 막아도 어림값으로 떨어지지 않게 오래 보관
    return text;
  } catch(e) { _ocrDbg = 'ocr exception ' + e; return ''; }
}

// OCR 텍스트에서 일정 추출. 형식 예: "6.26 분배금 공시일", "6.30 분배금 지급기준일", "7.2 분배금 지급일"
// 반환: { 공시일, 분배락일, 기준일, 지급일 } (찾은 것만)
function parseScheduleFromOcr(text) {
  if (!text) return {};
  const t = text.replace(/\s+/g, ' ');
  const out = {};

  // 핵심: 설명표의 날짜는 '요일'이 붙는다 ("6.26 금", "6월 26일(금)").
  // 달력 그리드 숫자엔 요일이 없으므로, 요일 붙은 날짜만 신뢰해 그리드 노이즈 배제.
  const dateTokens = [];
  let dm;
  // 형식1: "6.26 금" 또는 "6.26 (금)" / "6/26 금"
  const re1 = /(\d{1,2})[.\/](\d{1,2})\s*\(?([월화수목금토일])\)?/g;
  while ((dm = re1.exec(t))) dateTokens.push({ m: parseInt(dm[1]), d: parseInt(dm[2]), end: dm.index + dm[0].length });
  // 형식2: "6월 26일(금)" / "6월 26일 금"
  const re2 = /(\d{1,2})월\s*(\d{1,2})일\s*\(?([월화수목금토일])\)?/g;
  while ((dm = re2.exec(t))) dateTokens.push({ m: parseInt(dm[1]), d: parseInt(dm[2]), end: dm.index + dm[0].length });

  // 라벨 직전, 요일붙은 날짜 중 가장 가까운 것
  // 라벨은 '마지막 출현' 위치 사용 (앞쪽 달력 그리드의 라벨이 아닌 뒤쪽 설명표 라벨)
  const lastIndexOf = (re) => {
    const g = new RegExp(re.source, 'g');
    let m, last = -1;
    while ((m = g.exec(t))) last = m.index;
    return last;
  };
  const findNearestBefore = (labelRe) => {
    const labelPos = lastIndexOf(labelRe);
    if (labelPos < 0) return null;
    let best = null;
    for (const dt of dateTokens) { if (dt.end <= labelPos) { if (!best || dt.end > best.end) best = dt; } }
    return best ? (best.m + '월 ' + best.d + '일') : null;
  };

  out['공시일'] = findNearestBefore(/분배금\s*공시일|공시일/);
  out['분배락일'] = findNearestBefore(/분배락일|분배락(?!\s*전일)/);
  // 비고의 '지급기준일 다음 영업일로 변경'은 칸 이름이 아니다(ACE 2026-12-28 기준일이 지급일로 찍힘).
  out['기준일'] = findNearestBefore(/지급기준일(?!\s*(?:다음|익영업일|로부터))/);
  out['지급일'] = findNearestBefore(/분배금\s*지급일(?!정)|(?<!기준)지급일/);
  if (out['기준일'] === out['지급일']) { out['기준일'] = out['지급일'] = null; }   // 같은 날일 수 없다 → 오독, 계산값에 맡긴다
  Object.keys(out).forEach(k => { if (!out[k]) delete out[k]; });
  return out;
}

// 공지 본문 HTML에서 '일정표 이미지' URL을 찾아 OCR → 일정 반환
// 일정표 식별: OCR 결과에 지급기준일/분배락 키워드가 있는 이미지
function ocrScheduleFromNotice(html, baseUrl) {
  try {
    const imgs = [...html.matchAll(/<img[^>]+src=["']([^"']+\.(?:png|jpg|jpeg|gif))["']/gi)]
      .map(m => m[1])
      .filter(src => /upload|attach|board|notice|file/i.test(src)); // 첨부 이미지만(배너/아이콘 제외)
    for (const src of imgs) {
      const full = src.startsWith('http') ? src : (baseUrl + src);
      const text = ocrImageText(full);
      if (text && /(지급기준일|분배락|지급일)/.test(text)) {
        const sched = parseScheduleFromOcr(text);
        if (sched['기준일'] || sched['지급일']) return sched; // 유효 일정 발견
      }
    }
  } catch(e) {}
  return {};
}

// base64 이미지(또는 data URI) 직접 OCR → 일정. ACE처럼 본문에 base64가 박힌 경우.
// ACE 는 일정 이미지를 본문에 base64로 박아 보낸다(첨부 URL이 아니다).
// ⚠️ 예전엔 캐시도 진단도 없어서, Vision 이 한 번 실패하면 일정이 **계산 근사값**으로 조용히
// 떨어지고(주석대로 월중 지급일은 T+3인 경우가 많아 근사가 틀린다) 다음 회차엔 다시 OCR 이 되면서
// isOcr 이 오갔다. 그 왕복이 '이미지→텍스트 전환됨' 같은 **사실이 아닌** 알림을 낳았다
// (2026-09-12 ACE 09:57 ↔ 10:37). 그래서 ocrImageText 와 똑같이 ①캐시 ②_ocrDbg 를 둔다.
function ocrScheduleFromBase64Html(content) {
  _ocrDbg = '';
  try {
    const key = PropertiesService.getScriptProperties().getProperty('VISION_API_KEY');
    if (!key) { _ocrDbg = 'no VISION_API_KEY'; return {}; }
    const m = content.match(/data:image\/(?:png|jpeg|jpg);base64,([A-Za-z0-9+/=]+)/);
    if (!m) { _ocrDbg = 'no base64 image'; return {}; }
    // 같은 이미지는 재OCR하지 않는다. 트리거가 하루 여러 번 도는데 매번 Vision 을 부르면
    // 할당량을 태우고, 그 실패가 곧 일정 오염으로 이어진다.
    const oc = CacheService.getScriptCache();
    const ock = 'ocrb64_' + Utilities.base64EncodeWebSafe(
      Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, m[1]));
    let text = oc.get(ock);
    if (text !== null) {
      _ocrDbg = 'cache hit len=' + text.length;
    } else {
      if (!_ocrCountOk()) return {};
      const payload = { requests: [{ image: { content: m[1] }, features: [{ type: 'DOCUMENT_TEXT_DETECTION' }] }] };
      const res = UrlFetchApp.fetch('https://vision.googleapis.com/v1/images:annotate', {
        headers: { 'X-Goog-Api-Key': key },
        method: 'post', contentType: 'application/json', payload: JSON.stringify(payload), muteHttpExceptions: true
      });
      const json = JSON.parse(res.getContentText('UTF-8'));
      if (json.error) { _ocrDbg = 'vision err ' + JSON.stringify(json.error).slice(0, 180); return {}; }
      const r0 = json.responses && json.responses[0];
      if (r0 && r0.error) { _ocrDbg = 'vision resp err ' + JSON.stringify(r0.error).slice(0, 180); return {}; }
      text = r0 && r0.fullTextAnnotation ? r0.fullTextAnnotation.text : '';
      _ocrDbg = 'ok textLen=' + text.length;
      if (text) oc.put(ock, text, 21600); // 6시간(CacheService 최대 TTL)
    }
    if (text && /(지급기준일|분배락|지급일)/.test(text)) return parseScheduleFromOcr(text);
    _ocrDbg += ' · 일정 키워드 없음';
    return {};
  } catch(e) { _ocrDbg = 'ocr exception ' + e; return {}; }
}

// ── 한국 증시 휴장일 · 영업일 계산 ──────────────────────────
// 왜 여기 있나: KODEX·ACE는 공지에 기준일·지급일이 없을 때가 있어 **백엔드가 날짜를 만들어낸다.**
// 그 계산이 주말만 걸렀다 → 기준일 8/14(금)의 '다음 영업일'을 8/17로 냈는데 그날은 광복절 대체공휴일이다.
// 만들어낸 날짜가 그대로 달력에 찍히므로 공휴일 반영이 필수다(2026-08-27 사용자 지적).
// ⚠️ `calc.js`·`portfolio.html`·`dist_notice.html`의 HOLIDAYS와 **같은 표다. 네 곳을 같이 고친다(calc_test 가 대조).**
// 2028년은 천문연 달력(astro.kasi.re.kr calendarData?year=2028)에서 옮겼다(2026-12-27). 2027년 6월쯤 2028년 월력요항이 나오면 대조할 것.
// ⚠️ 2028년까지만 있다. 그 뒤로는 조용히 '주말만 거르기'로 되돌아간다 — 매년 말에 다음 해를 채울 것.
//    (설·추석·부처님오신날은 음력이라 추측으로 채우면 안 된다. 공공데이터포털 특일 정보를 보고 넣을 것.)
const KR_HOLIDAYS = {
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
function _isOffDay(d) {
  return d.getDay() === 0 || d.getDay() === 6
      || !!KR_HOLIDAYS[d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate()];
}
// 그 달의 마지막 영업일
function lastBizDay(year, mon) {
  const d = new Date(year, mon, 0);
  while (_isOffDay(d)) d.setDate(d.getDate() - 1);
  return { m: d.getMonth() + 1, d: d.getDate() };
}
// 그 날의 다음 영업일(당일은 제외)
function nextBizDay(year, mon, day) {
  const d = new Date(year, mon - 1, day);
  do { d.setDate(d.getDate() + 1); } while (_isOffDay(d));
  return { m: d.getMonth() + 1, d: d.getDate() };
}
// 그 날이 영업일이면 그대로, 휴일이면 직전 영업일 (ACE 월중 '매월 15일' 규칙용)
function onOrPrevBizDay(year, mon, day) {
  const d = new Date(year, mon - 1, day);
  while (_isOffDay(d)) d.setDate(d.getDate() - 1);
  return { m: d.getMonth() + 1, d: d.getDate() };
}
// IRP 기준가 감시용: 마지막 반영일(last)과 오늘(today) 사이(양끝 제외)의 영업일 수. 오늘이 휴일이면 0.
// 오늘 치 기준가는 오후에야 올라오는 날이 있어 오늘은 세지 않는다. 날짜는 'yyyy-MM-dd'.
function _fundNavMissedBizDays(last, today) {
  const p = s => { const a = s.split('-').map(Number); return new Date(a[0], a[1] - 1, a[2]); };
  const d = p(last), end = p(today);
  if (_isOffDay(end)) return 0;
  let n = 0;
  for (d.setDate(d.getDate() + 1); d < end; d.setDate(d.getDate() + 1)) if (!_isOffDay(d)) n++;
  return n;
}

function fetchDist_kodex() {
  try {
    // ── 1) 공지글 목록에서 월중/월말 최신 글 no 추출 ──
    const listHtml = UrlFetchApp.fetch('https://www.samsungfund.com/etf/lounge/notice.do?category=DIVIDEND',
      { muteHttpExceptions:true, headers:{'User-Agent':'Mozilla/5.0'} }).getContentText('UTF-8');
    // 견고 전략: no 링크와 (NN월_월중/월말배당) 제목을 각각 위치(index)로 수집한 뒤,
    // 제목마다 "가장 가까운 no"를 짝지음. 링크가 제목 앞이든 뒤든(raw HTML/마크다운) 무관하게 동작.
    const linkPos = [];   // { no, idx }
    const titlePos = [];  // { mon, cycle, idx }
    let mm;
    const reLink = /notice-view\.do\?no=(\d+)/g;
    while ((mm = reLink.exec(listHtml))) linkPos.push({ no: mm[1], idx: mm.index });
    const reTitle = /\(\s*(?:'|&#39;|&apos;)?\s*(\d{2})\.(\d{1,2})월_(월중배당|월말배당)\s*\)/g;
    while ((mm = reTitle.exec(listHtml))) titlePos.push({ mon: parseInt(mm[2]), cycle: mm[3], idx: mm.index });

    const entries = [];
    const usedNo = {};
    titlePos.forEach(t => {
      // 가장 가까운(미사용) 링크 선택
      let best = null, bestDist = Infinity;
      linkPos.forEach(l => {
        const d = Math.abs(l.idx - t.idx);
        if (d < bestDist && !usedNo[l.no + '@' + t.idx]) { best = l; bestDist = d; }
      });
      if (best && bestDist <= 400) {  // 한 항목(li/링크+제목) 범위 내로 제한
        entries.push({ no: best.no, mon: t.mon, cycle: t.cycle });
        usedNo[best.no + '@' + t.idx] = true;
      }
    });
    if (!entries.length) return _kodexApiFb('공지 목록에서 (NN월_월중/월말배당) 제목 0건'); // 공지 파싱 실패 → 기존 API 방식 폴백
    // 고른 글보다 앞(=더 새)에 '(NN.N월_…)' 제목이 있는데 월중/월말배당 꼴이 아니면 제목 거르기에서 빠진 것이다.
    let warn = '';
    const loose = listHtml.match(/\(\s*(?:'|&#39;|&apos;)?\s*\d{2}\.\d{1,2}월_[^)<]{1,15}\)/);
    if (loose && titlePos.length && loose.index < titlePos[0].idx) warn = 'KODEX 최신 분배 글이 제목 거르기에서 빠짐: ' + loose[0];

    // 회차별 최신 글 1건씩 (목록은 최신순이라 먼저 등장한 것이 최신).
    // 전체 최신월로 거르면 새 월중 공지가 뜨는 순간 지난 월말 일정이 통째로
    // 사라지므로(7월 월중 + 6월 월말 공존 못 함), 회차별로 독립 선택한다.
    const pick = cyc => entries.find(e => e.cycle === cyc);
    const midE = pick('월중배당');
    const endE = pick('월말배당');

    // ── 2) API에서 종목별 일정(basicD/payD) 맵 구성 (이미지 일정 대체) ──
    const schedMap = {};
    try {
      const all = [];
      for (let page = 1; page <= 6; page++) {
        const res = UrlFetchApp.fetch('https://www.samsungfund.com/api/v1/kodex/distribution.do?pageNo=' + page + '&pageSize=100',
          { muteHttpExceptions:true, headers:{'User-Agent':'Mozilla/5.0','Accept':'application/json'} });
        if (res.getResponseCode() !== 200) break;
        const j = JSON.parse(res.getContentText('UTF-8'));
        const list = j.dividList || [];
        if (!list.length) break;
        all.push(...list);
        if (all.length >= (j.totalCnt || 9999)) break;
      }
      const ymd = s => { if(!s||String(s).length<8) return ''; const t=String(s); return parseInt(t.substr(4,2))+'월 '+parseInt(t.substr(6,2))+'일'; };
      all.forEach(it => {
        const tk = (it.stkTicker||'').toString().trim();
        if (!tk) return;
        // 종목별 최신 회차 basicD 우선
        if (!schedMap[tk] || String(it.basicD) > String(schedMap[tk]._b)) {
          schedMap[tk] = { '기준일': ymd(it.basicD), '지급일': ymd(it.payD), _b: String(it.basicD||'') };
        }
      });
    } catch(eApi) {}

    // ── 3) 공지글 본문 표 파싱 ──
    // 영업일 계산은 위 공용 lastBizDay·nextBizDay를 쓴다(주말 + 공휴일 제외).
    const curYear = new Date().getFullYear();

    const parseNoticeTable = (no, cycleLabel) => {
      const html = UrlFetchApp.fetch('https://www.samsungfund.com/etf/lounge/notice-view.do?no=' + no,
        { muteHttpExceptions:true, headers:{'User-Agent':'Mozilla/5.0'} }).getContentText('UTF-8');
      const out = [];
      // 본문 텍스트의 분배율 기준일: "* 분배율 : 6월 25일 종가 기준" → 기준월 확정
      const plain = html.replace(/<[^>]+>/g,' ').replace(/&nbsp;/g,' ').replace(/\s+/g,' ');
      const refM = plain.match(/분배율\s*[:：]?\s*(\d{1,2})월\s*(\d{1,2})일\s*종가/);
      const refMonth = refM ? parseInt(refM[1]) : null;
      const refDay   = refM ? parseInt(refM[2]) : null;

      // 공시일: 공지 게시일 (본문 상단 "2026.06.26" 또는 메타 published_time)
      let pubMD = null;
      const pubM = plain.match(/(\d{4})\.(\d{2})\.(\d{2})/) || html.match(/article:published_time"?\s*content="(\d{4})-(\d{2})-(\d{2})/);
      if (pubM) pubMD = parseInt(pubM[2]) + '월 ' + parseInt(pubM[3]) + '일';
      _noteChange('kodex', plain, 'https://www.samsungfund.com/etf/lounge/notice-view.do?no=' + no, pubM ? pubM[1] + '.' + pubM[2] + '.' + pubM[3] : '');

      // 이 회차의 일정 계산 (본문 기준월 기반, API 미반영 대비)
      let calcSched = {};
      if (pubMD) calcSched['공시일'] = pubMD;
      if (refMonth) {
        if (cycleLabel === '월말') {
          // 월말배당: 지급기준일 = 기준월 마지막 영업일, 지급일 = 다음 영업일
          const base = lastBizDay(curYear, refMonth);
          const pay  = nextBizDay(curYear, base.m, base.d);
          calcSched['기준일'] = base.m + '월 ' + base.d + '일';
          calcSched['지급일'] = pay.m + '월 ' + pay.d + '일';
        } else {
          // 월중배당: 분배율 기준일 다음 영업일을 지급기준일로 근사
          if (refDay) {
            const pay = nextBizDay(curYear, refMonth, refDay);
            calcSched['기준일'] = refMonth + '월 ' + refDay + '일';
            calcSched['지급일'] = pay.m + '월 ' + pay.d + '일';
          }
        }
      }

      // 실제 일정은 본문 첨부 이미지에 있음(월중·월말 공통). 계산 근사는 부정확
      // (월중 지급일이 기준일 다음 영업일이 아니라 며칠 뒤인 경우 多) → OCR 실제값으로 덮어쓰기.
      {
        const ocrSched = ocrScheduleFromNotice(html, 'https://www.samsungfund.com');
        if (ocrSched && (ocrSched['기준일'] || ocrSched['지급일'])) {
          // OCR 실제값으로 덮어쓰기. 단 공시일은 게시일(등록일)이 정확하므로 OCR로 안 덮는다(OCR 28→29 오독 방지).
          if (ocrSched['분배락일']) calcSched['분배락일'] = ocrSched['분배락일'];
          if (ocrSched['기준일']) calcSched['기준일'] = ocrSched['기준일'];
          if (ocrSched['지급일']) calcSched['지급일'] = ocrSched['지급일'];
          calcSched['_ocr'] = true; // OCR 확정 표시
        }
      }

      const trRe = /<tr[^>]*>([\s\S]*?)<\/tr>/g;
      let tr;
      while ((tr = trRe.exec(html))) {
        const cols = [...tr[1].matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/g)]
          .map(c => c[1].replace(/<[^>]+>/g,'').replace(/&nbsp;/g,' ').replace(/,/g,'').trim());
        // 종목코드 패턴: 6자리 영숫자 (494300, 0005A0 등)
        const tickerIdx = cols.findIndex(c => /^[0-9A-Z]{6}$/.test(c));
        if (tickerIdx < 0) continue;
        const ticker = cols[tickerIdx];
        const name = (cols[tickerIdx+1] || '').replace(/\s*ETF\s*$/,'').trim();
        const nums = cols.slice(tickerIdx+2).filter(c => /^[\d.]+$/.test(c)).map(Number);
        if (!nums.length) continue;
        // 분배율(작은 값, 0~30) + 분배금(큰 값, >=10 보통이나 12원 등 예외 있어 마지막 숫자를 금액으로)
        const rate   = nums.find(n => n > 0 && n < 30) ?? null;
        const amount = nums[nums.length-1];
        if (amount == null) continue;
        // 일정: OCR로 실제 일정을 읽었으면 그것이 공식 공지값이므로 최우선.
        // 없으면 API값(schedMap)이 본문 기준월과 일치할 때 우선, 아니면 계산값(calcSched).
        let sched = calcSched;
        const apiS = calcSched['_ocr'] ? null : schedMap[ticker];
        if (apiS && apiS['기준일']) {
          const apiMonM = apiS['기준일'].match(/(\d{1,2})월/);
          const apiMon = apiMonM ? parseInt(apiMonM[1]) : null;
          // 월말이면 API 기준월이 refMonth와 같을 때만(=API에 이번 월말 반영됨) 채택
          // 월중이면 API 기준월이 refMonth와 같을 때 채택
          if (apiMon === refMonth) sched = { '공시일': calcSched['공시일'], '기준일': apiS['기준일'], '지급일': apiS['지급일'] };
        }
        out.push({ name, ticker, amount: Number(amount), rate, cycle: cycleLabel, sched });
      }
      return out;
    };

    let items = [];
    [[midE, '월중'], [endE, '월말']].forEach(([e, c]) => {
      if (!e) return;
      try { const r = parseNoticeTable(e.no, c); items = items.concat(r); if (!r.length && !warn) warn = 'KODEX ' + c + ' 공지 본문 표 0건 (no=' + e.no + ')'; }
      catch(ex) { if (!warn) warn = 'KODEX ' + c + ' 공지 본문 읽기 실패 (no=' + e.no + ') ' + ex; }
    });

    if (!items.length) return _kodexApiFb('공지 본문 표 0건' + (warn ? ' (' + warn + ')' : '')); // 표 파싱 0건 → API 폴백

    // ── 4) 대표 일정(schedule): 월중 글 기준일/지급일을 대표로 (API 보강) ──
    const repItem = items.find(it => it.cycle === '월중' && it.sched['기준일']) || items.find(it => it.sched['기준일']);
    const schedule = repItem ? { '기준일': repItem.sched['기준일'], '지급일': repItem.sched['지급일'] } : {};

    _stageLog('kodex', warn);
    return { success: true, items, schedule, title: 'KODEX 분배금 (공지글 파싱)' };
  } catch(e) {
    try { return _kodexApiFb('공지 파싱 오류 ' + e); } catch(e2) { return _distErr('kodex', 'KODEX: ' + e.toString()); }
  }
}

// 기존 자사 API 방식 (폴백용으로 분리 보존)
function fetchDist_kodex_api() {
  try {
    const all = [];
    for (let page = 1; page <= 6; page++) {
      const res = UrlFetchApp.fetch('https://www.samsungfund.com/api/v1/kodex/distribution.do?pageNo=' + page + '&pageSize=100',
        { muteHttpExceptions:true, headers:{'User-Agent':'Mozilla/5.0','Accept':'application/json'} });
      if (res.getResponseCode() !== 200) break;
      const j = JSON.parse(res.getContentText('UTF-8'));
      const list = j.dividList || [];
      if (!list.length) break;
      all.push(...list);
      if (all.length >= (j.totalCnt || 9999)) break;
    }
    const ymd = s => { if(!s||String(s).length<8) return ''; const t=String(s); return parseInt(t.substr(4,2))+'월 '+parseInt(t.substr(6,2))+'일'; };
    const byTicker = {};
    all.forEach(it => {
      const ticker = (it.stkTicker||'').toString().trim();
      if (it.dividA == null) return;
      if (!byTicker[ticker] || String(it.basicD) > String(byTicker[ticker].basicD)) byTicker[ticker] = it;
    });
    const items = [];
    Object.keys(byTicker).forEach(ticker => {
      const it = byTicker[ticker];
      // 회차는 기준일의 '일'로 정한다(20일 이하=월중) — 다른 운용사와 같은 규칙. 예전엔 비워 둬서 공지 파싱이
      // 실패해 이 길로 오면 전 종목이 '회차 미상'이 됐다(2026-11-23 76건, 달력 누락).
      const bd = it.basicD ? parseInt(String(it.basicD).substr(6,2), 10) : 0;
      items.push({ name: it.fNm || '', ticker, amount: Number(it.dividA), rate: it.dividY != null ? Math.round(Number(it.dividY)*100)/100 : null, cycle: bd ? (bd <= 20 ? '월중' : '월말') : '', sched: { '기준일': ymd(it.basicD), '지급일': ymd(it.payD) } });
    });
    if (!items.length) return { items: [], error: 'KODEX: API 결과 없음' };
    const cnt = {};
    items.forEach(it => { const k=it.sched['기준일']; if(k) cnt[k]=(cnt[k]||0)+1; });
    const topBase = Object.keys(cnt).sort((a,b)=>cnt[b]-cnt[a])[0] || '';
    const rep = items.find(it => it.sched['기준일'] === topBase);
    const schedule = rep ? { '기준일': rep.sched['기준일'], '지급일': rep.sched['지급일'] } : {};
    return { success: true, items, schedule, title: 'KODEX 분배금 (자사 API)' };
  } catch(e) {
    return { items: [], error: 'KODEX: ' + e.toString() };
  }
}
function fetchDist_tiger() {
  try {
    const fd = 'firstIndex=0&listCnt=20&pageIndex=1&detailsKey=&q=';
    const listRes = UrlFetchApp.fetch('https://investments.miraeasset.com/tigeretf/ko/customer/notice/list.ajax', {
      method: 'post', payload: fd,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'Mozilla/5.0' },
      muteHttpExceptions: true
    });
    const listHtml = listRes.getContentText('UTF-8');
    const allKeys = [...listHtml.matchAll(/'detailsKey',\s*'(\d+)'/g)].map(m => m[1]);
    if (!allKeys.length) return _distErr('tiger', 'TIGER: 공지 목록 0건 (detailsKey 파싱 실패)');
    let warn = '';

    // 분배금 글들의 본문에서 공시일(월/일) 파싱 → 최신 월의 월중/월말 가르기
    // TIGER 컨벤션: 월중 공시 ≈ 11일, 월말 공시 ≈ 26일 (같은 달 두 번)
    const curYear = new Date().getFullYear();
    const found = []; // { key, pubMon, pubDay, cycle }
    for (const key of allKeys.slice(0, 12)) {
      const html = UrlFetchApp.fetch('https://investments.miraeasset.com/tigeretf/ko/customer/notice/view.do?detailsKey=' + key,
        { headers: { 'User-Agent': 'Mozilla/5.0' }, muteHttpExceptions: true }).getContentText('UTF-8');
      if (!(html.includes('분배금') && (html.includes('분배율') || html.includes('좌당')))) continue;
      const text = html.replace(/<[^>]+>/g,' ').replace(/&nbsp;/g,' ').replace(/\s+/g,' ');
      _noteChange('tiger', text, 'https://investments.miraeasset.com/tigeretf/ko/customer/notice/view.do?detailsKey=' + key);
      const pubM = text.match(/(\d{1,2})\/(\d{1,2})\s*\([월화수목금토일]\)\s*분배금\s*공시일/);
      // 분배 글인데 공시일 꼴이 안 맞아 빠진 글이 고른 글보다 새면 남긴다(표기가 바뀐 것).
      if (!pubM) { if (!found.length && !warn) warn = 'TIGER 최신 분배 글이 공시일 거르기에서 빠짐 (detailsKey=' + key + ')'; continue; }
      const pubMon = parseInt(pubM[1]), pubDay = parseInt(pubM[2]);
      // ⛔ 회차는 **기준일**의 '일'로 가른다(20일 이하=월중) — 달력·다른 운용사와 같은 규칙.
      // 예전엔 본문 전체에서 처음 걸린 '분배금 공시일'로 갈랐는데, 9월말 글(기준 9/30·지급 10/2)이
      // '월중'으로 분류돼 달력 10/2 에 '월중 지급일'이 하나 더 떴고 9월 월중 회차는 통째로 밀려났다
      // (2026-09-28). 일정 표는 parseTigerSchedule 이 '분배금 지급 일정' 절에서만 읽으므로 그걸 믿는다.
      const baseS = parseTigerSchedule(html)['기준일'];
      const baseDay = baseS ? parseInt(baseS.split('/')[1]) : 0;
      const cycle = baseDay ? (baseDay <= 20 ? '월중' : '월말') : (pubDay >= 20 ? '월말' : '월중');
      found.push({ key, pubMon, pubDay, cycle });
      if (found.length >= 8) break;
    }
    if (!found.length) return _distErr('tiger', 'TIGER: 분배금 공지 미발견' + (warn ? ' (' + warn + ')' : ''));

    // 회차별 최신 글 1건씩 (목록 최신순) — 새 월중이 떠도 지난 월말 일정 유지
    const midE = found.find(f => f.cycle === '월중');
    const endE = found.find(f => f.cycle === '월말');

    let items = [];
    let schedule = {};
    if (midE) {
      const r = fetchDist_tiger_detail(midE.key, '월중');
      items = items.concat(r.items);
      if (!r.items.length && !warn) warn = 'TIGER 월중 공지 본문 표 0건 (detailsKey=' + midE.key + ')';
      if (Object.keys(r.schedule).length) schedule = r.schedule; // 월중 일정을 대표로
    }
    if (endE) {
      const r = fetchDist_tiger_detail(endE.key, '월말');
      items = items.concat(r.items);
      if (!r.items.length && !warn) warn = 'TIGER 월말 공지 본문 표 0건 (detailsKey=' + endE.key + ')';
      if (!Object.keys(schedule).length && Object.keys(r.schedule).length) schedule = r.schedule;
    }
    if (!items.length) return _distErr('tiger', 'TIGER: 표 파싱 0건' + (warn ? ' (' + warn + ')' : ''));
    _stageLog('tiger', warn);
    return { success: true, items, schedule, title: 'TIGER 분배금 (자사 공지 파싱)' };
  } catch(e) {
    return _distErr('tiger', 'TIGER: ' + e.toString());
  }
}

function fetchDist_tiger_detail(key, cycleLabel) {
  const detailRes = UrlFetchApp.fetch('https://investments.miraeasset.com/tigeretf/ko/customer/notice/view.do?detailsKey=' + key, { headers: { 'User-Agent': 'Mozilla/5.0' }, muteHttpExceptions: true });
  const html = detailRes.getContentText('UTF-8');
  const items = [];
  const trRe = /<tr[^>]*>([\s\S]*?)<\/tr>/g;
  let tr;
  while ((tr = trRe.exec(html))) {
    // TIGER 표 컬럼 순서: [종목코드, 종목명, 분배금(원), 분배율(%)]
    const cols = [...tr[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)]
      .map(x => x[1].replace(/<[^>]+>/g,'').replace(/&nbsp;/g,' ').replace(/&#37;/g,'%').replace(/,/g,'').trim());
    const tickerIdx = cols.findIndex(c => /^[0-9A-Z]{6}$/.test(c));
    if (tickerIdx < 0) continue;
    const ticker = cols[tickerIdx];
    const name = (cols[tickerIdx+1] || '').replace(/\s*ETF\s*$/,'').trim();
    // tickerIdx 이후 숫자들: 분배금(정수, %없음) / 분배율(%붙음)
    const after = cols.slice(tickerIdx+2);
    let amount = null, rate = null;
    after.forEach(c => {
      if (/%/.test(c)) { const r = parseFloat(c.replace('%','')); if (!isNaN(r) && rate == null) rate = r; }
      else if (/^\d[\d.]*\s*원?$/.test(c)) { const a = parseFloat(c); if (!isNaN(a) && amount == null) amount = a; } // 월말표 '83원' 형식 허용
    });
    if (amount == null) continue;
    items.push({ name, ticker, amount: Number(amount), rate, cycle: cycleLabel });
  }
  const schedule = parseTigerSchedule(html);
  // 일정에 cycle 정보 부여 위해 각 item.sched에도 동일 일정 복사(달력 표시용)
  items.forEach(it => { it.sched = { '공시일': schedule['공시일'], '분배락일': schedule['분배락일'], '기준일': schedule['기준일'], '지급일': schedule['지급일'] }; });
  return { success: true, items, schedule };
}

function parseTigerSchedule(html) {
  const schedule = {};
  let text = html.replace(/<[^>]+>/g,' ').replace(/&nbsp;/g,' ').replace(/\s+/g,' ');
  const secIdx = text.indexOf('분배금 지급 일정');
  if (secIdx >= 0) text = text.slice(secIdx);
  const rules = [
    ['공시일',   /(\d{1,2}[\/\.]\d{1,2})\s*\([월화수목금토일]\)\s*분배금\s*공시일/],
    ['분배락일', /(\d{1,2}[\/\.]\d{1,2})\s*\([월화수목금토일]\)\s*분배락일/],
    ['기준일',   /(\d{1,2}[\/\.]\d{1,2})\s*\([월화수목금토일]\)\s*분배금\s*지급기준일/],
    ['지급일',   /(\d{1,2}[\/\.]\d{1,2})\s*\([월화수목금토일]\)\s*분배금\s*지급일/],
  ];
  rules.forEach(([label, re]) => {
    const m = text.match(re);
    if (m) schedule[label] = m[1].replace('.', '/');
  });
  return schedule;
}

function fetchDist_ace() {
  try {
    const listJson = fetchAceApi('https://papi.aceetf.co.kr/api/notices?categoryNo=61&page=1&searchValue=');
    const notices = (listJson.data || []).filter(n => (n.title||'').includes('분배금'));
    if (!notices.length) return _distErr('ace', 'ACE: 분배금 공지 없음 — 목록 ' + (listJson.data || []).length + '건, 최신: ' + (((listJson.data || [])[0] || {}).title || ''));

    // regDate(게시일)로 월중/월말 가르기: 게시 20일 이후=월말, 이전=월중
    // 단발 비정기(국고채 등, 게시 5일경)는 제외 위해 월중은 11~16일만 인정
    const parsed = notices.map(n => {
      const m = (n.regDate || '').match(/(\d{4})-(\d{2})-(\d{2})/);
      if (!m) return null;
      return { id: n.id, title: n.title || '', y: parseInt(m[1]), mon: parseInt(m[2]), day: parseInt(m[3]) };
    }).filter(Boolean);
    if (!parsed.length) return _distErr('ace', 'ACE: 게시일 파싱 실패');

    // 회차별 최신 글 1건씩 (목록 최신순) — 새 월중이 떠도 지난 월말 일정 유지
    const midE = parsed.find(p => p.day >= 10 && p.day <= 16);
    const endE = parsed.find(p => p.day >= 20);
    // 가장 새 분배 글이 게시일 거르기(월중 10~16일·월말 20일~)에서 빠졌으면 남긴다(비정기 분배 글일 수도 있다).
    let warn = (parsed[0] !== midE && parsed[0] !== endE) ? 'ACE 최신 분배 글이 게시일 거르기에서 빠짐(비정기일 수 있음): ' + parsed[0].title : '';

    // 영업일 계산은 위 공용 lastBizDay·nextBizDay를 쓴다(주말 + 공휴일 제외).
    const curYear = new Date().getFullYear();

    const fetchAceBody = (id) => {
      const dj = fetchAceApi('https://papi.aceetf.co.kr/api/notices/' + id);
      const item = dj.current || dj.data || {};
      let content = item.content || '';
      if (!content) {
        try {
          const bj = fetchAceApi('https://papi.aceetf.co.kr/api/notices/' + id + '/body');
          content = bj.data || bj.content || '';
        } catch(e) {}
      }
      return content;
    };

    const parseAceTable = (entry, cycleLabel) => {
      const content = fetchAceBody(entry.id);
      const out = [];
      // 본문 분배율 기준월: "분배율 : 6월 26일 종가 기준"
      const plain = content.replace(/<[^>]+>/g,' ').replace(/&nbsp;/g,' ').replace(/\s+/g,' ');
      const refM = plain.match(/분배율\s*[:：]?\s*(\d{1,2})월\s*(\d{1,2})일\s*종가/);
      const refMonth = refM ? parseInt(refM[1]) : entry.mon;
      const refDay   = refM ? parseInt(refM[2]) : null;
      _noteChange('ace', plain, 'https://www.aceetf.co.kr/cs/notice/' + entry.id, entry.y + '.' + ('0' + entry.mon).slice(-2) + '.' + ('0' + entry.day).slice(-2));

      // 일정 계산 (근사치) — 실제값은 아래 OCR로 덮어씀
      let calcSched = { '공시일': entry.mon + '월 ' + entry.day + '일' };
      if (cycleLabel === '월말') {
        const base = lastBizDay(curYear, refMonth);
        const pay  = nextBizDay(curYear, base.m, base.d);
        calcSched['기준일'] = base.m + '월 ' + base.d + '일';
        calcSched['지급일'] = pay.m + '월 ' + pay.d + '일';
      } else {
        // ACE 월중: 본문 "매월 15일을 지급기준일" → 기준일=15일(휴일이면 직전 영업일), 지급일=다음 영업일
        const baseMon = refMonth || entry.mon;
        const base = onOrPrevBizDay(curYear, baseMon, 15);   // 15일이 주말·공휴일이면 직전 영업일
        const pay = nextBizDay(curYear, base.m, base.d);
        calcSched['기준일'] = base.m + '월 ' + base.d + '일';
        calcSched['지급일'] = pay.m + '월 ' + pay.d + '일';
      }

      // 월중·월말 공통: 실제 일정은 본문 base64 이미지에 있음. 계산값은 근사치라
      // (특히 월중 지급일은 기준일 다음 영업일이 아니라 T+3인 경우 多) OCR 실제값을 우선한다.
      const ocrSched = ocrScheduleFromBase64Html(content);
      if (ocrSched && (ocrSched['기준일'] || ocrSched['지급일'])) {
        // 공시일은 게시일(등록일)이 정확하므로 OCR로 안 덮는다(OCR 오독 방지).
        if (ocrSched['분배락일']) calcSched['분배락일'] = ocrSched['분배락일'];
        if (ocrSched['기준일']) calcSched['기준일'] = ocrSched['기준일'];
        if (ocrSched['지급일']) calcSched['지급일'] = ocrSched['지급일'];
        calcSched['_ocr'] = true;
      }

      // 표: [종목명, 종목코드, 분배금, 분배율, 기호]
      const trRe = /<tr[^>]*>([\s\S]*?)<\/tr>/g;
      let tr;
      while ((tr = trRe.exec(content))) {
        const cols = [...tr[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(x => x[1].replace(/<[^>]+>/g,'').replace(/&nbsp;/g,' ').replace(/,/g,'').trim());
        const tickerIdx = cols.findIndex(c => /^[0-9A-Z]{6}$/.test(c));
        if (tickerIdx < 0) continue;
        const ticker = cols[tickerIdx];
        const name = (cols[tickerIdx-1] || cols[tickerIdx+1] || '').replace(/\s*ETF\s*$/,'').trim();
        // ACE 표 순서: [명, 코드, 금액, 율, 기호] → 코드 다음 숫자 = [금액, 율]
        const after = cols.slice(tickerIdx+1).filter(c => /^[\d.]+$/.test(c)).map(Number);
        if (after.length < 1) continue;
        const amount = after[0];        // 첫 숫자 = 분배금(원)
        const rate   = after.length >= 2 ? after[1] : null; // 둘째 숫자 = 분배율(%)
        if (amount == null) continue;
        out.push({ name, ticker, amount: Number(amount), rate, cycle: cycleLabel, sched: { ...calcSched } });
      }
      return out;
    };

    let items = [], schedule = {};
    if (midE) { const r = parseAceTable(midE, '월중'); items = items.concat(r); if (r[0]) schedule = r[0].sched; else if (!warn) warn = 'ACE 월중 공지 본문 표 0건: ' + midE.title; }
    if (endE) { const r = parseAceTable(endE, '월말'); items = items.concat(r); if (!Object.keys(schedule).length && r[0]) schedule = r[0].sched; if (!r[0] && !warn) warn = 'ACE 월말 공지 본문 표 0건: ' + endE.title; }
    if (!items.length) return _distErr('ace', 'ACE: 표 파싱 0건' + (warn ? ' (' + warn + ')' : ''));
    _stageLog('ace', warn);
    return { success: true, items, schedule, title: 'ACE 분배금 (자사 공지 파싱)' };
  } catch(e) {
    return _distErr('ace', 'ACE: ' + e.toString());
  }
}

// PLUS 공지 이미지 OCR 텍스트 → 종목 행. 종목코드 위치로 구간을 나눠 (금액, 분배율)을 뽑는다.
// ⚠️ Vision 이 표를 늘 행 단위로 읽지는 않는다. 두 행을 한 덩어리로 묶어
// '코드 코드 이름 이름 금액 분배율 금액 분배율' 순으로 내보내는 경우가 있다
// (2026-08-26 월말 공지 실측: 4행 0210E0 이 통째로 빠지고, 5행 0203D0 에 4행 금액 147원이
//  들어갔다 — 실제 63원). '코드 사이 구간에 값이 하나'라는 가정을 버리고, 구간에서 쌍을 전부
// 뽑아 값을 못 받고 밀려 있던 코드부터 순서대로 채운다.
function plusOcrItems(ocrText, cycle) {
  // 코드와 종목명이 붙어 읽히면('0057HOPLUS 미국…', 2026-11-25 월말 공지) 코드 끝 \b 가 안 맞아 그 종목이 빠졌다 → 띄운다.
  const t = String(ocrText || '').replace(/\s+/g, ' ').replace(/([0-9A-Z])(PLUS\s)/g, '$1 $2');
  // 끝자리 0 을 영문 O 로 읽는 일이 있다(2026-11-10 공지: 0132K0 → '0132KO', 그 종목이 통째로 빠졌다) → O 도 받아 0 으로 되돌린다.
  const codeRe = /\b([0-9]{6}|[0-9]{4}[A-Z][0-9O])\b/g;
  const codes = [];
  let cm;
  while ((cm = codeRe.exec(t))) codes.push({ code: cm[1].replace(/O$/, '0'), idx: cm.index, end: cm.index + cm[0].length });
  const out = [];
  let pending = [];   // 아직 값을 못 받은 코드(덩어리 앞쪽 행)
  for (let i = 0; i < codes.length; i++) {
    const seg = t.slice(codes[i].end, i + 1 < codes.length ? codes[i + 1].idx : codes[i].end + 80);
    pending.push(codes[i]);
    // PLUS 월말 공지 이미지는 분배율 칸에 % 기호가 없다(헤더에만) → % 를 선택적으로.
    // 월중 이미지는 "1.27%"처럼 % 가 붙어 있어 그대로 매칭된다.
    // 금액은 '3,452'처럼 쉼표가 붙는다 — \d+ 만 보면 쉼표 뒤 '452'만 잡혔다(2026-12-10 월중, 채권형 9종목).
    const pairs = [...seg.matchAll(/(\d{1,3}(?:,\d{3})+|\d+)\s+(\d+\.\d+)\s*%?/g)];
    if (!pairs.length) continue;
    const use = pending.slice(-pairs.length);   // 쌍보다 많이 밀려 있으면 가장 오래된 것은 버린다
    // 종목명은 모두 'PLUS'로 시작한다 — 값 앞 구간을 이름 단위로 자른다.
    const names = seg.slice(0, pairs[0].index).split(/(?=PLUS\s)/)
      .map(x => x.replace(/[●•·.]/g, '').replace(/\s*(원배당|월배당|분배금\(원\)|분배율\(%\)).*$/, '').replace(/\s+/g, ' ').trim())
      .filter(x => /^PLUS/.test(x));
    // 표 위 안내문에 'PLUS ○○' 가 끼면 이름이 하나 더 잡힌다(2026-11-10) — 값에 가까운 뒤쪽 것이 종목명이다.
    if (names.length > use.length) names.splice(0, names.length - use.length);
    use.forEach((c, j) => out.push({
      name: names.length === use.length ? names[j] : '',
      ticker: c.code, amount: Number(pairs[j][1].replace(/,/g, '')), rate: parseFloat(pairs[j][2]), cycle
    }));
    pending = [];
  }
  return out;
}

// PLUS 일정: '3. 세부 내용' 표의 요일 붙은 날짜는 늘 분배락전일·분배락일·지급기준일·지급일 네 개다.
// OCR 이 표를 줄이 아니라 칸 단위로 읽으면 라벨 바로 앞 날짜가 엉뚱해진다(2026-10-27: 기준일이 11/3 으로
// 읽힘, 실제 10/30). 라벨 위치 대신 **날짜순**으로 넣는다. 네 개가 안 나오면 예전 방식으로.
function plusOcrSched(ocrText) {
  const t = String(ocrText || '').replace(/\s+/g, ' ');
  const tail = t.slice(Math.max(0, t.lastIndexOf('세부')));
  const seen = {}, ds = [];
  for (const m of tail.matchAll(/(\d{1,2})[.\/](\d{1,2})\s*\(\s*[월화수목금토일]\s*\)/g)) {
    const mo = +m[1], d = +m[2];
    if (mo < 1 || mo > 12 || d < 1 || d > 31 || seen[mo + '.' + d]) continue;
    seen[mo + '.' + d] = 1; ds.push({ mo, d });
  }
  if (ds.length !== 4) return parseScheduleFromOcr(ocrText);
  const wrap = Math.max(...ds.map(x => x.mo)) - Math.min(...ds.map(x => x.mo)) > 6;   // 12월→1월
  ds.sort((a, b) => ((wrap && a.mo < 6 ? a.mo + 12 : a.mo) * 100 + a.d) - ((wrap && b.mo < 6 ? b.mo + 12 : b.mo) * 100 + b.d));
  const f = x => x.mo + '월 ' + x.d + '일';
  return { '분배락일': f(ds[1]), '기준일': f(ds[2]), '지급일': f(ds[3]) };
}

// PLUS 글자 표의 일정 한 줄 [날짜(요일), 이름, …] → sched 에 채운다. 날짜 칸 바로 다음 칸의 이름만 본다
// (달력 칸 '12.30 지급기준일'은 요일이 없어 건너뛴다 — 같은 내용이 아래 '구분|일정|내용' 표에 있다).
function plusTableSched(cols, sched) {
  const m = String(cols[0] || '').match(/^(\d{1,2})[.\/](\d{1,2})\s*\(\s*[월화수목금토일]\s*\)$/);
  if (!m) return;
  const key = { '분배락일': '분배락일', '분배금지급기준일': '기준일', '지급기준일': '기준일', '분배금지급일': '지급일', '지급일': '지급일' }[
    String(cols[1] || '').replace(/\s+/g, '').replace(/\(예정\)$/, '')];
  if (key) sched[key] = Number(m[1]) + '월 ' + Number(m[2]) + '일';
}

// RISE 공지 그림 일정: '11/13(금) 분배금 지급 기준일' 처럼 날짜 바로 뒤에 라벨이 붙는다. 요일이 'a' 로 읽히는 일이 있어(11/13(a))
// PLUS 용 plusOcrSched(요일 글자 필수)는 못 쓴다 — 라벨로 찾고 요일 칸은 아무 글자나 받는다. 못 읽으면 null(2026-11-24).
// 2026-12 부터 그림이 바뀌었다: 월 없이 '28 29 30 5 월요일 화요일 수요일 화요일' + 이름 네 개(분배락 전일·당일·지급기준일·지급예정일)
// → 월은 공지 제목(mon), 해는 게시일(pubYear)로 채우고, **요일 네 개가 달력과 다 맞을 때만** 쓴다.
function riseOcrSched(ocrText, mon, pubMon, pubYear) {
  const t = String(ocrText || '').replace(/\s+/g, ' ');
  const map = { '분배락당일': '분배락일', '분배금지급기준일': '기준일', '분배금지급일': '지급일' }, out = {};
  for (const m of t.matchAll(/(\d{1,2})\/(\d{1,2})\s*\([^)]{1,3}\)\s*(분배락\s*전일|분배락\s*당일|분배금\s*지급\s*기준일|분배금\s*지급일)/g)) {
    const k = map[m[3].replace(/\s+/g, '')], mo = +m[1], d = +m[2];
    if (k && mo >= 1 && mo <= 12 && d >= 1 && d <= 31) out[k] = mo + '월 ' + d + '일';
  }
  if (out['기준일'] && out['지급일'] && out['분배락일']) return out;
  const lab = t.search(/분배락\s*전일\s*분배락\s*당일\s*분배금\s*지급\s*기준일\s*분배금\s*지급\s*(예정)?일/);
  if (lab < 0 || !mon || !pubYear) return null;
  const head = t.slice(0, lab), wd = head.match(/[월화수목금토일]요일/g) || [];
  const nums = (head.replace(/\d{1,2}\s*월(?!요일)/g, ' ').match(/\d+/g) || []).slice(-4).map(Number);   // 달력 숫자 뒤, 이름 앞 마지막 네 개
  if (wd.length !== 4 || nums.length !== 4) return null;
  let y = pubYear + (pubMon - mon > 6 ? 1 : 0), m = mon;   // 12월에 올라온 '1월' 공지
  const ds = [];
  for (let i = 0; i < 4; i++) {
    if (i && nums[i] < nums[i - 1]) { m++; if (m > 12) { m = 1; y++; } }   // 30 → 5 처럼 줄면 다음 달
    const d = new Date(y, m - 1, nums[i]);
    if (d.getDate() !== nums[i] || '일월화수목금토'.charAt(d.getDay()) !== wd[i].charAt(0)) return null;
    ds.push(m + '월 ' + nums[i] + '일');
  }
  return { '분배락일': ds[1], '기준일': ds[2], '지급일': ds[3] };
}

// 한화(plusetf.co.kr)가 구글 서버에서 주소조차 안 열릴 때(2026-11-09~11: 'Address unavailable', 11/10 월중 공지를 놓침)
// 집·학교 PC 가 올려 둔 사본(tools/tiger_relay.py relay_plus → plus_relay/)을 읽는다. 목록·공지 그림 원본 그대로라 파서는 같다.
function _plusMirrorGet(file) {
  const r = UrlFetchApp.fetch('https://raw.githubusercontent.com/jaenamking1-collab/jjk/main/plus_relay/' + file, { muteHttpExceptions: true });
  if (r.getResponseCode() !== 200) throw new Error('PLUS PC 사본 없음: ' + file);
  return r.getContentText('UTF-8');
}

// 거래소 공시(KIND) 중계가 준 회차별 종목 표 — [{cycle, std:'yyyymmdd'(기준일), pub, record, pay, items:[{ticker,name,amount}]}] 최신순.
// 왜(2026-11-11): TIGER·PLUS 는 운용사 사이트가 구글 서버에서 안 열려 PC 사본에 기대는데, PC 가 둘 다 꺼진 날 공지가 나오면 켤 때까지 빠진다.
// 운용사는 같은 내용을 거래소에도 신고하고(당일 15:40~17:00), 그 중계(workers/kind-tiger)는 클라우드에서 돈다 → PC 없이도 그날 저녁엔 들어온다.
// 분배율은 공시에 없다(쓰는 쪽이 NAV 로 계산). 날짜는 'yyyy-mm-dd' 그대로 넘기고 표기는 쓰는 쪽이 제 형식으로 바꾼다.
// 같은 기준일 공시가 둘로 나뉘면(KIWOOM 11/30: 13종목 + 1종목) 한 회차로 합친다. 기준일 최신순.
function _kindRounds(path) {
  const cache = CacheService.getScriptCache(), ck = 'kindRounds_' + path;
  let raw = cache.get(ck);
  if (!raw) {
    // 실패를 남긴다 — 2026-12-24 PLUS 는 빈 값이 왔는데 기록이 없어 이유를 알 수 없었다. 보기: maint _diagKind
    const mark = why => { try { const p = PropertiesService.getScriptProperties(), k = 'kindFail_' + path;
      if (why) p.setProperty(k, Utilities.formatDate(new Date(), 'Asia/Seoul', 'MM-dd HH:mm') + ' ' + why); else p.deleteProperty(k); } catch (e) {} };
    try {
      const r = UrlFetchApp.fetch('https://kind-tiger.distributionjn.workers.dev/' + path, { muteHttpExceptions: true });
      if (r.getResponseCode() !== 200) { mark('HTTP ' + r.getResponseCode() + ' ' + r.getContentText('UTF-8').slice(0, 80)); return []; }
      const by = {}, res = JSON.parse(r.getContentText('UTF-8'));
      (res.items || []).filter(n => n.record && n.pay && (n.rows || []).length).forEach(n => {
        const k = by[n.record] || (by[n.record] = { cycle: Number(n.record.slice(8, 10)) <= 20 ? '월중' : '월말', std: n.record.replace(/-/g, ''),
          pub: String(n.time).slice(0, 10), record: n.record, pay: n.pay, items: [] });
        n.rows.forEach(x => { if (!k.items.some(y => y.ticker === x.ticker)) k.items.push({ ticker: x.ticker, name: x.name, amount: x.amount }); });
      });
      const list = Object.keys(by).sort().reverse().map(d => by[d]);
      if (!list.length) { mark('회차 0건'); return []; }
      raw = JSON.stringify(list);
      cache.put(ck, raw, 1800);
      mark(res.stale ? '마지막 성공분(' + res.savedAt + ') 사용 — ' + String(res.error).slice(0, 80) : '');
    } catch (e) { mark(String(e).slice(0, 100)); return []; }
  }
  try { return JSON.parse(raw); } catch (e) { return []; }
}
// 그 회차(월중/월말)의 최신 공시. 종목 하나짜리 분기 공시(KODEX 12/23 배당귀족커버드콜, ACE 12/9 국고채3년)가
// 묶음 공시보다 새것이라고 29종목을 1종목으로 바꾸면 안 된다 → 종목 수가 절반 이상인 것만.
function _kindPick(path, cycle, curN) {
  const ks = _kindRounds(path).filter(k => k.cycle === cycle);
  const need = Math.max(curN || 0, Math.max.apply(null, ks.map(k => k.items.length).concat(0))) / 2;
  return ks.find(k => k.items.length >= need) || null;
}

// 운용사에서 읽은 결과 r 에 거래소 공시를 보충한다(PLUS 2026-11-11, 나머지로 넓힘 2026-12-24 사용자 결정. TIGER 는 _fetchDistTigerSeibro 가 따로).
// ① 공시가 더 새 회차면 그 회차를 공시로(_fallback:'kind') ② 같은 회차인데 기준일·지급일만 비었으면 날짜만(_kindSched)
// ③ 공지가 더 새것이면 손대지 않는다 — 예전엔 기준일이 비면 옛 공시로 덮었다. PLUS·RISE·SOL 은 공지 다음 날에야 공시가 나온다.
function _kindFill(source, r) {
  r = r || { items: [] };
  try {
    const label = source.toUpperCase(), ko = d => Number(d.slice(5, 7)) + '월 ' + Number(d.slice(8, 10)) + '일';
    // '11월 13일'·'11/13' 에 연도를 붙여 'yyyymmdd' 로 — 공시와 반년 넘게 벌어지면 해가 다른 것.
    const ymd = (s, ref) => {
      const m = String(s || '').match(/(\d{1,2})\D+(\d{1,2})/);
      if (!m) return '';
      let y = Number(ref.slice(0, 4));
      const mo = Number(m[1]), rmo = Number(ref.slice(4, 6));
      if (mo - rmo > 6) y--; else if (rmo - mo > 6) y++;
      return y + ('0' + mo).slice(-2) + ('0' + m[2]).slice(-2);
    };
    const ms = s => Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8));
    let items = r.items || [], used = null, filled = 0;
    const fixer = _rateFixer(source);
    // 통째로 실패했을 땐 저장해 둔 회차를 바탕으로 본다 — 한 번 접속 실패로 분배율까지 있는 자료를 공시로 바꾸지 않게.
    const empty = !items.length;
    if (empty && source !== 'plus') { const sc = readDistCache(source); items = ((sc && sc.payload && sc.payload.items) || []).filter(it => !it.hist); }
    const base = items;   // 공시로 채우기 전 것 — 방금 채운 회차와 견주지 않게
    ['월중', '월말'].forEach(c => {
      const cur = items.filter(it => it.cycle === c && !it.hist), kr = _kindPick(source, c, cur.length);
      if (!kr) return;
      const have = cur.map(it => ymd((it.sched || {})['기준일'], kr.std)).sort().pop() || '';
      if (have > kr.std) return;
      // 이 회차가 결과에 없어도 다른 회차가 더 새것이면 지난 회차다 — 이력(attachDistHistory)이 붙인다. 채우면 '대체 자료'로 잘못 알린다(HANARO 는 최신 회차만 준다).
      if (!cur.length && base.some(it => !it.hist && ymd((it.sched || {})['기준일'], kr.std) >= kr.std)) return;
      const d = new Date(Number(kr.std.slice(0, 4)), Number(kr.std.slice(4, 6)) - 1, Number(kr.std.slice(6, 8)));
      do { d.setDate(d.getDate() - 1); } while (_isOffDay(d));
      const sched = { '공시일': ko(kr.pub), '분배락일': (d.getMonth() + 1) + '월 ' + d.getDate() + '일', '기준일': ko(kr.record), '지급일': ko(kr.pay) };
      if (cur.length && (!have || have === kr.std)) {
        if (!have) {   // 기준일을 하나도 못 읽음 → 공지 0~5일 뒤에 나온 공시만 같은 회차로 본다(연휴 포함)
          const krPub = kr.pub.replace(/-/g, ''), pub = cur.map(it => ymd((it.sched || {})['공시일'], krPub)).sort().pop() || '';
          const gap = pub ? (ms(krPub) - ms(pub)) / 864e5 : -1;
          if (gap < 0 || gap > 5) return;
        }
        cur.forEach(it => {
          const s = it.sched || {};
          if ((s['기준일'] && s['지급일']) || !kr.items.some(x => x.ticker === it.ticker)) return;
          it.sched = Object.assign({}, s, { '분배락일': s['분배락일'] || sched['분배락일'], '기준일': sched['기준일'], '지급일': sched['지급일'] });
          filled++;
        });
        return;
      }
      items = items.filter(it => it.cycle !== c || it.hist).concat(kr.items.map(x => ({ name: x.name, ticker: x.ticker, amount: x.amount,
        rate: fixer.rate(x, kr.record, kr.pay), cycle: c, sched: Object.assign({}, sched) })));
      if (!used || kr.std > used.std) used = { std: kr.std, sched: sched };
    });
    fixer.save();
    if (!used) {
      if (!filled || empty) return r;
      _stageLog(source, label + ' 공지에서 날짜를 못 읽음 → 거래소 공시로 ' + filled + '종목 날짜 채움');
      r._kindSched = filled;
      return r;
    }
    _stageLog(source, label + ' 자사 파서에 새 회차 없음(' + String(r.error || '사이트·사본 옛 회차').slice(0, 80) + ') → 거래소 공시 대체');
    return { success: true, items: items, schedule: used.sched, title: label + ' 분배금 (거래소 공시 — 운용사 공지에서 새 회차를 못 읽음)',
             _fallback: 'kind', _siteError: r.error || '', _usedOcr: !!r._usedOcr };
  } catch (e) { console.log(source + ' 거래소 공시 보충 실패: ' + e); return r; }
}
// 같은 달 본 회차와 기준일이 다른 작은 회차를 거래소 공시로 덧붙인다(2026-12-25 사용자 결정: ACE·KIWOOM 국고채3년, 기준 12/9.
// 12/26 사용자 결정으로 RISE 월초 5종목(기준 12/9)·KODEX 미국S&P500배당귀족커버드콜(기준 12/23) 추가).
// ACE 는 비정기 공지를 일부러 안 읽고, KIWOOM '분배금 정보'는 몇 달 늦다. 운용사 자료에 그 회차가 들어오면 그것을 쓴다.
// ⚠️ 본 회차가 이미 있을 때만, 맨 뒤에 붙인다 — 먼저 붙이면 화면이 이 날짜를 그 달 '월중'으로 읽고 본 회차 '예정'을 지운다.
// _side 표시: 화면은 주기 칸에 기준일을 붙이고, 공지 수정 지문·입력칸 칠하기는 건너뛴다.
const KIND_SIDE_SOURCES = ['ace', 'kiwoom', 'rise', 'kodex'];
function _kindSide(source, r) {
  try {
    if (KIND_SIDE_SOURCES.indexOf(source) < 0 || !r || !(r.items || []).length) return r;
    const ko = d => Number(d.slice(5, 7)) + '월 ' + Number(d.slice(8, 10)) + '일';
    const mdOf = it => _mdOfSched((it.sched || {})['기준일']);
    const fixer = _rateFixer(source), add = [];
    _kindRounds(source).forEach(k => {
      const km = Number(k.record.slice(5, 7)), kd = Number(k.record.slice(8, 10));
      const main = r.items.filter(it => { const b = mdOf(it); return it.cycle === k.cycle && b && b.m === km; });
      if (!main.length || k.items.length >= main.length || main.some(it => mdOf(it).d === kd)) return;
      const d = new Date(Number(k.record.slice(0, 4)), km - 1, kd);
      do { d.setDate(d.getDate() - 1); } while (_isOffDay(d));
      k.items.filter(x => !main.some(it => it.ticker === x.ticker)).forEach(x => {
        const it = { name: x.name, ticker: x.ticker, amount: x.amount, rate: fixer.rate(x, k.record, k.pay), cycle: k.cycle, _side: true,
          sched: { '공시일': ko(k.pub), '분배락일': (d.getMonth() + 1) + '월 ' + d.getDate() + '일', '기준일': ko(k.record), '지급일': ko(k.pay) } };
        if (main.every(m => m.hist)) it.hist = true;
        add.push(it);
      });
    });
    fixer.save();
    if (add.length) r.items = r.items.concat(add);
  } catch (e) { console.log(source + ' 따로 나온 회차 보충 실패: ' + e); }
  return r;
}
// 공시에 없는 분배율은 순자산가치(NAV)로 계산한다. 지급일이 지난 회차는 마지막으로 계산한 값에 고정한다
// (2026-12-29 사용자 결정 — RISE 월초 회차가 지급 뒤에도 매일 0.01~0.02 씩 움직였다). 스크립트 속성 rateFix_<운용사>.
// 키에 금액을 넣어, 공시가 고쳐지면 새로 계산한다. record·pay 는 'yyyy-MM-dd'.
function _rateFixer(source) {
  const key = 'rateFix_' + source, day = t => new Date(t + 9 * 3600e3).toISOString().slice(0, 10), today = day(Date.now());
  let saved = {}, before = '{}', navs = null;
  try { before = PropertiesService.getScriptProperties().getProperty(key) || '{}'; saved = JSON.parse(before); } catch (e) {}
  return {
    rate: (x, record, pay) => {
      const k = record + '|' + x.ticker + '|' + x.amount, old = saved[k];
      if (old != null && today > pay) return old;
      if (!navs) { try { navs = getNavMap().navs || {}; } catch (e) { navs = {}; } }
      if (!navs[x.ticker]) return old != null ? old : null;
      return (saved[k] = Math.round(x.amount / navs[x.ticker] * 10000) / 100);
    },
    save: () => {
      const from = day(Date.now() - 100 * 864e5);   // 공시는 최근 회차만 온다 — 오래된 것은 비운다
      Object.keys(saved).forEach(k => { if (k.slice(0, 10) < from) delete saved[k]; });
      const now = JSON.stringify(saved);
      if (now === before) return;
      try { PropertiesService.getScriptProperties().setProperty(key, now); before = now; } catch (e) { console.log(source + ' 분배율 고정 저장 실패: ' + e); }
    }
  };
}
// 8곳의 공시 회차 ↔ 저장된 분배 자료를 나란히 찍는다(runMaint, 공개 정보만). 금액은 같은 기준일·종목끼리 센다.
function _diagKind(arg) {
  const out = {};
  (arg ? [String(arg)] : DIST_SOURCE_IDS).forEach(s => {
    CacheService.getScriptCache().remove('kindRounds_' + s);
    const ks = _kindRounds(s), sc = readDistCache(s), items = ((sc && sc.payload && sc.payload.items) || []);
    const md = v => { const m = String(v || '').match(/(\d{1,2})\D+(\d{1,2})/); return m ? Number(m[1]) + '/' + Number(m[2]) : ''; };
    console.log(' | ' + s + ' 저장 ' + items.length + '건' + ((sc && sc.payload && sc.payload._fallback) ? ' 대체:' + sc.payload._fallback : '')
      + (PropertiesService.getScriptProperties().getProperty('kindFail_' + s) ? ' ⛔ ' + PropertiesService.getScriptProperties().getProperty('kindFail_' + s) : ''));
    ks.forEach(k => {
      let same = 0, diff = [];
      k.items.forEach(x => { const it = items.find(y => y.ticker === x.ticker && md((y.sched || {})['기준일']) === md(k.record.slice(5)));
        if (it) { if (Number(it.amount) === Number(x.amount) && md(it.sched['지급일']) === md(k.pay.slice(5))) same++; else diff.push(x.ticker); } });
      console.log(' |   ' + k.cycle + ' 공시 ' + k.pub + ' 기준 ' + k.record + ' 지급 ' + k.pay + ' ' + k.items.length + '종목 · 저장분과 같음 ' + same + ' · 다름 ' + diff.length + (diff.length ? ' ' + diff.slice(0, 5).join(',') : '')
        + (k.items.length <= 2 ? ' [' + k.items.map(x => x.ticker + ' ' + x.name + ' ' + x.amount + '원').join(', ') + ']' : ''));
    });
    out[s] = ks.length;
  });
  return out;
}
// 8곳 저장 자료의 날짜 오독 점검 결과만 찍는다(runMaint, 알림은 안 보냄).
function _diagDateOdd(arg) {
  const out = {};
  (arg ? [String(arg)] : DIST_SOURCE_IDS).forEach(s => {
    const sc = readDistCache(s), items = ((sc && sc.payload && sc.payload.items) || []), ks = _kindRounds(s);
    const odd = _dateOdd(s, items, ks, new Date()), seen = {};
    items.filter(it => !it.hist && !it._side).forEach(it => {
      const c = it.sched || {}, k = [it.cycle, c['기준일'] || '빈칸', c['지급일'] || '빈칸'].join(' ');
      seen[k] = (seen[k] || 0) + 1;
    });
    console.log(' | ' + s + ' 날짜 의심 ' + odd.length + '건 · 저장 ' + items.length + '종목 · 공시 ' + ks.map(k => k.record).join(',')
      + ' · 읽은 날짜 ' + Object.keys(seen).map(k => k + '×' + seen[k]).join(' / '));
    odd.forEach(o => console.log(' |   ⛔ ' + o.text));
    out[s] = odd.length;
  });
  return out;
}

// PLUS = 한화 사이트(막히면 PC 사본) 먼저, 그보다 새 회차가 거래소 공시에 있으면 그 회차는 공시로.
function fetchDist_plus() { return _kindFill('plus', _fetchDistPlusSite()); }

function _fetchDistPlusSite() {
  // PLUS 사이트는 정상인데도(curl 0.2초) Apps Script에서 간헐적으로 Timeout이 난다.
  // 목록·상세 어느 쪽이 죽어도 6월짜리 뉴스 폴백으로 밀리므로 둘 다 재시도한다.
  let viaPc = false;   // 한 번 사본으로 넘어가면 나머지도 사본으로(상세마다 3번씩 다시 기다리지 않게)
  const fetchPlus = (url) => {
    let lastErr;
    for (let a = 0; a < 3 && !viaPc; a++) {
      try {
        return UrlFetchApp.fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' }, muteHttpExceptions: true }).getContentText('UTF-8');
      } catch (e) { lastErr = e; Utilities.sleep(1000 * (a + 1)); }
    }
    try {
      const n = (url.match(/detail\?n=(\d+)/) || [])[1];
      const t = _plusMirrorGet(n ? 'detail_' + n + '.html' : 'list.html');
      viaPc = true;
      return t;
    } catch (e) { throw lastErr || e; }
  };
  try {
    const listHtml = fetchPlus('https://www.plusetf.co.kr/customer/notice/list');
    // 분배금 공지 목록: 제목에 (월말)/(월중) 명시
    const rowRe = /href="\/customer\/notice\/detail\?n=(\d+)"[\s\S]{0,300}?<\/a>/g;
    const cands = [];
    let rm;
    while ((rm = rowRe.exec(listHtml))) {
      const block = rm[0];
      const titleM = block.match(/PLUS ETF[^<]*분배금[^<]*/);
      if (!titleM) continue;
      const title = titleM[0].trim();
      const dateM = block.match(/(\d{4})\.(\d{2})\.(\d{2})/);
      let cycle = null;
      // ⚠️ **괄호를 문자 그대로 찾으면 안 된다.** 2026-09-23 올라온 'PLUS ETF 9월 분배금 공지'
      // 부터 제목의 괄호가 `&amp;#40;월말&amp;#41;` 로 **이중 이스케이프**돼 있다(8월까진 `(월말)`).
      // `\(월말\)` 이 안 맞아 cycle 이 null → dated 에서 탈락 → **월말 회차가 통째로 사라지고**
      // 화면은 9/15 월중 회차에 멈춰 있었다(2026-09-26 사용자 신고로 발견).
      // 괄호는 회차 판정에 필요 없다. '월말'/'월중' 글자만 본다.
      if (/월말/.test(title)) cycle = '월말';
      else if (/월중/.test(title)) cycle = '월중';
      const monM = title.match(/(\d{1,2})월/);
      cands.push({ n: rm[1], title, cycle, mon: monM ? parseInt(monM[1]) : 0,
        pubMon: dateM ? parseInt(dateM[2]) : 0, pubDay: dateM ? parseInt(dateM[3]) : 0 });
    }
    const dated = cands.filter(c => c.cycle && c.mon);
    if (!dated.length) return _distErr('plus', 'PLUS: 월중/월말 공지 미발견 (목록 분배금 글 ' + cands.length + '건' + (cands[0] ? ', 최신: ' + cands[0].title : '') + ')');
    // 가장 새 분배 글이 월중/월말 거르기에서 빠졌으면(제목 표기 변경) 남긴다.
    const whys = {};
    let warn = cands[0] !== dated[0] ? 'PLUS 최신 분배 글이 제목 거르기에서 빠짐: ' + cands[0].title : '';
    // 회차별 최신 글 1건씩 (목록 최신순) — 새 월중이 떠도 지난 월말 일정 유지
    const midE = dated.find(c => c.cycle === '월중');
    const endE = dated.find(c => c.cycle === '월말');

    const parsePlusNotice = (entry) => {
      const html = fetchPlus('https://www.plusetf.co.kr/customer/notice/detail?n=' + entry.n);
      const chgUrl = 'https://www.plusetf.co.kr/customer/notice/detail?n=' + entry.n;
      const chgDate = entry.pubMon ? new Date().getFullYear() + '.' + ('0' + entry.pubMon).slice(-2) + '.' + ('0' + entry.pubDay).slice(-2) : '';
      _noteChange('plus', html.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' '), chgUrl, chgDate);
      const out = [];
      let sched = {};
      if (entry.pubMon) sched['공시일'] = entry.pubMon + '월 ' + entry.pubDay + '일';
      let usedOcr = false;

      // 방어 1: 텍스트 <table>에 종목코드 행이 있으면 우선 파싱
      const tables = [...html.matchAll(/<table[\s\S]*?<\/table>/g)];
      for (const tb of tables) {
        const trs = [...tb[0].matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)];
        for (const tr of trs) {
          const cols = [...tr[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(x => x[1].replace(/<[^>]+>/g,'').replace(/&nbsp;/g,' ').replace(/,/g,'').trim());
          const ti = cols.findIndex(c => /^([0-9]{6}|[0-9]{4}[A-Z][0-9])$/.test(c));
          // 일정 행: '12.30(수) | 분배금 지급기준일 | …' (2026-12-24 월말 공지부터 그림 대신 글자 표 — 종목 22개는 읽고 일정은 비었다)
          if (ti < 0) { plusTableSched(cols, sched); continue; }
          const after = cols.slice(ti+1).filter(c => /^[\d.]+%?$/.test(c)).map(c => parseFloat(c.replace('%','')));
          if (!after.length) continue;
          const amount = after[0];
          const rate = after.length >= 2 ? after[after.length-1] : null;
          // 순번 칸이 앞에 있으면(1 | 161510 | PLUS …) 이름은 코드 뒤 칸이다. 원배당 표시 ●·&amp; 는 뗀다.
          const nm = [cols[ti+1], cols[ti-1]].find(c => /PLUS/.test(c || '')) || cols[ti-1] || cols[ti+1] || '';
          out.push({ name: nm.replace(/&amp;/g, '&').replace(/[●•]/g, '').replace(/\s+/g, ' ').replace(/\s*ETF\s*$/,'').trim(), ticker: cols[ti], amount: Number(amount), rate, cycle: entry.cycle });
        }
      }

      // 방어 2: 텍스트 표에서 못 얻으면 본문 이미지 OCR
      let dbg = 'n=' + entry.n + ' htmlLen=' + html.length + ' tbl=' + tables.length + ' out1=' + out.length;
      if (!out.length) {
        // ⚠️ 그림이 여러 장일 수 있다. 2026-10-27 월말 공지는 1장=분배금 표, 2장=지급 일정으로 나뉘어
        // 첫 장만 읽던 탓에 일정이 통째로 빠졌다(달력에 PLUS 대신 PLUS?). 전부 읽어 이어 붙인다.
        // 2026-12-10 공지부터 그림 주소가 '/webapp/upload/…'(상대 주소) — https:// 만 찾으면 0장이 된다.
        const imgs = [...html.matchAll(/<img[^>]+src=["']((?:https?:\/\/[^"']*)?\/[^"']*upload\/[^"']+\.(?:png|jpg|jpeg|PNG|JPG))["']/gi)]
          .map(m => m[1].charAt(0) === '/' ? 'https://www.plusetf.co.kr' + m[1] : m[1]);
        dbg += ' img=' + (imgs.length ? imgs.length + '장 ' + imgs[0].slice(-40) : 'NONE');
        if (imgs.length) {
          const ocrText = imgs.map(u => { const s = ocrImageText(u); dbg += ' ocr[' + _ocrDbg + ']'; return s || ''; }).join(' ').trim();
          if (ocrText) {
            usedOcr = true;
            _noteChange('plus', ocrText, chgUrl, chgDate);   // 그림 속 '[안내] … 지급기준일 변경' 띠(2026-11 공지)
            plusOcrItems(ocrText, entry.cycle).forEach(it => out.push(it));
            // 일정도 같은 OCR 텍스트에서 시도
            const ocrSched = plusOcrSched(ocrText);
            if (ocrSched['기준일'] || ocrSched['지급일']) {
              // 공시일은 게시일(등록일)이 정확하므로 OCR로 안 덮는다(OCR 오독 방지).
              if (ocrSched['분배락일']) sched['분배락일'] = ocrSched['분배락일'];
              if (ocrSched['기준일']) sched['기준일'] = ocrSched['기준일'];
              if (ocrSched['지급일']) sched['지급일'] = ocrSched['지급일'];
            }
          }
        }
      }

      // 텍스트 본문에서 일정 보강 (이미지 OCR 실패 대비)
      if (!sched['기준일']) {
        const text = html.replace(/<[^>]+>/g,' ').replace(/&nbsp;/g,' ').replace(/\s+/g,' ');
        const baseM = text.match(/지급기준일\s*[:：]?\s*\d{0,4}년?\s*(\d{1,2})월\s*(\d{1,2})일/);
        const payM = text.match(/지급(?:예정)?일\s*[:：]?\s*\d{0,4}년?\s*(\d{1,2})월\s*(\d{1,2})일/);
        if (baseM) sched['기준일'] = parseInt(baseM[1]) + '월 ' + parseInt(baseM[2]) + '일';
        if (payM) sched['지급일'] = parseInt(payM[1]) + '월 ' + parseInt(payM[2]) + '일';
      }

      if (usedOcr) sched['_ocr'] = true;
      dbg += ' outFinal=' + out.length;
      out.forEach(it => { it.sched = { ...sched }; });
      // 0건이면 어디서 막혔나: 본문에 표·그림이 없음 / 그림은 있는데 OCR 글자 0 / 글자는 읽었는데 종목 0
      const why = out.length ? '' : (!/ img=\d/.test(dbg) ? '본문 표·그림 0' : (!usedOcr ? 'OCR 글자 0' : 'OCR 종목 0'));
      return { items: out, schedule: sched, usedOcr, dbg, why };
    };

    let items = [], schedule = {}, anyOcr = false, dbgs = [];
    // 회차별로 격리: 한쪽이 타임아웃/파싱 실패해도 나머지 회차는 살린다.
    if (midE) { try { const r = parsePlusNotice(midE); items = items.concat(r.items); if (Object.keys(r.schedule).length) schedule = r.schedule; if (r.usedOcr) anyOcr = true; dbgs.push('월중 ' + r.dbg); whys['월중'] = r.why; } catch(e) { dbgs.push('월중 EXC ' + e); whys['월중'] = '공지 읽기 실패 ' + e; } }
    if (endE) { try { const r = parsePlusNotice(endE); items = items.concat(r.items); if (!Object.keys(schedule).length && Object.keys(r.schedule).length) schedule = r.schedule; if (r.usedOcr) anyOcr = true; dbgs.push('월말 ' + r.dbg); whys['월말'] = r.why; } catch(e) { dbgs.push('월말 EXC ' + e); whys['월말'] = '공지 읽기 실패 ' + e; } }
    // ⛔ 한 회차만 0건이어도 밝힌다. 예전엔 **전부** 0건일 때만 에러였어서, 9/23 월말 글이 0건으로
    // 파싱돼도 월중이 살아 있으니 아무 경고 없이 월말만 사라졌다(2026-09-28 달력 PLUS? 의 원인).
    const cycN = c => items.filter(it => it.cycle === c).length;
    const miss = [[midE, '월중'], [endE, '월말']].filter(([e, c]) => e && !cycN(c)).map(([e, c]) => c + ' ' + (whys[c] || '0건') + ' (n=' + e.n + ')');
    if (miss.length) { console.log('PLUS 회차 누락 — ' + dbgs.join(' || ')); if (!warn) warn = 'PLUS 회차 누락: ' + miss.join(' / '); }
    if (!items.length) { _stageLog('plus', 'PLUS: 종목 파싱 0건: ' + miss.join(' / ')); return { items: [], error: 'PLUS: 종목 파싱 0건 || ' + dbgs.join(' || ') }; }
    _stageLog('plus', warn);
    return { success: true, items, schedule, title: 'PLUS 분배금 (자사 공지 파싱)' + (anyOcr ? ' [OCR]' : ''), _usedOcr: anyOcr };
  } catch(e) {
    return _distErr('plus', 'PLUS: ' + e.toString());
  }
}

// RISE = KB 사이트 먼저, 실패하면 예탁결제원 SEIBRO.
// 2026-10-05 금융권 해킹 뒤 kbam.co.kr 이 해외 접속(구글 서버 포함)을 막았다. 일시적일 수 있어 KB 를 계속 먼저 시도한다.
function fetchDist_rise() {
  // KB 접속 실패는 응답 없이 ~100초를 잡아먹는다 → 한 번 실패하면 6시간은 KB 를 건너뛴다(그 뒤 다시 시도).
  // 대체 순서: KB 사이트 → RISE 네이버 블로그(riseetf, 공지 당일 올라온다) → SEIBRO(공시 다음 날 이후에야 뜬다).
  // KB 가 막혀 있으면 _riseGet 이 집 탭 사본(rise_relay/)을 대신 읽는다(2026-11-24). 사본도 없거나 묵었으면 블로그로.
  const site = _fetchDistRiseSite();
  // 탭 사본에서 일정(기준일)을 못 읽은 종목이 있으면 블로그로 — 날짜 빈 칸·오독을 공개 페이지에 내보내지 않는다.
  if (site.items && site.items.length && site.items.every(it => (it.sched || {})['기준일'])) { _stageLog('rise', ''); return site; }
  const siteErr = site.error || (site.items && site.items.length ? '기준일 빈 종목 있음' : '0건');
  let blogWhy = '';
  try {
    const blog = _riseBlogItems();
    blogWhy = blog.why || '';
    if (blog.items.length) {
      _stageFb('rise', siteErr, blog, '블로그');
      _riseFillNotice(blog.items);
      const latest = blog.items.reduce((a, b) => (b._std > a._std ? b : a));
      blog.items.forEach(it => delete it._std);
      return { success: true, items: blog.items, schedule: latest.sched, title: 'RISE 분배금 (네이버 블로그 — KB 사이트 접속 실패)',
               _fallback: 'blog', _siteError: site.error || '' };
    }
  } catch (e) { console.log('RISE 블로그 실패: ' + e); blogWhy = '블로그 오류 ' + e; }
  try {
    const items = _seibroDistItems('케이비');
    _stageFb('rise', String(siteErr).slice(0, 40) + ' · ' + (blogWhy || '블로그 0건').slice(0, 35), { items }, '예탁결제원');
    if (!items.length) return site;
    const latest = items.reduce((a, b) => (b._std > a._std ? b : a));
    items.forEach(it => delete it._std);
    _riseFillNotice(items);
    return { success: true, items, schedule: latest.sched, title: 'RISE 분배금 (예탁결제원 SEIBRO — KB 사이트 접속 실패)',
             _fallback: 'seibro', _siteError: site.error || '' };
  } catch (e) {
    return _distErr('rise', (site.error || 'RISE') + ' / ' + (blogWhy || '블로그 0건') + ' / SEIBRO: ' + e);
  }
}

// 대체 경로 결과에 공시일을 채운다. SEIBRO·블로그엔 공시일이 없다 → 달력·일정표에서 RISE 공시가 통째로 빠졌다(2026-10-12).
// ① 마지막으로 읽은 KB 공지 목록('9월 말/중순 분배금 지급 안내' 등록일) ② 없으면 블로그 글 날짜(기준일 이전일 때만 —
// 9월 말 블로그 글은 지급 뒤인 10/2 에 올라왔다).
function _riseFillNotice(items) {
  const ln = (_readLastNotices('rise') || {}).items || [];
  // ③ 분배캐시의 지난 저장분 — KB 를 읽던 때 저장한 같은 회차(같은 기준일)의 공시일. 공지 목록이 블로그 것으로
  //    덮여도(lastN 은 마지막 성공분 하나뿐) 9/23 같은 KB 공시일을 잃지 않게(2026-10-12 9월 말 공시일이 다시 빠졌다).
  let past = null;
  const pastOf = (cyc, std) => {
    if (!past) {
      past = {};
      try {
        _distCacheSheet().getDataRange().getValues().forEach(r => {
          if (r[0] !== 'rise') return;
          let pl; try { pl = JSON.parse(r[1]); } catch (e) { return; }
          (pl.items || []).forEach(x => { const s = x.sched || {}; if (s['공시일'] && s['기준일']) past[x.cycle + '|' + s['기준일']] = s['공시일']; });
        });
      } catch (e) {}
    }
    return past[cyc + '|' + std];
  };
  items.forEach(it => {
    const ttl = it._ttl || '';
    delete it._ttl;
    const [, m, d0] = (it.sched['기준일'] || '').match(/(\d{1,2})월\s*(\d{1,2})일/) || [];
    if (!m || it.sched['공시일']) { delete it._post; return; }
    // 회차는 둘(월중·월말)뿐이지만 공지는 '초'가 따로 있다(9·12월, 둘 다 기준일 9일 — 중순은 13~15일). '월중'이면 다 '중' 공지로 찾다가
    // 12/9 '중순' 공지 날짜가 월초 5종목에 붙어 새 공지 알림이 잘못 나갔다(2026-12-10). 블로그 글 제목으로, 없으면(SEIBRO) 기준일 10일 이하로 가른다.
    const part = it.cycle === '월말' ? '말' : (ttl ? /월\s*초/.test(ttl) : Number(d0) <= 10) ? '초' : '중';
    const re = new RegExp('(^|\\D)' + m + '월\\s*' + part);
    // KB 공지만 쓴다 — 블로그 글 날짜는 공시일이 아닐 수 있다(9월 말 글은 지급 뒤 10/2 에 올라왔다).
    const n = ln.find(x => re.test(x.title || '') && /분배/.test(x.title || '') && !/blog\.naver/.test(x.url || ''));
    const d = n && String(n.date || '').match(/\d{4}\.(\d{2})\.(\d{2})/);
    if (d) it.sched['공시일'] = Number(d[1]) + '월 ' + Number(d[2]) + '일';
    else if (pastOf(it.cycle, it.sched['기준일'])) it.sched['공시일'] = pastOf(it.cycle, it.sched['기준일']);
    else if (it._post && it._post <= it._std) it.sched['공시일'] = Number(it._post.slice(4, 6)) + '월 ' + Number(it._post.slice(6, 8)) + '일';
    delete it._post;
  });
}

// RISE 네이버 블로그(riseetf)의 분배금 글 → 운용사 파서와 같은 모양. KB 사이트가 해외 접속을 막아도(2026-10-05~) 열린다.
// 본문은 글자 표: '*지급기준일 : 2026년 10월 15일(목) *지급예정일 : 2026년 10월 19일(월) … 종목 종목코드 좌당 예상분배금(원) 분배율(%)
//  RISE 코리아밸류업위클리고정커버드콜 0094M0 465 2.81 …' (2026-10-12 글로 확인). 월말 글엔 '좌당 과세분배금' 칸이 하나 더 있다
// ('… 490590 188 188 1.29') — 금액 다음 정수 하나는 건너뛴다. 최신 4건에서 월중·월말 각 1건.
function _riseBlogItems() {
  const res = UrlFetchApp.fetch('https://rss.blog.naver.com/riseetf.xml', { muteHttpExceptions: true, headers: { 'User-Agent': 'Mozilla/5.0' } });
  if (res.getResponseCode() !== 200) return { items: [], why: '블로그 RSS 응답 ' + res.getResponseCode() };
  const posts = [];
  String(res.getContentText('UTF-8')).split('<item>').slice(1).forEach(c => {
    const t = (c.match(/<title>\s*(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?\s*<\/title>/) || [])[1] || '';
    const d = (c.match(/<pubDate>\s*([\s\S]*?)\s*<\/pubDate>/) || [])[1];
    const l = (c.match(/riseetf\/(\d{6,})/) || [])[1];
    if (l && d && /분배금/.test(t)) posts.push({ title: t, logNo: l, post: Utilities.formatDate(new Date(d), 'Asia/Seoul', 'yyyyMMdd') });
  });
  const out = [], seen = {};
  let why = posts.length ? '' : '블로그 분배금 글 0건';
  for (let i = 0; i < posts.length && i < 4; i++) {
    if (seen['월중'] && seen['월말']) break;
    const p = _riseParsePost(posts[i].logNo, posts[i].post.replace(/(\d{4})(\d{2})(\d{2})/, '$1.$2.$3'));
    if (!p || !p.items.length || !p.std) { console.log('RISE 블로그 글 파싱 0건 — 표기 변경 의심: ' + posts[i].title); if (!why) why = '블로그 글 파싱 0건: ' + posts[i].title; continue; }
    const cyc = Number(p.std.slice(6, 8)) <= 20 ? '월중' : '월말';
    if (seen[cyc]) continue;
    seen[cyc] = 1;
    p.items.forEach(it => out.push(Object.assign(it, { cycle: cyc, sched: Object.assign({}, p.sched), _std: p.std, _post: posts[i].post, _ttl: posts[i].title })));
  }
  return { items: out, why };
}

// RISE 블로그 글 목록 → _riseNotices 와 같은 모양({title, date:'yyyy.MM.dd', url}).
function _riseBlogNotices() {
  try {
    const res = UrlFetchApp.fetch('https://rss.blog.naver.com/riseetf.xml', { muteHttpExceptions: true, headers: { 'User-Agent': 'Mozilla/5.0' } });
    if (res.getResponseCode() !== 200) return [];
    const out = [];
    String(res.getContentText('UTF-8')).split('<item>').slice(1).forEach(c => {
      const t = (c.match(/<title>\s*(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?\s*<\/title>/) || [])[1] || '';
      const d = (c.match(/<pubDate>\s*([\s\S]*?)\s*<\/pubDate>/) || [])[1];
      const l = (c.match(/riseetf\/(\d{6,})/) || [])[1];
      if (l && d) out.push({ title: t, date: Utilities.formatDate(new Date(d), 'Asia/Seoul', 'yyyy.MM.dd'), url: 'https://blog.naver.com/riseetf/' + l });
    });
    return out;
  } catch (e) { return []; }
}

function _riseParsePost(logNo, date) {
  const res = UrlFetchApp.fetch('https://blog.naver.com/PostView.naver?blogId=riseetf&logNo=' + logNo + '&redirect=Dlog&widgetTypeCall=true',
    { muteHttpExceptions: true, headers: { 'User-Agent': 'Mozilla/5.0' } });
  if (res.getResponseCode() !== 200) return null;
  const html = res.getContentText('UTF-8');
  const bi = html.indexOf('se-main-container');
  if (bi < 0) return null;
  const txt = html.slice(bi, bi + 300000).replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[\s\u200b]+/g, ' ');
  _noteChange('rise', txt.slice(0, 20000), 'https://blog.naver.com/riseetf/' + logNo, date);
  const ymd = re => { const m = txt.match(re); return m ? m[1] + ('0' + m[2]).slice(-2) + ('0' + m[3]).slice(-2) : ''; };
  const std = ymd(/지급\s*기준일\s*:?\s*(\d{4})\s*년\s*(\d{1,2})\s*월\s*(\d{1,2})\s*일/);
  const pay = ymd(/지급\s*예정일\s*:?\s*(\d{4})\s*년\s*(\d{1,2})\s*월\s*(\d{1,2})\s*일/);
  const md = d => Number(d.slice(4, 6)) + '월 ' + Number(d.slice(6, 8)) + '일';
  const sched = {};
  if (std) sched['기준일'] = md(std);
  if (pay) sched['지급일'] = md(pay);
  const seg = (txt.split(/분배율\s*\(%\)/)[1] || '').split(/\*\s*분배율|태그 취소|공감/)[0];
  const items = [], re = /(RISE\s.+?)\s([0-9][0-9A-Z]{5})\s([\d,]+)(?:\s[\d,]+)?(?:\s(\d{1,3}\.\d{1,2})%?)?(?=\sRISE\s|\s*\*|\s*$)/g;   // 2026-11-25 글부터 분배율에 '%' 가 붙어 0건 → 달력에서 빠졌다
  let m;
  while ((m = re.exec(seg)) !== null)
    items.push({ name: m[1].trim(), ticker: m[2], amount: Number(m[3].replace(/,/g, '')), rate: m[4] ? Number(m[4]) : null });
  // 느슨한 2차 읽기(2026-11-25): 위 엄격한 모양이 어긋나 0건이면(11월 말 글은 분배율에 '%' 가 붙어 0건이었다)
  // 'RISE 이름 종목코드 금액' 덩어리만 보고, 분배율은 그 덩어리 안 첫 소수로 읽는다. 표 머리글 문구가 바뀌어도 '종목코드' 뒤부터 본다.
  if (!items.length) {
    const after = txt.split(/종목\s*코드/)[1] || seg;
    after.split(/\*|태그 취소|공감/)[0].split(/(?=RISE\s)/).forEach(ch => {
      const mm = ch.match(/^(RISE\s.+?)\s([0-9][0-9A-Z]{5})\s([\d,]+)\b(.*)$/);
      if (!mm) return;
      const r = (mm[4].match(/(\d{1,3}\.\d{1,2})/) || [])[1];
      items.push({ name: mm[1].trim(), ticker: mm[2], amount: Number(mm[3].replace(/,/g, '')), rate: r ? Number(r) : null });
    });
    if (items.length) console.log('RISE 블로그 글 느슨한 읽기로 ' + items.length + '건 — 표기 바뀜, 엄격 파서 점검');
  }
  return { std, sched, items };
}

// SEIBRO(예탁결제원) '분배금지급현황'에서 한 운용사의 최근 회차(월중·월말 각 최신) 분배금을 운용사 파서와 같은 모양으로.
// co = SEIBRO 의 운용사 이름 일부('케이비' — KB 를 한글로 적는다). 분배율은 SEIBRO 에 기준가가 없어 null.
// 회차 판정은 앱과 같다: 기준일의 '일'이 20 이하면 월중, 아니면 월말.
function _seibroDistItems(co) {
  const rows = _seibroRows(40, 40).filter(r => r.co.indexOf(co) >= 0 && r.amt > 0);
  const cyc = r => (Number(r.std.slice(6, 8)) <= 20 ? '월중' : '월말');
  const md = d => Number(d.slice(4, 6)) + '월 ' + Number(d.slice(6, 8)) + '일';
  const out = [];
  ['월중', '월말'].forEach(c => {
    const mine = rows.filter(r => cyc(r) === c);
    if (!mine.length) return;
    const last = mine.reduce((m, r) => (r.std > m ? r.std : m), '');
    mine.filter(r => r.std === last).forEach(r => {
      const sched = { '기준일': md(r.std) };
      if (r.pay) sched['지급일'] = md(r.pay);
      out.push({ name: r.nm.replace(/&amp;/g, '&'), ticker: r.isin.slice(3, 9), amount: r.amt, rate: null, cycle: c, sched, _std: r.std });
    });
  });
  return out;
}

// 미래에셋 사이트가 2026-10-27 저녁부터 구글 서버 요청을 403 으로 막는다(국내 PC 에선 200).
// 그동안 TIGER 는 뉴스(smarttoday) 월중 기사 하나로 버텼고 10/28 월말 공시가 통째로 빠졌다.
// SEIBRO 는 공시 당일에 월중·월말을 다 준다(10/29 확인: 기준일 10/30 미래에셋 88건).
// SEIBRO 에 없는 분배율·공시일은 같은 종목·같은 기준일의 뉴스 값으로 채우고, 분배락일은 기준일 전 영업일.
// ⚠️ SEIBRO 는 지급이 지난 회차를 일부만 남긴다(10/29: 10/15 기준 TIGER 10건, 뉴스엔 44건).
// 그래서 회차마다 뉴스 쪽이 같은 기준일로 더 많이 갖고 있으면 그 회차는 뉴스 것을 쓴다.
// 그래도 분배율이 없으면 네이버 ETF 목록의 NAV 로 계산한다(운용사 표는 기준일 전 기준가라 소수점 둘째 자리가 다를 수 있다).
// 중계 파일(tools/tiger_relay.py — 주로 집 갤럭시탭이 매시, PC 는 예비). 나이로 버리지 않는다(_tigerRelayPc 주석).
// 공개 저장소의 공개 공지 목록일 뿐이라 비밀값이 없다. raw 는 몇 분 캐시되니 30분 캐시면 충분하다.
// 2026-11-05: KIND(거래소 공시) 중계 Worker 도 합친다 — PC 가 꺼져 있어도 새 회차가 들어온다.
// 같은 회차(월·월중/월말)는 PC 중계(미래에셋 원본 제목·주소)를 먼저 쓰고, 빠진 회차만 KIND 것으로 채운다.
// KIND 날짜는 거래소 공시일이다(7~10월 10건 모두 미래에셋 게시일과 같은 날, 금액 10월말 88/88 일치).
function _tigerRelay() {
  const pc = _tigerRelayPc(), kd = _tigerKind();
  if (!pc) return kd;
  if (!kd) return pc;
  const key = n => { const t = String(n.title || '').match(/(\d{1,2})\s*월\s*(말|중순)/); return t ? t[1] + t[2] : ''; };
  const have = {};
  pc.items.forEach(n => { have[key(n)] = 1; });
  const items = pc.items.concat(kd.items.filter(n => key(n) && !have[key(n)]))
    .sort((a, b) => String(b.date).localeCompare(String(a.date)));
  // dist(PC 가 읽은 공지 본문 표)는 PC 중계에만 있다 — 합칠 때 빠뜨리면 분배율이 NAV 추정으로 돌아간다(2026-11-06).
  return { savedAt: pc.savedAt > kd.savedAt ? pc.savedAt : kd.savedAt, items: items, dist: pc.dist || [] };
}
// KIND 중계(workers/kind-tiger). Worker 도 30분 캐시를 둔다. 실패하면 null — PC 중계·SEIBRO 로 버틴다.
var _TIGER_KIND_FRESH = false;   // checkDistNotices 가 켠다 — 한 실행 안에서 첫 번째만 새로 받고 나머지는 저장분
function _tigerKind() {
  const cache = CacheService.getScriptCache();
  let raw = cache.get('tigerKind');
  if (!raw) {
    try {
      const r = UrlFetchApp.fetch('https://kind-tiger.distributionjn.workers.dev/tiger' + (_TIGER_KIND_FRESH ? '?fresh=1' : ''), { muteHttpExceptions: true });
      _TIGER_KIND_FRESH = false;
      if (r.getResponseCode() !== 200) return null;
      raw = r.getContentText('UTF-8');
      cache.put('tigerKind', raw, 1800);
    } catch(e) { return null; }
  }
  try {
    const v = JSON.parse(raw);
    if (!(v.items || []).length) return null;
    v.items = v.items.map(n => ({ title: n.title, date: n.date, url: n.url, kind: true }));   // 종목별 행은 빼고 넘긴다(캐시·응답 크기)
    return v;
  } catch(e) { return null; }
}
// 감지 때처럼 새로 받아 오는지 시험(runMaint). 공개 공지 시각만 찍는다.
function _probeTigerKind() {
  _TIGER_KIND_FRESH = true;
  CacheService.getScriptCache().remove('tigerKind');
  const k = _tigerKind(), m = _tigerRelay();
  console.log(' | KIND savedAt ' + (k && k.savedAt) + ' · 회차 ' + (k ? k.items.length : 0) + ' · 합친 목록 ' + (m ? m.items.length : 0) + '건, 맨 위 ' + (m && m.items[0] ? m.items[0].date + ' ' + m.items[0].title : '-'));
  return { savedAt: k && k.savedAt };
}
function _tigerRelayPc() {
  const cache = CacheService.getScriptCache();
  let raw = cache.get('tigerRelay');
  if (!raw) {
    try {
      const r = UrlFetchApp.fetch('https://raw.githubusercontent.com/jaenamking1-collab/jjk/main/tiger_notices.json', { muteHttpExceptions: true });
      if (r.getResponseCode() !== 200) return null;
      raw = r.getContentText('UTF-8');
      cache.put('tigerRelay', raw, 1800);
      // 직접 읽기(fetchDist_tiger)가 막힌 동안엔 본문 속 변경·특별분배 안내를 여기서만 볼 수 있다(2026-12-22: 12/18 '하루 앞당겨' 공지를 놓쳤다).
      (JSON.parse(raw).dist || []).forEach(n => _noteChange('tiger', String(n.text || '').replace(n.title, '').replace(n.date, ''),
        'https://investments.miraeasset.com/tigeretf/ko/customer/notice/view.do?detailsKey=' + n.key, n.date));
    } catch(e) { return null; }
  }
  try {
    const v = JSON.parse(raw);
    const at = new Date(String(v.savedAt).replace(' ', 'T') + ':00+09:00');
    // 나이로 버리지 않는다 — PC 는 새 공지가 있을 때만 올리므로 묵은 게 정상이다(2026-11-05: 사흘 규칙에 걸려
    // 10/29 중계본이 버려지고 서버는 10/27 목록을 계속 보여 10/28 월말 공지가 빠졌다).
    // (같은 날 FunETF 공개 API 도 시험했지만 구글 서버엔 403 — 미래에셋과 같다. 국내 PC 에선 열린다.)
    if (!(v.items || []).length || isNaN(at)) return null;
    // PC 가 표를 못 읽어 본문 글자만 올린 공지(needAI) → keepWarm 의 _tigerAiFill 이 엑사원으로 읽어 둔 결과로 바꾼다.
    // 아직 못 읽었으면 뺀다(sched 없는 항목이 섞이면 아래 중계 표 전체가 깨진다).
    const pr = PropertiesService.getScriptProperties();
    _TIGER_NEED_AI = [];
    v.dist = (v.dist || []).map(n => {
      if (!n.needAI) return n;
      if (/앞당|늦춰|늦추|미뤄|전환|변경|특별\s*배당/.test(n.title || '')) return null;   // 회차 공지가 아니다 — 본문의 예시 일정을 AI 가 회차로 읽지 않게
      const s = _propGetBig('EXA_TIGER_' + n.key);
      if (s) { try { return Object.assign({ key: n.key, title: n.title, date: n.date }, JSON.parse(s)); } catch (e) {} }
      _TIGER_NEED_AI.push(n);
      return null;
    }).filter(Boolean);
    return v;
  } catch(e) { return null; }
}
var _TIGER_NEED_AI = [];
// keepWarm 에서 돈다. 엑사원은 TIGER 공지 하나에 1분 넘게 걸려 화면 요청 중엔 부르지 않는다. 한 번에 하나만.
function _tigerAiFill() {
  _tigerRelayPc();
  const n = _TIGER_NEED_AI[0];
  if (!n || !n.text) return;
  const got = _exaoneDistCached('tiger_' + n.key, () => n.text, '/');
  if (!got || !got.schedule['기준일']) return;
  const cycle = Number(got.schedule['기준일'].split('/')[1]) <= 20 ? '월중' : '월말';
  _propPutBig('EXA_TIGER_' + n.key, JSON.stringify({ cycle: cycle, sched: got.schedule,
    items: got.items.map(it => ({ ticker: it.ticker, name: it.name, amount: it.amount, rate: it.rate, _ai: true })) }));
}
// 스크립트 속성 한 칸은 9KB 까지 — 큰 값은 2500자씩(한글 3바이트) 나눠 담는다(TIGER 88종목 ≈ 10KB).
function _propPutBig(k, s) {
  const pr = PropertiesService.getScriptProperties(), o = {};
  for (let i = 0; i * 2500 < s.length; i++) o[k + '_' + i] = s.slice(i * 2500, (i + 1) * 2500);
  o[k] = String(Object.keys(o).length);
  pr.setProperties(o);
}
function _propGetBig(k) {
  const pr = PropertiesService.getScriptProperties(), n = Number(pr.getProperty(k) || 0);
  let s = ''; for (let i = 0; i < n; i++) s += pr.getProperty(k + '_' + i) || '';
  return s;
}
// 중계 목록에서 'm월말'/'m월 중순' 분배금 공지의 등록일 → 'M/D'. 없으면 ''.
function _tigerRelayPub(m, cyc) {
  const rl = _tigerRelay();
  if (!rl) return '';
  const hit = rl.items.find(n => {
    const t = String(n.title || '').match(/(\d{1,2})\s*월\s*(말|중순)/);
    return t && Number(t[1]) === m && (t[2] === '말' ? '월말' : '월중') === cyc && /분배금/.test(n.title);
  });
  const d = hit && String(hit.date).match(/\d{4}\.(\d{2})\.(\d{2})/);
  return d ? Number(d[1]) + '/' + Number(d[2]) : '';
}

function _fetchDistTigerSeibro(force, siteErr) {
  // 예탁결제원이 0건·실패여도 여기서 끝내지 않는다 — 아래에서 집 탭 중계(미래에셋 원본)·거래소 공시로 채운다(2026-11-24).
  // 예전엔 바로 빈 손으로 돌아가 뉴스로 떨어졌다(11/20 새벽: 기준일·분배락일 빈 칸).
  let items = [];
  try { items = _seibroDistItems('미래에셋').filter(it => /^TIGER/.test(it.name)); } catch(e) { console.log('TIGER 예탁결제원 실패 — 중계로 채움: ' + e); }
  let st = null;
  try { st = fetchDist_smarttoday(force)['tiger']; } catch(e) {}
  const md = s => { const m = String(s || '').match(/(\d{1,2})\D+(\d{1,2})/); return m ? Number(m[1]) + '/' + Number(m[2]) : ''; };
  const stSched = (st && st.schedule) || {};
  const stItems = (st && st.items) || [];
  // 뉴스 항목엔 cycle 이 안 붙어 온다 — 기준일의 '일'로 가른다(20일 이하=월중, 앱과 같은 규칙).
  const cycOf = x => x.cycle || ((Number((md((x.sched || {})['기준일'] || stSched['기준일']).split('/')[1])) || 0) <= 20 ? '월중' : '월말');
  ['월중', '월말'].forEach(c => {
    const sei = items.filter(it => it.cycle === c), news = stItems.filter(x => cycOf(x) === c);
    if (!sei.length || news.length <= sei.length) return;
    if (md((news[0].sched || {})['기준일'] || stSched['기준일']) !== md(sei[0].sched['기준일'])) return;
    items = items.filter(it => it.cycle !== c).concat(news.map(x => Object.assign({}, x, { cycle: c, sched: Object.assign({}, stSched, x.sched), _std: sei[0]._std })));
  });
  // PC 중계(tools/tiger_relay.py)가 미래에셋 공지 본문을 읽어 올린 표 — 운용사 원본이라 분배율·공시일·분배락일은 이게 이긴다.
  // 같은 기준일 공지가 둘일 수 있다(10월말: 88종목 표 + 분배율 있는 25종목 표) → 종목별로 합친다(2026-11-06).
  const rel = {}, relCyc = { '월중': null, '월말': null }, relStat = { at: '', dist: 0, hit: 0 };
  try {
    const rl = _tigerRelay();
    relStat.at = rl ? rl.savedAt : 'none'; relStat.dist = ((rl && rl.dist) || []).length;
    ((rl && rl.dist) || []).forEach(n => {
      const b = md(n.sched['기준일']);
      if (!relCyc[n.cycle]) {
        // 기준일 yyyymmdd — 공지 등록 연도 기준, 12월 공지의 1월 기준일이면 다음 해.
        const bm = b.split('/').map(Number), nd = String(n.date || '').match(/(\d{4})\.(\d{2})/);
        const std = (nd && bm.length === 2) ? String(Number(nd[1]) + (bm[0] < Number(nd[2]) ? 1 : 0)) + ('0' + bm[0]).slice(-2) + ('0' + bm[1]).slice(-2) : '';
        relCyc[n.cycle] = { base: b, std: std, sched: n.sched, items: {} };
      }
      (n.items || []).forEach(x => {
        const k = x.ticker + '|' + b, v = rel[k] || (rel[k] = { sched: n.sched });
        if (v.rate == null && x.rate != null) v.rate = x.rate;
        if (v.amount == null && x.amount != null && x.amount !== '') v.amount = Number(x.amount);
        const rc = relCyc[n.cycle];
        if (rc.base === b && !rc.items[x.ticker]) rc.items[x.ticker] = x;
      });
    });
  } catch(e) { console.log('TIGER 중계 표 실패: ' + e); }
  // SEIBRO 가 지난 회차를 일부만 남길 때 — 중계 표가 같은 기준일로 더 많이 갖고 있으면 그 회차는 중계 표로.
  ['월중', '월말'].forEach(c => {
    const rc = relCyc[c], sei = items.filter(it => it.cycle === c);
    if (!rc) return;
    const same = sei.length && md(sei[0].sched['기준일']) === rc.base;
    // SEIBRO 에 아직 없는 새 회차도 중계 표로 넣는다(2026-11-11: 11/11 공지·11/13 기준이 SEIBRO 에 없어 TIGER 만 11월 중순이 빠졌다).
    const newer = !same && rc.std && (!sei.length || rc.std > sei[0]._std);
    const list = Object.keys(rc.items).map(t => rc.items[t]);
    if (!list.length || (!same && !newer) || (same && list.length <= sei.length)) return;
    items = items.filter(it => it.cycle !== c).concat(list.map(x => ({ name: x.name, ticker: x.ticker, amount: x.amount, rate: x.rate, cycle: c,
      sched: { '기준일': rc.sched['기준일'], '지급일': rc.sched['지급일'] }, _std: same ? sei[0]._std : rc.std })));
  });
  // 예탁결제원에도 PC 중계에도 없는 새 회차 — 거래소 공시(KIND)로 채운다(2026-11-11: PC 가 꺼져 있어도 당일 저녁엔 들어오게).
  try {
    ['월중', '월말'].forEach(c => {
      const cur = items.filter(it => it.cycle === c), kr = _kindPick('tiger', c, cur.length);
      if (!kr || (cur.length && cur[0]._std >= kr.std)) return;
      items = items.filter(it => it.cycle !== c).concat(kr.items.map(x => ({ name: x.name, ticker: x.ticker, amount: x.amount, rate: null, cycle: c,
        sched: { '공시일': md(kr.pub.slice(5)), '기준일': md(kr.record.slice(5)), '지급일': md(kr.pay.slice(5)) }, _std: kr.std })));
    });
  } catch(e) { console.log('TIGER 거래소 공시 보충 실패: ' + e); }
  if (!items.length) return { items: [] };
  const byT = {};
  stItems.forEach(x => { byT[x.ticker] = x; });
  // 분배캐시의 지난 저장분(사이트·뉴스로 읽던 때)에서 같은 종목·같은 기준일의 공시일·분배율을 잇는다 —
  // 뉴스 조회가 실패하거나 지난 회차 기사가 내려가도 10/13 같은 공시일을 잃지 않게.
  const past = {};
  try {
    _distCacheSheet().getDataRange().getValues().forEach(r => {
      if (r[0] !== 'tiger') return;
      let p; try { p = JSON.parse(r[1]); } catch(e) { return; }
      if (p._fallback === 'seibro') return;   // 이 함수가 쓴 행(분배율이 NAV 추정)은 원본이 아니다
      (p.items || []).forEach(x => {
        const s = Object.assign({}, p.schedule || {}, x.sched || {});
        const k = x.ticker + '|' + md(s['기준일']);
        if (!x.ticker || !md(s['기준일'])) return;
        const v = past[k] || (past[k] = {});
        if (v.rate == null && x.rate != null) v.rate = x.rate;
        if (!v.pub && s['공시일']) v.pub = s['공시일'];
      });
    });
  } catch(e) {}
  let navs = null;
  items.forEach(it => {
    // TIGER 사이트·뉴스는 '10/30' 으로 적는다. 형식이 다르면 attachDistHistory 의 중복 판정(기준일 문자열)을
    // 빠져나가 같은 종목이 지난 회차로 한 벌 더 붙는다(10/29 실측: 월중 10건 중복).
    ['기준일', '지급일', '분배락일'].forEach(k => { if (it.sched[k]) it.sched[k] = md(it.sched[k]); });
    const x = byT[it.ticker], xs = (x && x.sched) || {};
    if (x && md(xs['기준일'] || stSched['기준일']) === it.sched['기준일']) {
      if (x.rate != null) it.rate = x.rate;
      ['공시일', '분배락일'].forEach(k => { const v = xs[k] || stSched[k]; if (v) it.sched[k] = v; });
    }
    const rv = rel[it.ticker + '|' + it.sched['기준일']];
    if (rv) {
      relStat.hit++;
      if (rv.amount == null || rv.amount === Number(it.amount)) relStat.same = (relStat.same || 0) + 1;
      if (rv.rate != null) it.rate = rv.rate;
      ['공시일', '분배락일', '지급일'].forEach(k => { if (rv.sched[k]) it.sched[k] = rv.sched[k]; });
    }
    const pv = past[it.ticker + '|' + it.sched['기준일']];
    if (pv) {
      if (it.rate == null && pv.rate != null) it.rate = pv.rate;
      if (!it.sched['공시일'] && pv.pub) it.sched['공시일'] = pv.pub;
    }
    if (!it.sched['공시일']) {
      const pub = _tigerRelayPub(Number(it._std.slice(4, 6)), it.cycle);   // PC 중계로 받은 실제 공지 등록일
      if (pub) it.sched['공시일'] = pub;
    }
    if (it.rate == null && it.amount) {
      if (!navs) { try { navs = getNavMap().navs || {}; } catch(e) { navs = {}; } }
      if (navs[it.ticker]) it.rate = Math.round(it.amount / navs[it.ticker] * 10000) / 100;
    }
    if (!it.sched['분배락일']) {
      const d = new Date(Number(it._std.slice(0, 4)), Number(it._std.slice(4, 6)) - 1, Number(it._std.slice(6, 8)));
      do { d.setDate(d.getDate() - 1); } while (_isOffDay(d));
      it.sched['분배락일'] = (d.getMonth() + 1) + '/' + d.getDate();
    }
  });
  const latest = items.reduce((a, b) => (b._std > a._std ? b : a));
  items.forEach(it => delete it._std);
  // 집 탭(tools/tab_loop.sh)이 올린 미래에셋 공지 본문과 이번 회차 종목이 **전부·금액까지** 맞으면 원본과 같다 —
  // '대체 자료' 표시를 떼고 출처를 탭 중계로 밝힌다(2026-11-24: 98/98 일치인데도 대체 자료로 떠 있었다).
  const cur = items.filter(it => !it.hist).length;
  if (cur && relStat.same === cur)
    return { success: true, items, schedule: latest.sched, title: 'TIGER 분배금 (미래에셋 공지 — 집 탭 중계)',
             _siteError: siteErr, _relay: relStat };
  return { success: true, items, schedule: latest.sched, title: 'TIGER 분배금 (예탁결제원 SEIBRO — 미래에셋 사이트 접속 실패)',
           _fallback: 'seibro', _siteError: siteErr, _relay: relStat };
}

// SEIBRO 분배금지급현황 원본 행. 기준일이 오늘-back ~ 오늘+fwd 일 사이. 30건씩 쪽을 넘긴다.
// ⚠️ Referer 가 없으면 '서버오류3' 을 준다(2026-10-06 확인).
function _seibroRows(back, fwd) {
  const to = Utilities.formatDate(new Date(Date.now() + fwd * 86400000), 'Asia/Seoul', 'yyyyMMdd');
  const from = Utilities.formatDate(new Date(Date.now() - back * 86400000), 'Asia/Seoul', 'yyyyMMdd');
  const v = (r, k) => ((r.match(new RegExp('<' + k + ' value="([^"]*)"')) || [])[1] || '');
  let rows = [];
  for (let pg = 0; pg < 30; pg++) {
    const body = '<reqParam action="exerInfoDtramtPayStatPlist" task="ksd.safe.bip.cnts.etf.process.EtfExerInfoPTask">'
      + '<START_PAGE value="' + (pg * 30 + 1) + '"/><END_PAGE value="' + (pg * 30 + 30) + '"/><etf_sort_cd value=""/><etf_big_sort_cd value=""/>'
      + '<mngco_custno value=""/><isin value=""/><RGT_RSN_DTAIL_SORT_CD value=""/><fromRGT_STD_DT value="' + from + '"/><toRGT_STD_DT value="' + to + '"/></reqParam>';
    const res = UrlFetchApp.fetch('https://seibro.or.kr/websquare/engine/proworks/callServletService.jsp', {
      method: 'post', contentType: 'application/x-www-form-urlencoded', payload: body, muteHttpExceptions: true,
      headers: { 'User-Agent': 'Mozilla/5.0', 'Referer': 'https://seibro.or.kr/websquare/control.jsp?w2xPath=/IPORTAL/user/etf/BIP_CNTS06030V.xml&menuNo=174' }
    });
    const xml = res.getContentText('UTF-8');
    if (res.getResponseCode() !== 200 || /<WARNING>/.test(xml)) throw new Error('SEIBRO HTTP ' + res.getResponseCode() + ' ' + xml.replace(/\s+/g, ' ').slice(0, 120));
    const got = (xml.match(/<result>[\s\S]*?<\/result>/g) || []).map(r => ({ nm: v(r, 'KOR_SECN_NM'), co: v(r, 'REP_SECN_NM'), isin: v(r, 'ISIN'),
      std: v(r, 'RGT_STD_DT'), pay: v(r, 'TH1_PAY_TERM_BEGIN_DT'), amt: Number(v(r, 'ESTM_STDPRC')) || 0, tax: Number(v(r, 'TAXSTD')) || 0, sort: v(r, 'ETF_SORT_NM') }));
    rows = rows.concat(got);
    if (got.length < 30) break;
  }
  return rows;
}

// RISE(KB자산운용) 공지 목록 [{id, title, date:'yyyy.MM.dd'}] — 최신순.
// 2026-09-20: riseetf.co.kr 이 kbam.co.kr 로 통합되면서 옛 목록 주소(/cust/notice)와 마크업
// (href="/cust/notice/<id>", class="body01")이 **전부 사라졌다**. 새 사이트는 Next.js 라 목록 HTML 에
// 글 번호가 없고 클릭해야 /support/notice/<id> 로 간다. 다만 요청에 `RSC: 1` 헤더를 붙이면
// 서버가 목록을 JSON 조각으로 돌려주고 거기에 번호가 있다(빌드 토큰 _rsc 는 필요 없다).
// category/1 = 분배금 게시판.
// KB(kbam.co.kr)는 2026-10-05부터 구글 서버를 막는다 → 집 갤럭시탭(tools/tiger_relay.py relay_rise)이 올린 사본(rise_relay/)을 읽는다.
// KB 접속 실패는 응답 없이 ~100초를 잡아먹어서, 한 번 실패하면 6시간은 KB 를 건너뛰고 바로 사본을 본다.
// 사본이 20시간 넘게 묵었으면(탭이 죽음) 던진다 → 부르는 쪽이 블로그로 넘어간다. KB 원본이 블로그보다 20~55분 먼저 올라온다.
var _riseViaTab = false;
function _riseGet(path, rsc) {
  const cache = CacheService.getScriptCache();
  if (!cache.get('riseSiteDown')) {
    try {
      const r = UrlFetchApp.fetch('https://kbam.co.kr' + path, { muteHttpExceptions: true,
        headers: rsc ? { 'RSC': '1', 'User-Agent': 'Mozilla/5.0' } : { 'User-Agent': 'Mozilla/5.0' } });
      if (r.getResponseCode() === 200) return r.getContentText('UTF-8');
    } catch (e) {}
    cache.put('riseSiteDown', '1', 21600);
  }
  const raw = f => UrlFetchApp.fetch('https://raw.githubusercontent.com/jaenamking1-collab/jjk/main/rise_relay/' + f, { muteHttpExceptions: true });
  const sv = raw('saved.txt'), at = sv.getResponseCode() === 200 ? new Date(sv.getContentText().trim().replace(' ', 'T') + ':00+09:00') : null;
  if (!at || isNaN(at) || Date.now() - at > 20 * 3600000) throw new Error('RISE 탭 사본 없음·묵음(' + (at ? sv.getContentText().trim() : '-') + ')');
  const f = path.indexOf('/category/') >= 0 ? 'list.txt' : 'n_' + path.split('/').pop() + '.html';
  const m = raw(f);
  if (m.getResponseCode() !== 200) throw new Error('RISE 탭 사본 없음: ' + f);
  _riseViaTab = true;
  return m.getContentText('UTF-8');
}

function _riseNotices() {
  let body;
  try { body = _riseGet('/support/notice/category/1', true); } catch (e) { return []; }
  const re = /"id":(\d+),"category":\{"id":\d+,"name":"[^"]*"\},"title":"([^"]*)"[^{]*?"created_at":"(\d{4})-(\d{2})-(\d{2})/g;
  const out = [];
  let m;
  while ((m = re.exec(body))) {
    out.push({ id: parseInt(m[1]), title: m[2], date: m[3] + '.' + m[4] + '.' + m[5],
               pubMon: parseInt(m[4]), pubDay: parseInt(m[5]) });
  }
  // 옛 사이트에서 옮겨오며 번호가 뒤섞였다(167 다음이 828). 번호 말고 **날짜**로 정렬한다.
  out.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : b.id - a.id));
  return out;
}

function _fetchDistRiseSite() {
  try {
    const cands = [];
    _riseNotices().forEach(n => {
      const title = n.title.replace(/<[^>]+>/g,'').trim();
      if (!title.includes('분배금')) return;
      // 제목으로 월중/월말 구분: "6월 말"=월말, "중순"=월중, "초"=비정기(제외)
      let cycle = null;
      const monM = title.match(/(\d{1,2})월/);
      if (/말/.test(title)) cycle = '월말';
      else if (/중순|중/.test(title)) cycle = '월중';
      cands.push({ id: n.id, title, url: '/support/notice/' + n.id, cycle,
        mon: monM ? parseInt(monM[1]) : 0, pubMon: n.pubMon, pubDay: n.pubDay, pubYear: parseInt(n.date) });
    });
    // 최신 월의 월중/월말 각 1건
    const dated = cands.filter(c => c.cycle && c.mon);
    if (!dated.length) return { items: [], error: 'RISE: 월중/월말 공지 미발견' };
    // 회차별 최신 글 1건씩 (목록 최신순) — 새 월중이 떠도 지난 월말 일정 유지
    const midE = dated.find(c => c.cycle === '월중');
    const endE = dated.find(c => c.cycle === '월말');

    const parseRiseNotice = (entry) => {
      const html = _riseGet(entry.url);
      const text = html.replace(/<[^>]+>/g,' ').replace(/&nbsp;/g,' ').replace(/\s+/g,' ');
      // 일정: 텍스트로 명시 ("지급기준일 : 2026년 6월 30일")
      const sched = {};
      const baseM = text.match(/지급기준일\s*[:：]\s*\d{4}년\s*(\d{1,2})월\s*(\d{1,2})일/);
      const payM = text.match(/지급예정일\s*[:：]\s*\d{4}년\s*(\d{1,2})월\s*(\d{1,2})일/);
      // ⛔ RISE 만 '공시일'이 실제 공시가 아니라 **글 게시일**이다. 끝난 회차에 정정·확정 글이
      // 올라오면 그 게시일이 그 회차에 붙어 **공시일이 지급일보다 뒤**로 나온다
      // (2026-09-21: 8월말 회차가 기준 8/31·지급 9/2 인데 공시 9/7 → 9월 달력에 '분배금공시일'이 떴다).
      // 공시가 기준일보다 나중일 수는 없으니 버린다 — 모르는 건 모르는 채로 둔다.
      // 600 = 6개월치 여유. 12월 공시 → 1월 기준 같은 정상 건까지 지우지 않으려는 것이다.
      if (entry.pubMon) {
        const pub = entry.pubMon * 100 + entry.pubDay;
        const base = baseM ? parseInt(baseM[1]) * 100 + parseInt(baseM[2]) : 0;
        const diff = pub - base;
        if (!base || diff <= 0 || diff >= 600) sched['공시일'] = entry.pubMon + '월 ' + entry.pubDay + '일';
      }
      if (baseM) sched['기준일'] = parseInt(baseM[1]) + '월 ' + parseInt(baseM[2]) + '일';
      if (payM) sched['지급일'] = parseInt(payM[1]) + '월 ' + parseInt(payM[2]) + '일';
      // 지금 KB 공지는 일정을 글이 아니라 **그림**(11/13(금) 분배금 지급 기준일 …)에만 싣는다 — PLUS 그림과 같은 모양이라
      // riseOcrSched(라벨 붙은 날짜)로 읽는다(2026-11-24).
      if (!sched['기준일']) {
        const im = html.match(/tiny-content[\s\S]*?<img[^>]+src="(\/media\/[^"]+)"/);
        if (im) {
          const id = entry.url.split('/').pop();
          const o = riseOcrSched(ocrImageText(_riseViaTab ? 'https://raw.githubusercontent.com/jaenamking1-collab/jjk/main/rise_relay/img_' + id + '.png' : 'https://kbam.co.kr' + im[1]), entry.mon, entry.pubMon, entry.pubYear);
          // 셋 다 라벨로 읽혔을 때만 쓴다(2026-11-24 첫 시험: PLUS 용 파서가 기준일을 '26월 11일'로 오독). 못 읽으면 블로그로 넘어간다.
          if (o) ['분배락일', '기준일', '지급일'].forEach(k => { sched[k] = o[k]; });
        }
      }
      // 표: [종목명, 코드, 좌당예상분배금, 좌당과세분배금, 분배율]
      const out = [];
      const trRe = /<tr[^>]*>([\s\S]*?)<\/tr>/g;
      let tr;
      while ((tr = trRe.exec(html))) {
        const cols = [...tr[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(x => x[1].replace(/<[^>]+>/g,'').replace(/&nbsp;/g,' ').replace(/,/g,'').trim());
        const ti = cols.findIndex(c => /^[0-9A-Z]{6}$/.test(c));
        if (ti < 0) continue;
        const ticker = cols[ti];
        const name = (cols[ti-1] || cols[0] || '').replace(/&amp;/g, '&').replace(/\s*ETF\s*$/,'').trim();
        // ⛔ 분배율 칸은 '0.23%' 처럼 %가 붙어 오는 행이 있다. 예전엔 %붙은 칸을 숫자로 안 쳐서
        // 분배금 하나만 남았고, 그게 그대로 분배율이 돼 '271%'·'236%'가 떴다
        // (2026-09-28 금융채액티브·중기우량회사채 — 원문은 271원 0.27%, 236원 0.23%).
        const after = cols.slice(ti+1).filter(c => /^[\d.]+%?$/.test(c)).map(c => Number(c.replace('%', '')));
        if (!after.length) continue;
        const amount = after[0];          // 좌당 예상분배금
        const rate = after.length > 1 ? after[after.length-1] : null; // 분배율(마지막). 숫자가 하나뿐이면 그건 분배금이다
        if (amount == null) continue;
        out.push({ name, ticker, amount: Number(amount), rate, cycle: entry.cycle, sched: { ...sched } });
      }
      return { items: out, schedule: sched };
    };

    let items = [], schedule = {};
    if (midE) { const r = parseRiseNotice(midE); items = items.concat(r.items); if (Object.keys(r.schedule).length) schedule = r.schedule; }
    if (endE) { const r = parseRiseNotice(endE); items = items.concat(r.items); if (!Object.keys(schedule).length && Object.keys(r.schedule).length) schedule = r.schedule; }
    if (!items.length) return { items: [], error: 'RISE: 표 파싱 0건' };
    return { success: true, items, schedule, title: _riseViaTab ? 'RISE 분배금 (KB 공지 — 집 탭 중계)' : 'RISE 분배금 (자사 공지 파싱)' };
  } catch(e) {
    return { items: [], error: 'RISE: ' + e.toString() };
  }
}

// SOL 공지 목록 [{title, date:'yyyy-MM-dd HH:mm', logNo}] — 네이버 블로그 RSS 우선, 실패 시 홈페이지 공지 API
// logNo는 블로그 글 번호. 본문 파싱(_solParsePost)에 쓴다.
function _solNotices() {
  try {
    const xml = UrlFetchApp.fetch('https://rss.blog.naver.com/soletf.xml', { muteHttpExceptions:true, headers:{'User-Agent':'Mozilla/5.0'} });
    if (xml.getResponseCode() === 200) {
      const out = [];
      String(xml.getContentText('UTF-8')).split('<item>').slice(1).forEach(chunk => {
        const t = chunk.match(/<title>\s*(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?\s*<\/title>/);
        const d = chunk.match(/<pubDate>\s*([\s\S]*?)\s*<\/pubDate>/);
        const l = chunk.match(/blog\.naver\.com\/soletf\/(\d{6,})/);
        if (t && d) out.push({ title: t[1], date: Utilities.formatDate(new Date(d[1]), 'Asia/Seoul', 'yyyy-MM-dd HH:mm'), logNo: l ? l[1] : '' });
      });
      if (out.length) return out;
    }
  } catch(e) {}
  try {
    const res = UrlFetchApp.fetch('https://www.soletf.com/api/cs/notice?pageNo=1&pageSize=20', { muteHttpExceptions:true, headers:{'User-Agent':'Mozilla/5.0','Accept':'application/json'} });
    if (res.getResponseCode() === 200) {
      return (JSON.parse(res.getContentText('UTF-8')).items||[]).map(it => {
        const l = String(it.CONTENT||'').match(/blog\.naver\.com\/soletf\/(\d{6,})/);
        return { title: String(it.TITLE||''), date: String(it.REG_DATE||''), logNo: l ? l[1] : '' };
      });
    }
  } catch(e) {}
  return [];
}

// 블로그 이름 → 종목코드. 표시용이라 없는 종목은 빈칸으로 두면 된다.
const SOL_TICKER = {
  'SOL 팔란티어커버드콜OTM채권혼합':'0040Y0', 'SOL 팔란티어미국채커버드콜혼합':'0040X0',
  'SOL 금융지주플러스고배당':'484880', 'SOL 미국30년국채커버드콜(합성)':'473330',
  'SOL 미국배당다우존스':'446720', 'SOL 미국배당다우존스2호':'493420',
  'SOL 미국배당다우존스(H)':'452360', 'SOL 코리아고배당':'0105E0',
  'SOL 미국배당미국채혼합50':'490490', 'SOL 미국S&P500미국채혼합50':'0080X0',
  'SOL CD금리&머니마켓액티브':'497880', 'SOL 국제금커버드콜액티브':'0022T0',
  'SOL 200타겟위클리커버드콜':'0167B0', 'SOL 코스피200채권혼합50':'0192S0',
  'SOL 미국500타겟데일리커버드콜액티브':'494210', 'SOL 미국S&P500':'433330',
  'SOL 미국S&P500엔화노출(H)':'499150', 'SOL 배당성향탑픽액티브':'0152E0'
};

// 블로그 분배금 공지 1건 파싱 → {sched, items:[{name,amount,rate}]}
// 본문이 HTML 표(텍스트)라 OCR 불필요. 일정·종목별 분배금·분배율이 전부 여기 들어있다.
function _solParsePost(logNo, date) {
  const url = 'https://blog.naver.com/PostView.naver?blogId=soletf&logNo=' + logNo + '&redirect=Dlog&widgetTypeCall=true';
  const res = UrlFetchApp.fetch(url, { muteHttpExceptions:true, headers:{'User-Agent':'Mozilla/5.0'} });
  if (res.getResponseCode() !== 200) return null;
  const html = res.getContentText('UTF-8');
  const bi = html.indexOf('se-main-container'); // 본문 컨테이너
  if (bi < 0) return null;
  const txt = html.slice(bi).replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[\s​]+/g, ' ');
  _noteChange('sol', txt.slice(0, 20000), 'https://blog.naver.com/soletf/' + logNo, date);
  // ⑦ 2026-12-09: 한 글에 **중순·월말 두 회차**를 같이 올렸다('12월 중순 분배금 지급 안내' … '12월 말 분배금 지급 안내').
  //    통째로 파싱하면 첫 표만 보고 끝 행이 다음 제목에 막혀 0건 → 회차 제목으로 잘라 구간마다 파싱한다.
  //    반환은 항상 배열(보통 1개, 합본 글이면 2개).
  const secs = txt.split(/(?=\d{1,2}월\s*(?:중순|말|하순)\s*분배금\s*지급\s*안내)/).filter(s => /분배금?\s*내역/.test(s));
  return (secs.length >= 2 ? secs : [txt]).map(s => ({ sched: _solSched(s), items: _solItems(s) }));
}

function _solSched(txt) {
  const md = re => { const m = txt.match(re); return m ? (parseInt(m[1]) + '월 ' + parseInt(m[2]) + '일') : ''; };
  const sched = {};
  const set = (k, v) => { if (v) sched[k] = v; };
  set('공시일',   md(/분배금\s*공시일\s*:?\s*(?:\d+\s*년)?\s*(\d{1,2})월\s*(\d{1,2})일/));
  set('분배락일', md(/분배락\s*\(?\s*(\d{1,2})월\s*(\d{1,2})일/));   // 9/28 부터 '분배락(9월 29일)'
  // 2026-12-09 부터 '지급 기준일(12월 15일)'·'지급 예정일(12월 16일)'처럼 괄호가 붙는다 → \(? 허용
  set('기준일',   md(/지급\s*기준일\s*\(?\s*(\d{1,2})월\s*(\d{1,2})일/));
  set('지급일',   md(/지급\s*예정일\s*\(?\s*(?:\d{4}\s*년\s*)?(\d{1,2})월\s*(\d{1,2})일/));
  // '분배금 내역' 표: "1 SOL 코리아고배당 60 0.46" — 종목명에도 숫자가 들어가므로 행 끝을 다음 행 번호(또는 표 끝 ※)로 끊는다.
  // ⚠️ 2026-08-12 실측으로 확인된 두 가지 형식 차이 때문에 예전 정규식은 두 회차 다 실패했다.
  //   ① 월중 공지는 분배율 칸을 **통째로 비운다**(예전엔 '업데이트 예정'이라고 써 줬다) → 분배율을 필수로 두면 0건.
  //   ② 월말 공지는 분배율에 **%가 붙는다**('0.28%') → 소수만 받으면 0건.
  // 게다가 이름을 `.+?`로 열어둔 채 분배율을 필수로 두면, 매칭 실패 시 `.+?`가 페이지 끝까지 달아나
  // **종목명에 본문·댓글·스크립트가 다 들어간 쓰레기 1건**이 나왔다(실측 name 길이 28,810자).
  // → %를 먼저 떼고, 분배율은 선택으로, 이름은 길이·※로 묶고, 행 끝은 다음 행 번호나 ※로 확정한다.
  // 분배율이 없으면 rate=null(화면엔 '-'). SOL이 나중에 채우면 다음 파싱에서 자동 갱신된다.
  return sched;
}

// 본문 텍스트 → 종목 행. 표기가 회차마다 달라 여기만 따로 뗐다(tools/test_sol_items.js 가 이 함수를 점검한다).
// ⚠️ SOL은 표기를 자주 바꾸고, 바뀌면 그 회차가 **통째로** 사라진다(0건이면 호출측이 버린다).
//   ① 월중 공지는 분배율 칸을 비운다 → 분배율은 선택.
//   ② 월말 공지는 분배율에 %가 붙는다('0.28%') → 숫자만 남기고 뗀다.
//   ③ 2026-08-26 월말 공지부터 **금액에 '원'이 붙었다**('160원 0.32'). 이것 때문에 8월 말 회차가
//      통째로 안 잡혀 화면엔 월중 4건만 남았고, 일정은 다른 운용사 합의로 '예정' 표시가 나갔다
//      (실제 SOL 지급일은 9/1 인데 예정은 9/2 였다). → % 와 같은 방식으로 '원'도 뗀다.
//   ④ 2026-09-28 월말 공지부터 **종목명이 법정 명칭**이 됐다: '2 신한 SOL 미국배당다우존스증권상장지수투자신탁[주식] 37 원'.
//      앞에 '신한'(한 행은 오타로 '한'), 뒤에 '증권상장지수투자신탁[..]', 'SOL미국…'처럼 띄어쓰기 없는 행도 있다.
//      이름 상한 40자에 걸려 0건 → 8월 글이 월말로 대신 쓰였다(달력 `SOL?`). → 앞말을 허용하고 뒤 꼬리를 떼어
//      SOL_TICKER 의 짧은 이름으로 맞춘다.
//   ⑤ 2026-11-10 월중 공지부터 **비운 분배율 칸에 '-'** 를 적는다('1 SOL 미국배당미국채혼합50 32 -') → 0건이라
//      달력·화면에 11월 중순 SOL 이 안 떴다. → '-' 도 분배율 없음으로 받는다.
//   ⑥ 2026-11-25 월말 공지(11월 ②)부터 표 제목이 **'분배 내역'**('금' 빠짐) → 표 시작을 못 찾아 0건,
//      블로그 파서는 월말을 10월 글로 썼다. → '분배(금) 내역' 둘 다 받는다.
//   ⑦ 2026-12-09 합본 공지부터 **종목코드 칸**('1 490490 SOL …')이 생기고, 금액이 아직 없으면 **'업데이트예정'**.
//      → 코드는 선택으로 받아 ticker 로 쓰고, 금액 '업데이트예정'은 amount=null(화면 '-', 다음 파싱에서 채워짐).
function _solItems(txt) {
  const seg = (String(txt || '').split(/분배금?\s*내역/)[1] || '')
    .replace(/(\d)\s*%/g, '$1')
    .replace(/(\d)\s*원/g, '$1');
  const items = [];
  const re = /(?:^|\s)\d{1,2}\s+(?:([0-9][0-9A-Z]{5})\s+)?(?:신?한\s*)?(SOL\s?[^※]{1,90}?)\s+([\d,]+|업데이트\s*예정)(?:\s+(\d{1,3}\.\d{1,2})|\s+업데이트\s*예정|\s+[-–—])?(?=\s+\d{1,2}\s+(?:[0-9][0-9A-Z]{5}\s+)?(?:신?한\s*)?SOL|\s+\d{1,2}월|\s*※|\s*$)/g;
  const short = s => s.replace(/\s*(?:증권|특별자산)?상장지수투자신탁/g, '').replace(/\[[^\]]*\]/g, '')
    .replace(/^SOL\s?/, 'SOL ').replace(/\s+/g, ' ').trim();
  let m;
  while ((m = re.exec(seg)) !== null) {
    const amt = /^[\d,]+$/.test(m[3]) ? Number(m[3].replace(/,/g, '')) : null;
    items.push({ name: short(m[2]), code: m[1] || '', amount: amt, rate: m[4] ? Number(m[4]) : null });
  }
  return items;
}

// 회차 판정: **본문에서 뽑은 기준일**의 '일'로 가른다(20일 이하 월중, 넘으면 월말).
// ⚠️ 예전엔 제목의 '중순'·'②'로만 갈랐다. SOL이 표기를 한 번만 바꿔도 그 회차가 통째로 사라진다 —
// 2026-08-27 실제 사고: 월말 공지가 블로그에 올라와 있는데 앱엔 월중 4건뿐이었다(제목에 '②'가 없었다).
// 프론트 cycleOf와 같은 규칙이라 다른 운용사와 결과가 일관된다. 날짜를 못 뽑으면 제목 힌트로 폴백한다.
// 지급일은 안 쓴다 — 월말 회차의 지급일은 다음 달 초라 '일'로 보면 월중으로 오분류된다.
function _solCycle(sched, title) {
  const m = String((sched && (sched['기준일'] || sched['분배락일'])) || '').match(/(\d{1,2})\s*일/);
  if (m) return parseInt(m[1], 10) <= 20 ? '월중' : '월말';
  if (/중순|①/.test(title)) return '월중';
  if (/말|하순|②/.test(title)) return '월말';
  return '';
}

// SOL은 홈페이지 대신 네이버 블로그에 분배금 공지를 올린다(홈페이지는 늦거나 누락).
// 최신 분배금 글을 최신순으로 훑어 월중·월말 본문을 각각 파싱한다(제목 표기에 기대지 않는다).
function fetchDist_sol() {
  try {
    const raw = _solNotices();
    const notices = raw
      .filter(n => n.logNo && /분배금/.test(n.title) && !/이벤트/.test(n.title))
      .sort((a, b) => String(b.date).localeCompare(String(a.date)));
    if (!notices.length) return _distErr('sol', 'SOL: 블로그 분배금 글 0건 (목록 ' + raw.length + '건)');
    // 고른 글보다 새 '분배' 글이 거르기(분배금·이벤트 제외)에서 빠졌으면 남긴다.
    const newer = raw.filter(n => /분배/.test(n.title || '') && notices.indexOf(n) < 0 && String(n.date) > String(notices[0].date))[0];
    let warn = newer ? 'SOL 최신 분배 글이 제목 거르기에서 빠짐: ' + newer.title : '';
    const found = {};                          // '월중'|'월말' → {sched, items}
    // 글마다 본문을 1회 fetch한다. 6개사 force 합계가 트리거 6분 한도에 가까우므로(WORKLOG 90: 실측 213초)
    // 최신 4건까지만 보고, 두 회차가 다 차면 즉시 멈춘다. 보통 2건이면 끝난다.
    for (let i = 0; i < notices.length && i < 4; i++) {
      if (found['월중'] && found['월말']) break;
      const parts = (_solParsePost(notices[i].logNo, String(notices[i].date || '').slice(0, 10).replace(/-/g, '.')) || []).filter(p => p.items.length);
      // 0건 글을 조용히 넘기면 **한 달 전 글**이 그 회차 자리를 차지한다(2026-09-28: 9월말 글 0건 → 8월말 글이 월말로 쓰였다).
      if (!parts.length) { console.log('SOL 분배 글 파싱 0건 — 표기 변경 의심: ' + notices[i].title); if (!warn) warn = 'SOL 블로그 글 본문 파싱 0건: ' + notices[i].title; continue; }
      parts.forEach(p => {
        // 합본 글은 구간마다 기준일로 회차를 가른다(제목엔 '중순·월말'이 같이 있어 제목 힌트는 못 쓴다).
        const cyc = _solCycle(p.sched, parts.length > 1 ? '' : notices[i].title);
        if (!cyc || found[cyc]) return;        // 최신순이므로 같은 회차는 첫 글(=정정 공지가 이긴다)만 쓴다
        // SOL 본문의 '분배금 공시일'은 분배율 계산용 종가 날짜(=기준일)다. 표의 '공시'는 공지 올린 날이라 글 날짜를 쓴다
        // (2026-11-17: 11/10 글인데 공시 11/13 으로 분배락 11/12 보다 늦게 보였다).
        const posted = _mdLabel(notices[i].date);
        if (posted) p.sched['공시일'] = posted;
        found[cyc] = p;
      });
    }
    // 한쪽이라도 못 채우면 실제 제목을 로그에 남긴다 — SOL 표기가 또 바뀌었을 때 이것만 보면 바로 안다.
    if (!found['월중'] || !found['월말']) {
      console.log('SOL 회차 미확보 — 월중 ' + (found['월중'] ? 'O' : 'X') + ' / 월말 ' + (found['월말'] ? 'O' : 'X')
        + ' | 최근 제목: ' + notices.slice(0, 4).map(n => n.title).join(' / '));
      if (!warn) warn = 'SOL 회차 미확보: 월중 ' + (found['월중'] ? 'O' : 'X') + ' / 월말 ' + (found['월말'] ? 'O' : 'X') + ' (최근 4글 안)';
    }
    const items = [];
    let schedule = {};
    ['월중', '월말'].forEach(cyc => {
      const p = found[cyc];
      if (!p) return;
      p.items.forEach(it => items.push({
        name: it.name, ticker: SOL_TICKER[it.name] || it.code || '', amount: it.amount, rate: it.rate,
        cycle: cyc, sched: p.sched
      }));
      if (cyc === '월중' || !Object.keys(schedule).length) schedule = p.sched;
    });
    if (!items.length) return _distErr('sol', 'SOL: 블로그 공지 파싱 0건' + (warn ? ' (' + warn + ')' : ''));
    _stageLog('sol', warn);
    return { success: true, items, schedule, title: 'SOL 월배당 분배금 (블로그 공지)', _source: 'blog' };
  } catch(e) {
    return _distErr('sol', 'SOL: ' + e.toString());
  }
}

// ── 파서가 '어디서 막혔는지' 남긴다(2026-11-26 사용자: 바뀐 게 발견되면 원인·대책이 바로 보이게).
// msg 가 있으면 기록(로그+속성 distStage_<src>), 빈 문자열이면 정상으로 지운다. _noticeVsData 알림이 이 한 줄을 붙인다.
function _stageLog(src, msg) {
  if (msg) console.log(msg);
  try { const p = PropertiesService.getScriptProperties(), k = 'distStage_' + src;
    if (msg) p.setProperty(k, Utilities.formatDate(new Date(), 'Asia/Seoul', 'MM-dd HH:mm') + ' ' + String(msg).split(' — ')[0].slice(0, 160));
    else p.deleteProperty(k); } catch (e) {}
}
// 실패 반환 한 줄: 막힌 곳을 남기고 { items: [], error } 를 돌려준다(KODEX·TIGER·ACE·PLUS·RISE·SOL 파서 공용).
function _distErr(src, msg) { _stageLog(src, msg); return { items: [], error: msg }; }
// 자사 파서가 비어 다른 자료(뉴스·예탁결제원·블로그)로 갔을 때: '자사 파서 실패(이유) → ○○ 대체' / '→ ○○도 실패'.
function _stageFb(src, siteErr, r, via) {
  _stageLog(src, src.toUpperCase() + ' 자사 파서 실패(' + String(siteErr || '0건').slice(0, 80) + ') → ' + via + ((r && (r.items || []).length) ? ' 대체' : '도 실패'));
}
// ── 공지 본문 속 '변경 안내' 30일 보관 → 📌 공지사항에 띄운다(getEtfNoticesAll.changes) ──
// 2026-11-30 사용자: "공지에 변경된 내용이 생기면 공지에 한달간 띄워야지". PLUS 11월 공지 그림 맨 위 띠
// '[안내] PLUS 200커버드콜액티브 분배금 지급기준일 변경 → 12월부터 매월 15일'을 제목만 보는 화면이 놓쳤다.
// 문장 단위로 찾는다(_chgSents): ① 기준일·지급일·주기·정책 + 변경/앞당겨/늦춰/전환 ② '월중 분배 전환' ③ 특별·추가·임시 분배, ETF 분배재원이 되는 특별배당.
// '변경될 수 있습니다' 같은 상투 문구, 이벤트·보유 주식의 특별배당 소식은 뺀다(2026-12-22 넓힘). 시험 node tools/test_note_change.js
// date = 공지일(yyyy.MM.dd, 모르면 처음 본 날). 공지일에서 30일이 지나면 응답에서 빠지고 31일 뒤 지운다.
function _chgSents(text) {
  const MOVE = /변경\s*(됩니다|되었습니다|되며|됨|합니다|안내)|로\s*변경|앞당[겨깁]|늦춰|늦춥|늦어집|미뤄|미룹|전환/;
  return String(text || '').replace(/\s+/g, ' ').replace(/다\s+\./g, '다.').split(/(?<=다\.)\s*|(?=\[안내\])/)
    .map(s => s.replace(/^\[안내\]\s*/, '').replace(/\s*→\s*/g, ' → ').trim())
    .filter(s => {
      if (s.length < 10 || s.length > 220 || /(변경|변동|지급|실시|전환|달라)(될|질|할|되지\s*않을|하지\s*않을)\s*수|이벤트|경품|퀴즈|당첨|수혜|기대/.test(s)) return false;
      if (/기준일|지급일|(분배|지급)\s*주기|분배\s*정책/.test(s) && MOVE.test(s)) return true;
      if (/(월초|월중|월말|월|분기)\s*(분배|배당)금?(으로|로)?\s*(전환|변경)/.test(s)) return true;
      if (!/지급|실시|안내|예정/.test(s)) return false;
      return /(특별|추가|임시)\s*분배/.test(s) || (/특별\s*배당/.test(s) && /ETF/.test(s) && /분배/.test(s));
    });
}
function _noteChange(src, text, url, date) {
  try {
    const sents = _chgSents(text);
    if (!sents.length) return;
    const p = PropertiesService.getScriptProperties();
    let list = []; try { list = JSON.parse(p.getProperty('noticeChg') || '[]'); } catch (e) {}
    const today = Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy.MM.dd');
    let added = 0;
    sents.forEach(s => { if (!list.some(c => c.src === src && c.text === s)) { list.unshift({ src: src, text: s, url: url || '', date: date || today }); added++; } });
    if (!added) return;
    list = list.filter(c => _chgUntil(c) + 864e5 > Date.now()).slice(0, 20);
    p.setProperty('noticeChg', JSON.stringify(list));
    console.log('공지 변경 안내 ' + added + '건 보관(' + src + '): ' + sents[0]);
  } catch (e) { console.log('_noteChange 실패 ' + e); }
}
// 띄우는 마감 = 공지일 + 30일, 단 본문에 'N월부터'가 있으면 그 달 말일까지(더 늦은 쪽).
// 2026-12-11 사용자: PLUS 200커버드콜 '12월부터 매월 15일' 안내(11.10 공지)가 12/10 에 30일이 지나
// 정작 첫 월중 지급(12/15)을 앞두고 📌 공지사항에서 사라졌다 — 바뀌는 달이 끝날 때까진 남겨야 한다.
function _chgUntil(c) {
  const m = String(c.date).match(/(\d{4})\D(\d{1,2})\D(\d{1,2})/);
  if (!m) return 0;
  const y = +m[1], mon = +m[2];
  let until = new Date(y, mon - 1, +m[3]).getTime() + 30 * 864e5;
  const f = String(c.text || '').match(/(?:(\d{4})\s*년\s*)?(\d{1,2})\s*월\s*(?:말|중순|초)?\s*(?:분배금?|지급분|분)?\s*부터/);
  const fy = String(c.text || '').match(/(\d{4})\s*년\s*부터/);          // '2027년부터' = 1월부터(2026-12-18 TIGER)
  const em = f ? +f[2] : fy ? 1 : 0, ey = f ? +f[1] : fy ? +fy[1] : 0;
  if (em >= 1 && em <= 12) until = Math.max(until, new Date(ey || (em < mon ? y + 1 : y), em, 1).getTime());   // 그 달 다음 달 1일 0시
  return until;
}
function _noticeChanges() {
  try {
    return JSON.parse(PropertiesService.getScriptProperties().getProperty('noticeChg') || '[]')
      .filter(c => _chgUntil(c) > Date.now());
  } catch (e) { return []; }
}
// KODEX 공지 파싱 실패 → 자사 API 로 대체하고 그 사실을 남긴다.
function _kodexApiFb(why) {
  const r = fetchDist_kodex_api();
  _stageLog('kodex', 'KODEX ' + why + ((r.items || []).length ? ' → 자사 API 대체' : ' → 자사 API 도 실패: ' + (r.error || '')));
  return r;
}

// ===== HANARO · KIWOOM (2026-10-01 추가 — 공개 페이지 방문자 요청) =====
// '9월 30일 (수)' / '2026.09.30' / '20260930' → '9월 30일'
function _mdLabel(s) {
  s = String(s || '');
  let m = s.match(/(\d{1,2})월\s*(\d{1,2})일/);
  if (m) return parseInt(m[1]) + '월 ' + parseInt(m[2]) + '일';
  m = s.match(/\d{4}[.\-]?(\d{2})[.\-]?(\d{2})/);
  return m ? parseInt(m[1]) + '월 ' + parseInt(m[2]) + '일' : '';
}
function _rowCells(tr) {
  return [...tr.matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/g)]
    .map(x => x[1].replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim());
}

// HANARO(NH-Amundi): 공지 '…월 말 분배금 공지' 본문에 **일정 표와 종목 표가 HTML 로** 있다.
// 위의 달력 그림은 장식이라 OCR 이 필요 없다. 2026-10 기준 분배금 공지 14건이 전부 '월 말'이다(월중 없음).
const HANARO_BASE = 'https://www.hanaroetf.com';
function _hanaroNotices() {
  const html = UrlFetchApp.fetch(HANARO_BASE + '/customer/notice-list-ajax?currentPage=1&pageListSize=10&searchWord=' + encodeURIComponent('분배'),   // '분배금'으로 찾으면 '분배 정책 변경 안내'가 빠진다
    { headers: { 'User-Agent': 'Mozilla/5.0' }, muteHttpExceptions: true }).getContentText('UTF-8');
  const out = [];
  const re = /href="\/customer\/notice\/([0-9a-f]+)[^"]*"[\s\S]*?<strong>([\s\S]*?)<\/strong>[\s\S]*?<span>([\d-]+)<\/span>/g;
  let m;
  while ((m = re.exec(html))) out.push({ id: m[1], title: m[2].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim(), date: m[3] });
  return out;
}
function fetchDist_hanaro() {
  try {
    // 제목이 '…월 말 분배금 공지'만이 아니다 — 2026-11-26 'HANARO ETF 11월 말 분배금 안내 (지급 예정일 12월 2일)'이
    // 이 거르기에서 빠져 10월 글을 계속 읽었다(공개 화면 '공지는 있는데 일정·종목 없음'). 'N월'+'분배금'이면 받고 사건 공지만 뺀다.
    const all = _hanaroNotices();
    const notices = all.filter(n => /분배금/.test(n.title) && /\d{1,2}\s*월/.test(n.title)
      && !/변경|정정|중단|해지|청산|상장폐지|합병|분할|병합|전환|사전\s*안내/.test(n.title));
    if (!notices.length) { _stageLog('hanaro', 'HANARO 제목 거르기에서 전부 빠짐 — 최신: ' + ((all[0] || {}).title || '목록 0건')); return { items: [], error: 'HANARO: 분배금 공지 목록 0건' }; }
    // 최신 글이 0건이면 표기가 바뀐 것 — 한 달 전 글로 조용히 대신하지 않도록 1건만 본다(SOL 2026-09-28 교훈).
    const n = notices[0];
    // 고른 글보다 새 '분배' 글이 거르기에서 빠졌으면 제목 모양이 또 바뀐 신호다(막힌 곳으로 남긴다).
    const newer = all.find(x => /분배/.test(x.title) && x.date > n.date && !/변경|정정|중단|해지/.test(x.title));
    _stageLog('hanaro', newer ? 'HANARO 최신 분배 글이 제목 거르기에서 빠짐: ' + newer.title : '');
    const html = UrlFetchApp.fetch(HANARO_BASE + '/customer/notice/' + n.id,
      { headers: { 'User-Agent': 'Mozilla/5.0' }, muteHttpExceptions: true }).getContentText('UTF-8');
    const body = html.slice(Math.max(0, html.indexOf('fr-view')));
    _noteChange('hanaro', body.slice(0, 60000).replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' '), HANARO_BASE + '/customer/notice/' + n.id, String(n.date || '').replace(/-/g, '.'));
    const sched = {}, items = [];
    (body.match(/<tr[^>]*>[\s\S]*?<\/tr>/g) || []).forEach(tr => {
      const c = _rowCells(tr);
      if (c.length < 2) return;
      if (/공시일/.test(c[0])) sched['공시일'] = _mdLabel(c[1]);
      else if (/분배락/.test(c[0])) sched['분배락일'] = _mdLabel(c[1]);
      else if (/기준일/.test(c[0])) sched['기준일'] = _mdLabel(c[1]);       // '지급 기준일' — 지급일보다 먼저 본다
      else if (/지급/.test(c[0])) sched['지급일'] = _mdLabel(c[1]);
      else if (/^[0-9][0-9A-Z]{5}$/.test(c[0]) && c.length >= 3) {
        const amount = Number(c[2].replace(/,/g, ''));
        if (isNaN(amount)) return;
        const rate = parseFloat(c[3]);
        items.push({ name: c[1], ticker: c[0], amount, rate: isNaN(rate) ? null : rate });
      }
    });
    if (!items.length) {
      console.log('HANARO 분배 글 파싱 0건 — 표기 변경 의심: ' + n.title);
      // 표기가 바뀌어 파서가 못 읽으면 엑사원이 본문을 대신 읽는다(2026-11-09, 대조 16/16). 같은 글은 6시간 캐시.
      const ai = _exaoneDistCached('hanaro_' + n.id, () => _hanaroNoticeText(n.id), '월 ');
      if (!ai) { _stageLog('hanaro', 'HANARO 본문 표 0건 + 엑사원 대체도 실패: ' + n.title); return { items: [], error: 'HANARO: 공지 본문 파싱 0건 (' + n.title + ')' }; }
      ai.items.forEach(it => items.push(it));
      Object.assign(sched, ai.schedule);
    }
    const bd = (sched['기준일'] || '').match(/(\d+)일/);
    const cycle = bd && parseInt(bd[1]) <= 20 ? '월중' : '월말';
    items.forEach(it => { it.cycle = cycle; it.sched = Object.assign({}, sched); });
    return { success: true, items, schedule: sched, title: 'HANARO 분배금 (자사 공지 파싱)' };
  } catch(e) {
    return { items: [], error: 'HANARO: ' + e.toString() };
  }
}

// KIWOOM(키움): 공지 본문은 base64 그림뿐이라 못 읽는다. 대신 '분배금 정보' 화면이 쓰는
// 종목별 API(KO03020200PSelectAjax?gcode=)가 기준일·지급일·분배락일·금액·분배율을 JSON 으로 준다.
// 공시되면 바로 들어온다(2026-10-01 확인: 9/28 공시분 9/30 기준이 이미 있었다).
// ⚠️ 서버가 중간 인증서를 안 보낸다(openssl verify error 21) → 인증서 검사를 끈다. 공개 데이터 읽기 전용이다.
const KIWOOM_BASE = 'https://www.kiwoometf.com';
const KIWOOM_OPT = { headers: { 'User-Agent': 'Mozilla/5.0' }, muteHttpExceptions: true, validateHttpsCertificates: false };
function fetchDist_kiwoom() {
  try {
    const list = UrlFetchApp.fetch(KIWOOM_BASE + '/service/report/KO03020000M', KIWOOM_OPT).getContentText('UTF-8');
    const prods = [], seen = {};
    for (const m of list.matchAll(/data-gcode="([0-9A-Z]{6})"\s+data-goodsNm="([^"]*)"/gi)) {
      if (seen[m[1]]) continue;
      seen[m[1]] = 1;
      prods.push({ gcode: m[1], name: m[2].replace(/&amp;/g, '&').trim() });
    }
    if (!prods.length) return { items: [], error: 'KIWOOM: 분배금 정보 종목 목록 0건 — 화면 구조 변경 의심' };
    const res = UrlFetchApp.fetchAll(prods.map(p => Object.assign(
      { url: KIWOOM_BASE + '/service/report/KO03020200PSelectAjax?gcode=' + p.gcode }, KIWOOM_OPT)));
    const ymd = s => { const m = String(s || '').match(/(\d{4})\D?(\d{2})\D?(\d{2})/); return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null; };
    const cutoff = Date.now() - 45 * 86400000;
    const rows = [], latest = {}, prevOf = {};   // prevOf[gcode|회차|월] = 그 회차 금액 (전달 분배금용, API 이력 전체)
    res.forEach((r, i) => {
      let list = [];
      try { list = JSON.parse(r.getContentText('UTF-8')).resultList || []; } catch(e) {}
      list.forEach(x => {
        const d0 = ymd(x.stdDt);
        if (d0) prevOf[prods[i].gcode + '|' + (d0.getDate() <= 20 ? '월중' : '월말') + '|' + (d0.getMonth() + 1)] = Number(String(x.dividendAmt).replace(/,/g, ''));
      });
      list.forEach(x => {
        const d = ymd(x.stdDt);
        if (!d || d.getTime() < cutoff) return;
        const cycle = d.getDate() <= 20 ? '월중' : '월말';
        rows.push({ p: prods[i], x, cycle });
        if (!latest[cycle] || x.stdDt > latest[cycle]) latest[cycle] = x.stdDt;
      });
    });
    const items = [];
    let schedule = {}, newest = '';
    // ⚠️ 키움은 한 달에 월중 회차가 **둘 이상**일 수 있다(2026-09: 9/14 지급분과 9/17 지급분 공지가 따로).
    // 가장 늦은 기준일만 잡으면 앞 회차 종목이 통째로 빠진다 → 그 달의 같은 회차를 모두 담는다.
    // 최신 기준일을 앞에 둔다 — 달력은 운용사·회차마다 첫 종목의 일정 하나만 대표로 찍는다.
    ['월중', '월말'].forEach(cycle => {
      const sd = latest[cycle];
      if (!sd) return;
      const ym = sd.slice(0, 7);
      rows.filter(r => r.cycle === cycle && r.x.stdDt.slice(0, 7) === ym)
        .sort((a, b) => b.x.stdDt.localeCompare(a.x.stdDt))
        .forEach(({ p, x }) => {
        const sched = { '기준일': _mdLabel(x.stdDt), '지급일': _mdLabel(x.payDt || x.cashPayDt), '분배락일': _mdLabel(x.payRockDt) };
        const lock = ymd(x.payRockDt);
        if (lock) {                                     // 공시일 = 분배락 전 영업일(키움 공지 게시일과 일치, 2026-09-28 확인)
          do { lock.setDate(lock.getDate() - 1); } while (_isOffDay(lock));
          sched['공시일'] = (lock.getMonth() + 1) + '월 ' + lock.getDate() + '일';
        }
        const amount = Number(String(x.dividendAmt).replace(/,/g, ''));
        if (isNaN(amount)) return;
        const rate = parseFloat(x.dividendRate);
        const it = { name: p.name, ticker: p.gcode, amount, rate: isNaN(rate) ? null : rate, cycle, sched };
        const sm = ymd(x.stdDt).getMonth() + 1, pv = prevOf[p.gcode + '|' + cycle + '|' + (sm === 1 ? 12 : sm - 1)];
        if (pv != null && !isNaN(pv)) it.prevAmount = pv;
        items.push(it);
        if (x.stdDt > newest) { newest = x.stdDt; schedule = sched; }
      });
    });
    // 지난달 회차도 hist 로 남긴다 — 위는 회차마다 최근 달만 담아서, 10월 월중이 들어오면 9월 월중이 통째로 사라졌다
    // (2026-10-14 공개 페이지 '9월 운용사별 일정' KIWOOM 9월 월중 '공시 전'. 다른 회사는 분배캐시 지난 행이 메우지만
    // KIWOOM 은 10/1 에 붙어 9월 중순 행이 없다).
    rows.filter(r => latest[r.cycle] && r.x.stdDt.slice(0, 7) !== latest[r.cycle].slice(0, 7)).forEach(({ p, x, cycle }) => {
      const amount = Number(String(x.dividendAmt).replace(/,/g, ''));
      if (isNaN(amount)) return;
      const lock = ymd(x.payRockDt), sched = { '기준일': _mdLabel(x.stdDt), '지급일': _mdLabel(x.payDt || x.cashPayDt), '분배락일': _mdLabel(x.payRockDt) };
      if (lock) { do { lock.setDate(lock.getDate() - 1); } while (_isOffDay(lock)); sched['공시일'] = (lock.getMonth() + 1) + '월 ' + lock.getDate() + '일'; }
      const rate = parseFloat(x.dividendRate);
      items.push({ name: p.name, ticker: p.gcode, amount, rate: isNaN(rate) ? null : rate, cycle, sched, hist: true });
    });
    // 종목 API 는 공지보다 늦게 바뀐다(2026-10-13: 10/13 공지가 떴는데 14시에도 9월 값, SEIBRO 도 없음).
    // 그 틈엔 공지 본문 그림(일정·종목표)을 OCR 로 읽어 이번 회차를 채운다.
    const names = {}; prods.forEach(p => names[p.gcode] = p.name);
    const ocr = _kiwoomNoticeOcr(items, names);
    if (ocr && ocr.items.length) {
      // 지난 회차(같은 '월중'이라도 9월분)는 남긴다 — 월별 일정표가 그걸로 그 달을 그린다.
      // 2026-10-13 첫판은 같은 회차를 통째로 지워 '9월 운용사별 일정'의 KIWOOM 9월 월중이 '공시 전'이 됐다(사용자 지적).
      const keep = items.filter(it => !ocr.items.some(o => o.ticker === it.ticker && (it.sched || {})['기준일'] === o.sched['기준일']));
      return { success: true, items: ocr.items.concat(keep), schedule: ocr.sched, title: 'KIWOOM 분배금 (공지 그림 OCR — 종목 API 갱신 전)', _source: 'ocr' };
    }
    if (!items.length) return { items: [], error: 'KIWOOM: 최근 45일 분배 0건 (종목 ' + prods.length + '개 조회)' };
    return { success: true, items: _kwwVsKind(items), schedule, title: 'KIWOOM 분배금 (분배금 정보 API)', _source: 'api' };
  } catch(e) {
    return { items: [], error: 'KIWOOM: ' + e.toString() };
  }
}

// 키움 '분배금 정보' 자료를 같은 기준일의 거래소 공시와 맞춘다. 키움이 손으로 넣는 자료라 틀릴 때가 있다
// (2026-12-30: 물가채KIS 1,273원이 127원으로, 200선물인버스2X 1원은 통째로 빠져 공개 페이지에 그대로 나갔다).
// 빠진 종목은 공시로 넣고, 금액이 다르면 키움이 적은 분배율에 공시 금액이 더 가까울 때만 고친다(정정된 옛 공시로 덮지 않게).
function _kwwVsKind(items) {
  try {
    let navs = null;
    const fixer = _rateFixer('kiwoom'), log = [];
    _kindRounds('kiwoom').forEach(k => {
      const key = Number(k.record.slice(5, 7)) + '-' + Number(k.record.slice(8, 10));
      const cur = items.filter(it => { const b = _mdOfSched((it.sched || {})['기준일']); return b && b.m + '-' + b.d === key; });
      if (!cur.length || cur.length < k.items.length / 2) return;   // 키움이 아직 다 안 올린 회차는 다른 길(_kindFill·_kindSide)이 본다
      k.items.forEach(x => {
        const it = cur.find(y => y.ticker === x.ticker);
        if (!it) {
          const add = Object.assign({}, cur[0], { name: x.name, ticker: x.ticker, amount: x.amount, rate: fixer.rate(x, k.record, k.pay), sched: Object.assign({}, cur[0].sched) });
          delete add.prevAmount;
          items.splice(items.indexOf(cur[cur.length - 1]) + 1, 0, add);
          log.push(x.ticker + ' 빠짐 → ' + x.amount);
        } else if (Number(it.amount) !== Number(x.amount) && it.rate) {
          if (!navs) navs = getNavMap().navs || {};
          const nav = navs[x.ticker], off = a => Math.abs(a / nav * 100 - it.rate);
          if (!nav || off(x.amount) >= off(it.amount)) return;
          log.push(x.ticker + ' ' + it.amount + ' → ' + x.amount);
          it.amount = x.amount;
        }
      });
    });
    fixer.save();
    if (log.length) console.log('KIWOOM 자료를 거래소 공시로 바로잡음: ' + log.join(', '));
  } catch (e) { console.log('KIWOOM 공시 대조 실패: ' + e); }
  return items;
}

// ── 투명 PNG → 흰 바탕 회색조 BMP ── Vision 은 투명 칸을 검정으로 본다(검은 글씨가 사라짐, 2026-11-26 KIWOOM 종목표).
// GAS 엔 그림 라이브러리가 없어 PNG 를 직접 푼다(8비트 RGBA·RGB·회색·팔레트). 투명이 없거나 못 푸는 형식이면 원본 그대로.
function _inflateRaw(src, start) {
  const out = []; let pos = start, bit = 0, cnt = 0;
  const bits = n => { let v = 0; for (let i = 0; i < n; i++) { if (!cnt) { bit = src[pos++]; cnt = 8; } v |= (bit & 1) << i; bit >>= 1; cnt--; } return v; };
  const LB = [3,4,5,6,7,8,9,10,11,13,15,17,19,23,27,31,35,43,51,59,67,83,99,115,131,163,195,227,258], LE = [0,0,0,0,0,0,0,0,1,1,1,1,2,2,2,2,3,3,3,3,4,4,4,4,5,5,5,5,0];
  const DB = [1,2,3,4,5,7,9,13,17,25,33,49,65,97,129,193,257,385,513,769,1025,1537,2049,3073,4097,6145,8193,12289,16385,24577], DE = [0,0,0,0,1,1,2,2,3,3,4,4,5,5,6,6,7,7,8,8,9,9,10,10,11,11,12,12,13,13];
  const build = lens => { const c = new Array(16).fill(0), o = new Array(16).fill(0), sym = []; lens.forEach(l => c[l]++); c[0] = 0;
    for (let i = 1; i < 16; i++) o[i] = o[i - 1] + c[i - 1]; lens.forEach((l, s) => { if (l) sym[o[l]++] = s; }); return { c, sym }; };
  const dec = h => { let code = 0, first = 0, idx = 0; for (let l = 1; l < 16; l++) { code |= bits(1); const k = h.c[l];
    if (code - k < first) return h.sym[idx + code - first]; idx += k; first += k; first <<= 1; code <<= 1; } throw new Error('bad code'); };
  let fin = 0;
  while (!fin) {
    fin = bits(1); const type = bits(2);
    if (type === 0) { cnt = 0; const len = src[pos] | (src[pos + 1] << 8); pos += 4; for (let i = 0; i < len; i++) out.push(src[pos++]); continue; }
    let lit, dist;
    if (type === 1) { const l = []; for (let i = 0; i < 288; i++) l[i] = i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8; lit = build(l); dist = build(new Array(30).fill(5)); }
    else {
      const hl = bits(5) + 257, hd = bits(5) + 1, hc = bits(4) + 4, ord = [16,17,18,0,8,7,9,6,10,5,11,4,12,3,13,2,14,1,15], cl = new Array(19).fill(0);
      for (let i = 0; i < hc; i++) cl[ord[i]] = bits(3);
      const ch = build(cl), ls = [];
      while (ls.length < hl + hd) { const s = dec(ch);
        if (s < 16) ls.push(s); else if (s === 16) { const p = ls[ls.length - 1], r = 3 + bits(2); for (let i = 0; i < r; i++) ls.push(p); }
        else { const r = s === 17 ? 3 + bits(3) : 11 + bits(7); for (let i = 0; i < r; i++) ls.push(0); } }
      lit = build(ls.slice(0, hl)); dist = build(ls.slice(hl));
    }
    for (;;) { const s = dec(lit); if (s < 256) { out.push(s); continue; } if (s === 256) break;
      const len = LB[s - 257] + bits(LE[s - 257]), dsy = dec(dist), d = DB[dsy] + bits(DE[dsy]);
      for (let i = 0, b = out.length - d; i < len; i++) out.push(out[b + i]); }
  }
  return out;
}
function _pngOnWhite(bytes) {
  try {
    const u = bytes.map(b => b & 255);
    if (u[0] !== 137 || u[1] !== 80) return bytes;                          // PNG 아님
    const be = i => ((u[i] << 24) >>> 0) + (u[i + 1] << 16) + (u[i + 2] << 8) + u[i + 3];
    let p = 8, w = 0, h = 0, depth = 0, ct = 0, inter = 0, pal = [], trns = [], idat = [];
    while (p < u.length) { const len = be(p), t = String.fromCharCode(u[p + 4], u[p + 5], u[p + 6], u[p + 7]), d = p + 8;
      if (t === 'IHDR') { w = be(d); h = be(d + 4); depth = u[d + 8]; ct = u[d + 9]; inter = u[d + 12]; }
      else if (t === 'PLTE') pal = u.slice(d, d + len); else if (t === 'tRNS') trns = u.slice(d, d + len);
      else if (t === 'IDAT') for (let i = 0; i < len; i++) idat.push(u[d + i]); else if (t === 'IEND') break;
      p = d + len + 4; }
    const ch = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[ct];
    if (depth !== 8 || !ch || (ct !== 4 && ct !== 6 && !trns.length)) return bytes;   // 투명 없음·못 푸는 형식
    const raw = _inflateRaw(idat, 2), gray = new Uint8Array(w * h);
    // 인터레이스(Adam7)면 7번에 나눠 담긴다(2026-11-26 KIWOOM 그림이 그랬다). 아니면 한 번에 전체.
    const passes = inter ? [[0,0,8,8],[4,0,8,8],[0,4,4,8],[2,0,4,4],[0,2,2,4],[1,0,2,2],[0,1,1,2]] : [[0,0,1,1]];
    let rp = 0;
    passes.forEach(([x0, y0, dx, dy]) => {
    const pw = Math.ceil((w - x0) / dx), ph = Math.ceil((h - y0) / dy);
    if (pw <= 0 || ph <= 0) return;
    const stride = pw * ch;
    let prev = new Array(stride).fill(0);
    for (let py = 0; py < ph; py++) {
      const f = raw[rp], row = raw.slice(rp + 1, rp + 1 + stride); rp += stride + 1;
      const y = y0 + py * dy;
      for (let i = 0; i < stride; i++) { const a = i >= ch ? row[i - ch] : 0, b = prev[i], c = i >= ch ? prev[i - ch] : 0;
        let pr = 0; if (f === 1) pr = a; else if (f === 2) pr = b; else if (f === 3) pr = (a + b) >> 1;
        else if (f === 4) { const q = a + b - c, pa = Math.abs(q - a), pb = Math.abs(q - b), pc = Math.abs(q - c); pr = pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
        row[i] = (row[i] + pr) & 255; }
      for (let px = 0; px < pw; px++) { const o = px * ch, x = x0 + px * dx; let r, g, bl, al = 255;
        if (ct === 6) { r = row[o]; g = row[o + 1]; bl = row[o + 2]; al = row[o + 3]; }
        else if (ct === 2) { r = row[o]; g = row[o + 1]; bl = row[o + 2]; }
        else if (ct === 4) { r = g = bl = row[o]; al = row[o + 1]; }
        else if (ct === 0) { r = g = bl = row[o]; }
        else { const k = row[o]; r = pal[k * 3]; g = pal[k * 3 + 1]; bl = pal[k * 3 + 2]; al = k < trns.length ? trns[k] : 255; }
        const v = (r * 299 + g * 587 + bl * 114) / 1000;
        gray[y * w + x] = Math.round(255 - al * (255 - v) / 255); }
      prev = row;
    }
    });
    // 8비트 회색조 BMP(팔레트 256색) — 압축·체크섬이 없어 만들기 쉽고 Vision 이 읽는다.
    const rs = (w + 3) & ~3, off = 54 + 1024, size = off + rs * h, out = new Array(size).fill(0);
    const le = (i, v, n) => { for (let k = 0; k < n; k++) out[i + k] = (v >>> (8 * k)) & 255; };
    out[0] = 66; out[1] = 77; le(2, size, 4); le(10, off, 4); le(14, 40, 4); le(18, w, 4); le(22, h, 4); le(26, 1, 2); le(28, 8, 2);
    le(34, rs * h, 4); le(46, 256, 4);
    for (let i = 0; i < 256; i++) { out[54 + i * 4] = out[55 + i * 4] = out[56 + i * 4] = i; }
    for (let y = 0; y < h; y++) { const dst = off + (h - 1 - y) * rs; for (let x = 0; x < w; x++) out[dst + x] = gray[y * w + x]; }
    return out.map(b => b > 127 ? b - 256 : b);
  } catch (e) { console.log('PNG 펴기 실패 ' + e); return bytes; }
}

// 키움 목록에 없는 새 종목은 코드를 그림 글자로만 아는데, 다섯째 글자를 숫자로 잘못 읽는다
// (2026-12-28: 0207Z0 → 020720, 0247S0 → 024750). 같은 기준일 거래소 공시에서 그 자리만 다르고 금액이 같은 종목이 딱 하나면 그 코드·이름을 쓴다.
function _kwwFixCodes(codes, amts, names, kind) {
  return codes.map((c, i) => {
    if (names[c]) return c;
    let k = kind.find(x => x.ticker === c);
    if (!k) {
      const cand = kind.filter(x => codes.indexOf(x.ticker) < 0 && x.ticker.slice(0, 4) === c.slice(0, 4) && x.ticker.slice(5) === c.slice(5)
        && Number(x.amount) === amts[i]);
      if (cand.length === 1) k = cand[0];
    }
    if (!k) return c;
    names[k.ticker] = k.name;
    return k.ticker;
  });
}
// 분배율. OCR 이 '1.18%' 를 '1. 18%' 로 띄워 읽으면 하나가 빠져 38종목 분배율이 전부 비었다(2026-12-28).
function _kwwRates(flat) {
  return [...flat.matchAll(/(\d+)\.\s?(\d+)\s*%/g)].map(m => parseFloat(m[1] + '.' + m[2]));
}

// 주당분배금. OCR 이 '1,711원' 의 '원' 을 빠뜨리면 금액이 하나 모자라 공지 전체를 버렸다(2026-12-29: 종목 39 · 금액 38).
// '원' 이 없어도 바로 뒤가 분배율이면 금액으로 본다. 종목명 끝 숫자(TOP10)는 앞이 빈칸이 아니라 안 걸린다.
function _kwwAmts(flat) {
  return [...flat.matchAll(/([\d,]+)\s*원|(?<![0-9A-Za-z가-힣.,])(\d[\d,]*)(?=\s+\d{1,2}\.\s?\d+\s*%)/g)].map(m => Number((m[1] || m[2]).replace(/,/g, '')));
}

// KIWOOM 최신 '분배금 지급 안내' 공지가 종목 API 보다 새로우면 본문 그림 2장을 OCR 한다.
// 그림 ①: '대상자: 2026년 10월 13일 … 매수한 투자자' · '분배금 지급 예정일: 2026년 10월 19일' · 종목코드/주당분배금/분배율 표.
// 분배락 = 매수기준일 다음 영업일, 기준일 = 그다음 영업일(키움 일정 그림과 같다, 2026-10-13 확인).
function _kiwoomNoticeOcr(apiItems, names) {
  try {
    const html = UrlFetchApp.fetch(KIWOOM_BASE + '/service/notice/KO05020101T', KIWOOM_OPT).getContentText('UTF-8');
    let n = null;
    for (const m of html.matchAll(/fnDetail\('(\d+)'\);">([\s\S]*?)<\/a>\s*<\/td>\s*<td>([\d.]+)<\/td>/g)) {
      const title = m[2].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
      if (/분배금\s*지급\s*안내/.test(title)) { n = { no: m[1], title, date: m[3] }; break; }
    }
    if (!n) return null;
    const nd = n.date.match(/(\d{4})\.(\d{2})\.(\d{2})/); if (!nd) return null;
    const noticeDay = new Date(+nd[1], +nd[2] - 1, +nd[3]);
    const md = t => { const m = String(t || '').match(/(\d{1,2})\s*월\s*(\d{1,2})\s*일/); return m ? new Date(noticeDay.getFullYear(), +m[1] - 1, +m[2]) : null; };
    const newestApi = (apiItems || []).map(it => md((it.sched || {})['공시일'])).filter(Boolean).sort((a, b) => b - a)[0];
    if (newestApi && newestApi >= noticeDay) { _stageLog('kiwoom', ''); return null; }        // API 가 이미 이 공지 회차를 갖고 있다
    const page = UrlFetchApp.fetch(KIWOOM_BASE + '/service/notice/KO05020102T?noticeNo=' + n.no, KIWOOM_OPT).getContentText('UTF-8');
    const imgs = [...page.matchAll(/src="data:image\/[a-z]+;base64,([^"]+)"/g)].map(m => m[1]);
    // 2026-11-26 공지는 base64 그림이 일정표 1장뿐이었다 — 종목표가 주소로 건 그림일 수 있어 그것도 읽는다.
    const urlImgs = [...page.matchAll(/<img[^>]+src="(?!data:)([^"]+)"/gi)].map(m => m[1].replace(/&amp;/g, '&'))
      .filter(u => /\/upload\//i.test(u))   // 본문 첨부 그림만(페이스북 추적·배너 그림 제외)
      .map(u => /^https?:/.test(u) ? u : KIWOOM_BASE + (u.charAt(0) === '/' ? '' : '/') + u);
    console.log('KIWOOM 공지 그림: base64 ' + imgs.length + ' · 주소 ' + urlImgs.length + (urlImgs.length ? ' (' + urlImgs.slice(0, 4).join(' , ') + ')' : ''));
    if (!imgs.length && !urlImgs.length) { _stageLog('kiwoom', 'KIWOOM OCR: 공지 그림 없음 ' + n.no); return null; }
    // 투명 PNG 는 흰 바탕으로 편 뒤 읽는다(_pngOnWhite) — 2026-11-26 종목표 그림이 투명 바탕+검은 글씨라
    // Vision 엔 검은 바탕에 검은 글씨로 보여 흰 제목 62자만 읽혔다.
    const text = imgs.map((b, i) => _ocrBytes(_pngOnWhite(Utilities.base64Decode(b)), 'ocr_kww_' + n.no + '_' + i))
      .concat(urlImgs.slice(0, 4).map((u, i) => { try { const r = UrlFetchApp.fetch(u, KIWOOM_OPT);
        const t = r.getResponseCode() === 200 ? _ocrBytes(_pngOnWhite(r.getBlob().getBytes()), 'ocr_kwuw_' + n.no + '_' + i) : '';
        console.log('KIWOOM 첨부 그림 ' + i + ': HTTP ' + r.getResponseCode() + ' · ' + r.getBlob().getBytes().length + 'B · 글자 ' + String(t || '').length
          + ' — ' + String(t || '').replace(/\s+/g, ' ').slice(0, 300));
        return t || ''; } catch (e) { console.log('KIWOOM 첨부 그림 실패 ' + e); return ''; } }))
      .join('\n');
    if (!text) { _stageLog('kiwoom', 'KIWOOM OCR: 글자 0 (' + _ocrDbg + ')'); return null; }
    const flat = text.replace(/\s+/g, ' ');
    _noteChange('kiwoom', flat, ISSUER_NOTICE_URL.kiwoom || '', String(n.date || '').replace(/-/g, '.'));
    let buy = (flat.match(/대상자\s*[:：]?\s*\d{4}\s*년\s*(\d{1,2})\s*월\s*(\d{1,2})\s*일/) || []);
    let pay = (flat.match(/지급\s*예정일\s*[:：]?\s*\d{4}\s*년\s*(\d{1,2})\s*월\s*(\d{1,2})\s*일/) || []);
    // 2026-11-26 그림이 '일자·구분·내용' 일정표로 바뀌어 '대상자:' 줄을 못 찾았다(달력에 11월 월말이 안 뜸).
    // 지급일은 제목 '(2026년 12월 02일 지급 예정)'에, 매수기준일은 표의 첫 날짜(= 공지일 이후 가장 이른 날짜)로 잡는다.
    if (!pay[1]) pay = (n.title.match(/(\d{1,2})\s*월\s*(\d{1,2})\s*일\s*지급/) || []);
    if (!buy[1]) {
      const ds = [...flat.matchAll(/\d{4}\s*년\s*(\d{1,2})\s*월\s*(\d{1,2})\s*일/g)]
        .map(m => ({ m: m, d: new Date(noticeDay.getFullYear(), +m[1] - 1, +m[2]) }))
        .filter(x => x.d >= noticeDay && x.d - noticeDay <= 7 * 864e5).sort((a, b) => a.d - b.d);
      if (ds.length) buy = ds[0].m;
    }
    if (!buy[1] || !pay[1]) { _stageLog('kiwoom', 'KIWOOM OCR: 날짜 못 찾음 — ' + flat.slice(0, 600)); return null; }
    const nb = d => { const x = new Date(d); do { x.setDate(x.getDate() + 1); } while (_isOffDay(x)); return x; };
    const buyD = new Date(noticeDay.getFullYear(), +buy[1] - 1, +buy[2]), lockD = nb(buyD), baseD = nb(lockD);
    const lab = d => (d.getMonth() + 1) + '월 ' + d.getDate() + '일';
    const sched = { '공시일': lab(noticeDay), '분배락일': lab(lockD), '기준일': lab(baseD), '지급일': +pay[1] + '월 ' + +pay[2] + '일' };
    const cycle = baseD.getDate() <= 20 ? '월중' : '월말';
    // 종목코드는 키움 목록에 있는 것만, OCR 이 0↔O·1↔I 를 헷갈려도 찾게(2026-10-13 첫 실행: 3개 중 1개를 놓쳤다). 글 순서대로.
    const fuzzy = c => new RegExp('(^|[^0-9A-Z])' + c.split('').map(ch => ch === '0' ? '[0OoQD]' : ch === '1' ? '[1Il|]' : ch === 'O' ? '[0O]' : ch).join('') + '(?![0-9A-Z])');
    let codes = Object.keys(names).map(c => { const m = flat.match(fuzzy(c)); return m ? { c, at: m.index } : null; })
                    .filter(Boolean).sort((a, b) => a.at - b.at).map(x => x.c);
    const amts = _kwwAmts(flat);
    // 키움 '분배금 정보' 목록에 아직 없는 새 종목이 표에 있으면 개수가 어긋난다(2026-11-26 13 vs 14).
    // 그땐 표('종목코드' 뒤)의 6자리 코드를 글 순서대로 직접 읽는다 — OCR 이 0 을 O·Q·D 로 읽은 것은 바로잡는다.
    if (codes.length !== amts.length && flat.indexOf('종목코드') >= 0) {
      const fix = s => s.split('').map((ch, i) => i !== 4 && /[OQD]/.test(ch) ? '0' : ch).join('');   // 글자는 다섯째 자리에만 온다(0198A0)
      // OCR 이 코드를 둘로 쪼갠다('471460' → '47 1460', 2026-11-26) — 합쳐서 6자리가 되면 붙인다.
      const tbl = flat.slice(flat.indexOf('종목코드')).replace(/(?<![0-9A-Za-z.])(\d{1,5}) (\d{1,5})(?![0-9A-Za-z원%.])/g, (m, a, b) => a.length + b.length === 6 ? a + b : m);
      const direct = [...tbl.matchAll(/(?<![0-9A-Za-z])([0-9OQD][0-9A-Z]{4}[0-9O])(?![0-9A-Za-z])/g)]
        .map(m => fix(m[1])).filter((c, i, a) => /\d/.test(c.slice(1)) && a.indexOf(c) === i);
      console.log('KIWOOM 표 코드 직접 읽기: ' + direct.length + '개 (목록 대조 ' + codes.length + ') ' + direct.join(',')
        + ' | 표 글: ' + flat.slice(flat.indexOf('종목코드'), flat.indexOf('종목코드') + 900));
      if (direct.length === amts.length) {
        const std = Utilities.formatDate(baseD, 'Asia/Seoul', 'yyyyMMdd');
        const kr = direct.every(c => names[c]) ? null : _kindRounds('kiwoom').find(k => k.std === std);
        codes = _kwwFixCodes(direct, amts, names, (kr && kr.items) || []);
        codes.forEach(c => { if (!names[c]) names[c] = 'KIWOOM ' + c; });
      }
    }
    const rates = _kwwRates(flat);
    // 2026-11-26 공지는 그림이 일정표뿐이라 종목·금액이 글(HTML 표)로 있을 수 있다 — 그 표를 먼저 본다.
    if (!codes.length) {
      const tItems = [];
      (page.match(/<tr[^>]*>[\s\S]*?<\/tr>/g) || []).forEach(tr => {
        const c = _rowCells(tr), ci = c.findIndex(x => names[x.trim()]);
        if (ci < 0) return;
        const nums = c.slice(ci + 1).map(x => x.replace(/[,원\s]/g, '')).filter(x => /^\d+(\.\d+)?%?$/.test(x));
        const amt = nums.find(x => /^\d+$/.test(x)), rt = nums.find(x => /\./.test(x));
        if (amt) tItems.push({ name: names[c[ci].trim()], ticker: c[ci].trim(), amount: Number(amt), rate: rt ? parseFloat(rt) : null,
                               cycle: cycle, sched: Object.assign({}, sched), ocr: true });
      });
      console.log('KIWOOM 공지 글 표: tr ' + ((page.match(/<tr/g) || []).length) + ' · 그림 ' + imgs.length + ' · 첨부 ' + ((page.match(/\.(xlsx?|pdf|hwp)\b/gi) || []).length) + ' · 종목 ' + tItems.length);
      if (tItems.length) { _stageLog('kiwoom', ''); console.log('KIWOOM 공지 표: ' + n.title + ' → ' + tItems.length + '종목 ' + JSON.stringify(sched)); return { items: tItems, sched: sched, cycle: cycle }; }
    }
    if (!codes.length || codes.length !== amts.length) { _stageLog('kiwoom', 'KIWOOM OCR: 종목 ' + codes.length + ' · 금액 ' + amts.length + ' 개수 안 맞음 — ' + flat.slice(0, 400)); return null; }
    const items = codes.map((c, i) => ({ name: names[c], ticker: c, amount: amts[i], rate: rates.length === codes.length ? rates[i] : null,
                                         cycle: cycle, sched: Object.assign({}, sched), ocr: true }));
    _stageLog('kiwoom', ''); console.log('KIWOOM OCR: ' + n.title + ' → ' + items.length + '종목 ' + JSON.stringify(sched));
    return { items: items, sched: sched, cycle: cycle };
  } catch (e) { _stageLog('kiwoom', 'KIWOOM OCR 실패 ' + e); return null; }
}

// ===== 알림 엔진 =====
// 시트: '알림로그'(이력 누적), '_파서메타'(직전 상태 저장→변경 감지)
const ALERT_SHEET_ID = '1iNlOU1YBRyJ6redmVoLDE4q6VfnWqL22s32IQHdSKN8';

function _getOrCreateSheet(name, headers) {
  // ⚠️ openById 를 여기서 또 부르면 안 된다. ALERT_SHEET_ID 는 SHEET_ID 와 **같은 시트**인데
  // getSheet 의 _ss 캐시를 안 타서, 실행마다 같은 시트를 한 번 더 여는 값(수백ms~초)을 그대로 냈다.
  // getBootstrap 은 getAlerts 때문에 매번 이 비용을 물었다(2026-09-12 로딩 지연 조사).
  if (!_ss) _ss = SpreadsheetApp.openById(ALERT_SHEET_ID);
  const ss = _ss;
  let sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    if (headers) sh.appendRow(headers);
  }
  return sh;
}

// 공시일 문자열에서 '월' 숫자만 추출 ('7월 28일'→7, '7/29'→7, '2026-07-28'→7). 못 찾으면 0.
function _pubMonth(g) {
  g = String(g || '');
  let m = g.match(/(\d{1,2})\s*월/); if (m) return parseInt(m[1], 10);
  m = g.match(/(\d{1,2})\/\d{1,2}/); if (m) return parseInt(m[1], 10);
  m = g.match(/\d{4}[.\-\/](\d{1,2})[.\-\/]\d{1,2}/); if (m) return parseInt(m[1], 10);
  return 0;
}

// 공시일 표기를 '7월 29일' 한글 형식으로 통일.
// TIGER처럼 '7/29' 숫자형은 시트에 저장하면 날짜값으로 자동변환돼, 다음 회차 비교(fp!==prev)가 매번
// 어긋나 중복 알림이 발송됨. 저장·비교 전에 이 형식으로 맞춰 왕복을 안정화한다. Date로 읽힌 값도 여기서 복원.
function _normPubDate(v) {
  if (!v) return '';
  if (v instanceof Date) return Utilities.formatDate(v, 'Asia/Seoul', 'M월 d일');
  const s = String(v).trim();
  let mo, day, m;
  if (m = s.match(/(\d{1,2})\s*월\s*(\d{1,2})/))                    { mo = m[1]; day = m[2]; } // 7월 28일
  else if (m = s.match(/(\d{4})[.\-\/](\d{1,2})[.\-\/](\d{1,2})/))  { mo = m[2]; day = m[3]; } // 2026-07-28
  else if (m = s.match(/(\d{1,2})[.\-\/](\d{1,2})/))               { mo = m[1]; day = m[2]; } // 7/29
  else return s;
  return parseInt(mo, 10) + '월 ' + parseInt(day, 10) + '일';
}

// 운용사별 현재 파싱 상태의 "지문" 생성 (변경 감지용)
// 공시일·회차는 최상위 schedule(월중/지난달로 stale할 수 있음) 대신 '현재 회차(월중/월말)+이번 달' 종목들의
// sched.공시일에서 뽑는다. → 월말엔 이번 달 월말 공시일만, 지난달 잔여·다른 회차는 자동으로 걸러진다.
function _fingerprint(source, result) {
  const items = (result && result.items) || [];
  const sched = (result && result.schedule) || {};
  const curCycle = currentCycleKey().slice(-1) === '말' ? '월말' : '월중';
  const curMonth = parseInt(Utilities.formatDate(new Date(), 'Asia/Seoul', 'M'), 10);
  const cnt = {};
  items.forEach(it => {
    if (it.cycle !== curCycle || it._side) return;
    const g = (it.sched && it.sched['공시일']) || '';
    if (g && _pubMonth(g) === curMonth) cnt[g] = (cnt[g] || 0) + 1;
  });
  let pubDate = '', best = 0;
  Object.keys(cnt).forEach(g => { if (cnt[g] > best) { best = cnt[g]; pubDate = g; } }); // 최빈 공시일
  // 이번 회차 내용의 지문. 운용사가 **이미 올린 공지를 수정**했는지 보려고 쓴다.
  // 종목명+금액+지급일만 본다 — 파서가 OCR/텍스트를 오가며 흔들리는 부분(항목 순서, 공백,
  // 회차 미상 건수)은 빼야 '수정'이 아닌데 수정으로 잡히지 않는다.
  const sig = items.filter(it => it.cycle === curCycle && !it.hist && !it._side)
    .map(it => [(it.ticker || it.name || ''), (it.amount == null ? '' : it.amount),
                ((it.sched || {})['지급일'] || '')].join('|'))
    .sort().join(';');
  let contentHash = '';
  try {
    contentHash = Utilities.base64Encode(
      Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, sig)).slice(0, 12);
  } catch(e) {}

  return {
    source: (result && result._source) || (source === 'sol' ? 'api' : 'page'),
    isOcr: !!(result && (result._usedOcr || (sched && sched._ocr))),
    itemCount: items.length,
    cycles: pubDate ? curCycle : '',
    pubDate: _normPubDate(pubDate),
    contentHash: contentHash,
    hasItems: items.length > 0,
    error: (result && result.error) || ''
  };
}

// 알림 1건 추가 (중복 방지: 같은 운용사+종류+메시지가 최근 있으면 skip)
// oncePerDay=true 면 **메시지가 달라도** 같은 날 같은 운용사·같은 종류면 막는다.
// 왜: 파싱경고 메시지엔 건수가 들어간다(`ACE 회차 미상 4건`). OCR 결과가 실행마다 흔들리면
// 4건→3건→5건으로 문구가 바뀌어 '완전 일치' 중복 체크를 매번 빠져나갔고, 30분마다 같은 성격의
// 카톡이 왔다(2026-09-12 사용자 보고: "이전 메세지가 계속 오는거야").
function _addAlert(sheet, source, kind, message, level, oncePerDay) {
  const now = Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd HH:mm');
  const today = now.slice(0, 10);
  // 최근 50행 내 중복 체크
  const last = sheet.getLastRow();
  if (last > 1) {
    const start = Math.max(2, last - 49);
    // 6열까지 읽는다. 예전엔 5열만 읽어 r[5](상태)가 항상 undefined였고, 그래서
    // "확인 처리한 알림은 다시 알릴 수 있다"는 의도가 작동하지 않았다(항상 true로 통과).
    const rows = sheet.getRange(start, 1, last - start + 1, 6).getValues();
    for (const r of rows) {
      if (r[1] !== source || r[2] !== kind || r[5] === '확인') continue;
      if (r[3] === message) return false;                                   // 완전히 같은 알림
      // 시트가 '시각' 칸을 날짜로 바꿔 저장하므로 Date 면 다시 글자로 맞춘다(2026-11-23: 문자열로만 비교해
      // 'Mon Nov 23' ≠ '2026-11-23' → 하루 한 번 장치가 안 먹어 KODEX 회차 미상 4→52→76건이 세 번 왔다).
      const d0 = r[0] instanceof Date ? Utilities.formatDate(r[0], 'Asia/Seoul', 'yyyy-MM-dd') : String(r[0] || '').slice(0, 10);
      if (oncePerDay && d0 === today) return false;  // 오늘 같은 종류를 이미 냈다
    }
  }
  sheet.appendRow([now, source, kind, message, level || '정보', '신규']);
  return true; // 새로 추가됨 → 호출부에서 카톡 발송 판단에 사용
}

// 대체 자료 연속 횟수 → {state:'n,ok,sent', via, send}. n=연속 대체, ok=연속 원본, sent=이번 구간에 이미 알림.
// 뉴스(result.fallback)는 checkAndLogAlerts 가 따로 알리므로 여기선 세지 않는다. 시험 node tools/test_kind_fill.js
function _fbStep(prev, result) {
  const via = result.fallback ? '' : (result._kindSched ? '거래소 공시 날짜'
    : ({ kind: '거래소 공시', seibro: '예탁결제원 자료', blog: '운용사 블로그', news: '뉴스 기사' })[result._fallback] || '');
  let [n, ok, sent] = String(prev || '0,0,0').split(',').map(Number);
  if (via) { n++; ok = 0; } else { ok++; n = 0; if (ok >= 2) sent = 0; }
  const send = !!via && n >= 2 && !sent;
  return { state: [Math.min(n, 9), Math.min(ok, 9), send ? 1 : sent].join(','), via: via, send: send };
}

// ── 분배 날짜 오독 점검 ─────────────────────────────────────────────
// 2026-12-28 ACE 공지 그림의 비고를 기준일로 읽어 71종목이 1/4(원본 12/30)로 나갔다. 날짜가 '있기만' 하면 통과하던 틈.
// 거래소 공시(rounds = _kindRounds)에 있는 종목은 공시와, 없으면 계산한 날짜와 맞춘다. 시험 node tools/test_date_odd.js
// 지급일 = 기준일 + 영업일 며칠. [이 기준일부터, 며칠] — 없는 운용사는 2일.
// ⚠️ 화면의 지급일 표(portfolio.html·dist_notice.html distPlanner 의 t1)와 같은 내용이다. 앞당기는 운용사가 나오면 셋을 같이 고친다.
const PAY_T1_FROM = { sol: '2000-01-01', kodex: '2026-12-30', tiger: '2026-12-30', ace: '2026-12-30', rise: '2027-01-15' };
// → [{mark, text}] 회차·공시일·읽은 날짜가 같은 종목끼리 한 줄. 빈칸은 위 '일정 빠짐' 알림 몫이라 보지 않는다.
function _dateOdd(source, items, rounds, today) {
  const DAY = 86400000, p2 = n => ('0' + n).slice(-2);
  const key = d => d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate());
  const at = k => { const a = k.split('-').map(Number); return new Date(a[0], a[1] - 1, a[2]); };
  const md = k => Number(k.slice(5, 7)) + '/' + Number(k.slice(8));
  // '12월 30일'·'12/30' → 'yyyy-mm-dd'. 연도는 ref 에서 가장 가까운 해(12월 기준일의 1월 지급일은 다음 해)
  const read = (v, ref) => {
    const m = String(v || '').match(/(\d{1,2})\D+(\d{1,2})/);
    if (!m) return '';
    return key([-1, 0, 1].map(y => new Date(ref.getFullYear() + y, m[1] - 1, Number(m[2])))
      .sort((a, b) => Math.abs(a - ref) - Math.abs(b - ref))[0]);
  };
  const near = (list, k) => list.sort((a, b) => Math.abs(at(a) - at(k)) - Math.abs(at(b) - at(k)))[0];
  const by = {};
  (items || []).forEach(it => {
    const c = it.sched || {};
    if (it.hist || it._side || (it.cycle !== '월중' && it.cycle !== '월말') || !c['기준일'] || !c['지급일']) return;
    const rec = read(c['기준일'], today), pay = rec && read(c['지급일'], at(rec));
    if (!rec || !pay) return;
    let okRec, okPay, why;
    // ponytail: 같은 기준일에 지급일이 다른 공시가 둘이면 _kindRounds 가 첫 지급일로 합친다. 지금까지 없었다 — 생기면 종목별 지급일을 싣는다.
    const ks = (rounds || []).filter(k => Math.abs(at(k.record) - at(rec)) <= 7.5 * DAY && k.items.some(x => x.ticker === it.ticker));
    if (ks.length) {
      okRec = near(ks.map(k => k.record), rec);
      okPay = ks.find(k => k.record === okRec).pay;
      why = '거래소 공시';
    } else {
      const d = at(rec), y = d.getFullYear(), m = d.getMonth();
      if (it.cycle === '월중' && d.getDate() <= 10) return;   // RISE·KIWOOM·ACE 월초 회차 — 규칙이 없어 공시를 기다린다
      const mk = (f, i, day) => { const b = new Date(y, m + i, 1), r = f(b.getFullYear(), b.getMonth() + 1, day); return b.getFullYear() + '-' + p2(r.m) + '-' + p2(r.d); };
      // 월말이 1/4 처럼 다음 달로 넘어가 읽히기도 하므로 앞뒤 달에서 가장 가까운 것
      okRec = near([-1, 0, 1].map(i => it.cycle === '월말' ? mk(lastBizDay, i) : mk(onOrPrevBizDay, i, 15)), rec);
      const from = PAY_T1_FROM[source], e = at(okRec);
      for (let n = from && okRec >= from ? 1 : 2; n > 0; ) { e.setDate(e.getDate() + 1); if (!_isOffDay(e)) n--; }
      okPay = key(e);
      why = '계산';
    }
    if (rec === okRec && pay === okPay) return;
    const mark = [it.cycle, c['공시일'] || '', md(rec), md(pay)].join('|'), g = by[mark] || (by[mark] = { n: 0 });
    g.n++;
    if (!g.why || (g.why === '계산' && why !== '계산')) Object.assign(g, { why: why, cycle: it.cycle, rec: rec, pay: pay, okRec: okRec, okPay: okPay });
  });
  return Object.keys(by).map(mark => {
    const g = by[mark];
    return { mark: mark, text: source.toUpperCase() + ' ' + g.cycle + ' ' + g.n + '종목 날짜 의심 — '
      + [['기준일', g.rec, g.okRec], ['지급일', g.pay, g.okPay]].filter(x => x[1] !== x[2])
        .map(x => x[0] + ' 읽음 ' + md(x[1]) + ', ' + g.why + ' ' + md(x[2])).join(' · ') };
  });
}
// 이미 알린 표식(prev, JSON) → 새로 보낼 것과 다음에 저장할 표식. 지금 걸린 것은 다 남기고 옛것은 합쳐 10개까지.
function _dateOddStep(prev, odds) {
  let old = [];
  try { old = JSON.parse(prev || '[]'); } catch (e) {}
  const now = odds.map(o => o.mark);
  return { send: odds.filter(o => old.indexOf(o.mark) < 0),
    state: JSON.stringify(now.concat(old.filter(m => now.indexOf(m) < 0)).slice(0, Math.max(10, now.length))) };
}

// 6개 운용사 파싱 후 알림 감지·생성 (getDistribution 호출하며 비교)
// ── 회차 정체 감시 ──────────────────────────────────────────────────
// ⛔ **기존 감시는 전부 '파싱이 됐나'만 본다. 엉뚱한 회차를 멀쩡히 파싱해 오면 아무도 모른다.**
// 2026-09-23 PLUS 월말 공지가 제목 이스케이프 변화(`(월말)` → `&amp;#40;월말&amp;#41;`)로 통째로
// 탈락했는데, 월중 17건이 **정상 파싱**됐기 때문에 0건 경고도·구조변경 경고도·신선도 배너도
// 울리지 않았다. 결국 사용자가 직접 보고 알려줘야 했다("일일이 내가 확인해서 알려줘야 하냐").
// → **지난달 같은 회차를 낸 운용사가 이번 달 같은 회차를 아직 안 냈으면** 알린다.
//    애초에 월말을 안 내는 운용사는 지난달에도 없으니 헛알림이 안 난다 — 스스로 기준을 잡는다.
function _alertStaleCycle(logSheet, kakaoMsgs) {
  const need = currentCycleKey();                           // 예: '2026-09-말'
  const m = String(need).match(/^(\d{4})-(\d{2})-(중|말)$/);
  if (!m) return;
  const day = parseInt(Utilities.formatDate(new Date(), 'Asia/Seoul', 'd'), 10);
  // 공시가 아직 안 나올 시기엔 보지 않는다(월중 공시는 10~14일, 월말 공시는 23~26일에 몰린다).
  if (m[3] === '중' ? day < 16 : day < 26) return;
  let y = parseInt(m[1], 10), mo = parseInt(m[2], 10) - 1;
  if (mo === 0) { mo = 12; y -= 1; }
  const prevKey = y + '-' + ('0' + mo).slice(-2) + '-' + m[3];   // 지난달 같은 회차

  const rows = _distCacheSheet().getDataRange().getValues();
  const have = {};
  for (let i = 1; i < rows.length; i++) {
    const s = String(rows[i][0] || '');
    if (s) (have[s] = have[s] || {})[String(rows[i][3] || '')] = 1;
  }
  const SRC_LABEL = { kodex:'KODEX', tiger:'TIGER', ace:'ACE', rise:'RISE', plus:'PLUS', sol:'SOL', hanaro:'HANARO', kiwoom:'KIWOOM' };
  Object.keys(SRC_LABEL).forEach(s => {
    const h = have[s] || {};
    if (!h[prevKey] || h[need]) return;      // 지난달에도 없던 회차거나, 이번 회차가 이미 들어왔다
    if (_addAlert(logSheet, SRC_LABEL[s], '회차정체',
        SRC_LABEL[s] + ' ' + need + ' 회차가 아직 없다 (지난달 ' + prevKey + ' 은 있었다)'
        + ' — 공지는 떴는데 파서가 놓쳤을 수 있다. 운용사 공지목록을 직접 확인할 것.',
        '중요', true))
      kakaoMsgs.push('🚨 ' + SRC_LABEL[s] + ' ' + need + ' 회차 누락 — 파서 점검');
  });
}

// 게시판 최신 '분배금' 글 날짜가 지난번 읽은 공시일과 다른 운용사를 앞에 세운다(순서만 바꾼다).
// 고정 순서로 돌면 6분 한도에 잘릴 때 늘 뒤쪽(SOL·HANARO·KIWOOM)이 빠졌다 — 2026-12-28 HANARO 공지가 1시간 늦게 들어와
// 공개 화면에 '공지는 있는데 종목 없음'이 떴다. 시험 node tools/test_notice_order.js
function _newNoticeFirst(ids, listOf, pubOf) {
  const isNew = {};
  ids.forEach(s => {
    const n = listOf(s).filter(x => /분배금/.test(x.title || '') && !/변경|정정|앞당|상장폐지/.test(x.title || ''))
      .map(x => String(x.date || '').match(/(\d{4})\D(\d{1,2})\D(\d{1,2})/)).filter(Boolean)
      .sort((a, b) => (b[1] * 1e4 + b[2] * 100 + +b[3]) - (a[1] * 1e4 + a[2] * 100 + +a[3]))[0];
    const p = String(pubOf(s) || '').match(/(\d{1,2})\D+(\d{1,2})\D*$/);
    isNew[s] = !!n && (!p || +n[2] !== +p[1] || +n[3] !== +p[2]);
  });
  return ids.filter(s => isNew[s]).concat(ids.filter(s => !isNew[s]));
}
function checkAndLogAlerts() {
  const logSheet = _getOrCreateSheet('알림로그', ['시각','운용사','종류','메시지','중요도','상태']);
  const metaSheet = _getOrCreateSheet('_파서메타', ['운용사','source','isOcr','itemCount','cycles','pubDate','updated','contentHash']);
  // 기존 7열 시트에 contentHash 열을 보강한다(헤더는 시트를 새로 만들 때만 써지므로).
  if (metaSheet.getRange(1, 8).getValue() !== 'contentHash') metaSheet.getRange(1, 8).setValue('contentHash');

  // 직전 메타 로드
  const metaRows = metaSheet.getLastRow() > 1 ? metaSheet.getRange(2,1,metaSheet.getLastRow()-1,8).getValues() : [];
  const prevMeta = {};
  metaRows.forEach(r => { prevMeta[r[0]] = { source:r[1], isOcr:r[2]===true||r[2]==='TRUE'||r[2]===true, itemCount:r[3], cycles:r[4], pubDate:_normPubDate(r[5]), updated:r[6], contentHash:String(r[7]||'') }; });

  const SRC_LABEL = { kodex:'KODEX', tiger:'TIGER', ace:'ACE', rise:'RISE', plus:'PLUS', sol:'SOL', hanaro:'HANARO', kiwoom:'KIWOOM' };
  const newMeta = [];
  const kakaoMsgs = [];  // 이번 실행에서 새로 감지된 공지 → 카톡 발송용
  const dateOddState = {};   // 날짜 의심 표식 — 알림이 접수됐을 때만 저장

  const noticeCache = CacheService.getScriptCache();
  _newNoticeFirst(['kodex','tiger','ace','rise','plus','sol','hanaro','kiwoom'],
    src => { try { return (JSON.parse(noticeCache.get('notices_v2_' + src) || '{}').items) || []; } catch (e) { return []; } },
    src => (prevMeta[src] || {}).pubDate
  ).forEach(source => {
    let result;
    try { result = getDistribution(source, true); } catch(e) { result = { items:[], error:e.toString() }; }
    const fp = _fingerprint(source, result);
    const label = SRC_LABEL[source];
    const prev = prevMeta[source];

    // 1) 파싱 경고 — 실패·이상은 로그뿐 아니라 카톡으로도 즉시 알림(새로 감지된 것만: _addAlert가 true 반환할 때).
    // 0건은 **두 번 연속**(30분 간격 실행)일 때만 알린다. 운용사 사이트가 한 번 응답을 안 줘도 바로 '⚠️ 파싱 0건'
    // 달력 알림이 갔다 — 다음 실행에선 멀쩡했다(2026-10-12 18:13 ACE). 진짜 고장이면 30분 늦게 알 뿐이다.
    const zp = PropertiesService.getScriptProperties(), zk = 'zeroRun_' + source;
    const zeroRuns = fp.hasItems ? 0 : (Number(zp.getProperty(zk)) || 0) + 1;
    zp.setProperty(zk, String(zeroRuns));
    if (!fp.hasItems) {
      if (zeroRuns >= 2 && _addAlert(logSheet, label, '파싱경고', `${label} 종목 0건 — 파싱 실패 또는 공지 없음`, '경고'))
        kakaoMsgs.push(`⚠️ ${label} 파싱 0건 (실패/공지없음)`);
    } else {
      // 자사 파서 사망 → 뉴스사이트 우회(result.fallback). 지금은 나오지만 뉴스에서도 빠지면 통째로 사라짐.
      if (result.fallback && _addAlert(logSheet, label, '파싱경고', `${label} 자사 파서 실패 — 뉴스사이트로 우회 중, 파서 점검 권장`, '경고'))
        kakaoMsgs.push(`⚠️ ${label} 자사 파서 실패(뉴스 우회)`);
      // 운용사 원본 대신 다른 자료로 버티기 시작한 날 한 번 알린다(2026-12-24 사용자 결정 — 11/5 '대체 자료만으로는 안 보냄'을 바꿈.
      // RISE 가 12월 중순부터 블로그로 버틴 걸 아무도 몰랐다). 한 번 삐끗한 건 빼려고 **두 번 연속**일 때만, 원본으로 두 번 연속 돌아오면 다시 센다.
      const fb = _fbStep(zp.getProperty('fbRun_' + source), result);
      if (fb.send && _addAlert(logSheet, label, '대체자료', `${label} 운용사 공지 대신 ${fb.via}(으)로 표시 중`, '경고', true))
        kakaoMsgs.push(`⚠️ ${label} 운용사 공지를 못 읽어 ${fb.via}(으)로 표시 중` + (result._siteError ? '\n  이유: ' + String(result._siteError).slice(0, 80) : ''));
      zp.setProperty('fbRun_' + source, fb.state);
      // 월중/월말 어디에도 분류 안 된 항목 → 달력·일정표에서 누락됨.
      // ⚠️ oncePerDay: 건수가 4→3→5 로 흔들려도 하루 한 번만 알린다.
      const noCyc = (result.items || []).filter(it => !it.hist && (!it.cycle || it.cycle === '?')).length;  // 지난 회차 이력은 달력과 무관(2026-11-23 KODEX 이력 4건)
      if (noCyc && _addAlert(logSheet, label, '파싱경고', `${label} 회차 미상 ${noCyc}건 — 월중/월말 분류 안 됨, 달력 누락 가능`, '경고', true))
        kakaoMsgs.push(`⚠️ ${label} 회차 미상 ${noCyc}건`);
      // 공지는 읽었는데 기준일·지급일이 빈 항목 → 달력에 '?'(예정)로만 뜬다. 공지 모양이 바뀐 신호다
      // (2026-10-27 PLUS 월말: 일정이 둘째 그림에 있어 못 읽었는데 아무 경고 없이 이틀을 갔다).
      const noSched = (result.items || []).filter(it => !it.hist && (it.cycle === '월중' || it.cycle === '월말')
        && (!(it.sched || {})['기준일'] || !(it.sched || {})['지급일'])).length;
      if (noSched && _addAlert(logSheet, label, '파싱경고', `${label} 일정 빠짐 ${noSched}건 — 공지는 읽었는데 기준일·지급일 없음, 파서 점검`, '경고', true))
        kakaoMsgs.push(`⚠️ ${label} 일정 빠짐 ${noSched}건 (파서 점검)`);
      // 날짜는 있는데 틀린 것. 발송 조건은 표식(dateOdd_)이고 _addAlert 는 기록만 — 그 반환값을 쓰면 발송 실패 뒤 재시도가 막힌다.
      try {
        const st = _dateOddStep(zp.getProperty('dateOdd_' + source), _dateOdd(source, result.items, _kindRounds(source), new Date()));
        if (st.send.length) {
          st.send.forEach(o => _addAlert(logSheet, label, '날짜의심', o.text, '중요'));
          kakaoMsgs.push('⚠️ ' + st.send.slice(0, 3).map(o => o.text).join('\n⚠️ ') + (st.send.length > 3 ? '\n외 ' + (st.send.length - 3) + '건' : ''));
          dateOddState['dateOdd_' + source] = st.state;
        }
      } catch (e) { console.log(label + ' 날짜 점검 오류', e); }
      if (fp.isOcr) _addAlert(logSheet, label, '파싱경고', `${label} 이미지 OCR로 처리됨 — 정확도 확인 권장`, '정보', true);
    }

    if (prev) {
      // 2) 구조 변경 감지
      if (prev.source && prev.source !== fp.source) {
        _addAlert(logSheet, label, '구조변경', `${label} 데이터 출처 변경: ${prev.source} → ${fp.source} — 파서 수정 필요`, '중요');
      }
      // ⚠️ **같은 공지(공시일 동일)에서의 OCR↔텍스트 전환은 구조 변경이 아니다.**
      // ocrScheduleFromNotice 는 실패를 통째로 삼키므로(catch(e){} → {}), Vision 이 잠깐 안 되면
      // isOcr 이 false 로 떨어졌다가 다음 회차에 true 로 돌아온다. 그때마다 '페이지에 직접 작성
      // 시작' 같은 **사실이 아닌** 알림이 나갔다(2026-09-12 ACE 09:57 ↔ 10:37 왕복, 공시일은 둘 다
      // 9월 11일로 동일). oncePerDay 로는 못 막는다 — 두 방향의 메시지가 서로 달라 각자 1건씩 찍힌다.
      // → 진짜 전환은 **새 공지와 함께** 온다. 공시일이 바뀐 경우에만 알린다.
      const newNotice = fp.pubDate && fp.pubDate !== (prev.pubDate || '');
      if (newNotice && prev.isOcr && !fp.isOcr) {
        _addAlert(logSheet, label, '구조변경', `${label} 이미지→텍스트 전환됨 — 페이지에 직접 작성 시작, 파서 점검 권장`, '중요', true);
      }
      if (newNotice && !prev.isOcr && fp.isOcr) {
        _addAlert(logSheet, label, '구조변경', `${label} 텍스트→이미지 전환됨 — OCR로 처리 중`, '정보', true);
      }
      // 3) 신규 공지 — **공시일이 바뀔 때만.** 이게 카톡이 나가는 유일한 '공지' 알림이다.
      // ⚠️ `prev.pubDate` 가 비어 있으면 **직전 파싱이 실패한 것**이지 새 공지가 아니다.
      // (운용사 첫 등장은 메타 행 자체가 없어 위 `if (prev)` 에서 걸러진다. 즉 빈 prev 는 실패뿐이다.)
      // 이걸 안 걸러서 '빈값 → 9월 10일' 이 신규로 잡히고 지난 공지 카톡이 또 나갔다(2026-09-12).
      if (fp.pubDate && prev.pubDate && fp.pubDate !== prev.pubDate) {
        _addAlert(logSheet, label, '신규공지', `${label} 새 분배금 공지: 공시일 ${fp.pubDate} (${fp.cycles})`, '정보');
        // 알림에 **실제 공지 내용**을 담는다. 예전엔 '공시일 9월 10일' 한 줄뿐이라, 알림을 봐도
        // 뭐가 얼마나 언제 들어오는지 알 수 없어 결국 앱을 열어야 했다(2026-09-12 사용자 지적).
        // 회차가 섞이지 않게 이번 회차 항목만 센다(fp.itemCount 는 직전 회차까지 병합된 수다).
        // 회차 이름만 보면 지난달 같은 회차(hist)까지 세어 HANARO 3→19·KIWOOM 14→61 로 나갔다(2026-11-27 발견).
        // 그래서 지난 회차 이력은 빼고, 이번 공지의 공시일과 같은 것만 센다(2026-11-30, 예비본 실데이터로 8곳 확인).
        const cycItems = ((result && result.items) || []).filter(it => it.cycle === fp.cycles && !it.hist
          && _normPubDate((it.sched || {})['공시일']) === fp.pubDate);
        const sc = (cycItems[0] && cycItems[0].sched) || (result && result.schedule) || {};
        const detail = [
          cycItems.length ? cycItems.length + '종목' : '',
          sc['기준일'] ? '기준일 ' + sc['기준일'] : '',
          sc['지급일'] ? '지급일 ' + sc['지급일'] : ''
        ].filter(Boolean).join(' · ');
        kakaoMsgs.push(`${label} ${fp.cycles} (공시 ${fp.pubDate})`
          + (detail ? '\n  ' + detail : '')
          + (ISSUER_NOTICE_URL[source] ? '\n  공지 원문: ' + ISSUER_NOTICE_URL[source] : ''));
      }
      // 4) 공지내용 변경 — 공시일은 그대로인데 내용(종목·금액·지급일)만 달라졌다.
      // 운용사가 이미 올린 공지를 블로그·홈페이지에서 수정한 경우다.
      // **새 공지가 아니므로 카톡을 보내지 않는다**(사용자 요청 2026-09-12: "이미 올라왔는데 굳이
      // 여러번 할 필요 없어"). 대신 분배금공지 탭의 공지사항에 뜨도록 알림로그에만 남긴다.
      else if (fp.pubDate && fp.pubDate === prev.pubDate
               && fp.contentHash && prev.contentHash && fp.contentHash !== prev.contentHash) {
        _addAlert(logSheet, label, '공지변경', `${label} 공지내용 변경 — 공시일 ${fp.pubDate} (${fp.cycles}) 내용이 수정됐습니다`, '정보', true);
      }
    }
    // ⛔ **실패한 파싱으로 메타를 덮지 않는다.** 공시일을 못 읽었는데 그대로 저장하면, 다음 회차에
    // 정상 파싱되는 순간 '빈값 → 9월 10일' 이 되어 **이미 지난 공지가 새 공지로 둔갑하고 카톡까지
    // 나간다.** 사용자가 "왜 이전 메세지가 계속 오냐"고 한 게 이것이다(2026-09-12: PLUS 메타가
    // 14:58 에 빈 공시일로 덮였는데, 강제 파싱하면 9월 10일이 멀쩡히 나왔다).
    // 파싱이 실패한 회차는 **직전 값을 그대로 유지**한다 — 모르는 것보다 낫다.
    if (!fp.pubDate && prev && prev.pubDate) {
      newMeta.push([source, prev.source, prev.isOcr, prev.itemCount, prev.cycles, prev.pubDate, prev.updated, prev.contentHash]);
      console.log(label + ' 파싱 실패(공시일 빈값) — 메타를 덮지 않고 직전 값 유지: ' + prev.pubDate);
    } else {
      newMeta.push([source, fp.source, fp.isOcr, fp.itemCount, fp.cycles, fp.pubDate, Utilities.formatDate(new Date(),'Asia/Seoul','yyyy-MM-dd HH:mm'), fp.contentHash]);
    }
  });

  try { _alertStaleCycle(logSheet, kakaoMsgs); } catch(e) { console.log('_alertStaleCycle 오류', e); }
  // OCR(Vision) 장애는 운용사 하나가 아니라 **이미지 공지 전부**를 죽인다. 원인이 우리 코드가 아니라
  // 구글 클라우드 결제라 사람이 고쳐야 하므로 하루 한 번 알린다(표시는 ocrImageText 가 남긴다).
  const ocrDown = PropertiesService.getScriptProperties().getProperty('ocrDown');
  if (ocrDown && _addAlert(logSheet, 'OCR', '파싱경고', 'Vision OCR 막힘 — ' + ocrDown + ' · PLUS 표(이미지)를 못 읽는다', '중요', true))
    kakaoMsgs.push('🚨 Vision OCR 막힘(구글 클라우드 결제 확인) — PLUS 분배금 못 읽음');
  // 무료 한도 경보(ocrImageText 가 500·800·950건에 남긴다). 한 번 알리면 지운다.
  const ocrQuota = PropertiesService.getScriptProperties().getProperty('ocrQuota');
  if (ocrQuota) {
    if (_addAlert(logSheet, 'OCR', '요금경보', 'Vision OCR ' + ocrQuota, '중요'))
      kakaoMsgs.push('💳 Vision OCR ' + ocrQuota);
    PropertiesService.getScriptProperties().deleteProperty('ocrQuota');
  }

  // ⚠️ 순서가 중요하다. 예전엔 메타를 여기서 먼저 덮어쓰고 그 뒤에 알림을 보냈다. 그러면 발송이
  // 실패해도 메타는 이미 새 공시일로 갱신되므로, 다음 실행부터 fp.pubDate === prev.pubDate 가 되어
  // **그 공지는 영구히 다시 알림되지 않았다**(발송은 catch로 삼켜 console.log만 남으니 조용히 사라짐).
  // → 알림을 먼저 보내고, 한 채널이라도 접수됐을 때만 메타를 갱신한다. 둘 다 실패하면 메타를 그대로
  // 두어 다음 실행(30분 뒤)이 같은 공지를 다시 감지해 재시도한다.
  // 카톡·캘린더는 서로 독립 — 카톡이 씹혀도 구글 캘린더 알림이 백업으로 뜨도록 각각 try로 감싼다.
  let accepted = true;
  if (kakaoMsgs.length) {
    let okKakao = false;
    try { _notifyKakao(kakaoMsgs); okKakao = true; } catch(e) { console.log('_notifyKakao 오류', e); }
    accepted = okKakao; // 캘린더 백업은 2026-11-13 끔(텔레그램으로 온다)
    if (!accepted) console.log('알림 두 채널 모두 실패 — 메타를 갱신하지 않고 다음 실행에서 재시도');
  }

  // 메타 갱신 (전체 덮어쓰기)
  if (accepted) {
    if (metaSheet.getLastRow() > 1) metaSheet.getRange(2,1,metaSheet.getLastRow()-1,8).clearContent();
    if (newMeta.length) metaSheet.getRange(2,1,newMeta.length,8).setValues(newMeta);
    if (Object.keys(dateOddState).length) PropertiesService.getScriptProperties().setProperties(dateOddState);
  }

  return { checked: 6, notified: kakaoMsgs.length, accepted: accepted,
           time: Utilities.formatDate(new Date(),'Asia/Seoul','yyyy-MM-dd HH:mm') };
}

// 화면에 줄 알림 목록 반환 (최근 N건, 미확인 우선)
function getAlerts(limit) {
  try {
    const sh = _getOrCreateSheet('알림로그', ['시각','운용사','종류','메시지','중요도','상태']);
    const last = sh.getLastRow();
    if (last <= 1) return { success: true, alerts: [] };
    const n = Math.min(limit || 30, last - 1);
    const rows = sh.getRange(last - n + 1, 1, n, 6).getValues();
    const alerts = rows.map((r, i) => ({
      row: last - n + 1 + i,
      time: r[0], source: r[1], kind: r[2], message: r[3], level: r[4], status: r[5]
    })).reverse(); // 최신 먼저
    return { success: true, alerts };
  } catch(e) {
    return { success: false, error: e.toString(), alerts: [] };
  }
}

// 공개: 최근 24시간의 '공지내용 변경' 알림만 준다(공개 분배금공지 페이지용, 2026-10-01 사용자 요청).
// ⛔ 알림로그에는 파싱경고·OCR 장애 같은 **내부 알림**도 있다 — 종류 '공지변경' 외에는 절대 내보내지 않는다.
// 운용사가 공지를 고쳤다는 사실은 운용사가 공개한 정보라 내보내도 된다. 24시간 지나면 안 보낸다(사용자: "하루 정도만").
function getNoticeChanges() {
  try {
    const sh = _getOrCreateSheet('알림로그', ['시각','운용사','종류','메시지','중요도','상태']);
    const last = sh.getLastRow();
    if (last <= 1) return { success: true, items: [] };
    const n = Math.min(80, last - 1);
    const cut = Date.now() - 24 * 3600 * 1000;
    const items = sh.getRange(last - n + 1, 1, n, 4).getValues()
      .filter(r => r[2] === '공지변경')
      .map(r => {
        const t = r[0] instanceof Date ? r[0] : new Date(String(r[0]).replace(' ', 'T') + ':00+09:00');
        return { time: Utilities.formatDate(t, 'Asia/Seoul', 'yyyy-MM-dd HH:mm'), ms: t.getTime(),
                 source: String(r[1] || ''), message: String(r[3] || '') };
      })
      .filter(x => x.ms >= cut)
      .reverse().slice(0, 5);
    return { success: true, items: items };
  } catch (e) { return { success: false, items: [] }; }
}

// 알림 확인 처리 (상태→확인)
function markAlertRead(row) {
  try {
    const sh = _getOrCreateSheet('알림로그');
    if (row >= 2 && row <= sh.getLastRow()) sh.getRange(row, 6).setValue('확인');
    return { success: true };
  } catch(e) { return { success: false, error: e.toString() }; }
}

// ── 카카오톡 '나에게 보내기' 알림 ─────────────────────────────
// 새 분배 공지가 감지되면(checkAndLogAlerts) 나에게 카톡 memo를 보낸다.
// 야간(23~08시)엔 즉시 안 보내고 대기열(KAKAO_PENDING)에 쌓아, 아침 8시 트리거
// (flushKakaoPending)가 발송한다. 스크립트 속성 KAKAO_REST_KEY·KAKAO_REFRESH_TOKEN이
// 없으면 조용히 skip(감지·로그는 그대로 동작). 앱에서 클라이언트 시크릿을 '사용함'으로
// 켠 경우엔 KAKAO_CLIENT_SECRET 속성도 필요(끄면 불필요). 설치·설정은 맨 아래 '수동 실행' 참고.
const _KAKAO_SEND_FROM = 8;   // 발송 허용 시작 시각(포함)
const _KAKAO_SEND_TO   = 23;  // 발송 허용 끝 시각(미포함) → 23~08시는 대기

// 알림에 붙는 '앱 확인' 링크. exec URL은 '기존 배포 편집(새 버전)' 재배포로는 바뀌지 않으므로 하드코딩해도 안전.
// ⚠️ 지우지 말 것 — 2026-08-05 커밋 d9cb46b(keepWarm 자기호출 삭제)에서 이 선언이 keepWarm 코드와 함께
// 삭제됐는데 sendKakaoMemo·flushCalPending의 사용 2곳은 남아, 그날부터 8/12까지 **알림 발송이 전부 죽었다**
// (ReferenceError → 대기열에 7건 적재된 채 방치). 당시 WORKLOG에 'grep으로 확인'이라 적었지만 확인한 것은
// 사용처의 존재였고 선언의 생존이 아니었다. 참조를 지울 땐 선언이 여전히 필요한지 같이 볼 것.
const _EXEC_URL = 'https://script.google.com/macros/s/AKfycbwJS1Fd-sDCVKPLJEpEWZmPQEKAOR9pG7y-nPKZOYty65j3ArOmlDzNX2WFqiGNF_s/exec';

// ⛔ **알림에 _EXEC_URL 을 넣지 마라.** 그건 백엔드 API 주소다 — 사람이 브라우저로 열면 JSON 이나
// 오류 페이지가 뜬다. 2026-09-12 사용자 지적("이거 링크 왜 주냐고 공지내용도 아니고 사이트도 아니고").
// 사람이 볼 주소는 아래 둘이다(2026-09-12 둘 다 HTTP 200 확인):
//   · 분배금공지 공개 페이지 "ETF 분배금 공지" — 비밀번호 없이 열린다. 분배 알림은 여기로 보낸다.
//   · 폰 앱 "포트폴리오 · 폰" — 계좌까지 보려면 이쪽.
// 공개 분배금공지 페이지. 2026-09-14 에 Cloudflare Workers 로 옮겼다 — 옛 주소
// (jaenamking1-collab.github.io/jjk-dist/)는 계정명이 드러나서 안 쓰기로 했다.
// 옛 주소도 미러 워크플로 덕에 아직 살아 있지만, 알림·카톡이 가리키는 곳은 여기 하나다.
const _NOTICE_PAGE_URL = 'https://jjk.distributionjn.workers.dev/';
const _PHONE_APP_URL   = 'https://jaenamking1-collab.github.io/jjk/m.html';
// 운용사 공지 '목록' 페이지. 상세 URL은 회차마다 달라 여기 못 박으므로 목록으로 보낸다.
// (ace·rise·sol 은 러너에서 200 확인. kodex 는 러너를 봇으로 막아 500 이 났지만 백엔드는 같은
//  주소를 정상으로 읽으니 브라우저에서도 열린다. plus 는 DNS 가 간헐적으로 안 잡힌다 — 사이트 문제.)
const ISSUER_NOTICE_URL = {
  kodex: 'https://www.samsungfund.com/etf/lounge/notice.do?category=DIVIDEND',
  tiger: 'https://investments.miraeasset.com/tigeretf/ko/customer/notice/list.do',
  ace:   'https://www.aceetf.co.kr/cs/notice',
  plus:  'https://www.plusetf.co.kr/customer/notice/list',
  rise:  'https://kbam.co.kr/support/notice/category/1',
  sol:   'https://blog.naver.com/soletf',
  hanaro: 'https://www.hanaroetf.com/customer/notice',
  kiwoom: 'https://www.kiwoometf.com/service/notice/KO05020101T'
};

// 리프레시 토큰으로 액세스 토큰 발급. 회전된 리프레시 토큰이 오면 저장.
function _kakaoAccessToken() {
  const props = PropertiesService.getScriptProperties();
  const restKey = props.getProperty('KAKAO_REST_KEY');
  const refresh = props.getProperty('KAKAO_REFRESH_TOKEN');
  const secret  = props.getProperty('KAKAO_CLIENT_SECRET'); // 시크릿 '사용함'이면 필요(없으면 생략)
  if (!restKey || !refresh) throw new Error('KAKAO_REST_KEY/KAKAO_REFRESH_TOKEN 미설정');
  const payload = { grant_type: 'refresh_token', client_id: restKey, refresh_token: refresh };
  if (secret) payload.client_secret = secret;
  const res = UrlFetchApp.fetch('https://kauth.kakao.com/oauth/token', {
    method: 'post',
    payload: payload,
    muteHttpExceptions: true
  });
  const j = JSON.parse(res.getContentText());
  if (!j.access_token) throw new Error('카카오 토큰 갱신 실패: ' + res.getContentText());
  if (j.refresh_token) props.setProperty('KAKAO_REFRESH_TOKEN', j.refresh_token);
  return j.access_token;
}

// 나에게 카톡 텍스트 memo 발송 (최대 200자). 성공 시 true.
// 텔레그램(2026-10-23 사용자: "카톡은 알림이 안 울려서 소용없음"). 카톡 '나에게 보내기'는 폰에서 소리가 안 난다.
// 스크립트 속성 TELEGRAM_TOKEN(사용자가 직접 넣는 봇 토큰)이 있으면 텔레그램으로 보내고, 성공하면 카톡은 건너뛴다.
// 받을 대화방(chat id)은 사용자가 봇에 /start 를 보낸 뒤 getUpdates 로 한 번 찾아 TELEGRAM_CHAT 에 둔다.
let _tgWhy = '';   // 마지막 실패 이유(토큰 값은 절대 안 담는다) — _telegramTestOnce 가 복구로그에 적는다
function _sendTelegram(text, link) {
  const pr = PropertiesService.getScriptProperties(), token = pr.getProperty('TELEGRAM_TOKEN');
  if (!token) return false;
  const api = 'https://api.telegram.org/bot' + token + '/';
  let chat = pr.getProperty('TELEGRAM_CHAT');
  if (!chat) {
    const r = UrlFetchApp.fetch(api + 'getUpdates', { muteHttpExceptions: true });
    const u = JSON.parse(r.getContentText() || '{}');
    if (!u.ok) { _tgWhy = 'getUpdates ' + r.getResponseCode() + ' ' + (u.description || '') + ' (토큰 모양: ' + token.length + '자, 콜론 ' + (token.indexOf(':') > 0 ? '있음' : '없음') + ')'; return false; }
    const last = ((u.result || []).filter(x => x.message && x.message.chat).pop() || {}).message;
    if (!last) { _tgWhy = '봇에 온 메시지가 없음 — 봇 대화방에서 /start(시작)를 눌러야 대화방을 찾는다'; return false; }
    chat = String(last.chat.id); pr.setProperty('TELEGRAM_CHAT', chat);
  }
  const res = UrlFetchApp.fetch(api + 'sendMessage', { method: 'post', muteHttpExceptions: true,
    payload: { chat_id: chat, text: String(text).slice(0, 3500) + '\n' + (link || _NOTICE_PAGE_URL), disable_web_page_preview: 'true' } });
  const ok = res.getResponseCode() === 200;
  if (!ok) { _tgWhy = 'sendMessage ' + res.getResponseCode() + ' ' + ((JSON.parse(res.getContentText() || '{}')).description || ''); console.log('텔레그램 발송 실패 — ' + _tgWhy); }
  return ok;
}
// ── 노치 숙소 가격 → 텔레그램 (2026-12-04 사용자 요청) ─────────────────────────
// 숙소 목록·가격은 Cloudflare notch-hotel 공유판에 있다(노치·집 탭이 채운다). 여기서는 읽어서 텔레그램만 보낸다.
// 사용자: 쿠폰(보통 7~8%)은 매번 다르고 일일이 찾을 수 없다 → 표시가에서 8%를 뺀 값이 예약가 아래로 오면 미리 알린다.
//         숙소값은 갑자기 내려갈 수 있다 → 마지막으로 알린 값보다 5% 넘게 내리면 알린다.
//         2026-12-31: '직전 확인'과 비교했더니 잠깐 올랐다 돌아온 같은 값을 '7% 내렸습니다'로 또 보냈다.
// 공유판 열쇠는 공개 저장소에 둘 수 없다 → _hotelKeyInit 이 만든 자물쇠(RSA 공개키)로 잠가 _hotelKeyPut 으로 넣는다.
const HOTEL_W = 'https://notch-hotel.distributionjn.workers.dev/';
const HOTEL_COUPON = 0.08;

function _hotelRand(bits) {
  let h = '';
  while (h.length * 4 < bits) h += Utilities.getUuid().replace(/-/g, '').replace(/^(.{12})./, '$1').replace(/^(.{15})./, '$1');
  return BigInt('0x' + h.slice(0, bits / 4));
}
function _hotelPow(b, e, m) { let r = BigInt(1); b %= m; while (e > BigInt(0)) { if (e & BigInt(1)) r = r * b % m; e >>= BigInt(1); b = b * b % m; } return r; }
function _hotelPrime(bits) {
  const small = [BigInt(3), BigInt(5), BigInt(7), BigInt(11), BigInt(13), BigInt(17), BigInt(19), BigInt(23), BigInt(29), BigInt(31), BigInt(37), BigInt(41), BigInt(43), BigInt(47)];
  for (;;) {
    const n = _hotelRand(bits) | (BigInt(1) << BigInt(bits - 1)) | BigInt(1);
    if (small.some(p => n % p === BigInt(0))) continue;
    let d = n - BigInt(1), r = 0;
    while ((d & BigInt(1)) === BigInt(0)) { d >>= BigInt(1); r++; }
    let ok = true;
    for (let k = 0; k < 24 && ok; k++) {
      const a = _hotelRand(bits - 8) + BigInt(2);
      let x = _hotelPow(a, d, n);
      if (x === BigInt(1) || x === n - BigInt(1)) continue;
      ok = false;
      for (let i = 1; i < r; i++) { x = x * x % n; if (x === n - BigInt(1)) { ok = true; break; } }
    }
    if (ok) return n;
  }
}
function _hotelInv(a, m) {
  let [r0, r1, t0, t1] = [m, a % m, BigInt(0), BigInt(1)];
  while (r1) { const q = r0 / r1; [r0, r1] = [r1, r0 - q * r1]; [t0, t1] = [t1, t0 - q * t1]; }
  return ((t0 % m) + m) % m;
}
/** maint: 자물쇠(공개키 n, 16진)를 만들어 돌려준다. 이미 있으면 같은 것을 돌려준다(여러 번 돌려도 같음) */
function _hotelKeyInit() {
  const pr = PropertiesService.getScriptProperties();
  if (pr.getProperty('HOTEL_KEY')) return '이미 열쇠 있음';
  let s = pr.getProperty('HOTEL_RSA');
  if (!s) {
    const e = BigInt(65537);
    let p, q, phi;
    do { p = _hotelPrime(1024); q = _hotelPrime(1024); phi = (p - BigInt(1)) * (q - BigInt(1)); } while (p === q || phi % e === BigInt(0));
    s = (p * q).toString(16) + ' ' + _hotelInv(e, phi).toString(16);
    pr.setProperty('HOTEL_RSA', s);
  }
  const n = s.split(' ')[0];
  console.log('자물쇠 ' + n);
  return n;
}
/** maint: 자물쇠로 잠근 열쇠(16진)를 풀어 HOTEL_KEY 에 둔다 */
function _hotelKeyPut(arg) {
  const pr = PropertiesService.getScriptProperties();
  if (pr.getProperty('HOTEL_KEY')) return '이미 열쇠 있음';
  const s = pr.getProperty('HOTEL_RSA');
  if (!s) return '자물쇠 없음';
  const [n, d] = s.split(' ').map(x => BigInt('0x' + x));
  const h = _hotelPow(BigInt('0x' + String(arg).trim()), d, n).toString(16).padStart(512, '0');
  const bytes = h.match(/../g).map(x => parseInt(x, 16));
  const z = bytes.indexOf(0, 2);
  const k = bytes.slice(z + 1).map(c => String.fromCharCode(c)).join('');
  if (bytes[1] !== 2 || !/^[A-Za-z0-9_-]{20,64}$/.test(k)) return '풀기 실패';
  pr.setProperty('HOTEL_KEY', k);
  pr.deleteProperty('HOTEL_RSA');
  return '열쇠 저장(' + k.length + '자)';
}

const _won = v => String(Math.round(v)).replace(/\B(?=(\d{3})+(?!\d))/g, ',') + '원';
/** 알릴지 판단. prev: {low,lvl,nlow 마지막으로 알린 최저가,nat 그 시각}. 노치(workers/notch-hotel apply)와 같은 기준. 시험 tools/test_hotel_alert.js */
function _hotelJudge(low, paid, prev, now) {
  const lvl = paid && low < paid ? 2 : paid && low * (1 - HOTEL_COUPON) <= paid ? 1 : 0;
  const ref = prev.nlow || prev.low;                                                   // 알린 적이 없을 때만 직전 확인값
  const drop = !!ref && low <= ref * 0.95;
  const again = !!prev.nlow && low >= prev.nlow && now - (prev.nat || 0) < 24 * 3600000; // 하루 안에 이미 알린 값으로 되돌아온 것
  const deeper = lvl >= 1 && !!prev.nlow && low < prev.nlow - 10000;
  return { lvl: lvl, drop: drop, go: (lvl > prev.lvl && !again) || drop || deeper, pct: ref ? Math.round((1 - low / ref) * 100) : 0 };
}
/** keepWarm 이 부른다(1시간마다 — 사용자 2026-12-04 '1시간에 한 번이면 됨'). force: 시간·중복 조건 무시하고 지금 상태를 한 번 보낸다(maint 시험용) */
function hotelAlertTick(force) {
  const pr = PropertiesService.getScriptProperties(), key = pr.getProperty('HOTEL_KEY');
  if (!key) return '열쇠 없음';
  const now = Date.now(), hh = Number(Utilities.formatDate(new Date(), 'Asia/Seoul', 'H'));
  if (!force && (now - Number(pr.getProperty('hotelAt') || 0) < 55 * 60000 || hh < 8 || hh >= 23)) return '쉼';
  pr.setProperty('hotelAt', String(now));
  const res = UrlFetchApp.fetch(HOTEL_W + key + '/state', { muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) return '공유판 ' + res.getResponseCode();
  const st = JSON.parse(res.getContentText());
  const today = Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd'), sent = [];
  (st.bookings || []).forEach(b => {
    if (!b.enabled || !(b.departure > today)) return;
    const best = {};
    (((st.reports || {})[b.id] || {}).offers || []).forEach(o => {
      if (o.currency === b.currency && o.total > 0 && (!best[o.provider] || o.total < best[o.provider].total)) best[o.provider] = o;
    });
    const ranked = Object.keys(best).map(k => best[k]).sort((x, y) => x.total - y.total);
    if (!ranked.length || b.currency !== 'KRW') return;
    const low = ranked[0].total, paid = Number(b.paid) || 0;
    const pk = 'hotelLast_' + b.id, cond = [b.arrival, b.departure, b.adults, b.rooms].join('/');
    let prev = JSON.parse(pr.getProperty(pk) || '{"lvl":0}');
    if (prev.cond && prev.cond !== cond) prev = { lvl: 0 };   // 날짜·인원을 바꾸면 전에 알린 값과 비교하지 않는다
    const j = _hotelJudge(low, paid, prev, now), lvl = j.lvl, drop = j.drop, go = force || j.go;
    pr.setProperty(pk, JSON.stringify({ low: low, lvl: lvl, nlow: go ? low : prev.nlow || null, nat: go ? now : prev.nat || null, cond: cond }));
    if (!go) return;
    const why = lvl === 2 ? '예약가보다 싸졌습니다. 다시 예약할지 보세요.'
      : lvl === 1 ? '쿠폰 ' + HOTEL_COUPON * 100 + '%를 쓰면 예약가 아래로 내려갈 수 있습니다.'
      : drop ? (prev.nlow ? '지난번 알린 ' + _won(prev.nlow) + '보다 ' : '직전 확인보다 ') + j.pct + '% 내렸습니다.'
      : '지금 가격입니다.';
    const lines = ranked.slice(0, 4).map((o, i) => (i + 1) + '. ' + o.provider + ' ' + _won(o.total) + ' (쿠폰 ' + HOTEL_COUPON * 100 + '% 시 ' + _won(o.total * (1 - HOTEL_COUPON)) + ')');
    const text = '🏨 ' + b.name + ' ' + b.arrival.slice(5) + '~' + b.departure.slice(5) + '\n' + why + '\n예약가 ' + (paid ? _won(paid) : '없음') + '\n' + lines.join('\n');
    const ok = _sendTelegram(text, b.original || 'https://hotels.naver.com/');
    _logSent('텔레그램', !!ok, text);   // 숙소 알림만 발송기록에 안 남고 있었다(2027-01-01)
    sent.push(b.name + (ok ? ' 보냄' : ' 실패 ' + _tgWhy));
  });
  return sent.length ? sent.join(' · ') : '보낼 것 없음';
}
function _hotelAlertTest() { return hotelAlertTick(true); }
/** maint: 숙소마다 최근 최저가 흐름을 마지막으로 알린 값 대비 %로(이름·날짜·금액은 안 찍는다 — 공개 로그). 읽기 전용 */
function _diagHotel(arg) {
  const pr = PropertiesService.getScriptProperties(), res = UrlFetchApp.fetch(HOTEL_W + pr.getProperty('HOTEL_KEY') + '/state', { muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) return '공유판 ' + res.getResponseCode();
  const st = JSON.parse(res.getContentText()), at = t => t ? Utilities.formatDate(new Date(t), 'Asia/Seoul', 'MM-dd HH:mm') : '-';
  (st.bookings || []).forEach((b, i) => {
    const p = JSON.parse(pr.getProperty('hotelLast_' + b.id) || '{}');
    const h = ((st.hist || {})[b.id] || []).slice(-(Number(arg) || 30)), base = p.nlow || p.low || (h[0] || {}).low;
    const pct = v => v && base ? (v / base * 100).toFixed(1) + '%' : '-';
    console.log('숙소' + (i + 1) + ' 기준(100%) = ' + (p.nlow ? '마지막으로 알린 값 ' + at(p.nat) : '알린 적 없음') + ' · 직전 확인 ' + pct(p.low) + ' · 단계 ' + p.lvl + ' · 노치 알린 값 ' + pct(b.told_low));
    const rep = (st.reports || {})[b.id] || {}, by = {};
    (rep.offers || []).forEach(o => { if (o.currency === b.currency && o.total > 0 && !(by[o.provider] <= o.total)) by[o.provider] = o.total; });
    console.log('  지금 업체별(' + at(rep.checked) + ' 조회): ' + Object.keys(by).sort((x, y) => by[x] - by[y]).map(k => k + ' ' + pct(by[k])).join(' · ') + ((rep.errors || []).length ? ' · 실패 ' + rep.errors.length : ''));
    h.forEach(x => console.log('  ' + at(x.t) + ' ' + pct(x.low) + ' ' + x.by + (x.partial ? ' (일부 조회 실패)' : '')));
  });
  return '마지막 확인 ' + at(Number(pr.getProperty('hotelAt')));
}
// ── 공유판 숙소 가격이 원본과 같은가 (2027-01-01 사용자: "제대로 돌고있는지 의문, 숫자가 안 바뀐지 오래됨") ──
// 마이리얼트립을 공유판과 따로 직접 불러 세금 포함 최저 총액을 낸다. 조건은 worker.js parseMrt 와 같다. 못 부르면 예외.
function _hotelMrt(b) {
  let sid = '', id = 0;
  const call = (method, params, note) => {
    const body = { jsonrpc: '2.0', method: method }; if (!note) body.id = ++id; if (params) body.params = params;
    const h = { accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-03-26' }; if (sid) h['mcp-session-id'] = sid;
    const res = UrlFetchApp.fetch('https://mcp-servers.myrealtrip.com/mcp', { method: 'post', contentType: 'application/json', headers: h, payload: JSON.stringify(body), muteHttpExceptions: true });
    if (res.getResponseCode() >= 300) throw new Error('마이리얼트립 응답 ' + res.getResponseCode());
    const hd = res.getHeaders(); Object.keys(hd).forEach(k => { if (k.toLowerCase() === 'mcp-session-id') sid = hd[k]; });
    if (note) return null;
    const t = res.getContentText('UTF-8').trim(), rows = t[0] === '{' ? [t] : t.split(/\r?\n/).filter(l => l.indexOf('data:') === 0).map(l => l.slice(5));
    const v = rows.map(x => { try { return JSON.parse(x); } catch (e) { return null; } }).filter(x => x && x.id === id)[0];
    if (!v || v.error) throw new Error('마이리얼트립 답을 못 읽음');
    return v.result || {};
  };
  call('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'notch-cat', version: '0.1.0' } });
  call('notifications/initialized', null, true);
  const out = call('tools/call', { name: 'getStayDetail', arguments: { gid: b.mrt_id, checkIn: b.arrival, checkOut: b.departure, adultCount: b.adults, childCount: 0 } });
  const v = out.structuredContent || JSON.parse(((out.content || []).filter(c => c.type === 'text')[0] || {}).text || '{}'), p = v.searchParams || {};
  if (v.success !== true || p.checkIn !== b.arrival || p.checkOut !== b.departure || p.adultCount !== b.adults) throw new Error('마이리얼트립 조건이 다름');
  const t = (v.rooms || []).filter(x => (x.ratePlan || {}).status === 'ON_SALE').map(x => Number(String(x.ratePlan.totalPrice).replace(/,/g, ''))).filter(x => x > 0);
  return v.noRoomsAvailable === true || !t.length ? 0 : Math.min.apply(null, t);   // 0 = 빈 방 없음
}
/** 공유판 ↔ 원본 대조. 어긋난 것만 글로 돌려준다(빈 목록 = 모두 같음). 로그엔 %만(공개 로그) */
function _hotelSrcCheck() {
  const res = UrlFetchApp.fetch(HOTEL_W + PropertiesService.getScriptProperties().getProperty('HOTEL_KEY') + '/state', { muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) return ['공유판이 응답하지 않습니다(' + res.getResponseCode() + ')'];
  const st = JSON.parse(res.getContentText()), now = Date.now(), today = Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd'), bad = [];
  (st.bookings || []).forEach((b, i) => {
    if (!b.enabled || !(b.departure > today)) return;
    const rep = (st.reports || {})[b.id] || {}, old = rep.checked ? Math.round((now - rep.checked) / 60000) : null, tag = '숙소' + (i + 1);
    if (old === null || old > 180) { bad.push(b.name + ': 가격 조회가 ' + (old === null ? '아직 없음' : Math.round(old / 60) + '시간째 멈춤')); console.log(tag + ' 조회 멈춤'); return; }
    if (!b.mrt_id || b.currency !== 'KRW' || b.rooms !== 1 || (b.ages || []).length) { console.log(tag + ' 마이리얼트립 비교 대상 아님 · ' + old + '분 전 조회'); return; }
    const mine = (rep.offers || []).filter(o => o.provider === '마이리얼트립' && o.total > 0).reduce((m, o) => m && m <= o.total ? m : o.total, 0);
    let src; try { src = _hotelMrt(b); } catch (e) { bad.push(b.name + ': 원본을 못 읽음(' + e.message + ')'); console.log(tag + ' 원본 못 읽음 — ' + e.message); return; }
    const same = mine === src || (mine && src && Math.abs(mine / src - 1) <= 0.01);
    console.log(tag + ' 마이리얼트립 공유판/원본 = ' + (mine && src ? (mine / src * 100).toFixed(2) + '%' : (mine ? '값 있음' : '없음') + '/' + (src ? '값 있음' : '빈 방 없음')) + ' · ' + old + '분 전 조회 · ' + (same ? '같음' : '다름'));
    if (!same) bad.push(b.name + ': 마이리얼트립 화면 ' + (src ? _won(src) : '빈 방 없음') + ', 공유판 ' + (mine ? _won(mine) : '없음'));
  });
  return bad;
}
/** maint 용: 어긋난 개수만 돌려준다 */
function _diagHotelSrc() { return '어긋남 ' + _hotelSrcCheck().length + '건'; }
/** keepWarm 이 부른다. 하루 한 번(10시 뒤) 대조하고, 어긋나면 1시간 뒤 다시 봐서 그래도 어긋날 때만 알린다. 같아질 때까지 다시 알리지 않는다 */
function _hotelSrcTick() {
  const pr = PropertiesService.getScriptProperties(), now = Date.now(), hh = Number(Utilities.formatDate(new Date(), 'Asia/Seoul', 'H'));
  if (!pr.getProperty('HOTEL_KEY') || hh < 10 || hh >= 22) return '쉼';
  const day = Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd'), s = JSON.parse(pr.getProperty('hotelSrc') || '{}');
  if (s.done === day || now - (s.at || 0) < 55 * 60000) return '쉼';
  const bad = _hotelSrcCheck(), second = s.miss === day;
  if (bad.length && second && !s.told) sendKakaoMemo('🏨 숙소 가격이 원본과 다릅니다\n' + bad.join('\n'));
  pr.setProperty('hotelSrc', JSON.stringify({ at: now, done: !bad.length || second ? day : s.done, miss: bad.length ? day : null, told: bad.length ? !!s.told || second : false }));
  return bad.length ? '어긋남 ' + bad.length + '건' : '같음';
}

// 토큰이 생기면 keepWarm 이 한 번 시험 메시지를 보내고 결과를 복구로그에 남긴다(사람이 ▶ 누를 필요 없게)
// 편집기 '스크립트 속성' 화면은 속성이 50개를 넘으면 읽기 전용이 된다(2026-10-23) → 사용자는 DB 시트 config 탭에
// 'telegram_token | <토큰>' 한 줄을 넣고, 여기서 속성으로 옮긴 뒤 그 줄을 지운다(토큰이 시트에 남지 않게).
function _telegramTestOnce() {
  const pr = PropertiesService.getScriptProperties();
  const cfg = getSheet('config'), rows = cfg.getDataRange().getValues();
  for (let i = rows.length - 1; i >= 1; i--) {
    if (String(rows[i][0]).trim().toLowerCase() !== 'telegram_token') continue;
    const t = String(rows[i][1]).trim();
    cfg.deleteRow(i + 1);
    if (t) { pr.setProperty('TELEGRAM_TOKEN', t); ['TELEGRAM_CHAT', 'TELEGRAM_TESTED', 'TELEGRAM_LAST_WHY'].forEach(k => pr.deleteProperty(k)); _fixLog('텔레그램 토큰을 시트에서 받아 저장하고 시트 줄은 지움'); }
  }
  if (!pr.getProperty('TELEGRAM_TOKEN') || pr.getProperty('TELEGRAM_TESTED')) return;
  const ok = _sendTelegram('✅ 포트폴리오 알림이 이제 텔레그램으로 옵니다.');
  if (ok) { pr.setProperty('TELEGRAM_TESTED', new Date().toISOString()); _fixLog('텔레그램 시험 발송 성공'); }
  else if (pr.getProperty('TELEGRAM_LAST_WHY') !== _tgWhy) { pr.setProperty('TELEGRAM_LAST_WHY', _tgWhy); _fixLog('텔레그램 시험 발송 실패 — ' + _tgWhy); }   // 이유가 바뀔 때만(5분마다 같은 줄 쌓지 않게)
}

// 보낸 알림 원문을 비공개 시트 'jjk 알림 발송기록'에 맨 위로 쌓는다(2026-11-23 사용자: "아침에 날아온 텔레그램 확인" —
// 봇은 보낸 메시지를 다시 못 읽고 학교 망은 텔레그램을 막아, 원문이 어디에도 없었다). 에이전트는 드라이브 커넥터로 읽는다.
const SENT_LOG_SHEET_ID = '1QPiIeAgr8-HQOUs_aWtC221gL94LBp8i9lO5H4X3Leg';
function _logSent(via, ok, text) {
  try {
    const sh = SpreadsheetApp.openById(SENT_LOG_SHEET_ID).getSheets()[0];
    sh.insertRowAfter(1);
    sh.getRange(2, 1, 1, 4).setValues([[Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd HH:mm:ss'), via, ok ? '성공' : '실패', String(text).slice(0, 3500)]]);
    if (sh.getLastRow() > 501) sh.deleteRows(502, sh.getLastRow() - 501);   // 최근 500건만
  } catch (e) { console.log('발송기록 실패 — ' + e); }
}
// 발송기록이 생기기 전에 텔레그램으로 간 메시지를 되읽는다(봇은 대화 기록을 못 읽으므로 '전달'해서 원문을 받고, 전달본은 바로 지운다).
// 결과는 공개 Actions 로그가 아니라 발송기록 시트에 '복원'으로 적는다. arg = 며칠 전까지(기본 1 = 어제 0시부터).
function _tgReadBack(arg) {
  const pr = PropertiesService.getScriptProperties(), token = pr.getProperty('TELEGRAM_TOKEN'), chat = pr.getProperty('TELEGRAM_CHAT');
  if (!token || !chat) { console.log('텔레그램 설정 없음'); return; }
  const api = 'https://api.telegram.org/bot' + token + '/';
  const call = (m, p) => JSON.parse(UrlFetchApp.fetch(api + m, { method: 'post', muteHttpExceptions: true, payload: p }).getContentText() || '{}');
  const probe = call('sendMessage', { chat_id: chat, text: '.', disable_notification: 'true' });
  if (!probe.ok) { console.log('시험 발송 실패 ' + probe.description); return; }
  call('deleteMessage', { chat_id: chat, message_id: probe.result.message_id });
  const since = new Date(Utilities.formatDate(new Date(Date.now() - (Number(arg) || 1) * 864e5), 'Asia/Seoul', 'yyyy-MM-dd') + 'T00:00:00+09:00').getTime() / 1000;
  const got = [];
  for (let id = probe.result.message_id - 1, miss = 0; id > 0 && miss < 15 && got.length < 40; id--) {
    const f = call('forwardMessage', { chat_id: chat, from_chat_id: chat, message_id: id, disable_notification: 'true' });
    if (!f.ok) { miss++; continue; }
    miss = 0;
    call('deleteMessage', { chat_id: chat, message_id: f.result.message_id });
    const when = f.result.forward_date || f.result.date;
    if (when < since) break;
    if (f.result.forward_from && !f.result.forward_from.is_bot) continue;   // 사용자가 봇에 보낸 말은 건너뛴다
    got.push([Utilities.formatDate(new Date(when * 1000), 'Asia/Seoul', 'yyyy-MM-dd HH:mm:ss'), '텔레그램(복원)', '성공', (f.result.text || '(글 없음)').replace(/\n?https:\/\/jjk\.distributionjn\.workers\.dev\/$/, '')]);   // 붙는 링크를 떼야 발송기록 원문과 겹침 판정이 맞는다
  }
  if (got.length) {
    const sh = SpreadsheetApp.openById(SENT_LOG_SHEET_ID).getSheets()[0];
    const have = new Set(sh.getDataRange().getValues().map(r => String(r[3])));
    const add = got.filter(r => !have.has(r[3]));
    if (add.length) { sh.insertRowsAfter(1, add.length); sh.getRange(2, 1, add.length, 4).setValues(add); sh.getRange(2, 1, sh.getLastRow() - 1, 4).sort({ column: 1, ascending: false }); }
  }
  console.log('되읽은 메시지 ' + got.length + '건 → 발송기록 시트');   // 원문은 공개 로그에 찍지 않는다
}
// 메일도 한 길로 — 보낸 제목·본문이 발송기록에 남는다. 실패하면 기록하고 예외를 그대로 던진다(호출부 처리 유지).
function _sendMail(to, subject, body) {
  // 내게 오는 메일은 전부 '[jjk 알림]' 제목으로 — 듀엣 메일 감시가 이 제목만 본다(2026-12-13 사용자: 다른 알림도 듀엣으로)
  if (to === Session.getEffectiveUser().getEmail() && !/^\[jjk 알림\]/.test(subject)) subject = '[jjk 알림] ' + subject;
  try { MailApp.sendEmail(to, subject, body); }
  catch (e) { _logSent('메일', false, subject + '\n' + e); throw e; }
  _logSent('메일', true, subject + '\n' + body);
}
// 듀엣(Claude Duet) 알림 통로(2026-12-13 사용자 "카톡 말고 듀엣으로"): 듀엣은 밖에서 알림을 받는 입구가 없어
// 내 지메일로 '[jjk 알림]' 제목 메일을 보내고, 듀엣 감시가 그 메일을 보고 알려 준다. 받는 사람은 소유자 자신으로 고정.
function sendDuetMail(text) {
  text = String(text || '').trim();
  _sendMail(Session.getEffectiveUser().getEmail(), '[jjk 알림] ' + text.split('\n')[0].slice(0, 80), text);
  console.log('듀엣용 메일 발송');
}
// 집 탭 감시(2026-12-13, 매시 트리거): 탭이 08~22시 매시 올리는 tab_alive.txt 를 읽어
//  ① 멈춤: KST 10~22시에 마지막 표시가 2시간 넘게 묵으면 1번 알림, 다시 살아나면 알림 1번 후 풀어 둔다.
//  ② 배터리(부풂): 끝의 '배터리 N% T도 VmV' 가 40도 이상이거나 4.3V 초과(=배터리 보호 풀림)면 1번 알림.
// 원래 GitHub 예약(tab-alive.yml)이 했는데 11/24 이후 실행이 1건뿐이었다(2026-12-13 실측) — 그래서 여기로 옮겼다.
function tabWatch() {
  const r = UrlFetchApp.fetch('https://raw.githubusercontent.com/jaenamking1-collab/jjk/main/tab_alive.txt', { muteHttpExceptions: true });
  if (r.getResponseCode() !== 200) { console.log('tab_alive.txt 못 읽음 ' + r.getResponseCode()); return; }
  const t = r.getContentText().trim(), p = PropertiesService.getScriptProperties();
  const at = new Date(t.slice(0, 16).replace(' ', 'T') + ':00+09:00');
  const age = Math.round((Date.now() - at.getTime()) / 60000);
  const h = +Utilities.formatDate(new Date(), 'Asia/Seoul', 'H');
  console.log('탭 마지막 표시 ' + t.slice(0, 16) + ' (' + age + '분 전)');
  if (isNaN(age)) { console.log('시각을 못 읽음: ' + t.slice(0, 60)); return; }
  if (age > 120 && h >= 10 && h <= 22) {
    if (!p.getProperty('TAB_DEAD_ALERT')) {
      p.setProperty('TAB_DEAD_ALERT', '1');
      _tabAlert('🚨 집 갤럭시탭 중계가 ' + age + '분째 멈춤 — 탭 재부팅·Termux 확인 필요 (TIGER·PLUS 공지 지연 가능)');
    }
    return;   // 멈춘 동안의 배터리 값은 묵은 값이라 보지 않는다
  }
  if (age <= 120 && p.getProperty('TAB_DEAD_ALERT')) { p.deleteProperty('TAB_DEAD_ALERT'); _tabAlert('✅ 집 갤럭시탭 중계 다시 살아남 (' + t.slice(0, 16) + ')'); }
  const m = t.match(/배터리 \d+% (\d+)\.\d도 (\d+)mV/);
  if (!m) { console.log('배터리 값 없음'); return; }
  const temp = +m[1], mv = +m[2], msg = [];
  if (temp >= 40) msg.push('온도 ' + temp + '도');
  if (mv > 4300) msg.push('충전전압 ' + mv + 'mV(배터리 보호 풀림)');
  console.log('탭 배터리 ' + temp + '도 ' + mv + 'mV → ' + (msg.join(' ') || '정상'));
  if (!msg.length) { p.deleteProperty('TAB_BAT_ALERT'); return; }
  if (p.getProperty('TAB_BAT_ALERT')) return;
  p.setProperty('TAB_BAT_ALERT', '1');
  _tabAlert('🔋 집 갤럭시탭(부푼 배터리) 이상: ' + msg.join(' ') + ' — 충전기 뽑고 확인 필요');
}
function _tabAlert(text) {
  sendKakaoMemo(text);   // 텔레그램 + 듀엣 메일(sendKakaoMemo 가 둘 다 보낸다, 2026-12-13)
}
function _testMail() { _sendMail(Session.getEffectiveUser().getEmail(), '[시험] jjk 메일 발송기록 확인', '이 메일이 오고 발송기록 시트 맨 위에 같은 제목이 있으면 정상입니다.'); console.log('시험 메일 발송'); }
// 공개 분배금공지 페이지 '💬 의견 보내기'(2026-12-10 요청) — 방문자 한 줄을 텔레그램으로 받는다(발송기록 시트에도 남음).
// 누구나 부를 수 있는 공개 액션이라 막아 둔다: 한 줄 200자, 같은 글 반복 안 받음, 한 시간 10건·하루 40건까지.
function sendFeedback(msg) {
  msg = String(msg || '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
  if (msg.length < 2) return { success: false, error: '내용을 적어 주세요' };
  const cache = CacheService.getScriptCache(), now = new Date();
  const hk = 'fb_h_' + Utilities.formatDate(now, 'Asia/Seoul', 'yyyyMMddHH'), dk = 'fb_d_' + Utilities.formatDate(now, 'Asia/Seoul', 'yyyyMMdd');
  const nh = Number(cache.get(hk) || 0), nd = Number(cache.get(dk) || 0);
  if (nh >= 10 || nd >= 40) return { success: false, error: '지금은 의견이 많아 잠시 뒤에 다시 보내 주세요' };
  const same = 'fb_m_' + Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, msg, Utilities.Charset.UTF_8));
  if (cache.get(same)) return { success: true, dup: true };
  cache.putAll({ [hk]: String(nh + 1), [dk]: String(nd + 1), [same]: '1' }, 21600);
  const ok = sendKakaoMemo('💬 분배금공지 방문자 의견\n' + msg);
  return ok ? { success: true } : { success: false, error: '전송에 실패했습니다. 잠시 뒤 다시 시도해 주세요' };
}
function sendKakaoMemo(text) {
  // 카카오 토큰 갱신이 예외를 던지면 발송기록에도 안 남고 사라졌다 → 실패로 남기고 false(2026-12-10 점검)
  let ok;
  try { ok = _sendKakaoMemo(text); } catch (e) { console.log('sendKakaoMemo 실패 — ' + e); ok = false; }
  _logSent(ok === 'tg' ? '텔레그램' : '카카오톡', !!ok, text);
  // 모든 알림을 듀엣에도(2026-12-13 사용자). 메일이 실패해도 텔레그램 결과는 그대로 돌려준다.
  try { sendDuetMail(text); } catch (e) { console.log('듀엣 메일 실패 — ' + e); }
  return !!ok;
}
function _sendKakaoMemo(text) {
  try { if (_sendTelegram(text)) return 'tg'; } catch (e) { console.log('텔레그램 실패 — ' + e); }
  const token = _kakaoAccessToken();
  const template = {
    object_type: 'text',
    text: String(text).slice(0, 200),
    // ⛔ 여기에 _EXEC_URL(백엔드 API 주소)을 넣지 마라. 눌러도 JSON·오류 페이지만 나온다 —
    // 2026-09-12 에 사용자가 "링크 눌러도 잘못된 사이트 나옴"이라고 지적한 게 이것이다.
    // 그때 못 바꾼 이유는 카카오가 **개발자 콘솔에 등록된 도메인만** 허용하기 때문이었는데,
    // 2026-09-14 에 공개 페이지 도메인을 등록해 풀렸다(앱 > 제품 링크 관리 > 웹 도메인).
    link: { web_url: _NOTICE_PAGE_URL, mobile_web_url: _NOTICE_PAGE_URL }
  };
  const res = UrlFetchApp.fetch('https://kapi.kakao.com/v2/api/talk/memo/default/send', {
    method: 'post',
    headers: { Authorization: 'Bearer ' + token },
    payload: { template_object: JSON.stringify(template) },
    muteHttpExceptions: true
  });
  const ok = res.getResponseCode() === 200;
  if (!ok) console.log('카카오 발송 실패', res.getResponseCode(), res.getContentText());
  return ok;
}

// 분배금 원천징수율 표(비공개 시트 '세율표'): 종목명, 세율(%), 근거. 2026-10-08 키움 일반 계좌 거래내역의
// 실제 소득세·주민세 ÷ 분배금으로 만든 실측 + 검색 추정. 대시보드 '보유 기준 예상'이 일반 계좌 공시분을 세후로 바꿀 때 쓴다.
// ⛔ 이 표는 저장소에 넣지 않는다(보유 종목 목록이 드러난다) — 시트에서만 고친다.
const TAX_SHEET_ID = '1ptbvNkEMsbMvkIfZ550LbLCrzac9HcjIedkpL2NNbRQ';
// 확인용(runMaint): 건수만 찍는다 — 종목명은 공개 로그에 남기지 않는다
function _diagTaxRates() { CacheService.getScriptCache().remove('taxRates'); const r = getTaxRates(); console.log(' | 세율표 ' + r.length + '종목 · 0~2% ' + r.filter(x => x.rate <= 2).length + ' · 2~13% ' + r.filter(x => x.rate > 2 && x.rate < 13).length + ' · 13%↑ ' + r.filter(x => x.rate >= 13).length); return { n: r.length }; }
function getTaxRates() {
  const c = CacheService.getScriptCache(), hit = c.get('taxRates');
  if (hit) return JSON.parse(hit);
  const ss = SpreadsheetApp.openById(TAX_SHEET_ID), rows = ss.getSheets()[0].getDataRange().getValues();
  const autoSh = ss.getSheetByName('자동'), auto = autoSh && autoSh.getLastRow() > 1 ? autoSh.getRange(2, 1, autoSh.getLastRow() - 1, 3).getValues() : [];
  const out = auto.concat(rows.slice(1)).filter(r => r[0] !== '' && r[1] !== '' && !isNaN(Number(r[1])))   // 자동을 앞에 둬야 시트보다 먼저 맞는다
    .map(r => ({ name: String(r[0]).trim(), rate: Number(r[1]), src: String(r[2] || '') }));
  c.put('taxRates', JSON.stringify(out), 21600);
  return out;
}

// 세율 자동(2026-10-08) — 결과는 세율표 시트 '자동' 탭. KODEX: 삼성 상품 정보의 최근 회차 '과세 대상 분배금'(TAX_DIVID_A) ÷ 분배금 × 15.4.
// 해외형은 과표기준가 증분에 따라 달마다 바뀐다(나스닥100데일리OTM 7월 전액 과세 → 9·10월 0원). 매일 08:30 markInputCells 끝.
// 공개 데이터라 KODEX 분배 종목 전체를 받는다(보유 목록이 드러나지 않게). 이번 목록에 없는 종목은 지난 값을 둔다.
function refreshKodexTax() {
  const H = { muteHttpExceptions: true, headers: { 'User-Agent': 'Mozilla/5.0', 'Accept': 'application/json' } };
  const funds = {}, domestic = {}; let seen = 0;
  for (let page = 1; page <= 15; page++) {
    const res = UrlFetchApp.fetch('https://www.samsungfund.com/api/v1/kodex/distribution.do?pageNo=' + page + '&pageSize=100', H);
    if (res.getResponseCode() !== 200) break;
    const j = JSON.parse(res.getContentText('UTF-8')), list = j.dividList || [];
    if (!list.length) break;
    // 국내주식형은 뺀다: 공시 과세액과 실제 원천징수가 어긋났다(금융고배당타겟위클리 9/02 공시 35/144원, 실제 0원). 시트·규칙(0)을 쓴다.
    list.forEach(it => { if (!it.fid || !it.fNm) return; if (it.zeroinTypeLnm === '국내주식') domestic[it.fNm] = 1; else funds[it.fid] = it.fNm; });
    seen += list.length; if (seen >= (j.totalCnt || 9999)) break;
  }
  const ids = Object.keys(funds), got = {};
  const reps = UrlFetchApp.fetchAll(ids.map(id => Object.assign({ url: 'https://www.samsungfund.com/api/v1/kodex/product/' + id + '.do' }, H)));
  reps.forEach((res, i) => {
    try {
      const d = ((JSON.parse(res.getContentText('UTF-8')).info || {}).divideList || [])[0];
      if (!d || !(Number(d.DIVID_A) > 0)) return;
      got[funds[ids[i]]] = { name: funds[ids[i]], rate: Math.round(Number(d.TAX_DIVID_A) / Number(d.DIVID_A) * 154) / 10, src: '삼성 공시 ' + String(d.PAY_D || '').slice(4) };
    } catch (_) {}
  });
  const fresh = Object.keys(got).length;
  // 다른 운용사: SEIBRO 과표기준가로 min(분배금, 과표−10000). 해외형만 — KODEX 전체로 검증해 해외형 일치, 국내주식·리츠·채권은 식이 안 맞았다
  // (_diagTaxFormula 2026-10-08: 해외지수 30/33, 파생(커버드콜) 불일치 6건은 전부 국내). 국내형은 시트·종류 규칙(0 / 15.4)을 그대로 쓴다.
  let seiN = 0;
  try {
    const OVERSEAS = /미국|나스닥|S&P|글로벌|인도|차이나|중국|일본|테슬라|엔비디아|빅테크|선진국|유럽/;
    const latest = {};
    _seibroRows(45, 0).forEach(r => {
      if (/^KODEX/.test(r.nm) || !/해외지수|파생상품/.test(r.sort) || !OVERSEAS.test(r.nm) || /채권|국채|머니마켓|금리|달러/.test(r.nm)) return;
      if (!(r.amt > 0) || !(r.tax > 3000 && r.tax < 30000)) return;
      if (!latest[r.nm] || r.std > latest[r.nm].std) latest[r.nm] = r;
    });
    Object.keys(latest).forEach(nm => { const r = latest[nm]; if (got[nm]) return;
      got[nm] = { name: nm, rate: Math.round(Math.min(r.amt, Math.max(0, r.tax - 10000)) / r.amt * 154) / 10, src: 'SEIBRO 과표 ' + r.std.slice(4) }; seiN++; });
  } catch (e) { console.log(' | SEIBRO 실패 — ' + e); }
  const ss = SpreadsheetApp.openById(TAX_SHEET_ID), sh = ss.getSheetByName('자동') || ss.insertSheet('자동', ss.getSheets().length);
  const prev = sh.getLastRow() > 1 ? sh.getRange(2, 1, sh.getLastRow() - 1, 3).getValues() : [];
  prev.forEach(r => { if (r[0] && !got[r[0]] && !domestic[r[0]]) got[r[0]] = { name: String(r[0]), rate: Number(r[1]), src: String(r[2]) }; });   // 이번에 안 나온 종목은 지난 값 유지
  const out = Object.keys(got).map(k => got[k]);
  if (fresh || seiN) {
    sh.clearContents(); sh.getRange(1, 1, out.length + 1, 3).setValues([['종목명', '세율(%)', '근거(자동 — 매일 08:30 덮어씀)']].concat(out.map(r => [r.name, r.rate, r.src])));
    CacheService.getScriptCache().remove('taxRates');
  }
  console.log(' | 세율 자동 ' + out.length + '종목 (KODEX 공시 ' + fresh + '/' + reps.length + ' · SEIBRO 해외형 ' + seiN + ') · 0% ' + out.filter(r => r.rate === 0).length + ' · 일부 과세 ' + out.filter(r => r.rate > 0 && r.rate < 15.4).length + ' · 전액 ' + out.filter(r => r.rate >= 15.4).length);
  return { n: out.length, kodex: fresh, seibro: seiN };
}

// 검증용(runMaint): SEIBRO 과표기준가(TAXSTD)로 낸 과세액 min(분배금, max(0, TAXSTD-10000)) 이 삼성 공시 TAX_DIVID_A 와
// 맞는지 KODEX 분배 종목 **전체**로 센다(공개 데이터 전체라 보유 목록이 드러나지 않는다). 맞으면 이 식을 모든 운용사에 쓴다.
function _diagTaxFormula() {
  const H = { muteHttpExceptions: true, headers: { 'User-Agent': 'Mozilla/5.0', 'Accept': 'application/json' } };
  const funds = {};
  for (let page = 1; page <= 15; page++) {
    const res = UrlFetchApp.fetch('https://www.samsungfund.com/api/v1/kodex/distribution.do?pageNo=' + page + '&pageSize=100', H);
    if (res.getResponseCode() !== 200) break;
    const j = JSON.parse(res.getContentText('UTF-8')), list = j.dividList || [];
    if (!list.length) break;
    list.forEach(it => { if (it.fid && it.fNm) funds[it.fid] = it.fNm; });
    if (Object.keys(funds).length >= (j.totalCnt || 9999)) break;
  }
  const ids = Object.keys(funds);
  const reps = UrlFetchApp.fetchAll(ids.map(id => Object.assign({ url: 'https://www.samsungfund.com/api/v1/kodex/product/' + id + '.do' }, H)));
  const sei = _seibroRows(100, 0), key = s => String(s).replace(/\s|\(.*?\)/g, '');
  let ok = 0, bad = 0, miss = 0; const badList = [], bySort = {};
  reps.forEach((res, i) => {
    let L; try { L = ((JSON.parse(res.getContentText('UTF-8')).info || {}).divideList || []).slice(0, 3); } catch (_) { return; }
    L.forEach(d => {
      const r = sei.find(x => key(x.nm) === key(funds[ids[i]]) && x.std === String(d.BASIC_D));
      if (!r || !r.tax) { miss++; return; }
      const est = Math.min(r.amt, Math.max(0, Math.round(r.tax - 10000)));
      const hitOk = Math.abs(est - Number(d.TAX_DIVID_A)) <= 1, b = bySort[r.sort] = bySort[r.sort] || [0, 0]; b[hitOk ? 0 : 1]++;
      if (hitOk) ok++; else { bad++; if (badList.length < 15) badList.push(funds[ids[i]] + ' ' + d.BASIC_D + ' 분배' + r.amt + ' 과표' + r.tax + ' 식' + est + ' 공시' + d.TAX_DIVID_A); }
    });
  });
  console.log(' | 식 검증: 일치 ' + ok + ' · 불일치 ' + bad + ' · SEIBRO 없음 ' + miss + ' (KODEX ' + ids.length + '종목 × 최근 3회)');
  badList.forEach(b => console.log(' |   ' + b));
  Object.keys(bySort).forEach(k => console.log(' | 분류 ' + k + ': 일치 ' + bySort[k][0] + ' · 불일치 ' + bySort[k][1]));
  return { ok: ok, bad: bad, miss: miss };
}

// 카톡 버튼 링크가 실제로 나가는지 확인용(runMaint 전용). 카카오는 등록 안 된 도메인이면
// 발송 자체를 거부하므로, 성공(200)이면 도메인 등록이 됐다는 증거가 된다. '나에게 보내기'다.
function _testKakaoLink() {
  const ok = sendKakaoMemo('[테스트] 분배금공지 페이지 링크 확인 — 아래 버튼이 새 주소로 열리면 정상입니다. ' + _NOTICE_PAGE_URL);
  console.log(' | 발송 ' + (ok ? '성공 ✅' : '실패 ⛔') + ' · 링크 ' + _NOTICE_PAGE_URL);
  return { sent: ok, link: _NOTICE_PAGE_URL };
}

// 지금이 발송 허용 시간대(08~23시)인지
function _kakaoWithinWindow() {
  const h = parseInt(Utilities.formatDate(new Date(), 'Asia/Seoul', 'H'), 10);
  return h >= _KAKAO_SEND_FROM && h < _KAKAO_SEND_TO;
}

// 새 공지 메시지들을 대기열에 넣고, 발송 시간대면 즉시 flush(아니면 아침 8시 트리거가 발송).
function _notifyKakao(lines) {
  if (!lines || !lines.length) return;
  const props = PropertiesService.getScriptProperties();
  let queue = [];
  try { queue = JSON.parse(props.getProperty('KAKAO_PENDING') || '[]'); } catch(e) {}
  queue = queue.concat(lines);
  props.setProperty('KAKAO_PENDING', JSON.stringify(queue));
  if (_kakaoWithinWindow()) flushKakaoPending();
}

// 대기열을 한 통(최대 200자)으로 묶어 발송하고 비운다. 실패 시 대기열 유지(다음에 재시도).
// 반환값: 실제로 보냈으면 true (진단·호출부가 '갔는지'를 판별할 수 있게 한다. 대기열이 비어 보낼 게
// 없었으면 true — 실패가 아니다.)
function flushKakaoPending() {
  const props = PropertiesService.getScriptProperties();
  let queue = [];
  try { queue = JSON.parse(props.getProperty('KAKAO_PENDING') || '[]'); } catch(e) {}
  if (!queue.length) return true;
  // 텔레그램은 4천 자까지 된다. 200자로 자른 뒤 대기열을 비워 뒤 공지가 사라졌다(2026-12-10 점검). 카카오 대체 경로는 _sendKakaoMemo 가 200자로 자른다.
  const msg = ('📢 ETF 분배 알림\n' + queue.join('\n')).slice(0, 3500);
  let ok = false;
  try { ok = sendKakaoMemo(msg); } catch(e) { console.log('flushKakaoPending', e); }
  if (ok) props.deleteProperty('KAKAO_PENDING');
  return ok;
}

// ── 구글 캘린더 알림 (카톡 백업) ─────────────────────────────
// 카톡이 씹혀도 놓치지 않게, 새 공지를 구글 기본 캘린더에 "지금 울리는" 일정으로 등록한다.
// 야간 대기 규칙은 카톡과 동일(_kakaoWithinWindow 재사용) — 밤 공지는 아침 8시 flushCalPending이 발송.
// CalendarApp은 스크립트 소유 구글 계정 안에서 도므로 카톡처럼 토큰·네트워크로 실패할 일이 거의 없다.
// 첫 실행 시 구글이 캘린더 접근 권한을 한 번 물어본다(허용 필요). 설치는 맨 아래 '수동 실행' 참고.
// ⛔ 2026-11-13 사용자 결정: 분배금 공지는 이제 텔레그램(_notifyKakao 가 먼저 텔레그램으로 보냄)으로 오므로
// 캘린더 일정으로는 더 만들지 않는다. 남은 대기열만 비운다(워치독이 '적체'로 보지 않게).
function _notifyCal(lines) {
  PropertiesService.getScriptProperties().deleteProperty('CAL_PENDING');
  return;
  if (!lines || !lines.length) return;
  const props = PropertiesService.getScriptProperties();
  let queue = [];
  try { queue = JSON.parse(props.getProperty('CAL_PENDING') || '[]'); } catch(e) {}
  queue = queue.concat(lines);
  props.setProperty('CAL_PENDING', JSON.stringify(queue));
  if (_kakaoWithinWindow()) flushCalPending();
}

// 대기열을 구글 캘린더 일정 1건으로 만들고 비운다. 실패 시 대기열 유지(다음에 재시도).
// 반환값은 flushKakaoPending과 같은 규칙(보냈으면 true, 보낼 게 없으면 true).
// ⚠️ desc 계산을 try 안으로 옮겼다. 예전엔 try 밖이라 여기서 예외가 나면 함수 밖으로 튀어나가
// _notifyCal → checkAndLogAlerts 까지 올라갔다. 실제로 _EXEC_URL 이 미선언이던 8/5~8/12에
// 그 경로로 캘린더 알림이 통째로 죽었다.
function flushCalPending() {
  const props = PropertiesService.getScriptProperties();
  let queue = [];
  try { queue = JSON.parse(props.getProperty('CAL_PENDING') || '[]'); } catch(e) {}
  if (!queue.length) return true;
  try {
    const start = new Date();
    const end = new Date(start.getTime() + 10 * 60 * 1000); // 10분짜리
    // ⛔ 여기에 _EXEC_URL(백엔드 API 주소)을 넣지 마라 — 열면 JSON 이나 오류가 뜬다.
    // 사람이 열 주소만 준다: 분배금공지 페이지(비번 없음) + 폰 앱.
    const desc = queue.join('\n')
      + '\n\n분배금공지 페이지: ' + _NOTICE_PAGE_URL
      + '\n폰 앱: ' + _PHONE_APP_URL;
    // 제목에도 운용사를 넣어, 알림만 보고도 어디 공지인지 알게 한다.
    const who = queue.map(s => String(s).split(' ')[0]).filter((v, i, a) => v && a.indexOf(v) === i).join('·');
    const ev = CalendarApp.getDefaultCalendar()
      .createEvent('📢 ' + (who ? who + ' ' : '') + '분배금 공지', start, end, { description: desc });
    ev.addPopupReminder(0); // 시작(=지금) 시각에 팝업 알림
    props.deleteProperty('CAL_PENDING');
    return true;
  } catch(e) { console.log('flushCalPending', e); return false; }
}

// 예전에 캘린더로 보낸 '📢 … 분배금 공지' 일정을 지운다(2026-11-13 사용자: "달력에 분배금 공지는 다 지워").
// arg 'count' 면 세기만, 'delete' 면 지운다. 기본 캘린더 2024~2027 사이, 제목이 📢 로 시작하고 '분배금 공지'로 끝나는 것만.
function _deleteNoticeEvents(arg) {
  const cal = CalendarApp.getDefaultCalendar();
  const evs = cal.getEvents(new Date(2024, 0, 1), new Date(2028, 0, 1)).filter(e => /^📢 .*분배금 공지$/.test(e.getTitle()));
  const byMonth = {};
  evs.forEach(e => { const k = Utilities.formatDate(e.getStartTime(), 'Asia/Seoul', 'yyyy-MM'); byMonth[k] = (byMonth[k] || 0) + 1; });
  console.log('찾음 ' + evs.length + '개 ' + JSON.stringify(byMonth));
  if (arg !== 'delete') return evs.length;
  let n = 0;
  evs.forEach(e => { try { e.deleteEvent(); n++; } catch (x) { console.log('지우기 실패 ' + x); } });
  const left = cal.getEvents(new Date(2024, 0, 1), new Date(2028, 0, 1)).filter(e => /^📢 .*분배금 공지$/.test(e.getTitle())).length;
  console.log('지움 ' + n + '개, 남은 것 ' + left + '개');
  return n;
}

// ── 분배 알림 워치독 ──────────────────────────────────
// 왜: 2026-08-05~08-12에 알림이 전면 중단됐는데 아무도 몰랐다(_EXEC_URL 미선언 → 카톡·캘린더 동시 사망,
// 대기열에 7건이 8일간 갇힘). 근본 문제는 **'침묵'과 '정상'이 구별되지 않는다**는 것 —
//  ① 실패를 알리는 통로가 고장난 그 통로였고 ② _addAlert 중복억제로 경고는 한 번만 남고
//  ③ 그 기록은 앱 🔔 패널에서만 보였다. 그래서 둘을 구별하게 만든다:
//  · 이상이 있으면 **Gmail**로 보고 — 카톡·캘린더와 독립된 구글 서비스라 같이 죽지 않는다.
//  · 월요일엔 이상이 없어도 카톡으로 '정상' 신호를 보낸다 → 통로가 죽으면 사용자에게
//    침묵이 아니라 '월요일 신호가 안 왔다'로 드러난다.
// 설계: docs/superpowers/specs/2026-08-12-dist-alert-watchdog-design.md
// 트리거 설치는 맨 아래 '수동 실행'의 setupWatchdogTrigger() 참고. 이상을 고치지는 않고 보고만 한다.
const WD_QUEUE_STUCK_HOURS = 6;   // 대기열이 이 시간 넘게 안 비면 발송 사망으로 본다(발송창이 08~23시이므로 기회는 충분했다는 뜻)
const WD_RESEND_DAYS       = 3;   // 같은 이상은 이 간격으로만 재발송(매일 같은 메일이 쌓이지 않게)
const WD_WINDOW_GRACE_DAYS = 3;   // 공지창 시작 후 이 일수가 지나야 '지연'으로 판정(창 초반엔 아직 안 올라온 게 정상)
// 선갱신(refreshAllDistributions)이 이 시간 넘게 안 돌면 트리거 정지로 본다.
// 05시 1회 + 워치독 08:30이므로 정상이면 3.5시간, 한 번만 걸러도 27.5시간 → 26이면 1회 누락부터 잡힌다.
const WD_PIPELINE_DEAD_HOURS = 26;

function distWatchdog() {
  const props = PropertiesService.getScriptProperties();
  const now = new Date();
  const problems = [];

  // ① 발송 전제 조건 — 이번 사고의 직접 원인부터 본다.
  let execOk = false;
  try { execOk = typeof _EXEC_URL === 'string' && /^https:/.test(_EXEC_URL); } catch(e) {}
  if (!execOk) problems.push('발송 링크 상수(_EXEC_URL)가 없거나 값이 이상하다 → 카톡·캘린더가 둘 다 죽는다');
  if (!props.getProperty('KAKAO_REST_KEY'))      problems.push('스크립트 속성 KAKAO_REST_KEY 없음');
  if (!props.getProperty('KAKAO_REFRESH_TOKEN')) problems.push('스크립트 속성 KAKAO_REFRESH_TOKEN 없음');
  try { CalendarApp.getDefaultCalendar().getName(); } catch(e) { problems.push('캘린더 접근 실패: ' + e); }

  // ② 대기열 적체 — 큐에 타임스탬프가 없으므로 '비어있지 않은 것을 처음 본 시각'을 따로 기록해 나이를 재다.
  const stuck = ['KAKAO_PENDING', 'CAL_PENDING'].filter(k => (props.getProperty(k) || '[]') !== '[]');
  if (!stuck.length) {
    props.deleteProperty('WD_QUEUE_SINCE');
  } else {
    const since = props.getProperty('WD_QUEUE_SINCE');
    if (!since) {
      props.setProperty('WD_QUEUE_SINCE', now.toISOString());
    } else {
      const hrs = (now.getTime() - new Date(since).getTime()) / 3600000;
      if (hrs >= WD_QUEUE_STUCK_HOURS)
        problems.push('대기열이 ' + Math.floor(hrs) + '시간째 안 비었다(' + stuck.join(', ') + ') → 발송 실패 중');
    }
  }

  // ③ 파이프라인 정지  ④ 파서 0건·공지 지연
  const day      = Number(Utilities.formatDate(now, 'Asia/Seoul', 'd'));
  const curMonth = Number(Utilities.formatDate(now, 'Asia/Seoul', 'M'));
  const winStart = day <= 20 ? 8 : 23;                    // 월중창 8일 시작 / 월말창 23일 시작
  const judgeDelay = _inNoticeWindow(day) && day >= winStart + WD_WINDOW_GRACE_DAYS;

  // 파이프라인 생존은 '선갱신이 돌았는가'로 본다(refreshAllDistributions가 남기는 WD_LAST_REFRESH).
  // ⚠️ 예전엔 getDistributionAll의 stale/0건으로 판정했는데 그건 **화면용 캐시 신선도(2시간 TTL)**다.
  // 새 회차 공지가 아직 안 올라온 매달 21~25일·1~7일엔 6개사가 전부 stale + 0건이 되는 게 정상인데,
  // 소스당 2건씩 올려 '[분배알림 이상] 12건' 오경보를 냈다(2026-08-24 실제 발생).
  // 게다가 파서를 돌리지도 않고(캐시만 읽는다) '파서 점검 필요'라고 써서 엉뚱한 곳을 보게 만들었다.
  const beat = props.getProperty('WD_LAST_REFRESH');
  const beatH = beat ? (now.getTime() - new Date(beat).getTime()) / 3600000 : null;
  const pipelineDead = beatH === null || beatH > WD_PIPELINE_DEAD_HOURS;
  // 공휴일 표는 손으로 적는다(Code.gs·calc.js·portfolio.html·dist_notice.html 네 곳). 12월인데 다음 해가 없으면 알린다 — 없으면 1월부터 날짜 계산이 틀어진다.
  const _ny = new Date().getFullYear() + 1;
  if (new Date().getMonth() === 11 && !KR_HOLIDAYS[_ny + '-1-1']) problems.push(_ny + '년 공휴일 표 없음 — KR_HOLIDAYS(서버)·HOLIDAYS(calc.js·앱·공개 페이지) 네 곳에 추가 필요');
  if (beatH === null) problems.push('선갱신 기록(WD_LAST_REFRESH) 없음 — 아직 한 번도 안 돌았다(방금 배포했다면 내일 05시 이후 확인)');
  else if (pipelineDead)
    problems.push('분배 선갱신이 ' + Math.floor(beatH) + '시간째 안 돌았다 — 트리거 정지 의심(편집기에서 수리() 실행)');

  // 종목 위험 점검(checkRiskAlerts, 매일 19시)이 사흘 넘게 성공하지 못함 — 조용하면 '이상 없음'과 구별이 안 된다
  const riskOk = props.getProperty('RISK_LAST_OK');
  if (!riskOk || now.getTime() - new Date(riskOk).getTime() > 3 * 864e5) problems.push('보유 ETF 순자산 점검이 사흘 넘게 안 됨 — maint _diagRisk 로 확인');

  let all = null;
  try { all = getDistributionAll(); } catch(e) { problems.push('getDistributionAll 실패: ' + e); }
  const sources = (all && all.sources) || {};
  const lines = [];
  DIST_SOURCE_IDS.forEach(s => {
    const r = sources[s];
    if (!r) { problems.push(s + ' 응답 없음'); return; }
    let fp;
    try { fp = _fingerprint(s, r); } catch(e) { problems.push(s + ' 지문 계산 실패: ' + e); return; }
    // 0건·공시일 없음은 '공지가 올라왔어야 할 시점'(창 시작 + 유예일)에만 사고로 본다.
    // 선갱신이 멎었으면 데이터가 낡은 게 당연하므로 운용사를 탓하지 않는다 — 원인 한 줄만 남긴다.
    const judge = judgeDelay && !pipelineDead;
    if (judge && !fp.hasItems) problems.push(s + ' 종목 0건 — 파서 점검 필요');
    else if (judge && fp.hasItems && _pubMonth(fp.pubDate) !== curMonth)
      problems.push(s + ' 이번 달 공시일 없음(현재 ' + (fp.pubDate || '없음') + ') — 공지 지연 또는 파서 이상');
    // 한 운용사만 영업일 이틀 넘게 그대로 — 서버가 그 사이트를 못 읽는 중이다(2026-11-09~11 PLUS: 이틀간 조용히 멈춰 11/10 공지를 놓쳤다).
    // 하루짜리 일시 실패는 알리지 않는다(사용자 결정 2026-11-11: 이틀 이상 위험할 때만).
    if (!pipelineDead && r.savedAt) {
      const at = new Date(String(r.savedAt).replace(/\s*\(.*\)$/, ''));
      let biz = 0;
      for (let d = new Date(at.getTime() + 864e5); !isNaN(at) && d <= now && biz < 9; d = new Date(d.getTime() + 864e5)) if (!_isOffDay(d)) biz++;
      if (biz >= 2) problems.push(s + ' 자료가 영업일 ' + biz + '일째 그대로 — 서버가 운용사 사이트를 못 읽는 중');
    }
    // itemCount 는 attachDistHistory 로 **직전 2회차가 병합된** 목록의 건수다(분배캐시 행은 이번 회차만).
    // 그냥 '37건'으로 찍으면 이번 회차 종목 수로 읽힌다 — 실제로 그렇게 오해했다(2026-08-28).
    lines.push(s + ' ' + fp.itemCount + '건(이력 포함) / 공시일 ' + (fp.pubDate || '-') + (r.stale ? ' (캐시)' : ''));
  });

  // 월요일 하트비트 — 대기열을 거치지 않고 직접 보낸다(정상 신호가 분배 알림에 섞이지 않게).
  // 요일은 'u' 같은 포맷 문자에 의존하지 않고 날짜 문자열에서 직접 계산한다(0=일 … 1=월).
  const ymd = Utilities.formatDate(now, 'Asia/Seoul', 'yyyy-MM-dd');
  let heartbeat = '';
  if (new Date(ymd + 'T00:00:00Z').getUTCDay() === 1) {
    let ok = false;
    try { ok = sendKakaoMemo('✅ 분배 알림 정상 (' + ymd + ')\n' + lines.join('\n')); }
    catch(e) { console.log('하트비트 예외', e); }
    heartbeat = ok ? '성공' : '실패';
    if (!ok) problems.push('주간 정상신호 카톡 발송 실패 → 카톡 통로가 죽어 있다');
  }

  // 보고 — 이상이 있을 때만 메일. 같은 이상이면 WD_RESEND_DAYS 간격으로만.
  let mailed = false;
  if (problems.length) {
    const sig = problems.slice().sort().join('|');
    let last = {};
    try { last = JSON.parse(props.getProperty('WD_LAST') || '{}'); } catch(e) {}
    const days = last.ts ? (now.getTime() - new Date(last.ts).getTime()) / 86400000 : 999;
    if (last.sig !== sig || days >= WD_RESEND_DAYS) {
      const body = '분배 알림 파이프라인 점검에서 이상이 발견됐습니다.\n\n'
        + problems.map((p, i) => (i + 1) + ') ' + p).join('\n')
        + '\n\n[현재 파싱 상태]\n' + lines.join('\n')
        + (heartbeat ? '\n\n주간 정상신호(카톡): ' + heartbeat : '')
        + '\n\n확인 방법: Apps Script 편집기에서 _diagDistAlert() 로 상태를 보고,'
        + ' _diagSendNow() 로 실제 발송을 시험하세요.'
        + '\n앱: ' + _NOTICE_PAGE_URL + '  /  ' + _PHONE_APP_URL;
      try {
        _sendMail(Session.getEffectiveUser().getEmail(),
          '[분배알림 이상] ' + problems.length + '건 — ' + Utilities.formatDate(now, 'Asia/Seoul', 'MM-dd HH:mm'), body);
        props.setProperty('WD_LAST', JSON.stringify({ sig: sig, ts: now.toISOString() }));
        mailed = true;
      } catch(e) { console.log('워치독 메일 실패', e); }
    } else {
      console.log('같은 이상이 ' + WD_RESEND_DAYS + '일 내 이미 보고됨 — 메일 생략');
    }
  } else {
    props.deleteProperty('WD_LAST');
  }

  console.log('워치독: 이상 ' + problems.length + '건' + (mailed ? ' (메일 발송)' : '')
              + (heartbeat ? ' / 하트비트 ' + heartbeat : ''));
  problems.forEach(p => console.log('  ⚠ ' + p));
  lines.forEach(l => console.log('  · ' + l));
  return { problems: problems, mailed: mailed, heartbeat: heartbeat };
}

// 보유 종목 현재가·등락률을 네이버/야후에서 직접 받는다. { 티커: {current, prev, change} }
// 왜: 예전엔 프론트가 '주식상황' 시트(getSheetData)를 읽어 현재가를 얻었는데, 그 시트가 실시간 시세
// 수식이라 열 때마다 재계산돼 캐시 미스 시 10~50초가 걸렸다(2026-08-05 실측). 시세는 여기서 받고
// '주식상황'은 원래 용도인 동기화 전용으로 남긴다.
// 국내는 네이버 폴링 API가 콤마로 여러 종목을 한 번에 준다(ETF·일반주 모두) → 호출 1회.
// 해외는 야후 배치(v7 quote)가 401이라 종목별 호출을 UrlFetchApp.fetchAll로 한 실행에서 병렬 처리.
// 키는 holdings에 저장된 티커 원문 그대로 쓴다(프론트가 그 값으로 조회하므로 6자리 보정본을 키로 쓰면 안 맞는다).
function getLivePrices() {
  const cache = CacheService.getScriptCache();
  const hit = cache.get('liveprices_v1');
  if (hit) return JSON.parse(hit);

  const krw = {}, usd = [];   // krw: 조회코드 → 원문티커
  getHoldings().forEach(h => {
    const orig = (h.ticker || '').toString().replace(/^'/, '').trim().toUpperCase();
    if (!orig) return;
    if (String(h.currency).toUpperCase() === 'KRW') krw[padTicker(orig, 'KRW')] = orig;
    else if (usd.indexOf(orig) < 0) usd.push(orig);
  });

  const prices = {};
  const codes = Object.keys(krw);
  if (codes.length) {
    try {
      const res = UrlFetchApp.fetch('https://polling.finance.naver.com/api/realtime/domestic/stock/' + codes.join(','),
        { muteHttpExceptions: true });
      const num = v => parseFloat(String(v == null ? '' : v).replace(/,/g, '')) || 0;
      ((JSON.parse(res.getContentText()) || {}).datas || []).forEach(d => {
        const key = krw[String(d.itemCode || '').toUpperCase()];
        const cur = num(d.closePrice || d.tradePrice);
        if (!key || !cur) return;
        const diff = num(d.compareToPreviousClosePrice);
        prices[key] = { current: cur, prev: cur - diff > 0 ? cur - diff : 0, change: parseFloat(d.fluctuationsRatio) || 0 };
      });
    } catch(e) { console.log('getLivePrices KRW', e); }
  }
  if (usd.length) {
    try {
      const reqs = usd.map(t => ({
        url: 'https://query1.finance.yahoo.com/v8/finance/chart/' + encodeURIComponent(t) + '?interval=1d&range=1d',
        muteHttpExceptions: true, headers: { 'User-Agent': 'Mozilla/5.0' }
      }));
      UrlFetchApp.fetchAll(reqs).forEach((res, i) => {
        try {
          const meta = ((((JSON.parse(res.getContentText()) || {}).chart || {}).result || [])[0] || {}).meta;
          const cur = meta && parseFloat(meta.regularMarketPrice) || 0;
          if (!cur) return;
          const prev = (meta && parseFloat(meta.chartPreviousClose)) || 0;
          prices[usd[i]] = { current: cur, prev: prev, change: prev ? Math.round((cur - prev) / prev * 10000) / 100 : 0 };
        } catch(e) {}
      });
    } catch(e) { console.log('getLivePrices USD', e); }
  }
  // ⛔ 못 받은 종목은 **종목별로** '주식상황' 시트 현재가(GOOGLEFINANCE)로 메운다.
  // 예전엔 한 종목이라도 받으면 이 목록만 썼다(프론트 fetchPriceItems 의 시트 폴백은 전부 실패할 때만 돈다).
  // 야후가 구글 서버 요청을 자주 막아 해외 7종목씩(은경·재남 해외 계좌)이 '시세없음' → 평단으로 계산돼
  // 평가손익 0으로 보였고, 성적표·포트폴리오가 증권사 화면과 어긋났다(2026-09-28 _diagScorecard 로 확인).
  const all = codes.map(c => krw[c]).concat(usd);
  if (all.some(t => !prices[t])) {
    try {
      (getSheetData().items || []).forEach(it => {
        let t = String(it.ticker || '').replace(/^'/, '').trim().toUpperCase();
        if (/^\d{1,5}$/.test(t)) t = ('000000' + t).slice(-6);   // 시트가 069500 → 69500 으로 먹은 경우
        const cur = parseFloat(it.current);
        if (t && cur && !prices[t] && all.indexOf(t) >= 0) prices[t] = { current: cur, prev: 0, change: parseFloat(it.change) || 0, src: 'sheet' };
      });
    } catch(e) { console.log('getLivePrices 시트 폴백', e); }
  }

  const out = { success: true, prices: prices };
  if (Object.keys(prices).length) { try { cache.put('liveprices_v1', JSON.stringify(out), 60); } catch(e) {} }
  return out;
}

// ── 외부 '주식상황' 시트용 현재가 CSV ──
// 왜 필요한가: 그 시트는 종목마다 `IMPORTXML(finance.naver.com/item/sise.naver…, "/html/body/div[3]/…")`
// 로 **HTML 을 절대경로 XPath 로 긁고 있었다.** 2026-09-11 에 61개 한국 종목이 전부 #N/A 가 됐다
// (미국 종목은 GOOGLEFINANCE 라 멀쩡했다). 확인해 보니 네이버가 'Npay 증권'으로 개편되면서
// `//title` 조차 종목명 없이 'Npay 증권'만 온다 — 페이지가 JS 렌더링으로 바뀐 것이라
// **XPath 를 어떻게 고쳐도 IMPORTXML 로는 값을 못 가져온다.**
//
// 앱은 같은 값을 JSON API 로 이미 안정적으로 받고 있다(getLivePrices → polling.finance.naver.com).
// 그걸 CSV 로 내보내 시트가 재사용하게 한다:
//   · HTML 구조 변경에 안 깨진다
//   · 한국 종목을 콤마로 묶어 **API 1회** 호출(IMPORTXML 61개 → IMPORTDATA 1개)
//   · getLivePrices 의 60초 캐시를 그대로 탄다
//
// 시트 사용법(현재가 열 대신 어디든 한 칸):
//   =IMPORTDATA("<웹앱 /exec>?action=getPricesCsv")
// 그러면 ticker,price 두 열이 내려오고, 현재가 칸은 그 범위를 VLOOKUP 하면 된다:
//   =IFERROR(VLOOKUP(B6, $AZ$1:$BA, 2, FALSE), "")
//
// tickers 파라미터(콤마 구분)를 주면 **앱 보유목록에 없는 종목도** 채워 준다.
// 왜: getLivePrices 는 holdings 만 돈다. 시트에는 앱에 등록 안 한 종목이 섞여 있어
// (2026-09-11: 329200 TIGER 리츠부동산인프라) 그 칸만 빈 채로 남았다.
// 시트에서: ...&tickers=" & TEXTJOIN(",",1,주식상황!$B$5:$B$70)
// 보유 종목은 여전히 getLivePrices 한 번으로 끝내고, **모자란 것만** 개별 조회한다
// (getStockPrice 는 6시간 캐시가 있어 부담이 작다).
function getPricesCsv(tickers) {
  const p = (getLivePrices() || {}).prices || {};
  const rows = ['ticker,price'];
  const seen = {};
  Object.keys(p).forEach(t => {
    const c = p[t] && p[t].current;
    if (!c) return;
    // 공개 액션이다 — 펀드·예금·현금(F-/B-/D-/CASH-) 같은 가짜 티커는 시트 G값(=평가액)이 그대로
    // 실려 나가므로 뺀다. 시트 쪽 요청식도 이 모양(영숫자 4~7자)만 쓴다(2026-09-29).
    if (!/^[0-9A-Za-z]{4,7}$/.test(t) || /^CASH/i.test(t)) return;
    rows.push(t + ',' + c);
    seen[t.toUpperCase()] = true;
  });
  // 공개 액션이라 개수·모양을 묶는다: 수천 개를 넣으면 하루 외부요청 한도를 남이 태울 수 있었다(2026-12-10 점검)
  String(tickers || '').split(',').slice(0, 80).forEach(raw => {
    const t = raw.trim().toUpperCase();
    if (!t || seen[t] || !/^[0-9A-Z.]{1,10}$/.test(t)) return;
    seen[t] = true;                                  // 시트에 중복 나열돼도 한 번만 조회
    try {
      const r = getStockPrice(t, /^[A-Z.]+$/.test(t) ? 'USD' : 'KRW');
      if (r && r.success && r.current) rows.push(t + ',' + r.current);
    } catch(e) {}
  });
  return rows.join('\n');
}

function getSheetData(force) {
  // '주식상황' 시트는 실시간 시세 수식 재계산 때문에 읽기가 매우 무겁고 편차가 크다
  // (2026-08-05 실측: 캐시 히트 1.7초 vs 미스 12·14·38·50초). 부팅·종목관리·엑셀 등 6곳에서
  // 호출하므로 캐시가 만료될 때마다 누군가 이 10~50초를 뒤집어쓴다 → TTL을 3분에서 10분으로 늘려
  // 그 확률을 1/3로 줄인다. 시세가 10분까지 지연되지만 배당 포트폴리오 추적엔 충분하고,
  // 동기화(force=1)는 캐시를 건너뛰므로 항상 최신 시트 값을 본다.
  const cache = CacheService.getScriptCache();
  const hit = force ? null : cache.get('sheetData_v1');
  if (hit) return JSON.parse(hit);

  const sheet = SpreadsheetApp.openById('19UsD0Tz6YL2eDoLdocL0ify8NLbUYSHaOOV-jtDqNLU').getSheetByName('주식상황');
  const rows = sheet.getDataRange().getValues();
  const items = [];
  let account = '';
  for (let i = 2; i < rows.length; i++) {
    const r = rows[i];
    if (r[0]) account = r[0].toString().trim();
    const ticker = r[1] ? r[1].toString().trim() : '';
    if (!ticker) continue;
    const currentKrw = parseFloat(r[6]) || 0;
    const currentUsd = parseFloat(r[7]) || 0;
    const change = r[13] ? r[13].toString().replace('▼','-').replace('%','').trim() : '';
    const qty = parseFloat(r[3]) || 0;
    const avgKrw = parseFloat(r[4]) || 0;
    const avgUsd = parseFloat(r[5]) || 0;
    const currency = currentKrw ? 'KRW' : 'USD';
    items.push({
      account, ticker,
      name: r[2] ? r[2].toString().trim() : '',
      quantity: qty,
      avg_price: currency === 'KRW' ? avgKrw : avgUsd,
      current: currentKrw || currentUsd,
      currency,
      change: parseFloat(change) || 0
    });
  }
  const out = { success: true, items };
  try { cache.put('sheetData_v1', JSON.stringify(out), 600); } catch(e) {} // 10분. 100KB 초과 시 캐시 생략
  return out;
}

function getDivSheetData(year) {
  const ss = SpreadsheetApp.openById('19UsD0Tz6YL2eDoLdocL0ify8NLbUYSHaOOV-jtDqNLU');
  const curYear = String(new Date().getFullYear());
  const target = String(year || curYear);

  // 연도별 전용 탭(분배금2025 등)이 있으면 그걸 쓰고(1월=G열),
  // 없으면 기본 '분배금' 탭에서 해당 연도 블록을 찾는다.
  // 이 시트는 연도 블록이 좌→우로 나란히 있고(2026=G:R, 2025=X:AI …),
  // 각 블록 상단에 'YYYY년' 라벨이 그 블록의 1월 열에 붙어있다. 그 라벨 열을 1월로 잡는다.
  const tab = ss.getSheetByName('분배금' + target);
  const sheet = tab || ss.getSheetByName('분배금');
  const rows = sheet.getDataRange().getValues();

  let startCol = 6; // 기본: G열(0-based idx 6) = 1월
  if (!tab) {
    startCol = -1;
    for (let hr = 0; hr < 3 && startCol < 0; hr++) {
      const hrow = rows[hr] || [];
      for (let c = 0; c < hrow.length; c++) {
        if (String(hrow[c] || '').replace(/\s/g, '') === target + '년') { startCol = c; break; }
      }
    }
    if (startCol < 0) {
      // ⛔ 올해 라벨이 없다고 G열을 1월로 보지 마라 — 새해 첫날 G열은 아직 지난해 칸이라, 동기화가 지난해 금액을 올해 것으로 넣자고 했을 것이다(2026-12-24 점검).
      if (target === curYear) return { success: false, error: "분배금 시트에 '" + target + "년' 칸이 아직 없습니다", items: [] };
      return { success: true, items: [] };             // 그 연도 블록이 시트에 없음
    }
  }

  const items = [];
  let account = '', ticker = '', currency = 'KRW';
  for (let i = 3; i < rows.length; i++) {
    const r = rows[i];
    if (r[0] && r[0].toString().trim()) account = r[0].toString().trim();
    if (r[1] && r[1].toString().trim()) ticker = r[1].toString().trim();
    if (!ticker || !account) continue;
    currency = /^[A-Z]+$/.test(ticker) ? 'USD' : 'KRW';
    const item = { account, ticker, currency };
    for (let m = 1; m <= 12; m++) {
      item['m' + m] = parseFloat(r[startCol + m - 1]) || 0;   // 연도 블록의 1월부터 12칸
    }
    if (Object.keys(item).some(k => k.startsWith('m') && item[k] > 0)) items.push(item);
  }
  return { success: true, items };
}

// 분배금 탭의 월별 금액 칸에서 노란색으로 표시된 신규 입력칸을, 처음 노랗게 보인 날로부터
// YELLOW_CLEAR_DAYS일 지나면 배경을 지운다(월중/월말 색 헷갈림 방지). 올해뿐 아니라
// 2025·2024 등 모든 연도 블록을 대상으로 한다(묵은 노랑도 정리). 라벨·헤더·D열 배당구분 색은
// 월별 금액 칸 바깥이라 영향 없음. 추적 기록은 앱 DB의 '_노란셀추적' 탭.
// (트리거 설치는 맨 아래 '수동 실행'의 setupYellowClearTrigger(), 누적분 즉시정리는 clearAllYellowNow() 참고.)
const YELLOW_CLEAR_DAYS = 7;

// 분배금 탭에서 모든 연도 블록의 월별칸(각 블록 1월~12월) 컬럼 인덱스 목록.
// 연도블록 라벨('YYYY년')은 각 블록 1월 열에 붙어있음(getDivSheetData 규칙). 연도별 전용 탭이면 G:R 한 블록.
function _monthCols(isYearTab, values) {
  const cols = [];
  const push12 = s => { for (let m = 0; m < 12; m++) cols.push(s + m); };
  if (isYearTab) { push12(6); return cols; }            // 전용 탭: G(6)~R
  for (let hr = 0; hr < 3; hr++) {
    const hrow = values[hr] || [];
    for (let c = 0; c < hrow.length; c++) {
      if (/^\d{4}년$/.test(String(hrow[c] || '').replace(/\s/g, ''))) push12(c);
    }
  }
  if (!cols.length) push12(6);                          // 라벨 못 찾으면 올해 기본 위치
  return cols;
}

function clearOldYellowCells() {
  const ss = SpreadsheetApp.openById('19UsD0Tz6YL2eDoLdocL0ify8NLbUYSHaOOV-jtDqNLU');
  const tab = ss.getSheetByName('분배금' + new Date().getFullYear());
  const sheet = tab || ss.getSheetByName('분배금');
  if (!sheet) return;

  const range = sheet.getDataRange();
  const values = range.getValues();
  const bgs = range.getBackgrounds();
  const cols = _monthCols(!!tab, values);               // 모든 연도 블록의 월별칸

  // 추적 로드 (a1 → 최초발견 'yyyy-MM-dd')
  const trackSheet = _getOrCreateSheet('_노란셀추적', ['셀', '최초발견']);
  const trackRows = trackSheet.getLastRow() > 1
    ? trackSheet.getRange(2, 1, trackSheet.getLastRow() - 1, 2).getValues() : [];
  const seen = {};
  trackRows.forEach(r => { if (r[0]) seen[String(r[0])] = _ymd(r[1]); });

  const todayStr = Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd');
  const nextSeen = {};   // 이번 실행 후 유지할 추적 (아직 노랗고 7일 안 지난 것)
  const toClear = [];    // 배경 지울 A1

  for (let i = 4; i < values.length; i++) {             // 5행(0-based 4)부터 = 데이터 (헤더·총계행 제외)
    const bgRow = bgs[i] || [];
    for (const c of cols) {
      if (c >= bgRow.length) continue;
      if (!(parseFloat(values[i][c]) > 0)) continue;    // 숫자 든 칸만
      if (!_isYellow(bgRow[c])) continue;               // 노랑 계열만
      const a1 = sheet.getRange(i + 1, c + 1).getA1Notation();
      const first = seen[a1] || todayStr;               // 처음 보면 오늘로 기록
      if (_daysBetween(first, todayStr) >= YELLOW_CLEAR_DAYS) toClear.push(a1);
      else nextSeen[a1] = first;
    }
  }

  toClear.forEach(a1 => sheet.getRange(a1).setBackground(null)); // 흰색(기본)으로 복원

  // 추적 시트 재작성 (현재 노랗고 안 지운 것만 유지 → 직접 지운 칸은 자동 정리)
  if (trackSheet.getLastRow() > 1) trackSheet.getRange(2, 1, trackSheet.getLastRow() - 1, 2).clearContent();
  const out = Object.keys(nextSeen).map(a1 => [a1, nextSeen[a1]]);
  if (out.length) trackSheet.getRange(2, 1, out.length, 2).setValues(out);
}

// ── 입력할 칸 노란색 표시 ─────────────────────────
// 분배금이 **실제로 들어오는 때**에만, 그 돈이 적힐 칸을 노랗게 칠한다.
// ⛔ 예전엔 '10일 이후면 이번 달' 식으로 **회차를 안 가리고** 이번 달 칸을 칠했다. 월중·월말
//    두 회차가 한 달에 있는데 그걸 구분 못 하니, 월배당 행 48개 중 46개가 통째로 노래져
//    "분배금 탭이 다 노란색"이 됐다(2026-09-21 사용자 지적). 게다가 시트에 붙은 다른
//    스크립트(markDivInputCells)는 제대로 된 규칙으로 칠하고 있어서, 둘이 같은 칸을 놓고 싸웠다.
// ✅ 규칙은 그 스크립트와 **같게** 맞춘다:
//    · 지급일이 오늘 ±2일 안인 회차만 (그 돈이 들어오는 때다)
//    · 칠할 달 = **지급일의 달** (8월말 회차는 9/2 지급이라 9월 칸이다)
//    · D열이 '월중'/'월말'인 행만, B열 티커가 영문인 해외 종목은 제외
//    · 이미 값이 있는 칸은 건드리지 않는다
// 안 채운 채 남은 지난 표시는 매번 먼저 지운다(빈 칸이라 clearOldYellowCells의 7일 규칙엔 안 걸림).
// (트리거 설치는 맨 아래 '수동 실행'의 setupInputMarkTrigger() 참고.)
const MARK_COLOR = '#ffff00';

// 분배금 탭에서 특정 연도 블록의 1월 컬럼 인덱스. 못 찾으면 -1.
function _yearBlockStart(isYearTab, values, year) {
  if (isYearTab) return 6;                               // 전용 탭: G(6)=1월
  for (let hr = 0; hr < 3; hr++) {
    const hrow = values[hr] || [];
    for (let c = 0; c < hrow.length; c++) {
      if (String(hrow[c] || '').replace(/\s/g, '') === year + '년') return c;
    }
  }
  return -1;
}

// 지급일이 오늘 ±2일 안인 회차 → {회차: 지급월}. 없으면 빈 객체.
// getDistributionAll 은 같은 스크립트 안에 있으니 HTTP 로 부르지 않는다(실행 슬롯 아낌).
function _payoutCycles() {
  const out = {};
  let sources;
  try { sources = (getDistributionAll() || {}).sources || {}; }
  catch(e) { console.log('분배 조회 실패 — ' + e); return out; }
  const now = new Date();
  const y = parseInt(Utilities.formatDate(now, 'Asia/Seoul', 'yyyy'), 10);
  const t0 = new Date(y, parseInt(Utilities.formatDate(now, 'Asia/Seoul', 'M'), 10) - 1,
                      parseInt(Utilities.formatDate(now, 'Asia/Seoul', 'd'), 10));
  Object.keys(sources).forEach(src => {
    ((sources[src] || {}).items || []).forEach(it => {
      if (it.hist || it._side) return;                       // 과거 회차 병합분·따로 나온 분배(국고채3년) 제외
      const m = /(\d{1,2})\s*월\s*(\d{1,2})\s*일|(\d{1,2})\s*[\/.]\s*(\d{1,2})/
        .exec(String((it.sched || {})['지급일'] || ''));
      if (!m) return;
      const mon = parseInt(m[1] || m[3], 10), day = parseInt(m[2] || m[4], 10);
      let cyc = it.cycle;
      if (cyc !== '월중' && cyc !== '월말') cyc = (day >= 25 ? '월말' : '월중');
      // 연말연초: 12월 지급을 1월에 보거나 그 반대면 해를 옮겨 잡는다.
      let yy = y;
      const nowM = t0.getMonth() + 1;
      if (mon === 12 && nowM === 1) yy = y - 1;
      else if (mon === 1 && nowM === 12) yy = y + 1;
      const diff = Math.round((new Date(yy, mon - 1, day) - t0) / 86400000);
      if (Math.abs(diff) > 2) return;
      // 칠할 칸은 **지급월이 아니라 기준일의 달**이다. 월말 분배는 9/30 기준 → 10/2 지급이라 지급월로
      // 칠하면 10월 칸이 노래진다(2026-10-01 지적). 앱도 기준일 달(9월)에 적는다.
      const b = /(\d{1,2})\s*월\s*(\d{1,2})\s*일|(\d{1,2})\s*[\/.]\s*(\d{1,2})/.exec(String((it.sched || {})['기준일'] || ''));
      let bm = b ? parseInt(b[1] || b[3], 10) : (cyc === '월말' && day <= 15 ? (mon === 1 ? 12 : mon - 1) : mon);
      if (!(bm >= 1 && bm <= 12)) bm = mon;
      let by = yy;
      if (bm === 12 && mon === 1) by = yy - 1;
      out[cyc] = { y: by, m: bm };
    });
  });
  return out;
}

function markInputCells() {
  const ss = SpreadsheetApp.openById('19UsD0Tz6YL2eDoLdocL0ify8NLbUYSHaOOV-jtDqNLU');
  const due = _payoutCycles();

  // 연도별 전용 탭이 있으면 그걸, 없으면 통합 '분배금' 탭.
  const ty = (due['월중'] || due['월말'] || {}).y
             || parseInt(Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy'), 10);
  const tab = ss.getSheetByName('분배금' + ty);
  const sheet = tab || ss.getSheetByName('분배금');
  if (!sheet) return;

  const range = sheet.getDataRange();
  const values = range.getValues();
  const bgs = range.getBackgrounds();

  // 1) 묵은 표시 제거: 모든 연도 블록 월별칸 중 '값 없는' 노랑칸 (= 안 채운 입력 표시)
  const cols = _monthCols(!!tab, values);
  let cleared = 0;
  for (let i = 4; i < values.length; i++) {
    const bgRow = bgs[i] || [];
    for (const c of cols) {
      if (c >= bgRow.length) continue;
      if (String(values[i][c] || '').trim() !== '') continue;
      if (!_isYellow(bgRow[c])) continue;
      sheet.getRange(i + 1, c + 1).setBackground(null); cleared++;
    }
  }

  const cycles = Object.keys(due);
  if (!cycles.length) { console.log('지급일 ±2일인 회차 없음 — 표시 없음 (묵은 표시 ' + cleared + '개 제거)');
    try { autoFillIrpDivs(); } catch (e) { console.log('IRP 자동 입력 실패 — ' + e); }
    try { fillMissingDivCycles(); } catch (e) { console.log('배당주기 채우기 실패 — ' + e); }
    try { hideSoldDivRows(); } catch (e) { console.log('판 종목 숨김 실패 — ' + e); }
    try { _syncDivRates(); } catch (e) { console.log('받은 달 환율 갱신 실패 — ' + e); }
  try { syncDivYield(); } catch (e) { console.log('배당률 갱신 실패 — ' + e); }
    try { _divSheetVsApp(true); } catch (e) { console.log('시트↔앱 분배금 대조 실패 — ' + e); }
  try { _divAmountCheck(true); } catch (e) { console.log('분배금 입력 검사 실패 — ' + e); }
    try { refreshKodexTax(); } catch (e) { console.log('KODEX 세율 자동 실패 — ' + e); } return; }

  // 2) 지급이 임박한 회차의 달 칸만 칠한다.
  let marked = 0;
  const done = [];
  cycles.forEach(cyc => {
    const start = _yearBlockStart(!!tab, values, due[cyc].y);
    if (start < 0) { console.log(due[cyc].y + '년 블록 없음 — ' + cyc + ' 표시 생략'); return; }
    const target = start + (due[cyc].m - 1);
    for (let i = 4; i < values.length; i++) {
      if (String(values[i][3] || '').replace(/\s/g, '') !== cyc) continue;      // D열 배당구분
      if (/^[A-Za-z]/.test(String(values[i][1] || '').trim())) continue;        // 해외(영문 티커) 제외
      if (target >= (values[i] || []).length) continue;
      if (String(values[i][target] || '').trim() !== '') continue;              // 이미 입력됨
      sheet.getRange(i + 1, target + 1).setBackground(MARK_COLOR); marked++;
    }
    done.push(cyc + '→' + due[cyc].y + '년 ' + due[cyc].m + '월');
  });
  console.log(done.join(' · ') + ' : ' + marked + '칸 표시 (묵은 표시 ' + cleared + '개 제거)');
  try { autoFillIrpDivs(); } catch (e) { console.log('IRP 자동 입력 실패 — ' + e); }   // 매일 08:30 함께
  try { fillMissingDivCycles(); } catch (e) { console.log('배당주기 채우기 실패 — ' + e); }
  try { hideSoldDivRows(); } catch (e) { console.log('판 종목 숨김 실패 — ' + e); }
  try { _syncDivRates(); } catch (e) { console.log('받은 달 환율 갱신 실패 — ' + e); }
  try { syncDivYield(); } catch (e) { console.log('배당률 갱신 실패 — ' + e); }
  try { _divSheetVsApp(true); } catch (e) { console.log('시트↔앱 분배금 대조 실패 — ' + e); }
  try { _divAmountCheck(true); } catch (e) { console.log('분배금 입력 검사 실패 — ' + e); }
  try { refreshKodexTax(); } catch (e) { console.log('KODEX 세율 자동 실패 — ' + e); }
}

// 'yyyy-MM-dd' 문자열 또는 Date → 'yyyy-MM-dd'
function _ymd(v) {
  if (v instanceof Date) return Utilities.formatDate(v, 'Asia/Seoul', 'yyyy-MM-dd');
  return String(v || '').trim().slice(0, 10);
}

// b - a (일수). 인자는 'yyyy-MM-dd'.
function _daysBetween(a, b) {
  const da = new Date(a + 'T00:00:00'), db = new Date(b + 'T00:00:00');
  return Math.round((db - da) / 86400000);
}

// 노랑 계열 배경인가 (#ffff00·#ffff66·#ffd966 등). 흰색·무색·타색 제외.
function _isYellow(hex) {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(String(hex || ''));
  if (!m) return false;
  const r = parseInt(m[1], 16), g = parseInt(m[2], 16), b = parseInt(m[3], 16);
  return r >= 200 && g >= 180 && b <= 160;
}

function getPriceLog() {
  const log = SpreadsheetApp.openById(SHEET_ID).getSheetByName('시세로그');
  if (!log) return { success: true, items: {} };
  const rows = log.getDataRange().getValues();
  const map = {};
  for (let i = 1; i < rows.length; i++) {
    let t = rows[i][1] ? rows[i][1].toString().trim().toUpperCase() : '';
    if (!t) continue;
    if (/^\d+$/.test(t) && t.length < 6) t = t.padStart(6, '0');
    (map[t] = map[t] || []).push({ d: rows[i][0].toString(), p: parseFloat(rows[i][2]) || 0 });
  }
  const items = {};
  Object.keys(map).forEach(k => {
    map[k].sort((a, b) => a.d < b.d ? -1 : 1);
    // 같은 날짜 중복행이 있으면 마지막 값만 유지 (기존 누적 중복 방어)
    const byDate = {};
    map[k].forEach(x => { byDate[x.d] = x.p; });
    const days = Object.keys(byDate).sort();
    items[k] = days.map(d => byDate[d]).slice(-30);
  });
  return { success: true, items };
}

// 날짜별 종가 {티커: {yyyy-MM-dd: 가격}} — 계좌성적표가 매매 금액을 '그날 가격 × 늘고 준 수량'으로 계산하려고(2026-11-29).
// getPriceLog 는 날짜를 빼고 최근 30개 값만 줘서 쓸 수 없다(날짜 칸이 Date·글자로 섞여 정렬도 어긋남). from 이후만.
function getPriceDaily(from) {
  const log = SpreadsheetApp.openById(SHEET_ID).getSheetByName('시세로그');
  const items = {};
  if (!log) return { success: true, items };
  from = String(from || '');
  log.getDataRange().getValues().slice(1).forEach(r => {
    const t = _padTicker(r[1]).toUpperCase(), d = _logDay(r[0]), p = parseFloat(r[2]) || 0;
    if (t && d && p > 0 && d >= from) (items[t] = items[t] || {})[d] = p;
  });
  _fillTradeDayPx(items, from);
  return { success: true, items };
}
// 시세로그는 30일이 지나면 주 1회 값만 남는다(compactPriceLog). 그래서 매매한 날 종가가 사라져 며칠 전 값으로 매도 금액이 계산됐다
// (2026-12-28: 은경 키움 10/2 매도가 9/28 종가로 잡힘). 매매한 날에 종가가 없는 종목만 시세로그_백업에서 앞뒤 5일을 채운다.
function _fillTradeDayPx(items, from) {
  const need = {};
  getHoldingLog().items.forEach(r => {
    const t = _padTicker(r.ticker).toUpperCase(), d = String(r.date).slice(0, 10);
    if (t && d >= from && r.kind !== 'base' && !/^(F|B|D|CASH)(-|$)/.test(t) && !(items[t] && items[t][d])) (need[t] = need[t] || []).push(new Date(d).getTime());
  });
  const key = 'tradeDayPx_' + Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, JSON.stringify(need)));
  const cache = CacheService.getScriptCache();
  let fill = null;
  try { fill = JSON.parse(cache.get(key) || 'null'); } catch (e) {}
  if (!fill) {
    fill = {};
    const bak = Object.keys(need).length && SpreadsheetApp.openById(SHEET_ID).getSheetByName('시세로그_백업');
    if (bak) bak.getDataRange().getValues().slice(1).forEach(r => {
      const t = _padTicker(r[1]).toUpperCase(); if (!need[t]) return;
      const d = _logDay(r[0]), p = parseFloat(r[2]) || 0, ms = new Date(d).getTime();
      if (d && p > 0 && need[t].some(x => Math.abs(x - ms) <= 5 * 86400000)) (fill[t] = fill[t] || {})[d] = p;
    });
    try { cache.put(key, JSON.stringify(fill), 21600); } catch (e) {}
  }
  Object.keys(fill).forEach(t => { items[t] = Object.assign({}, fill[t], items[t] || {}); });
}
// 확인용(runMaint): 종목 수·날짜 범위만 — 가격·종목은 찍지 않는다(Actions 로그는 공개)
function _diagPriceDaily() {
  const it = getPriceDaily('2026-08-01').items, ds = {};
  Object.keys(it).forEach(t => Object.keys(it[t]).forEach(d => ds[d] = 1));
  const k = Object.keys(ds).sort();
  let nT = 0; const miss = [];
  getHoldingLog().items.forEach(r => { const t = _padTicker(r.ticker).toUpperCase(), d = String(r.date).slice(0, 10);
    if (d <= '2026-09-28' || r.kind === 'base' || /^(F|B|D|CASH)(-|$)/.test(t)) return; nT++; if (!(it[t] && it[t][d])) miss.push(d); });
  console.log('매매 기록 ' + nT + '건 중 그날 종가 없음 ' + miss.length + '건 ' + miss.join(' '));
  console.log('날짜별 시세: 종목 ' + Object.keys(it).length + '개 · 날짜 ' + k.length + '개 · ' + (k[0] || '-') + ' ~ ' + (k[k.length - 1] || '-'));
}

// ── 시세 이상치 교정 ────────────────────────────────────────────────
// ⛔ **이 앱은 같은 방식으로 두 번 털렸다.** 9/22 는 계좌 하나가 빠진 합계를, 9/24 는 SPYI 가
// $53 → $3,856 으로 들어와 계좌를 크게 부풀린 값을, **둘 다 멀쩡한 값처럼** 그렸다.
// 공통점은 파이프라인이 살아 있었다는 것이다 — 0건도 오류도 아니라 기존 감시가 전부 통과했다.
// 그래서 **값 자체를 본다.** 다만 이상하다고 버리지 않는다 — 버리면 구멍이 남을 뿐이다.
// **다른 출처로 맞는 값을 찾아 고친다.** 두 출처가 똑같이 튀면 진짜 사건(액면분할·급등)이니
// 그대로 쓰고 알린다. 확인할 출처가 없을 때만 직전 값을 유지한다(거짓 값을 굳히지 않는다).
const PRICE_JUMP = 1.5;                       // 직전 대비 1.5배↑ / 1.5분의1↓ 이면 의심
function _priceOdd(cur, prev) {
  return prev > 0 && cur > 0 && (cur > prev * PRICE_JUMP || cur < prev / PRICE_JUMP);
}
function _verifyPrice(t, cur, prev, notes) {
  if (!prev || !prev.p || !_priceOdd(cur, prev.p)) return cur;
  const isUsd = /^[A-Z]/.test(t);
  let alt = 0;
  try {
    const rows = _yahooDaily(_yahooSymbol(t, isUsd ? 'USD' : 'KRW'), '5d',
                             isUsd ? 'America/New_York' : 'Asia/Seoul');
    if (rows.length) alt = rows[rows.length - 1].close;
  } catch (e) {}
  if (alt > 0 && !_priceOdd(alt, prev.p)) {
    notes.push(t + ' ' + cur + ' → ' + alt + ' 로 교정 (직전 ' + prev.p + ' 대비 이상, 야후 값 사용)');
    return alt;
  }
  if (alt > 0) {
    notes.push(t + ' ' + cur + ' — 두 출처 모두 직전 ' + prev.p + ' 와 크게 다름. 액면분할·급등일 수 있어 그대로 기록하니 확인 바람');
    return cur;
  }
  notes.push(t + ' ' + cur + ' — 직전 ' + prev.p + ' 대비 이상한데 대조할 출처가 없어 직전 값을 유지함');
  return prev.p;
}
// 시세로그에서 티커별 마지막 기록을 뽑는다(이상치 판정 기준).
function _lastLoggedPrices(logVals) {
  const out = {};
  for (let i = 1; i < logVals.length; i++) {
    const t = String(logVals[i][1] || '').trim().toUpperCase();
    const p = parseFloat(logVals[i][2]);
    const d = _logDay(logVals[i][0]);
    if (!t || !(p > 0) || !d) continue;
    if (!out[t] || d >= out[t].d) out[t] = { d: d, p: p };
  }
  return out;
}
function _notifyPriceOdd(notes) {
  if (!notes || !notes.length) return;
  try {
    const ls = _getOrCreateSheet('알림로그', ['시각','운용사','종류','메시지','중요도','상태']);
    notes.forEach(n => _addAlert(ls, '시세', '시세이상', n, '중요', true));
  } catch (e) { console.log('시세이상 로그 실패 ' + e); }
  try { _notifyKakao(notes.map(n => '🚨 시세 이상 — ' + n)); } catch (e) { console.log('시세이상 카톡 실패 ' + e); }
  notes.forEach(n => console.log('시세이상: ' + n));
}

function snapshotPrices() {
  const src = SpreadsheetApp.openById('19UsD0Tz6YL2eDoLdocL0ify8NLbUYSHaOOV-jtDqNLU').getSheetByName('주식상황');
  const rows = src.getDataRange().getValues();
  const ss = SpreadsheetApp.openById(SHEET_ID);
  let log = ss.getSheetByName('시세로그');
  if (!log) { log = ss.insertSheet('시세로그'); log.appendRow(['date','ticker','price']); }
  const today = Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd');
  const logVals = log.getDataRange().getValues();
  if (logVals.some(r => r[0] && r[0].toString() === today)) return;
  const prevP = _lastLoggedPrices(logVals);           // 이상치 판정 기준(티커별 마지막 기록)
  const notes = [];
  const out = [];
  const seen = {};                                    // 티커 중복 제거 (주식상황이 계좌별로 종목 중복 나열)
  for (let i = 2; i < rows.length; i++) {
    let t = rows[i][1] ? rows[i][1].toString().trim() : '';
    if (!t) continue;
    if (/^\d+$/.test(t) && t.length < 6) t = t.padStart(6, '0');
    if (seen[t]) continue;                            // 이미 기록한 티커면 건너뜀
    // ⛔ 해외 종목은 이 시트에서 읽으면 안 된다 — **값이 제 꼬리를 문다.**
    // 주식상황의 해외 현재가 칸은 GOOGLEFINANCE 가 실패하면 '추세데이터'의 예비 시세를 보는데,
    // 그 예비 시세를 채우는 게 바로 이 시세로그다: snapshotPrices → pushTrendData → 주식상황 → 다시 여기.
    // 2026-09-24 에 SPYI 가 $53.7 대신 $3,856 로 들어오자 그 값이 **스스로를 먹이며 매일 되살아났고**,
    // 한 계좌 평가액을 크게 부풀린 채 수익로그에 이틀치가 박혔다(WORKLOG 178).
    // 국내는 '시세' 탭(네이버)이 바깥에서 채우므로 고리가 아니다. 해외만 야후에서 직접 받는다.
    // 못 받으면 **기록하지 않는다** — 거짓 값이 영구히 남는 것보다 빈칸이 낫다.
    let price;
    if (/^[A-Z]/.test(t)) {
      const q = getStockPrice(t, 'USD');
      price = (q && q.success && q.current > 0) ? q.current : 0;
      if (!price) console.log('시세로그 건너뜀: ' + t + ' — 야후 시세 없음');
    } else {
      price = (parseFloat(rows[i][6]) || 0) || (parseFloat(rows[i][7]) || 0);
    }
    if (price) price = _verifyPrice(t, price, prevP[t], notes);   // 튀면 다른 출처로 교정한다
    if (price) { out.push([today, t, price]); seen[t] = true; }
  }
  if (out.length) log.getRange(log.getLastRow() + 1, 1, out.length, 3).setValues(out);
  _notifyPriceOdd(notes);
}

// [주1회 트리거용] 시세로그 압축: 원본은 백업시트로 이관, 본시트는 다운샘플만 유지
//  - 30일 이내: 일별 원본 유지
//  - 30~90일: 주1회(월요일)만 유지
//  - 90일 이상: 월1회(1일)만 유지
function compactPriceLog() {
  const ss = SpreadsheetApp.openById(SHEET_ID);
  const log = ss.getSheetByName('시세로그');
  if (!log) return { success: false, msg: '시세로그 없음' };
  const rows = log.getDataRange().getValues();
  if (rows.length < 2) return { success: true, msg: '데이터 없음' };
  const header = rows[0];
  const body = rows.slice(1);

  const today = new Date();
  const dayMs = 86400000;
  const ageDays = (dStr) => {
    const d = new Date(dStr);
    if (isNaN(d)) return 0;
    return Math.floor((today - d) / dayMs);
  };

  // 1) 원본 전체를 백업시트에 이관(누적 append)
  let bak = ss.getSheetByName('시세로그_백업');
  if (!bak) { bak = ss.insertSheet('시세로그_백업'); bak.appendRow(header); }
  if (body.length) bak.getRange(bak.getLastRow() + 1, 1, body.length, header.length).setValues(body);

  // 2) 본시트는 규칙에 맞는 행만 남김 (날짜별 마지막값으로 dedup)
  const keep = {};   // key = ticker|date → row
  body.forEach(r => {
    const dStr = r[0] ? r[0].toString() : '';
    if (!dStr) return;
    const age = ageDays(dStr);
    const d = new Date(dStr);
    let ok = false;
    if (age <= 30) ok = true;                          // 30일 이내: 전부
    else if (age <= 90) ok = (d.getDay() === 1);       // 30~90일: 월요일만
    else ok = (d.getDate() === 1);                     // 90일↑: 매월 1일만
    if (!ok) return;
    let t = r[1] ? r[1].toString().trim().toUpperCase() : '';
    if (!t) return;
    if (/^\d+$/.test(t) && t.length < 6) t = t.padStart(6, '0');
    keep[t + '|' + dStr] = [dStr, t, r[2]];            // 같은 티커·날짜 마지막값 유지
  });
  const compact = Object.keys(keep).sort().map(k => keep[k]);

  // 3) 본시트 재작성
  log.clearContents();
  log.getRange(1, 1, 1, header.length).setValues([header]);
  if (compact.length) log.getRange(2, 1, compact.length, 3).setValues(compact);

  return { success: true, before: body.length, after: compact.length, backedUp: body.length };
}

// 시트 컬럼 순서 (rowToScreener와 반드시 일치). 첫 컬럼명에 스키마 버전을 넣어
// 로직 변경 시(예: aum 단위 수정) 당일 캐시를 무효화한다.
var SCREENER_HEADER = ['date_v4','ticker','name','provider','category','baseIndex','divRate','divPay','divPayDt','price','change','wk','mo','yld1y','expense','aum','deviation','buyInd','buyFor','buyOrg','listedDate','top5'];

function getEtfScreener() {
  const ss = SpreadsheetApp.openById(SHEET_ID);
  let sh = ss.getSheetByName('ETF스크리너');
  const today = Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd');
  if (sh) {
    const rows = sh.getDataRange().getValues();
    // 헤더가 현재 스키마 버전이고 당일자면 캐시 사용 (+시세만 실시간 덮어쓰기).
    // 날짜 칸은 시트가 'yyyy-MM-dd' 문자열을 Date 값으로 자동 변환하는 일이 있어, 그대로 toString()하면
    // 'Wed Aug 05 2026 …'이 되어 today와 영원히 안 맞는다(=캐시 항상 미스, 매번 135종목 재수집 40~55초).
    // 그래서 Date/문자열 양쪽을 같은 형식으로 정규화해서 비교한다.
    const cachedDay = rows.length > 1
      ? (rows[1][0] instanceof Date ? Utilities.formatDate(rows[1][0], 'Asia/Seoul', 'yyyy-MM-dd') : String(rows[1][0] || '').trim())
      : '';
    if (rows.length > 1 && cachedDay === today &&
        rows[0].length >= SCREENER_HEADER.length && rows[0][0].toString() === SCREENER_HEADER[0]) {
      const cached = rows.slice(1).map(rowToScreener);
      try { overlayLivePrices(cached); } catch(e) {}
      return { success: true, date: today, items: cached };
    }
  }
  const items = [];
  try {
    const url = 'https://finance.naver.com/api/sise/etfItemList.nhn?etfType=0&targetColumn=market_sum&sortOrder=desc';
    const res = UrlFetchApp.fetch(url, { muteHttpExceptions: true, headers: { 'User-Agent': 'Mozilla/5.0', 'Referer': 'https://finance.naver.com/fund/etf/etfMain.naver' } });
    if (res.getResponseCode() !== 200) return staleOr(sh, 'ETF API 응답 오류: ' + res.getResponseCode());
    const json = JSON.parse(res.getContentText('EUC-KR'));
    const list = (json.result && json.result.etfItemList) || [];
    if (!list.length) return staleOr(sh, '결과 없음');
    list.forEach(r => {
      const name = r.itemname || '';
      if (!name.match(/커버드콜|고배당|배당|위클리|데일리|월배당|인컴|리츠/)) return;
      items.push({
        ticker:    r.itemcode || '',
        name,
        provider:  guessProvider(name),
        category:  etfCategory(name),   // enrichScreener에서 기초지수 기반으로 재계산
        baseIndex: '',                  // 실제 기초지수 (hover 표시)
        divRate:   null,                // 연 분배율
        divPay:    null,                // 최근 좌당 분배금(원) — Seibro/공지 조인
        divPayDt:  '',                  // 최근 분배금 기준일(yyyyMMdd)
        price:     parseFloat(r.nowVal) || 0,   // enrich에서 실시간 종가로 갱신
        change:    null,                // 등락률 (etfItemList는 장 마감 후 0 → integration 사용)
        wk:        null,                // 주간 수익
        mo:        null,                // 월간 수익
        yld1y:     null,                // 1년 수익
        expense:   null,                // 총보수
        aum:       Math.round(parseFloat(r.marketSum) || 0),  // 순자산(억) — marketSum이 이미 억 단위
        deviation: null,                // 괴리율
        buyInd:    null,                // 개인 순매수금액(원)
        buyFor:    null,                // 외인 순매수금액(원)
        buyOrg:    null,                // 기관 순매수금액(원)
        listedDate:'',                  // 상장일
        top5:      []                   // 구성종목 top5 [{n,w}]
      });
    });
  } catch(e) { return staleOr(sh, e.toString()); }
  if (!items.length) return staleOr(sh, '결과 없음');
  // 네이버 모바일 종목 API로 상세 보강 (분배율·보수·수익률·기초지수·상장일·구성종목·투자자별)
  try { enrichScreener(items); } catch(e) { /* 보강 실패해도 기본 리스트는 반환 */ }
  // 분배금공지 캐시(분배캐시 시트)에서 당월 좌당 분배금 조인
  try { applyDistAmounts(items); } catch(e) {}
  if (!sh) sh = ss.insertSheet('ETF스크리너');
  sh.clearContents();
  const out = [SCREENER_HEADER];
  items.forEach(it => out.push([today, it.ticker, it.name, it.provider, it.category, it.baseIndex,
    it.divRate, it.divPay, it.divPayDt, it.price, it.change, it.wk, it.mo, it.yld1y, it.expense, it.aum, it.deviation,
    it.buyInd, it.buyFor, it.buyOrg, it.listedDate, (it.top5 && it.top5.length) ? JSON.stringify(it.top5) : '']));
  sh.getRange(1, 1, out.length, SCREENER_HEADER.length).setValues(out);
  try { overlayLivePrices(items); } catch(e) {}   // 응답에는 조회 시점 시세 반영 (시트엔 종가 유지)
  return { success: true, date: today, items };
}

// 조회 시점 실시간 시세 덮어쓰기: etfItemList 1회 호출로 현재가·등락률·괴리율 갱신.
// 장 마감 후엔 etfItemList의 changeRate가 전부 0으로 초기화되므로,
// 0이 아닌 종목 비율로 장중 여부를 판별해 마감 후엔 캐시된 등락(전일 확정치)을 유지한다.
function overlayLivePrices(items) {
  const url = 'https://finance.naver.com/api/sise/etfItemList.nhn?etfType=0&targetColumn=market_sum&sortOrder=desc';
  const res = UrlFetchApp.fetch(url, { muteHttpExceptions: true, headers: { 'User-Agent': 'Mozilla/5.0', 'Referer': 'https://finance.naver.com/fund/etf/etfMain.naver' } });
  if (res.getResponseCode() !== 200) return;
  const list = (JSON.parse(res.getContentText('EUC-KR')).result || {}).etfItemList || [];
  if (!list.length) return;
  const map = {};
  let liveCnt = 0;
  list.forEach(r => { map[r.itemcode] = r; if (parseFloat(r.changeRate)) liveCnt++; });
  const isLive = liveCnt > list.length * 0.05;   // 5% 이상 등락이 있으면 장중으로 판단
  items.forEach(it => {
    const r = map[it.ticker];
    if (!r) return;
    const p = parseFloat(r.nowVal);
    if (p) it.price = p;
    if (isLive) it.change = parseFloat(r.changeRate) || 0;
    const nav = parseFloat(r.nav);
    if (p && nav > 0) it.deviation = Math.round((p - nav) / nav * 10000) / 100;
  });
}

// 콤마/부호 포함 문자열 → 숫자. "+431,438" → 431438, "15,480" → 15480
function scrNum(s) { if (s == null) return null; const n = parseFloat(String(s).replace(/[+,\s]/g, '')); return isNaN(n) ? null : n; }

// 최근 좌당 분배금(원) 채우기.
// 1순위: Seibro(예탁원) 분배금지급현황 — 전 운용사 커버 (KIWOOM·TIME·FOCUS 포함)
// 2순위: 운용사 공지 조인(getDistribution) — Seibro 실패/누락분 폴백
function applyDistAmounts(items) {
  let seibro = {};
  try { seibro = fetchSeibroDist(); } catch(e) {}
  items.forEach(it => {
    const s = seibro[it.ticker];
    if (s) { it.divPay = s.amount; it.divPayDt = s.dt; }
  });
  if (items.every(it => it.divPay != null)) return;
  // 폴백: 운용사 공지 (Seibro에 아직 안 뜬 이번 회차 공지 포함)
  const norm = s => (s || '').toString().toUpperCase().replace(/\s+/g, '');
  const byT = {}, byN = {};
  ['kodex','tiger','ace','rise','sol','plus','hanaro','kiwoom'].forEach(src => {
    let its = [];
    try { const r = getDistribution(src, false); its = (r && r.items) || []; } catch(e) {}
    its.forEach(d => {
      if (d.amount == null) return;
      const t = (d.ticker || '').toString().trim();
      if (t && byT[t] == null) byT[t] = d.amount;
      const nk = norm(d.name);
      if (nk && byN[nk] == null) byN[nk] = d.amount;
    });
  });
  items.forEach(it => {
    if (it.divPay != null) return;
    const v = byT[it.ticker] != null ? byT[it.ticker] : byN[norm(it.name)];
    if (v != null) { const n = parseFloat(v); if (!isNaN(n)) it.divPay = n; }
  });
}

// Seibro 분배금지급현황(최근 95일)을 페이지(30행)씩 긁어 { 티커: {amount, dt} } 반환.
// 티커 = ISIN 4~9번째 자리. 같은 티커는 기준일 최신 것만. 청산분배 제외.
function fetchSeibroDist() {
  const now = new Date();
  const f = d => Utilities.formatDate(d, 'Asia/Seoul', 'yyyyMMdd');
  const from = f(new Date(now.getTime() - 95 * 24 * 3600 * 1000)), to = f(now);
  const map = {};
  for (let p = 1; p <= 25; p++) {
    const xml = '<reqParam action="exerInfoDtramtPayStatPlist" task="ksd.safe.bip.cnts.etf.process.EtfExerInfoPTask">'
      + '<etf_sort_cd value=""/><etf_big_sort_cd value=""/><isin value=""/><mngco_custno value=""/>'
      + '<RGT_RSN_DTAIL_SORT_CD value=""/><fromRGT_STD_DT value="' + from + '"/><toRGT_STD_DT value="' + to + '"/>'
      + '<START_PAGE value="' + ((p - 1) * 30 + 1) + '"/><END_PAGE value="' + (p * 30) + '"/>'
      + '<MENU_NO value="179"/><CMM_BTN_ABBR_NM value=""/><W2XPATH value="/IPORTAL/user/etf/BIP_CNTS06030V.xml"/></reqParam>';
    let res;
    try {
      res = UrlFetchApp.fetch('https://seibro.or.kr/websquare/engine/proworks/callServletService.jsp', {
        method: 'post', contentType: 'application/xml', payload: xml, muteHttpExceptions: true,
        headers: { 'User-Agent': 'Mozilla/5.0', 'Referer': 'https://seibro.or.kr/websquare/control.jsp',
                   'submissionid': 'submission_exerInfoDtramtPayStatPlist' }
      });
    } catch(e) { break; }
    if (res.getResponseCode() !== 200) break;
    const rows = res.getContentText('UTF-8').split('<result>').slice(1);
    rows.forEach(r => {
      const g = k => { const m = r.match(new RegExp('<' + k + ' value="([^"]*)"')); return m ? m[1] : ''; };
      if ((g('RGT_RSN_DTAIL_NM') || '').indexOf('청산') !== -1) return;   // 청산분배(상환금) 제외
      const isin = g('ISIN');
      if (!isin || isin.length < 9) return;
      const t = isin.substr(3, 6);
      const amt = parseFloat(g('ESTM_STDPRC'));
      if (!amt || isNaN(amt)) return;
      const dt = g('RGT_STD_DT');
      if (!map[t] || dt > map[t].dt) map[t] = { amount: Math.round(amt * 100) / 100, dt: dt };
    });
    if (rows.length < 30) break;
  }
  return map;
}

// 각 ETF를 네이버 모바일 종목 API 2종으로 보강. fetchAll 병렬(청크 45) — 하루 1회 빌드 시에만 실행.
//   etfAnalysis : 기초지수·상장일·보수·괴리율·분배율·주간/월간/1년수익·구성종목 top10
//   integration : 실시간 종가·등락·투자자별 순매수(개인/외인/기관)
function enrichScreener(items) {
  const CHUNK = 45;
  const opt = { muteHttpExceptions: true, headers: { 'User-Agent': 'Mozilla/5.0', 'Referer': 'https://m.stock.naver.com/' } };
  const fetchChunked = (buildUrl, handle) => {
    for (let i = 0; i < items.length; i += CHUNK) {
      const batch = items.slice(i, i + CHUNK);
      const reqs = batch.map(it => Object.assign({ url: buildUrl(it.ticker) }, opt));
      let resps;
      try { resps = UrlFetchApp.fetchAll(reqs); } catch(e) { continue; }
      resps.forEach((res, j) => {
        try {
          if (res.getResponseCode() !== 200) return;
          const body = res.getContentText('UTF-8');
          if (body.charAt(0) !== '{' && body.charAt(0) !== '[') return;  // HTML(상장폐지 등) 스킵
          handle(batch[j], JSON.parse(body));
        } catch(e) { /* 개별 실패 무시 */ }
      });
      if (i + CHUNK < items.length) Utilities.sleep(150);
    }
  };

  // 1) etfAnalysis
  fetchChunked(t => 'https://m.stock.naver.com/api/stock/' + t + '/etfAnalysis', (it, d) => {
    if (!d) return;
    if (d.dividend && d.dividend.dividendYieldTtm != null) it.divRate = parseFloat(d.dividend.dividendYieldTtm);
    if (d.totalFee != null)      it.expense   = parseFloat(d.totalFee);
    if (d.deviationRate != null) it.deviation = parseFloat(d.deviationRate);
    if (d.etfBaseIndex)          it.baseIndex = String(d.etfBaseIndex);
    if (d.issuerName) it.provider = d.issuerName.replace(/\(ETF\)\s*$/, '').replace(/자산운용.*$/, '').trim() || it.provider;
    if (d.listedDate) { const s = String(d.listedDate); it.listedDate = s.length === 8 ? s.slice(0,4)+'-'+s.slice(4,6)+'-'+s.slice(6,8) : s; }
    if (it.baseIndex) it.category = etfCategory(it.baseIndex + ' ' + it.name);  // 기초지수 기반 재분류
    (d.returnPerformanceList || []).forEach(p => {
      if (p.periodTypeCode === 'W1') it.wk    = parseFloat(p.value);
      if (p.periodTypeCode === 'M1') it.mo    = parseFloat(p.value);
      if (p.periodTypeCode === 'Y1') it.yld1y = parseFloat(p.value);
    });
    const top = (d.etfTop10MajorConstituentAssets || []).slice(0, 5).map(h => {
      const w = scrNum(h.etfWeight);
      return { n: h.itemName, w: w == null ? null : w };
    }).filter(x => x.n);
    if (top.length) it.top5 = top;   // 배열로 유지 (시트 저장 시에만 stringify)
  });

  // 2) integration — 실시간 종가·등락·투자자별 (+etfAnalysis 실패 종목 폴백)
  fetchChunked(t => 'https://m.stock.naver.com/api/stock/' + t + '/integration', (it, d) => {
    // etfAnalysis가 없는 종목은 etfKeyIndicator로 지표 폴백
    const k = (d && d.etfKeyIndicator) || {};
    if (it.divRate   == null && k.dividendYieldTtm != null) it.divRate   = parseFloat(k.dividendYieldTtm);
    if (it.expense   == null && k.totalFee         != null) it.expense   = parseFloat(k.totalFee);
    if (it.yld1y     == null && k.returnRate1y     != null) it.yld1y     = parseFloat(k.returnRate1y);
    if (it.mo        == null && k.returnRate1m     != null) it.mo        = parseFloat(k.returnRate1m);
    if (it.deviation == null && k.deviationRate    != null) it.deviation = parseFloat(k.deviationRate);
    const arr = d && d.dealTrendInfos;
    if (!arr || !arr.length) return;
    const x = arr[0];
    const close = scrNum(x.closePrice);
    const chg   = scrNum(x.compareToPreviousClosePrice);
    if (close) {
      it.price = close;
      if (chg != null && (close - chg) !== 0) it.change = Math.round(chg / (close - chg) * 10000) / 100;
      const ind = scrNum(x.individualPureBuyQuant), fo = scrNum(x.foreignerPureBuyQuant), or = scrNum(x.organPureBuyQuant);
      if (ind != null) it.buyInd = Math.round(ind * close);
      if (fo  != null) it.buyFor = Math.round(fo  * close);
      if (or  != null) it.buyOrg = Math.round(or  * close);
    }
  });
}

// 국내 ETF 기준가(NAV) 맵: { 티커(6자리): nav } — 괴리율 계산용. etfItemList 1회 호출, 1h 캐시.
function getNavMap() {
  const cache = CacheService.getScriptCache();
  const cached = cache.get('navmap');
  if (cached) return JSON.parse(cached);
  try {
    const url = 'https://finance.naver.com/api/sise/etfItemList.nhn?etfType=0&targetColumn=market_sum&sortOrder=desc';
    const res = UrlFetchApp.fetch(url, { muteHttpExceptions: true, headers: { 'User-Agent': 'Mozilla/5.0', 'Referer': 'https://finance.naver.com/fund/etf/etfMain.naver' } });
    if (res.getResponseCode() !== 200) return { success: false, error: 'ETF API 응답 오류: ' + res.getResponseCode(), navs: {} };
    const json = JSON.parse(res.getContentText('EUC-KR'));
    const list = (json.result && json.result.etfItemList) || [];
    const navs = {};
    list.forEach(r => { const nav = parseFloat(r.nav); if (r.itemcode && nav > 0) navs[r.itemcode] = nav; });
    const result = { success: true, navs };
    if (Object.keys(navs).length) cache.put('navmap', JSON.stringify(result), 3600);
    return result;
  } catch(e) { return { success: false, error: e.toString(), navs: {} }; }
}

// ═══ 월별 성과 (종목관리 > 월별 성과) ═══════════════════════════════
// 왜: 커버드콜은 분배락만큼 시장가가 내려간다. "시장가가 오래 우하향하면 원금을 헐어 주는 ETF"라
// 장기 보유 종목을 매달 점수로 보고, 나빠지면(심각할 때만) 카톡을 보낸다(WORKLOG 202a·204).
// 원천: 야후 월봉(range=3y, interval=1mo, events=div) — 국내(.KS)도 월말 종가와 분배금(분배락일)이 나온다.
//   SEIBro 는 GitHub 러너에서 막혀 검증이 안 돼 쓰지 않았다. NAV 이력은 어디에도 없어 이번 달부터 쌓는다.
// 점수 100 = ① 원금(12개월 가격수익) 40 + ② 분배금 추세(최근 3개월 ÷ 12개월 평균) 35 + ③ 기준지수 대비 25.
//   ① '분배율 − 총수익률' 은 식을 풀면 정확히 '−가격수익률' 이다(같은 시작가 기준). 그래서 가격수익으로 잰다.
// 매일 08:20 buildPerfScores 가 계산해 '월별성과' 시트에 결과 JSON 을 쓰고, 화면은 getPerfScores 로 읽기만 한다.
// ⛔ 생존 표시: 결과에 마지막 계산 시각(perfMeta)을 싣고, 36시간 넘게 못 돌았으면 한줄평가 자리에 멈춤을 쓴다.

// 세대 분류(사용자 엑셀 2026-09-29 + 빠진 12종목은 내가 채움). [표시, 유형]
const PERF_GEN = {
  '475720':['1세대','ATM 위클리'], '489030':['1세대','ATM 위클리'],
  '498400':['2세대','타겟 위클리'], '498410':['2세대','타겟 위클리'], '0190G0':['2세대','타겟 위클리'],
  '481060':['2세대','타겟 위클리'], '483280':['2세대','타겟 위클리'],
  '480040':['3세대','데일리 타겟'], '480020':['3세대','데일리 타겟'], '480030':['3세대','데일리 타겟'],
  '482730':['3세대','데일리 타겟'], '486290':['3세대','데일리 타겟'],
  '494300':['3세대','데일리 OTM'], '0005A0':['3세대','데일리 OTM'],
  '490590':['3세대','데일리 10% 고정'], '491620':['3세대','데일리 10% 고정'], '490600':['3세대','데일리 10% 고정'],
  '441640':['3세대','액티브'], '472150':['3세대','액티브 5% OTM'], '0040Y0':['3세대','OTM 위클리+채권'],
  '475080':['혼합형','테슬라+채권'],
  'JEPQ':['해외 커버드콜','ELN'], 'JEPI':['해외 커버드콜','ELN'], 'TSLY':['해외 커버드콜','콜스프레드'], 'SPYI':['해외 커버드콜','콜스프레드']
};
// 기준지수 대용(같은 기초자산의 일반 ETF). 없으면 ③ 은 빼고 ①② 로만 점수를 낸다.
// 498410(금융고배당)은 맞는 기준이 없어 뺐다 — 코스피200 과 비교하니 반도체 랠리 탓에 '−127%p' 가 나왔다.
const PERF_BENCH = {
  '475720':'069500.KS', '498400':'069500.KS',
  '489030':'161510.KS', '472150':'161510.KS', '0190G0':'091160.KS',
  '0005A0':'379800.KS', '482730':'379800.KS', '480030':'379800.KS', '441640':'379800.KS',
  '494300':'379810.KS', '486290':'379810.KS', '491620':'379810.KS', '490590':'379810.KS',
  '490600':'458730.KS', '483280':'485540.KS', '480040':'381180.KS', '480020':'465580.KS',
  '481060':'TLT', 'JEPQ':'QQQ', 'JEPI':'SPY', 'SPYI':'SPY', 'TSLY':'TSLA'
};
const PERF_SHEET = '월별성과';
const PERF_NAV_SHEET = '월별성과NAV';

function _perfYm(sec, off) { return Utilities.formatDate(new Date((sec + off) * 1000), 'UTC', 'yyyy-MM'); }

// 야후 월봉 → { name, months: { 'yyyy-MM': {close, dist} } }
function _perfParseYahoo(body) {
  const r = JSON.parse(body).chart.result[0];
  const off = (r.meta && r.meta.gmtoffset) || 0;
  const months = {};
  const q = (r.indicators && r.indicators.quote && r.indicators.quote[0]) || {};
  (r.timestamp || []).forEach((t, i) => {
    const c = q.close && q.close[i];
    if (c != null) months[_perfYm(t, off)] = { close: c, dist: 0 };
  });
  const dv = (r.events && r.events.dividends) || {};
  Object.keys(dv).forEach(k => {
    const ym = _perfYm(dv[k].date, off);              // 분배락일이 속한 달에 붙인다(지급월 아님)
    if (!months[ym]) months[ym] = { close: null, dist: 0 };
    months[ym].dist += dv[k].amount;
  });
  return { name: (r.meta && (r.meta.shortName || r.meta.longName)) || '', months: months };
}

// 야후에 이력이 없는 국내 종목(475720 은 2026-10-01 에 하루치만 왔다) → 네이버 월봉으로 시세만 채운다.
// 분배금은 여기 없으므로 noDist 로 표시하고, ②③ 은 점수에서 뺀다(분배 0 으로 계산하면 총수익이 틀린다).
function _perfNaverMonthly(ticker) {
  const now = new Date(), from = new Date(now.getTime() - 3 * 365 * 86400000);
  const f = d => Utilities.formatDate(d, 'Asia/Seoul', 'yyyyMMdd');
  const res = UrlFetchApp.fetch('https://fchart.stock.naver.com/siseJson.nhn?symbol=' + ticker + '&requestType=1&startTime=' + f(from)
    + '&endTime=' + f(now) + '&timeframe=month', { muteHttpExceptions: true, headers: { 'User-Agent': 'Mozilla/5.0' } });
  if (res.getResponseCode() !== 200) return null;
  const months = {}, re = /\["(\d{4})(\d{2})\d{2}",\s*[\d.]+,\s*[\d.]+,\s*[\d.]+,\s*([\d.]+)/g;
  let m;
  while ((m = re.exec(res.getContentText())) !== null) months[m[1] + '-' + m[2]] = { close: Number(m[3]), dist: 0 };
  return Object.keys(months).length ? { name: '', months: months, noDist: true } : null;
}

// ── 야후에 없는 국내 종목의 분배 이력(2026-12-12, 475720 판정 보류 해소) ──
// 원본은 운용사 페이지(KB kbam.co.kr/products/44G3 '분배금 지급현황')인데 Apps Script(해외)에서는 막힌다(2026-10-05~).
// 그래서 지난 이력은 '분배이력' 시트에 한 번 넣고(_seedDistHist, 국내 PC 가 운용사에서 뽑아 maint 로),
// 새 달은 앱이 이미 모으는 공지(분배캐시)에서 찾아 시트에 이어 붙인다. 행: ticker | 기준일(yyyy-MM-dd) | 주당 분배금.
const DIST_HIST_SHEET = '분배이력';
function _distHistSheet() {
  const ss = SpreadsheetApp.openById(SHEET_ID);
  let sh = ss.getSheetByName(DIST_HIST_SHEET);
  if (!sh) { sh = ss.insertSheet(DIST_HIST_SHEET); sh.appendRow(['ticker', 'base_date', 'amount']); }
  return sh;
}
// arg = JSON [[ticker, 'yyyy-MM-dd', amount], ...] — 공개 자료(운용사 공시)라 로그에 남아도 된다. 같은 (ticker, 기준일)은 덮어쓴다.
function _seedDistHist(arg) {
  const rows = typeof arg === 'string' ? JSON.parse(arg) : arg;
  const sh = _distHistSheet();
  const have = {};
  sh.getDataRange().getValues().slice(1).forEach(r => { have[String(r[0]) + '|' + _ymdStr(r[1])] = Number(r[2]); });
  rows.forEach(r => { have[String(r[0]) + '|' + r[1]] = Number(r[2]); });
  const out = Object.keys(have).sort().map(k => k.split('|').concat([have[k]]));
  sh.getRange(2, 1, Math.max(sh.getLastRow() - 1, 1), 3).clearContent();
  if (out.length) sh.getRange(2, 1, out.length, 3).setNumberFormat('@').setValues(out.map(r => [r[0], r[1], String(r[2])]));
  console.log('분배이력 ' + rows.length + '건 넣음 · 전체 ' + out.length + '건');
  return out.length;
}
function _ymdStr(v) {
  return v instanceof Date ? Utilities.formatDate(v, 'Asia/Seoul', 'yyyy-MM-dd') : String(v || '').trim();
}
// ticker 들의 분배 이력 { ticker: [[yyyy-MM-dd, amount], ...] } — 시트 + 분배캐시(새 회차는 시트에 이어 붙임)
function _distHistFor(tickers) {
  const sh = _distHistSheet();
  const have = {}, out = {};
  tickers.forEach(t => { out[t] = {}; });
  sh.getDataRange().getValues().slice(1).forEach(r => {
    const t = String(r[0]); if (out[t]) { out[t][_ymdStr(r[1])] = Number(r[2]); have[t + '|' + _ymdStr(r[1])] = 1; }
  });
  const add = [];
  try {
    _distCacheSheet().getDataRange().getValues().slice(1).forEach(r => {
      const ck = String(r[3] || '').match(/(\d{4})-(\d{2})/); if (!ck) return;
      let p; try { p = JSON.parse(r[1]); } catch (e) { return; }
      (p.items || []).forEach(it => {
        if (!out[it.ticker] || !(Number(it.amount) > 0)) return;
        const md = _mdOfSched(((it.sched && Object.keys(it.sched).length) ? it.sched : (p.schedule || {}))['기준일']);
        if (!md) return;
        const y = +ck[1] - (md.m > +ck[2] ? 1 : 0);          // 1월 회차에 실린 12월 기준일은 전년도
        const ymd = y + '-' + ('0' + md.m).slice(-2) + '-' + ('0' + md.d).slice(-2);
        if (out[it.ticker][ymd] == null) { out[it.ticker][ymd] = Number(it.amount); add.push([it.ticker, ymd, String(Number(it.amount))]); }
      });
    });
  } catch (e) { console.log('분배이력: 분배캐시 읽기 실패 — ' + e); }
  if (add.length) { sh.getRange(sh.getLastRow() + 1, 1, add.length, 3).setNumberFormat('@').setValues(add); console.log('분배이력 새 회차 ' + add.length + '건 이어 붙임'); }
  const res = {};
  tickers.forEach(t => { res[t] = Object.keys(out[t]).sort().map(d => [d, out[t][d]]); });
  return res;
}
// 네이버 일봉 + 분배 이력 → _ccDaily 와 같은 [{t, c, d}]. 분배락일 = 기준일 전 마지막 거래일(T+2 결제).
// ⛔ 네이버 차트 시세는 분배금만큼 과거를 낮춘 '수정주가'다(2026-12-12 확인: 498400 2025-01-31 네이버 7,117 ↔ 실제 9,790).
//    그대로 쓰고 분배금을 또 더하면 분배가 두 번 들어간다(그날 475720 총수익을 +25% 로 잘못 냈다).
//    그래서 뒤에서부터 분배락을 지날 때마다 되돌려 원래 종가를 만든다: 전날 원래 종가 = 전날 수정가 ÷ F + 분배금, F ×= 1 − 분배금 ÷ 그 값.
//    검증: 498400 을 야후 분배로 되돌리면 실제 종가와 0.1% 안, 475720 은 운용사 '분배금 ÷ 분배율' 기준가와 1~3% 안.
function _naverDailyBars(ticker, dist) {
  const res = UrlFetchApp.fetch('https://fchart.stock.naver.com/sise.nhn?symbol=' + ticker + '&timeframe=day&count=800&requestType=0',
    { muteHttpExceptions: true, headers: { 'User-Agent': 'Mozilla/5.0' } });
  if (res.getResponseCode() !== 200) return null;
  return _unadjustBars(res.getContentText(), dist);
}
function _unadjustBars(xml, dist) {
  const bars = [], re = /data="(\d{4})(\d{2})(\d{2})\|[\d.]+\|[\d.]+\|[\d.]+\|([\d.]+)\|/g;
  let m;
  while ((m = re.exec(xml)) !== null) bars.push({ t: Date.UTC(+m[1], +m[2] - 1, +m[3]) / 1000, c: Number(m[4]), d: 0, ymd: m[1] + '-' + m[2] + '-' + m[3] });
  if (!bars.length) return null;
  const last = bars[bars.length - 1];
  (dist || []).forEach(x => {
    let j = -1;
    for (let i = 0; i < bars.length; i++) if (bars[i].ymd < x[0]) j = i; else break;
    if (j < 0) return;
    if (j === bars.length - 1) {                      // 기준일이 마지막 봉 뒤: 오늘이 분배락일일 때만(다음 거래일이 기준일)
      const gap = (Date.parse(x[0] + 'T00:00:00Z') / 1000 - last.t) / 86400, dow = new Date(last.t * 1000).getUTCDay();
      if (!(gap === 1 || (dow === 5 && gap <= 3))) return;
    }
    bars[j].d += x[1];
  });
  let F = 1;                                          // 수정주가 → 원래 종가
  const adj = bars.map(b => b.c);
  for (let i = bars.length - 1; i >= 0; i--) {
    bars[i].c = adj[i] / F;
    if (i > 0 && bars[i].d > 0) { const rb = adj[i - 1] / F + bars[i].d; F *= 1 - bars[i].d / rb; }
  }
  bars.forEach(b => { delete b.ymd; });
  return bars;
}

function _perfSymbol(ticker, currency) {
  return String(currency).toUpperCase() === 'USD' ? ticker : ticker + '.KS';
}

function _perfFetch(symbols) {
  const out = {};
  const opt = { muteHttpExceptions: true, headers: { 'User-Agent': 'Mozilla/5.0' } };
  const url = s => 'https://query1.finance.yahoo.com/v8/finance/chart/' + encodeURIComponent(s) + '?range=3y&interval=1mo&events=div';
  const run = list => {
    const resps = UrlFetchApp.fetchAll(list.map(s => Object.assign({ url: url(s) }, opt)));
    resps.forEach((res, i) => {
      try { if (res.getResponseCode() === 200) out[list[i]] = _perfParseYahoo(res.getContentText()); } catch (e) {}
    });
  };
  for (let i = 0; i < symbols.length; i += 30) run(symbols.slice(i, i + 30));
  // 코스닥 종목은 .KS 로 안 나온다 → .KQ 로 한 번 더
  const miss = symbols.filter(s => !out[s] && /\.KS$/.test(s));
  if (miss.length) {
    const alt = miss.map(s => s.replace(/\.KS$/, '.KQ'));
    run(alt);
    miss.forEach((s, i) => { if (out[alt[i]]) out[s] = out[alt[i]]; });
  }
  return out;
}

// 국내 ETF 분배금 = 예탁결제원(SEIBRO, 운용사가 신고한 공식 기록). 야후는 회차가 빠질 때가 있다
// (2026-12-12 대조: 2025-03 말 회차가 11종목에서 없었다 — 금액은 전부 맞았다). 결과 {ticker: [{std:'yyyyMMdd', amt}]}.
// ETF 가 아니거나(개별 주식·리츠) 실패하면 그 종목은 빠지고, 부르는 쪽은 야후 값을 그대로 쓴다.
function _krIsin(code) {
  const b = ('KR7' + code + '00').slice(0, 11);
  const digits = b.split('').map(c => String(parseInt(c, 36))).join('');
  let s = 0;
  digits.split('').reverse().forEach((ch, i) => { let n = Number(ch); if (i % 2 === 0) n *= 2; s += Math.floor(n / 10) + n % 10; });
  return b + ((10 - s % 10) % 10);
}
function _seibroDistByTicker(tickers) {
  const out = {};
  if (!tickers.length) return out;
  const from = Utilities.formatDate(new Date(Date.now() - 1130 * 86400000), 'Asia/Seoul', 'yyyyMMdd');
  const today = Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyyMMdd');
  const v = (r, k) => ((r.match(new RegExp('<' + k + ' value="([^"]*)"')) || [])[1] || '');
  const reqs = tickers.map(t => ({ url: 'https://seibro.or.kr/websquare/engine/proworks/callServletService.jsp', method: 'post',
    contentType: 'application/x-www-form-urlencoded', muteHttpExceptions: true,
    headers: { 'User-Agent': 'Mozilla/5.0', 'Referer': 'https://seibro.or.kr/websquare/control.jsp?w2xPath=/IPORTAL/user/etf/BIP_CNTS06030V.xml&menuNo=174' },
    payload: '<reqParam action="exerInfoDtramtPayStatPlist" task="ksd.safe.bip.cnts.etf.process.EtfExerInfoPTask">'
      + '<START_PAGE value="1"/><END_PAGE value="100"/><etf_sort_cd value=""/><etf_big_sort_cd value=""/><mngco_custno value=""/>'
      + '<isin value="' + _krIsin(t) + '"/><RGT_RSN_DTAIL_SORT_CD value=""/><fromRGT_STD_DT value="' + from + '"/><toRGT_STD_DT value="' + today + '"/></reqParam>' }));
  for (let i = 0; i < reqs.length; i += 20) {
    UrlFetchApp.fetchAll(reqs.slice(i, i + 20)).forEach((res, k) => {
      try {
        const xml = res.getContentText('UTF-8');
        if (res.getResponseCode() !== 200 || /<WARNING>/.test(xml)) return;
        const rows = (xml.match(/<result>[\s\S]*?<\/result>/g) || []).map(r => ({ std: v(r, 'RGT_STD_DT'), amt: Number(v(r, 'ESTM_STDPRC')) || 0 }))
          .filter(r => /^\d{8}$/.test(r.std) && r.amt > 0 && r.std <= today);
        if (rows.length) out[tickers[i + k]] = rows;
      } catch (e) {}
    });
  }
  return out;
}
// 예탁결제원이 구글 서버를 막을 때 대신 채운다(2026-12-16, 직접 조회 0/43).
//  · 직접 조회에 성공한 종목은 '예탁원분배캐시' 시트에 저장해 둔다(운용사 저장분 '분배캐시'와 같은 이름이면 그 줄을 덮어쓴다, 2027-01-02. ISIN 키 — 티커는 앞자리 0 이 숫자로 깨진다).
//  · 실패한 종목 = 캐시(옛 회차) + 집 탭 중계 seibro_dist.txt(최근 75일, 시장 전체, tools/tiger_relay.py relay_seibro).
//  · 캐시가 없거나 중계가 30시간 넘게 묵었으면 채우지 않는다 — 옛 달이 0 이 되거나 새 회차가 빠지기 때문(그땐 야후로 두고 알림).
//  got 을 그 자리에서 채우고 { n: 채운 종목 수, note } 를 돌려준다.
// ponytail: 탭이 75일 넘게 멈춘 채 차단이 이어지면 그 사이 회차는 빈다 — 그럴 땐 back_days 를 늘린다.
function _seibroDistFallback(tickers, got) {
  const sh = _getOrCreateSheet('예탁원분배캐시', ['isin', 'rows', 'saved']);
  const cache = {};
  sh.getDataRange().getValues().slice(1).forEach(r => { if (r[0]) cache[String(r[0])] = [r[1], r[2]]; });
  const now = new Date();
  let saved = 0;
  tickers.forEach(t => { if (got[t]) { cache[_krIsin(t)] = [JSON.stringify(got[t].map(r => [r.std, r.amt])), now]; saved++; } });
  if (saved) {
    const all = Object.keys(cache).map(k => [k, cache[k][0], cache[k][1]]);
    sh.getRange(2, 1, all.length, 3).setValues(all);
  }
  const miss = tickers.filter(t => !got[t]);
  if (!miss.length) return { n: 0, note: '' };
  const res = UrlFetchApp.fetch('https://raw.githubusercontent.com/jaenamking1-collab/jjk/main/seibro_dist.txt', { muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) return { n: 0, note: '(탭 중계 파일 없음 HTTP ' + res.getResponseCode() + ')' };
  const lines = res.getContentText('UTF-8').split('\n');
  const age = (now - new Date(lines[0].trim().replace(' ', 'T') + ':00+09:00')) / 3600000;
  if (!(age < 30)) return { n: 0, note: '(탭 중계 ' + (isNaN(age) ? '시각 모름' : Math.round(age) + '시간 묵음') + ')' };
  const relay = {};
  lines.slice(1).forEach(l => { const p = l.split(','); if (p.length === 3) (relay[p[0]] = relay[p[0]] || []).push([p[1], Number(p[2])]); });
  // 캐시가 없는 종목: 중계가 온전히 덮는 달(창 시작 다음 달)부터만 바꾸고 그 앞 달은 야후 값을 둔다(rows.fromYm).
  const st = new Date(now.getTime() - (age * 3600000) - 72 * 86400000);
  const fromYm = Utilities.formatDate(new Date(st.getFullYear(), st.getMonth() + 1, 1), 'Asia/Seoul', 'yyyy-MM');
  let n = 0, part = 0;
  miss.forEach(t => {
    const isin = _krIsin(t), c = cache[isin];
    if (!c && !relay[isin]) return;
    const byStd = {};
    (c ? JSON.parse(c[0]) : []).concat(relay[isin] || []).forEach(([std, amt]) => { if (amt > 0) byStd[std] = amt; });
    let rows = Object.keys(byStd).sort().map(std => ({ std: std, amt: byStd[std] }));
    if (!c) { rows = rows.filter(r => _exYmOfStd(r.std) >= fromYm); rows.fromYm = fromYm; part++; }
    if (rows.length) { got[t] = rows; n++; }
  });
  return { n: n, note: '(탭 중계 ' + Math.round(age) + '시간 전' + (part ? ', 캐시 없어 ' + fromYm + '부터만 ' + part : '') + ')' };
}
// 기준일 → 분배락 달(yyyy-MM). 분배락일 = 기준일 전 마지막 거래일(주말·KR_HOLIDAYS·1/1·12/31 건너뜀).
function _exDayOfStd(std) {
  const d = new Date(Number(std.slice(0, 4)), Number(std.slice(4, 6)) - 1, Number(std.slice(6, 8)));
  do { d.setDate(d.getDate() - 1); } while (_isOffDay(d) || (d.getMonth() === 0 && d.getDate() === 1) || (d.getMonth() === 11 && d.getDate() === 31));
  return Utilities.formatDate(d, 'Asia/Seoul', 'yyyyMMdd');
}
function _exYmOfStd(std) { const x = _exDayOfStd(std); return x.slice(0, 4) + '-' + x.slice(4, 6); }

// ── 커버드콜 판정(유지 / 지켜보기 / 새 돈 멈춤 / 교체 후보) — 2026-12-04 사용자와 확정, 같은 날 GPT 4차 검증 반영 ──
// 2029-02 까지 재투자 단계라 첫째 축은 '총수익이 지수보다 얼마나 뒤처졌나'(연 차이), 둘째 축은 '하락장 방어'(하방 포착률).
// 임계값은 사용자 투자정책(학술 기준 아님): 허용 열위 연 2%p, 방어가 보이면 연 5%p 까지 지켜보기.
// 자료: 야후 일봉 2년 → 분배락일 재투자 총수익지수 G → 주말 G 로 주간 수익률(GPT 검증: 주 단위로 분배금을 더하면 재투자 시점이 어긋난다).
// 기준 ETF 도 국내 상장이라 하루 시차는 대부분 같지만 완전히 상쇄된다는 보장은 없다(괴리·환율 시각) — 화면에 한계로 밝힌다.
function _ccDaily(symbols) {
  const out = {};
  const opt = { muteHttpExceptions: true, headers: { 'User-Agent': 'Mozilla/5.0' } };
  const url = s => 'https://query1.finance.yahoo.com/v8/finance/chart/' + encodeURIComponent(s) + '?range=3y&interval=1d&events=div';
  for (let i = 0; i < symbols.length; i += 30) {
    const list = symbols.slice(i, i + 30);
    UrlFetchApp.fetchAll(list.map(s => Object.assign({ url: url(s) }, opt))).forEach((res, k) => {
      try {
        if (res.getResponseCode() !== 200) return;
        const r = JSON.parse(res.getContentText()).chart.result[0];
        const ts = r.timestamp || [], cl = ((r.indicators.quote || [])[0] || {}).close || [];
        const dv = (r.events && r.events.dividends) || {};
        const bars = [];
        ts.forEach((t, j) => { if (cl[j] != null) bars.push({ t: t, c: cl[j], d: 0 }); });
        Object.keys(dv).forEach(key => {           // 분배락일 = 그 날짜(반나절 오차 허용) 이후 첫 거래일
          const dt = dv[key].date - 43200;
          for (let j = 0; j < bars.length; j++) if (bars[j].t >= dt) { bars[j].d += dv[key].amount; break; }
        });
        out[list[k]] = bars;
      } catch (e) {}
    });
  }
  return out;
}

// fund·bench = [{t(초), c(종가), d(그날 분배락 분배금)}] 일봉. opts.monthlyDist 면 분배 이벤트 빠짐도 검사한다.
function _ccVerdict(fund, bench, opts) {
  opts = opts || {};
  const WK = 7 * 86400, wkOf = t => Math.floor((t + 9 * 3600 + 3 * 86400) / WK);   // 한국시간 월요일 시작 주
  const tr = bars => {                               // 총수익지수(분배락일 종가로 재투자) + 주말 값
    const g = [], wk = {};
    bars.forEach((b, i) => {
      const v = i === 0 ? 1 : g[i - 1].g * (b.c + b.d) / bars[i - 1].c;
      g.push({ t: b.t, g: v }); wk[wkOf(b.t)] = v;
    });
    return { g: g, wk: wk };
  };
  const F = tr(fund), B = tr(bench);
  const weeks = Object.keys(F.wk).map(Number).filter(k => B.wk[k] != null).sort((a, b) => a - b);
  weeks.pop();                                       // 마지막 주는 진행 중일 수 있어 뺀다
  const pairs = [];
  for (let i = 1; i < weeks.length; i++) {
    if (weeks[i] !== weeks[i - 1] + 1) continue;     // 빈 주를 건너뛴 2주 수익률은 쓰지 않는다
    pairs.push({ w: weeks[i], f: F.wk[weeks[i]] / F.wk[weeks[i - 1]] - 1, b: B.wk[weeks[i]] / B.wk[weeks[i - 1]] - 1 });
  }
  const mdd = (g, from, to) => {                     // 창 안의 최대낙폭(일별 총수익 기준)
    let pk = 0, m = 0;
    g.forEach(x => { const k = wkOf(x.t); if (k < from || k > to) return; pk = Math.max(pk, x.g); m = Math.min(m, x.g / pk - 1); });
    return m;
  };
  const one = list => {
    if (list.length < 26) return null;               // 반년 미만은 판정 안 함
    // 포착률은 기하평균(모닝스타 방식): 기준이 오른(내린) 주만 모아 (Π(1+r))^(1/n)−1 끼리 나눈다. 0% 주는 양쪽에서 뺀다.
    let ru = 1, bu = 1, nu = 0, rd = 1, bd = 1, nd = 0, nz = 0, pf = 1, pb = 1;
    list.forEach(p => {
      if (p.b > 0) { ru *= 1 + p.f; bu *= 1 + p.b; nu++; } else if (p.b < 0) { rd *= 1 + p.f; bd *= 1 + p.b; nd++; } else nz++;
      pf *= 1 + p.f; pb *= 1 + p.b;
    });
    const gm = (x, n) => Math.pow(x, 1 / n) - 1;
    const up = nu && Math.abs(gm(bu, nu)) > 1e-6 ? gm(ru, nu) / gm(bu, nu) : null;
    const down = nd && Math.abs(gm(bd, nd)) > 1e-6 ? gm(rd, nd) / gm(bd, nd) : null;
    const yr = 52 / list.length;
    const gap = Math.pow(pf, yr) - Math.pow(pb, yr);  // 누적 배수 W 의 연환산 차이(%p)
    let v, why;
    if (gap >= -0.02) { v = '유지'; why = down != null && down <= 0.90 ? '지수와 거의 같고 하락 방어도 있음' : '지수와 거의 같이 감(하락 방어는 안 보임)'; }
    else if (down != null && down <= 0.90 && gap >= -0.05) { v = '지켜보기'; why = '하락 방어는 있지만 연 2%p 넘게 뒤처짐'; }
    else { v = '새 돈 멈춤'; why = down != null && down <= 0.90 ? '하락 방어보다 뒤처짐이 큼(연 5%p 초과)' : '하락 방어 없이 뒤처짐'; }
    const from = list[0].w, to = list[list.length - 1].w;
    return { v: v, why2: why, up: up, down: down, gap: gap, weeks: list.length, nu: nu, nd: nd, nz: nz,
             trF: pf - 1, trB: pb - 1, mddF: mdd(F.g, from - 1, to), mddB: mdd(B.g, from - 1, to),
             from: (from - 1) * WK - 3 * 86400 - 9 * 3600, to: (to + 1) * WK - 3 * 86400 - 9 * 3600 - 86400 };
  };
  const all = one(pairs.slice(-104)), y1 = one(pairs.slice(-52));
  if (!all) return null;
  if (opts.monthlyDist) {                            // 월배당인데 분배 이벤트가 빠진 달이 있으면 판정하지 않는다(총수익이 틀어진다)
    const ym = t => Utilities.formatDate(new Date(t * 1000), 'Asia/Seoul', 'yyyy-MM');
    const inWin = fund.filter(b => b.t >= all.from && b.t <= all.to + 86400);
    const months = {}, paid = {};
    inWin.forEach(b => { months[ym(b.t)] = 1; if (b.d > 0) { paid[ym(b.t)] = 1; paid[ym(b.t + 5 * 86400)] = 1; } });   // 달 말일 분배락은 다음 달 몫(JEPQ 1월분 = 12/31)
    const full = Object.keys(months).sort().slice(1, -1);   // 처음·끝 달은 일부라 뺀다
    const miss = full.filter(m => !paid[m]);
    if (miss.length > 1) return { verdict: '판정 보류', why: '야후 분배금이 ' + miss.length + '개월 빠짐(' + miss.slice(0, 3).join(',') + (miss.length > 3 ? '…' : '') + ')' };
  }
  // ponytail: '2분기 연속' 대신 2년 창과 최근 1년 창이 둘 다 '새 돈 멈춤'이면 교체 후보(두 창은 겹친다 — 최근에도 나쁜지 보는 지속성 점검일 뿐). 분기별 판정 이력을 쌓으면 그걸로 바꾼다.
  const verdict = (all.v === '새 돈 멈춤' && y1 && y1.v === '새 돈 멈춤') ? '교체 후보' : all.v;
  return Object.assign(all, { verdict: verdict, y1: y1 && y1.v, y1gap: y1 && y1.gap });
}

// 재투자 단계 판정(사용자 목표 = 2029-02 월 분배금): 분배금을 분배락일 종가로 다시 산다고 할 때 '월 분배금'이 늘었나.
// bars = [{t,c,d}] 일봉. 12개월씩(자료 26개월 미만이면 6개월씩) 앞뒤를 비교한다.
// ponytail: '2029-02 에 몇 배' 추정은 뺐다 — 분배 정책이 바뀐 종목(480040 등)은 지난 속도를 이으면 12배 같은 엉터리가 나온다.
//   재투자해도 월 분배금이 줄었다 → '제살깎기' / 늘었지만 주당 분배금이 10% 넘게 줄거나 지난달이 평균보다 15% 넘게 낮다 → '지켜보기' / 나머지 '키우는 중'
function _incomeVerdict(bars) {
  if (!bars || bars.length < 3) return null;
  const ym = t => { const d = new Date((t + 5 * 86400 + 9 * 3600) * 1000); return d.getUTCFullYear() * 12 + d.getUTCMonth(); };   // 달 말일 분배락은 다음 달 몫
  // 회차마다 '받은 돈'과 '지난 회차 뒤 며칠 몫인지(gap)'를 남긴다. 창의 월 분배금 = 받은 돈 합 ÷ 기간 합 × 한 달.
  // 2026-12-13: 달별 합으로 세면 기준일을 말일→15일로 바꾼 달(490600 3/31·4/15)에 두 회차가 몰려 앞 창이 부풀었고(×0.86, 회차로 보면 ×1.01),
  //   회차 평균으로 세면 월 1회→매주로 바뀐 TSLY 가 실제 0.66배를 1.16배로 냈다. 그래서 회차마다 '몇 주기 몫'을 간격으로 정한다:
  //   10일 미만 = 매주(7일), 75일 미만 = 매달(빠진 달·기준일 변경도 한 달로 본다), 그 이상 = 가까운 달 수(분기·반기).
  let sh = 1 / bars[0].c, prev = null; const ev = [];
  bars.forEach(b => {
    if (!(b.d > 0)) return;
    if (prev != null) ev.push({ m: ym(b.t), inc: sh * b.d, dps: b.d, gap: b.t - prev });
    prev = b.t; sh += sh * b.d / b.c;
  });
  if (ev.length < 2) return null;
  const MO = 30.44 * 86400;
  const gEff = g => g < 10 * 86400 ? 7 * 86400 : g < 75 * 86400 ? MO : Math.round(g / MO) * MO;
  const ms = ev.map(e => e.m);
  const first = ms[0], last = ms[ms.length - 1];
  const span = last - first + 1, k = span >= 26 ? 12 : 6;
  if (span < 2 * k) return { verdict: '판정 보류', why: '분배 이력 ' + Math.max(0, span) + '개월 — ' + (2 * k) + '개월부터 판정' };
  const rate = (key, a, b) => { let x = 0, g = 0; ev.forEach(e => { if (e.m >= a && e.m <= b) { x += e[key]; g += gEff(e.gap); } }); return g ? x / g * MO : 0; };
  const gi = rate('inc', last - k + 1, last) / rate('inc', last - 2 * k + 1, last - k);
  const gd = rate('dps', last - k + 1, last) / rate('dps', last - 2 * k + 1, last - k);
  const rd = rate('dps', last, last) / rate('dps', last - k + 1, last);   // 지난 분배 달 ÷ 최근 k개월
  const v = gi < 1 ? '제살깎기' : (gd < 0.9 || rd < 0.85) ? '지켜보기' : '키우는 중';
  const why = v === '제살깎기' ? '분배금을 다시 사도 월 분배금이 줄었음' : v === '지켜보기' ? '재투자로 월 분배금은 늘었지만 주당 분배금이 줄고 있음' : '재투자로 월 분배금이 늘고 주당 분배금도 버팀';
  return { verdict: v, why: why, gi: gi, gd: gd, rd: rd, k: k, months: span,
           lastYm: Math.floor(last / 12) + '-' + ('0' + (last % 12 + 1)).slice(-2) };
}

// 끝 달 endIdx 기준 창(최대 12개월)으로 점수 하나를 낸다. 6개월 미만이면 null.
// 연환산은 하지 않는다 — 6개월 창을 ×2 하면 수치가 과장된다(첫 실행에서 '연 127%p' 가 나왔다). 창 길이는 화면에 따로 쓴다.
function _perfScoreAt(months, keys, endIdx, bench, noDist) {
  const n = Math.min(12, endIdx);
  if (n < 6) return null;
  const p0 = months[keys[endIdx - n]].close, p1 = months[keys[endIdx]].close;
  if (!p0 || !p1) return null;
  let dN = 0, d3 = 0, paid = 0;
  for (let j = endIdx - n + 1; j <= endIdx; j++) {
    const d = months[keys[j]].dist || 0;
    dN += d; if (d > 0) paid++; if (j > endIdx - 3) d3 += d;
  }
  const pr = p1 / p0 - 1;                               // ① 원금 변화
  const tr = (p1 + dN) / p0 - 1;
  // ② 분배금 추세. 월배당이면 최근 3개월 ÷ 창 평균. 분기·반기 배당(리츠 등)은 3개월 창에 지급이
  //    없을 수 있어(첫 실행에서 롯데리츠가 '−100%') 최근 12개월 합 ÷ 그 전 12개월 합으로 본다.
  let ratio = null;
  if (noDist) ratio = null;
  else if (paid >= Math.min(10, n - 1)) ratio = dN > 0 ? d3 / (dN * 3 / n) : null;
  else if (endIdx >= 24) {
    let prev = 0, last = 0;
    for (let j = endIdx - 23; j <= endIdx; j++) { const d = months[keys[j]].dist || 0; if (j > endIdx - 12) last += d; else prev += d; }
    ratio = prev > 0 ? last / prev : null;
  }
  let diff = null;                                      // ③ 총수익 − 기준 가격수익
  if (bench) {
    const b0 = bench.months[keys[endIdx - n]], b1 = bench.months[keys[endIdx]];
    if (b0 && b1 && b0.close && b1.close) diff = tr - (b1.close / b0.close - 1);
  }
  const clamp = v => Math.max(0, Math.min(1, v));
  let got = 40 * clamp((pr + 0.20) / 0.20), max = 40;
  if (ratio != null) { got += 35 * clamp((ratio - 0.7) / 0.3); max += 35; }
  if (diff != null)  { got += 25 * clamp((diff + 0.20) / 0.20); max += 25; }
  return { score: Math.round(got / max * 100), pr: pr, tr: tr, ratio: ratio, diff: diff, n: n, dYield: dN / p0 };
}

function _perfGrade(s) {
  if (s == null) return '';
  return s >= 80 ? '매우양호' : s >= 65 ? '양호' : s >= 50 ? '보통' : s >= 35 ? '주의' : '경고';
}

// 한줄평가 — 내 판단 규칙. 앞에서부터 처음 걸리는 것 하나만 쓴다.
function _perfOpinion(cur, prev, isCC) {
  const p = v => Math.abs(Math.round(v * 100));
  if (cur.pr <= -0.10 && cur.ratio != null && cur.ratio < 0.9)
    return '원금(−' + p(cur.pr) + '%)과 분배금(−' + p(1 - cur.ratio) + '%)이 함께 줄어드는 중 — 교체 검토';
  if (cur.pr <= -0.10)
    return (isCC ? '분배는 유지되지만 ' : '') + '원금이 ' + p(cur.pr) + '% 줄어든 상태 — 추가매수 보류 권장';
  if (cur.ratio != null && cur.ratio < 0.85)
    return '원금은 버티지만 분배금이 ' + p(1 - cur.ratio) + '% 줄었음 — 다음 달 분배 확인';
  if (cur.diff != null && cur.diff <= -0.10)
    return '기준지수보다 ' + p(cur.diff) + '%p 뒤처짐 — 같은 지수 다른 ETF와 비교해볼 만';
  if (prev != null && cur.score - prev <= -10)
    return '전월보다 ' + (prev - cur.score) + '점 하락 — 추이 주시';
  if (cur.score >= 80) return '원금·분배 모두 안정 — 계속 보유';
  if (cur.score >= 65) return '대체로 양호 — 유지';
  if (cur.score >= 50) return '무난하지만 좋아지는 신호는 없음 — 지켜보기';
  return '점수가 낮음 — 지표 확인 필요';
}

// 매일 08:20 (TRIGGER_PLAN — 카톡 허용 시간대 안) + keepWarm 따라잡기. 결과를 '월별성과' 시트에 JSON 으로 둔다.
function buildPerfScores() {
  const pr = PropertiesService.getScriptProperties();
  const meta = JSON.parse(pr.getProperty('perfMeta') || '{}');
  meta.lastRun = new Date().toISOString();
  pr.setProperty('perfMeta', JSON.stringify(meta));   // 먼저 찍는다 — 시간초과로 죽어도 keepWarm 이 5분마다 재시도하지 않게
  try {
    const nowYm = Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM');
    const hold = {};
    getHoldings().forEach(h => {
      const t = String(h.ticker || '').replace(/^'/, '').trim().toUpperCase();
      if (!/^[0-9A-Z]{4,7}$/.test(t) || /^CASH/.test(t) || !(Number(h.quantity) > 0)) return;
      if (!hold[t]) hold[t] = { ticker: t, name: h.name, currency: h.currency };
    });
    const tickers = Object.keys(hold);
    const syms = tickers.map(t => _perfSymbol(t, hold[t].currency));
    const benchSyms = [];
    tickers.forEach(t => { const b = PERF_BENCH[t]; if (b && benchSyms.indexOf(b) < 0) benchSyms.push(b); });
    const data = _perfFetch(syms.concat(benchSyms));
    tickers.forEach((t, i) => {
      const d = data[syms[i]];
      if (/\.KS$/.test(syms[i]) && (!d || Object.keys(d.months).length < 3)) {
        try { const nv = _perfNaverMonthly(t); if (nv) data[syms[i]] = nv; } catch (e) {}
      }
    });
    // 네이버로 채운 종목(분배 없음)은 '분배이력'(운용사 이력 + 공지)이 3건 이상이면 네이버 일봉을 원래 종가로 되돌려
    // 월말 종가 + 분배락 달 분배금으로 다시 만든다(야후와 같은 기준). 이력이 없으면 예전처럼 noDist(②③ 빼고 점수).
    // ponytail: 이력 없는 종목의 ① 은 네이버 수정주가라 실제로는 총수익에 가깝다 — 그런 종목이 생기면 이력부터 넣는다.
    const nvT = tickers.filter((t, i) => data[syms[i]] && data[syms[i]].noDist);
    const distHist = nvT.length ? _distHistFor(nvT) : {};
    const nvBars = {};
    nvT.forEach(t => {
      const h = distHist[t] || [];
      if (h.length < 3) return;
      let b = null;
      try { b = _naverDailyBars(t, h); } catch (e) { console.log('  ' + t + ' 네이버 일봉 실패 — ' + e); }
      if (!b || b.length < 3) return;
      nvBars[t] = b;
      const months = {};
      b.forEach(x => {
        const ym = Utilities.formatDate(new Date(x.t * 1000), 'UTC', 'yyyy-MM');
        if (!months[ym]) months[ym] = { close: null, dist: 0 };
        months[ym].close = x.c; months[ym].dist += x.d;
      });
      data[syms[tickers.indexOf(t)]] = { name: '', months: months, noDist: false, distSrc: '운용사 이력' };
    });
    // 국내 ETF(보유 + 기준 ETF)의 분배금은 예탁결제원 기록으로 바꾼다 — 야후 월봉의 분배는 회차가 빠질 수 있다.
    const krSyms = syms.concat(benchSyms).filter((s, i, a) => /\.KS$/.test(s) && a.indexOf(s) === i
      && data[s] && !data[s].noDist && !data[s].distSrc);
    const sbDist = _seibroDistByTicker(krSyms.map(s => s.replace(/\.KS$/, '')));
    const sbDirect = Object.keys(sbDist).length;
    let sbRelay = { n: 0, note: '' };
    try { sbRelay = _seibroDistFallback(krSyms.map(s => s.replace(/\.KS$/, '')), sbDist); } catch (e) { console.log('  분배캐시·중계 실패 — ' + e); }
    krSyms.forEach(s => {
      const rows = sbDist[s.replace(/\.KS$/, '')];
      if (!rows) return;
      const m = data[s].months;
      Object.keys(m).forEach(k => { if (!rows.fromYm || k >= rows.fromYm) m[k].dist = 0; });
      rows.forEach(r => { const ym = _exYmOfStd(r.std); if (!m[ym]) m[ym] = { close: null, dist: 0 }; m[ym].dist += r.amt; });
      data[s].distSrc = '예탁결제원';
    });
    const sbAll = Object.keys(sbDist).length;
    console.log('  분배금 예탁결제원 직접 ' + sbDirect + ' + 캐시·탭중계 ' + sbRelay.n + ' / ' + krSyms.length + '종목(나머지는 야후) ' + sbRelay.note);
    // 예탁결제원이 통째로 막히면 야후로 조용히 돌아가 빠진 회차가 다시 생긴다 → 하루 한 번 알린다(국내 ETF 는 보통 35종목 넘게 잡힌다)
    // 2026-12-16: 직접 조회가 막혀도 탭 중계(seibro_dist.txt)로 채웠으면 알리지 않는다 — 둘 다 안 될 때만.
    if (krSyms.length >= 20 && sbAll < krSyms.length / 2) {
      const lg = _getOrCreateSheet('알림로그', ['시각','운용사','종류','메시지','중요도','상태']);
      if (_addAlert(lg, '월별성과', '분배원본', '예탁결제원 분배 ' + sbAll + '/' + krSyms.length + '종목(직접 ' + sbDirect + ', 중계 ' + sbRelay.n + ') — 야후로 대신 계산(회차 빠질 수 있음) ' + sbRelay.note, '경고', true))
        sendKakaoMemo('⚠️ 월별 성과: 예탁결제원 분배 조회 실패(직접 ' + sbDirect + '·탭 중계 ' + sbRelay.n + '/' + krSyms.length + ') — 야후 값으로 계산함 ' + sbRelay.note);
    }

    // NAV: 이력이 없어 이번 달 값을 매일 덮어 써 둔다(월말에 마지막 값이 남는다)
    const ss = SpreadsheetApp.openById(SHEET_ID);
    let navSh = ss.getSheetByName(PERF_NAV_SHEET);
    if (!navSh) { navSh = ss.insertSheet(PERF_NAV_SHEET); navSh.appendRow(['ticker', 'ym', 'nav']); }
    const navRows = navSh.getDataRange().getValues().slice(1);
    const navHist = {};
    navRows.forEach(r => { navHist[String(r[0]) + '|' + r[1]] = Number(r[2]); });
    const navNow = (getNavMap() || {}).navs || {};
    tickers.forEach(t => { if (navNow[t]) navHist[t + '|' + nowYm] = navNow[t]; });
    const navOut = Object.keys(navHist).sort().map(k => k.split('|').concat([navHist[k]]));
    navSh.getRange(2, 1, Math.max(navSh.getLastRow() - 1, 1), 3).clearContent();
    if (navOut.length) navSh.getRange(2, 1, navOut.length, 3).setNumberFormat('@').setValues(navOut);

    // 커버드콜 판정용 일봉: 커버드콜이면서 기준 ETF 가 있는 종목만
    const ccT = tickers.filter(t => PERF_BENCH[t] && PERF_GEN[t]);
    const wk = ccT.length ? _ccDaily(ccT.map(t => _perfSymbol(t, hold[t].currency)).concat(ccT.map(t => PERF_BENCH[t]).filter((b, i, a) => a.indexOf(b) === i))) : {};
    // 야후 일봉이 없는 국내 종목 → 위에서 만든 네이버 원래 종가 일봉(분배이력 3건 이상일 때만)
    ccT.forEach(t => {
      const s = _perfSymbol(t, hold[t].currency);
      if (wk[s] && wk[s].length > 2) return;
      if (nvBars[t]) { wk[s] = nvBars[t]; console.log('  ' + t + ' 일봉: 네이버(원래 종가로 되돌림) ' + nvBars[t].length + '일 + 분배이력 ' + (distHist[t] || []).length + '건'); }
    });
    // 판정용 일봉도 국내 ETF 는 예탁결제원 분배로: 기준일 전 마지막 거래일(실제 봉) 에 붙인다
    Object.keys(wk).forEach(s => {
      const rows = /\.KS$/.test(s) && sbDist[s.replace(/\.KS$/, '')];
      if (!rows || !rows.length || !wk[s] || !wk[s].length || nvBars[s.replace(/\.KS$/, '')] === wk[s]) return;
      const bars = wk[s], ds = bars.map(b => Utilities.formatDate(new Date(b.t * 1000), 'Asia/Seoul', 'yyyyMMdd'));
      // 예탁결제원 기록이 닿는 구간만 야후 분배를 지운다. 기록이 짧을 때(캐시 없이 탭 중계만 — 2026-11부터) 통째로 지우면
      // 그 앞 2년치 분배가 0이 돼 거의 모든 국내 ETF 가 '판정 보류(야후 분배금이 22개월 빠짐)'로 떨어졌다(2026-12-18 발견).
      // 위 월별 성과의 rows.fromYm 과 같은 규칙(없으면 직접 조회 = 전 구간이라 다 지운다).
      const first = rows.fromYm ? rows.reduce((m, r) => r.std < m ? r.std : m, '99999999') : '';
      let jf = ds.length - 1;
      while (jf >= 0 && ds[jf] >= first) jf--;
      bars.forEach((b, i) => { if (i >= Math.max(jf, 0)) b.d = 0; });
      rows.forEach(r => {
        if (r.std <= ds[0]) return;
        let j = ds.length - 1;
        while (j >= 0 && ds[j] >= r.std) j--;
        if (j === ds.length - 1 && ds[j] !== _exDayOfStd(r.std)) return;   // 분배락일 봉이 아직 없다(오늘치 미반영)
        if (j >= 0) bars[j].d += r.amt;
      });
    });
    const items = [], missing = [];
    tickers.forEach((t, ti) => {
      const d = data[syms[ti]];
      const gen = PERF_GEN[t] || ['커버드콜 아님', ''];
      const bSym = PERF_BENCH[t] || null, bench = bSym ? data[bSym] : null;
      const it = { noDist: !!(data[syms[ti]] && data[syms[ti]].noDist), ticker: t, name: hold[t].name, currency: hold[t].currency, gen: gen[0], genType: gen[1],
                   bench: bSym ? { symbol: bSym, name: bench ? bench.name : '(못 받음)' } : null };
      if (ccT.indexOf(t) >= 0) {
        const fw = wk[syms[ti]], bw = wk[PERF_BENCH[t]];
        const cv = (fw && bw && fw.length > 2 && bw.length > 2) ? _ccVerdict(fw, bw, { monthlyDist: true }) : null;
        it.cc = cv || { verdict: '판정 보류', why: !fw || fw.length < 3 ? '야후 일봉 없음(분배 포함 총수익 계산 불가)' : !bw ? '기준 ETF 일봉 없음' : '상장 반년 미만' };
        it.inc = _incomeVerdict(fw) || { verdict: '판정 보류', why: '야후 일봉·분배 없음' };
      }
      if (!d) { missing.push(t); it.error = '시세 못 받음'; items.push(it); return; }
      const keys = Object.keys(d.months).sort().filter(k => d.months[k].close != null);
      const done = keys.filter(k => k < nowYm);          // 점수는 끝난 달까지만
      const hist = [];
      for (let e = Math.max(0, done.length - 13); e < done.length; e++) {
        const s = _perfScoreAt(d.months, done, e, d.noDist ? null : bench, d.noDist);
        hist.push({ ym: done[e], s: s });
      }
      const last = hist.length ? hist[hist.length - 1] : null;
      const prevH = hist.length > 1 ? hist[hist.length - 2] : null;
      it.basisYm = last ? last.ym : null;
      it.hist = hist.slice(-12).map(h => ({ ym: h.ym, score: h.s ? h.s.score : null }));
      if (last && last.s) {
        const c = last.s;
        it.score = c.score; it.grade = _perfGrade(c.score);
        it.prevScore = prevH && prevH.s ? prevH.s.score : null;
        it.m1 = c.pr; it.m2 = c.ratio; it.m3 = c.diff; it.window = c.n; it.tr = c.tr; it.dYield = c.dYield;
        const isCC = !/아님/.test(gen[0]);
        it.opinion = _perfOpinion(c, it.prevScore, isCC);
      } else {
        if (!done.length) it.error = '시세 이력 없음(야후)';
        else { it.opinion = '상장 ' + done.length + '개월 — 6개월부터 평가'; it.young = true; }
      }
      // 월별 표(최근 13개월 + 진행 중인 달). 누적 실질가치 = 표 첫 달 1주를 들고 있었을 때 시장가 + 받은 분배금
      const tk = keys.slice(-14);
      let cum = 0;
      it.months = tk.map((k, i) => {
        const m = d.months[k], pm = i > 0 ? d.months[tk[i - 1]] : null;
        if (i > 0) cum += m.dist || 0;
        return { ym: k, close: m.close, dist: m.dist || 0, nav: navHist[t + '|' + k] || null,
                 real: i > 0 ? m.close + cum : null,
                 ret: pm && pm.close ? (m.close - pm.close + (m.dist || 0)) / pm.close : null,
                 partial: k >= nowYm };
      }).slice(1);
      items.push(it);
    });

    const result = { builtAt: new Date().toISOString(), nowYm: nowYm, items: items, missing: missing };
    let sh = ss.getSheetByName(PERF_SHEET);
    if (!sh) sh = ss.insertSheet(PERF_SHEET);
    const json = JSON.stringify(result), chunks = [];
    for (let i = 0; i < json.length; i += 40000) chunks.push([json.slice(i, i + 40000)]);
    sh.clearContents();
    sh.getRange(1, 1, chunks.length, 1).setNumberFormat('@').setValues(chunks);

    _perfAlerts(items, pr);
    meta.lastOk = result.builtAt; meta.count = items.length; meta.missing = missing; meta.error = '';
    // 커버드콜 판정이 '분배금 빠짐'으로 여럿 보류되면 자료 문제다(2026-12-18: 예탁결제원 짧은 기록이 야후 분배를 지워 16종목 보류) → 하루 한 번 알린다.
    const ccHold = items.filter(it => it.cc && it.cc.verdict === '판정 보류' && /빠짐|일봉 없음/.test(it.cc.why || '')).map(it => it.ticker);
    if (ccHold.length >= 3) {
      const lg = _getOrCreateSheet('알림로그', ['시각','운용사','종류','메시지','중요도','상태']);
      if (_addAlert(lg, '월별성과', '판정보류', '커버드콜 판정 ' + ccHold.length + '종목 보류(분배·일봉 자료 빠짐): ' + ccHold.slice(0, 6).join(','), '경고', true))
        sendKakaoMemo('⚠️ 월별 성과: 커버드콜 판정 ' + ccHold.length + '종목이 자료 빠짐으로 판정 보류 — ' + ccHold.slice(0, 6).join(','));
    }
    items.forEach(it => console.log('  ' + it.ticker + ' ' + (it.score == null ? '-' : it.score + ' ' + it.grade) + ' · ' + (it.error || it.opinion) + (it.bench ? ' · 기준 ' + it.bench.name : '') + (it.inc ? ' · 분배 ' + it.inc.verdict + (it.inc.gi ? ' 재투자월분배x' + it.inc.gi.toFixed(2) + ' 주당x' + it.inc.gd.toFixed(2) + ' 지난달x' + it.inc.rd.toFixed(2) + '(' + it.inc.k + '개월)' : '(' + it.inc.why + ')') : '') + (it.cc ? ' · 판정 ' + it.cc.verdict + (it.cc.why ? '(' + it.cc.why + ')' : ' 상승' + Math.round(it.cc.up * 100) + '% 하락' + Math.round(it.cc.down * 100) + '% 연' + (Math.round(it.cc.gap * 1000) / 10) + '%p 1년' + (it.cc.y1gap == null ? '-' : Math.round(it.cc.y1gap * 1000) / 10) + '%p 낙폭' + Math.round(it.cc.mddF * 100) + '/' + Math.round(it.cc.mddB * 100) + '%') : '')));
    console.log('월별 성과 ' + items.length + '종목 계산' + (missing.length ? ' · 시세 못 받음 ' + missing.join(',') : ''));
  } catch (e) {
    meta.error = String(e);
    console.log('buildPerfScores 실패 — ' + e);
  }
  pr.setProperty('perfMeta', JSON.stringify(meta));
  return meta;
}

// 심각할 때만 카톡: 경고 3개월 연속 / 한 달 20점 이상 급락. 같은 상태가 풀리기 전엔 한 번만.
function _perfAlerts(items, pr) {
  const st = JSON.parse(pr.getProperty('perfAlertState') || '{}');
  const msgs = [];
  items.forEach(it => {
    if (!it.hist || it.score == null) return;
    const h = it.hist.map(x => x.score);
    const s = st[it.ticker] || {};
    const warn3 = h.length >= 3 && h.slice(-3).every(v => v != null && v <= 34);
    if (warn3 && !s.warn) msgs.push('🔴 ' + it.name + ' 3개월 연속 경고(' + it.score + '점) — ' + it.opinion);
    s.warn = warn3;
    const drop = it.prevScore != null && it.prevScore - it.score >= 20;
    if (drop && s.dropYm !== it.basisYm) { msgs.push('📉 ' + it.name + ' ' + it.prevScore + '→' + it.score + '점 급락'); s.dropYm = it.basisYm; }
    st[it.ticker] = s;
  });
  pr.setProperty('perfAlertState', JSON.stringify(st));
  if (msgs.length) {
    try { sendKakaoMemo('[월별 성과]\n' + msgs.join('\n')); } catch (e) { console.log('월별 성과 카톡 실패 — ' + e); }
  }
}

// keepWarm 에서: 오늘 못 돌았으면 따라잡고, 50시간 넘게 성공이 없으면 카톡 한 번.
function _perfWatch() {
  const pr = PropertiesService.getScriptProperties();
  const meta = JSON.parse(pr.getProperty('perfMeta') || '{}');
  const now = new Date();
  const hour = parseInt(Utilities.formatDate(now, 'Asia/Seoul', 'H'), 10);
  const today = Utilities.formatDate(now, 'Asia/Seoul', 'yyyy-MM-dd');
  const lastRunDay = meta.lastRun ? Utilities.formatDate(new Date(meta.lastRun), 'Asia/Seoul', 'yyyy-MM-dd') : '';
  if (hour >= 8 && lastRunDay !== today) buildPerfScores();
  const m2 = JSON.parse(pr.getProperty('perfMeta') || '{}');
  const ageH = m2.lastOk ? (now - new Date(m2.lastOk)) / 3600000 : 999;
  if (ageH > 50 && !m2.staleAlerted) {
    try { sendKakaoMemo('⚠️ [월별 성과] 계산이 ' + Math.round(ageH) + '시간째 안 됨' + (m2.error ? ' — ' + String(m2.error).slice(0, 80) : '')); } catch (e) {}
    m2.staleAlerted = true; pr.setProperty('perfMeta', JSON.stringify(m2));
  } else if (ageH <= 50 && m2.staleAlerted) {
    m2.staleAlerted = false; pr.setProperty('perfMeta', JSON.stringify(m2));
  }
}

// 화면용. 계산은 하지 않고 시트의 결과 + 지금 기준의 생존 상태만 붙인다.
function getPerfScores() {
  const sh = SpreadsheetApp.openById(SHEET_ID).getSheetByName(PERF_SHEET);
  const meta = JSON.parse(PropertiesService.getScriptProperties().getProperty('perfMeta') || '{}');
  if (!sh || sh.getLastRow() < 1) return { success: true, items: [], meta: meta, empty: true };
  const json = sh.getRange(1, 1, sh.getLastRow(), 1).getValues().map(r => r[0]).join('');
  const r = JSON.parse(json);
  r.success = true; r.meta = meta;
  r.staleHours = meta.lastOk ? Math.round((Date.now() - new Date(meta.lastOk)) / 3600000) : null;
  return r;
}

// 보유 국내 종목 위험 알림(2026-12-28, 괴리율 -1.5% 알림을 대신함).
// 왜 바꿨나: 괴리율은 상장폐지·원금 위험을 말해 주지 않는다. 미국 자산 ETF 는 시차 때문에 늘 벌어져 같은 종목이 열흘에 네 번 울렸다.
//   괴리율은 종목관리 표에서 그대로 볼 수 있다.
// 보는 것: ① ETF 순자산(상장폐지의 대부분이 규모 미달) ② ETF 목록에서 사라짐. 매일 19시 한 번(checkRiskAlerts).
// 리츠·주식 공시(유상증자·전환사채·상장폐지 등)는 구글 서버에서 OpenDART 가 안 열려 클라우드 예약 작업이 본다. 그 목록은 사람이 고쳐야 하므로 여기서는 ③ ETF 아닌 새 종목이 생긴 것만 알린다.
// 분배금이 줄어든 것은 알리지 않는다(2026-08-08 사용자: 이미 아는 숫자 알림은 필요 없다).
const RISK_AUM = 200, RISK_AUM_REARM = 250, RISK_AUM_LAW = 50;   // 억 원. 50 = 상장폐지 요건선
// 순자산 판정(순수 함수, 시험 tools/test_risk_alert.js). st = {티커: 0 정상 | 1 200억 밑 | 2 50억 밑}. 단계가 나빠질 때만 한 번 알리고 250억을 넘으면 다시 센다.
function _riskAumStep(st, held, list) {
  const lines = [], by = {};
  list.forEach(r => { by[String(r.itemcode || '').toUpperCase()] = r; });
  Object.keys(held).forEach(t => {
    const r = by[t], old = st[t];
    if (!r) {                                        // 원래 있던 ETF 가 목록에서 빠짐. 개별 주식·리츠는 처음부터 목록에 없어 기록이 없다
      if (old != null && old !== 9) { st[t] = 9; lines.push(held[t] + '(' + t + '): 상장 ETF 목록에서 사라짐'); }
      return;
    }
    const aum = parseFloat(r.marketSum);
    if (!(aum > 0)) return;                          // 값이 없으면 판정하지 않는다(0 을 '규모 미달'로 읽지 않게)
    const now = aum < RISK_AUM_LAW ? 2 : aum < RISK_AUM ? 1 : aum >= RISK_AUM_REARM ? 0 : Math.min(old === 9 ? 0 : (old || 0), 1);
    if (now > (old === 9 ? 0 : (old || 0)))
      lines.push(held[t] + '(' + t + '): 순자산 ' + Math.round(aum) + '억' + (now === 2 ? ' — 상장폐지 요건선 50억 밑' : ''));
    st[t] = now;
  });
  return lines;
}
function _riskHeld() {   // 지금 들고 있는 국내 종목 {티커: 이름}
  const held = {};
  getHoldings().forEach(h => {
    if (String(h.currency).toUpperCase() !== 'KRW' || !(parseFloat(h.quantity) > 0)) return;
    const t = String(h.ticker || '').replace(/^'/, '').trim().toUpperCase();
    if (t) held[t] = h.name || t;
  });
  return held;
}
function _riskEtfList() {   // 네이버 ETF 목록. marketSum = 순자산(억). 1,200여 개가 정상이라 확 줄었으면 실패로 본다('사라짐' 오경보 방지)
  const res = UrlFetchApp.fetch('https://finance.naver.com/api/sise/etfItemList.nhn?etfType=0&targetColumn=market_sum&sortOrder=desc',
    { muteHttpExceptions: true, headers: { 'User-Agent': 'Mozilla/5.0', 'Referer': 'https://finance.naver.com/fund/etf/etfMain.naver' } });
  if (res.getResponseCode() !== 200) throw new Error('HTTP ' + res.getResponseCode());
  const list = ((JSON.parse(res.getContentText('EUC-KR')).result) || {}).etfItemList || [];
  const ok = list.filter(r => parseFloat(r.marketSum) > 0).length;
  if (ok < 900) throw new Error('순자산이 있는 ETF 가 ' + ok + '개뿐');
  return list;
}
// ETF 가 아닌 국내 종목(리츠·주식)이 새로 생겼나. RISK_STOCKS = 이미 아는 티커 목록. 첫 실행은 기록만 한다(그때 가진 종목은 공시 예약에 이미 들어 있다)
function _riskNewStocks(known, held, list) {
  const etf = {};
  list.forEach(r => { etf[String(r.itemcode || '').toUpperCase()] = 1; });
  return Object.keys(held).filter(t => /^[0-9A-Z]{6}$/.test(t) && !etf[t] && known.indexOf(t) < 0);
}

function checkRiskAlerts() {
  const props = PropertiesService.getScriptProperties();
  let st = {};
  try { st = JSON.parse(props.getProperty('RISK_STATE') || '{}'); } catch(e) {}
  let list;
  try { list = _riskEtfList(); }
  catch(e) { console.log('checkRiskAlerts 목록 실패 ' + e); return; }   // 사흘 넘게 이어지면 distWatchdog 이 알린다(RISK_LAST_OK)
  const held = _riskHeld(), lines = _riskAumStep(st, held, list);
  const raw = props.getProperty('RISK_STOCKS'), known = JSON.parse(raw || '[]');
  const fresh = _riskNewStocks(known, held, list).filter(t => st[t] == null);   // 목록에서 사라진 ETF 는 위에서 이미 알린다
  if (raw && fresh.length && !sendKakaoMemo('📌 공시 볼 종목에 추가 필요\n' + fresh.map(t => held[t] + '(' + t + ')').join('\n') + '\nClaude 에게 "공시 예약에 추가해줘"라고 하시면 됩니다.')) { console.log('발송 실패 — 내일 다시 보낸다'); return; }
  if (!raw || fresh.length) props.setProperties({ RISK_STOCKS: JSON.stringify(known.concat(fresh)) });
  // 보낸 뒤에 상태를 적는다 — 발송이 실패했는데 '알림'으로 적으면 다시 안 울린다
  if (lines.length) {
    if (!sendKakaoMemo('⚠️ 보유 종목 상장폐지 위험\n' + lines.join('\n'))) { console.log('발송 실패 — 내일 다시 보낸다'); return; }
    const logSheet = _getOrCreateSheet('알림로그', ['시각','운용사','종류','메시지','중요도','상태']);
    lines.forEach(ln => _addAlert(logSheet, '종목위험', '종목위험', ln, '중요'));
  }
  props.setProperties({ RISK_STATE: JSON.stringify(st), RISK_LAST_OK: new Date().toISOString() });
  console.log('순자산 점검 완료 — 알림 ' + lines.length + '건');
}

function guessProvider(name) {
  if (/^KODEX/.test(name)) return '삼성';
  if (/^TIGER/.test(name)) return '미래에셋';
  if (/^ACE/.test(name))   return '한투';
  if (/^RISE/.test(name))  return 'KB';
  if (/^SOL/.test(name))   return '신한';
  if (/^PLUS/.test(name))  return '한화';
  if (/^KBSTAR/.test(name))return 'KB';
  if (/^HANARO/.test(name))return 'NH';
  return '';
}
function staleOr(sh, err) {
  if (sh) { const rows = sh.getDataRange().getValues(); if (rows.length > 1) return { success: true, stale: true, date: rows[1][0], items: rows.slice(1).map(rowToScreener) }; }
  return { success: false, error: err, items: [] };
}
function rowToScreener(r) {
  const num = v => (v === '' || v == null) ? null : (isNaN(parseFloat(v)) ? null : parseFloat(v));
  let top5 = [];
  try { if (r[21]) top5 = JSON.parse(r[21]); } catch(e) {}
  return {
    ticker: r[1], name: r[2], provider: r[3], category: r[4], baseIndex: r[5] || '',
    divRate: num(r[6]), divPay: num(r[7]), divPayDt: (r[8] || '').toString(),
    price: parseFloat(r[9]) || 0, change: num(r[10]),
    wk: num(r[11]), mo: num(r[12]), yld1y: num(r[13]),
    expense: num(r[14]), aum: parseFloat(r[15]) || 0, deviation: num(r[16]),
    buyInd: num(r[17]), buyFor: num(r[18]), buyOrg: num(r[19]),
    listedDate: r[20] || '', top5: top5
  };
}
function etfCategory(n) {
  if (/레버리지|선물단일종목|2X/.test(n)) return '레버리지/단일';
  if (/CD금리|KOFR|SOFR|머니마켓|CD1년|단기채|단기변동금리|초단기|MMF/.test(n)) return '금리/현금';
  if (/혼합|밸런스|TRF|멀티에셋|목표헤지/.test(n)) return '혼합/자산배분';
  if (/국채|국고채/.test(n)) return '채권-국채';
  if (/회사채|크레딧|투자등급|하이일드|금융채/.test(n)) return '채권-회사채';
  if (/리츠|부동산|오피스|인프라/.test(n)) return '리츠/부동산';
  if (/국제금|금커버드콜|골드|천연가스/.test(n)) return '원자재';
  if (/차이나|중국|항셍/.test(n)) return '중국';
  if (/미국배당|배당퀄리티|배당귀족|배당킹|캐시카우|미국고배당|배당100|배당증가/.test(n)) return '미국배당';
  if (/나스닥|테크100|미국테크|빅테크|AI테크|AI빅테크/.test(n)) return '나스닥/테크';
  if (/S&P500|미국500|미국S&P/.test(n)) return 'S&P500';
  if (/밸류업/.test(n)) return '코리아밸류업';
  if (/고배당|배당성장|주주환원|배당주|은행|금융지주|K고배당|코리아고배당/.test(n)) return '한국고배당';
  if (/200|코스피/.test(n)) return '코스피200';
  if (/반도체|AI|엔비디아|팔란티어|테슬라/.test(n)) return '테마';
  return '기타';
}

function testDistribution() {
  ['kodex','ace','rise','sol','tiger','plus','hanaro','kiwoom'].forEach(s => {
    const r = getDistribution(s, true);
    console.log('[' + s + '] items:' + (r.items?r.items.length:0) + ' err:' + (r.error||''));
    if (r.items && r.items[0]) console.log('  샘플:', JSON.stringify(r.items[0]));
    if (r.schedule) console.log('  일정:', JSON.stringify(r.schedule));
  });
}

// ── 보유변동 ──────────────────────
// 계좌 성적표를 스스로 굴러가게 하려고 남기는 기록. 앱은 '지금 보유'만 아는데,
// 어제와 비교할 수 없으면 매수·매도가 있었는지조차 모른다. 그래서 수량·평단이 바뀐 종목만 한 줄씩 남긴다.
//   매수금액 = 보유원금 증가분(이동평균법이라 정확) / 매도대금 = 그날 종가 × 줄어든 수량(추정)
// 시트 [date, holding_id, account_id, ticker, name, quantity, avg_price, currency, kind].
// 각 행은 '변동 후' 상태다 — 같은 holding_id의 직전 행과 비교하면 그날의 매매가 나온다.
// kind: base(첫 실행 기준선) / new(새 종목) / buy / sell / edit(수량 같은데 평단만 바뀜) / gone(앱에서 삭제)
// 하루 3번 불려도 변동이 없으면 아무것도 안 쓴다.
function snapshotHoldingChanges() {
  const ss = SpreadsheetApp.openById(SHEET_ID);
  let log = ss.getSheetByName('보유변동');
  if (!log) {
    log = ss.insertSheet('보유변동');
    log.appendRow(['date','holding_id','account_id','ticker','name','quantity','avg_price','currency','kind']);
  }
  const today = Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd');
  const rows = log.getDataRange().getValues();
  const last = {};                                  // holding_id → 마지막으로 기록한 상태
  for (let i = 1; i < rows.length; i++) {
    if (!rows[i][1]) continue;
    last[rows[i][1].toString()] = {
      qty: parseFloat(rows[i][5]) || 0, avg: parseFloat(rows[i][6]) || 0,
      acc: rows[i][2], ticker: rows[i][3], name: rows[i][4], cur: rows[i][7]
    };
  }
  const seeding = rows.length <= 1;                 // 첫 실행이면 전 종목을 기준선으로 깔아둔다
  const out = [], seen = {};
  getHoldings().forEach(h => {
    const id = h.id.toString();
    seen[id] = true;
    const qty = parseFloat(h.quantity) || 0, avg = parseFloat(h.avg_price) || 0;
    const p = last[id];
    if (p && p.qty === qty && p.avg === avg) return;
    const kind = !p ? (seeding ? 'base' : 'new') : qty > p.qty ? 'buy' : qty < p.qty ? 'sell' : 'edit';
    out.push([today, id, h.account_id, h.ticker, h.name, qty, avg, h.currency, kind]);
  });
  // 앱에서 지운 종목은 getHoldings에 안 나온다. 전량매도로 보고 수량 0을 남긴다.
  Object.keys(last).forEach(id => {
    const p = last[id];
    if (seen[id] || !p.qty) return;
    out.push([today, id, p.acc, p.ticker, p.name, 0, p.avg, p.cur, 'gone']);
  });
  if (out.length) log.getRange(log.getLastRow() + 1, 1, out.length, 9).setValues(out);
}

function getHoldingLog() {
  const ss = SpreadsheetApp.openById(SHEET_ID);
  const log = ss.getSheetByName('보유변동');
  if (!log) return { success: true, items: [] };
  const rows = log.getDataRange().getValues();
  if (rows.length <= 1) return { success: true, items: [] };
  return { success: true, items: rows.slice(1).filter(r => r[0] && r[1]).map(r => ({
    // 날짜 칸이 Date 로 읽히면 toString() 이 'Sun Sep 27 …' 이 되어 화면의 날짜 비교('<= 2026-09-28')가 전부 틀렸다(2026-10-02 계좌성적표)
    date: r[0] instanceof Date ? Utilities.formatDate(r[0], 'Asia/Seoul', 'yyyy-MM-dd HH:mm:ss') : r[0].toString(),
    holding_id: r[1].toString(), account_id: r[2].toString(),
    ticker: _padTicker(r[3]), name: r[4], quantity: parseFloat(r[5]) || 0,
    avg_price: parseFloat(r[6]) || 0, currency: r[7], kind: r[8]
  })) };
}

// ── 수익로그 ──────────────────────────────
// [시, 분] — 10·12·14시와 종가. 종가는 15:50 ±15분(트리거 오차)이라 빨라도 15:35, 장 마감(15:30) 뒤다.
const SNAPSHOT_TIMES = [[10, 5], [12, 5], [14, 5], [15, 50]];
function snapshotPortfolio() {
  // 보유변동은 주말에도 남긴다(앱에서 수량을 고칠 수 있다). 실패해도 수익로그는 계속 찍혀야 한다.
  try { snapshotHoldingChanges(); } catch (e) { console.log('보유변동 기록 실패: ' + e); }
  const day = new Date().getDay();
  if (day === 0 || day === 6) return;
  const ss = SpreadsheetApp.openById(SHEET_ID);
  let log = ss.getSheetByName('수익로그');
  if (!log) { log = ss.insertSheet('수익로그'); log.appendRow(['date','account_name','value','slot']); }
  // 하루 4회(10·12·14시 + 장 마감 15:30 뒤) 스냅샷(2026-10-02 요청). 슬롯은 실제 실행 시각(KST)으로 판정하며 16(종가)이 그날 확정값.
  // 트리거는 지정 분 ±15분에 돈다 — 14:05 트리거가 13:50 에 돌아도 14 슬롯이 되게 경계를 정시 1시간 앞에 둔다.
  const hm = parseInt(Utilities.formatDate(new Date(), 'Asia/Seoul', 'HHmm'), 10);
  const slot = hm < 1100 ? 10 : hm < 1300 ? 12 : hm < 1500 ? 14 : 16;
  const today = Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd');
  if (log.getRange(1, 4).getValue() !== 'slot') log.getRange(1, 4).setValue('slot');
  const existing = log.getDataRange().getValues();
  // 같은 날짜의 '같은 슬롯'만 교체 → 다른 슬롯 값은 보존.
  // slot이 빈 과거 행(구 1회/일 트리거)은 확정값으로 보고 16으로 간주한다.
  for (let i = existing.length - 1; i >= 1; i--) {
    // 날짜 칸은 Date 로 읽힌다 — toString() 비교는 늘 달라 같은 슬롯이 교체되지 않고 쌓였다
    const d0 = existing[i][0] instanceof Date ? Utilities.formatDate(existing[i][0], 'Asia/Seoul', 'yyyy-MM-dd') : String(existing[i][0] || '');
    if (d0 !== today) continue;
    const rowSlot = (existing[i][3] === '' || existing[i][3] == null) ? 16 : Number(existing[i][3]);
    if (rowSlot === slot) log.deleteRow(i + 1);
  }
  const src = SpreadsheetApp.openById('19UsD0Tz6YL2eDoLdocL0ify8NLbUYSHaOOV-jtDqNLU').getSheetByName('주식상황');
  const srcRows = src.getDataRange().getValues();
  // ⛔ **해외 현재가는 이 시트에서 읽지 않는다.** 주식상황 H열은
  // `IFERROR(GOOGLEFINANCE(B,"price"), VLOOKUP(B,'추세데이터'!A:AG,33,FALSE))` 인데,
  // 구글 금융이 'SPYI' 를 **엉뚱한 종목으로 붙잡아** $53 대신 **$3,838.5** 를 내놓는다.
  // 오류가 아니라 '성공'이라 IFERROR 의 첫 가지가 이겨 **옆에 있던 올바른 야후 예비시세(53.65)가
  // 아예 안 쓰였다**(2026-09-26 확인). 그 값이 9/24·9/25 수익로그에 박혀 은경 키움 일반계좌를
  // 크게 부풀렸다(WORKLOG 178). 앱이 이미 쓰는 야후 시세를 그대로 쓴다 — 한 번에 받아 온다.
  // 국내는 '시세' 탭(네이버)을 바깥에서 채우므로 시트 값을 그대로 믿어도 된다.
  const live = (getLivePrices() || {}).prices || {};
  // ⛔ 수익로그는 **한 번 쓰면 영구히 남는다.** 시세로그에 넣은 것과 같은 이상치 교정을 여기도 건다
  //    — 틀린 값 하나가 계좌 평가액을 억 단위로 부풀린 게 2026-09-24 SPYI 사건이다.
  const logSh = ss.getSheetByName('시세로그');
  const prevP = logSh ? _lastLoggedPrices(logSh.getDataRange().getValues()) : {};
  const notes = [];
  const priceMap = {};
  for (let i = 2; i < srcRows.length; i++) {
    const t = (srcRows[i][1] || '').toString().trim().toUpperCase();
    if (!t) continue;
    let price;
    if (/^[A-Z]/.test(t)) {
      price = (live[t] && parseFloat(live[t].current)) || 0;   // 못 받으면 0 → 아래 missing 로 잡혀 그 계좌는 건너뛴다
    } else {
      price = parseFloat(srcRows[i][6]) || parseFloat(srcRows[i][7]) || 0;
    }
    if (price) price = _verifyPrice(t, price, prevP[t], notes);
    if (price) priceMap[t] = price;
  }
  _notifyPriceOdd(notes);
  const er = fetchExchangeRate() || 1450;
  const accounts = getAccounts();
  const allHoldings = getHoldings();
  const out = [];
  accounts.forEach(acc => {
    const h = allHoldings.filter(x => x.account_id === acc.id);
    if (!h.length) return;
    // ⚠️ 예전엔 시세를 못 구하면 **평단가로 대체**했다(`priceMap[...] || avg`). 그러면 그 회차 스냅샷이
    // '평가이익 0'인 원금으로 기록되고, 나중에 시세가 돌아오면 차트가 **하루 만에 +5~10% 수직 상승**한
    // 것처럼 보인다(2026-09-12 사용자 보고 — '주식상황' 현재가가 네이버 개편으로 #N/A 였던 기간).
    // 게다가 남은 값이 진짜였는지 대체값이었는지 나중에 구분할 방법이 없다.
    // → **시세를 못 구한 종목이 하나라도 있으면 그 계좌는 이번 회차를 통째로 건너뛴다.**
    // 차트가 잠깐 끊기는 편이 거짓 값이 영구히 남는 것보다 낫다.
    // ⚠️ **수량 0 은 시세를 따지지 않는다.** 이미 판 잔여 행(티커가 비어 있기도 하다)까지
    // missing 으로 세는 바람에, 그런 행이 있는 계좌 3개가 매 회차 통째로 건너뛰어졌다
    // (2026-09-12 runMaint 로 종목명을 찍어 보고 발견). 평가액에 1원도 기여하지 않는 행이다.
    let value = 0, missing = 0;
    h.forEach(x => {
      const qty = parseFloat(x.quantity) || 0;
      if (!qty) return;
      const cur = priceMap[(x.ticker||'').toString().trim().toUpperCase()] || 0;
      if (!cur) { missing++; return; }
      value += x.currency === 'USD' ? cur * qty * er : cur * qty;
    });
    if (missing) {
      console.log('수익로그 건너뜀: ' + acc.name + ' — 시세 없는 종목 ' + missing + '개');
      return;
    }
    if (value > 0) out.push([today, acc.name, Math.round(value), slot]);
  });
  if (out.length) log.getRange(log.getLastRow() + 1, 1, out.length, 4).setValues(out);
}

// 수익로그 스냅샷 트리거를 10·12·14시·종가 4개로 재설정. 스크립트 편집기에서 1회만 실행하면 된다.
// setupPortfolioTriggers()는 파일 맨 아래 '수동 실행' 섹션으로 옮김.

function getPortfolioLog() {
  const ss = SpreadsheetApp.openById(SHEET_ID);
  const log = ss.getSheetByName('수익로그');
  if (!log) return { success: true, items: [] };
  const rows = log.getDataRange().getValues();
  if (rows.length <= 1) return { success: true, items: [] };
  const items = rows.slice(1).filter(r => r[0] && r[1]).map(r => ({
    date:         r[0].toString(),
    account_name: r[1].toString(),
    value:        parseFloat(r[2]) || 0,
    // slot 없는 과거 행은 확정값(16)으로 간주
    slot:         (r[3] === '' || r[3] == null) ? 16 : (parseInt(r[3]) || 16)
  }));
  return { success: true, items };
}

function testScreener() {
  const r = getEtfScreener();
  console.log('success:', r.success);
  console.log('items:', (r.items||[]).length);
  console.log('error:', r.error||'없음');
  if (r.items && r.items[0]) console.log('샘플:', JSON.stringify(r.items[0]));
}
// ── 아파트 실거래 (2026-10-26) ─────────────────────────────────────
// 원본: 국토부 '아파트 매매 실거래가 상세 자료' API(공공데이터포털). 실거래공개시스템(rt.molit)은
// 자동 수집을 금지하고 이 API를 쓰라고 안내한다. 열쇠는 사용자가 DB 시트 config 탭에
// 'molit_key | <Decoding 키>' 로 넣고, _molitKeyOnce 가 속성 MOLIT_KEY 로 옮긴 뒤 그 줄을 지운다.
// 화면: apt.html(의정부 동별 주간 시세·대장 단지). 새 신고 중 알림 단지(비공개 시트)·평형이면 텔레그램.
// ⚠ 공개 저장소다 — 누가 어느 집을 가졌는지·층·동호는 여기 적지 않는다.
const APT_SHEET = '아파트실거래';
const APT_PAGE_URL = 'https://jaenamking1-collab.github.io/jjk/portfolio.html#apt';   // 앱 '아파트 시세' 탭(비밀번호 뒤, 2026-12-12)
const APT_REGIONS = [['41150', null], ['11650', 'watch']];   // [시군구코드, 남길 단지(null=전부, 'watch'=알림 단지만)]
// 알림 단지는 공개 코드에 두지 않고 비공개 시트(소유자 드라이브 '아파트 알림 기준층': 단지 | 기준층 | 전용㎡ 하한 | 상한)에서 읽는다(2026-12-12).
// 화면은 앱(포트폴리오) 안 '아파트 시세' 탭뿐이고 getApt 는 비밀번호(APP_TOKEN)가 있어야 열린다(2026-12-12 사용자: 나만 보는 화면).
const APT_FLOOR_SHEET_ID = '1-IZF8Yzl_VSSwQZmTmKrkO2_h_fQ4QI8e-3044z6Fys';
function _aptWatch() {
  return SpreadsheetApp.openById(APT_FLOOR_SHEET_ID).getSheets()[0].getDataRange().getValues().slice(1)
    .filter(r => String(r[0]).trim() && r[2] !== '' && r[3] !== '')
    .map(r => ({ apt: String(r[0]).trim(), floor: +r[1], lo: +r[2], hi: +r[3] }));
}
const APT_COLS = ['key', 'sgg', 'umd', 'apt', 'dong', 'area', 'floor', 'ymd', 'price', 'build', 'cancel', 'rgst', 'seen'];

function _molitKeyOnce() {
  const cfg = getSheet('config'), rows = cfg.getDataRange().getValues();
  for (let i = rows.length - 1; i >= 1; i--) {
    if (String(rows[i][0]).trim().toLowerCase() !== 'molit_key') continue;
    const k = String(rows[i][1]).trim();
    cfg.deleteRow(i + 1);
    if (k) { PropertiesService.getScriptProperties().setProperty('MOLIT_KEY', k); _fixLog('실거래 API 열쇠를 시트에서 받아 저장하고 시트 줄은 지움(' + k.length + '자)'); }
  }
}

// LG 엑사원(K-EXAONE) 무료 API 시험(2026-11-09). 열쇠는 config 탭 'exaone_key | 열쇠' 줄 → 속성 EXAONE_KEY 로 옮기고 줄은 지운다.
// 열쇠는 발급 30일 뒤 만료된다(첫 열쇠 2026-12-09) → 만료 3일 전에 한 번 알린다.
function _exaoneKeyOnce() {
  const cfg = getSheet('config'), rows = cfg.getDataRange().getValues(), pr = PropertiesService.getScriptProperties();
  for (let i = rows.length - 1; i >= 1; i--) {
    if (String(rows[i][0]).trim().toLowerCase() !== 'exaone_key') continue;
    const k = String(rows[i][1]).trim();
    cfg.deleteRow(i + 1);
    if (k) {
      pr.setProperties({ EXAONE_KEY: k, EXAONE_KEY_EXP: Utilities.formatDate(new Date(Date.now() + 30 * 86400000), 'Asia/Seoul', 'yyyy-MM-dd') });
      _fixLog('엑사원 API 열쇠를 시트에서 받아 저장하고 시트 줄은 지움(' + k.length + '자)');
    }
  }
  const exp = pr.getProperty('EXAONE_KEY_EXP') || '2026-12-09';
  const left = (new Date(exp + 'T00:00:00+09:00') - Date.now()) / 86400000;
  if (pr.getProperty('EXAONE_KEY') && left <= 3 && pr.getProperty('EXAONE_KEY_WARNED') !== exp) {
    pr.setProperty('EXAONE_KEY_WARNED', exp);
    sendKakaoMemo('⏰ 엑사원 API 키가 ' + exp.slice(5).replace('-', '/') + '에 만료돼요. 새로 발급받아 DB 시트 config 탭에 exaone_key 줄로 넣어 주세요(분배 공지 대체 읽기용).');
  }
}
// 만료되는 토큰 알림(2026-12-27): 깃허브 만료 메일은 '[jjk 알림]' 제목이 아니라 텔레그램·듀엣에 안 떠서
// video-merge-release 가 끊긴 뒤에야 알았다. 만료일을 속성 TOKEN_EXP 에 두고 7·3·1일 전과 만료 때 한 번씩 알린다.
// 토큰을 새로 만들면: maint _tokenExpSet (arg = 이름|yyyy-MM-dd|끊기면 안 되는 일). 날짜를 비우면 목록에서 뺀다. 값(토큰)은 넣지 않는다.
function _tokenExpSet(arg) {
  const a = String(arg || '').split('|').map(x => x.trim()), pr = PropertiesService.getScriptProperties();
  if (!a[0] || (a[1] && !/^\d{4}-\d{2}-\d{2}$/.test(a[1]))) { console.log('형식: 이름|yyyy-MM-dd|설명'); return; }
  const all = JSON.parse(pr.getProperty('TOKEN_EXP') || '{}');
  if (a[1]) all[a[0]] = { exp: a[1], note: a[2] || '' }; else delete all[a[0]];
  pr.setProperty('TOKEN_EXP', JSON.stringify(all));
  console.log('만료 알림 목록: ' + (Object.keys(all).map(k => k + ' ' + all[k].exp).join(' · ') || '없음'));
}
function _tokenExpStage(exp, today) {   // 남은 날 → 알릴 단계(7·3·1, 0 = 만료일부터). 아직이면 null
  const left = Math.round((new Date(exp + 'T00:00:00Z') - new Date(today + 'T00:00:00Z')) / 86400000);
  return { left: left, stage: left <= 0 ? 0 : left <= 1 ? 1 : left <= 3 ? 3 : left <= 7 ? 7 : null };
}
function _tokenExpCheck() {
  const pr = PropertiesService.getScriptProperties(), all = JSON.parse(pr.getProperty('TOKEN_EXP') || '{}'), now = new Date();
  const h = +Utilities.formatDate(now, 'Asia/Seoul', 'H'), today = Utilities.formatDate(now, 'Asia/Seoul', 'yyyy-MM-dd');
  if (h < 8 || h > 22) return;
  Object.keys(all).forEach(k => {
    const t = all[k], r = _tokenExpStage(t.exp, today), mark = t.exp + ':' + r.stage;
    if (r.stage === null || t.warned === mark) return;
    t.warned = mark;
    pr.setProperty('TOKEN_EXP', JSON.stringify(all));   // 먼저 적는다 — 5분마다 도는 함수라 겹쳐 보내지 않게
    const d = t.exp.slice(5).replace('-', '/');
    sendKakaoMemo('🔑 토큰 ' + (r.left < 0 ? '만료됨(' + d + ')' : r.left === 0 ? '오늘 만료(' + d + ')' : r.left + '일 뒤 만료(' + d + ')') + ': ' + k
      + (t.note ? '\n끊기면: ' + t.note : '') + '\n다시 발급: https://github.com/settings/personal-access-tokens');
    console.log('토큰 만료 알림 보냄: ' + k + ' ' + mark);
  });
}
// 2026-12-10 사용자 결정: 엑사원 그만 씀(30일마다 키 재발급이 사람 몫인데 실제로 대신 읽은 적 없음). 키를 지우면
// 만료 알림도 안 오고 _exaoneDistCached 는 'EXAONE_KEY 없음' 으로 조용히 건너뛴다. 다시 쓰려면 config 탭에 exaone_key 줄.
function _exaoneKeyDrop() {
  const pr = PropertiesService.getScriptProperties(), had = !!pr.getProperty('EXAONE_KEY');
  ['EXAONE_KEY', 'EXAONE_KEY_EXP', 'EXAONE_KEY_WARNED'].forEach(k => pr.deleteProperty(k));
  console.log(' | 엑사원 키 ' + (had ? '지움' : '원래 없음') + ' · 남은 키: ' + (pr.getProperty('EXAONE_KEY') ? '있음' : '없음'));
  return { removed: had };
}
// docs.exaone.ai(2026-11-09): POST /v1/chat/completions, 모델 k-exaone_v2.5, 늘 추론을 거쳐 max_tokens 에 추론 몫도 든다.
function _exaoneCall(prompt, maxTokens) {
  _exaoneKeyOnce();
  const key = PropertiesService.getScriptProperties().getProperty('EXAONE_KEY');
  if (!key) throw new Error('EXAONE_KEY 없음 — config 탭에 exaone_key 줄을 넣어야 함');
  const t0 = Date.now();
  const res = UrlFetchApp.fetch('https://api.exaone.ai/v1/chat/completions', {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    headers: { Authorization: 'Bearer ' + key },
    payload: JSON.stringify({ model: 'k-exaone_v2.5', max_tokens: maxTokens || 4000, reasoning_effort: 'low', stream: false,
      messages: [{ role: 'user', content: prompt }] })
  });
  let d = null; try { d = JSON.parse(res.getContentText()); } catch (e) {}
  const ans = d && d.choices && d.choices[0] && d.choices[0].message ? String(d.choices[0].message.content || '').trim() : '';
  console.log('엑사원 응답 ' + res.getResponseCode() + ' · ' + (Date.now() - t0) + 'ms · 추론 토큰 ' + ((d && d.usage && d.usage.reasoning_tokens) || '?')
    + ' · 남은 하루 한도 ' + (res.getHeaders()['x-day-rate-limit-remaining'] || '?'));
  if (!ans) console.log(res.getContentText().slice(0, 1500));
  return ans;
}
function _exaoneTest(prompt) {
  console.log(_exaoneCall(prompt || '한국 월배당 ETF의 분배금이 무엇인지 두 문장으로 설명해 줘.'));
}
// 공지 본문(글자) → {schedule:{공시일,분배락일,기준일,지급일 — 본문 표기 그대로}, items:[{ticker,name,amount,rate}]}. 못 읽으면 null.
// 파서가 0건일 때 대신 읽는 데 쓴다(2026-11-09, HANARO 16/16·TIGER 대조로 확인).
function _exaoneExtractDist(text) {
  const ans = _exaoneCall('아래는 한국 ETF 운용사의 분배금 공지 본문이다. 표에 있는 모든 종목을 빠짐없이 뽑아 JSON 하나로만 답하라(설명·코드블록 없이).\n'
    + '형식: {"schedule":{"공시일":"","분배락일":"","기준일":"","지급일":""},"items":[{"ticker":"6자리 종목코드","name":"종목명","amount":1주당 분배금 원(숫자),"rate":분배율 %(숫자, 없으면 null)}]}\n'
    + '날짜는 본문 표기 그대로 적어라. 분배금이 0원이거나 없는 종목은 빼라.\n\n' + String(text).slice(0, 30000), 16000);
  let got = null;
  try { got = JSON.parse(ans.slice(ans.indexOf('{'), ans.lastIndexOf('}') + 1)); } catch (e) { console.log('엑사원 답이 JSON 이 아님: ' + ans.slice(0, 500)); return null; }
  got.items = (got.items || []).map(it => ({ ticker: String(it.ticker || '').trim().toUpperCase(), name: String(it.name || '').trim(),
    amount: Number(String(it.amount).replace(/[^\d.]/g, '')), rate: it.rate == null || it.rate === '' ? null : Number(it.rate) }))
    .filter(it => /^[0-9A-Z]{6}$/.test(it.ticker) && it.amount > 0);
  got.schedule = got.schedule || {};
  return got;
}
// 파서가 0건일 때 쓰는 대체 읽기. key 별로 결과를 캐시(성공 6시간·실패 1시간)해 하루 한도(100번)를 아낀다.
// fmt '월 ' → 일정을 '10월 28일', '/' → '10/28'. 성공하면 복구로그에 남긴다(사람이 모르게 대체되지 않게).
function _exaoneDistCached(key, textFn, fmt) {
  const cache = CacheService.getScriptCache(), ck = 'exa_' + key, hit = cache.get(ck);
  if (hit) { try { const v = JSON.parse(hit); return v.items && v.items.length ? v : null; } catch (e) {} }
  let got = null;
  try { got = _exaoneExtractDist(textFn()); } catch (e) { console.log('엑사원 대체 읽기 실패(' + key + ') — ' + e); }
  // '2026.10.28'·'10/29 (목)'·'10월 30일' → 월·일 (연도는 먼저 떼어 낸다)
  const md = s => { const x = String(s || '').replace(/\d{4}\s*[.\-\/년]\s*/, '').match(/(\d{1,2})\s*(?:월|\/|\.)\s*(\d{1,2})/);
    return x ? (fmt === '/' ? Number(x[1]) + '/' + Number(x[2]) : Number(x[1]) + '월 ' + Number(x[2]) + '일') : ''; };
  if (got && got.items.length) {
    const s = {}; ['공시일', '분배락일', '기준일', '지급일'].forEach(k => { const v = md(got.schedule[k]); if (v) s[k] = v; });
    got.schedule = s;
    got.items.forEach(it => { it._ai = true; });
    if (!/^test_/.test(key)) _fixLog('파서 0건 → 엑사원이 공지를 대신 읽음: ' + key + ' ' + got.items.length + '종목, 기준일 ' + (s['기준일'] || '?'));
  }
  try { cache.put(ck, JSON.stringify(got || { items: [] }), got && got.items.length ? 21600 : 3600); } catch (e) {}
  return got && got.items.length ? got : null;
}
// 지금 파서 값(ref) ↔ 엑사원 값(got) 대조를 로그로.
function _exaoneCompare(refItems, refSched, got) {
  const mine = {}; got.items.forEach(it => { mine[it.ticker] = it; });
  let same = 0; const diff = [], miss = [];
  (refItems || []).forEach(it => {
    const g = mine[it.ticker];
    if (!g) { miss.push(it.ticker + ' ' + it.name); return; }
    const okA = g.amount === Number(it.amount), okR = it.rate == null || g.rate == null || Math.abs(g.rate - it.rate) < 0.005;
    if (okA && okR) same++; else diff.push(it.ticker + ' ' + it.name + ' 파서 ' + it.amount + '원/' + it.rate + '% ↔ 엑사원 ' + g.amount + '원/' + g.rate + '%');
    delete mine[it.ticker];
  });
  console.log('종목 대조: 일치 ' + same + ' · 다름 ' + diff.length + ' · 엑사원 누락 ' + miss.length + ' · 엑사원만 있음 ' + Object.keys(mine).length);
  diff.concat(miss.map(s => '누락 ' + s), Object.keys(mine).map(k => '엑사원만 ' + k + ' ' + mine[k].name)).slice(0, 15).forEach(s => console.log('  ' + s));
  console.log('일정 파서 ' + JSON.stringify(refSched || {}));
  console.log('일정 엑사원 ' + JSON.stringify(got.schedule));
}
// TIGER: 미래에셋은 구글 서버를 막아 본문을 직접 못 받는다 → PC 가 probe-out 브랜치에 올린 공개 공지 본문으로 시험.
function _exaoneTigerTest(key) {
  key = key || '774';
  // api.github.com 은 구글 서버에서 403(공용 IP 한도) — raw 주소로 받는다.
  const r = UrlFetchApp.fetch('https://raw.githubusercontent.com/jaenamking1-collab/jjk/probe-out/ai/tiger_' + key + '.txt', { muteHttpExceptions: true });
  if (r.getResponseCode() !== 200) { console.log('본문 못 받음 ' + r.getResponseCode()); return; }
  const text = r.getContentText('UTF-8');
  const rl = _tigerRelayPc(), ref = ((rl && rl.dist) || []).find(n => String(n.key) === key);
  console.log('TIGER 공지 ' + key + ' · 본문 ' + text.length + '자 · 중계 파서 ' + (ref ? ref.items.length + '종목' : '없음'));
  const got = _exaoneExtractDist(text);
  if (got) _exaoneCompare(ref && ref.items, ref && ref.sched, got);
}
// 대체 읽기 경로 그대로(캐시·일정 형식 맞춤까지) 시험 — 실제 저장·복구로그는 건드리지 않는다.
function _exaoneFallbackTest() {
  const h = fetchDist_hanaro(), n = _hanaroNotices().filter(x => /분배금/.test(x.title) && /\d{1,2}\s*월/.test(x.title) && !/변경|정정|중단|해지|청산|상장폐지|합병|분할|병합|전환|사전\s*안내/.test(x.title))[0];
  CacheService.getScriptCache().removeAll(['exa_test_hanaro', 'exa_test_tiger']);
  const a = _exaoneDistCached('test_hanaro', () => _hanaroNoticeText(n.id), '월 ');
  console.log('HANARO 파서 일정 ' + JSON.stringify(h.schedule) + ' · ' + h.items.length + '종목');
  console.log('HANARO 대체 일정 ' + JSON.stringify(a && a.schedule) + ' · ' + (a ? a.items.length : 0) + '종목');
  const t = UrlFetchApp.fetch('https://raw.githubusercontent.com/jaenamking1-collab/jjk/probe-out/ai/tiger_774.txt', { muteHttpExceptions: true }).getContentText('UTF-8');
  const ref = ((_tigerRelayPc() || {}).dist || []).find(x => String(x.key) === '774');
  const b = _exaoneDistCached('test_tiger', () => t, '/');
  console.log('TIGER 중계 일정 ' + JSON.stringify(ref && ref.sched) + ' · ' + (ref ? ref.items.length : 0) + '종목');
  console.log('TIGER 대체 일정 ' + JSON.stringify(b && b.schedule) + ' · ' + (b ? b.items.length : 0) + '종목');
}
// 엑사원이 HANARO 최신 분배금 공지 본문에서 뽑은 값 ↔ 지금 파서(fetchDist_hanaro) 값 대조. 공개 공지라 금액을 로그에 남겨도 된다.
function _exaoneNoticeTest() {
  const ref = fetchDist_hanaro();
  const n = _hanaroNotices().filter(x => /분배금/.test(x.title) && /\d{1,2}\s*월/.test(x.title) && !/변경|정정|중단|해지|청산|상장폐지|합병|분할|병합|전환|사전\s*안내/.test(x.title))[0];
  if (!n) { console.log('HANARO 분배금 공지 없음'); return; }
  const text = _hanaroNoticeText(n.id);
  console.log('공지: ' + n.title + ' (' + n.date + ') · 본문 ' + text.length + '자 · 지금 파서 ' + (ref.items || []).length + '종목');
  const got = _exaoneExtractDist(text);
  if (got) _exaoneCompare(ref.items, ref.schedule, got);
}
function _hanaroNoticeText(id) {
  const html = UrlFetchApp.fetch(HANARO_BASE + '/customer/notice/' + id,
    { headers: { 'User-Agent': 'Mozilla/5.0' }, muteHttpExceptions: true }).getContentText('UTF-8');
  return html.slice(Math.max(0, html.indexOf('fr-view')))
    .replace(/<\/t[dh]>/gi, ' | ').replace(/<\/tr>|<br\s*\/?>|<\/p>/gi, '\n').replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/[ \t]+/g, ' ').replace(/\n\s+/g, '\n').slice(0, 15000);
}

// 한 달·한 시군구 거래를 API에서 받아 배열로. 실패하면 이유를 담아 throw.
function _aptFetch(sgg, ym) {
  const key = PropertiesService.getScriptProperties().getProperty('MOLIT_KEY');
  if (!key) throw new Error('MOLIT_KEY 없음 — config 탭에 molit_key 줄을 넣어야 함');
  const out = [];
  for (let page = 1; page <= 20; page++) {
    const url = 'https://apis.data.go.kr/1613000/RTMSDataSvcAptTradeDev/getRTMSDataSvcAptTradeDev?serviceKey=' + encodeURIComponent(key)
      + '&LAWD_CD=' + sgg + '&DEAL_YMD=' + ym + '&pageNo=' + page + '&numOfRows=1000';
    let res; try { res = UrlFetchApp.fetch(url, { muteHttpExceptions: true }); }
    catch (e) { throw new Error('국토부 연결 실패 ' + String(e).split(key).join('(가림)').split(encodeURIComponent(key)).join('(가림)').slice(0, 200)); } // 오류 문구에 주소(열쇠)가 통째로 섞인다
    const body = res.getContentText('UTF-8');
    if (res.getResponseCode() !== 200 || body.indexOf('<items') < 0) throw new Error('API ' + res.getResponseCode() + ' ' + body.replace(/\s+/g, ' ').slice(0, 200));
    const root = XmlService.parse(body).getRootElement();
    const bodyEl = root.getChild('body');
    const items = bodyEl.getChild('items') ? bodyEl.getChild('items').getChildren('item') : [];
    const v = (it, n) => { const c = it.getChild(n); return c ? c.getText().trim() : ''; };
    items.forEach(it => out.push({
      umd: v(it, 'umdNm'), apt: v(it, 'aptNm'), dong: v(it, 'aptDong'),
      area: parseFloat(v(it, 'excluUseAr')) || 0, floor: parseInt(v(it, 'floor'), 10) || 0,
      ymd: v(it, 'dealYear') + '-' + ('0' + v(it, 'dealMonth')).slice(-2) + '-' + ('0' + v(it, 'dealDay')).slice(-2),
      price: parseInt(v(it, 'dealAmount').replace(/,/g, ''), 10) || 0, build: v(it, 'buildYear'),
      cancel: v(it, 'cdealDay'), rgst: v(it, 'rgstDate'), jibun: v(it, 'jibun')
    }));
    const total = parseInt((bodyEl.getChildText('totalCount') || '0'), 10);
    if (page * 1000 >= total) break;
  }
  return out;
}

// 최근 months 개월(기본 3 — 신고가 30일까지 늦다)을 다시 받아 시트에 더한다. 새 거래 중 감시 단지는 텔레그램.
// arg 'backfill:24' 면 24개월을 조용히(알림 없이) 채운다.
function aptRefresh(arg) {
  const pr = PropertiesService.getScriptProperties();
  const silent = String(arg || '').indexOf('backfill') === 0;
  const months = silent ? (parseInt(String(arg).split(':')[1], 10) || 24) : (parseInt(arg, 10) || 3);
  try {
    let sh = getSheet(APT_SHEET);
    if (!sh) { sh = SpreadsheetApp.openById(SHEET_ID).insertSheet(APT_SHEET); sh.appendRow(APT_COLS); }
    const data = sh.getDataRange().getValues();
    // 같은 거래 판정 = 시군구·단지·면적·층·계약일·가격(+같은 게 여럿이면 순번). 동은 빼다 —
    // 국토부가 신고 뒤에 동을 채우는 경우가 있어, 동을 넣으면 같은 거래가 두 줄이 된다(2026-10-26).
    const k0 = (sgg, apt, area, floor, ymd, price) => [sgg, apt, area, floor, ymd, price].join('|');
    const idx = {};   // k0 → 시트 행 번호 목록(순서대로)
    for (let i = 1; i < data.length; i++) {
      const k = k0(String(data[i][1]), String(data[i][3]), String(data[i][5]), String(data[i][6]), String(data[i][7]), String(data[i][8]));
      (idx[k] = idx[k] || []).push(i);
    }
    const now = new Date(), seen = Utilities.formatDate(now, 'Asia/Seoul', 'yyyy-MM-dd');
    const add = [], fresh = [], counts = {};
    let cancelFix = 0;
    const watch = _aptWatch(), names = watch.map(w => w.apt);
    APT_REGIONS.forEach(([sgg, keep0]) => {
      const keep = keep0 === 'watch' ? names : keep0;
      for (let m = 0; m < months; m++) {
        const d = new Date(now.getFullYear(), now.getMonth() - m, 1);
        const ym = Utilities.formatDate(d, 'Asia/Seoul', 'yyyyMM');
        const list = _aptFetch(sgg, ym).filter(t => !keep || keep.indexOf(t.apt) >= 0);
        counts[sgg + ':' + ym] = list.length;
        try { _aptGeoFill(sgg, list); } catch (e) { console.log('단지 좌표 못 찾음 — ' + e); }   // 지도용, 실패해도 갱신은 계속
        const dup = {};   // 같은 날·층·값 거래가 둘이면(드묾) n번째끼리 짝짓는다
        list.forEach(t => {
          const k = k0(sgg, t.apt, t.area, t.floor, t.ymd, t.price);
          const n = dup[k] = (dup[k] || 0) + 1;
          const rowsK = idx[k] || [];
          if (n <= rowsK.length) {
            const i = rowsK[n - 1];
            if (i < 0) return;
            const r = data[i];
            if (t.cancel && !r[10]) { sh.getRange(i + 1, 11).setValue(t.cancel); cancelFix++; }
            if (t.rgst && !r[11]) sh.getRange(i + 1, 12).setValue(t.rgst);
            if (t.dong && !r[4]) sh.getRange(i + 1, 5).setValue(t.dong);   // 나중에 채워진 동
            return;
          }
          (idx[k] = rowsK).push(-1);
          const key = k + (n > 1 ? '#' + n : '');
          add.push([key, sgg, t.umd, t.apt, t.dong, t.area, t.floor, t.ymd, t.price, t.build, t.cancel, t.rgst, seen]);
          if (!t.cancel && watch.some(w => w.apt === t.apt && t.area >= w.lo && t.area <= w.hi)) fresh.push(t);
        });
      }
    });
    if (add.length) {
      sh.getRange(sh.getLastRow() + 1, 1, add.length, APT_COLS.length).setNumberFormat('@').setValues(add.map(r => r.map(String)));
    }
    if (!silent && fresh.length) {
      const won = p => (p >= 10000 ? Math.floor(p / 10000) + '억' + (p % 10000 ? ' ' + (p % 10000).toLocaleString() + '만' : '') : p.toLocaleString() + '만');
      const base = {};
      watch.forEach(w => { base[w.apt] = w.floor; });
      _sendTelegram('🏠 새 실거래 신고\n' + fresh.map(t => '· ' + t.apt + (t.dong ? ' ' + t.dong + '동' : '') + ' 전용 ' + t.area + '㎡(' + (t.area / 3.3058).toFixed(1) + '평) ' + t.floor + '층 ' + won(t.price) + ' (' + t.ymd + ' 계약)'
        + (base[t.apt] && Math.abs(t.floor - base[t.apt]) <= 3 ? ' ⭐비슷한 층' : '')).join('\n'), APT_PAGE_URL);
    }
    pr.setProperty('APT_AT', now.toISOString()); pr.deleteProperty('APT_ERR');
    const msg = '실거래 갱신: 새 ' + add.length + '건, 해제 반영 ' + cancelFix + '건, 알림 ' + (silent ? '생략' : fresh.length + '건');
    console.log(msg + ' ' + JSON.stringify(counts));
    return { added: add.length, cancelFix: cancelFix, alerted: silent ? 0 : fresh.length, counts: counts };
  } catch (e) {
    const why = String(e).slice(0, 300);
    if (pr.getProperty('APT_ERR') !== why) {   // 같은 실패는 한 번만 알린다
      pr.setProperty('APT_ERR', why);
      try { _sendTelegram('⚠ 아파트 실거래 갱신 실패 — ' + why, APT_PAGE_URL); } catch (_) {}
      _fixLog('아파트 실거래 갱신 실패 — ' + why);
    }
    throw e;
  }
}

// 트리거가 조용히 죽으면(이 프로젝트에서 세 번 있었다) 갱신 시각이 멈춘다 → 30시간 넘으면 텔레그램 한 번(keepWarm)
function _aptStaleCheck() {
  const pr = PropertiesService.getScriptProperties(), at = pr.getProperty('APT_AT');
  if (!at || Date.now() - new Date(at) < 26 * 36e5) { pr.deleteProperty('APT_STALE_SENT'); return; }
  // 스스로 고친다(2026-10-28 07:40 갱신이 안 돌았다): 트리거가 없으면 다시 깔고, 여기서 직접 갱신해 본다
  const trig = ScriptApp.getProjectTriggers().some(t => t.getHandlerFunction() === 'aptRefresh');
  if (!trig) ScriptApp.newTrigger('aptRefresh').timeBased().atHour(7).nearMinute(40).everyDays(1).create();
  try { const r = aptRefresh(); _fixLog('아파트 실거래 멈춤 → keepWarm 이 직접 갱신(새 ' + r.added + '건)' + (trig ? '' : ', 트리거 없어서 다시 깔음')); return; }
  catch (e) { _fixLog('아파트 실거래 멈춤 → 직접 갱신도 실패 — ' + String(e).slice(0, 200)); }
  if (Date.now() - new Date(at) < 30 * 36e5) return;
  if (pr.getProperty('APT_STALE_SENT') === at) return;
  pr.setProperty('APT_STALE_SENT', at);
  _sendTelegram('⚠ 아파트 실거래 갱신이 30시간 넘게 멈췄습니다(마지막 ' + Utilities.formatDate(new Date(at), 'Asia/Seoul', 'MM-dd HH:mm') + '). 트리거 확인 필요', APT_PAGE_URL);
  _fixLog('아파트 실거래 갱신 멈춤 알림 보냄');
}

// 한 단지의 옛 거래를 더 받는다(매일 갱신은 최근 3개월, 백필은 24개월뿐). arg '단지명:시작연도[:끝연도]' — 의정부만.
// 거래가 드문 평형(예: 75㎡)은 2년치로는 몇 건 안 돼서 만든 것. 이미 있는 건 건너뛴다.
function _aptHistory(arg) {
  const parts = String(arg || '').split(':'), apt = parts[0], y0 = parseInt(parts[1], 10);
  if (!apt || !y0) throw new Error("arg 는 '단지명:시작연도'");
  const sh = getSheet(APT_SHEET), data = sh.getDataRange().getValues(), have = {};
  const k0 = (apt, area, floor, ymd, price) => ['41150', apt, area, floor, ymd, price].join('|');
  for (let i = 1; i < data.length; i++) { const k = k0(String(data[i][3]), String(data[i][5]), String(data[i][6]), String(data[i][7]), String(data[i][8])); have[k] = (have[k] || 0) + 1; }
  const now = new Date(), seen = Utilities.formatDate(now, 'Asia/Seoul', 'yyyy-MM-dd');
  let stop = new Date(now.getFullYear(), now.getMonth() - 24, 1);
  if (parts[2]) stop = new Date(Math.min(stop, new Date(parseInt(parts[2], 10) + 1, 0, 1)));   // '단지:2006:2015' 처럼 끝 연도(웹앱 6분 제한 때문에 나눠 돌림)
  const add = [];
  for (let d = new Date(y0, 0, 1); d < stop; d = new Date(d.getFullYear(), d.getMonth() + 1, 1)) {
    const ym = Utilities.formatDate(d, 'Asia/Seoul', 'yyyyMM'), dup = {};
    _aptFetch('41150', ym).filter(t => t.apt === apt).forEach(t => {
      const k = k0(t.apt, t.area, t.floor, t.ymd, t.price), n = dup[k] = (dup[k] || 0) + 1;
      if (n <= (have[k] || 0)) return;
      add.push([k + (n > 1 ? '#' + n : ''), '41150', t.umd, t.apt, t.dong, t.area, t.floor, t.ymd, t.price, t.build, t.cancel, t.rgst, seen]);
    });
  }
  if (add.length) sh.getRange(sh.getLastRow() + 1, 1, add.length, APT_COLS.length).setNumberFormat('@').setValues(add.map(r => r.map(String)));
  console.log(apt + ' ' + y0 + '년~ 옛 거래 ' + add.length + '건 추가');
  return { added: add.length };
}

// 지도용 단지 좌표(2026-10-27): 국토부 지번 → Apps Script 지오코더. 단지마다 한 번만 찾아 '아파트좌표' 탭에 둔다.
// 못 찾은 단지도 빈 좌표로 적어 매일 다시 묻지 않는다(다시 찾게 하려면 그 줄을 지운다).
const APT_GEO_SHEET = '아파트좌표';
const APT_SGG_NAME = { '41150': '경기도 의정부시', '11650': '서울특별시 서초구' };
function _aptGeoFill(sgg, list) {
  let sh = getSheet(APT_GEO_SHEET);
  if (!sh) { sh = SpreadsheetApp.openById(SHEET_ID).insertSheet(APT_GEO_SHEET); sh.appendRow(['sgg', 'umd', 'apt', 'jibun', 'lat', 'lng']); }
  const have = {};
  sh.getDataRange().getValues().slice(1).forEach(r => { have[r[0] + '|' + r[1] + '|' + r[2]] = 1; });
  const geo = Maps.newGeocoder().setRegion('kr').setLanguage('ko'), add = [];
  list.forEach(t => {
    const k = sgg + '|' + t.umd + '|' + t.apt;
    if (have[k] || !t.jibun) return;
    have[k] = 1;
    const r = geo.geocode(APT_SGG_NAME[sgg] + ' ' + t.umd + ' ' + t.jibun), loc = r.status === 'OK' ? r.results[0].geometry.location : null;
    add.push([sgg, t.umd, t.apt, t.jibun, loc ? loc.lat : '', loc ? loc.lng : '']);
  });
  if (add.length) sh.getRange(sh.getLastRow() + 1, 1, add.length, 6).setNumberFormat('@').setValues(add.map(r => r.map(String)));
  return add.length;
}
// 처음 한 번: 의정부 최근 months 개월(기본 24) 거래의 단지 좌표를 채운다(매일 갱신은 최근 3개월 단지만 본다).
function _aptGeoBackfill(arg) {
  const months = parseInt(arg, 10) || 24, now = new Date();
  let n = 0;
  for (let m = 0; m < months; m++) n += _aptGeoFill('41150', _aptFetch('41150', Utilities.formatDate(new Date(now.getFullYear(), now.getMonth() - m, 1), 'Asia/Seoul', 'yyyyMM')));
  const rows = getSheet(APT_GEO_SHEET).getDataRange().getValues().slice(1);
  console.log('단지 좌표 새로 ' + n + '곳, 전체 ' + rows.length + '곳 중 못 찾음 ' + rows.filter(r => !r[4]).length + '곳');
  return { added: n, total: rows.length };
}

// maint 통로 없는 PC용: keepWarm 이 5분마다 4개월씩 _aptGeoBackfill 몫을 채운다(24개월 다 하면 멈춤). 진행 = 속성 APT_GEO_M
function _aptGeoOnce() {
  const pr = PropertiesService.getScriptProperties(), m0 = parseInt(pr.getProperty('APT_GEO_M') || '0', 10);
  if (m0 >= 24) return;
  const now = new Date();
  let n = 0;
  for (let m = m0; m < m0 + 4; m++) n += _aptGeoFill('41150', _aptFetch('41150', Utilities.formatDate(new Date(now.getFullYear(), now.getMonth() - m, 1), 'Asia/Seoul', 'yyyyMM')));
  pr.setProperty('APT_GEO_M', String(m0 + 4));
  if (m0 + 4 >= 24) { const rows = getSheet(APT_GEO_SHEET).getDataRange().getValues().slice(1); _fixLog('단지 좌표 채움 끝: ' + rows.length + '곳 중 못 찾음 ' + rows.filter(r => !r[4]).length + '곳'); }
  else _fixLog('단지 좌표 ' + (m0 + 4) + '/24개월, 이번에 ' + n + '곳');
}

// apt.html 용: 해제 안 된 거래만, 필요한 칸만. [sgg, umd, apt, dong, area, floor, ymd, price, build]
// 비밀번호가 맞아야 불린다(PUBLIC_ACTIONS 아님). full=false 는 의정부 거래만(지금은 안 씀).
function getApt(full) {
  const pr = PropertiesService.getScriptProperties();
  const sh = getSheet(APT_SHEET);
  const rows = sh ? sh.getDataRange().getValues().slice(1) : [];
  const t = rows.filter(r => !r[10] && (full || String(r[1]) === '41150')).map(r => [String(r[1]), String(r[2]), String(r[3]), String(r[4]), +r[5], +r[6], String(r[7]), +r[8], String(r[9])]);
  const g = getSheet(APT_GEO_SHEET), xy = {};   // 'sgg|umd|apt' → [lat, lng]
  if (g) g.getDataRange().getValues().slice(1).forEach(r => { if (r[4] !== '' && (full || String(r[0]) === '41150')) xy[r[0] + '|' + r[1] + '|' + r[2]] = [+r[4], +r[5]]; });
  let watch = [];
  if (full) try { watch = _aptWatch().map(w => ({ apt: w.apt, lo: w.lo, hi: w.hi })); } catch (e) { console.log('알림 단지 시트 못 읽음 — ' + e); }
  return { success: true, at: pr.getProperty('APT_AT') || '', err: pr.getProperty('APT_ERR') || '', trades: t, xy: xy, watch: watch };
}

// 확인용: 시트 건수와 단지별 최근 거래 몇 줄
function _diagApt(name) {
  const r = getApt(true);
  console.log('갱신 ' + r.at + (r.err ? ' / 오류 ' + r.err : '') + ' / 거래 ' + r.trades.length + '건');
  const byUmd = {};
  r.trades.forEach(x => { if (x[0] === '41150') byUmd[x[1]] = (byUmd[x[1]] || 0) + 1; });
  console.log('의정부 동별: ' + JSON.stringify(byUmd));
  // 'top:호원동' → 그 동 단지별 최근 1년 거래 수·㎡당 중앙값(만원)·준공연도 (대장 단지 고르기용)
  if (name && name.indexOf('top:') === 0) {
    const umd = name.slice(4), since = Utilities.formatDate(new Date(Date.now() - 365 * 864e5), 'Asia/Seoul', 'yyyy-MM-dd');
    const g = {};
    r.trades.filter(x => x[1] === umd && x[6] >= since).forEach(x => { (g[x[2]] = g[x[2]] || { b: x[8], p: [] }).p.push(x[7] / x[4]); });
    Object.keys(g).map(k => { const p = g[k].p.sort((a, b) => a - b); return [k, p.length, Math.round(p[p.length >> 1]), g[k].b]; })
      .sort((a, b) => b[2] - a[2]).slice(0, 40).forEach(x => console.log(x.join(' / ')));
    return { at: r.at, n: r.trades.length };
  }
  if (name) r.trades.filter(x => x[2].indexOf(name) >= 0).sort((a, b) => a[6] < b[6] ? 1 : -1).slice(0, 30)
    .forEach(x => console.log([x[6], x[2], x[3], x[4], x[5] + '층', x[7]].join(' ')));
  return { at: r.at, err: r.err, n: r.trades.length };
}

// ===================================================================

// 운용사별 '새 분배금 공지'를 처음 잡은 시각(알림로그 신규공지). 실제 공지 날짜와의 차이를 보려고(2026-11-23).
function _diagNoticeLag(arg) {
  const days = Number(arg) || 45, from = new Date(Date.now() - days * 864e5);
  const sh = _getOrCreateSheet('알림로그', ['시각','운용사','종류','메시지','중요도','상태']);
  const n = sh.getLastRow() - 1; if (n < 1) return 'empty';
  sh.getRange(2, 1, n, 4).getValues().forEach(r => {
    const t = r[0] instanceof Date ? r[0] : new Date(r[0]);
    if (r[2] !== '신규공지' || !(t >= from)) return;
    console.log('LAG ' + Utilities.formatDate(t, 'Asia/Seoul', 'MM-dd HH:mm') + ' | ' + r[1] + ' | ' + r[3]);
  });
  return 'ok';
}

// ===== 수동 실행 (편집기에서 함수 골라 ▶실행. 재배포와 별개) =====

// ── 진단: dividends 연도 값이 어떻게 저장돼 있나 ─────────────────────
// 2026년 화면에 2023·2024년 배당이 섞여 나온다. getDividends의 필터
//   data.filter(r => r[2].toString() === year.toString())
// 가 안 먹는다는 뜻이라, year 칸에 실제로 무엇이 들어 있는지(타입 포함) 찍어본다.
// 편집기에서 ▶ 실행 → 로그 복사해서 주면 된다. 아무것도 바꾸지 않는다(읽기 전용).
function diagDividendYears() {
  const rows = SpreadsheetApp.openById(SHEET_ID).getSheetByName('dividends').getDataRange().getValues();
  const byYear = {}, byType = {};
  for (let i = 1; i < rows.length; i++) {
    const y = rows[i][2];
    if (rows[i][0] === '' && rows[i][1] === '') continue;
    const t = (y instanceof Date) ? 'Date' : typeof y;
    const k = t + ':' + String(y);
    byType[t] = (byType[t] || 0) + 1;
    byYear[k] = (byYear[k] || 0) + 1;
  }
  console.log('총 ' + (rows.length - 1) + '행 / 헤더=' + JSON.stringify(rows[0]));
  console.log('year 타입별: ' + JSON.stringify(byType));
  console.log('year 값별(상위 20): ' + JSON.stringify(
    Object.keys(byYear).sort(function (a, b) { return byYear[b] - byYear[a]; }).slice(0, 20)
      .map(function (k) { return k + '=' + byYear[k]; })));

  // 화면에서 문제된 행 샘플: 금액으로 찾는다
  const probes = [744607, 1027219, 1170381, 402545, 30550];
  probes.forEach(function (amt) {
    for (let i = 1; i < rows.length; i++) {
      if (Number(rows[i][4]) === amt) {
        console.log('금액 ' + amt + ' → ' + JSON.stringify(rows[i]) +
          ' | year타입=' + (rows[i][2] instanceof Date ? 'Date' : typeof rows[i][2]) +
          ' | month타입=' + (typeof rows[i][3]) +
          ' | getDividends비교: "' + String(rows[i][2]) + '" === "2026" ? ' + (String(rows[i][2]) === '2026'));
        break;
      }
    }
  });
  return 'ok';
}


// ── 2025년 이전 배당 일괄 입력 (일회성) ──────────────────────────────
// 왜 함수인가: dividends 시트는 holding_id로 묶이는데 과거 배당의 상당수는 **이미 판 종목**이라
// holdings에 자리가 없다. 그래서 (계좌, 티커/이름)이 없으면 **수량 0짜리 종목을 먼저 만들고** 배당을 붙인다.
// 데이터: 시트 '배당임포트 2025년이전' [account_id, ticker, name, year, month, amount, currency]
// 여러 번 돌려도 안전하다 — (holding_id, year, month)가 이미 있으면 건너뛴다.
//
// ⚠️ 1차 실행(2026-08-19 16:21)에서 로그는 "162건 입력"인데 시트엔 안 들어갔다. 그래서
//    쓰기 직후 **다시 읽어 행 수를 대조**하고, 안 늘었으면 예외를 던지도록 고쳤다.
//    dividends 시트는 **헤더 행이 없다**(1행부터 데이터). getDividends()가 slice(1)로 첫 행을
//    버리고 있는데 그건 별개 문제고, 여기서는 전 행을 훑는다.
function importDividends() {
  const SRC = '1UWa4bORYbedjdh9cF8RhjKVIysceo-uhT00Xcg29mKM';
  const src = SpreadsheetApp.openById(SRC).getSheets()[0].getDataRange().getValues();
  const ss = SpreadsheetApp.openById(SHEET_ID);
  const hs = ss.getSheetByName('holdings'), ds = ss.getSheetByName('dividends');
  if (!hs || !ds) throw new Error('시트 없음: holdings=' + !!hs + ' dividends=' + !!ds);

  // dividends 시트에 헤더가 없다 → getDividends()의 slice(1)이 첫 배당 1건을 계속 버리고 있었다.
  // saveDividend·deleteRowById도 i=1부터 도니 첫 행은 수정·삭제도 안 된다. 여기서 헤더를 심어 정상화한다.
  let headerAdded = false;
  if (ds.getLastRow() > 0 && ds.getRange(1, 1).getValue().toString() !== 'id') {
    ds.insertRowBefore(1);
    ds.getRange(1, 1, 1, 6).setValues([['id', 'holding_id', 'year', 'month', 'amount', 'currency']]);
    headerAdded = true;
  }

  const hRows = hs.getDataRange().getValues();
  const dRows = ds.getDataRange().getValues();
  const before = { h: hs.getLastRow(), d: ds.getLastRow(), dRows: dRows.length };

  const key = (acc, tk, nm) => acc + '|' + (tk ? 'T:' + tk.toString().trim().toUpperCase()
                                               : 'N:' + nm.toString().trim());
  const hMap = {};
  for (let i = 0; i < hRows.length; i++) {
    if (!hRows[i][0] || hRows[i][0] === 'id') continue;
    hMap[key(hRows[i][1], hRows[i][2], hRows[i][3])] = hRows[i][0];
    if (hRows[i][2]) hMap[key(hRows[i][1], '', hRows[i][3])] = hRows[i][0];
  }
  const seen = {};
  for (let i = 0; i < dRows.length; i++) {
    if (dRows[i][0] && dRows[i][0] !== 'id') seen[dRows[i][1] + '_' + dRows[i][2] + '_' + dRows[i][3]] = true;
  }

  const newH = [], newD = [];
  let stamp = new Date().getTime(), made = 0, skipped = 0;
  for (let i = 1; i < src.length; i++) {
    const r = src[i];
    if (!r[0] || !r[3]) continue;
    const acc = r[0].toString(), tk = r[1] ? r[1].toString().trim() : '', nm = r[2].toString().trim();
    let hid = hMap[key(acc, tk, nm)] || hMap[key(acc, '', nm)];
    if (!hid) {
      hid = (stamp++).toString();
      newH.push([hid, acc, "'" + tk, nm, 0, 0, r[6] || 'KRW', '매도완료', new Date().toISOString()]);
      hMap[key(acc, tk, nm)] = hid;
      hMap[key(acc, '', nm)] = hid;
      made++;
    }
    const k = hid + '_' + r[3] + '_' + r[4];
    if (seen[k]) { skipped++; continue; }
    seen[k] = true;
    newD.push([(stamp++).toString(), hid, Number(r[3]), Number(r[4]), Number(r[5]), r[6] || 'KRW']);
  }

  if (newH.length) {
    hs.getRange(hs.getLastRow() + 1, 1, newH.length, 9).setValues(newH);
  }
  if (newD.length) {
    ds.getRange(ds.getLastRow() + 1, 1, newD.length, 6).setValues(newD);
  }
  SpreadsheetApp.flush();                            // 쓰기 확정 후 다시 읽어 대조

  const after = { h: hs.getLastRow(), d: ds.getLastRow(), dRows: ds.getDataRange().getValues().length };
  const msg = '[importDividends] 시트=' + ds.getName() + '(' + ss.getId().slice(0, 8) + ')' +
    ' | 배당 ' + before.d + '행 → ' + after.d + '행 (신규 ' + newD.length + ', 중복건너뜀 ' + skipped + ')' +
    ' | 종목 ' + before.h + '행 → ' + after.h + '행 (신규 ' + made + ')' +
    (headerAdded ? ' | ⚠ dividends 헤더 행이 없어서 새로 심었다(첫 배당 1건이 앱에서 안 보이던 원인)' : '');
  console.log(msg);
  if (newD.length && after.d - before.d !== newD.length) {
    throw new Error('배당 쓰기 실패 — 기대 ' + newD.length + '행 증가, 실제 ' + (after.d - before.d) + '행. ' + msg);
  }
  return msg;
}


// 새로 만드는 "손으로 한 번 돌려야 하는" 함수는 전부 여기 아래에 둘 것.
// ===================================================================

// 분배금 공지 탐지 트리거: 30분 간격.
// 실행 대상 checkDistNotices()가 공지 몰리는 날(8~12, 23~월말)·주간 09~18시만 통과시켜 쿼터를 아낀다.
// OCR은 이미지 URL 캐시로 재사용되므로 30분 폴링이어도 Vision 호출은 새 이미지에만 나간다.
function setupDistTriggers() {
  ScriptApp.getProjectTriggers()
    .filter(t => t.getHandlerFunction() === 'checkDistNotices')
    .forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('checkDistNotices').timeBased().everyMinutes(30).create();
  console.log('checkDistNotices 트리거 30분 간격 재설정 완료(창 날·09~18시만 통과)');
}

// 수익로그 스냅샷 트리거: 매일 10·12·14시 + 종가(15:50±15분 → 장 마감 15:30 뒤).
function setupPortfolioTriggers() {
  ScriptApp.getProjectTriggers()
    .filter(t => t.getHandlerFunction() === 'snapshotPortfolio')
    .forEach(t => ScriptApp.deleteTrigger(t));
  SNAPSHOT_TIMES.forEach(([h, m]) => {
    ScriptApp.newTrigger('snapshotPortfolio').timeBased().atHour(h).nearMinute(m).everyDays(1).create();
  });
  console.log('snapshotPortfolio 트리거 4개(10·12·14시·종가) 재설정 완료');
}

// 시세로그 압축 트리거: 매주 일요일 새벽 4시. compactPriceLog가 30일 이내만 일별 유지,
// 그 이전은 다운샘플하고 원본은 시세로그_백업으로 이관 → 시세로그가 무한정 커지지 않게 유지.
function setupCompactTrigger() {
  ScriptApp.getProjectTriggers()
    .filter(t => t.getHandlerFunction() === 'compactPriceLog')
    .forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('compactPriceLog').timeBased().onWeekDay(ScriptApp.WeekDay.SUNDAY).atHour(4).create();
  console.log('compactPriceLog 트리거(매주 일요일 4시) 설치 완료');
}

// 노란셀 자동삭제 트리거: 매일 06시. clearOldYellowCells가 분배금 탭 모든 연도 블록 월별칸의
// 노란색 신규표시를 처음 본 날로부터 7일(YELLOW_CLEAR_DAYS) 뒤 지운다. 편집기에서 이 함수 1회 실행(▶)으로 설치.
function setupYellowClearTrigger() {
  ScriptApp.getProjectTriggers()
    .filter(t => t.getHandlerFunction() === 'clearOldYellowCells')
    .forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('clearOldYellowCells').timeBased().atHour(6).nearMinute(0).everyDays(1).create();
  console.log('clearOldYellowCells 트리거(매일 06시) 설치 완료');
}

// 입력칸 표시 트리거: 매일 06시. markInputCells가 이번에 입력할 달(1~9일=지난달, 이후=이번달)의
// 월중·월말 행 빈 칸을 노랗게 칠한다. 편집기에서 이 함수 1회 실행(▶)으로 설치.
function setupInputMarkTrigger() {
  ScriptApp.getProjectTriggers()
    .filter(t => t.getHandlerFunction() === 'markInputCells')
    .forEach(t => ScriptApp.deleteTrigger(t));
  // 08:30 — 시트에 붙은 스크립트(markDivInputCells, 07시대)가 **지급월**(월말은 다음 달) 칸을 칠한 뒤에 돌아 그 표시를 지운다(2026-10-02 10월 노랑).
  ScriptApp.newTrigger('markInputCells').timeBased().atHour(8).nearMinute(30).everyDays(1).create();
  console.log('markInputCells 트리거(매일 08:30) 설치 완료');
}

// 분배캐시 선갱신 트리거: 매일 새벽 5시 1회. 6개사를 force로 다시 긁어 캐시를 채우므로 실행이 길다
// → 사용자가 안 쓰는 시간대에만 돈다. 기존 refreshAllDistributions 트리거는 전부 지우고 다시 만든다
// (수동으로 만들다가 2개가 중복 설치돼 있었고, 시간 제한이 없어 밤낮없이 6개사 스크랩을 돌리고 있었다).
// 편집기에서 이 함수 1회 실행(▶)으로 설치.
function setupRefreshTrigger() {
  ScriptApp.getProjectTriggers()
    .filter(t => t.getHandlerFunction() === 'refreshAllDistributions')
    .forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('refreshAllDistributions').timeBased().atHour(5).nearMinute(0).everyDays(1).create();
  console.log('refreshAllDistributions 트리거 재설정 완료 — 중복분 삭제 후 매일 05시 1회');
}

// [수동 1회] 분배금 탭의 누적 노란색(모든 연도 블록의 월별칸)을 지금 즉시 전부 지운다.
// 기능 도입 시점의 묵은 표시(2025년 등) 정리용. 이후 신규분은 clearOldYellowCells(7일)가 관리.
function clearAllYellowNow() {
  const ss = SpreadsheetApp.openById('19UsD0Tz6YL2eDoLdocL0ify8NLbUYSHaOOV-jtDqNLU');
  const tab = ss.getSheetByName('분배금' + new Date().getFullYear());
  const sheet = tab || ss.getSheetByName('분배금');
  if (!sheet) return;
  const range = sheet.getDataRange();
  const values = range.getValues();
  const bgs = range.getBackgrounds();
  const cols = _monthCols(!!tab, values);
  let n = 0;
  for (let i = 4; i < values.length; i++) {
    const bgRow = bgs[i] || [];
    for (const c of cols) {
      if (c >= bgRow.length) continue;
      if (!(parseFloat(values[i][c]) > 0)) continue;
      if (!_isYellow(bgRow[c])) continue;
      sheet.getRange(i + 1, c + 1).setBackground(null); n++;
    }
  }
  const trackSheet = _getOrCreateSheet('_노란셀추적', ['셀', '최초발견']); // 추적 초기화
  if (trackSheet.getLastRow() > 1) trackSheet.getRange(2, 1, trackSheet.getLastRow() - 1, 2).clearContent();
  console.log('노란색 ' + n + '칸 즉시 삭제 완료');
}

// ── 서버 keep-warm ─────────────────────────────
// Apps Script는 한동안 요청이 없으면 컨테이너가 잠들어, 다시 열 때 첫 호출이 20~30초(cold start) 걸린다.
// 5분마다 이 트리거가 도는 것만으로 컨테이너와 스프레드시트 핸들이 깨어 있게 유지된다.
//
// ⚠️ 예전엔 `UrlFetchApp.fetch(자기 웹앱 URL)`로 자기를 호출했는데, 바깥 실행이 안쪽 doGet을
// 기다리는 동안 실행 슬롯을 계속 물고 있어서 **한 번에 93.7초**까지 걸렸다(2026-08-05 실행 기록 실측).
// 그동안 들어온 앱 요청은 전부 큐에서 대기 → 같은 시각 서버쪽 doGet은 5.1초인데 클라이언트는 41.4초.
// "메뉴 들어갈 때마다 30초"의 정체가 이것이었다. 콜드스타트는 오래 안 쓰다 열 때 1회지만
// 이건 5분마다였으므로, 자기호출을 없애고 가벼운 워밍만 남긴다.
function keepWarm() {
  const _kw0 = Date.now();   // 2026-10-22 진단: 20초 넘게 걸리면 무거운 단계별 초를 복구로그에
  try { SpreadsheetApp.openById(SHEET_ID).getName(); } catch (e) {}

  // ── 자산 시트 일일 작업 따라잡기 (하루 한 번) ────────────────────
  // 왜 여기 있나: 이 프로젝트에서 **트리거가 조용히 죽는 일이 세 번** 있었다(WORKLOG 128·149).
  // 그때마다 몇 주 뒤 "왜 안 보이냐"로 발견됐다. 추세선 데이터와 노란칸 표시는 하루 한 번만
  // 하면 되는 일이라, 5분마다 도는 이 함수가 그날 안에 따라잡게 둔다. 제 시각 트리거
  // (pushTrendData 16:40 · markInputCells 6시)가 멀쩡하면 이쪽은 그날 이미 된 걸 보고 그냥 지나간다.
  // 표식은 **끝난 뒤에** 찍는다. 먼저 찍었더니 중간에 터진 날은 그날 내내 다시 시도하지 않아,
  // 안전망이 있으나 마나였다(2026-09-21 실제로 그렇게 만들었다가 고침).
  // 터지면 5분 뒤 다시 해 보되, 실패한 이유는 로그에 남긴다.
  // 전일종가 기준을 '직전 거래일'로 바꿨다 → 오늘 몫을 한 번 다시 돌려야 색이 살아난다.
  try { _redoTrendOnce(); } catch (e) { console.log('_redoTrendOnce 실패 — ' + e); }
  try { _fixDivTotalsOnce(); } catch (e) { console.log('_fixDivTotalsOnce 실패 — ' + e); }
  try { _krwCostOnce(); } catch (e) { console.log('_krwCostOnce 실패 — ' + e); }
  try { _telegramTestOnce(); } catch (e) { console.log('_telegramTestOnce 실패 — ' + e); }
  try { _molitKeyOnce(); } catch (e) { console.log('_molitKeyOnce 실패 — ' + e); }
  try { _exaoneKeyOnce(); } catch (e) { console.log('_exaoneKeyOnce 실패 — ' + e); }
  try { _tokenExpCheck(); } catch (e) { console.log('_tokenExpCheck 실패 — ' + e); }
  try { _tigerAiFill(); } catch (e) { console.log('_tigerAiFill 실패 — ' + e); }
  try { _aptGeoOnce(); } catch (e) { _fixLog('단지 좌표 채우기 실패 — ' + e); }
  try { _aptStaleCheck(); } catch (e) { console.log('_aptStaleCheck 실패 — ' + e); }

  try {
    const pr = PropertiesService.getScriptProperties();
    const today = Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd');
    if (pr.getProperty('assetDone') !== today) {
      // 둘은 서로 남이다 — 하나가 터져도 다른 하나는 해야 한다.
      let ok = true;
      try { pushTrendData(); } catch (e) { ok = false; console.log('pushTrendData 실패 — ' + e); }
      try { markInputCells(); } catch (e) { ok = false; console.log('markInputCells 실패 — ' + e); }
      if (ok) pr.setProperty('assetDone', today);
    }
  } catch (e) { console.log('자산 시트 일일 작업 실패 — ' + e); }

  // 일회성 복구. 끝나면 스스로 표식을 남겨 다시 돌지 않는다(_fixSpyiPoison 주석 참고).
  try { _fixSpyiPoison(); } catch (e) { console.log('SPYI 복구 실패 — ' + e); }
  try { _refreshPlusOnce(); } catch (e) { _fixLog('PLUS 재파싱 실패 — ' + e); }
  try { _fixHoldingsOnce(); } catch (e) { _fixLog('holdings 보정 실패 — ' + e); }
  try { _fixCyclesOnce(); } catch (e) { _fixLog('배당주기 정정 실패 — ' + e); }
  try { _foreignFormulaOnce(); } catch (e) { _fixLog('해외 현재가 수식 변경 실패 — ' + e); }
  try { _attachOrphanDivsOnce(); } catch (e) { _fixLog('고아 배당 연결 실패 — ' + e); }
  try { _nameOrphansOnce(); } catch (e) { _fixLog('고아 배당 이름 채우기 실패 — ' + e); }
  try { _refreshImportOnce(); } catch (e) { _fixLog('IMPORTDATA 새로고침 실패 — ' + e); }
  const _kwA = Date.now();
  try { _fillRowFormulas(); } catch (e) { console.log('주식상황 수식 채우기 실패 — ' + e); }
  const _kwB = Date.now();
  try { _healImportData(); } catch (e) { console.log('IMPORTDATA 자가복구 실패 — ' + e); }
  const _kwC = Date.now();
  try { _perfWatch(); } catch (e) { console.log('월별 성과 감시 실패 — ' + e); }
  const _kwD = Date.now();
  try { _fixIrpOnce(); } catch (e) { _fixLog('IRP 칸 정리 실패 — ' + e); }

  // IRP 펀드 기준가 감시 — 받아오는 건 GitHub Actions(fund_nav.yml)가 한다(FunETF 가 Apps Script 를
  // 403 으로 막는다, 2026-09-30). 여기서는 영업일 15시 이후, 마지막 반영일과 오늘 사이에 영업일이 둘 이상
  // 비었으면 하루 한 번 카톡. 달력 날수로 세면 주말·명절 뒤마다 오경보가 난다(2026-10-19 월요일 오경보).
  try {
    const pr = PropertiesService.getScriptProperties();
    const now = new Date();
    const today = Utilities.formatDate(now, 'Asia/Seoul', 'yyyy-MM-dd');
    const lastDay = pr.getProperty('fundNavApplied') || '';
    if (Number(Utilities.formatDate(now, 'Asia/Seoul', 'H')) >= 15 && pr.getProperty('fundNavAlertDay') !== today
        && lastDay && _fundNavMissedBizDays(lastDay, today) >= 2) {
      pr.setProperty('fundNavAlertDay', today);
      sendKakaoMemo('IRP 펀드 기준가가 ' + lastDay + ' 이후 반영되지 않았습니다. GitHub Actions 의 fund_nav 실행 기록을 확인해야 합니다.');
    }
  } catch (e) { console.log('펀드 기준가 감시 실패 — ' + e); }

  // 평일 아침 섹터 등락표 — 07:30 이후 첫 keepWarm 에서 하루 한 번. 표식은 끝난 뒤에 찍는다.
  try {
    const pr = PropertiesService.getScriptProperties();
    const now = new Date();
    const today = Utilities.formatDate(now, 'Asia/Seoul', 'yyyy-MM-dd');
    const dow = Number(Utilities.formatDate(now, 'Asia/Seoul', 'u'));      // 1=월 … 7=일
    const hm  = Utilities.formatDate(now, 'Asia/Seoul', 'HHmm');
    if (dow <= 5 && hm >= '0730' && pr.getProperty('sectorDay') !== today) {
      sectorSnapshot();
      pr.setProperty('sectorDay', today);
    }
    // 점심 표 — 국내장 장중 등락. 아침 표와 비교하라고 '점심' 탭에 따로 쓴다(2026-09-28 사용자 요청).
    if (dow <= 5 && hm >= '1200' && pr.getProperty('sectorNoonDay') !== today) {
      sectorSnapshot('점심');
      pr.setProperty('sectorNoonDay', today);
    }
  } catch (e) { console.log('섹터 등락표 실패 — ' + e); }
  try { hotelAlertTick(); } catch (e) { console.log('숙소 알림 실패 — ' + e); }   // 노치 숙소 가격 → 텔레그램(1시간마다, 2026-12-04)
  try { _hotelSrcTick(); } catch (e) { console.log('숙소 원본 대조 실패 — ' + e); }   // 공유판 ↔ 마이리얼트립(하루 한 번, 2027-01-01)
  const _kwS = Math.round((Date.now() - _kw0) / 1000), sec = (a, b) => Math.round((b - a) / 1000) + '초';
  if (_kwS >= 20) _fixLog('keepWarm ' + _kwS + '초 — 앞부분 ' + sec(_kw0, _kwA) + ' · 수식채우기 ' + sec(_kwA, _kwB)
    + ' · IMPORTDATA ' + sec(_kwB, _kwC) + ' · 월별성과 ' + sec(_kwC, _kwD) + ' · 나머지 ' + sec(_kwD, Date.now()));
}

// ── 섹터별 등락표 (아침 보고용) ──────────────────────────────────
// 왜: 사용자가 "아침에 보유 종목 섹터별로 왜 오르내렸는지" 보고받길 원한다(2026-09-28).
// 컨테이너(클로드 루틴)는 script.google.com·네이버·야후에 못 닿고, 드라이브 커넥터로 시트는 읽는다.
// 그래서 여기서 계산해 **작은 별도 스프레드시트**('섹터보고 (자동)')에 쓴다.
// ⚠️ 드라이브 커넥터는 탭마다 **앞 7행만** 보여 준다 — 그래서 섹터를 행이 아니라 **열**로 펼친다.
// 섹터는 holdings.div_cycle 의 '|' 뒤(앱의 TICKER_SECTOR 로 채운 값). 가중치는 원화 평가금액.
// 휴장 판별: 직전 표를 만들 때와 현재가가 같으면 그 종목은 '변동 없음'으로 빼고 계산한다.
function sectorSnapshot(tab) {
  const pr = PropertiesService.getScriptProperties();
  const prices = (getLivePrices() || {}).prices || {};
  const rate = parseFloat(fetchExchangeRate()) || 1400;
  let lastPx = {};
  try { lastPx = JSON.parse(pr.getProperty('sectorLastPx') || '{}'); } catch (e) {}

  const byTk = {};
  getHoldings().forEach(h => {
    const qty = parseFloat(h.quantity) || 0;
    const tk = (h.ticker || '').toString().replace(/^'/, '').trim().toUpperCase();
    if (!tk || qty <= 0) return;
    const o = byTk[tk] || (byTk[tk] = { tk: tk, name: h.name, qty: 0,
      usd: String(h.currency).toUpperCase() !== 'KRW', sector: '' });
    o.qty += qty;
    if (!o.sector) o.sector = (String(h.div_cycle || '').split('|')[1] || '').trim();
  });

  const secs = {}, newPx = {};
  let total = 0, totalDiff = 0, noPrice = 0, flat = 0;
  Object.keys(byTk).forEach(tk => {
    const o = byTk[tk], p = prices[tk];
    if (!p || !p.current) { noPrice++; return; }
    newPx[tk] = p.current;
    const fx = o.usd ? rate : 1;
    const val = p.current * o.qty * fx;
    // 휴장 등으로 값이 안 바뀜. 점심 표는 판별하지 않는다 — 장중 값이 아침과 우연히 같을 수 있다(9/28 현대차).
    const stale = !tab && lastPx[tk] === p.current;
    if (stale) flat++;
    const chg = stale ? 0 : (p.change || 0);
    const diff = stale || !p.prev ? 0 : (p.current - p.prev) * o.qty * fx;
    const s = secs[o.sector || '미분류'] || (secs[o.sector || '미분류'] = { val: 0, diff: 0, items: [] });
    s.val += val; s.diff += diff; total += val; totalDiff += diff;
    s.items.push({ name: o.name, tk: tk, chg: chg, val: val, stale: stale, usd: o.usd });
  });

  const pct = v => (v > 0 ? '+' : '') + v.toFixed(2) + '%';
  const man = v => (v > 0 ? '+' : '') + Math.round(v / 10000).toLocaleString() + '만원';
  const names = Object.keys(secs).sort((a, b) => secs[b].val - secs[a].val);
  const head = ['기준시각', '전체'], sum = [], detail = ['종목별 (등락 큰 순)', ''];
  const stamp = Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd HH:mm');
  sum.push(stamp, '등락 ' + pct(total ? totalDiff / (total - totalDiff) * 100 : 0) + ' · ' + man(totalDiff)
    + ' · 평가 ' + Math.round(total / 1e6) + '백만원 · 시세없음 ' + noPrice + ' · 변동없음(휴장?) ' + flat);
  names.forEach(n => {
    const s = secs[n];
    const base = s.val - s.diff;
    s.items.sort((a, b) => Math.abs(b.chg) - Math.abs(a.chg));
    head.push(n);
    sum.push('비중 ' + (s.val / total * 100).toFixed(1) + '% · 등락 ' + pct(base ? s.diff / base * 100 : 0)
      + ' · ' + man(s.diff) + ' · ' + s.items.length + '종목');
    detail.push(s.items.map(i => i.name + '(' + i.tk + (i.usd ? ',미국' : '') + ') '
      + (i.stale ? '변동없음' : pct(i.chg)) + ' 비중' + (i.val / total * 100).toFixed(1) + '%').join('; ').slice(0, 450));
  });

  let id = pr.getProperty('sectorSheetId');
  let ss = null;
  if (id) { try { ss = SpreadsheetApp.openById(id); } catch (e) { ss = null; } }
  if (!ss) {
    ss = SpreadsheetApp.create('섹터보고 (자동)');
    pr.setProperty('sectorSheetId', ss.getId());
    _fixLog('섹터보고 시트 새로 만듦: ' + ss.getId());
  }
  const sh = tab ? (ss.getSheetByName(tab) || ss.insertSheet(tab)) : ss.getSheets()[0];
  sh.clear();
  sh.getRange(1, 1, 3, head.length).setValues([head, sum, detail]);
  if (!tab) pr.setProperty('sectorLastPx', JSON.stringify(newPx));   // 휴장 판별 기준은 아침 표만
  console.log('섹터 등락표 작성: ' + names.length + '개 섹터, ' + stamp);
}

// 일회성: 주식상황의 IMPORTDATA(현재가 CSV) 칸을 지웠다 다시 써서 **새로 받게** 한다(2026-09-28).
// 왜: /exec 가 몇 시간 403 이던 동안 IMPORTDATA 가 오류를 받아 두었고, 서버가 살아난 뒤에도
// 구글 시트가 그 오류를 붙들고 있어 현재가가 안 나왔다. 같은 수식을 한 번 비웠다 넣으면 다시 받는다.
// ⚠️ 첫 판은 '주식상황'만 봤는데 현재가가 실제로 읽는 IMPORTDATA 는 **'시세' 탭**에 있다(주식상황 G열 =
// INDEX('시세'!B:B, …)). 그래서 표식을 바꿔 **모든 탭**을 다시 돈다.
// 현재가 칸 = '시세' 탭을 참조하는 수식 칸(주식상황 VLOOKUP 등). 위치는 한 번 찾아 두고 값만 센다.
function _priceFill(ss, pr) {
  let pos = JSON.parse(pr.getProperty('priceCells') || '[]');
  if (!pos.length) {
    ss.getSheets().forEach(sh => { if (sh.getName() === '시세') return;
      sh.getDataRange().getFormulas().forEach((row, r) => row.forEach((f, c) => { if (/시세!/.test(f)) pos.push([sh.getName(), r, c]); })); });
    pr.setProperty('priceCells', JSON.stringify(pos));
  }
  const vals = {};
  let ok = 0;
  pos.forEach(([n, r, c]) => {
    if (!vals[n]) { const sh = ss.getSheetByName(n); vals[n] = sh ? sh.getDataRange().getDisplayValues() : []; }
    const v = String(((vals[n][r] || [])[c]) || '');
    if (v && v[0] !== '#') ok++;
  });
  return { total: pos.length, ok: ok };
}

// ── '시세' IMPORTDATA 자가복구 (keepWarm 이 15분마다) ─────────────────────────
// 왜: 자산 시트 '시세'!A1 이 IMPORTDATA 로 우리 웹앱(getPricesCsv)을 부른다. **배포하는 몇 초 동안**
// 웹앱이 오류를 내면 시트가 그 오류(#N/A)를 붙잡고 다시 안 받는다 → 현재가 칸이 통째로 빈다.
// 9/29 에만 두 번 사람이 발견했다("또 스프레드시트 안 나온다 왜 자주"). 배포는 앞으로도 하니,
// 굳으면 **스스로** 수식을 지웠다 다시 넣는다. 3번 연속 다시 받아도 오류면 웹앱 자체 문제라 하루 한 번 카톡.
function _healImportData(force) {   // maint 로 부를 땐 arg 아무거나 → 15분 간격 무시
  const pr = PropertiesService.getScriptProperties();
  const now = Date.now();
  if (!force && now - Number(pr.getProperty('importChkAt') || 0) < 5 * 60000) return;   // 15→5분(2026-10-01: 줄 추가 직후 오류를 빨리 푼다)
  pr.setProperty('importChkAt', String(now));
  const ss = SpreadsheetApp.openById(ASSET_SHEET_ID);
  let cells = JSON.parse(pr.getProperty('importCells') || '[]');
  if (!cells.length) {   // 위치는 한 번만 찾아 둔다(시트 전체 수식 훑기는 무겁다)
    ss.getSheets().forEach(sh => sh.getDataRange().getFormulas().forEach((row, r) => row.forEach((f, c) => {
      if (/IMPORTDATA/i.test(f)) cells.push([sh.getName(), r + 1, c + 1]);
    })));
    pr.setProperty('importCells', JSON.stringify(cells));
  }
  const bad = [];
  cells.forEach(([n, r, c]) => {
    const sh = ss.getSheetByName(n);
    const rg = sh && sh.getRange(r, c);
    if (!rg) return;
    const f = rg.getFormula();
    if (!/IMPORTDATA/i.test(f)) { pr.deleteProperty('importCells'); return; }   // 누가 옮겼다 → 다음에 다시 찾는다
    if (!/^#/.test(String(rg.getDisplayValue()))) return;
    // 우리 시세(getPricesCsv)만 고친다. 다른 IMPORTDATA 는 누가 무슨 뜻으로 넣었는지 모르니 건드리지 않고,
    // 어디를 부르는지(호스트·action 만 — 토큰이 섞여 있을 수 있다) 로그로만 남긴다(2026-09-29 주식상황 Y10·Y18).
    if (!/getPricesCsv/.test(f)) {
      const m = f.match(/https?:\/\/([^\/"?]+)[^"]*?(action=\w+)?/);
      console.log('IMPORTDATA 오류(우리 것 아님, 안 건드림) ' + n + '!R' + r + 'C' + c + ' → ' + (m ? m[1] + (m[2] ? ' ' + m[2] : '') : '주소 없음/참조'));
      return;
    }
    // 요청 부분만(토큰은 가림) + 셀이 보여주는 오류 문구 — 다시 받아도 안 풀릴 때 원인을 여기서 본다.
    const q = (f.match(/\?([^"]*)/) || [, ''])[1].replace(/(token=)[^&"]*/i, '$1••••');
    console.log('  ' + n + '!R' + r + 'C' + c + ' 표시 ' + rg.getDisplayValue() + ' · 요청 ?' + q + ' · 메모 ' + String(rg.getNote() || '').slice(0, 80));
    bad.push([rg, f, n + '!R' + r + 'C' + c]);
  });
  console.log('IMPORTDATA ' + cells.length + '칸 점검 · 오류 ' + bad.length + '칸');
  // ⭐ 수식 칸만 보면 안 된다 — 사용자가 보는 건 **현재가 칸**이다(2026-09-29: 다른 세션이 '72칸 중 71칸'으로
  // 확인한 방식이 맞았다). '시세' 를 참조하는 칸이 몇 칸 채워졌는지 세고, 80% 밑이면 공급 칸이 멀쩡해 보여도 고장으로 본다.
  const fill = _priceFill(ss, pr);
  console.log('현재가 칸 ' + fill.total + '칸 중 ' + fill.ok + '칸 채워짐');
  if (fill.total && fill.ok / fill.total < 0.8 && !bad.some(b => b[2].indexOf('시세!') === 0)) {
    cells.filter(x => x[0] === '시세').forEach(([n, r, c]) => { const rg = ss.getSheetByName(n).getRange(r, c); bad.push([rg, rg.getFormula(), n + '!R' + r + 'C' + c + '(현재가 ' + fill.ok + '/' + fill.total + ')']); });
  }
  // 실제 현재가 공급 칸은 '시세' 탭이다. 다른 탭(주식상황 Y10·Y18)에도 같은 수식이 남아 있는데
  // 다시 받아도 안 풀린다(결과를 펼칠 자리가 겹치는 것으로 보인다 — 2026-09-29). 그 칸은 하루 한 번만 다시 받고
  // 경보 횟수엔 안 센다 — 안 그러면 멀쩡한 날에도 카톡이 울린다.
  const today = Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd');
  const sideDone = pr.getProperty('importSideDay') === today;
  const mainBad = bad.filter(b => b[2].indexOf('시세!') === 0);
  if (!sideDone && bad.length > mainBad.length) pr.setProperty('importSideDay', today);
  if (sideDone) bad.splice(0, bad.length, ...mainBad);
  if (!mainBad.length) pr.deleteProperty('importHealN');
  if (!bad.length) return;
  bad.forEach(([rg]) => rg.clearContent());
  SpreadsheetApp.flush();
  Utilities.sleep(2000);
  bad.forEach(([rg, f]) => rg.setFormula(f));
  SpreadsheetApp.flush();
  const n = mainBad.length ? Number(pr.getProperty('importHealN') || 0) + 1 : 0;
  if (n) pr.setProperty('importHealN', String(n));
  _fixLog('IMPORTDATA 오류로 굳음 → 다시 받기' + (n ? '(시세 ' + n + '회째)' : '(보조 칸, 하루 한 번)') + ': ' + bad.map(b => b[2]).join(', '));
  if (n >= 3 && pr.getProperty('importAlertDay') !== today) {
    pr.setProperty('importAlertDay', today);
    try { _notifyKakao(['🚨 자산 시트 현재가(IMPORTDATA)가 3번 다시 받아도 오류 — 웹앱 점검 필요']); } catch (e) {}
  }
}

const IMPORT_REFRESH_KEY = 'import_refresh_20260929';   // 9/29 배포 중 #N/A 로 굳음 → 다시
function _refreshImportOnce() {
  const pr = PropertiesService.getScriptProperties();
  if (pr.getProperty(IMPORT_REFRESH_KEY) === 'done') return;
  const cells = [];
  SpreadsheetApp.openById(ASSET_SHEET_ID).getSheets().forEach(sh => {
    sh.getDataRange().getFormulas().forEach((row, r) => row.forEach((f, c) => {
      if (/IMPORTDATA/i.test(f)) cells.push([sh, r + 1, c + 1, f]);
    }));
  });
  cells.forEach(([sh, r, c]) => sh.getRange(r, c).clearContent());
  SpreadsheetApp.flush();
  Utilities.sleep(2000);
  cells.forEach(([sh, r, c, f]) => sh.getRange(r, c).setFormula(f));
  SpreadsheetApp.flush();
  pr.setProperty(IMPORT_REFRESH_KEY, 'done');
  _fixLog('IMPORTDATA ' + cells.length + '칸 다시 받기 (403 동안 굳은 오류 풀기): '
    + cells.map(([sh, r, c]) => sh.getName() + '!R' + r + 'C' + c).join(', '));
}

// 일회성: 어제 '(매도 종목 · 이름 확인 필요)' 로 붙인 3행에 **실제 이름**을 채운다(2026-09-27).
// 근거: H:\내 드라이브\내꺼\금융\계좌 의 증권사 원본 거래내역과 월·금액을 대조했다.
//   1780296997113 KRW 2~6월 5건
//     → 미래에셋 거래내역 2026 '삼성 KODEX CD금리액티브' 분배금입금 5건과 금액 일치. 티커 459580(네이버 확인).
//   1780297017749 USD 4·7월 → 키움 거래내역 '코카콜라 배당금(외화)입금' 4/1·7/1.
//   1780296947867 USD 2~6월 소액 → 키움 거래내역 'AGNC인베스트먼트' 매달 11일경.
// ⚠️ **AGNC 는 지금 755주 행(9/26 동기화로 새로 생김)에 합치지 않는다.** 올해 초 소량 보유분의 배당
//    소액이 섞이면 대시보드가 그 금액을 755주의 월 예상으로 써서 크게 낮게 잡는다.
//    보유 기간이 다른 별개의 행으로 둔다. 코카콜라는 기존 KO 행에 2026 배당이 0건이라 겹칠 일이 없다.
const ORPHAN_NAME_KEY = 'orphan_name_20260927';
function _nameOrphansOnce() {
  const pr = PropertiesService.getScriptProperties();
  if (pr.getProperty(ORPHAN_NAME_KEY) === 'done') return;
  const fix = {
    '1780296997113': ['459580', 'KODEX CD금리액티브(합성)', '월말|채권'],
    '1780297017749': ['KO',     '코카콜라',                 '분기배당|필수소비재'],
    '1780296947867': ['AGNC',   'AGNC (2026 상반기 보유분)', '월말|리츠']
  };
  const sh = getSheet('holdings');
  const rows = sh.getDataRange().getValues();
  const done = [];
  for (let i = 1; i < rows.length; i++) {
    const id = String(Number(rows[i][0]));
    const f = fix[id];
    if (!f || rows[i][2]) continue;                 // 이미 티커가 있으면 누가 손댄 것 — 건드리지 않는다
    sh.getRange(i + 1, 3).setValue(f[0]);
    sh.getRange(i + 1, 4).setValue(f[1]);
    sh.getRange(i + 1, 8).setValue(f[2]);
    done.push(f[1]);
  }
  _fixLog('고아 배당 이름 채움: ' + (done.length ? done.join(', ') : '(바꿀 행 없음)'));
  pr.setProperty(ORPHAN_NAME_KEY, 'done');
}

// 일회성: 주식상황의 **모든 해외 종목** 현재가(H열)를 예비시세 우선으로 바꾼다(2026-09-27 사용자 결정).
// 구글 금융은 'SPYI' 를 오류 없이 엉뚱한 종목으로 붙잡았다 — 다른 해외 종목도 같은 구조라 언제든 같다.
// ⚠️ VLOOKUP 은 **빈 칸을 찾으면 오류가 아니라 0 을 준다.** 예전 SPYI 수식처럼 IFERROR 로만 감싸면
//    예비시세가 아직 없는 새 종목(AGNC 같은)은 현재가가 0 이 된다. 그래서 N(...)>0 로 한 번 더 거른다.
const FX_FORMULA_KEY = 'fx_formula_20260927';
function _foreignFormulaOnce() {
  const pr = PropertiesService.getScriptProperties();
  if (pr.getProperty(FX_FORMULA_KEY) === 'done') return;
  const sh = SpreadsheetApp.openById(ASSET_SHEET_ID).getSheetByName('주식상황');
  const vals = sh.getDataRange().getValues();
  const done = [];
  for (let i = 2; i < vals.length; i++) {
    const t = String(vals[i][1] || '').trim();
    if (!/^[A-Za-z]/.test(t) || t.length > 8) continue;       // 영문 티커만(메모 줄은 길어서 걸러진다)
    const r = i + 1;
    const lk = "VLOOKUP(TO_TEXT($B" + r + "),'추세데이터'!$A:$AG,33,FALSE)";
    sh.getRange(r, 8).setFormula('=IF(N(IFERROR(' + lk + ',0))>0,' + lk
      + ',IFERROR(GOOGLEFINANCE($B' + r + ',"price"),""))');
    done.push(t + '(' + r + '행)');
  }
  _fixLog('해외 현재가 수식을 예비시세 우선으로: ' + done.join(', '));
  pr.setProperty(FX_FORMULA_KEY, 'done');
}

// 일회성: 주인 종목이 지워져 **어느 화면에서도 안 세던** 분배금 17건(2026년 89.8만원+USD)을 다시 붙인다.
// 사용자: "그 배당금은 우리 계좌 안에서 녹아서 또 다른 주식을 사거나 예수금이 됐으니 자산으로 해야지.
//          기록으로 남겨두되 보이지만 않는 거잖아." → 수량 0 행을 **원래 id 그대로** 만든다.
// 계좌는 id(=생성 시각)가 계좌 생성 순서대로 붙은 것으로 가렸다(SCHD·TSLA·PLTR 로 검증).
// ⚠️ 종목 **이름은 모른다** — 원본 거래내역이 다른 PC에 있다. 거래내역을 받으면 이름을 채울 것(WORKLOG 178).
const ORPHAN_KEY = 'orphan_attach_20260927';
function _attachOrphanDivsOnce() {
  const pr = PropertiesService.getScriptProperties();
  if (pr.getProperty(ORPHAN_KEY) === 'done') return;
  const sh = getSheet('holdings');
  const have = {};
  sh.getDataRange().getValues().slice(1).forEach(r => { have[String(Number(r[0]))] = 1; });
  const NAME = '(매도 종목 · 이름 확인 필요)';
  const rows = [
    [1780296947867, 1780296935798, '', NAME, 0, 0, 'USD', ''],   // 월배당 소액
    [1780296997113, 1780296989778, '', NAME, 0, 0, 'KRW', ''],   // KRW 분배금
    [1780297017749, 1780297006767, '', NAME, 0, 0, 'USD', '']    // 분기 배당
  ].filter(r => !have[String(r[0])]);
  if (rows.length) sh.getRange(sh.getLastRow() + 1, 1, rows.length, 8).setValues(rows);
  _fixLog('고아 배당 연결: 수량 0 행 ' + rows.length + '개 추가(이름 미상) → 분배금 17건이 합계에 다시 잡힌다');
  pr.setProperty(ORPHAN_KEY, 'done');
}

// 일회성: 배당주기 라벨을 **야후 배당락일 실측**으로 바로잡는다(2026-09-27, 최근 8회 기준).
//   AGNC 27~31일 → 월말 (월초로 적혀 있었다)   JEPQ 1~3일 → 월초 (맞다, 안 건드린다)
//   SPYI 16~22일 → 월중 (월말로 적혀 있었다)
// ⚠️ 라벨은 **표시용**이다. 투영은 '월' 글자만 보므로(payMonthsOf) 숫자에는 영향이 없다.
// 분류(| 뒤 카테고리)는 그대로 둔다.
const CYC_FIX_KEY = 'cyc_fix_20260927';
function _fixCyclesOnce() {
  const pr = PropertiesService.getScriptProperties();
  if (pr.getProperty(CYC_FIX_KEY) === 'done') return;
  const want = { 'AGNC': '월말', 'SPYI': '월중' };
  const sh = getSheet('holdings');
  const rows = sh.getDataRange().getValues();
  for (let i = 1; i < rows.length; i++) {
    const t = String(rows[i][2] || '').trim().toUpperCase();
    if (!want[t]) continue;
    const cur = String(rows[i][7] || '');
    const parts = cur.split('|');
    if (parts[0] === want[t]) continue;
    const next = want[t] + (parts[1] ? '|' + parts[1] : '');
    sh.getRange(i + 1, 8).setValue(next);
    _fixLog('배당주기 정정: ' + t + '  ' + (cur || '(빈칸)') + ' → ' + next);
  }
  pr.setProperty(CYC_FIX_KEY, 'done');
}

// 일회성: 2026-09-26 동기화가 남긴 두 가지를 바로잡는다(코드는 applySyncChanges 에서 이미 고쳤다).
//  ① 지워진 SCHD·TSLA 행을 **원래 id 그대로** 수량 0 으로 되살린다 — 그래야 뜬 분배금 14건이 다시 붙는다.
//     (PLTR 은 분배금 기록이 없어 되살릴 이유가 없다.)
//  ② 빈칸으로 들어온 배당주기를 채운다. 비어 있으면 대시보드 투영에서 통째로 빠지고,
//     그 상태로 분배금을 한 번 입력하면 **연 1회 받는 종목**으로 잡혀 연간 예상·분배율이 낮아진다.
// 일회성: 전일종가 기준이 바뀌었으니 오늘 몫의 자산 시트 작업을 다시 돌리게 한다.
// (assetDone 은 '오늘 이미 했다'는 표식이라, 지우지 않으면 내일까지 옛 전일종가가 남는다.)
const TREND_REDO_KEY = 'trend_redo_20260926';
function _redoTrendOnce() {
  const pr = PropertiesService.getScriptProperties();
  if (pr.getProperty(TREND_REDO_KEY) === 'done') return;
  pr.deleteProperty('assetDone');
  pr.setProperty(TREND_REDO_KEY, 'done');
  _fixLog('전일종가 기준을 직전 거래일로 변경 — 자산 시트 일일 작업 표식을 지워 다시 돌린다');
}

// 분배금 시트 3행 합계·판 종목 줄·앱 중복 정리를 한 번 돌린다(2026-10-19). 이 PC 에선 maint 를 못 불러 keepWarm 에 물린다.
// 결과는 복구로그 탭에 남긴다. 다시 돌려도 같은 결과라(이미 된 건 건너뜀) 실패해도 한 번만 시도한다.
const DIV_TOTALS_FIX_KEY = 'div_totals_fix_20261019c';  // c: 지난 연도 빈 칸 채움   // b: 4행 받은 달 환율 추가
// 달러 종목 원화원금 첫 값(2026-10-20). 금융 폴더 거래내역 + 보유변동으로 매수일 환율을 곱해 만든 비공개 시트.
// 이 PC엔 maint 통로가 없어 keepWarm 이 한 번 넣는다. 결과는 복구로그에 건수만.
const KRW_COST_SHEET_ID = '1Sp79USzTzMPgS32KXHdHLXxtnKygjd5ttp6Mg6tNNsY';
function _krwCostOnce() {
  const pr = PropertiesService.getScriptProperties(), key = 'krw_cost_' + KRW_COST_SHEET_ID.slice(0, 8);
  if (pr.getProperty(key)) return;
  pr.setProperty(key, 'started');
  const r = setKrwCost(KRW_COST_SHEET_ID);
  _fixLog('달러 원화원금 넣음 ' + r.ok + '건' + (r.miss.length ? ' · 못 맞춤 ' + r.miss.join(', ') : ''));
  pr.setProperty(key, r.miss.length ? 'partial' : 'done');
}

function _fixDivTotalsOnce() {
  const pr = PropertiesService.getScriptProperties();
  if (pr.getProperty(DIV_TOTALS_FIX_KEY)) return;
  pr.setProperty(DIV_TOTALS_FIX_KEY, 'started');
  try {
    _fixLog(_fillPastDivFromApp());
    _syncDivRates();
    const r = fixDivSheetTotals('');
    _fixLog('분배금 합계 정리: 중복 ' + r.dup + '건 삭제 · 판 종목 줄 ' + r.add + '개 되살림 · 3행 검산 맞음 ' + r.ok + ' 틀림 ' + r.ng);
    const c = _divSheetVsApp(false);
    _fixLog('시트↔앱 올해 분배금 대조: ' + (c.bad.length ? c.bad.length + '건 — ' + c.bad.join(', ') : '전부 일치'));
    pr.setProperty(DIV_TOTALS_FIX_KEY, 'done');
  } catch (e) { _fixLog('분배금 합계 정리 실패 — ' + e); pr.setProperty(DIV_TOTALS_FIX_KEY, 'failed'); }
}

const HOLD_FIX_KEY = 'hold_fix_20260926';
function _fixHoldingsOnce() {
  const pr = PropertiesService.getScriptProperties();
  if (pr.getProperty(HOLD_FIX_KEY) === 'done') return;
  const sh = getSheet('holdings');
  const rows = sh.getDataRange().getValues();
  const idx = {};
  for (let i = 1; i < rows.length; i++) {
    const t = String(rows[i][2] || '').trim().toUpperCase();
    if (t) (idx[t] = idx[t] || []).push(i + 1);
  }
  const revive = [
    [1780296953100, 1780296935798, 'SCHD', 'SCHD', 26.07, 0, 'USD', '분기배당|S&P500'],
    [1780296955989, 1780296935798, 'TSLA', 'TSLA', 289.86, 0, 'USD', '무배당|자동차']
  ].filter(r => !idx[r[2]]);
  if (revive.length) {
    sh.getRange(sh.getLastRow() + 1, 1, revive.length, 8).setValues(revive);
    _fixLog('holdings 복구: ' + revive.map(r => r[2]).join(', ') + ' 를 수량 0 으로 되살림 (분배금 재연결)');
  }
  const cyc = { 'AGNC': '월말|리츠', '480030': '월중|S&P500' };
  Object.keys(cyc).forEach(t => {
    (idx[t] || []).forEach(r => {
      if (String(sh.getRange(r, 8).getValue() || '').trim()) return;   // 이미 채워져 있으면 안 건드린다
      sh.getRange(r, 8).setValue(cyc[t]);
      _fixLog('배당주기 채움: ' + t + ' → ' + cyc[t]);
    });
  });
  pr.setProperty(HOLD_FIX_KEY, 'done');
}

// 일회성: PLUS 월말 회차를 지금 다시 긁는다. 파서를 고쳤어도 분배캐시엔 월중 회차가 들어 있고,
// 선갱신 트리거(refreshAllDistributions)는 새벽 5시라 그때까지 화면이 안 바뀐다.
// ⚠️ 배포는 필요 없다 — 캐시를 채우는 건 트리거(=clasp push 한 코드)이고, 웹앱은 그 캐시를 읽기만 한다.
const PLUS_REFRESH_KEY = 'plus_refresh_20260926';
function _refreshPlusOnce() {
  const pr = PropertiesService.getScriptProperties();
  if (pr.getProperty(PLUS_REFRESH_KEY) === 'done') return;
  const r = getDistribution('plus', true);
  const items = (r && r.items) || [];
  _fixLog('PLUS 강제 재파싱: ' + (items.length
    ? items.length + '건 · 회차 ' + (items[0].cycle || '?') + ' · 기준일 ' + (((items[0].sched || {})['기준일']) || '?')
    : '실패 — ' + ((r && r.error) || '알 수 없음')));
  pr.setProperty(PLUS_REFRESH_KEY, 'done');
}
// 워치독 트리거: 매일 08:30. 편집기에서 이 함수를 한 번만 실행(▶)하면 설치된다.
// 08:10의 flushKakaoPending·flushCalPending 보다 뒤에 둬서, 밤새 대기분이 먼저 나갈 기회를 준 다음 점검한다.
// ⚠️ 첫 실행 때 구글이 Gmail 발송 권한을 한 번 묻는다(허용 필요).
function setupWatchdogTrigger() {
  ScriptApp.getProjectTriggers()
    .filter(t => t.getHandlerFunction() === 'distWatchdog')
    .forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('distWatchdog').timeBased().atHour(8).nearMinute(30).everyDays(1).create();
  console.log('distWatchdog 트리거(매일 08:30) 설치 완료');
}

// keepWarm 트리거: 5분마다. 편집기에서 이 함수를 한 번만 실행(▶)하면 설치된다.
function setupKeepWarm() {
  ScriptApp.getProjectTriggers()
    .filter(t => t.getHandlerFunction() === 'keepWarm')
    .forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('keepWarm').timeBased().everyMinutes(5).create();
  console.log('keepWarm 트리거(5분마다) 설치 완료');
}

// 공지 창 경계값 자체 점검. 통과하면 'ok' 반환, 틀리면 예외.
function _testNoticeWindow() {
  [8,10,12,13,16,23,25,27,28,29,31].forEach(d => { if (!_inNoticeWindow(d)) throw new Error('창 안인데 false: ' + d); });
  [1,7,17,22].forEach(d => { if (_inNoticeWindow(d)) throw new Error('창 밖인데 true: ' + d); });
  console.log('ok');
  return 'ok';
}

// ── 카카오 알림 설치/점검 ─────────────────────────────
// 야간(23~08시)에 대기열로 미뤄진 카톡을 아침 8시에 발송하는 트리거. 편집기에서 1회 ▶실행해 설치.
// (주간에 감지된 공지는 checkAndLogAlerts가 즉시 발송하므로, 이 트리거는 야간 대기분 보충용.)
// 야간 대기분(카톡+캘린더)을 아침 8시에 발송하는 트리거 2개를 설치. 편집기에서 1회 ▶실행.
function setupKakaoTrigger() {
  ScriptApp.getProjectTriggers()
    .filter(t => ['flushKakaoPending', 'flushCalPending'].includes(t.getHandlerFunction()))
    .forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('flushKakaoPending').timeBased().atHour(8).nearMinute(10).everyDays(1).create();
  ScriptApp.newTrigger('flushCalPending').timeBased().atHour(8).nearMinute(10).everyDays(1).create();
  console.log('flushKakaoPending·flushCalPending 트리거(매일 8시) 설치 완료');
}

// ── 트리거 일괄 재설치 ────────────────────────────────
// 왜: 시간 트리거는 '만들어진 시점의 인증'으로 돈다. 코드가 새 서비스를 쓰기 시작하면(워치독의
// CalendarApp·MailApp 등) 옛 트리거는 'Authorization is required to perform that action.'으로 죽고,
// **편집기에서 재인증만 해서는 안 살아난다 — 트리거를 다시 만들어야 한다.**
// 2026-08-27 진단: 7/24부터 그 메일이 쌓이다가(8/5 refreshAllDistributions, 8/19 snapshotPrices)
// 8/26 18:50을 끝으로 전부 멎었다 → 분배캐시·시세로그·수익로그·스크리너·카톡알림이 동시에 정지.
// 위의 setup* 함수를 11번 눌러야 했던 걸 이 함수 1회 ▶실행으로 끝낸다. 재배포는 필요 없다
// (트리거는 편집기 저장본으로 돈다). 목록에 없는 핸들러는 건드리지 않고 이름만 보고한다.
// snapshotPrices는 원래 설치 함수가 없어 트리거 UI에서 손으로 만든 것이었다 → 여기 포함시켰다(장 마감 후 16시).
// keepWarm도 넣는다 — 실행 슬롯을 물던 건 자기 웹앱을 호출하던 옛 버전이고(WORKLOG 85·86),
// 지금은 시트 핸들만 깨우는 한 줄이라 가볍다. 빼두면 5분마다 인증 에러만 내므로 같이 되살린다.
const TRIGGER_PLAN = [
  ['checkDistNotices',       () => ScriptApp.newTrigger('checkDistNotices').timeBased().everyMinutes(30).create()],
  ['checkRiskAlerts',        () => ScriptApp.newTrigger('checkRiskAlerts').timeBased().atHour(19).everyDays(1).create()],   // 보유 ETF 순자산·리츠 공시(2026-12-28, 괴리율 알림 대신)
  ['keepWarm',               () => ScriptApp.newTrigger('keepWarm').timeBased().everyMinutes(5).create()],
  ['refreshAllDistributions',() => ScriptApp.newTrigger('refreshAllDistributions').timeBased().atHour(5).nearMinute(0).everyDays(1).create()],
  ['clearOldYellowCells',    () => ScriptApp.newTrigger('clearOldYellowCells').timeBased().atHour(6).nearMinute(0).everyDays(1).create()],
  ['markInputCells',         () => ScriptApp.newTrigger('markInputCells').timeBased().atHour(8).nearMinute(30).everyDays(1).create()],   // 시트 스크립트(07시대) 뒤
  ['sendMaturityAlerts',     () => ScriptApp.newTrigger('sendMaturityAlerts').timeBased().atHour(8).everyDays(1).create()],
  ['flushKakaoPending',      () => ScriptApp.newTrigger('flushKakaoPending').timeBased().atHour(8).nearMinute(10).everyDays(1).create()],
  ['distWatchdog',           () => ScriptApp.newTrigger('distWatchdog').timeBased().atHour(8).nearMinute(30).everyDays(1).create()],
  ['snapshotPortfolio',      () => SNAPSHOT_TIMES.forEach(([h, m]) => ScriptApp.newTrigger('snapshotPortfolio').timeBased().atHour(h).nearMinute(m).everyDays(1).create())],
  ['snapshotPrices',         () => ScriptApp.newTrigger('snapshotPrices').timeBased().atHour(16).everyDays(1).create()],
  ['pushTrendData',          () => ScriptApp.newTrigger('pushTrendData').timeBased().atHour(16).nearMinute(40).everyDays(1).create()],
  ['buildPerfScores',        () => ScriptApp.newTrigger('buildPerfScores').timeBased().atHour(8).nearMinute(20).everyDays(1).create()],
  ['compactPriceLog',        () => ScriptApp.newTrigger('compactPriceLog').timeBased().onWeekDay(ScriptApp.WeekDay.SUNDAY).atHour(4).create()],
  ['tabWatch',               () => ScriptApp.newTrigger('tabWatch').timeBased().everyHours(1).create()],   // 집 탭 멈춤·배터리 감시(2026-12-13) — GitHub 예약이 자주 빠져 여기로
  ['aptRefresh',             () => ScriptApp.newTrigger('aptRefresh').timeBased().atHour(7).nearMinute(40).everyDays(1).create()]   // 아파트 실거래(매일 — 새 신고 알림은 빨리, 페이지는 주 단위로 묶어 보여 줌)
];
function resetAllTriggers() {
  const known = TRIGGER_PLAN.map(p => p[0]);
  const before = ScriptApp.getProjectTriggers();
  const others = {};
  let removed = 0;
  const retired = ['flushCalPending', 'tabBatteryCheck', 'checkDeviationAlerts'];   // 쓰지 않게 된 트리거(2026-11-13 캘린더 알림 끔) — 남아 있으면 지운다
  before.forEach(t => {
    const f = t.getHandlerFunction();
    if (known.indexOf(f) >= 0 || retired.indexOf(f) >= 0) { ScriptApp.deleteTrigger(t); removed++; }
    else others[f] = (others[f] || 0) + 1;
  });
  console.log('옛 트리거 ' + removed + '개 삭제(전체 ' + before.length + '개 중)');
  // 2026-11-04: 첫 목록에 안 잡힌 트리거가 남아 20개 상한에 걸리고 ❌ 오경보가 났다 → 다시 읽어 남은 걸 지운다
  for (let k = 0; k < 3; k++) {
    const left = ScriptApp.getProjectTriggers().filter(t => known.indexOf(t.getHandlerFunction()) >= 0);
    if (!left.length) break;
    left.forEach(t => { ScriptApp.deleteTrigger(t); removed++; });
    console.log('  남아 있던 트리거 ' + left.length + '개 더 삭제');
    Utilities.sleep(1000);
  }
  const want = f => f === 'snapshotPortfolio' ? SNAPSHOT_TIMES.length : 1;
  const count = f => ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === f).length;
  TRIGGER_PLAN.forEach(p => {
    try { p[1](); console.log('  ✅ ' + p[0]); }
    catch(e) {
      // 만들기는 실패했어도 이미 깔려 있으면 도는 중이다 — 진짜 없을 때만 ❌
      if (count(p[0]) >= want(p[0])) console.log('  ✅ ' + p[0] + ' (기존 트리거 유지)');
      else console.log('  ❌ ' + p[0] + ' — ' + e);
    }
  });
  // 같은 함수가 필요 이상 깔렸으면 남는 것을 지운다(상한 20개를 아끼려고)
  TRIGGER_PLAN.filter(p => want(p[0]) === 1).forEach(p => {   // 시각이 여럿인 snapshotPortfolio 는 어느 게 남을지 몰라 건드리지 않는다
    const ts = ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === p[0]);
    ts.slice(want(p[0])).forEach(t => { ScriptApp.deleteTrigger(t); console.log('  중복 삭제: ' + p[0]); });
  });
  const names = Object.keys(others);
  if (names.length) {
    console.log('⚠ 목록 밖 트리거는 그대로 뒀다(인증이 낡았을 수 있으니 확인할 것):');
    names.forEach(f => console.log('  · ' + f + (others[f] > 1 ? ' ×' + others[f] : '')));
  }
  const after = ScriptApp.getProjectTriggers().length;
  console.log('완료 — 현재 트리거 ' + after + '개');
  return { removed: removed, total: after, untouched: others };
}

// ── 손으로 돌리는 건 이 두 개면 된다: 점검() · 수리() ──────────────
// 왜: 편집기 함수 드롭다운에 최상위 함수가 141개 뜨고 그중 손으로 돌릴 것이 17개다.
// "뭔가 이상한데 뭘 눌러야 하지"를 매번 찾는 게 일이었다(2026-08-27). 이름 둘만 기억하면 되게 묶는다.
// 기존 setup*·_diag*는 그대로 둔다 — 하나씩 따로 쓸 일이 남아 있다.
// 한글 이름을 쓴 건 드롭다운에서 눈에 띄게 하려는 것이다(이 파일에서 유일한 한글 함수명).

// 상태만 본다. 아무것도 바꾸지 않는다.
function 점검() {
  const fmt = d => Utilities.formatDate(d, 'Asia/Seoul', 'yyyy-MM-dd HH:mm');
  console.log('■ 점검 ' + fmt(new Date()));

  const byFn = {};
  ScriptApp.getProjectTriggers().forEach(t => {
    const f = t.getHandlerFunction(); byFn[f] = (byFn[f] || 0) + 1;
  });
  console.log('◆ 트리거');
  let missing = 0;
  TRIGGER_PLAN.forEach(p => {
    const n = byFn[p[0]] || 0;
    if (!n) missing++;
    console.log('  ' + (n ? '✅' : '❌ 없음') + ' ' + p[0] + (n > 1 ? ' ×' + n : ''));
    delete byFn[p[0]];
  });
  Object.keys(byFn).forEach(f => console.log('  · 계획 밖: ' + f + (byFn[f] > 1 ? ' ×' + byFn[f] : '')));
  if (missing) console.log('  → ' + missing + '개가 빠졌다. 수리() 를 실행할 것');

  // 분배캐시가 '신선'하지 않으면 화면은 그 운용사를 통째로 빈칸으로 그린다(getDistributionAll이 stale로 판정).
  const need = currentCycleKey(), ttlH = distCacheTtlSec() / 3600;
  console.log('◆ 분배캐시 — 현재 회차 ' + need + ' / 신선 기준 ' + ttlH + '시간');
  const rows = _distCacheSheet().getDataRange().getValues();
  DIST_SOURCE_IDS.forEach(s => {
    const sc = readDistCache(s, rows);
    if (!sc) { console.log('  ❌ ' + s + ' — 캐시 없음'); return; }
    const saved = sc.savedAt instanceof Date
      ? sc.savedAt
      : new Date(String(sc.savedAt).replace(' ', 'T') + ':00+09:00');
    const hrs = isNaN(saved) ? null : (Date.now() - saved.getTime()) / 3600000;
    const fresh = sc.cycleKey === need && hrs !== null && hrs < ttlH;
    console.log('  ' + (fresh ? '✅' : '⚠') + ' ' + s + ' ' + (sc.payload.items || []).length + '건 / ' + sc.cycleKey
      + ' / ' + (hrs === null ? String(sc.savedAt) : fmt(saved) + ' (' + hrs.toFixed(1) + '시간 전)')
      + (fresh ? '' : ' ← 화면에선 빈칸으로 나온다'));
  });

  const log = _getOrCreateSheet('알림로그', ['시각','운용사','종류','메시지','중요도','상태']);
  const last = log.getLastRow();
  if (last > 1) {
    const r = log.getRange(last, 1, 1, 4).getValues()[0];
    console.log('◆ 알림로그 마지막: ' + r[0] + ' | ' + r[1] + ' | ' + r[3]);
  }
}

// 고친다: 트리거 재설치 → 6개사 강제 재파싱(캐시 채우기).
// 실행이 6분을 넘으면 Apps Script가 끊으므로 5분에서 스스로 멈춘다 — 남은 건 30분 트리거가 이어 채운다.
function 수리() {
  console.log('■ 수리 시작');
  resetAllTriggers();
  console.log('◆ 6개사 강제 재파싱 (1~3분 걸린다)');
  const T0 = Date.now();
  for (let i = 0; i < DIST_SOURCE_IDS.length; i++) {
    if (Date.now() - T0 > 300000) { console.log('  ⏱ 5분 초과 — 나머지는 30분 트리거가 채운다'); break; }
    const s = DIST_SOURCE_IDS[i], t0 = Date.now();
    let n = 0, err = '';
    try { const r = getDistribution(s, true); n = ((r || {}).items || []).length; err = (r || {}).error || ''; }
    catch(e) { err = String(e); }
    console.log('  ' + (n ? '✅' : '❌') + ' ' + s + ' ' + n + '건 (' + ((Date.now() - t0) / 1000).toFixed(1) + '초)'
      + (err ? ' — ' + err : ''));
  }
  console.log('■ 수리 완료 — 점검() 으로 확인');
}

// 카카오 연동 점검: 스크립트 속성(KAKAO_REST_KEY·KAKAO_REFRESH_TOKEN) 설정 후 ▶실행 →
// 나에게 테스트 카톡 1건 발송. 카톡이 오면 연동 완료.
function testKakao() {
  const ok = sendKakaoMemo('✅ jjk 카카오 알림 연동 테스트 — 이 메시지가 오면 설정 완료');
  console.log(ok ? '발송 성공' : '발송 실패(실행 로그 확인)');
  return ok;
}

// 캘린더 연동 점검: ▶실행 → 구글 기본 캘린더에 지금 울리는 테스트 일정 1건 생성.
// 첫 실행 시 캘린더 접근 권한 허용 팝업이 뜬다(허용). 폰 구글 캘린더 앱 알림이 오면 완료.
function testCal() {
  _notifyCal(['✅ jjk 캘린더 알림 연동 테스트 — 이 일정 알림이 오면 설정 완료']);
  console.log('테스트 일정 생성 시도 완료(실행 로그·캘린더 확인)');
}

// '자산' 스프레드시트(19UsD0Tz…)의 겉모습만 읽는 진단. 아무것도 바꾸지 않는다.
// 왜: "현재가 색이 안 바뀐다 / 추세선이 안 나온다 / 분배금이 다 노랗다"(2026-09-21)를
// 고치려면 시트의 조건부서식 규칙과 수식이 지금 어떤 상태인지 봐야 하는데, 그 시트는
// 다른 구글 계정 소유라 편집기를 열 수 없다. 웹앱은 소유자 권한으로 도니 여기서 읽는다.
// ⛔ jjk 는 공개 저장소고 Actions 로그도 공개다 — 금액·티커·계좌명은 절대 찍지 않는다.
//    구조(열 이름·건수·수식 모양·색)만 남긴다.
// ── 주식상황: 새로 넣은 줄에 수식 자동 채우기 (keepWarm 이 5분마다) ─────────────────────
// 왜: 사용자가 종목을 사서 줄을 하나 넣으면 구글 시트는 위 줄의 수식을 복사해 주지 않는다 →
// 그 줄의 현재가·평가액·손익 칸이 비고, 합계가 어긋난다(2026-10-01 "줄 하나 늘리자 다 깨졌다, 매번 이럴 텐데").
// 사람이 수식을 끌어내리게 두지 않는다 — **종목 줄**(티커 모양 + 수량 있음)인데 수식이 빠진 칸은
// 같은 열의 가장 가까운 위(없으면 아래) 종목 줄 수식을 복사해 넣는다(상대참조라 행 번호가 맞게 바뀐다).
// 펀드·예금·현금(가짜 티커)·이름만 있는 줄은 사용자가 손으로 값을 넣는 줄이라 건드리지 않는다.
// dry 가 참이면 무엇을 채울지 행·열만 찍고 쓰지 않는다(공개 로그 — 값·티커는 안 찍는다).
function _fillRowFormulas(dry) {
  const pr = PropertiesService.getScriptProperties();
  if (!dry && Date.now() - Number(pr.getProperty('rowFillAt') || 0) < 5 * 60000) return 0;
  pr.setProperty('rowFillAt', String(Date.now()));
  const st = SpreadsheetApp.openById(ASSET_SHEET_ID).getSheetByName('주식상황');
  if (!st) return 0;
  const rg = st.getDataRange(), fs = rg.getFormulas(), vs = rg.getValues();
  const isStock = i => {
    const t = String(vs[i][1] || '').trim().toUpperCase();
    return i >= 4 && /^([0-9]{6}|[0-9]{4}[A-Z][0-9]|[A-Z]{1,5}(\.[A-Z])?)$/.test(t) && !/^(CASH)/.test(t) && Number(vs[i][3]) > 0;
  };
  const stock = []; vs.forEach((r, i) => { if (isStock(i)) stock.push(i); });
  // 국내(숫자 티커)와 해외(영문 티커)는 현재가 칸이 다르다 — 국내는 G열(원), 해외는 H열(달러, 예비시세→GOOGLEFINANCE).
  // 그래서 **같은 종류 줄끼리만** 비교·복사한다(2026-10-01: 처음엔 섞어서 해외 줄 G열에 국내 수식을 넣었다 — 값은 빈칸이라 해는 없었다).
  const isFx = i => /^[A-Z]/.test(String(vs[i][1] || '').trim().toUpperCase());
  const done = [];
  [stock.filter(i => !isFx(i)), stock.filter(isFx)].forEach(group => {
    if (group.length < 2) return;
    for (let c = 0; c < (fs[0] || []).length; c++) {
      const withF = group.filter(i => fs[i][c]);
      if (withF.length < group.length * 0.7) continue;   // 이 종류 줄 대부분이 수식인 열만(손입력 열은 제외)
      // ⛔ 비어 있는 칸만 채운다 — 손으로 넣은 값은 절대 덮지 않는다.
      group.filter(i => !fs[i][c] && String(vs[i][c]) === '').forEach(i => {
        let src = -1;
        for (let d = 1; d <= 60 && src < 0; d++) {
          if (withF.indexOf(i - d) >= 0) src = i - d; else if (withF.indexOf(i + d) >= 0) src = i + d;
        }
        if (src < 0) return;
        done.push((i + 1) + '행 ' + String.fromCharCode(65 + c) + '열');
        if (!dry) st.getRange(src + 1, c + 1).copyTo(st.getRange(i + 1, c + 1), SpreadsheetApp.CopyPasteType.PASTE_FORMULA, false);
      });
    }
  });
  if (done.length) {
    const msg = '주식상황 새 줄 수식 ' + (dry ? '(미리보기) ' : '') + done.length + '칸: ' + done.slice(0, 30).join(', ');
    console.log(msg);
    if (!dry) _fixLog(msg);
  } else console.log('주식상황: 수식 빠진 종목 줄 없음 (종목 줄 ' + stock.length + '개)');
  // 결과로 확인한다 — 수식이 있어도 값이 비면 소용없다. 국내는 G열, 해외는 H열 현재가가 빈 줄을 센다.
  if (!dry) SpreadsheetApp.flush();
  const dv = st.getDataRange().getDisplayValues();
  const blank = stock.filter(i => { const v = String(dv[i][isFx(i) ? 7 : 6] || '').trim(); return !v || /^#/.test(v); });
  console.log('현재가 칸: 종목 줄 ' + stock.length + '개 중 ' + (stock.length - blank.length) + '개 채워짐'
    + (blank.length ? ' · 빈 줄 ' + blank.map(i => (i + 1) + (isFx(i) ? '(해외)' : '')).join(',') + '행' : ''));
  return done.length;
}

// 주식상황에 줄을 넣거나 뺐을 때 무엇이 깨지는지 **구조만** 본다(2026-10-01 "줄 하나 늘리자 다 깨졌다").
// ⛔ 공개 로그다 — 값·티커·금액은 안 찍고, 열 문자·행 번호·수식 모양(참조만)·오류 개수만 찍는다.
function _diagSheetBreak() {
  const ss = SpreadsheetApp.openById(ASSET_SHEET_ID);
  const col = c => { let s = ''; c++; while (c) { s = String.fromCharCode(65 + (c - 1) % 26) + s; c = Math.floor((c - 1) / 26); } return s; };
  const shape = f => String(f).replace(/"[^"]*"/g, '"…"').replace(/token=[^&"]*/g, 'token=••••').slice(0, 140);
  const si = ss.getSheetByName('시세');
  if (si) {
    const f = si.getRange(1, 1).getFormula();
    console.log('시세!A1 ' + si.getRange(1, 1).getDisplayValue().slice(0, 12) + ' · 수식 ' + shape(f) + ' · 내려온 줄 ' + si.getLastRow());
  }
  const st = ss.getSheetByName('주식상황');
  const rg = st.getDataRange(), fs = rg.getFormulas(), dv = rg.getDisplayValues();
  console.log('주식상황 ' + fs.length + '행 × ' + (fs[0] || []).length + '열');
  // 티커가 있는 줄 = B열이 비지 않은 줄
  const rows = []; dv.forEach((r, i) => { if (String(r[1] || '').trim() && i >= 3) rows.push(i); });
  console.log('티커 있는 줄 ' + rows.length + '개: ' + (rows[0] + 1) + '~' + (rows[rows.length - 1] + 1) + '행');
  for (let c = 0; c < (fs[0] || []).length; c++) {
    const withF = rows.filter(i => fs[i][c]);
    if (withF.length < rows.length * 0.5) continue;           // 수식 열만 본다
    const noF = rows.filter(i => !fs[i][c]);
    const err = rows.filter(i => /^#/.test(dv[i][c]));
    if (!noF.length && !err.length) continue;
    console.log(col(c) + '열: 수식 ' + withF.length + ' · 수식없음 ' + noF.length + (noF.length ? '(' + noF.slice(0, 6).map(i => i + 1).join(',') + '행)' : '')
      + ' · 오류 ' + err.length + (err.length ? '(' + err.slice(0, 6).map(i => i + 1).join(',') + '행 ' + dv[err[0]][c] + ')' : '')
      + ' · 정상 줄 수식 예: ' + shape(fs[withF.find(i => err.indexOf(i) < 0) || withF[0]][c])
      + (err.length ? ' · 오류 줄 수식: ' + shape(fs[err[0]][c]) : ''));
  }
}

// 계좌성적표 검산 차이(총자산 − 투자원금 − 총수익)가 **어느 계좌·어느 항목**에서 나는지 찾는다. 읽기만 한다.
// 차이 = 보유원금 + 예수금 − 투자원금 − 실현손익 − 배당누적 (현재가와 무관 — 평가손익은 양쪽에서 지워진다).
// 돈이 새지 않았다면 수수료만큼만 음수여야 한다. 두 가지 대조로 원인을 가른다:
//   원가검산 = 앱 보유원금 − (매수 − 매도 + 실현손익)   → 앱의 매수평균가·수량이 거래내역과 어긋났나
//   현금검산 = 예수금 − (입금+이체 + 매도 − 매수 + 배당·이자) → 예수금 잔고가 거래내역 흐름과 어긋났나
// ⛔ Actions 로그는 공개다 — **금액·계좌명은 안 찍고** 투자원금 대비 %와 '재남#1' 같은 번호만 남긴다.
function _diagScorecard() {
  const er = fetchExchangeRate() || 1400;
  const hs = getHoldings();
  CacheService.getScriptCache().remove('liveprices_v1');   // 방금 고친 경로를 캐시 없이 본다
  const lp = getLivePrices() || {};
  const sheetT = {};
  (getSheetData().items || []).forEach(it => { const t = String(it.ticker || '').replace(/^'/, '').trim().toUpperCase();
    if (t && parseFloat(it.current)) sheetT[/^\d{1,5}$/.test(t) ? ('000000' + t).slice(-6) : t] = 1; });
  const pct = (a, b) => b ? (a / b * 100).toFixed(1) + '%' : '-';
  const seen = {};
  const tot = { dep: 0, gap: 0 };
  getAccountSummary().forEach(s => {
    const own = String(s.name || '').slice(0, 2);
    seen[own] = (seen[own] || 0) + 1;
    const mine = hs.filter(h => String(h.account_id) === String(s.account_id));
    let inv = 0, invUsd = 0;
    mine.forEach(h => { const v = (+h.avg_price || 0) * (+h.quantity || 0) * (h.currency === 'USD' ? er : 1);
                        inv += v; if (h.currency === 'USD') invUsd += v; });
    const cash = (+s.cash || 0) + (+s.cash_usd || 0) * er;
    const dep = (+s.deposit || 0) + (+s.transfer || 0) + (+s.inkind || 0);
    const real = +s.realized || 0, div = (+s.div || 0) + (+s.interest || 0);
    const gap = inv + cash - dep - real - div;
    const costChk = inv - ((+s.buy || 0) - (+s.sell || 0) + real);
    const cashChk = cash - ((+s.deposit || 0) + (+s.transfer || 0) + (+s.sell || 0) - (+s.buy || 0) + div);
    tot.dep += dep; tot.gap += gap;
    // 평가 쪽: 화면과 같은 현재가(getLivePrices)로 평가손익률과 **현재가/평단 이상치**를 본다.
    // 종목은 가린다(첫 글자+길이) — 단위 섞임(달러↔원, 1/1000)인지 판단하는 데는 비율과 통화면 충분하다.
    let val = 0, miss = 0; const odd = [], missT = [];
    mine.forEach(h => {
      const t = String(h.ticker || '').replace(/^'/, '').trim().toUpperCase();
      const p = ((lp.prices || {})[t] || {}).current;
      const avg = +h.avg_price || 0, q = +h.quantity || 0, k = h.currency === 'USD' ? er : 1;
      if (!p) { miss++; val += avg * q * k; missT.push(t.slice(0, 1) + '*' + t.length + '(' + (h.currency || '?') + (sheetT[t] ? ',시트O' : ',시트X') + ')'); return; }
      val += p * q * k;
      const r = avg ? p / avg : 0;
      if (r && (r < 0.5 || r > 2)) odd.push(t.slice(0, 1) + '*' + t.length + '(' + (h.currency || '?') + ') 현재가/평단 ' + r.toFixed(3) + ' 비중 ' + pct(avg * q * k, inv));
    });
    console.log('    평가손익률 ' + pct(val - inv, inv) + ' · 시세없음 ' + miss + '종목' + (missT.length ? ' ' + missT.join(' ') : '')
      + (odd.length ? ' · ⚠ 이상치 ' + odd.join(' / ') : ''));
    console.log(own + '#' + seen[own] + ' | 검산차이 ' + pct(gap, dep) + ' | 원가검산 ' + pct(costChk, dep)
      + ' | 현금검산 ' + pct(cashChk, dep) + ' | 보유원금 ' + pct(inv, dep) + ' (해외 ' + pct(invUsd, inv) + ')'
      + ' 예수금 ' + pct(cash, dep) + ' 실현 ' + pct(real, dep) + ' 배당 ' + pct(div, dep)
      + (s.inkind ? ' 현물이관 ' + pct(+s.inkind, dep) : '') + ' | 앱 종목 ' + mine.length + '개');
  });
  const noSum = {};
  hs.forEach(h => { if (!getAccountSummary().some(s => String(s.account_id) === String(h.account_id))) noSum[h.account_id] = 1; });
  console.log('전체 검산차이 ' + pct(tot.gap, tot.dep) + ' · 계좌요약에 없는 앱 계좌 ' + Object.keys(noSum).length + '개');
}

// 계좌 성적표의 '기준일 뒤 굴리기'(portfolio.html rollScorecard)를 서버에서 그대로 재현해 **계좌마다 무엇이 숫자를 움직였는지** 찍는다.
// ⛔ 공개 저장소의 Actions 로그로 나가므로 **금액은 찍지 않는다** — 투자원금 대비 % · 건수 · 날짜만. 아무것도 쓰지 않는다.
// 왜: 2026-10-02 "계좌성적표 수치가 매우 잘못" — 보유 종목이 새 id 로 다시 만들어지면 '전량 매도 + 새 매수'로 읽혀
// 실현손익·투자원금이 부푼다는 의심을 데이터로 확인하려고.
function _diagScoreRoll() {
  const ASOF = '2026-09-28';                       // portfolio.html SCORECARD_ASOF 와 같아야 한다
  const er = fetchExchangeRate() || 1400;
  const lp = (getLivePrices() || {}).prices || {};
  const px = t => ((lp[String(t || '').trim().toUpperCase()] || {}).current) || 0;
  const k = (v, cur, rate) => cur === 'USD' ? v * (rate || er) : v;
  const hs = getHoldings(), log = (getHoldingLog() || {}).items || [], divs = getDividends();
  const at = {}, ev = [], cnt = {};
  const C = a => cnt[a] = cnt[a] || { buy: 0, sell: 0, gone: 0, neu: 0, div: 0, realized: 0, divAmt: 0, dates: {} };
  const step = (id, acc, cur, t, qty, avg, date, kind) => {
    const p = at[id];
    at[id] = { qty, avg, acc, cur, t };
    if (date <= ASOF || kind === 'base') return;
    const pq = p ? p.qty : 0, pa = p ? p.avg : 0;
    if (qty > pq) { const cost = k(qty * avg - pq * pa, cur); if (cost > 0) { ev.push({ date, acc, amt: -cost }); C(acc).buy++; if (kind === 'new') C(acc).neu++; C(acc).dates[date] = 1; } }
    else if (qty < pq) { const pr = px(t) || pa, sold = pq - qty; ev.push({ date, acc, amt: k(sold * pr, cur) });
      C(acc).realized += k((pr - pa) * sold, cur); C(acc).sell++; if (kind === 'gone') C(acc).gone++; C(acc).dates[date] = 1; }
  };
  const srt = log.slice().sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : 0), lastOf = {};
  srt.forEach((r, i) => lastOf[r.holding_id + '|' + r.date.slice(0, 10)] = i);   // 같은 날 같은 종목 = 입력 수정 → 마지막 값만
  console.log('같은날 수정으로 합친 기록 ' + (srt.length - Object.keys(lastOf).length) + '줄');
  srt.filter((r, i) => lastOf[r.holding_id + '|' + r.date.slice(0, 10)] === i)
     .forEach(r => step(r.holding_id, r.account_id, r.currency, r.ticker, r.quantity, r.avg_price, r.date.slice(0, 10), r.kind));
  const today = Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd'), seen = {};
  hs.forEach(h => { const id = String(h.id); seen[id] = 1; const p = at[id], q = +h.quantity || 0, a = +h.avg_price || 0;
    if (p && p.qty === q && p.avg === a) return;
    step(id, String(h.account_id), h.currency, h.ticker, q, a, today, p ? '' : (log.length ? 'new' : 'base')); });
  Object.keys(at).forEach(id => { const p = at[id]; if (!seen[id] && p.qty) step(id, p.acc, p.cur, p.t, 0, p.avg, today, 'gone'); });
  // 앱(rollScorecard lateTk)과 같게: 기준일 달의 **월말 회차**(기준일 20일 넘음)는 다음 달 초 지급이라 더한다.
  const late = {};
  Object.values((getDistributionMonth(+ASOF.slice(5, 7)) || {}).sources || {}).forEach(v => (v.items || []).forEach(it => {
    const md = _mdOfSched((it.sched || {})['기준일']);   // 앱과 같게 기준일만
    if (md && md.d > 20) late[String(it.ticker || '').trim().toUpperCase()] = 1; }));
  divs.forEach(d => { const ym = d.year + '-' + String(d.month).padStart(2, '0'), amt = +d.amount || 0;
    const h = hs.find(x => String(x.id) === String(d.holding_id));
    const tk = String((h ? h.ticker : (at[d.holding_id] || {}).t) || '').trim().toUpperCase();
    if (ym < ASOF.slice(0, 7) || !amt || (ym === ASOF.slice(0, 7) && !late[tk])) return;
    const acc = h ? String(h.account_id) : at[d.holding_id] && at[d.holding_id].acc;
    if (!acc) return; const v = k(amt, d.currency, +d.rate); ev.push({ date: ym + '-01', acc, amt: v }); C(acc).div++; C(acc).divAmt += v; });
  ev.sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
  console.log('보유변동 ' + log.length + '줄 · 마지막 기록일 ' + (log.length ? log.map(r => r.date.slice(0, 10)).sort().pop() : '-') + ' · 오늘 ' + today);
  const pct = (a, b) => b ? (a / b * 100).toFixed(1) + '%' : '-';
  getAccountSummary().concat(hs.filter(h => !getAccountSummary().some(s => String(s.account_id) === String(h.account_id)))
      .map(h => ({ account_id: h.account_id, name: '(요약없음)' })).filter((x, i, a) => a.findIndex(y => String(y.account_id) === String(x.account_id)) === i))
    .forEach(s => {
      const id = String(s.account_id), c = cnt[id] || C(id);
      let cash = (+s.cash || 0) + (+s.cash_usd || 0) * er, added = 0;
      ev.filter(e => e.acc === id).forEach(e => { cash += e.amt; if (cash < 0) { added -= cash; cash = 0; } });
      // 요약 없는 새 계좌는 넣은 돈 칸이 없으니 지금 평가액을 분모로 쓴다
      const dep = (+s.deposit || 0) + (+s.transfer || 0) + (+s.inkind || 0)
        || hs.filter(h => String(h.account_id) === id).reduce((t, h) => t + k((+h.quantity || 0) * (px(h.ticker) || +h.avg_price || 0), h.currency), 0);
      console.log(String(s.name || '').slice(0, 2) + '#' + id.slice(-3) + ' | 매수 ' + c.buy + '(새종목 ' + c.neu + ') 매도 ' + c.sell + '(사라짐 ' + c.gone + ') 분배 ' + c.div
        + ' | 새로넣은돈 ' + pct(added, dep) + ' 추정실현 ' + pct(c.realized, dep) + ' 추가분배 ' + pct(c.divAmt, dep)
        + ' 예수금(굴린뒤) ' + pct(cash, dep) + ' | 변동일 ' + Object.keys(c.dates).sort().join(','));
    });
}

// 계좌성적표 '이번 주 입력이 반영됐나' 점검 — 금액은 안 찍고 건수·비율만(Actions 로그는 공개다).
// 분배금: 월별 입력 건수 + 성적표에 들어가는지(기준일 달 다음부터만 더한다).
// 기준일 계좌요약의 분배금(div) 대비 앱 입력 합계 비율로, 9월분이 요약에 이미 있는지 가늠한다.
function _diagScoreWeek() {
  const ASOF = '2026-09-28';
  const hs = getHoldings(), divs = getDividends(), sum = getAccountSummary(), log = (getHoldingLog() || {}).items || [];
  const er = fetchExchangeRate() || 1400;
  const accOf = {}, tkOf = {}; hs.forEach(h => { accOf[String(h.id)] = String(h.account_id); tkOf[String(h.id)] = String(h.ticker || '').trim().toUpperCase(); });
  log.forEach(r => { if (!tkOf[r.holding_id]) tkOf[r.holding_id] = String(r.ticker || '').trim().toUpperCase(); });
  const cyc = {};                                     // 9월 분배 종목 → '중'(기준일 20일 이하) / '말'
  Object.values((getDistributionMonth(9) || {}).sources || {}).forEach(v => (v.items || []).forEach(it => {
    const md = _mdOfSched((it.sched || {})['기준일'] || (it.sched || {})['지급일']); if (!md) return;
    const t = String(it.ticker || '').trim().toUpperCase(); if (t) cyc[t] = (cyc[t] === '말' ? '말' : (md.d <= 20 ? '중' : '말')); }));
  log.forEach(r => { if (!accOf[r.holding_id]) accOf[r.holding_id] = String(r.account_id); });
  const by = {};
  const B = a => by[a] = by[a] || { m: {}, amt: {}, wk: [] };
  divs.forEach(d => { const a = accOf[String(d.holding_id)], v = +d.amount || 0; if (!a || !v) return;
    const ym = d.year + '-' + String(d.month).padStart(2, '0'), o = B(a);
    if (ym === '2026-09') { const c = cyc[tkOf[String(d.holding_id)]] || '?'; o.c = o.c || { 중: 0, 말: 0, '?': 0 }; o.c[c]++;
      if (c === '말') o.late = (o.late || 0) + (d.currency === 'USD' ? v * (+d.rate || er) : v); }
    o.m[ym] = (o.m[ym] || 0) + 1; o.amt[ym] = (o.amt[ym] || 0) + (d.currency === 'USD' ? v * (+d.rate || er) : v); });
  log.filter(r => r.date.slice(0, 10) > ASOF).forEach(r => B(String(r.account_id)).wk.push(r.date.slice(5, 10) + ' ' + r.kind));
  Object.keys(by).forEach(a => {
    const o = by[a], s = sum.find(x => String(x.account_id) === a) || {}, sd = (+s.div || 0) + (+s.interest || 0);
    const upto = Object.keys(o.amt).filter(k => k <= '2026-09').reduce((t, k) => t + o.amt[k], 0);
    const pct = (x, y) => y ? (x / y * 100).toFixed(1) + '%' : '-';
    console.log(String(s.name || '(요약없음)').slice(0, 2) + '#' + a.slice(-3)
      + ' | 분배 입력건수 7월 ' + (o.m['2026-07'] || 0) + ' 8월 ' + (o.m['2026-08'] || 0) + ' 9월 ' + (o.m['2026-09'] || 0) + ' 10월 ' + (o.m['2026-10'] || 0)
      + ' | 9월분÷8월분 ' + pct(o.amt['2026-09'] || 0, o.amt['2026-08'] || 0)
      + ' | 앱입력(~9월)÷요약분배 ' + pct(upto, sd)
      + ' | 9월 회차 중/말/모름 ' + (o.c ? o.c['중'] + '/' + o.c['말'] + '/' + o.c['?'] : '-') + ' 9월말분÷요약분배 ' + pct(o.late || 0, sd)
      + ' | 9/29~ 보유변동 ' + (o.wk.length ? o.wk.join(', ') : '없음'));
  });
}

// 계좌 그래프의 하루하루 오르내림을 **시세 때문 / 매매(수량 변화) 때문**으로 나눠 찍는다. 금액은 안 찍고 % 만.
// 왜: 그래프는 '보유 종목 평가액'이라 팔면(현금으로 빠지면) 손실이 아닌데도 선이 떨어진다(2026-10-02 "이 그래프가 맞냐").
// arg = 계좌 이름 일부(예: '은경 키움 일반').
function _diagAccDay(arg) {
  const ss = SpreadsheetApp.openById(SHEET_ID), er = fetchExchangeRate() || 1400;
  const acc = getAccounts().find(a => String(a.name).indexOf(arg || '은경 키움 일반') >= 0);
  if (!acc) { console.log('계좌 없음: ' + arg); return; }
  const snap = {};                                                   // day → {v, slot}
  ss.getSheetByName('수익로그').getDataRange().getValues().slice(1).forEach(r => {
    if (String(r[1]) !== String(acc.name)) return;
    const d = _logDay(r[0]), sl = (r[3] === '' || r[3] == null) ? 16 : +r[3];
    if (d && (!snap[d] || sl >= snap[d].slot)) snap[d] = { v: +r[2] || 0, slot: sl };
  });
  const px = {};                                                     // day|ticker → price
  ss.getSheetByName('시세로그').getDataRange().getValues().slice(1).forEach(r => {
    const d = _logDay(r[0]), t = String(r[1] || '').trim().toUpperCase(); if (d && t && +r[2] > 0) px[d + '|' + t] = +r[2]; });
  const live = (getLivePrices() || {}).prices || {}, today = Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd');
  const price = (d, t) => px[d + '|' + t] || (d === today && live[t] && +live[t].current) || 0;
  const log = ((getHoldingLog() || {}).items || []).filter(r => String(r.account_id) === String(acc.id))
    .map(r => Object.assign({}, r, { day: r.date.slice(0, 10) })).sort((a, b) => a.date < b.date ? -1 : 1);
  const qtyAt = d => { const q = {}; log.forEach(r => { if (r.day <= d) q[r.holding_id] = { q: r.quantity, t: String(r.ticker || '').trim().toUpperCase(), usd: r.currency === 'USD' }; }); return q; };
  const days = Object.keys(snap).sort().slice(-9);
  console.log(acc.name + ' — 마지막 9개 기록일(슬롯) · 그래프 변동 = 시세 효과 + 매매 효과 + 그 밖(환율·시세 빈칸) · 전부 전날 평가액 대비 %');
  for (let i = 1; i < days.length; i++) {
    const d0 = days[i - 1], d1 = days[i], v0 = snap[d0].v, v1 = snap[d1].v, q0 = qtyAt(d0), q1 = qtyAt(d1);
    let pe = 0, te = 0, miss = 0, nNew = 0, nGone = 0, nChg = 0;
    Object.keys(Object.assign({}, q0, q1)).forEach(id => {
      const a = q0[id] || { q: 0 }, b = q1[id] || { q: 0, t: a.t, usd: a.usd }, t = b.t || a.t, k = (b.usd || a.usd) ? er : 1;
      const p0 = price(d0, t), p1 = price(d1, t);
      if (a.q !== b.q) { nChg++; if (!a.q) nNew++; if (!b.q) nGone++; }
      if (!p1 || (a.q && !p0)) { if (a.q || b.q) miss++; return; }
      if (a.q) pe += a.q * (p1 - p0) * k;
      te += (b.q - a.q) * p1 * k;
    });
    const f = x => (x >= 0 ? '+' : '') + (x / v0 * 100).toFixed(2) + '%';
    console.log(d1.slice(5) + '(' + snap[d1].slot + '시) 그래프 ' + f(v1 - v0) + ' = 시세 ' + f(pe) + ' + 매매 ' + f(te) + ' + 그 밖 ' + f(v1 - v0 - pe - te)
      + (nChg ? ' · 수량 바뀐 종목 ' + nChg + '(새 ' + nNew + '·전량 ' + nGone + ')' : '') + (miss ? ' · 시세 빈칸 ' + miss : ''));
  }
}

// 대시보드 목표 진척도가 최근 N일(arg, 기본 7) 동안 왜 움직였나 — 금액 없이(공개 로그). 2026-12-18
// ① 새로 입력된 분배금 줄(id = 입력 시각 ms): 종목·월·직전 입력 대비 배수 ② 보유변동: 수량 변화 % ③ 새 종목
function _diagGoalDelta(arg) {
  const days = parseInt(arg, 10) || 7, cut = Date.now() - days * 86400000;
  const ss = SpreadsheetApp.openById(SHEET_ID);
  const hs = getHoldings(), hOf = {};
  hs.forEach(h => { hOf[String(h.id)] = h; });
  const nm = id => { const h = hOf[String(id)]; return h ? (h.ticker + ' ' + String(h.name || '').slice(0, 18)) : '(판/삭제 ' + id + ')'; };
  const dv = ss.getSheetByName('dividends').getDataRange().getValues().slice(1).filter(r => r[0]);
  const byH = {};
  dv.forEach(r => { (byH[r[1]] = byH[r[1]] || []).push({ ym: Number(r[2]) * 100 + Number(r[3]), a: parseFloat(r[4]) || 0, id: Number(r[0]) }); });
  console.log('기간: 최근 ' + days + '일 · 오늘 환율 ' + Math.round(fetchExchangeRate() || 0));
  const fresh = dv.filter(r => Number(r[0]) >= cut).sort((a, b) => Number(a[0]) - Number(b[0]));
  console.log('① 새로 입력된 분배금 ' + fresh.length + '줄');
  fresh.forEach(r => {
    const ym = Number(r[2]) * 100 + Number(r[3]), a = parseFloat(r[4]) || 0;
    const prev = (byH[r[1]] || []).filter(x => x.ym < ym && x.a > 0).sort((x, y) => y.ym - x.ym)[0];
    console.log('  ' + Utilities.formatDate(new Date(Number(r[0])), 'Asia/Seoul', 'MM-dd HH:mm') + ' ' + nm(r[1]) + ' ' + r[2] + '-' + r[3]
      + (prev ? ' · 직전(' + prev.ym + ') 대비 x' + (a / prev.a).toFixed(2) : ' · 직전 입력 없음') + (r[5] === 'USD' ? ' (USD)' : ''));
  });
  const lg = getHoldingLog().items, last = {}, before = {};
  lg.forEach(x => { const t = new Date(x.date.replace(' ', 'T') + '+09:00').getTime(); if (t < cut) before[x.holding_id] = x.quantity; else last[x.holding_id] = x.quantity; });
  const ch = Object.keys(last).filter(id => before[id] !== last[id]);
  console.log('② 수량 바뀐 종목 ' + ch.length);
  ch.forEach(id => { const b = before[id] || 0, a = last[id]; console.log('  ' + nm(id) + ' ' + (b ? (a >= b ? '+' : '') + Math.round((a / b - 1) * 100) + '%' : '이전 기록 없음(새 종목?)') + (a === 0 ? ' (전량 매도)' : '')); });
  const nw = hs.filter(h => Number(h.id) >= cut && Number(h.quantity) > 0);
  console.log('③ 새로 추가된 보유 줄 ' + nw.length + (nw.length ? ': ' + nw.map(h => nm(h.id)).join(', ') : ''));
}

// 대시보드 총합계 그래프의 날짜별 계좌 구성을 % 로(금액 없이). 기준 = 첫 날 합계.
// arg 'YYYY-MM' 이면 그 달 전부(앞뒤 하루 포함) + 달별 마지막 기록일 합계('월' 보기 그대로). 2026-12-20
function _diagPlTotal(arg) {
  const rows = SpreadsheetApp.openById(SHEET_ID).getSheetByName('수익로그').getDataRange().getValues().slice(1);
  const by = {};                                   // day → acc → {v, slot}
  rows.forEach(r => { const d = _logDay(r[0]), n = String(r[1] || ''), sl = (r[3] === '' || r[3] == null) ? 16 : +r[3];
    if (!d || !n) return; by[d] = by[d] || {}; if (!by[d][n] || sl >= by[d][n].slot) by[d][n] = { v: +r[2] || 0, slot: sl }; });
  const all = Object.keys(by).sort(), ym = /^\d{4}-\d{2}$/.test(String(arg || '')) ? String(arg) : '';
  let days = all.slice(-6);
  if (ym) {
    const i0 = all.findIndex(d => d.slice(0, 7) === ym), i1 = all.map(d => d.slice(0, 7) === ym).lastIndexOf(true);
    days = i0 < 0 ? days : all.slice(Math.max(0, i0 - 1), i1 + 2);
    const lastOf = {}; all.forEach(d => lastOf[d.slice(0, 7)] = d);
    const ms = Object.keys(lastOf).sort(), sum = d => Object.values(by[d]).reduce((t, x) => t + x.v, 0), b0 = sum(lastOf[ms[0]]) || 1;
    // 같은 날·계좌·슬롯에 줄이 여럿이면 앱(renderPlChart)은 **첫 줄**, 위 by 는 마지막 줄을 쓴다 — 차이를 찍는다
    const seen = {};
    rows.forEach((r, i) => { const d = _logDay(r[0]); if (!d || d.slice(0, 7) !== ym) return; const sl = (r[3] === '' || r[3] == null) ? 16 : +r[3];
      const k = d + '|' + r[1] + '|' + sl; (seen[k] = seen[k] || []).push({ v: +r[2] || 0, row: i + 2, raw: typeof r[0] === 'string' ? '글자' : 'Date' }); });
    Object.keys(seen).filter(k => seen[k].length > 1).forEach(k => { const a = seen[k];
      console.log('⚠ 겹친 줄 ' + k + ' ×' + a.length + ' · 첫 줄÷마지막 줄 ' + (a[0].v / (a[a.length - 1].v || 1) * 100).toFixed(1) + '% · 행 ' + a.map(x => x.row + '(' + x.raw + ')').join(',')); });
    console.log('월 보기(달 마지막 기록일 합계 ÷ ' + ms[0] + ' %): ' + ms.map(m => m.slice(2) + '(' + lastOf[m].slice(8) + '일) ' + (sum(lastOf[m]) / b0 * 100).toFixed(0)).join(' · '));
  }
  const accs = [...new Set(days.flatMap(d => Object.keys(by[d])))];
  const base = Object.values(by[days[0]]).reduce((t, x) => t + x.v, 0);
  console.log('날짜별 계좌 값 ÷ ' + days[0] + ' 합계(%) · 빈칸=그날 기록 없음');
  console.log('계좌 | ' + days.map(d => d.slice(5)).join(' | '));
  accs.forEach(a => console.log(a + ' | ' + days.map(d => by[d][a] ? (by[d][a].v / base * 100).toFixed(1) : '·').join(' | ')));
  console.log('합계 | ' + days.map(d => (Object.values(by[d]).reduce((t, x) => t + x.v, 0) / base * 100).toFixed(1)).join(' | '));
}

// 분배금 탭의 색 현황(금액 없이): 월별칸(G~R, 각 연도 블록) 배경색별 칸 수 · D열 회차별 줄 수 · 조건부서식 규칙 목록.
function _diagDivColors() {
  const sh = SpreadsheetApp.openById(ASSET_SHEET_ID).getSheetByName('분배금');
  const rg = sh.getDataRange(), v = rg.getValues(), bg = rg.getBackgrounds(), cols = _monthCols(false, v);
  const hdr = []; for (let hr = 0; hr < 3; hr++) (v[hr] || []).forEach((x, c) => { if (/^\d{4}년$/.test(String(x).replace(/\s/g, ''))) hdr.push(String(x).trim() + '@' + c); });
  console.log('연도 블록: ' + hdr.join(', ') + ' · 행 ' + v.length);
  const byColor = {}, byCyc = {};
  for (let i = 4; i < v.length; i++) {
    const cyc = String(v[i][3] || '').trim() || '(빈)'; byCyc[cyc] = (byCyc[cyc] || 0) + 1;
    cols.forEach(c => { const k = String(bg[i][c]).toLowerCase(); const y = Math.floor(cols.indexOf(c) / 12);
      const key = (hdr[y] || '?').split('@')[0] + ' ' + k + (String(v[i][c]).trim() === '' ? ' 빈칸' : ' 값'); byColor[key] = (byColor[key] || 0) + 1; });
  }
  console.log('D열 회차별 줄: ' + JSON.stringify(byCyc));
  Object.keys(byColor).sort().forEach(k => console.log('  ' + k + ': ' + byColor[k]));
  // 올해 블록 월별 노랑(#ffff00) 칸 위치
  const yellow = [];
  for (let i = 4; i < v.length; i++) cols.forEach((c, j) => { if (String(bg[i][c]).toLowerCase() === '#ffff00') yellow.push((hdr[Math.floor(j / 12)] || '?').split('@')[0] + ' ' + (j % 12 + 1) + '월 ' + (i + 1) + '행 ' + (String(v[i][c]).trim() === '' ? '빈칸' : '값') + ' ' + String(v[i][3] || '').trim()); });
  console.log('노랑 칸 ' + yellow.length + ': ' + yellow.slice(0, 40).join(' / '));
  const rules = sh.getConditionalFormatRules();
  console.log('조건부서식 ' + rules.length + '개');
  rules.forEach((r, k) => { let cond = ''; try { const b = r.getBooleanCondition(); if (b) cond = b.getCriteriaType() + ' ' + JSON.stringify(b.getCriteriaValues()) + ' 배경 ' + b.getBackground(); } catch (e) {}
    try { if (!cond && r.getGradientCondition()) cond = '그라데이션'; } catch (e) {}
    console.log('  #' + k + ' ' + r.getRanges().map(g => g.getA1Notation()).join(',') + ' · ' + cond); });
}

// 수익로그 최근 3일의 슬롯(10·12·13·14·16)별 계좌 수 — 금액 없이. 하루 4회 기록이 실제로 찍히는지 확인용(2026-10-02).
function _diagSnapSlots() {
  const rows = SpreadsheetApp.openById(SHEET_ID).getSheetByName('수익로그').getDataRange().getValues().slice(1);
  const by = {};
  rows.forEach(r => { const d = _logDay(r[0]); if (!d) return; const sl = (r[3] === '' || r[3] == null) ? 16 : +r[3];
    by[d] = by[d] || {}; by[d][sl] = (by[d][sl] || 0) + 1; });
  Object.keys(by).sort().slice(-3).forEach(d => console.log(d + ' | ' + Object.keys(by[d]).sort((a, b) => a - b).map(k => k + '시 ' + by[d][k] + '계좌').join(' · ')));
}

// 분배금 표의 실분배율·환산분배율을 종목 하나로 재현한다(금액 없이 %·건수만). arg = 티커.
function _diagDivRate(arg) {
  // arg 없으면 **전 종목 점검** — 연환산이 2% 미만·40% 초과이거나 평단이 현재가와 크게 다르면 표시(사용자가 하나씩 찾지 않게).
  const t = String(arg || '').trim().toUpperCase(), y = new Date().getFullYear(), er = fetchExchangeRate() || 1400;
  const accs = {}; getAccounts().forEach(a => accs[String(a.id)] = a.name);
  const cm = getCostBasis(y), divs = getDividends(y), lp = (getLivePrices() || {}).prices || {};
  let shown = 0, total = 0;
  getHoldings().filter(h => !t || String(h.ticker).trim().toUpperCase() === t).forEach(h => {
    const k = v => h.currency === 'USD' ? v * er : v;
    const investKrw = k((+h.avg_price || 0) * (+h.quantity || 0));
    const ds = divs.filter(d => String(d.holding_id) === String(h.id) && +d.amount > 0);
    let tot = 0, invSum = 0, invN = 0; const ms = [];
    ds.forEach(d => { tot += k(+d.amount); ms.push(d.month); const cb = cm[h.id + '_' + d.month];
      const invM = cb ? k(+cb.cost) : investKrw; if (invM > 0) { invSum += invM; invN++; } });
    const tk = String(h.ticker).trim().toUpperCase();
    const avg = invN ? invSum / invN : investKrw, cur = +((lp[tk] || {}).current) || 0;
    if (!ms.length) return;
    total++;
    const cyc = String(h.div_cycle || '').split('|')[0], ac = /주|월/.test(cyc) ? 12 : /분기/.test(cyc) ? 4 : /반기/.test(cyc) ? 2 : 12 / ms.length;
    const ann = avg ? tot / ms.length * ac / avg * 100 : 0, pr = cur ? 100 * h.avg_price / cur : 100;
    const why = [];
    if (!(ann >= 2 && ann <= 40)) why.push('연환산 ' + ann.toFixed(1) + '%');
    if (+h.quantity > 0 && (pr < 50 || pr > 200)) why.push('평단÷현재가 ' + pr.toFixed(0) + '%');
    if (!t && !why.length) return;
    shown++;
    console.log((why.length ? '⚠ ' + why.join(' · ') + ' — ' : '') + tk + ' ' + String(h.name || '').slice(0, 14) + ' (' + cyc + ') @ ' + (accs[String(h.account_id)] || '?') + ' | 수량 ' + (+h.quantity > 0 ? '있음' : '0') + ' · 평단÷현재가 ' + (cur ? (100 * h.avg_price / cur).toFixed(0) + '%' : '-')
      + ' · 배당 입력 달 ' + ms.sort((a, b) => a - b).join(',') + ' · 분모(평균원금)÷지금원금 ' + (investKrw ? (100 * avg / investKrw).toFixed(0) + '%' : '-')
      + ' · 실분배율 ' + (avg ? (tot / avg * 100).toFixed(2) : '-') + '% · 환산(×12) ' + (avg && ms.length ? (tot / ms.length * 12 / avg * 100).toFixed(2) : '-') + '%'
      + ' · 원금월별 달 ' + Object.keys(cm).filter(x => x.indexOf(h.id + '_') === 0).map(x => x.split('_').pop()).join(','));
  });
  console.log('배당 있는 종목 ' + total + '개 중 표시 ' + shown + '개');
}

// 월별 분배금 막대가 한 달만 튈 때(2026-12-20 7월 7.39억) — 앱과 같은 식(받은 달 환율)으로 달별 합계를 내
// 중앙값 대비 배수와, 튀는 달의 큰 몫 종목(통화·저장 환율·그 종목 평소 대비 배수)을 찍는다. 금액은 찍지 않는다.
function _diagDivSpike(arg) {
  const y = +(arg || new Date().getFullYear()), er = fetchExchangeRate() || 1400;
  const hById = {}; getHoldings().forEach(h => hById[String(h.id)] = h);
  const rows = getDividends(y).filter(d => +d.amount > 0);
  // 앱(calc.js divKrw)은 줄 통화가 아니라 **종목 통화**로 환산한다 — 같게 센다
  const cur = d => (hById[String(d.holding_id)] || {}).currency || d.currency;
  const krw = d => cur(d) === 'USD' ? +d.amount * (parseFloat(d.rate) || er) : +d.amount;
  rows.filter(d => hById[String(d.holding_id)] && d.currency !== cur(d)).forEach(d => console.log('⚠ 통화 다름 — ' + hById[String(d.holding_id)].ticker + ' ' + d.month + '월 줄 ' + d.currency + ' / 종목 ' + cur(d) + ' (id ' + d.id + ')'));
  const tot = Array(12).fill(0); rows.forEach(d => tot[+d.month - 1] += krw(d));
  const nz = tot.filter(v => v > 0).sort((a, b) => a - b), med = nz.length ? nz[Math.floor(nz.length / 2)] : 1;
  console.log(y + '년 달별 합계 ÷ 중앙값: ' + tot.map((v, i) => (i + 1) + '월 ' + (v / med).toFixed(2)).join(' · '));
  rows.filter(d => cur(d) === 'USD' && d.rate !== '' && !(+d.rate > 900 && +d.rate < 2500))
    .forEach(d => console.log('⚠ 환율 이상 — ' + ((hById[String(d.holding_id)] || {}).ticker || d.holding_id) + ' ' + d.month + '월 저장 환율 ' + d.rate + ' (id ' + d.id + ')'));
  const byH = {}; rows.forEach(d => (byH[d.holding_id] = byH[d.holding_id] || []).push(+d.amount));
  tot.forEach((v, i) => {
    if (v < med * 3) return;
    rows.filter(d => +d.month === i + 1).map(d => ({ d, k: krw(d) })).sort((a, b) => b.k - a.k).slice(0, 5).forEach(({ d, k }) => {
      const h = hById[String(d.holding_id)] || {}, a = byH[d.holding_id].slice().sort((p, q) => p - q), m = a[Math.floor(a.length / 2)] || 1;
      console.log('  ' + (i + 1) + '월 몫 ' + (k / v * 100).toFixed(1) + '% — ' + (h.ticker || '?') + ' ' + String(h.name || '').slice(0, 12) + ' 행통화 ' + d.currency + '/종목통화 ' + (h.currency || '?') + ' · 환율칸 ' + (d.rate === '' ? '빈칸' : d.rate) + ' · 그 종목 중앙값 대비 ' + (+d.amount / m).toFixed(1) + '배 (id ' + d.id + ')');
    });
  });
}

// IRP 종목 가격이 제대로 들어오나 — 종목마다 앱 시세(getLivePrices)·시세로그 마지막 기록일·주식상황 G값을 나란히 찍고,
// 오늘 수익로그 16시(종가) 값이 '수량 × 시세' 합과 맞는지 %로 본다. 금액·수량은 찍지 않는다(1주 가격은 공개 정보).
function _diagIrpPrices() {
  const ss = SpreadsheetApp.openById(SHEET_ID), today = Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd');
  const live = (getLivePrices() || {}).prices || {};
  const plog = {}; (ss.getSheetByName('시세로그').getDataRange().getValues()).slice(1).forEach(r => { const t = String(r[1] || '').trim().toUpperCase(), d = _logDay(r[0]); if (t && d && (!plog[t] || d >= plog[t].d)) plog[t] = { d, p: +r[2] }; });
  const st = SpreadsheetApp.openById(ASSET_SHEET_ID).getSheetByName('주식상황').getDataRange().getValues(), sg = {};
  st.forEach(r => { const t = String(r[1] || '').replace(/^'/, '').trim().toUpperCase(); if (t) sg[t] = r[6]; });
  const snap = {}; ss.getSheetByName('수익로그').getDataRange().getValues().slice(1).forEach(r => { if (_logDay(r[0]) === today && (+r[3] || 16) === 16) snap[String(r[1])] = +r[2]; });
  const er = fetchExchangeRate() || 1400, hs = getHoldings();
  getAccounts().filter(a => /IRP/i.test(a.name)).forEach(a => {
    let sum = 0, miss = 0;
    console.log('■ ' + a.name);
    hs.filter(h => h.account_id === a.id && (+h.quantity || 0) > 0).forEach(h => {
      const t = String(h.ticker).trim().toUpperCase(), lp = live[t] || {}, pl = plog[t];
      const cur = +lp.current || 0; if (!cur) miss++; else sum += (h.currency === 'USD' ? er : 1) * cur * (+h.quantity);
      console.log('  ' + t + ' ' + String(h.name || '').slice(0, 14) + ' | 앱시세 ' + (cur || '없음') + (lp.date ? ' (' + lp.date + ')' : '')
        + ' | 시세로그 ' + (pl ? pl.d + ' ' + pl.p : '없음') + ' | 주식상황G ' + (sg[t] === undefined ? '줄없음' : sg[t]));
    });
    const sv = snap[a.name];
    console.log('  → 오늘 종가 기록 ' + (sv ? '있음, 수량×앱시세 합 대비 ' + (sum ? (sv / sum * 100).toFixed(1) + '%' : '-') : '없음') + (miss ? ' · 시세 없는 종목 ' + miss : ''));
  });
}

// 운용사 파서를 캐시 없이 한 번 돌려 **회차별 건수와 일정**을 찍는다. 아무것도 쓰지 않는다.
// 왜: 한 회차만 0건이면 캐시·화면엔 '없음'으로만 보이고 이유가 안 남는다(2026-09-28 PLUS·SOL 9월말).
// 공개 공지 데이터만 찍는다(개인 정보 없음).
// 분배캐시 시트에 그 운용사 줄이 회차별로 몇 개, 어떤 기준일이 들어 있나(지난달 표가 빌 때 먼저 본다). 금액은 안 찍는다.
function _diagDistRows(arg) {
  const rows = _distCacheSheet().getDataRange().getValues();
  (arg ? [String(arg)] : DIST_SOURCE_IDS).forEach(s => {
    const mine = rows.map((r, i) => ({ r, i })).slice(1).filter(x => x.r[0] === s).sort((a, b) => cycleRank(b.r[3]) - cycleRank(a.r[3])).slice(0, 7);
    console.log(' | ' + s);
    mine.forEach(x => { const by = {}; try { (JSON.parse(x.r[1]).items || []).forEach(it => { const k = (it.sched || {})['기준일'] || '없음'; by[k] = (by[k] || 0) + 1; }); } catch (e) { by['읽기 실패'] = 1; }
      console.log(' |   ' + x.r[3] + ' (줄 ' + (x.i + 1) + ') ' + Object.keys(by).map(k => k + '×' + by[k]).join(' ')); });
  });
}
// 겹친 회차 줄 정리(runMaint 전용, arg='plus:2026-12-말'). 가장 나중에 저장된 줄만 남긴다.
// 지울 줄에만 있는 종목·금액·일정이 하나라도 있으면 아무것도 안 지운다.
function _dropDupDistRows(arg) {
  const [source, key] = String(arg || '').split(':');
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return { success: false, error: '잠금을 못 얻음' };
  try {
    SpreadsheetApp.flush();
    const sh = _distCacheSheet();
    const at = v => v instanceof Date ? v.getTime() : new Date(String(v).replace(' ', 'T') + ':00+09:00').getTime();
    const mine = sh.getDataRange().getValues().map((r, i) => ({ r, row: i + 1 })).slice(1)
      .filter(x => x.r[0] === source && x.r[3] === key).sort((a, b) => at(b.r[2]) - at(a.r[2]));
    if (mine.length < 2) { console.log(' | 겹친 줄 없음 (' + mine.length + '줄)'); return { success: true, removed: 0 }; }
    const ids = x => JSON.parse(x.r[1]).items.map(it => JSON.stringify([it.ticker || it.name, it.amount, it.sched]));
    const keep = new Set(ids(mine[0])), drop = mine.slice(1);
    const lost = drop.filter(x => ids(x).some(k => !keep.has(k)));
    if (lost.length) return { success: false, error: '남길 줄에 없는 내용이 있어 안 지움: 줄 ' + lost.map(x => x.row).join(',') };
    drop.map(x => x.row).sort((a, b) => b - a).forEach(n => sh.deleteRow(n));
    SpreadsheetApp.flush();
    console.log(' | ' + source + ' ' + key + ': 줄 ' + mine[0].row + ' 남김 · 줄 ' + drop.map(x => x.row).sort((a, b) => a - b).join(',') + ' 삭제');
    return { success: true, removed: drop.length };
  } finally { lock.releaseLock(); }
}
function _diagDist(source) {
  const r = globalThis['fetchDist_' + (source || 'plus')]() || {};
  const by = {};
  (r.items || []).forEach(it => {
    const s = it.sched || {};
    const k = (it.cycle || '?') + ' 기준 ' + (s['기준일'] || '-') + ' 지급 ' + (s['지급일'] || '-') + ' 공시 ' + (s['공시일'] || '-');
    by[k] = (by[k] || 0) + 1;
  });
  console.log(source + ' 총 ' + (r.items || []).length + '건' + (r.error ? ' ⛔ ' + r.error : ''));
  Object.keys(by).forEach(k => console.log('  ' + k + ' — ' + by[k] + '종목'));
}

// 구글 금융이 그 티커를 아는지 시험한다. 숨긴 '추세데이터' 탭 구석에 수식을 썼다가 지운다.
// 왜: "은경 SPYI 는 오류난다"(2026-09-22). 현재가 칸이 `=GOOGLEFINANCE(B,"price")` 인데
// 구글이 모르는 종목이면 #N/A 가 된다 — 짐작 말고 실제로 물어본다.
// SEIBRO(예탁결제원) 분배금지급현황 시험(runMaint 전용). KB 사이트가 해외 접속을 막을 때(2026-10-05~, 금융권 해킹 뒤)
// 운용사 사이트 대신 쓸 예비 경로. KIND 는 구글 서버를 403 으로 막았다. arg = 운용사 이름 일부(기본 'KB'). 공개 정보만 찍는다.
function _probeSeibro(arg) {
  const who = String(arg || '케이비');   // SEIBRO 는 'KB자산운용'을 '케이비자산운용'으로 적는다
  const rows = _seibroRows(40, 40), mine = rows.filter(r => r.co.indexOf(who) >= 0 || r.nm.indexOf(who) >= 0);
  console.log(' | 전체 ' + rows.length + '건 · "' + who + '" ' + mine.length + '건');
  _seibroDistItems(who).slice(0, 20).forEach(it => console.log(' | ' + it.cycle + ' ' + it.ticker + ' ' + it.amount + '원 · ' + JSON.stringify(it.sched) + ' · ' + it.name));
  return { total: rows.length, match: mine.length };
}

function _probePrice(ticker) {
  const t = String(ticker || '').trim().toUpperCase();
  if (!/^[A-Z0-9.:-]{1,12}$/.test(t)) { console.log('티커 형식이 아님'); return { success: false }; }
  const ss = SpreadsheetApp.openById(ASSET_SHEET_ID);
  const tab = ss.getSheetByName(TREND_TAB);
  if (!tab) { console.log('추세데이터 탭 없음'); return { success: false }; }
  const row = tab.getMaxRows(), col = tab.getMaxColumns();   // 아무도 안 쓰는 구석
  const tries = [
    ['price',      '=IFERROR(GOOGLEFINANCE("' + t + '","price"),"(오류)")'],
    ['기본',        '=IFERROR(GOOGLEFINANCE("' + t + '"),"(오류)")'],
    ['NYSEARCA',   '=IFERROR(GOOGLEFINANCE("NYSEARCA:' + t + '","price"),"(오류)")'],
    ['NASDAQ',     '=IFERROR(GOOGLEFINANCE("NASDAQ:' + t + '","price"),"(오류)")'],
    ['closeyest',  '=IFERROR(GOOGLEFINANCE("' + t + '","closeyest"),"(오류)")']
  ];
  const out = {};
  tries.forEach(([name, f]) => {
    const cell = tab.getRange(row, col);
    cell.setFormula(f);
    SpreadsheetApp.flush();
    Utilities.sleep(1200);                                   // 외부 시세는 늦게 온다
    const v = cell.getValue();
    out[name] = (v === '' || v == null) ? '(빈값)' : String(v);
    cell.clearContent();
  });
  Object.keys(out).forEach(k => console.log('  ' + k + ' → ' + out[k]));
  return out;
}

// 자산 시트 탭 이름·번호(gid)만 — 금액 없음. 아이패드 버튼판의 '분배금 탭' 바로가기용(2026-12-20).
function _diagTabIds() {
  SpreadsheetApp.openById(ASSET_SHEET_ID).getSheets().forEach(s => console.log(s.getName() + ' gid=' + s.getSheetId()));
}

function _diagAssetSheet() {
  const ss = SpreadsheetApp.openById('19UsD0Tz6YL2eDoLdocL0ify8NLbUYSHaOOV-jtDqNLU');
  console.log('탭: ' + ss.getSheets().map(s => s.getName()).join(' / '));

  // ── 주식상황: 현재가 색(①)과 추세선(②) ──────────────────
  const st = ss.getSheetByName('주식상황');
  if (!st) { console.log('❌ 주식상황 탭 없음'); }
  else {
    const rng = st.getDataRange();
    const vals = rng.getValues(), fs = rng.getFormulas();
    console.log('■ 주식상황 ' + vals.length + '행 × ' + (vals[0] || []).length + '열');
    console.log('  1행: ' + (vals[0] || []).map((v, i) => i + ':' + String(v).slice(0, 10)).join(' | '));
    console.log('  2행: ' + (vals[1] || []).map((v, i) => i + ':' + String(v).slice(0, 10)).join(' | '));

    // 열별 수식 census — 값은 빼고 '모양'만(숫자는 #, 따옴표 안은 "…").
    const shape = f => String(f).replace(/"[^"]*"/g, '"…"').replace(/\d+/g, '#');
    for (let c = 0; c < (vals[0] || []).length; c++) {
      const shapes = {}; let n = 0, err = 0;
      for (let i = 2; i < fs.length; i++) {
        const f = (fs[i] || [])[c];
        if (f) { n++; const s = shape(f); shapes[s] = (shapes[s] || 0) + 1; }
        const v = String((vals[i] || [])[c] || '');
        if (/^#(N\/A|REF!|VALUE!|ERROR!|NAME\?|DIV\/0!|NUM!)/.test(v)) err++;
      }
      if (!n && !err) continue;
      console.log('  열' + c + ' 수식 ' + n + '개' + (err ? ' · 오류표시 ' + err + '개' : ''));
      Object.keys(shapes).sort((a, b) => shapes[b] - shapes[a]).slice(0, 3)
        .forEach(s => console.log('      ×' + shapes[s] + '  ' + s.slice(0, 160)));
    }

    const rules = st.getConditionalFormatRules();
    console.log('  조건부서식 ' + rules.length + '개');
    rules.forEach((r, i) => {
      const rgs = r.getRanges().map(x => x.getA1Notation()).join(',');
      const b = r.toString();
      console.log('    [' + i + '] ' + rgs.slice(0, 80) + '  ' + b.slice(0, 200));
    });

    // 추세데이터가 주식상황의 티커와 실제로 맞물리는지 — 여기가 어긋나면 추세선이 빈칸이 된다.
    const tt = ss.getSheetByName(TREND_TAB);
    if (tt) {
      const tv = tt.getDataRange().getValues();
      const keys = {};
      for (let i = 1; i < tv.length; i++) keys[String(tv[i][0]).trim().toUpperCase()] = typeof tv[i][0];
      let hit = 0, miss = 0, typeNum = 0;
      Object.keys(keys).forEach(k => { if (keys[k] === 'number') typeNum++; });
      const seen2 = {};
      for (let i = 2; i < vals.length; i++) {
        const b = vals[i][1]; if (!String(b || '').trim()) continue;
        const k = String(b).trim().toUpperCase(); if (seen2[k]) continue; seen2[k] = 1;
        (keys[k] != null ? hit++ : miss++);
      }
      console.log('  추세데이터 ' + (tv.length - 1) + '행 · 티커가 숫자로 저장된 것 ' + typeNum + '개'
        + ' · 주식상황과 맞물림 ' + hit + ' / 못 맞물림 ' + miss);
    } else console.log('  추세데이터 탭 없음');

    // AA열 전일종가 — 현재가 색(①)이 이걸 본다.
    let aaN = 0, diff = 0, same = 0;
    for (let i = 2; i < vals.length; i++) {
      const prev = parseFloat(vals[i][PREV_CLOSE_COL - 1]);
      const cur = parseFloat(vals[i][6]) || parseFloat(vals[i][7]);
      if (!(prev > 0)) continue;
      aaN++;
      if (cur > 0) (Math.abs(cur - prev) > 1e-9 ? diff++ : same++);
    }
    console.log('  AA열 전일종가 ' + aaN + '행 · 현재가와 다름 ' + diff + ' / 같음 ' + same
      + '  (다른 만큼 색이 붙어야 한다)');
  }

  // ── 분배금: 노란칸(③) ───────────────────────────────
  const y = new Date().getFullYear();
  const tab = ss.getSheetByName('분배금' + y);
  const dv = tab || ss.getSheetByName('분배금');
  if (!dv) { console.log('❌ 분배금 탭 없음'); return { success: true }; }
  const drng = dv.getDataRange();
  const dvals = drng.getValues(), dbgs = drng.getBackgrounds();
  const cols = _monthCols(!!tab, dvals);
  console.log('■ ' + dv.getName() + ' ' + dvals.length + '행 · 월별칸 열 ' + cols.length + '개 [' + cols.join(',') + ']');
  let yv = 0, ye = 0, nv = 0, ne = 0;
  const byCol = {};
  for (let i = 4; i < dvals.length; i++) {
    const bg = dbgs[i] || [];
    for (const c of cols) {
      if (c >= bg.length) continue;
      const has = String(dvals[i][c] || '').trim() !== '';
      if (_isYellow(bg[c])) {
        has ? yv++ : ye++;
        byCol[c] = (byCol[c] || 0) + 1;
      } else { has ? nv++ : ne++; }
    }
  }
  console.log('  노랑: 값있음 ' + yv + ' · 빈칸 ' + ye + '   |   그 밖: 값있음 ' + nv + ' · 빈칸 ' + ne);
  console.log('  노랑 열 분포: ' + Object.keys(byCol).map(c => c + '→' + byCol[c]).join(' '));
  // 배경색 종류(노랑만) — 두 스크립트가 서로 다른 노랑을 쓰는지 본다.
  const tone = {};
  for (let i = 4; i < dvals.length; i++) {
    const bg = dbgs[i] || [];
    for (const c of cols) if (c < bg.length && _isYellow(bg[c])) tone[bg[c]] = (tone[bg[c]] || 0) + 1;
  }
  console.log('  노랑 색값: ' + Object.keys(tone).map(k => k + '×' + tone[k]).join(' '));
  // D열 배당구분 분포 — markInputCells 가 어떤 행을 칠하는지의 근거.
  const cyc = {};
  for (let i = 4; i < dvals.length; i++) {
    const k = String(dvals[i][3] || '').replace(/\s/g, '') || '(빈칸)';
    cyc[k] = (cyc[k] || 0) + 1;
  }
  console.log('  D열 배당구분: ' + Object.keys(cyc).map(k => k + '×' + cyc[k]).join(' '));

  const tr = _getOrCreateSheet('_노란셀추적', ['셀', '최초발견']);
  console.log('  _노란셀추적 ' + Math.max(0, tr.getLastRow() - 1) + '행');
  return { success: true };
}

// ══ 자산 시트(19UsD0Tz…) 수리 ═══════════════════════════════════════
// 2026-09-21 사용자 지적 세 가지 중 둘: ① 현재가가 올랐는지 내렸는지 색이 안 나온다,
// ② 추세선이 다 안 나온다.
//
// **원인**: 추세선 L·M열이 `SPARKLINE(QUERY(IMPORTHTML(…)))` 였는데 IMPORTHTML 이 빈 값을
// 돌려준다(국내 59행 중 60칸이 오류). 현재가 G·H열에는 조건부서식이 **아예 없었다**.
//
// **고치는 방법**: 바깥에서 긁어오지 않는다. 앱이 이미 매일 16시에 `시세로그`(SHEET_ID)에
// 종가를 쌓고 있으니 그걸 자산 시트의 '추세데이터' 탭으로 옮겨, 추세선도 전일종가도 거기서 만든다.
// 외부 의존이 사라져 IMPORTHTML 처럼 조용히 죽을 일이 없다.
const ASSET_SHEET_ID = '19UsD0Tz6YL2eDoLdocL0ify8NLbUYSHaOOV-jtDqNLU';
const TREND_TAB = '추세데이터';
const TREND_DAYS = 30;                 // B~AE 30칸
const TREND_PREV_COL = TREND_DAYS + 2; // AF = 전일종가 (추세데이터 탭 안)
const PREV_CLOSE_COL = 27;             // 주식상황 AA열 — 조건부서식이 볼 수 있는 자리
const TREND_ALT_COL  = TREND_DAYS + 3; // 추세데이터 AG열 = 구글 금융이 모르는 종목의 예비 시세

// 시세로그 → 자산 시트 '추세데이터' 탭. 매일 snapshotPrices 뒤에 돈다.
// A열 티커는 **주식상황 B열에 적힌 값 그대로** 쓴다 — 그래야 VLOOKUP·FILTER 가 형(숫자/글자)까지
// 정확히 맞는다. 시세로그 쪽은 6자리 0채움이라 맞춰 찾는다.
// 시세로그의 날짜 칸 → 'yyyy-MM-dd'.
// ⚠️ 이 칸에는 **Date 와 문자열이 섞여** 있다. 그냥 String().slice(0,10) 하면
// 'Mon Aug 10' 같은 게 나와 정렬이 글자순으로 엉키고, 30일 창이 엉뚱한 날을 집는다
// (2026-09-21 추세데이터가 'Mon Jul 13~Wed Sep 16' 으로 나왔다). 어떤 꼴이든 받아낸다.
function _logDay(v) {
  if (v instanceof Date) return Utilities.formatDate(v, 'Asia/Seoul', 'yyyy-MM-dd');
  const s = String(v == null ? '' : v).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const d = new Date(s);
  return isNaN(d.getTime()) ? '' : Utilities.formatDate(d, 'Asia/Seoul', 'yyyy-MM-dd');
}

function pushTrendData() {
  const log = SpreadsheetApp.openById(SHEET_ID).getSheetByName('시세로그');
  if (!log) { console.log('시세로그 없음'); return; }
  const rows = log.getDataRange().getValues();

  const norm = t => {
    let s = String(t == null ? '' : t).trim().toUpperCase();
    if (/^\d+$/.test(s) && s.length < 6) s = ('000000' + s).slice(-6);
    return s;
  };
  const byT = {}, dateSet = {};
  for (let i = 1; i < rows.length; i++) {
    const d = _logDay(rows[i][0]);
    const t = norm(rows[i][1]);
    const p = parseFloat(rows[i][2]);
    if (!d || !t || !(p > 0)) continue;
    (byT[t] = byT[t] || {})[d] = p;      // 같은 날 중복행은 마지막 값
    dateSet[d] = true;
  }
  const dates = Object.keys(dateSet).sort().slice(-TREND_DAYS);
  if (!dates.length) { console.log('시세로그 비어 있음'); return; }
  const today = Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd');

  // ── 직전 '거래일' 찾기 ──────────────────────────────────────────
  // ⛔ 전일종가를 '어제 기록'으로 잡으면 **휴장일에 현재가와 같아진다.** 장이 안 선 날에도
  // snapshotPrices 는 매일 도는데, 시트 현재가가 안 움직이니 같은 값을 그대로 또 적기 때문이다.
  // 그러면 주식상황의 색 규칙(현재가>전일종가=빨강, <=파랑)이 **둘 다 거짓**이 되어 색이 통째로
  // 사라진다(2026-09-26 추석 연휴: 국내 59칸 전부 현재가==전일종가, 색 0개).
  // → 기준은 **직전 거래일**이어야 한다. 거래일 달력은 지수 일봉에서 한 번만 받는다
  //   (국내=코스피, 해외=S&P500 — 한국 휴장일에도 미국장은 열리므로 따로 본다).
  //   못 받으면 옛 방식으로 돈다 — 색이 안 나오는 건 불편이지만 틀린 값을 적는 것보다 낫다.
  const ymd = d => String(d).replace(/-/g, '');
  const prevTradingDay = (sym, tz) => {
    try {
      const days = _yahooDaily(sym, '3mo', tz).map(r => r.ymd).sort();
      const upto = days.filter(d => d <= ymd(today));
      return upto.length >= 2 ? upto[upto.length - 2] : '';   // 최근 거래일의 '바로 앞' 거래일
    } catch (e) { console.log('거래일 달력 실패 ' + sym + ' — ' + e); return ''; }
  };
  const prevKR = prevTradingDay('^KS11', 'Asia/Seoul');
  const prevUS = prevTradingDay('^GSPC', 'America/New_York');
  console.log('직전 거래일 — 국내 ' + (prevKR || '(못 구함)') + ' · 해외 ' + (prevUS || '(못 구함)'));

  const ss = SpreadsheetApp.openById(ASSET_SHEET_ID);
  const src = ss.getSheetByName('주식상황');
  const svals = src.getDataRange().getValues();

  const seen = {}, out = [];
  for (let i = 2; i < svals.length; i++) {
    const raw = svals[i][1];
    const key = norm(raw);
    if (!key || seen[key]) continue;     // 주식상황은 계좌별로 같은 종목을 여러 번 적는다
    seen[key] = true;
    const hist = byT[key] || {};
    const line = [String(raw)];          // 숫자로 저장되지 않게 글자로 넣는다(위 setNumberFormat 참고)
    for (let c = 0; c < TREND_DAYS; c++) {
      const d = dates[c - (TREND_DAYS - dates.length)];   // 칸이 남으면 앞쪽을 비운다
      line.push(d && hist[d] != null ? hist[d] : '');
    }
    // 전일종가 = **직전 거래일**의 기록. 그 날에 기록이 없으면 더 앞으로 간다.
    // 달력을 못 구했으면 옛 방식(오늘 것을 뺀 마지막 기록)으로 물러선다.
    const cut = /^[A-Z]/.test(key) ? prevUS : prevKR;
    let prev = '';
    for (let c = dates.length - 1; c >= 0; c--) {
      if (cut ? ymd(dates[c]) > cut : dates[c] >= today) continue;
      if (hist[dates[c]] != null) { prev = hist[dates[c]]; break; }
    }
    line.push(prev);
    line.push('');          // AG 예비 시세 — 아래에서 채운다
    out.push(line);
  }

  let tab = ss.getSheetByName(TREND_TAB);
  if (!tab) { tab = ss.insertSheet(TREND_TAB); try { tab.hideSheet(); } catch(e) {} }
  tab.clear();
  // ⚠️ A열(티커)은 **텍스트 서식**이어야 한다. setValues 는 '330590' 같은 숫자꼴 문자열을
  // **숫자로 바꿔 저장**해서, 주식상황 B열이 텍스트면 `=$B3` 비교가 조용히 어긋난다.
  // 2026-09-22: 그래서 글자가 섞인 티커(0005A0·JEPQ·PLTR…)만 추세선이 나오고
  // 숫자만인 국내 티커는 전부 빈칸이었다. 양쪽을 글자로 맞춘다.
  tab.getRange(1, 1, tab.getMaxRows(), 1).setNumberFormat('@');
  // ── 구글 금융이 모르는 해외 종목의 예비 시세 (AG열) ──────────────
  // 2026-09-22: SPYI 는 GOOGLEFINANCE 가 price·기본·NYSEARCA:·NASDAQ:·closeyest **전부 오류**다.
  // 시트의 현재가 칸은 그래서 영영 #N/A 였고, 평가액·수익률·추세선까지 줄줄이 비었다.
  // 백엔드가 해외 시세에 이미 쓰는 야후에서 받아 여기 둔다 — 시트 수식이 예비로 본다.
  const alt = {};
  out.forEach(r => {
    const t = norm(r[0]);
    if (!/^[A-Z]/.test(t)) return;                       // 해외(영문 티커)만
    try {
      const q = getStockPrice(t, 'USD');
      if (q && q.success && q.current > 0) alt[t] = q.current;
    } catch (e) { console.log('  야후 실패 ' + t + ' — ' + e); }
  });
  console.log('예비 시세(야후) ' + Object.keys(alt).length + '종목');

  const head = ['티커'].concat(dates.length < TREND_DAYS
      ? new Array(TREND_DAYS - dates.length).fill('').concat(dates) : dates).concat(['전일종가', '현재가(예비)']);
  tab.getRange(1, 1, 1, head.length).setValues([head]);
  out.forEach(r => { const t = norm(r[0]); if (alt[t] != null) r[TREND_ALT_COL - 1] = alt[t]; });
  if (out.length) tab.getRange(2, 1, out.length, head.length).setValues(out);
  // ⚠️ 전일종가는 **주식상황 안에** 도 적는다(AA열). 조건부서식은 **다른 시트를 참조할 수 없어서**
  // 추세데이터 탭을 VLOOKUP 하는 규칙은 구글이 거부한다(2026-09-21 실제로 막혔다).
  const prevByT = {};
  // ⚠️ `r[r.length-1]` 로 잡으면 안 된다 — AG(예비 시세)를 뒤에 붙이면서 전일종가가 밀려
  // AA열이 66행에서 7행으로 비었다(2026-09-22). 자리를 **번호로** 짚는다.
  out.forEach(r => { prevByT[norm(r[0])] = r[TREND_PREV_COL - 1]; });
  const col = [];
  for (let i = 2; i < svals.length; i++) {
    const key = norm(svals[i][1]);
    col.push([key && prevByT[key] != null ? prevByT[key] : '']);
  }
  if (col.length) {
    // ⚠️ getRange 는 **시트에 실제로 있는 열까지만** 잡힌다. 주식상황은 데이터가 25열이라
    // AA(27)를 바로 쓰려다 예외가 났고, keepWarm 의 따라잡기가 그 자리에서 통째로 멎었다
    // (2026-09-21: 추세선은 들어갔는데 현재가 색도 노란칸도 안 바뀌어 한참 헤맸다).
    const need = PREV_CLOSE_COL - src.getMaxColumns();
    if (need > 0) src.insertColumnsAfter(src.getMaxColumns(), need);
    src.getRange(3, PREV_CLOSE_COL, col.length, 1).setValues(col);
    src.getRange(1, PREV_CLOSE_COL).setValue('전일종가(자동)');
    try { src.hideColumns(PREV_CLOSE_COL); } catch(e) {}
    _ensurePriceColorRules(src, svals.length);   // AA를 채운 김에 그걸 보는 규칙도 세워 둔다
  }
  console.log('추세데이터: 종목 ' + out.length + '개 × 날짜 ' + dates.length + '일 (' + dates[0] + '~' + dates[dates.length - 1] + ')'
    + ' · 전일종가를 주식상황 AA열 ' + col.length + '행에 기록');
  return { tickers: out.length, days: dates.length };
}

// 주식상황의 추세선 수식(L·M)과 현재가 색(G·H 조건부서식)을 세운다. 한 번 돌리면 끝이고,
// 다시 돌려도 같은 상태가 된다(제가 만든 규칙만 골라 갈아끼운다).
// ⚠️ 기초자료 시트다 — 덮어쓰기 전에 옛 L·M 수식을 '_백업_수식' 탭에 남긴다.
function fixAssetSheet() {
  const ss = SpreadsheetApp.openById(ASSET_SHEET_ID);
  const sh = ss.getSheetByName('주식상황');
  const vals = sh.getDataRange().getValues();
  const fs = sh.getDataRange().getFormulas();
  const last = vals.length;

  // ── 옛 수식 백업 (한 번만 남긴다 — 이미 있으면 건드리지 않는다) ──
  if (!ss.getSheetByName('_백업_수식')) {
    const bk = ss.insertSheet('_백업_수식'); try { bk.hideSheet(); } catch(e) {}
    const rowsOut = [['행', 'L(30일 추세선)', 'M(5일 추세선)', '백업일시']];
    const stamp = Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd HH:mm');
    for (let i = 0; i < fs.length; i++) {
      const l = (fs[i] || [])[11] || '', m = (fs[i] || [])[12] || '';
      if (l || m) rowsOut.push([i + 1, l, m, stamp]);
    }
    bk.getRange(1, 1, rowsOut.length, 4).setValues(rowsOut);
    console.log('옛 수식 ' + (rowsOut.length - 1) + '행을 _백업_수식에 남겼다');
  } else console.log('_백업_수식 이미 있음 — 백업 건너뜀');

  // ── ② 추세선: IMPORTHTML → 추세데이터 탭 ──
  // 양쪽을 TO_TEXT 로 맞춘다 — 티커가 숫자로 저장돼 있어도 걸린다(2026-09-22).
  // ⚠️ 괄호를 문자열 이어붙이기로 맞추다 **SPARKLINE 의 옵션이 FILTER 안으로 들어가** 76칸이
  // 통째로 오류가 났다(2026-09-22). 조각을 따로 만들어 한 군데서 조립한다.
  const match = r => 'ARRAYFORMULA(TO_TEXT(' + TREND_TAB + '!$A$2:$A$500))=TO_TEXT($B' + r + ')';
  const spark = (cols, r, color) =>
    '=IFERROR(SPARKLINE(FILTER(' + TREND_TAB + '!' + cols + ',' + match(r) + ')'
    + ',{"charttype","line";"linewidth",1;"color","' + color + '"}),"")';
  let n = 0;
  for (let i = 2; i < last; i++) {
    if (!String(vals[i][1] || '').trim()) continue;        // 티커 없는 행은 그대로 둔다
    const r = i + 1;
    sh.getRange(r, 12).setFormula(spark('$B$2:$AE$500', r, '#1a73e8'));   // 30일
    sh.getRange(r, 13).setFormula(spark('$AA$2:$AE$500', r, '#ea8600'));  // 5일
    n++;
  }
  console.log('추세선 수식 ' + n + '행 교체 (L=30일, M=5일)');

  // ── ① 현재가 색: 전일 종가보다 오르면 빨강, 내리면 파랑 (한국 증시 관례) ──
  // G=원화 현재가, H=달러 현재가. 전일종가는 추세데이터 AF열(A부터 32번째).
  // ── 시세를 못 받는 해외 칸에 예비를 물린다 (현재가 H열) ──────────
  // GOOGLEFINANCE 가 먼저다 — 되면 그 값이고, 안 될 때만 추세데이터 AG열(야후)을 본다.
  // **오류로 떠 있는 칸만** 건드린다. 멀쩡한 수식은 그대로 둔다.
  let alt = 0;
  for (let i = 2; i < last; i++) {
    const t = String(vals[i][1] || '').trim();
    if (!/^[A-Za-z]/.test(t)) continue;                       // 해외만
    if (!/^#(N\/A|REF!|VALUE!|ERROR!|NAME\?|DIV\/0!|NUM!)/.test(String(vals[i][7] || ''))) continue;
    const r = i + 1;
    sh.getRange(r, 8).setFormula(
      '=IFERROR(GOOGLEFINANCE($B' + r + ',"price"),IFERROR(VLOOKUP(TO_TEXT($B' + r + '),'
      + TREND_TAB + '!$A:$AG,' + TREND_ALT_COL + ',FALSE),""))');
    alt++;
  }
  console.log('시세를 못 받던 해외 칸 ' + alt + '개에 예비 시세를 물렸다');

  const r2 = _ensurePriceColorRules(sh, last);
  return { trendRows: n, altPrices: alt, rulesKept: r2.kept, rulesAdded: r2.added };
}

// 현재가가 전일 종가보다 오르면 빨강, 내리면 파랑 (한국 증시 관례). G=원화, H=달러.
// ⛔ 조건부서식 수식은 **다른 시트를 못 본다** — 추세데이터 탭을 VLOOKUP 하려다 구글이
//    "조건부 서식 규칙은 다른 시트를 참조할 수 없습니다"로 거부했다(2026-09-21). 그래서
//    전일종가를 같은 시트 AA열에 두고 그걸 본다(pushTrendData 가 매일 채운다).
// 여러 번 돌려도 같은 상태가 된다 — 내가 넣은 것($AA3 이 든 규칙)만 골라 갈아끼운다.
function _ensurePriceColorRules(sh, last) {
  const cond = (cell, op) => '=AND(N($' + cell + '3)>0,N($AA3)>0,$' + cell + '3' + op + '$AA3)';
  const want = [
    { a1: 'G3:G' + last, f: cond('G', '>'), color: '#d32f2f' },
    { a1: 'G3:G' + last, f: cond('G', '<'), color: '#1565c0' },
    { a1: 'H3:H' + last, f: cond('H', '>'), color: '#d32f2f' },
    { a1: 'H3:H' + last, f: cond('H', '<'), color: '#1565c0' }
  ];
  const kept = sh.getConditionalFormatRules().filter(r => {      // 남의 규칙 22개는 그대로 둔다
    const b = r.getBooleanCondition();
    if (!b) return true;
    return !(b.getCriteriaValues() || []).some(v => String(v).indexOf('$AA3') >= 0);
  });
  const mine = want.map(w => SpreadsheetApp.newConditionalFormatRule()
    .whenFormulaSatisfied(w.f).setFontColor(w.color)
    .setRanges([sh.getRange(w.a1)]).build());
  sh.setConditionalFormatRules(kept.concat(mine));
  console.log('현재가 색 규칙 ' + mine.length + '개 설치 (기존 규칙 ' + kept.length + '개 유지)');
  return { kept: kept.length, added: mine.length };
}

// 설치된 트리거 전체 목록. "앱이 가끔 20~80초씩 멈춘다"를 추적할 때 편집기에서 ▶실행.
// Apps Script는 같은 계정의 실행을 한 줄로 세우는 구간이 있어, 오래 도는 시간 트리거 하나가
// 웹앱 요청을 통째로 대기시킨다(시트를 전혀 안 건드리는 요청도 같이 느려지는 게 그 증거).
// 실행 주기는 API로 못 읽으므로, 여기서 함수 이름을 확인한 뒤 실행 기록에서 소요시간을 보면 된다.
function _diagTriggers() {
  const ts = ScriptApp.getProjectTriggers();
  console.log('설치된 트리거 ' + ts.length + '개');
  const byFn = {};
  ts.forEach(t => { const f = t.getHandlerFunction(); byFn[f] = (byFn[f] || 0) + 1; });
  Object.keys(byFn).sort().forEach(f => console.log('  ' + f + (byFn[f] > 1 ? '  ×' + byFn[f] : '')));
  // 오래 도는 것으로 알려진 후보에 표시.
  // keepWarm은 뺐다 — 실행 슬롯을 물던 건 자기 웹앱을 UrlFetchApp으로 호출하던 옛 버전이고(WORKLOG 85·86),
  // 지금은 시트 핸들만 깨우는 한 줄이라 가볍다. 옛 경고를 남겨두면 멀쩡한 트리거를 범인으로 오해하게 된다.
  ['refreshAllDistributions', 'checkDistNotices', 'snapshotPrices'].forEach(f => {
    if (byFn[f]) console.log('  ⚠ ' + f + ' — 6개사 스크랩 등으로 길게 도는 후보');
  });
}

// 종목 위험 알림 진단(아무것도 안 바꾸고 상태만). 공개 로그에 남으니 종목 이름은 찍지 않는다.
function _diagRisk() {
  const p = PropertiesService.getScriptProperties();
  console.log('트리거 ' + ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === 'checkRiskAlerts').length + '개 / 마지막 성공 ' + (p.getProperty('RISK_LAST_OK') || '없음'));
  const list = _riskEtfList(), held = _riskHeld(), by = {};
  list.forEach(r => { by[String(r.itemcode).toUpperCase()] = parseFloat(r.marketSum); });
  const a = Object.keys(held).filter(t => by[t] != null).map(t => by[t]).sort((x, y) => x - y);
  console.log('ETF 목록 ' + list.length + '개 / 보유 국내 ' + Object.keys(held).length + '종목 중 ETF ' + a.length + '개');
  console.log('순자산 작은 순 5개(억): ' + a.slice(0, 5).join(', ') + ' / 알림선 ' + RISK_AUM + '억 밑 ' + a.filter(x => x < RISK_AUM).length + '개');
  console.log('공시 예약이 볼 종목(ETF 아닌 6자리 코드): ' + _riskNewStocks([], held, list).length + '개 / 기록된 종목 ' + JSON.parse(p.getProperty('RISK_STOCKS') || '[]').length + '개');
}

// 분배 공지 알림 진단: "공지 떴는데 알림이 안 왔다" 확인용. ▶실행(아무것도 안 바꾸고 상태만 출력).
// 알림이 안 오는 경로는 네 갈래뿐이라, 아래 출력이 그중 어디서 끊겼는지 한 번에 가른다.
//   ① 트리거 없음  ② 창/시간 가드에 막힘  ③ 감지됐는데 대기열에 갇힘(발송 실패)  ④ 이미 소비됨(메타가 최신)
// OCR 이 왜 됐다 안 됐다 하는지 본다. _ocrDbg 는 예전부터 실패 사유를 적고 있었는데
// 아무도 읽지 않아 버려졌다(2026-09-12). arg 로 운용사를 넘긴다(기본 ace).
// ⚠️ force=true 라 실제로 스크랩한다 — 자주 부르지 마라.
// 공지 그림 한 장을 읽은 글자 원문을 그대로 찍는다(runMaint, arg=그림 주소). 종목이 빠졌을 때 파서 탓인지 글자읽기 탓인지 가른다.
function _diagOcrText(url) {
  const t = ocrImageText(String(url || ''));
  console.log('[' + _ocrDbg + '] ' + String(t).replace(/\s+/g, ' '));
}

// 구글 열쇠 점검: 월 사용 건수와, 이 열쇠가 Vision 말고 다른 구글 API(특히 요금이 큰 Gemini)에도 먹히는지. 열쇠 값은 찍지 않는다.
function _diagGoogleKey() {
  const p = PropertiesService.getScriptProperties(), all = p.getProperties();
  console.log('월별 그림 읽기: ' + Object.keys(all).filter(k => /^ocrN_/.test(k)).sort().map(k => k.slice(5) + '=' + all[k]).join(' · '));
  console.log('구글 열쇠 모양인 속성: ' + Object.keys(all).filter(k => /^(AIza|AQ\.)/.test(all[k])).join(', '));
  const key = all.VISION_API_KEY; if (!key) { console.log('VISION_API_KEY 없음'); return; }
  [['Gemini', 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1'],
   ['번역', 'https://translation.googleapis.com/language/translate/v2/languages']].forEach(x => {
    try {
      const r = UrlFetchApp.fetch(x[1], { headers: { 'X-Goog-Api-Key': key }, muteHttpExceptions: true });
      const m = r.getContentText().match(/"reason":\s*"([A-Za-z_]+)"/g) || [];
      const why = (r.getContentText().match(/"message":\s*"([^"]+)"/) || [])[1] || '';
      console.log(x[0] + ': ' + r.getResponseCode() + ' ' + m.join(' ') + ' ' + why.replace(/\d{6,}/g, '#').slice(0, 200));
    } catch (e) { console.log(x[0] + ': 통신 오류'); }
  });
  // Vision 이 새 방식(머리에 열쇠)으로 되는지 — 빈 요청이라 읽은 건수로 안 잡힌다
  const v = UrlFetchApp.fetch('https://vision.googleapis.com/v1/images:annotate', { method: 'post', contentType: 'application/json', payload: '{"requests":[]}', headers: { 'X-Goog-Api-Key': key }, muteHttpExceptions: true });
  console.log('Vision(빈 요청): ' + v.getResponseCode());
}

function _diagOcr(source) {
  const s = String(source || 'ace').toLowerCase();
  const key = PropertiesService.getScriptProperties().getProperty('VISION_API_KEY');
  console.log('VISION_API_KEY: ' + (key ? '있음(길이 ' + key.length + ')' : '❌ 없음 — OCR 전부 실패한다'));
  _ocrDbg = '';
  const r = getDistribution(s, true);
  console.log('OCR 진단(_ocrDbg): ' + (_ocrDbg || '(비어 있음 — OCR 경로를 안 탔다)'));
  const items = (r && r.items) || [];
  console.log(s + ' 항목 ' + items.length + '건 · 파서 ' + ((r && r._source) || '?')
              + ' · 오류=' + ((r && r.error) || '없음'));
  items.slice(0, 3).forEach(it => {
    const sc = it.sched || {};
    console.log('  ' + (it.ticker || '?') + ' ' + (it.name || '') + ' | 회차=' + (it.cycle || '?')
                + ' | 공시일=' + (sc['공시일'] || '-') + ' 기준일=' + (sc['기준일'] || '-')
                + ' 지급일=' + (sc['지급일'] || '-') + (sc['_ocr'] ? '  [OCR 실측]' : '  ⚠ 계산 근사값'));
  });
  return { source: s, ocrDbg: _ocrDbg, hasKey: !!key, itemCount: items.length };
}

function _diagDistAlert() {
  const now = new Date();
  const day  = Number(Utilities.formatDate(now, 'Asia/Seoul', 'd'));
  const hour = Number(Utilities.formatDate(now, 'Asia/Seoul', 'H'));

  const trigs = ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === 'checkDistNotices');
  console.log('① 트리거: ' + (trigs.length ? trigs.length + '개' : '❌ 없음 → setupDistTriggers() 를 ▶실행할 것'));
  console.log('② 가드: 오늘 ' + day + '일 공지창=' + _inNoticeWindow(day) + ' / ' + hour + '시 09~18=' + (hour >= 9 && hour <= 18)
              + ' / 발송창 08~23=' + _kakaoWithinWindow() + '   (셋 다 true여야 알림이 나간다)');

  // 발송 함수들이 참조하는 전역이 실제로 살아 있는지. 2026-08-05~08-12 알림 전면 중단의 원인이
  // _EXEC_URL 미선언(ReferenceError)이었으므로, 같은 사고를 즉시 드러나게 여기서 확인한다.
  try { console.log('①-2 _EXEC_URL: ' + (typeof _EXEC_URL === 'string' && /^https:/.test(_EXEC_URL) ? '정상' : '❌ 값 이상: ' + _EXEC_URL)); }
  catch(e) { console.log('①-2 _EXEC_URL: ❌ 미선언 — 카톡·캘린더 발송이 둘 다 죽는다 (' + e + ')'); }

  const props = PropertiesService.getScriptProperties();
  const kq = props.getProperty('KAKAO_PENDING') || '[]';
  const cq = props.getProperty('CAL_PENDING')   || '[]';
  console.log('③ 대기열: KAKAO_PENDING=' + kq + '   CAL_PENDING=' + cq);
  console.log('   → 비어있지 않으면 감지는 됐고 발송이 실패해 갇힌 것. 카톡키='
              + (props.getProperty('KAKAO_REST_KEY') ? '있음' : '없음')
              + ' 리프레시토큰=' + (props.getProperty('KAKAO_REFRESH_TOKEN') ? '있음' : '없음'));
  try { CalendarApp.getDefaultCalendar().getName(); console.log('   캘린더 접근: 정상'); }
  catch(e) { console.log('   캘린더 접근: ❌ ' + e + '  ← 권한 미허용이면 백업 채널도 죽는다'); }

  // ④ 저장된 메타(직전 공시일) vs 지금 파싱되는 공시일 — 같으면 '이미 소비됨'이라 알림이 안 난다.
  const ms = _getOrCreateSheet('_파서메타', ['운용사','source','isOcr','itemCount','cycles','pubDate','updated']);
  const rows = ms.getLastRow() > 1 ? ms.getRange(2,1,ms.getLastRow()-1,7).getValues() : [];
  console.log('④ 저장된 메타 ' + rows.length + '행 (운용사 / 직전 공시일 / 갱신시각)');
  rows.forEach(r => console.log('   ' + String(r[0]).padEnd(6) + ' prev=' + _normPubDate(r[5]) + '  updated=' + r[6]));
  console.log('   지금 캐시로 파싱되는 공시일(force 안 씀 — 여기서 6개사 스크랩하면 오래 걸린다):');
  ['kodex','tiger','ace','rise','plus','sol','hanaro','kiwoom'].forEach(s => {
    let fp;
    try { fp = _fingerprint(s, getDistribution(s, false)); } catch(e) { console.log('   ' + s + ' 오류 ' + e); return; }
    const prev = rows.filter(r => r[0] === s)[0];
    const p = prev ? _normPubDate(prev[5]) : '(메타없음)';
    console.log('   ' + s.padEnd(6) + ' now=' + (fp.pubDate || '(빈값)') + '  prev=' + p
                + (fp.pubDate && fp.pubDate !== p ? '  ← 신규로 잡혀야 함' : '')
                + (fp.hasItems ? '' : '  ⚠ 종목 0건'));
  });

  const ls = _getOrCreateSheet('알림로그', ['시각','운용사','종류','메시지','중요도','상태']);
  const ln = ls.getLastRow();
  console.log('⑤ 알림로그 최근 5건 (' + Math.max(0, ln - 1) + '건 중)');
  if (ln > 1) {
    const n = Math.min(5, ln - 1);
    ls.getRange(ln - n + 1, 1, n, 6).getValues()
      .forEach(r => console.log('   ' + r[0] + ' | ' + r[1] + ' | ' + r[2] + ' | ' + r[3] + ' | ' + r[5]));
  }
  return 'ok';
}

// 알림이 실제로 '가는지' 확인. ▶실행하면 대기열을 진짜로 발송해 보고 채널별 성공/실패를 찍는다.
// 대기열이 비어 있으면 확인용 문구 1건을 넣어 보낸다(카톡 1통 + 캘린더 일정 1건이 실제로 온다).
// 진단만 하고 안 보내는 _diagDistAlert 와 달리 이건 **실제 발송**이다.
function _diagSendNow() {
  const props = PropertiesService.getScriptProperties();
  const before = { k: props.getProperty('KAKAO_PENDING') || '[]', c: props.getProperty('CAL_PENDING') || '[]' };
  console.log('발송 전 대기열: KAKAO=' + before.k + '  CAL=' + before.c);

  if (before.k === '[]' && before.c === '[]') {
    const probe = ['✅ 발송 점검 ' + Utilities.formatDate(new Date(), 'Asia/Seoul', 'MM-dd HH:mm')];
    props.setProperty('KAKAO_PENDING', JSON.stringify(probe));
    props.setProperty('CAL_PENDING',   JSON.stringify(probe));
    console.log('대기열이 비어 있어 점검용 1건을 넣었다.');
  }

  let k = false, c = false;
  try { k = flushKakaoPending(); } catch(e) { console.log('카톡 예외: ' + e); }
  try { c = flushCalPending();   } catch(e) { console.log('캘린더 예외: ' + e); }

  const after = { k: props.getProperty('KAKAO_PENDING') || '[]', c: props.getProperty('CAL_PENDING') || '[]' };
  console.log('카톡   : ' + (k && after.k === '[]' ? '✅ 발송됨(대기열 비움)' : '❌ 실패 — 대기열 유지: ' + after.k));
  console.log('캘린더 : ' + (c && after.c === '[]' ? '✅ 발송됨(대기열 비움)' : '❌ 실패 — 대기열 유지: ' + after.c));
  console.log(k || c ? '⇒ 최소 한 채널은 살아 있다. 실제로 카톡/캘린더에 왔는지 눈으로 확인할 것.'
                     : '⇒ 두 채널 다 죽었다. 위 예외 메시지가 원인이다.');
  return { kakao: k, calendar: c };
}

// ── 과거 USD 분배금에 '받은 달 환율' 채우기 (한 번만 돌리면 된다) ────────────
// 지금까지 dividends 시트에는 금액과 통화만 있었다. 그래서 달러로 받은 분배금이
// 볼 때마다 '오늘 환율'로 다시 계산돼, 지난 달 합계가 매일 달라졌다.
// 이 함수가 7번째 열(rate)에 그 달의 USD/KRW 종가를 채운다. 이미 값이 있는 줄과
// 원화 줄은 건드리지 않는다. 여러 번 돌려도 안전하다.
function 분배환율채우기() {
  const sheet = getSheet('dividends');
  if (sheet.getRange(1, 7).getValue() !== 'rate') sheet.getRange(1, 7).setValue('rate');
  const rows = sheet.getDataRange().getValues();
  let filled = 0, already = 0, failed = 0;
  for (let i = 1; i < rows.length; i++) {
    if (!rows[i][0] || String(rows[i][5]).toUpperCase() !== 'USD') continue;
    if (rows[i][6]) { already++; continue; }
    const rate = monthlyUsdKrw(rows[i][2], rows[i][3]);
    if (!rate) { failed++; continue; }
    sheet.getRange(i+1, 7).setValue(rate);
    filled++;
  }
  console.log('채움 ' + filled + '줄 / 이미 있던 것 ' + already + '줄 / 실패 ' + failed + '줄');
  console.log(failed ? '⇒ 실패한 줄은 화면에서 여전히 오늘 환율로 계산된다. 다시 한 번 돌려볼 것.'
                     : '⇒ 끝. 앱을 새로고침하면 지난 달 분배금이 더 이상 흔들리지 않는다.');
  return { filled: filled, already: already, failed: failed };
}

// ── 수익로그 오염 구간 진단 (편집기에서 ▶실행. 아무것도 바꾸지 않고 출력만 한다) ──
// 왜: 2026-09-12 에 대시보드 자산 그래프가 마지막에 수직 상승했다. 원인은 snapshotPortfolio 가
// 시세를 못 구하면 **평단가로 대체**하던 것(`priceMap[...] || avg`)이었다. '주식상황' 시트의
// 현재가가 네이버 개편으로 #N/A 였던 기간 동안 평가금액이 '원금'으로 기록됐다.
// (한 ISA 실측: 그래프가 실제보다 약 11% 높았다 — 평단가가 현재가보다 높아 부풀었다.)
// 폴백 자체는 고쳤지만 **이미 기록된 과거 값은 그대로 남아 있다.** 어느 날짜부터 오염인지
// 이 함수로 찾은 뒤 rebuild 범위를 정한다.
//
// 판정: 그 날 기록값이 '평단가 × 현재수량'(=원금)과 거의 같으면 오염 의심.
// ⚠️ 원금은 **현재** 평단가·수량으로 계산하므로, 과거에 수량이 달랐다면 오차가 있다.
//    정확한 경계보다 '대략 언제부터인지'를 보는 용도다.
// 일회성: IRP 2계좌를 **1/1부터 있던 것으로** 수익로그 과거 날짜를 채운다(2026-10-01 사용자 지시, WORKLOG 205).
// 왜: IRP 를 9/29 에야 앱에 넣어 누적 그래프 합계가 그날 크게 뛰었다(실제로는 전부터 있던 돈).
// 원금 구성(금액은 비공개 메모): 올해 납입 + 작년 납입 + 그 전 일시금. 로그는 올해치뿐이라
// 1/1 값 = 9/29 값 − 올해 납입, 그 사이는 날짜 비례로 잇는다(올해 납입은 수익이 아니라 넣은 돈이 늘어난 것).
// 이미 그 날짜에 행이 있으면 건드리지 않는다. 5번째 칸에 '추정(IRP소급)'을 적어 진짜 기록과 구분한다.
// ⛔ 공개 로그 — 금액·계좌명은 안 찍고 건수만.
const IRP_BACKFILL_KEY = 'irp_backfill_20261001';
function _backfillIrp() {
  const pr = PropertiesService.getScriptProperties();
  if (pr.getProperty(IRP_BACKFILL_KEY) === 'done') { console.log('이미 했다'); return; }
  const log = SpreadsheetApp.openById(SHEET_ID).getSheetByName('수익로그');
  const rows = log.getDataRange().getValues();
  const keyOf = d => d instanceof Date ? Utilities.formatDate(d, 'Asia/Seoul', 'yyyy-MM-dd') : String(d).slice(0, 10);
  const END = '2026-09-29', START = '2026-01-01', YEARLY = 9000000;
  const dates = {}, have = {}, endVal = {};
  for (let i = 1; i < rows.length; i++) {
    const k = keyOf(rows[i][0]), n = String(rows[i][1] || '');
    if (!k || !n) continue;
    dates[k] = 1; have[k + '|' + n] = 1;
    if (k === END && /IRP/i.test(n)) endVal[n] = Math.max(endVal[n] || 0, Number(rows[i][2]) || 0);
  }
  const names = Object.keys(endVal);
  if (!names.length) { console.log('9/29 IRP 행을 못 찾았다 — 중단'); return; }
  const t0 = new Date(START + 'T00:00:00+09:00').getTime(), t1 = new Date(END + 'T00:00:00+09:00').getTime();
  const out = [];
  Object.keys(dates).filter(k => k >= START && k < END).sort().forEach(k => {
    const f = (new Date(k + 'T00:00:00+09:00').getTime() - t0) / (t1 - t0);
    names.forEach(n => {
      if (have[k + '|' + n]) return;
      out.push([k, n, Math.round(endVal[n] - YEARLY * (1 - f)), 16, '추정(IRP소급)']);
    });
  });
  if (out.length) log.getRange(log.getLastRow() + 1, 1, out.length, 5).setValues(out);
  pr.setProperty(IRP_BACKFILL_KEY, 'done');
  console.log('IRP 소급: 계좌 ' + names.length + '개 × 날짜 ' + (out.length / names.length) + '일 = ' + out.length + '행 추가');
  _plTotalsPct();
}
// 그래프 합계(날짜별·계좌별 마지막 슬롯의 합)의 **전날 대비 %** 만 찍는다 — 금액은 안 찍는다.
function _plTotalsPct() {
  const rows = SpreadsheetApp.openById(SHEET_ID).getSheetByName('수익로그').getDataRange().getValues();
  const keyOf = d => d instanceof Date ? Utilities.formatDate(d, 'Asia/Seoul', 'yyyy-MM-dd') : String(d).slice(0, 10);
  const by = {};
  for (let i = 1; i < rows.length; i++) {
    const k = keyOf(rows[i][0]), n = String(rows[i][1] || ''), sl = Number(rows[i][3]) || 16;
    if (!k || !n) continue;
    by[k] = by[k] || {};
    if (!by[k][n] || sl >= by[k][n].sl) by[k][n] = { v: Number(rows[i][2]) || 0, sl: sl };
  }
  const ks = Object.keys(by).sort().slice(-8);
  let prev = 0;
  ks.forEach(k => {
    const t = Object.keys(by[k]).reduce((a, n) => a + by[k][n].v, 0);
    console.log(k + ' 계좌 ' + Object.keys(by[k]).length + '개 · 전날 대비 ' + (prev ? ((t - prev) / prev * 100).toFixed(2) + '%' : '-'));
    prev = t;
  });
}

function _diagPortfolioLog() {
  const ss = SpreadsheetApp.openById(SHEET_ID);
  const log = ss.getSheetByName('수익로그');
  if (!log) { console.log('수익로그 시트가 없다'); return; }

  const er = fetchExchangeRate() || 1450;
  const cost = {};                                   // 계좌명 → 원금(평단가 기준)
  const holdings = getHoldings();
  getAccounts().forEach(a => {
    let v = 0;
    holdings.filter(h => h.account_id === a.id).forEach(h => {
      const q = parseFloat(h.quantity) || 0, p = parseFloat(h.avg_price) || 0;
      v += String(h.currency).toUpperCase() === 'USD' ? p * q * er : p * q;
    });
    if (v > 0) cost[a.name] = v;
  });

  const rows = log.getDataRange().getValues();
  const byDate = {};                                 // 'yyyy-MM-dd' → {계좌명: 값}
  for (let i = 1; i < rows.length; i++) {
    const d = rows[i][0], n = rows[i][1], v = parseFloat(rows[i][2]) || 0;
    if (!d || !n || !v) continue;
    const key = (d instanceof Date)
      ? Utilities.formatDate(d, 'Asia/Seoul', 'yyyy-MM-dd')
      : String(d).slice(0, 10);
    if (!byDate[key]) byDate[key] = {};
    byDate[key][n] = v;                              // 같은 날 여러 슬롯이면 마지막(=확정) 값
  }

  const dates = Object.keys(byDate).sort();
  console.log('수익로그 ' + dates.length + '일치 (' + dates[0] + ' ~ ' + dates[dates.length - 1] + ')');
  console.log('환율 ' + er + ' 기준 · 최근 30일만 표시');
  console.log('─'.repeat(78));
  console.log('날짜        계좌   원금대비%  판정');

  // ⚠️ 한 계좌만 원금 근처인 날은 오염이 아니다 — 실제 평가금액이 원금을 지나갈 수 있다.
  // 시세를 못 받은 날은 **모든 계좌가 동시에** 원금이 되므로, 과반(전체의 절반 이상)일 때만 오염으로 본다.
  // (2026-09-12 1차 진단이 8/03 을 시작으로 잡았는데 실제 오염은 9/11 하루뿐이었다.)
  const badDays = {};
  dates.forEach(d => {
    const names = Object.keys(byDate[d]).filter(n => cost[n]);
    if (!names.length) return;
    const hit = names.filter(n => Math.abs((byDate[d][n] - cost[n]) / cost[n] * 100) < 0.5).length;
    if (hit >= Math.max(2, Math.ceil(names.length / 2))) badDays[d] = hit + '/' + names.length;
  });

  let firstBad = '';
  dates.slice(-30).forEach(d => {
    Object.keys(byDate[d]).sort().forEach(n => {
      const rec = byDate[d][n], c = cost[n];
      if (!c) return;
      const diff = (rec - c) / c * 100;
      const bad = !!badDays[d] && Math.abs(diff) < 0.5;
      if (bad && !firstBad) firstBad = d;
      // ⛔ 공개 로그 — 계좌명·금액은 안 찍는다(2026-09-30 찍혀서 로그를 지웠다). 계좌 번호와 원금 대비 % 만.
      const idx = Object.keys(cost).sort().indexOf(n) + 1;
      console.log(d + '  계좌#' + idx + ('      ' + diff.toFixed(2)).slice(-8) + '%  ' + (bad ? '⚠ 원금과 같음(오염)' : ''));
    });
  });
  console.log('─'.repeat(78));
  const bd = Object.keys(badDays).sort();
  console.log(bd.length
    ? '⇒ 오염된 날 ' + bd.length + '일: ' + bd.map(d => d + '(' + badDays[d] + '계좌)').join(', ')
    : '⇒ 오염된 날 없음');
  return { badDays: bd, days: dates.length, last: dates[dates.length - 1] };
}

// ── 특정 날짜 종가 조회 (복구용) ──
// 국내는 네이버 일별시세 JSON, 해외는 야후 chart. 둘 다 이미 getStockHistory 가 쓰는 엔드포인트다.
// 못 구하면 0 을 돌려준다 — 호출부가 '건너뜀'으로 처리해야지 다른 값으로 때우면 안 된다.
// 티커 → 야후 심볼. 국내는 '{6자리}.KS'.
// ⚠️ 코스닥(.KQ)은 쓰지 않는다 — 보유 종목이 전부 코스피다(2026-09-12 소유자 확인).
// 'USDKRW=X' 처럼 '=' 가 든 건 야후 심볼 그대로다.
function _yahooSymbol(ticker, currency) {
  const t = String(ticker);
  if (String(currency).toUpperCase() === 'USD' || t.indexOf('=') >= 0) return t;
  return padTicker(t, 'KRW') + '.KS';
}

// 야후 chart 에서 일별 종가를 [{ymd:'20260911', close:3935}, …] 로. 최신이 뒤.
// ⚠️ 예전엔 국내를 네이버 fchart(siseJson)로 받았는데, 네이버가 'Npay 증권'으로 개편되면서
// **헤더 행만 주고 데이터를 안 준다**(2026-09-12 실측: 70 bytes, `[['날짜','시가',…]]` 뿐).
// 그래서 국내·해외 모두 야후로 통일했다. 야후는 한국 종목을 '.KS' 로 정상 제공한다
// (실측: 330590.KS → currency KRW, LOTTE REIT, 일별 종가 정상).
function _yahooDaily(symbol, range, tz) {
  try {
    const res = UrlFetchApp.fetch(
      'https://query1.finance.yahoo.com/v8/finance/chart/' + encodeURIComponent(symbol)
      + '?interval=1d&range=' + (range || '3mo'),
      { muteHttpExceptions: true, headers: { 'User-Agent': 'Mozilla/5.0' } });
    const r = ((JSON.parse(res.getContentText()) || {}).chart || {}).result;
    if (!r || !r[0]) return [];
    const ts = r[0].timestamp || [];
    const cl = (((r[0].indicators || {}).quote || [])[0] || {}).close || [];
    const out = [];
    for (let i = 0; i < ts.length; i++) {
      if (cl[i] == null) continue;
      out.push({ ymd: Utilities.formatDate(new Date(ts[i] * 1000), tz || 'Asia/Seoul', 'yyyyMMdd'),
                 close: parseFloat(cl[i]) });
    }
    return out;
  } catch(e) { console.log('_yahooDaily ' + symbol + ' ' + e); return []; }
}

function _closeOnDate(ticker, currency, dateStr) {
  const ymd = String(dateStr).replace(/-/g, '');
  const isUsd = String(currency).toUpperCase() === 'USD';
  const rows = _yahooDaily(_yahooSymbol(ticker, currency), '3mo',
                           isUsd ? 'America/New_York' : 'Asia/Seoul');
  for (let i = rows.length - 1; i >= 0; i--) if (rows[i].ymd === ymd) return rows[i].close;
  // ⚠️ **휴장일은 그날 종가가 없다.** 2026-09-24·25 는 추석이라 한국 증시가 쉬었고(코스피·코스닥
  // 지수도 9/23 이 마지막), 그래서 rebuildPortfolioLogDay 가 국내 30종목을 전부 '종가 없음'으로
  // 보고 **전 계좌를 건너뛰어 아무것도 못 고쳤다**(2026-09-26 복구로그: '아무것도 안 썼다').
  // 겉보기엔 함수가 안 돈 것과 똑같아서 한참 헤맸다.
  // 장이 안 선 날의 평가액은 **직전 거래일 종가**가 맞다 — 그 값을 쓴다.
  // (그 종목이 아직 상장 전이면 앞선 종가도 없으므로 0 → 호출부가 그 계좌를 건너뛴다. 그대로 맞다.)
  for (let i = rows.length - 1; i >= 0; i--) if (rows[i].ymd < ymd) return rows[i].close;
  return 0;
}

// ── 수익로그 특정 날짜 복구 (편집기에서 ▶실행) ──
// 2026-09-12 사고: '주식상황' 시트 현재가가 #N/A 이던 동안 snapshotPortfolio 가 시세 대신 **평단가**로
// 평가금액을 기록했다(`priceMap[...] || avg`). 그 결과 그날 값이 '원금'이 되어 대시보드 그래프가
// 이튿날 수직 상승한 것처럼 보였다. 폴백은 고쳤지만 이미 기록된 값은 남아 있다.
//
// 이 함수는 그날의 **실제 종가**를 네이버·야후에서 받아 계좌별 평가금액을 다시 계산하고
// 수익로그의 해당 날짜 행을 교체한다.
//
// 환율도 **그날 값**을 쓴다. fetchExchangeRate 가 쓰는 야후 `USDKRW=X` 의 같은 날 종가를
// 그대로 받으므로 평소 계산과 소스가 일치한다(못 구하면 오늘 환율로 떨어지고 로그에 남긴다).
// ⚠️ 남은 한계 하나: 수량은 **지금** 보유수량을 쓴다. 그날 이후 매매가 있었다면 어긋난다.
//   종가를 하나라도 못 구한 계좌는 **건너뛴다** — 또 평단가로 때우면 같은 사고가 반복된다.
//
// 사용법: 편집기에서 아래 DATE 를 고치고 ▶실행. 되돌리려면 시트 버전기록을 쓴다.
function rebuildPortfolioLogDay(dateArg) {
  const DATE = dateArg || '2026-09-11';    // ← 복구할 날짜(runMaint 로 부를 땐 arg 로 넘긴다)
  const ss = SpreadsheetApp.openById(SHEET_ID);
  const log = ss.getSheetByName('수익로그');
  if (!log) { console.log('수익로그 없음'); return; }

  const holdings = getHoldings();
  const accounts = getAccounts();
  // 그날 환율. fetchExchangeRate 와 같은 소스(야후 USDKRW=X)의 해당일 종가를 쓴다.
  const erDay = _closeOnDate('USDKRW=X', 'USD', DATE);
  const er = erDay || fetchExchangeRate() || 1450;
  console.log('환율: ' + er + (erDay ? ' (' + DATE + ' 종가)' : ' ⚠ 그날 환율을 못 구해 오늘 값으로 대체'));

  // 필요한 티커의 그날 종가를 한 번씩만 받는다.
  const need = {};
  holdings.forEach(h => {
    const t = (h.ticker || '').toString().trim().toUpperCase();
    if (t) need[t] = String(h.currency || 'KRW').toUpperCase();
  });
  const close = {};
  Object.keys(need).forEach(t => { close[t] = _closeOnDate(t, need[t], DATE); });
  const missTickers = Object.keys(close).filter(t => !close[t]);
  console.log(DATE + ' 종가 조회: ' + (Object.keys(close).length - missTickers.length)
    + '/' + Object.keys(close).length + '건'
    + (missTickers.length ? ' · 실패: ' + missTickers.join(',') : ''));
  // holdings 티커와 close 키가 어긋나면 위 '44/44 성공'과 아래 '종가 없음'이 동시에 나온다.
  const holdTickers = {};
  holdings.forEach(h => { holdTickers[(h.ticker || '').toString().trim().toUpperCase()] = 1; });
  const orphan = Object.keys(holdTickers).filter(t => !(t in close));
  if (orphan.length) console.log('⚠ close 에 없는 holdings 티커: ' + orphan.join(', '));

  const out = [];
  accounts.forEach(acc => {
    const h = holdings.filter(x => x.account_id === acc.id);
    if (!h.length) return;
    // ⚠️ 어떤 티커가 빠졌는지 반드시 찍는다. 예전엔 개수만 찍어서 '종가 44/44건 성공'인데
    // '종가 없는 종목 7개'가 동시에 나오는 모순을 추적할 수 없었다(2026-09-12).
    let value = 0;
    const missing = [], zeroQty = [];
    h.forEach(x => {
      const t = (x.ticker || '').toString().trim().toUpperCase();
      const q = parseFloat(x.quantity) || 0;
      // 수량 0 을 **먼저** 걸러낸다. 시세를 먼저 보면 이미 판 잔여 행(티커가 빈 경우가 많다)이
      // missing 으로 잡혀 계좌 전체가 건너뛰어진다(2026-09-12).
      if (!q) { zeroQty.push(t || '(티커없음)/' + (x.name || '')); return; }
      const c = close[t] || 0;
      if (!c) { missing.push(t || '(티커없음)/' + (x.name || '')); return; }
      value += String(x.currency).toUpperCase() === 'USD' ? c * q * er : c * q;
    });
    if (zeroQty.length) console.log('  수량 0 제외: ' + acc.name + ' — ' + zeroQty.join(', '));
    if (missing.length) { console.log('  건너뜀: ' + acc.name + ' — 종가 없음: ' + missing.join(', ')); return; }
    if (value > 0) out.push([DATE, acc.name, Math.round(value), 16]);
  });

  if (!out.length) { console.log('복구할 값이 없다 — 아무것도 바꾸지 않았다.'); return; }

  // 그 날짜의 기존 행을 지우고 새로 넣는다(아래에서 위로 지워야 인덱스가 안 밀린다).
  // ⚠️ **다시 쓸 계좌의 행만** 지운다. 예전엔 그날 행을 전부 지워서, 종가를 못 구해
  // 건너뛴 계좌는 기록이 통째로 사라졌다(2026-09-12: 14행 삭제 → 4행 기록).
  const keep = {};
  out.forEach(r => { keep[r[1]] = 1; });
  const rows = log.getDataRange().getValues();
  let removed = 0;
  for (let i = rows.length - 1; i >= 1; i--) {
    const d = rows[i][0];
    const key = (d instanceof Date) ? Utilities.formatDate(d, 'Asia/Seoul', 'yyyy-MM-dd') : String(d).slice(0, 10);
    if (key === DATE && keep[rows[i][1]]) { log.deleteRow(i + 1); removed++; }
  }
  log.getRange(log.getLastRow() + 1, 1, out.length, 4).setValues(out);

  console.log('기존 ' + removed + '행 삭제 → 새로 ' + out.length + '행 기록');
  out.forEach(r => console.log('  ' + r[1] + '  ' + Math.round(r[2]).toLocaleString()));
  console.log('⇒ 끝. 앱 대시보드를 새로고침하면 그래프의 수직 상승이 사라진다.');
  return { date: DATE, written: out.length, removed: removed, missTickers: missTickers };
}

// ── 일회성 복구: SPYI 오염 (2026-09-24~) ──────────────────────────────
// 되먹임 고리는 snapshotPrices 에서 막았다(그 주석 참고). 하지만 **이미 적힌 값은 저절로 안 고쳐진다**:
//   · 시세로그 SPYI  9/24 $3,856 · 9/25~ $3,838.5  (실제는 $53 대)
//   · 수익로그 9/24·9/25  한 계좌 평가액이 두 배 넘게 부풀었다(허수)
// 그래서 대시보드 그래프가 23일→24일 약 20% 수직 상승했다.
// keepWarm 이 대신 돌려 준다. ⚠️ **한 턴에 한 단계씩만** 한다 — rebuildPortfolioLogDay 는 종목마다
// 야후를 한 번씩 부르고(45종목), 같은 턴에 pushTrendData 까지 겹치면 6분 실행 제한에 걸린다.
// 걸리면 표식이 안 찍혀 영원히 같은 자리를 되풀이한다. 단계 표식은 **그 단계가 끝난 뒤에** 찍는다.
// MAINT_ALLOW 에도 넣어 뒀다 — 표식을 지우면 언제든 다시 부를 수 있다.
// 키를 바꾸면 처음부터 다시 돈다(모든 단계가 여러 번 돌려도 같은 결과다).
// 20260924 판은 9/26 행을 '종가 없음'으로 건너뛰어 3,838.5 를 남겼다 — 그래서 한 번 더 돌린다.
// 20260926b: ②③(수익로그 재계산)이 24분 동안 아무 일도 안 했는데 **왜인지 알 방법이 없었다.**
// keepWarm 의 console.log 는 Cloud Logging 으로만 가고, 이 PC엔 그걸 볼 통로가 없다
// (GitHub 미로그인 → runMaint 불가, clasp tail-logs → GCP 프로젝트 미설정).
// → 복구가 **자기 결과를 시트에 적는다**. 드라이브로 읽을 수 있는 곳이어야 진단이 된다.
const SPYI_FIX_KEY = 'fix_spyi_20260926c';

// 복구 진행 상황을 'SHEET_ID / 복구로그' 탭에 남긴다. 로그를 볼 수 없으면 고칠 수도 없다.
function _fixLog(msg) {
  try {
    const ss = SpreadsheetApp.openById(SHEET_ID);
    let t = ss.getSheetByName('복구로그');
    if (!t) { t = ss.insertSheet('복구로그'); t.appendRow(['시각', '내용']); }
    // 새 줄은 맨 위(2행)에 — Drive 커넥터는 탭의 앞 몇 줄만 보여 줘서, 끝에 붙이면 최신 로그를 못 읽는다(2026-10-23)
    t.insertRowBefore(2);
    t.getRange(2, 1, 1, 2).setValues([[Utilities.formatDate(new Date(), 'Asia/Seoul', 'MM-dd HH:mm:ss'), String(msg).slice(0, 900)]]);
  } catch (e) {}
  console.log(msg);
}
function _fixSpyiPoison() {
  const pr = PropertiesService.getScriptProperties();
  const at = pr.getProperty(SPYI_FIX_KEY) || '';
  if (at === 'done') return;

  if (!at) {                                  // ① 시세로그의 SPYI 값을 그날 실제 종가로
    const log = SpreadsheetApp.openById(SHEET_ID).getSheetByName('시세로그');
    if (!log) { console.log('시세로그 없음'); return; }
    const rows = log.getDataRange().getValues();
    let fixed = 0, left = 0;
    for (let i = 1; i < rows.length; i++) {
      if (String(rows[i][1]).trim().toUpperCase() !== 'SPYI') continue;
      const d = _logDay(rows[i][0]);
      if (!d || d < '2026-09-24') continue;
      // 오늘 날짜는 아직 종가가 없다. 그땐 현재가로 채운다 — 72배 틀린 값을 그대로 두는 것보다 낫다.
      // (첫 판은 그냥 넘어가게 해 뒀다가 9/26 행에 3,838.5 가 남았다.)
      const c = _closeOnDate('SPYI', 'USD', d) || ((getStockPrice('SPYI', 'USD') || {}).current || 0);
      if (!(c > 0)) { console.log('  SPYI ' + d + ' 시세를 못 구해 그대로 둔다'); left++; continue; }
      log.getRange(i + 1, 3).setValue(c);
      console.log('  SPYI ' + d + ': ' + rows[i][2] + ' → ' + c);
      fixed++;
    }
    _fixLog('① 시세로그 SPYI ' + fixed + '행 정정' + (left ? ' (' + left + '행은 종가 없음)' : ''));
    pr.setProperty(SPYI_FIX_KEY, 'log');
    return;
  }
  // ②③ 수익로그는 시트가 아니라 야후 종가로 다시 계산한다(rebuildPortfolioLogDay 가 그렇게 돈다).
  // ⚠️ **결과를 반드시 남긴다.** 이 함수는 계좌에 종가 없는 종목이 하나라도 있으면 그 계좌를
  // 건너뛰고, 전부 건너뛰면 '복구할 값이 없다'로 조용히 끝난다 — 겉보기엔 안 돈 것과 똑같다.
  const step = (at === 'log') ? ['2026-09-24', '0924'] : ['2026-09-25', '0925'];
  if (at === 'log' || at === '0924') {
    _fixLog((at === 'log' ? '②' : '③') + ' ' + step[0] + ' 수익로그 복구 시작');
    try {
      const r = rebuildPortfolioLogDay(step[0]);
      _fixLog('   결과: ' + (r ? '기록 ' + r.written + '행 · 삭제 ' + r.removed + '행'
                                 + (r.missTickers && r.missTickers.length ? ' · 종가 못 구한 티커: ' + r.missTickers.join(',') : '')
                             : '아무것도 안 썼다(전 계좌 건너뜀)'));
    } catch (e) {
      _fixLog('   ⚠ 실패: ' + e);
      return;                      // 표식을 안 올린다 → 다음 턴에 다시 시도
    }
    pr.setProperty(SPYI_FIX_KEY, step[1]);
    return;
  }

  // ④ 주식상황의 SPYI 현재가 수식을 뒤집는다.
  // 원래는 `IFERROR(GOOGLEFINANCE(B,"price"), VLOOKUP('추세데이터'…))` 인데, 구글 금융이 SPYI 를
  // **오류 없이 엉뚱한 값(3,838.5)으로** 내놓아 예비 가지가 영영 안 쓰였다. 순서를 바꿔 우리가
  // 야후에서 받아 둔 예비 시세를 먼저 보게 한다. 예비가 비면 그때 구글 금융으로 간다.
  // ⚠️ SPYI **한 종목만** 바꾼다. 나머지 해외 종목은 지금 값이 맞고, 구글 금융이 더 최신이다.
  //    다른 종목이 같은 증상을 보이면 여기에 티커를 더하면 된다.
  const ssrc = SpreadsheetApp.openById(ASSET_SHEET_ID).getSheetByName('주식상황');
  const svals = ssrc.getDataRange().getValues();
  let swapped = 0;
  for (let i = 2; i < svals.length; i++) {
    if (String(svals[i][1]).trim().toUpperCase() !== 'SPYI') continue;
    const row = i + 1;
    ssrc.getRange(row, 8).setFormula(
      '=IFERROR(VLOOKUP(TO_TEXT($B' + row + "),'추세데이터'!$A:$AG,33,FALSE),IFERROR(GOOGLEFINANCE($B"
      + row + ',"price"),""))');
    swapped++;
  }
  _fixLog('④ 주식상황 SPYI 현재가 수식 ' + swapped + '칸을 예비시세 우선으로 바꿈');

  // 자산 시트(추세데이터 예비시세 · 주식상황 현재가)도 오늘 다시 만들게 한다.
  // 오늘 몫은 이미 끝난 것으로 표시돼 있어, 지우지 않으면 내일까지 3,838.5 가 그대로 보인다.
  pr.deleteProperty('assetDone');
  pr.setProperty(SPYI_FIX_KEY, 'done');
  _fixLog('④ SPYI 복구 끝. 다음 keepWarm 에서 자산 시트가 다시 채워진다.');
}

// ── 새 계좌 칸 넣기 (2026-09-29, IRP 두 계좌) ──
// 원본은 비공개 시트 하나(첫 탭): [칸이름, 티커, 종목명, 수량, 평단가, 수동현재가, 앱계좌명].
// 금액을 maint 인자로 넘기면 공개 저장소의 Actions 로그에 남으므로 **시트 ID만** 받는다.
// 주식상황 '아버지' 칸 아래 빈 줄에 칸을 만든다. 서식·수식은 아버지 첫 줄(A:N)을 복사한다.
//  - 수동현재가가 있는 줄(펀드·예금·채권·현금)은 G 에 값을 박는다 → getLivePrices 시트 폴백이 그 값을 쓴다.
//  - 같은 칸이 이미 있으면 새로 만들지 않고, 그 칸의 같은 티커 줄의 수량·평단·수동현재가만 고친다.
//  - 앱: 계좌가 없으면 만들고, 그 계좌에 없는 티커만 종목으로 넣는다.
// 수량 칸이 'DEL' 인 줄은 시트·앱에서 지운다(없는 종목을 넣었을 때).
// 인자 끝에 ':dry' 를 붙이면 쓰지 않고 계획만 로그로 보여 준다.
function importSheetBlocks(arg) {
  const dry = /:dry$/.test(arg || '');
  const srcId = (arg || '').replace(/:dry$/, '');
  const src = SpreadsheetApp.openById(srcId).getSheets()[0].getDataRange().getValues().slice(1)
    .filter(r => r[0] && r[2]);
  const ws = SpreadsheetApp.openById('19UsD0Tz6YL2eDoLdocL0ify8NLbUYSHaOOV-jtDqNLU').getSheetByName('주식상황');
  const all = ws.getDataRange().getValues();
  const norm = s => String(s).replace(/\s+/g, ' ').trim();
  const labelRow = {};                       // 칸이름 → 첫 줄(1부터)
  all.forEach((r, i) => { if (r[0]) labelRow[norm(r[0])] = i + 1; });
  const blockEnd = start => { let e = start; while (e < all.length && !all[e][0] && (all[e][1] || all[e][2])) e++; return e; };
  const tmpl = labelRow['아버지'];
  if (!tmpl) throw new Error('주식상황에 아버지 칸이 없다');
  let next = blockEnd(tmpl) + 1;             // 아버지 칸 다음 줄(1부터)
  const groups = [];
  src.forEach(r => { const g = groups.find(x => x.label === norm(r[0])); g ? g.rows.push(r) : groups.push({ label: norm(r[0]), app: norm(r[6]), rows: [r] }); });
  const tick = t => { t = String(t || '').trim(); return /^\d{1,5}$/.test(t) ? ('000000' + t).slice(-6) : t; };
  groups.forEach(g => {
    if (labelRow[g.label]) {                 // 이미 있다 → 수량·평단·수동현재가만 고친다
      const s = labelRow[g.label], e = blockEnd(s), del = [];
      g.rows.forEach(r => {
        for (let i = s; i <= e; i++) {
          if (tick(all[i - 1][1]) !== tick(r[1])) continue;
          if (String(r[3]).trim() === 'DEL') { if (i !== s) del.push(i); continue; }   // 수량 칸 'DEL' = 그 줄을 지운다(칸 첫 줄은 안 지운다)
          console.log('고침 ' + g.label + ' 줄 ' + i);
          if (!dry) { ws.getRange(i, 4, 1, 2).setValues([[r[3], r[4]]]); if (r[5] !== '') ws.getRange(i, 7, 1, 2).setValues([[r[5], '']]); }
        }
      });
      del.sort((x, y) => y - x).forEach(i => { console.log('지움 ' + g.label + ' 줄 ' + i); if (!dry) ws.deleteRow(i); });
      return;
    }
    const n = g.rows.length, s = next;
    // A:F(칸이름·티커·종목명·수량·평단)만 본다. L·M 추세선 수식은 빈 줄에도 미리 깔려 있다(2026-09-29 확인).
    const blank = ws.getRange(s, 1, n, 6).getValues().every(r => r.every(v => v === ''));
    if (!blank) throw new Error(g.label + ': ' + s + '~' + (s + n - 1) + '줄이 비어 있지 않다 — 멈춘다');
    console.log('새 칸 ' + g.label + ': ' + s + '~' + (s + n - 1) + '줄, ' + n + '종목');
    if (!dry) {
      g.rows.forEach((r, k) => {
        const row = s + k;
        ws.getRange(tmpl, 1, 1, 14).copyTo(ws.getRange(row, 1, 1, 14));
        ws.getRange(row, 1, 1, 6).setValues([[k ? '' : g.label, "'" + tick(r[1]), r[2], r[3], r[4], '']]);
        if (r[5] !== '') ws.getRange(row, 7, 1, 2).setValues([[r[5], '']]);
        ws.getRange(row, 10).setFormula('=I' + row + '/sum($I$' + s + ':$I$' + (s + n - 1) + ')');
      });
      if (n > 1) ws.getRange(s, 1, n, 1).merge();
    }
    labelRow[g.label] = s; next = s + n;
  });
  // 앱 계좌·종목
  groups.forEach(g => {
    if (!g.app) return;
    let acc = getAccounts().find(a => norm(a.name) === g.app);
    if (!acc) { console.log('앱 계좌 만듦: ' + g.label); if (!dry) acc = { id: addAccount({ name: g.app, type: 'IRP' }).id }; }
    let added = 0;
    const have = acc ? getHoldings().filter(h => String(h.account_id) === String(acc.id)).map(h => tick(h.ticker)) : [];
    g.rows.forEach(r => {
      if (String(r[3]).trim() === 'DEL') {
        if (!acc) return;
        getHoldings().filter(h => String(h.account_id) === String(acc.id) && tick(h.ticker) === tick(r[1]))
          .forEach(h => { console.log('앱 종목 지움: ' + g.label); if (!dry) deleteHolding(h.id); });
        return;
      }
      if (have.indexOf(tick(r[1])) !== -1) return;
      added++;
      if (!dry) addHolding({ account_id: acc.id, ticker: tick(r[1]), name: r[2], avg_price: r[4], quantity: r[3], currency: 'KRW', div_cycle: '' });
    });
    console.log('앱 종목 ' + g.label + ': ' + added + '개 넣음');
  });
  if (!dry) { try { CacheService.getScriptCache().remove('sheetData_v1'); } catch (e) {} }
  return { dry, groups: groups.map(g => ({ label: g.label, rows: g.rows.length })) };
}

// ── IRP 펀드 현재가(기준가) 자동 채우기 ─────────────────────────────
// 펀드는 시세가 없어 주식상황 G열(현재가)을 손으로 적어야 했다. FunETF 가 클래스별 일일 기준가를
// 공개 API 로 준다(2026-09-29 확인 — 9/23 기준가가 증권사 잔고 평가액/좌수와 소수점까지 같다).
// 그래서 하루 한 번 받아 G열(현재가)을 고친다. 줄마다 적는 방식이 둘이다:
//   · 수량 1(D=1, E=원금, G=평가액) — 사용자가 이렇게 적는다(2026-09-29). 좌수를 몰라도 되도록
//     G 를 '어제 기준가 대비 오늘 기준가' 비율만큼 늘리거나 줄인다. 처음 본 날은 기준만 남긴다.
//     입금으로 평가액이 바뀌면 G 만 새로 적으면 거기서부터 다시 따라간다.
//   · 좌수(D=좌수) — G 에 1좌 값(기준가/1000)을 그대로 쓴다.
// 디폴트옵션 적극투자형 TDF1 은 미래에셋전략배분TDF2050 종류O 100% 라 그 기준가를 쓴다
// (미래에셋증권 DC·IRP 투자가이드 2025.10).
// 새 펀드를 넣으려면 여기에 '시트 티커: FunETF 펀드코드'를 한 줄 더한다
// (funetf.co.kr/product/fund/view/<코드> 의 클래스 목록에서 계좌에 맞는 클래스를 고른다).
// 클래스는 9/23 증권사 잔고의 평가액/좌수와 그날 기준가가 소수점까지 같은 것으로 골랐다.
const FUND_NAV = {
  'F-EMP2050':  'K55105D32763',  // 재남 · 삼성글로벌EMP적격TDF2050 Cpe(퇴직연금)
  'F-DOTDF1':   'K55301DW2175',  // 재남 · 미래에셋전략배분적격TDF2050 종류O(디폴트옵션)
  'F-BU112':    'K55105BU1120',  // 은경 · 삼성미국S&P500인덱스UH Cpe(퇴직연금)
  'F-HANHWA':   'K55237BU5569',  // 은경 · 한화천연자원 P-E(퇴직연금)
  'F-C8386':    'K55301C83862',  // 은경 · 미래에셋유럽블루칩인덱스 C-P2E(퇴직연금)
  'F-SCHRODER': 'K55230BT8043',  // 은경 · 키움슈로더이머징위너스 C-CPe(퇴직연금)
  'F-TDF2035':  'K55301BU6139',  // 은경 · 미래에셋전략배분적격TDF2035 C-P2e(퇴직연금)
};

function _fundNav(code) {
  const res = UrlFetchApp.fetch('https://www.funetf.co.kr/api/public/product/view/fundnav?fundCd=' + code + '&schNavMode=T', {
    headers: { 'X-Requested-With': 'XMLHttpRequest', 'Referer': 'https://www.funetf.co.kr/product/fund/view/' + code },
    muteHttpExceptions: true,
  });
  if (res.getResponseCode() !== 200) throw new Error(code + ' HTTP ' + res.getResponseCode());
  const rows = JSON.parse(res.getContentText());
  if (!rows.length || !(rows[0].gijunGa > 0)) throw new Error(code + ' 기준가 없음');
  return { ymd: rows[0].gijunYmd, nav: rows[0].gijunGa };
}

// arg 'dry' 면 쓰지 않고 로그만 남긴다. 공개 로그에는 날짜·기준가만 남긴다(좌수·금액은 안 쓴다).
// arg: 'code:yyyymmdd:기준가,…' (fund_nav.yml 이 FunETF 에서 받아 넘긴다 — Apps Script 는 403 으로 막힘).
// 끝에 ':dry' 를 붙이면 쓰지 않는다. 같은 기준일은 두 번 반영하지 않는다(워크플로 재시도·재실행에 안전).
function updateFundNav(arg) {
  const dry = /:dry$/.test(arg || '') || arg === 'dry';
  const given = {};
  String(arg || '').replace(/:dry$/, '').split(',').forEach(x => {
    const p = x.trim().split(':');
    if (p.length === 3 && Number(p[2]) > 0) given[p[0]] = { ymd: p[1], nav: Number(p[2]) };
  });
  const pr = PropertiesService.getScriptProperties();
  const last = JSON.parse(pr.getProperty('fundNavLast') || '{}');   // 펀드코드 → 직전에 반영한 기준가
  const lastYmd = JSON.parse(pr.getProperty('fundNavYmd') || '{}'); // 펀드코드 → 그 기준일
  const ws = SpreadsheetApp.openById(ASSET_SHEET_ID).getSheetByName('주식상황');
  const vals = ws.getRange(1, 2, ws.getLastRow(), 6).getValues();    // B~G
  const navs = {};
  let n = 0;
  vals.forEach((r, i) => {
    const code = FUND_NAV[String(r[0]).trim()];
    if (!code) return;
    if (!navs[code]) navs[code] = given[code] || (Utilities.sleep(500), _fundNav(code));
    if (lastYmd[code] === navs[code].ymd) { console.log(r[0] + ' 줄 ' + (i + 1) + ': ' + navs[code].ymd + ' 이미 반영'); return; }
    const nav = navs[code].nav, qty = Number(r[2]), cur = Number(r[5]);
    let g;
    if (qty === 1) {
      if (!(cur > 0)) { console.log(r[0] + ' 줄 ' + (i + 1) + ': G가 비어 건너뜀'); return; }
      if (!last[code]) { console.log(r[0] + ' 줄 ' + (i + 1) + ': 기준 ' + navs[code].ymd + ' ' + nav + ' (첫날 — 값은 그대로)'); return; }
      g = Math.round(cur * nav / last[code]);
    } else {
      g = nav / 1000;
    }
    console.log(r[0] + ' 줄 ' + (i + 1) + ': ' + navs[code].ymd + ' 기준가 ' + nav + (last[code] ? ' (직전 ' + last[code] + ')' : ''));
    if (!dry) ws.getRange(i + 1, 7).setValue(g);
    n++;
  });
  Object.keys(navs).forEach(c => { last[c] = navs[c].nav; lastYmd[c] = navs[c].ymd; });
  if (!dry) {
    pr.setProperty('fundNavLast', JSON.stringify(last));
    pr.setProperty('fundNavYmd', JSON.stringify(lastYmd));
    pr.setProperty('fundNavApplied', Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd'));
    try { CacheService.getScriptCache().remove('sheetData_v1'); } catch (e) {}
  }
  return { dry, rows: n };
}

// 한 번 쓰는 정리: IRP 칸의 빈 티커·어긋난 현재가를 원본 시트대로 고치고, 앱 종목을 시트 칸과 맞춘다.
// 원본(Drive) 열: [칸이름, 종목명에 든 글자, 티커, G값]. G값이 'COPYUP' 이면 윗줄 G 수식을 복사하고,
// 'FE' 면 그 줄 E 를 가리키는 수식(=E줄)을 넣는다. 금액은 원본 시트에만 있고 공개 로그엔 줄 번호만 남긴다.
// arg: '<원본ID>' 또는 '<원본ID>:dry'
// 웹앱이 버전 200개 상한으로 새 배포를 못 받아 maint 로 못 부른다 → keepWarm(저장된 코드)에서 한 번만 돈다.
// 펀드 기준가 기준점(10시 updateFundNav)보다 먼저 돌아야 해서 같은 keepWarm 안에서 앞에 둔다.
function _fixIrpOnce() {
  const pr = PropertiesService.getScriptProperties();
  if (pr.getProperty('irpFix0929') === 'done') return;
  fixIrpRows('16GE12cHugoKBk190cAtxVeIxsI3emotMgveM1WuR7eM');
  pr.setProperty('irpFix0929', 'done');
  _fixLog('IRP 칸 정리 완료 (2026-09-29 원본)');
}

// 이미 판 종목을 앱에 수량 0 으로 등록한다(maint) — 판 뒤에 받은 분배금을 넣을 자리가 필요할 때(2026-11-29 재남 IRP 테슬라채권혼합).
// 원본은 비공개 시트 [앱계좌명, 티커, 종목명, 통화, 배당주기]. 그 계좌에 같은 티커가 있으면 건너뛴다. 로그엔 티커만.
function _addSoldHoldings(srcId) {
  const src = SpreadsheetApp.openById(srcId).getSheets()[0].getDataRange().getValues().slice(1).filter(r => r[0] && r[1]);
  const accs = getAccounts(), hs = getHoldings();
  src.forEach(r => {
    const acc = accs.find(a => String(a.name).trim() === String(r[0]).trim());
    const t = String(r[1]).trim().toUpperCase();
    if (!acc) { console.log(t + ' 계좌 이름 못 찾음'); return; }
    if (hs.some(h => String(h.account_id) === String(acc.id) && String(h.ticker).trim().toUpperCase() === t)) { console.log(t + ' 이미 있음 — 건너뜀'); return; }
    addHolding({ account_id: acc.id, ticker: t, name: String(r[2]).trim(), avg_price: 0, quantity: 0, currency: String(r[3] || 'KRW').toUpperCase(), div_cycle: String(r[4] || '') });
    console.log(t + ' 수량 0 으로 등록');
  });
}

// 분배금을 대신 넣을 때 쓴다(maint). 금액을 공개 로그·저장소에 남기지 않으려고, 값은 드라이브의
// 비공개 시트([티커, 연, 월, 금액, 통화] 행)에서 읽고 로그에는 티커·연월만 찍는다.
// 티커로 보유 종목을 찾는다(판 종목도 수량 0 으로 남아 있어 찾힌다). 같은 티커가 여러 계좌면 멈춘다.
function importDividends(srcId) {
  const src = SpreadsheetApp.openById(srcId).getSheets()[0].getDataRange().getValues().slice(1).filter(r => r[0]);
  const hs = getHoldings();
  src.forEach(r => {
    const t = String(r[0]).trim().toUpperCase();
    // 6번째 칸에 보유 id 가 있으면 그걸로 정한다(같은 종목을 여러 계좌가 가질 때 — 2026-11-29 RISE 200위클리 3계좌)
    const m = r[5] ? hs.filter(h => String(h.id) === String(r[5]).trim()) : hs.filter(h => String(h.ticker).trim().toUpperCase() === t);
    if (m.length !== 1) throw new Error(t + ' 보유 종목이 ' + m.length + '개라 어느 계좌인지 모른다');
    const res = saveDividend({ holding_id: m[0].id, year: Number(r[1]), month: Number(r[2]), amount: Number(r[3]), currency: String(r[4] || 'KRW').toUpperCase() });
    console.log(t + ' ' + r[1] + '-' + r[2] + (res.updated ? ' 고침' : ' 넣음'));
  });
  return { rows: src.length };
}

// 분배금 탭 월별칸을 D열 배당구분(월중/월말)에 따라 색칠하는 조건부서식(2026-10-02 복구).
// 10/1 fixDivSheetIrp 가 사용자의 월중/월말 색 규칙까지 통째로 지웠다(범위 하나만 걸려도 규칙 전체 삭제).
// 원래 색값은 남은 기록이 없어 앱 화면과 같은 계열로 다시 만든다: 월중 = 연한 청록, 월말 = 연한 보라.
// D열을 보고 칠하므로 줄을 더해도 따라간다. 값이 든 칸만 칠한다(빈 칸의 '입력할 곳' 노랑은 그대로 보인다).
// 여러 번 돌려도 같다 — 이 함수가 만든 규칙(수식에 $D)을 지우고 다시 넣는다.
const DIV_CYC_COLORS = { 월중: '#d0f0ee', 월말: '#e6dcf7', 분기배당: '#d9f2d9', 반기배당: '#fdf0cc' };   // 분기·반기는 2026-10-02 추가 요청(앱 표와 같은 초록·노랑 계열)
function restoreDivCycleColors() {
  const sh = SpreadsheetApp.openById(ASSET_SHEET_ID).getSheetByName('분배금');
  const v = sh.getDataRange().getValues(), last = sh.getLastRow();
  const starts = []; for (let hr = 0; hr < 3; hr++) (v[hr] || []).forEach((x, c) => { if (/^\d{4}년$/.test(String(x).replace(/\s/g, ''))) starts.push(c + 1); });
  const mine = r => { try { const b = r.getBooleanCondition(); return b && b.getCriteriaType() === SpreadsheetApp.BooleanCriteria.CUSTOM_FORMULA && /\$D5="(월중|월말|분기배당|반기배당)"/.test(b.getCriteriaValues()[0]); } catch (e) { return false; } };
  // D열(배당구분) 글자 색 규칙: 원래 사용자 규칙 2개(빨강·청록)가 10/1 규칙 재설정 때 조건이 'NUMBER_EQUAL_TO 0' 으로
  // 깨져 아무 칸에도 안 맞았다(2026-10-02 "월중 월말 표기 부분 색이 안 변해"). 깨진 둘을 지우고 글자 일치 규칙으로 다시 넣는다.
  const brokenD = r => { try { const b = r.getBooleanCondition(); return b && b.getCriteriaType() === SpreadsheetApp.BooleanCriteria.NUMBER_EQUAL_TO
    && r.getRanges().every(g => g.getColumn() === 4 && g.getNumColumns() === 1); } catch (e) { return false; } };
  const mineD = r => { try { const b = r.getBooleanCondition(); return b && b.getCriteriaType() === SpreadsheetApp.BooleanCriteria.TEXT_EQUAL_TO
    && r.getRanges().every(g => g.getColumn() === 4 && g.getNumColumns() === 1); } catch (e) { return false; } };
  const rules = sh.getConditionalFormatRules().filter(r => !mine(r) && !brokenD(r) && !mineD(r));
  const added = [];
  // D열 글자칸도 숫자칸과 **같은 색**(2026-10-02 사용자: 빨강이 너무 진하다 · 왼쪽 월중 글자에 오른쪽 숫자칸 색을 맞추자)
  Object.keys(DIV_CYC_COLORS).forEach(cyc => {
    rules.push(SpreadsheetApp.newConditionalFormatRule().whenTextEqualTo(cyc).setBackground(DIV_CYC_COLORS[cyc])
      .setRanges([sh.getRange(5, 4, last - 4, 1)]).build());
    added.push('D5:D' + last + ' ' + cyc);
  });
  starts.forEach(c => {
    const a1 = sh.getRange(5, c).getA1Notation().replace(/\d+$/, '');
    Object.keys(DIV_CYC_COLORS).forEach(cyc => {
      rules.push(SpreadsheetApp.newConditionalFormatRule()
        .whenFormulaSatisfied('=AND(' + a1 + '5<>"",$D5="' + cyc + '")')
        .setBackground(DIV_CYC_COLORS[cyc]).setRanges([sh.getRange(5, c, last - 4, 12)]).build());
      added.push(sh.getRange(5, c, last - 4, 12).getA1Notation() + ' ' + cyc);
    });
  });
  sh.setConditionalFormatRules(rules);
  console.log('월중/월말 색 규칙 ' + added.length + '개: ' + added.join(' · ') + ' · 전체 규칙 ' + rules.length + '개');
}

// 분배금 탭 칸 고치기. 금액은 저장소·로그에 남기지 않으려고 **비공개 시트(srcId)** 에서 읽는다: [행, 열, 지금값, 새값, 메모].
// 지금 칸 값이 '지금값'과 다르면 건드리지 않는다(그 사이 사용자가 고쳤을 수 있다). 로그엔 행·열·결과만.
function applyDivFixes(srcId) {
  const src = SpreadsheetApp.openById(srcId).getSheets()[0].getDataRange().getValues().slice(1).filter(r => r[0]);
  const sh = SpreadsheetApp.openById(ASSET_SHEET_ID).getSheetByName('분배금');
  let ok = 0, skip = 0;
  src.forEach(r => {
    const c = sh.getRange(+r[0], +r[1]), cur = c.getValue();
    const same = (x, y) => (String(y).trim() !== '' && !isNaN(+y)) ? Math.abs((+x || 0) - +y) <= 0.5 : String(x).trim() === String(y).trim();
    if (!same(cur, r[2])) { skip++; console.log(c.getA1Notation() + ' 건너뜀 — 지금 값이 예상과 다름'); return; }
    // 메모 열이 있으면 칸 메모도 바꾼다 — 자동 입력 메모('자동: N주 × …')가 고친 값과 어긋나 남지 않게(2026-12-03)
    if (String(r[3]).trim() === '') c.clearContent().clearNote(); else { c.setValue(+r[3]); if (String(r[4] || '').trim()) c.setNote(String(r[4]).trim()); }
    ok++; console.log(c.getA1Notation() + ' 고침');
  });
  console.log('고침 ' + ok + ' · 건너뜀 ' + skip);
}

// ── IRP 분배금 자동 입력 (2026-10-02 사용자 결정) ──────────────────
// IRP 는 세금을 떼지 않으므로 입금액 = **분배락 전날 보유 수량 × 좌당 분배금** 이 원 단위까지 맞는다
// (확인: IRP TIGER 리츠부동산인프라 9월 = 수량 × 좌당 분배금 = 카카오 입금 알림과 원 단위 일치).
// 은경 IRP 입금 알림은 재남에게 오지 않아 확인할 길이 없었다 → 계산으로 채운다.
// 규칙: 분배금 탭에서 '재남 IRP'·'은경 IRP' 칸의 ETF 줄 · 지급일이 지난 회차만 · **빈 칸만**(손으로 넣은 값은 안 건드림)
//       · 칸 = 기준일의 달 · 수량 = 앱 보유변동에서 분배락일 **전** 마지막 기록(없으면 지금 수량을 쓰지 않고 건너뜀).
// 채운 칸엔 메모('자동: N주 × M원')를 단다. 로그엔 금액을 안 찍는다(공개 로그).
function autoFillIrpDivs() {
  const today = Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd'), y = +today.slice(0, 4);
  const md = s => { const m = /(\d{4})[.\-\/](\d{1,2})[.\-\/](\d{1,2})|(\d{1,2})\s*월\s*(\d{1,2})\s*일|(\d{1,2})\s*[\/.]\s*(\d{1,2})/.exec(String(s || ''));
    return m ? { m: +(m[2] || m[4] || m[6]), d: +(m[3] || m[5] || m[7]) } : null; };
  const ymd = (yy, o) => yy + '-' + ('0' + o.m).slice(-2) + '-' + ('0' + o.d).slice(-2);
  // 회차 모으기: 이번 회차 + 지난 두 달(늦게 돌아도 놓치지 않게)
  const rounds = [];                                           // {t, amt, base, pay, rakil}
  const take = it => { const sc = it.sched || {}, b = md(sc['기준일']), p = md(sc['지급일']); const amt0 = parseFloat(String(it.amount || '').replace(/,/g, '')); if (!b || !p || !(amt0 > 0)) return;
    const by = (b.m > +today.slice(5, 7) + 1) ? y - 1 : y, py = (p.m < b.m) ? by + 1 : by;
    const rk = md(sc['분배락일']);
    rounds.push({ t: String(it.ticker || '').trim().toUpperCase(), amt: amt0, bm: b.m, by, pay: ymd(py, p), base: ymd(by, b), rakil: rk ? ymd(by, rk) : null }); };
  Object.values((getDistributionAll() || {}).sources || {}).forEach(v => (v.items || []).forEach(take));
  const nowM = +today.slice(5, 7);
  [nowM - 1, nowM - 2].map(m => m < 1 ? m + 12 : m).forEach(m => Object.values((getDistributionMonth(m) || {}).sources || {}).forEach(v => (v.items || []).forEach(take)));
  // 보유변동(앱) — IRP 계좌의 종목별 수량 이력
  const accs = getAccounts().filter(a => /IRP/i.test(a.name));
  const accOf = n => accs.find(a => String(a.name).indexOf(n.slice(0, 2)) === 0);
  const log = ((getHoldingLog() || {}).items || []).map(r => Object.assign({}, r, { day: r.date.slice(0, 10) })).sort((a, b) => a.date < b.date ? -1 : 1);
  const qtyBefore = (accId, t, day) => { let q = null; log.forEach(r => { if (String(r.account_id) === String(accId) && String(r.ticker).toUpperCase() === t && r.day < day) q = +r.quantity; }); return q; };
  const sh = SpreadsheetApp.openById(ASSET_SHEET_ID).getSheetByName('분배금');
  const v = sh.getDataRange().getValues();
  let block = '', filled = 0, skipped = 0, noQty = 0, appFilled = 0;
  const suspect = [];
  // 앱(dividends)에도 같은 칸이 비어 있으면 같은 값을 넣는다(2026-12-01 사용자: "그렇게 해") — 시트만 채우면
  // _divSheetVsApp 이 '앱에 없음' 알림을 보냈다(은경 IRP 0005A0 11월). 앱에 값이 있으면 건드리지 않는다.
  const holds = getHoldings(), appHas = {};
  getDividends().forEach(d => { if (parseFloat(d.amount)) appHas[d.holding_id + '|' + d.year + '|' + d.month] = 1; });
  const toApp = (accId, t, yy, mon, amt) => {
    const h = holds.find(x => String(x.account_id) === String(accId) && String(x.ticker || '').trim().toUpperCase() === t);
    if (!h || !(amt > 0) || appHas[h.id + '|' + yy + '|' + mon]) return;
    saveDividend({ holding_id: h.id, year: yy, month: mon, amount: amt, currency: 'KRW' });
    appHas[h.id + '|' + yy + '|' + mon] = 1; appFilled++;
    console.log('앱 분배금 자동 입력 (' + block + ' ' + t + ' ' + yy + '-' + mon + ')');
  };
  for (let i = 4; i < v.length; i++) {
    if (String(v[i][0] || '').trim()) block = String(v[i][0]).trim();
    if (!/IRP/i.test(block)) continue;
    const t = String(v[i][1] || '').trim().toUpperCase(); if (!t) continue;
    const acc = accOf(block); if (!acc) continue;
    rounds.filter(r => r.t === t && r.pay <= today).forEach(r => {
      const st = _yearBlockStart(false, v, r.by); if (st < 0) return;
      // 칸의 달: 월배당(월중·월말)은 **기준일의 달**, 분기·반기 등은 **지급일의 달** — 사용자가 시트에 적어 온 방식 그대로
      // (은경 IRP RISE 미국나스닥100 분기: 1·4·7월 칸 = 1/2·4/2·7/2 지급. 9/30 기준 → 10월 칸).
      const cyc = String(v[i][3] || '').replace(/\s/g, ''), mon = (cyc === '월말' || cyc === '월중') ? r.bm : +r.pay.slice(5, 7);
      const st2 = (cyc === '월말' || cyc === '월중') ? st : _yearBlockStart(false, v, +r.pay.slice(0, 4)); if (st2 < 0) return;
      const col = st2 + mon - 1;
      const yy = (cyc === '월말' || cyc === '월중') ? r.by : +r.pay.slice(0, 4);
      if (String(v[i][col] == null ? '' : v[i][col]).trim() !== '') { toApp(acc.id, t, yy, mon, parseFloat(String(v[i][col]).replace(/,/g, ''))); skipped++; return; }   // 시트엔 이미 값 있음 → 앱만 빈 칸이면 채움
      const q = qtyBefore(acc.id, t, r.rakil || r.base);
      if (!q) { noQty++; return; }
      const amt = Math.round(q * r.amt);
      // 분배락일~지급일 사이에 수량 변경 기록이 있으면 실제 매수일이 락 전이었을 수 있다(앱엔 입력한 날로 남는다).
      // 2026-12-03 은경 IRP 0005A0: 락 전 매수가 11/30 기록이라 옛 수량으로 계산됐다 → 메모에 밝히고 카톡으로 알린다.
      const later = log.filter(x => String(x.account_id) === String(acc.id) && String(x.ticker).toUpperCase() === t
        && x.day >= (r.rakil || r.base) && x.day <= r.pay && +x.quantity !== q).pop();
      const warn = later ? ' ⚠️ ' + later.day + ' 수량 변경 기록(' + (+later.quantity) + '주) — 락 전 매수면 고쳐야 함' : '';
      sh.getRange(i + 1, col + 1).setValue(amt).setNote('자동: ' + q + '주 × ' + r.amt + '원 (' + r.base + ' 기준, ' + r.pay + ' 지급)' + warn);
      if (later) suspect.push(block + ' ' + t + ' ' + mon + '월 칸(' + sh.getRange(i + 1, col + 1).getA1Notation() + ')');
      v[i][col] = amt; filled++;
      toApp(acc.id, t, yy, mon, amt);
      console.log(sh.getRange(i + 1, col + 1).getA1Notation() + ' 자동 입력 (' + block + ' ' + t + ' ' + mon + '월 칸)');
    });
  }
  console.log('IRP 자동 입력 ' + filled + '칸 · 이미 값 있음 ' + skipped + ' · 수량 기록 없음 ' + noQty + ' · 앱에도 넣음 ' + appFilled + ' · 수량 확인 필요 ' + suspect.length);
  if (suspect.length) sendKakaoMemo('[분배금] IRP 자동 입력 수량 확인 필요 ' + suspect.length + '곳\n분배락일 뒤에 수량 변경 기록이 있어 그 전 수량으로 계산했습니다. 실제로 락 전에 샀으면 고쳐 주세요.\n' + suspect.join('\n'));
}

// 앱 종목에 **배당주기가 비어 있으면** 분배금 탭 D열(같은 티커)에서 채운다. 비어 있으면 환산분배율이
// '입력한 달 수'로 연환산돼 크게 틀린다(2026-10-02: 9/29 등록한 IRP 종목 전부 빈칸 → TIGER 리츠 1.6%).
// 빈 칸만 채우고(손으로 넣은 값은 그대로), '디폴트'는 주기가 아니라 건너뛴다. 매일 08:30 markInputCells 끝에서도 돈다.
function fillMissingDivCycles() {
  const v = SpreadsheetApp.openById(ASSET_SHEET_ID).getSheetByName('분배금').getDataRange().getValues();
  const cyc = {};
  for (let i = 4; i < v.length; i++) {
    const t = _padTicker(v[i][1]), c = String(v[i][3] || '').trim();
    if (t && c && c !== '디폴트' && !cyc[t]) cyc[t] = c;
  }
  const sh = getSheet('holdings'), rows = sh.getDataRange().getValues();
  let n = 0;
  for (let i = 1; i < rows.length; i++) {
    if (!rows[i][0] || String(rows[i][7] || '').split('|')[0].trim()) continue;
    const c = cyc[_padTicker(rows[i][2])]; if (!c) continue;
    sh.getRange(i + 1, 8).setValue(c); n++;
  }
  console.log('배당주기 빈 종목 채움 ' + n + '개');
}

// 종목의 배당구분(월중/월말 등)을 바꾼다 — 분배금 탭 D열 + 앱 holdings H열('|섹터'는 유지).
// 노란 입력칸(markInputCells)·받은 달 옮기기(toPayMonth)가 둘 다 이 값을 본다. 운용사가 기준일을 옮기면
// (TIGER 482730: 2026-09 월말→매월 15일) 여기서 바꿔야 노란칸이 맞는 날·맞는 달에 뜬다(2026-12-18 지적).
// arg = '482730:월중' · 끝에 ':dry' 면 바꾸지 않고 지금 값만 보여 준다. 금액은 안 읽는다.
function setDivCycle(arg) {
  const [t0, cyc, dry] = String(arg || '').split(':').map(x => x.trim());
  const t = _padTicker(t0);
  if (!t || !/^(월중|월말|분기배당|반기배당|주배당|월초)$/.test(cyc || '')) { console.log('arg 형식: 티커:월중'); return; }
  const dv = SpreadsheetApp.openById(ASSET_SHEET_ID).getSheetByName('분배금'), v = dv.getDataRange().getValues();
  for (let i = 4; i < v.length; i++) {
    if (_padTicker(v[i][1]) !== t) continue;
    const cur = String(v[i][3] || '').trim();
    console.log('분배금 ' + (i + 1) + '행 D열: ' + cur + (cur === cyc || dry ? '' : ' → ' + cyc));
    if (cur !== cyc && !dry) dv.getRange(i + 1, 4).setValue(cyc);
  }
  const sh = getSheet('holdings'), rows = sh.getDataRange().getValues();
  for (let i = 1; i < rows.length; i++) {
    if (!rows[i][0] || _padTicker(rows[i][2]) !== t) continue;
    const parts = String(rows[i][7] || '').split('|'), cur = parts[0].trim();
    console.log('holdings ' + (i + 1) + '행: ' + (cur || '(빈)') + (cur === cyc || dry ? '' : ' → ' + cyc));
    if (cur !== cyc && !dry) { parts[0] = cyc; sh.getRange(i + 1, 8).setValue(parts.join('|')); }
  }
}

// 종목 몇 개의 보유·분배 원자료를 소유자 드라이브의 비공개 시트 'jjk 보유 보고'로 옮긴다(2026-12-18 총수익 비교용).
// 금액은 공개 로그에 안 남긴다 — 로그엔 시트 ID·행 수만. arg = '482730,0005A0'.
// 탭 '분배금': 머리 3행 + 해당 행 전체 / 탭 '주식상황': 같은 종목 행 전체(행 번호를 첫 칸에).
function _holdReport(arg) {
  const want = String(arg || '').split(',').map(x => _padTicker(x)).filter(Boolean);
  const ss = SpreadsheetApp.openById(ASSET_SHEET_ID);
  // DriveApp 권한이 없어서(스코프 추가 = 사용자 재승인) 만든 시트 ID 를 스크립트 속성에 둔다.
  const pr = PropertiesService.getScriptProperties();
  let out = null;
  try { out = SpreadsheetApp.openById(pr.getProperty('HOLD_REPORT_ID')); } catch (e) {}
  if (!out) { out = SpreadsheetApp.create('jjk 보유 보고'); pr.setProperty('HOLD_REPORT_ID', out.getId()); }
  let n = 0;
  ['분배금', '주식상황'].forEach(name => {
    const v = ss.getSheetByName(name).getDataRange().getDisplayValues();
    const rows = (name === '분배금' ? v.slice(0, 4).map((r, i) => [i + 1].concat(r)) : [])
      .concat(v.map((r, i) => [i + 1].concat(r)).filter(r => want.indexOf(_padTicker(String(r[2]).replace(/^'/, ''))) >= 0));
    const sh = out.getSheetByName(name) || out.insertSheet(name);
    sh.clear();
    const w = Math.max.apply(null, rows.map(r => r.length));
    sh.getRange(1, 1, rows.length, w).setValues(rows.map(r => r.concat(Array(w - r.length).fill(''))));
    n += rows.length;
  });
  console.log('비공개 시트 ' + out.getId() + ' · ' + n + '행');
}

// 분배금 탭 U열(연배당률) 은 **마지막으로 입력된 달 × 12** 로 연환산한다. 주배당(TSLY)은 이번 달이 아직 1~2주치뿐이라
// 그 달 값으로 환산하면 크게 낮게 나온다(2026-10-02: 10월 첫 주 $7.43 × 12 → 0.84%, 실제 약 50%).
// 주배당 줄만 '지난달(다 받은 달)' 값을 쓰도록 수식의 pDiv 한 줄을 바꾼다. 다른 줄·다른 부분은 안 건드린다.
function fixWeeklyYieldFormula() {
  const sh = SpreadsheetApp.openById(ASSET_SHEET_ID).getSheetByName('분배금'), v = sh.getDataRange().getValues();
  let n = 0;
  for (let i = 4; i < v.length; i++) {
    if (String(v[i][3] || '').trim() !== '주배당') continue;
    const c = sh.getRange(i + 1, 21), f = c.getFormula(), r = i + 1;
    const re = new RegExp('pDiv,\\s*LOOKUP\\(9\\^99,G' + r + ':R' + r + '\\),');
    if (!re.test(f)) { console.log(c.getA1Notation() + ' 수식 모양이 달라 건너뜀'); continue; }
    c.setFormula(f.replace(re, 'pDiv,  IF(MONTH(TODAY())>1, INDEX(G' + r + ':R' + r + ', MONTH(TODAY())-1), LOOKUP(9^99,G' + r + ':R' + r + ')),'));
    n++; console.log(c.getA1Notation() + ' 주배당 → 지난달 기준으로 고침');
  }
  console.log('고친 줄 ' + n);
}

// 분배금 탭에서 **다 판 종목(주식상황 같은 줄 수량 0) 줄을 숨긴다**(2026-10-02 사용자: "없는 주식은 숨김처리").
// 마지막 배당까지 들어온 뒤에만: 지난달이나 이번 달 칸에 값이 있거나, 최근 두 달이 모두 비어 있으면(더 올 게 없음).
// 지우지 않고 숨기기만 한다. 매일 08:30 markInputCells 끝에서도 돈다. 다시 산 종목 줄을 펼치는 건 사람 몫으로 둔다(직접 숨긴 줄과 구분 못 함).
function hideSoldDivRows() {
  const ss = SpreadsheetApp.openById(ASSET_SHEET_ID), dv = ss.getSheetByName('분배금'), st = ss.getSheetByName('주식상황');
  const v = dv.getDataRange().getValues(), q = st.getDataRange().getValues();
  const y = +Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy'), m = +Utilities.formatDate(new Date(), 'Asia/Seoul', 'M');
  const b0 = _yearBlockStart(false, v, y); if (b0 < 0) return;
  const cell = (i, mm) => mm >= 1 ? String(v[i][b0 + mm - 1] == null ? '' : v[i][b0 + mm - 1]).trim() : '';
  let n = 0;
  for (let i = 4; i < v.length; i++) {
    const t = String(v[i][1] || '').trim(); if (!t || !q[i]) continue;
    if (String(q[i][1] || '').replace(/^'/, '').trim() !== t) continue;          // 같은 줄이 같은 종목일 때만
    if (String(q[i][3]).trim() === '' || +q[i][3] !== 0) continue;               // 수량 0 만
    if (dv.isRowHiddenByUser(i + 1)) continue;
    const done = cell(i, m) || cell(i, m - 1) || (!cell(i, m - 1) && !cell(i, m - 2));
    if (!done) continue;
    dv.hideRows(i + 1); n++; console.log((i + 1) + '행 숨김 (' + t + ')');
  }
  console.log('판 종목 줄 숨김 ' + n);
}

// 분배금 탭 '아버지'·IRP 칸 손질(2026-10-01). 이 칸들은 맨 아래 USD 줄(SPYI)을 틀로 복사해 만들어져
//  ① S열(올해 합계)이 $B$1(환율)×합계라 원화 분배금이 1,300배로 잡혔고
//  ② 주식상황의 수익률 색 규칙(0보다 크면 빨강)까지 따라와 월 금액이 빨갛게 보였다.
// 영문 티커(해외)가 아닌 줄의 S열을 =SUM(G:R) 로 되돌리고, 66행 아래 G~N열에 걸린 색 규칙을 지운다.
function fixDivSheetIrp(arg) {
  const dry = arg === 'dry';
  const sh = SpreadsheetApp.openById(ASSET_SHEET_ID).getSheetByName('분배금');
  const vals = sh.getDataRange().getValues();
  const from = vals.findIndex(r => String(r[0]).trim() === '아버지');
  if (from < 0) throw new Error('아버지 칸이 없다');
  let fixed = 0;
  for (let i = from; i < vals.length; i++) {
    const t = String(vals[i][1] || '').trim();
    if (!t || /^[A-Z]+$/.test(t)) continue;
    const f = sh.getRange(i + 1, 19).getFormula();
    if (/\$B\$1/.test(f)) { fixed++; if (!dry) sh.getRange(i + 1, 19).setFormula('=SUM(G' + (i + 1) + ':R' + (i + 1) + ')'); }
  }
  // ⛔ 예전엔 범위 하나라도 걸리면 **규칙을 통째로** 지웠다 — 위쪽 줄까지 덮던 사용자의 월중/월말 색 규칙이 같이
  //    사라졌다(2026-10-02 "색이 하나도 없다"). 이제 걸린 범위만 빼고, 남는 범위가 없을 때만 규칙을 지운다.
  const rules = sh.getConditionalFormatRules();
  const hit = g => g.getRow() >= from + 1 && g.getColumn() >= 7 && g.getColumn() <= 14;
  let removed = 0;
  const keep = [];
  rules.forEach(r => {
    const rs = r.getRanges(), left = rs.filter(g => !hit(g));
    if (left.length === rs.length) { keep.push(r); return; }
    removed++;
    if (left.length) keep.push(r.copy().setRanges(left).build());
  });
  console.log('S열 고침 ' + fixed + '줄 · 색 규칙 ' + removed + '개에서 아래 칸 범위 뺌' + (dry ? ' (dry)' : ''));
  if (!dry) sh.setConditionalFormatRules(keep);
  return { fixed, removed };
}

// ── 분배금 탭 3행 합계 ↔ 앱 월 합계 맞추기 (2026-10-19) ──────────────────
// 3행 합계가 '=sum(G5:G25)+SUM(G29:G62)+…' 처럼 줄 번호를 박아 둬서, 나중에 넣은 줄(26행 AGNC·63행 RISE·IRP)이
// 빠지고 10월이 약 31만 원 적게 나왔다. 사용자 결정: **IRP 는 넣고, 아버지는 철저히 뺀다. 판 종목 배당도 양쪽에 넣는다.**
// 그래서 합계는 줄 번호 대신 'A열 계좌 이름이 아버지가 아닌 모든 줄'을 더한다(영문 티커는 B1 환율을 곱한다).
// 판 종목 중 시트에서 줄이 지워진 것(앱에만 있음)은 그 계좌 칸 끝에 숨긴 줄로 되살린다(올해 금액만).
// 시트 계좌 이름 → 앱 계좌 이름. 여기 없는 이름(아버지 제외)은 대조에서 '못 맞춤'으로 알린다.
const DIV_SHEET_ACC = {
  '재남 ISA': '재남 키움 ISA', '재남 연금저축': '재남 키움 연금저축', '재남 일반계좌': '재남 키움 일반계좌',
  '재남 IRP': '재남 미래에셋 IRP', '은경 미래에셋 ISA': '은경 미래에셋 ISA',
  '은경 미래에셋 연금저축계좌(신)': '은경 미래에셋 연금저축', '은경 미래에셋 일반계좌': '은경 미래에셋 일반계좌',
  '은경 키움': '은경 키움 일반계좌', '은경 IRP': '은경 미래에셋 IRP'
};
const _dsNorm = s => String(s || '').replace(/\s+/g, ' ').trim();
const _dsTick = t => { t = String(t == null ? '' : t).replace(/^'/, '').replace(/\.0$/, '').trim(); return /^\d{1,5}$/.test(t) ? ('000000' + t).slice(-6) : t; };
const _dsUsd = t => /^[A-Za-z]+$/.test(t);

// 시트 분배금 탭의 줄 목록: [{row(1부터), acc(앱 이름|null), label, tick}] — 아버지 칸은 뺀다.
function _divSheetRows(v) {
  const out = []; let label = '';
  for (let i = 4; i < v.length; i++) {
    if (_dsNorm(v[i][0])) label = _dsNorm(v[i][0]);
    const tick = _dsTick(v[i][1]);
    if (!label || !tick || label === '아버지') continue;
    out.push({ row: i + 1, label, acc: DIV_SHEET_ACC[label] || null, tick });
  }
  return out;
}

// 시트와 앱의 올해 분배금을 계좌·종목·월 단위로 대조한다. 원화는 원, 달러는 달러로 비교한다(환율 방식이 달라서).
// 금액은 로그에 남기지 않는다(Actions 로그가 공개다). notify=true 면 어긋남이 바뀌었을 때 카톡.
function _divSheetVsApp(notify) {
  const y = +Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy');
  const sh = SpreadsheetApp.openById(ASSET_SHEET_ID).getSheetByName('분배금');
  const v = sh.getDataRange().getValues();
  const b0 = _yearBlockStart(false, v, y);
  if (b0 < 0) {                                         // 조용히 지나가면 자동입력·대조가 새해 내내 멈춘 줄 모른다 → 한 번 알린다(2026-12-24)
    console.log(y + '년 블록 없음');
    const pr = PropertiesService.getScriptProperties(), sg = y + '년 블록 없음';
    if (notify && pr.getProperty('DSVA_SIG') !== sg) {
      pr.setProperty('DSVA_SIG', sg);
      try { sendKakaoMemo("[분배금] 자산 시트에 '" + y + "년' 칸이 없어 IRP 자동 입력과 시트·앱 대조가 멈춰 있습니다. Claude 에게 '" + y + "년 칸 만들어 줘'라고 말해 주세요."); } catch (e) { console.log('카톡 실패 — ' + e); }
    }
    return { bad: ['블록 없음'] };
  }
  const sMap = {}, bad = [];
  _divSheetRows(v).forEach(r => {
    if (!r.acc) { bad.push('시트 계좌 이름 못 맞춤: ' + r.label); return; }
    for (let m = 1; m <= 12; m++) {
      const x = parseFloat(v[r.row - 1][b0 + m - 1]) || 0;
      if (x) { const k = r.acc + '|' + r.tick + '|' + m; sMap[k] = (sMap[k] || 0) + x; }
    }
  });
  const accName = {}; getAccounts().forEach(a => accName[a.id] = a.name);
  const hById = {}; getHoldings().forEach(h => hById[h.id] = h);
  const aMap = {}, seen = {};
  getDividends(y).forEach(d => {
    const h = hById[d.holding_id]; if (!h) return;                       // 지운 종목의 기록은 앱 화면에도 안 나온다
    const sk = d.holding_id + '_' + d.month; if (seen[sk]) return; seen[sk] = 1;   // 같은 칸 중복은 화면처럼 하나만
    const x = parseFloat(d.amount) || 0; if (!x) return;
    const k = accName[h.account_id] + '|' + _dsTick(h.ticker) + '|' + d.month;
    aMap[k] = (aMap[k] || 0) + x;
  });
  Object.keys(Object.assign({}, sMap, aMap)).forEach(k => {
    const a = aMap[k] || 0, s = sMap[k] || 0;
    if (Math.abs(a - s) > (_dsUsd(k.split('|')[1]) ? 0.005 : 0.5)) bad.push(k.replace(/\|(\d+)$/, ' $1월') + (a && !s ? ' (시트에 없음)' : !a && s ? ' (앱에 없음)' : ' (금액 다름)'));
  });
  console.log('시트↔앱 ' + y + '년 분배금 대조: ' + (bad.length ? bad.length + '건 어긋남 — ' + bad.slice(0, 15).join(', ') : '전부 일치'));
  if (notify) {
    const props = PropertiesService.getScriptProperties(), sig = bad.join(';');
    if (sig !== (props.getProperty('DSVA_SIG') || '')) {
      props.setProperty('DSVA_SIG', sig);
      if (bad.length) try { sendKakaoMemo('[분배금] 시트와 앱이 ' + bad.length + '곳 다릅니다: ' + bad.slice(0, 3).join(', ')); } catch (e) { console.log('카톡 실패 — ' + e); }
    }
  }
  return { bad };
}

// 분배금 입력값 자동 검사(2026-11-29 사용자 요청). 사람이 증권사 입금내역을 대조해서야 찾은 오타
// (은경 키움 9월 RISE 200위클리 0 하나 빠짐, 11월 RISE 코리아밸류업 전달 값 복사, 11월 SPYI 빈 칸)를 스스로 잡는다.
//   국내 ETF: 기대값 = 분배락 전 보유 수량(보유변동) × 좌당 분배금(운용사 일정). 입력값이 기대값의 80%~102% 밖이면 '금액 다름',
//            지급일이 이틀 넘게 지났는데 칸이 비면 '빈 칸'. 80% 는 세금(15.4%)까지 들어가는 폭이다.
//   해외(달러): 좌당 값이 없어 금액은 못 본다 — 전달 칸이 비었는데 그 앞 두 달은 있었고 지금도 보유 중이면 '빈 칸 의심'(매달 7일부터).
// 칸의 달은 분배금 탭과 같다: 월중·월말 = 기준일의 달, 분기·반기 등 = 지급일의 달. 로그엔 금액을 안 찍는다(공개).
function _divAmountCheck(notify) {
  const tz = 'Asia/Seoul', now = new Date(), today = Utilities.formatDate(now, tz, 'yyyy-MM-dd');
  const cy = +today.slice(0, 4), cm = +today.slice(5, 7);
  const md = s => { const m = /(\d{4})[.\-\/](\d{1,2})[.\-\/](\d{1,2})|(\d{1,2})\s*월\s*(\d{1,2})\s*일|(\d{1,2})\s*[\/.]\s*(\d{1,2})/.exec(String(s || ''));
    return m ? { m: +(m[2] || m[4] || m[6]), d: +(m[3] || m[5] || m[7]) } : null; };
  const ymd = (y, o) => y + '-' + ('0' + o.m).slice(-2) + '-' + ('0' + o.d).slice(-2);
  const twoDaysAgo = Utilities.formatDate(new Date(now.getTime() - 2 * 86400000), tz, 'yyyy-MM-dd');
  // 회차: 이번 달과 지난 두 달
  const rounds = [], seenR = {};
  [cm, cm - 1, cm - 2].map(m => m < 1 ? m + 12 : m).forEach(m => Object.values((getDistributionMonth(m) || {}).sources || {}).forEach(v => (v.items || []).forEach(it => {
    const sc = it.sched || {}, b = md(sc['기준일']), p = md(sc['지급일']), per = parseFloat(String(it.amount || '').replace(/,/g, ''));
    if (!b || !p || !(per > 0)) return;
    const by = b.m > cm ? cy - 1 : cy, py = p.m < b.m ? by + 1 : by, rk = md(sc['분배락일']);
    const r = { t: String(it.ticker || '').trim().toUpperCase(), per, bm: b.m, by, pay: ymd(py, p), base: ymd(by, b), rakil: rk ? ymd(by, rk) : null };
    const k = r.t + '|' + r.base; if (seenR[k]) return; seenR[k] = 1; rounds.push(r);
  })));
  const accName = {}; getAccounts().forEach(a => accName[a.id] = a.name);
  const hs = getHoldings();
  const log = ((getHoldingLog() || {}).items || []).map(r => Object.assign({}, r, { day: r.date.slice(0, 10) })).sort((a, b) => a.date < b.date ? -1 : 1);
  const qtyBefore = (hid, day) => { let q = null; log.forEach(r => { if (String(r.holding_id) === String(hid) && r.day < day) q = +r.quantity || 0; }); return q; };
  const amt = {}; [cy, cy - 1].forEach(y => getDividends(y).forEach(d => { const k = d.holding_id + '|' + d.year + '|' + d.month; amt[k] = (amt[k] || 0) + (parseFloat(d.amount) || 0); }));
  const bad = []; let ok = 0, noQty = 0;
  // 사람이 증권사와 대조해 맞다고 확인한 칸(보유id|연|월) — 보유변동에 수량 변화가 늦게 찍혀 기대값이 틀린 경우(_divCheckOk 로 추가)
  const okSet = new Set((PropertiesService.getScriptProperties().getProperty('DAC_OK') || '').split(',').filter(Boolean));
  hs.forEach(h => {
    const t = String(h.ticker || '').trim().toUpperCase(), cyc = String(h.div_cycle || '').split('|')[0].trim();
    const who = accName[h.account_id] + ' ' + (h.name || t);
    if (h.currency === 'USD') {                                 // 해외: 빈 칸만
      if (+now.getDate() < 7 || !(+h.quantity > 0)) return;
      const ym = k => { let y = cy, m = cm - k; while (m < 1) { m += 12; y--; } return [y, m]; };
      const [y1, m1] = ym(1), [y2, m2] = ym(2), [y3, m3] = ym(3);
      if (!amt[h.id + '|' + y1 + '|' + m1] && amt[h.id + '|' + y2 + '|' + m2] && amt[h.id + '|' + y3 + '|' + m3]) bad.push(who + ' ' + m1 + '월 빈 칸 의심');
      return;
    }
    rounds.filter(r => r.t === t && r.pay <= twoDaysAgo).forEach(r => {
      const mon = (cyc === '월말' || cyc === '월중') ? r.bm : +r.pay.slice(5, 7), y = (cyc === '월말' || cyc === '월중') ? r.by : +r.pay.slice(0, 4);
      if (okSet.has(h.id + '|' + y + '|' + mon)) { ok++; return; }
      const q = qtyBefore(h.id, r.rakil || r.base);
      if (q == null) { noQty++; return; }
      if (!q) return;
      // 분기·반기는 칸이 사람마다 다르다(IRP 는 지급월, 은경 연금저축 RISE 미국나스닥100 은 기준월) → 둘 중 값 있는 쪽
      const exp = q * r.per, got = amt[h.id + '|' + y + '|' + mon] || amt[h.id + '|' + r.by + '|' + r.bm] || 0;
      if (!got) { bad.push(who + ' ' + mon + '월 빈 칸'); return; }
      const ratio = got / exp;
      if (ratio < 0.8 || ratio > 1.02) bad.push(who + ' ' + mon + '월 금액 다름(기대값의 ' + Math.round(ratio * 100) + '%)');
      else ok++;
    });
  });
  console.log('분배금 입력 검사: 맞음 ' + ok + ' · 이상 ' + bad.length + ' · 수량 기록 없음 ' + noQty + (bad.length ? ' — ' + bad.slice(0, 10).join(', ') : ''));
  const props = PropertiesService.getScriptProperties();
  props.setProperty('DAC_LAST', Utilities.formatDate(now, tz, 'yyyy-MM-dd HH:mm') + ' · 맞음 ' + ok + ' · 이상 ' + bad.length);
  if (notify) {
    const sig = bad.join(';');
    if (sig !== (props.getProperty('DAC_SIG') || '')) {
      props.setProperty('DAC_SIG', sig);
      if (bad.length) try { sendKakaoMemo('[분배금 입력 검사] ' + bad.length + '곳 확인 필요: ' + bad.slice(0, 3).join(', ')); } catch (e) { console.log('카톡 실패 — ' + e); }
    }
  }
  return { ok, bad, noQty };
}

// 검사에서 '확인함'으로 뺄 칸 추가(maint). arg = '보유id|연|월'(여러 개는 쉼표). 금액이 없으니 공개 로그에 남아도 된다.
function _divCheckOk(arg) {
  const p = PropertiesService.getScriptProperties();
  const s = new Set((p.getProperty('DAC_OK') || '').split(',').filter(Boolean));
  String(arg || '').split(',').map(x => x.trim()).filter(x => /^\d+\|\d{4}\|\d{1,2}$/.test(x)).forEach(x => s.add(x));
  p.setProperty('DAC_OK', Array.from(s).join(','));
  console.log('확인함 칸 ' + s.size + '개');
}

// 4행 = 그 달 달러 배당의 '받은 달 환율'(2026-10-19 사용자: *"한달전 환율은 한달전 환율로 계산해야"*).
// 앱은 달러 배당마다 받은 달 환율(rate)을 저장하고 그걸로 원화를 낸다. 시트는 B1(오늘 환율) 하나를 곱해
// 지난달 합계가 매일 바뀌었다. 그래서 달마다 앱 기록의 환율을 금액 가중평균해 4행에 적고, 3행 합계와 달러 줄 합계가
// 그 칸을 쓰게 한다 → 시트와 앱이 원 단위까지 같다. 앱에 그 달 달러 기록이 없으면 그 달 종가(monthlyUsdKrw), 앞으로 올 달은 빈칸.
function _syncDivRates() {
  const sh = SpreadsheetApp.openById(ASSET_SHEET_ID).getSheetByName('분배금');
  const v = sh.getDataRange().getValues();
  const now = new Date(), cy = +Utilities.formatDate(now, 'Asia/Seoul', 'yyyy'), cm = +Utilities.formatDate(now, 'Asia/Seoul', 'M');
  const hById = {}; getHoldings().forEach(h => hById[h.id] = h);
  let n = 0;
  for (let c0 = 0; c0 < (v[0] || []).length; c0++) {
    const lab = /^(\d{4})년$/.exec(String(v[0][c0] || '').replace(/\s/g, '')); if (!lab) continue;
    const y = +lab[1], sum = Array(12).fill(0), w = Array(12).fill(0), seen = {};
    getDividends(y).forEach(d => {
      if (d.currency !== 'USD' || !hById[d.holding_id]) return;
      const k = d.holding_id + '_' + d.month; if (seen[k]) return; seen[k] = 1;
      const a = parseFloat(d.amount) || 0, r = parseFloat(d.rate) || 0; if (!a || !r) return;
      sum[d.month - 1] += a; w[d.month - 1] += a * r;
    });
    const out = sum.map((a, i) => a ? w[i] / a : (y < cy || (y === cy && i + 1 <= cm)) ? monthlyUsdKrw(y, i + 1) : '');
    sh.getRange(4, c0 + 1, 1, 12).setValues([out]).setNumberFormat('#,##0.00');
    sh.getRange(4, c0 + 1).setNote('4행 = 그 달 달러 배당을 받은 달 환율(앱 기록 금액 가중평균). 3행 합계와 달러 줄 합계가 이 환율을 쓴다. 매일 08:30 자동.');
    // 달러 줄의 연 합계(13번째 칸) '=$B$1*sum(G:R)' → 달마다 4행 환율
    const tc = c0 + 12, G = sh.getRange(4, c0 + 1).getA1Notation().replace(/\d+$/, ''), R = sh.getRange(4, c0 + 12).getA1Notation().replace(/\d+$/, '');
    for (let i = 4; i < v.length; i++) {
      const f = sh.getRange(i + 1, tc + 1).getFormula();
      if (!/\$B\$1\s*\*\s*sum\(/i.test(f)) continue;
      sh.getRange(i + 1, tc + 1).setFormula('=ARRAYFORMULA(SUMPRODUCT(' + G + (i + 1) + ':' + R + (i + 1) + ',IF(' + G + '$4:' + R + '$4>0,' + G + '$4:' + R + '$4,$B$1)))');
      n++;
    }
  }
  console.log('받은 달 환율(4행) 갱신 · 달러 줄 합계 수식 ' + n + '개 바꿈');
}

// ── 분배금 탭 T(실배당률)·U(연배당률) + '수량스냅' (2026-12-22) ──────────────────
// 예전엔 시트 onEdit 가 '주식상황' 같은 **행 번호**의 수량을 수량스냅에 적었다. 두 탭은 줄 순서가 달라 남의 종목 수량이 쌓였고
// (JEPQ 1.87% 로 표시, 실제 약 10%), 줄이 끼면 스냅·수식 행이 또 어긋났다. 그래서 매일 앱 기록으로 스냅을 통째로 다시 만든다.
//   수량스냅 = 분배금 탭과 같은 행·열. 월 칸 = 그 분배를 받은 수량, 합계 열 = 분배 받은 달들의 평균 원금(원화, 앱 getDividends 화면과 같은 정의)
//   수량: 분배락 전 보유변동 → 없으면(9/8 전) 원금월별. 세금 없는 계좌는 '분배금 ÷ 좌당 분배금'이 정수로 떨어지면 그 값(앱 입력이 늦은 날 보정)
//   T = 올해 합계 ÷ 평균 원금 · U = 마지막 분배금 ÷ 그때 수량 × 연 횟수 ÷ 지금 주가(주배당은 다 받은 지난달)
// 수식은 ROW()/COLUMN() 으로 자기 줄을 찾으므로 줄·연도 블록이 끼어도 안 어긋난다. 새 종목 줄엔 수식이 자동으로 들어간다.
// arg='dry' 면 아무것도 안 바꾸고 세기만. 로그는 공개라 금액·수량을 안 찍는다.
function syncDivYield(arg) {
  const dry = arg === 'dry', tz = 'Asia/Seoul', now = new Date();
  const ss = SpreadsheetApp.openById(ASSET_SHEET_ID), dv = ss.getSheetByName('분배금'), st = ss.getSheetByName('주식상황');
  const snap = ss.getSheetByName('수량스냅');
  const v = dv.getDataRange().getValues(), sv = st.getDataRange().getValues(), last = v.length;
  const eF = dv.getRange(1, 5, last, 1).getFormulas(), er = parseFloat(v[0][1]) || 0;
  const A1 = (r, c) => dv.getRange(r, c).getA1Notation(), L = c => A1(1, c).replace(/\d+$/, '');
  if (!dry && !ss.getSheetByName('_백업_배당률')) {           // 처음 한 번: 바꾸기 전 T·U 수식·값과 스냅을 숨긴 탭에 남긴다
    const g = dv.getRange(1, 20, last, 2), f = g.getFormulas(), x = g.getDisplayValues();
    ss.insertSheet('_백업_배당률').hideSheet().getRange(1, 1, last, 5).setNumberFormat('@')
      .setValues(f.map((r, i) => [String(i + 1), r[0], x[i][0], r[1], x[i][1]]));
    snap.copyTo(ss).setName('_백업_수량스냅').hideSheet();
  }
  const accId = {}; getAccounts().forEach(a => accId[a.name] = String(a.id));
  const ids = {}; getHoldings().forEach(h => { const k = h.account_id + '|' + _dsTick(h.ticker); (ids[k] = ids[k] || []).push(String(h.id)); });
  const log = {}; getHoldingLog().items.sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : 0)
    .forEach(r => (log[r.holding_id] = log[r.holding_id] || []).push({ day: r.date.slice(0, 10), q: r.quantity }));
  const before = (id, day) => { let q = null; (log[id] || []).forEach(r => { if (r.day < day) q = r.q; }); return q; };
  // 회차에 해를 붙인다(이번 달보다 뒤인 달 = 지난해). 해 없이 '올해 블록만' 쓰면 1월 1일부터 지난해 칸의 수량이 어림값으로 다시 써진다(2026-12-24).
  const cy = +Utilities.formatDate(now, tz, 'yyyy'), nowM = +Utilities.formatDate(now, tz, 'M'), rounds = {};
  for (let m = 1; m <= 12; m++) Object.values((getDistributionMonth(m) || {}).sources || {}).forEach(s => (s.items || []).forEach(it => {
    const b = _mdOfSched(it.sched['기준일']), x = _mdOfSched(it.sched['분배락일']) || b, per = parseFloat(String(it.amount || '').replace(/,/g, ''));
    const k = _dsTick(it.ticker) + '|' + (m > nowM ? cy - 1 : cy) + '|' + m;
    if (b && per > 0) (rounds[k] = rounds[k] || []).push({ mid: b.d <= 20, per, ex: x });
  }));
  const p2 = n => ('0' + n).slice(-2);
  const rows = []; let label = '';
  for (let i = 4; i < last; i++) { if (_dsNorm(v[i][0])) label = _dsNorm(v[i][0]); const t = _dsTick(v[i][1]); if (t && label) rows.push({ i, label, t }); }
  let cells = 0, noQty = 0, setF = 0; const bad = [];
  for (let c0 = 0; c0 < v[0].length; c0++) {
    const lab = /^(\d{4})년$/.exec(String(v[0][c0] || '').replace(/\s/g, '')); if (!lab || +lab[1] < 2026) continue;   // 2025 이전 블록은 T·U 구성이 다르다
    const y = +lab[1], cost = getCostBasis(y), out = [];
    for (let i = 4; i < last; i++) out.push(Array(13).fill(''));
    rows.forEach(({ i, label, t }) => {
      const hid = ids[accId[DIV_SHEET_ACC[label]] + '|' + t] || [], cyc = String(v[i][3] || '').trim(), usd = _dsUsd(t);
      const taxed = /일반|은경 키움/.test(label);
      const m0 = /주식상황'?!\$?[A-Z]+\$?(\d+)/.exec(eF[i][0]), sr = m0 ? +m0[1] : 0;
      const held = sr && sv[sr - 1] && _dsTick(sv[sr - 1][1]) === t && +sv[sr - 1][3] > 0;
      if (sr && !held && y === cy && !/^(CASH|0)/.test(t) && sv[sr - 1] && _dsTick(sv[sr - 1][1]) !== t) bad.push((i + 1) + '행 ' + t + ' 평가액이 다른 종목을 봄');
      const nowCost = held ? (+sv[sr - 1][3]) * (usd ? (+sv[sr - 1][5] || 0) * er : (+sv[sr - 1][4] || 0)) : 0;
      let sum = 0, n = 0, any = false;
      for (let m = 1; m <= 12; m++) {
        const amt = parseFloat(v[i][c0 + m - 1]) || 0; if (!(amt > 0)) continue;
        any = true; cells++;
        const rs = rounds[t + '|' + y + '|' + m] || [], r = rs.find(x => x.mid === (cyc === '월중')) || rs[0];
        const ex = r ? y + '-' + p2(r.ex.m) + '-' + p2(r.ex.d) : y + '-' + p2(m) + '-' + (usd ? '05' : cyc === '월중' ? '13' : '28');   // 달러 종목은 월초 배당락
        const cm = y === 2026 ? Math.min(m, 8) : m;
        let q = null;
        hid.forEach(id => { if (!q) q = before(id, ex); });
        hid.forEach(id => { if (!q && cost[id + '_' + cm]) q = +cost[id + '_' + cm].qty; });
        if (r && !taxed) { const x = amt / r.per; if (x >= 1 && Math.abs(x - Math.round(x)) < 0.02) q = Math.round(x); }
        if (q) out[i - 4][m - 1] = q; else noQty++;
        const cb = hid.map(id => cost[id + '_' + m]).find(x => x && x.cost > 0);
        const c = cb ? cb.cost * (cb.cur === 'USD' ? (parseFloat(v[3][c0 + m - 1]) || er) : 1) : nowCost;
        if (c > 0) { sum += c; n++; }
      }
      if (n) out[i - 4][12] = sum / n; else if (any && nowCost) out[i - 4][12] = nowCost;
      if (!held) return;                                       // 판 종목 줄은 수식을 안 건드린다
      const R = i + 1, g = L(c0 + 1) + R + ':' + L(c0 + 12) + R, S = L(c0 + 13) + R, r4 = L(c0 + 1) + '$4:' + L(c0 + 12) + '$4';
      const fT = "=IFERROR(IF(N(" + S + ")>0," + S + "/INDEX('수량스냅'!$1:$1000,ROW(),COLUMN()-1),\"\"),\"\")";
      const fU = "=IFERROR(LET(k,MATCH(9^99," + g + ")-IF(AND(TRIM($D" + R + ")=\"주배당\",MATCH(9^99," + g + ")>1),1,0),snp,INDEX('수량스냅'!$1:$1000,ROW(),COLUMN()-15+k),"
        + "nq,'주식상황'!$D" + sr + ",cur,IF(REGEXMATCH(TO_TEXT($B" + R + "),\"^[0-9]|^F-\"),1,$B$1),"
        + "frq,SWITCH(TRIM($D" + R + "),\"월중\",12,\"월말\",12,\"월배당\",12,\"주배당\",12,\"분기배당\",4,\"반기배당\",2,0),"
        + "IF(OR(frq=0,$E" + R + "=0),\"\",INDEX(" + g + ",k)/IF(N(snp)>0,snp,nq)*nq*frq*cur/$E" + R + ")),\"\")";
      const cT = c0 + 14, old = dv.getRange(R, c0 + 13, 1, 3).getFormulas()[0];
      if (!old[0] && any) { setF++; if (!dry) dv.getRange(R, c0 + 13).setFormula(usd ? '=ARRAYFORMULA(SUMPRODUCT(' + g + ',IF(' + r4 + '>0,' + r4 + ',$B$1)))' : '=SUM(' + g + ')'); }
      if (old[1].indexOf('COLUMN()-1)') < 0 || old[2].indexOf('COLUMN()-15') < 0) {
        setF += 2; if (!dry) dv.getRange(R, cT, 1, 2).setFormulas([[fT, fU]]).setNumberFormat('0.00%');
      }
    });
    if (dry) continue;
    if (snap.getMaxColumns() < c0 + 13) snap.insertColumnsAfter(snap.getMaxColumns(), c0 + 13 - snap.getMaxColumns());
    snap.getRange(5, c0 + 1, out.length, 13).setValues(out);
    SpreadsheetApp.flush();
    const stamp = Utilities.formatDate(now, tz, 'yyyy-MM-dd HH:mm');
    dv.getRange(3, c0 + 14).setNote('올해 분배금 합 ÷ 분배 받은 달들의 평균 원금\n마지막 계산 ' + stamp + ' (매일 08:30 자동 — 이틀 넘게 옛 날짜면 멈춘 것)');
    dv.getRange(3, c0 + 15).setNote('마지막 분배금 ÷ 그때 수량 × 연 횟수 ÷ 지금 주가\n마지막 계산 ' + stamp);
    // 감시: 화면에 보이는 값으로 — 올해 분배금이 있는 보유 종목인데 T 가 비었거나, 올해 값이 상식 밖(연 100% 초과)
    if (y === cy) { const tu = dv.getRange(5, c0 + 13, out.length, 3).getValues();
      rows.forEach(({ i, t }) => { const [s, a, u] = tu[i - 4]; if (!eF[i][0] || /#REF/.test(eF[i][0]) || !(s > 0)) return;
        if (!(a > 0) || a > 1 || u > 1) bad.push((i + 1) + '행 ' + t + (a > 0 ? ' 값이 이상함' : ' 실배당률 빈 칸')); }); }
  }
  console.log((dry ? '(dry) ' : '') + '배당률: 분배금 칸 ' + cells + ' · 수량 모름 ' + noQty + ' · 수식 ' + setF + '개 ' + (dry ? '바뀔 예정' : '바꿈') + ' · 이상 ' + bad.length + (bad.length ? ' — ' + bad.join(', ') : ''));
  const pr = PropertiesService.getScriptProperties(), sig = bad.join(';');
  if (!dry && sig !== (pr.getProperty('DIVYIELD_SIG') || '')) {
    pr.setProperty('DIVYIELD_SIG', sig);
    if (bad.length) sendKakaoMemo('[배당률] 자산 시트 확인 필요 ' + bad.length + '곳: ' + bad.slice(0, 3).join(', '));
  }
}

// ── 분배금 탭에 새해 칸 넣기 (2026-12-24 사용자 승인으로 2027년에 처음 씀) ──────────────────
// 새해 묶음을 G열 앞에 17열(1~12월·합계·T·U·계좌 합·빈 열) 넣는다. 지난해 묶음은 그대로 오른쪽으로 밀린다.
// ⚠️ T·U 수식은 '수량스냅' 의 **같은 열 위치**(COLUMN())를 본다 → 두 탭을 같이 밀어야 한다.
// 순서: 파일 사본 → 넣기 → 지난 칸 값 전부 대조(다르면 넣은 열을 지워 되돌림). 이미 있으면 아무것도 안 한다(여러 번 불러도 같음).
// arg = '2027' 실제 · '2027:test' 사본을 만들어 그 사본에만 넣어 본다. 로그엔 건수만.
function addDivYear(arg) {
  const [ys, mode] = String(arg || '').split(':').map(x => x.trim()), W = 17, C = 7;
  if (!/^20\d{2}$/.test(ys) || (mode && mode !== 'test')) throw new Error('arg 형식: 2027 또는 2027:test');
  const real = SpreadsheetApp.openById(ASSET_SHEET_ID), pr = PropertiesService.getScriptProperties();
  const has = b => _yearBlockStart(false, b.getSheetByName('분배금').getDataRange().getValues(), +ys) >= 0;
  if (has(real)) { console.log(ys + '년 칸이 이미 있음 — 안 함'); return; }
  if (_yearBlockStart(false, real.getSheetByName('분배금').getDataRange().getValues(), +ys - 1) !== C - 1) throw new Error('G열이 ' + (+ys - 1) + '년 1월이 아님');
  if (mode) {                                               // maint 가 재시도해도 사본을 또 만들지 않는다
    try { const [id, at] = String(pr.getProperty('DIVYEAR_TEST')).split('|'), o = Date.now() - at < 6e5 && SpreadsheetApp.openById(id); if (o && has(o)) { console.log('시험 사본 이미 있음 ' + o.getId()); return; } } catch (e) {}
  }
  const cp = real.copy('자산 ' + (mode ? '시험' : '백업') + ' (' + ys + '년 칸 넣기 전 ' + Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd HHmm') + ')');
  console.log((mode ? '시험' : '백업') + ' 사본 ' + cp.getId());
  if (mode) pr.setProperty('DIVYEAR_TEST', cp.getId() + '|' + Date.now());
  const ss = mode ? cp : real, sh = ss.getSheetByName('분배금'), snap = ss.getSheetByName('수량스냅');
  const n = sh.getLastRow(), oldW = sh.getLastColumn() - C + 1;
  const before = sh.getRange(1, C, n, oldW).getValues(), snB = snap.getDataRange().getValues();
  const fR = sh.getRange(5, 6, n - 4, 1), fOld = fR.getFormulas();
  const undo = why => {
    sh.deleteColumns(C, W); snap.deleteColumns(C, W);
    fOld.forEach((f, i) => { if (f[0]) sh.getRange(i + 5, 6).setFormula(f[0]); });
    throw new Error('되돌림: ' + why);
  };
  sh.insertColumnsBefore(C, W); snap.insertColumnsBefore(C, W);
  try {
    // 지난해 묶음(계좌 합까지 16열)을 통째로 베껴 수식·서식·병합·색 규칙을 가져온 뒤, 금액·환율·메모만 비운다
    sh.getRange(1, C + W, n, W - 1).copyTo(sh.getRange(1, C, n, W - 1));
    for (let k = 0; k < W; k++) sh.setColumnWidth(C + k, sh.getColumnWidth(C + W + k));
    sh.getRange(4, C, n - 3, 12).clearContent().clearNote();
    sh.getRange(1, C).setValue(ys + '년');
    // 지난해 칸엔 회차 색이 직접 칠해져 있어 그대로 두면 빈 칸이 입력한 것처럼 보인다 → 지운다(값을 넣으면 색 규칙이 칠한다). 배당 없는 줄의 회색·검정은 둔다.
    const mb = sh.getRange(5, C, n - 4, 12), cyc = sh.getRange(5, 4, n - 4, 1).getValues();
    mb.setBackgrounds(mb.getBackgrounds().map((b, i) => /^(무배당|디폴트)$/.test(String(cyc[i][0]).trim()) ? b : b.map(() => null)));
    // 왼쪽 끝을 넘어가 참조가 깨진 수식(#REF!)은 새 칸에 안 남긴다 — 계좌 합 열 머리, 67행의 옛 배당률 수식
    sh.getRange(1, C, n, W - 1).getFormulas().forEach((r, i) => r.forEach((f, j) => { if (/#REF!/.test(f)) sh.getRange(i + 1, C + j).clearContent(); }));
    // F열 '평가금액-배당금' 은 해마다의 합계를 전부 더한다 → 새해 합계(S열)도 더하게
    let fN = 0;
    sh.getRange(5, 6, n - 4, 1).getFormulas().forEach((f, i) => { const r = i + 5, g = f[0].replace(/\((AJ\d+(?:\+[A-Z]+\d+)*)\)/, '(S' + r + '+$1)');
      if (f[0] && g !== f[0]) { sh.getRange(r, 6).setFormula(g); fN++; } });
    SpreadsheetApp.flush();
    const after = sh.getRange(1, C + W, n, oldW).getValues(), snA = snap.getDataRange().getValues();
    let same = 0, near = 0; const bad = [];
    before.forEach((r, i) => r.forEach((x, j) => { const y = after[i][j];
      if (String(x) === String(y)) { if (x !== '') same++; return; }
      if (typeof x === 'number' && typeof y === 'number' && Math.abs(x - y) <= Math.abs(x) * 0.01) { near++; return; }   // 환율·주가가 그 사이 바뀐 수식 칸
      bad.push(sh.getRange(i + 1, C + W + j).getA1Notation()); }));
    // 손으로 넣은 월 금액 칸은 1원도 달라지면 안 된다
    let cells = 0; const money = [];
    _monthCols(false, after).forEach(c => { for (let i = 4; i < n; i++) { if (before[i][c] !== '') cells++; if (String(before[i][c]) !== String(after[i][c])) money.push(i + 1); } });
    const snBad = snB.some((r, i) => r.some((x, j) => String(x) !== String(j < C - 1 ? snA[i][j] : snA[i][j + W])));
    console.log('지난 칸 대조: 같음 ' + same + ' · 시세 때문에 조금 다름 ' + near + ' · 다름 ' + bad.length + (bad.length ? ' (' + bad.slice(0, 10).join(', ') + ')' : ''));
    console.log('월 금액 칸 ' + cells + '개 중 다름 ' + money.length + ' · 수량스냅 ' + (snBad ? '다름' : '같음') + ' · F열 수식 ' + fN + '줄');
    if (money.length || snBad || bad.length || !cells) undo('지난 칸 값이 달라짐');
    if (sh.getRange(5, C, n - 4, 12).getValues().some(r => r.some(x => x !== ''))) undo('새 칸이 비어 있지 않음');
  } catch (e) { if (/^되돌림/.test(e.message)) throw e; undo(e.message); }
  console.log(ys + '년 칸 넣음' + (mode ? '(시험 사본에만)' : ''));
}

// 지난 연도 블록의 빈 칸을 앱 기록으로 채운다(2026-10-19). 되살린 판 종목 줄엔 올해 금액만 넣어 2025 칸이 비어 있었다.
// 지난 해는 앱이 기록이므로 **빈 칸만** 채우고, 값이 있는데 다르면 건드리지 않고 알린다. 올해 블록은 시트가 입력처라 손대지 않는다.
function _fillPastDivFromApp() {
  const sh = SpreadsheetApp.openById(ASSET_SHEET_ID).getSheetByName('분배금');
  const v = sh.getDataRange().getValues(), cy = +Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy');
  const accName = {}; getAccounts().forEach(a => accName[a.id] = a.name);
  const hById = {}; getHoldings().forEach(h => hById[h.id] = h);
  const rows = _divSheetRows(v);
  let filled = 0; const diff = [], noRow = {};
  for (let c0 = 0; c0 < (v[0] || []).length; c0++) {
    const lab = /^(\d{4})년$/.exec(String(v[0][c0] || '').replace(/\s/g, '')); if (!lab || +lab[1] >= cy) continue;
    const y = +lab[1], app = {};
    getDividends(y).forEach(d => { const h = hById[d.holding_id], x = parseFloat(d.amount) || 0; if (!h || !x) return;
      app[accName[h.account_id] + '|' + _dsTick(h.ticker) + '|' + d.month] = x; });
    const used = {};
    rows.forEach(r => {
      if (!r.acc) return;
      for (let m = 1; m <= 12; m++) {
        const k = r.acc + '|' + r.tick + '|' + m; if (!(k in app) || used[k]) continue; used[k] = 1;
        const cur = v[r.row - 1][c0 + m - 1];
        if (cur === '' || cur == null) { sh.getRange(r.row, c0 + m).setValue(app[k]); filled++; }
        else if (Math.abs((parseFloat(cur) || 0) - app[k]) > 0.005) diff.push(y + ' ' + k);
      }
    });
    Object.keys(app).forEach(k => { if (!used[k]) noRow[y + ' ' + k.replace(/\|\d+$/, '')] = 1; });
  }
  const msg = '지난 연도 빈 칸 채움 ' + filled + '개' + (diff.length ? ' · 값 다름(안 고침) ' + diff.join(', ') : '') + (Object.keys(noRow).length ? ' · 시트에 줄 없음 ' + Object.keys(noRow).join(', ') : '');
  console.log(msg);
  return msg;
}

// 3행 합계 수식 교체 + 시트에서 지워진 판 종목 줄 되살리기 + 앱 분배금 중복 기록 삭제. arg='dry' 면 세기만.
function fixDivSheetTotals(arg) {
  const dry = arg === 'dry';
  const y = +Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy');
  const sh = SpreadsheetApp.openById(ASSET_SHEET_ID).getSheetByName('분배금');

  // ① 앱 dividends 중복(같은 종목·해·달) — 금액까지 같을 때만 뒤엣것을 지운다.
  const ds = getSheet('dividends'), dv = ds.getDataRange().getValues(), first = {}, del = [];
  for (let i = 1; i < dv.length; i++) {
    if (!dv[i][0]) continue;
    const k = dv[i][1] + '_' + dv[i][2] + '_' + dv[i][3];
    if (first[k] == null) { first[k] = i; continue; }
    if (+dv[first[k]][4] === +dv[i][4]) del.push(i + 1);
    else console.log('중복인데 금액이 다름 — 안 지움: ' + dv[i][2] + '-' + dv[i][3] + ' 종목 ' + dv[i][1]);
  }
  console.log('앱 분배금 중복 ' + del.length + '건' + (dry ? '' : ' 삭제'));
  if (!dry) del.sort((a, b) => b - a).forEach(r => ds.deleteRow(r));

  // ② 시트에 줄이 없는 앱 분배금(올해) → 그 계좌 칸 끝에 숨긴 줄로 넣는다.
  let v = sh.getDataRange().getValues();
  const b0 = _yearBlockStart(false, v, y);
  if (b0 < 0) throw new Error(y + '년 블록 없음');
  const have = {}; _divSheetRows(v).forEach(r => { if (r.acc) have[r.acc + '|' + r.tick] = 1; });
  const toLabel = {}; Object.keys(DIV_SHEET_ACC).forEach(l => toLabel[DIV_SHEET_ACC[l]] = l);
  const accName = {}; getAccounts().forEach(a => accName[a.id] = a.name);
  const hById = {}; getHoldings().forEach(h => hById[h.id] = h);
  const add = {};   // acc|tick → {h, m:[12]}
  getDividends(y).forEach(d => {
    const h = hById[d.holding_id], x = parseFloat(d.amount) || 0; if (!h || !x) return;
    const acc = accName[h.account_id], k = acc + '|' + _dsTick(h.ticker);
    if (have[k]) return;
    if (!toLabel[acc]) { console.log('시트에 없는 계좌라 못 넣음: ' + acc); return; }
    (add[k] = add[k] || { h, acc, m: Array(12).fill('') }).m[d.month - 1] = x;
  });
  Object.keys(add).forEach(k => {
    const a = add[k], tick = _dsTick(a.h.ticker), usd = _dsUsd(tick);
    if (dry) { console.log('되살릴 줄: ' + k); return; }
    v = sh.getDataRange().getValues();
    const s = v.findIndex((r, i) => i >= 4 && _dsNorm(r[0]) === toLabel[a.acc]);
    if (s < 0) { console.log('칸 못 찾음: ' + a.acc); return; }
    let e = s; while (e + 1 < v.length && !_dsNorm(v[e + 1][0]) && _dsTick(v[e + 1][1])) e++;   // 칸 마지막 줄(0부터)
    let at = e;                                                    // 원화 줄은 그 칸 달러 줄들 앞에 넣는다
    if (!usd) { for (let i = s; i <= e; i++) if (_dsUsd(_dsTick(v[i][1]))) { at = i - 1; break; } }
    sh.insertRowAfter(at + 1);
    const row = at + 2;
    sh.getRange(row, 2, 1, 3).setValues([["'" + tick, a.h.name || tick, String(a.h.div_cycle || '').split('|')[0]]]);
    sh.getRange(row, b0 + 1, 1, 12).setValues([a.m]);
    const G = sh.getRange(row, b0 + 1).getA1Notation(), R = sh.getRange(row, b0 + 12).getA1Notation();
    sh.getRange(row, b0 + 13).setFormula(usd ? '=$B$1*SUM(' + G + ':' + R + ')' : '=SUM(' + G + ':' + R + ')');
    sh.hideRows(row);
    console.log(row + '행에 되살림(숨김): ' + k);
  });

  // ③ 각 연도 블록 3행 합계를 '아버지 빼고 전부' 수식으로.
  v = sh.getDataRange().getValues();
  const starts = []; for (let hr = 0; hr < 3; hr++) (v[hr] || []).forEach((x, c) => { if (/^\d{4}년$/.test(String(x).replace(/\s/g, ''))) starts.push(c); });
  const old = {};
  starts.forEach(c0 => {
    for (let m = 0; m < 13; m++) {
      const cell = sh.getRange(3, c0 + 1 + m), L = cell.getA1Notation().replace(/\d+$/, '');
      old[cell.getA1Notation()] = cell.getFormula() || cell.getValue();
      if (dry) continue;
      if (m === 12) { cell.setFormula('=SUM(' + sh.getRange(3, c0 + 1).getA1Notation() + ':' + sh.getRange(3, c0 + 12).getA1Notation() + ')'); continue; }
      cell.setFormula('=ARRAYFORMULA(SUM(IF(ISNUMBER(' + L + '$5:' + L + ')*(SCAN("",$A$5:$A,LAMBDA(a,c,IF(c="",a,TRIM(c))))<>"아버지"),'
        + L + '$5:' + L + '*IF(REGEXMATCH(TO_TEXT($B$5:$B),"^[A-Za-z]+$"),IF(' + L + '$4>0,' + L + '$4,$B$1),1),0)))');
    }
  });
  console.log('3행 합계 수식 ' + starts.length + '개 블록' + (dry ? ' (dry)' : ' 교체'));
  if (dry) return { dry, dup: del.length, add: Object.keys(add).length, blocks: starts.length };

  // ④ 수식이 제대로 계산되나 — 같은 규칙으로 스크립트가 직접 더한 값과 비교. 하나라도 다르면 옛 수식으로 되돌린다.
  SpreadsheetApp.flush();
  v = sh.getDataRange().getValues();
  const rate = parseFloat(v[0][1]) || 0, rows = _divSheetRows(v);
  let ok = 0, ng = 0;
  starts.forEach(c0 => {
    for (let m = 0; m < 12; m++) {
      let s = 0;
      const rm = parseFloat(v[3][c0 + m]) > 0 ? parseFloat(v[3][c0 + m]) : rate;   // 4행 = 받은 달 환율
      rows.forEach(r => { const x = parseFloat(v[r.row - 1][c0 + m]) || 0; s += _dsUsd(r.tick) ? x * rm : x; });
      if (Math.abs((parseFloat(v[2][c0 + m]) || 0) - s) < 1) ok++; else ng++;
    }
  });
  console.log('3행 합계 검산: 맞음 ' + ok + ' · 틀림 ' + ng);
  if (ng) {
    Object.keys(old).forEach(a1 => { const o = old[a1]; if (String(o).charAt(0) === '=') sh.getRange(a1).setFormula(o); else sh.getRange(a1).setValue(o); });
    console.log('검산이 틀려 옛 수식으로 되돌림');
  }
  _divSheetVsApp(false);
  return { dup: del.length, add: Object.keys(add).length, ok, ng };
}

function fixIrpRows(arg) {
  const dry = /:dry$/.test(arg || '');
  const src = SpreadsheetApp.openById((arg || '').replace(/:dry$/, '')).getSheets()[0].getDataRange().getValues().slice(1).filter(r => r[0] && r[1]);
  const ws = SpreadsheetApp.openById(ASSET_SHEET_ID).getSheetByName('주식상황');
  const all = ws.getDataRange().getValues();
  const norm = s => String(s).replace(/\s+/g, ' ').trim();
  const low = s => norm(s).toLowerCase();
  const start = {};
  all.forEach((r, i) => { if (r[0]) start[norm(r[0])] = i + 1; });
  const blockEnd = s => { let e = s; while (e < all.length && !all[e][0] && (all[e][1] || all[e][2])) e++; return e; };
  src.forEach(r => {
    const s = start[norm(r[0])];
    if (!s) throw new Error(r[0] + ' 칸이 없다');
    const e = blockEnd(s);
    let row = 0;
    for (let i = s; i <= e; i++) if (low(all[i - 1][2]).indexOf(low(r[1])) !== -1) { row = i; break; }
    if (!row) throw new Error(r[0] + ' 칸에 ' + r[1] + ' 줄이 없다');
    console.log(r[0] + ' 줄 ' + row + ' → ' + r[2]);
    if (dry) return;
    ws.getRange(row, 2).setValue("'" + r[2]);
    if (r[3] === 'COPYUP') ws.getRange(row - 1, 7).copyTo(ws.getRange(row, 7));
    else if (r[3] === 'FE') ws.getRange(row, 7).setFormula('=E' + row);
    else if (r[3] !== '') ws.getRange(row, 7).setValue(r[3]);
  });
  if (dry) return { dry, rows: src.length };
  SpreadsheetApp.flush();
  // 앱 종목을 칸과 맞춘다 — 동기화 버튼과 같은 일(없으면 넣고, 다르면 고치고, 칸에 없으면 지운다).
  const after = ws.getDataRange().getValues();
  const tick = t => { t = String(t || '').replace(/^'/, '').trim(); return /^\d{1,5}$/.test(t) ? ('000000' + t).slice(-6) : t; };
  const labels = {};
  src.forEach(r => labels[norm(r[0])] = 1);
  Object.keys(labels).forEach(label => {
    const acc = getAccounts().find(a => norm(a.name) === norm(SHEET_IRP_ACC[label] || ''));
    if (!acc) { console.log(label + ': 앱 계좌 없음'); return; }
    const s = start[label], e = blockEnd(s);
    const rows = after.slice(s - 1, e).filter(x => tick(x[1]));
    const hs = getHoldings().filter(h => String(h.account_id) === String(acc.id));
    let add = 0, upd = 0, del = 0;
    rows.forEach(x => {
      const h = hs.find(h => tick(h.ticker) === tick(x[1]));
      if (!h) { add++; addHolding({ account_id: acc.id, ticker: tick(x[1]), name: x[2], avg_price: x[4], quantity: x[3], currency: 'KRW', div_cycle: '' }); return; }
      if (Number(h.quantity) !== Number(x[3]) || Number(h.avg_price) !== Number(x[4]) || h.name !== x[2]) {
        upd++; updateHolding({ id: h.id, ticker: h.ticker, name: x[2], avg_price: x[4], quantity: x[3], currency: h.currency, div_cycle: h.div_cycle });
      }
    });
    hs.filter(h => !rows.some(x => tick(x[1]) === tick(h.ticker))).forEach(h => { del++; deleteHolding(h.id); });
    console.log(label + ' 앱 종목: 넣음 ' + add + ' · 고침 ' + upd + ' · 지움 ' + del);
  });
  try { CacheService.getScriptCache().removeAll(['sheetData_v1', 'liveprices_v1']); } catch (e) {}
  return { dry, rows: src.length };
}
const SHEET_IRP_ACC = { '재남 IRP': '재남 미래에셋 IRP', '은경 IRP': '은경 미래에셋 IRP' };
