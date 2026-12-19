<#
.SYNOPSIS
    Daily PostgreSQL backup script for Opentrons central server with automatic N-day rotation.
    Point -BackupDir to a cloud-synced folder (e.g., OneDrive / Google Drive) for off-laptop safety.

.EXAMPLE
    powershell -ExecutionPolicy Bypass -File C:\opentrons-automation\scripts\windows\backup-db.ps1 -BackupDir "$env:USERPROFILE\OneDrive\OpentronsBackups"
#>

[CmdletBinding()]
param(
    [string]$ProjectDir = "C:\opentrons-automation",
    [string]$BackupDir = "C:\opentrons-backups",
    [int]$RetentionDays = 14
)

$ErrorActionPreference = "Stop"

# Read POSTGRES_USER / POSTGRES_DB from .env if present
$pgUser = "opentrons"
$pgDb = "opentrons"
$envFile = Join-Path $ProjectDir ".env"
if (Test-Path $envFile) {
    Get-Content $envFile | ForEach-Object {
        if ($_ -match '^\s*POSTGRES_USER\s*=\s*(.+?)\s*$') { $pgUser = $matches[1].Trim() }
        if ($_ -match '^\s*POSTGRES_DB\s*=\s*(.+?)\s*$')   { $pgDb   = $matches[1].Trim() }
    }
}

New-Item -ItemType Directory -Force -Path $BackupDir | Out-Null

$timestamp = Get-Date -Format "yyyyMMdd_HHmmss"
$outFile = Join-Path $BackupDir "opentrons_db_${timestamp}.sql"

Write-Host "==> Running pg_dump from Docker db container -> $outFile" -ForegroundColor Cyan
Push-Location $ProjectDir
try {
    docker compose exec -T db pg_dump -U $pgUser -d $pgDb --clean --if-exists > $outFile
    if ($LASTEXITCODE -ne 0 -or (Get-Item $outFile).Length -eq 0) {
        throw "pg_dump failed or produced an empty file."
    }
} finally {
    Pop-Location
}

# Compress to .zip to save space and remove raw .sql
$zipFile = "${outFile}.zip"
Compress-Archive -Path $outFile -DestinationPath $zipFile -Force
Remove-Item -Path $outFile -Force
Write-Host "Backup saved: $zipFile" -ForegroundColor Green

# Rotate backups older than RetentionDays
$cutoff = (Get-Date).AddDays(-$RetentionDays)
$oldFiles = Get-ChildItem -Path $BackupDir -Filter "opentrons_db_*.zip" | Where-Object { $_.LastWriteTime -lt $cutoff }
foreach ($f in $oldFiles) {
    Remove-Item -Path $f.FullName -Force
    Write-Host "Rotated old backup: $($f.Name)" -ForegroundColor Yellow
}
