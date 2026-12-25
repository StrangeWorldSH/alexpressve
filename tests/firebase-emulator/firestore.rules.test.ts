/**
 * Pruebas dinámicas de Firestore Rules para Firebase Emulator Suite.
 *
 * NOTA: Este entorno de construcción NO dispone de Java (java: not found), por lo que
 * estas pruebas NO se ejecutaron dinámicamente aquí. Ejecútalas localmente con Java 17+:
 *
 *   npx firebase emulators:exec --only firestore "npm run test:emulator"
 *
 * o iniciando el emulador de Firestore y ejecutando:
 *
 *   FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 tsx --test tests/firebase-emulator/firestore.rules.test.ts
 */
import test, { before, after, beforeEach } from 'node:test';
import fs from 'node:fs';
import {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  doc,
  getDoc,
  setDoc,
  updateDoc,
  deleteDoc,
  serverTimestamp,
  Timestamp,
} from 'firebase/firestore';

const PROJECT_ID = 'marketplaceomnicanal-rules-test';
const EMULATOR_HOST = process.env.FIRESTORE_EMULATOR_HOST || '';
const HAS_EMULATOR = Boolean(EMULATOR_HOST);
const REQUIRE_EMULATOR = process.env.REQUIRE_EMULATOR === 'true';

let testEnv: RulesTestEnvironment;

function parseHostPort(raw: string): { host: string; port: number } {
  const [host, portStr] = raw.split(':');
  return { host: host || '127.0.0.1', port: Number(portStr || 8080) };
}

before(async () => {
  if (!HAS_EMULATOR) return;
  const { host, port } = parseHostPort(EMULATOR_HOST);
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      host,
      port,
      rules: fs.readFileSync('firestore.rules', 'utf8'),
    },
  });
});

after(async () => {
  if (HAS_EMULATOR && testEnv) {
    await testEnv.cleanup();
  }
});

beforeEach(async () => {
  if (!HAS_EMULATOR || !testEnv) return;
  await testEnv.clearFirestore();
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    const now = Timestamp.now();

    await setDoc(doc(db, 'compradores_alexpress', 'buyer_a'), {
      uid: 'buyer_a',
      rol: 'comprador',
      cedula: 'V-12345678',
      nombre_completo: 'Comprador A',
      fecha_nacimiento: '1995-01-01',
      telefono: '04121234567',
      direccion: 'Av. Principal Caracas',
      ubicacion_lat: 10.4806,
      ubicacion_lng: -66.9036,
      ubicacion_fuente: 'map_click',
      pago_movil_reembolso: { banco: 'BDV', telefono: '04121234567', cedula: 'V-12345678' },
      email: 'buyera@example.com',
      kyc_estado: 'approved',
      kyc_intentos: 1,
      consentimiento_biometrico: true,
      cuenta_suspendida: false,
      pais: 'VE',
      created_at: now,
      updated_at: now,
    });

    await setDoc(doc(db, 'compradores_alexpress', 'buyer_b'), {
      uid: 'buyer_b',
      rol: 'comprador',
      cedula: 'V-87654321',
      nombre_completo: 'Comprador B',
      fecha_nacimiento: '1992-05-10',
      telefono: '04147654321',
      direccion: 'Valencia Centro',
      ubicacion_lat: 10.162,
      ubicacion_lng: -68.007,
      ubicacion_fuente: 'map_click',
      pago_movil_reembolso: { banco: 'Mercantil', telefono: '04147654321', cedula: 'V-87654321' },
      email: 'buyerb@example.com',
      kyc_estado: 'approved',
      kyc_intentos: 1,
      consentimiento_biometrico: true,
      cuenta_suspendida: false,
      pais: 'VE',
      created_at: now,
      updated_at: now,
    });

    await setDoc(doc(db, 'comercios_alexpress', 'merchant_a'), {
      uid: 'merchant_a',
      nombre_vendedor: 'Vendedor A',
      nombre_tienda: 'Tienda A',
      tipo_documento: 'RIF',
      rif_cedula: 'J-12345678-9',
      seniat_status: 'valido',
      seniat_razon_social: 'Tienda A CA',
      telefono: '04121112233',
      email: 'merchanta@example.com',
      descripcion: 'Abarrotes',
      slug: 'tienda-a',
      url_tienda: 'https://alexpressve.example/tienda-a',
      tipo_comercio: 'PEQUENO_NEGOCIO',
      rol: 'vendedor',
      pais: 'VE',
      ubicacion_lat: 10.4806,
      ubicacion_lng: -66.9036,
      ubicacion_fuente: 'map_click',
      verificado: true,
      cuenta_suspendida: false,
      solicitud_eliminacion: false,
      estado_cuenta: 'activa',
      delivery_habilitado: true,
      delivery_modo: 'flat',
      delivery_tarifa_fija_usd: 2,
      direccion: 'Caracas',
      foto_perfil: '',
      pagina_web: '',
      banco_receptor: 'BDV',
      telefono_pago: '04121112233',
      cedula_titular_pago: 'V-12345678',
      secret_key_hash: '0123456789abcdef0123456789abcdef',
      secret_key_version: 2,
      created_at: now,
      updated_at: now,
    });

    await setDoc(doc(db, 'productos_alexpress', 'prod_a'), {
      vendedor_uid: 'merchant_a',
      nombre_tienda: 'Tienda A',
      slug_tienda: 'tienda-a',
      nombre: 'Harina P.A.N. 1kg',
      categoria: 'Alimentos',
      subcategoria: 'Harinas',
      codigo_barras: '7591001001234',
      precio: 2,
      moneda: 'USD',
      precio_usd: 2,
      precio_ves: 100,
      tasa_usd_ves: 50,
      stock: 10,
      ventas_totales: 0,
      disponible: true,
      estado_aprobacion: 'approved',
      aprobado_admin: true,
      bloqueado_admin: false,
      foto_url: '',
      image_source: 'google_preset',
      google_source_url: '',
      created_at: now,
      updated_at: now,
    });

    await setDoc(doc(db, 'subpedidos_alexpress', 'sub_a'), {
      compra_general_id: 'compra_a',
      comprador_uid: 'buyer_a',
      vendedor_uid: 'merchant_a',
      subtotal_productos_usd: 10,
      costo_delivery_usd: 2,
      comision_alexpress_usd: 2,
      ganancia_tienda_usd: 8,
      estado_pago: 'approved',
      estado: 'En camino',
      estado_liquidacion: 'En custodia',
      archivado: false,
      created_at: now,
      updated_at: now,
    });

    await setDoc(doc(db, 'rifas_alexpress', 'raffle_a'), {
      vendedor_uid: 'merchant_a',
      nombre_tienda: 'Tienda A',
      slug_tienda: 'tienda-a',
      tienda_verificada: true,
      titulo: 'Rifa Mercado Completo',
      descripcion: 'Rifa solidaria',
      productos_texto: 'Harina, Arroz y Aceite',
      productos_ids: ['prod_a'],
      imagen_url: 'https://example.com/rifa.jpg',
      total_numeros: 50,
      precio_boleto_usd: 1,
      numeros_vendidos: 0,
      estado: 'activa',
      created_at: now,
      updated_at: now,
    });

    await setDoc(doc(db, 'rifas_alexpress', 'raffle_a', 'participaciones', 'num_1'), {
      numero: 1,
      comprador_uid: 'buyer_a',
      comprador_nombre: 'Comprador A',
      estado: 'pendiente_verificacion',
      pago_verificado_admin: false,
      created_at: now,
    });

    await setDoc(doc(db, 'rifas_alexpress', 'raffle_a', 'pagos_privados', 'num_1'), {
      numero: 1,
      comprador_uid: 'buyer_a',
      vendedor_uid: 'merchant_a',
      referencia_pago: 'REF-PRIVADA-9988',
      created_at: now,
    });
  });
});

function skipIfNoEmulator(t: { skip: (reason: string) => void }): boolean {
  if (!HAS_EMULATOR) {
    const msg = 'FIRESTORE_EMULATOR_HOST no está definido (Java/Emulator no disponible en este entorno).';
    if (REQUIRE_EMULATOR) {
      throw new Error(`REQUIRE_EMULATOR=true: ${msg}`);
    }
    t.skip(msg);
    return true;
  }
  return false;
}

test('buyer cannot modify product stock or ventas_totales directly', async (t) => {
  if (skipIfNoEmulator(t)) return;
  const db = testEnv.authenticatedContext('buyer_a').firestore();
  await assertFails(
    updateDoc(doc(db, 'productos_alexpress', 'prod_a'), {
      stock: 0,
      ventas_totales: 10,
      updated_at: serverTimestamp(),
    })
  );
});

test('buyer can only submit valid rating update on approved product', async (t) => {
  if (skipIfNoEmulator(t)) return;
  const db = testEnv.authenticatedContext('buyer_a').firestore();
  await assertSucceeds(
    updateDoc(doc(db, 'productos_alexpress', 'prod_a'), {
      calificacion_promedio: 5,
      calificacion_total: 1,
      updated_at: serverTimestamp(),
    })
  );
});

test('merchant_b cannot modify merchant_a product; merchant_a cannot manipulate ventas_totales', async (t) => {
  if (skipIfNoEmulator(t)) return;
  const dbB = testEnv.authenticatedContext('merchant_b').firestore();
  await assertFails(
    updateDoc(doc(dbB, 'productos_alexpress', 'prod_a'), {
      stock: 99,
      updated_at: serverTimestamp(),
    })
  );

  const dbA = testEnv.authenticatedContext('merchant_a').firestore();
  await assertFails(
    updateDoc(doc(dbA, 'productos_alexpress', 'prod_a'), {
      ventas_totales: 500,
      updated_at: serverTimestamp(),
    })
  );

  // Direct client inventory/availability edits by owner MUST fail (backend Admin SDK exclusive)
  await assertFails(
    updateDoc(doc(dbA, 'productos_alexpress', 'prod_a'), {
      stock: 50,
      updated_at: serverTimestamp(),
    })
  );
  await assertFails(
    updateDoc(doc(dbA, 'productos_alexpress', 'prod_a'), {
      disponible: false,
      updated_at: serverTimestamp(),
    })
  );

  // Legitimate commercial field updates without changing stock or disponible MUST succeed
  await assertSucceeds(
    updateDoc(doc(dbA, 'productos_alexpress', 'prod_a'), {
      precio: 3,
      precio_usd: 3,
      precio_ves: 150,
      tasa_usd_ves: 50,
      updated_at: serverTimestamp(),
    })
  );

  // Admin direct client stock/disponible mutations MUST also fail (backend Admin SDK exclusive)
  const adminDb = testEnv.authenticatedContext('admin_1', { admin: true, email_verified: true }).firestore();
  await assertFails(
    updateDoc(doc(adminDb, 'productos_alexpress', 'prod_a'), {
      stock: 999,
      updated_at: serverTimestamp(),
    })
  );
  await assertFails(
    updateDoc(doc(adminDb, 'productos_alexpress', 'prod_a'), {
      disponible: false,
      updated_at: serverTimestamp(),
    })
  );
  // Admin non-inventory moderation note update succeeds without touching stock/disponible
  await assertSucceeds(
    updateDoc(doc(adminDb, 'productos_alexpress', 'prod_a'), {
      motivo_rechazo_admin: 'Revisión de calidad',
      updated_at: serverTimestamp(),
    })
  );
});

test('direct client creates on compras_generales, subpedidos_alexpress, and idempotencias_checkout are blocked', async (t) => {
  if (skipIfNoEmulator(t)) return;
  const db = testEnv.authenticatedContext('buyer_a').firestore();
  await assertFails(
    setDoc(doc(db, 'compras_generales', 'fake_compra'), {
      comprador_uid: 'buyer_a',
      total_cobro_usd: 0.01,
      created_at: serverTimestamp(),
      updated_at: serverTimestamp(),
    })
  );
  await assertFails(
    setDoc(doc(db, 'subpedidos_alexpress', 'fake_sub'), {
      comprador_uid: 'buyer_a',
      vendedor_uid: 'merchant_a',
      subtotal_productos_usd: 0.01,
      costo_delivery_usd: 0,
      comision_alexpress_usd: 0,
      ganancia_tienda_usd: 0.01,
      created_at: serverTimestamp(),
      updated_at: serverTimestamp(),
    })
  );
  await assertFails(
    setDoc(doc(db, 'idempotencias_checkout', 'idem_1'), { owner: 'buyer_a' })
  );
});

test('buyer cannot create online Fiado directly in ventas_despensa (must use backend)', async (t) => {
  if (skipIfNoEmulator(t)) return;
  const db = testEnv.authenticatedContext('buyer_a').firestore();
  await assertFails(
    setDoc(doc(db, 'ventas_despensa', 'fiado_fake'), {
      vendedor_uid: 'merchant_a',
      comprador_uid: 'buyer_a',
      origen: 'comprador_online',
      tipo_pago: 'fiado',
      pago_verificado: false,
      stock_descontado: false,
      estado: 'pendiente_confirmacion_comprador',
      nombre_tienda: 'Tienda A',
      cliente_nombre: 'Comprador A',
      cliente_telefono: '04121234567',
      items: [],
      total_unidades: 1,
      total_usd: 1,
      total_ves: 50,
      tasa_bcv: 50,
      created_at: serverTimestamp(),
      updated_at: serverTimestamp(),
    })
  );
});

test('merchant cannot self-release payout status or archive subpedido; non-admin cannot create refunds', async (t) => {
  if (skipIfNoEmulator(t)) return;
  const dbM = testEnv.authenticatedContext('merchant_a').firestore();
  await assertFails(
    updateDoc(doc(dbM, 'subpedidos_alexpress', 'sub_a'), {
      estado_liquidacion: 'Disponible para transferencia',
      archivado: true,
      updated_at: serverTimestamp(),
    })
  );
  await assertFails(
    updateDoc(doc(dbM, 'subpedidos_alexpress', 'sub_a'), {
      subtotal_productos_usd: 999,
      updated_at: serverTimestamp(),
    })
  );
  await assertFails(
    setDoc(doc(dbM, 'reembolsos_alexpress', 'ref_fake'), {
      compra_general_id: 'compra_a',
      subpedido_id: 'sub_a',
      comprador_uid: 'buyer_a',
      vendedor_uid: 'merchant_a',
      monto_usd: 12,
      estado: 'Pendiente',
      motivo: 'Fake',
      created_at: serverTimestamp(),
      updated_at: serverTimestamp(),
    })
  );
});

test('legacy raffle collections are completely inaccessible from clients via default deny', async (t) => {
  if (skipIfNoEmulator(t)) return;
  const unauth = testEnv.unauthenticatedContext().firestore();
  const buyerA = testEnv.authenticatedContext('buyer_a').firestore();
  const merchantA = testEnv.authenticatedContext('merchant_a').firestore();
  const adminClaim = testEnv.authenticatedContext('admin_1', { admin: true, email_verified: true }).firestore();

  // Client reads denied across all roles (historical data preserved untouched in Firestore)
  await assertFails(getDoc(doc(unauth, 'rifas_alexpress', 'raffle_a')));
  await assertFails(getDoc(doc(buyerA, 'rifas_alexpress', 'raffle_a')));
  await assertFails(getDoc(doc(merchantA, 'rifas_alexpress', 'raffle_a')));
  await assertFails(getDoc(doc(adminClaim, 'rifas_alexpress', 'raffle_a')));

  await assertFails(getDoc(doc(buyerA, 'rifas_alexpress', 'raffle_a', 'participaciones', 'num_1')));
  await assertFails(getDoc(doc(merchantA, 'rifas_alexpress', 'raffle_a', 'pagos_privados', 'num_1')));
  await assertFails(getDoc(doc(adminClaim, 'rifas_alexpress', 'raffle_a', 'pagos_privados', 'num_1')));
  await assertFails(getDoc(doc(adminClaim, 'sorteo_compromisos', 'raffle_a')));

  // Client writes/updates/deletes denied across all roles
  await assertFails(
    setDoc(doc(buyerA, 'rifas_alexpress', 'raffle_a', 'participaciones', 'num_2'), {
      numero: 2,
      comprador_uid: 'buyer_a',
    })
  );
  await assertFails(
    updateDoc(doc(merchantA, 'rifas_alexpress', 'raffle_a'), {
      estado: 'cancelada',
      updated_at: serverTimestamp(),
    })
  );
  await assertFails(deleteDoc(doc(adminClaim, 'rifas_alexpress', 'raffle_a')));
});

test('buyer private KYC/banking doc is isolated from other buyers and unauthenticated users', async (t) => {
  if (skipIfNoEmulator(t)) return;
  const unauth = testEnv.unauthenticatedContext().firestore();
  const buyerA = testEnv.authenticatedContext('buyer_a').firestore();
  const buyerB = testEnv.authenticatedContext('buyer_b').firestore();
  const adminClaim = testEnv.authenticatedContext('admin_1', { admin: true, email_verified: true }).firestore();

  await assertFails(getDoc(doc(unauth, 'compradores_alexpress', 'buyer_a')));
  await assertFails(getDoc(doc(buyerB, 'compradores_alexpress', 'buyer_a')));
  await assertSucceeds(getDoc(doc(buyerA, 'compradores_alexpress', 'buyer_a')));
  await assertSucceeds(getDoc(doc(adminClaim, 'compradores_alexpress', 'buyer_a')));

  // Buyers may update profile fields, but KYC decisions and review metadata are server-owned.
  await assertFails(updateDoc(doc(buyerA, 'compradores_alexpress', 'buyer_a'), {
    kyc_estado: 'pending_review',
    updated_at: serverTimestamp(),
  }));
  await assertFails(updateDoc(doc(buyerA, 'compradores_alexpress', 'buyer_a'), {
    kyc_intentos: 99,
    updated_at: serverTimestamp(),
  }));
  await assertFails(updateDoc(doc(buyerA, 'compradores_alexpress', 'buyer_a'), {
    kyc_resumen: 'Manipulado por comprador',
    updated_at: serverTimestamp(),
  }));

  // A buyer cannot delete a pending biometric session; terminal sessions remain deletable for privacy.
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), 'biometria_verificaciones', 'kyc_pending_a'), {
      comprador_uid: 'buyer_a',
      estado: 'pending_review',
      proveedor: 'test',
      consentimiento_fecha: new Date().toISOString(),
      eliminar_despues_de: new Date(Date.now() + 86400000).toISOString(),
      created_at: Timestamp.now(),
      updated_at: Timestamp.now(),
    });
    await setDoc(doc(ctx.firestore(), 'biometria_verificaciones', 'kyc_rejected_a'), {
      comprador_uid: 'buyer_a',
      estado: 'rejected',
      proveedor: 'test',
      consentimiento_fecha: new Date().toISOString(),
      eliminar_despues_de: new Date(Date.now() + 86400000).toISOString(),
      created_at: Timestamp.now(),
      updated_at: Timestamp.now(),
    });
  });
  await assertFails(deleteDoc(doc(buyerA, 'biometria_verificaciones', 'kyc_pending_a')));
  await assertSucceeds(deleteDoc(doc(buyerA, 'biometria_verificaciones', 'kyc_rejected_a')));
});

test('admin role spoofing via admins_alexpress doc or es_administrador flag fails; Custom Claim and verified bootstrap succeed', async (t) => {
  if (skipIfNoEmulator(t)) return;
  // Seed a spoofed admins_alexpress doc without custom claim
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), 'admins_alexpress', 'spoof_uid'), {
      uid: 'spoof_uid',
      email: 'spoof@example.com',
      nombre: 'Spoof',
      rol: 'super_admin',
      activo: true,
      created_at: Timestamp.now(),
      updated_at: Timestamp.now(),
    });
  });

  const spoofDb = testEnv.authenticatedContext('spoof_uid').firestore();
  await assertFails(getDoc(doc(spoofDb, 'compradores_alexpress', 'buyer_a')));
  await assertFails(deleteDoc(doc(spoofDb, 'rifas_alexpress', 'raffle_a')));

  // Unverified bootstrap email must FAIL
  const unverifiedBootstrap = testEnv
    .authenticatedContext('boot_1', {
      email: 'carlosescalonash@gmail.com',
      email_verified: false,
    })
    .firestore();
  await assertFails(getDoc(doc(unverifiedBootstrap, 'compradores_alexpress', 'buyer_a')));

  // Verified bootstrap email MUST SUCCEED
  const verifiedBootstrap = testEnv
    .authenticatedContext('boot_1', {
      email: 'carlosescalonash@gmail.com',
      email_verified: true,
    })
    .firestore();
  await assertSucceeds(getDoc(doc(verifiedBootstrap, 'compradores_alexpress', 'buyer_a')));

  // Admin Custom Claim WITHOUT email_verified MUST FAIL (no missing-field error)
  const claimNoEmailVerified = testEnv.authenticatedContext('admin_no_ev', { admin: true }).firestore();
  await assertFails(getDoc(doc(claimNoEmailVerified, 'compradores_alexpress', 'buyer_a')));

  // Admin Custom Claim WITH email_verified: false MUST FAIL
  const claimFalseEmailVerified = testEnv
    .authenticatedContext('admin_false_ev', { admin: true, email_verified: false })
    .firestore();
  await assertFails(getDoc(doc(claimFalseEmailVerified, 'compradores_alexpress', 'buyer_a')));

  // Verified Admin Custom Claim MUST SUCCEED
  const claimAdmin = testEnv
    .authenticatedContext('admin_2', { admin: true, email_verified: true })
    .firestore();
  await assertSucceeds(getDoc(doc(claimAdmin, 'compradores_alexpress', 'buyer_a')));

  // User WITHOUT email property can still perform legitimate owner operations without evaluation errors
  const noEmailBuyer = testEnv.authenticatedContext('buyer_a', {}).firestore();
  await assertSucceeds(getDoc(doc(noEmailBuyer, 'compradores_alexpress', 'buyer_a')));
  await assertSucceeds(
    updateDoc(doc(noEmailBuyer, 'compradores_alexpress', 'buyer_a'), {
      telefono: '04129998877',
      updated_at: serverTimestamp(),
    })
  );

  // Buyer CANNOT modify own suspension fields
  await assertFails(
    updateDoc(doc(noEmailBuyer, 'compradores_alexpress', 'buyer_a'), {
      cuenta_suspendida: true,
      suspension_motivo: 'Auto-suspend',
      updated_at: serverTimestamp(),
    })
  );

  // Even a verified admin CANNOT directly update compradores_alexpress or tasa_cambio from client
  await assertFails(
    updateDoc(doc(claimAdmin, 'compradores_alexpress', 'buyer_a'), {
      cuenta_suspendida: true,
      suspension_motivo: 'Directo cliente',
      updated_at: serverTimestamp(),
    })
  );
  await assertFails(
    setDoc(doc(claimAdmin, 'configuracion_alexpress', 'tasa_cambio'), {
      modo: 'manual_admin',
      tasa_manual: 99,
      fuente: 'Cliente',
      updated_at: serverTimestamp(),
    })
  );
});

test('merchant cannot self-approve products via moderado_por_ia gemini or reactivate blocked products', async (t) => {
  if (skipIfNoEmulator(t)) return;
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'productos_alexpress', 'prod_blocked'), {
      vendedor_uid: 'merchant_a',
      nombre_tienda: 'Tienda A',
      slug_tienda: 'tienda-a',
      nombre: 'Bloqueado',
      categoria: 'Alimentos',
      subcategoria: 'Otros',
      precio: 5,
      moneda: 'USD',
      precio_usd: 5,
      precio_ves: 200,
      tasa_usd_ves: 40,
      stock: 5,
      disponible: false,
      bloqueado_admin: true,
      estado_aprobacion: 'rejected',
      aprobado_admin: false,
      foto_url: 'https://example.com/a.jpg',
      image_source: 'upload',
      google_source_url: '',
      created_at: Timestamp.now(),
      updated_at: Timestamp.now(),
    });
  });

  const dbA = testEnv.authenticatedContext('merchant_a').firestore();
  await assertFails(
    setDoc(doc(dbA, 'productos_alexpress', 'prod_forged'), {
      vendedor_uid: 'merchant_a',
      nombre_tienda: 'Tienda A',
      slug_tienda: 'tienda-a',
      nombre: 'Forjado IA',
      codigo_barras: '7590000111222',
      categoria: 'Alimentos',
      subcategoria: 'Otros',
      precio: 10,
      moneda: 'USD',
      precio_usd: 10,
      precio_ves: 400,
      tasa_usd_ves: 40,
      stock: 10,
      disponible: true,
      bloqueado_admin: false,
      estado_aprobacion: 'approved',
      aprobado_admin: true,
      moderado_por_ia: 'gemini',
      foto_url: 'https://example.com/a.jpg',
      image_source: 'upload',
      google_source_url: '',
      created_at: serverTimestamp(),
      updated_at: serverTimestamp(),
    })
  );

  await assertFails(
    updateDoc(doc(dbA, 'productos_alexpress', 'prod_blocked'), {
      stock: 10,
      disponible: true,
      updated_at: serverTimestamp(),
    })
  );
});

test('backend-only collections reject all client writes and enforce strict read isolation', async (t) => {
  if (skipIfNoEmulator(t)) return;
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'identidades_registradas', 'hmac_doc_1'), { estado: 'activa' });
    await setDoc(doc(db, 'turnstile_tokens_usados', 'tok_hash_1'), { used: true });
    await setDoc(doc(db, 'auditoria_identidades', 'aud_id_1'), { resultado: 'released_abandoned_reservation' });
    await setDoc(doc(db, 'auditoria_fiscal_rif', 'aud_rif_1'), { estado_nuevo: 'verified' });
    await setDoc(doc(db, 'documentos_fiscales', 'doc_fisc_1'), {
      comprador_uid: 'buyer_a',
      emisor_tipo: 'comercio',
      emisor_uid: 'merchant_a',
      estado: 'borrador',
    });
    await setDoc(doc(db, 'idempotencias_checkout', 'idem_1'), { buyer_uid: 'buyer_a' });
    await setDoc(doc(db, 'pagos_privados', 'pp_1'), { amount: 10 });
  });

  const buyerA = testEnv.authenticatedContext('buyer_a').firestore();
  const buyerB = testEnv.authenticatedContext('buyer_b').firestore();
  const merchantA = testEnv.authenticatedContext('merchant_a').firestore();
  const admin = testEnv.authenticatedContext('admin_1', { admin: true, email_verified: true }).firestore();
  const unauth = testEnv.unauthenticatedContext().firestore();

  // Strictly unreadable AND unwritable from any client (including admin claim)
  for (const col of ['identidades_registradas', 'turnstile_tokens_usados', 'idempotencias_checkout', 'pagos_privados']) {
    for (const ctx of [unauth, buyerA, merchantA, admin]) {
      await assertFails(getDoc(doc(ctx, col, col === 'identidades_registradas' ? 'hmac_doc_1' : col === 'turnstile_tokens_usados' ? 'tok_hash_1' : col === 'idempotencias_checkout' ? 'idem_1' : 'pp_1')));
      await assertFails(setDoc(doc(ctx, col, 'client_write'), { forged: true }));
    }
  }

  // Append-only audit collections: admin read-only, ZERO client writes
  for (const [col, id] of [
    ['auditoria_identidades', 'aud_id_1'],
    ['auditoria_fiscal_rif', 'aud_rif_1'],
  ] as const) {
    await assertSucceeds(getDoc(doc(admin, col, id)));
    await assertFails(getDoc(doc(buyerA, col, id)));
    await assertFails(getDoc(doc(merchantA, col, id)));
    await assertFails(getDoc(doc(unauth, col, id)));
    await assertFails(setDoc(doc(admin, col, 'forged_audit'), { forged: true }));
    await assertFails(deleteDoc(doc(admin, col, id)));
  }

  // Fiscal drafts: isolated reads (buyer_a, merchant_a, admin); ZERO client writes
  await assertSucceeds(getDoc(doc(buyerA, 'documentos_fiscales', 'doc_fisc_1')));
  await assertSucceeds(getDoc(doc(merchantA, 'documentos_fiscales', 'doc_fisc_1')));
  await assertSucceeds(getDoc(doc(admin, 'documentos_fiscales', 'doc_fisc_1')));
  await assertFails(getDoc(doc(buyerB, 'documentos_fiscales', 'doc_fisc_1')));
  await assertFails(getDoc(doc(unauth, 'documentos_fiscales', 'doc_fisc_1')));
  await assertFails(setDoc(doc(admin, 'documentos_fiscales', 'doc_fisc_forged'), { estado: 'emitida' }));
  await assertFails(updateDoc(doc(admin, 'documentos_fiscales', 'doc_fisc_1'), { estado: 'emitida' }));
});

test('audit_logs blocks ALL client creates (buyer, merchant, admin), updates, deletes, and restricts reads to admin', async (t) => {
  if (skipIfNoEmulator(t)) return;
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), 'audit_logs', 'log_server'), {
      actor_uid: 'buyer_a',
      actor_nombre: 'Comprador A',
      actor_rol: 'comprador',
      accion: 'PERFIL_ACTUALIZADO',
      detalles: 'Escrito por backend Admin SDK.',
      created_at: Timestamp.now(),
    });
  });

  const unauth = testEnv.unauthenticatedContext().firestore();
  const buyerA = testEnv.authenticatedContext('buyer_a').firestore();
  const merchantA = testEnv.authenticatedContext('merchant_a').firestore();
  const admin = testEnv.authenticatedContext('admin_1', { admin: true, email_verified: true }).firestore();

  const samplePayload = {
    actor_uid: 'buyer_a',
    actor_nombre: 'Comprador A',
    actor_rol: 'comprador',
    accion: 'INTENTO_CLIENTE',
    detalles: 'Debe rechazarse.',
    created_at: serverTimestamp(),
  };

  // ALL client creates MUST fail — including buyer, merchant, and admin
  await assertFails(setDoc(doc(unauth, 'audit_logs', 'log_unauth'), samplePayload));
  await assertFails(setDoc(doc(buyerA, 'audit_logs', 'log_buyer'), samplePayload));
  await assertFails(
    setDoc(doc(merchantA, 'audit_logs', 'log_merchant'), {
      ...samplePayload,
      actor_uid: 'merchant_a',
      actor_rol: 'vendedor',
    })
  );
  await assertFails(
    setDoc(doc(admin, 'audit_logs', 'log_admin'), {
      ...samplePayload,
      actor_uid: 'admin_1',
      actor_rol: 'admin',
    })
  );

  // Read restricted strictly to admin; update/delete blocked for everyone
  await assertFails(getDoc(doc(unauth, 'audit_logs', 'log_server')));
  await assertFails(getDoc(doc(buyerA, 'audit_logs', 'log_server')));
  await assertFails(getDoc(doc(merchantA, 'audit_logs', 'log_server')));
  await assertSucceeds(getDoc(doc(admin, 'audit_logs', 'log_server')));
  await assertFails(updateDoc(doc(admin, 'audit_logs', 'log_server'), { detalles: 'alterado' }));
  await assertFails(deleteDoc(doc(admin, 'audit_logs', 'log_server')));
});

