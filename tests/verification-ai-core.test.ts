import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildVerificationReviewSummary,
  createInconclusiveVerificationAssessment,
  normalizeVerificationAiAssessment,
} from '../server/verificationAiCore.ts';

const fixedNow = new Date('2026-12-28T12:00:00.000Z');

test('accepts a high-confidence clean assessment without granting final authority', () => {
  const result = normalizeVerificationAiAssessment({
    status: 'clear',
    confidence: 0.96,
    flags: [],
    details: [],
    summary: 'Los campos visibles son coherentes con los datos declarados.',
    evaluatedAt: '2026-12-28T11:00:00.000Z',
  }, { domain: 'identity', provider: 'gemini', model: 'test-model', now: fixedNow });

  assert.equal(result.status, 'clear');
  assert.equal(result.requiresHumanReview, false);
  assert.equal(result.finalDecisionAllowed, false);
  assert.equal(result.moneyReleaseAllowed, false);
});

test('routes every flagged assessment to human review, even if the model says clear', () => {
  const result = normalizeVerificationAiAssessment({
    status: 'clear',
    confidence: 0.99,
    flags: ['metadata_inconsistency'],
    details: ['La fecha disponible no coincide con la declarada.'],
    summary: 'Se detectó una inconsistencia que debe revisarse.',
  }, { domain: 'payment', provider: 'gemini', now: fixedNow });

  assert.equal(result.status, 'pending_human_review');
  assert.equal(result.requiresHumanReview, true);
  assert.match(buildVerificationReviewSummary(result), /metadata_inconsistency/);
  assert.equal(result.moneyReleaseAllowed, false);
});

test('routes low-confidence and inconclusive model outputs to human review', () => {
  const result = normalizeVerificationAiAssessment({
    status: 'clear',
    confidence: 0.6,
    flags: [],
    details: [],
    summary: 'No hay suficiente evidencia para concluir.',
  }, { domain: 'delivery', now: fixedNow });

  assert.equal(result.status, 'pending_human_review');
  assert.equal(result.requiresHumanReview, true);
});

test('fails closed on malformed output and provider failures', () => {
  const malformed = normalizeVerificationAiAssessment('approved', {
    domain: 'fiscal', provider: 'gemini', now: fixedNow,
  });
  const unavailable = createInconclusiveVerificationAssessment({
    domain: 'payment', provider: 'unavailable', now: fixedNow,
  });

  assert.equal(malformed.status, 'inconclusive');
  assert.equal(malformed.requiresHumanReview, true);
  assert.equal(unavailable.status, 'inconclusive');
  assert.equal(unavailable.requiresHumanReview, true);
  assert.equal(unavailable.finalDecisionAllowed, false);
});

test('rejects unknown statuses and invalid confidence values', () => {
  for (const confidence of [Number.NaN, -0.1, 1.1, 'high']) {
    const result = normalizeVerificationAiAssessment({
      status: 'approved',
      confidence,
      summary: 'Respuesta no válida.',
      flags: [],
      details: [],
    }, { domain: 'fiscal', now: fixedNow });
    assert.equal(result.status, 'inconclusive');
  }
});

test('deduplicates and bounds model-provided flags and strips control characters', () => {
  const result = normalizeVerificationAiAssessment({
    status: 'pending_human_review',
    confidence: 0.9,
    flags: ['duplicate_reference', 'duplicate_reference', ' suspicious\nmetadata '],
    details: [],
    summary: 'Revisar\u0000 el comprobante.',
  }, { domain: 'payment', now: fixedNow });

  assert.equal(result.status, 'pending_human_review');
  assert.equal(result.flags.length, 2);
  assert.equal(result.summary.includes('\u0000'), false);
});
