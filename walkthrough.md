# AlExpressVE — Walkthrough de Seguridad (Fase 2 Hardening)

Este documento resume las protecciones aplicadas localmente. No se han ejecutado despliegues, push, merge ni publicación de reglas a producción.

# Security Summary

**Reviewed Files**: 11 (`server/fiscal.ts`, `server/registration.ts`, `server.ts`, `scripts/identity-reconcile-planner.mjs`, `scripts/reconcile-identities.mjs`, `firestore.rules`, `console.txt`, `src/lib/api.ts`, `src/components/AuthPortal.tsx`, `src/components/FiscalPanels.tsx`, `tests/audit-security-e2e.test.ts`)
**Issues Resolved**: 5

### Issues Resolved
| Area | File | Line | What Was Happening | Impact | Status | How It Was Fixed |
|---|---|---|---|---|---|---|
| Cédula del representante legal opcional | `server/registration.ts` | 414 | Un comercio con `RIF` podía omitir `representativeCedula` y se validaba después de Turnstile. | High | Fixed | Ahora `representativeCedula` es obligatoria y se valida como cédula venezolana antes de Turnstile, Auth y reserva atómica; también se marcó obligatoria en `AuthPortal.tsx`. |
| Confirmación manual de RIF débil | `server/fiscal.ts` | 653 | `executeAdminReviewRifTransaction` solo bloqueaba `manualReviewConfirmed === false`, permitiendo que una llamada interna con valor omitido aprobara el RIF. | High | Fixed | Se endureció a `manualReviewConfirmed !== true` tanto en `server/fiscal.ts` como en `server.ts`, y se rechazan fuentes distintas de revisión manual. |
| Orden de lectura/escritura en transacción de reenvío RIF | `server/registration.ts` | 1076 | En `executeMerchantResubmitRifTransaction`, `tx.get` de representante legal y tienda pública se ejecutaban después de `tx.set` / `tx.update`. | High | Fixed | Todas las lecturas (`tx.get`) se ejecutan ahora antes de cualquier escritura (`tx.set` / `tx.update` / `tx.create`). |
| Verificación insuficiente de respaldos en conciliación | `scripts/reconcile-identities.mjs` | 56 | `--apply` solo verificaba `fs.existsSync(backupFilePath)` sin validar contenido, integridad, proyecto ni base de datos. | High | Fixed | Se implementó `verifyReconciliationBackup()` y `buildReconciliationManifest()` en `scripts/identity-reconcile-planner.mjs` con verificación de tamaño, JSON, `projectId`, `databaseId`, `createdAt`, colecciones obligatorias, estructura de registros y sumas SHA-256. |
| Actualización directa cliente de campos fiscales/identidad | `src/lib/api.ts`, `firestore.rules` | 3380, 1208 | `upgradeMerchantToRif` intentaba actualizar `rif_cedula`, `tipo_documento` y `seniat_status` mediante `writeBatch` desde cliente, y las reglas permitían `seniat_status` en la lista del propietario. | Medium | Fixed | `upgradeMerchantToRif` se redirigió al endpoint atómico `POST /api/fiscal/merchant/resubmit-rif` y se retiró `seniat_status` de las listas de edición del propietario en `comercios_alexpress` y `tiendas_publicas`, manteniendo `console.txt` idéntico. |

### Safeguards Verified
| Area | File | How It's Protected |
|---|---|---|
| Identidad única global | `server/registration.ts` | Documentos normalizados con clave HMAC-SHA256 reservada atómicamente antes de crear usuarios en Auth; bloquea duplicados por formato, correo o carreras concurrentes sin filtrar datos privados. |
| Liberación de identidades | `server/registration.ts` | `executeAdminReleaseIdentityTransaction` bloquea con `409` cualquier identidad `activa`, `pendiente_perfil` o `reservada` con UID vinculado; solo permite recuperar reservas abandonadas sin UID ni perfil y registra auditoría inmutable. |
| Sin consultas automáticas al SENIAT | `server.ts`, `src/lib/api.ts` | No existe `verifyDocumentWithSeniat` ni ruta `/api/seniat/verify`. Solo se aplica validación local de formato y dígito Módulo-11. |
| Aislamiento de reglas Firestore | `firestore.rules`, `console.txt` | `identidades_registradas` y `turnstile_tokens_usados` bloquean lectura y escritura cliente; `auditoria_fiscal_rif` y `auditoria_identidades` son solo lectura administrativa; sincronización byte a byte comprobada por SHA-256. |
| Dependencias transitivas | `bun.lock` | `bun audit` reportó 1 aviso alto y 2 bajos en dependencias transitivas (`@grpc/grpc-js` vía `firebase`/`firebase-admin` y `minimatch` vía `eslint`), pendientes de actualización coordinada fuera de este cambio. |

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

### Aprobación de RIF sin confirmación manual explícita
#### Summary
| Field | Value |
|---|---|
| Issue Type | Weak Approval Guard |
| Impact | High |
| Affected File | `server/fiscal.ts:653` |
| Test Scenario | Llamada directa a `executeAdminReviewRifTransaction` con `action: 'approve'` y `manualReviewConfirmed: undefined` o `false`. |

#### How It Was Fixed
Se reemplazó la comprobación permisiva `manualReviewConfirmed === false` por `manualReviewConfirmed !== true` dentro de la función transaccional y en el endpoint `POST /api/fiscal/admin/review-rif`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Llamada con `manualReviewConfirmed` omitido o `false` | Entra en `executeAdminReviewRifTransaction` |
| 2 | Guarda estricta en `server/fiscal.ts:653` | Lanza error y aborta antes de abrir la transacción |
| 3 | Estado en `comercios_alexpress` y `auditoria_fiscal_rif` | Sin cambios (**Handled Safely**) |

#### Conclusion
**Fix Verified** - La aprobación manual de un RIF requiere confirmación explícita `true` en todos los llamadores.

### Respaldo inválido o alterado en conciliación `--apply`
#### Summary
| Field | Value |
|---|---|
| Issue Type | Insufficient Backup Integrity Validation |
| Impact | High |
| Affected File | `scripts/identity-reconcile-planner.mjs:259` |
| Test Scenario | Archivos inexistentes, vacíos, JSON corrupto, `projectId` o `databaseId` incorrecto, colecciones incompletas, registros sin `id`/`uid` y `collectionsSha256` alterado. |

#### How It Was Fixed
`scripts/reconcile-identities.mjs` ejecuta `verifyReconciliationBackup()` antes de permitir `--apply` y genera un manifiesto con sumas SHA-256 mediante `buildReconciliationManifest()`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Invocación con respaldo vacío, corrupto, incompleto o de otro proyecto/DB | Pasa a `verifyReconciliationBackup` |
| 2 | Validaciones de tamaño, JSON, proyecto, base de datos, fecha ISO, colecciones y checksum | Devuelve `{ ok: false, errors: [...] }` |
| 3 | Ejecución de `scripts/reconcile-identities.mjs` | Aborta con código de salida `1` sin tocar Firestore (**Handled Safely**) |

#### Conclusion
**Fix Verified** - El modo `--apply` permanece bloqueado ante cualquier respaldo incompleto, erróneo o manipulado.
