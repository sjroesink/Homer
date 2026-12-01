param(
  [switch]$NoBrowser
)

$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

New-Item -ItemType Directory -Force -Path (Join-Path $PSScriptRoot "data") | Out-Null

Write-Host "Starting Homer local RTX 5090 (Blackwell) microWakeWord Trainer..." -ForegroundColor Cyan
docker compose up -d

Write-Host ""
Write-Host "Trainer UI is starting at: http://localhost:8789" -ForegroundColor Green
Write-Host "Exported models will be saved under: $PSScriptRoot\data" -ForegroundColor DarkGray
Write-Host "Stop trainer later with: docker compose -f `"$PSScriptRoot\docker-compose.yml`" down" -ForegroundColor DarkGray

if (-not $NoBrowser) {
  Start-Sleep -Seconds 2
  Start-Process "http://localhost:8789"
}
