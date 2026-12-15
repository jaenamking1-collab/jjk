---
paths:
  - "tools/ticker*"
  - "tools/test_ticker*"
  - "ticker.html"
  - "ticker*.gs"
  - "ticker.webmanifest"
  - "docs/시세위젯*"
---
# 시세 위젯(PC `tools/ticker.pyw`) · 휴대폰 시세(`ticker.html`) 규칙

> 2026-10-14 새로 만듦(WORKLOG 221·240·255·262·263 에 흩어져 있던 것).

- **둘은 짝이다 — 한쪽을 고치면 같은 턴에 다른 쪽도.** 총평가 줄·분배금 공지판·켜고 끄기(설정)·공지 받는 순서가 같아야 한다.
- **공지판은 백엔드 공개 액션(getDistributionAll·getEtfNoticesAll)에서 먼저 받고, 실패하면 예비본 `dist_snapshot.txt`.** 예비본 갱신(GitHub 예약)은 '30분'이라 적혀 있어도 실제로 4~7시간 간격이다(2026-10-13 실측) — 예비본만 믿지 마라.
- **PC 위젯은 저장소에서 자기 코드를 받아 갱신한다**(`self_update`). 남에게 준 exe(`ticker_launcher.py`)는 `TICKER_LAUNCHER` 가 있으면 자기 갱신을 건너뛰고 런처가 받는다 — 위젯 코드를 고쳐도 exe 재빌드 불필요(WORKLOG 255). 사용자에게 바로 보이려면 '껐다 켜기'가 필요하다고 말한다.
- **총평가는 금액이라 코드(claude-memory/ticker/phone_code.txt·폰 tk_code)가 있을 때만** 보인다. 남에게 준 사본에선 줄이 아예 안 생긴다 — 이 경계를 깨지 마라.
- ⛔ **시험할 땐 `TICKER_CONFIG` 를 임시 파일로 꼭 지정한다.** 안 하면 `~/claude-memory` 가 있는 컨테이너에서 위젯이 공용 종목 목록을 시험값으로 덮어쓰고 push 한다 — 사용자 PC 목록이 3종목으로 줄었다(2026-10-19).
- **시험**: 이 컨테이너엔 tkinter 가 없다 → `python3 tools/test_ticker_sources.py`(가짜 tkinter, 실제 refresh 경로)와 필요한 시험을 같은 방식으로 만든다. 폰은 실제 크롬(`/opt/pw-browsers`)으로 연다. **'문법 통과'만으로 됐다고 하지 마라.**
- 공지판은 **배지 한 벌(회사 8개)** + 왼쪽 월중/월말 표시. 월중·월말 중 **지금 진행 중인 하나만** 켜고(켜진 것 중 공시일이 가장 늦은 차수), 배지는 그 차수 기준으로 칠한다(2026-10-19 사용자 요청 — 4줄 금지).
- 칸은 '공시일 ≤ 오늘 ≤ 지급일' 동안 켜지고, 깜박임은 **누를 때까지 또는 기준일 당일까지만**(지나면 불만 켜 둠, `board_of`·`boardOf`). HANARO 는 월말만 있다.
- **노치 고양이(`notch-cat/src/settings.rs`)도 같은 공용 목록을 고친다**(2026-11-11). 줄 형식·`IDX_BTNS` 는 세 곳(PC·폰·노치)이 같아야 하고(`cargo test` 가 ticker.pyw 와 대조), 위젯은 새로 고칠 때마다 `adopt()` 로 바뀐 공용 목록을 받아들인다 — 시험 `python tools/test_ticker_adopt.py`. 폰은 공용 파일을 안 봐서 해당 없음.
- **설정창 지수 버튼**(2026-10-30 사용자): 코스피·코스닥 / S&P500·나스닥·다우·반도체 — 누르면 목록 맨 위에 넣고 다시 누르면 뺀다(켜진 건 파란 버튼). PC `IDX_BTNS` ↔ 폰 `IDX_BTNS` 같은 목록. 저장을 눌러야 반영.
- **숨김 버튼 끌기**(2026-10-30 사용자): 숨긴 상태에서 ◀ 버튼만 끌어 옮긴다(5px 넘게 움직여야 끌기, 아니면 누르기). 자리는 `tab_pos`, 펼치면 버튼은 시세창 위로 돌아가고 다시 숨기면 그 자리로. 폰엔 숨김 버튼이 없어 해당 없음.
- **exe 는 위젯 코드를 품는다**(2026-10-30, VirusTotal 8/71 셸로더 판정 뒤): `make_exe.py` 가 ticker.pyw 의 [exe-cut]~[/exe-cut](코드 받기·자기 교체·git)을 빼 ticker_exe.py 로 묶는다. 위젯을 고치면 ticker-exe.yml 이 exe 를 다시 만들고, 받은 사람 위젯엔 '새 버전 있음 ▸'(exe_update_check: 릴리스 digest ↔ 내 exe sha256, 하루 한 번). ⛔ [exe-cut] 밖에 subprocess·execv·원격 코드 실행을 넣지 마라(make_exe 가 막는다). 내 PC 두 대는 저장소 ticker.pyw 로 돌아 자동 갱신 그대로.
- **캡처가 PC 위젯인지 폰 시세인지 먼저 가린다**(2026-12-15: 폰 캡처를 PC 위젯으로 착각해 엉뚱한 곳을 고침). 위에 '편집' 버튼·세로로 긴 화면 = 폰(`ticker.html`). 헷갈리면 묻는다.
- 폰이 '데스크톱 사이트'로 열면 폭 980px로 잡혀 작아지고 오른쪽이 잘린다 → `fitPhone()`(화면 폭 대비 확대)이 되돌린다. 시험은 크롬 viewport 980·screen 412 로.
