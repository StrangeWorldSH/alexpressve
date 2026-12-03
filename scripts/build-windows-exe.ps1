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

  [string]$ApiBaseUrl = 'https://ais-pre-hfgyojyha3khfc4u3iakik-122377302501.us-east1.run.app',

  [ValidateSet('nsis', 'portable', 'both')]
  [string]$Target = 'both'
)

$ErrorActionPreference = 'Stop'

Write-Host "== AlExpressVE Windows .EXE Builder (Modulo: $Modulo) ==" -ForegroundColor Yellow

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  throw "Node.js no esta instalado o no esta en el PATH."
}
if (-not (Get-Command npm -ErrorAction SilentlyContinue)) {
  throw "npm no esta disponible en el PATH."
}

if (-not (Test-Path "node_modules")) {
  Write-Host "Instalando dependencias npm base..." -ForegroundColor Cyan
  npm install
}

if (-not (Test-Path "node_modules/electron") -or -not (Test-Path "node_modules/electron-builder")) {
  Write-Host "Instalando Electron y Electron Builder..." -ForegroundColor Cyan
  npm install -D electron electron-builder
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
npm run build

$targets = if ($Target -eq 'both') { @('nsis', 'portable') } else { @($Target) }
Write-Host "Empaquetando instalador Windows (.exe)..." -ForegroundColor Cyan
npx electron-builder --win $targets

Write-Host "Compilacion .exe finalizada. Revisa la carpeta ./release-exe/" -ForegroundColor Green
