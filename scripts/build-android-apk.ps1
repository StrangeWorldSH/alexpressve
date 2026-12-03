<#
.SYNOPSIS
  Compila el paquete web de AlExpressVE, sincroniza Capacitor Android, configura permisos en AndroidManifest.xml y genera el APK desde Windows PowerShell.

.EXAMPLE
  .\scripts\build-android-apk.ps1 -Modulo compradores
  .\scripts\build-android-apk.ps1 -Modulo comercios -ApiBaseUrl "https://tu-backend.run.app"
#>
param(
  [ValidateSet('compradores', 'comercios', 'admin')]
  [string]$Modulo = 'compradores',

  [string]$ApiBaseUrl = 'https://ais-pre-hfgyojyha3khfc4u3iakik-122377302501.us-east1.run.app',

  [ValidateSet('debug', 'release')]
  [string]$BuildType = 'debug'
)

$ErrorActionPreference = 'Stop'

Write-Host "== AlExpressVE APK Builder (Modulo: $Modulo) ==" -ForegroundColor Yellow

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

if (-not (Test-Path "node_modules/@capacitor/android") -or -not (Test-Path "node_modules/@capacitor/geolocation") -or -not (Test-Path "node_modules/@capacitor/camera")) {
  Write-Host "Instalando Capacitor Core, CLI, Android y plugins de Ubicacion/Camara..." -ForegroundColor Cyan
  npm install @capacitor/core @capacitor/cli @capacitor/android @capacitor/geolocation @capacitor/camera
}

$env:VITE_DEFAULT_MODULE = $Modulo
$env:VITE_API_BASE_URL = $ApiBaseUrl
$env:VITE_PUBLIC_WEB_URL = $ApiBaseUrl

Write-Host "Compilando bundle Vite produccion para modulo '$Modulo'..." -ForegroundColor Cyan
npm run build

if (-not (Test-Path "android")) {
  Write-Host "Creando proyecto nativo android/ con Capacitor..." -ForegroundColor Cyan
  npx cap add android
}

npx cap sync android

$manifestPath = "android/app/src/main/AndroidManifest.xml"
if (Test-Path $manifestPath) {
  [xml]$manifest = Get-Content $manifestPath -Encoding UTF8
  $nsUri = "http://schemas.android.com/apk/res/android"
  $root = $manifest.manifest

  $permissions = @(
    @{ name = "android.permission.INTERNET"; maxSdk = $null },
    @{ name = "android.permission.CAMERA"; maxSdk = $null },
    @{ name = "android.permission.ACCESS_FINE_LOCATION"; maxSdk = $null },
    @{ name = "android.permission.ACCESS_COARSE_LOCATION"; maxSdk = $null },
    @{ name = "android.permission.READ_MEDIA_IMAGES"; maxSdk = $null },
    @{ name = "android.permission.READ_EXTERNAL_STORAGE"; maxSdk = "32" }
  )

  $existing = @()
  if ($root."uses-permission") {
    $existing = @($root."uses-permission" | ForEach-Object { $_.GetAttribute("name", $nsUri) })
  }

  foreach ($perm in $permissions) {
    if ($existing -notcontains $perm.name) {
      $node = $manifest.CreateElement("uses-permission")
      $node.SetAttribute("name", $nsUri, $perm.name) | Out-Null
      if ($perm.maxSdk) {
        $node.SetAttribute("maxSdkVersion", $nsUri, $perm.maxSdk) | Out-Null
      }
      $root.PrependChild($node) | Out-Null
    }
  }

  if ($root.application) {
    $root.application.SetAttribute("usesCleartextTraffic", $nsUri, "false") | Out-Null
  }

  $manifest.Save((Resolve-Path $manifestPath).Path)
  Write-Host "Permisos AndroidManifest.xml actualizados correctamente." -ForegroundColor Green
}

$hasJava = $null -ne (Get-Command java -ErrorAction SilentlyContinue)
$hasSdk = ($env:ANDROID_HOME -and (Test-Path $env:ANDROID_HOME)) -or ($env:ANDROID_SDK_ROOT -and (Test-Path $env:ANDROID_SDK_ROOT))

if (-not $hasJava -or -not $hasSdk) {
  Write-Warning "Proyecto Android sincronizado en ./android, pero falta Java JDK o ANDROID_HOME/ANDROID_SDK_ROOT en esta PC para compilar Gradle."
  Write-Host "Abre ./android en Android Studio o instala Android SDK + JDK 17+ y ejecuta: .\android\gradlew.bat assembleDebug" -ForegroundColor Yellow
  exit 0
}

Push-Location android
try {
  $gradleTask = if ($BuildType -eq 'release') { 'assembleRelease' } else { 'assembleDebug' }
  Write-Host "Compilando APK ($gradleTask)..." -ForegroundColor Cyan
  .\gradlew.bat $gradleTask
} finally {
  Pop-Location
}

$apkOut = if ($BuildType -eq 'release') {
  "android\app\build\outputs\apk\release\app-release-unsigned.apk"
} else {
  "android\app\build\outputs\apk\debug\app-debug.apk"
}

if (Test-Path $apkOut) {
  Write-Host "APK generado correctamente: $apkOut" -ForegroundColor Green
} else {
  Write-Host "Compilacion Gradle finalizada. Revisa android\app\build\outputs\apk\" -ForegroundColor Yellow
}
