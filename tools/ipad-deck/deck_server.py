# 아이패드 버튼판 — PC 쪽 서버.
# 아이패드(1세대, iOS 5 사파리도 되게)가 집 와이파이로 붙어 버튼을 누르면 PC에서 프로그램을 연다.
# 실행: 버튼판_실행.bat (더블클릭). 주소와 비밀번호(숫자 4자리)가 창에 뜬다.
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
HNC = Path(r"C:\Program Files (x86)\HNC\Office 2022\HOffice120\Bin")
CHROME = Path(r"C:\Program Files\Google\Chrome\Application\chrome.exe")
PORTFOLIO = "https://jaenamking1-collab.github.io/jjk/portfolio.html"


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


def press(*vks):
    """키를 순서대로 누르고 거꾸로 뗀다(예: 윈도우+D)."""
    for vk in vks:
        user32.keybd_event(vk, 0, 0, 0)
    for vk in reversed(vks):
        user32.keybd_event(vk, 0, 2, 0)


def start(*args):
    subprocess.Popen(list(args), creationflags=0x08000000)  # 검은 창 안 띄움


ACTIONS = {
    "hwp": lambda: start(str(HNC / "Hwp.exe")),
    "hcell": lambda: start(str(HNC / "HCell.exe")),
    "hshow": lambda: start(str(HNC / "HShow.exe")),
    "chrome": lambda: start(str(CHROME)),
    "explorer": lambda: start("explorer.exe"),
    "downloads": lambda: start("explorer.exe", "shell:Downloads"),
    "claude": lambda: start("explorer.exe", r"shell:AppsFolder\Claude_pzs8sxrjxfjjc!Claude"),
    "capture": lambda: os.startfile("ms-screenclip:"),
    "calc": lambda: start("calc.exe"),
    "jjk": lambda: start("powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File",
                         str(REPO / "tools" / "open_jn.ps1"), PORTFOLIO),
    "desktop": lambda: press(0x5B, 0x44),        # 윈도우+D
    "lock": lambda: user32.LockWorkStation(),
}
MEDIA = {"prev": (0xB1, 1), "play": (0xB3, 1), "next": (0xB0, 1),
         "voldown": (0xAE, 3), "volup": (0xAF, 3), "mute": (0xAD, 1)}   # 소리 한 번 = 2% x 3

# ── 시세(시세 위젯과 같은 곳에서 받는다) ─────────────────────
SPARK = "https://query1.finance.yahoo.com/v7/finance/spark?range=1d&interval=1d&symbols="
NAVER = "https://polling.finance.naver.com/api/realtime/domestic/index/{}"
UA = {"User-Agent": "Mozilla/5.0", "Referer": "https://finance.naver.com/"}
QUOTES = {"items": [], "at": ""}


def get_json(url):
    return json.loads(urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=10).read())


def fetch_quotes():
    out = {}
    try:
        for r in get_json(SPARK + urllib.parse.quote("^GSPC,^IXIC,KRW=X"))["spark"]["result"]:
            m = r["response"][0]["meta"]
            if m.get("fulldayPrice") and m.get("fulldayChangePercent") is not None:
                p, pct = m["fulldayPrice"], m["fulldayChangePercent"]
            else:
                p = m["regularMarketPrice"]
                prev = m.get("chartPreviousClose") or p
                pct = (p - prev) / prev * 100 if prev else 0.0
            out[r["symbol"]] = (p, pct)
    except Exception as e:
        print("야후 시세 실패:", e)
    for code in ("KOSPI", "KOSDAQ"):
        try:
            d = get_json(NAVER.format(code))["datas"][0]
            out[code] = (float(d["closePrice"].replace(",", "")), float(d["fluctuationsRatio"]))
        except Exception as e:
            print(code, "시세 실패:", e)
    rows = []
    for sym, name, fmt in (("^GSPC", "S&P500", "{:,.2f}"), ("^IXIC", "나스닥", "{:,.0f}"),
                           ("KOSPI", "코스피", "{:,.2f}"), ("KOSDAQ", "코스닥", "{:,.2f}"),
                           ("KRW=X", "원/달러", "{:,.1f}")):
        if sym in out:
            p, pct = out[sym]
            rows.append({"name": name, "price": fmt.format(p), "pct": round(pct, 2)})
    if rows:
        QUOTES["items"] = rows
        QUOTES["at"] = time.strftime("%H:%M")


def quote_loop():
    while True:
        fetch_quotes()
        time.sleep(60)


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
            return self.send(200, {
                "ok": 1, "cpu": round(psutil.cpu_percent()), "mem": round(vm.percent),
                "memUsed": round(vm.used / 2**30, 1), "memTotal": round(vm.total / 2**30, 1),
                "clock": time.strftime("%H:%M"), "sec": time.strftime("%H:%M:%S"),
                "date": "%d월 %d일 %s" % (time.localtime().tm_mon, time.localtime().tm_mday,
                                         "월화수목금토일"[time.localtime().tm_wday]),
                "pc": socket.gethostname(), "quotes": QUOTES["items"], "quotesAt": QUOTES["at"]})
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
            return self.send(200, {"ok": 1})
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
    threading.Thread(target=quote_loop, daemon=True).start()
    try:
        srv = ThreadingHTTPServer(("0.0.0.0", PORT), H)
    except OSError:
        print("버튼판은 이미 켜져 있습니다(PC 켤 때 저절로 뜸). 이 창은 닫아도 됩니다.")
        print(" 아이패드 사파리 주소:  http://%s:%d" % (lan_ip(), PORT))
        print(" 비밀번호:  %s" % PIN)
        time.sleep(30)
        sys.exit(0)
    print("=" * 46)
    print(" 아이패드 버튼판이 켜졌습니다")
    print(" 아이패드 사파리 주소:  http://%s:%d" % (lan_ip(), PORT))
    print(" 비밀번호:  %s" % PIN)
    print(" 이 창을 닫으면 버튼판도 꺼집니다.")
    print("=" * 46)
    srv.serve_forever()
