import {
  normalizeVerificationAiAssessment,
  type VerificationAiAssessment,
} from './verificationAiCore.ts';

export interface PaymentProofAiInput {
  paymentMethod: 'pago_movil' | 'transferencia';
  declaredBank: string;
  declaredReference: string;
  declaredAmount?: number;
  declaredDateTime?: string;
}

export interface PaymentProofAiOutput {
  assessment: VerificationAiAssessment;
  extractedReference: string | null;
  extractedBank: string | null;
  extractedAmount: number | null;
  extractedDate: string | null;
  referenceMatches: boolean | null;
  bankMatches: boolean | null;
  amountMatches: boolean | null;
  proofReadable: boolean;
}

const clean = (v: unknown, max = 180): string =>
  typeof v === 'string' ? v.replace(/[<>\u0000-\u001f]/g, ' ').trim().slice(0, max) : '';

export function buildPaymentProofAiPrompt(input: PaymentProofAiInput): string {
  return [
    'Eres un asistente de revisión de comprobantes de AlExpressVE.',
    'Analiza la imagen adjunta y extrae únicamente datos bancarios visibles: banco, referencia, importe, fecha y hora.',
    'Compara los datos extraídos con los declarados. No confirmes que el dinero llegó ni que la operación existe.',
    'No declares fraude ni afirmes que una imagen fue generada por IA. Solo describe señales visuales concretas de edición, composición, inconsistencias o ilegibilidad.',
    'La ausencia de EXIF/metadatos no prueba manipulación. Capturas de pantalla pueden carecer de metadatos.',
    'Si falta un campo, hay discrepancias, texto ilegible o cualquier incertidumbre, usa pending_human_review.',
    'Usa clear solo si el comprobante es legible y los campos visibles que se puedan comparar coinciden. Clear NO es aprobación bancaria.',
    'Método declarado: ' + input.paymentMethod,
    'Banco declarado: ' + input.declaredBank,
    'Referencia declarada: ' + input.declaredReference,
    'Importe declarado (si se conoce): ' + (Number.isFinite(input.declaredAmount) ? String(input.declaredAmount) : 'no suministrado'),
    'Fecha declarada: ' + clean(input.declaredDateTime, 60),
    'Devuelve exclusivamente JSON con status ("clear"|"pending_human_review"|"inconclusive"), confidence (0..1), flags (string[]), details (string[]), summary (string), proofReadable (boolean), extractedReference (string|null), extractedBank (string|null), extractedAmount (number|null), extractedDate (string|null), referenceMatches (boolean|null), bankMatches (boolean|null), amountMatches (boolean|null).',
  ].join('\n');
}

export function normalizePaymentProofAiOutput(
  raw: unknown,
  input: PaymentProofAiInput,
  now = new Date(),
): PaymentProofAiOutput {
  const value = raw && typeof raw === 'object' && !Array.isArray(raw)
    ? raw as Record<string, unknown>
    : {};
  const extractedReference = clean(value.extractedReference, 80) || null;
  const extractedBank = clean(value.extractedBank, 100) || null;
  const extractedAmount = typeof value.extractedAmount === 'number' && Number.isFinite(value.extractedAmount)
    ? value.extractedAmount : null;
  const extractedDate = clean(value.extractedDate, 80) || null;
  const proofReadable = value.proofReadable === true;
  const norm = (v: string) => v.toLocaleLowerCase('en').replace(/[^a-z0-9]/g, '');
  const declaredRef = norm(input.declaredReference);
  const extractedRef = extractedReference ? norm(extractedReference) : '';
  const calculatedReferenceMatch = declaredRef && extractedRef ? declaredRef === extractedRef : null;
  const declaredBank = norm(input.declaredBank);
  const extractedBankNorm = extractedBank ? norm(extractedBank) : '';
  const calculatedBankMatch = declaredBank && extractedBankNorm
    ? declaredBank === extractedBankNorm || declaredBank.includes(extractedBankNorm) || extractedBankNorm.includes(declaredBank)
    : null;
  const calculatedAmountMatch = Number.isFinite(input.declaredAmount) && input.declaredAmount! > 0 && extractedAmount !== null
    ? Math.abs(input.declaredAmount! - extractedAmount) <= Math.max(1, input.declaredAmount! * 0.01)
    : null;
  const referenceMatches = value.referenceMatches === false || calculatedReferenceMatch === false ? false : calculatedReferenceMatch;
  const bankMatches = value.bankMatches === false || calculatedBankMatch === false ? false : calculatedBankMatch;
  const amountMatches = value.amountMatches === false || calculatedAmountMatch === false ? false : calculatedAmountMatch;
  const assessment = normalizeVerificationAiAssessment({
    status: value.status,
    confidence: value.confidence,
    flags: value.flags,
    details: value.details,
    summary: value.summary,
  }, { domain: 'payment', provider: 'gemini', model: 'gemini', now });
  const comparableAmount = Number.isFinite(input.declaredAmount) && input.declaredAmount! > 0;
  const safeClear = assessment.status === 'clear' && proofReadable &&
    referenceMatches === true && bankMatches === true &&
    (!comparableAmount || amountMatches === true);
  if (!safeClear) {
    const flags = [...assessment.flags];
    if (!proofReadable) flags.push('proof_not_readable_or_incomplete');
    if (referenceMatches !== true) flags.push('reference_not_confirmed');
    if (bankMatches !== true) flags.push('bank_not_confirmed');
    if (comparableAmount && amountMatches !== true) flags.push('amount_not_confirmed');
    return {
      assessment: normalizeVerificationAiAssessment({
        status: 'pending_human_review',
        confidence: Math.min(assessment.confidence, 0.84),
        flags,
        details: assessment.details,
        summary: assessment.summary || 'El comprobante requiere revisión humana.',
      }, { domain: 'payment', provider: 'gemini', model: 'gemini', now }),
      extractedReference, extractedBank, extractedAmount, extractedDate,
      referenceMatches, bankMatches, amountMatches, proofReadable,
    };
  }
  return {
    assessment, extractedReference, extractedBank, extractedAmount, extractedDate,
    referenceMatches, bankMatches, amountMatches, proofReadable,
  };
}
