import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildIdentityDocumentAiPrompt,
  normalizeIdentityDocumentAiOutput,
} from '../server/identityDocumentAi.ts';

test('document prompt forbids facial recognition and claims of official SENIAT verification', () => {
  const prompt = buildIdentityDocumentAiPrompt({
    domain: 'fiscal',
    documentType: 'RIF',
    declaredNumber: 'J-12345678-9',
    declaredFullName: 'Comercio de Prueba',
  });
  assert.match(prompt, /No afirmes que consultaste SENIAT/);
  assert.match(prompt, /No hagas reconocimiento facial/);
  assert.match(prompt, /La ausencia de metadatos no es prueba/);
});

test('document field mismatch always routes to human review', () => {
  const result = normalizeIdentityDocumentAiOutput({
    status: 'clear',
    confidence: 0.99,
    flags: [],
    details: [],
    summary: 'Campos visibles legibles.',
    documentReadable: true,
    extractedNumber: 'J-12345678-0',
    extractedName: 'Comercio de Prueba',
    numberMatches: false,
    nameMatches: true,
  }, {
    domain: 'fiscal',
    documentType: 'RIF',
    declaredNumber: 'J-12345678-9',
    declaredFullName: 'Comercio de Prueba',
  });
  assert.equal(result.assessment.status, 'pending_human_review');
  assert.equal(result.assessment.requiresHumanReview, true);
  assert.equal(result.assessment.finalDecisionAllowed, false);
});

test('unreadable document does not become an automated rejection', () => {
  const result = normalizeIdentityDocumentAiOutput({
    status: 'inconclusive',
    confidence: 0.1,
    flags: ['low_legibility'],
    details: ['La imagen está borrosa.'],
    summary: 'No se pudo leer.',
    documentReadable: false,
    extractedNumber: null,
    extractedName: null,
    numberMatches: null,
    nameMatches: null,
  }, {
    domain: 'identity',
    documentType: 'CEDULA',
    declaredNumber: 'V-12345678',
    declaredFullName: 'Nombre de Prueba',
  });
  assert.equal(result.assessment.status, 'pending_human_review');
  assert.equal(result.assessment.requiresHumanReview, true);
});

test('incomplete field comparison requires human review instead of a clean result', () => {
  const result = normalizeIdentityDocumentAiOutput({
    status: 'clear',
    confidence: 0.95,
    flags: [],
    details: [],
    summary: 'El documento es legible.',
    documentReadable: true,
    extractedNumber: null,
    extractedName: null,
    numberMatches: null,
    nameMatches: null,
  }, {
    domain: 'identity',
    documentType: 'CEDULA',
    declaredNumber: 'V-12345678',
  });
  assert.equal(result.numberMatches, null);
  assert.equal(result.assessment.status, 'pending_human_review');
});

test('a clear result requires legibility and explicit matching document fields', () => {
  const result = normalizeIdentityDocumentAiOutput({
    status: 'clear',
    confidence: 0.97,
    flags: [],
    details: [],
    summary: 'Documento legible y campos comparables coincidentes.',
    documentReadable: true,
    extractedNumber: 'V-12345678',
    extractedName: 'Nombre de Prueba',
    numberMatches: true,
    nameMatches: true,
  }, {
    domain: 'identity',
    documentType: 'CEDULA',
    declaredNumber: 'V-12345678',
    declaredFullName: 'Nombre de Prueba',
  });
  assert.equal(result.assessment.status, 'clear');
  assert.equal(result.assessment.finalDecisionAllowed, false);
});
