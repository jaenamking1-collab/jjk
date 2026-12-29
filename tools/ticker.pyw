# 바탕화면 실시간 시세 위젯. 드래그로 이동, 톱니로 설정.
# 목록 한 줄에 하나: "심볼" 또는 "심볼=표시이름", "---" 는 구분선.
# 국내(6자리 코드, KOSPI/KOSDAQ)는 네이버 실시간, 해외/코인/환율은 야후.
import base64, ctypes, ctypes.wintypes, datetime, html, json, os, re, shutil, subprocess, sys, time, webbrowser
import tkinter as tk
import urllib.error, urllib.parse, urllib.request
from threading import Lock, Thread

REPO = "jaenamking1-collab/jjk"
# [exe-cut] 여기부터 [/exe-cut] 까지는 남에게 주는 exe 에서 빠진다(tools/make_exe.py).
# 인터넷에서 코드를 받아 실행·자기 교체·git 호출은 백신이 셸로더로 본다(2026-10-30 VirusTotal 8/71).
# exe 는 위젯 코드를 품고 돌고, 새 버전은 exe_update_check 가 알려만 준다.
FILE = "tools/ticker.pyw"
RAW = "https://raw.githubusercontent.com/%s/main/%s" % (REPO, FILE)
# ⚠️ raw.githubusercontent.com 만 통째로 막는 망이 있다(학교, 2026-09-03 실측: raw는 응답
# 없음, github.com·jsdelivr은 200). 한 주소만 보면 그런 곳에서는 영영 갱신이 안 된다.
# 앞에서부터 시도한다 — 앞쪽이 항상 최신이고, jsdelivr은 중계라 최대 반나절 늦을 수 있다.
MIRRORS = ((RAW, "raw"),
           ("https://api.github.com/repos/%s/contents/%s?ref=main" % (REPO, FILE), "api"),
           ("https://cdn.jsdelivr.net/gh/%s@main/%s" % (REPO, FILE), "jsdelivr"))


def fetch_code():
    """새 코드를 받아온다. 먼저 성공한 주소의 것을 쓰고, 어디서 받았는지도 알려준다."""
    for url, name in MIRRORS:
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "ticker-widget"})
            body = urllib.request.urlopen(req, timeout=5).read()
            if name == "api":                        # 깃허브 API는 base64로 싸서 준다
                body = base64.b64decode(json.loads(body)["content"])
            if len(body) > 10000 and b"tkinter" in body:
                return body, name
        except Exception:
            continue                                 # 막힌 주소는 건너뛰고 다음 것으로
    return None, None
update_note = ["확인 안 함"]             # 설정창에 보여줄 마지막 갱신 결과


def repo_of(path):
    """이 파일이 들어 있는 git 저장소의 위치(없으면 None)."""
    d = os.path.dirname(os.path.abspath(path))
    while True:
        if os.path.isdir(os.path.join(d, ".git")):
            return d
        up = os.path.dirname(d)
        if up == d:
            return None
        d = up


def self_update():
    """켤 때마다 최신 코드로 맞춘다. 사람이 명령을 외워서 칠 필요가 없어야 한다.
    - 저장소 안(내 PC): `git pull --ff-only` — 작업 중인 변경이 있으면 pull이 그냥 실패하므로
      내가 고치던 코드가 덮일 일이 없다.
    - 저장소 밖(남에게 준 사본): GitHub raw에서 받아 자기 자신을 갈아끼운다.
    파일이 실제로 바뀐 경우에만 새 코드로 다시 시작한다."""
    if os.environ.get("TICKER_LAUNCHER"):        # exe 가 방금 받아 놓고 실행한 것 — 다시 받지 않는다
        update_note[0] = os.environ["TICKER_LAUNCHER"]
        return
    me = os.path.abspath(__file__)
    try:
        before = open(me, "rb").read()
    except Exception:
        return
    repo = repo_of(me)
    if repo:
        ok = git(repo, "pull", "--ff-only", "--quiet") == 0
        update_note[0] = "최신" if ok else "확인 실패(작업 중이거나 오프라인)"
    else:
        new, src = fetch_code()
        if not new:
            update_note[0] = "확인 실패(인터넷)"    # 인터넷이 없으면 있던 걸로 그냥 돈다
        else:
            try:
                if new != before:
                    # 문법이 깨진 코드는 받아도 쓰지 않는다. 파이썬은 파일 전체를 컴파일한 뒤
                    # 실행하므로, 한 번 덮이면 이 갱신 코드조차 돌지 못해 영영 회복이 안 된다.
                    compile(new, me, "exec")
                    with open(me, "wb") as f:
                        f.write(new)
                update_note[0] = "최신(%s)" % src   # 어느 주소로 받았는지도 보여준다
            except SyntaxError:
                update_note[0] = "새 코드에 문제가 있어 그대로 둠"
            except Exception:
                update_note[0] = "저장 실패"
    try:
        if open(me, "rb").read() != before:
            os.execv(sys.executable, [sys.executable, me])
    except Exception:
        pass


def git(repo, *args, timeout=15):
    """조용한 git 호출. 실패해도 위젯은 그냥 뜬다(설정 동기화는 부가 기능일 뿐)."""
    try:
        return subprocess.run(("git", "-C", repo) + args, timeout=timeout,
                              stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                              creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0)).returncode
    except Exception:
        return 1


self_update()
# [/exe-cut]


def sync():
    """종목 목록을 다른 PC와 맞춘다. 켤 때 한 번, 목록을 고칠 때 한 번.
    Claude Code 훅에만 기대면 그 폴더에서 세션을 안 연 날은 설정이 그대로 어긋난다
    (2026-08-24: 집 PC가 사흘째 옛 목록을 보고 있었다). 위젯이 직접 챙긴다.
    양쪽이 목록을 고쳤으면 다른 PC 것을 따르고, 내 것은 .conflict 파일로 옆에 남긴다.
    ⛔ 이 저장소는 다른 작업도 같이 쓴다. ticker 폴더만 커밋하고, 남의 변경을 지우는 명령
    (reset --hard, 자동 stash)은 쓰지 않는다. 못 맞추면 그대로 두고 다음 번에 다시 한다
    (2026-12-29: 커밋 안 한 일지 8줄이 reset --hard 로 지워졌다)."""
    if not SHARED:
        return
    with sync_lock:
        _sync(os.path.dirname(os.path.dirname(SHARED)))


sync_lock = Lock()                       # 켤 때와 목록 고칠 때의 동기화가 겹치지 않게


def _sync(repo):
    def busy(*names):
        return any(os.path.exists(os.path.join(repo, ".git", n)) for n in names)

    def same(*args):                                 # 차이가 없을 때만 True
        return git(repo, "diff", "--quiet", *args, "--", "ticker") == 0

    def commit():                                    # ticker 만. 남이 add 해 둔 것은 그대로 남는다
        git(repo, "add", "ticker")
        git(repo, *who, "commit", "-q", "-m", "ticker: 종목 목록 변경", "--", "ticker")
        return same("HEAD")

    def merge():
        ok = git(repo, *who, "merge", "-q", "--no-edit", "origin/main") == 0
        if not ok and busy("MERGE_HEAD"):            # 내가 시작한 병합만 물린다
            git(repo, "merge", "--abort")
        return ok

    # 누가 병합·리베이스를 하던 중이거나 다른 브랜치에 있으면 손대지 않는다
    if busy("MERGE_HEAD", "rebase-merge", "rebase-apply", "CHERRY_PICK_HEAD", "REVERT_HEAD"):
        return
    if not on_main(repo):
        return
    # 새로 깐 PC엔 작성자 이름이 없어 커밋이 실패한다. 그때만 위젯 이름으로 남긴다
    who = ()
    if git(repo, "config", "user.name") or git(repo, "config", "user.email"):
        who = ("-c", "user.name=ticker-widget", "-c", "user.email=ticker-widget@localhost")
    if not commit():
        return
    if git(repo, "fetch", "--quiet", "origin", "main"):
        return                                       # 오프라인. 커밋은 남아 있으니 다음에 올린다
    if not merge() and not same("HEAD...origin/main"):
        # 다른 PC가 목록을 바꿨는데 합치지 못했다 → 목록만 그쪽 것으로 바꾸고 한 번 더
        if not same("origin/main...HEAD") and os.path.exists(SHARED):
            shutil.copy(SHARED, LOCAL + ".conflict")   # 저장소 밖에 둔다(커밋 지저분해짐 방지)
        git(repo, "checkout", "-q", "origin/main", "--", "ticker")
        if commit():
            merge()
    git(repo, "push", "--quiet", "origin", "main")   # 못 합쳤으면 거절될 뿐, 잃는 것은 없다


def on_main(repo):
    try:
        with open(os.path.join(repo, ".git", "HEAD"), encoding="utf-8") as f:
            return f.read().strip() == "ref: refs/heads/main"
    except OSError:
        return False


def shared_path():
    """두 PC가 같아야 하는 건 종목 목록뿐이다. 그건 비공개 저장소 claude-memory에 두고,
    창 위치·불투명도처럼 그 PC 사정인 값은 LOCAL(스크립트 옆)에만 남긴다.
    한 파일에 섞으면 창을 옮긴 것만으로 충돌이 나서 목록이 유실된다."""
    if os.environ.get("TICKER_CONFIG"):
        return None                                # 경로를 직접 지정한 PC는 공유 안 함
    repo = os.path.join(os.path.expanduser("~"), "claude-memory")
    if not os.path.isdir(os.path.join(repo, ".git")):
        return None
    os.makedirs(os.path.join(repo, "ticker"), exist_ok=True)
    return os.path.join(repo, "ticker", "ticker_config.json")


LOCAL = os.environ.get("TICKER_CONFIG") or os.path.join(
    os.path.dirname(os.path.abspath(__file__)), "ticker_config.json")
SHARED = shared_path()
DEFAULT = {
    "tickers": ["KOSPI=코스피", "069500=코덱스200", "USDKRW=X=환율",
                "---",
                "BTC-KRW=비트코인", "XRP-KRW=XRP",
                "---",
                "AAPL", "NVDA"],
    "refresh_sec": 5,
    "topmost": True,
    "hidden": False,
    "collapsed": [],                     # 구분선 단위 그룹 접힘 상태
    "pos": None,                         # 직접 옮긴 위치 (없으면 우하단 자동)
    "bg_op": 85,                         # 바탕 불투명도 0~100 (0 = 완전 투명, 100 = 불투명)
    "text_op": 80,                       # 글자 불투명도 0~100 (80 = 지금 상태)
    "bg_color": "#2a2f3a",               # 바탕색 (PALETTE에서 고름)
    "coin_prem": {},                     # 코인별 국내가 ÷ 해외가 (거래소가 막힌 곳에서 쓴다)
    "coin_usd": {},                      # 야후에 원화 페어가 없어 달러로 묻는 코인
    "coin_mid": {},                      # 코인 -> (날짜, 한국시간 자정의 해외 시세)
    "ratio_band": {},                    # 교환비율 -> (날짜, 30일 최저, 최고)
    "coin_base": {},                     # 코인 -> (날짜, 국내 기준가). 등락률 기준
    "detail_open": False,
    "show_total": True,                  # 맨 아래 총평가 줄 보이기 (설정·오른쪽 클릭 메뉴에서 켜고 끔)
    "show_board": True,                  # 분배금 공지판 보이기
    "notice_seen": [],                   # 이미 본 분배금 공지(날짜|운용사|제목). 새것만 강조한다                # 밑줄(오늘 금액·전일값)을 펼쳐 놨나. 전 종목 한꺼번에
}

SPARK = "https://query1.finance.yahoo.com/v7/finance/spark?range=1d&interval=1d&symbols="
NAVER = "https://polling.finance.naver.com/api/realtime/domestic/{}/{}"
BITHUMB = "https://api.bithumb.com/public/ticker/{}_KRW"     # 종목별. ALL_KRW는 캐시를 타서 값이 멎는다
UPBIT = "https://api.upbit.com/v1/ticker?markets="           # 빗썸이 막힐 때 대체
UPCANDLE = "https://api.upbit.com/v1/candles/minutes/60?count=1&market={}&to={}"
GECKO = "https://api.coingecko.com/api/v3/exchanges/bithumb/tickers?coin_ids={}"
GECKO_NOW = "https://api.coingecko.com/api/v3/simple/price?vs_currencies=krw&ids={}"
GECKO_MID = ("https://api.coingecko.com/api/v3/coins/{}/market_chart/range"
             "?vs_currency=krw&from={}&to={}")
GECKO_HIST = "https://api.coingecko.com/api/v3/coins/{}/market_chart?vs_currency=krw&days={}"
FX = "USDKRW=X"                          # 달러 페어만 있는 코인을 원화로 바꿀 때 쓰는 환율
UA = {"User-Agent": "Mozilla/5.0", "Referer": "https://finance.naver.com/"}
BG, FG, DIM, ACC, LINE = "#2a2f3a", "#f2f5fa", "#9aa5ba", "#7db3ff", "#4d576c"
# 고를 수 있는 바탕색. 글자가 흰 계열이라 어두운 색만 넣는다.
PALETTE = ["#2a2f3a", "#000000", "#16233d", "#2b1f3d", "#14312a"]
KEY = "#010203"                          # 이 색 픽셀은 창에서 아예 뚫린다(윈도우 전용)
TRANSPARENT = False                      # 뚫기가 되는 환경인지 (아래 root 만들고 판단)
ROWLINE = "#353c4a"                      # 행 사이 얇은 선
FIELD = "#1f242e"                        # 설정창 입력칸
THEME = {}                               # 불투명도가 반영된 현재 색
UP, DOWN = "#ff5c66", "#5aa8ff"          # 국내식: 상승 빨강, 하락 파랑
# 진하기를 80 위로 올렸을 때의 도달점. 흰색으로 섞으면 빨강이 분홍, 파랑이 하늘색으로
# 바래서 등락을 못 알아본다. 색은 흰색이 아니라 더 선명한 원색 쪽으로 가야 한다.
FG_HI, UP_HI, DOWN_HI = "#ffffff", "#ff1f2e", "#1f90ff"
SEP = "---"
RATIO = "/"                              # "XRP-KRW/KAIA-KRW" = 1 XRP가 몇 KAIA인지
ALERT = 5.0                              # 등락률 이 이상이면 반짝임
COIN_SEC = 5                             # 코인 조회 간격(초). 주식과 같은 속도로 본다
COIN_SLOW = 20                           # 거래소가 요청을 끊는 곳(학교망)에서는 이만큼 물러선다
GECKO_SEC = 60                           # 코인게코 조회 간격(초). 분당 1회면 무료 등급에 안 걸린다.
# 180초로 두니 급등 중인 코인이 앵커를 못 따라갔다(2026-09-03 XRP: 가격 0.48%, 등락률
# 0.71%p 벌어짐. 같은 시각 BTC는 0.14%·0.34%p). 앵커가 낡을수록, 코인이 빠를수록 벌어진다.
# 코인게코는 심볼이 아니라 자기네 id 로 묻는다. 여기 없는 코인은 환산비를 안 고칠 뿐 그대로 돈다.
GECKO_ID = {"BTC": "bitcoin", "ETH": "ethereum", "XRP": "ripple", "KAIA": "kaia",
            "SOL": "solana", "DOGE": "dogecoin"}
coin_at = [0.0]                          # 마지막 조회 시각
coin_ok = [0.0]                          # 마지막으로 거래소가 응답한 시각
coin_gap = [COIN_SEC]                    # 지금 쓰는 간격 (실패하면 늘고, 되면 다시 줄인다)
coin_src = [""]                          # 코인 값의 출처 (빗썸/업비트/야후) — 화면에 표시
coin_lag = [0.0]                         # 거래소가 준 값이 몇 초 전 것인지 (캐시된 응답 판별)
midnight = {}                            # 코인 -> (날짜, 자정 시가) 하루 한 번만 조회
coin_prem = {}                           # 코인 -> 국내가 ÷ 해외가. 거래소가 막힌 동안 환산에 쓴다
coin_base = {}                           # 코인 -> (날짜, 국내 자정 시가). 등락률 기준을 빗썸과 맞춘다
coin_ext = [True]                        # 야후에 코인도 함께 물어볼지 (코인 탓에 실패하면 끈다)
ext_off = [0.0]                          # 그걸 끈 시각. 일정 시간 뒤 다시 켜 본다
EXT_RETRY = 600                          # 코인을 다시 물어보기까지(초)
coin_usd = {}                            # 코인 -> 야후 달러 심볼. 원화 페어가 없는 코인(KAIA 등)
gecko_at = [0.0]                         # 코인게코를 마지막으로 부른 시각
gecko_ok = [0.0]                         # 코인게코가 빗썸 시세를 마지막으로 준 시각
gecko_px = {}                            # 코인 -> 코인게코가 중계한 빗썸 원화가. 화면에 그대로 쓴다
band_at = [0.0]                          # 30일 구간을 마지막으로 시도한 시각
gecko_key = [""]                         # 그때 물어본 코인 구성. 달라지면 잠금 없이 다시 묻는다
syncing = [False]                        # sync_back 재진입 막이
coin_mid = {}                            # 코인 -> (날짜, 그날 한국시간 자정의 해외 시세)
# ── 분배금 공지(위젯 아래 3줄) ──
# 포트폴리오 앱이 '새 분배금 공지' 카톡을 보낼 때와 같은 출처: 공개 예비본 dist_snapshot.txt
# (public-snapshot.yml 이 30분마다 갱신). 포트폴리오 백엔드(Code.gs)를 건드리지 않고, 공개 파일만 읽는다.
NOTICE_PATH = "dist_snapshot.txt"
NOTICE_SRC = (("https://raw.githubusercontent.com/%s/main/%s" % (REPO, NOTICE_PATH), "raw"),
              ("https://api.github.com/repos/%s/contents/%s?ref=main" % (REPO, NOTICE_PATH), "api"),
              ("https://cdn.jsdelivr.net/gh/%s@main/%s" % (REPO, NOTICE_PATH), "jsdelivr"))
NOTICE_SEC = 600                         # 10분마다
# 2026-10-13: 예비본은 "30분마다"인데 GitHub 예약이 실제로는 4~7시간에 한 번만 돌아, 10:00 에 들어온
# KODEX·TIGER·ACE 10월 중순 공지가 위젯에서 안 깜박였다. → 공개 분배금공지 페이지와 같은 **공개 액션**
# (토큰 없음)으로 백엔드에서 직접 받고, 못 받을 때만 예비본을 쓴다.
LIVE_API = ("https://script.google.com/macros/s/"
            "AKfycbwJS1Fd-sDCVKPLJEpEWZmPQEKAOR9pG7y-nPKZOYty65j3ArOmlDzNX2WFqiGNF_s/exec")
# ── 총평가(시세 맨 아래 한 줄) ── 휴대폰 시세(ticker.html)와 같은 값을 중계에서 받는다.
# 대시보드 '평가금' 식(보유 수량 × 대시보드 getLivePrices 현재가)과 오늘 등락. 예수금은 빠진다.
# 금액이라 코드가 있어야 준다 — 코드는 비공개 claude-memory/ticker/phone_code.txt(두 PC 동기화)에서 읽는다.
# 그 파일이 없는 PC(남에게 준 사본 포함)에서는 이 줄이 아예 안 생긴다.
RELAY = ("https://script.google.com/macros/s/"
         "AKfycbwjjzNI_BpGyvJ_-3j2b-6VxQB2m5HXmQhiOkvGBrmPYx7hvs9xIL4KjoblZzjEiOph/exec")
TOTAL_SEC = 120
CYCLES = ("월중", "월말")
CHIP = {"kodex": "K", "tiger": "T", "ace": "A", "plus": "P", "rise": "R", "sol": "S",
        "hanaro": "H", "kiwoom": "KW"}          # 위젯 이름 약칭(BRAND)과 같은 글자
# 회사 색 — 포트폴리오 앱 DIST_SOURCES 의 color 와 같다(앱에서 보던 그 색이 곧 회사 아이콘이다).
CHIP_COLOR = {"kodex": "#2563eb", "tiger": "#f59e0b", "ace": "#059669", "plus": "#7c3aed",
              "rise": "#dc2626", "sol": "#0891b2", "hanaro": "#65a30d", "kiwoom": "#db2777"}
ISSUER = {"kodex": "KODEX", "tiger": "TIGER", "ace": "ACE", "plus": "PLUS", "rise": "RISE",
          "sol": "SOL", "hanaro": "HANARO", "kiwoom": "KIWOOM"}
RANGE_DAYS = 30                          # 교환비율 줄에 보여줄 최저~최고 구간(일)
ratio_band = {}                          # "A/B" -> (날짜, 최저, 최고). 하루 한 번만 잰다
band_pos = {}                            # "A/B" -> 지금이 그 구간의 몇 %
amt_lbl = {}                             # 종목 -> 퍼센트 오른쪽 '±금액' 칸(펼쳤을 때만 보인다)
band_row = {}                            # "A/B" -> 그 밑에 붙는 "한달 42.8 ~ 49.1" 라벨
targets = {}                             # 종목 -> (목표값, 구간%인가). 닿으면 반짝인다
prem_at = [0.0]                          # 환산비를 마지막으로 저장한 시각
PREM_SAVE = 600                          # 환산비 저장 간격(초)
INDEX = {"KOSPI": "KOSPI", "KOSDAQ": "KOSDAQ", "^KS11": "KOSPI", "^KQ11": "KOSDAQ"}
# 설정창 지수 버튼(누르면 넣고 다시 누르면 뺀다). 해외는 야후 지수 심볼. ticker.html 과 같게.
IDX_BTNS = ((("코스피", ["KOSPI=코스피"]), ("코스닥", ["KOSDAQ=코스닥"])),
            (("S&P500", ["^GSPC=S&P500"]), ("나스닥", ["^IXIC=나스닥"]), ("다우", ["^DJI=다우"]),
             ("반도체", ["^SOX=필라델피아반도체"])))
CODE = re.compile(r"^[0-9]{4}[0-9A-Z]{2}$")   # 069500, 0005A0 같은 국내 종목코드
NAME_W = 17                              # 이름 최대 폭(한글 2, 영문 1). 넘으면 잘림
# 국내 ETF 브랜드 약칭 (구 브랜드는 현재 약칭으로 통일). 필요하면 여기에 추가
BRAND = {"KODEX": "K", "TIGER": "T", "RISE": "R", "KBSTAR": "R", "PLUS": "P", "ARIRANG": "P",
         "SOL": "S", "ACE": "A", "KINDEX": "A", "HANARO": "H", "KOSEF": "KF", "TIMEFOLIO": "TF",
         "WOORI": "W", "FOCUS": "F", "UNICORN": "U", "TREX": "TX", "BNK": "B", "히어로즈": "HR",
         "마이티": "MT", "마이다스": "MD", "파워": "PW", "에셋플러스": "EP"}


def split(line):
    """069500=KODEX 200 -> (069500, KODEX 200). USDKRW=X 처럼 심볼에 =가 있어도 안전.
    뒤에 붙은 @목표는 여기서 떼어 낸다 — 심볼에도 이름에도 섞이면 안 된다."""
    line = line.split("@")[0].rstrip()
    sym, sep, name = line.rpartition("=")
    return (sym, name) if sep and len(name) > 1 else (line, line)


def target_of(line):
    """줄 뒤의 @목표를 읽는다. "@50"은 비율 그 자체, "@80%"는 30일 구간의 위치.
    "@47,48,49,50"처럼 쉼표로 여러 단을 둘 수 있다 — 아직 안 닿은 가장 낮은 단을 겨눈다.
    목표 하나만 두면 그게 멀 때 중간의 좋은 자리를 다 놓친다(2026-09-23).

    앞에 v를 붙이면 **하한**이다: "@49,50,v41" = 49·50 을 겨누되 41 아래로 내려가면 경고.
    올라가는 값과 내려가는 값을 한 목록에 섞으면 안 된다 — 지금보다 낮은 값을 목표에 넣으면
    이미 지나쳐 있어 곧장 '도달'이 된다(2026-09-28 달력 알림에서 같은 실수를 했다).

    XRP를 카이아로 바꿀 때 받는 개수는 비율 하나가 정하므로, 목표도 비율로 잡는다."""
    head, sep, t = line.rpartition("@")
    if not sep:
        return None
    pct = t.strip().endswith("%")
    goals, floors = [], []
    for one in t.split(","):
        one = one.strip().rstrip("%")
        low = one[:1] in ("v", "V")
        try:
            (floors if low else goals).append(float(one[1:] if low else one))
        except ValueError:
            pass                         # 오타 한 칸 때문에 줄 전체를 잃지는 않는다
    return (sorted(goals), pct, sorted(floors)) if goals or floors else None


def cut(name):
    """브랜드는 약칭으로, 그래도 길면 잘라서 위젯 폭 고정. 한글은 두 칸으로 계산."""
    for full, short in BRAND.items():
        if name.startswith(full + " "):
            name = short + " " + name[len(full) + 1:]
            break
    w = 0
    for i, ch in enumerate(name):
        w += 2 if ord(ch) > 0x2E80 else 1
        if w > NAME_W:
            return name[:i] + "…"
    return name


def mix(a, b, t):
    """색 a와 b를 t 비율로 섞기 (t=0 -> a, t=1 -> b)."""
    t = max(0.0, min(1.0, t))
    ca, cb = (int(a[1:][i:i + 2], 16) for i in (0, 2, 4)), (int(b[1:][i:i + 2], 16) for i in (0, 2, 4))
    return "#%02x%02x%02x" % tuple(round(x + (y - x) * t) for x, y in zip(ca, cb))


def theme():
    """80 = 지금 보이는 상태. 그 아래는 배경에 묻히고, 위로는 더 또렷해짐."""
    t = cfg["text_op"] / 100.0
    for key, base, hi in (("fg", FG, FG_HI), ("dim", DIM, FG_HI),
                          ("up", UP, UP_HI), ("down", DOWN, DOWN_HI)):
        THEME[key] = mix(BG, base, t / 0.8) if t <= 0.8 else mix(base, hi, (t - 0.8) * 2.5)
    if TRANSPARENT:
        root.attributes("-alpha", 1.0)                          # 글자 창은 항상 또렷하게
        back.configure(bg=BG)
        back.attributes("-alpha", cfg["bg_op"] / 100.0)         # 바탕만 흐려진다
    else:
        root.attributes("-alpha", cfg["bg_op"] / 100.0)         # 뚫기가 안 되면 예전처럼
    for sym in band_row:
        band_note(sym)
    for sym in amt_lbl:
        amt_note(sym)
    draw_board()
    total_paint()
    for sym in rows:
        nm, p, c, _ = rows[sym]
        nm.config(fg=THEME["fg"])
        p.config(fg=THEME["fg"])
        if sym in last:
            paint(sym, last[sym])
        else:
            c.config(fg=THEME["dim"])


def band_note(sym):
    """교환비율 줄 밑의 흐린 한 줄: "최근 30일 42.8~49.1 중 24%". 항상 보인다.

    위 칸의 바닥권/고점권이 무엇을 기준으로 한 말인지 눈으로 보이게 하는 것이 전부다.
    구간 위치(%)는 **반드시 이 줄에** 둔다 — 오른쪽 칸에 두면 옆줄들의 '오늘 등락'과
    모양이 같아 마이너스로 읽힌다(2026-09-28, 같은 질문을 세 번 받았다).
    여기서는 바로 왼쪽에 42.8~49.1 이 있어 "무엇의 24%"가 눈으로 이어진다.
    '중' 한 글자가 '변동'이 아니라 '그 안에서의 자리'임을 말해 준다.

    ⚠️ 여기에 오늘 금액·전일값·목표 단을 더 붙이지 마라. 한때 펼치면 그렇게 길어지게
    만들었다가 "아래쪽으로 자꾸 정보가 보인다"는 지적을 받았다(2026-09-28).
    자세한 수치는 퍼센트 오른쪽의 '±금액' 칸(amt_note)이 맡는다."""
    bl = band_row.get(sym)
    if not bl:
        return
    _, lo, hi = ratio_band.get(sym) or ("", 0, 0)
    text = ""
    if hi > lo:
        text = "최근 %d일 %.1f~%.1f" % (RANGE_DAYS, lo, hi)
        if sym in band_pos:
            text += " 중 %d%%" % round(band_pos[sym])
    bl.config(text=text, fg=THEME["dim"], bg=panel_bg())
    (bl.grid_remove if not text else bl.grid)()     # 빈 줄은 자리를 차지하지 않게


def amt_note(sym):
    """퍼센트 오른쪽의 '±금액' 칸. 펼쳤을 때만 보인다(전 종목 한꺼번에).
    오른쪽 칸은 비율(%)이니 여기엔 그 칸에 없는 **오른 금액**을 적는다."""
    d = amt_lbl.get(sym)
    if not d:
        return
    if not cfg.get("detail_open") or sym not in last:
        d.grid_remove()
        return
    price, diff, pct, dec, _ = last[sym]
    sign = "+" if diff > 0 else ""           # 음수는 fmt 가 이미 붙여 준다
    d.config(text=sign + fmt(diff, dec), bg=panel_bg(),
             fg=THEME["up"] if diff > 0 else THEME["down"] if diff < 0 else THEME["dim"])
    d.grid()


def band_toggle(sym=None):
    """아무 줄이나 클릭 -> **전 종목**의 '±금액' 칸을 한꺼번에 보였다 숨겼다.
    처음엔 줄마다 따로 폈는데, 사용자가 원한 건 한 번에 전체가 나오는 것이었다(2026-09-28).
    창 폭이 바뀌므로 배경도 같이 맞춘다."""
    cfg["detail_open"] = not cfg.get("detail_open")
    save(cfg)
    for k in list(amt_lbl):
        amt_note(k)
    total_paint()
    sync_back()
    place_panel()


# ── 분배금 공지판 ─────────────────────────────────────────
# 처음엔 최근 공지 3줄이었는데, SOL 이 먼저 올리고 나머지가 하루 안에 몰려 나오면 줄이 밀려
# 못 보는 게 생겼다. 그래서 '불 켜지는 판'으로 바꿨다(2026-10-03 사용자 설계):
#   월중 │ K T A P R S H KW     공지가 뜬 회사 칸에 불이 켜지고, 그 줄 이름(월중/월말)도 켜진다.
#   월말 │ K T A P R S H KW     불은 **지급일이 지나면** 꺼진다. 새로 켜진 칸은 누를 때까지 깜박인다.
#   09.28 KODEX 9월 월말배당     가장 최근 공지 한 줄(공시일·회사·몇 월 무슨 배당까지만).
board = {}                               # (회사, 회차) -> {pub, pay, base, url, key, lit}
board_new = set()                        # 새로 켜졌는데 아직 안 누른 칸의 키
chips = {}                               # 회사 -> 라벨(한 벌. 지금 켜진 회차 기준으로 칠한다)
cyc_lbl = {}                             # 회차 -> 줄 이름 라벨
board_line = []                          # 맨 아래 한 줄 라벨
board_on = [False]


def md_date(s, today):
    """'9월 28일'·'9/28'·'10월 02일' -> 날짜. 연도는 오늘에 가장 가까운 해(12월→1월 넘어감 대비)."""
    m = re.search(r"(\d{1,2})\s*[월/.]\s*(\d{1,2})", str(s or ""))
    if not m:
        return None
    best = None
    for y in (today.year - 1, today.year, today.year + 1):
        try:
            c = datetime.date(y, int(m.group(1)), int(m.group(2)))
        except ValueError:
            continue
        if best is None or abs((c - today).days) < abs((best - today).days):
            best = c
    return best


def kst_today():
    return datetime.datetime.now(datetime.timezone(datetime.timedelta(hours=9))).date()


def board_of(j, today):
    """예비본에서 회사·회차별 최신 공지를 뽑는다. 불은 '공시일 ≤ 오늘 ≤ 지급일' 동안만 켜진다."""
    out = {}
    for k in ISSUER:
        v = (j.get("dist") or {}).get(k) or {}
        if not v.get("success", True):
            continue
        nts = ((j.get("notices") or {}).get(k) or {}).get("items") or []
        for it in v.get("items") or []:
            cyc, sc = it.get("cycle"), it.get("sched") or {}
            if cyc not in CYCLES or (k, cyc) in out:
                continue
            pub, pay = md_date(sc.get("공시일"), today), md_date(sc.get("지급일"), today)
            base = md_date(sc.get("기준일"), today)
            if not pay:
                continue
            # 원문 주소: 공시일과 같은 날짜의 공지, 없으면 맨 위 공지
            ds = pub.strftime("%Y.%m.%d") if pub else ""
            url = next((n.get("url") for n in nts if n.get("date") == ds), (nts[0].get("url") if nts else ""))
            out[(k, cyc)] = {"pub": pub, "pay": pay, "base": base, "url": url or "",
                             "key": "%s|%s|%s" % (k, cyc, pay.isoformat()),
                             "lit": (pub is None or pub <= today) and today <= pay}
    return out


def fetch_live():
    """백엔드 공개 액션에서 지금 값. 예비본과 같은 모양 {dist, notices}. 못 받으면 None."""
    try:
        get = lambda a: json.loads(urllib.request.urlopen(urllib.request.Request(
            LIVE_API + "?action=" + a, headers={"User-Agent": "Mozilla/5.0"}), timeout=40).read().decode("utf-8"))
        d = get("getDistributionAll")
        if d.get("sources"):
            try:
                n = get("getEtfNoticesAll").get("sources") or {}
            except Exception:
                n = {}
            return {"dist": d["sources"], "notices": n}
    except Exception:
        pass
    return None


def fetch_snapshot():
    """지금 값(백엔드) 먼저, 안 되면 공개 예비본. 예비본은 위젯 코드 갱신과 같은 우회 순서(raw→api→jsdelivr)."""
    live = fetch_live()
    if live:
        return live
    for url, name in NOTICE_SRC:
        try:
            raw = urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=10).read()
            if name == "api":
                raw = base64.b64decode(json.loads(raw)["content"])
            j = json.loads(raw.decode("utf-8"))
            if j.get("dist"):
                return j
        except Exception:
            continue
    return None


def notice_loop():
    def work():
        j = fetch_snapshot()
        root.after(0, board_paint, j)
    Thread(target=work, daemon=True).start()
    root.after(NOTICE_SEC * 1000, notice_loop)


def board_paint(j):
    """새로 받은 판을 반영한다. 처음 켠 PC 는 이미 켜져 있던 칸을 깜박이지 않는다(조용히 켜 둔다)."""
    global board
    if j is not None:
        board = board_of(j, kst_today())
        seen = cfg.get("notice_seen") if isinstance(cfg.get("notice_seen"), list) else []
        # 처음 켰거나 3줄 시절의 옛 기록뿐이면, **지금 켜져 있는 칸만** '본 것'으로 시작한다.
        # (아직 안 뜬 공지까지 넣으면 나중에 떠도 안 깜박인다 — 시험에서 RISE 9/14 가 그랬다.)
        # 'v2' 표식: 켜진 칸이 하나도 없는 날 처음 켜도 매번 초기화되지 않게.
        if "v2" not in seen:
            seen = ["v2"] + [b["key"] for b in board.values() if b["lit"]]
            cfg["notice_seen"] = seen
            save(cfg)
        board_new.clear()
        # 깜박임은 **분배금 지급기준일까지만**. 지난 뒤엔 누르지 않았어도 멈추고 불만 지급일까지 켜 둔다
        # (2026-10-19 사용자: "월중 깜빡이는 게 너무 오랫동안 깜빡인다, 기준일 지나면 없애도록").
        t = kst_today()
        board_new.update(b["key"] for b in board.values()
                         if b["lit"] and b["key"] not in seen and (not b["base"] or t <= b["base"]))
    else:
        # 못 받았어도 날짜는 흐른다 — 지급일이 지난 칸은 끈다
        t = kst_today()
        for b in board.values():
            b["lit"] = (b["pub"] is None or b["pub"] <= t) and t <= b["pay"]
            if b["base"] and t > b["base"]:
                board_new.discard(b["key"])
    draw_board(j is None)


def board_text(stale=False):
    """맨 아래 한 줄: 가장 최근 공지 '09.28 KODEX 9월 월말배당'."""
    t = kst_today()                      # 아직 공시 전인 것(미래 날짜)은 빼고
    pool = [(b["pub"] or b["pay"], k, c, b) for (k, c), b in board.items() if (b["pub"] or b["pay"]) <= t]
    if not pool:
        return "공지: 못 받음" if stale else "", False
    lit = [x for x in pool if x[3]["lit"]]
    pub, k, c, b = max(lit or pool, key=lambda x: (x[0], x[1]))
    mon = (b["base"] or b["pay"]).month
    text = "%s %s %d월 %s배당" % (pub.strftime("%m.%d"), ISSUER[k], mon, c)
    return text + (" · 못 받음" if stale else ""), bool(lit)


def active_cycle():
    """지금 켜진 회차(월중/월말). 둘 다 켜졌으면 더 최근에 공시된 쪽. 없으면 None.
    배지를 회차마다 두 벌 두지 않고 한 벌만 두므로(2026-10-19 사용자: "4줄일 필요 없이"),
    어느 회차로 칠할지 여기서 정한다."""
    lit = [((b["pub"] or b["pay"]), c) for (k, c), b in board.items() if b["lit"]]
    return max(lit)[1] if lit else None


def draw_board(stale=False):
    if not chips:
        return
    on = board_on[0]
    cyc = active_cycle()
    for k, lbl in chips.items():
        b = board.get((k, cyc)) if cyc else None
        lit = bool(b and b["lit"])
        blink = lit and b["key"] in board_new and on
        col = CHIP_COLOR[k]
        # 켜짐 = 회사 색으로 꽉 찬 아이콘(흰 글자), 깜박일 땐 바탕만 빠져 회사 색 글자, 꺼짐 = 흐린 회색
        lbl.config(bg=col if lit and not blink else panel_bg(),
                   fg="#ffffff" if lit and not blink else (col if lit else LINE),
                   highlightbackground=col if lit else LINE)
    for c, lbl in cyc_lbl.items():
        lbl.config(fg=THEME["fg"] if c == cyc else LINE, bg=panel_bg())
    text, lit = board_text(stale)
    if board_line:
        board_line[0].config(text=text, fg=THEME["fg"] if lit else THEME["dim"], bg=panel_bg())


def chip_click(k):
    """켜진 칸을 누르면 그 공지 원문을 열고, 깜박임을 멈춘다."""
    cyc = active_cycle()
    b = board.get((k, cyc)) if cyc else None
    if not b:
        return
    if b["key"] in board_new:
        board_new.discard(b["key"])
        cfg["notice_seen"] = ["v2", b["key"]] + [x for x in (cfg.get("notice_seen") or [])
                                                 if x not in ("v2", b["key"])][:100]
        save(cfg)
    draw_board()
    if b["url"]:
        webbrowser.open(b["url"])


def notice_blink():
    board_on[0] = not board_on[0]
    if board_new:
        draw_board()
    root.after(600, notice_blink)


total_w = []                             # [이름, 값, %, ±금액, 밑줄] — build() 가 만든다
total_last = [None]                      # 직전에 받은 값(못 받아도 그대로 보여준다)
total_ok = [0.0]


def total_code():
    try:
        with open(os.path.join(os.path.expanduser("~"), "claude-memory", "ticker", "phone_code.txt"),
                  encoding="utf-8") as f:
            c = f.read().strip()
        return c if re.match(r"^[a-z2-9]{8}$", c) else None
    except Exception:
        return None


def total_loop():
    code = total_code()
    if code:
        def work():
            try:
                j = get(RELAY + "?total=" + code)
                t = j.get("total") or {}
                if t.get("value"):
                    total_last[0] = t
                    total_ok[0] = time.time()
            except Exception:
                pass
            root.after(0, total_paint)
        Thread(target=work, daemon=True).start()
    root.after(TOTAL_SEC * 1000, total_loop)


def total_paint():
    if not total_w or not THEME:
        return
    nm, p, c, d, sub = total_w
    t = total_last[0]
    if not t:
        sub.config(text="총평가: 받는 중…", fg=THEME["dim"])
        return
    diff, pct = t.get("diff", 0), t.get("pct", 0.0)
    tone = THEME["up"] if diff > 0 else THEME["down"] if diff < 0 else THEME["dim"]
    p.config(text="%.2f억" % (t["value"] / 1e8), fg=THEME["fg"])
    c.config(text="%+.2f%%" % pct, fg=tone)
    d.config(text=("+" if diff > 0 else "") + fmt(diff, 0), fg=tone)
    if cfg.get("detail_open"):
        d.grid()
    else:
        d.grid_remove()
    stale = time.time() - total_ok[0] > TOTAL_SEC * 3
    part = " · 등락 %d/%d종목" % (t["n"] - t["noPrev"], t["n"]) if t.get("noPrev") else ""
    sub.config(text="오늘 %s원 · %s 기준%s%s" % (("+" if diff > 0 else "") + fmt(diff, 0), t.get("at", ""),
                                                part, " · 못 받음(직전 값)" if stale else ""),
               fg=THEME["dim"])


def repaint(w, old, new):
    """창 안에서 옛 바탕색을 쓰던 것만 새 색으로 바꾼다(입력칸 등 다른 색은 그대로)."""
    try:
        if str(w.cget("bg")) == old:
            w.configure(bg=new)
    except Exception:
        pass
    for child in w.winfo_children():
        repaint(child, old, new)


def set_bg(color, win=None):
    """바탕색 변경. 종목 줄은 만들 때 색이 박히므로 다시 그린다."""
    global BG
    old, BG = BG, color
    cfg["bg_color"] = color
    repaint(root, old, BG)
    if win is not None:
        repaint(win, old, BG)
    build()
    theme()
    save(cfg)


def groups_of(tickers):
    """--- 를 기준으로 그룹 나누기."""
    gs, cur = [], []
    for line in tickers:
        if line.strip().startswith(SEP):
            gs.append(cur)
            cur = []
        else:
            cur.append(line)
    gs.append(cur)
    return [g for g in gs if g]


def visible():
    """접지 않은 그룹의 종목 줄만."""
    gs = groups_of(cfg["tickers"])
    return [x for i, g in enumerate(gs) for x in g if not cfg["collapsed"][i]]


def num(s):
    return float(str(s).replace(",", ""))


def fmt(v, dec):
    return f"{v:,.{dec}f}"


def get(url):
    return json.load(urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=10))


def naver(kind, syms):
    """국내 실시간. kind: stock(종목코드) 또는 index(KOSPI/KOSDAQ). 한 번에 여러 개."""
    out = {}
    for d in get(NAVER.format(kind, ",".join(syms)))["datas"]:
        price, diff = num(d["closePrice"]), num(d["compareToPreviousClosePrice"])
        out[d["itemCode"]] = (price, diff, num(d["fluctuationsRatio"]), 0, d.get("stockName"))
    return out


def bithumb(syms):
    """국내 코인 시세(빗썸). 야후는 해외 평균가라 국내 거래소와 차이가 큼.
    ⚠️ 등락률 기준은 거래소마다 다르다 — 빗썸 화면은 자정, 업비트 화면은 09시,
    '24시간 전 대비'는 또 다른 값이다(2026-08-21 XRP: 13.4 / 9.2 / 20.3%).
    보고 있는 화면과 같아야 하므로 빗썸 '변동(당일)'과 같은 prev_closing_price(전일 종가)를
    기준으로 쓴다. opening_price(자정 시가)는 한 틱 뒤라 미묘하게 어긋난다 — 2026-08-29
    KAIA에서 0.21%p(-7.35 vs 화면 -7.14) 벌어졌고, 교환비율 줄에서 더 증폭됐다."""
    out, lag = {}, 0.0
    for s in syms:
        v = get(BITHUMB.format(s.split("-")[0]))["data"]
        price, prev = float(v["closing_price"]), float(v["prev_closing_price"])
        ts = float(v.get("date") or 0) / 1000.0   # 응답에 박힌 거래소 시각
        lag = max(lag, time.time() - ts if ts else 0.0)
        diff = price - prev
        out[s] = (price, diff, diff / prev * 100 if prev else 0.0,
                  0 if price >= 100 else 2, None)
    coin_lag[0] = max(0.0, lag)
    return out


def kst_day():
    """오늘 날짜(KST). 코인 등락률 기준인 자정이 언제인지 판단할 때 쓴다."""
    return datetime.datetime.now(datetime.timezone(datetime.timedelta(hours=9))).strftime("%Y%m%d")


def kst_midnight_open(market):
    """오늘 00시(KST) 시가. 빗썸 화면과 같은 기준으로 맞추기 위함. 하루 한 번만 조회."""
    now = datetime.datetime.now(datetime.timezone(datetime.timedelta(hours=9)))
    day = now.strftime("%Y%m%d")
    if midnight.get(market, ("",))[0] != day:
        to = (now.replace(hour=0, minute=0, second=0, microsecond=0)
              + datetime.timedelta(hours=1)).astimezone(datetime.timezone.utc)
        try:
            c = get(UPCANDLE.format(market, to.strftime("%Y-%m-%dT%H:%M:%S")))
            midnight[market] = (day, c[0]["opening_price"])
        except Exception:
            return None
    return midnight[market][1]


def upbit(syms):
    """빗썸이 막혔을 때 쓰는 대체 소스. 업비트 화면 기준(09시)이 아니라 빗썸에 가깝게
    자정 시가를 기준으로 계산한다(빗썸의 전일 종가와는 한 틱 차이)."""
    markets = ",".join("KRW-" + x.split("-")[0] for x in syms)
    out = {}
    for d in get(UPBIT + markets):
        price = d["trade_price"]
        prev = kst_midnight_open(d["market"]) or d["prev_closing_price"]
        diff = price - prev
        out[d["market"].split("-")[1] + "-KRW"] = (
            price, diff, diff / prev * 100 if prev else 0.0, 0 if price >= 100 else 2, None)
    return out


def gecko(syms):
    """거래소가 막힌 곳에서 쓰는 우회 경로. 코인게코가 중계하는 **빗썸** 원화 시세를 받는다.
    `api.bithumb.com` 이 막혀도 코인게코는 열려 있는 망이 있다(2026-09-01 학교에서 확인).
    화면을 그리는 데는 안 쓴다 — 무료 등급이라 5초 주기를 못 견딘다. 몇 분에 한 번 불러
    김치프리미엄만 최신으로 맞추고, 시세 자체는 종전대로 야후로 5초마다 그린다."""
    want = {s.split("-")[0]: s for s in syms if s.split("-")[0] in GECKO_ID}
    if not want:
        return {}
    out = {}
    for t in get(GECKO.format(",".join(GECKO_ID[b] for b in want)))["tickers"]:
        k = want.get(t.get("base"))
        if k and t.get("target") == "KRW" and t.get("last") and not t.get("is_stale"):
            out[k] = float(t["last"])
    return out


def kst_midnight_ts():
    """오늘 한국시간 자정의 유닉스 시각. 빗썸 '변동(당일)'의 기준점이다."""
    now = datetime.datetime.now(datetime.timezone(datetime.timedelta(hours=9)))
    return int(now.replace(hour=0, minute=0, second=0, microsecond=0).timestamp())


def gecko_mid(syms):
    """오늘 한국시간 자정의 해외 시세(원화)를 받아 둔다. 하루 한 번이면 된다."""
    day, t = kst_day(), kst_midnight_ts()
    for k in syms:
        b = k.split("-")[0]
        if b not in GECKO_ID or (coin_mid.get(k) or ("",))[0] == day:
            continue
        pts = get(GECKO_MID.format(GECKO_ID[b], t, t + 3600))["prices"]
        if pts:
            coin_mid[k] = (day, pts[0][1])


def gecko_now(syms):
    """해외 시세 지금 값(원화). 자정 대비 비율을 **코인게코 안에서만** 내기 위한 짝이다 —
    야후 값과 섞어 나누면 두 출처의 시세 차이가 등락률에 그대로 실린다."""
    ids = {GECKO_ID[k.split("-")[0]]: k for k in syms if k.split("-")[0] in GECKO_ID}
    if not ids:
        return {}
    d = get(GECKO_NOW.format(",".join(ids)))
    return {k: d[i]["krw"] for i, k in ids.items() if (d.get(i) or {}).get("krw")}


def gecko_band(keys):
    """교환비율 줄의 최근 30일 최저~최고. 하루 한 번이면 된다.
    비율의 하루치 등락은 매일 기준이 리셋돼 갈아탈 때 쓸모가 없다. 정작 필요한 건
    "지금 그 구간의 어디쯤인가"다 — 낮으면 A가 B보다 싼 편, 높으면 비싼 편."""
    day = kst_day()
    for k in keys:
        if RATIO not in k or (ratio_band.get(k) or ("",))[0] == day:
            continue
        ids = [GECKO_ID.get(x.split("-")[0]) for x in k.split(RATIO, 1)]
        if not all(ids):
            continue
        # 시각(시간 단위)으로 짝을 맞춘다. 인덱스로 맞추면 두 코인의 시작점이 다를 때 어긋난다.
        a, b = ({int(t // 3600000): v for t, v in
                 get(GECKO_HIST.format(i, RANGE_DAYS))["prices"]} for i in ids)
        rs = [a[h] / b[h] for h in a.keys() & b.keys() if b[h]]
        if len(rs) >= 5:
            ratio_band[k] = (day, min(rs), max(rs))


def yahoo(syms):
    """해외·코인·환율. 한 번의 요청으로 전 종목."""
    out = {}
    for r in get(SPARK + urllib.parse.quote(",".join(syms)))["spark"]["result"]:
        m = r["response"][0]["meta"]
        # 야후는 정규장 값과 함께 **장 전후를 포함한 값**(fullday…)도 같은 응답에 준다.
        # 미국 종목은 한국 시간 대부분이 정규장 밖이라, 정규장 값만 쓰면 어제 종가를
        # "지금 값"으로 보여주고 등락률도 어제 것이 된다 — 2026-09-04 PLTR: 위젯이
        # 182.53 +7.71%(어제 움직임)를 띄우는 동안 증권사 화면은 180.63 -1.04%였다.
        if m.get("fulldayPrice") and m.get("fulldayChangePercent") is not None:
            price, diff = m["fulldayPrice"], m.get("fulldayChange") or 0.0
            pct = m["fulldayChangePercent"]
        else:
            price = m["regularMarketPrice"]
            prev = m.get("chartPreviousClose") or price
            diff = price - prev
            pct = diff / prev * 100 if prev else 0.0
        # 원화 표시 자산은 정수, 환율과 달러 종목은 소수 둘째 자리까지
        dec = 2 if r["symbol"].endswith("=X") or m.get("currency") != "KRW" else 0
        out[r["symbol"]] = (price, diff, pct, dec, None)
    return out


def relay_row(sym, won):
    """코인게코가 중계한 빗썸 원화가를 그대로 한 줄로 만든다.
    거래소가 막혔을 때 쓸 수 있는 가장 가까운 값이다 — 야후 x 프리미엄은 한 단계를 더 거치므로
    그만큼 어긋난다(2026-09-23). 등락 기준가도 같은 코인게코 안에서 잰 자정값이라
    출처가 섞이지 않는다. 기준가가 아직 없으면 등락률을 못 내므로 None 을 준다."""
    day, prev = coin_base.get(sym) or ("", 0)
    if day != kst_day() or not prev:
        return None
    diff = won - prev
    return (won, diff, diff / prev * 100, 0 if won >= 100 else 2, None)


def convert(sym, far):
    """국내 거래소가 막혔을 때, 해외 시세(far)에 마지막으로 잰 비율을 곱해 국내가를 추정한다.
    등락률은 국내 자정 시가(빗썸 화면 기준)를 알고 있으면 그걸 쓰고, 없으면 해외 기준."""
    r = coin_prem.get(sym) or 1.0
    price = far[0] * r
    day, prev = coin_base.get(sym) or ("", 0)
    if day != kst_day() or not prev:
        prev = (far[0] - far[1]) * r
    diff = price - prev
    return (price, diff, diff / prev * 100 if prev else 0.0,
            0 if price >= 100 else 2, None)


def read(path):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return {}


def write(path, data):
    with open(path, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)


def load():
    """스크립트 옆 파일(그 PC 설정) 위에 공용 저장소의 종목 목록을 덮어쓴다."""
    mine = read(LOCAL)
    cfg = {**DEFAULT, **mine}
    if mine and "bg_color" not in mine:
        # 옛 눈금은 20~100이 알파 0.76~1.0이었다. 보이던 밝기 그대로 새 눈금으로 옮긴다.
        cfg["bg_op"] = round(70 + cfg["bg_op"] * 0.3)
    if SHARED:
        sync()                                     # 다른 PC가 바꾼 목록을 먼저 받아온다
        tickers = read(SHARED).get("tickers")
        if tickers:
            cfg["tickers"] = tickers
        else:
            write(SHARED, {"tickers": cfg["tickers"]})   # 공용이 비어 있으면 내 것으로 시작
            sync()
    return cfg


def save(cfg):
    write(LOCAL, cfg)
    # 목록을 고쳤을 때만 다른 PC로 올린다. 창 위치·접힘·불투명도는 그 PC에만 남는다.
    global pushed
    if SHARED and cfg["tickers"] != pushed:
        pushed = list(cfg["tickers"])
        write(SHARED, {"tickers": pushed})
        Thread(target=sync, daemon=True).start()


def adopt():
    """다른 프로그램(노치 고양이 설정창)이 공용 목록을 고쳤으면 그걸 받아들인다. 바뀌었으면 True.
    안 하면 켤 때 읽은 옛 목록을 들고 있다가, 설정을 저장하는 순간 그걸로 되돌려 버린다(2026-11-11)."""
    global pushed
    if not SHARED:
        return False
    tickers = read(SHARED).get("tickers")
    if not tickers or tickers == pushed:
        return False
    cfg["tickers"] = list(tickers)
    pushed = list(tickers)
    write(LOCAL, cfg)
    Thread(target=sync, daemon=True).start()       # 다른 PC로도 올린다
    return True


cfg = load()
pushed = list(cfg["tickers"])            # 마지막으로 올린 종목 목록
coin_prem.update(cfg.get("coin_prem") or {})
coin_usd.update(cfg.get("coin_usd") or {})
coin_mid.update(cfg.get("coin_mid") or {})
ratio_band.update({k: tuple(v) for k, v in (cfg.get("ratio_band") or {}).items()})
coin_base.update({k: tuple(v) for k, v in (cfg.get("coin_base") or {}).items()})
BG = cfg.get("bg_color") or BG           # 저장해 둔 바탕색으로 시작
rows = {}
alerts = {}                              # 반짝일 종목 -> 색
last = {}                                # 마지막 시세 (색만 다시 칠할 때 사용)
caps = []                                # 그룹 접기 버튼 (평소 숨김, 마우스 올리면 표시)
timer = None

root = tk.Tk()
root.overrideredirect(True)
root.attributes("-topmost", cfg["topmost"])
root.geometry("+40+40")

# 바탕과 글자를 창 두 개로 나눈다. Tk의 투명도(-alpha)는 창 전체에 걸려서 한 창에 두면
# 바탕을 흐리게 할 때 글자까지 같이 사라진다. 그래서 바탕은 back 창이 alpha로 그리고,
# 글자 창(root)은 바탕색 픽셀만 뚫어(-transparentcolor) 글자는 항상 또렷하게 남긴다.
back = tk.Toplevel(root)
back.overrideredirect(True)
back.attributes("-topmost", cfg["topmost"])
back.configure(bg=BG)
back.withdraw()

# ⛔ "바탕만 투명, 글자는 또렷하게"는 두 번 시도해서 두 번 실패했다(2026-08-24, 09-03).
# 색상키(-transparentcolor)로 글자 창을 뚫는 방식인데, 첫 번째는 글자 잔상, 두 번째는
# 바탕이 검은 사각형으로 따로 떠 버렸다. Tk의 -alpha는 창 전체에 걸리므로 창을 나누는
# 것 말고는 길이 없고, 그 길이 이 환경에서 안 된다. 되살리지 말 것 — 구조만 남겨 둔다.


def panel_bg():
    """시세창 안쪽 배경색. 뚫기가 되면 KEY(투명), 아니면 그냥 바탕색."""
    return KEY if TRANSPARENT else BG


root.configure(bg=panel_bg())
head = tk.Frame(root, bg=panel_bg())
head.pack(fill="x", padx=6, pady=(2, 0))
status = tk.Label(head, text="", bg=panel_bg(), fg=ACC, font=("Malgun Gothic", 7))
status.pack(side="left", padx=6)
newver = tk.Label(head, text="", bg=panel_bg(), fg="#ffcc4d", font=("Malgun Gothic", 7, "bold"), cursor="hand2")
newver.bind("<Button-1>", lambda e: webbrowser.open(RELEASE_PAGE))
gear = tk.Label(head, text="⚙", bg=panel_bg(), fg=ACC, font=("Segoe UI Symbol", 9), cursor="hand2")
gear.pack(side="right", padx=(8, 0))
body = tk.Frame(root, bg=panel_bg())
body.pack(fill="both", padx=6, pady=(0, 4))
# 시세 아래 분배금 공지판(포트폴리오 앱의 새 공지 알림과 같은 출처). 위 board_of() 설명 참고.
notice = tk.Frame(root, bg=panel_bg())
notice.pack(fill="x", padx=6, pady=(0, 4))
tk.Frame(notice, bg=LINE, height=1).pack(fill="x", pady=(0, 3))
# 칸 = 포트폴리오 앱 분배금 달력의 회사 배지(이름 전체·회사 색 바탕·흰 굵은 글자), 4곳씩 두 줄.
# 배지는 **한 벌**: 왼쪽 '월중/월말' 중 지금 해당하는 쪽만 켜지고, 배지는 그 회차로 칠한다
# (2026-10-19 사용자: "월중 월말 중 하나만 켜지게 하고 그에 해당하는 불만 켜 주면 되잖아, 4줄일 필요 없이").
_row = tk.Frame(notice, bg=panel_bg())
_row.pack(fill="x", pady=(1, 2))
_cyc = tk.Frame(_row, bg=panel_bg())
_cyc.pack(side="left", padx=(0, 4))
for _c in CYCLES:
    cyc_lbl[_c] = tk.Label(_cyc, text=_c, bg=panel_bg(), fg=LINE, font=("Malgun Gothic", 8, "bold"))
    cyc_lbl[_c].pack()
_grid = tk.Frame(_row, bg=panel_bg())
_grid.pack(side="left")
for _n, (_k, _t) in enumerate(ISSUER.items()):
    _l = tk.Label(_grid, text=_t, bg=panel_bg(), fg=LINE, font=("Malgun Gothic", 7, "bold"),
                  width=7, padx=0, pady=0, highlightthickness=1, highlightbackground=LINE,
                  cursor="hand2")
    _l.grid(row=_n // 4, column=_n % 4, padx=1, pady=1)
    _l.bind("<Button-1>", lambda e, k=_k: chip_click(k))
    chips[_k] = _l
board_line.append(tk.Label(notice, text="", bg=panel_bg(), fg=DIM, font=("Malgun Gothic", 8), anchor="w"))
board_line[0].pack(fill="x", pady=(2, 0))


RELEASE_PAGE = "https://github.com/%s/releases/tag/ticker" % REPO


def exe_update_check():
    """exe 로 돌 때만: 릴리스에 올라간 exe 지문(sha256)이 내 exe 와 다르면 '새 버전' 을 띄운다.
    받아서 실행하지 않는다 — 알려만 주고, 누르면 받는 곳이 열린다(2026-10-30). 하루 한 번."""
    if getattr(sys, "frozen", False):
        def work():
            try:
                import hashlib
                with open(sys.executable, "rb") as f:
                    mine = hashlib.sha256(f.read()).hexdigest()
                rel = get("https://api.github.com/repos/%s/releases/tags/ticker" % REPO)
                dig = [a.get("digest", "") for a in rel.get("assets", []) if a.get("name") == "RealtimeTicker.exe"]
                new = bool(dig and dig[0] and dig[0] != "sha256:" + mine)
                root.after(0, lambda: (newver.config(text="새 버전 있음 ▸" if new else ""),
                                       newver.pack(side="left", padx=4) if new else newver.pack_forget()))
            except Exception:
                pass                          # 못 물어봐도 위젯은 그대로 돈다
        Thread(target=work, daemon=True).start()
    root.after(24 * 3600 * 1000, exe_update_check)


def apply_sections():
    """공지판 켜고 끄기(2026-10-13 사용자: "위젯 총평가 같은 메뉴는 켜고 끌 수 있게"). 총평가는 build() 가 본다."""
    if cfg.get("show_board", True):
        notice.pack(fill="x", padx=6, pady=(0, 4), after=body)
    else:
        notice.pack_forget()


def sync_back(_=None):
    """배경 창을 글자 창에 딱 붙인다 — 자리·크기·보임 여부까지 전부.
    둘이 따로 놀면 한쪽 모니터에 바탕만, 다른 쪽에 글자만 남는다(2026-08-24에 겪음).
    그래서 root의 <Configure>/<Map>/<Unmap>에 걸어 두고 어떤 경로로 움직이든 따라오게 한다."""
    if not TRANSPARENT or syncing[0]:
        return                           # <Configure>에 걸려 있어 재진입하면 무한히 돈다
    syncing[0] = True
    try:
        root.update_idletasks()
        if not root.winfo_ismapped():
            back.withdraw()
            return
        w = root.winfo_width() or root.winfo_reqwidth()
        h = root.winfo_height() or root.winfo_reqheight()
        back.geometry("%dx%d+%d+%d" % (w, h, root.winfo_x(), root.winfo_y()))
        if not back.winfo_ismapped():
            back.deiconify()
        root.lift(back)                  # 글자 창이 항상 바탕 위에
    except tk.TclError:
        pass                             # 창이 닫히는 중이면 그냥 넘어간다
    finally:
        syncing[0] = False



def build():
    band_row.clear()
    amt_lbl.clear()
    for w in body.winfo_children():
        w.destroy()
    rows.clear()
    alerts.clear()
    caps.clear()
    gs = groups_of(cfg["tickers"])
    col = list(cfg.get("collapsed") or [])
    cfg["collapsed"] = (col + [False] * len(gs))[:len(gs)]
    r = 0
    for gi, group in enumerate(gs):
        shut = cfg["collapsed"][gi]
        strip = tk.Frame(body, bg=panel_bg())
        strip.grid(row=r, column=0, columnspan=4, sticky="ew")
        r += 1
        bar = tk.Frame(strip, bg=LINE, height=1)
        bar.pack(fill="x", expand=True, pady=7 if shut else 4)
        # place로 띄워서 창 크기에 영향 없음. 평소엔 숨김, 마우스 올리면 왼쪽에 나타남
        # 접힌 묶음은 '▸ 코스피 외 5' 를 늘 띄운다 — 선 한 줄만 남기면 종목이 사라진 줄 안다
        # (2026-10-19 사용자: "다른 데이터는 다 어디 감").
        first = split(group[0])[1]
        cap = tk.Label(strip, text=("▸ %s 외 %d" % (cut(first), len(group) - 1)) if shut else "▾",
                       bg=panel_bg(), fg=ACC, font=("Malgun Gothic", 7), cursor="hand2")
        cap.shut = shut
        caps.append(cap)
        if shut:
            cap.place(x=0, rely=0.5, anchor="w")
        for w in (strip, cap, bar):
            w.bind("<Button-1>", lambda e, i=gi: fold(i))
        if shut:
            continue
        for line in group:
            sym, name = split(line)
            tgt = target_of(line)
            if tgt:
                targets[sym] = tgt
            else:
                targets.pop(sym, None)
            given = name != sym                  # 직접 지정한 이름은 약칭 처리 안 함
            nm = tk.Label(body, text=name if given else cut(name), bg=panel_bg(), fg=FG,
                          font=("Malgun Gothic", 8, "bold"))
            nm.grid(row=r, column=0, sticky="w", padx=(0, 2))
            p = tk.Label(body, text="…", bg=panel_bg(), fg=FG, font=("Consolas", 9))
            c = tk.Label(body, text="", bg=panel_bg(), fg=DIM, font=("Consolas", 8))
            p.grid(row=r, column=1, sticky="e")
            c.grid(row=r, column=2, sticky="e", padx=(3, 0))
            rows[sym] = (nm, p, c, given)
            # 펼치면 퍼센트 **오른쪽에** '±금액' 한 칸이 붙는다. 아래로 줄을 늘리지 않는다 —
            # 밑줄로 오늘 금액·전일값을 보여 줬더니 "아래쪽으로 자꾸 정보가 보인다,
            # 현재가 옆 퍼센트 옆에 ±얼마 정도만 있으면 된다"는 지적을 받았다(2026-09-28).
            d = tk.Label(body, text="", bg=panel_bg(), fg=DIM, font=("Consolas", 8))
            d.grid(row=r, column=3, sticky="e", padx=(3, 0))
            if not cfg.get("detail_open"):
                d.grid_remove()
            amt_lbl[sym] = d
            # 교환비율 줄만, 그 밑에 기준이 되는 구간을 적는다. 숨겨 놓은 두 숫자로
            # 암산을 시키면 안 된다 — "42.8 의 24%" 를 머릿속으로 푸는 사람은 없다.
            # 무엇의 몇 달치인지도 화면에 적혀 있어야 한다(2026-09-28 지적).
            if RATIO in sym:
                band_row[sym] = bl = tk.Label(body, text="", bg=panel_bg(), fg=DIM,
                                              font=("Malgun Gothic", 7))
                bl.grid(row=r + 1, column=0, columnspan=4, sticky="w")
                r += 1
            for w in (nm, p, c, d) + ((band_row[sym],) if sym in band_row else ()):
                w.bind("<Button-1>", lambda e, k=sym: band_toggle(k))   # 아무 줄이나 누르면
                w.config(cursor="hand2")                                # 전 종목이 같이 펴진다
            tk.Frame(body, bg=ROWLINE, height=1).grid(row=r + 1, column=0, columnspan=4,
                                                      sticky="ew")
            r += 2
    # 맨 아래 총평가 줄(사용자 지정 2026-10-07: "맨 위 말고 맨 아래"). 코드가 있는 PC 에서만.
    total_w.clear()
    if total_code() and cfg.get("show_total", True):
        tk.Frame(body, bg=LINE, height=1).grid(row=r, column=0, columnspan=4, sticky="ew", pady=(2, 1))
        nm = tk.Label(body, text="총평가", bg=panel_bg(), fg=FG, font=("Malgun Gothic", 8, "bold"))
        p = tk.Label(body, text="…", bg=panel_bg(), fg=FG, font=("Consolas", 9))
        c = tk.Label(body, text="", bg=panel_bg(), fg=DIM, font=("Consolas", 8))
        d = tk.Label(body, text="", bg=panel_bg(), fg=DIM, font=("Consolas", 8))
        nm.grid(row=r + 1, column=0, sticky="w", padx=(0, 2))
        p.grid(row=r + 1, column=1, sticky="e")
        c.grid(row=r + 1, column=2, sticky="e", padx=(3, 0))
        d.grid(row=r + 1, column=3, sticky="e", padx=(3, 0))
        sub = tk.Label(body, text="", bg=panel_bg(), fg=DIM, font=("Malgun Gothic", 7))
        sub.grid(row=r + 2, column=0, columnspan=4, sticky="w")
        for w in (nm, p, c, d, sub):
            w.bind("<Button-1>", lambda e: band_toggle())
            w.config(cursor="hand2")
        total_w.extend([nm, p, c, d, sub])
    theme()                              # 총평가 줄도 여기서 칠한다(theme → total_paint). 그 전엔 THEME 이 비어 있다
    sync_back()                          # 줄 수가 바뀌면 배경 창 크기도 맞춘다


def hover(show):
    for cap in caps:
        if show or cap.shut:
            cap.place(x=0, rely=0.5, anchor="w")
        else:
            cap.place_forget()


def maybe_hide():
    x, y = root.winfo_pointerxy()
    inside = (root.winfo_rootx() <= x <= root.winfo_rootx() + root.winfo_width()
              and root.winfo_rooty() <= y <= root.winfo_rooty() + root.winfo_height())
    hover(inside)


def fold(i):
    """구분선 클릭 -> 그 그룹 접기/펴기. 접힌 그룹은 시세도 안 불러옴."""
    cfg["collapsed"][i] = not cfg["collapsed"][i]
    save(cfg)
    build()
    refresh()
    place_panel()
    root.after(1500, place_panel)        # 시세가 채워져 크기가 바뀌면 다시 붙임


def paint(sym, res):
    if sym not in rows:
        return
    nm, p, c, given = rows[sym]
    if res is None:
        c.config(text="err", fg=DIM)
        return
    last[sym] = res
    price, diff, pct, dec, name = res
    if name and not given and nm.cget("text") == sym:   # 코드만 넣었으면 종목명 자동 표시
        nm.config(text=cut(name))
    if abs(pct) >= ALERT:
        alerts[sym] = THEME["up"] if diff > 0 else THEME["down"]
    elif alerts.pop(sym, None):
        c.config(bg=panel_bg())
    text = fmt(price, dec)
    p.config(text=text, font=("Consolas", 7 if len(text) > 9 else 9))   # 자릿수 많으면 축소
    if sym in band_row:              # 목표를 걸었든 안 걸었든 기준 구간은 늘 보여준다
        band_note(sym)
    amt_note(sym)                    # 펼쳐 놨으면 퍼센트 옆에 ±금액
    want = targets.get(sym)
    if want:
        goals, floors = want[0], want[2]
        if want[1]:                      # "@80%" 는 30일 구간의 위치 -> 비율로 환산
            _, lo, hi = ratio_band.get(sym) or ("", 0, 0)
            conv = (lambda g: lo + (hi - lo) * g / 100) if hi > lo else None
            goals = [conv(g) for g in goals] if conv else []
            floors = [conv(g) for g in floors] if conv else []
        # 하한이 먼저다. 나빠진 것을 알리는 쪽이 늦으면 안 된다.
        under = [f for f in floors if price <= f]
        if under:
            c.config(text="\u25bc%g" % under[-1], fg=THEME["down"])
            alerts[sym] = THEME["down"]          # 내려가면 반짝인다
            return
        # 아직 안 닿은 가장 낮은 단을 겨눈다. 다 넘었으면 맨 위 단을 넘은 것이다.
        ahead = [g for g in goals if g > price]
        if goals:
            if ahead:
                c.config(text="\u2197%.1f%%" % ((ahead[0] / price - 1) * 100), fg=THEME["dim"])
                alerts.pop(sym, None)
            else:
                # 폭이 늘면 위젯이 넓어진다. "★ 도달"과 같은 네 칸을 넘기지 않는다.
                c.config(text="\u2605%g" % goals[-1], fg=THEME["up"])
                alerts[sym] = THEME["up"]        # 닿으면 반짝인다
            return
        if floors:                       # 하한만 걸어 둔 줄 — 아직 위에 있다
            c.config(text="\u25b3%.1f%%" % ((price / floors[-1] - 1) * 100), fg=THEME["dim"])
            alerts.pop(sym, None)
            return
    if sym in band_pos:                  # 교환비율 줄: 하루치 등락 대신 30일 구간 위치
        pos = band_pos[sym]              # 0 = 최근 30일 최저, 100 = 최고
        # 옛날엔 "↕24%" 로 적었는데, 옆줄들이 전부 '오늘 몇 % 올랐나'라서
        # 마이너스 24%로 읽혔다. 사용자가 같은 걸 세 번 물었다(9/07·9/21·9/28) —
        # 설명이 모자란 게 아니라 표시가 틀린 것이다. 숫자를 지우고 말로 적는다.
        # 비율이 높을수록 같은 XRP로 더 많이 받으니, 높은 쪽이 좋은 쪽이다.
        word, tone = (("고점권", "up") if pos >= 66 else
                      ("바닥권", "down") if pos < 33 else ("중간", "dim"))
        c.config(text=word, fg=THEME[tone])
    else:
        c.config(text=f"{pct:+.2f}%",
                 fg=THEME["up"] if diff > 0 else THEME["down"] if diff < 0 else THEME["dim"])


def blink(on=[False]):
    on[0] = not on[0]
    flash = next(iter(alerts.values()), None)          # 숨겨둬도 탭 버튼이 알려줌
    tab_btn.config(bg=flash if flash and on[0] else ACC,
                   fg="#e8ecf3" if flash and on[0] else "#0b0e14")
    for sym, color in list(alerts.items()):
        if sym in rows:
            c = rows[sym][2]
            c.config(bg=color if on[0] else panel_bg(), fg="#12151c" if on[0] else color)
    root.after(500, blink)


def schedule(sec):
    global timer
    if timer:
        root.after_cancel(timer)
    timer = root.after(int(sec * 1000), refresh)


def refresh():
    if adopt():
        build()
    def work():
        keys = [split(x)[0] for x in visible()]
        # "A/B" 는 교환비율 줄이다(1 A = 몇 B). 화면엔 비율만 뜨지만 시세는 둘 다 받아야 한다.
        need = []
        for k in keys:
            for one in (k.split("/") if RATIO in k else [k]):
                if one not in need:
                    need.append(one)
        groups = {"index": [], "stock": [], "coin": [], "yahoo": []}
        for k in need:
            groups["index" if k in INDEX else "stock" if CODE.match(k)
                   else "coin" if k.endswith("-KRW") else "yahoo"].append(k)

        data, wait = {}, 0
        for kind in ("index", "stock"):
            syms = groups[kind]
            if syms:
                try:
                    got = naver(kind, [INDEX.get(s, s) for s in syms])
                    data.update({s: got[INDEX.get(s, s)] for s in syms if INDEX.get(s, s) in got})
                except Exception:
                    pass
        if groups["coin"] and time.time() - coin_at[0] >= coin_gap[0] - 0.5:  # 0.5초는 흔들림 여유
            coin_at[0] = time.time()
            for source in (bithumb, upbit):          # 빗썸이 막히면 업비트로
                try:
                    data.update(source(groups["coin"]))
                    coin_ok[0] = time.time()
                    coin_gap[0] = COIN_SEC           # 잘 받아지면 계속 빠르게
                    coin_src[0] = "빗썸" if source is bithumb else "업비트"
                    break
                except Exception:
                    continue
            else:
                coin_gap[0] = COIN_SLOW              # 둘 다 막히면 물러섰다가 다시 시도
                coin_src[0] = "거래소 막힘"

        # 야후에는 코인도 같이 물어본다(요청은 그대로 한 번). 거래소가 살아 있을 땐 국내가와의
        # 비율을 재 두고, 막히면 그 비율로 해외 시세를 국내가로 환산해서 쓴다.
        # 야후에 원화 페어가 없는 코인(KAIA 등)은 달러 페어로 묻고 환율을 곱해 원화로 만든다.
        ext, ylist = {}, list(groups["yahoo"])
        # 한 번 실패했다고 영영 끄면, 일시적 오류 하나로 코인이 통째로 멈춘다 —
        # far 가 비면 환산도 코인게코 갱신도 못 하고 값이 그대로 굳는다(2026-09-21 실제 발생:
        # 상단에 "거래소 막힘"이 뜬 채 KAIA 가 실제 시세와 벌어졌다). 잠시 뒤 다시 시도한다.
        if not coin_ext[0] and time.time() - ext_off[0] > EXT_RETRY:
            coin_ext[0] = True
        if coin_ext[0]:
            for k in groups["coin"]:
                for sym in (coin_usd[k], FX) if k in coin_usd else (k,):
                    if sym not in ylist:
                        ylist.append(sym)
        if ylist:
            try:
                ext = yahoo(ylist)
            except urllib.error.HTTPError as e:
                wait = 60 if e.code == 429 else 0    # 요청 과다 -> 1분 쉬었다 재시도
            except Exception:
                try:                                 # 코인 심볼 탓이면 주식만이라도 받는다
                    ext = yahoo(groups["yahoo"]) if groups["yahoo"] else {}
                    coin_ext[0], ext_off[0] = False, time.time()
                except Exception:
                    pass
        data.update({k: v for k, v in ext.items() if k not in groups["coin"]})

        # 코인의 해외 시세를 원화 기준으로 모은다. 원화 페어가 없으면 달러 페어 x 환율.
        far, fx = {}, ext.get(FX)
        for k in groups["coin"]:
            if k in ext:
                far[k] = ext[k]
            elif k in coin_usd and fx and ext.get(coin_usd[k]):
                usd, diff, pct = ext[coin_usd[k]][:3]
                # 등락률은 달러 기준 그대로 둔다 — 환율 변동이 안 섞인 코인 자체의 움직임이다.
                won = usd * fx[0]
                far[k] = (won, diff * fx[0], pct, 0 if won >= 100 else 2, None)
            elif ext and coin_ext[0] and k not in coin_usd:
                coin_usd[k] = k.split("-")[0] + "-USD"   # 원화 페어가 없다 -> 다음 조회부터 달러로

        blocked = time.time() - coin_ok[0] > 30      # 한두 번 걸러도 직전 값이 아직 쓸 만하다
        # 거래소가 막힌 곳에서는 코인게코가 중계하는 빗썸 시세로 김치프리미엄을 다시 잰다.
        # 이게 없으면 집에서 마지막으로 잰 옛 비율로 하루 종일 환산한다(1~3% 어긋난다).
        # 코인 구성이 달라지면 잠금을 무시하고 바로 다시 묻는다. 켜자마자 한 사이클은
        # 원화 페어 없는 코인(KAIA)이 far 에 없어서 그 코인만 옛 비율로 남기 때문이다.
        # far(야후)가 비어도 불러야 한다. 코인게코는 빗썸 가격을 그 자체로 주므로
        # 야후가 같이 막힌 망에서도 이것만 있으면 화면을 그릴 수 있다(2026-09-23).
        key = ",".join(sorted(groups["coin"]))
        if blocked and key and (key != gecko_key[0] or time.time() - gecko_at[0] > GECKO_SEC):
            gecko_at[0], gecko_key[0] = time.time(), key
            try:
                kr = gecko(groups["coin"])
                if kr:
                    gecko_ok[0] = time.time()    # 화면값의 출처를 정확히 밝히기 위해 남긴다
                    gecko_px.update(kr)
                for k, won in kr.items():
                    if far.get(k) and far[k][0]:
                        coin_prem[k] = won / far[k][0]
                # 등락률 기준(빗썸 '변동(당일)' = 전일 종가 ≈ 한국시간 자정)도 여기서 맞춘다.
                # 하루에 한 번만 정한다 — 기준가가 흔들리면 등락률이 같이 떨렁거린다.
                # 거래소가 직접 준 값이 있으면 그게 정확하므로 건드리지 않는다(날짜로 구분).
                if any((coin_mid.get(k) or ("",))[0] != kst_day() or
                       (coin_base.get(k) or ("",))[0] != kst_day() for k in kr):
                    gecko_mid(groups["coin"])
                    gnow = gecko_now(groups["coin"])
                    for k, won in kr.items():
                        day, mid = coin_mid.get(k) or ("", 0)
                        if day == kst_day() and mid and gnow.get(k) and \
                                (coin_base.get(k) or ("",))[0] != kst_day():
                            coin_base[k] = (day, won * mid / gnow[k])
            except Exception:
                pass                                 # 막혔거나 요청이 잦으면 옛 비율로 계속 간다
        # 연결은 좋은 순서대로 고른다: 빗썸 직접 > 업비트 직접 > 코인게코(빗썸 중계) > 야후 환산.
        # 앞의 둘은 위에서 이미 시도했고, 여기서 남은 코인을 아래 둘로 메운다.
        relay, conv, raw = [], [], []                # 중계 / 환산 / 그중 환산비가 없어 해외 원값인 것
        fresh = time.time() - gecko_ok[0] < GECKO_SEC * 2
        for k in groups["coin"]:
            if k in data:                            # 거래소에서 받았다 -> 해외와의 비율을 기억
                if far.get(k) and far[k][0]:
                    coin_prem[k] = data[k][0] / far[k][0]
                    coin_base[k] = (kst_day(), data[k][0] - data[k][1])
                continue
            if not blocked:
                continue
            row = relay_row(k, gecko_px[k]) if fresh and k in gecko_px else None
            if row:
                data[k] = row
                relay.append(k)
            elif far.get(k):
                data[k] = convert(k, far[k])
                conv.append(k)
                if k not in coin_prem:
                    raw.append(k)
        # 출처를 정확히 밝힌다. 표시가 실제 데이터 경로보다 좋아 보여도, 나빠 보여도 안 된다 —
        # 둘 다 틀려 본 적이 있다. 섞여 있으면 섞였다고 쓴다.
        if relay or conv:
            names = lambda ks: "/".join(x.split("-")[0] for x in ks)
            far_src = ("해외평균(환산비 없음)" if conv and len(raw) == len(conv) else
                       "해외 환산 · %s 원값" % names(raw) if raw else "해외 환산")
            coin_src[0] = ("빗썸(코인게코)" if not conv else
                           far_src if not relay else
                           "빗썸(코인게코) · %s %s" % (names(conv), far_src))
        if (coin_prem or coin_usd) and time.time() - prem_at[0] > PREM_SAVE:
            prem_at[0] = time.time()
            cfg["coin_prem"] = {k: round(v, 6) for k, v in coin_prem.items()}
            cfg["coin_usd"] = dict(coin_usd)
            cfg["coin_mid"] = {k: list(v) for k, v in coin_mid.items()}
            cfg["ratio_band"] = {k: list(v) for k, v in ratio_band.items()}
            cfg["coin_base"] = {k: list(v) for k, v in coin_base.items()}
            root.after(0, save, cfg)

        if not conv and not relay and blocked and coin_src[0] == "거래소 막힘" and coin_ok[0]:
            # 환산도 못 하는 상태 = 코인 값이 굳어 있다. 얼마나 묵었는지 밝힌다.
            coin_src[0] = "거래소 막힘 · %d분 전 값" % ((time.time() - coin_ok[0]) / 60)
        note = ("요청 과다 · 1분 대기" if wait else
                "코인: 빗썸 %d초 전 값" % coin_lag[0] if coin_src[0] == "빗썸" and coin_lag[0] > 15 else
                "" if coin_src[0] in ("빗썸", "") else "코인: " + coin_src[0])
        root.after(0, status.config, {"text": note})
        for k in keys:                        # 교환비율 줄 계산 (1 A = 몇 B)
            if RATIO in k:
                a, b = k.split(RATIO, 1)
                if a in data and b in data and data[b][0]:
                    pa, da = data[a][0], data[a][1]
                    pb, db = data[b][0], data[b][1]
                    now = pa / pb
                    was = (pa - da) / (pb - db) if (pb - db) else 0
                    gap = now - was
                    data[k] = (now, gap, gap / was * 100 if was else 0.0,
                               2 if now < 100 else 0, None)
                    day, lo, hi = ratio_band.get(k) or ("", 0, 0)
                    if day == kst_day() and hi > lo:
                        band_pos[k] = min(100.0, max(0.0, (now - lo) / (hi - lo) * 100))
        for k in keys:
            if k in data or k not in last:    # 못 받아온 건 직전 값 그대로 둠
                root.after(0, paint, k, data.get(k))
        root.after(0, schedule, wait or cfg["refresh_sec"])

        # 교환비율 줄의 30일 구간. **시세를 다 그린 뒤에** 받는다 — 응답이 큰 요청이라
        # 앞에 두면 그만큼 화면이 늦게 채워진다. 실패해도 다음 사이클에 바로 다시 조르지
        # 않는다(간격 제한). 안 그러면 5초마다 재시도하며 요청이 폭주한다.
        if (time.time() - band_at[0] > GECKO_SEC
                and any(RATIO in k and (ratio_band.get(k) or ("",))[0] != kst_day()
                        for k in keys)):
            band_at[0] = time.time()
            try:
                gecko_band(keys)
            except Exception:
                pass                          # 못 받으면 종전대로 하루치 등락률을 보여준다

    Thread(target=work, daemon=True).start()


def settings(_=None):
    win = tk.Toplevel(root, bg=BG)
    win.title("설정")
    win.attributes("-topmost", True)
    tk.Label(win, text="목록 (한 줄에 하나 · 심볼=이름 · --- 는 구분선)", bg=BG, fg=DIM,
             font=("Malgun Gothic", 9)).pack(anchor="w", padx=12, pady=(12, 4))
    txt = tk.Text(win, width=30, height=12, bg=FIELD, fg=FG, insertbackground=FG,
                  relief="flat", font=("Consolas", 11))
    txt.insert("1.0", "\n".join(cfg["tickers"]))

    # 지수 버튼: 누르면 목록 맨 위에 넣고, 다시 누르면 뺀다(2026-10-30 사용자 요청). 저장해야 반영.
    def lines():
        return [s.strip() for s in txt.get("1.0", "end").split("\n") if s.strip()]

    def has(rows):
        syms = [split(s)[0] for s in lines()]
        return all(split(r)[0] in syms for r in rows)

    def toggle(rows, b):
        cur = lines()
        if has(rows):
            drop = {split(r)[0] for r in rows}
            cur = [s for s in cur if split(s)[0] not in drop]
        else:
            syms = {split(s)[0] for s in cur}
            cur = [r for r in rows if split(r)[0] not in syms] + cur
        txt.delete("1.0", "end")
        txt.insert("1.0", "\n".join(cur))
        paint_idx()

    idx_btns = []

    def paint_idx():
        for b, rows in idx_btns:
            on = has(rows)
            b.config(bg=ACC if on else FIELD, fg="#12151c" if on else FG)

    for group in IDX_BTNS:                  # 국내 한 줄, 해외 한 줄
        irow = tk.Frame(win, bg=BG)
        irow.pack(fill="x", padx=12, pady=(0, 4))
        for label, rows in group:
            b = tk.Button(irow, text=label, relief="flat", font=("Malgun Gothic", 9),
                          padx=8, cursor="hand2", bd=0)
            b.config(command=lambda rows=rows, b=b: toggle(rows, b))
            b.pack(side="left", padx=(0, 6))
            idx_btns.append((b, rows))
    paint_idx()
    txt.bind("<KeyRelease>", lambda e: paint_idx())
    txt.pack(padx=12)
    tip = ("국내: 6자리 코드만 (069500, 0005A0) · 지수 KOSPI KOSDAQ\n"
           "환율 USDKRW=X · 코인 BTC-KRW · 미국 AAPL\n"
           + ("교환비율: XRP-KRW/KAIA-KRW=XRP당카이아\n" if total_code() else "")   # 남에겐 필요 없다(2026-10-30)
           + "목표: 뒤에 @50 을 붙이면 그 값에 닿을 때 반짝임 (@80%는 30일 구간 위치)\n"
           "이름이 길면 069500=코덱스200 처럼 직접 지정")
    tk.Label(win, text=tip, bg=BG, fg=DIM, justify="left",
             font=("Malgun Gothic", 8)).pack(anchor="w", padx=12, pady=(4, 6))
    top = tk.BooleanVar(value=cfg["topmost"])
    tk.Checkbutton(win, text="항상 위에 표시", variable=top, bg=BG, fg=FG, selectcolor=FIELD,
                   activebackground=BG, activeforeground=FG, bd=0, highlightthickness=0,
                   font=("Malgun Gothic", 9)).pack(anchor="w", padx=8)
    show_total = tk.BooleanVar(value=cfg.get("show_total", True))
    show_board = tk.BooleanVar(value=cfg.get("show_board", True))
    for _txt, _var in (("총평가 줄 보이기", show_total), ("분배금 공지판 보이기", show_board)):
        tk.Checkbutton(win, text=_txt, variable=_var, bg=BG, fg=FG, selectcolor=FIELD,
                       activebackground=BG, activeforeground=FG, bd=0, highlightthickness=0,
                       font=("Malgun Gothic", 9)).pack(anchor="w", padx=8)
    was = (cfg["bg_op"], cfg["text_op"], cfg["bg_color"])

    def slider(label, key, lo):
        row = tk.Frame(win, bg=BG)
        row.pack(fill="x", padx=10, pady=(2, 0))
        tk.Label(row, text=label, bg=BG, fg=DIM, width=8, anchor="w",
                 font=("Malgun Gothic", 9)).pack(side="left")
        sc = tk.Scale(row, from_=lo, to=100, orient="horizontal", bg=BG, fg=FG,
                      troughcolor=FIELD, activebackground=ACC, highlightthickness=0,
                      bd=0, sliderrelief="flat", length=150, font=("Consolas", 7),
                      command=lambda v: (cfg.update({key: int(float(v))}), theme()))
        sc.set(cfg[key])
        sc.pack(side="left")

        # 눌러서 끌면 그 자리로 — Tk 기본은 홈만 잡아야 끌리고 여백은 한 칸씩 움직인다
        def drag(e):
            span = max(1, sc.winfo_width() - 14)
            sc.set(max(lo, min(100, round(lo + (e.x - 7) / span * (100 - lo)))))
            return "break"
        sc.bind("<Button-1>", drag)
        sc.bind("<B1-Motion>", drag)
        return sc

    slider("바탕 투명", "bg_op", 0)          # 0 = 완전 투명

    slider("글자 진하기", "text_op", 20)

    crow = tk.Frame(win, bg=BG)
    crow.pack(fill="x", padx=10, pady=(6, 2))
    tk.Label(crow, text="바탕색", bg=BG, fg=DIM, width=8, anchor="w",
             font=("Malgun Gothic", 9)).pack(side="left")
    chips = []

    def pick(color):
        set_bg(color, win)
        for chip, c in chips:               # repaint가 옛 바탕색 칩까지 바꾸므로 되돌린다
            chip.config(bg=c, highlightbackground=ACC if c == color else FIELD)

    for c in PALETTE:
        chip = tk.Label(crow, bg=c, width=3, height=1, cursor="hand2",
                        highlightthickness=2, highlightbackground=ACC if c == BG else FIELD)
        chip.pack(side="left", padx=3)
        chip.bind("<Button-1>", lambda e, c=c: pick(c))
        chips.append((chip, c))

    # 어느 파일이 도는지·언제 코드인지 한눈에. (2026-08-24: 저장소는 최신인데 옛 드라이브
    # 사본이 돌고 있어서 "왜 안 바뀌냐"로 한나절을 썼다. 눈으로 보이면 그럴 일이 없다.)
    me = os.path.abspath(__file__)
    stamp = time.strftime("%m-%d %H:%M", time.localtime(os.path.getmtime(me)))
    tk.Label(win, text="코드 %s · %s\n%s" % (stamp, update_note[0], me), bg=BG, fg=DIM,
             justify="left", font=("Malgun Gothic", 7)).pack(anchor="w", padx=12, pady=(6, 0))

    bar = tk.Frame(win, bg=BG)
    bar.pack(fill="x", padx=12, pady=(4, 12))
    tk.Label(bar, text="갱신(초)", bg=BG, fg=DIM, font=("Malgun Gothic", 9)).pack(side="left")
    sec = tk.Entry(bar, width=5, bg=FIELD, fg=FG, insertbackground=FG, relief="flat",
                   justify="center", font=("Consolas", 11))
    sec.insert(0, str(cfg["refresh_sec"]))
    sec.pack(side="left", padx=6)
    err = tk.Label(win, text="", bg=BG, fg=DOWN, font=("Malgun Gothic", 8))
    err.pack(padx=12)

    def apply():
        tickers = [s.strip() for s in txt.get("1.0", "end").split("\n") if s.strip()]
        if not any(not t.startswith(SEP) for t in tickers):
            err.config(text="종목을 하나 이상 입력하세요")
            return
        try:
            n = max(3, int(sec.get()))          # 3초 미만은 야후가 차단
        except ValueError:
            err.config(text="갱신 주기는 숫자로")
            return
        cfg.update(tickers=tickers, refresh_sec=n, topmost=top.get(),
                   show_total=show_total.get(), show_board=show_board.get())
        save(cfg)
        _mv_total.set(cfg["show_total"])
        _mv_board.set(cfg["show_board"])
        root.attributes("-topmost", cfg["topmost"])
        apply_sections()
        build()
        refresh()
        win.destroy()

    tk.Button(bar, text="저장", command=apply, bg=ACC, fg="#12151c", relief="flat",
              font=("Malgun Gothic", 9, "bold"), padx=14, cursor="hand2").pack(side="right")
    def cancel():
        cfg.update(bg_op=was[0], text_op=was[1])
        if cfg["bg_color"] != was[2]:
            set_bg(was[2], win)
        theme()
        win.destroy()

    win.protocol("WM_DELETE_WINDOW", cancel)
    tk.Button(bar, text="취소", command=cancel, bg=FIELD, fg=FG, relief="flat",
              font=("Malgun Gothic", 9), padx=10, cursor="hand2").pack(side="right", padx=6)
    place_settings(win)


tab = tk.Toplevel(root, bg=ACC)
tab.overrideredirect(True)
tab.attributes("-topmost", True)          # 패널을 숨겨도 이 버튼은 항상 보이게
tab_btn = tk.Label(tab, text="◀", bg=ACC, fg="#12151c", font=("Segoe UI Symbol", 10, "bold"),
                   padx=6, pady=2, cursor="hand2")
tab_btn.pack()
tab.update_idletasks()
tab.geometry("+%d+%d" % (tab.winfo_screenwidth() - tab.winfo_reqwidth() - 12,
                         tab.winfo_screenheight() - tab.winfo_reqheight() - 60))


MARGIN = 4
SNAP = 24                                # 화면 가장자리 자석 범위(px)


class MONITORINFO(ctypes.Structure):
    _fields_ = [("cbSize", ctypes.wintypes.DWORD), ("rcMonitor", ctypes.wintypes.RECT),
                ("rcWork", ctypes.wintypes.RECT), ("dwFlags", ctypes.wintypes.DWORD)]


def work_area(x=0, y=0):
    """(x, y)가 놓인 모니터의 작업 영역 (왼쪽, 위, 오른쪽, 아래).
    ⚠️ SPI_GETWORKAREA 는 주 모니터만 알려줘서, 그걸 쓰면 보조 모니터로 옮겨도
    놓는 순간 주 모니터 안으로 되돌아온다. 모니터별로 물어봐야 한다."""
    try:
        u = ctypes.windll.user32
        u.MonitorFromPoint.argtypes = [ctypes.wintypes.POINT, ctypes.wintypes.DWORD]
        u.MonitorFromPoint.restype = ctypes.c_void_p          # 64비트 핸들이 잘리지 않게
        u.GetMonitorInfoW.argtypes = [ctypes.c_void_p, ctypes.POINTER(MONITORINFO)]
        mi = MONITORINFO()
        mi.cbSize = ctypes.sizeof(MONITORINFO)
        pt = ctypes.wintypes.POINT(int(x), int(y))
        u.GetMonitorInfoW(u.MonitorFromPoint(pt, 2), ctypes.byref(mi))   # 2 = 가장 가까운 모니터
        r = mi.rcWork
        return r.left, r.top, r.right, r.bottom
    except Exception:
        return 0, 0, root.winfo_screenwidth(), root.winfo_screenheight()


def place_settings(win):
    """설정창이 시세창을 가리지 않게 옆에 붙인다. 왼쪽 → 오른쪽 → 위 순으로 자리를 본다."""
    win.update_idletasks()
    anchor = tab if cfg.get("hidden") else root   # 숨긴 상태면 작은 버튼을 기준으로
    anchor.update_idletasks()
    w, h = win.winfo_reqwidth(), win.winfo_reqheight()
    px, py = anchor.winfo_x(), anchor.winfo_y()
    pw = anchor.winfo_width() or anchor.winfo_reqwidth()
    ph = anchor.winfo_height() or anchor.winfo_reqheight()
    left, top, right, bottom = work_area(px + pw // 2, py + ph // 2)
    gap = 6
    if px - gap - w >= left:                      # 왼쪽에 자리가 있으면 왼쪽
        x = px - gap - w
    elif px + pw + gap + w <= right:              # 없으면 오른쪽
        x = px + pw + gap
    else:                                         # 양옆이 안 되면 위(모자라면 아래)
        x = min(max(px, left), max(left, right - w))
        y = py - gap - h
        win.geometry("+%d+%d" % (x, max(top, y if y >= top else min(bottom - h, py + ph + gap))))
        return
    win.geometry("+%d+%d" % (x, min(max(py + ph - h, top), max(top, bottom - h))))


def place_panel():
    """저장된 위치(없으면 우하단)에 시세창을 놓고, 버튼을 그 위에 붙임."""
    root.update_idletasks()
    tab.update_idletasks()
    pw, ph = root.winfo_reqwidth(), root.winfo_reqheight()
    tw, th = tab.winfo_reqwidth(), tab.winfo_reqheight()
    if cfg.get("pos"):
        px, py = cfg["pos"]
    else:
        left, top, right, bottom = work_area()            # 처음엔 주 모니터 우하단
        px, py = right - pw - MARGIN, bottom - ph - MARGIN
    # 클램프는 창이 놓인 모니터 기준으로 — 그래야 보조 모니터 위치가 유지된다
    left, top, right, bottom = work_area(px + pw // 2, py + ph // 2)
    px = min(max(px, left), max(left, right - pw))
    py = min(max(py, top), max(top, bottom - ph))
    root.geometry("+%d+%d" % (px, py))
    ty = py - th - 2
    if ty < top:                          # 위쪽에 붙였으면 버튼을 아래로
        ty = py + ph + 2
    tx = px + pw - tw
    if cfg["hidden"] and cfg.get("tab_pos"):      # 숨긴 동안엔 버튼을 끌어 둔 자리에
        tx, ty = cfg["tab_pos"]
        left, top, right, bottom = work_area(tx, ty)
        tx, ty = min(max(tx, left), right - tw), min(max(ty, top), bottom - th)
    tab.geometry("+%d+%d" % (tx, ty))
    sync_back()


def toggle(_=None):
    cfg["hidden"] = not cfg["hidden"]
    if cfg["hidden"]:
        root.withdraw()
        back.withdraw()
    else:
        root.deiconify()
        if TRANSPARENT:
            back.deiconify()
    place_panel()
    tab_btn.config(text="◀" if cfg["hidden"] else "▶")
    save(cfg)


# 숨겼을 때는 버튼만 끌어 옮긴다(2026-10-30 사용자: "최소화하면 버튼이 안 움직여진다").
# 살짝 흔들린 클릭까지 끌기로 보면 숨기기/보이기가 안 먹으니 5px 넘게 움직였을 때만 끈다.
tdrag = {}


def tab_press(e):
    tdrag.update(x=e.x_root - tab.winfo_x(), y=e.y_root - tab.winfo_y(),
                 sx=e.x_root, sy=e.y_root, moved=False)


def tab_move(e):
    if not tdrag or (not tdrag["moved"] and
                     abs(e.x_root - tdrag["sx"]) + abs(e.y_root - tdrag["sy"]) < 5):
        return
    tdrag["moved"] = True
    if not cfg["hidden"]:
        return                                    # 펼쳐 있을 땐 시세창을 끈다(버튼은 따라온다)
    left, top, right, bottom = work_area(e.x_root, e.y_root)
    w, h = tab.winfo_width(), tab.winfo_height()
    x, y = e.x_root - tdrag["x"], e.y_root - tdrag["y"]
    x = right - w if abs(x + w - right) < SNAP else left if abs(x - left) < SNAP else x
    y = bottom - h if abs(y + h - bottom) < SNAP else top if abs(y - top) < SNAP else y
    tdrag["at"] = [min(max(x, left), right - w), min(max(y, top), bottom - h)]
    tab.geometry("+%d+%d" % tuple(tdrag["at"]))


def tab_release(_=None):
    if tdrag.get("at"):
        cfg["tab_pos"] = tdrag["at"]
        save(cfg)
    elif not tdrag.get("moved"):
        toggle()
    tdrag.clear()


tab_btn.bind("<Button-1>", tab_press)
tab_btn.bind("<B1-Motion>", tab_move)
tab_btn.bind("<ButtonRelease-1>", tab_release)

root.bind("<Enter>", lambda e: hover(True))
root.bind("<Leave>", lambda e: root.after(120, maybe_hide))

drag = {}


def move(e):
    left, top, right, bottom = work_area(e.x_root, e.y_root)   # 커서가 있는 모니터에 자석
    w, h = root.winfo_width(), root.winfo_height()
    x, y = e.x_root - drag["x"], e.y_root - drag["y"]
    if abs(x - left) < SNAP:
        x = left
    if abs(x + w - right) < SNAP:
        x = right - w
    if abs(y - top) < SNAP:
        y = top
    if abs(y + h - bottom) < SNAP:
        y = bottom - h
    root.geometry("+%d+%d" % (x, y))
    if TRANSPARENT:
        back.geometry("+%d+%d" % (x, y))


def drop(_=None):
    cfg["pos"] = [root.winfo_x(), root.winfo_y()]
    save(cfg)
    place_panel()                         # 버튼도 따라오게


grab = lambda e: drag.update(x=e.x_root - root.winfo_x(), y=e.y_root - root.winfo_y())
root.bind("<Button-1>", grab)
root.bind("<B1-Motion>", move)
root.bind("<ButtonRelease-1>", drop)
# 뚫린 부분은 클릭이 배경 창으로 내려간다 — 거기서도 끌기·우클릭·펼침이 되어야 한다
back.bind("<Button-1>", grab)
back.bind("<B1-Motion>", move)
back.bind("<ButtonRelease-1>", drop)
back.bind("<Enter>", lambda e: hover(True))
back.bind("<Leave>", lambda e: root.after(120, maybe_hide))
gear.bind("<Button-1>", lambda e: (settings(), "break")[1])
menu = tk.Menu(root, tearoff=0)
menu.add_command(label="새로고침", command=refresh)
menu.add_command(label="설정", command=settings)
menu.add_command(label="숨기기/보이기", command=toggle)
menu.add_separator()
_mv_total = tk.BooleanVar(value=cfg.get("show_total", True))
_mv_board = tk.BooleanVar(value=cfg.get("show_board", True))


def _menu_flip(key, var):
    cfg[key] = var.get()
    save(cfg)
    apply_sections()
    build()
    refresh()


menu.add_checkbutton(label="총평가 줄", variable=_mv_total, command=lambda: _menu_flip("show_total", _mv_total))
menu.add_checkbutton(label="분배금 공지판", variable=_mv_board, command=lambda: _menu_flip("show_board", _mv_board))
menu.add_separator()
menu.add_command(label="위치 초기화", command=lambda: (cfg.update(pos=None), save(cfg), place_panel()))
menu.add_command(label="닫기", command=root.destroy)
root.bind("<Button-3>", lambda e: menu.tk_popup(e.x_root, e.y_root))
tab_btn.bind("<Button-3>", lambda e: menu.tk_popup(e.x_root, e.y_root))
back.bind("<Button-3>", lambda e: menu.tk_popup(e.x_root, e.y_root))
# 바탕을 클릭하면 윈도우가 바탕 창을 앞으로 올려 글자가 덮인다. 누를 때마다 다시 올려준다.
for _ev in ("<Button-1>", "<ButtonRelease-1>", "<Button-3>"):
    back.bind(_ev, lambda e: sync_back(), add="+")

apply_sections()
build()
refresh()
blink()
notice_loop()
notice_blink()
total_loop()
exe_update_check()
if cfg["hidden"]:
    root.withdraw()
tab_btn.config(text="◀" if cfg["hidden"] else "▶")
place_panel()
root.after(2000, place_panel)             # 시세가 채워지면 크기가 바뀌므로 한 번 더
root.mainloop()
