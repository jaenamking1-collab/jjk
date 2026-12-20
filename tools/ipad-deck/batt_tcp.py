# 아이패드 배터리를 와이파이(lockdown 62078)로 읽는다. 인자: 아이패드 IP. 출력: 배터리 JSON 한 줄.
import asyncio, json, sys, inspect, plistlib
from pathlib import Path
from pymobiledevice3.lockdown import create_using_tcp
# 기기 번호는 저장소에 적지 않는다 — USB 로 짝지을 때 생긴 짝 기록 파일 이름에서 읽는다
REC = sorted(Path.home().joinpath(".pymobiledevice3").glob("*.plist"))[0]
UDID = REC.stem

async def main(ip):
    l = create_using_tcp(hostname=ip, identifier=UDID, autopair=True, pair_record=plistlib.loads(REC.read_bytes()))   # 이미 USB 로 짝지은 기록으로 인증(와이파이로 새로 짝짓지는 않는다)
    if inspect.isawaitable(l):
        l = await l
    v = l.get_value(domain="com.apple.mobile.battery")
    if inspect.isawaitable(v):
        v = await v
    print(json.dumps(v))

asyncio.run(main(sys.argv[1]))
