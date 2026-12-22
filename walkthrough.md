# AlExpressVE — Walkthrough de Seguridad (Fase 2 Hardening)

Este documento resume las protecciones aplicadas localmente. No se han ejecutado despliegues, push, merge ni publicación de reglas a producción.

# Security Summary

**Reviewed Files**: 12 (`server/fiscal.ts`, `server/registration.ts`, `server.ts`, `scripts/identity-reconcile-planner.mjs`, `scripts/reconcile-identities.mjs`, `firestore.rules`, `console.txt`, `src/lib/api.ts`, `src/components/AuthPortal.tsx`, `src/components/FiscalPanels.tsx`, `package.json`, `tests/audit-security-e2e.test.ts`)
**Issues Resolved**: 8

### Issues Resolved
| Area | File | Line | What Was Happening | Impact | Status | How It Was Fixed |
|---|---|---|---|---|---|---|
| Cédula del representante legal opcional | `server/registration.ts` | 414 | Un comercio con `RIF` podía omitir `representativeCedula` y se validaba después de Turnstile. | High | Fixed | Ahora `representativeCedula` es obligatoria y se valida como cédula venezolana antes de Turnstile, Auth y reserva atómica; también se marcó obligatoria en `AuthPortal.tsx`. |
| Confirmación manual de RIF débil | `server/fiscal.ts` | 653 | `executeAdminReviewRifTransaction` solo bloqueaba `manualReviewConfirmed === false`, permitiendo que una llamada interna con valor omitido aprobara el RIF. | High | Fixed | Se endureció a `manualReviewConfirmed !== true` (booleano estricto) tanto en `server/fiscal.ts` como en `server.ts`. |
| Fuente y coherencia interna de aprobación RIF | `server/fiscal.ts` | 594 | `executeAdminReviewRifTransaction` no validaba internamente `source` contra una lista exclusiva manual, permitía contradicciones entre `action` y `newStatus`, no validaba `actorUid` no vacío y omitía el cotejo de documento cuando `storedDoc` estaba vacío. | High | Fixed | Se añadió `ALLOWED_MANUAL_RIF_SOURCES` (`admin_manual_review`, `seniat_portal_manual`), validación de `actorUid`, validación de `action`/`newStatus`, rechazo de `storedDoc` vacío al aprobar y `verificacion_oficial: false` constante. |
| Orden de lectura/escritura en transacción de reenvío RIF | `server/registration.ts` | 1076 | En `executeMerchantResubmitRifTransaction`, `tx.get` de representante legal y tienda pública se ejecutan después de `tx.set` / `tx.update`. | High | Fixed | Todas las lecturas (`tx.get`) se ejecutan ahora antes de cualquier escritura (`tx.set` / `tx.update` / `tx.create`). |
| Checksums opcionales, duplicados y falta de procedencia en respaldos | `scripts/identity-reconcile-planner.mjs`, `scripts/reconcile-identities.mjs` | 215, 29 | `collectionsSha256` solo se verificaba si venía incluido, no se detectaban IDs duplicados dentro de una colección, no existía manifiesto externo de procedencia ni control de divergencia con los datos en vivo antes de escribir. | High | Fixed | Ahora `collectionsSha256` es obligatorio, se rechazan IDs duplicados, se exige `--backup-manifest=<ruta>` con metadatos y sumas coincidentes (indicando honestamente `cryptographicOriginSignature: false`), se exige `--apply-confirmed` y se aborta si los datos en vivo de Firestore difieren del respaldo verificado. |
| Actualización directa cliente de campos fiscales/identidad | `src/lib/api.ts`, `firestore.rules` | 3380, 1208 | `upgradeMerchantToRif` intentaba actualizar `rif_cedula`, `tipo_documento` y `seniat_status` mediante `writeBatch` desde cliente, y las reglas permitían `seniat_status` en la lista del propietario. | Medium | Fixed | `upgradeMerchantToRif` se redirigió al endpoint atómico `POST /api/fiscal/merchant/resubmit-rif` y se retiró `seniat_status` de las listas de edición del propietario en `comercios_alexpress` y `tiendas_publicas`, manteniendo `console.txt` idéntico. |
| Dependencias transitivas con avisos conocidos | `package.json`, `bun.lock` | 58, 84 | `bun audit` detectaba `@grpc/grpc-js@1.9.16` (1 alto y 1 bajo vía `firebase`) y `minimatch@11.0.9` (1 bajo vía `eslint`). | High | Fixed | Actualización compatible `firebase` `^13.5.1` (trae `@firebase/firestore@4.21.0` con `@grpc/grpc-js~1.14.7`) y override `"minimatch": "11.0.21"`; `bun audit` final: `No vulnerabilities found (checked 539 packages)`. |
| Pruebas automatizadas y CLI `--apply` | `tests/audit-security-e2e.test.ts` | 975, 1205 | Faltaban pruebas explícitas para fuentes automáticas/forjadas, tipos erróneos de confirmación, `storedDoc` vacío, IDs duplicados, checksum obligatorio, manifiesto de procedencia ausente/alterado y bloqueo CLI sin banderas completas. | Medium | Fixed | Se agregaron todos los casos en `tests/audit-security-e2e.test.ts` (53/53 en `domain.test.ts` y 47/47 en suites de seguridad/transacciones/fiscal/e2e). |

### Safeguards Verified
| Area | File | How It's Protected |
|---|---|---|
| Identidad única global | `server/registration.ts` | Documentos normalizados con clave HMAC-SHA256 reservada atómicamente antes de crear usuarios en Auth; bloquea duplicados por formato, correo o carreras concurrentes sin filtrar datos privados. |
| Liberación de identidades | `server/registration.ts` | `executeAdminReleaseIdentityTransaction` bloquea con `409` cualquier identidad `activa`, `pendiente_perfil` o `reservada` con UID vinculado; solo permite recuperar reservas abandonadas sin UID ni perfil y registra auditoría inmutable. |
| Sin consultas automáticas al SENIAT | `server.ts`, `src/lib/api.ts`, `server/fiscal.ts` | No existe `verifyDocumentWithSeniat` ni ruta `/api/seniat/verify`. Solo se aplica validación local de formato y dígito Módulo-11, y revisión exclusivamente manual administrativa. |
| Aislamiento de reglas Firestore | `firestore.rules`, `console.txt` | `identidades_registradas` y `turnstile_tokens_usados` bloquean lectura y escritura cliente; `auditoria_fiscal_rif` y `auditoria_identidades` son solo lectura administrativa; sincronización byte a byte comprobada (`1447a943793b69a7673b445c0562b950cecdfec057015baf55cf7a133b5c9769`). |
| Auditoría de dependencias | `package.json`, `bun.lock` | `bun audit` reporta `No vulnerabilities found (checked 539 packages)`. |

## PoC Verification

### Bypass de cédula del representante legal en comercio con RIF
#### Summary
| Field | Value |
|---|---|
| Issue Type | Missing Required Server-Side Validation |
| Impact | High |
| Affected File | `server/registration.ts:384` |
| Test Scenario | Envío de registro de comercio con `docType: 'RIF'` y `representativeCedula` ausente, vacía o inválida (`'J-12345678-9'`, `'123'`). |

#### How It Was Fixed
Se movió la validación de `representativeCedula` al paso 2 de `executeSecureAccountRegistration` (antes de Turnstile, Auth y reserva en Firestore), exigiendo una cédula venezolana válida para todo registro de comercio con `RIF`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Solicitud `POST /api/auth/register-merchant` con `docType: 'RIF'` y `representativeCedula: ''` | Entra en `executeSecureAccountRegistration` |
| 2 | Validación obligatoria en `server/registration.ts:387` | Devuelve `400 representative_document_required` |
| 3 | Verificación de contadores en prueba automatizada | `turnstileCalls === 0`, `auth.createCalls === 0`, `db.store.size === 0` (**Handled Safely**) |

#### Conclusion
**Fix Verified** - Ningún comercio con RIF puede avanzar ni crear usuario o reserva sin una cédula de representante legal válida.

### Aprobación de RIF sin fuente manual o confirmación estricta
#### Summary
| Field | Value |
|---|---|
| Issue Type | Weak Approval Guard |
| Impact | High |
| Affected File | `server/fiscal.ts:594` |
| Test Scenario | Llamada directa a `executeAdminReviewRifTransaction` con `source` automática/desconocida/vacía (`'authorized_provider'`, `'math_check'`, `'format_check'`, `''`), `manualReviewConfirmed` inválido (`undefined`, `false`, `'true'`, `1`, `{}`), `actorUid` vacío, contradicción `action`/`newStatus` o `storedDoc` vacío al aprobar. |

#### How It Was Fixed
Se exige `ALLOWED_MANUAL_RIF_SOURCES`, `actorUid` válido, coherencia entre `action` y `newStatus`, confirmación booleana estricta `manualReviewConfirmed === true` y documento fiscal existente en el comercio antes de aprobar; además, `verificacion_oficial` permanece siempre en `false`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Llamada interna con fuente no autorizada, confirmación no booleana o `storedDoc` vacío | Entra en `executeAdminReviewRifTransaction` |
| 2 | Guardas internas de fuente, actor, acción y documento | Lanza error y aborta la transacción |
| 3 | Estado en `comercios_alexpress` y `auditoria_fiscal_rif` | Sin cambios (**Handled Safely**) |

#### Conclusion
**Fix Verified** - Solo revisiones administrativas manuales con fuente permitida, confirmación explícita `true` y coincidencia documental pueden aprobar un RIF.

### Respaldo inválido, duplicado o sin procedencia verificable en conciliación `--apply`
#### Summary
| Field | Value |
|---|---|
| Issue Type | Insufficient Backup Integrity and Provenance Validation |
| Impact | High |
| Affected File | `scripts/identity-reconcile-planner.mjs:215`, `scripts/reconcile-identities.mjs:29` |
| Test Scenario | Archivos inexistentes, vacíos, JSON corrupto, `projectId` o `databaseId` incorrectos, colecciones faltantes/malformadas, IDs duplicados, `collectionsSha256` omitido o alterado, manifiesto ausente/alterado y CLI `--apply` sin `--apply-confirmed` o sin `--backup-manifest`. |

#### How It Was Fixed
`scripts/reconcile-identities.mjs` exige `--backup-confirmed`, `--apply-confirmed`, `--backup-file` y `--backup-manifest`, verifica sumas obligatorias, unicidad de IDs y correspondencia con el manifiesto de exportación (declarando `cryptographicOriginSignature: false`) y aborta si el hash en vivo de Firestore no coincide con el respaldo antes de escribir.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Invocación con respaldo sin checksum, con ID duplicado, sin manifiesto o sin `--apply-confirmed` | Pasa a `reconcile-identities.mjs` / `verifyReconciliationBackup` |
| 2 | Validaciones de tamaño, JSON, proyecto, base de datos, fecha ISO, colecciones, duplicados, sumas SHA-256 y manifiesto | Devuelve `{ ok: false, provenanceVerified: false, cryptographicOriginSignature: false }` |
| 3 | Ejecución de `scripts/reconcile-identities.mjs` | Aborta con código de salida `1` sin tocar Firestore (**Handled Safely**) |

#### Conclusion
**Fix Verified** - El modo `--apply` permanece bloqueado ante cualquier respaldo incompleto, duplicado, divergente o sin manifiesto de procedencia válido.
