# AlExpressVE Security Specification

## Data Invariants & Access Control
1. **Strict Role Separation**:
   - Roles are `comprador`, `vendedor`, `admin`, and `super_admin`.
   - `/admins_alexpress/{uid}` can only be created or modified by a `super_admin` (including the primary bootstrap administrator `carlosescalonash@gmail.com`). Users can never self-elevate to `admin` or `super_admin`.
2. **Buyer Privacy & KYC Isolation**:
   - `/compradores_alexpress/{buyerId}` contains private identity and refund Pago Móvil banking details (`cedula`, `fecha_nacimiento`, `telefono`, `direccion`, `pago_movil_reembolso`) and is readable/writable strictly by `request.auth.uid == buyerId` or verified admins. It is never exposed on public stores.
   - Buyers must be 18+ years old and explicitly consent to biometric processing before KYC submission.
   - `/biometria_verificaciones/{sessionId}` stores guided verification captures with an explicit `eliminar_despues_de` retention date, restricted strictly to the owning buyer and admins. Buyers can request/execute deletion of biometric media once reviewed or rejected.
3. **Merchant Ownership & Public Storefront Segregation**:
   - `/comercios_alexpress/{merchantId}` isolates private owner PII (`nombre_vendedor`, `rif_cedula`, `banco_receptor`, `telefono_pago`, `cedula_titular_pago`, `secret_key_hash`) to the owner and admins.
   - `/tiendas_publicas/{slug}` exposes strictly non-PII storefront fields (`nombre_tienda`, `descripcion`, `ubicacion_lat/lng`, `delivery_*`, `horarios_*`, `verificado`, `calificacion_*`). Never contains seller personal identity or bank data.
4. **Orders, Commission & Payout Integrity**:
   - No guest checkout, no cash-on-delivery, no product reservations (`reservas_alexpress` removed).
   - `/compras_generales/{purchaseId}` and `/subpedidos_alexpress/{subOrderId}` enforce server/client commission invariants: 20% commission on products only (`comision_alexpress_usd`), 80% store net (`ganancia_tienda_usd`), and 0% commission on `costo_delivery_usd`.
   - Sellers can NEVER approve buyer payments (`estado_pago`), release funds (`Disponible para transferencia`), or mark payouts `Pagado`. Only admins can verify payments and process transfers in `/liquidaciones_tiendas/{payoutId}` and refunds in `/reembolsos_alexpress/{refundId}`.
   - Once a buyer confirms delivery (`Recepción confirmada`), the sub-order transitions payout status to `Disponible para transferencia`, writes an immutable accounting record in `/registros_contables/{recordId}`, and sets `archivado: true` so active order queues stay clean.
5. **Verified Reviews**:
   - `/resenas_alexpress/{reviewId}` can only be created by an authenticated buyer owning a sub-order in state `Recepción confirmada`.
6. **Audit Trail, Support Master Gates & Temporal Integrity**:
   - `/audit_logs/{logId}` records administrative and critical financial actions (read-only for admins; append-only).
   - `/soporte_chats/{chatId}/mensajes/{msgId}` and `/tickets_soporte/{ticketId}/respuestas/{replyId}` enforce parent `get()` ownership verification and disallow non-admins from setting `remitente_rol: 'admin'`.
   - `/configuracion_alexpress/seguridad_pagos` is strictly restricted to verified admins (`isAdmin()`).
   - Non-admin users cannot emit admin-only notification events (`pago_verificado_rechazado`, `verificacion_identidad`, `reembolso_procesado`, `transferencia_comercio`).
   - All `created_at` and `updated_at` timestamps must equal `request.time`.

## Adversarial Checks (Must Return PERMISSION_DENIED)
1. Buyer `uid_A` reading or modifying `/compradores_alexpress/uid_B` -> DENIED.
2. Self-elevation of `es_administrador: true` or `rol: 'super_admin'` on create/update -> DENIED.
3. Unauthenticated user listing `/compradores_alexpress`, `/comercios_alexpress`, `/compras_generales`, `/subpedidos_alexpress`, `/liquidaciones_tiendas`, or `/reembolsos_alexpress` -> DENIED.
4. Seller modifying `estado_pago`, `estado_liquidacion`, `comision_alexpress_usd`, or creating `/liquidaciones_tiendas` -> DENIED.
5. Buyer creating a review without a `Recepción confirmada` sub-order -> DENIED.
6. Writing coordinates outside Venezuela bounds -> DENIED.
7. Buyer or merchant creating a support message/reply with `remitente_rol: 'admin'` or into another user's chat/ticket -> DENIED.
8. Non-admin reading or writing `/configuracion_alexpress/seguridad_pagos` -> DENIED.
