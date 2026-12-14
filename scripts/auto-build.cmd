@echo off
setlocal
title Murmur update
cd /d "%~dp0.."
echo Building and installing the new Murmur. This window closes by itself when it's done.
echo.
set "VSWHERE=%ProgramFiles(x86)%\Microsoft Visual Studio\Installer\vswhere.exe"
for /f "usebackq delims=" %%i in (`"%VSWHERE%" -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath`) do set "VSDIR=%%i"
if not defined VSDIR (echo Could not find the Visual Studio C++ tools. Run "Build Murmur.bat" once. & echo FAILED> build-result.txt & pause & exit /b 1)
call "%VSDIR%\VC\Auxiliary\Build\vcvars64.bat" >nul
set "LIBCLANG_PATH=C:\Program Files\LLVM\bin"
if "%MURMUR_BUNDLED_BINDINGS%"=="1" set "WHISPER_DONT_GENERATE_BINDINGS=1"

powershell -NoProfile -ExecutionPolicy Bypass -Command "$env:CARGO_TERM_COLOR='never'; npm.cmd run tauri build 2>&1 | Tee-Object -FilePath build.log; exit $LASTEXITCODE"
if errorlevel 1 (echo. & echo The build failed. The log is in build.log. & echo FAILED> build-result.txt & pause & exit /b 1)

set "SETUP="
for %%f in ("src-tauri\target\release\bundle\nsis\*-setup.exe") do set "SETUP=%%~ff"
if not defined SETUP (echo Installer not found. & echo FAILED> build-result.txt & pause & exit /b 1)
copy /y "%SETUP%" "Murmur-Setup.exe" >nul

echo Installing...
taskkill /IM murmur.exe /F >nul 2>nul
timeout /t 2 /nobreak >nul
"Murmur-Setup.exe" /S
if errorlevel 1 (echo The installer reported a problem. & echo FAILED> build-result.txt & pause & exit /b 1)
start "" "%LOCALAPPDATA%\Murmur\murmur.exe"
echo OK> build-result.txt
echo Done. Murmur is updated and open again.
timeout /t 4 >nul
