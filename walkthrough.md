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

## Verification Notes
- Suite transaccional y de seguridad (`tests/security-transactions.test.ts`): cubre los 10 escenarios vigentes (aprobación multi-subpedido, cancelación multi-producto, doble cancelación concurrente, eliminación total de rifas, aislamiento/prioridad de fotos en póster QR, fallback CORS + `/api/image-proxy`, checkout Fiado, creación idempotente 20%/80%/0%, liberación de evidencia/cancelación admin, claims obsoletos + bootstrap + validador de cuenta de servicio y parser QR).
- Firebase Emulator Suite (`tests/firebase-emulator/firestore.rules.test.ts`, `storage.rules.test.ts`): **BLOQUEADA POR ENTORNO** (`java` no está instalado en este contenedor).
- Prueba física de cámara y verificación visual de PNG descargado en navegador real: **NO EJECUTADAS** en este contenedor.
- Despliegue a producción, publicación de reglas, push remoto y merge a `main`: **NO ejecutados**.
