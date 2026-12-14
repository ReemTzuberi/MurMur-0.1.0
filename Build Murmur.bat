@echo off
title Build Murmur
cd /d "%~dp0"
echo Checking build tools...
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\setup-windows.ps1"
if errorlevel 1 goto end
where cargo >nul 2>nul || (echo. & echo Rust was just installed. Close this window and run this file again. & goto end)

set "VSWHERE=%ProgramFiles(x86)%\Microsoft Visual Studio\Installer\vswhere.exe"
for /f "usebackq delims=" %%i in (`"%VSWHERE%" -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath`) do set "VSDIR=%%i"
if defined VSDIR (call "%VSDIR%\VC\Auxiliary\Build\vcvars64.bat" >nul) else (echo Could not find Visual Studio C++ tools. & goto end)
set "LIBCLANG_PATH=C:\Program Files\LLVM\bin"
if "%MURMUR_BUNDLED_BINDINGS%"=="1" set "WHISPER_DONT_GENERATE_BINDINGS=1"

echo. & echo Building the Murmur installer. This takes 10 to 20 minutes the first time...
powershell -NoProfile -ExecutionPolicy Bypass -Command "$env:CARGO_TERM_COLOR='never'; npm.cmd run tauri build 2>&1 | Tee-Object -FilePath build.log; exit $LASTEXITCODE"
if errorlevel 1 (echo. & echo The build failed. The full log is in build.log. Tell Claude it failed. & goto end)

set "SETUP="
for %%f in ("src-tauri\target\release\bundle\nsis\*-setup.exe") do set "SETUP=%%~ff"
if not defined SETUP (echo Installer not found. & goto end)
copy /y "%SETUP%" "%~dp0Murmur-Setup.exe" >nul
echo. & echo Done. The installer is saved as Murmur-Setup.exe in this folder. Opening it now...
start "" "%~dp0Murmur-Setup.exe"
:end
pause
