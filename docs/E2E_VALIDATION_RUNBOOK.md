# Guía de validación de extremo a extremo — AlExpressVE

## Objetivo y límites

Esta guía sirve para validar el flujo completo en un entorno de pruebas controlado. No debe ejecutarse con compradores reales, documentos reales de terceros ni transferencias de dinero reales.

**No se debe considerar una validación de producción** una prueba que solo haya pasado en GitHub Actions o Firebase Emulator. La validación real requiere que el backend Render esté ejecutando el commit candidato y que las reglas y credenciales externas estén verificadas.

## 1. Puertas previas obligatorias

- [ ] El commit candidato de `main` tiene CI en estado `success`, incluidos los trabajos `verify` y `emulator-rules`.
- [ ] El servicio backend de Render está ejecutando ese mismo SHA. Comprobarlo en el historial de despliegues y los logs de arranque; no pegar secretos en logs ni en incidencias.
- [ ] El backend informa Firebase Admin listo, proyecto/base de datos coincidentes y permisos IAM suficientes. Si no está listo, las pruebas de registro, KYC y revisión administrativa deben detenerse.
- [ ] Confirmar en Cloudflare Turnstile los hostnames exactos usados por el entorno de pruebas y comprobar la acción correcta para comprador y comercio.
- [ ] Confirmar que `IDENTITY_HMAC_SECRET`, `TURNSTILE_SECRET` y las credenciales Firebase Admin están configuradas como secretos en Render. No copiarlas a este documento.
- [ ] Publicar en Firebase producción las reglas revisadas solo después de verificar el proyecto y comparar los archivos locales con los publicados. El éxito del emulador no publica reglas en producción.
- [ ] Usar un proyecto Firebase y cuentas de prueba aislados. No reutilizar cédulas/RIF de personas reales.
- [ ] Usar únicamente comprobantes simulados en un entorno que no pueda liquidar fondos reales.

## 2. Registro y unicidad de identidad

- [ ] Registrar un comprador de prueba mayor de edad con un identificador sintético válido para el entorno aislado.
- [ ] Comprobar que un token Turnstile ausente, vencido, reutilizado, con acción incorrecta o hostname no autorizado bloquea el registro antes de crear el usuario Auth.
- [ ] Repetir el registro con el mismo documento usando otro correo, teléfono y formato; debe rechazarse por identidad duplicada.
- [ ] Intentar reutilizar el documento del comprador en el registro de comercio; también debe rechazarse.
- [ ] Registrar un comercio de prueba con RIF y cédula del representante sintéticos, distintos y válidos en formato.
- [ ] Comprobar que el RIF queda pendiente de revisión humana. La validación de formato/dígito no equivale a verificación oficial del SENIAT.

## 3. KYC, RIF y preevaluación de IA

- [ ] Enviar documentos de prueba legibles con consentimiento explícito.
- [ ] Confirmar que la IA solo devuelve una preevaluación, señales, confianza y estado; nunca marca por sí sola una identidad como verificada.
- [ ] Enviar un documento incompleto, ilegible o con datos discordantes; debe quedar en revisión humana.
- [ ] Verificar que el panel administrativo muestra la descripción breve y las señales sin exponer datos sensibles innecesarios.
- [ ] Confirmar que la decisión final de KYC/RIF la toma un administrador autorizado y queda auditada.

## 4. Compra, pago y notificaciones

- [ ] Crear productos de prueba aprobados en al menos dos comercios de prueba.
- [ ] Crear una compra multicomercio y comprobar que los subpedidos quedan separados y que el cálculo del servidor mantiene 20 % de comisión sobre productos, 80 % para el comercio y 0 % sobre delivery.
- [ ] Enviar un comprobante simulado de Pago Móvil o transferencia con importe y referencia coincidentes.
- [ ] Confirmar que la IA compara los datos declarados con el total autoritativo del servidor, pero no declara que el banco liquidó el pago ni aprueba la operación.
- [ ] Probar un importe/referencia discordante y un comprobante ilegible; ambos deben requerir revisión humana.
- [ ] Aprobar y rechazar pagos desde la consola administrativa. Comprobar que comprador y comercios reciben notificaciones del backend una sola vez, incluso al repetir una petición idempotente.
- [ ] Confirmar que un usuario cliente no puede aprobar pagos ni escribir directamente las notificaciones oficiales.

## 5. Destinatarios familiares y entrega

- [ ] Crear un destinatario familiar de prueba con consentimiento declarado.
- [ ] Emitir un código de autorización de entrega y comprobar caducidad, límite de intentos y uso único.
- [ ] Verificar el código desde la cuenta del comercio dueño del subpedido; una cuenta de otro comercio debe ser rechazada.
- [ ] Revocar el destinatario mientras exista un código sin usar; comprobar que los datos personales del perfil se borran y el código pendiente queda invalidado.
- [ ] Enviar una foto y un vídeo de prueba como evidencia, con consentimiento.
- [ ] Confirmar que la IA solo evalúa calidad/legibilidad y señales; no identifica personas, no confirma entrega y no autoriza liberar fondos.
- [ ] Comprobar que un vídeo obliga a revisión humana del vídeo completo, aunque la muestra de fotograma sea clara.
- [ ] Confirmar la revisión humana de la evidencia antes de marcar la entrega como completada y antes de liberar cualquier pago al comercio.

## 6. Seguridad negativa y auditoría

- [ ] Intentar acceder a datos KYC, comprobantes, subpedidos y evidencias con otra cuenta; el acceso debe denegarse.
- [ ] Intentar escribir directamente desde cliente en colecciones internas, alertas antifraude, auditoría y notificaciones oficiales; debe denegarse.
- [ ] Repetir peticiones de pago, cancelación, entrega y códigos; comprobar idempotencia y que no se duplica stock, reembolso, notificación ni liberación.
- [ ] Confirmar que los eventos de auditoría contienen actor, acción, objetivo y resultado, pero no documentos, teléfonos, códigos ni comprobantes completos.
- [ ] Revisar logs del backend y alertas de seguridad. No aceptar errores de permisos, claves ausentes, escrituras duplicadas o fallos silenciosos.

## 7. Limpieza y retención — unificada en configuración central

La limpieza de conversaciones IA, tickets resueltos, solicitudes de seguridad resueltas, chats entre compradores y tiendas (`mensajes_tiendas`) y chats de soporte (`soporte_chats`) ahora utiliza una **única fuente de verdad**: `configuracion_alexpress/limpieza_automatica`, administrada desde la sección **«Limpieza automática»** del panel administrativo.

- Se eliminó el programador paralelo de 7 días dependiente de `ENABLE_CHAT_CLEANUP_SCHEDULER=true`.
- Las categorías `storeChats` y `supportChats` tienen retención predeterminada de **24 horas** y arrancan **desactivadas por seguridad** hasta que un superadministrador las active explícitamente en el panel administrativo.

Antes de habilitar la limpieza de chats en producción:

- [ ] Ejecutar primero una vista previa (dry-run) en el entorno aislado.
- [ ] Confirmar que nunca se eliminan pedidos, pagos, comprobantes, reembolsos, evidencias, cuentas, verificaciones KYC ni registros de auditoría.
- [ ] Confirmar que conversaciones activas, pendientes, retenidas o con apelación/reembolso se conservan.

## 8. Criterios para declarar E2E aprobado

La validación solo se considera aprobada cuando:

1. Las puertas previas están completas.
2. Todos los flujos positivos y negativos de las secciones 2 a 6 pasan en el backend desplegado de pruebas.
3. No hay escrituras de cliente que eludan el backend ni decisiones finales automatizadas de IA.
4. La revisión humana, la auditoría y la idempotencia se verifican con datos de prueba.
5. El bloqueo de limpieza de la sección 7 está resuelto o la limpieza de chats permanece deshabilitada de forma explícita y documentada.

Registrar para cada ejecución: SHA probado, fecha/hora, entorno, resultado de cada sección y enlaces a los logs no sensibles. Nunca adjuntar secretos, documentos reales ni comprobantes reales.
