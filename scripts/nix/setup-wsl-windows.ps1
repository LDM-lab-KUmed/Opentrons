<#
.SYNOPSIS
    One-time Windows host setup for Opentrons Flex Central Server using WSL 2 + Nix (NO Docker Desktop).
    Run in an elevated (Administrator) PowerShell window.

.EXAMPLE
    powershell -ExecutionPolicy Bypass -File .\scripts\nix\setup-wsl-windows.ps1 -InstallTailscale
#>

[CmdletBinding()]
param(
    [string]$WslDistro = "Ubuntu-24.04",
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

Assert-Administrator

Write-Host "=== Opentrons Flex Windows Host Setup (WSL 2 + Nix, No Docker) ===" -ForegroundColor Green

# 1. Configure .wslconfig with mirrored networking (shares Windows LAN/Flex/Tailscale directly!)
$wslConfigPath = Join-Path $env:USERPROFILE ".wslconfig"
$wslConfigContent = @"
[wsl2]
memory=$WslMemoryLimit
swap=2GB
networkingMode=mirrored
autoProxy=true
"@
Set-Content -Path $wslConfigPath -Value $wslConfigContent -Encoding UTF8
Write-Host "Wrote $wslConfigPath (memory=$WslMemoryLimit, networkingMode=mirrored)" -ForegroundColor Green

# 2. Install WSL 2 + Ubuntu-24.04 if not installed
Write-Host "==> Ensuring WSL 2 and $WslDistro are installed..." -ForegroundColor Cyan
wsl --set-default-version 2 2>$null
$existing = wsl -l -q 2>$null
if (-not ($existing -match [regex]::Escape($WslDistro))) {
    wsl --install -d $WslDistro
} else {
    Write-Host "$WslDistro is already installed." -ForegroundColor Yellow
}

# 3. Optional Tailscale on Windows host
if ($InstallTailscale) {
    Write-Host "==> Installing Tailscale..." -ForegroundColor Cyan
    winget install --id Tailscale.Tailscale --exact --source winget --accept-package-agreements --accept-source-agreements --silent
}

# 4. Prevent forced reboots during lab hours (08:00 - 22:00)
$wuPath = "HKLM:\SOFTWARE\Microsoft\WindowsUpdate\UX\Settings"
if (Test-Path $wuPath) {
    Set-ItemProperty -Path $wuPath -Name "ActiveHoursStart" -Value 8 -Type DWord -ErrorAction SilentlyContinue
    Set-ItemProperty -Path $wuPath -Name "ActiveHoursEnd" -Value 22 -Type DWord -ErrorAction SilentlyContinue
    Set-ItemProperty -Path $wuPath -Name "IsContinuousRestartEnabled" -Value 0 -Type DWord -ErrorAction SilentlyContinue
}

# 5. Open Windows Firewall TCP 3000 (Private network / Tailscale)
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

# 6. Create Windows Desktop manual Opentrons App fallback folder
$fallbackDir = Join-Path $env:USERPROFILE "Desktop\Opentrons_Manual_Protocols"
New-Item -ItemType Directory -Force -Path $fallbackDir | Out-Null

# 7. Register AtStartup scheduled task so WSL 2 + systemd boots automatically after reboot (even without GUI login!)
$taskName = "OpentronsWsl2AutoStart"
$action = New-ScheduledTaskAction -Execute "wsl.exe" -Argument "-d $WslDistro --exec /bin/sh -c `"sleep infinity`""
$trigger = New-ScheduledTaskTrigger -AtLogOn
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Days 0)
Register-ScheduledTask `
    -TaskName $taskName `
    -Action $action `
    -Trigger $trigger `
    -Settings $settings `
    -Description "Keep WSL 2 ($WslDistro) + Nix systemd services running for Opentrons Flex server." `
    -Force | Out-Null

Write-Host ""
Write-Host "=== Windows host setup complete! ===" -ForegroundColor Green
Write-Host "Next step: Open Ubuntu-24.04 (WSL 2) and run scripts/nix/install-in-wsl.sh (see docs/WINDOWS_NIX_SETUP.md)."
