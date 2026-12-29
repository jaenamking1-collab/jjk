#!/data/data/com.termux/files/usr/bin/sh
# 갤럭시탭(Termux)에서 상시 실행. 1분마다 깨어 이 파일을 **다시 읽어** 돈다(exec) — 저장소에서 고친 내용이 탭에 손대지 않고 1분 안에 먹는다.
#  · 공지 중계(tiger_relay.py: TIGER·PLUS·RISE·IRP 기준가): 08~22시 한 시간마다, 평일 13~18시(공시가 몰리는 때)는 10분마다.
#    올린 사본은 relay-push.yml 이 서버에 바로 다시 읽힌다.
#  · 생존 표시 tab_alive.txt: 08~22시 한 시간마다(Code.gs tabWatch 가 매시 본다 — 멈춤·배터리, 2026-12-13 옮김).
#  · 숙소 가격 중계(hotel_relay.py): 07~23시 한 시간마다 네이버 호텔 가격을 노치 공유판에 올린다.
#  · 은경 전용 중계(ek_relay.py): 늘 떠 있게 한다(10초마다 workers/ek-relay 에 묻는다).
#  · 대신 열기(tab_fetch.py): 하루 종일 1분마다 'tab-fetch' 브랜치 요청을 본다(tools/tabget.py 와 짝).
# 시작: cd ~/jjk && nohup sh tools/tab_loop.sh >/dev/null 2>&1 &   (재부팅 뒤엔 Termux:Boot 가 tab_boot.sh 로 띄운다)
export TAB_LOOP_SELFEXEC=1
cd "$HOME/jjk" || exit 1
# 루프는 하나만: 부팅 스크립트와 손으로 띄운 것이 겹쳐도 둘째는 바로 끝난다(exec 로 다시 읽어도 $$ 는 그대로).
PIDF="$HOME/.tab_loop.pid"
old=$(cat "$PIDF" 2>/dev/null)
if [ -n "$old" ] && [ "$old" != "$$" ] && grep -q tab_loop "/proc/$old/cmdline" 2>/dev/null; then exit 0; fi
echo $$ > "$PIDF"
# 재부팅 뒤 자동 시작(Termux:Boot 앱이 ~/.termux/boot/ 안의 파일을 돌린다)
mkdir -p "$HOME/.termux/boot"
cmp -s tools/tab_boot.sh "$HOME/.termux/boot/jjk.sh" || { cp tools/tab_boot.sh "$HOME/.termux/boot/jjk.sh"; chmod +x "$HOME/.termux/boot/jjk.sh"; }
termux-wake-lock 2>/dev/null

now=$(date +%s); h=$(date +%H | sed 's/^0//'); dow=$(date +%u)
gap=3600
if [ "$dow" -le 5 ] && [ "$h" -ge 13 ] && [ "$h" -le 18 ]; then gap=600; fi
last=$(cat "$HOME/.tab_last_relay" 2>/dev/null || echo 0)
if [ "$h" -ge 8 ] && [ "$h" -le 22 ] && [ $((now - last)) -ge $((gap - 30)) ]; then
  echo "$now" > "$HOME/.tab_last_relay"
  git rebase --abort 2>/dev/null
  git fetch -q origin && git reset -q --hard origin/main
  python tools/tiger_relay.py
  lastA=$(cat "$HOME/.tab_last_alive" 2>/dev/null || echo 0)
  if [ $((now - lastA)) -ge 3570 ]; then
    echo "$now" > "$HOME/.tab_last_alive"
    # 배터리(2026-12-13): 이 탭 배터리는 부풀어 있다(11월 발견). 온도·충전 전압을 밖에서 보려고 붙인다 — Code.gs tabBatteryCheck 가 매시 읽어 이상하면 듀엣용 메일.
    #  전압은 '배터리 보호'가 살아 있으면 4.24V 이하에서 멈춘다(보호 꺼지면 4.3V↑). 못 읽으면 '배터리 ?' 로 남는다.
    B=/sys/class/power_supply/battery
    bt=$(cat $B/temp 2>/dev/null); bv=$(cat $B/voltage_now 2>/dev/null)
    if [ -n "$bt" ]; then bat="배터리 $(cat $B/capacity 2>/dev/null)% $((bt / 10)).$((bt % 10))도 $((${bv:-0} / 1000))mV"; else bat="배터리 ?"; fi
    # 맨 앞 16글자(시각)는 tiger_relay.py 가 읽는다 — 뒤에 붙이는 것만 바꿀 것
    boot=$( (cmd package list packages com.termux.boot 2>/dev/null || pm list packages com.termux.boot 2>/dev/null) | grep -q com.termux.boot && echo 있음 || echo 없음·모름)
    echo "$(date '+%Y-%m-%d %H:%M') 탭 중계 살아있음 · 자동시작앱 $boot · Termux ${TERMUX_APK_RELEASE:-?} · 숙소 $(cat "$HOME/.tab_hotel_status" 2>/dev/null || echo 아직) · 은경중계 $(cat "$HOME/.tab_ek_status" 2>/dev/null || echo 아직) · $bat" > tab_alive.txt
    git add tab_alive.txt
    git commit -qm "탭 중계 생존 표시"
    git pull -q --rebase --autostash
    git push -q
  fi
fi
lastH=$(cat "$HOME/.tab_last_hotel" 2>/dev/null || echo 0)
# 열쇠가 아직 없으면(자물쇠로 넘겨받는 중) 5분마다 다시 본다. 결과 문구가 바뀌면 생존 표시를 바로 올려 밖에서 보이게 한다.
hgap=3570; [ -f "$HOME/.notch-hotel-key" ] || hgap=270
# 실패가 있으면 한 시간 기다리지 않고 10분 뒤 다시(2026-12-29: 저녁 세 번 연속 실패로 가격이 3시간 비었다)
case "$(cat "$HOME/.tab_hotel_status" 2>/dev/null)" in *"실패0"*|"") ;; *"실패"*) hgap=570;; esac
if [ "$h" -ge 7 ] && [ "$h" -le 23 ] && [ $((now - lastH)) -ge $hgap ]; then
  prevH=$(cut -c7- "$HOME/.tab_hotel_status" 2>/dev/null)
  echo "$now" > "$HOME/.tab_last_hotel"
  python tools/hotel_relay.py
  if [ "$(cut -c7- "$HOME/.tab_hotel_status" 2>/dev/null)" != "$prevH" ]; then echo 0 > "$HOME/.tab_last_alive"; echo 0 > "$HOME/.tab_last_relay"; fi
fi
# 은경 전용 중계(ek_relay.py, 2026-12-18): 10초마다 Worker 에 할 일을 묻는다. 10분 돌고 끝나니 안 돌고 있으면 다시 띄운다.
ekp=$(cat "$HOME/.tab_ek.pid" 2>/dev/null)
if [ -z "$ekp" ] || ! grep -q ek_relay "/proc/$ekp/cmdline" 2>/dev/null; then
  nohup python tools/ek_relay.py >/dev/null 2>&1 &
  echo $! > "$HOME/.tab_ek.pid"
fi
python tools/tab_fetch.py
sleep 60
# 1분마다 다시 읽는 건 작업 폴더의 파일이다 — 최신 코드는 중계 때 받아 오고, 밤처럼 중계가 쉬는 때를 위해 10분마다 한 번 더 받는다.
if [ $(( $(date +%M | sed 's/^0//') % 10 )) -eq 0 ]; then git fetch -q origin && git reset -q --hard origin/main; fi
exec sh "$HOME/jjk/tools/tab_loop.sh"
