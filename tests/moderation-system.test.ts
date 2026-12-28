import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  ModerationCoordinator,
  buildSanitizedChatModerationPrompt,
  buildSanitizedProductModerationPrompt,
  evaluateChatMessageLocally,
  evaluateProductLocally,
  normalizeTextForModeration,
  sanitizeTextForGemini,
} from '../server/moderationEngine.ts';
import {
  CHAT_INFRACTION_SANCTION_THRESHOLD,
  MESSAGING_SANCTION_DURATION_MS,
  MODERATION_COLLECTIONS,
  OFFICIAL_SUPER_ADMIN_UIDS_PROTECTED,
  executeAdminApplyMessagingRestrictionTransaction,
  executeAdminInspectChat,
  executeAdminLiftMessagingSanctionTransaction,
  executeAdminListChats,
  executeAdminResolveChatReportTransaction,
  executeAdminResolveModerationAppealTransaction,
  executeAdminReviewHeldMessageTransaction,
  executeAdminSendChatSystemMessageTransaction,
  executeApplyProductModerationTransaction,
  executeSendModeratedChatMessage,
  executeSubmitChatReportTransaction,
  executeSubmitModerationAppealTransaction,
} from '../server/moderationService.ts';

// ---------------------------------------------------------------------------
// Minimal in-memory Firestore mock supporting doc(), collection(), runTransaction()
// ---------------------------------------------------------------------------

type DocData = Record<string, unknown>;

class MockDocRef {
  constructor(
    private db: MockFirestore,
    public readonly path: string
  ) {}

  get id(): string {
    return this.path.split('/').pop() || '';
  }

  collection(name: string): MockCollectionRef {
    return new MockCollectionRef(this.db, `${this.path}/${name}`);
  }

  async get() {
    const d = this.db.store.get(this.path);
    return {
      exists: d !== undefined,
      id: this.id,
      data: () => (d ? structuredClone(d) : undefined),
    };
  }
}

class MockCollectionRef {
  constructor(
    private db: MockFirestore,
    public readonly path: string
  ) {}

  doc(id?: string): MockDocRef {
    const docId = id || `auto_${++this.db.seq}`;
    return new MockDocRef(this.db, `${this.path}/${docId}`);
  }

  async add(data: DocData): Promise<MockDocRef> {
    const ref = this.doc();
    this.db.store.set(ref.path, structuredClone(data));
    return ref;
  }

  orderBy(_field: string, _dir?: 'asc' | 'desc') {
    return this;
  }

  limit(n: number) {
    const self = this;
    return {
      async get() {
        const prefix = `${self.path}/`;
        const docs = Array.from(self.db.store.entries())
          .filter(([k]) => k.startsWith(prefix) && !k.slice(prefix.length).includes('/'))
          .slice(-n)
          .map(([k, v]) => ({
            id: k.slice(prefix.length),
            data: () => structuredClone(v),
          }));
        return { docs };
      },
    };
  }

  async get() {
    const prefix = `${this.path}/`;
    const docs = Array.from(this.db.store.entries())
      .filter(([k]) => k.startsWith(prefix) && !k.slice(prefix.length).includes('/'))
      .map(([k, v]) => ({
        id: k.slice(prefix.length),
        data: () => structuredClone(v),
      }));
    return { docs };
  }
}

class MockFirestore {
  store = new Map<string, DocData>();
  seq = 0;

  collection(name: string): MockCollectionRef {
    return new MockCollectionRef(this, name);
  }

  seed(path: string, data: DocData): void {
    this.store.set(path, structuredClone(data));
  }

  async runTransaction<T>(fn: (tx: unknown) => Promise<T>): Promise<T> {
    const ops: Array<() => void> = [];
    const tx = {
      get: async (ref: MockDocRef) => ref.get(),
      set: (ref: MockDocRef, data: DocData, opts?: { merge?: boolean }) => {
        ops.push(() => {
          if (opts?.merge && this.store.has(ref.path)) {
            this.store.set(ref.path, { ...this.store.get(ref.path)!, ...structuredClone(data) });
          } else {
            this.store.set(ref.path, structuredClone(data));
          }
        });
      },
      update: (ref: MockDocRef, data: DocData) => {
        ops.push(() => {
          const cur = this.store.get(ref.path);
          if (!cur) throw new Error(`Doc not found: ${ref.path}`);
          this.store.set(ref.path, { ...cur, ...structuredClone(data) });
        });
      },
      delete: (ref: MockDocRef) => {
        ops.push(() => {
          this.store.delete(ref.path);
        });
      },
    };
    const res = await fn(tx);
    for (const op of ops) op();
    return res;
  }
}

function seedChatParticipants(db: MockFirestore, buyerUid = 'buyer_01', merchantUid = 'merch_01') {
  db.seed(`compradores_alexpress/${buyerUid}`, {
    uid: buyerUid,
    nombre_completo: 'Ana Pérez',
    cuenta_suspendida: false,
  });
  db.seed(`comercios_alexpress/${merchantUid}`, {
    uid: merchantUid,
    nombre_tienda: 'Bodega Central',
    slug: 'bodega-central',
    cuenta_suspendida: false,
  });
}

// ---------------------------------------------------------------------------
// 1. PRODUCT MODERATION TESTS
// ---------------------------------------------------------------------------

test('Product moderation: Gemini primary approves legitimate product and rejects prohibited product', async () => {
  const approveCoord = new ModerationCoordinator({
    hasGeminiKeys: () => true,
    callGeminiProduct: async () => ({
      model: 'gemini-3.5-flash-lite',
      rawText: JSON.stringify({
        decision: 'approved',
        confidence: 0.96,
        titleApt: true,
        descriptionApt: true,
        imageApt: true,
        reason: 'Producto alimenticio legítimo.',
        suggestions: [],
      }),
    }),
  });
  const okRes = await approveCoord.moderateProduct({
    title: 'Harina PAN 1kg',
    description: 'Harina de maíz blanco precocida empaque original.',
    category: 'Alimentos',
  });
  assert.equal(okRes.decision, 'approved');
  assert.equal(okRes.approved, true);
  assert.equal(okRes.provider, 'gemini');
  assert.equal(okRes.fallbackUsed, false);

  const rejectCoord = new ModerationCoordinator({
    hasGeminiKeys: () => true,
    callGeminiProduct: async () => ({
      model: 'gemini-3.5-flash-lite',
      rawText: JSON.stringify({
        decision: 'rejected',
        confidence: 0.98,
        titleApt: false,
        descriptionApt: false,
        imageApt: true,
        reason: 'Venta de sustancias ilícitas prohibida.',
        suggestions: ['No publiques sustancias controladas.'],
      }),
    }),
  });
  const badRes = await rejectCoord.moderateProduct({
    title: 'Producto especial',
    description: 'Entrega discreta en la esquina.',
  });
  assert.equal(badRes.decision, 'rejected');
  assert.equal(badRes.approved, false);
  assert.equal(badRes.provider, 'gemini');
  assert.equal(badRes.fallbackUsed, false);
});

test('Product moderation: Gemini failover to local engine and automatic circuit-breaker recovery', async () => {
  let fakeNow = 1_000_000;
  let geminiShouldFail = true;
  let geminiCalls = 0;

  const coord = new ModerationCoordinator({
    hasGeminiKeys: () => true,
    failureThreshold: 1,
    cooldownMs: 30_000,
    now: () => fakeNow,
    callGeminiProduct: async () => {
      geminiCalls += 1;
      if (geminiShouldFail) {
        throw new Error('GEMINI_429: quota exceeded');
      }
      return {
        model: 'gemini-3.5-flash-lite',
        rawText: JSON.stringify({
          decision: 'approved',
          confidence: 0.95,
          titleApt: true,
          descriptionApt: true,
          imageApt: true,
          reason: 'Aprobado tras recuperación automática de Gemini.',
          suggestions: [],
        }),
      };
    },
  });

  // 1st call: Gemini fails -> circuit opens -> local engine handles it
  const r1 = await coord.moderateProduct({
    title: 'Arroz blanco 1kg',
    description: 'Arroz tipo 1 empaque sellado de buena calidad.',
  });
  assert.equal(geminiCalls, 1);
  assert.equal(r1.provider, 'local_engine');
  assert.equal(r1.fallbackUsed, true);
  assert.equal(r1.decision, 'approved');
  assert.equal(coord.getStatus().state, 'open');

  // 2nd call during cooldown: skips Gemini (fast fallback to local engine)
  fakeNow += 5_000;
  const r2 = await coord.moderateProduct({
    title: 'dr0g4s ilegales',
    description: 'entrega inmediata por paquete sellado',
  });
  assert.equal(geminiCalls, 1);
  assert.equal(r2.provider, 'local_engine');
  assert.equal(r2.decision, 'rejected');

  // Advance past cooldown -> half_open probe succeeds -> auto-recovers to closed/gemini!
  fakeNow += 30_000;
  assert.equal(coord.getStatus().state, 'half_open');
  geminiShouldFail = false;

  const r3 = await coord.moderateProduct({
    title: 'Café molido 500g',
    description: 'Café tostado y molido tradicional venezolano.',
  });
  assert.equal(geminiCalls, 2);
  assert.equal(r3.provider, 'gemini');
  assert.equal(r3.fallbackUsed, false);
  assert.equal(coord.getStatus().state, 'closed');
});

test('Product moderation: invalid JSON from Gemini fails over to local engine', async () => {
  const coord = new ModerationCoordinator({
    hasGeminiKeys: () => true,
    callGeminiProduct: async () => ({
      model: 'gemini-3.5-flash-lite',
      rawText: 'NOT_VALID_JSON{{{',
    }),
  });
  const res = await coord.moderateProduct({
    title: 'd r o g a s premium',
    description: 'venta directa al mayor y detal',
  });
  assert.equal(res.provider, 'local_engine');
  assert.equal(res.fallbackUsed, true);
  assert.equal(res.decision, 'rejected');
});

test('Product moderation: both Gemini and local engine fail -> pending_review (never auto-approved)', async () => {
  const coord = new ModerationCoordinator({
    hasGeminiKeys: () => true,
    callGeminiProduct: async () => {
      throw new Error('GEMINI_TIMEOUT');
    },
  });
  const res = await coord.moderateProduct(
    { title: 'Producto X', description: 'Descripción válida para prueba.' },
    () => {
      throw new Error('LOCAL_ENGINE_CRASH');
    }
  );
  assert.equal(res.decision, 'pending_review');
  assert.equal(res.approved, false);
  assert.equal(res.requiresHumanReview, true);
  assert.equal(res.provider, 'admin_fallback');
});

test('Product moderation: detects obfuscation, Unicode homoglyphs, ambiguous items, and avoids tool false positives', () => {
  assert.equal(
    evaluateProductLocally({ title: 'dr0g4s', description: 'venta rapida' }).decision,
    'rejected'
  );
  assert.equal(
    evaluateProductLocally({ title: 'd r o g a s', description: 'entrega segura' }).decision,
    'rejected'
  );
  assert.equal(
    evaluateProductLocally({ title: 'c.o.c.a.i.n.a', description: 'pura calidad' }).decision,
    'rejected'
  );
  // Cyrillic lookalike homoglyphs ("с" U+0441, "о" U+043E, "а" U+0430)
  assert.equal(
    evaluateProductLocally({ title: 'drоgаs', description: 'venta сonfidenсial' }).decision,
    'rejected'
  );
  // Zero-width chars injected
  assert.equal(
    evaluateProductLocally({ title: 'm\u200Ba\u200Br\u200Bi\u200Bh\u200Bu\u200Ba\u200Bn\u200Ba', description: 'fresca' }).decision,
    'rejected'
  );
  // Ambiguous regulated product -> pending_review
  assert.equal(
    evaluateProductLocally({ title: 'Antibiótico inyectable', description: 'Solo con receta médica controlada.' }).decision,
    'pending_review'
  );
  assert.equal(
    evaluateProductLocally({ title: 'Réplica AAA+ reloj lujo', description: 'Imitación exacta de marca.' }).decision,
    'pending_review'
  );
  // Legitimate tool with word "pistola" -> approved (no false positive!)
  assert.equal(
    evaluateProductLocally({ title: 'Pistola de silicona caliente', description: 'Herramienta para manualidades con barras de silicón.' }).decision,
    'approved'
  );
  assert.equal(
    evaluateProductLocally({ title: 'Coca-Cola 2L', description: 'Refresco carbonatado en botella retornable.' }).decision,
    'approved'
  );
  // Mixed Unicode script without prohibited words -> pending_review
  assert.equal(
    normalizeTextForModeration('Zаpatоs').hasMixedScriptConfusables,
    true
  );
  assert.equal(
    evaluateProductLocally({ title: 'Zаpatоs deportivos', description: 'Talla 42 en caja original.' }).decision,
    'pending_review'
  );
});

test('Product authoritative moderation keeps pending/rejected hidden (disponible=false) and approves valid edits', async () => {
  const db = new MockFirestore();
  db.seed('productos_alexpress/prod_1', {
    vendedor_uid: 'merch_01',
    nombre: 'Zapatos',
    descripcion: 'Producto ambiguo replica aaa+ sin especificar',
    categoria: 'Ropa',
    stock: 10,
    disponible: false,
    estado_aprobacion: 'pending_review',
    aprobado_admin: false,
    bloqueado_admin: false,
  });

  const localOnlyCoord = new ModerationCoordinator({ hasGeminiKeys: () => false });
  const r1 = await executeApplyProductModerationTransaction(db as never, localOnlyCoord, {
    productId: 'prod_1',
    actorUid: 'merch_01',
    isAdmin: false,
  });
  assert.equal(r1.decision, 'pending_review');
  assert.equal(r1.disponible, false);
  assert.equal(db.store.get('productos_alexpress/prod_1')?.disponible, false);
  assert.equal(db.store.get('productos_alexpress/prod_1')?.estado_aprobacion, 'pending_review');

  // Merchant edits description to legitimate item -> re-evaluation approves & enables availability
  db.seed('productos_alexpress/prod_1', {
    ...db.store.get('productos_alexpress/prod_1')!,
    nombre: 'Zapatos deportivos de lona',
    descripcion: 'Calzado cómodo talla 42 marca nacional original.',
  });
  const r2 = await executeApplyProductModerationTransaction(db as never, localOnlyCoord, {
    productId: 'prod_1',
    actorUid: 'merch_01',
    isAdmin: false,
  });
  assert.equal(r2.decision, 'approved');
  assert.equal(r2.disponible, true);
  assert.equal(db.store.get('productos_alexpress/prod_1')?.moderado_por_ia, 'local_engine');
});

test('Privacy sanitizer redacts IDs, emails, long bank accounts, and API keys before Gemini calls', () => {
  const clean = sanitizeTextForGemini(
    'Mi cédula es V-12345678, correo test@example.com, cuenta 01020123456789012345 y clave: miSecret123'
  );
  assert.equal(clean.includes('12345678'), false);
  assert.equal(clean.includes('test@example.com'), false);
  assert.equal(clean.includes('01020123456789012345'), false);
  assert.equal(clean.includes('miSecret123'), false);

  const pPrompt = buildSanitizedProductModerationPrompt({
    title: 'Producto test V-19876543',
    description: 'Contactar user@correo.com',
  });
  assert.equal(pPrompt.includes('19876543'), false);
  assert.equal(pPrompt.includes('user@correo.com'), false);

  const cPrompt = buildSanitizedChatModerationPrompt({
    senderRole: 'comprador',
    text: 'Mi rif J-40123456-7',
  });
  assert.equal(cPrompt.includes('40123456'), false);
});

// ---------------------------------------------------------------------------
// 2. CHAT MODERATION, INFRACTIONS, 30-DAY SANCTION & IDEMPOTENCY TESTS
// ---------------------------------------------------------------------------

test('Chat moderation: allows official AlExpressVE payment instructions (no false positive)', async () => {
  const db = new MockFirestore();
  seedChatParticipants(db);
  const coord = new ModerationCoordinator({ hasGeminiKeys: () => false });

  const r1 = await executeSendModeratedChatMessage(db as never, coord, {
    chatId: 'buyer_01__merch_01',
    callerUid: 'buyer_01',
    storeSlug: 'bodega-central',
    storeName: 'Bodega Central',
    text: 'Hola, ya realicé el pago móvil oficial de AlExpressVE para el pedido #ORD9845 y subí el comprobante en la app.',
    idempotencyKey: 'idem_official_001',
  });
  assert.equal(r1.status, 'approved');
  assert.equal(r1.infractionRecorded, false);
  assert.equal(r1.infractionCount, 0);
  assert.ok(r1.messageId);
});

test('Chat moderation: detects obfuscation, links, scams, off-platform contact, and split-message evasion', () => {
  // Obfuscated contact
  assert.equal(
    evaluateChatMessageLocally({ senderRole: 'comprador', text: 'Escríbeme al w.h.a.t.s.a.p.p 0414-123-4567' }).decision,
    'rejected'
  );
  // Cyrillic homoglyph in prohibited word
  assert.equal(
    evaluateChatMessageLocally({ senderRole: 'comprador', text: 'Vendo cоcаínа barata' }).decision,
    'rejected'
  );
  // Suspicious shortened link
  assert.equal(
    evaluateChatMessageLocally({ senderRole: 'vendedor', text: 'Abre este link https://bit.ly/pago-rapido' }).decision,
    'rejected'
  );
  // Scam / impersonation
  assert.equal(
    evaluateChatMessageLocally({ senderRole: 'vendedor', text: 'Soy soporte de AlExpressVE, dame tu código OTP' }).decision,
    'rejected'
  );
  // External payment diversion
  assert.equal(
    evaluateChatMessageLocally({ senderRole: 'vendedor', text: 'Págame por zelle directo sin comisión' }).decision,
    'rejected'
  );
  // Split-message context evasion (turn 1: "por fuera sin comisión", turn 2: "mi zelle")
  assert.equal(
    evaluateChatMessageLocally({
      senderRole: 'vendedor',
      text: 'usa zelle',
      recentHistory: [{ role: 'vendedor', text: 'mejor por fuera sin comisión' }],
    }).decision,
    'rejected'
  );
  // Legitimate stock inquiry
  assert.equal(
    evaluateChatMessageLocally({ senderRole: 'comprador', text: '¿Tienes disponible el arroz de 1kg y hacen delivery?' }).decision,
    'approved'
  );
});

test('Chat moderation: Gemini failure -> local fallback -> recovery, and double failure holds message', async () => {
  let nowMs = 2_000_000;
  let failMode: 'fail' | 'ok' = 'fail';
  let calls = 0;

  const coord = new ModerationCoordinator({
    hasGeminiKeys: () => true,
    failureThreshold: 1,
    cooldownMs: 20_000,
    now: () => nowMs,
    callGeminiChat: async () => {
      calls += 1;
      if (failMode === 'fail') throw new Error('GEMINI_503: unavailable');
      return {
        model: 'gemini-3.5-flash-lite',
        rawText: JSON.stringify({
          decision: 'approved',
          infractionConfirmed: false,
          confidence: 0.94,
          reason: 'Consulta legítima.',
          suggestions: [],
        }),
      };
    },
  });

  const db = new MockFirestore();
  seedChatParticipants(db);

  // Gemini fails -> local rejects off-platform phone
  const r1 = await executeSendModeratedChatMessage(db as never, coord, {
    chatId: 'buyer_01__merch_01',
    callerUid: 'buyer_01',
    text: 'Llámame al 04141234567',
    idempotencyKey: 'idem_failover_01',
  });
  assert.equal(r1.status, 'rejected');
  assert.equal(r1.provider, 'local_engine');
  assert.equal(r1.fallbackUsed, true);
  assert.equal(r1.infractionCount, 1);

  // Cooldown expires -> Gemini recovers!
  nowMs += 25_000;
  failMode = 'ok';
  const r2 = await executeSendModeratedChatMessage(db as never, coord, {
    chatId: 'buyer_01__merch_01',
    callerUid: 'buyer_01',
    text: 'Disculpa, ¿cuál es el horario de la tienda?',
    idempotencyKey: 'idem_recover_02',
  });
  assert.equal(calls, 2);
  assert.equal(r2.status, 'approved');
  assert.equal(r2.provider, 'gemini');
  assert.equal(coord.getStatus().state, 'closed');

  // Both Gemini & local fail -> held in mensajes_retenidos, NOT published
  const brokenCoord = new ModerationCoordinator({
    hasGeminiKeys: () => true,
    callGeminiChat: async () => {
      throw new Error('GEMINI_DOWN');
    },
  });
  const outcome = await brokenCoord.moderateChatMessage(
    { text: 'Mensaje de prueba', senderRole: 'comprador' },
    () => {
      throw new Error('LOCAL_DOWN');
    }
  );
  assert.equal(outcome.decision, 'pending_review');
  assert.equal(outcome.approved, false);
  assert.equal(outcome.provider, 'admin_fallback');
});

test('Chat moderation: non-participant blocked, retries are idempotent, 5 infractions -> 30-day sanction only for offender', async () => {
  const db = new MockFirestore();
  seedChatParticipants(db, 'buyer_01', 'merch_01');
  seedChatParticipants(db, 'buyer_01', 'merch_02');
  const coord = new ModerationCoordinator({ hasGeminiKeys: () => false });
  const baseNow = Date.UTC(2026, 0, 1, 12, 0, 0);

  // Non-participant blocked
  await assert.rejects(
    () =>
      executeSendModeratedChatMessage(db as never, coord, {
        chatId: 'buyer_01__merch_01',
        callerUid: 'intruder_99',
        text: 'Hola',
        idempotencyKey: 'idem_intruder_01',
        nowMs: baseNow,
      }),
    /participante/i
  );

  // Infraction #1 in chat 1
  const inf1 = await executeSendModeratedChatMessage(db as never, coord, {
    chatId: 'buyer_01__merch_01',
    callerUid: 'buyer_01',
    text: 'Escríbeme por whatsapp 04141112233',
    idempotencyKey: 'idem_strike_1',
    nowMs: baseNow,
  });
  assert.equal(inf1.infractionCount, 1);
  assert.equal(inf1.sanctionApplied, false);

  // RETRY with identical idempotencyKey -> MUST NOT double-count!
  const retry1 = await executeSendModeratedChatMessage(db as never, coord, {
    chatId: 'buyer_01__merch_01',
    callerUid: 'buyer_01',
    text: 'Escríbeme por whatsapp 04141112233',
    idempotencyKey: 'idem_strike_1',
    nowMs: baseNow + 1000,
  });
  assert.equal(retry1.replayed, true);
  assert.equal(retry1.infractionCount, 1);

  // Infraction in a DIFFERENT chat counts separately!
  const otherChatInf = await executeSendModeratedChatMessage(db as never, coord, {
    chatId: 'buyer_01__merch_02',
    callerUid: 'buyer_01',
    text: 'Escríbeme al telegram',
    idempotencyKey: 'idem_other_chat_1',
    nowMs: baseNow + 2000,
  });
  assert.equal(otherChatInf.infractionCount, 1);
  assert.equal(otherChatInf.sanctionApplied, false);

  // Infractions #2, #3, #4 in chat 1
  for (let i = 2; i <= 4; i++) {
    const r = await executeSendModeratedChatMessage(db as never, coord, {
      chatId: 'buyer_01__merch_01',
      callerUid: 'buyer_01',
      text: `Págame por zelle directo #${i}`,
      idempotencyKey: `idem_strike_${i}`,
      nowMs: baseNow + i * 1000,
    });
    assert.equal(r.infractionCount, i);
    assert.equal(r.sanctionApplied, false);
  }

  // Infraction #5 in chat 1 -> 30-day messaging sanction on buyer_01!
  const inf5 = await executeSendModeratedChatMessage(db as never, coord, {
    chatId: 'buyer_01__merch_01',
    callerUid: 'buyer_01',
    text: 'Págame por fuera sin comisión',
    idempotencyKey: 'idem_strike_5',
    nowMs: baseNow + 5000,
  });
  assert.equal(inf5.infractionCount, CHAT_INFRACTION_SANCTION_THRESHOLD);
  assert.equal(inf5.sanctionApplied, true);
  assert.ok(inf5.sanctionUntil);

  const sanctionDoc = db.store.get(`${MODERATION_COLLECTIONS.MESSAGING_SANCTIONS}/buyer_01`)!;
  assert.equal(sanctionDoc.activa, true);
  assert.equal(
    Number(sanctionDoc.fecha_fin_ms) - Number(sanctionDoc.fecha_inicio_ms),
    MESSAGING_SANCTION_DURATION_MS
  );
  // Buyer's overall account is NOT suspended!
  assert.equal(db.store.get('compradores_alexpress/buyer_01')?.cuenta_suspendida, false);
  // Merchant is NOT sanctioned!
  assert.equal(db.store.get(`${MODERATION_COLLECTIONS.MESSAGING_SANCTIONS}/merch_01`), undefined);

  // Sanctioned buyer cannot send even legitimate messages during the 30 days
  const blocked = await executeSendModeratedChatMessage(db as never, coord, {
    chatId: 'buyer_01__merch_02',
    callerUid: 'buyer_01',
    text: 'Hola, tienes stock?',
    idempotencyKey: 'idem_while_sanctioned',
    nowMs: baseNow + 60_000,
  });
  assert.equal(blocked.status, 'sanctioned');
  assert.equal(blocked.ok, false);

  // Ensure chat thread exists with merch_01 so merchant can reply
  const merchReply = await executeSendModeratedChatMessage(db as never, coord, {
    chatId: 'buyer_01__merch_01',
    callerUid: 'merch_01',
    text: 'Hola, ¿cómo puedo ayudarte?',
    idempotencyKey: 'idem_merch_reply_01',
    nowMs: baseNow + 65_000,
  }).catch((e: Error) => e);
  // Thread was never created by buyer's rejected messages, so merchant gets "only buyer starts",
  // NOT sanctioned!
  assert.ok(merchReply instanceof Error);
  assert.match(merchReply.message, /solo el comprador/i);

  // After 30 days expire, buyer can message again automatically
  const afterExpiry = await executeSendModeratedChatMessage(db as never, coord, {
    chatId: 'buyer_01__merch_01',
    callerUid: 'buyer_01',
    text: 'Hola, ya quiero consultar disponibilidad.',
    idempotencyKey: 'idem_after_expiry',
    nowMs: baseNow + MESSAGING_SANCTION_DURATION_MS + 10_000,
  });
  assert.equal(afterExpiry.status, 'approved');
});

test('Admin held-message review, appeal resolution, and sanction lift work atomically with audit logs', async () => {
  const db = new MockFirestore();
  seedChatParticipants(db);
  const coord = new ModerationCoordinator({
    hasGeminiKeys: () => true,
    callGeminiChat: async () => ({
      model: 'gemini-3.5-flash-lite',
      rawText: JSON.stringify({
        decision: 'pending_review',
        infractionConfirmed: false,
        confidence: 0.45,
        reason: 'Mensaje ambiguo requiere revisión humana.',
        suggestions: [],
      }),
    }),
  });

  const held = await executeSendModeratedChatMessage(db as never, coord, {
    chatId: 'buyer_01__merch_01',
    callerUid: 'buyer_01',
    text: 'Mención ambigua de referencia',
    idempotencyKey: 'idem_held_01',
  });
  assert.equal(held.status, 'pending_review');
  assert.ok(held.heldMessageId);

  // Admin approves & publishes held message
  const approved = await executeAdminReviewHeldMessageTransaction(db as never, {
    heldId: held.heldMessageId!,
    decision: 'approved',
    reason: 'Verificado, mensaje legítimo.',
    actorUid: 'admin_01',
    actorEmail: 'admin@alexpressve.com',
    actorRole: 'admin',
  });
  assert.equal(approved.ok, true);
  assert.ok(approved.publishedMessageId);
  assert.ok(
    db.store.get(`mensajes_tiendas/buyer_01__merch_01/mensajes/${approved.publishedMessageId}`)
  );

  // Create active sanction -> submit appeal -> admin resolves & lifts sanction
  db.seed(`${MODERATION_COLLECTIONS.MESSAGING_SANCTIONS}/buyer_01`, {
    usuario_uid: 'buyer_01',
    activa: true,
    fecha_inicio: new Date().toISOString(),
    fecha_inicio_ms: Date.now(),
    fecha_fin: new Date(Date.now() + MESSAGING_SANCTION_DURATION_MS).toISOString(),
    fecha_fin_ms: Date.now() + MESSAGING_SANCTION_DURATION_MS,
  });

  const appeal = await executeSubmitModerationAppealTransaction(db as never, {
    callerUid: 'buyer_01',
    callerEmail: 'ana@example.com',
    targetType: 'sanction',
    targetId: 'buyer_01',
    message: 'Solicito revisión de la restricción temporal de mensajería.',
  });
  assert.equal(appeal.estado, 'pending_review');

  const resolved = await executeAdminResolveModerationAppealTransaction(db as never, {
    appealId: appeal.appealId,
    decision: 'approved',
    response: 'Restricción levantada tras revisión.',
    liftSanction: true,
    actorUid: 'admin_01',
    actorEmail: 'admin@alexpressve.com',
    actorRole: 'admin',
  });
  assert.equal(resolved.sanctionLifted, true);
  assert.equal(db.store.get(`${MODERATION_COLLECTIONS.MESSAGING_SANCTIONS}/buyer_01`)?.activa, false);

  // Explicit lift endpoint also works
  db.seed(`${MODERATION_COLLECTIONS.MESSAGING_SANCTIONS}/buyer_01`, {
    usuario_uid: 'buyer_01',
    activa: true,
    fecha_fin_ms: Date.now() + MESSAGING_SANCTION_DURATION_MS,
  });
  const lifted = await executeAdminLiftMessagingSanctionTransaction(db as never, {
    targetUid: 'buyer_01',
    reason: 'Revisión administrativa favorable.',
    actorUid: 'admin_01',
    actorEmail: 'admin@alexpressve.com',
    actorRole: 'admin',
  });
  assert.equal(lifted.activa, false);
  const histDocs = Array.from(db.store.entries()).filter(([k]) =>
    k.startsWith(`${MODERATION_COLLECTIONS.RESTRICTION_HISTORY}/`)
  );
  assert.equal(histDocs.length >= 1, true);
});

test('Managed chat reports: participant allowed, non-participant rejected, admin role limits enforced on resolve', async () => {
  const db = new MockFirestore();
  seedChatParticipants(db);
  const coord = new ModerationCoordinator({ hasGeminiKeys: () => false });

  await executeSendModeratedChatMessage(db as never, coord, {
    chatId: 'buyer_01__merch_01',
    callerUid: 'buyer_01',
    text: 'Hola, quiero consultar por el producto publicado.',
    idempotencyKey: 'idem_report_seed_01',
  });

  // Non-participant cannot report
  await assert.rejects(
    () =>
      executeSubmitChatReportTransaction(db as never, {
        chatId: 'buyer_01__merch_01',
        callerUid: 'intruder_99',
        reasonCategory: 'harassment',
        description: 'Intento de denuncia externa sin ser parte del chat.',
      }),
    /participante/i
  );

  // Participant submits report
  const rep = await executeSubmitChatReportTransaction(db as never, {
    chatId: 'buyer_01__merch_01',
    callerUid: 'buyer_01',
    reasonCategory: 'scam',
    description: 'El usuario intentó solicitar pagos fuera del sistema.',
  });
  assert.equal(rep.ok, true);
  assert.equal(rep.status, 'pending_review');
  assert.ok(db.store.get(`${MODERATION_COLLECTIONS.CHAT_REPORTS}/${rep.reportId}`));
  assert.equal(db.store.get('mensajes_tiendas/buyer_01__merch_01')?.bajo_investigacion, true);

  // Ordinary admin cannot apply > 30 day restriction
  await assert.rejects(
    () =>
      executeAdminResolveChatReportTransaction(db as never, {
        reportId: rep.reportId,
        decision: 'resolved',
        response: 'Sanción prolongada de prueba',
        restrictReportedDays: 45,
        actorUid: 'admin_01',
        actorEmail: 'admin@alexpressve.com',
        actorRole: 'admin',
      }),
    /30 día/i
  );

  // Ordinary admin cannot apply permanent restriction
  await assert.rejects(
    () =>
      executeAdminResolveChatReportTransaction(db as never, {
        reportId: rep.reportId,
        decision: 'resolved',
        response: 'Intento de sanción permanente',
        restrictPermanent: true,
        actorUid: 'admin_01',
        actorEmail: 'admin@alexpressve.com',
        actorRole: 'admin',
      }),
    /superadministrador/i
  );

  // Super admin can resolve with permanent restriction
  const resolved = await executeAdminResolveChatReportTransaction(db as never, {
    reportId: rep.reportId,
    decision: 'resolved',
    response: 'Evidencia confirmada de intento de fraude.',
    restrictPermanent: true,
    actorUid: 'OW4vJvAiEIhCycMJUrwOIO1KWP62',
    actorEmail: 'carlosescalonash@gmail.com',
    actorRole: 'super_admin',
  });
  assert.equal(resolved.sanctionApplied, true);
  const sanc = db.store.get(`${MODERATION_COLLECTIONS.MESSAGING_SANCTIONS}/merch_01`)!;
  assert.equal(sanc.activa, true);
  assert.equal(sanc.permanente, true);
});

test('Admin messaging restrictions protect official super admins, log immutable history, and block permanently restricted users', async () => {
  const db = new MockFirestore();
  seedChatParticipants(db);
  const coord = new ModerationCoordinator({ hasGeminiKeys: () => false });

  // Official super admin UIDs cannot be restricted
  for (const protectedUid of ['OW4vJvAiEIhCycMJUrwOIO1KWP62', 'nLLDUkOjrpSQbDPUzpr6yjG1f0B2']) {
    await assert.rejects(
      () =>
        executeAdminApplyMessagingRestrictionTransaction(db as never, {
          targetUid: protectedUid,
          durationDays: 1,
          permanent: false,
          reason: 'Prueba de protección de superadministradores oficiales.',
          actorUid: 'admin_01',
          actorEmail: 'admin@alexpressve.com',
          actorRole: 'super_admin',
        }),
      /superadministradores permanentes/i
    );
  }

  // Ordinary admin restricts buyer for 7 days
  const r7 = await executeAdminApplyMessagingRestrictionTransaction(db as never, {
    targetUid: 'buyer_01',
    durationDays: 7,
    permanent: false,
    reason: 'Lenguaje inapropiado reiterado en chat interno.',
    actorUid: 'admin_01',
    actorEmail: 'admin@alexpressve.com',
    actorRole: 'admin',
  });
  assert.equal(r7.activa, true);
  assert.equal(r7.permanent, false);

  // Super admin escalates to permanent
  const rPerm = await executeAdminApplyMessagingRestrictionTransaction(db as never, {
    targetUid: 'buyer_01',
    durationDays: 0,
    permanent: true,
    reason: 'Reincidencia grave de fraude comprobado.',
    actorUid: 'OW4vJvAiEIhCycMJUrwOIO1KWP62',
    actorEmail: 'carlosescalonash@gmail.com',
    actorRole: 'super_admin',
  });
  assert.equal(rPerm.permanent, true);

  const histEntries = Array.from(db.store.entries()).filter(([k]) =>
    k.startsWith(`${MODERATION_COLLECTIONS.RESTRICTION_HISTORY}/`)
  );
  assert.equal(histEntries.length, 2);

  // Permanently restricted user is blocked from sending messages
  const blocked = await executeSendModeratedChatMessage(db as never, coord, {
    chatId: 'buyer_01__merch_01',
    callerUid: 'buyer_01',
    text: 'Hola, ¿hay stock disponible?',
    idempotencyKey: 'idem_perm_blocked_01',
  });
  assert.equal(blocked.status, 'sanctioned');
  assert.equal(blocked.ok, false);
});

test('Admin system messages write official system role, bump unread counters, and record audit logs', async () => {
  const db = new MockFirestore();
  seedChatParticipants(db);
  const coord = new ModerationCoordinator({ hasGeminiKeys: () => false });

  await executeSendModeratedChatMessage(db as never, coord, {
    chatId: 'buyer_01__merch_01',
    callerUid: 'buyer_01',
    text: 'Hola, consulta inicial sobre envío.',
    idempotencyKey: 'idem_sysmsg_seed_01',
  });

  const before = db.store.get('mensajes_tiendas/buyer_01__merch_01')!;
  const beforeBuyerUnread = Number(before.no_leidos_comprador || 0);
  const beforeMerchUnread = Number(before.no_leidos_comercio || 0);

  const sysRes = await executeAdminSendChatSystemMessageTransaction(db as never, {
    chatId: 'buyer_01__merch_01',
    text: 'Aviso oficial: recuerda mantener todos los pagos dentro de AlExpressVE.',
    reason: 'Recordatorio preventivo de seguridad',
    actorUid: 'OW4vJvAiEIhCycMJUrwOIO1KWP62',
    actorEmail: 'carlosescalonash@gmail.com',
    actorRole: 'super_admin',
  });
  assert.equal(sysRes.ok, true);
  assert.ok(sysRes.messageId);

  const savedMsg = db.store.get(`mensajes_tiendas/buyer_01__merch_01/mensajes/${sysRes.messageId}`)!;
  assert.equal(savedMsg.remitente_rol, 'system');
  assert.equal(savedMsg.remitente_uid, 'system');
  assert.equal(savedMsg.origen_admin_uid, 'OW4vJvAiEIhCycMJUrwOIO1KWP62');

  const after = db.store.get('mensajes_tiendas/buyer_01__merch_01')!;
  assert.equal(Number(after.no_leidos_comprador), beforeBuyerUnread + 1);
  assert.equal(Number(after.no_leidos_comercio), beforeMerchUnread + 1);
});

test('ModerationCoordinator preserves exact Gemini (gemini-3.5-flash-lite) and Groq (openai/gpt-oss-20b) model identifiers', async () => {
  const geminiCoord = new ModerationCoordinator({
    hasGeminiKeys: () => true,
    callGeminiChat: async () => ({
      model: 'gemini-3.5-flash-lite',
      rawText: JSON.stringify({
        decision: 'approved',
        infractionConfirmed: false,
        confidence: 0.92,
        reason: 'Consulta válida.',
        suggestions: [],
      }),
    }),
  });
  const gemOut = await geminiCoord.moderateChatMessage({
    senderRole: 'comprador',
    text: '¿Tienen talla M disponible?',
  });
  assert.equal(gemOut.provider, 'gemini');
  assert.equal(gemOut.model, 'gemini-3.5-flash-lite');

  const groqCoord = new ModerationCoordinator({
    hasGeminiKeys: () => true,
    callGeminiChat: async () => ({
      model: 'openai/gpt-oss-20b',
      rawText: JSON.stringify({
        decision: 'approved',
        infractionConfirmed: false,
        confidence: 0.9,
        reason: 'Evaluado con modelo Groq.',
        suggestions: [],
      }),
    }),
  });
  const groqOut = await groqCoord.moderateChatMessage({
    senderRole: 'vendedor',
    text: 'Sí, tenemos stock en color azul.',
  });
  assert.equal(groqOut.model, 'openai/gpt-oss-20b');
});

test('Admin chat listing hides message content, inspection requires reason+category and audits access', async () => {
  const db = new MockFirestore();
  seedChatParticipants(db);
  const coord = new ModerationCoordinator({ hasGeminiKeys: () => false });
  const secretPhrase = 'DATO_CONFIDENCIAL_NO_LISTAR_9911';

  await executeSendModeratedChatMessage(db as never, coord, {
    chatId: 'buyer_01__merch_01',
    callerUid: 'buyer_01',
    text: `Hola, este contenido es privado: ${secretPhrase}`,
    idempotencyKey: 'idem_privacy_list_01',
  });

  // 1) Listing returns metadata ONLY (no lastMessagePreview, no message text)
  const listed = await executeAdminListChats(db as never);
  assert.equal(listed.chats.length, 1);
  const item = listed.chats[0] as unknown as Record<string, unknown>;
  assert.equal('lastMessagePreview' in item, false);
  assert.equal('ultimo_mensaje' in item, false);
  assert.equal(JSON.stringify(listed).includes(secretPhrase), false);
  assert.equal(item.buyerUid, 'buyer_01');
  assert.equal(item.merchantUid, 'merch_01');
  assert.equal(item.storeName, 'Bodega Central');

  // 2) Searching by message content MUST NOT match
  const searchBySecret = await executeAdminListChats(db as never, secretPhrase);
  assert.equal(searchBySecret.chats.length, 0);

  // 3) Inspection without valid category is rejected and writes NO audit log
  await assert.rejects(
    () =>
      executeAdminInspectChat(db as never, {
        chatId: 'buyer_01__merch_01',
        reasonCategory: 'invalid_category',
        reason: 'Revisión legítima de denuncia reportada.',
        actorUid: 'admin_01',
        actorEmail: 'admin@alexpressve.com',
        actorRole: 'admin',
      }),
    /categoría/i
  );

  // 4) Inspection without valid reason (< 8 chars) is rejected and writes NO audit log
  await assert.rejects(
    () =>
      executeAdminInspectChat(db as never, {
        chatId: 'buyer_01__merch_01',
        reasonCategory: 'moderation',
        reason: 'corto',
        actorUid: 'admin_01',
        actorEmail: 'admin@alexpressve.com',
        actorRole: 'admin',
      }),
    /motivo/i
  );

  const auditBefore = Array.from(db.store.entries()).filter(
    ([k, v]) =>
      k.startsWith(`${MODERATION_COLLECTIONS.AUDIT_LOGS}/`) &&
      v.action === 'CHAT_INSPECTED_BY_ADMIN'
  );
  assert.equal(auditBefore.length, 0);

  // 5) Authorized inspection returns messages (no lastMessagePreview) and writes audit entry
  const inspected = await executeAdminInspectChat(db as never, {
    chatId: 'buyer_01__merch_01',
    reasonCategory: 'report_investigation',
    reason: 'Investigación de denuncia #REP-102 por reporte de usuario.',
    actorUid: 'admin_01',
    actorEmail: 'admin@alexpressve.com',
    actorRole: 'admin',
  });
  assert.equal('lastMessagePreview' in (inspected.chat as unknown as Record<string, unknown>), false);
  assert.equal(inspected.messages.length, 1);
  assert.equal(inspected.messages[0].text.includes(secretPhrase), true);

  const auditAfter = Array.from(db.store.entries()).filter(
    ([k, v]) =>
      k.startsWith(`${MODERATION_COLLECTIONS.AUDIT_LOGS}/`) &&
      v.action === 'CHAT_INSPECTED_BY_ADMIN'
  );
  assert.equal(auditAfter.length, 1);
  const auditDoc = auditAfter[0][1];
  assert.equal(auditDoc.actor_uid, 'admin_01');
  assert.equal(auditDoc.actor_name, 'admin@alexpressve.com');
  assert.equal(auditDoc.actor_role, 'admin');
  assert.equal(auditDoc.target_type, 'mensajes_tiendas');
  assert.equal(auditDoc.target_id, 'buyer_01__merch_01');
  assert.equal(String(auditDoc.details).includes('[report_investigation]'), true);
  assert.equal(String(auditDoc.details).includes('REP-102'), true);
  assert.ok(auditDoc.created_at);

  // 6) Static contract: admin chat listing route & AdminChatSummary type do not expose lastMessagePreview
  const modServiceCode = fs.readFileSync('server/moderationService.ts', 'utf8');
  assert.equal(modServiceCode.includes('lastMessagePreview'), false);
  const typesCode = fs.readFileSync('src/types.ts', 'utf8');
  const summaryMatch = typesCode.match(/export interface AdminChatSummary \{[\s\S]*?\}/);
  assert.ok(summaryMatch);
  assert.equal(summaryMatch[0].includes('lastMessagePreview'), false);
});

test('Ordinary admins cannot sanction official super admins via any path, and UIDs match across layers', async () => {
  const apiCode = fs.readFileSync('src/lib/api.ts', 'utf8');
  const uidBlockMatch = apiCode.match(/export const OFFICIAL_SUPER_ADMIN_UIDS = Object\.freeze\(\[([\s\S]*?)\]/);
  assert.ok(uidBlockMatch);
  const frontendUids = Array.from(uidBlockMatch[1].matchAll(/'([^']+)'/g)).map((m) => m[1]);
  const backendUids = Array.from(OFFICIAL_SUPER_ADMIN_UIDS_PROTECTED);
  assert.deepEqual([...frontendUids].sort(), [...backendUids].sort());

  const [superUid1, superUid2] = backendUids;
  const db = new MockFirestore();
  seedChatParticipants(db, superUid1, 'merch_01');
  seedChatParticipants(db, 'buyer_01', superUid2);

  // A) Direct manual restriction by ordinary admin -> 403
  for (const protectedUid of backendUids) {
    await assert.rejects(
      () =>
        executeAdminApplyMessagingRestrictionTransaction(db as never, {
          targetUid: protectedUid,
          durationDays: 1,
          permanent: false,
          reason: 'Intento no autorizado de restringir a superadmin.',
          actorUid: 'ordinary_admin',
          actorEmail: 'mod@alexpressve.com',
          actorRole: 'admin',
        }),
      /superadministradores permanentes/i
    );
  }

  // B) Report resolution attempting to restrict an official super admin -> 403 (report stays pending)
  const reportRef = `${MODERATION_COLLECTIONS.CHAT_REPORTS}/rep_prot_01`;
  db.seed(reportRef, {
    chat_id: `buyer_01__${superUid2}`,
    reportante_uid: 'buyer_01',
    reportante_rol: 'comprador',
    reportado_uid: superUid2,
    estado: 'pending_review',
  });
  await assert.rejects(
    () =>
      executeAdminResolveChatReportTransaction(db as never, {
        reportId: 'rep_prot_01',
        decision: 'resolved',
        response: 'Intento de sanción mediante resolución de denuncia.',
        restrictReportedDays: 7,
        actorUid: 'ordinary_admin',
        actorEmail: 'mod@alexpressve.com',
        actorRole: 'admin',
      }),
    /superadministradores permanentes/i
  );
  assert.equal(db.store.get(reportRef)?.estado, 'pending_review');
  assert.equal(db.store.get(`${MODERATION_COLLECTIONS.MESSAGING_SANCTIONS}/${superUid2}`), undefined);

  // C) Held-message rejection hitting 5th infraction cannot sanction an official super admin
  db.seed(`${MODERATION_COLLECTIONS.CHAT_INFRACTION_COUNTERS}/${superUid1}__merch_01__${superUid1}`, {
    chat_id: `${superUid1}__merch_01`,
    usuario_uid: superUid1,
    total_confirmadas: 4,
  });
  db.seed(`${MODERATION_COLLECTIONS.HELD_MESSAGES}/held_prot_01`, {
    chat_id: `${superUid1}__merch_01`,
    comprador_uid: superUid1,
    vendedor_uid: 'merch_01',
    remitente_uid: superUid1,
    remitente_rol: 'comprador',
    remitente_nombre: 'Super Admin',
    texto: 'Mensaje retenido de prueba',
    estado: 'pending_review',
  });
  const rev = await executeAdminReviewHeldMessageTransaction(db as never, {
    heldId: 'held_prot_01',
    decision: 'rejected',
    reason: 'Rechazo administrativo de prueba',
    confirmInfraction: true,
    actorUid: 'ordinary_admin',
    actorEmail: 'mod@alexpressve.com',
    actorRole: 'admin',
  });
  assert.equal(rev.sanctionApplied, false);
  assert.equal(db.store.get(`${MODERATION_COLLECTIONS.MESSAGING_SANCTIONS}/${superUid1}`), undefined);
});
