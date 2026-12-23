# 버튼판 아이콘 만들기 — 앱은 윈도우가 실제로 보여 주는 아이콘(256px)을, 사이트는 그 사이트의 공식 아이콘을 받는다.
# 실행: python make_icons.py  → icons/<버튼아이디>.png (128px). 새 버튼을 넣으면 아래 표에 한 줄 더하고 다시 돌린다.
import ctypes
import io
import re
import urllib.request
from ctypes import wintypes
from pathlib import Path

from PIL import Image

OUT = Path(__file__).with_name("icons")
OUT.mkdir(exist_ok=True)
HOME = Path.home()

APPS = {   # 윈도우 셸 이름(실행 파일 경로나 shell:AppsFolder\앱)
    "chrome": r"C:\Program Files\Google\Chrome\Application\chrome.exe",
    "kakao": r"C:\Program Files (x86)\Kakao\KakaoTalk\KakaoTalk.exe",
    "explorer": r"C:\Windows\explorer.exe",
    "steam": r"F:\steam\Steam.exe",
    "epic": str(HOME / "AppData/Local/Epic Games/Launcher/EpicGamesLauncher.exe"),
}
# 스토어 앱은 셸 아이콘이 작게 나와 설치 폴더의 256px 원본을 쓴다(패키지 이름, 그림 이름)
UWP = {
    "claude": ("Claude", "Square44x44Logo"),
    "gpt": ("OpenAI.Codex", "Square44x44Logo"),
    "calc": ("Microsoft.WindowsCalculator", "CalculatorAppList"),
    "capture": ("Microsoft.ScreenSketch", "SnippingToolAppList"),
}
SITES = {  # 사이트 주소(아이콘은 페이지의 apple-touch-icon → 큰 icon 순으로 찾는다)
    "naver": "https://www.naver.com/",
    "nmap": "https://map.naver.com/",
    "youtube": "https://www.youtube.com/",
    "therich": "itunes:1462844342",   # 웹 아이콘이 32px 뿐이라 앱스토어 아이콘
    "asset": "https://www.gstatic.com/images/branding/product/2x/sheets_2020q4_96dp.png",
}

import sys  # noqa: E402
if len(sys.argv) > 1:   # python make_icons.py <PC별 버튼 목록.json> → 그 옆 icons/ 에 그 PC 버튼만
    import json
    site = Path(sys.argv[1])
    OUT = site.parent / "icons"
    have = {p.stem for p in Path(__file__).with_name("icons").glob("*.png")}
    btn = [b for b in json.loads(site.read_text(encoding="utf-8"))["apps"] if b["icon"] == "@" and not b.get("drawn") and b["id"] not in have]
    APPS = {b["id"]: str(Path(b.get("exe") or b["run"]).expanduser()) for b in btn if "site" not in b}
    SITES, UWP = {b["id"]: b["site"] for b in btn if "site" in b}, {}

# ── 셸 아이콘(IShellItemImageFactory) ──
class GUID(ctypes.Structure):
    _fields_ = [("a", ctypes.c_ulong), ("b", ctypes.c_ushort), ("c", ctypes.c_ushort), ("d", ctypes.c_ubyte * 8)]
    def __init__(self, s):
        s = s.replace("-", "")
        super().__init__(int(s[:8], 16), int(s[8:12], 16), int(s[12:16], 16),
                         (ctypes.c_ubyte * 8)(*bytes.fromhex(s[16:])))

class SIZE(ctypes.Structure):
    _fields_ = [("cx", ctypes.c_long), ("cy", ctypes.c_long)]

class BITMAP(ctypes.Structure):
    _fields_ = [("t", ctypes.c_long), ("w", ctypes.c_long), ("h", ctypes.c_long), ("wb", ctypes.c_long),
                ("planes", ctypes.c_ushort), ("bpp", ctypes.c_ushort), ("bits", ctypes.c_void_p)]

ole32, shell32, gdi32 = ctypes.windll.ole32, ctypes.windll.shell32, ctypes.windll.gdi32
ole32.CoInitialize(None)
IID_FACTORY = GUID("bcc18b79-ba16-442f-80c4-8a59c30c463b")


def shell_icon(name, px=256):
    item = ctypes.c_void_p()
    hr = shell32.SHCreateItemFromParsingName(ctypes.c_wchar_p(name), None, ctypes.byref(IID_FACTORY), ctypes.byref(item))
    if hr:
        raise OSError("SHCreateItemFromParsingName %x" % (hr & 0xFFFFFFFF))
    vtbl = ctypes.cast(ctypes.cast(item, ctypes.POINTER(ctypes.c_void_p))[0], ctypes.POINTER(ctypes.c_void_p))
    get_image = ctypes.WINFUNCTYPE(ctypes.c_long, ctypes.c_void_p, SIZE, ctypes.c_int, ctypes.POINTER(wintypes.HBITMAP))(vtbl[3])
    hbm = wintypes.HBITMAP()
    hr = get_image(item, SIZE(px, px), 0x1, ctypes.byref(hbm))   # SIIGBF_BIGGERSIZEOK
    ctypes.WINFUNCTYPE(ctypes.c_ulong, ctypes.c_void_p)(vtbl[2])(item)
    if hr:
        raise OSError("GetImage %x" % (hr & 0xFFFFFFFF))
    bm = BITMAP()
    gdi32.GetObjectW(hbm, ctypes.sizeof(bm), ctypes.byref(bm))
    buf = ctypes.create_string_buffer(bm.wb * bm.h)
    gdi32.GetBitmapBits(hbm, len(buf), buf)
    gdi32.DeleteObject(hbm)
    img = Image.frombuffer("RGBA", (bm.w, bm.h), buf.raw, "raw", "BGRA", 0, 1)
    return img


def square(img):   # 가로세로가 다르면 늘이지 말고 투명 여백을 붙여 정사각형으로
    s = max(img.size)
    bg = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    bg.paste(img, ((s - img.size[0]) // 2, (s - img.size[1]) // 2))
    return bg.resize((128, 128), Image.LANCZOS)


def site_icon(url):
    ua = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130 Safari/537.36"}
    if url.startswith("itunes:"):
        import json
        j = json.loads(urllib.request.urlopen("https://itunes.apple.com/lookup?country=kr&id=" + url[7:], timeout=15).read())
        url = j["results"][0]["artworkUrl512"]
    if url.endswith(".png") or url.endswith(".jpg"):
        return Image.open(io.BytesIO(urllib.request.urlopen(urllib.request.Request(url, headers=ua), timeout=15).read()))
    html = urllib.request.urlopen(urllib.request.Request(url, headers=ua), timeout=15).read().decode("utf-8", "ignore")
    cands = []
    for tag in re.findall(r"<link[^>]+>", html, re.I):
        rel = (re.search(r'rel=["\']([^"\']+)', tag, re.I) or [None, ""])[1].lower()
        href = (re.search(r'href=["\']([^"\']+)', tag, re.I) or [None, ""])[1]
        if "icon" not in rel or not href:
            continue
        size = int((re.search(r'sizes=["\'](\d+)', tag) or [None, "0"])[1])
        cands.append(((2 if "apple" in rel else 1), size, urllib.parse.urljoin(url, href.replace("&amp;", "&"))))
    cands.sort(reverse=True)
    for _, _, u in cands + [(0, 0, urllib.parse.urljoin(url, "/favicon.ico"))]:
        try:
            return Image.open(io.BytesIO(urllib.request.urlopen(urllib.request.Request(u, headers=ua), timeout=15).read()))
        except Exception:
            continue
    raise OSError("아이콘 없음")


import urllib.parse  # noqa: E402

for key, name in APPS.items():
    try:
        img = shell_icon(name)
        bbox = img.getchannel("A").getbbox()        # 투명 여백 잘라 꽉 차게
        if bbox:
            img = img.crop(bbox)
        square(img).save(OUT / (key + ".png"))
        print("앱", key, "ok", img.size)
    except Exception as e:
        print("앱", key, "실패:", e)
for key, (pkg, base) in UWP.items():
    try:
        dirs = sorted(Path(r"C:\Program Files\WindowsApps").glob(pkg + "_*_x64__*"))
        f = None
        for suffix in ("targetsize-256_altform-unplated", "targetsize-256", "scale-400"):
            hits = list(dirs[-1].rglob(base + "." + suffix + ".png"))
            if hits:
                f = hits[0]; break
        img = Image.open(f).convert("RGBA")
        bbox = img.getchannel("A").getbbox()
        if bbox:
            img = img.crop(bbox)
        square(img).save(OUT / (key + ".png"))
        print("스토어앱", key, "ok", f.name, img.size)
    except Exception as e:
        print("스토어앱", key, "실패:", e)
for key, url in SITES.items():
    try:
        img = site_icon(url).convert("RGBA")
        square(img).save(OUT / (key + ".png"))
        print("사이트", key, "ok", img.size)
    except Exception as e:
        print("사이트", key, "실패:", e)
