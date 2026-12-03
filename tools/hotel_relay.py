# 노치 숙소 가격 중계(집 탭, tab_loop.sh 가 1시간마다 부른다. 2026-12-03).
# Cloudflare(해외)에서는 네이버 호텔 가격 주소가 500 으로 막힌다 → 탭이 국내망으로 받아 Worker 에 올린다.
# 무엇을 물을지는 Worker(/jobs)가 정한다. 탭은 받은 질의를 그대로 보내고 답을 그대로 올리기만 한다.
# 열쇠는 공개 저장소에 두지 않는다: ~/.notch-hotel-key. 없으면 이 탭의 GitHub 인증으로 비공개 기억 저장소에서 한 번 읽어 둔다.
#   python tools/hotel_relay.py [열쇠]   (열쇠를 주면 그것을 쓴다 — PC 에서 시험할 때)
import json, os, re, subprocess, sys, urllib.request, uuid

W = 'https://notch-hotel.distributionjn.workers.dev/'
KEYF = os.path.expanduser('~/.notch-hotel-key')
UA = 'Mozilla/5.0 (Windows NT 10.0) Chrome/131'  # 긴 브라우저 이름표(AppleWebKit…)나 휴대폰 이름표면 네이버가 500 을 낸다(2026-12-03 확인)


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
    if not tok:
        return None
    req = urllib.request.Request('https://api.github.com/repos/jaenamking1-collab/claude-memory/contents/notch/hotel-key.txt',
                                 headers={'Authorization': 'token ' + tok, 'Accept': 'application/vnd.github.raw', 'User-Agent': 'jjk-tab'})
    k = urllib.request.urlopen(req, timeout=30).read().decode().strip()
    fd = os.open(KEYF, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, 'w') as f:
        f.write(k)
    return k


def call(url, body=None, headers=None):
    req = urllib.request.Request(url, data=None if body is None else json.dumps(body).encode(), method='GET' if body is None else 'POST',
                                 headers={'content-type': 'application/json', 'user-agent': 'notch-cat', **(headers or {})})
    return json.loads(urllib.request.urlopen(req, timeout=40).read())


def main():
    try:
        k = sys.argv[1] if len(sys.argv) > 1 else key()
    except Exception as e:
        print('숙소 중계: 열쇠를 못 읽음', e, file=sys.stderr)
        return '열쇠오류 ' + type(e).__name__
    if not k:
        print('숙소 중계: 열쇠 없음', file=sys.stderr)
        return '열쇠없음'
    base = W + k + '/'
    try:
        jobs = call(base + 'jobs')
    except Exception as e:
        return '공유판오류 ' + type(e).__name__
    ok = bad = 0
    for job in jobs:
        if not job.get('url', '').startswith('https://hermes-hotel-svc-api.naver.com/'):
            continue  # Worker 가 엉뚱한 곳을 시키면 따르지 않는다
        try:
            data = call(job['url'], job['body'], {'user-agent': UA, 'cookie': 'sessionId=' + str(uuid.uuid4()),
                                                  'origin': 'https://hotels.naver.com', 'referer': 'https://hotels.naver.com/'})
            r = call(base + 'naver', {'id': job['id'], 'vars': job['body']['variables'], 'data': data})
            n = len(((data.get('data') or {}).get('domesticHotelRates') or {}).get('rates') or [])
            print('숙소 중계', job['id'], n, '건', r, file=sys.stderr)
            ok += 1
        except Exception as e:
            print('숙소 중계 실패', job['id'], e, file=sys.stderr)
            bad += 1
    return f'성공{ok} 실패{bad}'


if __name__ == '__main__':
    # 결과 한 줄을 남겨 tab_loop.sh 가 생존 표시(tab_alive.txt)에 붙인다 — 밖에서 탭 중계가 도는지 보려고. 열쇠·주소는 넣지 않는다.
    st = main()
    with open(os.path.expanduser('~/.tab_hotel_status'), 'w', encoding='utf-8') as f:
        f.write(__import__('time').strftime('%H:%M ') + st)
