# Guía de Configuración Segura en Render, IAM, Turnstile y Emuladores — AlExpressVE

Esta guía documenta la configuración manual necesaria para habilitar de forma segura el registro, la unicidad de identidad, el checkout transaccional y la revisión fiscal en producción **sin incluir ni compartir credenciales reales en el repositorio o el chat**.

> **Estado:** mientras falte cualquiera de los componentes obligatorios, el backend opera en modo **fail-closed (`503`)** y nunca degrada a respaldos inseguros.

---

## 1. Variables de entorno en Render (`alexpressve-backend`)

### Obligatorias

| Variable / Archivo | Tipo | Propósito |
|---|---|---|
| `NODE_ENV=production` | Variable | Activa controles estrictos de producción (allowlist obligatoria de Turnstile, modo estático). |
| `BUN_VERSION=1.4.5` | Variable | Versión fijada de Bun compatible con `bun.lock`. |
| `IDENTITY_HMAC_SECRET` | **Variable privada (Secret)** | Secreto aleatorio criptográfico de **mínimo 32 bytes** (alta entropía, sin palabras de ejemplo/placeholder) para HMAC-SHA256 en `identidades_registradas`. Generar localmente con `openssl rand -base64 32` y pegar directamente en Render (**no compartir ni guardar en Git**). |
| `TURNSTILE_SECRET` | **Variable privada (Secret)** | Clave secreta de Cloudflare Turnstile del widget configurado (`0x4AAAAAAG2iseUbkhi2g8ma`). |
| `TURNSTILE_HOSTNAMES` | Variable | Lista separada por comas de dominios exactos autorizados (sin `*` ni `https://`). Ejemplo de estructura: `strangeworldsh.github.io,alexpressve-backend.onrender.com,marketplaceomnicanal.firebaseapp.com,marketplaceomnicanal.web.app` (añade tus dominios de preview exactos si aplican). |
| `firebase-service-account.json` | **Render Secret File** (recomendado) | Mount path exacto: **`/etc/secrets/firebase-service-account.json`**. El backend lo autodetecta sin requerir pegar JSON en variables de entorno. |

### Explícitas recomendadas / opcionales

| Variable | Obligatoria | Propósito |
|---|---|---|
| `FIREBASE_PROJECT_ID` | Recomendada | `marketplaceomnicanal` (por defecto lee `firebase-applet-config.json`). |
| `FIRESTORE_DATABASE_ID` | Recomendada | `ai-studio-alexpressve-f7494794-9142-4f1d-b2fa-6e8143272702` (por defecto lee `firebase-applet-config.json`). |
| `GOOGLE_APPLICATION_CREDENTIALS` | Alternativa al Secret File por defecto | Ruta absoluta si usas un nombre/ruta de archivo distinto a `/etc/secrets/firebase-service-account.json`. |
| `FIREBASE_SERVICE_ACCOUNT_JSON` | Alternativa (menos recomendada) | JSON completo de cuenta de servicio (`type: "service_account"`) en una sola línea. |
| `ALLOWED_ORIGINS` | Opcional | Orígenes CORS adicionales separados por comas. |
| `AL_CAMBIO_API_URL` / `AL_CAMBIO_API_TOKEN` | Opcional | Proveedor externo de tasa de cambio (si se omite, consulta feeds públicos BCV; si todos fallan, checkout responde `503`). |
| `KYC_PROVIDER_*` / `KYC_WEBHOOK_SECRET` | Opcional | Adaptador externo de verificación KYC. |
| `GROQ_*`, `GEMINI_*`, `OPENROUTER_*`, `MISTRAL_*`, `CEREBRAS_*` | Opcional | Respaldo multi-proveedor de IA. |

---

## 2. Verificación manual de Google Cloud IAM (`iamVerified`)

El backend mantiene `iamVerified: false` hasta confirmar permisos reales en ejecución. Una inicialización exitosa de `firebase-admin` **NO** demuestra que la cuenta de servicio tenga permisos IAM efectivos.

### Roles mínimos recomendados (principio de menor privilegio)
En **Google Cloud Console → IAM y administración → IAM** (proyecto `marketplaceomnicanal`), asigna **únicamente** a la cuenta de servicio usada por Render:
1. **`roles/datastore.user`** — Lectura/escritura transaccional en Firestore (`identidades_registradas`, `compras_generales`, `subpedidos_alexpress`, `turnstile_tokens_usados`, `auditoria_fiscal_rif`, `audit_logs`).
2. **`roles/firebaseauth.admin`** — Creación, eliminación (rollback), verificación de usuarios y gestión de custom claims `admin`.

No asignes `roles/owner` ni `roles/editor`.

### Checklist de verificación tras configurar Render
1. Consultar `GET https://alexpressve-backend.onrender.com/api/fiscal/status`:
   - Confirmar `turnstileReady: true`, `identityHmacConfigured: true`, `firebaseProjectMatched: true`, `firestoreDatabaseConfigured: true`, `registrationReady: true`, `backendConfigComplete: true`, `missingComponents: []`.
2. Consultar `GET https://alexpressve-backend.onrender.com/api/security/admin-sdk-status`:
   - Confirmar `ready: true`, `credentialSource: "render_secret_file"` (o la fuente esperada), `errorCode: null`.
3. Ejecutar una prueba real controlada en staging/producción (registro de cuenta de prueba y eliminación posterior) para validar que Firestore y Auth aceptan las llamadas IAM sin `7 PERMISSION_DENIED`.

---

## 3. Verificación real de Cloudflare Turnstile

1. **Staging con claves oficiales de prueba de Cloudflare** (sin afectar producción):
   - Site Key de prueba (siempre pasa): `1x00000000000000000000AA`
   - Secret Key de prueba (siempre pasa): `1x0000000000000000000000000000000AA`
   - Secret Key de prueba (siempre falla): `2x0000000000000000000000000000000AA`
   - Nota: las claves de prueba oficiales solo deben usarse en staging aislado, nunca en producción.
2. **Producción:**
   - Usar únicamente las credenciales reales del widget `0x4AAAAAAG2iseUbkhi2g8ma`.
   - En el panel de Cloudflare Turnstile, confirmar que **Hostnames** coincide exactamente con `TURNSTILE_HOSTNAMES`.
   - Verificar que un token reutilizado devuelve `403` (`replay-detected` / `timeout-or-duplicate`) y que un token omitido devuelve `400`.

---

## 4. Ejecución de Firebase Emulator Suite (requiere Java 17+)

Las pruebas dinámicas de reglas están en:
- `tests/firebase-emulator/firestore.rules.test.ts`
- `tests/firebase-emulator/storage.rules.test.ts`

En un equipo local o runner de CI con **Java 17+** instalado:

```bash
bun install --frozen-lockfile
npx firebase emulators:exec --only firestore,storage "bun run test:emulator"
```

También se pueden ejecutar individualmente:

```bash
npx firebase emulators:exec --only firestore "FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 tsx --test tests/firebase-emulator/firestore.rules.test.ts"
npx firebase emulators:exec --only storage "FIREBASE_STORAGE_EMULATOR_HOST=127.0.0.1:9199 tsx --test tests/firebase-emulator/storage.rules.test.ts"
```

---

## 5. Estado de seguridad Fase 2 (A / B / C)

### A. Correcciones implementadas en código (repositorio local)
- **`storage.rules`:** añadida condición `resource == null` en `allow create` para las 5 rutas inmutables (`compradores_kyc`, `comprobantes`, `resenas`, `soporte`, `entregas`) y bloqueo de `..` en `isValidFileName`.
- **`firestore.rules` y `console.txt` (sincronizados byte a byte):** bloqueo total de mutación directa desde cliente de `stock` y `disponible` en `productos_alexpress` tanto para comercios como para `isAdmin()`.
- **Backend Admin SDK (`server/securityRoutes.ts`):**
  - Nuevas rutas `POST /api/admin/products/:productId/review`, `POST /api/admin/products/:productId/block`, `POST /api/despensa/sales/:saleId/verify-payment` y `DELETE /api/despensa/sales/:saleId` con auditoría atómica (`origen: 'backend_transaccion'`).
  - `POST /api/audit/log` restringido por allowlist estricta (`UI_*`), identidad derivada exclusivamente en servidor, validación de `targetType`/`targetId`/`details`, límite por UID (`15/min`) y marca `origen: 'cliente_telemetria'`.
  - Guardias SSRF endurecidos frente a hostnames con punto final (`localhost.`, `127.0.0.1.`, `metadata.google.internal.`) y rangos IPv6 reservados adicionales (`2002::/16`, `2001:0::/32`, `0100::/64`).
  - **Bloqueo geográfico por IP/país eliminado:** eliminados `server/geoBlock.ts`, `cloudflare/geo-block-worker.mjs`, `cloudflare/wrangler.toml.example`, `docs/GEO_BLOCKING_CLOUDFLARE.md` y el endpoint `/api/geo/check-venezuela`. Se mantienen Cloudflare Turnstile, controles de identidad, antifraude y protección SSRF.
  - **Despensa y CORS:** `POST /api/despensa/sales` genera ID en servidor, impide sobrescritura, valida una única lista de productos, recalcula totales con tasa autoritativa del servidor, soporta idempotencia opcional y `Access-Control-Allow-Methods` ahora incluye `DELETE`.

### B. Pruebas ejecutadas vs. pendientes de emulador
- Pruebas estáticas, build, `verify:dist`, `bun run test` y `bun run test:security` ejecutables sin JVM.
- **Pendiente de ejecución dinámica con Java 17+:** `tests/firebase-emulator/firestore.rules.test.ts` y `tests/firebase-emulator/storage.rules.test.ts` requieren ejecución real en el job `emulator-rules` de GitHub Actions (`REQUIRE_EMULATOR=true`) o en máquina local con Java 17+.

### C. Configuración externa pendiente (propietario; no modificada por el agente)
- `IDENTITY_HMAC_SECRET` en Render.
- Render Secret File `firebase-service-account.json` (`/etc/secrets/firebase-service-account.json`) y verificación manual IAM (`iamVerified: false`).
- Verificación telefónica por OTP real (SMS/WhatsApp) aún no conectada a un proveedor externo (solo existe OTP por correo vía EmailJS).
- Verificación fiscal oficial SENIAT requiere integración autorizada con fuente oficial o revisión administrativa manual; la validación Módulo-11 es solo de formato.
- Despliegue autorizado de `firestore.rules` y `storage.rules` en Firebase producción (**reglas en repositorio ≠ reglas validadas en emulador ≠ reglas activas en producción**).
