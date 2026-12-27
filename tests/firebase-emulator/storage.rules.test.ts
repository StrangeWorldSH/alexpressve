/**
 * Pruebas dinámicas de Firebase Storage Rules para Firebase Emulator Suite.
 *
 * NOTA: Este entorno de construcción NO dispone de Java (java: not found), por lo que
 * estas pruebas NO se ejecutaron dinámicamente aquí. Ejecútalas localmente con Java 17+:
 *
 *   npx firebase emulators:exec --only storage "npm run test:emulator"
 *
 * o iniciando el emulador de Storage y ejecutando:
 *
 *   FIREBASE_STORAGE_EMULATOR_HOST=127.0.0.1:9199 tsx --test tests/firebase-emulator/storage.rules.test.ts
 *
 * LIMITACIÓN DE FIRESTORE/STORAGE RULES:
 * Las reglas verifican coherencia extensión <-> contentType, tamaño, ruta e inmutabilidad,
 * pero Firebase Storage Rules NO puede inspeccionar los magic bytes reales del binario subido.
 */
import test, { before, after } from 'node:test';
import fs from 'node:fs';
import {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import { ref, uploadBytes, getBytes, deleteObject, updateMetadata } from 'firebase/storage';

const PROJECT_ID = 'marketplaceomnicanal-storage-test';
const EMULATOR_HOST = process.env.FIREBASE_STORAGE_EMULATOR_HOST || '';
const HAS_EMULATOR = Boolean(EMULATOR_HOST);
const REQUIRE_EMULATOR = process.env.REQUIRE_EMULATOR === 'true';

let testEnv: RulesTestEnvironment;

function parseHostPort(raw: string): { host: string; port: number } {
  const [host, portStr] = raw.split(':');
  return { host: host || '127.0.0.1', port: Number(portStr || 9199) };
}

before(async () => {
  if (!HAS_EMULATOR) return;
  const { host, port } = parseHostPort(EMULATOR_HOST);
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    storage: {
      host,
      port,
      rules: fs.readFileSync('storage.rules', 'utf8'),
    },
  });
});

after(async () => {
  if (HAS_EMULATOR && testEnv) {
    await testEnv.cleanup();
  }
});

function skipIfNoEmulator(t: { skip: (reason: string) => void }): boolean {
  if (!HAS_EMULATOR) {
    const msg = 'FIREBASE_STORAGE_EMULATOR_HOST no está definido (Java/Emulator no disponible en este entorno).';
    if (REQUIRE_EMULATOR) {
      throw new Error(`REQUIRE_EMULATOR=true: ${msg}`);
    }
    t.skip(msg);
    return true;
  }
  return false;
}

const TINY_JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const TINY_PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const TINY_PDF = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34]);
const TINY_TEXT = new Uint8Array([0x68, 0x6f, 0x6c, 0x61]);

test('private comprobantes/kyc/soporte/entregas readable strictly by owner and admin claim', async (t) => {
  if (skipIfNoEmulator(t)) return;
  const owner = testEnv.authenticatedContext('user_a').storage();
  const stranger = testEnv.authenticatedContext('user_b').storage();
  const admin = testEnv.authenticatedContext('admin_1', { admin: true, email_verified: true }).storage();
  const unauth = testEnv.unauthenticatedContext().storage();

  await assertSucceeds(uploadBytes(ref(owner, 'comprobantes/user_a/pago1.jpg'), TINY_JPEG, { contentType: 'image/jpeg' }));
  await assertSucceeds(getBytes(ref(owner, 'comprobantes/user_a/pago1.jpg')));
  await assertSucceeds(getBytes(ref(admin, 'comprobantes/user_a/pago1.jpg')));
  await assertFails(getBytes(ref(stranger, 'comprobantes/user_a/pago1.jpg')));
  await assertFails(getBytes(ref(unauth, 'comprobantes/user_a/pago1.jpg')));
});

test('SVG uploads and extension/MIME mismatches are rejected across buckets', async (t) => {
  if (skipIfNoEmulator(t)) return;
  const owner = testEnv.authenticatedContext('user_a').storage();

  // SVG blocked everywhere
  await assertFails(uploadBytes(ref(owner, 'productos/user_a/xss.svg'), TINY_TEXT, { contentType: 'image/svg+xml' }));
  await assertFails(uploadBytes(ref(owner, 'comprobantes/user_a/xss.svg'), TINY_TEXT, { contentType: 'image/svg+xml' }));

  // Extension <-> MIME mismatch blocked
  await assertFails(uploadBytes(ref(owner, 'productos/user_a/fake.jpg'), TINY_PNG, { contentType: 'image/png' }));
  await assertFails(uploadBytes(ref(owner, 'comprobantes/user_a/fake.pdf'), TINY_JPEG, { contentType: 'image/jpeg' }));
  await assertFails(uploadBytes(ref(owner, 'entregas/user_a/fake.mp4'), TINY_JPEG, { contentType: 'image/jpeg' }));

  // text/plain allowed only under /soporte with .txt extension
  await assertFails(uploadBytes(ref(owner, 'comprobantes/user_a/note.txt'), TINY_TEXT, { contentType: 'text/plain' }));
  await assertSucceeds(uploadBytes(ref(owner, 'soporte/user_a/note.txt'), TINY_TEXT, { contentType: 'text/plain' }));
  await assertFails(uploadBytes(ref(owner, 'soporte/user_a/note.html'), TINY_TEXT, { contentType: 'text/plain' }));
});

test('immutable receipts, support, and delivery proofs reject overwrite, metadata update, deletion, nested paths, and traversal', async (t) => {
  if (skipIfNoEmulator(t)) return;
  const owner = testEnv.authenticatedContext('user_a').storage();
  const merchant = testEnv.authenticatedContext('merchant_a').storage();
  const stranger = testEnv.authenticatedContext('user_b').storage();
  const admin = testEnv.authenticatedContext('admin_1', { admin: true, email_verified: true }).storage();

  // Receipts: create succeeds once; overwrite/updateMetadata/delete fail for owner, stranger, merchant, and admin
  const receiptRef = ref(owner, 'comprobantes/user_a/inmutable.pdf');
  await assertSucceeds(uploadBytes(receiptRef, TINY_PDF, { contentType: 'application/pdf' }));
  await assertFails(uploadBytes(receiptRef, TINY_PDF, { contentType: 'application/pdf' }));
  await assertFails(uploadBytes(ref(stranger, 'comprobantes/user_a/inmutable.pdf'), TINY_PDF, { contentType: 'application/pdf' }));
  await assertFails(uploadBytes(ref(merchant, 'comprobantes/user_a/inmutable.pdf'), TINY_PDF, { contentType: 'application/pdf' }));
  await assertFails(uploadBytes(ref(admin, 'comprobantes/user_a/inmutable.pdf'), TINY_PDF, { contentType: 'application/pdf' }));
  await assertFails(updateMetadata(receiptRef, { customMetadata: { tampered: 'true' } }));
  await assertFails(updateMetadata(ref(admin, 'comprobantes/user_a/inmutable.pdf'), { customMetadata: { tampered: 'true' } }));
  await assertFails(deleteObject(receiptRef));
  await assertFails(deleteObject(ref(stranger, 'comprobantes/user_a/inmutable.pdf')));
  await assertFails(deleteObject(ref(merchant, 'comprobantes/user_a/inmutable.pdf')));
  await assertFails(deleteObject(ref(admin, 'comprobantes/user_a/inmutable.pdf')));

  // Delivery proofs: create succeeds once; overwrite/updateMetadata/delete fail for owner, stranger, and admin
  const proofRef = ref(owner, 'entregas/user_a/evidencia.png');
  await assertSucceeds(uploadBytes(proofRef, TINY_PNG, { contentType: 'image/png' }));
  await assertFails(uploadBytes(proofRef, TINY_PNG, { contentType: 'image/png' }));
  await assertFails(uploadBytes(ref(stranger, 'entregas/user_a/evidencia.png'), TINY_PNG, { contentType: 'image/png' }));
  await assertFails(uploadBytes(ref(admin, 'entregas/user_a/evidencia.png'), TINY_PNG, { contentType: 'image/png' }));
  await assertFails(updateMetadata(proofRef, { customMetadata: { tampered: 'true' } }));
  await assertFails(deleteObject(proofRef));
  await assertFails(deleteObject(ref(admin, 'entregas/user_a/evidencia.png')));

  // Support attachments: create succeeds once; overwrite/delete fail
  const supportRef = ref(owner, 'soporte/user_a/ticket.txt');
  await assertSucceeds(uploadBytes(supportRef, TINY_TEXT, { contentType: 'text/plain' }));
  await assertFails(uploadBytes(supportRef, TINY_TEXT, { contentType: 'text/plain' }));
  await assertFails(deleteObject(supportRef));

  // Nested alternate paths and '..' filenames rejected
  await assertFails(uploadBytes(ref(owner, 'comprobantes/user_a/alt/inmutable.pdf'), TINY_PDF, { contentType: 'application/pdf' }));
  await assertFails(uploadBytes(ref(owner, 'comprobantes/user_a/a..b.pdf'), TINY_PDF, { contentType: 'application/pdf' }));
});

test('admin claim role is required in Storage; email without email_verified fails', async (t) => {
  if (skipIfNoEmulator(t)) return;
  const owner = testEnv.authenticatedContext('user_a').storage();
  await assertSucceeds(uploadBytes(ref(owner, 'compradores_kyc/user_a/selfie.jpg'), TINY_JPEG, { contentType: 'image/jpeg' }));

  const unverifiedBootstrap = testEnv
    .authenticatedContext('boot', { email: 'carlosescalonash@gmail.com', email_verified: false })
    .storage();
  await assertFails(getBytes(ref(unverifiedBootstrap, 'compradores_kyc/user_a/selfie.jpg')));

  const unverifiedClaim = testEnv
    .authenticatedContext('admin_no_ev', { admin: true })
    .storage();
  await assertFails(getBytes(ref(unverifiedClaim, 'compradores_kyc/user_a/selfie.jpg')));

  const falseEvClaim = testEnv
    .authenticatedContext('admin_false_ev', { admin: true, email_verified: false })
    .storage();
  await assertFails(getBytes(ref(falseEvClaim, 'compradores_kyc/user_a/selfie.jpg')));

  // User WITHOUT email property can still access own private Storage objects cleanly
  const noEmailOwner = testEnv.authenticatedContext('user_a', {}).storage();
  await assertSucceeds(getBytes(ref(noEmailOwner, 'compradores_kyc/user_a/selfie.jpg')));

  const verifiedBootstrap = testEnv
    .authenticatedContext('boot', { email: 'carlosescalonash@gmail.com', email_verified: true })
    .storage();
  await assertSucceeds(getBytes(ref(verifiedBootstrap, 'compradores_kyc/user_a/selfie.jpg')));

  const unverifiedDefaultAdmin = testEnv
    .authenticatedContext('admin2_unv', { email: 'strangeworldsh@gmail.com', email_verified: false })
    .storage();
  await assertFails(getBytes(ref(unverifiedDefaultAdmin, 'compradores_kyc/user_a/selfie.jpg')));

  const verifiedDefaultAdmin = testEnv
    .authenticatedContext('admin2_ok', { email: 'strangeworldsh@gmail.com', email_verified: true })
    .storage();
  await assertSucceeds(getBytes(ref(verifiedDefaultAdmin, 'compradores_kyc/user_a/selfie.jpg')));
});
