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
    # 배터리 수명: 진단 서비스의 충전 칩 기록(새것 용량 대비 지금 최대 용량, 충전 횟수)
    try:
        from pymobiledevice3.services.diagnostics import DiagnosticsService
        dg = DiagnosticsService(l)
        r = dg.ioregistry(name="AppleARMPMUCharger")
        if inspect.isawaitable(r):
            r = await r
        if r and r.get("DesignCapacity"):
            v["health"] = round((r.get("AppleRawMaxCapacity") or r.get("MaxCapacity")) / r["DesignCapacity"] * 100)
            v["cycles"] = r.get("CycleCount")
            v["tempC"] = round((r.get("Temperature") or 0) / 100)
    except Exception:
        pass
    print(json.dumps(v))

asyncio.run(main(sys.argv[1]))
