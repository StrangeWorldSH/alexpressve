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
