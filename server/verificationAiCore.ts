/**
 * Shared, fail-closed result contract for identity, fiscal, payment and delivery
 * evidence reviews. This module does not approve payments, release funds, or
 * make final identity decisions. It only classifies an AI assessment.
 */

export type VerificationDomain = 'identity' | 'fiscal' | 'payment' | 'delivery';
export type VerificationAiStatus = 'clear' | 'pending_human_review' | 'inconclusive';
export type VerificationAiProvider = 'gemini' | 'local' | 'unavailable' | 'unknown';

export interface VerificationAiAssessment {
  domain: VerificationDomain;
  status: VerificationAiStatus;
  provider: VerificationAiProvider;
  model: string | null;
  confidence: number;
  flags: string[];
  summary: string;
  details: string[];
  evaluatedAt: string;
  requiresHumanReview: boolean;
  finalDecisionAllowed: false;
  moneyReleaseAllowed: false;
}

export interface VerificationAssessmentContext {
  domain: VerificationDomain;
  provider?: VerificationAiProvider;
  model?: string | null;
  now?: Date;
}

const ALLOWED_DOMAINS = new Set<VerificationDomain>(['identity', 'fiscal', 'payment', 'delivery']);
const ALLOWED_PROVIDERS = new Set<VerificationAiProvider>(['gemini', 'local', 'unavailable', 'unknown']);
const MAX_FLAGS = 12;
const MAX_DETAILS = 8;
const MAX_TEXT = 320;

function cleanText(value: unknown, max = MAX_TEXT): string {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

function safeIsoDate(value: unknown, fallback: Date): string {
  if (typeof value === 'string' && Number.isFinite(Date.parse(value))) {
    return new Date(value).toISOString();
  }
  return fallback.toISOString();
}

function uniqueStrings(value: unknown, maxItems: number): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of value) {
    const text = cleanText(item, 96);
    if (!text) continue;
    const key = text.toLocaleLowerCase('en');
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(text);
    if (result.length >= maxItems) break;
  }
  return result;
}

function inconclusive(context: VerificationAssessmentContext, reason: string): VerificationAiAssessment {
  const now = context.now || new Date();
  return {
    domain: context.domain,
    status: 'inconclusive',
    provider: context.provider && ALLOWED_PROVIDERS.has(context.provider) ? context.provider : 'unavailable',
    model: cleanText(context.model, 80) || null,
    confidence: 0,
    flags: ['assessment_unavailable'],
    summary: cleanText(reason) || 'No fue posible completar la evaluación automática; requiere revisión humana.',
    details: [],
    evaluatedAt: now.toISOString(),
    requiresHumanReview: true,
    finalDecisionAllowed: false,
    moneyReleaseAllowed: false,
  };
}

/**
 * Validates untrusted model output and converts it to the common contract.
 * Any malformed/ambiguous response fails closed. A model can never set a final
 * approval/rejection or authorize a financial release.
 */
export function normalizeVerificationAiAssessment(
  raw: unknown,
  context: VerificationAssessmentContext,
): VerificationAiAssessment {
  const fallbackDate = context.now || new Date();
  if (!ALLOWED_DOMAINS.has(context.domain)) {
    return inconclusive({ ...context, domain: 'identity' }, 'Dominio de evaluación inválido.');
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return inconclusive(context, 'La evaluación automatizada devolvió una respuesta vacía o inválida.');
  }

  const value = raw as Record<string, unknown>;
  const confidence = typeof value.confidence === 'number' ? value.confidence : Number.NaN;
  const flags = uniqueStrings(value.flags, MAX_FLAGS);
  const details = uniqueStrings(value.details, MAX_DETAILS);
  const summary = cleanText(value.summary);
  const requestedStatus = value.status;
  const provider = context.provider && ALLOWED_PROVIDERS.has(context.provider)
    ? context.provider
    : 'unknown';

  if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1 || !summary) {
    return inconclusive(context, 'La respuesta automatizada no cumple el formato de evaluación requerido.');
  }

  // Any indicator, uncertainty, or non-clear model status is routed to a person.
  const suspicious = flags.length > 0 || details.length > 0 || requestedStatus === 'pending_human_review';
  const clear = requestedStatus === 'clear' && !suspicious && confidence >= 0.85;

  if (requestedStatus !== 'clear' && requestedStatus !== 'pending_human_review' && requestedStatus !== 'inconclusive') {
    return inconclusive(context, 'La evaluación automatizada devolvió un estado no reconocido.');
  }

  const status: VerificationAiStatus = clear ? 'clear' : 'pending_human_review';
  const normalizedFlags = flags.length ? flags : (clear ? [] : ['model_uncertainty']);
  return {
    domain: context.domain,
    status,
    provider,
    model: cleanText(context.model, 80) || null,
    confidence,
    flags: normalizedFlags,
    summary,
    details,
    evaluatedAt: safeIsoDate(value.evaluatedAt, fallbackDate),
    requiresHumanReview: status !== 'clear',
    finalDecisionAllowed: false,
    moneyReleaseAllowed: false,
  };
}

/** Safe fallback for timeouts, provider errors, invalid JSON or missing API keys. */
export function createInconclusiveVerificationAssessment(
  context: VerificationAssessmentContext,
  reason = 'La evaluación automática no está disponible; el caso queda pendiente de revisión humana.',
): VerificationAiAssessment {
  return inconclusive(context, reason);
}

/** Short admin-facing description; never includes raw document/payment values. */
export function buildVerificationReviewSummary(
  assessment: VerificationAiAssessment,
): string {
  const domainLabels: Record<VerificationDomain, string> = {
    identity: 'Identidad',
    fiscal: 'Documento fiscal',
    payment: 'Pago',
    delivery: 'Entrega',
  };
  const reason = cleanText(assessment.summary, 220) ||
    'La evaluación automática requiere revisión humana.';
  const flags = assessment.flags.slice(0, 4).join(', ');
  return flags
    ? `${domainLabels[assessment.domain]}: ${reason} Indicadores: ${flags}.`.slice(0, 500)
    : `${domainLabels[assessment.domain]}: ${reason}`.slice(0, 500);
}
