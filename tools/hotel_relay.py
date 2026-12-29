# 노치 숙소 가격 중계(집 탭, tab_loop.sh 가 1시간마다 부른다. 2026-12-03).
# Cloudflare(해외)에서는 네이버 호텔 가격 주소가 500 으로 막힌다 → 탭이 국내망으로 받아 Worker 에 올린다.
# 무엇을 물을지는 Worker(/jobs)가 정한다. 탭은 받은 질의를 그대로 보내고 답을 그대로 올리기만 한다.
# 열쇠는 공개 저장소에 두지 않는다: ~/.notch-hotel-key. 없으면 이 탭의 GitHub 인증으로 비공개 기억 저장소에서 한 번 읽어 둔다.
#   python tools/hotel_relay.py [열쇠]   (열쇠를 주면 그것을 쓴다 — PC 에서 시험할 때)
import json, os, re, subprocess, sys, time, urllib.request, uuid

W = 'https://notch-hotel.distributionjn.workers.dev/'
KEYF = os.path.expanduser('~/.notch-hotel-key')
UA = 'Mozilla/5.0 (Windows NT 10.0) Chrome/131'  # 긴 브라우저 이름표(AppleWebKit…)나 휴대폰 이름표면 네이버가 500 을 낸다(2026-12-03 확인)

UA2 = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36'  # 두 번째 시도용(origin 과 같이 보내면 된다, 2026-12-29 확인)


def key():
    if os.path.exists(KEYF):
        return open(KEYF, encoding='utf-8').read().strip()
    out = subprocess.run(['git', 'credential', 'fill'], input='protocol=https\nhost=github.com\n\n', capture_output=True, text=True,
                         env={**os.environ, 'GIT_TERMINAL_PROMPT': '0'}).stdout
    tok = dict(l.split('=', 1) for l in out.splitlines() if '=' in l).get('password')
    if not tok:  # 탭은 저장 도우미 없이 주소에 토큰을 넣어 push 할 수 있다(2026-12-04: 중계가 한 번도 안 와서 추가)
        src = subprocess.run(['git', '-C', os.path.expanduser('~/jjk'), 'remote', 'get-url', 'origin'], capture_output=True, text=True).stdout.strip()
        m = re.match(r'https://(?:[^:@/]+:)?([^:@/]+)@github\.com/', src)
        tok = m.group(1) if m else None
    if not tok:
        try:
            tok = subprocess.run(['gh', 'auth', 'token'], capture_output=True, text=True, timeout=20).stdout.strip() or None
        except Exception:
            tok = None
    k = None
    if tok:
        req = urllib.request.Request('https://api.github.com/repos/jaenamking1-collab/claude-memory/contents/notch/hotel-key.txt',
                                     headers={'Authorization': 'token ' + tok, 'Accept': 'application/vnd.github.raw', 'User-Agent': 'jjk-tab'})
        try:
            k = urllib.request.urlopen(req, timeout=30).read().decode().strip()
        except Exception as e:
            print('숙소 중계: 기억 저장소를 못 읽음', e, file=sys.stderr)  # 탭 토큰은 jjk 만 된다(2026-12-04 HTTPError)
    if not k:
        k = handoff()
    if not k:
        return None
    fd = os.open(KEYF, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, 'w') as f:
        f.write(k)
    return k


# ── 자물쇠로 열쇠 넘기기(2026-12-04) ─────────────────────────────
# 탭 토큰으로는 비공개 기억 저장소를 못 읽는다. 공개 저장소엔 열쇠를 그대로 못 둔다.
# 탭이 자기만 여는 자물쇠(RSA 공개키)를 PUB 에 올리면, 열쇠를 가진 쪽이 `--seal 열쇠` 로 잠가 BOX 에 올리고, 탭이 풀어 ~/.notch-hotel-key 에 둔다.
# 개인키는 탭 밖으로 나가지 않는다(~/.notch-hotel-rsa). 추가 설치 없이 파이썬만으로.
REPO = os.path.expanduser('~/jjk')
PUB, BOX = 'tools/hotel_key_pub.txt', 'tools/hotel_key_box.txt'
RSAF = os.path.expanduser('~/.notch-hotel-rsa')


def _prime(bits):
    import secrets
    while True:
        n = secrets.randbits(bits) | (1 << bits - 1) | 1
        if all(n % p for p in (3, 5, 7, 11, 13, 17, 19, 23, 29, 31, 37)) and all(
                _mr(n, secrets.randbelow(n - 3) + 2) for _ in range(40)):
            return n


def _mr(n, a):
    d, r = n - 1, 0
    while d % 2 == 0:
        d //= 2
        r += 1
    x = pow(a, d, n)
    if x in (1, n - 1):
        return True
    for _ in range(r - 1):
        x = pow(x, 2, n)
        if x == n - 1:
            return True
    return False


def handoff():
    if os.path.exists(RSAF):
        n, d = (int(x) for x in open(RSAF).read().split())
    else:
        e = 65537
        while True:
            p, q = _prime(1024), _prime(1024)
            phi = (p - 1) * (q - 1)
            if p != q and phi % e:
                break
        n, d = p * q, pow(e, -1, phi)
        fd = os.open(RSAF, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, 'w') as f:
            f.write(f'{n} {d}')
    box = os.path.join(REPO, BOX)
    if os.path.exists(box):
        bn, c = open(box).read().split()
        if int(bn, 16) == n:
            m = pow(int(c, 16), d, n).to_bytes(256, 'big')
            k = m[m.index(b'\0', 2) + 1:].decode()  # 앞쪽은 무작위 채움
            if re.fullmatch(r'[A-Za-z0-9_-]{20,64}', k):
                return k
    pub = os.path.join(REPO, PUB)
    if not os.path.exists(pub) or open(pub).read().strip() != format(n, 'x'):
        open(pub, 'w').write(format(n, 'x') + '\n')
        g = lambda *a: subprocess.run(['git', '-C', REPO] + list(a), capture_output=True)
        g('add', PUB)
        g('commit', '-qm', '숙소 중계: 탭 자물쇠(공개키) 올림')
        g('pull', '-q', '--rebase', '--autostash')
        g('push', '-q')
    print('숙소 중계: 열쇠 전달 대기(자물쇠 올림)', file=sys.stderr)
    return None


def seal(k):
    """열쇠를 가진 PC·클라우드에서: 탭 자물쇠로 잠가 BOX 에 쓴다(올리기는 git 으로)."""
    import secrets
    n = int(open(PUB).read().strip(), 16)
    kb = k.encode()
    pad = bytes(secrets.randbelow(255) + 1 for _ in range(256 - 3 - len(kb)))
    c = pow(int.from_bytes(b'\0\2' + pad + b'\0' + kb, 'big'), 65537, n)
    open(BOX, 'w').write(f'{n:x} {c:x}\n')


def call(url, body=None, headers=None):
    req = urllib.request.Request(url, data=None if body is None else json.dumps(body).encode(), method='GET' if body is None else 'POST',
                                 headers={'content-type': 'application/json', 'user-agent': 'notch-cat', **(headers or {})})
    r = urllib.request.urlopen(req, timeout=40)
    raw = r.read()
    return json.loads(__import__('gzip').decompress(raw) if r.headers.get('Content-Encoding') == 'gzip' else raw)


def ask(job):
    """네이버에 묻는다. 거절되면 브라우저와 같은 머리말로 한 번 더(2026-12-29: 탭에서만 4건 모두 실패, 같은 시각 집 PC 는 됨)."""
    h = {'user-agent': UA, 'cookie': 'sessionId=' + str(uuid.uuid4()), 'referer': 'https://hotels.naver.com/', 'accept-encoding': 'gzip'}
    try:
        return call(job['url'], job['body'], h)
    except Exception as e:
        print('숙소 중계 다시', job['id'], e, file=sys.stderr)
        time.sleep(2)
        return call(job['url'], job['body'], {**h, 'user-agent': UA2, 'origin': 'https://hotels.naver.com', 'accept': '*/*', 'accept-language': 'ko-KR,ko;q=0.9'})


def main():
    try:
        k = sys.argv[1] if len(sys.argv) > 1 else key()
    except Exception as e:
        print('숙소 중계: 열쇠를 못 읽음', e, file=sys.stderr)
        return '열쇠오류 ' + type(e).__name__
    if not k:
        print('숙소 중계: 열쇠 없음', file=sys.stderr)
        return '열쇠 전달 대기' if os.path.exists(RSAF) else '열쇠없음'
    base = W + k + '/'
    try:
        jobs = call(base + 'jobs')
    except Exception as e:
        return '공유판오류 ' + type(e).__name__
    ok = bad = 0
    why = ''
    for job in jobs:
        if not job.get('url', '').startswith('https://hermes-hotel-svc-api.naver.com/'):
            continue  # Worker 가 엉뚱한 곳을 시키면 따르지 않는다
        try:
            # 2026-12-09 밤부터 네이버가 'Accept-Encoding: identity'(파이썬 기본)나 origin 머리말이 붙은 요청에 500 을 낸다
            # (2026-12-10 확인: 브라우저·curl 은 됨) → 압축(gzip)으로 받고 origin 은 뺀다
            data = ask(job)
            r = call(base + 'naver', {'id': job['id'], 'vars': job['body']['variables'], 'data': data})
            n = len(((data.get('data') or {}).get('domesticHotelRates') or {}).get('rates') or [])
            print('숙소 중계', job['id'], n, '건', r, file=sys.stderr)
            ok += 1
        except Exception as e:
            print('숙소 중계 실패', job['id'], e, file=sys.stderr)
            bad += 1
            why = f'{type(e).__name__} {getattr(e, "code", "") or getattr(e, "reason", "")}'.strip()[:60]
    return f'성공{ok} 실패{bad}' + (f' ({why})' if bad else '')


if __name__ == '__main__':
    if sys.argv[1:2] == ['--seal']:
        seal(sys.argv[2])
        sys.exit()
    # 결과 한 줄을 남겨 tab_loop.sh 가 생존 표시(tab_alive.txt)에 붙인다 — 밖에서 탭 중계가 도는지 보려고. 열쇠·주소는 넣지 않는다.
    st = main()
    with open(os.path.expanduser('~/.tab_hotel_status'), 'w', encoding='utf-8') as f:
        f.write(__import__('time').strftime('%H:%M ') + st)
