@echo off
title Murmur
cd /d "%~dp0"
echo Checking build tools...
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\setup-windows.ps1"
if errorlevel 1 goto end
where cargo >nul 2>nul || (echo. & echo Rust was just installed. Close this window and double-click "Start Murmur.bat" again. & goto end)

rem Load the Visual Studio C++ environment so libclang can find the C headers
set "VSWHERE=%ProgramFiles(x86)%\Microsoft Visual Studio\Installer\vswhere.exe"
for /f "usebackq delims=" %%i in (`"%VSWHERE%" -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath`) do set "VSDIR=%%i"
if defined VSDIR (call "%VSDIR%\VC\Auxiliary\Build\vcvars64.bat" >nul) else (echo Could not find Visual Studio C++ tools. & goto end)
set "LIBCLANG_PATH=C:\Program Files\LLVM\bin"
if "%MURMUR_BUNDLED_BINDINGS%"=="1" set "WHISPER_DONT_GENERATE_BINDINGS=1"


echo. & echo Starting Murmur. The first build takes several minutes...
call npm run tauri dev
:end
pause
