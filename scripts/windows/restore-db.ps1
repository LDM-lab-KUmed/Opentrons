<#
.SYNOPSIS
    Restore a PostgreSQL backup (.zip or .sql) into the Docker db container.
    Use for the 1-time Stage 3 restore rehearsal or disaster recovery.

.EXAMPLE
    powershell -ExecutionPolicy Bypass -File C:\opentrons-automation\scripts\windows\restore-db.ps1 -BackupFile "C:\opentrons-backups\opentrons_db_20261219_040000.sql.zip"
#>

[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$BackupFile,
    [string]$ProjectDir = "C:\opentrons-automation"
)

$ErrorActionPreference = "Stop"

if (-not (Test-Path $BackupFile)) {
    throw "Backup file not found: $BackupFile"
}

$pgUser = "opentrons"
$pgDb = "opentrons"
$envFile = Join-Path $ProjectDir ".env"
if (Test-Path $envFile) {
    Get-Content $envFile | ForEach-Object {
        if ($_ -match '^\s*POSTGRES_USER\s*=\s*(.+?)\s*$') { $pgUser = $matches[1].Trim() }
        if ($_ -match '^\s*POSTGRES_DB\s*=\s*(.+?)\s*$')   { $pgDb   = $matches[1].Trim() }
    }
}

$sqlPath = $BackupFile
$tempDir = $null

if ($BackupFile.EndsWith(".zip")) {
    $tempDir = Join-Path $env:TEMP ("opentrons_restore_" + [guid]::NewGuid().ToString("N"))
    New-Item -ItemType Directory -Force -Path $tempDir | Out-Null
    Expand-Archive -Path $BackupFile -DestinationPath $tempDir -Force
    $extracted = Get-ChildItem -Path $tempDir -Filter "*.sql" | Select-Object -First 1
    if (-not $extracted) {
        throw "No .sql file found inside $BackupFile"
    }
    $sqlPath = $extracted.FullName
}

Write-Host "WARNING: This will overwrite tables in database '$pgDb' using $sqlPath." -ForegroundColor Yellow
$confirm = Read-Host "Type RESTORE to continue"
if ($confirm -ne "RESTORE") {
    Write-Host "Aborted." -ForegroundColor Red
    exit 1
}

Push-Location $ProjectDir
try {
    Get-Content -Raw -Path $sqlPath | docker compose exec -T db psql -U $pgUser -d $pgDb
    if ($LASTEXITCODE -ne 0) {
        throw "psql restore returned exit code $LASTEXITCODE"
    }
    Write-Host "Database restore completed successfully!" -ForegroundColor Green
} finally {
    Pop-Location
    if ($tempDir -and (Test-Path $tempDir)) {
        Remove-Item -Path $tempDir -Recurse -Force
    }
}
