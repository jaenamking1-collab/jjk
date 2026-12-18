# 은경 전용 중계(집 탭, 2026-12-18). workers/ek-relay 와 짝.
# 10초마다 Worker 에 할 일을 물어, 있으면 국내망으로 받아 올린다. tab_loop.sh 가 1분마다 "안 돌고 있으면" 띄운다.
# 10분 돌고 스스로 끝난다 — 그래야 저장소에서 고친 코드가 다음 실행 때 먹는다.
# 열쇠: 탭에 이미 있는 숙소 중계 열쇠(~/.notch-hotel-key)를 그대로 쓴다(Worker 의 TAB_KEY 와 같다).
#   python tools/ek_relay.py [열쇠]   (PC 에서 시험할 때 열쇠를 주면 한 바퀴만 돈다)
import base64, json, os, sys, time, urllib.error, urllib.request
from datetime import datetime, timezone, timedelta

W = 'https://ek-relay.distributionjn.workers.dev'
KEYF = os.path.expanduser('~/.notch-hotel-key')
STATUS = os.path.expanduser('~/.tab_ek_status')
MAX = 10 * 1024 * 1024
UA = 'Mozilla/5.0 (Linux; Android 11) AppleWebKit/537.36 Chrome/120 Safari/537.36'
KST = timezone(timedelta(hours=9))


def call(path, key, body=None):
    req = urllib.request.Request(W + path, data=None if body is None else json.dumps(body).encode(),
                                 method='GET' if body is None else 'POST',
                                 headers={'x-key': key, 'content-type': 'application/json', 'user-agent': 'jjk-tab'})
    with urllib.request.urlopen(req, timeout=30) as r:
        return r.status, r.read()


def grab(job):
    h = {'User-Agent': UA}
    if job.get('referer'):
        h['Referer'] = job['referer']
    out = {}
    body = b''
    try:
        with urllib.request.urlopen(urllib.request.Request(job['url'], headers=h), timeout=40) as r:
            body = r.read(MAX + 1)
            out.update(status=r.status, type=r.headers.get('Content-Type', ''), final=r.geturl())
    except urllib.error.HTTPError as e:
        body = e.read(MAX + 1)
        out.update(status=e.code, type=e.headers.get('Content-Type', ''), final=job['url'])
    except Exception as e:
        out.update(status='오류', error=(type(e).__name__ + ' ' + str(e))[:300])
    if len(body) > MAX:
        body, out['cut'] = body[:MAX], '10MB 넘어 잘림'
    out['b64'] = base64.b64encode(body).decode()
    return out


def note(s):
    open(STATUS, 'w', encoding='utf-8').write(datetime.now(KST).strftime('%H:%M ') + s)


def main():
    once = len(sys.argv) > 1
    key = sys.argv[1] if once else (open(KEYF, encoding='utf-8').read().strip() if os.path.exists(KEYF) else '')
    if not key:
        note('열쇠없음')
        return
    end = time.time() + 600
    done = 0
    while True:
        try:
            st, raw = call('/tab/next', key)
            if st == 200:
                job = json.loads(raw)
                call('/tab/put?id=' + job['id'], key, grab(job))
                done += 1
                note(f'정상 {done}건')
                continue  # 밀린 게 있으면 바로 다음
            note(f'정상 {done}건' if done else '정상')
        except Exception as e:
            note('오류 ' + type(e).__name__)
        if once or time.time() > end:
            return
        time.sleep(10)


if __name__ == '__main__':
    main()
