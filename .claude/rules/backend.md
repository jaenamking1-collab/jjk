---
paths:
  - "Code.gs"
  - "portfolio.html"
  - "m.html"
  - "dist_notice.html"
  - "calc.js"
---
# 구조 — 백엔드 액션·시트·탭

> CLAUDE.md 에서 옮김(2026-10-14).

- The Apps Script reads/writes two spreadsheets by ID: the app's own DB sheet (`SHEET_ID`, tabs `accounts`/`holdings`/`dividends`/`config`/`stocks` + logs/caches) and an external "주식상황"/"분배금" sheet (hardcoded ID in `getSheetData`/`getDivSheetData`) that the sync features diff against.
- `doGet` routes `?action=` reads; `doPost` routes JSON-body writes. `getDistribution(source)` scrapes eight ETF issuers (KODEX/TIGER/ACE/RISE/PLUS/SOL + 2026-10-01 HANARO/KIWOOM) with per-issuer parsers (HANARO = 공지 본문 HTML 표, KIWOOM = '분배금 정보' 종목별 JSON API — 인증서 체인이 깨져 `validateHttpsCertificates:false`), a smarttoday.co.kr news fallback, an adaptive sheet cache (`분배캐시`, keyed by billing "cycle"), and optional Google Vision OCR (needs `VISION_API_KEY` script property) for schedules embedded in notice images. `checkAndLogAlerts` fingerprints each parse to detect structure changes and writes to the `알림로그` sheet. Several time-driven triggers exist (`snapshotPrices`, `snapshotPortfolio`, `compactPriceLog`, `refreshAllDistributions`, `checkDistNotices`).
- Two client helpers wrap every call:
  - `api(params)` — GET via `API + '?' + URLSearchParams`, returns JSON. Used for all reads.
  - `apiPost(data)` — POST with JSON body. Used for all writes.
- `state` (global object) holds the in-memory cache: `accounts`, `holdings`, `dividends`, `exchangeRate`, `currentYear`, `stockList`. Most tabs re-fetch from the API on activation rather than trusting the cache.

### Backend action contract

Reads (`api`): `getExchangeRate`, `getAccounts`, `getHoldings`, `getDividends`, `getSheetData`, `getDivSheetData`, `getDistribution`, `getDistributionAll`, `getPortfolioLog`, `getPriceLog`, `getStockPrice`, `getEtfScreener`, `getEtfNotices`, `getEtfNoticesAll`, `getStockList`, `getAlerts`, `markAlertRead`, `checkAlerts`, `hitCounter`.

**공개 액션**(`PUBLIC_ACTIONS`, `APP_TOKEN` 없이 열림 — 공개 분배금공지 페이지가 쓴다): `getDistribution`, `getDistributionAll`, `getDistributionMonth`, `getEtfNotices`, `getEtfNoticesAll`, `hitCounter`, `getPricesCsv`, `getNoticeChanges`(알림로그 중 공지변경만·24시간), `sendFeedback`(방문자 의견 — 텔레그램으로 온다. 시간·하루 개수 제한 있음). (`getApt` 는 2026-12-12 앱 안으로 옮기며 비밀번호 필요로 바꿨다.) 나머지는 전부 토큰이 필요하고, 서로 다른 오답 5개가 쌓이면 5분간 잠긴다.

`getDistributionAll` 은 `DIST_SOURCE_IDS` 의 운용사 전부를 한 번에 준다(개별 호출 대신 시트 1회 읽기). 운용사별로 `stale`(캐시가 낡음)과 `savedAt`(분배캐시에 쓰인 시각)이 함께 오고, 화면 헤더의 '데이터 기준 시각'이 이 값을 쓴다. ⚠️ `_파서메타`의 `itemCount` 는 **직전 2회차가 병합된** 건수라 분배캐시 행의 건수(이번 회차만)와 다르다.

Writes (`apiPost`): `addAccount` / `updateAccount` / `deleteAccount`, `addHolding` / `updateHolding` / `deleteHolding`, `saveDividend`.

`getSheetData` / `getDivSheetData` return the raw Google Sheet contents used by the **sync** features to diff against app data before applying changes.

**해 넘김**(2026-12-24): 자산 시트 '분배금' 탭은 해마다 'YYYY년' 칸 묶음이 있어야 한다. 올해 칸이 없으면 `getDivSheetData` 는 지난해 칸을 대신 읽지 않고 오류를 주고, `_divSheetVsApp` 이 한 번 알린다. 연도 없는 '12월' 같은 자료를 묶을 땐 키에 해를 붙인다. 새해 칸은 maint `addDivYear`(arg `2028:test` 로 사본에서 먼저 → `2028`)로 넣고 `restoreDivCycleColors` 를 돌린다. T·U 수식이 '수량스냅' 의 같은 열 위치를 보므로 두 탭을 손으로 따로 밀지 않는다. 시험: `node tools/test_newyear.js`. `tools/test_*.js`·`*_test.js` 는 푸시 때 `calc-test.yml` 이 전부 돌린다 — 코드를 바꾸면 시험도 같이 고친다.

### Tabs (`showTab(name)` toggles `.page` elements)

1. **포트폴리오** (`tab-accounts`) — account list, per-person and combined summaries (invested / valuation / P&L / dividends / yield), category-weight tables.
2. **종목관리** (`tab-holdings`) — holdings by account or aggregated by ticker; add/edit/delete; "스프레드시트 동기화" diffs the sheet and lets you apply changes.
3. **분배금** (`tab-dividends`) — editable year×account grid of monthly dividend amounts (`.div-grid` / `.div-cell`); USD rows entered in dollars, everything totaled in KRW via `state.exchangeRate`.
4. **대시보드** (`tab-dashboard`) — goal progress bar + D-Day, stat cards, monthly-dividend chart, per-account cumulative return chart (day/month/year), top/bottom 5 by return.
5. **월배당 스크리너** (`tab-screener`) — searchable/filterable monthly-dividend ETF list from `getEtfScreener`.
6. **분배금공지** (`tab-distributions`) — issuer notices + distribution-schedule calendar + the 🔔 alerts panel.
7. **엑셀** (`tab-excel`) — import/export holdings and dividends via SheetJS.
8. **계좌성적표** (`tab-scorecard`)
9. **연금플랜** (`tab-pension`)
10. **저축** (`tab-savings`)
11. **아파트 시세** (`tab-apt`)

### 날짜 기준 감시·계산은 영업일로 (2026-10-19)
- "며칠 묵었나"를 셀 때 **달력 날수를 쓰지 마라.** `KR_HOLIDAYS`·`_isOffDay`(주말+공휴일)로 영업일을 센다. 달력 날수로 센 IRP 기준가 감시가 월요일마다 오경보를 냈다.
- ⛔ 그때 "명절 뒤 오경보는 1년에 몇 번뿐이라 안 막았다"고 넘어가려다 사용자에게 크게 지적받았다(*"1년에 몇번뿐인 오경보는 오경보가 아니냐"*). **작은 오류라도 막을 수 있으면 막는다. 내가 먼저 '괜찮다'고 하지 마라.**

### 보낸 알림(텔레그램·카톡) 확인 = '발송기록' 시트 먼저 (2026-11-23)
- **모든 알림은 듀엣(Claude Duet)에도 간다**(2026-12-13 사용자): `sendKakaoMemo` 가 텔레그램 뒤에 `sendDuetMail`(제목 `[jjk 알림] …` 메일)도 보내고, `_sendMail` 은 소유자에게 가는 메일 제목에 `[jjk 알림]` 을 붙인다. 듀엣은 그 제목 메일을 매시 10분에 감시(사용자가 듀엣에 만듦). 알림을 새로 만들면 `sendKakaoMemo` 하나만 부르면 둘 다 간다. MailApp 하루 100통 한도 — 알림을 대량으로 늘리면 먼저 따져라.
- 사용자가 "텔레그램/카톡 온 거 확인해"라고 하면 **추측하지 말고** 드라이브 커넥터로 비공개 시트 `jjk 알림 발송기록`(`SENT_LOG_SHEET_ID`, 맨 위가 최신)을 읽는다. `sendKakaoMemo` 가 보내는 모든 알림의 시각·통로·성공·원문이 남는다(최근 500건).
- ⛔ **알림을 보내는 곳은 `Code.gs` 만이 아니다.** `smoke-ticker`·`smoke-public` 같은 GitHub Actions 도 `sendKakaoMemo` 를 부르고, 그 실행 로그에 보낸 문장이 그대로 찍힌다. 그 시각에 실패한 Actions 실행부터 읽어라(2026-11-23 05:01 휴대폰 시세 경고가 이랬다 — 로그로 바로 읽을 수 있었는데 텔레그램 쪽에서 찾느라 돌아갔다).
- ⛔ **"분배알림 텔레그램에 ACE 관련 있어"처럼 짧게 말해도 같은 지시다 — 문구를 붙여 달라고 하지 마라.** 사용자는 휴대폰으로 받은 걸 칠 수 없다(2026-12-08: 문구 요구·"창 잘못 열었다" 탓으로 세 번 돌아가 사용자가 크게 화냄). 저장소가 안 붙은 창이어도 드라이브 커넥터로 시트 `1QPiIeAgr8-HQOUs_aWtC221gL94LBp8i9lO5H4X3Leg` 를 바로 읽는다.
- 봇은 자기가 보낸 메시지를 다시 못 읽고, 학교 망은 telegram.org 를 막는다 — 이 시트가 유일한 원문이다. 2026-11-23 이걸 몰라 "아마 월요일 정기 메시지일 것"이라 추측으로 답했다가 지적받았다.
- ⛔ **시트에서 읽은 '시각' 칸은 Date 다 — `String(r[0]).slice(0,10)` 로 날짜 비교하지 마라**(2026-11-23). `appendRow` 로 넣은 `yyyy-MM-dd HH:mm` 글자를 시트가 날짜로 바꿔 `Mon Nov 23…` 으로 돌아온다. 그래서 `_addAlert` 의 하루 한 번 장치가 처음부터 안 먹어 'KODEX 회차 미상' 이 건수 바뀔 때마다 왔다. `Utilities.formatDate` 로 맞춰 비교한다.

### 야후에 없는 국내 종목의 분배 이력 = '분배이력' 시트 (2026-12-12)
- 월별 성과(`buildPerfScores`)는 야후 일봉이 없는 국내 종목을 네이버 일봉 + `분배이력` 시트(ticker·기준일·주당 분배금)로 계산한다. 운용사 사이트(KB 등)는 Apps Script(해외)에서 막히니 **지난 이력은 국내 PC 가 운용사에서 뽑아 `maint _seedDistHist '<JSON>'`** 로 넣고, 새 달은 `_distHistFor` 가 분배캐시에서 찾아 이어 붙인다. 이력이 3건 미만이면 예전처럼 '판정 보류'.
- ⛔ **네이버 차트 시세(`fchart` 의 `sise.nhn`·`siseJson.nhn`)는 분배금을 반영한 수정주가다.** 분배를 더할 거면 `_unadjustBars` 로 원래 종가부터 되살린다. 2026-12-12 그대로 쓰고 분배를 더해 475720 총수익을 −0.3% 대신 +25% 로 냈고, 맞았던 점검 문서를 '오판'이라 했다.
- **국내 ETF 분배금은 예탁결제원(`_seibroDistByTicker`)이 원본이다**(2026-12-12). 월별 성과·판정 일봉 모두 야후 분배를 지우고 예탁결제원 기준일 → 분배락일(기준일 전 마지막 거래일)로 다시 붙인다. 야후는 금액은 맞지만 2025-03 말 회차가 11종목에서 빠져 있었다. 운용사 사이트(삼성·KB) ↔ 예탁결제원은 22종목 전부 일치. 개별 주식·리츠는 예탁결제원 ETF 목록에 없어 야후 그대로.
- ⛔ **예탁결제원 기록이 짧으면(직접 조회 막힘 → 탭 중계만, `rows.fromYm`) 그 앞 구간의 야후 분배는 지우지 않는다**(2026-12-18). 판정 일봉이 통째로 지워 국내 ETF 16종목이 '판정 보류(야후 분배금이 22개월 빠짐)'로 조용히 떨어져 있었다. 이제 3종목 이상 보류면 하루 한 번 알림('판정보류').

### 보유 종목 위험 알림 = 순자산 (2026-12-28)
- 괴리율 알림은 없앴다(시차 때문에 늘 울리고 상장폐지와 무관). `checkRiskAlerts` 가 매일 19시에 순자산 200억·50억 밑, 상장 ETF 목록에서 사라짐만 알린다. 점검 `maint _diagRisk`, 시험 `node tools/test_risk_alert.js`.
- ⛔ **'내렸다/올랐다' 알림은 직전 확인값이 아니라 마지막으로 알린 값과 비교한다**(2026-12-31). 한 업체 값이 잠깐 빠졌다 돌아오면 같은 가격이 또 '내림'으로 나간다 — 숙소 알림 `_hotelJudge`, 노치 `workers/notch-hotel` 의 `apply`. 흐름은 maint `_diagHotel`.
- 리츠·주식 공시(유상증자·전환사채·상장폐지 등)는 클라우드 예약 작업 '보유 종목 중요 공시 알림'(`trig_01RNDLx2DshVcXgPBgfKQSs3`, 평일 19:47)이 PlayMCP opendart 로 본다. 볼 종목·제목 기준은 그 예약의 지시문에만 있다(공개 저장소에 종목을 적지 않는다). **해당 공시나 조회 실패가 있을 때만** 알린다(사용자 2026-12-28). ⛔ 구글 서버에서 OpenDART 는 안 열린다(`Address unavailable`) — 서버로 되돌리지 않는다.
- ⛔ 세션에서 만든 예약에는 커넥터가 저장되지 않는다(`connectors` 를 적어도 빠짐, 2026-12-28 시험 실행으로 확인). 커넥터가 필요한 예약은 사용자가 예약 편집 화면에서 붙여야 한다. 또 `fire_trigger` 의 추가 문구는 본 지시가 끝난 뒤 따로 전달돼, 시험 조건을 거기 적으면 본 지시가 먼저 그대로 돈다.
- ETF 아닌 종목을 새로 사면 `checkRiskAlerts` 가 '공시 볼 종목에 추가 필요'를 한 번 알린다(`RISK_STOCKS` 에 아는 종목 기록). 그때 예약 지시문에 고유번호를 더한다. 분배금 감소는 알리지 않는다(사용자 결정 2026-08-08).
- ⛔ **열쇠는 주소(`?key=`)가 아니라 헤더로 보낸다**(2026-12-29). `UrlFetchApp` 통신 오류 문구에는 주소가 통째로 들어가 공개 로그로 샐 수 있다. Vision 은 `X-Goog-Api-Key`, 부르기 전에 `_ocrCountOk()`(월 950건). 점검은 `maint` `_diagGoogleKey`.
