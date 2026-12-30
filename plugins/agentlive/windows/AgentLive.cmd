@echo off
setlocal
title AgentLive
pushd "%~dp0" || exit /b 1
set "NODE_OPTIONS="
set "NODE_PATH="
if not exist "runtime\node.exe" goto incomplete
if not exist "build\server.js" goto incomplete
if not exist "dist\index.html" goto incomplete
if not exist "%SystemRoot%\System32\OpenSSH\ssh.exe" echo [!] Install the Windows OpenSSH Client optional feature before connecting.
echo AgentLive - keep this window open. Press Ctrl+C to stop.
"runtime\node.exe" "build\server.js" --open
if errorlevel 1 goto failed
popd
exit /b 0

:incomplete
echo Incomplete installation. Extract the entire ZIP to a local folder first.
goto failedEnd

:failed
echo AgentLive stopped. If port 4177 is busy, check whether another copy is already running.
:failedEnd
popd
pause
exit /b 1
