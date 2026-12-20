@echo off
chcp 65001 >nul
title 아이패드 버튼판
cd /d "%~dp0"
rem 최신 화면·계산 파일 받기(main 일 때 앞감기만) → 떠 있는 버튼판 서버만 끄고 새로 띄운다(2026-12-20)
git -C "%~dp0..\.." pull -q --ff-only
powershell -NoProfile -Command "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*deck_server.py*' -and $_.ProcessId -ne $PID } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }"
timeout /t 2 >nul
python deck_server.py
pause
