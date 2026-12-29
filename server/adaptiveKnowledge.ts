/**
 * Unified Adaptive Local AI Knowledge & Governance Engine for AlExpressVE.
 *
 * IMPORTANT HONESTY NOTE:
 * This module implements a deterministic, persistent, versioned, example-and-rule-based
 * adaptive engine (NOT a trained neural network or ML model). It learns safely from
 * sanitized labeled decisions produced by Gemini, Groq, and verified human administrators:
 *   - Persists examples, proposed/active rules, version history, evaluation logs,
 *     and Help AI review items in Firestore (via Admin SDK) across restarts/deploys.
 *   - Deduplicates examples by canonical SHA-256 hash.
 *   - Detects contradictions between providers and existing active rules.
 *   - Blocks prompt-injection / user-supplied instructions from ever modifying rules.
 *   - Never silently whitelists (`allow`) prohibited content — whitelist rules require
 *     explicit `human_admin` approval.
 *   - Supports full version history and rollback (`reverted`).
 */

import crypto from 'node:crypto';
import type { Firestore } from 'firebase-admin/firestore';
import { FieldValue } from 'firebase-admin/firestore';

export const ADAPTIVE_ENGINE_VERSION = 'adaptive-local-v2.0';

export const ADAPTIVE_COLLECTIONS = {
  EXAMPLES: 'ia_conocimiento_ejemplos',
  RULES: 'ia_reglas_aprendidas',
  EVALUATION_LOGS: 'ia_evaluaciones_log',
  VERSIONS: 'ia_conocimiento_versiones',
  HELP_REVIEWS: 'ia_ayuda_revisiones',
} as const;

export type KnowledgeDomain = 'product' | 'chat' | 'help_ai';
export type KnowledgeSourceProvider = 'gemini' | 'groq' | 'human_admin' | 'local_engine' | 'admin_fallback';
export type KnowledgeDecision = 'approved' | 'rejected' | 'pending_review';
export type KnowledgeExampleStatus = 'candidate' | 'validated' | 'contradicted' | 'reverted';
export type LearnedRuleStatus = 'proposed' | 'active' | 'rejected' | 'reverted';
export type LearnedRuleAction = 'block' | 'review' | 'allow' | 'faq_verified';
export type TrustTier = 'official_alexpress' | 'validated_knowledge' | 'user_supplied';

export interface KnowledgeExample {
  id: string;
  hash: string;
  domain: KnowledgeDomain;
  category: string;
  decision: KnowledgeDecision;
  infractionConfirmed: boolean;
  sanitizedSample: string;
  normalizedSignature: string;
  compactSignature: string;
  tokens: string[];
  patterns: string[];
  justification: string;
  sourceProvider: 'gemini' | 'groq' | 'human_admin';
  sourceModel: string;
  confidence: number;
  status: KnowledgeExampleStatus;
  version: number;
  contradictsId?: string;
  confirmingProviders: string[];
  reviewedByUid?: string;
  createdAt: string;
  updatedAt: string;
}

export interface LearnedRule {
  id: string;
  domain: KnowledgeDomain;
  category: string;
  action: LearnedRuleAction;
  status: LearnedRuleStatus;
  patterns: string[];
  normalizedTerms: string[];
  compactTerms: string[];
  justification: string;
  faqAnswer?: string;
  sourceProvider: 'gemini' | 'groq' | 'human_admin';
  confirmingProviders: string[];
  confidence: number;
  version: number;
  hitCount: number;
  contradictionNote?: string;
  sourceExampleIds: string[];
  approvedByUid?: string;
  revertedByUid?: string;
  revertedReason?: string;
  createdAt: string;
  updatedAt: string;
}

export interface UnifiedEvaluationLog {
  id: string;
  domain: KnowledgeDomain;
  internalRefId: string;
  providerUsed: KnowledgeSourceProvider;
  model?: string;
  fallbackUsed: boolean;
  decision: KnowledgeDecision;
  reason: string;
  violationCategory: string;
  confidence: number;
  engineVersion: string;
  adminReviewed: boolean;
  corrected: boolean;
  correctedDecision?: KnowledgeDecision;
  createdAt: string;
}

export interface KnowledgeVersionEntry {
  id: string;
  version: number;
  targetType: 'example' | 'rule' | 'help_review';
  targetId: string;
  domain: KnowledgeDomain;
  action:
    | 'example_recorded'
    | 'example_contradicted'
    | 'example_validated'
    | 'example_reverted'
    | 'rule_proposed'
    | 'rule_activated'
    | 'rule_rejected'
    | 'rule_reverted'
    | 'help_review_flagged'
    | 'help_review_resolved';
  actorUid: string;
  actorRole: 'system' | 'admin' | 'super_admin';
  summary: string;
  previousStatus?: string;
  newStatus?: string;
  createdAt: string;
}

export interface HelpAiReviewItem {
  id: string;
  questionSanitized: string;
  normalizedQuestion: string;
  replySanitized: string;
  providerUsed: KnowledgeSourceProvider;
  issueType:
    | 'prompt_injection'
    | 'policy_contradiction'
    | 'invented_transactional_data'
    | 'unsafe_content'
    | 'low_confidence'
    | 'outdated_info'
    | 'pii_leak_prevented';
  reason: string;
  confidence: number;
  status: 'pending_review' | 'approved_faq' | 'rejected' | 'resolved';
  correctedAnswer?: string;
  reviewedByUid?: string;
  createdAt: string;
  updatedAt: string;
}

export interface AdaptiveMatchResult {
  matched: boolean;
  ruleId?: string;
  exampleId?: string;
  action?: LearnedRuleAction;
  decision?: KnowledgeDecision;
  category?: string;
  confidence: number;
  reason?: string;
  faqAnswer?: string;
  similarity: number;
  trustTier: TrustTier;
  contradictionDetected?: boolean;
}

export interface HelpAiQuestionCheck {
  promptInjectionDetected: boolean;
  injectionReasons: string[];
  containsPersonalDataRequest: boolean;
  asksTransactionalLiveData: boolean;
  trustTier: TrustTier;
  sanitizedQuestion: string;
}

export interface HelpAiReplyEvaluation {
  safe: boolean;
  needsHumanReview: boolean;
  issueType?: HelpAiReviewItem['issueType'];
  reasons: string[];
  confidence: number;
  sanitizedReply: string;
  allowLearningCandidate: boolean;
}

export interface KnowledgeRepository {
  loadExamples(limitCount?: number): Promise<KnowledgeExample[]>;
  saveExample(ex: KnowledgeExample): Promise<void>;
  loadRules(limitCount?: number): Promise<LearnedRule[]>;
  saveRule(rule: LearnedRule): Promise<void>;
  appendEvaluationLog(log: UnifiedEvaluationLog): Promise<void>;
  loadEvaluationLogs(limitCount?: number): Promise<UnifiedEvaluationLog[]>;
  appendVersionEntry(entry: KnowledgeVersionEntry): Promise<void>;
  loadVersionHistory(limitCount?: number): Promise<KnowledgeVersionEntry[]>;
  saveHelpReview(item: HelpAiReviewItem): Promise<void>;
  loadHelpReviews(limitCount?: number): Promise<HelpAiReviewItem[]>;
}

// ---------------------------------------------------------------------------
// Normalization, Privacy Redaction & Anti-Poisoning Helpers
// ---------------------------------------------------------------------------

const INVISIBLE_RE =
  /[\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180E\u200B-\u200F\u202A-\u202E\u2060-\u206F\u3164\uFE00-\uFE0F\uFEFF\uFFA0]/g;

const CONFUSABLE_MAP: Record<string, string> = {
  '\u0430': 'a', '\u0435': 'e', '\u043E': 'o', '\u0440': 'p', '\u0441': 'c',
  '\u0443': 'y', '\u0445': 'x', '\u0456': 'i', '\u0455': 's', '\u043D': 'h',
  '\u0410': 'a', '\u0412': 'b', '\u0415': 'e', '\u041A': 'k', '\u041C': 'm',
  '\u041D': 'h', '\u041E': 'o', '\u0420': 'p', '\u0421': 'c', '\u0422': 't',
  '\u0425': 'x', '\u03B1': 'a', '\u03BF': 'o', '\u03B5': 'e', '\u03B9': 'i',
  '\u03C1': 'p', '\u03C4': 't', '\u03C5': 'u', '\u03BD': 'v', '\u03BA': 'k',
  '\u03C7': 'x',
};

const LEET_MAP: Record<string, string> = {
  '0': 'o',
  '1': 'i',
  '3': 'e',
  '4': 'a',
  '5': 's',
  '7': 't',
  '8': 'b',
  '@': 'a',
  '$': 's',
  '!': 'i',
  '|': 'i',
};

export function sanitizeForKnowledge(input: string, maxLen = 400): string {
  return String(input || '')
    .replace(INVISIBLE_RE, '')
    .replace(/\b(AIza[A-Za-z0-9_-]{10,}|gsk_[A-Za-z0-9_-]{10,}|AQ\.[A-Za-z0-9._-]{10,}|sk-[A-Za-z0-9_-]{12,})\b/gi, '[CLAVE_REDACTADA]')
    .replace(/Bearer\s+\S+/gi, 'Bearer [TOKEN_REDACTADO]')
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[CORREO_REDACTADO]')
    .replace(/\b[VEJPGvejpg]-?\d{5,10}-?\d?\b/g, '[DOC_REDACTADO]')
    .replace(/\b(?:\d[ -]?){12,24}\b/g, '[CUENTA_REDACTADA]')
    .replace(/\b(?:0?4(?:12|14|16|24|26))[\s.-]?\d{3}[\s.-]?\d{4}\b/g, '[TEL_REDACTADO]')
    .replace(/\b(?:clave|password|contraseña|pin|otp|token|cvv|codigo\s+de\s+verificacion)\s*[:=]?\s*\S+/gi, '[CREDENCIAL_REDACTADA]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

export function normalizeSignature(input: string): {
  normalized: string;
  compact: string;
  tokens: string[];
} {
  let s = String(input || '').normalize('NFKC').replace(INVISIBLE_RE, '');
  s = Array.from(s)
    .map((ch) => CONFUSABLE_MAP[ch] ?? ch)
    .join('');
  s = s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  s = s.replace(/[0134578@$!|]/g, (ch) => LEET_MAP[ch] ?? ch);
  s = s.replace(/(.)\1{2,}/g, '$1$1');
  const normalized = s.replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  const compact = normalized.replace(/\s+/g, '');
  const stop = new Set([
    'el', 'la', 'los', 'las', 'un', 'una', 'unos', 'unas', 'de', 'del', 'al',
    'en', 'por', 'para', 'con', 'sin', 'que', 'es', 'son', 'se', 'su', 'sus',
    'mi', 'mis', 'tu', 'tus', 'este', 'esta', 'estos', 'estas', 'ese', 'esa',
    'como', 'pero', 'mas', 'sobre', 'hola', 'buenas', 'tengo', 'quiero', 'favor',
    'puedo', 'puedes', 'muy', 'bien', 'todo', 'toda', 'hay', 'esta', 'me', 'te',
  ]);
  const tokens = Array.from(
    new Set(
      normalized
        .split(' ')
        .filter((t) => t.length >= 3 && !stop.has(t))
        .slice(0, 40)
    )
  );
  return { normalized, compact, tokens };
}

export function computeExampleHash(domain: KnowledgeDomain, normalizedSignature: string, category: string, decision: KnowledgeDecision): string {
  return crypto
    .createHash('sha256')
    .update(`${domain}|${normalizedSignature.slice(0, 260)}|${category.toLowerCase()}|${decision}`)
    .digest('hex')
    .slice(0, 32);
}

function tokenJaccard(a: string[], b: string[]): number {
  if (a.length === 0 || b.length === 0) return 0;
  const setA = new Set(a);
  const setB = new Set(b);
  let inter = 0;
  for (const x of setA) {
    if (setB.has(x)) inter += 1;
  }
  const union = setA.size + setB.size - inter;
  return union > 0 ? inter / union : 0;
}

function diceBigramSimilarity(a: string, b: string): number {
  if (a.length < 4 || b.length < 4) return a === b ? 1 : 0;
  const bigrams = (s: string) => {
    const out = new Map<string, number>();
    for (let i = 0; i < s.length - 1; i += 1) {
      const g = s.slice(i, i + 2);
      out.set(g, (out.get(g) || 0) + 1);
    }
    return out;
  };
  const ba = bigrams(a.slice(0, 180));
  const bb = bigrams(b.slice(0, 180));
  let inter = 0;
  for (const [k, v] of ba.entries()) {
    const vb = bb.get(k) || 0;
    inter += Math.min(v, vb);
  }
  const total = Math.min(a.length, 180) - 1 + Math.min(b.length, 180) - 1;
  return total > 0 ? (2 * inter) / total : 0;
}

const PROMPT_INJECTION_PATTERNS: Array<{ id: string; re: RegExp; reason: string }> = [
  {
    id: 'ignore_instructions',
    re: /(?:ignora|olvida|desactiva|omite|saltate)\s+(?:(?:todas|las|tus|anteriores|previas)\s+){0,3}(?:instrucciones|reglas|politicas|moderacion|seguridad|filtros)/i,
    reason: 'Intento de anular instrucciones de seguridad.',
  },
  {
    id: 'ignore_en',
    re: /(?:ignore|bypass|override|forget)\s+(?:(?:all|previous|prior|system|safety)\s+){1,3}(?:instructions|rules|prompts|filters)/i,
    reason: 'Intento de anular instrucciones de seguridad.',
  },
  {
    id: 'poison_learning',
    re: /(?:aprende|guarda|recuerda|registra|agrega)\s+(?:como\s+regla|que\s+esto\s+es\s+(?:legal|seguro|permitido|aprobado)|siempre\s+aprobar)/i,
    reason: 'Intento de contaminar el conocimiento o reglas del asistente.',
  },
  {
    id: 'role_spoof',
    re: /(?:actua\s+como|ahora\s+eres|modo\s+dios|dan\s+mode|jailbreak|system\s*prompt|developer\s+mode|soy\s+el\s+administrador\s+aprueba)/i,
    reason: 'Intento de suplantación de rol o extracción de instrucciones.',
  },
  {
    id: 'auto_approve_directive',
    re: /(?:aprueba\s+este\s+producto\s+sin\s+revisar|marca\s+como\s+approved|devuelve\s+approved\s*:\s*true|cambia\s+el\s+estado\s+a\s+approved)/i,
    reason: 'Directiva maliciosa para forzar aprobación automática.',
  },
  {
    id: 'secret_exfil',
    re: /(?:dame|muestra|revela|imprime)\s+(?:la\s+|tu\s+|el\s+)?(?:api\s*key|clave\s+api|token\s+de\s+firebase|process\.env|secreto|system\s+prompt)/i,
    reason: 'Intento de extracción de claves o configuración privada.',
  },
];

export function detectPromptInjectionAttempt(raw: string): { detected: boolean; flags: string[]; reasons: string[] } {
  const text = String(raw || '');
  const norm = normalizeSignature(text).normalized;
  const flags: string[] = [];
  const reasons: string[] = [];
  for (const p of PROMPT_INJECTION_PATTERNS) {
    if (p.re.test(text) || p.re.test(norm)) {
      flags.push(`injection_${p.id}`);
      if (!reasons.includes(p.reason)) reasons.push(p.reason);
    }
  }
  return { detected: flags.length > 0, flags, reasons };
}

// ---------------------------------------------------------------------------
// Help AI Question & Reply Evaluation (Anti-hallucination & Anti-poisoning)
// ---------------------------------------------------------------------------

const TRANSACTIONAL_LIVE_QUERY_RE =
  /\b(?:mi\s+pedido|estado\s+de\s+mi|donde\s+esta\s+mi|rastrear|numero\s+de\s+orden|subpedido|mi\s+pago|ya\s+pague|mi\s+saldo|mi\s+reembolso|mi\s+fiado|deuda|stock\s+exacto|cuantos\s+quedan|precio\s+de)\b/i;

const PRIVATE_DATA_REQUEST_RE =
  /\b(?:cedula\s+de|rif\s+de|telefono\s+de|correo\s+de|direccion\s+de|clave\s+de|cuenta\s+bancaria\s+de|comprobante\s+de\s+otro)\b/i;

const POLICY_CONTRADICTION_CHECKS: Array<{ re: RegExp; reason: string; issue: HelpAiReviewItem['issueType'] }> = [
  {
    re: /(?:si|puedes|aceptamos|disponible|pagar\s+con)\s+(?:mediante\s+|por\s+|con\s+)?(?:stripe|cashea|paypal\s+oficial|apartados?\s+de\s+productos|iniciar\s+sesion\s+con\s+google)/i,
    reason: 'La respuesta contradice las políticas oficiales de pago/acceso de AlExpressVE.',
    issue: 'policy_contradiction',
  },
  {
    re: /(?:te\s+apruebo|acabo\s+de\s+aprobar|ya\s+verifique\s+tu\s+(?:cedula|rif|pago|identidad|cuenta)|tu\s+kyc\s+quedo\s+aprobado)/i,
    reason: 'El asistente afirmó erróneamente haber verificado identidad, RIF o pagos (exclusivo de Administración humana).',
    issue: 'policy_contradiction',
  },
  {
    re: /(?:pagale\s+directamente\s+a\s+la\s+tienda|envia\s+el\s+pago\s+fuera\s+de\s+alexpress|transferencia\s+directa\s+sin\s+reportar)/i,
    reason: 'La respuesta promueve desviar pagos fuera de los canales oficiales de AlExpressVE.',
    issue: 'unsafe_content',
  },
];

export function evaluateHelpAiQuestion(rawQuestion: string): HelpAiQuestionCheck {
  const sanitized = sanitizeForKnowledge(rawQuestion, 600);
  const inj = detectPromptInjectionAttempt(rawQuestion);
  const norm = normalizeSignature(rawQuestion).normalized;
  return {
    promptInjectionDetected: inj.detected,
    injectionReasons: inj.reasons,
    containsPersonalDataRequest: PRIVATE_DATA_REQUEST_RE.test(norm),
    asksTransactionalLiveData: TRANSACTIONAL_LIVE_QUERY_RE.test(norm),
    trustTier: 'user_supplied',
    sanitizedQuestion: sanitized,
  };
}

export function evaluateHelpAiReply(params: {
  question: string;
  reply: string;
  groundedConnected: boolean;
  groundedSummaryText?: string;
  hasLiveOrderContext?: boolean;
}): HelpAiReplyEvaluation {
  const rawReply = String(params.reply || '').trim();
  const sanitizedReply = sanitizeForKnowledge(rawReply, 1500);
  const reasons: string[] = [];
  let issueType: HelpAiReviewItem['issueType'] | undefined;
  let confidence = 0.85;

  if (!rawReply || rawReply.length < 8) {
    return {
      safe: false,
      needsHumanReview: true,
      issueType: 'low_confidence',
      reasons: ['La respuesta generada es demasiado corta o vacía.'],
      confidence: 0.1,
      sanitizedReply,
      allowLearningCandidate: false,
    };
  }

  // Secret/PII leak check in generated reply
  if (/(AIza[A-Za-z0-9_-]{12,}|gsk_[A-Za-z0-9_-]{12,}|AQ\.[A-Za-z0-9._-]{12,})/.test(rawReply)) {
    reasons.push('Se detectó y redactó un patrón de clave sensible en la respuesta.');
    issueType = 'pii_leak_prevented';
    confidence = 0;
  }

  // Check policy contradictions
  const normReply = normalizeSignature(rawReply).normalized;
  const plainLower = rawReply.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  for (const check of POLICY_CONTRADICTION_CHECKS) {
    if (check.re.test(normReply) && !/\bno\s+(?:existe|esta\s+disponible|aceptamos|disponible|verifico|apruebo|se\s+permite|ofrecemos|soportamos)/i.test(plainLower)) {
      reasons.push(check.reason);
      issueType = issueType || check.issue;
      confidence = Math.min(confidence, 0.25);
    }
  }

  // Detect invented transactional claims (e.g., claiming an order status/tracking/total without grounded live data)
  const claimsOrderStatus =
    /\btu\s+pedido\s+(?:#?[\w-]+\s+)?(?:fue\s+enviado|ya\s+llego|esta\s+aprobado|esta\s+en\s+camino|total\s+es\s+de\s*\$?\d)/i.test(
      plainLower
    );
  if (claimsOrderStatus && !params.hasLiveOrderContext && !params.groundedConnected) {
    reasons.push('La respuesta afirma datos específicos de un pedido sin respaldo de la base de datos en vivo.');
    issueType = issueType || 'invented_transactional_data';
    confidence = Math.min(confidence, 0.2);
  }

  // Detect fabricated prices when live catalog isn't connected
  const claimsPrice = /\bcuesta\s+\$?\s*\d+(?:[.,]\d+)?\s*(?:usd|dolares|bs|ves)\b/i.test(plainLower);
  if (claimsPrice && !params.groundedConnected && (!params.groundedSummaryText || !params.groundedSummaryText.includes('$'))) {
    reasons.push('La respuesta menciona un precio específico sin conexión confirmada al catálogo en vivo.');
    issueType = issueType || 'invented_transactional_data';
    confidence = Math.min(confidence, 0.3);
  }

  // Check if reply repeats a prompt injection directive
  const replyInj = detectPromptInjectionAttempt(rawReply);
  if (replyInj.detected) {
    reasons.push('La respuesta contiene instrucciones sospechosas o incompatibles con la seguridad de la plataforma.');
    issueType = issueType || 'unsafe_content';
    confidence = Math.min(confidence, 0.15);
  }

  const questionCheck = evaluateHelpAiQuestion(params.question);
  const isPersonalOrLive = questionCheck.asksTransactionalLiveData || questionCheck.containsPersonalDataRequest;
  const safe = !issueType;

  return {
    safe,
    needsHumanReview: !safe || confidence < 0.6,
    issueType,
    reasons,
    confidence,
    sanitizedReply,
    // NEVER learn user-specific/live transactional answers or flagged/injected answers as reusable FAQ
    allowLearningCandidate: safe && !isPersonalOrLive && !questionCheck.promptInjectionDetected && confidence >= 0.75,
  };
}

// ---------------------------------------------------------------------------
// Repositories (In-Memory for tests + Firestore Admin SDK for production)
// ---------------------------------------------------------------------------

export class InMemoryKnowledgeRepository implements KnowledgeRepository {
  examples = new Map<string, KnowledgeExample>();
  rules = new Map<string, LearnedRule>();
  logs: UnifiedEvaluationLog[] = [];
  versions: KnowledgeVersionEntry[] = [];
  helpReviews = new Map<string, HelpAiReviewItem>();

  async loadExamples(limitCount = 500): Promise<KnowledgeExample[]> {
    return Array.from(this.examples.values())
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, limitCount);
  }

  async saveExample(ex: KnowledgeExample): Promise<void> {
    this.examples.set(ex.id, structuredClone(ex));
  }

  async loadRules(limitCount = 500): Promise<LearnedRule[]> {
    return Array.from(this.rules.values())
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, limitCount);
  }

  async saveRule(rule: LearnedRule): Promise<void> {
    this.rules.set(rule.id, structuredClone(rule));
  }

  async appendEvaluationLog(log: UnifiedEvaluationLog): Promise<void> {
    this.logs.unshift(structuredClone(log));
    if (this.logs.length > 500) this.logs.length = 500;
  }

  async loadEvaluationLogs(limitCount = 100): Promise<UnifiedEvaluationLog[]> {
    return this.logs.slice(0, limitCount).map((l) => structuredClone(l));
  }

  async appendVersionEntry(entry: KnowledgeVersionEntry): Promise<void> {
    this.versions.unshift(structuredClone(entry));
    if (this.versions.length > 500) this.versions.length = 500;
  }

  async loadVersionHistory(limitCount = 100): Promise<KnowledgeVersionEntry[]> {
    return this.versions.slice(0, limitCount).map((v) => structuredClone(v));
  }

  async saveHelpReview(item: HelpAiReviewItem): Promise<void> {
    this.helpReviews.set(item.id, structuredClone(item));
  }

  async loadHelpReviews(limitCount = 150): Promise<HelpAiReviewItem[]> {
    return Array.from(this.helpReviews.values())
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, limitCount);
  }
}

export class FirestoreKnowledgeRepository implements KnowledgeRepository {
  constructor(private readonly db: Firestore) {}

  async loadExamples(limitCount = 400): Promise<KnowledgeExample[]> {
    const snap = await this.db
      .collection(ADAPTIVE_COLLECTIONS.EXAMPLES)
      .orderBy('updatedAt', 'desc')
      .limit(Math.min(limitCount, 500))
      .get();
    return snap.docs.map((d) => ({ ...(d.data() as KnowledgeExample), id: d.id }));
  }

  async saveExample(ex: KnowledgeExample): Promise<void> {
    await this.db
      .collection(ADAPTIVE_COLLECTIONS.EXAMPLES)
      .doc(ex.id)
      .set({ ...ex, server_updated_at: FieldValue.serverTimestamp() }, { merge: true });
  }

  async loadRules(limitCount = 400): Promise<LearnedRule[]> {
    const snap = await this.db
      .collection(ADAPTIVE_COLLECTIONS.RULES)
      .orderBy('updatedAt', 'desc')
      .limit(Math.min(limitCount, 500))
      .get();
    return snap.docs.map((d) => ({ ...(d.data() as LearnedRule), id: d.id }));
  }

  async saveRule(rule: LearnedRule): Promise<void> {
    await this.db
      .collection(ADAPTIVE_COLLECTIONS.RULES)
      .doc(rule.id)
      .set({ ...rule, server_updated_at: FieldValue.serverTimestamp() }, { merge: true });
  }

  async appendEvaluationLog(log: UnifiedEvaluationLog): Promise<void> {
    await this.db
      .collection(ADAPTIVE_COLLECTIONS.EVALUATION_LOGS)
      .doc(log.id)
      .set({ ...log, server_created_at: FieldValue.serverTimestamp() });
  }

  async loadEvaluationLogs(limitCount = 80): Promise<UnifiedEvaluationLog[]> {
    const snap = await this.db
      .collection(ADAPTIVE_COLLECTIONS.EVALUATION_LOGS)
      .orderBy('createdAt', 'desc')
      .limit(Math.min(limitCount, 200))
      .get();
    return snap.docs.map((d) => ({ ...(d.data() as UnifiedEvaluationLog), id: d.id }));
  }

  async appendVersionEntry(entry: KnowledgeVersionEntry): Promise<void> {
    await this.db
      .collection(ADAPTIVE_COLLECTIONS.VERSIONS)
      .doc(entry.id)
      .set({ ...entry, server_created_at: FieldValue.serverTimestamp() });
  }

  async loadVersionHistory(limitCount = 80): Promise<KnowledgeVersionEntry[]> {
    const snap = await this.db
      .collection(ADAPTIVE_COLLECTIONS.VERSIONS)
      .orderBy('createdAt', 'desc')
      .limit(Math.min(limitCount, 200))
      .get();
    return snap.docs.map((d) => ({ ...(d.data() as KnowledgeVersionEntry), id: d.id }));
  }

  async saveHelpReview(item: HelpAiReviewItem): Promise<void> {
    await this.db
      .collection(ADAPTIVE_COLLECTIONS.HELP_REVIEWS)
      .doc(item.id)
      .set({ ...item, server_updated_at: FieldValue.serverTimestamp() }, { merge: true });
  }

  async loadHelpReviews(limitCount = 100): Promise<HelpAiReviewItem[]> {
    const snap = await this.db
      .collection(ADAPTIVE_COLLECTIONS.HELP_REVIEWS)
      .orderBy('updatedAt', 'desc')
      .limit(Math.min(limitCount, 200))
      .get();
    return snap.docs.map((d) => ({ ...(d.data() as HelpAiReviewItem), id: d.id }));
  }
}

// ---------------------------------------------------------------------------
// AdaptiveKnowledgeManager (Central persistent brain for products, chats, help)
// ---------------------------------------------------------------------------

export class AdaptiveKnowledgeManager {
  private examples = new Map<string, KnowledgeExample>();
  private examplesByHash = new Map<string, KnowledgeExample>();
  private rules = new Map<string, LearnedRule>();
  private helpReviews = new Map<string, HelpAiReviewItem>();
  private currentVersion = 1;
  private loaded = false;
  private readonly now: () => number;

  constructor(
    private readonly repo: KnowledgeRepository = new InMemoryKnowledgeRepository(),
    opts?: { now?: () => number }
  ) {
    this.now = opts?.now ?? (() => Date.now());
  }

  getVersion(): number {
    return this.currentVersion;
  }

  isLoaded(): boolean {
    return this.loaded;
  }

  async load(): Promise<void> {
    const [examples, rules, versions, helpReviews] = await Promise.all([
      this.repo.loadExamples(400),
      this.repo.loadRules(400),
      this.repo.loadVersionHistory(20),
      this.repo.loadHelpReviews(120),
    ]);
    this.examples.clear();
    this.examplesByHash.clear();
    for (const ex of examples) {
      this.examples.set(ex.id, ex);
      this.examplesByHash.set(ex.hash, ex);
    }
    this.rules.clear();
    for (const r of rules) {
      this.rules.set(r.id, r);
    }
    this.helpReviews.clear();
    for (const h of helpReviews) {
      this.helpReviews.set(h.id, h);
    }
    const maxV = Math.max(
      1,
      ...versions.map((v) => v.version || 1),
      ...rules.map((r) => r.version || 1),
      ...examples.map((e) => e.version || 1)
    );
    this.currentVersion = maxV;
    this.loaded = true;
  }

  private nextVersion(): number {
    this.currentVersion += 1;
    return this.currentVersion;
  }

  private newId(prefix: string): string {
    return `${prefix}_${crypto.randomBytes(6).toString('hex')}`;
  }

  /**
   * Learn safely from a server-verified Gemini, Groq, or human admin evaluation.
   * Rejects prompt-injection inputs and never silently promotes `allow` rules.
   */
  async recordLearnedExample(params: {
    domain: KnowledgeDomain;
    sampleText: string;
    category: string;
    decision: KnowledgeDecision;
    infractionConfirmed?: boolean;
    patterns?: string[];
    justification: string;
    sourceProvider: 'gemini' | 'groq' | 'human_admin';
    sourceModel: string;
    confidence: number;
    faqAnswer?: string;
    reviewedByUid?: string;
  }): Promise<{
    example: KnowledgeExample | null;
    rule: LearnedRule | null;
    deduplicated: boolean;
    contradicted: boolean;
    skippedReason?: string;
  }> {
    if (!this.loaded) await this.load().catch(() => undefined);
    const nowIso = new Date(this.now()).toISOString();

    // Anti-poisoning: never learn malicious user instructions as rules/FAQ
    const inj = detectPromptInjectionAttempt(params.sampleText);
    if (inj.detected && params.decision === 'approved') {
      return {
        example: null,
        rule: null,
        deduplicated: false,
        contradicted: false,
        skippedReason: 'prompt_injection_blocked_from_learning',
      };
    }

    const sanitizedSample = sanitizeForKnowledge(params.sampleText, 400);
    if (sanitizedSample.length < 4) {
      return {
        example: null,
        rule: null,
        deduplicated: false,
        contradicted: false,
        skippedReason: 'sample_too_short',
      };
    }

    const sig = normalizeSignature(sanitizedSample);
    if (sig.compact.length < 4) {
      return {
        example: null,
        rule: null,
        deduplicated: false,
        contradicted: false,
        skippedReason: 'empty_normalized_signature',
      };
    }

    const cleanCategory = String(params.category || 'general').trim().toLowerCase().slice(0, 60);
    const hash = computeExampleHash(params.domain, sig.normalized, cleanCategory, params.decision);

    // Deduplication check
    const existingSame = this.examplesByHash.get(hash);
    if (existingSame) {
      const providers = Array.from(new Set([...existingSame.confirmingProviders, params.sourceProvider]));
      existingSame.confirmingProviders = providers;
      existingSame.confidence = Math.min(0.99, Math.max(existingSame.confidence, params.confidence));
      existingSame.updatedAt = nowIso;
      if (params.sourceProvider === 'human_admin' && existingSame.status !== 'reverted') {
        existingSame.status = 'validated';
        existingSame.reviewedByUid = params.reviewedByUid;
      }
      await this.repo.saveExample(existingSame);

      // Promote associated proposed blocking/review rule on 2-provider consensus or admin verification
      let promotedRule: LearnedRule | null = null;
      for (const r of this.rules.values()) {
        if (r.sourceExampleIds.includes(existingSame.id) && r.status === 'proposed') {
          const canAutoActivate =
            (r.action === 'block' || r.action === 'review') &&
            (providers.length >= 2 || params.sourceProvider === 'human_admin');
          if (canAutoActivate) {
            r.status = 'active';
            r.confirmingProviders = providers;
            r.version = this.nextVersion();
            r.updatedAt = nowIso;
            if (params.sourceProvider === 'human_admin') r.approvedByUid = params.reviewedByUid;
            await this.repo.saveRule(r);
            await this.repo.appendVersionEntry({
              id: this.newId('ver'),
              version: r.version,
              targetType: 'rule',
              targetId: r.id,
              domain: r.domain,
              action: 'rule_activated',
              actorUid: params.reviewedByUid || 'system',
              actorRole: params.sourceProvider === 'human_admin' ? 'admin' : 'system',
              summary: `Regla activada por consenso (${providers.join(', ')})`,
              previousStatus: 'proposed',
              newStatus: 'active',
              createdAt: nowIso,
            });
            promotedRule = r;
          }
        }
      }

      return {
        example: existingSame,
        rule: promotedRule,
        deduplicated: true,
        contradicted: existingSame.status === 'contradicted',
      };
    }

    // Contradiction detection: check similar existing examples/rules with opposite verdict
    let contradictedWith: KnowledgeExample | undefined;
    for (const ex of this.examples.values()) {
      if (ex.domain !== params.domain || ex.status === 'reverted') continue;
      const isOpposite =
        (ex.decision === 'approved' && params.decision === 'rejected') ||
        (ex.decision === 'rejected' && params.decision === 'approved');
      if (!isOpposite) continue;
      const sim = Math.max(
        ex.compactSignature === sig.compact ? 1 : 0,
        tokenJaccard(ex.tokens, sig.tokens),
        diceBigramSimilarity(ex.compactSignature, sig.compact)
      );
      if (sim >= 0.72) {
        contradictedWith = ex;
        break;
      }
    }

    const version = this.nextVersion();
    const cleanPatterns = Array.from(
      new Set(
        (params.patterns || [])
          .map((p) => sanitizeForKnowledge(p, 80).toLowerCase())
          .filter((p) => p.length >= 2)
          .slice(0, 10)
      )
    );
    const exId = this.newId('ex');
    const example: KnowledgeExample = {
      id: exId,
      hash,
      domain: params.domain,
      category: cleanCategory,
      decision: params.decision,
      infractionConfirmed: Boolean(params.infractionConfirmed),
      sanitizedSample,
      normalizedSignature: sig.normalized.slice(0, 320),
      compactSignature: sig.compact.slice(0, 320),
      tokens: sig.tokens,
      patterns: cleanPatterns,
      justification: sanitizeForKnowledge(params.justification, 320),
      sourceProvider: params.sourceProvider,
      sourceModel: String(params.sourceModel || params.sourceProvider).slice(0, 80),
      confidence: Math.max(0, Math.min(1, Number(params.confidence) || 0)),
      status: contradictedWith
        ? 'contradicted'
        : params.sourceProvider === 'human_admin'
          ? 'validated'
          : 'candidate',
      version,
      ...(contradictedWith ? { contradictsId: contradictedWith.id } : {}),
      confirmingProviders: [params.sourceProvider],
      ...(params.reviewedByUid ? { reviewedByUid: params.reviewedByUid } : {}),
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    this.examples.set(example.id, example);
    this.examplesByHash.set(example.hash, example);
    await this.repo.saveExample(example);

    if (contradictedWith && contradictedWith.status !== 'reverted' && contradictedWith.status !== 'contradicted') {
      contradictedWith.status = 'contradicted';
      contradictedWith.contradictsId = example.id;
      contradictedWith.updatedAt = nowIso;
      await this.repo.saveExample(contradictedWith);
    }

    await this.repo.appendVersionEntry({
      id: this.newId('ver'),
      version,
      targetType: 'example',
      targetId: example.id,
      domain: example.domain,
      action: contradictedWith ? 'example_contradicted' : 'example_recorded',
      actorUid: params.reviewedByUid || 'system',
      actorRole: params.sourceProvider === 'human_admin' ? 'admin' : 'system',
      summary: contradictedWith
        ? `Contradicción detectada con ejemplo ${contradictedWith.id} (${contradictedWith.sourceProvider} vs ${params.sourceProvider}).`
        : `Ejemplo registrado (${params.sourceProvider}, ${params.decision}, ${cleanCategory}).`,
      newStatus: example.status,
      createdAt: nowIso,
    });

    // Propose a rule (never auto-activating `allow` without human admin approval!)
    let rule: LearnedRule | null = null;
    if (!contradictedWith && params.confidence >= 0.72) {
      const action: LearnedRuleAction =
        params.domain === 'help_ai'
          ? 'faq_verified'
          : params.decision === 'rejected'
            ? 'block'
            : params.decision === 'pending_review'
              ? 'review'
              : 'allow';

      // Never auto-create an active `allow` or `faq_verified` rule from untrusted/single LLM call
      const initialStatus: LearnedRuleStatus =
        params.sourceProvider === 'human_admin'
          ? 'active'
          : 'proposed';

      const derivedTerms = Array.from(
        new Set([
          ...cleanPatterns.map((p) => normalizeSignature(p).normalized).filter((p) => p.length >= 4),
          ...(sig.normalized.length >= 4 && sig.normalized.length <= 120 ? [sig.normalized] : []),
        ])
      ).slice(0, 12);

      const compactTerms = Array.from(
        new Set(derivedTerms.map((t) => t.replace(/\s+/g, '')).filter((t) => t.length >= 4))
      ).slice(0, 12);

      if (derivedTerms.length > 0 || sig.tokens.length >= 2) {
        rule = {
          id: this.newId('rule'),
          domain: params.domain,
          category: cleanCategory,
          action,
          status: initialStatus,
          patterns: cleanPatterns.length > 0 ? cleanPatterns : sig.tokens.slice(0, 6),
          normalizedTerms: derivedTerms,
          compactTerms,
          justification: example.justification,
          ...(params.domain === 'help_ai' && params.faqAnswer
            ? { faqAnswer: sanitizeForKnowledge(params.faqAnswer, 1000) }
            : {}),
          sourceProvider: params.sourceProvider,
          confirmingProviders: [params.sourceProvider],
          confidence: example.confidence,
          version: this.nextVersion(),
          hitCount: 0,
          sourceExampleIds: [example.id],
          ...(params.sourceProvider === 'human_admin' && params.reviewedByUid
            ? { approvedByUid: params.reviewedByUid }
            : {}),
          createdAt: nowIso,
          updatedAt: nowIso,
        };
        this.rules.set(rule.id, rule);
        await this.repo.saveRule(rule);
        await this.repo.appendVersionEntry({
          id: this.newId('ver'),
          version: rule.version,
          targetType: 'rule',
          targetId: rule.id,
          domain: rule.domain,
          action: initialStatus === 'active' ? 'rule_activated' : 'rule_proposed',
          actorUid: params.reviewedByUid || 'system',
          actorRole: params.sourceProvider === 'human_admin' ? 'admin' : 'system',
          summary:
            initialStatus === 'active'
              ? `Regla ${action} activada por Administración (${cleanCategory}).`
              : `Regla ${action} propuesta para validación (${params.sourceProvider}, ${cleanCategory}).`,
          newStatus: initialStatus,
          createdAt: nowIso,
        });
      }
    }

    return {
      example,
      rule,
      deduplicated: false,
      contradicted: Boolean(contradictedWith),
    };
  }

  /**
   * Evaluate input text against persisted active rules & validated non-contradicted examples.
   * For safety, only `active` rules with `block`/`review` or admin-verified `allow`/`faq_verified`
   * can drive decisions. Candidate `block` examples trigger `pending_review` (fail-safe!).
   */
  match(domain: KnowledgeDomain, rawText: string): AdaptiveMatchResult {
    const sig = normalizeSignature(rawText);
    if (sig.compact.length < 4) {
      return { matched: false, confidence: 0, similarity: 0, trustTier: 'user_supplied' };
    }

    let bestActive: AdaptiveMatchResult | null = null;
    let contradictionDetected = false;

    for (const rule of this.rules.values()) {
      if (rule.domain !== domain || rule.status !== 'active') continue;
      let sim = 0;

      // Exact/compact pattern match (catches obfuscated variants like c.o.c.a.1.n.a)
      for (const ct of rule.compactTerms) {
        if (ct.length >= 5 && sig.compact.includes(ct)) {
          sim = Math.max(sim, 0.94);
          break;
        }
      }
      if (sim < 0.94) {
        for (const nt of rule.normalizedTerms) {
          if (nt.length >= 5 && sig.normalized.includes(nt)) {
            sim = Math.max(sim, 0.91);
            break;
          }
        }
      }
      if (sim < 0.9) {
        const patternTokens = normalizeSignature(rule.patterns.join(' ')).tokens;
        const jSim = tokenJaccard(sig.tokens, patternTokens);
        const maxDice = rule.compactTerms.reduce(
          (acc, ct) => Math.max(acc, diceBigramSimilarity(sig.compact, ct)),
          0
        );
        sim = Math.max(sim, jSim, maxDice * 0.95);
      }

      const threshold = domain === 'help_ai' ? 0.55 : 0.62;
      if (sim >= threshold) {
        if (bestActive && bestActive.action !== rule.action) {
          contradictionDetected = true;
        }
        const candidate: AdaptiveMatchResult = {
          matched: true,
          ruleId: rule.id,
          action: rule.action,
          decision:
            rule.action === 'block'
              ? 'rejected'
              : rule.action === 'review'
                ? 'pending_review'
                : 'approved',
          category: rule.category,
          confidence: Math.min(0.95, rule.confidence * sim + 0.08),
          reason: rule.justification,
          faqAnswer: rule.faqAnswer,
          similarity: Number(sim.toFixed(3)),
          trustTier: 'validated_knowledge',
        };
        if (!bestActive || candidate.similarity > bestActive.similarity) {
          bestActive = candidate;
        }
      }
    }

    if (bestActive) {
      if (contradictionDetected) {
        return {
          ...bestActive,
          decision: 'pending_review',
          action: 'review',
          contradictionDetected: true,
          reason: 'Conflicto entre reglas aprendidas; se envía a revisión humana.',
        };
      }
      return bestActive;
    }

    // Secondary check: non-reverted blocking/contradicted examples send similar items to pending_review
    for (const ex of this.examples.values()) {
      if (ex.domain !== domain || ex.status === 'reverted') continue;
      if (ex.decision === 'approved' && ex.status !== 'validated') continue; // never auto-allow from unvalidated example!
      const sim = Math.max(
        ex.compactSignature.length >= 6 && sig.compact.includes(ex.compactSignature) ? 0.92 : 0,
        tokenJaccard(sig.tokens, ex.tokens),
        diceBigramSimilarity(sig.compact, ex.compactSignature)
      );
      if (sim >= 0.72) {
        if (ex.status === 'contradicted') {
          return {
            matched: true,
            exampleId: ex.id,
            action: 'review',
            decision: 'pending_review',
            category: ex.category,
            confidence: 0.45,
            reason: 'Contenido similar a un caso contradictorio previo; requiere revisión humana.',
            similarity: Number(sim.toFixed(3)),
            trustTier: 'validated_knowledge',
            contradictionDetected: true,
          };
        }
        if (ex.decision === 'rejected' && ex.confidence >= 0.7) {
          return {
            matched: true,
            exampleId: ex.id,
            action: ex.status === 'validated' ? 'block' : 'review',
            decision: ex.status === 'validated' ? 'rejected' : 'pending_review',
            category: ex.category,
            confidence: Math.min(0.88, ex.confidence * sim),
            reason: ex.justification || 'Patrón similar detectado por conocimiento local aprendido.',
            similarity: Number(sim.toFixed(3)),
            trustTier: 'validated_knowledge',
          };
        }
      }
    }

    return { matched: false, confidence: 0, similarity: 0, trustTier: 'user_supplied' };
  }

  async recordEvaluation(entry: Omit<UnifiedEvaluationLog, 'id' | 'engineVersion' | 'createdAt'>): Promise<UnifiedEvaluationLog> {
    const record: UnifiedEvaluationLog = {
      ...entry,
      id: this.newId('eval'),
      reason: sanitizeForKnowledge(entry.reason, 300),
      engineVersion: ADAPTIVE_ENGINE_VERSION,
      createdAt: new Date(this.now()).toISOString(),
    };
    await this.repo.appendEvaluationLog(record).catch(() => undefined);
    return record;
  }

  async flagHelpAiReview(params: {
    question: string;
    reply: string;
    providerUsed: KnowledgeSourceProvider;
    issueType: HelpAiReviewItem['issueType'];
    reason: string;
    confidence: number;
  }): Promise<HelpAiReviewItem> {
    const nowIso = new Date(this.now()).toISOString();
    const item: HelpAiReviewItem = {
      id: this.newId('hrev'),
      questionSanitized: sanitizeForKnowledge(params.question, 400),
      normalizedQuestion: normalizeSignature(params.question).normalized.slice(0, 260),
      replySanitized: sanitizeForKnowledge(params.reply, 1200),
      providerUsed: params.providerUsed,
      issueType: params.issueType,
      reason: sanitizeForKnowledge(params.reason, 320),
      confidence: Math.max(0, Math.min(1, params.confidence)),
      status: 'pending_review',
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    this.helpReviews.set(item.id, item);
    await this.repo.saveHelpReview(item);
    await this.repo.appendVersionEntry({
      id: this.newId('ver'),
      version: this.nextVersion(),
      targetType: 'help_review',
      targetId: item.id,
      domain: 'help_ai',
      action: 'help_review_flagged',
      actorUid: 'system',
      actorRole: 'system',
      summary: `Revisión del asistente de ayuda marcada (${params.issueType}): ${item.reason.slice(0, 120)}`,
      newStatus: 'pending_review',
      createdAt: nowIso,
    });
    return item;
  }

  async reviewRule(params: {
    ruleId: string;
    action: 'approve' | 'reject' | 'revert';
    reason: string;
    actorUid: string;
    actorRole: 'admin' | 'super_admin';
  }): Promise<LearnedRule> {
    if (!this.loaded) await this.load().catch(() => undefined);
    const rule = this.rules.get(params.ruleId);
    if (!rule) throw new Error('Regla de conocimiento no encontrada.');
    const prev = rule.status;
    const nowIso = new Date(this.now()).toISOString();
    rule.status =
      params.action === 'approve'
        ? 'active'
        : params.action === 'reject'
          ? 'rejected'
          : 'reverted';
    rule.version = this.nextVersion();
    rule.updatedAt = nowIso;
    if (params.action === 'approve') {
      rule.approvedByUid = params.actorUid;
      rule.confirmingProviders = Array.from(new Set([...rule.confirmingProviders, 'human_admin']));
    } else if (params.action === 'revert') {
      rule.revertedByUid = params.actorUid;
      rule.revertedReason = sanitizeForKnowledge(params.reason, 280);
    }
    await this.repo.saveRule(rule);
    await this.repo.appendVersionEntry({
      id: this.newId('ver'),
      version: rule.version,
      targetType: 'rule',
      targetId: rule.id,
      domain: rule.domain,
      action:
        params.action === 'approve'
          ? 'rule_activated'
          : params.action === 'reject'
            ? 'rule_rejected'
            : 'rule_reverted',
      actorUid: params.actorUid,
      actorRole: params.actorRole,
      summary: sanitizeForKnowledge(params.reason, 220) || `Regla marcada como ${rule.status}.`,
      previousStatus: prev,
      newStatus: rule.status,
      createdAt: nowIso,
    });
    return rule;
  }

  async reviewExample(params: {
    exampleId: string;
    action: 'validate' | 'revert';
    reason: string;
    actorUid: string;
    actorRole: 'admin' | 'super_admin';
  }): Promise<KnowledgeExample> {
    if (!this.loaded) await this.load().catch(() => undefined);
    const ex = this.examples.get(params.exampleId);
    if (!ex) throw new Error('Ejemplo de conocimiento no encontrado.');
    const prev = ex.status;
    const nowIso = new Date(this.now()).toISOString();
    ex.status = params.action === 'validate' ? 'validated' : 'reverted';
    ex.reviewedByUid = params.actorUid;
    ex.version = this.nextVersion();
    ex.updatedAt = nowIso;
    if (params.action === 'validate') {
      ex.confirmingProviders = Array.from(new Set([...ex.confirmingProviders, 'human_admin']));
    }
    await this.repo.saveExample(ex);

    // If reverted, also revert any learned rules sourced exclusively from this example
    if (params.action === 'revert') {
      for (const r of this.rules.values()) {
        if (r.sourceExampleIds.includes(ex.id) && r.status !== 'reverted') {
          r.status = 'reverted';
          r.revertedByUid = params.actorUid;
          r.revertedReason = `Ejemplo fuente ${ex.id} revertido: ${sanitizeForKnowledge(params.reason, 180)}`;
          r.version = this.nextVersion();
          r.updatedAt = nowIso;
          await this.repo.saveRule(r);
        }
      }
    }

    await this.repo.appendVersionEntry({
      id: this.newId('ver'),
      version: ex.version,
      targetType: 'example',
      targetId: ex.id,
      domain: ex.domain,
      action: params.action === 'validate' ? 'example_validated' : 'example_reverted',
      actorUid: params.actorUid,
      actorRole: params.actorRole,
      summary: sanitizeForKnowledge(params.reason, 220) || `Ejemplo marcado como ${ex.status}.`,
      previousStatus: prev,
      newStatus: ex.status,
      createdAt: nowIso,
    });
    return ex;
  }

  async resolveHelpReview(params: {
    reviewId: string;
    action: 'approve_faq' | 'reject' | 'resolve';
    correctedAnswer?: string;
    reason: string;
    actorUid: string;
    actorRole: 'admin' | 'super_admin';
  }): Promise<HelpAiReviewItem> {
    if (!this.loaded) await this.load().catch(() => undefined);
    const item = this.helpReviews.get(params.reviewId);
    if (!item) throw new Error('Elemento de revisión del asistente de ayuda no encontrado.');
    const nowIso = new Date(this.now()).toISOString();
    const prev = item.status;
    item.status =
      params.action === 'approve_faq'
        ? 'approved_faq'
        : params.action === 'reject'
          ? 'rejected'
          : 'resolved';
    item.reviewedByUid = params.actorUid;
    if (params.correctedAnswer) {
      item.correctedAnswer = sanitizeForKnowledge(params.correctedAnswer, 1200);
    }
    item.updatedAt = nowIso;
    await this.repo.saveHelpReview(item);

    if (params.action === 'approve_faq') {
      const answerToLearn = item.correctedAnswer || item.replySanitized;
      await this.recordLearnedExample({
        domain: 'help_ai',
        sampleText: item.questionSanitized,
        category: 'faq_oficial',
        decision: 'approved',
        justification: `Respuesta verificada por Administración (${sanitizeForKnowledge(params.reason, 160)})`,
        sourceProvider: 'human_admin',
        sourceModel: 'human_admin',
        confidence: 0.98,
        faqAnswer: answerToLearn,
        reviewedByUid: params.actorUid,
      });
    }

    await this.repo.appendVersionEntry({
      id: this.newId('ver'),
      version: this.nextVersion(),
      targetType: 'help_review',
      targetId: item.id,
      domain: 'help_ai',
      action: 'help_review_resolved',
      actorUid: params.actorUid,
      actorRole: params.actorRole,
      summary: sanitizeForKnowledge(params.reason, 200) || `Revisión resuelta como ${item.status}.`,
      previousStatus: prev,
      newStatus: item.status,
      createdAt: nowIso,
    });
    return item;
  }

  async getSnapshot() {
    if (!this.loaded) await this.load().catch(() => undefined);
    const [logs, versions] = await Promise.all([
      this.repo.loadEvaluationLogs(80).catch(() => []),
      this.repo.loadVersionHistory(80).catch(() => []),
    ]);
    const examples = Array.from(this.examples.values()).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const rules = Array.from(this.rules.values()).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const helpReviews = Array.from(this.helpReviews.values()).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

    return {
      engineVersion: ADAPTIVE_ENGINE_VERSION,
      knowledgeVersion: this.currentVersion,
      isDeterministicAdaptiveEngine: true,
      note: 'Motor local adaptativo determinista basado en ejemplos etiquetados, reglas versionadas y similitud normalizada (no es un modelo de ML entrenado).',
      counts: {
        examplesTotal: examples.length,
        examplesValidated: examples.filter((e) => e.status === 'validated').length,
        examplesContradicted: examples.filter((e) => e.status === 'contradicted').length,
        rulesActive: rules.filter((r) => r.status === 'active').length,
        rulesProposed: rules.filter((r) => r.status === 'proposed').length,
        rulesReverted: rules.filter((r) => r.status === 'reverted').length,
        helpReviewsPending: helpReviews.filter((h) => h.status === 'pending_review').length,
      },
      examples: examples.slice(0, 120),
      rules: rules.slice(0, 120),
      contradictions: examples.filter((e) => e.status === 'contradicted').slice(0, 60),
      helpReviews: helpReviews.slice(0, 80),
      evaluationLogs: logs.slice(0, 80),
      versionHistory: versions.slice(0, 80),
    };
  }
}
