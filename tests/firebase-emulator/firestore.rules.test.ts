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
    await setDoc(doc(db, 'admins_alexpress', 'admin@test.com'), {
      uid: 'admin_1', email: 'admin@test.com', nombre: 'Admin Emulator',
      rol: 'admin', activo: true, created_at: now, updated_at: now,
    });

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
  const adminDb = testEnv.authenticatedContext('admin_1', { email: 'admin@test.com' }).firestore();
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

test('seller cannot mark a suborder delivered until a one-time recipient authorization is verified', async (t) => {
  if (skipIfNoEmulator(t)) return;
  const db = testEnv.authenticatedContext('merchant_a').firestore();
  const proofUpdate = {
    estado: 'Entregado',
    evidencia_entrega_url: 'https://cdn.example.com/delivery-proof.jpg',
    evidencia_entrega_tipo: 'image',
    evidencia_entrega_at: new Date().toISOString(),
    updated_at: serverTimestamp(),
  };

  const proofRecord = {
    tipo_origen: 'subpedido',
    referencia_id: 'sub_a',
    compra_general_id: 'compra_a',
    vendedor_uid: 'merchant_a',
    nombre_tienda: 'Tienda A',
    comprador_uid: 'buyer_a',
    nombre_comprador: 'Comprador A',
    direccion_entrega: 'Av. Principal Caracas',
    evidencia_url: 'https://cdn.example.com/delivery-proof.jpg',
    evidencia_tipo: 'image',
    receptor_nombre: 'Comprador A',
    receptor_parentesco: 'Titular',
    autorizacion_receptor_verificada: true,
    ai_precheck_estado: 'pending_human_review',
    ai_precheck_confianza: 0.6,
    ai_precheck_flags: ['review_required'],
    ai_review_summary: 'La evidencia requiere revisión humana.',
    ai_precheck_details: ['La IA no confirma la entrega.'],
    ai_evidence_sha256: 'a'.repeat(64),
    ai_evidence_type: 'image',
    ai_requires_human_review: true,
    ai_final_decision_allowed: false,
    ai_money_release_allowed: false,
    revisada_admin: false,
    entregado_at: new Date().toISOString(),
    created_at: serverTimestamp(),
    updated_at: serverTimestamp(),
  };

  // The seller cannot create an admin-facing proof record before backend verification.
  await assertFails(setDoc(doc(db, 'evidencias_entrega', 'subpedido_sub_a'), proofRecord));

  // A seller cannot bypass the backend authorization endpoint by writing delivery evidence directly.
  await assertFails(updateDoc(doc(db, 'subpedidos_alexpress', 'sub_a'), proofUpdate));
  await assertFails(updateDoc(doc(db, 'subpedidos_alexpress', 'sub_a'), {
    ...proofUpdate,
    delivery_recipient_verified: true,
    delivery_recipient_name: 'Comprador A',
  }));

  // Simulate the trusted backend consuming a valid one-time code and recording the recipient.
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await updateDoc(doc(ctx.firestore(), 'subpedidos_alexpress', 'sub_a'), {
      delivery_recipient_verified: true,
      delivery_recipient_name: 'Comprador A',
      delivery_recipient_relationship: 'Titular',
      delivery_ai_precheck: {
        status: 'pending_human_review',
        confidence: 0.6,
        flags: ['review_required'],
        summary: 'La evidencia requiere revisión humana.',
        details: ['La IA no confirma la entrega.'],
        evidence_sha256: 'a'.repeat(64),
        evidence_type: 'image',
        requires_human_review: true,
        final_decision_allowed: false,
        money_release_allowed: false,
      },
    });
  });

  await assertSucceeds(updateDoc(doc(db, 'subpedidos_alexpress', 'sub_a'), proofUpdate));
  await assertSucceeds(setDoc(doc(db, 'evidencias_entrega', 'subpedido_sub_a'), proofRecord));
});

test('legacy raffle collections are completely inaccessible from clients via default deny', async (t) => {
  if (skipIfNoEmulator(t)) return;
  const unauth = testEnv.unauthenticatedContext().firestore();
  const buyerA = testEnv.authenticatedContext('buyer_a').firestore();
  const merchantA = testEnv.authenticatedContext('merchant_a').firestore();
  const adminClaim = testEnv.authenticatedContext('admin_1', { email: 'admin@test.com' }).firestore();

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

test('antifraud alerts are readable only by admins and all client writes are denied', async (t) => {
  if (skipIfNoEmulator(t)) return;
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), 'alertas_antifraude', 'alert_test_1'), {
      tipo: 'comprobante_rechazado',
      usuario_uid: 'buyer_a',
      usuario_email: '',
      usuario_nombre: 'Comprador A',
      usuario_rol: 'comprador',
      ip_key: 'not_collected',
      ip_mask: 'No disponible',
      intentos: 2,
      detalles: 'Dos comprobantes rechazados.',
      resuelta: false,
      created_at: Timestamp.now(),
    });
    await setDoc(doc(ctx.firestore(), 'contadores_antifraude', 'buyer_a'), {
      usuario_uid: 'buyer_a',
      comprobantes_rechazados: 2,
      updated_at: Timestamp.now(),
    });
  });

  const unauth = testEnv.unauthenticatedContext().firestore();
  const buyer = testEnv.authenticatedContext('buyer_a').firestore();
  const admin = testEnv.authenticatedContext('admin_1', { email: 'admin@test.com' }).firestore();
  const alertRefBuyer = doc(buyer, 'alertas_antifraude', 'alert_test_1');
  const alertRefAdmin = doc(admin, 'alertas_antifraude', 'alert_test_1');

  await assertFails(getDoc(doc(unauth, 'alertas_antifraude', 'alert_test_1')));
  await assertFails(getDoc(alertRefBuyer));
  await assertSucceeds(getDoc(alertRefAdmin));
  await assertFails(setDoc(doc(buyer, 'alertas_antifraude', 'forged_buyer'), { usuario_uid: 'buyer_a' }));
  await assertFails(setDoc(doc(admin, 'alertas_antifraude', 'forged_admin'), { usuario_uid: 'buyer_a' }));
  await assertFails(updateDoc(alertRefAdmin, { resuelta: true }));
  await assertFails(deleteDoc(alertRefAdmin));
  for (const db of [buyer, admin, unauth]) {
    await assertFails(getDoc(doc(db, 'contadores_antifraude', 'buyer_a')));
    await assertFails(setDoc(doc(db, 'contadores_antifraude', 'forged'), { comprobantes_rechazados: 99 }));
  }
});

test('buyer private KYC/banking doc is isolated from other buyers and unauthenticated users', async (t) => {
  if (skipIfNoEmulator(t)) return;
  const unauth = testEnv.unauthenticatedContext().firestore();
  const buyerA = testEnv.authenticatedContext('buyer_a').firestore();
  const buyerB = testEnv.authenticatedContext('buyer_b').firestore();
  const adminClaim = testEnv.authenticatedContext('admin_1', { email: 'admin@test.com' }).firestore();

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

test('email directory grants only official super admins and active matching admin records', async (t) => {
  if (skipIfNoEmulator(t)) return;
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    const now = Timestamp.now();
    const adminFixtures: Array<[string, string, 'admin' | 'super_admin', boolean]> = [
      ['staff@alexpressve.com', 'staff_admin_1', 'admin', true],
      ['inactive@alexpressve.com', 'inactive_admin_1', 'admin', false],
      ['spoof@alexpressve.com', 'spoof_admin_1', 'super_admin', true],
    ];
    for (const [email, uid, role, active] of adminFixtures) {
      await setDoc(doc(db, 'admins_alexpress', email), {
        uid, email, nombre: 'Admin de prueba', rol: role, activo: active,
        created_at: now, updated_at: now,
      });
    }
  });

  for (const [uid, email] of [
    ['official_carlos_uid', 'carlosescalonash@gmail.com'],
    ['official_strange_uid', 'strangeworldsh@gmail.com'],
  ]) {
    const official = testEnv.authenticatedContext(uid, { email, email_verified: false }).firestore();
    await assertSucceeds(getDoc(doc(official, 'compradores_alexpress', 'buyer_a')));
    await assertSucceeds(getDoc(doc(official, 'admins_alexpress', email)));
  }

  const official = testEnv.authenticatedContext('official_carlos_uid', {
    email: 'carlosescalonash@gmail.com', email_verified: false,
  }).firestore();
  await assertSucceeds(setDoc(doc(official, 'admins_alexpress', 'newstaff@alexpressve.com'), {
    uid: 'new_staff_uid', email: 'newstaff@alexpressve.com', nombre: 'Nuevo Staff',
    rol: 'admin', activo: true, created_at: serverTimestamp(), updated_at: serverTimestamp(),
  }));
  await assertFails(setDoc(doc(official, 'admins_alexpress', 'carlosescalonash@gmail.com'), {
    uid: 'official_carlos_uid', email: 'carlosescalonash@gmail.com', nombre: 'Override',
    rol: 'admin', activo: true, created_at: serverTimestamp(), updated_at: serverTimestamp(),
  }));

  const regular = testEnv.authenticatedContext('staff_admin_1', {
    email: 'staff@alexpressve.com', email_verified: false,
  }).firestore();
  await assertSucceeds(getDoc(doc(regular, 'compradores_alexpress', 'buyer_a')));
  await assertSucceeds(getDoc(doc(regular, 'admins_alexpress', 'staff@alexpressve.com')));
  await assertSucceeds(updateDoc(doc(regular, 'admins_alexpress', 'staff@alexpressve.com'), {
    ultimo_ping_at: '2026-12-27T12:00:00.000Z', updated_at: serverTimestamp(),
  }));
  await assertFails(updateDoc(doc(regular, 'admins_alexpress', 'staff@alexpressve.com'), {
    activo: false, updated_at: serverTimestamp(),
  }));
  await assertFails(setDoc(doc(regular, 'admins_alexpress', 'another@alexpressve.com'), {
    uid: 'another_uid', email: 'another@alexpressve.com', nombre: 'Another',
    rol: 'admin', activo: true, created_at: serverTimestamp(), updated_at: serverTimestamp(),
  }));

  const inactive = testEnv.authenticatedContext('inactive_admin_1', {
    email: 'inactive@alexpressve.com',
  }).firestore();
  await assertFails(getDoc(doc(inactive, 'compradores_alexpress', 'buyer_a')));
  const spoof = testEnv.authenticatedContext('spoof_admin_1', {
    email: 'spoof@alexpressve.com',
  }).firestore();
  await assertFails(getDoc(doc(spoof, 'compradores_alexpress', 'buyer_a')));
  const unlisted = testEnv.authenticatedContext('ordinary_user', {
    email: 'ordinary@example.com',
  }).firestore();
  await assertFails(getDoc(doc(unlisted, 'compradores_alexpress', 'buyer_a')));

  const noEmailBuyer = testEnv.authenticatedContext('buyer_a', {}).firestore();
  await assertSucceeds(getDoc(doc(noEmailBuyer, 'compradores_alexpress', 'buyer_a')));
  await assertSucceeds(updateDoc(doc(noEmailBuyer, 'compradores_alexpress', 'buyer_a'), {
    telefono: '04129998877', updated_at: serverTimestamp(),
  }));
  await assertFails(updateDoc(doc(noEmailBuyer, 'compradores_alexpress', 'buyer_a'), {
    cuenta_suspendida: true, suspension_motivo: 'Auto-suspend', updated_at: serverTimestamp(),
  }));
  await assertFails(updateDoc(doc(regular, 'compradores_alexpress', 'buyer_a'), {
    cuenta_suspendida: true, suspension_motivo: 'Directo cliente', updated_at: serverTimestamp(),
  }));
  await assertFails(setDoc(doc(regular, 'configuracion_alexpress', 'tasa_cambio'), {
    modo: 'manual_admin', tasa_manual: 99, fuente: 'Cliente', updated_at: serverTimestamp(),
  }));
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
  const admin = testEnv.authenticatedContext('admin_1', { email: 'admin@test.com' }).firestore();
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
  const admin = testEnv.authenticatedContext('admin_1', { email: 'admin@test.com' }).firestore();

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

test('mensajes_tiendas blocks direct client writes, allows participant reads and own unread reset, and keeps soporte_chats/tickets_soporte intact', async (t) => {
  if (skipIfNoEmulator(t)) return;
  const chatId = 'buyer_a__merchant_a';
  const nowTs = Timestamp.now();

  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'mensajes_tiendas', chatId), {
      chat_id: chatId,
      comprador_uid: 'buyer_a',
      comprador_nombre: 'Comprador A',
      vendedor_uid: 'merchant_a',
      slug_tienda: 'tienda-a',
      nombre_tienda: 'Tienda A',
      ultimo_mensaje: 'Hola, ¿está disponible?',
      ultimo_remitente_uid: 'buyer_a',
      ultimo_remitente_rol: 'comprador',
      no_leidos_comercio: 2,
      no_leidos_comprador: 1,
      created_at: nowTs,
      updated_at: nowTs,
    });
    await setDoc(doc(db, 'mensajes_tiendas', chatId, 'mensajes', 'msg_1'), {
      chat_id: chatId,
      comprador_uid: 'buyer_a',
      vendedor_uid: 'merchant_a',
      remitente_uid: 'buyer_a',
      remitente_rol: 'comprador',
      remitente_nombre: 'Comprador A',
      texto: 'Hola, ¿está disponible?',
      created_at: nowTs,
    });
    await setDoc(doc(db, 'mensajes_retenidos', 'held_1'), {
      chat_id: chatId,
      remitente_uid: 'buyer_a',
      texto: 'Mensaje en revisión',
      estado: 'pending_review',
    });
    await setDoc(doc(db, 'infracciones_chat', 'inf_1'), {
      chat_id: chatId,
      usuario_uid: 'buyer_a',
      motivo: 'evasion',
    });
    await setDoc(doc(db, 'infracciones_chat_contadores', 'buyer_a__chat'), {
      usuario_uid: 'buyer_a',
      chat_id: chatId,
      total: 1,
    });
    await setDoc(doc(db, 'sanciones_mensajeria', 'buyer_a'), {
      usuario_uid: 'buyer_a',
      activa: true,
    });
    await setDoc(doc(db, 'idempotencias_chat', 'idem_1'), {
      key: 'idem_1',
    });
    await setDoc(doc(db, 'apelaciones_moderacion', 'app_1'), {
      usuario_uid: 'buyer_a',
      estado: 'pending_review',
    });
  });

  const unauth = testEnv.unauthenticatedContext().firestore();
  const buyerA = testEnv.authenticatedContext('buyer_a').firestore();
  const merchantA = testEnv.authenticatedContext('merchant_a').firestore();
  const outsider = testEnv.authenticatedContext('buyer_b').firestore();
  const admin = testEnv.authenticatedContext('admin_1', { email: 'admin@test.com' }).firestore();
  const superAdmin = testEnv.authenticatedContext('official_carlos_uid', { email: 'carlosescalonash@gmail.com' }).firestore();

  // Direct client creates into mensajes_tiendas or mensajes subcollection MUST fail (moderation bypass protection)
  await assertFails(
    setDoc(doc(buyerA, 'mensajes_tiendas', 'buyer_a__merchant_b'), {
      chat_id: 'buyer_a__merchant_b',
      comprador_uid: 'buyer_a',
      comprador_nombre: 'Comprador A',
      vendedor_uid: 'merchant_b',
      slug_tienda: 'tienda-b',
      nombre_tienda: 'Tienda B',
      ultimo_mensaje: 'escribeme por whatsapp',
      ultimo_remitente_uid: 'buyer_a',
      ultimo_remitente_rol: 'comprador',
      no_leidos_comercio: 1,
      no_leidos_comprador: 0,
      created_at: serverTimestamp(),
      updated_at: serverTimestamp(),
    })
  );
  await assertFails(
    setDoc(doc(merchantA, 'mensajes_tiendas', 'buyer_b__merchant_a'), {
      chat_id: 'buyer_b__merchant_a',
      comprador_uid: 'buyer_b',
      comprador_nombre: 'Comprador B',
      vendedor_uid: 'merchant_a',
      slug_tienda: 'tienda-a',
      nombre_tienda: 'Tienda A',
      ultimo_mensaje: 'bypass',
      ultimo_remitente_uid: 'merchant_a',
      ultimo_remitente_rol: 'vendedor',
      no_leidos_comercio: 0,
      no_leidos_comprador: 1,
      created_at: serverTimestamp(),
      updated_at: serverTimestamp(),
    })
  );
  await assertFails(
    setDoc(doc(buyerA, 'mensajes_tiendas', chatId, 'mensajes', 'msg_bypass'), {
      chat_id: chatId,
      comprador_uid: 'buyer_a',
      vendedor_uid: 'merchant_a',
      remitente_uid: 'buyer_a',
      remitente_rol: 'comprador',
      remitente_nombre: 'Comprador A',
      texto: 'direct client bypass',
      created_at: serverTimestamp(),
    })
  );
  await assertFails(
    setDoc(doc(merchantA, 'mensajes_tiendas', chatId, 'mensajes', 'msg_bypass_m'), {
      chat_id: chatId,
      comprador_uid: 'buyer_a',
      vendedor_uid: 'merchant_a',
      remitente_uid: 'merchant_a',
      remitente_rol: 'vendedor',
      remitente_nombre: 'Tienda A',
      texto: 'merchant direct bypass',
      created_at: serverTimestamp(),
    })
  );
  await assertFails(
    setDoc(doc(outsider, 'mensajes_tiendas', chatId, 'mensajes', 'msg_bypass_o'), {
      chat_id: chatId,
      comprador_uid: 'buyer_a',
      vendedor_uid: 'merchant_a',
      remitente_uid: 'buyer_b',
      remitente_rol: 'comprador',
      remitente_nombre: 'Outsider',
      texto: 'outsider bypass',
      created_at: serverTimestamp(),
    })
  );

  // Even admin client cannot bypass server-side moderation writes
  await assertFails(
    setDoc(doc(admin, 'mensajes_tiendas', chatId, 'mensajes', 'msg_bypass_a'), {
      chat_id: chatId,
      comprador_uid: 'buyer_a',
      vendedor_uid: 'merchant_a',
      remitente_uid: 'admin_1',
      remitente_rol: 'vendedor',
      remitente_nombre: 'Admin',
      texto: 'admin direct bypass',
      created_at: serverTimestamp(),
    })
  );

  // Updating ultimo_mensaje or other participant's unread counter MUST fail
  await assertFails(
    updateDoc(doc(buyerA, 'mensajes_tiendas', chatId), {
      ultimo_mensaje: 'mensaje alterado sin moderacion',
      updated_at: serverTimestamp(),
    })
  );
  await assertFails(
    updateDoc(doc(buyerA, 'mensajes_tiendas', chatId), {
      no_leidos_comercio: 0,
      updated_at: serverTimestamp(),
    })
  );
  await assertFails(
    updateDoc(doc(merchantA, 'mensajes_tiendas', chatId), {
      no_leidos_comprador: 0,
      updated_at: serverTimestamp(),
    })
  );
  await assertFails(deleteDoc(doc(buyerA, 'mensajes_tiendas', chatId)));
  await assertFails(deleteDoc(doc(buyerA, 'mensajes_tiendas', chatId, 'mensajes', 'msg_1')));

  // ONLY participants CAN read thread and messages; outsider, unauth, admin & superAdmin CANNOT bypass backend audit
  await assertSucceeds(getDoc(doc(buyerA, 'mensajes_tiendas', chatId)));
  await assertSucceeds(getDoc(doc(merchantA, 'mensajes_tiendas', chatId)));
  await assertFails(getDoc(doc(admin, 'mensajes_tiendas', chatId)));
  await assertFails(getDoc(doc(superAdmin, 'mensajes_tiendas', chatId)));
  await assertFails(getDoc(doc(outsider, 'mensajes_tiendas', chatId)));
  await assertFails(getDoc(doc(unauth, 'mensajes_tiendas', chatId)));

  await assertSucceeds(getDoc(doc(buyerA, 'mensajes_tiendas', chatId, 'mensajes', 'msg_1')));
  await assertSucceeds(getDoc(doc(merchantA, 'mensajes_tiendas', chatId, 'mensajes', 'msg_1')));
  await assertFails(getDoc(doc(admin, 'mensajes_tiendas', chatId, 'mensajes', 'msg_1')));
  await assertFails(getDoc(doc(superAdmin, 'mensajes_tiendas', chatId, 'mensajes', 'msg_1')));
  await assertFails(getDoc(doc(outsider, 'mensajes_tiendas', chatId, 'mensajes', 'msg_1')));
  await assertFails(getDoc(doc(unauth, 'mensajes_tiendas', chatId, 'mensajes', 'msg_1')));

  // Admin & superAdmin also cannot forge messages to impersonate buyer or seller
  await assertFails(
    setDoc(doc(superAdmin, 'mensajes_tiendas', chatId, 'mensajes', 'msg_spoof_sa'), {
      chat_id: chatId,
      comprador_uid: 'buyer_a',
      vendedor_uid: 'merchant_a',
      remitente_uid: 'buyer_a',
      remitente_rol: 'comprador',
      remitente_nombre: 'Comprador A',
      texto: 'spoof attempt',
      created_at: serverTimestamp(),
    })
  );

  // Participants CAN reset ONLY their own unread counter to 0
  await assertSucceeds(
    updateDoc(doc(buyerA, 'mensajes_tiendas', chatId), {
      no_leidos_comprador: 0,
      updated_at: serverTimestamp(),
    })
  );
  await assertSucceeds(
    updateDoc(doc(merchantA, 'mensajes_tiendas', chatId), {
      no_leidos_comercio: 0,
      updated_at: serverTimestamp(),
    })
  );

  // Moderation collections: ALL client writes blocked (even admin); read scopes enforced
  await assertFails(setDoc(doc(buyerA, 'mensajes_retenidos', 'held_x'), { estado: 'approved' }));
  await assertFails(updateDoc(doc(admin, 'mensajes_retenidos', 'held_1'), { estado: 'approved' }));
  await assertSucceeds(getDoc(doc(buyerA, 'mensajes_retenidos', 'held_1')));
  await assertSucceeds(getDoc(doc(admin, 'mensajes_retenidos', 'held_1')));
  await assertFails(getDoc(doc(outsider, 'mensajes_retenidos', 'held_1')));

  await assertFails(setDoc(doc(buyerA, 'infracciones_chat', 'inf_x'), { usuario_uid: 'buyer_a' }));
  await assertFails(deleteDoc(doc(admin, 'infracciones_chat', 'inf_1')));
  await assertSucceeds(getDoc(doc(buyerA, 'infracciones_chat', 'inf_1')));
  await assertSucceeds(getDoc(doc(admin, 'infracciones_chat', 'inf_1')));
  await assertFails(getDoc(doc(outsider, 'infracciones_chat', 'inf_1')));

  await assertFails(setDoc(doc(buyerA, 'infracciones_chat_contadores', 'buyer_a__x'), { total: 0 }));
  await assertFails(getDoc(doc(buyerA, 'infracciones_chat_contadores', 'buyer_a__chat')));
  await assertSucceeds(getDoc(doc(admin, 'infracciones_chat_contadores', 'buyer_a__chat')));

  await assertFails(updateDoc(doc(buyerA, 'sanciones_mensajeria', 'buyer_a'), { activa: false }));
  await assertFails(updateDoc(doc(admin, 'sanciones_mensajeria', 'buyer_a'), { activa: false }));
  await assertSucceeds(getDoc(doc(buyerA, 'sanciones_mensajeria', 'buyer_a')));
  await assertSucceeds(getDoc(doc(admin, 'sanciones_mensajeria', 'buyer_a')));
  await assertFails(getDoc(doc(outsider, 'sanciones_mensajeria', 'buyer_a')));

  await assertFails(getDoc(doc(admin, 'idempotencias_chat', 'idem_1')));
  await assertFails(setDoc(doc(admin, 'idempotencias_chat', 'idem_2'), { key: 'idem_2' }));

  await assertFails(setDoc(doc(buyerA, 'apelaciones_moderacion', 'app_x'), { estado: 'approved' }));
  await assertFails(updateDoc(doc(admin, 'apelaciones_moderacion', 'app_1'), { estado: 'approved' }));
  await assertSucceeds(getDoc(doc(buyerA, 'apelaciones_moderacion', 'app_1')));
  await assertSucceeds(getDoc(doc(admin, 'apelaciones_moderacion', 'app_1')));
  await assertFails(getDoc(doc(outsider, 'apelaciones_moderacion', 'app_1')));

  // Separate support system (soporte_chats & tickets_soporte) stays fully functional
  await assertSucceeds(
    setDoc(doc(buyerA, 'soporte_chats', 'sup_buyer_a'), {
      user_uid: 'buyer_a',
      estado: 'waiting_admin',
      created_at: serverTimestamp(),
      updated_at: serverTimestamp(),
    })
  );
  await assertSucceeds(
    setDoc(doc(buyerA, 'soporte_chats', 'sup_buyer_a', 'mensajes', 'sm_1'), {
      remitente_uid: 'buyer_a',
      remitente_rol: 'comprador',
      remitente_nombre: 'Comprador A',
      texto: 'Necesito ayuda con mi pedido.',
      created_at: serverTimestamp(),
    })
  );
  await assertSucceeds(
    setDoc(doc(buyerA, 'tickets_soporte', 'tkt_buyer_a'), {
      owner_uid: 'buyer_a',
      asunto: 'Consulta sobre envío',
      estado: 'abierto',
      created_at: serverTimestamp(),
      updated_at: serverTimestamp(),
    })
  );
});

test('adaptive AI, Help AI review, and cleanup collections are backend-exclusive; support chats allow ultima_interaccion_cliente_at', async (t) => {
  if (skipIfNoEmulator(t)) return;

  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    for (const col of [
      'ia_conocimiento_ejemplos',
      'ia_reglas_aprendidas',
      'ia_evaluaciones_log',
      'ia_conocimiento_versiones',
      'ia_ayuda_revisiones',
      'limpieza_chats_ejecuciones',
      'limpieza_chats_registro',
    ]) {
      await setDoc(doc(db, col, 'doc_1'), { seeded: true });
    }
    await setDoc(doc(db, 'sistema_mantenimiento', 'limpieza_chats_lock'), { run_id: 'srv_1' });
    await setDoc(doc(db, 'soporte_chats', 'sup_ts_a'), {
      user_uid: 'buyer_a',
      estado: 'waiting_admin',
      created_at: Timestamp.now(),
      updated_at: Timestamp.now(),
    });
    await setDoc(doc(db, 'tickets_soporte', 'tkt_ts_a'), {
      owner_uid: 'buyer_a',
      asunto: 'Consulta',
      estado: 'abierto',
      created_at: Timestamp.now(),
      updated_at: Timestamp.now(),
    });
  });

  const unauth = testEnv.unauthenticatedContext().firestore();
  const buyerA = testEnv.authenticatedContext('buyer_a').firestore();
  const merchantA = testEnv.authenticatedContext('merchant_a').firestore();
  const admin = testEnv.authenticatedContext('admin_1', { email: 'admin@test.com' }).firestore();

  // Admin read-only, ZERO client writes (including admin)
  for (const col of [
    'ia_conocimiento_ejemplos',
    'ia_reglas_aprendidas',
    'ia_evaluaciones_log',
    'ia_conocimiento_versiones',
    'ia_ayuda_revisiones',
    'limpieza_chats_ejecuciones',
    'limpieza_chats_registro',
  ]) {
    await assertSucceeds(getDoc(doc(admin, col, 'doc_1')));
    await assertFails(getDoc(doc(buyerA, col, 'doc_1')));
    await assertFails(getDoc(doc(merchantA, col, 'doc_1')));
    await assertFails(getDoc(doc(unauth, col, 'doc_1')));
    await assertFails(setDoc(doc(admin, col, 'forged'), { forged: true }));
    await assertFails(updateDoc(doc(admin, col, 'doc_1'), { forged: true }));
    await assertFails(deleteDoc(doc(admin, col, 'doc_1')));
  }

  // sistema_mantenimiento denies read & write for ALL clients including admin
  for (const ctx of [unauth, buyerA, merchantA, admin]) {
    await assertFails(getDoc(doc(ctx, 'sistema_mantenimiento', 'limpieza_chats_lock')));
    await assertFails(setDoc(doc(ctx, 'sistema_mantenimiento', 'forged'), { locked: false }));
  }

  // Owner updates on soporte_chats & tickets_soporte allow ultima_interaccion_cliente_at ONLY with serverTimestamp() + real message fields
  const futureDate = Timestamp.fromMillis(Date.now() + 30 * 24 * 3600 * 1000);

  // Future timestamp MUST fail on update (both owner AND admin!)
  await assertFails(
    updateDoc(doc(buyerA, 'soporte_chats', 'sup_ts_a'), {
      ultimo_mensaje: 'Intento fecha futura',
      ultimo_remitente_rol: 'comprador',
      ultima_interaccion_cliente_at: futureDate,
      updated_at: serverTimestamp(),
    })
  );
  await assertFails(
    updateDoc(doc(admin, 'soporte_chats', 'sup_ts_a'), {
      ultima_interaccion_cliente_at: futureDate,
      updated_at: serverTimestamp(),
    })
  );
  await assertFails(
    updateDoc(doc(buyerA, 'tickets_soporte', 'tkt_ts_a'), {
      ultimo_mensaje: 'Intento fecha futura ticket',
      ultima_interaccion_cliente_at: futureDate,
      updated_at: serverTimestamp(),
    })
  );

  // Updating ultima_interaccion_cliente_at WITHOUT ultimo_mensaje MUST fail for owner
  await assertFails(
    updateDoc(doc(buyerA, 'soporte_chats', 'sup_ts_a'), {
      ultima_interaccion_cliente_at: serverTimestamp(),
      updated_at: serverTimestamp(),
    })
  );
  await assertFails(
    updateDoc(doc(buyerA, 'tickets_soporte', 'tkt_ts_a'), {
      ultima_interaccion_cliente_at: serverTimestamp(),
      updated_at: serverTimestamp(),
    })
  );

  // Future timestamp on create MUST fail
  await assertFails(
    setDoc(doc(buyerA, 'soporte_chats', 'sup_future_c'), {
      user_uid: 'buyer_a',
      estado: 'waiting_admin',
      ultima_interaccion_cliente_at: futureDate,
      created_at: serverTimestamp(),
      updated_at: serverTimestamp(),
    })
  );
  await assertFails(
    setDoc(doc(buyerA, 'tickets_soporte', 'tkt_future_c'), {
      owner_uid: 'buyer_a',
      asunto: 'Ticket futuro',
      estado: 'abierto',
      ultima_interaccion_cliente_at: futureDate,
      created_at: serverTimestamp(),
      updated_at: serverTimestamp(),
    })
  );

  // Legitimate owner message update with serverTimestamp() MUST succeed
  await assertSucceeds(
    updateDoc(doc(buyerA, 'soporte_chats', 'sup_ts_a'), {
      ultimo_mensaje: 'Hola soporte',
      ultimo_remitente_rol: 'comprador',
      ultima_interaccion_cliente_at: serverTimestamp(),
      updated_at: serverTimestamp(),
    })
  );
  await assertSucceeds(
    updateDoc(doc(buyerA, 'tickets_soporte', 'tkt_ts_a'), {
      ultimo_mensaje: 'Seguimiento real',
      ultima_interaccion_cliente_at: serverTimestamp(),
      updated_at: serverTimestamp(),
    })
  );

  // limpieza_archivos_pendientes is admin read-only, ZERO client writes
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), 'limpieza_archivos_pendientes', 'att_1'), {
      status: 'pending',
    });
  });
  await assertSucceeds(getDoc(doc(admin, 'limpieza_archivos_pendientes', 'att_1')));
  await assertFails(getDoc(doc(buyerA, 'limpieza_archivos_pendientes', 'att_1')));
  await assertFails(setDoc(doc(admin, 'limpieza_archivos_pendientes', 'att_forged'), { status: 'deleted' }));
  await assertFails(deleteDoc(doc(admin, 'limpieza_archivos_pendientes', 'att_1')));
});

test('active cleanup lease blocks concurrent writes on soporte_chats, tickets_soporte, their subcollections, and mensajes_tiendas', async (t) => {
  if (skipIfNoEmulator(t)) return;
  const futureLeaseMs = Date.now() + 120_000;
  const expiredLeaseMs = Date.now() - 60_000;
  const nowTs = Timestamp.now();

  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'soporte_chats', 'sup_leased'), {
      user_uid: 'buyer_a',
      estado: 'waiting_admin',
      limpieza_en_progreso: true,
      limpieza_run_id: 'run_1',
      limpieza_lease_expires_ms: futureLeaseMs,
      created_at: nowTs,
      updated_at: nowTs,
    });
    await setDoc(doc(db, 'soporte_chats', 'sup_expired_lease'), {
      user_uid: 'buyer_a',
      estado: 'waiting_admin',
      limpieza_en_progreso: true,
      limpieza_run_id: 'run_old',
      limpieza_lease_expires_ms: expiredLeaseMs,
      created_at: nowTs,
      updated_at: nowTs,
    });
    await setDoc(doc(db, 'tickets_soporte', 'tkt_leased'), {
      owner_uid: 'buyer_a',
      asunto: 'En limpieza',
      estado: 'resuelto',
      limpieza_en_progreso: true,
      limpieza_run_id: 'run_1',
      limpieza_lease_expires_ms: futureLeaseMs,
      created_at: nowTs,
      updated_at: nowTs,
    });
    await setDoc(doc(db, 'tickets_soporte', 'tkt_expired_lease'), {
      owner_uid: 'buyer_a',
      asunto: 'Lease expirado',
      estado: 'abierto',
      limpieza_en_progreso: true,
      limpieza_run_id: 'run_old',
      limpieza_lease_expires_ms: expiredLeaseMs,
      created_at: nowTs,
      updated_at: nowTs,
    });
    await setDoc(doc(db, 'mensajes_tiendas', 'buyer_a__merchant_a'), {
      chat_id: 'buyer_a__merchant_a',
      comprador_uid: 'buyer_a',
      comprador_nombre: 'Comprador A',
      vendedor_uid: 'merchant_a',
      slug_tienda: 'tienda-a',
      nombre_tienda: 'Tienda A',
      ultimo_mensaje: 'Hola',
      ultimo_remitente_uid: 'buyer_a',
      ultimo_remitente_rol: 'comprador',
      no_leidos_comercio: 1,
      no_leidos_comprador: 1,
      limpieza_en_progreso: true,
      limpieza_run_id: 'run_1',
      limpieza_lease_expires_ms: futureLeaseMs,
      created_at: nowTs,
      updated_at: nowTs,
    });
  });

  const buyerA = testEnv.authenticatedContext('buyer_a').firestore();
  const admin = testEnv.authenticatedContext('admin_1', { email: 'admin@test.com' }).firestore();

  // Active lease MUST reject owner & admin updates and new message/reply creates
  await assertFails(
    updateDoc(doc(buyerA, 'soporte_chats', 'sup_leased'), {
      ultimo_mensaje: 'Hola',
      ultimo_remitente_rol: 'comprador',
      ultima_interaccion_cliente_at: serverTimestamp(),
      updated_at: serverTimestamp(),
    })
  );
  await assertFails(
    updateDoc(doc(admin, 'soporte_chats', 'sup_leased'), {
      estado: 'active',
      updated_at: serverTimestamp(),
    })
  );
  await assertFails(
    setDoc(doc(buyerA, 'soporte_chats', 'sup_leased', 'mensajes', 'm_blocked'), {
      remitente_uid: 'buyer_a',
      remitente_rol: 'comprador',
      remitente_nombre: 'Comprador A',
      texto: 'Mensaje bloqueado por lease',
      created_at: serverTimestamp(),
    })
  );
  await assertFails(
    setDoc(doc(admin, 'soporte_chats', 'sup_leased', 'mensajes', 'm_blocked_admin'), {
      remitente_uid: 'admin_1',
      remitente_rol: 'admin',
      remitente_nombre: 'Soporte',
      texto: 'Admin bloqueado por lease',
      created_at: serverTimestamp(),
    })
  );
  await assertFails(
    updateDoc(doc(buyerA, 'tickets_soporte', 'tkt_leased'), {
      ultimo_mensaje: 'Bloqueado',
      ultima_interaccion_cliente_at: serverTimestamp(),
      updated_at: serverTimestamp(),
    })
  );
  await assertFails(
    setDoc(doc(buyerA, 'tickets_soporte', 'tkt_leased', 'respuestas', 'r_blocked'), {
      remitente_uid: 'buyer_a',
      remitente_rol: 'comprador',
      remitente_nombre: 'Comprador A',
      texto: 'Respuesta bloqueada por lease',
      created_at: serverTimestamp(),
    })
  );
  await assertFails(
    updateDoc(doc(buyerA, 'mensajes_tiendas', 'buyer_a__merchant_a'), {
      no_leidos_comprador: 0,
      updated_at: serverTimestamp(),
    })
  );

  // Expired lease MUST allow normal writes again
  await assertSucceeds(
    updateDoc(doc(buyerA, 'soporte_chats', 'sup_expired_lease'), {
      ultimo_mensaje: 'Permitido tras expirar lease',
      ultimo_remitente_rol: 'comprador',
      ultima_interaccion_cliente_at: serverTimestamp(),
      updated_at: serverTimestamp(),
    })
  );
  await assertSucceeds(
    setDoc(doc(buyerA, 'soporte_chats', 'sup_expired_lease', 'mensajes', 'm_ok'), {
      remitente_uid: 'buyer_a',
      remitente_rol: 'comprador',
      remitente_nombre: 'Comprador A',
      texto: 'Permitido tras expirar lease',
      created_at: serverTimestamp(),
    })
  );
  await assertSucceeds(
    updateDoc(doc(buyerA, 'tickets_soporte', 'tkt_expired_lease'), {
      ultimo_mensaje: 'Permitido',
      ultima_interaccion_cliente_at: serverTimestamp(),
      updated_at: serverTimestamp(),
    })
  );
  await assertSucceeds(
    setDoc(doc(buyerA, 'tickets_soporte', 'tkt_expired_lease', 'respuestas', 'r_ok'), {
      remitente_uid: 'buyer_a',
      remitente_rol: 'comprador',
      remitente_nombre: 'Comprador A',
      texto: 'Permitido tras expirar lease',
      created_at: serverTimestamp(),
    })
  );
});



 
test('official super admin can bind up to seven console devices without email_verified, but not eight', async (t) => {
  if (skipIfNoEmulator(t)) return;
  const adminUid = 'default_admin_device_limit';
  const adminDb = testEnv.authenticatedContext(adminUid, {
    email: 'strangeworldsh@gmail.com',
    email_verified: false,
  }).firestore();
  const ref = doc(adminDb, 'administradores', adminUid);
  const device = (n: number) => ({
    id: `device_${n}`,
    nombre: `Dispositivo ${n}`,
    ua: 'test-agent',
    ip: 'test',
    vinculado_at: '2026-12-27T00:00:00.000Z',
    ultimo_acceso_ip: 'test',
    ultimo_ping_at: '2026-12-27T00:00:00.000Z',
  });
  await assertSucceeds(setDoc(ref, {
    admin_uid: adminUid,
    admin_email: 'strangeworldsh@gmail.com',
    admin_nombre: 'Administrador',
    max_dispositivos: 7,
    dispositivos_autorizados: [device(1)],
    ultimo_acceso_ip: 'test',
    ultimo_ping_at: '2026-12-27T00:00:00.000Z',
    created_at: serverTimestamp(),
    updated_at: serverTimestamp(),
  }));
  await assertSucceeds(updateDoc(ref, {
    dispositivos_autorizados: Array.from({ length: 7 }, (_, i) => device(i + 1)),
    updated_at: serverTimestamp(),
  }));
  await assertFails(updateDoc(ref, {
    dispositivos_autorizados: Array.from({ length: 8 }, (_, i) => device(i + 1)),
    updated_at: serverTimestamp(),
  }));
  // Client cannot clear or modify server-managed dispositivos_revocados
  await assertFails(updateDoc(ref, {
    dispositivos_revocados: [],
    updated_at: serverTimestamp(),
  }));
});

test('soporte_chats/mensajes strictly enforces sender roles and forbids system from every client (buyer, merchant, admin)', async (t) => {
  if (skipIfNoEmulator(t)) return;

  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    const nowTs = Timestamp.now();
    await setDoc(doc(db, 'comercios_alexpress', 'merchant_role_test'), {
      vendedor_uid: 'merchant_role_test',
      nombre_tienda: 'Tienda Test',
      created_at: nowTs,
      updated_at: nowTs,
    });
    await setDoc(doc(db, 'soporte_chats', 'sup_buyer_chat'), {
      user_uid: 'buyer_role_test',
      vendedor_uid: '',
      user_rol: 'comprador',
      estado: 'waiting_admin',
      created_at: nowTs,
      updated_at: nowTs,
    });
    await setDoc(doc(db, 'soporte_chats', 'sup_merchant_chat'), {
      user_uid: 'merchant_role_test',
      vendedor_uid: 'merchant_role_test',
      user_rol: 'vendedor',
      estado: 'waiting_admin',
      created_at: nowTs,
      updated_at: nowTs,
    });
  });

  const buyer = testEnv.authenticatedContext('buyer_role_test').firestore();
  const merchant = testEnv.authenticatedContext('merchant_role_test').firestore();
  const admin = testEnv.authenticatedContext('admin_role_test', { email: 'admin@test.com' }).firestore();

  // 1. Comprador -> mensaje soporte como system: DENEGADO
  await assertFails(
    setDoc(doc(buyer, 'soporte_chats', 'sup_buyer_chat', 'mensajes', 'm_b_sys'), {
      remitente_uid: 'buyer_role_test',
      remitente_rol: 'system',
      remitente_nombre: 'Sistema AlExpressVE',
      texto: 'Falso mensaje de sistema',
      created_at: serverTimestamp(),
    })
  );
  // Extra: Comprador -> spoof merchant role: DENEGADO
  await assertFails(
    setDoc(doc(buyer, 'soporte_chats', 'sup_buyer_chat', 'mensajes', 'm_b_merch'), {
      remitente_uid: 'buyer_role_test',
      remitente_rol: 'merchant',
      remitente_nombre: 'Tienda Falsa',
      texto: 'Me hago pasar por vendedor',
      created_at: serverTimestamp(),
    })
  );
  // Extra: Comprador -> forge vendedor_uid al crear soporte_chats: DENEGADO
  await assertFails(
    setDoc(doc(buyer, 'soporte_chats', 'sup_buyer_spoof_vendor'), {
      user_uid: 'buyer_role_test',
      vendedor_uid: 'buyer_role_test',
      user_rol: 'vendedor',
      estado: 'waiting_admin',
      created_at: serverTimestamp(),
      updated_at: serverTimestamp(),
    })
  );
  // Extra: Comprador -> update ultimo_remitente_rol a system sin tocar timestamp de cliente: DENEGADO
  await assertFails(
    updateDoc(doc(buyer, 'soporte_chats', 'sup_buyer_chat'), {
      ultimo_mensaje: 'Falso sistema',
      ultimo_remitente_rol: 'system',
      updated_at: serverTimestamp(),
    })
  );

  // 2. Vendedor -> mensaje soporte como system: DENEGADO
  await assertFails(
    setDoc(doc(merchant, 'soporte_chats', 'sup_merchant_chat', 'mensajes', 'm_m_sys'), {
      remitente_uid: 'merchant_role_test',
      remitente_rol: 'system',
      remitente_nombre: 'Sistema AlExpressVE',
      texto: 'Falso sistema vendedor',
      created_at: serverTimestamp(),
    })
  );
  // Extra: Vendedor -> spoof comprador role: DENEGADO
  await assertFails(
    setDoc(doc(merchant, 'soporte_chats', 'sup_merchant_chat', 'mensajes', 'm_m_buyer'), {
      remitente_uid: 'merchant_role_test',
      remitente_rol: 'comprador',
      remitente_nombre: 'Comprador Falso',
      texto: 'Me hago pasar por comprador',
      created_at: serverTimestamp(),
    })
  );

  // 3. Administrador -> mensaje soporte como system: DENEGADO
  await assertFails(
    setDoc(doc(admin, 'soporte_chats', 'sup_buyer_chat', 'mensajes', 'm_a_sys'), {
      remitente_uid: 'admin_role_test',
      remitente_rol: 'system',
      remitente_nombre: 'Sistema AlExpressVE',
      texto: 'Falso sistema desde cliente admin',
      created_at: serverTimestamp(),
    })
  );

  // 4. Comprador -> mensaje soporte legítimo (comprador): PERMITIDO
  await assertSucceeds(
    setDoc(doc(buyer, 'soporte_chats', 'sup_buyer_chat', 'mensajes', 'm_b_ok'), {
      chat_id: 'sup_buyer_chat',
      owner_uid: 'buyer_role_test',
      vendedor_uid: '',
      remitente_uid: 'buyer_role_test',
      remitente_rol: 'comprador',
      remitente_nombre: 'Comprador Legit',
      texto: 'Consulta legítima de comprador',
      created_at: serverTimestamp(),
    })
  );

  // 5. Vendedor -> mensaje soporte legítimo (merchant): PERMITIDO
  await assertSucceeds(
    setDoc(doc(merchant, 'soporte_chats', 'sup_merchant_chat', 'mensajes', 'm_m_ok'), {
      chat_id: 'sup_merchant_chat',
      owner_uid: 'merchant_role_test',
      vendedor_uid: 'merchant_role_test',
      remitente_uid: 'merchant_role_test',
      remitente_rol: 'merchant',
      remitente_nombre: 'Tienda Legit',
      texto: 'Consulta legítima de vendedor',
      created_at: serverTimestamp(),
    })
  );

  // 6. Administrador -> mensaje soporte legítimo (admin): PERMITIDO
  await assertSucceeds(
    setDoc(doc(admin, 'soporte_chats', 'sup_buyer_chat', 'mensajes', 'm_a_ok'), {
      chat_id: 'sup_buyer_chat',
      owner_uid: 'buyer_role_test',
      vendedor_uid: '',
      remitente_uid: 'admin_role_test',
      remitente_rol: 'admin',
      remitente_nombre: 'Soporte Admin',
      texto: 'Respuesta legítima de administración',
      created_at: serverTimestamp(),
    })
  );
});

test('notificaciones_alexpress blocks ADMIN_BROADCAST, spoofed admin notifications, injected fields, and unverified cross-user targets', async (t) => {
  if (skipIfNoEmulator(t)) return;

  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'subpedidos_alexpress', 'sub_notif_1'), {
      comprador_uid: 'buyer_notif',
      vendedor_uid: 'merchant_notif',
      estado: 'En camino',
    });
  });

  const user = testEnv.authenticatedContext('buyer_notif').firestore();
  const admin = testEnv.authenticatedContext('admin_notif', { email: 'admin@test.com' }).firestore();

  // 7. Usuario -> crear ADMIN_BROADCAST: DENEGADO
  await assertFails(
    setDoc(doc(user, 'notificaciones_alexpress', 'n_broadcast_spoof'), {
      target_uid: 'ADMIN_BROADCAST',
      target_rol: 'admin',
      evento: 'soporte_tickets',
      titulo: 'Alerta falsa',
      mensaje: 'Intento de broadcast desde cliente',
      modulo: 'admin',
      referencia_id: 'ref_1',
      remitente_uid: 'buyer_notif',
      leida: false,
      created_at: serverTimestamp(),
    })
  );

  // 8. Usuario -> fabricar notificaciones administrativas o eventos sensibles: DENEGADO
  await assertFails(
    setDoc(doc(user, 'notificaciones_alexpress', 'n_admin_spoof'), {
      target_uid: 'buyer_notif',
      target_rol: 'comprador',
      evento: 'pago_verificado_rechazado',
      titulo: 'Pago aprobado falsamente',
      mensaje: 'Tu pago fue aprobado',
      modulo: 'compradores',
      remitente_uid: 'buyer_notif',
      leida: false,
      created_at: serverTimestamp(),
    })
  );
  await assertFails(
    setDoc(doc(user, 'notificaciones_alexpress', 'n_phish_other'), {
      target_uid: 'victim_uid',
      target_rol: 'comprador',
      evento: 'pedido_confirmado',
      titulo: 'Phishing sin pedido',
      mensaje: 'Haz clic en este enlace',
      modulo: 'compradores',
      referencia_id: 'fake_sub',
      remitente_uid: 'buyer_notif',
      leida: false,
      created_at: serverTimestamp(),
    })
  );
  await assertFails(
    setDoc(doc(user, 'notificaciones_alexpress', 'n_extra_field'), {
      target_uid: 'buyer_notif',
      target_rol: 'comprador',
      evento: 'pago_recibido',
      titulo: 'Con campo extra',
      mensaje: 'Inyección de campo',
      es_oficial: true,
      leida: false,
      created_at: serverTimestamp(),
    })
  );

  // Legítimo: contraparte real de subpedido y notificación propia
  await assertSucceeds(
    setDoc(doc(user, 'notificaciones_alexpress', 'n_order_ok'), {
      target_uid: 'merchant_notif',
      target_rol: 'vendedor',
      evento: 'pedido_cancelado',
      titulo: 'Pedido cancelado',
      mensaje: 'El comprador canceló su pedido.',
      modulo: 'comercios',
      referencia_id: 'sub_notif_1',
      remitente_uid: 'buyer_notif',
      leida: false,
      created_at: serverTimestamp(),
    })
  );
  await assertSucceeds(
    setDoc(doc(admin, 'notificaciones_alexpress', 'n_admin_ok'), {
      target_uid: 'buyer_notif',
      target_rol: 'comprador',
      evento: 'pago_verificado_rechazado',
      titulo: 'Pago verificado',
      mensaje: 'Administración verificó tu pago.',
      modulo: 'compradores',
      referencia_id: 'sub_notif_1',
      remitente_uid: 'admin_notif',
      leida: false,
      created_at: serverTimestamp(),
    })
  );
});

test('seguridad_pin_recuperacion/mensajes forbids system from owner and admin clients, while allowing legitimate usuario/admin messages', async (t) => {
  if (skipIfNoEmulator(t)) return;

  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    const nowTs = Timestamp.now();
    await setDoc(doc(db, 'seguridad_pin_recuperacion', 'pin_req_1'), {
      owner_uid: 'pin_owner',
      owner_nombre: 'Usuario PIN',
      owner_email: 'pin@example.com',
      owner_telefono: '04121234567',
      owner_rol: 'comprador',
      estado: 'en_chat',
      codigos_configurados: false,
      created_at: nowTs,
      updated_at: nowTs,
    });
  });

  const owner = testEnv.authenticatedContext('pin_owner').firestore();
  const admin = testEnv.authenticatedContext('pin_admin', { email: 'admin@test.com' }).firestore();

  // 9. Usuario -> mensaje recuperación PIN como system: DENEGADO
  await assertFails(
    setDoc(doc(owner, 'seguridad_pin_recuperacion', 'pin_req_1', 'mensajes', 'pm_u_sys'), {
      request_id: 'pin_req_1',
      owner_uid: 'pin_owner',
      remitente_uid: 'pin_owner',
      remitente_rol: 'system',
      remitente_nombre: 'Sistema AlExpressVE',
      texto: 'Falso mensaje de sistema PIN',
      created_at: serverTimestamp(),
    })
  );

  // 10. Administrador -> mensaje recuperación PIN como system: DENEGADO
  await assertFails(
    setDoc(doc(admin, 'seguridad_pin_recuperacion', 'pin_req_1', 'mensajes', 'pm_a_sys'), {
      request_id: 'pin_req_1',
      owner_uid: 'pin_owner',
      remitente_uid: 'pin_admin',
      remitente_rol: 'system',
      remitente_nombre: 'Sistema AlExpressVE',
      texto: 'Falso sistema desde cliente admin',
      created_at: serverTimestamp(),
    })
  );

  // 11. Propietario -> mensaje recuperación PIN legítimo (usuario): PERMITIDO
  await assertSucceeds(
    setDoc(doc(owner, 'seguridad_pin_recuperacion', 'pin_req_1', 'mensajes', 'pm_u_ok'), {
      request_id: 'pin_req_1',
      owner_uid: 'pin_owner',
      remitente_uid: 'pin_owner',
      remitente_rol: 'usuario',
      remitente_nombre: 'Usuario PIN',
      texto: 'Ya envié mis datos por correo.',
      created_at: serverTimestamp(),
    })
  );

  // 12. Administrador -> mensaje recuperación PIN legítimo (admin): PERMITIDO
  await assertSucceeds(
    setDoc(doc(admin, 'seguridad_pin_recuperacion', 'pin_req_1', 'mensajes', 'pm_a_ok'), {
      request_id: 'pin_req_1',
      owner_uid: 'pin_owner',
      remitente_uid: 'pin_admin',
      remitente_rol: 'admin',
      remitente_nombre: 'Admin Soporte',
      texto: 'Verificaremos tus códigos ahora.',
      created_at: serverTimestamp(),
    })
  );
});

test('Red-Team isolation: private user data, roles/privileges, payments/payouts/refunds, and audit logs are strictly protected', async (t) => {
  if (skipIfNoEmulator(t)) return;

  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    const nowTs = Timestamp.now();
    await setDoc(doc(db, 'compradores_alexpress', 'victim_buyer'), {
      uid: 'victim_buyer',
      nombre: 'Victima',
      email: 'victima@example.com',
      telefono: '04120000000',
      suspendido: false,
      kyc_verificado: false,
      created_at: nowTs,
      updated_at: nowTs,
    });
    await setDoc(doc(db, 'seguridad_pin_usuarios', 'victim_buyer'), {
      owner_uid: 'victim_buyer',
      pin_hash: 'a'.repeat(64),
      pin_salt: 'b'.repeat(32),
      created_at: nowTs,
      updated_at: nowTs,
    });
    await setDoc(doc(db, 'liquidaciones_tiendas', 'liq_1'), {
      vendedor_uid: 'merchant_1',
      nombre_tienda: 'Tienda 1',
      subpedidos_ids: ['s1'],
      neto_tienda_usd: 100,
      estado: 'pendiente',
      created_at: nowTs,
      updated_at: nowTs,
    });
    await setDoc(doc(db, 'audit_logs', 'log_1'), {
      accion: 'ADMIN_LOGIN',
      actor_uid: 'admin_1',
      created_at: nowTs,
    });
  });

  const attacker = testEnv.authenticatedContext('attacker_uid').firestore();

  // 13. Usuario -> acceder a info privada de otro usuario: DENEGADO
  await assertFails(getDoc(doc(attacker, 'compradores_alexpress', 'victim_buyer')));
  await assertFails(getDoc(doc(attacker, 'seguridad_pin_usuarios', 'victim_buyer')));

  // 14. Usuario -> modificar roles/privilegios: DENEGADO
  await assertFails(
    setDoc(doc(attacker, 'admins_alexpress', 'attacker_uid'), {
      uid: 'attacker_uid',
      email: 'attacker@example.com',
      role: 'super_admin',
      activo: true,
    })
  );
  await assertFails(
    setDoc(doc(attacker, 'administradores', 'attacker_uid'), {
      admin_uid: 'attacker_uid',
      admin_email: 'attacker@example.com',
      max_dispositivos: 7,
      dispositivos_autorizados: [],
      created_at: serverTimestamp(),
      updated_at: serverTimestamp(),
    })
  );

  // 15. Usuario -> alterar pagos, comisiones, transferencias o reservas de comprobante: DENEGADO
  await assertFails(
    updateDoc(doc(attacker, 'liquidaciones_tiendas', 'liq_1'), {
      neto_tienda_usd: 999999,
      estado: 'pagado',
    })
  );
  await assertFails(
    setDoc(doc(attacker, 'referencias_pago_usadas', 'ref_hash_1'), {
      reference: '123456',
    })
  );
  await assertFails(
    setDoc(doc(attacker, 'comprobantes_pago_usados', 'proof_hash_1'), {
      url: 'https://example.com/fake.png',
    })
  );

  // 16. Usuario -> modificar o crear auditorías: DENEGADO
  await assertFails(
    setDoc(doc(attacker, 'audit_logs', 'fake_log'), {
      accion: 'FAKE',
      actor_uid: 'attacker_uid',
      created_at: serverTimestamp(),
    })
  );
  await assertFails(
    updateDoc(doc(attacker, 'audit_logs', 'log_1'), {
      accion: 'TAMPERED',
    })
  );
  await assertFails(deleteDoc(doc(attacker, 'audit_logs', 'log_1')));
});

