import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDeliveryProofAiPrompt, normalizeDeliveryProofAiOutput } from '../server/deliveryProofAi.ts';

test('delivery prompt prohibits facial recognition and never treats a clear image as proof of delivery', () => {
  const prompt = buildDeliveryProofAiPrompt({ evidenceType: 'image' });
  assert.match(prompt, /No hagas reconocimiento facial/);
  assert.match(prompt, /No determines si el pedido fue realmente entregado/);
  assert.match(prompt, /Administración debe verificar manualmente/);
});

test('a technically clear still image remains subject to mandatory human review', () => {
  const result = normalizeDeliveryProofAiOutput({
    status: 'clear',
    confidence: 0.99,
    flags: [],
    details: [],
    summary: 'Imagen legible.',
    evidenceReadable: true,
    visibleSceneSummary: 'Paquete visible en un entorno de entrega.',
  }, { evidenceType: 'image' });
  assert.equal(result.assessment.status, 'clear');
  assert.equal(result.assessment.requiresHumanReview, true);
  assert.equal(result.assessment.finalDecisionAllowed, false);
  assert.equal(result.assessment.moneyReleaseAllowed, false);
});

test('video frame samples always require human review of the full video', () => {
  const result = normalizeDeliveryProofAiOutput({
    status: 'clear',
    confidence: 0.98,
    flags: [],
    details: [],
    summary: 'Fotograma claro.',
    evidenceReadable: true,
    visibleSceneSummary: 'Entorno visible.',
  }, { evidenceType: 'video_frame' });
  assert.equal(result.assessment.status, 'pending_human_review');
  assert.ok(result.assessment.flags.includes('video_sampled_frame_only'));
  assert.ok(result.assessment.requiresHumanReview);
});

test('unreadable, malformed or uncertain evidence fails closed', () => {
  const result = normalizeDeliveryProofAiOutput(null, { evidenceType: 'image' });
  assert.equal(result.assessment.status, 'pending_human_review');
  assert.equal(result.evidenceReadable, false);
  assert.equal(result.assessment.finalDecisionAllowed, false);
});
