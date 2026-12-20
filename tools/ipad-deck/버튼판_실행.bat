@echo off
chcp 65001 >nul
title 아이패드 버튼판
cd /d "%~dp0"
python deck_server.py
pause
