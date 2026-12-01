# AlExpressVE Security Specification (Phase 0)

## Data Invariants
1. **Merchant Ownership & PII Isolation**: `/comercios_alexpress/{merchantId}` contains private PII (`nombre_vendedor`, `email`, `rif_cedula`, `secret_key_hash`) and is strictly readable and writable only by `request.auth.uid == merchantId`.
2. **Public Storefront Segregation**: `/tiendas_publicas/{slug}` stores only non-PII public store metadata (`nombre_tienda`, `descripcion`, `ubicacion_lat/lng`, `delivery_habilitado`, etc.) and allows exact-slug `get` lookups without allowing collection scraping (`list`) by third parties.
3. **Subcollection Master Gate**: `/comercios_alexpress/{merchantId}/seguridad/*` and `/dispositivos/*` require `exists(/comercios_alexpress/$(merchantId))` and strict owner identity.
4. **RIF vs Cédula Catalog Rule**: Products in `/productos_alexpress/{productId}` require an existing merchant parent and enforce `image_source == 'google_preset'` when the merchant's `tipo_documento == 'CEDULA'`.
5. **Order Integrity & Terminal State Locking**: `/pedidos_alexpress/{orderId}` can only be created for an existing merchant with `estado == 'Pendiente'`, is readable only by the owning merchant (`vendedor_uid == request.auth.uid`), and cannot be modified once `estado == 'Entregado'`.
6. **Temporal Integrity**: All `created_at`, `updated_at`, `ultimo_acceso`, and `creado_en` timestamps must equal `request.time` (server timestamps).

## Dirty Dozen Adversarial Payloads (Must Return PERMISSION_DENIED)
1. **Identity Spoofing (Merchant)**: Authenticated user `uid_A` attempts `setDoc(/comercios_alexpress/uid_B, { uid: 'uid_B', ... })` -> DENIED (`isOwner` fails).
2. **Shadow / Ghost Field Injection**: User creates merchant with an extra `"isAdmin": true` field -> DENIED (`keys().hasOnly(...)` fails).
3. **PII Read Leak**: Authenticated user `uid_A` attempts `getDoc(/comercios_alexpress/uid_B)` -> DENIED (`isOwner` fails).
4. **Unauthenticated Merchant List Scraping**: Anonymous or `uid_A` calls `getDocs(/comercios_alexpress)` -> DENIED (`allow list: if false`).
5. **Cédula Merchant Uploading Custom Photo**: Merchant with `tipo_documento == 'CEDULA'` tries to create product with `image_source: 'upload'` -> DENIED (`get(comercios_alexpress).data.tipo_documento == 'CEDULA'` rule rejects).
6. **Orphaned Product Creation**: User without a `/comercios_alexpress/{uid}` parent tries to create `/productos_alexpress/{id}` -> DENIED (`exists(...)` fails).
7. **Out-of-Venezuela Coordinates**: Merchant tries to set `ubicacion_lat: 40.71, ubicacion_lng: -74.00` (New York) -> DENIED (Venezuela bounds guard fails).
8. **Order Status Bypass on Creation**: Buyer creates order with `estado: 'Entregado'` -> DENIED (`incoming().estado == 'Pendiente'` fails).
9. **Terminal State Tampering**: Merchant tries to change an order from `estado: 'Entregado'` back to `'Pendiente'` -> DENIED (`existing().estado != 'Entregado'` fails).
10. **Cross-Merchant Order Scraping**: Merchant `uid_A` queries `/pedidos_alexpress` where `vendedor_uid == 'uid_B'` -> DENIED (`resource.data.vendedor_uid == request.auth.uid` fails).
11. **Forged Client Timestamp**: User creates product with hardcoded `created_at` instead of `request.time` -> DENIED (`incoming().created_at == request.time` fails).
12. **ID Poisoning**: User tries to write `/productos_alexpress/bad$id*1500chars...` -> DENIED (`isValidId` regex/length guard fails).
