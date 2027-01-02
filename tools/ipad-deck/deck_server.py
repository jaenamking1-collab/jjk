# 아이패드 버튼판 — PC 쪽 서버.
# 구형 아이패드(iOS 9 사파리, iOS 5 도 되게 ES5)가 집 와이파이로 붙어 버튼을 누르면 PC에서 프로그램을 연다.
# 실행: 버튼판_실행.bat (더블클릭) 또는 PC 켤 때 저절로(register_startup.ps1). 주소와 비밀번호가 창·기록에 뜬다.
# 안전: 같은 와이파이(사설 주소)에서만 받고, 아래 ACTIONS 에 적힌 것만 실행한다. 임의 명령은 없다.
import ctypes
import hmac
import json
import os
import random
import re
import socket
import subprocess
import sys
import threading
import time
import urllib.parse
import urllib.request
import uuid
from ctypes import wintypes
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from ipaddress import ip_address
from pathlib import Path

import psutil

PORT = 8765
HERE = Path(__file__).resolve().parent
REPO = HERE.parent.parent
CONF = Path.home() / ".ipad_deck.json"          # 비밀번호는 저장소 밖(공개 저장소)
APK = Path.home() / "ipad_deck_app" / "deck.apk"  # 태블릿 앱. PC 주소가 들어 있어 저장소 밖에 둔다. 없으면 설치 화면에 앱 단추가 안 나온다
TICKER_CONF = Path.home() / "claude-memory" / "ticker" / "ticker_config.json"   # 시세 위젯과 같은 종목 목록
def first(*paths):
    """PC마다 설치 위치가 다르다 — 실제로 있는 첫 번째(집, 학교 순서)."""
    return next((p for p in map(Path, paths) if p.exists()), Path(paths[0]))


HNC = first(r"C:\Program Files (x86)\HNC\Office 2022\HOffice120\Bin", r"C:\Program Files (x86)\HNC\Office 2024\HOffice130\Bin")
STEAM = first(r"F:\steam\Steam.exe", r"C:\Program Files (x86)\Steam\steam.exe")
CHROME = Path(r"C:\Program Files\Google\Chrome\Application\chrome.exe")
KAKAO = Path(r"C:\Program Files (x86)\Kakao\KakaoTalk\KakaoTalk.exe")
DESKCAL = Path.home() / "Documents/바탕화면 달력/앱/바탕화면 달력.exe"
WEATHER_AT = (37.738, 127.034, "의정부")
URLS = {
    "portfolio": "https://jaenamking1-collab.github.io/jjk/portfolio.html",
    "notice": "https://jjk.distributionjn.workers.dev/",
    "youtube": "https://www.youtube.com/",
    "naver": "https://www.naver.com/",
    "nmap": "https://map.naver.com/",
    "therich": "https://therich.io/",
    # 자산 시트(분배금 탭). 시트 ID 는 Code.gs(공개)에 이미 있다 — 열어도 로그인한 사람만 보인다.
    "asset": "https://docs.google.com/spreadsheets/d/19UsD0Tz6YL2eDoLdocL0ify8NLbUYSHaOOV-jtDqNLU/edit#gid=1613741530",
}


def load_pin():
    try:
        return json.loads(CONF.read_text(encoding="utf-8"))["pin"]
    except Exception:
        pin = "%04d" % random.randint(0, 9999)
        CONF.write_text(json.dumps({"pin": pin}), encoding="utf-8")
        return pin


PIN = load_pin()
# 학교 PC: ~/.ipad_deck.json 에 "host": "127.0.0.1" → 학교망에는 안 열고, USB(adb reverse)로 꽂은 태블릿만 붙는다.
CFG = json.loads(CONF.read_text(encoding="utf-8"))
HOST = CFG.get("host", "0.0.0.0")
# PC별 버튼 목록(없으면 deck.html 의 집 버튼 그대로). 학교 폴더 이름이 들어 있어 비공개 claude-memory 에 둔다.
SITE_FILE = Path(CFG["site"]).expanduser() if CFG.get("site") else None
SITE = json.loads(SITE_FILE.read_text(encoding="utf-8")) if SITE_FILE else None

# ── 버튼이 하는 일 ─────────────────────────────────────────
user32 = ctypes.windll.user32
AWAKE = {"on": False}


def press(*vks):
    """키를 순서대로 누르고 거꾸로 뗀다(예: 윈도우+D)."""
    for vk in vks:
        user32.keybd_event(vk, 0, 0, 0)
    for vk in reversed(vks):
        user32.keybd_event(vk, 0, 2, 0)


def start(*args):
    subprocess.Popen(list(args), creationflags=0x08000000)  # 검은 창 안 띄움


def open_url(key):
    start("powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File",
          str(REPO / "tools" / "open_jn.ps1"), URLS[key])


def toggle_awake():
    AWAKE["on"] = not AWAKE["on"]


def awake_loop():
    """잠자기 방지가 켜져 있으면 30초마다 '쓰고 있음'을 알린다(같은 스레드에서 해야 유지된다)."""
    k32 = ctypes.windll.kernel32
    while True:
        if AWAKE["on"]:
            k32.SetThreadExecutionState(0x00000001 | 0x00000002)   # 시스템·화면 유지
        time.sleep(30)


ACTIONS = {
    "hwp": lambda: start(str(HNC / "Hwp.exe")),
    "hcell": lambda: start(str(HNC / "HCell.exe")),
    "hshow": lambda: start(str(HNC / "HShow.exe")),
    "chrome": lambda: start(str(CHROME)),
    "kakao": lambda: start(str(KAKAO)),
    "claude": lambda: start("explorer.exe", r"shell:AppsFolder\Claude_pzs8sxrjxfjjc!Claude"),
    "explorer": lambda: start("explorer.exe"),
    "downloads": lambda: start("explorer.exe", "shell:Downloads"),
    "calc": lambda: start("calc.exe"),
    "notepad": lambda: start("notepad.exe"),
    "capture": lambda: os.startfile("ms-screenclip:"),
    "portfolio": lambda: open_url("portfolio"),
    "notice": lambda: open_url("notice"),
    "youtube": lambda: open_url("youtube"),
    "naver": lambda: open_url("naver"),
    "nmap": lambda: open_url("nmap"),
    "therich": lambda: open_url("therich"),
    "asset": lambda: open_url("asset"),
    "deskcal": lambda: start(str(DESKCAL), "--top"),      # 맨 위+불투명, 한 번 더 누르면 바탕화면으로(달력 앱이 처리)
    "gpt": lambda: start("explorer.exe", r"shell:AppsFolder\OpenAI.Codex_2p2nqsd0c76g0!App"),   # 시작 메뉴 이름 'ChatGPT'
    "steam": lambda: start(str(STEAM)),
    "epic": lambda: start(str(Path.home() / "AppData/Local/Epic Games/Launcher/EpicGamesLauncher.exe")),
    # 시스템
    "desktop": lambda: press(0x5B, 0x44),                 # 윈도우+D
    "deskleft": lambda: press(0x11, 0x5B, 0x25),          # 컨트롤+윈도우+←
    "deskright": lambda: press(0x11, 0x5B, 0x27),         # 컨트롤+윈도우+→
    "fullshot": lambda: press(0x5B, 0x2C),                # 윈도우+PrtSc → 사진\스크린샷
    "taskmgr": lambda: press(0x11, 0x10, 0x1B),           # 컨트롤+시프트+Esc
    "settings": lambda: os.startfile("ms-settings:"),
    "recycle": lambda: start("explorer.exe", "shell:RecycleBinFolder"),
    "monitor": lambda: user32.PostMessageW(0xFFFF, 0x0112, 0xF170, 2),   # 모니터 끄기
    "awake": toggle_awake,
    "lock": lambda: user32.LockWorkStation(),
}


def year_path(p, year=None):
    """'{year}' 는 누를 때의 올해. 새해 폴더가 아직 없으면 있는 가장 가까운 지난해 폴더."""
    p, y = os.path.normpath(os.path.expanduser(p)), year or time.localtime().tm_year
    tries = [p.replace("{year}", str(y - i)) for i in range(5)]
    return next((t for t in tries if os.path.exists(t)), tries[0])


def public_site(site):
    """화면으로 보낼 목록 — 비밀번호 없이도 받는 페이지라 PC 경로·주소는 뺀다."""
    keep = lambda bs: [{k: b[k] for k in ("id", "label", "icon", "color") if k in b} for b in bs]
    return {"tabs": site["tabs"], "apps": keep(site["apps"]), "sys": keep(site["sys"]), "pin": len(PIN)}


PUBLIC_SITE = public_site(SITE) if SITE else None
SEEN = set()   # 와이파이로 들어온 태블릿 주소(기록용)


def listening(port):
    with socket.socket() as c:
        c.settimeout(0.3)
        return c.connect_ex(("127.0.0.1", port)) == 0


def runner(run, port=None):
    if port:     # 이미 켜져 있는 서버는 다시 켜지 않는다(하던 일이 끊긴다) — 창만 앞으로 나온다
        return lambda: listening(port) or os.startfile(year_path(run))
    if isinstance(run, list):
        return lambda: start(*run)
    return lambda: os.startfile(run if "://" in run else year_path(run))


for b in (SITE or {}).get("apps", []) + (SITE or {}).get("sys", []):
    if "run" in b:
        ACTIONS[b["id"]] = runner(b["run"], b.get("port"))
MEDIA = {"prev": (0xB1, 1), "play": (0xB3, 1), "next": (0xB0, 1),
         "voldown": (0xAE, 2), "volup": (0xAF, 2), "mute": (0xAD, 1)}   # 소리 한 번 = 2% x 2

# ── 시세(시세 위젯과 같은 목록·같은 곳) ───────────────────────
SPARK = "https://query1.finance.yahoo.com/v7/finance/spark?range=1d&interval=1d&symbols="
NAVER = "https://polling.finance.naver.com/api/realtime/domestic/{}/{}"
UPBIT = "https://api.upbit.com/v1/ticker?markets="
UA = {"User-Agent": "Mozilla/5.0", "Referer": "https://finance.naver.com/"}
DEFAULT_TICKERS = ["^KS11=코스피", "^KQ11=코스닥", "^GSPC=S&P500", "^IXIC=나스닥", "USDKRW=X=환율"]
SHORT = {"KODEX": "K", "TIGER": "T", "RISE": "R", "KBSTAR": "R", "PLUS": "P", "ARIRANG": "P", "SOL": "S", "ACE": "A",
         "KINDEX": "A", "HANARO": "H", "KOSEF": "KF", "TIMEFOLIO": "TF", "WOORI": "W", "FOCUS": "F", "UNICORN": "U",
         "TREX": "TX", "BNK": "B", "히어로즈": "HR", "마이티": "MT", "마이다스": "MD", "파워": "PW", "에셋플러스": "EP"}


def cut(name):
    """위젯 cut(): 'KODEX 200타겟…' → 'K 200타겟…'"""
    for full, short in SHORT.items():
        if name.startswith(full + " "):
            return short + " " + name[len(full) + 1:]
    return name


DATA = {"market": [], "marketAt": "", "weather": None, "night": []}
# 저녁(18시~다음날 9시) 첫 화면 지수 칸 — 미국 쪽(2026-12-22 사용자). 시세 탭 목록과 따로 받는다.
NIGHT = [("USDKRW=X", "환율"), ("^IXIC", "나스닥"), ("^GSPC", "S&P500"), ("JEPQ", "JEPQ"), ("SPYI", "SPYI"), ("AGNC", "AGNC")]


def get_json(url):
    return json.loads(urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=10).read())


def tickers():
    """시세 위젯(ticker_config.json)과 같은 목록. ('---' = 묶음 구분선, 'A/B' = 비율 줄, '@' 뒤 = 목표)"""
    try:
        t = json.loads(TICKER_CONF.read_text(encoding="utf-8"))["tickers"]
    except Exception:
        t = DEFAULT_TICKERS
    out = []
    for line in t:
        line = line.strip()
        if not line:
            continue
        if line.startswith("---"):
            out.append(("---", "", ""))
            continue
        body, _, target = line.partition("@")
        body = body.rstrip()
        if body.startswith("USDKRW=X"):            # 기호 안에 '=' 가 있다
            sym, name = "USDKRW=X", body[9:] or "환율"
        else:
            i = body.rfind("=")                      # 위젯 split() 과 같은 규칙
            sym, name = (body[:i], body[i + 1:]) if i > 0 and len(body) - i - 1 > 1 else (body, "")
        out.append((sym, name.strip(), target.strip()))
    if not any(s == "^KS200" for s, _, _ in out):   # 코스피200 은 버튼판에만 더한다(시세 위젯 목록은 그대로)
        i = next((n + 1 for n, (s, _, _) in enumerate(out) if s == "^KS11"), 0)
        out.insert(i, ("^KS200", "코스피200", ""))
    return out


def target_of(t):
    """위젯 target_of(): '49,50,v41' → 목표 [49,50], 바닥 [41]"""
    goals, floors = [], []
    for x in t.split(","):
        x = x.strip().rstrip("%")
        low = x[:1] in ("v", "V")
        try:
            (floors if low else goals).append(float(x[1:] if low else x))
        except ValueError:
            pass
    return sorted(goals), sorted(floors)


GECKO = "https://api.coingecko.com/api/v3/"
GECKO_ID = {"BTC": "bitcoin", "ETH": "ethereum", "XRP": "ripple", "KAIA": "kaia", "SOL": "solana", "DOGE": "dogecoin"}
MIDNIGHT = {}   # 코인 → (오늘 0시, 그때 코인게코 값) — 등락률을 국내 거래소처럼 0시 기준으로


def gecko_coins(coins):
    """빗썸·업비트가 다 막힌 망의 마지막 길(노치와 같다). 해외 값의 원화 환산이라 국내 값과 조금 다르다."""
    ids = {c: GECKO_ID[c.split("-")[0]] for c in coins if c.split("-")[0] in GECKO_ID}
    if not ids:
        return
    now = get_json(GECKO + "simple/price?vs_currencies=krw&ids=" + ",".join(ids.values()))
    day = int((time.time() + 32400) // 86400 * 86400 - 32400)
    for c, i in ids.items():
        if MIDNIGHT.get(c, (0,))[0] != day:
            v = get_json(GECKO + "coins/%s/market_chart/range?vs_currency=krw&from=%d&to=%d" % (i, day, day + 3600))["prices"]
            if v:
                MIDNIGHT[c] = (day, v[0][1])
        p, base = now[i]["krw"], MIDNIGHT.get(c, (0, 0))
        if base[0] == day:
            COIN[c] = (p, (p / base[1] - 1) * 100, time.time())


COIN = {}   # 코인 → 마지막으로 받은 값(학교망은 빗썸이 됐다 안 됐다 한다)


def fetch_coins(coins):
    """노치(quotes.rs)와 같은 순서: 빗썸 → 업비트 → 코인게코 → 마지막 값(10분까지)."""
    rest = []
    for c in coins:
        try:
            d = get_json("https://api.bithumb.com/public/ticker/%s_KRW" % c.split("-")[0])["data"]
            p, prev = float(d["closing_price"]), float(d["prev_closing_price"])
            COIN[c] = (p, (p - prev) / prev * 100 if prev else 0.0, time.time())
        except Exception:
            rest.append(c)
    if rest:
        try:
            for d in get_json(UPBIT + ",".join("KRW-" + c.split("-")[0] for c in rest)):
                COIN[d["market"][4:] + "-KRW"] = (d["trade_price"], d["signed_change_rate"] * 100, time.time())
        except Exception:
            try:
                gecko_coins(rest)
            except Exception as e:
                print("코인 실패:", ", ".join(rest), e)
    return {c: ("", COIN[c][0], COIN[c][1], 0 if COIN[c][0] >= 100 else 1)
            for c in coins if c in COIN and time.time() - COIN[c][2] < 600}


DAILY = {}   # 코인 → (받은 시각, 일봉) — 코인게코 무료는 자주 물으면 429 라 코인별로 한 시간 둔다


def daily(coin):
    if coin not in DAILY or time.time() - DAILY[coin][0] > 3600:
        DAILY[coin] = (time.time(), fetch_daily(coin))
    return DAILY[coin][1]


def fetch_daily(coin):
    """최근 30일 일봉 종가 {날짜: 값}. 업비트가 막힌 망에선 빗썸."""
    s = coin.split("-")[0]
    try:
        return {d["candle_date_time_kst"][:10]: d["trade_price"] for d in
                get_json("https://api.upbit.com/v1/candles/days?count=30&market=KRW-" + s)}
    except Exception:
        try:
            rows = [(r[0], r[2]) for r in get_json("https://api.bithumb.com/public/candlestick/%s_KRW/24h" % s)["data"][-30:]]
        except Exception:
            rows = get_json(GECKO + "coins/%s/market_chart?vs_currency=krw&days=30&interval=daily" % GECKO_ID[s])["prices"]
        return {time.strftime("%Y-%m-%d", time.localtime(t / 1000)): float(v) for t, v in rows}


BAND = {}   # 비율 줄 → (최근 30일 최저, 최고, 받은 시각)


def ratio_band(a, b):
    """업비트 일봉 30개로 A/B 비율의 최근 30일 구간(위젯과 같은 '최근 30일 a~b 중 n%')"""
    key = a + "/" + b
    if key in BAND and time.time() - BAND[key][2] < 3600:
        return BAND[key]
    ca, cb = daily(a), daily(b)
    r = [ca[d] / cb[d] for d in ca if d in cb and cb[d]]
    BAND[key] = (min(r), max(r), time.time())
    return BAND[key]


def kind(sym):
    if sym in ("^KS11", "^KQ11", "^KS200"):
        return "index"
    if sym.endswith("-KRW"):
        return "coin"
    if len(sym) == 6 and sym.isalnum() and sym[0].isdigit():
        return "kr"
    return "yahoo"


def fetch_market():
    ts = tickers()
    got = {}
    for sym, idx in (("^KS11", "KOSPI"), ("^KQ11", "KOSDAQ"), ("^KS200", "KPI200")):
        if any(s == sym for s, _, _ in ts):
            try:
                d = get_json(NAVER.format("index", idx))["datas"][0]
                got[sym] = ("", float(d["closePrice"].replace(",", "")), float(d["fluctuationsRatio"]), 2)
            except Exception as e:
                print(idx, "실패:", e)
    kr = [s for s, _, _ in ts if kind(s) == "kr"]
    if kr:
        try:
            for d in get_json(NAVER.format("stock", ",".join(kr)))["datas"]:
                got[d["itemCode"]] = (d["stockName"], float(d["closePrice"].replace(",", "")),
                                      float(d["fluctuationsRatio"]), 0)
        except Exception as e:
            print("국내 종목 실패:", e)
    coins = sorted({x for s, _, _ in ts if s != "---" for x in s.split("/") if kind(x) == "coin"})
    if coins:
        got.update(fetch_coins(coins))
    yh = [s for s, _, _ in ts if kind(s) == "yahoo"]
    yh += [s for s, _ in NIGHT if s not in yh]
    if yh:
        try:
            for r in get_json(SPARK + urllib.parse.quote(",".join(yh)))["spark"]["result"]:
                m = r["response"][0]["meta"]
                if m.get("fulldayPrice") and m.get("fulldayChangePercent") is not None:
                    p, pct = m["fulldayPrice"], m["fulldayChangePercent"]
                else:
                    p = m["regularMarketPrice"]
                    prev = m.get("chartPreviousClose") or p
                    pct = (p - prev) / prev * 100 if prev else 0.0
                got[r["symbol"]] = ("", p, pct, 1 if r["symbol"].endswith("=X") else 2)
        except Exception as e:
            print("야후 실패:", e)
    rows = []
    for sym, name, target in ts:
        if sym == "---":
            if rows and not rows[-1].get("sep"):
                rows.append({"sep": 1})
            continue
        row = {"name": name, "kind": kind(sym.split("/")[0])}
        if "/" in sym:                                   # 비율 줄(예: XRP당 카이아)
            a, b = sym.split("/")
            if a not in got or b not in got:
                continue
            pa, ca = got[a][1], got[a][2]
            pb, cb = got[b][1], got[b][2]
            p = pa / pb
            was = (pa / (1 + ca / 100)) / (pb / (1 + cb / 100))
            pct, dec = (p - was) / was * 100 if was else 0.0, 2 if p < 100 else 0
            row["name"] = name or sym
            try:
                lo, hi, _ = ratio_band(a, b)
                pos = max(0, min(100, (p - lo) / (hi - lo) * 100)) if hi > lo else None
                row["band"] = "최근 30일 %.1f~%.1f 중 %d%%" % (lo, hi, round(pos)) if pos is not None else ""
            except Exception as e:
                print("비율 구간 실패:", e)
                lo = hi = pos = None
        else:
            if sym not in got:
                continue
            full, p, pct, dec = got[sym]
            pos = None
            if not name:
                row["name"] = cut(full) or sym
        diff = p - p / (1 + pct / 100)
        row.update({"price": ("{:,.%df}" % dec).format(p), "diff": ("{:+,.%df}" % dec).format(diff),
                    "pct": round(pct, 2), "dir": 1 if diff > 0 else -1 if diff < 0 else 0})
        # 오른쪽 칸 — 위젯 paint() 와 같은 순서: 목표 → 30일 구간 → 등락률
        goals, floors = target_of(target) if target else ([], [])
        tag, cls, flash = "%+.2f%%" % pct, ("up" if diff > 0 else "down" if diff < 0 else "dim"), abs(pct) >= 5
        if goals or floors:
            under = [f for f in floors if p <= f]
            ahead = [g for g in goals if g > p]
            flash = False
            if under:
                tag, cls, flash = "▼%g" % under[-1], "down", True
            elif goals and ahead:
                tag, cls = "↗%.1f%%" % ((ahead[0] / p - 1) * 100), "dim"
            elif goals:
                tag, cls, flash = "★%g" % goals[-1], "up", True
            else:
                tag, cls = "△%.1f%%" % ((p / floors[-1] - 1) * 100), "dim"
        elif pos is not None:
            tag, cls = ("고점권", "up") if pos >= 66 else ("바닥권", "down") if pos < 33 else ("중간", "dim")
            flash = False
        row.update({"tag": tag, "cls": cls, "flash": 1 if flash else 0})
        rows.append(row)
    if rows:
        DATA["market"] = rows
        DATA["marketAt"] = time.strftime("%H:%M")
    night = [{"name": n, "price": ("{:,.%df}" % got[s][3]).format(got[s][1]), "pct": round(got[s][2], 2)}
             for s, n in NIGHT if s in got]
    if night:
        DATA["night"] = night


SKY = [((0,), "맑음", "sun"), ((1, 2), "구름 조금", "partly"), ((3,), "흐림", "cloud"),
       ((45, 48), "안개", "fog"), (tuple(range(51, 68)), "비", "rain"), (tuple(range(71, 78)), "눈", "snow"),
       ((80, 81, 82), "소나기", "rain"), ((85, 86), "눈", "snow"), ((95, 96, 99), "뇌우", "rain")]


def dust(pm10, pm25):
    a = 0 if pm10 <= 30 else 1 if pm10 <= 80 else 2 if pm10 <= 150 else 3
    b = 0 if pm25 <= 15 else 1 if pm25 <= 35 else 2 if pm25 <= 75 else 3
    return ["좋음", "보통", "나쁨", "매우 나쁨"][max(a, b)], max(a, b)


def fetch_weather():
    lat, lon, place = WEATHER_AT
    try:
        w = get_json("https://api.open-meteo.com/v1/forecast?latitude=%s&longitude=%s&current=temperature_2m,"
                     "weather_code,apparent_temperature&daily=temperature_2m_max,temperature_2m_min,weather_code,"
                     "precipitation_probability_max&timezone=Asia%%2FSeoul&forecast_days=2" % (lat, lon))
        code = w["current"]["weather_code"]
        sky, icon = next(((s, i) for c, s, i in SKY if code in c), ("-", "cloud"))
        out = {"place": place, "temp": round(w["current"]["temperature_2m"], 1),
               "feel": round(w["current"]["apparent_temperature"]), "sky": sky, "icon": icon,
               "hi": round(w["daily"]["temperature_2m_max"][0]), "lo": round(w["daily"]["temperature_2m_min"][0]),
               "dust": "", "dustLv": 0}
        dc = w["daily"]["weather_code"][1]            # 내일
        ts, ti = next(((s, i) for c, s, i in SKY if dc in c), ("-", "cloud"))
        out["tmr"] = {"sky": ts, "icon": ti, "hi": round(w["daily"]["temperature_2m_max"][1]),
                      "lo": round(w["daily"]["temperature_2m_min"][1]),
                      "rain": (w["daily"].get("precipitation_probability_max") or [0, 0])[1] or 0}
        try:
            a = get_json("https://air-quality-api.open-meteo.com/v1/air-quality?latitude=%s&longitude=%s"
                         "&current=pm10,pm2_5" % (lat, lon))["current"]
            out["dust"], out["dustLv"] = dust(a["pm10"] or 0, a["pm2_5"] or 0)
        except Exception as e:
            print("미세먼지 실패:", e)
        DATA["weather"] = out
    except Exception as e:
        print("날씨 실패:", e)


def data_loop():
    n = 0
    while True:
        fetch_market()
        if n % 10 == 0:          # 날씨는 10분에 한 번
            fetch_weather()
        n += 1
        time.sleep(60)


# ── AI 사용량(5분마다): 이 PC의 Claude·Codex 로그인 정보로 각 회사에 사용률만 묻는다 ──
# 로그인 정보는 PC 밖(아이패드)으로 보내지 않는다. 아이패드로는 %·초기화 시각만 간다.
# 2026-12-20 사용자 승인("5분 좋아").
def iso_ms(s):
    from datetime import datetime
    return int(datetime.fromisoformat(s).timestamp() * 1000)


def fetch_claude():
    tok = json.loads((Path.home() / ".claude" / ".credentials.json").read_text(encoding="utf-8"))["claudeAiOauth"]["accessToken"]
    d = json.loads(urllib.request.urlopen(urllib.request.Request(
        "https://api.anthropic.com/api/oauth/usage",
        headers={"Authorization": "Bearer " + tok, "anthropic-beta": "oauth-2025-04-20", "User-Agent": "ipad-deck"}),
        timeout=15).read())
    h, w = d.get("five_hour") or {}, d.get("seven_day") or {}
    return {"h5": round(h.get("utilization") or 0), "h5Reset": iso_ms(h["resets_at"]) if h.get("resets_at") else 0,
            "wk": round(w.get("utilization") or 0), "wkReset": iso_ms(w["resets_at"]) if w.get("resets_at") else 0}


def fetch_gpt():
    tk = json.loads((Path.home() / ".codex" / "auth.json").read_text(encoding="utf-8"))["tokens"]
    d = json.loads(urllib.request.urlopen(urllib.request.Request(
        "https://chatgpt.com/backend-api/wham/usage",
        headers={"Authorization": "Bearer " + tk["access_token"], "chatgpt-account-id": tk.get("account_id", ""),
                 "User-Agent": "codex_cli_rs", "originator": "codex_cli_rs"}), timeout=15).read())
    rl = d.get("rate_limit") or {}
    p, s = rl.get("primary_window") or {}, rl.get("secondary_window") or {}
    return {"h5": round(p.get("used_percent") or 0), "h5Reset": int(p.get("reset_at") or 0) * 1000,
            "wk": round(s.get("used_percent") or 0), "wkReset": int(s.get("reset_at") or 0) * 1000}


# ── 누르면 맨 앞으로, 맨 앞에 있을 때 다시 누르면 닫기 ──
# 다른 창에 가려져 있으면 닫지 않고 앞으로 꺼낸다(2026-12-31 사용자: "최상단으로 나와야지 달력처럼").
# 앱: 창에 '닫기'(WM_CLOSE)를 보낸다 = 오른쪽 위 X 를 누른 것과 같다(저장 안 한 게 있으면 앱이 묻는다).
# 사이트: 크롬 창 제목이 그 사이트면 그 탭만 닫는다(Ctrl+W).
CLOSE_APP = {   # 버튼 → (프로세스 이름들, 창 제목에 들어갈 말 — 없으면 None)
    "chrome": (("chrome.exe",), None),
    "kakao": (("kakaotalk.exe", "kakaotalkui.exe"), None),   # 새 카톡은 KakaoTalkUI.exe
    "claude": (("claude.exe",), None),
    "gpt": (("chatgpt.exe", "codex.exe"), None),
    "calc": (("applicationframehost.exe", "calculatorapp.exe"), ("계산기", "Calculator")),
    "explorer": (("explorer.exe",), None),
    "steam": (("steam.exe", "steamwebhelper.exe"), None),
    "epic": (("epicgameslauncher.exe", "epicwebhelper.exe"), None),
}
CLOSE_SITE = {  # 버튼 → 크롬 창 제목(=보고 있는 탭 제목)에 들어갈 말
    "naver": ("NAVER",), "nmap": ("네이버 지도", "NAVER Map", "Naver Map"), "youtube": ("YouTube",),
    "therich": ("더리치", "The Rich", "TheRich"), "asset": ("Google 스프레드시트", "Google Sheets"),
    "portfolio": ("포트폴리오 관리",), "notice": ("ETF 분배금 공지",),
}
# 닫기는 없고 앞으로만 꺼내는 버튼
FRONT_ONLY = {
    "hwp": (("hwp.exe",), None), "hcell": (("hcell.exe",), None), "hshow": (("hshow.exe",), None),
    "notepad": (("notepad.exe",), None), "taskmgr": (("taskmgr.exe",), None),
    "downloads": (("explorer.exe",), ("다운로드", "Downloads")), "recycle": (("explorer.exe",), ("휴지통", "Recycle Bin")),
    "settings": (("applicationframehost.exe",), ("설정", "Settings")),
}
SINGLE = ("kakao", "claude", "gpt", "steam", "epic", "settings", "taskmgr")   # 창이 하나뿐 — 떠 있으면 새 창을 안 기다린다
U32 = user32


def front_window():
    h = U32.GetForegroundWindow()
    if not h:
        return None
    n = U32.GetWindowTextLengthW(h)
    buf = ctypes.create_unicode_buffer(n + 1)
    U32.GetWindowTextW(h, buf, n + 1)
    cls = ctypes.create_unicode_buffer(64)
    U32.GetClassNameW(h, cls, 64)
    pid = ctypes.c_ulong()
    U32.GetWindowThreadProcessId(h, ctypes.byref(pid))
    try:
        proc = psutil.Process(pid.value).name().lower()
    except Exception:
        proc = ""
    return h, buf.value, cls.value, proc


OPENED = {}   # 버튼 → 그 버튼으로 열린 창들(누르기 전엔 없다가 누른 뒤 새로 보인 창)


def app_windows(bid, spec=None):
    """그 버튼 앱의 보이는 창 목록(제목 있는 맨 위 창만, 앞에 있는 것부터)"""
    procs, words = spec or CLOSE_APP[bid]
    out = []

    @ctypes.WINFUNCTYPE(ctypes.c_bool, ctypes.c_void_p, ctypes.c_void_p)
    def cb(h, _):
        if not U32.IsWindowVisible(h) or U32.GetWindow(h, 4):          # 4 = 주인 창이 있는 보조 창은 뺀다
            return True
        n = U32.GetWindowTextLengthW(h)
        if not n:
            return True
        buf = ctypes.create_unicode_buffer(n + 1)
        U32.GetWindowTextW(h, buf, n + 1)
        cls = ctypes.create_unicode_buffer(64)
        U32.GetClassNameW(h, cls, 64)
        pid = ctypes.c_ulong()
        U32.GetWindowThreadProcessId(h, ctypes.byref(pid))
        try:
            proc = psutil.Process(pid.value).name().lower()
        except Exception:
            return True
        if proc in procs and (not words or any(k in buf.value for k in words)) \
                and (U32.IsIconic(h) or min(rect_of(h)[2] - rect_of(h)[0], rect_of(h)[3] - rect_of(h)[1]) > 100) \
                and (proc != "explorer.exe" or cls.value == "CabinetWClass"):  # 탐색기는 폴더 창만(바탕화면·작업표시줄 제외)
            out.append(h)
        return True
    U32.EnumWindows(cb, 0)
    return out


def front_spec(bid):
    """버튼 → (프로세스 이름들, 창 제목에 들어갈 말). 학교에서 실행 파일과 창 주인이 다르면 목록의 front 로 적는다."""
    b = next((x for x in (SITE or {}).get("apps", []) if x["id"] == bid), None)
    if bid == "capture":
        return None
    if not b or not ("run" in b or "front" in b or "exe" in b):      # 집 버튼과 학교의 기본 버튼
        if bid in CLOSE_SITE:
            return ("chrome.exe",), CLOSE_SITE[bid]
        return CLOSE_APP.get(bid) or FRONT_ONLY.get(bid)
    if "front" in b:
        return tuple(b["front"]["proc"]), b["front"].get("title")
    run = b.get("run") or b.get("exe") or ""
    exe = run[0] if isinstance(run, list) else run
    if exe.lower().endswith(".exe"):
        return (Path(exe).name.lower(),), None
    return (("explorer.exe",), (Path(year_path(run)).name,)) if run and "." not in Path(run).name else None


def shown(bid, spec):
    """누르기 전에 있던 창. 설정·계산기는 닫아도 숨은 창으로 남았다가 다시 쓰이므로 없는 것으로 친다."""
    return [h for h in app_windows(bid, spec) if not ("applicationframehost.exe" in spec[0] and cloaked(h))]


def bring(bid, spec, before, spot, olds=()):
    """누른 뒤 지켜보다 새로 뜬 창을 마지막 자리(spot)에 놓고 앞으로. 새 창이 없으면(이미 켜진 프로그램) 있던 창을 꺼낸다.
    새 창이 뜨면 3초 더 본다 — 시작 그림 뒤에 진짜 창이 뜨는 프로그램, 뜬 뒤 스스로 자리를 옮기는 프로그램."""
    t0, end, done, fixed = time.time(), 25, [], False
    while time.time() - t0 < end:
        time.sleep(0.2)
        t = time.time() - t0
        now = [h for h in app_windows(bid, spec) if h in before or not cloaked(h)]   # 계산기·설정은 켤 때 숨은 임시 창이 먼저 생긴다
        new = [h for h in now if h not in before and h not in done]
        if new:
            if new[0] not in olds:           # 사이트가 떠 있던 크롬 창의 새 탭으로 열리면 그 창은 옮기지 않는다
                place(new[0], spot)
            show(bid, new[0], "새 창")
            done += new
            end = t + 3
            if bid in CLOSE_APP:
                OPENED[bid] = [h for h in done if U32.IsWindow(h)]
        elif done and not fixed and t > end - 1.8:
            fixed = True
            if done[-1] not in olds and U32.IsWindow(done[-1]) and U32.IsWindowVisible(done[-1]):
                place(done[-1], spot)
        elif now and not done and end == 25 and (bid in SINGLE or t > 2):
            show(bid, next((h for h in now if title_of(h) in ("카카오톡", "KakaoTalk")), now[0]), "있던 창")
            end = 8


def show(bid, h, what):
    to_front(h)
    print(time.strftime("%H:%M:%S"), "앞으로:", bid, what, "안 됨" if covered(h) else "됨")


def to_front(h):
    calendar_down(h)
    if U32.IsIconic(h):
        U32.ShowWindow(h, 9)         # 최소화돼 있을 때만 되살림(최대화한 창이 줄어들지 않게)
    unpin_covers(h)
    if not W.GetWindowLongW(h, -20) & 8 or not pinned_on_purpose(h):
        stuck = W.GetWindowLongW(h, -20) & 8
        for after in (-1, -2):       # '항상 위'로 올렸다가 바로 푼다 → 맨 앞에 남는다
            W.SetWindowPos(h, after, 0, 0, 0, 0, 0x13)
        if stuck or W.GetWindowLongW(h, -20) & 8:
            print(time.strftime("%H:%M:%S"), "항상 위 풀기(꺼낸 창):", proc_of(h), "안 됨" if W.GetWindowLongW(h, -20) & 8 else "됨")
    for _ in range(3):
        U32.SetForegroundWindow(h)
        time.sleep(0.1)
        if U32.GetForegroundWindow() == h:
            return
        press(0x12)                  # Alt 를 한 번 눌러 두면 뒤에서도 앞으로 올릴 수 있다(윈도우 규칙)


# ── 잘못 남은 '항상 위' 풀기(2027-01-02) ── 최대화된 크롬에 '항상 위'가 걸려 스팀을 눌러도 안 나왔다. 누가 걸었는지는 모른다
# → 풀 때마다 시각·프로그램 이름을 기록에 남긴다(창 제목은 안 남긴다). 노치·시세 위젯·고양이·작업 표시줄은 UNPIN 에 없어 그대로다.
UNPIN = ("chrome.exe",)              # 다른 창을 덮고 있을 때 풀어도 되는 프로그램(최대화된 창만 — 화면 속 화면 같은 작은 창은 뺀다)
KEEP_TOP = ("바탕화면 달력.exe", "taskmgr.exe", "kakaotalk.exe", "kakaotalkui.exe", "applicationframehost.exe", "calculatorapp.exe")   # '항상 위' 기능이 있는 프로그램


def proc_of(h):
    pid = ctypes.c_ulong()
    U32.GetWindowThreadProcessId(h, ctypes.byref(pid))
    try:
        return psutil.Process(pid.value).name().lower()
    except Exception:
        return ""


def pinned_on_purpose(h):
    """꺼내려는 창의 '항상 위'가 일부러 건 것인가. 크롬은 최대화됐을 때만 잘못 남은 것으로 본다."""
    p = proc_of(h)
    return not p or p in KEEP_TOP or (p in UNPIN and not U32.IsZoomed(h))


def unpin_covers(h):
    """이 창을 3분의 1 넘게 덮은 최대화 크롬 창의 '항상 위'만 푼다(안 풀면 h 를 아무리 올려도 그 밑이다)."""
    mine = rect_of(h)
    for c in app_windows("chrome", (UNPIN, None)):
        if c == h or W.GetWindowLongW(c, -20) & 0x88 != 8 or not U32.IsZoomed(c) or cloaked(c) \
                or overlap(rect_of(c), mine) * 3 <= overlap(mine, mine):       # 0x80 = 도구 창(오버레이)은 뺀다
            continue
        W.SetWindowPos(c, -2, 0, 0, 0, 0, 0x13)
        print(time.strftime("%H:%M:%S"), "항상 위 풀기(덮은 창):", proc_of(c), "안 됨" if W.GetWindowLongW(c, -20) & 8 else "됨")


def calendar_down(h):
    """달력 버튼으로 맨 위에 올려 둔 달력이 이 창을 가리면 바탕화면으로 돌려보낸다(달력은 '항상 위'라 안 그러면 못 이긴다)."""
    mine = rect_of(h)
    up = [c for c in app_windows("deskcal", (("바탕화면 달력.exe",), None)) if W.GetWindowLongW(c, -20) & 8 and overlap(rect_of(c), mine)]
    if up and "deskcal" in ACTIONS:
        ACTIONS["deskcal"]()
        for _ in range(15):
            time.sleep(0.1)
            if not W.GetWindowLongW(up[0], -20) & 8:
                return


# ── 창 자리 기억 ── 모니터가 여러 개일 때 마지막에 있던 모니터·자리로 연다(2026-12-31 사용자).
# 맨 앞 창을 1초마다 보고, 버튼에 있는 프로그램이면 자리를 적어 둔다 → 손으로 옮긴 자리도 그대로 기억된다.
class PLACEMENT(ctypes.Structure):
    _fields_ = [("length", wintypes.UINT), ("flags", wintypes.UINT), ("showCmd", wintypes.UINT),
                ("min", wintypes.POINT), ("max", wintypes.POINT), ("normal", wintypes.RECT)]


class MONITOR(ctypes.Structure):
    _fields_ = [("cbSize", wintypes.DWORD), ("full", wintypes.RECT), ("work", wintypes.RECT), ("flags", wintypes.DWORD)]


W = ctypes.WinDLL("user32")      # 자리 옮기기용 — 다른 코드와 인자 형식이 섞이지 않게 따로 연다
W.SetWindowPos.argtypes = [wintypes.HWND, wintypes.HWND] + [ctypes.c_int] * 4 + [wintypes.UINT]
W.GetWindowRect.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.RECT)]
W.GetWindowPlacement.argtypes = [wintypes.HWND, ctypes.POINTER(PLACEMENT)]
W.GetWindowLongW.argtypes = [wintypes.HWND, ctypes.c_int]
W.GetWindow.argtypes, W.GetWindow.restype = [wintypes.HWND, wintypes.UINT], wintypes.HWND
W.MonitorFromRect.argtypes, W.MonitorFromRect.restype = [ctypes.POINTER(wintypes.RECT), wintypes.DWORD], wintypes.HANDLE
W.GetMonitorInfoW.argtypes = [wintypes.HANDLE, ctypes.POINTER(MONITOR)]
POS_FILE = Path.home() / ".ipad_deck_pos.json"
try:
    POS = json.loads(POS_FILE.read_text(encoding="utf-8"))
except Exception:
    POS = {}


def box(r):
    return [r.left, r.top, r.right, r.bottom]


def rect_of(h):
    r = wintypes.RECT()
    W.GetWindowRect(h, ctypes.byref(r))
    return box(r)


def overlap(a, b):
    return max(0, min(a[2], b[2]) - max(a[0], b[0])) * max(0, min(a[3], b[3]) - max(a[1], b[1]))


def monitor_at(r):
    """이 자리가 걸친 모니터의 (전체, 작업 표시줄 뺀 곳). 어느 모니터에도 없으면 None."""
    m = W.MonitorFromRect(ctypes.byref(wintypes.RECT(*r)), 0)
    if not m:
        return None
    i = MONITOR(cbSize=ctypes.sizeof(MONITOR))
    W.GetMonitorInfoW(m, ctypes.byref(i))
    return box(i.full), box(i.work)


def title_of(h):
    buf = ctypes.create_unicode_buffer(256)
    U32.GetWindowTextW(h, buf, 256)
    return buf.value


def cloaked(h):
    """다른 가상 데스크톱에 있거나 숨은 스토어 앱 창"""
    v = ctypes.c_int()
    ctypes.windll.dwmapi.DwmGetWindowAttribute(wintypes.HWND(h), 14, ctypes.byref(v), 4)
    return bool(v.value)


def covered(h):
    """최소화됐거나 앞에 있는 다른 프로그램 창이 3분의 1 넘게 가리고 있나"""
    if U32.IsIconic(h) or cloaked(h):
        return True
    mine = rect_of(h)
    size = overlap(mine, mine)
    c = W.GetWindow(h, 3)            # 3 = 바로 앞 창
    while c:
        if U32.IsWindowVisible(c) and U32.GetWindowTextLengthW(c) and not W.GetWindowLongW(c, -20) & 0x080000A0 \
                and not U32.IsIconic(c) and overlap(rect_of(c), mine) * 3 > size and not cloaked(c):
            return True              # 0x080000A0 = 노치·오버레이처럼 클릭을 안 받는 창은 가리는 것으로 안 친다
        c = W.GetWindow(c, 3)
    return False


def spot_of(h):
    """창의 지금 자리 {r: 보통 크기일 때 자리, max: 최대화, mon: 모니터}. 기억할 만한 상태가 아니면 None."""
    r = rect_of(h)
    if U32.IsIconic(h) or r[2] - r[0] < 250 or r[3] - r[1] < 200:
        return None
    m = monitor_at(r)
    if not m:
        return None
    big = bool(U32.IsZoomed(h))
    if big:
        p = PLACEMENT(length=ctypes.sizeof(PLACEMENT))
        W.GetWindowPlacement(h, ctypes.byref(p))
        r = box(p.normal)
    elif r[0] <= m[0][0] and r[1] <= m[0][1] and r[2] >= m[0][2] and r[3] >= m[0][3]:
        return None                  # 전체 화면(동영상 등)은 자리로 안 친다
    return {"r": r, "max": big, "mon": m[0]}


def place(h, spot):
    """기억한 자리로 옮긴다. 그 모니터가 지금 없으면 프로그램이 연 자리에 둔다."""
    now = spot_of(h)
    if not spot or not now or now == spot or (now["max"] and spot["max"] and now["mon"] == spot["mon"]):
        return
    m = monitor_at(spot["mon"])
    if not m or m[0] != spot["mon"]:
        return
    r, (l, t, rr, b) = spot["r"], m[1]
    if spot["max"] and (monitor_at(r) or [None])[0] != spot["mon"]:     # 최대화한 채 모니터를 옮긴 창
        r = [l + (rr - l) // 8, t + (b - t) // 8, rr - (rr - l) // 8, b - (b - t) // 8]
    if now["max"]:
        U32.ShowWindow(h, 9)
    W.SetWindowPos(h, None, r[0], r[1], r[2] - r[0], r[3] - r[1], 0x14)
    if spot["max"]:
        U32.ShowWindow(h, 3)


def pos_key(bid):
    return "chrome" if bid in CLOSE_SITE else bid     # 사이트는 크롬 창 안의 탭이라 크롬 자리를 같이 쓴다


def button_of(h):
    """이 창이 어느 버튼의 프로그램인가. 제목까지 맞는 버튼이 먼저."""
    ids = [b["id"] for b in (SITE or {}).get("apps", [])] + list(CLOSE_APP) + list(FRONT_ONLY)
    specs = [(i, front_spec(i)) for i in dict.fromkeys(ids)]
    for i, sp in sorted((x for x in specs if x[1]), key=lambda x: not x[1][1]):
        if h in app_windows(i, sp):
            return pos_key(i)
    return None


def place_loop():
    last = seen = None
    while True:
        time.sleep(1)
        try:
            h = U32.GetForegroundWindow()
            now = (h, spot_of(h)) if h else None
            if now and now[1] and now == last and now != seen:     # 1초 넘게 그대로일 때만(끌고 있는 중은 뺀다)
                seen = now
                bid = button_of(h)
                if bid and POS.get(bid) != now[1]:
                    POS[bid] = now[1]
                    POS_FILE.write_text(json.dumps(POS), encoding="utf-8")
            last = now
        except Exception as e:
            print("자리 기억 실패:", e)


def chrome_site_window(bid):
    """보고 있는 탭이 그 사이트인 크롬 창(창 제목 = 보고 있는 탭 제목)"""
    out = []

    @ctypes.WINFUNCTYPE(ctypes.c_bool, ctypes.c_void_p, ctypes.c_void_p)
    def cb(h, _):
        if not U32.IsWindowVisible(h):
            return True
        n = U32.GetWindowTextLengthW(h)
        buf = ctypes.create_unicode_buffer(n + 1)
        U32.GetWindowTextW(h, buf, n + 1)
        if not any(k in buf.value for k in CLOSE_SITE[bid]):
            return True
        pid = ctypes.c_ulong()
        U32.GetWindowThreadProcessId(h, ctypes.byref(pid))
        try:
            if psutil.Process(pid.value).name().lower() == "chrome.exe":
                out.append(h)
        except Exception:
            pass
        return True
    U32.EnumWindows(cb, 0)
    return out[0] if out else None


def toggle(bid):
    """이미 떠 있는 창 처리: 맨 앞에 보이면 닫고 "closed", 가려져 있으면 앞으로 꺼내고 "front". 할 게 없으면 None(새로 연다)."""
    if bid in CLOSE_SITE:
        h = chrome_site_window(bid)
        if not h:
            return None
        if covered(h):
            to_front(h)
            return "front"
        if U32.GetForegroundWindow() != h:
            to_front(h)
        if U32.GetForegroundWindow() == h:           # 다른 창의 탭을 닫지 않게
            press(0x11, 0x57)                        # Ctrl+W = 그 탭만 닫기
        return "closed"
    if bid not in CLOSE_APP:
        return None
    mine = [h for h in OPENED.get(bid, []) if U32.IsWindow(h) and U32.IsWindowVisible(h)]
    if mine and all(covered(h) for h in mine):
        to_front(mine[-1])
        return "front"
    OPENED.pop(bid, None)
    if not mine:                                     # 버튼판이 연 창이 없으면: 맨 앞에 떠 있는 그 앱 창
        f = U32.GetForegroundWindow()
        mine = [f] if f in app_windows(bid) else []
    if bid == "chrome":                              # 사이트 탭이 보이는 크롬 창은 통째로 닫지 않는다
        mine = [h for h in mine if not any(chrome_site_window(k) == h for k in CLOSE_SITE)]
    for h in mine:
        U32.PostMessageW(h, 0x0010, 0, 0)            # WM_CLOSE = 창의 X 버튼
    return "closed" if mine else None


def run_button(bid):
    did = toggle(bid)
    if did:
        print(time.strftime("%H:%M:%S"), "닫음:" if did == "closed" else "앞으로 꺼냄:", bid)
        return did
    spec = front_spec(bid)
    seen, spot = shown(bid, spec) if spec else None, POS.get(pos_key(bid))
    olds = shown(bid, (spec[0], None)) if spec else None        # 제목과 상관없이 이미 있던 창
    ACTIONS[bid]()
    if spec:
        threading.Thread(target=bring, args=(bid, spec, seen, spot, olds), daemon=True).start()
    print(time.strftime("%H:%M:%S"), "눌림:", bid)
    return "run"


# ── 자산 탭(15분마다, 07~24시) ── 백엔드 getDeck(버튼판 전용 열쇠, ~/.ipad_deck.json 'assetKey')으로 원자료를 받아
# 앱과 같은 calc.js(deck_asset.js)로 계산한다. 금액은 화면으로만 가고 로그엔 안 남긴다.
# 한 번에 백엔드 외부요청 약 16건(시세) → 하루 약 1,100건(한도 2만). ~/claude-memory/jjk-quota-budget.md 에 적어 둠.
ASSET = {"data": None, "at": "", "err": ""}
APP_API = "https://script.google.com/macros/s/AKfycbwJS1Fd-sDCVKPLJEpEWZmPQEKAOR9pG7y-nPKZOYty65j3ArOmlDzNX2WFqiGNF_s/exec"


def fetch_asset(full=False):
    key = json.loads(CONF.read_text(encoding="utf-8")).get("assetKey")
    if not key:
        raise RuntimeError("자산 열쇠 없음")
    raw = urllib.request.urlopen(APP_API + "?action=getDeck&token=" + urllib.parse.quote(key) + ("&full=1" if full else ""), timeout=180).read()
    if b'"error"' in raw[:60]:
        raise RuntimeError("백엔드 거절")
    r = subprocess.run(["node", str(HERE / "deck_asset.js")], input=raw, capture_output=True, timeout=60,
                       creationflags=0x08000000)       # 창 안 띄움
    if r.returncode:
        raise RuntimeError("계산 실패: " + r.stderr.decode("utf-8", "ignore")[:200])
    return json.loads(r.stdout)


def asset_loop():
    first, n = True, 0
    while True:
        h = time.localtime().tm_hour
        if first or 7 <= h:
            try:
                new = fetch_asset(full=(n % 4 == 0))      # 누적 수익률 그래프 자료는 한 시간에 한 번(수익로그는 하루 4번만 쌓인다)
                if not new.get("pl") and ASSET["data"]:
                    new["pl"] = ASSET["data"].get("pl")
                ASSET["data"] = new
                n += 1
                ASSET["at"], ASSET["err"] = time.strftime("%H:%M"), ""
                print(time.strftime("%H:%M"), "자산 받음")
            except Exception as e:
                ASSET["err"] = str(e)[:120]
                print("자산 실패:", ASSET["err"])
            first = False
        time.sleep(900)


# ── 저장소 받아오기(2026-12-20) — 원격 세션이 deck.html·deck_asset.js 를 고쳐 푸시해도 집 PC 가 pull 해야
# 아이패드에 닿는다. 10분마다 main 이면 앞감기(ff-only)만 한다: 이 PC 에 안 올린 작업이 있으면 건드리지 않는다.
# deck.html 이 바뀌면 아이패드가 'ver' 로 알아서 새로고침, deck_asset.js 는 다음 자산 받기부터 새 것. 이 파일(deck_server.py)만 재시작 필요.
def update_loop():
    repo = Path(__file__).resolve().parents[2]
    while True:
        try:
            g = lambda *a: subprocess.run(["git", "-C", str(repo)] + list(a), capture_output=True, text=True, timeout=120,
                                          creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
            if g("rev-parse", "--abbrev-ref", "HEAD").stdout.strip() == "main" and not (repo / ".git" / "MERGE_HEAD").exists():
                before = g("rev-parse", "HEAD").stdout.strip()
                g("pull", "-q", "--ff-only")
                if g("rev-parse", "HEAD").stdout.strip() != before:
                    print(time.strftime("%H:%M"), "저장소 새로 받음")
        except Exception as e:
            print("저장소 받기 실패:", str(e)[:120])
        time.sleep(600)


# ── PC 가 잠겼나(잠금 화면이 떠 있으면 LogonUI.exe 가 돈다) ── 잠기면 아이패드도 화면을 끈다.
LOCK = {"t": 0, "on": False}


def session_locked():
    """윈도우가 알려 주는 이 로그인의 잠금 상태. (LogonUI.exe 는 비밀번호 칸이 떠야 생겨서 잠긴 동안을 놓쳤다, 2026-12-24)"""
    wts = ctypes.WinDLL("wtsapi32")
    buf, n = ctypes.c_void_p(), ctypes.c_ulong()
    if not wts.WTSQuerySessionInformationW(None, -1, 25, ctypes.byref(buf), ctypes.byref(n)):   # 25 = WTSSessionInfoEx
        raise ctypes.WinError()
    try:
        return ctypes.c_long.from_address(buf.value + 16).value == 0      # SessionFlags: 0 잠김, 1 풀림
    finally:
        wts.WTSFreeMemory(buf)


def pc_locked():
    if time.time() - LOCK["t"] > 2:
        LOCK["t"] = time.time()
        try:
            on = session_locked()
        except Exception:
            on = False
        if on != LOCK["on"]:
            print(time.strftime("%H:%M:%S"), "PC 잠김" if on else "PC 잠금 풀림")
        LOCK["on"] = on
    return LOCK["on"]


# ── PC 모니터가 꺼졌나(학교만) ── 학교 PC 는 절전이 없어 대기 때 모니터만 꺼지고 잠기지도 않는다(2026-12-30).
# 윈도우가 바뀔 때마다 알려 준다. 등록이 안 되면 off 가 거짓으로 남아 예전처럼 잠금만 본다.
SCREEN = {"off": False, "seen": False}


@ctypes.WINFUNCTYPE(ctypes.c_ulong, ctypes.c_void_p, ctypes.c_ulong, ctypes.c_void_p)
def on_screen(_, kind, setting):
    if kind == 0x8013 and setting:                                        # PBT_POWERSETTINGCHANGE
        off = ctypes.c_ulong.from_address(setting + 20).value == 0        # GUID(16)·길이(4) 뒤가 값: 0 꺼짐, 1 켜짐, 2 어두움
        if off != SCREEN["off"] or not SCREEN["seen"]:
            SCREEN.update(off=off, seen=True)
            print(time.strftime("%H:%M:%S"), "PC 화면 꺼짐" if off else "PC 화면 켜짐")
    return 0


def watch_screen():
    class Sub(ctypes.Structure):
        _fields_ = [("callback", type(on_screen)), ("context", ctypes.c_void_p)]
    guid = (ctypes.c_ubyte * 16).from_buffer_copy(uuid.UUID("6fe69556-704a-47a0-8f24-c28d936fda47").bytes_le)   # GUID_CONSOLE_DISPLAY_STATE
    SCREEN["keep"] = (Sub(on_screen, None), guid, ctypes.c_void_p())      # 등록이 살아 있는 동안 붙잡아 둔다
    try:
        err = ctypes.WinDLL("powrprof").PowerSettingRegisterNotification(
            ctypes.byref(guid), 2, ctypes.byref(SCREEN["keep"][0]), ctypes.byref(SCREEN["keep"][2]))   # 2 = DEVICE_NOTIFY_CALLBACK
    except Exception as e:
        err = e
    if err:
        print("PC 화면 상태를 못 받음(잠금만 봄):", err)


# ── 아이패드 배터리(USB로 꽂혀 있을 때) ── 애플 연결 서비스(Apple Mobile Device Service) + pymobiledevice3(별도 폴더
# ~/.ipad_batt_venv, 11.67.2 고정)로 1분마다 읽는다. 구형 아이패드 사파리는 배터리를 웹페이지에 안 알려 준다.
BATT = {"pct": None, "charging": False, "plugged": False, "at": "", "rate": None, "err": ""}
BATT_CLI = Path.home() / ".ipad_batt_venv" / "Scripts" / "pymobiledevice3.exe"
BATT_HIST = []          # (시각, %) — 30분 전과 비교해 시간당 몇 % 오르내리는지


def ipad_ip_by_mac():
    """버튼판을 안 띄우고 있어도: 짝 기록의 와이파이 MAC 으로 공유기 이웃 목록(arp)에서 아이패드 주소를 찾는다."""
    try:
        import plistlib
        rec = sorted((Path.home() / ".pymobiledevice3").glob("*.plist"))[0]
        mac = plistlib.loads(rec.read_bytes()).get("WiFiMACAddress", "").lower().replace(":", "-")
        out = subprocess.run(["arp", "-a"], capture_output=True, timeout=10, creationflags=0x08000000).stdout.decode("cp949", "ignore")
        for line in out.splitlines():
            if mac and mac in line.lower():
                return line.split()[0]
    except Exception:
        pass
    return None


def battery_loop():
    while True:
        try:
            if not BATT_CLI.exists():
                raise RuntimeError("읽기 도구 없음")
            r = subprocess.run([str(BATT_CLI), "lockdown", "get", "com.apple.mobile.battery"], capture_output=True,
                               timeout=40, creationflags=0x08000000)
            d = json.loads(r.stdout.decode("utf-8", "ignore") or "{}")
            how = "USB"
            ipad_ip = CLIENT.get("ip") or ipad_ip_by_mac()
            if ipad_ip and (time.time() - BATT.get("healthT", 0) > 3600 or "BatteryCurrentCapacity" not in d):   # 수명은 한 시간에 한 번이면 된다
                # USB 가 아니면 와이파이로(아이패드가 버튼판을 띄우고 있는 동안만 깨어 있다). 한 번 USB 로 'wifi-connections on' 이 필요.
                r = subprocess.run([str(BATT_CLI.with_name("python.exe")), str(HERE / "batt_tcp.py"), ipad_ip],
                                   capture_output=True, timeout=40, creationflags=0x08000000)
                out = r.stdout.decode("utf-8", "ignore").strip().splitlines()
                w = json.loads(out[-1]) if out else {}
                if w.get("health"):
                    BATT.update(health=w["health"], cycles=w.get("cycles"), tempC=w.get("tempC"), healthT=time.time())
                if "BatteryCurrentCapacity" not in d:
                    d, how = w, "와이파이"
            if "BatteryCurrentCapacity" not in d:
                raise RuntimeError("아이패드 응답 없음")
            now = time.time()
            BATT_HIST.append((now, d["BatteryCurrentCapacity"]))
            while BATT_HIST and now - BATT_HIST[0][0] > 3600:
                BATT_HIST.pop(0)
            old = next((h for h in BATT_HIST if now - h[0] >= 1500), None)
            BATT.update(pct=d["BatteryCurrentCapacity"], charging=bool(d.get("BatteryIsCharging")),
                        plugged=bool(d.get("ExternalConnected")), full=bool(d.get("FullyCharged")),
                        at=time.strftime("%H:%M"), err="", how=how,
                        rate=round((d["BatteryCurrentCapacity"] - old[1]) / ((now - old[0]) / 3600)) if old else None)
        except Exception as e:
            BATT.update(pct=None, err=str(e)[:60])
        time.sleep(60)


# ── USB로 꽂은 안드로이드 태블릿(학교 레노버) ── adb reverse 로 태블릿의 localhost:8765 를 이 PC로 잇고 버튼판을 띄운다.
# 태블릿만(ro.build.characteristics) — USB 디버깅을 켠 휴대폰을 꽂아도 건드리지 않는다.
def find_adb():
    import shutil
    hits = sorted((Path.home() / "AppData/Local/Microsoft/WinGet/Packages").glob("Google.PlatformTools_*/platform-tools/adb.exe"))
    return str(hits[-1]) if hits else shutil.which("adb")


def usb_loop():
    adb = find_adb()
    if not adb:
        return print("adb 없음 — USB 태블릿 연결 끔")

    def run(*a):
        return subprocess.run([adb] + list(a), capture_output=True, timeout=20,
                              creationflags=0x08000000).stdout.decode("utf-8", "ignore").strip()
    seen = {}
    while True:
        try:
            now = dict(ln.split("\t")[:2] for ln in run("devices").splitlines()[1:] if "\t" in ln)
            for sn, st in now.items():
                if seen.get(sn) == st:
                    continue
                if st != "device":
                    print(time.strftime("%H:%M:%S"), "USB 태블릿:", "태블릿 화면에서 '허용'을 눌러 주세요" if st == "unauthorized" else st)
                elif "tablet" in run("-s", sn, "shell", "getprop ro.build.characteristics"):
                    run("-s", sn, "reverse", "tcp:%d" % PORT, "tcp:%d" % PORT)
                    if "tcp:%d" % PORT not in run("-s", sn, "reverse", "--list"):
                        continue                                  # 못 이었으면 다음 바퀴에 다시
                    if run("-s", sn, "shell", "pm path kr.jjk.deck"):   # 버튼판 앱(app/)이 깔려 있으면 크롬 대신 앱
                        run("-s", sn, "shell", "am start -n kr.jjk.deck/.MainActivity")
                        print(time.strftime("%H:%M:%S"), "USB 태블릿 연결·버튼판 앱 띄움")
                        seen[sn] = st
                        continue
                    run("-s", sn, "shell", "am start --windowingMode 1 -a android.intent.action.VIEW -d 'http://localhost:%d/#%s' "
                        "--es com.android.browser.application_id jjk.deck com.android.chrome" % (PORT, PIN))   # 큰 창으로, 같은 탭 다시 쓰기
                    print(time.strftime("%H:%M:%S"), "USB 태블릿 연결·버튼판 띄움")
                seen[sn] = st
            seen = {k: v for k, v in seen.items() if k in now}
        except Exception as e:
            print("USB 태블릿 실패:", str(e)[:100])
        time.sleep(5)


CLIENT = {}   # 아이패드가 알려 준 화면 붙잡기 상태(재생 중인지)

AI = {"claude": None, "gpt": None}


def ai_loop():
    while True:
        for key, f in (("claude", fetch_claude), ("gpt", fetch_gpt)):
            try:
                v = f()
                v["at"] = time.strftime("%H:%M")
                AI[key] = v
            except Exception as e:
                print(key, "사용량 실패:", e)
                if AI[key] is not None:
                    AI[key]["stale"] = 1          # 예전 값은 두고 '갱신 실패' 표시만
                else:
                    AI[key] = {"err": 1}
        time.sleep(300)


NET = {"t": time.time(), "r": 0, "s": 0, "down": 0, "up": 0}


def net_speed():
    c = psutil.net_io_counters()
    now = time.time()
    dt = now - NET["t"]
    if NET["r"] and dt >= 1:
        NET["down"], NET["up"] = (c.bytes_recv - NET["r"]) / dt, (c.bytes_sent - NET["s"]) / dt
    if dt >= 1 or not NET["r"]:
        NET.update(t=now, r=c.bytes_recv, s=c.bytes_sent)
    return NET["down"], NET["up"]


# ── 비밀번호 잠금 ── 한 주소에서 10번 틀리면 10분 막는다(맞는 번호도). ALLOW 가 있으면 그 주소들만 받는다.
ALLOW = CFG.get("allow") or []
BAD = {}     # 주소 → [틀린 횟수, 마지막 시각]


def pin_ok(ip, k, now=None):
    now = now or time.time()
    n, t = BAD.get(ip, (0, 0))
    if now - t > 600:
        n = 0
    if n >= 10:
        return False
    if hmac.compare_digest(k.encode(), PIN.encode()):
        BAD.pop(ip, None)
        return True
    BAD[ip] = (n + 1, now)
    print(time.strftime("%H:%M:%S"), "비밀번호 틀림:", ip, n + 1)
    return False


# ── 웹 서버 ─────────────────────────────────────────────────
class H(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def send(self, code, body, ctype="application/json; charset=utf-8"):
        if isinstance(body, (dict, list)):
            body = json.dumps(body, ensure_ascii=False)
        if isinstance(body, str):
            body = body.encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Cache-Control", "no-store, no-cache, must-revalidate")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def send_range(self, data, ctype):
        m = re.match(r"bytes=(\d*)-(\d*)", self.headers.get("Range") or "")
        if not m:
            return self.send(200, data, ctype)
        s = int(m.group(1) or 0)
        e = min(int(m.group(2)) if m.group(2) else len(data) - 1, len(data) - 1)
        self.send_response(206)
        self.send_header("Content-Type", ctype)
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Range", "bytes %d-%d/%d" % (s, e, len(data)))
        self.send_header("Content-Length", str(e - s + 1))
        self.end_headers()
        self.wfile.write(data[s:e + 1])

    def do_GET(self):
        ip = ip_address(self.client_address[0])
        if not (ip.is_private or ip.is_loopback):
            return self.send(403, {"err": "같은 와이파이에서만 됩니다"})
        if ALLOW and not ip.is_loopback and str(ip) not in ALLOW:
            if str(ip) not in SEEN:
                SEEN.add(str(ip))
                print(time.strftime("%H:%M:%S"), "허용 안 한 주소 막음:", ip)     # 공유기 주소가 바뀌면 여기 찍힌다 → ~/.ipad_deck.json allow
            return self.send(403, {"err": "허용한 태블릿이 아닙니다"})
        u = urllib.parse.urlparse(self.path)
        q = dict(urllib.parse.parse_qsl(u.query))
        if u.path in ("/", "/index.html"):
            page = (HERE / "deck.html").read_text(encoding="utf-8")
            if SITE:
                page = page.replace("var SITE = null;", "var SITE = %s;" % json.dumps(PUBLIC_SITE, ensure_ascii=False).replace("</", "<\\/"))
            return self.send(200, page, "text/html; charset=utf-8")
        if u.path == "/icon.png":
            return self.send(200, (HERE / "icon.png").read_bytes(), "image/png")
        m = re.match(r"^/icons/([a-z0-9]+)\.png$", u.path)        # 버튼 아이콘(이름은 영문·숫자만 — 다른 폴더로 못 빠진다)
        for d in ([HERE / "icons"] + ([SITE_FILE.parent / "icons"] if SITE else [])) if m else []:
            if (d / (m.group(1) + ".png")).is_file():
                return self.send(200, (d / (m.group(1) + ".png")).read_bytes(), "image/png")
        if u.path == "/keep.mp4":      # 잠들기 막는 무음 영상. 아이패드 사파리는 '부분 받기(Range)'가 돼야 영상을 튼다
            return self.send_range((HERE / "keep.mp4").read_bytes(), "video/mp4")
        if u.path == "/install":       # QR 로 여는 설치 화면(2026-12-30) — 다른 태블릿을 케이블 없이 붙인다
            return self.send(200, install_page(), "text/html; charset=utf-8")
        if u.path == "/deck.apk" and APK.is_file():
            return self.send(200, APK.read_bytes(), "application/vnd.android.package-archive")
        if not u.path.startswith("/api/"):
            return self.send(404, {"err": "없는 주소"})
        if not pin_ok(self.client_address[0], q.get("k", "")):
            return self.send(403, {"err": "pin"})
        if u.path == "/api/state":
            if not ip.is_loopback and str(ip) not in SEEN:
                SEEN.add(str(ip))
                print(time.strftime("%H:%M:%S"), "와이파이 태블릿 접속:", ip)
            if "w" in q:
                if q["w"] != CLIENT.get("w"):
                    print(time.strftime("%H:%M:%S"), "아이패드 화면 붙잡기:", q["w"])
                CLIENT["w"], CLIENT["at"] = q["w"], time.strftime("%H:%M:%S")
                if not ip.is_loopback:
                    CLIENT["ip"] = self.client_address[0]   # 와이파이로 배터리 물을 주소
            vm = psutil.virtual_memory()
            du = psutil.disk_usage("C:\\")
            down, up = net_speed()
            locked = pc_locked()
            return self.send(200, {
                "ok": 1, "now": int(time.time() * 1000), "pc": socket.gethostname(),
                "cpu": round(psutil.cpu_percent()), "mem": round(vm.percent),
                "memUsed": round(vm.used / 2**30, 1), "memTotal": round(vm.total / 2**30),
                "disk": round(du.percent), "diskFree": round(du.free / 2**30),
                "down": round(down), "up": round(up), "awake": AWAKE["on"], "ai": AI, "asset": ASSET, "locked": locked or SCREEN["off"], "screenOff": SCREEN["off"] and not locked, "client": CLIENT, "batt": BATT,
                # 화면 파일 버전 — 바뀌면 아이패드가 스스로 새로고침(껐다 켤 필요 없음)
                "ver": int(os.path.getmtime(Path(__file__).with_name("deck.html"))),
                "market": DATA["market"], "marketAt": DATA["marketAt"], "weather": DATA["weather"], "night": DATA["night"]})
        if u.path == "/api/run":
            bid = q.get("id", "")
            if bid not in ACTIONS:
                return self.send(400, {"err": "없는 버튼"})
            try:
                did = run_button(bid)
            except Exception as e:
                print("실패:", bid, e)
                return self.send(500, {"err": str(e)})
            return self.send(200, {"ok": 1, "did": did, "awake": AWAKE["on"]})
        if u.path == "/api/media":
            m = MEDIA.get(q.get("id", ""))
            if not m:
                return self.send(400, {"err": "없는 버튼"})
            for _ in range(m[1]):
                press(m[0])
            return self.send(200, {"ok": 1})
        return self.send(404, {"err": "없는 주소"})


def install_page():
    app = """<a class="b" href="/deck.apk" download="deck.apk">앱 받기</a>
<ol><li>받은 파일을 엽니다.</li><li>'알 수 없는 앱' 안내가 나오면 설정에서 이번만 허용합니다.</li>
<li>설치한 뒤 버튼판을 열고 비밀번호를 넣습니다.</li></ol>""" if APK.is_file() else ""
    return """<!DOCTYPE html><html lang="ko"><head><meta charset="utf-8"><title>버튼판 설치</title>
<meta name="viewport" content="width=device-width,initial-scale=1"><style>
body{margin:0;background:#20242C;color:#EEF1F5;font:18px/1.6 sans-serif}
div{max-width:460px;margin:0 auto;padding:40px 24px}h1{font-size:28px;margin:0 0 24px}
a{color:#FF9A78}a.b{display:block;background:#FF6132;color:#20242C;text-align:center;font-weight:bold;
font-size:22px;padding:18px;border-radius:14px;text-decoration:none}li{margin:8px 0}</style></head>
<body><div><h1>버튼판 설치</h1>""" + app + """<p><a href="/">앱 없이 브라우저로 열기</a> (아이패드는 이쪽)</p></div></body></html>"""


def lan_ip():
    if HOST != "0.0.0.0":
        return HOST
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(("8.8.8.8", 80))
        return s.getsockname()[0]
    finally:
        s.close()


if __name__ == "__main__":
    if sys.stdout is None:   # PC 켤 때 창 없이(pythonw) 뜨면 출력할 곳이 없다 → 기록 파일로
        sys.stdout = sys.stderr = open(Path.home() / ".ipad_deck.log", "a", encoding="utf-8", buffering=1)
    user32.SetProcessDpiAwarenessContext(ctypes.c_void_p(-4))   # 모니터마다 배율이 달라도 창 자리를 실제 점으로 잰다
    psutil.cpu_percent()
    net_speed()
    try:
        srv = ThreadingHTTPServer((HOST, PORT), H)
    except OSError:
        print("버튼판은 이미 켜져 있습니다(PC 켤 때 저절로 뜸). 이 창은 닫아도 됩니다.")
        print(" 아이패드 사파리 주소:  http://%s:%d" % (lan_ip(), PORT))
        print(" 비밀번호:  %s" % PIN)
        time.sleep(30)
        sys.exit(0)
    threading.Thread(target=data_loop, daemon=True).start()
    threading.Thread(target=awake_loop, daemon=True).start()
    threading.Thread(target=ai_loop, daemon=True).start()
    if SITE:                       # 학교: 자산·아이패드 배터리는 안 받고, USB 태블릿을 잇는다
        threading.Thread(target=usb_loop, daemon=True).start()
        watch_screen()             # 집 아이패드는 켤 때마다 홈 버튼을 눌러야 해서 학교만 모니터를 따라간다
    else:
        threading.Thread(target=asset_loop, daemon=True).start()
        threading.Thread(target=battery_loop, daemon=True).start()
    threading.Thread(target=place_loop, daemon=True).start()
    threading.Thread(target=update_loop, daemon=True).start()
    print("=" * 46)
    print(" 아이패드 버튼판이 켜졌습니다")
    print(" 아이패드 사파리 주소:  http://%s:%d" % (lan_ip(), PORT))
    print(" 비밀번호:  %s" % PIN)
    print(" 이 창을 닫으면 버튼판도 꺼집니다.")
    print("=" * 46)
    srv.serve_forever()
