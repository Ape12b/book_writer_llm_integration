@echo off
if exist "%~dp0..\..\release\storysutra-windmill-preview\StorySutra Windmill.exe" (
  start "StorySutra Windmill Preview" "%~dp0..\..\release\storysutra-windmill-preview\StorySutra Windmill.exe"
  exit /b 0
)
if not exist "%~dp0..\..\node_modules\electron\dist\electron.exe" (
  echo The project Electron runtime is missing. Restore project dependencies first.
  pause
  exit /b 1
)
start "StorySutra Interactive Study" "%~dp0..\..\node_modules\electron\dist\electron.exe" "%~dp0desktop.cjs"
