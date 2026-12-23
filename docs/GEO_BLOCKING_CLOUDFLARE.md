# Bloqueo Geográfico Real (Solo Venezuela, HTTP 404) — AlExpressVE

## 1. Limitación técnica actual (GitHub Pages y Render directo)

- **GitHub Pages (`https://strangeworldsh.github.io/alexpressve/`) NO puede devolver HTTP `404` por país.** Es un host estático global sin lógica de servidor ni inspección GeoIP en el borde. Cualquier bloqueo implementado únicamente en JavaScript de navegador es eludible y **no** constituye un bloqueo geográfico real.
- **Render directo (`https://alexpressve-backend.onrender.com`)** tampoco puede confiar en cabeceras `cf-ipcountry`, `x-vercel-ip-country` o `x-appengine-country` si el tráfico llega directo desde clientes públicos, porque esas cabeceras son falsificables.
- Por seguridad, el backend **no** simula el bloqueo geográfico cuando `GEO_ENFORCE_EDGE_SECRET` no está activo: reporta explícitamente `geoVerified: false` y `edgeEnforcementActive: false` en `/api/geo/check-venezuela`.

---

## 2. Arquitectura real preparada en este repositorio

1. **Capa de borde (`cloudflare/geo-block-worker.mjs`)**
   - Inspecciona únicamente `request.cf.country` provisto por la red edge de Cloudflare (no falsificable por el cliente).
   - **Política fail-closed para país desconocido:** cualquier valor distinto de `VE` (incluyendo país vacío, `XX`, `T1` o `ZZ`) recibe **HTTP `404`** con:
     - HTML de bloqueo con el **logo oficial de AlExpressVE** (`OFFICIAL_LOGO_DATA_URL`) y el mensaje exacto **`Esta región no está permitida`**, para página principal, rutas y recursos.
     - JSON `{ "ok": false, "error": "Esta región no está permitida", "code": "GEO_REGION_NOT_ALLOWED" }` para `/api/*`.
   - Elimina cabeceras falsificables del cliente (`x-vercel-ip-country`, `x-appengine-country`, `x-alexpress-edge-secret`) antes de reenviar tráfico venezolano al origen con `cf-ipcountry: VE` y `x-alexpress-edge-secret`.

   - **Corrección de prefijo `/alexpressve` y bloqueo de path traversal:** `buildUpstreamUrl()` conserva el prefijo de `FRONTEND_ORIGIN` (p. ej. `https://strangeworldsh.github.io/alexpressve`) para la página principal, rutas internas SPA, JS, CSS, imágenes, fuentes y archivos estáticos, evita doble prefijo (`/alexpressve/alexpressve/...`) y bloquea secuencias `..` para que no escapen de `/alexpressve`. Las rutas `/api` y `/api/*` se envían siempre a `BACKEND_ORIGIN`.
   - **Limitación pendiente de bypass directo (`ALTO`):** incluso con el Worker desplegado en un dominio propio, el hostname público `https://strangeworldsh.github.io/alexpressve/` **sigue accesible directamente sin pasar por Cloudflare**, porque GitHub Pages no permite bloquear tráfico que no provenga del Worker ni autenticar cabeceras de origen. Alternativas viables (no migradas ni desplegadas en esta fase):
     1. **Cloudflare Pages** (recomendada): alojar el build estático `dist/` directamente tras el Worker/reglas WAF por país (`ip.geoip.country ne "VE"` -> 404), retirando o redirigiendo el sitio público de GitHub Pages.
     2. **Servicio web en Render/Fly/Cloud Run tras Cloudflare**: servir `dist/` desde un origen que valide `x-alexpress-edge-secret` al igual que `server/geoBlock.ts` y desactivar GitHub Pages.
     - Nota: mientras el frontend siga publicado en `strangeworldsh.github.io`, el bloqueo geográfico **no** puede considerarse total sobre el frontend.

2. **Capa de origen (`server/geoBlock.ts` conectado en `server.ts`)**
   - Cuando `GEO_ENFORCE_EDGE_SECRET=true` en Render:
     - Exige `GEO_EDGE_SECRET` (`>= 16` caracteres) y validación en tiempo constante (`crypto.timingSafeEqual` sobre SHA-256) de la cabecera `x-alexpress-edge-secret`.
     - **Bloquea bypass directo al origen de Render** (peticiones sin secreto válido o con cabeceras falsificadas reciben **HTTP `404`**).
     - Rechaza con **HTTP `404`** cualquier país distinto de `VE` o desconocido en todas las rutas, página principal y endpoints `/api/*` (incluyendo registro, login, checkout, pagos, administración y revisión fiscal).
     - Única excepción operativa opcional: `/api/health` (controlada por `GEO_ALLOW_HEALTHCHECK=true` para el health check interno de Render; no expone datos privados).

---

## 3. Pasos manuales requeridos (infraestructura externa)

> **Importante:** nada de esto ha sido desplegado ni activado en producción.

1. Adquirir/conectar un **dominio propio** en **Cloudflare** (plan gratuito suficiente para Workers básicos) con proxy naranja activado.
2. Generar un secreto aleatorio de 32 bytes localmente:
   ```bash
   openssl rand -hex 32
   ```
   (**No guardar en Git ni compartir en el chat.**)
3. En **Render (`alexpressve-backend`)**, configurar:
   - `GEO_EDGE_SECRET` = mismo valor generado.
   - `GEO_ENFORCE_EDGE_SECRET` = `true` (**activar solo después** de que el Worker esté recibiendo todo el tráfico; de lo contrario bloquearía el acceso directo de prueba a `onrender.com`).
   - `GEO_ALLOW_HEALTHCHECK` = `true` (recomendado para no tumbar el health check de Render).
4. Copiar `cloudflare/wrangler.toml.example` a `cloudflare/wrangler.toml`, ajustar `routes` a tu dominio, cargar el secreto con:
   ```bash
   wrangler secret put ORIGIN_EDGE_SECRET
   ```
   y configurar `OFFICIAL_LOGO_DATA_URL` con el `data:image/png;base64,...` de `public/favicon-192x192.png` (17.5 KB, mismo archivo usado automáticamente por `server.ts`).
5. Actualizar `VITE_API_BASE_URL` y `TURNSTILE_HOSTNAMES` para usar el dominio protegido por Cloudflare (nunca apuntar el frontend al dominio directo de Render si deseas bloquear bypass).
6. Validar con un entorno/VPN real desde:
   - Venezuela (`VE`) → HTTP `200`.
   - Fuera de Venezuela (`US`, `CO`, etc.) → HTTP `404` con logo oficial y «Esta región no está permitida».
   - Petición directa a `https://alexpressve-backend.onrender.com/api/fiscal/status` con `cf-ipcountry: VE` falsificado y sin `x-alexpress-edge-secret` → HTTP `404`.
