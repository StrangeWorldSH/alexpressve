# AlExpressVE — Walkthrough de Seguridad (Fase 2 Hardening)

Este documento resume las protecciones aplicadas en la rama `security/phase-2-hardening` sobre el commit base `e18811e` sin desplegar cambios a producción.

## Cambios implementados en Fase 2
1. **Checkout, pedidos, Fiado, stock y operaciones financieras en backend (`server/firebaseAdmin.ts`, `server/securityRoutes.ts`, `server.ts`, `firestore.rules`)**:
   - Se incorporó Firebase Admin SDK (singleton lazy fail-closed HTTP `503` si faltan credenciales IAM).
   - Se crearon rutas transaccionales: `POST /api/orders/create`, `POST /api/orders/fiado/create`, `POST /api/admin/orders/review-payment`, `POST /api/admin/delivery-proofs/:proofId/approve`, `POST /api/orders/:subOrderId/cancel`, `POST /api/merchant/products/:productId/stock` y `GET /api/security/admin-sdk-status`.
   - `POST /api/orders/validate-checkout` recalcula tarifas de envío desde `tiendas_publicas` (conservando comisión del 20% sobre productos, 80% neto tienda y 0% delivery).
   - `firestore.rules` bloquea `create` directo en `compras_generales` y `subpedidos_alexpress`, bloquea `idempotencias_checkout`, retira la rama de comprador sobre `stock`/`ventas_totales`, impide que vendedores alteren `ventas_totales` o liberen liquidaciones, y limita `ventas_despensa` cliente a `tienda_pos`.
2. **Rifas de dos pasos y conciliación histórica (`server/securityRoutes.ts`, `firestore.rules`, `src/lib/api.ts`, `BuyerMarketplace.tsx`, `MerchantDashboard.tsx`, `AdminConsole.tsx`)**:
   - `participaciones` y `pagos_privados` bloquean escrituras directas desde cliente (`allow create, update, delete: if false;`).
   - Los boletos antiguos sin campo `estado` se mapean a **`pendiente_conciliacion`** (nunca auto-confirmados).
   - La aprobación de pagos es **exclusiva de Admin** en backend con `audit_logs`. El comercio solo puede ver referencias privadas de su propia rifa y rechazar participaciones inválidas.
   - El sorteo exige `estado === 'confirmado'`, `pago_verificado_admin === true` y documento válido en `pagos_privados`.
3. **Roles administrativos unificados (`firestore.rules`, `storage.rules`, `server.ts`, `scripts/sync-admin-claims.mjs`)**:
   - Firestore, Storage y Express exigen exclusivamente **Custom Claim `admin == true`** (+ `role == 'super_admin'`) o correo bootstrap verificado (`carlosescalonash@gmail.com`).
   - Se añadió `scripts/sync-admin-claims.mjs` (`--dry-run` por defecto, `--apply` explícito).
4. **DNS rebinding/SSRF, Storage MIME↔extensión y Electron `file://` (`server.ts`, `storage.rules`, `electron/main.cjs`)**:
   - `safeFetchExternal()` resuelve DNS una sola vez (`dns.lookup`), valida IPs públicas y fija el socket mediante `http/https.request` con `Host` y TLS SNI, redirecciones manuales y tope de 5 MB.
   - `storage.rules` valida coherencia extensión↔MIME (SVG bloqueado, límites de tamaño, inmutabilidad). **Nota honesta:** Storage Rules no inspecciona magic bytes binarios.
   - `electron/main.cjs` valida `file://` de forma canónica contra `dist/index.html` y rechaza hostnames remotos.

## Pruebas preparadas y limitaciones honestas
- Suites preparadas para Firebase Emulator Suite (`tests/firebase-emulator/firestore.rules.test.ts` y `tests/firebase-emulator/storage.rules.test.ts`): **NO EJECUTADAS** en este contenedor porque **`java` no está instalado**.
- Despliegue a producción: **NO ejecutado** (pendiente de autorización explícita del usuario y configuración de Secret File en Render).
