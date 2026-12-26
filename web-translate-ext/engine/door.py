"""큰 번역기 문지기 — 이 PC 안(127.0.0.1)에서, '모두 한글' 확장의 부탁만 받는다.

부탁이 오면 올라마를 켜고, 5분 안 쓰거나 게임을 하면 내린다. 받은 글은 어디에도 적지 않는다.
시험: python -B door.py --who (지금 게임으로 보이는 것 찍기)
"""
import ctypes, hashlib, json, os, re, subprocess, sys, threading, time, urllib.request
from ctypes import wintypes as w
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

PORT, INNER = 11556, 11557
HOME = Path(os.environ.get('HANGUL_ENGINE') or Path.home() / 'hangul-engine')
MODEL = 'translategemma:4b'
IDLE = float(os.environ.get('HANGUL_IDLE') or 300)
NEED_MB = 4900            # 모델이 쓰는 그래픽 메모리(약 4.6GB) + 여유

EXT = str(Path(__file__).resolve().parent.parent)   # 확장 번호는 폴더 주소에서 정해진다(크롬 규칙)
ORIGIN = 'chrome-extension://' + ''.join(chr(97 + int(c, 16)) for c in hashlib.sha256(EXT.encode('utf-16-le')).hexdigest()[:32])

PROMPT = ('You are a professional {n} ({c}) to Korean (ko) translator. Your goal is to accurately convey the meaning and nuances of the original {n} text '
          'while adhering to Korean grammar, vocabulary, and cultural sensitivities.\nProduce only the Korean translation, without any additional explanations '
          'or commentary. Please translate the following {n} text into Korean:\n\n\n{t}')

# ───── 게임을 하는 중인가 ─────
k32, u32 = ctypes.WinDLL('kernel32', use_last_error=True), ctypes.WinDLL('user32')
k32.OpenProcess.restype = k32.CreateJobObjectW.restype = w.HANDLE
k32.OpenProcess.argtypes = [w.DWORD, w.BOOL, w.DWORD]
k32.CloseHandle.argtypes = [w.HANDLE]
k32.QueryFullProcessImageNameW.argtypes = [w.HANDLE, w.DWORD, w.LPWSTR, ctypes.POINTER(w.DWORD)]
k32.AssignProcessToJobObject.argtypes = [w.HANDLE, w.HANDLE]
k32.SetInformationJobObject.argtypes = [w.HANDLE, ctypes.c_int, ctypes.c_void_p, w.DWORD]
u32.GetForegroundWindow.restype = u32.MonitorFromWindow.restype = ctypes.c_void_p
u32.GetWindowThreadProcessId.argtypes = [ctypes.c_void_p, ctypes.POINTER(w.DWORD)]
u32.GetWindowRect.argtypes = [ctypes.c_void_p, ctypes.POINTER(w.RECT)]
u32.MonitorFromWindow.argtypes = [ctypes.c_void_p, w.DWORD]
u32.GetMonitorInfoW.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
u32.SetProcessDPIAware()

GAME = re.compile(r'\\steamapps\\common\\(?!wallpaper_engine|steamworks|steamvr)|\\epic games\\(?!launcher|directxredist)|\\xboxgames\\|\\riot games\\(?!riot client)', re.I)
NOT_GAME = re.compile(r'\\(chrome|msedge|firefox|whale|aside|explorer|lockapp|searchhost|shellexperiencehost|applicationframehost|powerpnt|potplayer\w*|vlc|claude|notch[\w-]*)\.exe$', re.I)

def path_of(pid):
    h = k32.OpenProcess(0x1000, False, pid)
    if not h: return ''
    try:
        b, n = ctypes.create_unicode_buffer(1024), w.DWORD(1024)
        return b.value if k32.QueryFullProcessImageNameW(h, 0, b, ctypes.byref(n)) else ''
    finally: k32.CloseHandle(h)

class MONITORINFO(ctypes.Structure): _fields_ = [('size', w.DWORD), ('all', w.RECT), ('work', w.RECT), ('flags', w.DWORD)]

def game():
    """게임으로 보이는 프로그램의 주소. 없으면 ''"""
    ids, got = (w.DWORD * 4096)(), w.DWORD()
    k32.K32EnumProcesses(ids, ctypes.sizeof(ids), ctypes.byref(got))
    for pid in ids[:got.value // 4]:
        p = path_of(pid)
        if GAME.search(p): return p
    win = u32.GetForegroundWindow()
    if not win: return ''
    pid, r, m = w.DWORD(), w.RECT(), MONITORINFO(size=ctypes.sizeof(MONITORINFO))
    u32.GetWindowThreadProcessId(win, ctypes.byref(pid)); u32.GetWindowRect(win, ctypes.byref(r))
    u32.GetMonitorInfoW(u32.MonitorFromWindow(win, 2), ctypes.byref(m))
    full = r.left <= m.all.left and r.top <= m.all.top and r.right >= m.all.right and r.bottom >= m.all.bottom
    style = u32.GetWindowLongW(ctypes.c_void_p(win), -16)
    p = path_of(pid.value)
    return p if full and not style & 0x00C00000 and p and not NOT_GAME.search(p) else ''   # 제목 줄 없이 화면을 꽉 채운 창

def free_mb():
    try:
        o = subprocess.run(['nvidia-smi', '--query-gpu=memory.free', '--format=csv,noheader,nounits'], capture_output=True, text=True, timeout=10, creationflags=0x08000000).stdout
        return int(o.split()[0])
    except Exception: return 0

# ───── 올라마 켜고 끄기 ─────
def make_job():
    """문지기가 죽으면 올라마도 같이 끝나게 묶는다"""
    class BASIC(ctypes.Structure): _fields_ = [('a', ctypes.c_int64 * 2), ('flags', w.DWORD), ('b', ctypes.c_size_t * 2), ('c', w.DWORD), ('d', ctypes.c_size_t), ('e', w.DWORD * 2)]
    class EXTENDED(ctypes.Structure): _fields_ = [('basic', BASIC), ('io', ctypes.c_uint64 * 6), ('mem', ctypes.c_size_t * 4)]
    j, i = k32.CreateJobObjectW(None, None), EXTENDED()
    i.basic.flags = 0x2000
    if not k32.SetInformationJobObject(j, 9, ctypes.byref(i), ctypes.sizeof(i)): raise ctypes.WinError(ctypes.get_last_error())
    return j

class Rest(Exception): pass

lock, proc, job = threading.Lock(), None, None
state = {'why': '', 'last': 0, 'used': 0, 'busy': 0}

def call(path, body, timeout):
    r = urllib.request.Request(f'http://127.0.0.1:{INNER}{path}', json.dumps(body).encode(), {'Content-Type': 'application/json'})
    return json.load(urllib.request.urlopen(r, timeout=timeout))

def ensure():
    global proc, job
    with lock:
        if state['why'] == 'game': raise Rest('game')
        if proc and proc.poll() is None: return
        if free_mb() < NEED_MB: state['why'] = 'memory'; raise Rest('memory')
        state['why'] = 'loading'
        env = {**os.environ, 'OLLAMA_HOST': f'127.0.0.1:{INNER}', 'OLLAMA_MODELS': str(HOME / 'om'), 'OLLAMA_NUM_PARALLEL': '4', 'OLLAMA_MAX_LOADED_MODELS': '1',
               'OLLAMA_NO_CLOUD': '1', 'OLLAMA_CONTEXT_LENGTH': '2048', 'OLLAMA_KEEP_ALIVE': '-1', 'OLLAMA_ORIGINS': ORIGIN}
        env.pop('OLLAMA_DEBUG', None)
        try:
            job = job or make_job()
            proc = subprocess.Popen([str(HOME / 'ollama' / 'ollama.exe'), 'serve'], env=env, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, creationflags=0x08000000)
            if not k32.AssignProcessToJobObject(job, int(proc._handle)): raise ctypes.WinError(ctypes.get_last_error())
            for _ in range(100):
                try: urllib.request.urlopen(f'http://127.0.0.1:{INNER}/', timeout=1); break
                except OSError: time.sleep(0.2)
            call('/api/generate', {'model': MODEL, 'options': {'num_ctx': 2048}}, 180)   # 모델 올리기
            state['why'] = ''
        except Exception:
            stop('error' if state['why'] != 'game' else 'game'); raise Rest(state['why'])

def stop(why):
    global proc
    p, proc = proc, None
    state['why'] = why
    if p and p.poll() is None:
        subprocess.run(['taskkill', '/T', '/F', '/PID', str(p.pid)], capture_output=True, creationflags=0x08000000)   # 내가 켠 것만

def watch():
    while True:
        try:
            g = game()
            if g and state['why'] != 'game': stop('game')
            elif not g and state['why'] == 'game': state['why'] = ''
            elif proc and not state['busy'] and state['why'] == '' and time.time() - state['used'] > IDLE: stop('')
        except Exception as e: state['watch'] = type(e).__name__
        time.sleep(3)

def translate(q):
    t, c, n = q['text'], q['lang'], q['name']
    if not (isinstance(t, str) and 0 < len(t) <= 2500 and re.fullmatch(r'[A-Za-z-]{2,10}', c) and re.fullmatch(r'[A-Za-z ()]{2,40}', n)): raise ValueError
    state['used'] = time.time(); state['busy'] += 1
    try:
        ensure()
        d = call('/api/generate', {'model': MODEL, 'prompt': PROMPT.format(n=n, c=c, t=t), 'stream': False, 'options': {'temperature': 0, 'num_ctx': 2048, 'num_predict': 500}}, 60)
        state['last'] = time.time()
        return {'ko': d['response'].strip(), 'cut': d.get('done_reason') != 'stop'}
    except OSError: raise Rest(state['why'] or 'error')
    finally: state['busy'] -= 1; state['used'] = time.time()

class Door(BaseHTTPRequestHandler):
    protocol_version, timeout = 'HTTP/1.1', 120
    def log_message(self, *a): pass
    def say(self, code, body):
        b = json.dumps(body).encode()
        self.send_response(code); self.send_header('Content-Type', 'application/json'); self.send_header('Content-Length', str(len(b)))
        if self.close_connection: self.send_header('Connection', 'close')
        self.end_headers(); self.wfile.write(b)
    def do_POST(self):
        n = int(self.headers.get('Content-Length') or 0)
        raw = self.rfile.read(max(0, min(n, 20000)))
        if self.headers.get('Origin') != ORIGIN or self.headers.get('Host') != f'127.0.0.1:{PORT}' or not 0 <= n <= 20000:
            self.close_connection = True; return self.say(403, {'err': 'no'})
        try:
            if self.path == '/status': return self.say(200, {'on': bool(proc), 'why': state['why'], 'last': state['last'], 'ready': (HOME / 'om').is_dir()})
            if self.path == '/tr': return self.say(200, translate(json.loads(raw)))
            self.say(404, {'err': 'no'})
        except Rest as e: self.say(503, {'rest': str(e)})
        except (ValueError, KeyError, TypeError): self.say(400, {'err': 'bad'})

class Server(ThreadingHTTPServer):
    allow_reuse_address, daemon_threads = False, True      # 둘이 같이 뜨지 않게
    def handle_error(self, *a): pass                       # 답하는 사이 크롬이 닫힌 것

if __name__ == '__main__':
    if '--who' in sys.argv: print(ORIGIN, '\n게임:', game() or '없음', '\n남은 그래픽 메모리', free_mb()); sys.exit()
    s = Server(('127.0.0.1', PORT), Door)
    threading.Thread(target=watch, daemon=True).start()
    s.serve_forever()
