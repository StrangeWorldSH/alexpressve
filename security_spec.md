# AlExpressVE Security Specification

## Phase 2 Hardening Invariants & Access Control
1. **Unified Admin Roles (Custom Claim + Verified Bootstrap)**:
   - `firestore.rules` (`isAdmin()`, `isSuperAdmin()`), `storage.rules` (`isAdmin()`), and `server.ts` (`verifyMerchantIsAdminFromToken()` / `isAdminClaimOrBootstrap()`) are strictly unified on **Custom Claim `admin == true`** (+ `role == 'super_admin'` for super-admin operations) or verified bootstrap email `carlosescalonash@gmail.com` (`email_verified == true`).
   - `/admins_alexpress/{uid}` and `comercios_alexpress.es_administrador` are **NOT** trusted for privilege escalation anywhere in rules or backend.
   - CLI utility `scripts/sync-admin-claims.mjs` (`--dry-run` default, `--apply` explicit) assigns Custom Claims securely outside client code.
2. **Backend-Exclusive Checkout, Orders, Fiado, Stock & Financial Operations**:
   - `POST /api/orders/create`, `POST /api/orders/fiado/create`, `POST /api/admin/orders/review-payment`, `POST /api/admin/delivery-proofs/:proofId/approve`, `POST /api/orders/:subOrderId/cancel`, and `POST /api/merchant/products/:productId/stock` run exclusively through **Firebase Admin SDK** (`server/firebaseAdmin.ts`, `server/securityRoutes.ts`) with fail-closed behavior (`HTTP 503`, `ADMIN_SDK_NOT_CONFIGURED`) when IAM credentials are absent.
   - `POST /api/orders/validate-checkout` recalculates product prices, bulk discounts, subtotals, commissions (20% products / 80% store net / 0% delivery), and **delivery fees** server-side from `tiendas_publicas`.
   - `firestore.rules` enforces `allow create: if false;` on `compras_generales` and `subpedidos_alexpress`, `allow read, write: if false;` on `idempotencias_checkout`, removes buyer `stock`/`ventas_totales` updates on `productos_alexpress`, prevents merchant `ventas_totales` mutations, restricts `reembolsos_alexpress` creation to `isAdmin()`, and restricts `ventas_despensa` creation strictly to merchant `tienda_pos`.
3. **Two-Step Raffles & Legacy Ticket Reconciliation**:
   - `rifas_alexpress/{id}/participaciones` and `pagos_privados` enforce `allow create, update, delete: if false;` on client writes.
   - Participation (`POST /api/raffles/:raffleId/participate`), review (`POST /api/raffles/:raffleId/entries/:entryId/review`), and draw (`POST /api/raffles/:raffleId/draw`) execute exclusively via backend Admin SDK with atomic transactions and immutable `audit_logs`.
   - **Legacy tickets without explicit `estado`** map to `pendiente_conciliacion` (never auto-confirmed).
   - **Payment approval** is **admin-only** (`requireAdminClaimAuth`); merchants can view private references for their own raffle and reject invalid pending entries — never approve/confirm or draw directly.
   - **Draw eligibility**: only entries with `estado === 'confirmado'`, `pago_verificado_admin === true`, and valid `pagos_privados` evidence (`referencia_pago >= 4 chars`) can win.
4. **Buyer Privacy, KYC & Zero-PII Blocklist**:
   - `/compradores_alexpress/{buyerId}` is strictly isolated to `request.auth.uid == buyerId` or unified `isAdmin()`.
   - `/rifas_alexpress/{id}/pagos_privados/{entryId}` is readable strictly by buyer, raffle owner, or admin.
   - `/seguridad_ips_bloqueadas/{ipId}` forbids PII fields (`target_uid`, `target_email`, `target_nombre`).
5. **SSRF/DNS Rebinding, Storage & Electron Hardening**:
   - `server.ts` (`safeFetchExternal` → `resolveAndPinExternalUrl` + `pinnedHttpRequest`) performs single-shot `dns.lookup(..., { all: true, verbatim: true })`, validates every resolved IP against private/reserved IPv4/IPv6 ranges, pins sockets via native `http/https.request` custom `lookup` with `Host` and TLS `servername` SNI, validates redirects manually (max 4 hops), and caps response bodies at 5 MB.
   - `storage.rules` enforces strict extension ↔ MIME matching (`isSafeRasterImage`, `isSafeDocumentOrImage`, `isSafeVideo`, `isSafePlainText`), blocks SVG XSS, limits sizes, isolates private prefixes, and enforces immutability on receipts/delivery proofs/support attachments. **Honest limitation**: Firebase Storage Rules cannot inspect binary magic bytes.
   - `electron/main.cjs` enforces canonical `file://` matching (`PACKAGED_INDEX_PATH`) and rejects non-empty hostnames (`file://remote-host/...`), plus origin checks on `will-navigate`, permission handlers, and IPC handlers.

## Dynamic Verification Status
- Prepared Emulator test suites:
  - `tests/firebase-emulator/firestore.rules.test.ts`
  - `tests/firebase-emulator/storage.rules.test.ts`
- **Status in this container**: **NOT EXECUTED** (`java: not found`). Run locally with Java 17+:
  `npx firebase emulators:exec --only firestore,storage "npm run test:emulator"`
