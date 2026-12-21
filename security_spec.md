# AlExpressVE Security Specification

## Phase 2 Hardening Invariants & Access Control
1. **Unified Admin Roles (Custom Claim + Verified Bootstrap)**:
   - `firestore.rules` (`isAdmin()`, `isSuperAdmin()`), `storage.rules` (`isAdmin()`), and `server.ts` (`verifyMerchantIsAdminFromToken()` / `isAdminClaimOrBootstrap()`) are strictly unified on **Custom Claim `admin == true`** (+ `role == 'super_admin'` for super-admin operations) or verified bootstrap email `carlosescalonash@gmail.com` (`email_verified == true`).
   - `/admins_alexpress/{uid}` and `comercios_alexpress.es_administrador` are **NOT** trusted for privilege escalation anywhere in rules or backend.
   - CLI utility `scripts/sync-admin-claims.mjs` (backed by pure testable planner `scripts/admin-claims-planner.mjs`) paginates all Auth users (`listUsers(1000, pageToken)`), detects **stale/orphaned `admin`/`role` claims**, preserves the verified bootstrap email, fails safe on any read/list error before performing writes, defaults to `--dry-run`, and requires explicit `--apply` / `--revoke-stale`.
2. **Backend-Exclusive Checkout, Orders, Fiado, Stock & Financial Operations**:
   - `POST /api/orders/create`, `POST /api/orders/fiado/create`, `POST /api/admin/orders/review-payment`, `POST /api/admin/delivery-proofs/:proofId/approve`, `POST /api/orders/:subOrderId/cancel`, `POST /api/admin/orders/:subOrderId/resolve-cancellation`, and `POST /api/merchant/products/:productId/stock` run exclusively through **Firebase Admin SDK** (`server/firebaseAdmin.ts`, `server/securityRoutes.ts`) with fail-closed behavior (`HTTP 503`, `ADMIN_SDK_NOT_CONFIGURED`) when explicit credentials are absent.
   - `server/firebaseAdmin.ts` no longer assumes `K_SERVICE` or `GOOGLE_CLOUD_PROJECT` implies IAM permissions. It validates the JSON structure of `GOOGLE_APPLICATION_CREDENTIALS` / `FIREBASE_SERVICE_ACCOUNT_JSON` safely (without logging secrets) and reports `iamVerified: false` until live operations succeed.
   - All Firestore transactions enforce **strict read-before-write ordering** (`tx.get` completes before any `tx.set`/`tx.update`), aggregate duplicate `productId` quantities, use `stock_restaurado: true` idempotency on cancellations, and create deterministic `reembolsos_alexpress/reembolso_{subOrderId}` records atomically for already-paid cancellations/rejections.
   - **Honest payment verification limit**: AlExpressVE has **no automatic bank API integration**. Uploading a receipt or reference never approves a payment; `POST /api/admin/orders/review-payment` requires `estado_pago === 'submitted'`, conscious admin confirmation (`confirmBankVerified: true`), evidence presence, and writes an immutable `audit_logs` entry.
   - `firestore.rules` enforces `allow create: if false;` on `compras_generales` and `subpedidos_alexpress`, `allow read, write: if false;` on `idempotencias_checkout` and `sorteo_compromisos`, removes buyer `stock`/`ventas_totales` updates on `productos_alexpress`, prevents merchant `ventas_totales` mutations (POS/Fiado client code aligned accordingly), restricts `reembolsos_alexpress` creation to `isAdmin()`, and restricts `ventas_despensa` creation strictly to merchant `tienda_pos`.
   - Commercial split invariant preserved: **20% AlExpressVE commission on products ONLY / 80% store net / 0% delivery commission**.
3. **Two-Step Raffles, Legacy Reconciliation & Unbiased Server-Side Draw**:
   - `rifas_alexpress/{id}/participaciones`, `pagos_privados`, and server-only `sorteo_compromisos` enforce `allow create, update, delete: if false;` on client writes (`sorteo_compromisos` also denies client reads).
   - **Legacy tickets without explicit `estado`** map to `pendiente_conciliacion` (never auto-confirmed).
   - **Payment approval** is **admin-only**; merchants can view private references for their own raffle and reject invalid pending entries — never approve/confirm payments.
   - **Unbiased server draw (`POST /api/raffles/:raffleId/draw`)**: explicitly rejects client-supplied `winnerNumber` (`HTTP 400`), checks `estado === 'activa' && !numero_ganador` (`HTTP 409`), filters strictly to `estado === 'confirmado' && pago_verificado_admin === true` with matching `pagos_privados` (`verificado_admin === true`, `referencia_pago >= 4 chars`, matching `comprador_uid`), and selects the winner using HMAC-SHA256 rejection sampling (`selectUnbiasedWinnerIndex`).
   - Optional pre-draw commitment route `POST /api/raffles/:raffleId/commit` stores a SHA-256 commit before draw (`commit_reveal_previo`); draws without a prior commitment are honestly labeled `csprng_servidor_sin_compromiso_previo`.
4. **Render Secret File Configuration (Production Manual Step)**:
   - Mount the service account JSON as a **Render Secret File** (e.g., `/etc/secrets/firebase-service-account.json`) and set `GOOGLE_APPLICATION_CREDENTIALS=/etc/secrets/firebase-service-account.json`.
   - Recommended minimal IAM roles: `roles/datastore.user` (Firestore read/write) and `roles/firebaseauth.admin` (verify tokens / manage claims in offline CLI). Avoid `roles/owner` or `roles/editor`. Never commit service account JSON or `.env` files.
5. **SSRF/DNS Rebinding, Storage, Electron & QR Store Poster**:
   - `server.ts` (`safeFetchExternal` → `resolveAndPinExternalUrl` + `pinnedHttpRequest`) performs single-shot `dns.lookup(..., { all: true, verbatim: true })`, validates every resolved IP against private/reserved IPv4/IPv6 ranges, pins sockets via native `http/https.request` custom `lookup` with `Host` and TLS `servername` SNI, validates redirects manually (max 4 hops), and caps response bodies at 5 MB.
   - `storage.rules` enforces extension ↔ MIME matching, blocks SVG XSS, limits sizes, isolates private prefixes, and enforces immutability on receipts/delivery proofs/support attachments. **Honest limitation**: Firebase Storage Rules cannot inspect binary magic bytes.
   - `electron/main.cjs` enforces canonical `file://` matching (`fs.realpathSync` symlink-safe check against `dist/index.html`) and rejects non-empty hostnames.
   - Store QR posters (`src/lib/storePoster.ts`) generate local PNGs via HTML5 Canvas with CORS proxy fallback and strict slug parsing (`extractStoreSlugFromQr`) in the buyer camera scanner (`Html5Qrcode`).

## Dynamic Verification Status
- Transaction/concurrency/auth/raffle/claims unit & integration tests: `tests/security-transactions.test.ts` (uses strict in-memory Firestore Transaction double enforcing read-before-write).
- Prepared Emulator test suites:
  - `tests/firebase-emulator/firestore.rules.test.ts`
  - `tests/firebase-emulator/storage.rules.test.ts`
- **Emulator status in this container**: **BLOQUEADA POR ENTORNO** (`java` not installed). Run locally with Java 17+:
  `npx firebase emulators:exec --only firestore,storage "npm run test:emulator"`
