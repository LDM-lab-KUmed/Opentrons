<#
.SYNOPSIS
    One-time Windows 11/10 setup script for the Opentrons Flex central automation server.
    Run in an elevated (Administrator) PowerShell window.

.EXAMPLE
    powershell -ExecutionPolicy Bypass -File .\scripts\windows\setup-server.ps1
#>

[CmdletBinding()]
param(
    [string]$InstallDir = "C:\opentrons-automation",
    [string]$RepoUrl = "https://github.com/LDM-lab-KUmed/Opentrons.git",
    [string]$WslMemoryLimit = "4GB",
    [switch]$InstallTailscale
)

$ErrorActionPreference = "Stop"

function Assert-Administrator {
    $current = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = New-Object Security.Principal.WindowsPrincipal($current)
    if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
        throw "이 스크립트는 관리자 권한 PowerShell에서 실행해야 합니다."
    }
}

function Install-WingetPackage {
    param([string]$Id, [string]$Label)
    Write-Host "==> Checking / installing $Label ($Id)..." -ForegroundColor Cyan
    winget install --id $Id --exact --source winget --accept-package-agreements --accept-source-agreements --silent
}

Assert-Administrator

Write-Host "=== Opentrons Flex Windows Central Server 1-Time Setup ===" -ForegroundColor Green

# 1. Ensure WSL 2 is enabled
Write-Host "==> Ensuring WSL 2 is enabled..." -ForegroundColor Cyan
wsl --set-default-version 2 2>$null
if ($LASTEXITCODE -ne 0) {
    Write-Host "Installing WSL 2 (reboot may be required after this script)..." -ForegroundColor Yellow
    wsl --install --no-distribution
}

# 2. Configure .wslconfig memory cap so Docker Desktop never starves Windows
$wslConfigPath = Join-Path $env:USERPROFILE ".wslconfig"
$wslConfigContent = @"
[wsl2]
memory=$WslMemoryLimit
swap=2GB
localhostForwarding=true
"@
if (-not (Test-Path $wslConfigPath)) {
    Set-Content -Path $wslConfigPath -Value $wslConfigContent -Encoding UTF8
    Write-Host "Created $wslConfigPath (memory=$WslMemoryLimit)" -ForegroundColor Green
} else {
    Write-Host "$wslConfigPath already exists; leaving untouched." -ForegroundColor Yellow
}

# 3. Install Git, Docker Desktop, and optional Tailscale via winget
Install-WingetPackage -Id "Git.Git" -Label "Git for Windows"
Install-WingetPackage -Id "Docker.DockerDesktop" -Label "Docker Desktop"
if ($InstallTailscale) {
    Install-WingetPackage -Id "Tailscale.Tailscale" -Label "Tailscale VPN"
}

# 4. Prevent automatic forced reboots during active hours (08:00 ~ 22:00)
Write-Host "==> Configuring Windows Update active hours (08:00 - 22:00)..." -ForegroundColor Cyan
$wuPath = "HKLM:\SOFTWARE\Microsoft\WindowsUpdate\UX\Settings"
if (Test-Path $wuPath) {
    Set-ItemProperty -Path $wuPath -Name "ActiveHoursStart" -Value 8 -Type DWord -ErrorAction SilentlyContinue
    Set-ItemProperty -Path $wuPath -Name "ActiveHoursEnd" -Value 22 -Type DWord -ErrorAction SilentlyContinue
    Set-ItemProperty -Path $wuPath -Name "IsContinuousRestartEnabled" -Value 0 -Type DWord -ErrorAction SilentlyContinue
}

# 5. Open Windows Firewall TCP 3000 for Private network (lab router / Tailscale)
Write-Host "==> Adding Windows Firewall rule for Opentrons Dashboard (TCP 3000, Private)..." -ForegroundColor Cyan
$ruleName = "Opentrons Central Dashboard (TCP 3000)"
if (-not (Get-NetFirewallRule -DisplayName $ruleName -ErrorAction SilentlyContinue)) {
    New-NetFirewallRule `
        -DisplayName $ruleName `
        -Direction Inbound `
        -Action Allow `
        -Protocol TCP `
        -LocalPort 3000 `
        -Profile Private | Out-Null
}

# 6. Create manual Opentrons App fallback directory on Desktop
$fallbackDir = Join-Path $env:USERPROFILE "Desktop\Opentrons_Manual_Protocols"
New-Item -ItemType Directory -Force -Path $fallbackDir | Out-Null
Write-Host "Manual Opentrons App fallback folder ready: $fallbackDir" -ForegroundColor Green

# 7. Clone repository if not already cloned
if (-not (Test-Path $InstallDir)) {
    Write-Host "==> Cloning repository into $InstallDir..." -ForegroundColor Cyan
    git clone $RepoUrl $InstallDir
} else {
    Write-Host "$InstallDir already exists; skipping clone." -ForegroundColor Yellow
}

# 8. Create .env from .env.example if missing
$envFile = Join-Path $InstallDir ".env"
$envExample = Join-Path $InstallDir ".env.example"
if ((-not (Test-Path $envFile)) -and (Test-Path $envExample)) {
    Copy-Item $envExample $envFile
    Write-Host "Created $envFile from .env.example — edit ADMIN_PIN / ROBOT_URL before production use!" -ForegroundColor Yellow
}

Write-Host ""
Write-Host "=== Setup script completed! ===" -ForegroundColor Green
Write-Host "Next steps (see docs/WINDOWS_SERVER_SETUP.md):"
Write-Host "  1. Reboot if WSL 2 / Docker Desktop was newly installed."
Write-Host "  2. Launch Docker Desktop -> Settings -> General -> check 'Start Docker Desktop when you sign in to your computer'."
Write-Host "  3. Edit $envFile (set ADMIN_PIN, WEBHOOK_URL, etc.) and run: cd $InstallDir; docker compose up -d --build"
Write-Host "  4. Register GitHub Actions Self-hosted Runner as a Windows Service."
Write-Host "  5. Register daily DB backup task: .\scripts\windows\register-backup-task.ps1"
