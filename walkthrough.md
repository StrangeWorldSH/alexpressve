# AlExpressVE — Walkthrough de Correcciones, Android APK (PowerShell) y Endurecimiento

# Security Summary

1. **Control de Acceso y Autenticación Administrativa (`server.ts`, `PaymentSettingsPanel.tsx`)**:
   - Se eliminó toda clave por defecto embebida y se implementó el esquema de bóveda administrativa `/configuracion_alexpress/seguridad_pagos` con `scryptSync` + sal aleatoria de 16 bytes y comparación en tiempo constante (`crypto.timingSafeEqual`).
   - Se añadieron `GET /api/admin/payment-settings/status` y `POST /api/admin/payment-settings/unlock` protegidos con verificación de token Firebase (`verifyAdminAndRole`) y bloqueo por límite de intentos (5 fallos / 15 min → bloqueo de 10 min).
2. **Aislamiento CORS y Validación de Entradas (`server.ts`)**:
   - Se reemplazó `Access-Control-Allow-Origin: *` por una lista blanca (`isAllowedCorsOrigin`) que autoriza únicamente despliegues Cloud Run propios, GitHub Pages, orígenes locales, orígenes Capacitor/Ionic Android (`https://localhost`, `capacitor://localhost`, `ionic://localhost`) y `ALLOWED_ORIGINS`, respondiendo `403` ante preflights no autorizados.
   - Se agregaron límites de tasa por IP en `/api/buyers/check-identifier` y validación estricta de rangos numéricos y tamaños de grupos en `/api/orders/validate-checkout`.
   - El respaldo Groq en `/api/help-ai` ahora incluye el mismo contexto grounded de Firestore que Gemini.
3. **Reglas de Seguridad Firestore Desplegadas (`firestore.rules`, `firebase-blueprint.json`)**:
   - Se desplegaron reglas endurecidas hacia `marketplaceomnicanal` (`ai-studio-alexpressve-f7494794-9142-4f1d-b2fa-6e8143272702`): validación de esquema por colección (`isValidAdminDoc`, `isValidBiometricSession`, `isValidCategory`, `isValidPayout`, `isValidRefund`, `isValidReview`, `isValidNotification`), listas blancas `affectedKeys` para actualizaciones administrativas de compradores/comercios/tiendas, verificación de existencia/estado en creación de reembolsos, puertas padre `get()` en mensajes de chat y respuestas de tickets para impedir suplantación de rol, y protección estricta de `/configuracion_alexpress/seguridad_pagos` solo para administradores verificados.
4. **Higiene de Visor de Medios y WebView Android**:
   - Se eliminaron todos los enlaces `<a target="_blank">` sobre capturas/comprobantes (`data:` URLs o imágenes cargadas en almacenamiento) en `AdminConsole`, `BuyerMarketplace`, `MerchantDashboard` y `HelpAssistant`, sustituyéndolos por un visor modal integrado dentro de la app compatible con Chrome moderno y Android WebView.

---

## Admin, Compradores, Comercios y Compatibilidad Android + PowerShell

- **Correcciones en Consola Admin (`AdminConsole.tsx`, `PaymentSettingsPanel.tsx`, `src/lib/api.ts`)**:
  - `loadExchangeRateConfig()` sincroniza el modo/tasa manual guardados al iniciar la consola; `adminSaveExchangeRateConfig` valida tasas `> 0`.
  - `pingAdminOnline` publica la cantidad real de admins en línea en `/configuracion_alexpress/soporte_estado`, evitando errores `403` para usuarios no administradores en `/api/support/wait-estimate`.
  - `adminSaveAdminRole` usa `updateDoc` cuando el administrador ya existe, preservando `created_at` según las reglas Firestore.
  - `adminStartStorePayout` filtra exclusivamente subpedidos en estado `'Disponible para transferencia'` y valida que el comercio posea banco, teléfono y cédula/RIF registrados antes de iniciar la transferencia; también se deshabilita el botón en UI si faltan datos.
  - Los reembolsos generados tras rechazo de tienda muestran el Pago Móvil del comprador usando respaldo en memoria (`buyers`) tanto en la lista como en el modal de confirmación.
  - Todos los botones de KYC, bloqueo de productos, categorías (`slugify`) y respuestas de IA ahora manejan errores (`try/catch/finally` + toast) y todas las suscripciones `onSnapshot` reportan fallos mediante un banner visible.
- **Flujo de Compradores y Comercios (`BuyerMarketplace.tsx`, `BuyerAuthAndKyc.tsx`, `MerchantDashboard.tsx`, `TermsModal.tsx`, `notifications.ts`)**:
  - Se restauró automáticamente el stock de productos cuando un pedido es cancelado directamente, rechazado por tienda o aprobado para cancelación por administración.
  - Los compradores con comprobantes rechazados ahora ven la tarjeta `"Pagos enviados y verificaciones"` con botón `"Corregir y reenviar"` (`resubmitRejectedMasterPayment`).
  - Se eliminó `capture="environment"` del selector de cédula para que Android WebView permita elegir cámara o galería, y se blindó `Notification.permission` en `try/catch`.
  - `TermsModal.tsx` incluye el ejemplo explícito de liquidación del **80% neto** (`$6.00 USD → $4.80 USD`).
- **Android APK y Windows PowerShell (`package.json`, `index.html`, `src/index.css`, `scripts/run-prod.mjs`, `scripts/build-android-apk.ps1`)**:
  - Se reemplazaron los comandos POSIX (`NODE_ENV=production ...`, `rm -rf ...`) por scripts compatibles con Windows PowerShell (`scripts/run-prod.mjs` y `node -e`).
  - Se añadió `viewport-fit=cover`, `min-height: 100dvh` y clases `safe-top`/`safe-bottom` para barras de estado y gestos de Android.
  - `src/lib/api.ts` apunta por defecto al backend Cloud Run de producción cuando corre bajo `capacitor://localhost` o `https://localhost`.
  - Se creó `scripts/build-android-apk.ps1` para automatizar `vite build`, `cap add/sync android`, inyección de permisos en `AndroidManifest.xml` (`INTERNET`, `CAMERA`, `ACCESS_FINE_LOCATION`, `ACCESS_COARSE_LOCATION`, `READ_MEDIA_IMAGES`, `READ_EXTERNAL_STORAGE`, `usesCleartextTraffic="false"`) y compilación con `gradlew.bat`.

---

## PoC Verification

1. **Despliegue y Validación de Firestore Rules**:
   - `npx eslint firestore.rules` → exit `0` sin errores ni advertencias.
   - `DeployRules` (`marketplaceomnicanal` / `ai-studio-alexpressve-...`) → desplegado correctamente (`{}`).
2. **Compilación Web, Tipado TypeScript y Pruebas Unitarias**:
   - `compile_applet` (`vite build`) → exitoso (`Build succeeded - the applet is compiled`).
   - `lint_applet` (`tsc --noEmit`) → exitoso (código de salida `0`).
   - `npm test` (`tsx --test tests/domain.test.ts`) → **8 / 8 pruebas aprobadas**.
3. **Pruebas HTTP en Vivo contra Servidor Reiniciado (`http://localhost:3000`)**:
   - `OPTIONS /api/exchange-rate` con `Origin: https://evil.example` → `403` (`{"error":"Origen no autorizado."}`, sin cabecera `Access-Control-Allow-Origin`).
   - `OPTIONS /api/exchange-rate` con `Origin: https://localhost` → `204` (`Access-Control-Allow-Origin: https://localhost`).
   - `OPTIONS /api/exchange-rate` con `Origin: capacitor://localhost` → `204` (`Access-Control-Allow-Origin: capacitor://localhost`).
   - `GET /api/admin/payment-settings/status` sin token → `401`.
   - `POST /api/admin/payment-settings/unlock` sin token → `401`.
   - `POST /api/orders/validate-checkout` sin token → `401`.
   - `GET /api/support/wait-estimate` → `200` (`onlineAdminsCount`, `queueCount`, `estimatedWaitMinutes`).
   - `GET /api/exchange-rate` → `200` (`mode: "bcv_auto"`).
   - `POST /api/buyers/check-identifier` con formato inválido → `400`.
