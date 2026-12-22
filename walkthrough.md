# AlExpressVE — Walkthrough de Seguridad (Fase 2 Hardening)

Este documento resume las protecciones aplicadas en la rama `security/phase-2-hardening` sin desplegar cambios ni reglas a producción.

# Security Summary

## Cambios críticos y mejoras aplicadas
1. **Transacciones Firestore estrictas (lecturas antes de escrituras) en `server/securityRoutes.ts`**:
   - `/api/admin/orders/review-payment`: lee `compras_generales` y `subpedidos_alexpress` **antes** de escribir; exige estado `submitted`, confirmación bancaria manual consciente (`confirmBankVerified: true`) y evidencia válida; registra `revisado_por_email`, `nota_verificacion_admin`, `verificacion_bancaria_automatica: false` y `audit_logs`.
   - `/api/orders/:subOrderId/cancel`: elimina lectura/escritura intercalada en el bucle de productos, agrega cantidades por `productId`, lee todos los productos/reembolso/comprador antes de escribir, añade guard **`stock_restaurado: true`** contra doble reposición y crea `reembolsos_alexpress/reembolso_{subOrderId}` atómicamente si el pedido ya estaba pagado.
   - `/api/orders/fiado/create` y `/api/orders/create`: leen idempotencia, comprador, todas las tiendas y todos los productos únicos antes de ejecutar cualquier escritura; corrigen `foto_url || imagen_url` en subpedidos; preservan **20% comisión / 80% tienda / 0% delivery**.
   - `/api/admin/delivery-proofs/:proofId/approve`: valida `revisada_admin !== true`, `sub.estado === 'Entregado'` y `sub.estado_pago === 'approved'` antes de liberar saldo.
   - `/api/admin/orders/:subOrderId/resolve-cancellation`: nuevo endpoint admin atómico que reemplaza las escrituras directas del cliente.
2. **Eliminación completa del sistema de rifas y sorteos (`server/securityRoutes.ts`, `src/`, `firestore.rules`, `console.txt`, `firebase-blueprint.json`, `tests/`)**:
   - Retirados los 4 endpoints backend (`/api/raffles/:raffleId/{participate,commit,draw}` y `/entries/:entryId/review`), helpers criptográficos, tipos (`RaffleRecord`, `RaffleEntryRecord`, `rifa_resultado`), funciones de `src/lib/api.ts`, pestañas/modales/accesos en `MerchantDashboard.tsx`, `BuyerMarketplace.tsx`, `AdminConsole.tsx`, y respuestas de ayuda local en `src/lib/localAiEngine.ts`.
   - Eliminados los bloques `match /rifas_alexpress` y `match /sorteo_compromisos` de `firestore.rules` y sincronizado `console.txt` byte a byte. **No se borró ninguna colección ni documento histórico en Firestore**: quedan protegidos e inaccesibles desde cliente por *default deny*.
   - Conservadas las dependencias `qrcode`, `@types/qrcode` y `html5-qrcode` porque siguen siendo usadas por el póster promocional QR y el escáner con cámara.
3. **Detección de claims administrativos obsoletos (`scripts/sync-admin-claims.mjs`, `scripts/admin-claims-planner.mjs`)**:
   - Pagina `auth.listUsers(1000, pageToken)` para detectar cuentas huérfanas que conservan `admin: true` o `role`.
   - Preserva el correo bootstrap verificado (`carlosescalonash@gmail.com`).
   - Aborta sin escribir si falla alguna lectura (`fail-safe`). Mantiene `--dry-run` por defecto y exige `--apply` / `--revoke-stale`.
4. **Validación de credenciales Admin SDK (`server/firebaseAdmin.ts`)**:
   - Deja de asumir permisos IAM por presencia de `K_SERVICE` o `GOOGLE_CLOUD_PROJECT`. Valida estructura JSON de cuenta de servicio sin exponer secretos e informa `iamVerified: false`.
   - `render.yaml` declara `GOOGLE_APPLICATION_CREDENTIALS` con `sync: false` sin secretos embebidos.
5. **Alineación cliente con reglas endurecidas (`src/lib/api.ts`, `AdminConsole.tsx`)**:
   - Rechazo por tienda (`updateSubOrderFulfillment`) y resolución de cancelación (`adminResolveCancellationRequest`) migrados a endpoints backend.
   - Eliminadas mutaciones cliente de `ventas_totales` en transacciones POS/Fiado (`createDespensaSale`, `confirmBuyerFiadoRequest`, `confirmSellerFiadoAndDeductStock`, `verifyDespensaSalePayment`).
   - Casilla obligatoria de verificación bancaria manual en `AdminConsole.tsx` con aviso explícito de ausencia de integración bancaria automática.
6. **Electron (`electron/main.cjs`)**:
   - `isTrustedFileUrl()` usa `fs.realpathSync` cuando los archivos existen para evitar bypass mediante enlaces simbólicos fuera de `dist/`.
7. **Póster promocional QR descargable y escáner en Compradores (`src/lib/storePoster.ts`, `MerchantDashboard.tsx`, `PublicStorefront.tsx`, `BuyerMarketplace.tsx`)**:
   - Botón **«Descargar póster promocional»** en el inicio de cada tienda (`MerchantDashboard.tsx`) y en la ficha pública (`PublicStorefront.tsx`) que exporta un **PNG 1080×1520** con nombre de tienda, insignia de verificación cuando corresponde, **hasta 4 fotos reales aisladas estrictamente al `merchantId` de la tienda** (`fotoUrl → imageUrl → imagenUrl`, bloqueo de esquemas inseguros/SVG), fallback CORS + `/api/image-proxy` (incluido Cloudinary) con tarjeta placeholder coherente si falla, y código QR hacia `?tienda=<slug>` sin datos privados.
   - Escáner con cámara de `BuyerMarketplace.tsx` (`Html5Qrcode`) detecta QR de tienda (`openStoreDetail(slug)`) y códigos de barras como EAN-13 (`setSearchQuery(code)`).
8. **Identidades únicas, bloqueo de liberación de identidades activas y cédula del representante legal (`server/registration.ts`, `firestore.rules`, `console.txt`, `scripts/reconcile-identities.mjs`)**:
   - `executeAdminReleaseIdentityTransaction()` rechaza con `409` cualquier intento de liberar identidades `activa`, `pendiente_perfil` o `reservada` con UID vinculado; solo permite recuperar reservas `reservada` abandonadas sin UID ni perfil asociado, dejando registro inmutable en `auditoria_identidades`.
   - Para comercios registrados con `RIF`, la cédula del representante legal (`cedula_representante`) se valida, normaliza y reserva atómicamente con HMAC-SHA256 junto al RIF, se revierte si falla Auth/perfil y permanece inmutable desde cliente en `firestore.rules` / `console.txt`.
   - Planificador de conciliación de identidades legadas (`scripts/identity-reconcile-planner.mjs` y `scripts/reconcile-identities.mjs`) en modo `--dry-run` por defecto: detecta duplicados entre roles y documentos inválidos sin elegir ganadores automáticamente ni tocar Firebase Auth; `--apply` exige `--backup-confirmed` y `--backup-file=<ruta>`.
9. **Eliminación total de consultas automáticas al SENIAT y flujo manual de revisión de RIF (`server.ts`, `server/fiscal.ts`, `src/lib/api.ts`, `src/components/AuthPortal.tsx`, `src/components/FiscalPanels.tsx`)**:
   - Retirados `verifyDocumentWithSeniat()` y `POST /api/seniat/verify` del backend, y eliminadas las llamadas de red desde `src/lib/api.ts`. Solo queda validación local de formato y dígito de control Módulo-11.
   - Los comercios nacen en estado `pending` y ven **`Estado de verificación del RIF`** con 4 estados (`Pendiente de revisión`, `Verificado por administración`, `Rechazado`, `Requiere corrección`), texto de aprobación honesto (`"RIF revisado y aprobado por el equipo de AlExpressVE."`), motivo de rechazo/corrección y formulario controlado de reenvío (`POST /api/fiscal/merchant/resubmit-rif`) que siempre reinicia a `pending`.
   - El panel **`Verificación manual de RIF`** exige confirmación manual explícita y evidencia para aprobar, motivo para rechazar o solicitar corrección, persiste atómicamente en `comercios_alexpress` y `auditoria_fiscal_rif` (con `rif_protegido` HMAC y `verificacion_oficial: false`), y expone el historial auditado vía `GET /api/fiscal/admin/history/:merchantUid`.

## PoC Verification
- Pruebas unitarias y transaccionales ejecutadas:
  - `npm test` (`tests/domain.test.ts`), `tests/security-transactions.test.ts`, `tests/turnstile-seniat-fiscal.test.ts` y `tests/audit-security-e2e.test.ts` (bloqueo de liberación de identidades activas/pendientes/con UID, reserva dual RIF + cédula de representante, cero rutas/funciones de consulta automática al SENIAT, revisión manual de RIF con confirmación y auditoría, reenvío de RIF reiniciando a `pending`, planificador de conciliación en seco y sincronización byte a byte de `firestore.rules` con `console.txt`).
  - Simulación `--dry-run` del planificador de conciliación verificada con datos sintéticos (no con Firestore real por falta de credenciales en este contenedor).
- Compilación y verificación de tipos: `compile_applet` y `lint_applet` (`tsc --noEmit`).
- No ejecutado por límites del entorno actual:
  - Repositorio Git ausente en este contenedor (no existe `.git`), por lo que no se confirmó rama/commit local.
  - Firebase Emulator Suite (`tests/firebase-emulator/firestore.rules.test.ts`, `storage.rules.test.ts`): **BLOQUEADA POR ENTORNO** (`java` no está instalado).
  - Pruebas extremo a extremo contra Render, Cloudflare Turnstile y Firestore en producción (faltan `TURNSTILE_SECRET`, `TURNSTILE_HOSTNAMES`, `IDENTITY_HMAC_SECRET`, `GOOGLE_APPLICATION_CREDENTIALS`).
  - Prueba física de cámara y verificación visual de PNG descargado en navegador real.
- Despliegue a producción, publicación de reglas, push remoto, merge a `main` y ejecución de `reconcile-identities.mjs --apply`: **NO ejecutados**.
