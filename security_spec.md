# AlExpressVE Security Specification

## Data Invariants & Access Control
1. **Strict Role Separation (Zero Legacy Elevation)**:
   - Roles are `comprador`, `vendedor`, `admin`, and `super_admin`.
   - `/admins_alexpress/{uid}` can only be created or modified by a verified `super_admin` (including the primary bootstrap administrator `carlosescalonash@gmail.com` with verified email). Users can never self-elevate to `admin` or `super_admin` — neither via `admins_alexpress` nor via `comercios_alexpress.es_administrador`.
   - `server.ts` (`verifyMerchantIsAdminFromToken`) and `firestore.rules` (`isAdmin()`) no longer trust `comercios_alexpress.es_administrador`.
2. **Buyer Privacy & KYC Isolation**:
   - `/compradores_alexpress/{buyerId}` contains private identity and refund Pago Móvil banking details (`cedula`, `fecha_nacimiento`, `telefono`, `direccion`, `pago_movil_reembolso`) and is readable/writable strictly by `request.auth.uid == buyerId` or verified admins. It is never exposed on public stores.
   - Buyers must be 18+ years old and explicitly consent to biometric processing before KYC submission.
   - `/biometria_verificaciones/{sessionId}` stores guided verification captures with an explicit `eliminar_despues_de` retention date, restricted strictly to the owning buyer and admins. Buyers can request/execute deletion of biometric media once reviewed or rejected.
   - `src/lib/firebase.ts` redacts PII (`email`, `displayName`, `photoUrl`) from client error logs.
3. **Merchant Ownership & Public Storefront Segregation**:
   - `/comercios_alexpress/{merchantId}` isolates private owner PII (`nombre_vendedor`, `rif_cedula`, `banco_receptor`, `telefono_pago`, `cedula_titular_pago`, `secret_key_hash`) to the owner and admins.
   - `/tiendas_publicas/{slug}` exposes strictly non-PII storefront fields (`nombre_tienda`, `descripcion`, `ubicacion_lat/lng`, `delivery_*`, `horarios_*`, `verificado`, `calificacion_*`). Never contains seller personal identity or bank data.
   - Self-unsuspend bypass blocked: owners cannot modify `cuenta_suspendida` or suspension metadata on `comercios_alexpress` or `tiendas_publicas`.
4. **Orders, Commission, Stock & Admin-Gated Payout Integrity**:
   - No guest checkout, no cash-on-delivery, no product reservations (`reservas_alexpress` removed).
   - `/compras_generales/{purchaseId}` and `/subpedidos_alexpress/{subOrderId}` enforce server/client commission invariants: 20% commission on products only (`comision_alexpress_usd`), 80% store net (`ganancia_tienda_usd`), and 0% commission on `costo_delivery_usd`.
   - `POST /api/orders/validate-checkout` recalculates product prices, bulk discounts, subtotals, commissions, and stock strictly from Firestore when `items` are supplied, and fails closed (`503`) if Firestore verification fails.
   - Buyer stock updates on `/productos_alexpress/{productId}` require approved, non-blocked products, strictly decreasing `stock < existing().stock`, and exact sales conservation (`Δventas_totales == -Δstock`).
   - Sellers can NEVER approve buyer payments (`estado_pago`), self-release funds (`Disponible para transferencia`), archive orders prematurely, or mark payouts `Pagado`. Marking `Entregado` requires `existing().estado == 'En camino'` plus mandatory photo/video evidence; funds stay locked until **Administración** approves the delivery proof (`adminMarkDeliveryProofReviewed`), which atomically transitions the sub-order to `Disponible para transferencia` and `archivado: true`.
5. **Raffle Privacy & Zero-PII Blocklist**:
   - `/rifas_alexpress/{raffleId}/participaciones/{entryId}` requires authentication for reads and excludes `referencia_pago` and personal data. Payment references are isolated inside `/rifas_alexpress/{raffleId}/pagos_privados/{entryId}` (readable only by buyer, store owner, or admin).
   - `/seguridad_ips_bloqueadas/{ipId}` enforces strict Zero-PII (`hasOnly` excludes `target_uid`, `target_email`, `target_nombre`). Target details are logged strictly inside admin-only `/audit_logs`.
   - `/alertas_antifraude/{alertId}` requires `usuario_uid == request.auth.uid`.
6. **Backend, SSRF, XSS, Storage & Electron Hardening**:
   - `server.ts`: `x-powered-by` disabled, `trust proxy = 1`, security headers (`X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`, HSTS in production), `origin === 'null'` rejected from wildcard CORS, fail-closed Turnstile (`503` in production without `TURNSTILE_SECRET`), raw-body HMAC verification for `/api/kyc/webhook`, rate limits on Turnstile/exchange-rate/SENIAT/image-proxy, manual-redirect SSRF validator (`safeFetchExternal`) with expanded private/reserved IPv4/IPv6 ranges, SVG rejection + `Content-Security-Policy: sandbox` on `/api/image-proxy`, bounded `idx` on `/api/product-card-svg`.
   - `storage.rules` (registered in `firebase.json`): default deny, safe filename regex, blocks `image/svg+xml` XSS, restricts video MIME types, and enforces immutability for receipts, delivery proofs, reviews, and support attachments.
   - `electron/main.cjs`: validates `REMOTE_URL` scheme (`https:` or localhost `http:`), locks `will-navigate` to trusted origins, and verifies sender origin on permission handlers and IPC handlers.
7. **Audit Trail, Support Master Gates & Temporal Integrity**:
   - `/audit_logs/{logId}` prevents non-admins from spoofing `actor_rol` in `['admin', 'super_admin', 'sistema_admin']`.
   - `/soporte_chats/{chatId}` and `/tickets_soporte/{ticketId}` owner updates are restricted via `affectedKeys().hasOnly(...)`; message/reply subcollections enforce parent `get()` ownership and disallow role spoofing.
   - `/configuracion_alexpress/seguridad_pagos` is strictly restricted to verified admins (`isAdmin()`).
   - All `created_at` and `updated_at` timestamps must equal `request.time`.

## Adversarial Checks (Must Return PERMISSION_DENIED / 4xx / 5xx)
1. Buyer `uid_A` reading or modifying `/compradores_alexpress/uid_B` -> DENIED.
2. Self-elevation of `es_administrador: true` or `rol: 'super_admin'` on create/update -> DENIED.
3. Seller marking `Entregado` and attempting `estado_liquidacion: 'Disponible para transferencia'` or `archivado: true` -> DENIED.
4. Seller modifying `estado_pago`, `comision_alexpress_usd`, or creating `/liquidaciones_tiendas` -> DENIED.
5. Merchant self-unsuspending `cuenta_suspendida` on `comercios_alexpress` or `tiendas_publicas` -> DENIED.
6. Buyer modifying `stock` without strictly decreasing or without matching `ventas_totales` delta -> DENIED.
7. Writing `referencia_pago` inside public `/rifas_alexpress/{id}/participaciones/{entryId}` or reading another user's `/pagos_privados/{entryId}` -> DENIED.
8. Writing `target_uid` / `target_email` / `target_nombre` onto `/seguridad_ips_bloqueadas/{ipId}` -> DENIED.
9. Calling `/api/image-proxy` with private/reserved IP, redirect to localhost, or `image/svg+xml` target -> BLOCKED.
10. Calling `/api/security/verify-turnstile` in production with missing `TURNSTILE_SECRET` -> `503` (fail-closed).
11. Unauthenticated user listing private collections or reading `/configuracion_alexpress/seguridad_pagos` -> DENIED.
12. Non-admin creating `audit_logs` with `actor_rol: 'admin'` or `alertas_antifraude` with another user's UID -> DENIED.
