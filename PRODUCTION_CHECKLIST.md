# Checklist de Puesta en Producción — AlExpressVE

Este documento resume las configuraciones externas, verificaciones manuales y controles de seguridad requeridos antes y después de desplegar **AlExpressVE** en producción. **No incluyas secretos, tokens, contraseñas ni claves privadas en este archivo ni en el repositorio.**

---

## 1. Configuraciones externas pendientes

- [ ] **Firebase Console (`marketplaceomnicanal`)**: Publicar manualmente las reglas locales sincronizadas (`firestore.rules` y `storage.rules`).
- [ ] **Firebase Console (Claims de administradores)**: Sincronizar custom claims (`admin`, `role`) para `carlosescalonash@gmail.com` y `strangeworldsh@gmail.com` tras verificar sus correos.
- [ ] **Render (Backend)**: Configurar todas las variables obligatorias y el Secret File de Firebase Admin SDK (sin exponerlas en frontend).
- [ ] **Cloudflare Turnstile**: Confirmar que el dominio de producción (y cualquier preview autorizado) figure en `TURNSTILE_HOSTNAMES` (hostnames exactos, sin comodines ni `https://`).
- [ ] **Google Cloud Console**: Verificar restricciones de HTTP Referrer/dominio para la clave pública `VITE_GOOGLE_MAPS_API_KEY` (y restricciones de API para la clave de backend `GOOGLE_MAPS_API_KEY`).
- [ ] **GitHub / GitHub Actions**: Revisar y ejecutar manualmente `.github/workflows/build-apk.yml` para generar el APK firmado cuando corresponda.

---

## 2. Variables de entorno requeridas en Render (sin valores)

### Obligatorias (fail-closed si faltan)
- `IDENTITY_HMAC_SECRET` (mínimo 32 bytes aleatorios criptográficos, p. ej. `openssl rand -base64 32`; **nunca rotar** sin plan de reconciliación de `identidades_registradas`).
- `TURNSTILE_SECRET` (clave secreta del sitio en Cloudflare Turnstile).
- `TURNSTILE_HOSTNAMES` (lista separada por comas de hostnames exactos permitidos).
- `FIREBASE_PROJECT_ID` (`marketplaceomnicanal`).
- `FIRESTORE_DATABASE_ID` (`ai-studio-alexpressve-f7494794-9142-4f1d-b2fa-6e8143272702`).
- Una vía de credenciales de Firebase Admin SDK:
  - Recomendada: Secret File montado en `/etc/secrets/firebase-service-account.json` (autodetección) o `GOOGLE_APPLICATION_CREDENTIALS`.
  - Alternativa: `FIREBASE_SERVICE_ACCOUNT_JSON`.

### Operación y proveedores (opcionales según función)
- `ALLOWED_ORIGINS` (orígenes CORS permitidos en producción).
- `ADMIN_PAYMENT_ACCESS_KEY` (acceso protegido a configuración de pagos administrativos).
- `AL_CAMBIO_API_TOKEN` / `AL_CAMBIO_API_URL` (consulta de tasa BCV/USD).
- `GOOGLE_MAPS_API_KEY` (geocodificación en servidor).
- `GEMINI_API_KEY` / `GEMINI_API_KEYS` (proveedor IA principal).
- `GROQ_API_KEY` / `GROQ_API_KEYS` (proveedor IA complementario).
- `CEREBRAS_API_KEY` / `MISTRAL_API_KEY` / `OPENROUTER_API_KEY` (respaldos opcionales).
- `CLOUDINARY_CLOUD_NAME` / `CLOUDINARY_API_KEY` / `CLOUDINARY_API_SECRET` (solo necesarios en backend para borrado seguro de adjuntos exclusivos de chat cuando se autorice).
- `FIREBASE_STORAGE_BUCKET` (bucket para respaldo/borrado en Storage).
- `ENABLE_CHAT_CLEANUP_SCHEDULER=false` (**MANTENER EN `false` por defecto**).

### Variables públicas de frontend (compiladas en Vite; nunca secretos)
- `VITE_API_BASE_URL`
- `VITE_DEFAULT_MODULE`
- `VITE_GOOGLE_MAPS_API_KEY`
- `VITE_PUBLIC_WEB_URL`
- `VITE_WEB_PUSH_VAPID_PUBLIC_KEY`

---

## 3. Reglas que deben publicarse manualmente en Firebase

Publicar **manualmente** desde CLI autorizada o Firebase Console (no automatizado desde este entorno):

1. `firestore.rules` (sincronizado byte a byte con `console.txt`) → base de datos `ai-studio-alexpressve-f7494794-9142-4f1d-b2fa-6e8143272702` según `firebase.json`.
   - Confirmar que ya no existan permisos de rifas antiguas.
   - Confirmar que `alertas_antifraude`, `identidades_registradas`, `turnstile_tokens_usados`, `idempotencias_checkout`, `referencias_pago_usadas`, `comprobantes_pago_usados`, `documentos_fiscales`, `auditoria_fiscal_rif` y `auditoria_identidades` bloqueen escrituras desde cliente.
2. `storage.rules` → bucket de Firebase Storage del proyecto.
   - Confirmar que `isAdmin()` exige `email_verified == true` y reconoce `carlosescalonash@gmail.com` y `strangeworldsh@gmail.com`.

---

## 4. Verificaciones en Firebase Console

- [ ] Confirmar método de autenticación Email/Password habilitado y políticas de verificación de correo activas.
- [ ] Confirmar que `GET /api/security/admin-sdk-status` responda `"ready": true` y `"mode": "firebase_admin_sdk"` en Render.
- [ ] Confirmar que `referencias_pago_usadas` y `comprobantes_pago_usados` no sean legibles ni escribibles desde clientes no privilegiados.
- [ ] Confirmar que las reglas publicadas coincidan exactamente con el SHA-256 local de `firestore.rules`, `console.txt` y `storage.rules`.
- [ ] Ejecutar en modo lectura (`dry-run`) `scripts/sync-admin-claims.mjs` antes de aplicar cualquier cambio de claims.

---

## 5. Pruebas con cuenta real de prueba

- [ ] Registrar una cuenta comprador real de prueba (>18 años), verificar recepción de correo y completar verificación.
- [ ] Confirmar que menores de 18 años, formatos de cédula/RIF inválidos y tokens Turnstile vencidos o reutilizados sean rechazados.
- [ ] Confirmar creación y desbloqueo de PIN de 6 dígitos y que 5 intentos fallidos disparen cooldown local y reporte autenticado a `/api/security/pin-failed`.

---

## 6. Verificación de unicidad de identidad (no duplicación)

- [ ] Intentar registrar una segunda cuenta (comprador o comercio) con la misma cédula o RIF (incluyendo variantes con puntos, guiones o espacios).
- [ ] Confirmar respuesta `409` sin revelar información personal ni si la identidad pertenece a un comprador o a una tienda.
- [ ] Confirmar que `identidades_registradas` almacene clave HMAC-SHA256 y no pueda ser leída ni modificada desde el cliente.
- [ ] Verificar en Firestore Console que el registro de un comercio deje la verificación de RIF en estado **pendiente de revisión manual administrativa** (sin consultas automáticas al SENIAT).

---

## 7. Verificación de administradores y dispositivos

- [ ] Iniciar sesión con `carlosescalonash@gmail.com` (bootstrap `super_admin`) y `strangeworldsh@gmail.com` (`admin`) verificando `email_verified == true`.
- [ ] Confirmar que un usuario sin correo verificado no obtenga acceso ni en Firestore ni en Storage ni en backend.
- [ ] Confirmar que el límite global de **7 dispositivos** por administrador se aplique correctamente y que el 8.º dispositivo sea bloqueado (`ADMIN_DEVICE_LOCKED`).
- [ ] Probar revocación de un dispositivo desde un equipo ya autorizado y comprobar el registro en `audit_logs` (`ADMIN_DEVICE_BOUND` / `ADMIN_DEVICE_REVOKED`).

---

## 8. Verificación del flujo de pagos (sin transferir dinero real)

- [ ] Crear un pedido de prueba con productos de 2 tiendas ficticias distintas en un entorno de staging/prueba.
- [ ] Confirmar separación por subpedidos y cálculo autoritativo en servidor: **20 % comisión solo sobre productos, 80 % tienda, 0 % sobre delivery**.
- [ ] Confirmar que añadir al carrito NO descuenta stock y que confirmar checkout descuenta atómicamente.
- [ ] Intentar enviar un segundo pedido distinto con la misma `referencia_pago` o el mismo `comprobante_url` y confirmar rechazo `409`.
- [ ] Confirmar que un vendedor no pueda aprobar su propio pago ni liberar su propia liquidación.
- [ ] Probar cancelación previa a entrega y confirmar restauración idempotente de stock (y que `Recepción confirmada` rechace cancelación con `409`).
- [ ] **No realizar transferencias reales ni conectar pasarelas adicionales (sin Stripe, Cashea ni contraentrega).**

---

## 9. Pruebas físicas en Android

- [ ] Compilar el APK desde `.github/workflows/build-apk.yml` o `scripts/build-android-apk.ps1`.
- [ ] Probar en un dispositivo Android físico con huella/biometría fuerte registrada (`BIOMETRIC_STRONG`):
  - Apertura de `BiometricPrompt`.
  - Cancelación/error del prompt → debe ofrecer fallback **Iniciar con PIN** y nunca dejar la app bloqueada permanentemente.
  - Dispositivo sin biometría → debe pasar limpiamente al flujo de PIN.
  - Enviar la app a segundo plano y regresar → debe volver a bloquearse.
- [ ] Probar teclado virtual móvil en login, registro, chats y formulario de pago:
  - Verificar visibilidad del campo activo (`visualViewport`), ausencia de saltos bruscos y limpieza al cerrar el teclado.

---

## 10. Cómo habilitar la limpieza de conversaciones (solo con autorización expresa)

La limpieza automática está **DESACTIVADA por defecto** (`ENABLE_CHAT_CLEANUP_SCHEDULER=false`).

1. Antes de habilitarla, ejecutar únicamente el resumen / vista previa (`dry-run`) desde el panel administrativo o `getCleanupOverview` y auditar los candidatos.
2. Confirmar que `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` y `FIREBASE_STORAGE_BUCKET` estén configurados en Render si se desea eliminar adjuntos exclusivos de chat.
3. Confirmar que ningún hilo con pedidos, pagos pendientes, reembolsos, disputas, apelaciones, mensajes retenidos o investigaciones antifraude aparezca como elegible.
4. Solo tras **autorización escrita expresa** del propietario del sistema, cambiar `ENABLE_CHAT_CLEANUP_SCHEDULER=true` en Render y monitorear los primeros ciclos en `audit_logs`, tombstones y la cola de adjuntos pendientes.

---

## 11. Acciones que afectan datos reales y requieren aprobación expresa

- Publicar `firestore.rules` o `storage.rules` en Firebase Console.
- Ejecutar `scripts/sync-admin-claims.mjs --apply` en producción.
- Activar `ENABLE_CHAT_CLEANUP_SCHEDULER=true` o disparar limpieza real de conversaciones.
- Rotar `IDENTITY_HMAC_SECRET`, `TURNSTILE_SECRET` o credenciales de Firebase Admin SDK.
- Ejecutar reconciliaciones de identidad (`scripts/reconcile-identities.mjs --apply`) o migraciones masivas en Firestore.
- Emitir reembolsos, liquidaciones o cambios fiscales reales.
- Realizar `git push`, `merge` o despliegues en Render / GitHub Pages.

---

### Nota honesta sobre almacenamiento de imágenes
La arquitectura **actualmente implementada** en `src/lib/api.ts` usa:
1. **Cloudinary** como almacenamiento principal.
2. **Firebase Storage** como respaldo (y data URL comprimida solo para imágenes si ambos fallan).

**Cloudflare R2 / Cloudflare Images NO está implementado** actualmente (Cloudflare se utiliza únicamente para **Turnstile**). Si se desea añadir Cloudflare R2 como respaldo en el futuro, requerirá configuración de bucket y credenciales server-side aprobadas.
