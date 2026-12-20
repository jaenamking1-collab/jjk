# 아이패드 버튼판 — PC 쪽 서버.
# 구형 아이패드(iOS 9 사파리, iOS 5 도 되게 ES5)가 집 와이파이로 붙어 버튼을 누르면 PC에서 프로그램을 연다.
# 실행: 버튼판_실행.bat (더블클릭) 또는 PC 켤 때 저절로(register_startup.ps1). 주소와 비밀번호가 창·기록에 뜬다.
# 안전: 같은 와이파이(사설 주소)에서만 받고, 아래 ACTIONS 에 적힌 것만 실행한다. 임의 명령은 없다.
import ctypes
import json
import os
import random
import socket
import subprocess
import sys
import threading
import time
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from ipaddress import ip_address
from pathlib import Path

import psutil

PORT = 8765
HERE = Path(__file__).resolve().parent
REPO = HERE.parent.parent
CONF = Path.home() / ".ipad_deck.json"          # 비밀번호는 저장소 밖(공개 저장소)
TICKER_CONF = Path.home() / "claude-memory" / "ticker" / "ticker_config.json"   # 시세 위젯과 같은 종목 목록
HNC = Path(r"C:\Program Files (x86)\HNC\Office 2022\HOffice120\Bin")
CHROME = Path(r"C:\Program Files\Google\Chrome\Application\chrome.exe")
KAKAO = Path(r"C:\Program Files (x86)\Kakao\KakaoTalk\KakaoTalk.exe")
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
    "gpt": lambda: start("explorer.exe", r"shell:AppsFolder\OpenAI.Codex_2p2nqsd0c76g0!App"),   # 시작 메뉴 이름 'ChatGPT'
    "steam": lambda: start(r"F:\steam\Steam.exe"),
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
MEDIA = {"prev": (0xB1, 1), "play": (0xB3, 1), "next": (0xB0, 1),
         "voldown": (0xAE, 2), "volup": (0xAF, 2), "mute": (0xAD, 1)}   # 소리 한 번 = 2% x 2

# ── 시세(시세 위젯과 같은 목록·같은 곳) ───────────────────────
SPARK = "https://query1.finance.yahoo.com/v7/finance/spark?range=1d&interval=1d&symbols="
NAVER = "https://polling.finance.naver.com/api/realtime/domestic/{}/{}"
UPBIT = "https://api.upbit.com/v1/ticker?markets="
UA = {"User-Agent": "Mozilla/5.0", "Referer": "https://finance.naver.com/"}
DEFAULT_TICKERS = ["^KS11=코스피", "^KQ11=코스닥", "^GSPC=S&P500", "^IXIC=나스닥", "USDKRW=X=환율"]
BRANDS = ("KODEX", "TIGER", "ACE", "RISE", "SOL", "PLUS", "HANARO", "KIWOOM", "1Q", "TIME")
DATA = {"market": [], "marketAt": "", "weather": None}


def get_json(url):
    return json.loads(urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=10).read())


def tickers():
    try:
        t = json.loads(TICKER_CONF.read_text(encoding="utf-8"))["tickers"]
    except Exception:
        t = DEFAULT_TICKERS
    out = []
    for line in t:
        if line == "---" or "/" in line.split("=")[0]:
            continue
        if line.startswith("USDKRW=X"):            # 기호 안에 '=' 가 있다
            sym, name = "USDKRW=X", line[9:] or "환율"
        else:
            sym, _, name = line.partition("=")
        out.append((sym, name.split("@")[0].strip()))
    if not any(s == "^KS200" for s, _ in out):   # 코스피200 은 버튼판에만 더한다(시세 위젯 목록은 그대로)
        i = next((n + 1 for n, (s, _) in enumerate(out) if s == "^KS11"), 0)
        out.insert(i, ("^KS200", "코스피200"))
    return out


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
        if any(s == sym for s, _ in ts):
            try:
                d = get_json(NAVER.format("index", idx))["datas"][0]
                got[sym] = ("", float(d["closePrice"].replace(",", "")), float(d["fluctuationsRatio"]), 2)
            except Exception as e:
                print(idx, "실패:", e)
    kr = [s for s, _ in ts if kind(s) == "kr"]
    if kr:
        try:
            for d in get_json(NAVER.format("stock", ",".join(kr)))["datas"]:
                got[d["itemCode"]] = (d["stockName"], float(d["closePrice"].replace(",", "")),
                                      float(d["fluctuationsRatio"]), 0)
        except Exception as e:
            print("국내 종목 실패:", e)
    coins = [s for s, _ in ts if kind(s) == "coin"]
    if coins:
        try:
            for d in get_json(UPBIT + ",".join("KRW-" + c.split("-")[0] for c in coins)):
                p = d["trade_price"]
                got[d["market"][4:] + "-KRW"] = ("", p, d["signed_change_rate"] * 100, 0 if p >= 100 else 1)
        except Exception as e:
            print("코인 실패:", e)
    yh = [s for s, _ in ts if kind(s) == "yahoo"]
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
    for sym, name in ts:
        if sym not in got:
            continue
        full, p, pct, dec = got[sym]
        label, brand = name or full or sym, ""
        if not name and full:
            first = full.split(" ")[0]
            if first in BRANDS:
                brand, label = first, full[len(first):].strip()
        rows.append({"name": label, "brand": brand, "price": ("{:,.%df}" % dec).format(p),
                     "pct": round(pct, 2), "kind": kind(sym)})
    if rows:
        DATA["market"] = rows
        DATA["marketAt"] = time.strftime("%H:%M")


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
                     "weather_code,apparent_temperature&daily=temperature_2m_max,temperature_2m_min"
                     "&timezone=Asia%%2FSeoul&forecast_days=1" % (lat, lon))
        code = w["current"]["weather_code"]
        sky, icon = next(((s, i) for c, s, i in SKY if code in c), ("-", "cloud"))
        out = {"place": place, "temp": round(w["current"]["temperature_2m"], 1),
               "feel": round(w["current"]["apparent_temperature"]), "sky": sky, "icon": icon,
               "hi": round(w["daily"]["temperature_2m_max"][0]), "lo": round(w["daily"]["temperature_2m_min"][0]),
               "dust": "", "dustLv": 0}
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

    def do_GET(self):
        ip = ip_address(self.client_address[0])
        if not (ip.is_private or ip.is_loopback):
            return self.send(403, {"err": "같은 와이파이에서만 됩니다"})
        u = urllib.parse.urlparse(self.path)
        q = dict(urllib.parse.parse_qsl(u.query))
        if u.path in ("/", "/index.html"):
            return self.send(200, (HERE / "deck.html").read_bytes(), "text/html; charset=utf-8")
        if u.path == "/icon.png":
            return self.send(200, (HERE / "icon.png").read_bytes(), "image/png")
        if not u.path.startswith("/api/"):
            return self.send(404, {"err": "없는 주소"})
        if q.get("k") != PIN:
            return self.send(403, {"err": "pin"})
        if u.path == "/api/state":
            vm = psutil.virtual_memory()
            du = psutil.disk_usage("C:\\")
            down, up = net_speed()
            return self.send(200, {
                "ok": 1, "now": int(time.time() * 1000), "pc": socket.gethostname(),
                "cpu": round(psutil.cpu_percent()), "mem": round(vm.percent),
                "memUsed": round(vm.used / 2**30, 1), "memTotal": round(vm.total / 2**30),
                "disk": round(du.percent), "diskFree": round(du.free / 2**30),
                "down": round(down), "up": round(up), "awake": AWAKE["on"], "ai": AI,
                # 화면 파일 버전 — 바뀌면 아이패드가 스스로 새로고침(껐다 켤 필요 없음)
                "ver": int(os.path.getmtime(Path(__file__).with_name("deck.html"))),
                "market": DATA["market"], "marketAt": DATA["marketAt"], "weather": DATA["weather"]})
        if u.path == "/api/run":
            f = ACTIONS.get(q.get("id", ""))
            if not f:
                return self.send(400, {"err": "없는 버튼"})
            try:
                f()
            except Exception as e:
                print("실패:", q.get("id"), e)
                return self.send(500, {"err": str(e)})
            print(time.strftime("%H:%M:%S"), "눌림:", q.get("id"))
            return self.send(200, {"ok": 1, "awake": AWAKE["on"]})
        if u.path == "/api/media":
            m = MEDIA.get(q.get("id", ""))
            if not m:
                return self.send(400, {"err": "없는 버튼"})
            for _ in range(m[1]):
                press(m[0])
            return self.send(200, {"ok": 1})
        return self.send(404, {"err": "없는 주소"})


def lan_ip():
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(("8.8.8.8", 80))
        return s.getsockname()[0]
    finally:
        s.close()


if __name__ == "__main__":
    if sys.stdout is None:   # PC 켤 때 창 없이(pythonw) 뜨면 출력할 곳이 없다 → 기록 파일로
        sys.stdout = sys.stderr = open(Path.home() / ".ipad_deck.log", "a", encoding="utf-8", buffering=1)
    psutil.cpu_percent()
    net_speed()
    try:
        srv = ThreadingHTTPServer(("0.0.0.0", PORT), H)
    except OSError:
        print("버튼판은 이미 켜져 있습니다(PC 켤 때 저절로 뜸). 이 창은 닫아도 됩니다.")
        print(" 아이패드 사파리 주소:  http://%s:%d" % (lan_ip(), PORT))
        print(" 비밀번호:  %s" % PIN)
        time.sleep(30)
        sys.exit(0)
    threading.Thread(target=data_loop, daemon=True).start()
    threading.Thread(target=awake_loop, daemon=True).start()
    threading.Thread(target=ai_loop, daemon=True).start()
    print("=" * 46)
    print(" 아이패드 버튼판이 켜졌습니다")
    print(" 아이패드 사파리 주소:  http://%s:%d" % (lan_ip(), PORT))
    print(" 비밀번호:  %s" % PIN)
    print(" 이 창을 닫으면 버튼판도 꺼집니다.")
    print("=" * 46)
    srv.serve_forever()
