@echo off
chcp 65001 > nul
REM 창이 절대 바로 닫히지 않도록 cmd /k 로 자기 자신을 다시 실행
if not defined ERNOW_INNER (
  set ERNOW_INNER=1
  cmd /k "%~f0"
  exit /b
)
cd /d "%~dp0"
title 지금 응급실 - 배포

echo.
echo ==========================================
echo    지금 응급실 - Cloudflare 배포
echo ==========================================
echo.

REM ---- Node.js 확인 ----
where node > nul 2>&1
if errorlevel 1 goto NO_NODE
for /f "delims=" %%v in ('node -v') do echo [OK] Node.js %%v

REM ---- 1. wrangler 설치 ----
where wrangler > nul 2>&1
if not errorlevel 1 goto HAVE_WRANGLER
echo.
echo [1/5] 배포 도구 wrangler 설치 중 - 1~2분 걸려요
call npm i -g wrangler
if errorlevel 1 goto FAIL
goto LOGIN
:HAVE_WRANGLER
echo [1/5] wrangler 이미 설치됨

REM ---- 2. Cloudflare 로그인 ----
:LOGIN
echo.
echo [2/5] Cloudflare 로그인 확인
call wrangler whoami 2>&1 | findstr /i /c:"not authenticated" /c:"not logged in" > nul
if errorlevel 1 goto LOGGED_IN
echo.
echo       ★ 곧 브라우저 창이 열립니다 - 안 보이면 작업표시줄을 확인하세요
echo       ★ Cloudflare에 로그인한 뒤 Allow 버튼을 눌러주세요
echo       ★ 몇 분 안에 누르지 않으면 시간 초과됩니다
echo       계정이 없다면 먼저 https://dash.cloudflare.com/sign-up 에서
echo       가입을 끝낸 뒤 이 창에서 아무 키나 누르세요.
echo.
pause
call wrangler login
if errorlevel 1 goto FAIL
goto DEPLOY
:LOGGED_IN
echo       이미 로그인되어 있음

REM ---- 3. 배포 - 서버를 먼저 만든다 ----
:DEPLOY
echo.
echo [3/5] 배포 중...
call wrangler deploy
if errorlevel 1 goto FAIL

REM ---- 4. 인증키 등록 - 서버가 생긴 뒤에 ----
:KEY
echo.
echo [4/5] 공공데이터포털 인증키 등록
if exist ".key_done" goto KEY_DONE
echo.
echo       1. 공공데이터포털 - 마이페이지 - 활용신청 상세로 가서
echo       2. "일반 인증키" 를 복사 - %%2B 가 붙은 형태여도 그대로 OK
echo          키 길이는 90~100자 정도
echo       3. 아래에 마우스 오른쪽 클릭 한 번 = 붙여넣기 한 번, 그리고 Enter
echo          별표가 수백 개 찍히면 잘못 붙여넣은 것 - 창을 닫고 다시 실행
echo.
call wrangler secret put SERVICE_KEY
if errorlevel 1 goto FAIL
echo done> ".key_done"
goto ADMIN
:KEY_DONE
echo       이미 등록됨 - 다시 등록하려면 이 폴더의 .key_done 파일을 지우고 재실행

REM ---- 5. 관리자 비밀번호 등록 ----
:ADMIN
echo.
echo [5/5] 관리자 화면 비밀번호 등록
if exist ".admin_done" goto ADMIN_DONE
echo.
echo       관리자 화면 - 주소 끝에 /admin - 에 들어갈 때 쓸 비밀번호를 정해서
echo       아래에 입력하고 Enter. 12자 이상, 다른 곳에서 안 쓰는 것으로.
echo       입력한 글자는 화면에 별표로만 보입니다.
echo.
call wrangler secret put ADMIN_PASSWORD
if errorlevel 1 goto FAIL
echo done> ".admin_done"
goto FINISH
:ADMIN_DONE
echo       이미 등록됨 - 바꾸려면 이 폴더의 .admin_done 파일을 지우고 재실행

:FINISH
echo.
echo ==========================================
echo    완료!
echo    [3/5] 단계에 나온 https://er-now.xxxx.workers.dev 주소를
echo    폰에서 열어보세요. 헤더에 "실시간"이 뜨면 성공.
echo    관리자 화면: 그 주소 끝에 /admin 을 붙여서 열기
echo ==========================================
echo.
echo 이 창은 닫아도 됩니다.
goto :eof

:NO_NODE
echo [X] Node.js가 설치되어 있지 않습니다.
echo     https://nodejs.org 에서 LTS 버전을 설치한 뒤 이 파일을 다시 실행하세요.
goto :eof

:FAIL
echo.
echo [X] 실패했습니다. 이 창의 메시지를 복사해서 Claude에게 보여주세요.
goto :eof
