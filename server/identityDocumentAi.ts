import {
  normalizeVerificationAiAssessment,
  type VerificationAiAssessment,
  type VerificationDomain,
} from './verificationAiCore.ts';

export interface IdentityDocumentAiInput {
  domain: VerificationDomain;
  documentType: 'CEDULA' | 'RIF';
  documentImage: { mimeType: string; data: string };
  declaredNumber: string;
  declaredFullName?: string;
  now?: Date;
}

export interface IdentityDocumentAiOutput {
  assessment: VerificationAiAssessment;
  documentReadable: boolean;
  extractedNumber: string | null;
  extractedName: string | null;
  numberMatches: boolean | null;
  nameMatches: boolean | null;
}

/**
 * Builds a constrained prompt for visual document review. It does not perform
 * face recognition, identify a person from biometrics, or assert SENIAT status.
 */
export function buildIdentityDocumentAiPrompt(input: Omit<IdentityDocumentAiInput, 'documentImage'>): string {
  return [
    'Eres un asistente de revisión documental de AlExpressVE.',
    'Analiza únicamente la imagen del documento suministrado y compara sus campos visibles con los datos declarados.',
    'No afirmes que consultaste SENIAT ni que el RIF está registrado o vigente.',
    'No identifiques personas por su rostro, no hagas reconocimiento facial y no infieras atributos sensibles.',
    'No concluyas fraude ni falsificación: describe solo señales observables y limitaciones.',
    'La ausencia de metadatos no es prueba de manipulación ni de generación por IA.',
    'Si hay texto ilegible, recortes, reflejos, inconsistencias visibles, campos que no coinciden o incertidumbre, usa pending_human_review.',
    'Usa clear solo si el documento es legible, los campos comparables coinciden y no observas indicadores sospechosos. Esto NO es una aprobación de identidad.',
    'Devuelve exclusivamente JSON con: status (clear|pending_human_review|inconclusive), confidence (0..1), flags (string[]), details (string[]), summary (string), documentReadable (boolean), extractedNumber (string|null), extractedName (string|null), numberMatches (boolean|null), nameMatches (boolean|null).',
    `Tipo documental: ${input.documentType}.`,
    `Número declarado: ${input.declaredNumber.slice(0, 40)}.`,
    `Nombre declarado: ${(input.declaredFullName || 'No proporcionado').slice(0, 120)}.`,
    `Dominio de evaluación: ${input.domain}.`,
    'No repitas el número completo ni datos personales en summary, flags o details. Enmascara cualquier identificador.',
  ].join('\n');
}

function safeString(value: unknown, max = 120): string | null {
  if (typeof value !== 'string') return null;
  const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  return cleaned ? cleaned.slice(0, max) : null;
}

/** Validates untrusted Gemini JSON and normalizes it through the shared fail-closed contract. */
export function normalizeIdentityDocumentAiOutput(
  raw: unknown,
  input: Omit<IdentityDocumentAiInput, 'documentImage'>,
): IdentityDocumentAiOutput {
  const value = raw && typeof raw === 'object' && !Array.isArray(raw)
    ? raw as Record<string, unknown>
    : {};
  const assessment = normalizeVerificationAiAssessment(value, {
    domain: input.domain,
    provider: 'gemini',
    now: input.now,
  });
  const extractedNumber = safeString(value.extractedNumber, 40);
  const extractedName = safeString(value.extractedName, 120);
  const documentReadable = value.documentReadable === true;
  const numberMatches = typeof value.numberMatches === 'boolean' ? value.numberMatches : null;
  const nameMatches = typeof value.nameMatches === 'boolean' ? value.nameMatches : null;

  // A mismatch is a review flag, never an automated rejection.
  const nameComparisonRequired = Boolean(input.declaredFullName?.trim());
  const incompleteComparison =
    numberMatches !== true || (nameComparisonRequired && nameMatches !== true);
  if (!documentReadable || incompleteComparison || numberMatches === false || nameMatches === false) {
    assessment.status = 'pending_human_review';
    assessment.requiresHumanReview = true;
    const flag = !documentReadable
      ? 'document_not_readable'
      : numberMatches === false || nameMatches === false
        ? 'document_field_mismatch'
        : 'document_comparison_incomplete';
    if (!assessment.flags.includes(flag)) assessment.flags.push(flag);
    assessment.summary = !documentReadable
      ? 'El documento no pudo leerse con suficiente claridad; requiere revisión humana.'
      : numberMatches === false || nameMatches === false
        ? 'Hay campos del documento que no coinciden con los datos declarados; requiere revisión humana.'
        : 'No fue posible comparar todos los campos necesarios; requiere revisión humana.';
  }
  return {
    assessment,
    documentReadable,
    extractedNumber,
    extractedName,
    numberMatches,
    nameMatches,
  };
}
