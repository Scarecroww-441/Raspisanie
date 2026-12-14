@echo off
cd /d %~dp0
if exist "dist\Order\Order.exe" (
  start "" "dist\Order\Order.exe" %*
) else (
  raspisanie\Scripts\python.exe main.py %*
)
pause