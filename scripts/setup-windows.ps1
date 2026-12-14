# One-time setup for building Murmur on Windows. Run in PowerShell:
#   powershell -ExecutionPolicy Bypass -File scripts\setup-windows.ps1
$ErrorActionPreference = "Stop"

function Have($cmd) { return [bool](Get-Command $cmd -ErrorAction SilentlyContinue) }
function Install-Pkg($id, $extra = @()) {
  Write-Host "Installing $id ..." -ForegroundColor Cyan
  winget.exe install --id $id -e --accept-package-agreements --accept-source-agreements @extra
}

if (-not (Have winget)) { throw "winget not found. Install 'App Installer' from the Microsoft Store, then rerun." }

# 1. C++ build tools (Tauri and whisper.cpp both need MSVC)
$vswhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
$hasMsvc = (Test-Path $vswhere) -and (& $vswhere -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath)
if (-not $hasMsvc) {
  Install-Pkg "Microsoft.VisualStudio.2022.BuildTools" @("--override", "--wait --passive --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended")
} else { Write-Host "MSVC build tools: ok" -ForegroundColor Green }

# 2. Rust
if (-not (Have cargo)) { Install-Pkg "Rustlang.Rustup"; Write-Host "Rust installed. Open a NEW terminal and rerun this script to continue." -ForegroundColor Yellow; exit 0 }
else { Write-Host "Rust: ok" -ForegroundColor Green }
rustup default stable-x86_64-pc-windows-msvc | Out-Null

# 3. CMake + LLVM (whisper-rs generates bindings with libclang and builds whisper.cpp with cmake)
if (-not (Have cmake)) { Install-Pkg "Kitware.CMake" } else { Write-Host "CMake: ok" -ForegroundColor Green }
$llvm = "C:\Program Files\LLVM\bin"
if (-not (Test-Path "$llvm\libclang.dll")) { Install-Pkg "LLVM.LLVM" } else { Write-Host "LLVM: ok" -ForegroundColor Green }
[Environment]::SetEnvironmentVariable("LIBCLANG_PATH", $llvm, "User")

# 4. Node
if (-not (Have npm)) { Install-Pkg "OpenJS.NodeJS.LTS"; Write-Host "Node installed. Open a NEW terminal and rerun this script." -ForegroundColor Yellow; exit 0 }
else { Write-Host "Node: ok" -ForegroundColor Green }

# 5. Project dependencies
Set-Location (Join-Path $PSScriptRoot "..")
npm install

Write-Host ""
Write-Host "All set." -ForegroundColor Green
Write-Host "Open a NEW terminal in this folder, then:"
Write-Host "  npm run tauri dev      # run Murmur (first build takes several minutes)"
Write-Host "  npm run tauri build    # make an installer in src-tauri\target\release\bundle\nsis"
