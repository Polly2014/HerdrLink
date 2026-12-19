@echo off
setlocal
cd /d "%~dp0" || goto failed
where node.exe >nul 2>&1 || (
  echo Node.js 20 or later is required on PATH.
  goto failed
)
node.exe -e "process.exit(Number(process.versions.node.split('.')[0]) >= 20 ? 0 : 1)" || (
  echo Please use Node.js 20 or later.
  goto failed
)
where herdr.exe >nul 2>&1 || (
  echo Herdr TUI is required. Run this as the same Windows user who runs Herdr.
  goto failed
)
node.exe doctor.js || goto failed
echo Keep this window open. Press Ctrl+C to stop HerdrLink.
node.exe server.js --open || goto failed
exit /b 0

:failed
echo HerdrLink could not start. Check the message above.
pause
exit /b 1
