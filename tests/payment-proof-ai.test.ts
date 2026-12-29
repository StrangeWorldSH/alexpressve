import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPaymentProofAiPrompt, inspectPaymentImageMetadata, normalizePaymentProofAiOutput } from '../server/paymentProofAi.ts';

const input = {
  paymentMethod: 'pago_movil' as const,
  declaredBank: 'Banco de Venezuela',
  declaredReference: '12345678',
  declaredAmount: 2500,
  declaredDateTime: '2026-12-28 10:30',
};

test('payment proof prompt forbids declaring bank settlement or AI forgery', () => {
  const prompt = buildPaymentProofAiPrompt(input);
  assert.match(prompt, /No confirmes que el dinero llegó/);
  assert.match(prompt, /ausencia de EXIF\/metadatos no prueba manipulación/);
  assert.match(prompt, /Clear NO es aprobación bancaria/);
});

test('matching readable payment proof is advisory clear, never a final decision', () => {
  const result = normalizePaymentProofAiOutput({
    status: 'clear', confidence: 0.96, flags: [], details: [],
    summary: 'Comprobante legible y campos comparables coincidentes.',
    proofReadable: true, extractedReference: '12345678',
    extractedBank: 'Banco de Venezuela', extractedAmount: 2500,
    referenceMatches: true, bankMatches: true, amountMatches: true,
  }, input);
  assert.equal(result.assessment.status, 'clear');
  assert.equal(result.assessment.finalDecisionAllowed, false);
  assert.equal(result.assessment.moneyReleaseAllowed, false);
  assert.equal(result.assessment.requiresHumanReview, true);
});

test('missing comparison or mismatched reference always requires human review', () => {
  const mismatch = normalizePaymentProofAiOutput({
    status: 'clear', confidence: 0.99, flags: [], details: [],
    summary: 'Campos extraídos.',
    proofReadable: true, extractedReference: '87654321',
    extractedBank: 'Banco de Venezuela', extractedAmount: 2500,
    referenceMatches: false, bankMatches: true, amountMatches: true,
  }, input);
  assert.equal(mismatch.assessment.status, 'pending_human_review');
  assert.ok(mismatch.assessment.flags.includes('reference_not_confirmed'));

  const incomplete = normalizePaymentProofAiOutput({
    status: 'clear', confidence: 0.99, flags: [], details: [],
    summary: 'No fue posible comparar todos los datos.',
    proofReadable: true, referenceMatches: true, bankMatches: true,
    amountMatches: null,
  }, input);
  assert.equal(incomplete.assessment.status, 'pending_human_review');
});

test('malformed and unreadable outputs fail closed', () => {
  const result = normalizePaymentProofAiOutput(null, input);
  assert.equal(result.assessment.status, 'pending_human_review');
  assert.equal(result.assessment.finalDecisionAllowed, false);
  assert.equal(result.proofReadable, false);
});

test('reference and amount comparisons are independently enforced', () => {
  const result = normalizePaymentProofAiOutput({
    status: 'clear', confidence: 0.99, flags: [], details: [],
    summary: 'La IA afirma que coincide.',
    proofReadable: true, extractedReference: '87654321',
    extractedBank: 'Banco de Venezuela', extractedAmount: 2700,
    referenceMatches: true, bankMatches: true, amountMatches: true,
  }, input);
  assert.equal(result.referenceMatches, false);
  assert.equal(result.amountMatches, false);
  assert.equal(result.assessment.status, 'pending_human_review');
});

test('metadata software signatures are review hints, not a fraud verdict', () => {
  const bytes = Buffer.from('Exif\\0\\0Software\\0Adobe Photoshop', 'latin1').toString('base64');
  const result = inspectPaymentImageMetadata(bytes, 'image/jpeg');
  assert.equal(result.metadataPresent, true);
  assert.ok(result.software.includes('Adobe Photoshop'));
  assert.ok(result.flags.includes('metadata_editor_or_generator_signature'));
});
