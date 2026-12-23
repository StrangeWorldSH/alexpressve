<#
.SYNOPSIS
  Compila el bundle web de AlExpressVE y genera el ejecutable Windows (.exe) con Electron y Electron Builder desde PowerShell.

.EXAMPLE
  .\scripts\build-windows-exe.ps1 -Modulo compradores
  .\scripts\build-windows-exe.ps1 -Modulo comercios -Target portable
  .\scripts\build-windows-exe.ps1 -Modulo admin -ApiBaseUrl "https://tu-backend.run.app"
#>
param(
  [ValidateSet('compradores', 'comercios', 'admin')]
  [string]$Modulo = 'compradores',

  [string]$ApiBaseUrl = 'https://alexpressve-backend.onrender.com',

  [ValidateSet('nsis', 'portable', 'both')]
  [string]$Target = 'both'
)

$ErrorActionPreference = 'Stop'

Write-Host "== AlExpressVE Windows .EXE Builder (Modulo: $Modulo) ==" -ForegroundColor Yellow

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  throw "Node.js (>=22) no esta instalado o no esta en el PATH (requerido por Vite y Electron Builder)."
}
if (-not (Get-Command bun -ErrorAction SilentlyContinue)) {
  throw "Bun 1.4.5 no esta instalado o no esta en el PATH. Instala Bun 1.4.5 antes de continuar."
}
if (-not (Test-Path "bun.lock")) {
  throw "Falta bun.lock en la raiz del repositorio. La instalacion reproducible esta bloqueada."
}

$bunVersion = (bun --version).Trim()
if ($bunVersion -ne "1.4.5") {
  Write-Warning "Se recomienda Bun 1.4.5 para coincidir con bun.lock/CI/Render (version detectada: $bunVersion)."
}

Write-Host "Instalando dependencias de forma reproducible (bun install --frozen-lockfile)..." -ForegroundColor Cyan
bun install --frozen-lockfile
if ($LASTEXITCODE -ne 0) {
  throw "bun install --frozen-lockfile fallo (codigo $LASTEXITCODE). Revisa que bun.lock coincida con package.json."
}

$hasLocalElectron = (Test-Path "node_modules/electron") -and (Test-Path "node_modules/electron-builder")
$hasGlobalBuilder = $null -ne (Get-Command electron-builder -ErrorAction SilentlyContinue)
if (-not $hasLocalElectron -and -not $hasGlobalBuilder) {
  throw "Electron y electron-builder no estan instalados. Para evitar instalaciones improvisadas que alteren bun.lock, instalalos de forma fijada con 'bun add -d -E electron@<version> electron-builder@<version>' (y versiona bun.lock) o ten electron-builder disponible globalmente."
}

$logoJpeg = "public/assets/aistudio/favicon_36039323.jpeg"
$iconPng = "electron/icon.png"
if ((Test-Path $logoJpeg) -and (-not (Test-Path $iconPng))) {
  try {
    Add-Type -AssemblyName System.Drawing
    $src = [System.Drawing.Image]::FromFile((Resolve-Path $logoJpeg).Path)
    $bmp = New-Object System.Drawing.Bitmap(256, 256)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.DrawImage($src, 0, 0, 256, 256)
    $g.Dispose()
    $bmp.Save((Join-Path (Get-Location) $iconPng), [System.Drawing.Imaging.ImageFormat]::Png)
    $bmp.Dispose()
    $src.Dispose()
    Write-Host "Icono PNG 256x256 generado en $iconPng" -ForegroundColor Green
  } catch {
    Write-Warning "No se pudo convertir el logo JPEG a PNG automaticamente: $_"
  }
}

$cfgObj = @{
  module = $Modulo
  apiBaseUrl = $ApiBaseUrl
} | ConvertTo-Json
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText((Join-Path (Get-Location) "electron/app-config.json"), $cfgObj, $utf8NoBom)

$env:VITE_DEFAULT_MODULE = $Modulo
$env:VITE_API_BASE_URL = $ApiBaseUrl
$env:VITE_PUBLIC_WEB_URL = $ApiBaseUrl

Write-Host "Compilando bundle Vite produccion para modulo '$Modulo'..." -ForegroundColor Cyan
bun run build
if ($LASTEXITCODE -ne 0) {
  throw "bun run build fallo (codigo $LASTEXITCODE)."
}

Write-Host "Verificando seguridad del artefacto publico dist/..." -ForegroundColor Cyan
bun run verify:dist
if ($LASTEXITCODE -ne 0) {
  throw "bun run verify:dist detecto problemas en dist/ (codigo $LASTEXITCODE)."
}

$targets = if ($Target -eq 'both') { @('nsis', 'portable') } else { @($Target) }
Write-Host "Empaquetando instalador Windows (.exe)..." -ForegroundColor Cyan
if ($hasLocalElectron) {
  bunx electron-builder --win $targets
} else {
  electron-builder --win $targets
}
if ($LASTEXITCODE -ne 0) {
  throw "electron-builder fallo (codigo $LASTEXITCODE)."
}

Write-Host "Compilacion .exe finalizada. Revisa la carpeta ./release-exe/" -ForegroundColor Green
