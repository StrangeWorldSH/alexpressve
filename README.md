# AlExpressVE — Ecosistema Comercial Venezolano (Compradores, Comercios y Administración)

**AlExpressVE** es una plataforma de comercio electrónico venezolana compuesta por **tres módulos independientes conectados a una misma infraestructura Firebase + Express**:

1. **AlExpressVE Compradores** (`?modulo=compradores`):
   - Registro obligatorio **+18** con Cédula, fecha de nacimiento, teléfono VE, dirección GPS (`VenezuelaMapPicker`) y cuenta privada de **Pago Móvil** para reembolsos. Sin compras como invitado y sin inicio de sesión con Google.
   - Verificación guiada de identidad tipo **videollamada KYC** (documento + captura facial + prueba de vida) con adaptador externo (`KYC_PROVIDER_*`) o pre-chequeo asistido + revisión humana en consola admin.
   - Carrito multitienda, cálculo de delivery por tienda (0% comisión), pago unificado con comprobante, seguimiento en tiempo real, cancelación directa / post-preparación, confirmación de entrega (`Recepción confirmada`) y reseñas verificadas.
2. **AlExpressVE Comercios** (`?modulo=comercios`):
   - Registro SENIAT (`RIF` / `CEDULA`) con verificación matemática/web + OTP + clave secreta QR + ubicación en mapa.
   - Gestión de catálogo con categorías dinámicas sincronizadas, ofertas, stock, horarios por día, tarifas de delivery (`disabled` / `free` / `flat` / `zones`), datos privados de liquidación y gestión de subpedidos.
   - **Regla financiera estricta**: 20% comisión AlExpressVE sobre el valor de los productos (80% neto para la tienda) y **0% comisión sobre delivery**.
3. **AlExpressVE Administración** (`?modulo=admin`):
   - Consola central de 15 secciones: Dashboard, Compradores, Comercios, Verificaciones KYC, Productos, Categorías, Pedidos, Pagos, Transferencias (liquidaciones 80% + delivery), Reembolsos, Cancelaciones, Soporte y Tickets, Logs e IA Admin sin restricciones, Notificaciones Push/In-App y Configuración/Auditoría (`registros_contables` inmutables).
   - Super Administrador inicial configurado: `carlosescalonash@gmail.com`.

---

## Variables de Entorno

Crea un archivo `.env` en la raíz (basado en `.env.example`) sin subir secretos al repositorio:

| Variable | Uso | Obligatoria |
|---|---|---|
| `GROQ_API_KEYS` / `GROQ_API_KEY` | Claves IA de Groq (`gsk_...`, proveedor principal) para `¿Necesitas ayuda?` y búsqueda inteligente | Recomendada |
| `GEMINI_API_KEYS` / `GEMINI_API_KEY` | Claves Gemini AI (`AQ....`, `@google/genai`, `gemini-4-hydrogen`) como respaldo si falla Groq | Opcional (Respaldo) |
| `OPENROUTER_API_KEYS` / `OPENROUTER_API_KEY` | Claves OpenRouter (`sk-or-v1-...`) como respaldo en cascada | Opcional (Respaldo) |
| `MISTRAL_API_KEYS` / `MISTRAL_API_KEY` | Claves Mistral AI como respaldo en cascada | Opcional (Respaldo) |
| `NVIDIA_API_KEYS` / `NVIDIA_API_KEY` | Claves NVIDIA API Catalog / NIM (`nvapi-...`) como respaldo en cascada | Opcional (Respaldo) |
| `CEREBRAS_API_KEYS` / `CEREBRAS_API_KEY` | Claves Cerebras (`csk-...`) como respaldo en cascada | Opcional (Respaldo) |
| `SAMBANOVA_API_KEYS` / `SAMBANOVA_API_KEY` | Claves SambaNova como respaldo en cascada | Opcional (Respaldo) |
| `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_KEYS` | Account ID y token(s) de Cloudflare Workers AI como respaldo | Opcional (Respaldo) |
| `COHERE_API_KEYS` / `COHERE_API_KEY` | Claves Cohere como respaldo en cascada | Opcional (Respaldo) |
| `VITE_GOOGLE_MAPS_API_KEY` | Selector de mapa Google Maps en Venezuela | Recomendada |
| `GOOGLE_MAPS_API_KEY` | Validación geocercas/direcciones del servidor | Opcional |
| `KYC_PROVIDER_NAME`, `KYC_PROVIDER_API_URL`, `KYC_PROVIDER_API_KEY`, `KYC_WEBHOOK_SECRET` | Proveedor externo especializado de KYC facial y documental | Opcional (sin esto opera en modo `assisted_precheck_human_review`) |
| `AL_CAMBIO_API_URL`, `AL_CAMBIO_API_TOKEN` | API de tasa oficial externa (sin esto consulta automáticamente la referencia BCV oficial en vivo) | Opcional |
| `ADMIN_PAYMENT_ACCESS_KEY` | Llave para actualizar cuentas receptoras administrativas | Recomendada |
| `VITE_API_BASE_URL` | URL pública del backend Express/IA para GitHub Pages, `.exe` y `.apk` | Recomendada |
| `VITE_WEB_PUSH_VAPID_PUBLIC_KEY` | Notificaciones Web Push en segundo plano | Opcional (las alertas locales del navegador funcionan sin VAPID) |

### Despliegue en GitHub (GitHub Pages + Backend Express/IA)

GitHub Pages solo aloja archivos estáticos (`dist/`). Para que el chat IA, verificación facial KYC, búsqueda SENIAT y API geográfica funcionen desde `https://<tu-usuario>.github.io/alexpressve/`:

1. Despliega el servidor backend (`server.ts` + `Dockerfile`) en Google Cloud Run (workflow `.github/workflows/deploy-backend.yml` o `gcloud run deploy`), Render o Railway con tus secretos del servidor: `GROQ_API_KEYS`, `GROQ_API_KEY`, `GEMINI_API_KEYS`, `GEMINI_API_KEY`, `GOOGLE_MAPS_API_KEY` y `ADMIN_PAYMENT_ACCESS_KEY` (y opcionalmente `GCP_SA_KEY` para despliegue automático desde GitHub Actions).
2. En **GitHub → Settings → Secrets and variables → Actions**, configura:
   - `VITE_API_BASE_URL`: la URL pública `https://...` de tu backend desplegado (o de tu app publicada en AI Studio).
   - `VITE_GOOGLE_MAPS_API_KEY`: tu clave pública restringida de Google Maps.
   - `VITE_WEB_PUSH_VAPID_PUBLIC_KEY` (opcional).

---

## Ejecución en Desarrollo y Producción (Windows PowerShell)

```powershell
# 1. Instalar dependencias
npm install

# 2. Ejecutar pruebas unitarias de dominio (comisiones 20/80, edad +18, delivery, reglas de estado)
npm test

# 3. Validar tipado y compilar aplicación web
npm run lint
npm run build

# 4. Iniciar servidor unificado Express + Vite en puerto 3000
npm run dev
# Para producción:
npm start
```

### Despliegue de Reglas de Seguridad Firebase (Firestore + Storage)

Validar localmente las reglas:
```powershell
npx eslint firestore.rules
```

Desplegar hacia el proyecto Firebase `marketplaceomnicanal`:
```powershell
firebase login
firebase use marketplaceomnicanal
firebase deploy --only firestore:rules,storage
```

---

## Generar APK Android (Capacitor + PowerShell)

Script automatizado listo para Windows PowerShell (instala Capacitor, compila Vite, configura permisos en `AndroidManifest.xml` y ejecuta Gradle):

```powershell
# Compilar APK para Compradores (por defecto)
.\scripts\build-android-apk.ps1 -Modulo compradores

# Compilar APK para Comercios o Administración
.\scripts\build-android-apk.ps1 -Modulo comercios
.\scripts\build-android-apk.ps1 -Modulo admin
```

O de forma manual paso a paso:
```powershell
npm install @capacitor/core @capacitor/cli @capacitor/android @capacitor/geolocation @capacitor/camera
$env:VITE_DEFAULT_MODULE="compradores"
$env:VITE_API_BASE_URL="https://ais-pre-hfgyojyha3khfc4u3iakik-122377302501.us-east1.run.app"
npm run build
npx cap add android
npx cap sync android
# Desde android/: .\gradlew.bat assembleDebug
```
> El script configura automáticamente permisos de Cámara, Ubicación GPS, Almacenamiento de imágenes e Internet (`usesCleartextTraffic="false"`).

---

## Generar Ejecutable Windows (.exe con Electron)

Script automatizado listo para Windows PowerShell (instala Electron Builder, genera el icono PNG 256x256, compila Vite con la API activa y empaqueta `.exe` NSIS + portable en `release-exe/`):

```powershell
# Compilar .exe para Compradores (por defecto), Comercios o Administración
.\scripts\build-windows-exe.ps1 -Modulo compradores
.\scripts\build-windows-exe.ps1 -Modulo comercios
.\scripts\build-windows-exe.ps1 -Modulo admin
```

O de forma manual paso a paso:
```powershell
# 1. Instalar Electron y Electron Builder (una sola vez)
npm install -D electron electron-builder

# 2. Compilar aplicación web conectada al backend
$env:VITE_DEFAULT_MODULE="compradores"
$env:VITE_API_BASE_URL="https://ais-pre-hfgyojyha3khfc4u3iakik-122377302501.us-east1.run.app"
npm run build

# 3. Probar ventana de escritorio localmente
$env:ALEXPRESS_MODULE="compradores"
npm run electron:start

# 4. Empaquetar instalador .exe (NSIS + Portable)
npx electron-builder --win nsis portable
```

---

## Paquetes Entregables Generados (`/deliverables/`)

1. `deliverables/alexpressve-completo-web-admin.zip`: Plataforma completa unificada (Web, Backend Express, Reglas Firebase, Consola Admin, Compradores, Comercios, Capacitor y Electron).
2. `deliverables/alexpressve-compradores.zip`: Código listo configurado por defecto para el módulo **AlExpressVE Compradores** (`VITE_DEFAULT_MODULE=compradores`) + soporte Capacitor Android / Electron Windows.
3. `deliverables/alexpressve-comercios.zip`: Código listo configurado por defecto para el módulo **AlExpressVE Comercios** (`VITE_DEFAULT_MODULE=comercios`) + soporte Capacitor Android / Electron Windows.


## Configuración de IA Multi-Proveedor en Cascada y API Keys

AlExpressVE utiliza **Groq** como proveedor principal de IA y una cascada automática de respaldo con **Gemini AI** (`@google/genai`, `gemini-4-hydrogen`), **OpenRouter**, **Mistral AI**, **NVIDIA (API Catalog / NIM)**, **Cerebras**, **SambaNova**, **Cloudflare Workers AI** y **Cohere** si alguno falla o alcanza su límite. Configura tus claves en los secretos del backend o desde **Consola Admin → Configuración → API Keys**, donde se guardan exclusivamente para administradores en `configuracion_alexpress/plataforma/API Keys` (`database`, `groq`, `gemini`, `openrouter`, `mistral`, `nvidia`, `cerebras`, `sambanova`, `cloudflare`, `cohere`, `google_maps`). Nunca expongas claves secretas de IA en el cliente público.

