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
2. **Sorteos imparciales en servidor y conciliación histórica (`server/securityRoutes.ts`, `firestore.rules`, `console.txt`, `MerchantDashboard.tsx`)**:
   - `/api/raffles/:raffleId/draw` rechaza cualquier `winnerNumber` enviado por el cliente (`HTTP 400`).
   - Filtra estrictamente boletos `confirmado` + `pago_verificado_admin === true` + evidencia válida en `pagos_privados` (`verificado_admin === true`, referencia >= 4 chars, mismo `comprador_uid`).
   - Usa muestreo sin sesgo (`HMAC-SHA256` con rejection sampling) y bloqueo contra sorteos concurrentes (`HTTP 409`).
   - Nuevo endpoint opcional `/api/raffles/:raffleId/commit` (colección server-only `sorteo_compromisos`, denegada en reglas cliente). Si hubo compromiso previo reporta `commit_reveal_previo`; si no, reporta honestamente `csprng_servidor_sin_compromiso_previo`.
3. **Detección de claims administrativos obsoletos (`scripts/sync-admin-claims.mjs`, `scripts/admin-claims-planner.mjs`)**:
   - Pagina `auth.listUsers(1000, pageToken)` para detectar cuentas huérfanas que conservan `admin: true` o `role`.
   - Preserva el correo bootstrap verificado (`carlosescalonash@gmail.com`).
   - Aborta sin escribir si falla alguna lectura (`fail-safe`). Mantiene `--dry-run` por defecto y exige `--apply` / `--revoke-stale`.
4. **Validación de credenciales Admin SDK (`server/firebaseAdmin.ts`)**:
   - Deja de asumir permisos IAM por presencia de `K_SERVICE` o `GOOGLE_CLOUD_PROJECT`. Valida estructura JSON de cuenta de servicio sin exponer secretos e informa `iamVerified: false`.
5. **Alineación cliente con reglas endurecidas (`src/lib/api.ts`, `AdminConsole.tsx`)**:
   - Rechazo por tienda (`updateSubOrderFulfillment`) y resolución de cancelación (`adminResolveCancellationRequest`) migrados a endpoints backend.
   - Eliminadas mutaciones cliente de `ventas_totales` en transacciones POS/Fiado (`createDespensaSale`, `confirmBuyerFiadoRequest`, `confirmSellerFiadoAndDeductStock`, `verifyDespensaSalePayment`).
   - Casilla obligatoria de verificación bancaria manual en `AdminConsole.tsx` con aviso explícito de ausencia de integración bancaria automática.
6. **Electron (`electron/main.cjs`)**:
   - `isTrustedFileUrl()` ahora usa `fs.realpathSync` cuando los archivos existen para evitar bypass mediante enlaces simbólicos fuera de `dist/`.
7. **Póster promocional QR descargable y escáner en Compradores (`src/lib/storePoster.ts`, `MerchantDashboard.tsx`, `PublicStorefront.tsx`, `BuyerMarketplace.tsx`)**:
   - Botón **"Descargar poster promocional"** en el inicio de cada tienda (`MerchantDashboard.tsx`) y en la ficha pública (`PublicStorefront.tsx`) que exporta un **PNG 1080×1520** con nombre de tienda, hasta 4 fotos de productos (fallback con `/api/image-proxy` y placeholder) y código QR hacia `?tienda=<slug>`.
   - Escáner con cámara de `BuyerMarketplace.tsx` (`Html5Qrcode`) actualizado para detectar QR de tienda y abrirla directamente mediante `openStoreDetail(slug)`, conservando el escaneo de códigos de barras.

## PoC Verification
- Suite de integración transaccional real (`tests/security-transactions.test.ts`): **ejecutada** contra un doble estricto de transacciones Firestore que falla ante cualquier lectura posterior a una escritura (`tx.get` tras `tx.set`/`tx.update`). Cubre los 10 escenarios obligatorios (aprobación multi-subpedido, cancelación multi-producto, doble cancelación concurrente, doble sorteo concurrente, sorteo solo pendientes/antiguos, `winnerNumber` del cliente, aprobación sin admin, idempotencia de orden, claims obsoletos + bootstrap + fail-safe, y parser QR de tienda).
- Firebase Emulator Suite (`tests/firebase-emulator/firestore.rules.test.ts`, `storage.rules.test.ts`): **BLOQUEADA POR ENTORNO** (`java` no está instalado en este contenedor).
- `bun audit`: **6 vulnerabilidades transitivas** reportadas en dependencias (`@grpc/grpc-js`, `websocket-driver`, `minimatch`). No se ejecutaron upgrades mayores ciegos.
- Despliegue a producción, publicación de reglas y merge a `main`: **NO ejecutados**.
