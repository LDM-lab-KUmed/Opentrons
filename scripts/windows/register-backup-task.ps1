<#
.SYNOPSIS
    Registers daily PostgreSQL backup (04:00 KST) in Windows Task Scheduler.
    Run in an elevated (Administrator) PowerShell window.

.EXAMPLE
    powershell -ExecutionPolicy Bypass -File C:\opentrons-automation\scripts\windows\register-backup-task.ps1 -BackupDir "$env:USERPROFILE\OneDrive\OpentronsBackups"
#>

[CmdletBinding()]
param(
    [string]$ProjectDir = "C:\opentrons-automation",
    [string]$BackupDir = "C:\opentrons-backups",
    [string]$RunAt = "04:00",
    [int]$RetentionDays = 14
)

$ErrorActionPreference = "Stop"

$scriptPath = Join-Path $ProjectDir "scripts\windows\backup-db.ps1"
if (-not (Test-Path $scriptPath)) {
    throw "Cannot find $scriptPath"
}

$taskName = "OpentronsDailyDbBackup"
$arg = "-NoProfile -ExecutionPolicy Bypass -File `"$scriptPath`" -ProjectDir `"$ProjectDir`" -BackupDir `"$BackupDir`" -RetentionDays $RetentionDays"

$action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument $arg
$trigger = New-ScheduledTaskTrigger -Daily -At $RunAt
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries

Register-ScheduledTask `
    -TaskName $taskName `
    -Action $action `
    -Trigger $trigger `
    -Settings $settings `
    -Description "Daily pg_dump backup with ${RetentionDays}-day rotation for Opentrons Flex central server." `
    -Force | Out-Null

Write-Host "Scheduled task '$taskName' registered (daily at $RunAt -> $BackupDir)." -ForegroundColor Green
