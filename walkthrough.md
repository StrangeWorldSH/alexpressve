# AlExpressVE — Walkthrough de Seguridad (Fase 2 Hardening)

Este documento resume las protecciones aplicadas localmente. No se han ejecutado despliegues, push, merge, publicación de reglas ni el modo `--apply`.

## Archivos revisados en la ronda final

- `server/fiscal.ts`
- `server.ts`
- `src/components/FiscalPanels.tsx`
- `scripts/identity-reconcile-planner.mjs`
- `scripts/reconcile-identities.mjs`
- `tests/audit-security-e2e.test.ts`

(Además de las protecciones previas ya conservadas en `server/registration.ts`, `firestore.rules`, `console.txt`, `src/lib/api.ts`, `src/components/AuthPortal.tsx` y `package.json`.)

## Correcciones aplicadas en la ronda final

| Área | Archivo | Problema corregido | Solución aplicada |
|---|---|---|---|
| Autenticidad de respaldos vs manifiesto local | `scripts/identity-reconcile-planner.mjs`, `scripts/reconcile-identities.mjs` | Un manifiesto local con hashes coincidentes establecía `provenanceVerified: true`, lo que podía confundir consistencia local con autenticidad criptográfica oficial. | Se eliminaron `provenanceVerified` y `provenanceVerifiedBy`. Ahora se separan explícitamente `integrityValid`, `manifestConsistent`, `originAuthenticated: false`, `cryptographicOriginSignature: false` y `applyAllowed: false`. `buildReconciliationManifest()` pasó a `manifestVersion: 2`. El modo CLI `--apply` permanece bloqueado por política incluso cuando se pasan todas las banderas y un manifiesto local válido. |
| Condición de carrera TOCTOU en conciliación | `scripts/identity-reconcile-planner.mjs`, `scripts/reconcile-identities.mjs` | Intervalo entre la validación de la instantánea inicial y las escrituras en Firestore. | Se implementó `executeGuardedReconciliationWrite()` con bloqueo inmediato si `!originAuthenticated || !cryptographicOriginSignature`, cotejo inicial de `collectionsSha256` contra la instantánea viva y relectura transaccional por elemento del documento de identidad y de la cuenta origen (`updated_at`, existencia, `docType` y clave HMAC normalizada). Se documenta honestamente que `globalAtomicSnapshotLock` es `false` porque Firestore no ofrece bloqueo atómico global sobre tres colecciones completas sin límite. |
| Autenticación administrativa dentro de `executeAdminReviewRifTransaction()` | `server/fiscal.ts`, `server.ts` | La función aceptaba parámetros crudos `actorRole` y `actorUid` proporcionados por el llamador. | Se eliminaron `actorRole`, `actorUid` y `actorEmail` como entradas confiables. Ahora exige `idToken` + `authorizeAdmin`. En `server.ts` (`POST /api/fiscal/admin/review-rif`), `authorizeAdmin` valida firma, expiración y revocación mediante `adminAuth.verifyIdToken(token, true)` y resuelve el rol con `resolveVerifiedAdminFromClaims()`. Cualquier `actorRole`, `isAdmin`, `admin` o `actorUid` del cuerpo del cliente se ignora. |
| Acción obligatoria y correspondencia exacta | `server/fiscal.ts`, `server.ts` | Antes podía inferirse una acción por defecto desde `newStatus`. | `action` es ahora estrictamente obligatoria y se valida con el mapa uno a uno `MANUAL_RIF_ACTION_TO_STATUS` (`approve`→`verified`, `reject`→`rejected`, `request_correction`→`correction_required`, `mark_manual_review`→`manual_review`). Se rechaza cualquier acción omitida, desconocida o incompatible con `newStatus`. |
| Exclusividad `docType === 'RIF'` | `server/fiscal.ts`, `server.ts`, `src/components/FiscalPanels.tsx` | El flujo podía invocarse sobre comercios sin restricción estricta a `RIF`. | Se exige `docType === 'RIF'` en endpoint y transacción, se verifica `tipo_documento` almacenado en Firestore dentro de la transacción y se deshabilitan los botones de revisión RIF en `AdminFiscalPanel` para comercios que no sean `RIF`. |
| Pruebas automatizadas | `tests/audit-security-e2e.test.ts` | Faltaban pruebas para `AdminAuthorizer`/revocación, `action` obligatoria, `docType === 'RIF'`, separación de autenticidad en respaldos, bloqueo total de CLI `--apply` y carreras TOCTOU. | Suite ampliada y actualizada; todas las pruebas ejecutables pasaron. |

## Estado de verificaciones ejecutadas

- `compile_applet`: compilación exitosa.
- `lint_applet` (`tsc --noEmit`): sin errores.
- `npm test` (`tests/domain.test.ts`): **53/53** pruebas aprobadas.
- `npx tsx --test tests/security-transactions.test.ts tests/turnstile-seniat-fiscal.test.ts tests/audit-security-e2e.test.ts`: **48/48** pruebas aprobadas.
- `bun audit`: `No vulnerabilities found (checked 539 packages)`.
- `firestore.rules` y `console.txt`: idénticos byte a byte (`SHA-256: 1447a943793b69a7673b445c0562b950cecdfec057015baf55cf7a133b5c9769`).

## Limitaciones del entorno

- No existe directorio `.git` en este espacio de trabajo (no se puede verificar ni cambiar a ramas/commits de GitHub).
- No está instalado Java (`NO_JAVA`), por lo que la suite de Emulador de Firebase no puede ejecutarse en este contenedor.
- No hay secretos ni credenciales de producción configurados en el contenedor (`TURNSTILE_SECRET`, `TURNSTILE_HOSTNAMES`, `IDENTITY_HMAC_SECRET`, `GOOGLE_APPLICATION_CREDENTIALS`, `FIREBASE_SERVICE_ACCOUNT_JSON`).
- No existe aún un mecanismo de firma criptográfica oficial para respaldos externos de Firestore; por eso `originAuthenticated` permanece en `false` y `--apply` permanece bloqueado.
