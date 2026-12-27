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

  [string]$ApiBaseUrl = 'https://alexpressve-backend.onrender.com',

  [ValidateSet('debug', 'release')]
  [string]$BuildType = 'debug'
)

$ErrorActionPreference = 'Stop'

Write-Host "== AlExpressVE APK Builder (Modulo: $Modulo) ==" -ForegroundColor Yellow

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  throw "Node.js (>=22) no esta instalado o no esta en el PATH (requerido por Vite y Capacitor CLI)."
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

$requiredCapacitor = @(
  "@capacitor/core",
  "@capacitor/cli",
  "@capacitor/android",
  "@capacitor/geolocation",
  "@capacitor/camera",
  "@capacitor/app",
  "@capacitor/push-notifications"
)
$pkgJson = Get-Content "package.json" -Raw -Encoding UTF8 | ConvertFrom-Json
$lockText = Get-Content "bun.lock" -Raw -Encoding UTF8
foreach ($capPkg in $requiredCapacitor) {
  $depVer = $null
  if ($pkgJson.dependencies -and $pkgJson.dependencies.PSObject.Properties[$capPkg]) {
    $depVer = [string]$pkgJson.dependencies.$capPkg
  } elseif ($pkgJson.devDependencies -and $pkgJson.devDependencies.PSObject.Properties[$capPkg]) {
    $depVer = [string]$pkgJson.devDependencies.$capPkg
  }
  if (-not $depVer -or ($depVer -notmatch '^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$')) {
    throw "El paquete $capPkg debe estar declarado con version semver exacta en package.json (actual: $depVer)."
  }
  if ($lockText -notmatch ('"' + [regex]::Escape($capPkg) + '"')) {
    throw "El paquete $capPkg no esta registrado en bun.lock."
  }
  $pkgPath = Join-Path "node_modules" ($capPkg -replace '/', [IO.Path]::DirectorySeparatorChar)
  if (-not (Test-Path $pkgPath)) {
    throw "El paquete $capPkg no esta instalado en node_modules despues de bun install --frozen-lockfile."
  }
}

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

if (-not (Test-Path "android")) {
  Write-Host "Creando proyecto nativo android/ con Capacitor..." -ForegroundColor Cyan
  bunx cap add android
  if ($LASTEXITCODE -ne 0) {
    throw "bunx cap add android fallo (codigo $LASTEXITCODE)."
  }
}

if ((Test-Path "google-services.json") -and (Test-Path "android/app")) {
  Copy-Item -Path "google-services.json" -Destination "android/app/google-services.json" -Force
  Write-Host "Archivo google-services.json copiado en android/app/google-services.json." -ForegroundColor Green
}

bunx cap sync android
if ($LASTEXITCODE -ne 0) {
  throw "bunx cap sync android fallo (codigo $LASTEXITCODE)."
}

node scripts/configure-android-biometric.mjs
if ($LASTEXITCODE -ne 0) {
  throw "No se pudo configurar la autenticacion biometrica nativa (codigo $LASTEXITCODE)."
}

$manifestPath = "android/app/src/main/AndroidManifest.xml"
if (Test-Path $manifestPath) {
  [xml]$manifest = Get-Content $manifestPath -Encoding UTF8
  $nsUri = "http://schemas.android.com/apk/res/android"
  $root = $manifest.manifest

  $permissions = @(
    @{ name = "android.permission.INTERNET"; maxSdk = $null },
    @{ name = "android.permission.CAMERA"; maxSdk = $null },
    @{ name = "android.permission.RECORD_AUDIO"; maxSdk = $null },
    @{ name = "android.permission.ACCESS_FINE_LOCATION"; maxSdk = $null },
    @{ name = "android.permission.ACCESS_COARSE_LOCATION"; maxSdk = $null },
    @{ name = "android.permission.POST_NOTIFICATIONS"; maxSdk = $null },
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

$javaDir = "android/app/src/main/java/com/alexpressve/app"
if (Test-Path $javaDir) {
  $settingsPluginPath = Join-Path $javaDir "AlExpressSettingsPlugin.java"
  $settingsPluginCode = @'
package com.alexpressve.app;

import android.Manifest;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "AlExpressSettings")
public class AlExpressSettingsPlugin extends Plugin {

  private static final String ALERT_CHANNEL_ID = "alexpressve_alerts";

  private void launchAppDetailsIntent(String targetScreen, String requestedPermission, PluginCall call) {
    Context ctx = getContext();
    String pkg = ctx.getPackageName();

    java.util.List<Intent> candidates = new java.util.ArrayList<>();
    if ("notifications".equals(requestedPermission) && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      candidates.add(
        new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
          .putExtra(Settings.EXTRA_APP_PACKAGE, pkg)
          .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      );
    }
    candidates.add(
      new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", pkg, null))
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    );
    candidates.add(
      new Intent(Settings.ACTION_MANAGE_APPLICATIONS_SETTINGS)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    );
    candidates.add(
      new Intent(Settings.ACTION_SETTINGS)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    );

    for (Intent intent : candidates) {
      try {
        ctx.startActivity(intent);
        JSObject ret = new JSObject();
        ret.put("opened", true);
        ret.put("screen", "notifications".equals(requestedPermission) ? "app_permissions" : targetScreen);
        ret.put("packageName", pkg);
        ret.put("permission", requestedPermission);
        call.resolve(ret);
        return;
      } catch (Exception ignored) {
        // Probar siguiente Intent de Ajustes
      }
    }

    JSObject fail = new JSObject();
    fail.put("opened", false);
    fail.put("screen", targetScreen);
    fail.put("packageName", pkg);
    fail.put("permission", requestedPermission);
    call.resolve(fail);
  }

  @PluginMethod
  public void openAppSettings(PluginCall call) {
    String perm = call.getString("permission", "");
    launchAppDetailsIntent("application_details", perm, call);
  }

  @PluginMethod
  public void openAppPermissions(PluginCall call) {
    String perm = call.getString("permission", "");
    launchAppDetailsIntent("app_permissions", perm, call);
  }

  @PluginMethod
  public void showLocalNotification(PluginCall call) {
    Context ctx = getContext();
    String title = call.getString("title", "AlExpressVE");
    String body = call.getString("body", "Tienes una nueva actualización.");
    String channelId = call.getString("channelId", ALERT_CHANNEL_ID);

    if (Build.VERSION.SDK_INT >= 33 &&
        ContextCompat.checkSelfPermission(ctx, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
      JSObject res = new JSObject();
      res.put("shown", false);
      call.resolve(res);
      return;
    }

    NotificationManager manager = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
    if (manager != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      NotificationChannel channel = new NotificationChannel(
        channelId,
        "Alertas AlExpressVE",
        NotificationManager.IMPORTANCE_HIGH
      );
      channel.setDescription("Pedidos, pagos, fiados y envíos en tiempo real");
      channel.enableVibration(true);
      manager.createNotificationChannel(channel);
    }

    Intent launchIntent = ctx.getPackageManager().getLaunchIntentForPackage(ctx.getPackageName());
    int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M ? PendingIntent.FLAG_IMMUTABLE : 0);
    PendingIntent pending = launchIntent != null ? PendingIntent.getActivity(ctx, 0, launchIntent, flags) : null;

    NotificationCompat.Builder builder = new NotificationCompat.Builder(ctx, channelId)
      .setSmallIcon(android.R.drawable.ic_dialog_info)
      .setContentTitle(title)
      .setContentText(body)
      .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
      .setPriority(NotificationCompat.PRIORITY_HIGH)
      .setAutoCancel(true);
    if (pending != null) {
      builder.setContentIntent(pending);
    }

    int notifId = (int) (System.currentTimeMillis() & 0x7fffffff);
    NotificationManagerCompat.from(ctx).notify(notifId, builder.build());

    JSObject res = new JSObject();
    res.put("shown", true);
    call.resolve(res);
  }

  private String permStatus(Context ctx, String permission) {
    return ContextCompat.checkSelfPermission(ctx, permission) == PackageManager.PERMISSION_GRANTED
      ? "granted"
      : "prompt";
  }

  @PluginMethod
  public void checkAppPermissions(PluginCall call) {
    Context ctx = getContext();
    JSObject ret = new JSObject();

    boolean fineLoc = ContextCompat.checkSelfPermission(ctx, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED;
    boolean coarseLoc = ContextCompat.checkSelfPermission(ctx, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
    ret.put("location", (fineLoc || coarseLoc) ? "granted" : "prompt");

    ret.put("camera", permStatus(ctx, Manifest.permission.CAMERA));
    ret.put("microphone", permStatus(ctx, Manifest.permission.RECORD_AUDIO));

    if (Build.VERSION.SDK_INT >= 33) {
      ret.put("notifications", permStatus(ctx, Manifest.permission.POST_NOTIFICATIONS));
      ret.put("storage", permStatus(ctx, Manifest.permission.READ_MEDIA_IMAGES));
    } else {
      boolean notifOk = NotificationManagerCompat.from(ctx).areNotificationsEnabled();
      ret.put("notifications", notifOk ? "granted" : "denied");
      ret.put("storage", permStatus(ctx, Manifest.permission.READ_EXTERNAL_STORAGE));
    }

    call.resolve(ret);
  }
}
'@
  Set-Content -Path $settingsPluginPath -Value $settingsPluginCode -Encoding UTF8

  $mainJavaPath = Join-Path $javaDir "MainActivity.java"
  $mainKtPath = Join-Path $javaDir "MainActivity.kt"
  if (Test-Path $mainJavaPath) {
    $mainJava = Get-Content $mainJavaPath -Raw -Encoding UTF8
    if ($mainJava -notmatch 'AlExpressSettingsPlugin') {
      if ($mainJava -match 'onCreate\s*\(') {
        $mainJava = $mainJava -replace '(super\.onCreate\s*\([^)]*\)\s*;)', "registerPlugin(AlExpressSettingsPlugin.class);`r`n        `$1"
      } else {
        $mainJava = $mainJava -replace '(public class MainActivity extends BridgeActivity\s*\{)', "`$1`r`n    @Override`r`n    public void onCreate(android.os.Bundle savedInstanceState) {`r`n        registerPlugin(AlExpressSettingsPlugin.class);`r`n        super.onCreate(savedInstanceState);`r`n    }`r`n"
      }
      Set-Content -Path $mainJavaPath -Value $mainJava -Encoding UTF8
    }
  } elseif (Test-Path $mainKtPath) {
    $mainKt = Get-Content $mainKtPath -Raw -Encoding UTF8
    if ($mainKt -notmatch 'AlExpressSettingsPlugin') {
      if ($mainKt -match 'onCreate\s*\(') {
        $mainKt = $mainKt -replace '(super\.onCreate\s*\([^)]*\))', "registerPlugin(AlExpressSettingsPlugin::class.java)`r`n        `$1"
      } else {
        $mainKt = $mainKt -replace '(class MainActivity\s*:\s*BridgeActivity\s*\(\s*\)\s*\{?)', "`$1`r`n    override fun onCreate(savedInstanceState: android.os.Bundle?) {`r`n        registerPlugin(AlExpressSettingsPlugin::class.java)`r`n        super.onCreate(savedInstanceState)`r`n    }"
      }
      Set-Content -Path $mainKtPath -Value $mainKt -Encoding UTF8
    }
  }
  Write-Host "Plugin nativo AlExpressSettingsPlugin (Ajustes -> AlExpressVE) registrado correctamente." -ForegroundColor Green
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
