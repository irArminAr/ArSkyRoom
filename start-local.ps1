$ErrorActionPreference = 'Stop'

Write-Host "`n=== Ar SkyRoom local setup ===" -ForegroundColor Cyan

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  throw 'Node.js is not installed. Install the current Node.js LTS release first.'
}
if (-not (Get-Command npm -ErrorAction SilentlyContinue)) {
  throw 'npm was not found. Reinstall Node.js LTS with npm enabled.'
}
if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
  throw 'Docker Desktop is not installed or Docker is not in PATH.'
}

$nodeVersion = (& node -p "Number(process.versions.node.split('.')[0])")
if ([int]$nodeVersion -lt 20) { throw 'Ar SkyRoom requires Node.js 20 or newer. Use Node.js LTS.' }

if (-not (Test-Path 'server/.env')) {
  Copy-Item 'server/.env.example' 'server/.env'
  Write-Host 'Created server/.env from the local example.' -ForegroundColor Yellow
}

if (-not (Test-Path 'node_modules')) {
  Write-Host 'Installing root tools...' -ForegroundColor Cyan
  npm install
}
if (-not (Test-Path 'server/node_modules')) {
  Write-Host 'Installing API dependencies...' -ForegroundColor Cyan
  npm --prefix server install
}
if (-not (Test-Path 'web/node_modules')) {
  Write-Host 'Installing website dependencies...' -ForegroundColor Cyan
  npm --prefix web install
}

Write-Host 'Starting the local LiveKit media server...' -ForegroundColor Cyan
docker compose up -d
Write-Host "`nOpen http://localhost:5173 after the services start." -ForegroundColor Green
Write-Host 'Press Ctrl+C to stop the web and API development processes. LiveKit remains running; use docker compose down to stop it.' -ForegroundColor DarkGray
npm run dev
