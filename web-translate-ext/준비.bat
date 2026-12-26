@echo off
rem [ENCODING] 이 파일은 CP949 로 저장한다. UTF-8 로 바꾸면 한글이 깨진다.
rem 그림 글자 읽기에 필요한 큰 파일을 공식 주소에서 받아 지문(SHA-256)을 대조한다.
rem 지문이 다르면 쓰지 않고 지운다. 이미 맞는 파일은 다시 받지 않는다.
setlocal
title 모두 한글 준비
cd /d "%~dp0"
if not exist lib md lib
if not exist models md models
set "FAIL="
set "ORT=https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist"
set "HF=https://huggingface.co/PaddlePaddle"

echo.
echo   모두 한글: 그림 글자 읽기 파일을 준비합니다 (약 46MB).
echo.
call :get lib\ort.wasm.min.mjs "%ORT%/ort.wasm.min.mjs" c21d9c326d453a4a61398270c804d5979e118540597cb0c07f7b3d64e6098234
call :get lib\ort-wasm-simd-threaded.mjs "%ORT%/ort-wasm-simd-threaded.mjs" 30ed0b5cd1182ede931fea448afb567d4dc705ec957af09f108a2be5f770dac3
call :get lib\ort-wasm-simd-threaded.wasm "%ORT%/ort-wasm-simd-threaded.wasm" 4b884c203b0fa48d057be3332c65513ff85aa3c5bddd6946acc0fab7ecda001d
call :get models\det-small.onnx "%HF%/PP-OCRv6_small_det_onnx/resolve/28fe5895c24fd108c19eb3e8479f4ab385fbfc62/inference.onnx" d73e0058b7a8086bbd57f3d10b8bcd4ff95363f67e06e2762b5e814fe9c9410e
call :get models\rec-small.onnx "%HF%/PP-OCRv6_small_rec_onnx/resolve/b8f84f0b80c529de40b4fbb3544b84fa7233a513/inference.onnx" 5435fd747c9e0efe15a96d0b378d5bd157e9492ed8fd80edf08f30d02fa24634
if not exist models\chars-small.json (
  echo   [없음] models\chars-small.json - jjk 폴더를 최신으로 받아 주세요.
  set "FAIL=1"
)

echo.
if defined FAIL (
  echo   준비하지 못한 파일이 있습니다. 인터넷을 확인하고 이 파일을 다시 실행해 주세요.
  echo   그대로 두어도 글은 번역되고, 그림 글자만 안 됩니다.
  echo.
  pause
  exit /b 1
)
echo   준비가 끝났습니다. 이제 크롬에서:
echo.
echo   1. 주소창에 chrome://extensions
echo   2. 오른쪽 위 개발자 모드 켜기
echo   3. '압축해제된 확장 프로그램을 로드합니다' 를 누르고 아래 폴더 고르기
echo      %CD%
echo   4. 새로 뜨는 화면에서 주황 단추를 차례로 누르기
echo.
echo   이미 불러오셨으면 확장 화면에서 새로고침 단추만 누르시면 됩니다.
echo.
pause
exit /b 0

:get
call :check "%~1" %3
if not errorlevel 1 (
  echo   [있음] %~1
  exit /b 0
)
echo   [받는 중] %~1
curl.exe -fL --retry 2 --connect-timeout 20 --ssl-revoke-best-effort -# -o "%~1.tmp" "%~2"
if errorlevel 1 (
  echo   [실패] %~1 을 받지 못했습니다.
  if exist "%~1.tmp" del "%~1.tmp"
  set "FAIL=1"
  exit /b 1
)
call :check "%~1.tmp" %3
if errorlevel 1 (
  echo   [중단] %~1 의 지문이 다릅니다. 쓰지 않고 지웠습니다.
  del "%~1.tmp"
  set "FAIL=1"
  exit /b 1
)
move /y "%~1.tmp" "%~1" >nul
exit /b 0

:check
if not exist "%~1" exit /b 1
certutil -hashfile "%~1" SHA256 | findstr /i /x "%~2" >nul
exit /b %errorlevel%
