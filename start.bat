@echo off
REM Descarga - Chrome extension (Manifest V3). Opens chrome://extensions and this folder.
REM In Chrome: turn on "Developer mode", press "Load unpacked" and pick the "extension" folder.
echo   First, registering the engine (needs Node.js 20 or later)...
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0extension\host\instalar.ps1"
start "" chrome "chrome://extensions"
start "" explorer "%~dp0extension"
echo.
echo   1. In chrome://extensions turn on Developer mode (top right).
echo   2. Press "Load unpacked" and select the extension folder that just opened.
echo   3. Click the Descarga icon in the toolbar.
echo.
pause
