import {
  normalizeVerificationAiAssessment,
  type VerificationAiAssessment,
} from './verificationAiCore.ts';

export interface DeliveryProofAiInput {
  evidenceType: 'image' | 'video_frame';
}

export interface DeliveryProofAiOutput {
  assessment: VerificationAiAssessment;
  evidenceReadable: boolean;
  visibleSceneSummary: string;
  technicalIssues: string[];
}

function cleanText(value: unknown, max = 240): string {
  if (typeof value !== 'string') return '';
  return value
    .replace(/[<>\u0000-\u001f\u007f]/g, ' ')
    .replace(/\b[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}\b/g, '[correo oculto]')
    .replace(/\+?\d[\d\s().-]{5,}\d/g, '[número oculto]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

/** The model checks only evidence quality and visible technical inconsistencies, never delivery truth or identity. */
export function buildDeliveryProofAiPrompt(input: DeliveryProofAiInput): string {
  return [
    'Eres un asistente de control de calidad de evidencias de entrega de AlExpressVE.',
    'Revisa la imagen adjunta exclusivamente por legibilidad, encuadre, iluminación, obstrucciones y señales visuales concretas de edición o composición inconsistente.',
    'No determines si el pedido fue realmente entregado ni si la persona que aparece es el comprador o el receptor.',
    'No hagas reconocimiento facial, no compares rostros, no identifiques personas y no infieras edad, etnia, género ni otros atributos sensibles.',
    'No extraigas nombres, teléfonos, direcciones, matrículas ni otros datos personales visibles.',
    'No declares fraude ni afirmes que la imagen fue generada por IA. Describe únicamente anomalías observables y limitaciones.',
    'Una imagen clara no demuestra que el pedido fue entregado; Administración debe verificar manualmente la evidencia y el contexto.',
    'Si está borrosa, oscura, recortada, obstruida, no parece una evidencia de entrega o hay inconsistencias, usa pending_human_review.',
    'Si no puedes concluir, usa inconclusive. No uses clear como aprobación.',
    input.evidenceType === 'video_frame'
      ? 'La imagen es solo un fotograma representativo extraído del video; no has visto el video completo y no debes inferir acciones o secuencias.'
      : 'La imagen es una fotografía fija.',
    'Devuelve exclusivamente JSON: status (clear|pending_human_review|inconclusive), confidence (0..1), flags (string[]), details (string[]), summary (string), evidenceReadable (boolean), visibleSceneSummary (string).',
    'Mantén el resumen breve y no incluyas datos personales.',
  ].join('\\n');
}

export function normalizeDeliveryProofAiOutput(
  raw: unknown,
  input: DeliveryProofAiInput,
  now = new Date(),
): DeliveryProofAiOutput {
  const value = raw && typeof raw === 'object' && !Array.isArray(raw)
    ? raw as Record<string, unknown>
    : {};
  const evidenceReadable = value.evidenceReadable === true;
  const visibleSceneSummary = cleanText(value.visibleSceneSummary, 240);
  const safeValue = {
    ...value,
    summary: cleanText(value.summary, 400),
    flags: Array.isArray(value.flags) ? value.flags.map((item) => cleanText(item, 100)) : [],
    details: Array.isArray(value.details) ? value.details.map((item) => cleanText(item, 240)) : [],
  };
  const assessment = normalizeVerificationAiAssessment(safeValue, {
    domain: 'delivery',
    provider: 'gemini',
    model: 'gemini',
    now,
  });
  const flags = [...assessment.flags];
  if (!evidenceReadable && !flags.includes('delivery_evidence_unreadable')) flags.push('delivery_evidence_unreadable');
  if (input.evidenceType === 'video_frame' && !flags.includes('video_sampled_frame_only')) flags.push('video_sampled_frame_only');
  const details = assessment.details.slice(0, 7);
  if (input.evidenceType === 'video_frame') {
    details.push('La IA solo revisó un fotograma; Administración debe revisar el video completo.');
  }
  const safeClear = assessment.status === 'clear' && assessment.confidence >= 0.85 && evidenceReadable && Boolean(visibleSceneSummary) && input.evidenceType === 'image';
  const status = safeClear ? 'clear' : 'pending_human_review';
  const summary = safeClear
    ? 'La imagen parece técnicamente legible y no mostró anomalías visuales claras. Esto no confirma la entrega; requiere revisión humana.'
    : cleanText(assessment.summary, 400) || 'La evidencia requiere revisión humana por legibilidad, limitaciones o señales que deben comprobarse.';
  const normalized = normalizeVerificationAiAssessment({
    status,
    confidence: safeClear ? assessment.confidence : Math.min(assessment.confidence, 0.84),
    flags,
    details,
    summary,
  }, { domain: 'delivery', provider: 'gemini', model: 'gemini', now });
  normalized.requiresHumanReview = true;
  return {
    assessment: normalized,
    evidenceReadable,
    visibleSceneSummary,
    technicalIssues: flags.slice(0, 12),
  };
}
