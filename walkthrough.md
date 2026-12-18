# AlExpressVE — Walkthrough de Seguridad (Auditoría REDTEAM Integral)

# Security Summary

1. **Control de Acceso y Prevención de Escalada de Privilegios (`firestore.rules`, `server.ts`)**:
   - Se eliminó definitivamente el respaldo heredado `comercios_alexpress.es_administrador == true` tanto de `isAdmin()` en `firestore.rules` como de `verifyMerchantIsAdminFromToken()` en `server.ts`, exigiendo ahora verificación estricta contra `/admins_alexpress/{uid}` o el correo bootstrap verificado / custom claim `admin`.
   - `isValidMerchant` obliga a que `es_administrador` esté ausente o sea `false`; se eliminó la rama de autocreación `isOwner(uid) && isAdmin()` en `/admins_alexpress/{uid}`.
   - Se cerró el bypass de auto-reactivación en `comercios_alexpress` y `tiendas_publicas` (verificación explícita de `cuenta_suspendida == false`).
   - `audit_logs` impide que usuarios no administradores falsifiquen `actor_rol` (`admin`, `super_admin`, `sistema_admin`) y `alertas_antifraude` exige `usuario_uid == request.auth.uid`.
2. **Integridad Comercial, Stock y Liberación de Fondos Validada por Admin (`firestore.rules`, `src/lib/api.ts`, `server.ts`, `AdminConsole.tsx`, `TermsModal.tsx`, `HelpAssistant.tsx`)**:
   - **Fin de la autoliberación por parte del vendedor**: cuando un comercio marca un pedido como `Entregado` (solo permitido desde `En camino` con evidencia fotográfica o de video obligatoria), `estado_liquidacion` y `archivado` permanecen bloqueados. Únicamente **Administración**, al aprobar la evidencia mediante `adminMarkDeliveryProofReviewed()`, ejecuta un lote atómico que marca la evidencia como revisada y libera el subpedido a **`Disponible para transferencia`**.
   - **Checkout recalculado en servidor (fail-closed)**: `src/lib/api.ts` envía `items: [{ productId, quantity }]` a `POST /api/orders/validate-checkout`; `server.ts` consulta `productos_alexpress` en Firestore, valida pertenencia, aprobación, ausencia de bloqueo y stock suficiente, recalcula precios unitarios y descuentos por volumen del lado del servidor y devuelve HTTP `503` si la validación en Firestore falla.
   - **Conservación de stock/ventas y calificaciones**: `productos_alexpress` exige producto aprobado y no bloqueado, `stock < existing().stock` y `(Δventas_totales == -Δstock)`. Las calificaciones de tiendas y productos, así como `numeros_vendidos` en rifas, exigen incremento estricto `+1`.
   - Rechazos por tienda (`Rechazado por tienda`) restringidos a `['Pago aprobado', 'Pedido recibido por la tienda']`.
3. **Privacidad y Aislamiento de PII (`firestore.rules`, `src/lib/api.ts`, `src/lib/firebase.ts`)**:
   - **`pagos_privados` en rifas**: se retiró `referencia_pago` de la subcolección `/participaciones` (que ahora además exige sesión iniciada) y se aisló en `/rifas_alexpress/{raffleId}/pagos_privados/{entryId}` legible únicamente por comprador, comercio creador o administrador.
   - **Zero-PII en lista de IPs bloqueadas**: `seguridad_ips_bloqueadas` prohíbe `target_uid`, `target_email` y `target_nombre` (el resumen administrativo solo se registra en `audit_logs`).
   - **Redacción de errores en cliente**: `buildFirestoreError` en `src/lib/firebase.ts` deja de volcar `email`, `displayName` y `photoUrl` en la consola del navegador.
   - Actualizaciones de propietario en `soporte_chats` y `tickets_soporte` acotadas con `affectedKeys().hasOnly(...)`.
4. **Endurecimiento de Backend, SSRF, XSS, CAPTCHA y Webhooks (`server.ts`, `src/lib/api.ts`)**:
   - `app.disable('x-powered-by')`, `app.set('trust proxy', 1)`, cabeceras `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Permissions-Policy` y `Strict-Transport-Security` en producción; CORS rechaza `Origin: null` y deja de emitir `*`.
   - `getClientIp()` confía en `req.ip` (regido por `trust proxy = 1`) en lugar de cabeceras falsificables del cliente (`cf-connecting-ip` / primer salto de `x-forwarded-for`).
   - **Turnstile fail-closed**: en `NODE_ENV === 'production'`, `POST /api/security/verify-turnstile` responde HTTP `503` si falta `TURNSTILE_SECRET`; en cliente, `verifyTurnstileCaptcha` solo permite respaldo offline cuando `isStaticNoBackendHost()` es verdadero.
   - **SSRF con validación por salto**: se añadió `safeFetchExternal()` con `redirect: 'manual'` validando cada `Location` mediante `assertSafeExternalUrl()` y se amplió `isPrivateIp()` (rangos TEST-NET, `198.18.0.0/15`, multicast/reservados IPv4 `>=224`, IPv6 `fe80–febf`, `ff*`, `2001:db8:*`, `64:ff9b:*`).
   - **XSS en imágenes/SVG**: `/api/image-proxy` rechaza `image/svg+xml`, valida lista blanca de tipos de imagen y añade `X-Content-Type-Options: nosniff` + `Content-Security-Policy: sandbox`; `/api/product-card-svg` acota `idx` entre `1` y `4` y añade las mismas cabeceras.
   - **Webhook KYC con cuerpo crudo**: `express.json({ verify })` preserva `rawBody` para verificación HMAC exacta en `/api/kyc/webhook`.
   - Límites de tasa por IP en `/api/security/verify-turnstile`, `/api/exchange-rate`, `/api/seniat/verify` y `/api/image-proxy`.
5. **Firebase Storage y Electron (`firebase.json`, `storage.rules`, `electron/main.cjs`)**:
   - `firebase.json` ahora registra `"storage": { "rules": "storage.rules" }`.
   - `storage.rules` reescrito con denegación global por defecto, validación de nombre de archivo, bloqueo de `image/svg+xml`, lista blanca de videos (`mp4|webm|quicktime`) e inmutabilidad de comprobantes, evidencias de entrega, reseñas y adjuntos de soporte.
   - `electron/main.cjs` valida el esquema de `REMOTE_URL` (`https:` o `localhost`), bloquea navegación fuera del origen confiable (`will-navigate`) y verifica el origen del emisor en permisos e IPC handlers.
6. **Sincronización y Consistencia**:
   - `console.txt` sincronizado byte por byte con `firestore.rules`.
   - `security_spec.md` actualizado con los nuevos invariantes y pruebas adversariales.

---

## PoC Verification

1. **Verificación de reglas y sincronización**:
   - `sha256sum firestore.rules console.txt` → hashes idénticos (`console.txt` sincronizado byte a byte).
   - Validación automatizada en `tests/domain.test.ts` (pruebas #37 y #52): cero operadores ternarios en `firestore.rules`, todas las funciones auxiliares declaradas antes de `match /admins_alexpress/`, cero llamadas a funciones no definidas, y verificación de invariantes en `firestore.rules`, `storage.rules`, `firebase.json`, `server.ts`, `src/lib/api.ts`, `src/lib/firebase.ts` y `electron/main.cjs`.
2. **Limitaciones declaradas honestamente**:
   - `npx eslint firestore.rules storage.rules` no está disponible en el entorno local (`eslint: not found`).
   - Firebase Emulator Suite no está instalado en este contenedor, por lo que no se ejecutaron pruebas dinámicas contra el emulador.
   - Las reglas **NO fueron desplegadas a producción** por instrucción expresa del usuario.
   - `bun audit` reportó 6 vulnerabilidades en dependencias transitivas (`@grpc/grpc-js@1.9.16`, `websocket-driver@0.8.1`, `minimatch@11.0.9`).
3. **Segunda auditoría REDTEAM independiente (hallazgos adicionales cerrados)**:
   - Se reemplazó el `fetch` directo en la moderación de imágenes con IA (`server.ts`, línea 6403) por `safeFetchExternal()` para impedir bypass SSRF por redirecciones HTTP.
   - Se eliminó la elevación residual `es_administrador` en el cliente (`src/lib/api.ts`: `mapFirestoreMerchant` y resolución de contexto; `src/App.tsx`: login de comercio) para evitar bypass de UI administrativa o exención indebida de bloqueo IP.
4. **Compilación, tipado y pruebas automatizadas (verificados)**:
   - `compile_applet` (`vite build`) → exitoso (`Build succeeded - the applet is compiled`).
   - `lint_applet` (`tsc --noEmit`) → exitoso sin errores.
   - `npm test` → **52 / 52 pruebas aprobadas** (0 fallidas, incluida la nueva suite #52 de invariantes de seguridad).
   - `sha256sum firestore.rules console.txt` → `96aaff7d7f1bcb85f6a5dd60c42b0fa9d3bd7b9c9d22fcca6c7dbd30cfb77ff0` en ambos archivos.
