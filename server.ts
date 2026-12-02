import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import crypto from 'crypto';
import dns from 'dns/promises';
import dotenv from 'dotenv';
import express, { NextFunction, Request, Response } from 'express';
import net from 'net';
import path from 'path';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';
import { isInsideVenezuela } from './src/lib/venezuela.ts';
import type {
  DocType,
  ExchangeRateInfo,
  GoogleImageOption,
  SeniatVerificationResult,
} from './src/types.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = 3000;
const FIREBASE_PROJECT_ID = 'marketplaceomnicanal';
const FIRESTORE_DATABASE_ID = 'ai-studio-alexpressve-f7494794-9142-4f1d-b2fa-6e8143272702';

function parseFlexibleImageDataUrl(rawUrl: string): {
  mimeType: string;
  data: string;
  fullUrl: string;
} | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  const commaIdx = trimmed.indexOf(',');
  if (!trimmed.startsWith('data:') || commaIdx === -1) return null;
  const meta = trimmed.slice(5, commaIdx).toLowerCase();
  if (!meta.includes(';base64')) return null;
  const rawMime = meta.split(';')[0].trim();
  if (!/^image\/(png|jpeg|jpg|webp|gif)$/i.test(rawMime)) return null;
  const mimeType = rawMime === 'image/jpg' ? 'image/jpeg' : rawMime;
  const base64Data = trimmed.slice(commaIdx + 1).replace(/\s+/g, '');
  if (!base64Data || !/^[A-Za-z0-9+/=]+$/.test(base64Data)) return null;
  const estimatedBytes = Math.floor((base64Data.length * 3) / 4);
  if (estimatedBytes > 4.5 * 1024 * 1024) return null;
  return {
    mimeType,
    data: base64Data,
    fullUrl: `data:${mimeType};base64,${base64Data}`,
  };
}

const ai = process.env.GEMINI_API_KEY
  ? new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    })
  : null;

function sanitizeAiErrorMessage(msg: string): string {
  return msg
    .replace(/gsk_[A-Za-z0-9_-]+/g, '[GROQ_KEY]')
    .replace(/AIza[A-Za-z0-9_-]+/g, '[GEMINI_KEY]')
    .replace(/Bearer\s+[^\s"']+/gi, 'Bearer [REDACTED]')
    .slice(0, 220);
}

function getConfiguredGroqKeys(): string[] {
  const groqEnvValues: string[] = [];
  if (process.env.GROQ_API_KEYS) groqEnvValues.push(process.env.GROQ_API_KEYS);
  if (process.env.GROQ_API_KEY) groqEnvValues.push(process.env.GROQ_API_KEY);
  for (const [envName, envVal] of Object.entries(process.env)) {
    if (
      envVal &&
      envName !== 'GROQ_API_KEYS' &&
      envName !== 'GROQ_API_KEY' &&
      /^GROQ.*KEY/i.test(envName)
    ) {
      groqEnvValues.push(envVal);
    }
  }

  const combined = groqEnvValues.join('\n');
  const seen = new Set<string>();
  const keys: string[] = [];

  // Extract valid Groq key tokens even if wrapped in quotes, JSON arrays, or mixed with notes
  const gskMatches = combined.match(/gsk_[A-Za-z0-9_-]{12,}/g) || [];
  for (const token of gskMatches) {
    if (!seen.has(token)) {
      seen.add(token);
      keys.push(token);
    }
  }

  if (keys.length > 0) {
    return keys;
  }

  for (const part of combined.split(/[\s,;]+/)) {
    const clean = part.trim().replace(/^['"\[\(]+|['"\]\)]+$/g, '');
    if (clean.length >= 16 && !seen.has(clean)) {
      seen.add(clean);
      keys.push(clean);
    }
  }
  return keys;
}

let groqRotationIdx = 0;
const groqCooldownUntil = new Map<string, number>();
const groqAuthFailedUntil = new Map<string, number>();

function getReadyGroqKeys(includeRateLimitedFallback = true): string[] {
  const all = getConfiguredGroqKeys();
  if (all.length === 0) return [];
  const start = groqRotationIdx % all.length;
  groqRotationIdx = (groqRotationIdx + 1) % all.length;
  const ordered = [...all.slice(start), ...all.slice(0, start)];
  const now = Date.now();
  const nonAuthFailed = ordered.filter((k) => (groqAuthFailedUntil.get(k) || 0) <= now);
  if (nonAuthFailed.length === 0) return [];
  const ready = nonAuthFailed.filter((k) => (groqCooldownUntil.get(k) || 0) <= now);
  if (ready.length > 0) return ready;
  return includeRateLimitedFallback ? nonAuthFailed : [];
}

function getRotatedGroqKeys(): string[] {
  return getReadyGroqKeys(true);
}

type GroqContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } };

interface GroqMessage {
  role: 'system' | 'user' | 'assistant';
  content: string | GroqContentPart[];
}

const GROQ_TEXT_PREFERRED = [
  'openai/gpt-oss-120b',
  'openai/gpt-oss-20b',
  'qwen/qwen3-32b',
  'llama-3.1-8b-instant',
];

const GROQ_VISION_PREFERRED: string[] = [];

const groqModelsCache = new Map<string, { models: string[]; expiresAt: number }>();
const groqDeadModelsByKey = new Map<string, Set<string>>();

function isChatCapableGroqModel(id: string): boolean {
  const lower = id.toLowerCase();
  return !/(whisper|tts|orpheus|guard|safeguard|embed|rerank)/i.test(lower);
}

function isVisionCapableGroqModel(id: string): boolean {
  const lower = id.toLowerCase();
  return isChatCapableGroqModel(id) && /(vision|llama-4|qwen.*[-/](vl|vision)|pixtral)/i.test(lower);
}

async function getGroqModelsForKey(
  key: string,
  timeoutMs: number
): Promise<{ ok: boolean; status?: number; models: string[] }> {
  const cached = groqModelsCache.get(key);
  if (cached && cached.expiresAt > Date.now() && cached.models.length > 0) {
    return { ok: true, models: cached.models };
  }
  try {
    const resp = await fetch('https://api.groq.com/openai/v1/models', {
      headers: {
        Authorization: `Bearer ${key}`,
        'User-Agent': 'AlExpressVE/1.0',
      },
      signal: AbortSignal.timeout(Math.min(3500, timeoutMs)),
    });
    if (resp.status === 401 || resp.status === 403) {
      groqAuthFailedUntil.set(key, Date.now() + 30 * 60_000);
      groqCooldownUntil.set(key, Date.now() + 30 * 60_000);
      return { ok: false, status: resp.status, models: [] };
    }
    if (resp.status === 429) {
      groqCooldownUntil.set(key, Date.now() + 60_000);
      return { ok: false, status: 429, models: [] };
    }
    if (!resp.ok) {
      return { ok: true, status: resp.status, models: [] };
    }
    const data = (await resp.json()) as { data?: Array<{ id?: string }> };
    const ids = (data.data || [])
      .map((m) => (m?.id || '').trim())
      .filter((id) => Boolean(id) && isChatCapableGroqModel(id));
    if (ids.length > 0) {
      groqModelsCache.set(key, { models: ids, expiresAt: Date.now() + 10 * 60_000 });
    }
    return { ok: true, models: ids };
  } catch {
    return { ok: true, models: [] };
  }
}

function buildGroqCandidateModels(
  requestedModel: string | undefined,
  isVision: boolean,
  liveModels: string[],
  deadSet: Set<string>
): string[] {
  const preferred = isVision ? GROQ_VISION_PREFERRED : GROQ_TEXT_PREFERRED;
  const ordered: string[] = [];
  const addIfOk = (m: string) => {
    if (!m || deadSet.has(m) || ordered.includes(m)) return;
    if (liveModels.length > 0 && !liveModels.includes(m)) return;
    ordered.push(m);
  };

  if (requestedModel) addIfOk(requestedModel);
  for (const m of preferred) addIfOk(m);

  if (liveModels.length > 0) {
    for (const m of liveModels) {
      if (isVision ? isVisionCapableGroqModel(m) : isChatCapableGroqModel(m)) {
        addIfOk(m);
      }
    }
    // If the account's live /models list has zero vision models, don't force dead vision IDs (404)
    if (ordered.length === 0 && isVision) {
      return [];
    }
  }

  if (ordered.length === 0) {
    for (const m of [requestedModel || '', ...preferred]) {
      if (m && !deadSet.has(m) && !ordered.includes(m)) {
        ordered.push(m);
      }
    }
  }

  return ordered.slice(0, 4);
}

async function callGroqChat(params: {
  messages: GroqMessage[];
  model?: string;
  jsonMode?: boolean;
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
}): Promise<string> {
  const keys = getRotatedGroqKeys();
  if (keys.length === 0) {
    throw new Error('NO_GROQ_KEYS');
  }
  const isVision = params.messages.some(
    (m) => Array.isArray(m.content) && m.content.some((p) => p.type === 'image_url')
  );
  const timeoutMs = params.timeoutMs ?? 9000;
  let lastErr: unknown = null;

  const deadlineAt = Date.now() + Math.max(timeoutMs + 4500, 12000);
  const collectedErrors: string[] = [];

  for (const key of keys) {
    if (Date.now() >= deadlineAt) break;
    const modelCheck = await getGroqModelsForKey(key, timeoutMs);
    if (!modelCheck.ok) {
      collectedErrors.push(`key_status_${modelCheck.status || 'err'}`);
      lastErr = new Error(`GROQ_AUTH_OR_RATE_${modelCheck.status || 'ERR'}`);
      continue;
    }
    const liveModels = modelCheck.models;
    const deadSet = groqDeadModelsByKey.get(key) || new Set<string>();
    groqDeadModelsByKey.set(key, deadSet);
    const candidateModels = buildGroqCandidateModels(params.model, isVision, liveModels, deadSet);
    if (candidateModels.length === 0) {
      collectedErrors.push(isVision ? 'no_vision_models_on_key' : 'no_models_on_key');
      lastErr = new Error(isVision ? 'GROQ_NO_VISION_MODELS' : 'GROQ_NO_MODELS');
      continue;
    }

    let keyFailedAuthOrRate = false;

    for (const model of candidateModels) {
      if (Date.now() >= deadlineAt) break;
      let useJsonMode = Boolean(params.jsonMode);
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const remainingMs = Math.max(3000, Math.min(timeoutMs, deadlineAt - Date.now()));
          const resp = await fetch('https://api.groq.com/openai/v1/chat/completions', {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${key}`,
              'Content-Type': 'application/json',
              'User-Agent': 'AlExpressVE/1.0',
            },
            body: JSON.stringify({
              model,
              messages: params.messages,
              temperature: params.temperature ?? 0.2,
              max_completion_tokens: params.maxTokens ?? 900,
              ...(useJsonMode ? { response_format: { type: 'json_object' } } : {}),
            }),
            signal: AbortSignal.timeout(remainingMs),
          });

          if (resp.status === 429) {
            groqCooldownUntil.set(key, Date.now() + 60_000);
            lastErr = new Error(`GROQ_429(${model})`);
            collectedErrors.push(`429(${model})`);
            keyFailedAuthOrRate = true;
            break;
          }
          if (resp.status === 401 || resp.status === 403) {
            groqAuthFailedUntil.set(key, Date.now() + 30 * 60_000);
            groqCooldownUntil.set(key, Date.now() + 30 * 60_000);
            lastErr = new Error(`GROQ_AUTH_${resp.status}`);
            collectedErrors.push(`auth_${resp.status}`);
            keyFailedAuthOrRate = true;
            break;
          }
          if (resp.status === 404) {
            deadSet.add(model);
            const errBody = await resp.text().catch(() => '');
            const msg = sanitizeAiErrorMessage(`GROQ_404(${model}): ${errBody}`);
            lastErr = new Error(msg);
            collectedErrors.push(msg);
            break;
          }
          if (resp.status === 400) {
            const errBody = await resp.text().catch(() => '');
            if (/model_decommissioned|model_not_found|does not exist/i.test(errBody)) {
              deadSet.add(model);
              const msg = sanitizeAiErrorMessage(`GROQ_UNAVAIL(${model}): ${errBody}`);
              lastErr = new Error(msg);
              collectedErrors.push(msg);
              break;
            }
            if (useJsonMode && attempt === 0) {
              useJsonMode = false;
              continue;
            }
            const msg = sanitizeAiErrorMessage(`GROQ_400(${model}): ${errBody}`);
            lastErr = new Error(msg);
            collectedErrors.push(msg);
            break;
          }
          if (!resp.ok) {
            const errBody = await resp.text().catch(() => '');
            const msg = sanitizeAiErrorMessage(`GROQ_${resp.status}(${model}): ${errBody}`);
            lastErr = new Error(msg);
            collectedErrors.push(msg);
            break;
          }

          const data = (await resp.json()) as {
            choices?: Array<{ message?: { content?: string | null } }>;
          };
          const content = (data.choices?.[0]?.message?.content || '').trim();
          if (!content) {
            lastErr = new Error(`GROQ_EMPTY(${model})`);
            collectedErrors.push(`empty(${model})`);
            break;
          }
          return content;
        } catch (err) {
          lastErr = err;
          collectedErrors.push(sanitizeAiErrorMessage(err instanceof Error ? err.message : String(err)));
          break;
        }
      }
      if (keyFailedAuthOrRate) break;
    }
  }

  if (collectedErrors.length > 0) {
    throw new Error(sanitizeAiErrorMessage(`GROQ_FAIL: ${Array.from(new Set(collectedErrors)).slice(0, 4).join(' ; ')}`));
  }
  throw lastErr instanceof Error ? lastErr : new Error('GROQ_ALL_KEYS_FAILED');
}

function parseJsonFromAiText<T>(rawText: string): T | null {
  const trimmed = rawText.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    const objMatch = trimmed.match(/\{[\s\S]*\}/);
    if (objMatch) {
      try {
        return JSON.parse(objMatch[0]) as T;
      } catch {
        return null;
      }
    }
    return null;
  }
}

let aiProviderTurn = 0;
let geminiCooldownUntil = 0;

function markGeminiError(err: unknown) {
  const msg = err instanceof Error ? err.message : String(err || '');
  if (/429|RESOURCE_EXHAUSTED|quota|rate/i.test(msg)) {
    geminiCooldownUntil = Date.now() + 60_000;
  }
}

async function withAiTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label}_TIMEOUT`)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

let geminiH4CooldownUntil = 0;

async function generateGeminiWithFallback(params: {
  contents: unknown;
  config?: Record<string, unknown>;
  timeoutMs?: number;
  label?: string;
}) {
  if (!ai) throw new Error('GEMINI_NOT_CONFIGURED');
  const timeoutMs = params.timeoutMs ?? 24000;
  const label = params.label ?? 'GEMINI';
  const baseConfig = params.config || {};

  if (Date.now() >= geminiH4CooldownUntil) {
    try {
      return await withAiTimeout(
        ai.models.generateContent({
          model: 'gemini-4-hydrogen',
          contents: params.contents as never,
          config: {
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
            ...baseConfig,
          },
        }),
        Math.min(timeoutMs, 10000),
        `${label}_H4`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err || '');
      const isTransient = /503|UNAVAILABLE|high demand|429|RESOURCE_EXHAUSTED|TIMEOUT|500|404|NOT_FOUND|model[^\\n]*(not found|unavailable)|INVALID_ARGUMENT/i.test(msg);
      if (!isTransient) throw err;
      geminiH4CooldownUntil = Date.now() + 90_000;
    }
  }

  const fallbackConfig = { ...baseConfig };
  delete fallbackConfig.thinkingConfig;
  return await withAiTimeout(
    ai.models.generateContent({
      model: 'gemini-3.1-flash-lite',
      contents: params.contents as never,
      config: fallbackConfig,
    }),
    Math.max(timeoutMs, 26000),
    `${label}_LITE`
  );
}

function getProviderOrder(): Array<'gemini' | 'groq'> {
  const hasGemini = Boolean(ai);
  const readyGroqCount = getReadyGroqKeys(false).length;
  const fallbackGroqCount = getReadyGroqKeys(true).length;
  const hasGroq = fallbackGroqCount > 0;

  if (hasGemini && hasGroq) {
    if (readyGroqCount === 0) {
      return ['gemini', 'groq'];
    }
    if (Date.now() < geminiCooldownUntil) {
      return ['groq', 'gemini'];
    }
    aiProviderTurn = (aiProviderTurn + 1) % 2;
    return aiProviderTurn === 0 ? ['gemini', 'groq'] : ['groq', 'gemini'];
  }
  if (hasGemini) return ['gemini'];
  if (hasGroq) return ['groq'];
  return [];
}

// Cache Google's Firebase public x509 certificates for ID token verification
let cachedCerts: Record<string, string> = {};
let certsExpiresAt = 0;

async function getFirebasePublicCerts(): Promise<Record<string, string>> {
  if (Date.now() < certsExpiresAt && Object.keys(cachedCerts).length > 0) {
    return cachedCerts;
  }
  const resp = await fetch(
    'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com',
    { signal: AbortSignal.timeout(5000) }
  );
  if (!resp.ok) {
    throw new Error('No se pudieron obtener los certificados de Firebase Auth');
  }
  const cacheControl = resp.headers.get('cache-control') || '';
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/);
  const maxAgeSec = maxAgeMatch ? Number(maxAgeMatch[1]) : 3600;
  cachedCerts = (await resp.json()) as Record<string, string>;
  certsExpiresAt = Date.now() + maxAgeSec * 1000;
  return cachedCerts;
}

async function verifyFirebaseIdToken(idToken: string): Promise<string | null> {
  const parts = idToken.split('.');
  if (parts.length !== 3) return null;
  const [headerB64, payloadB64, sigB64] = parts;
  try {
    const header = JSON.parse(Buffer.from(headerB64, 'base64url').toString('utf8')) as {
      alg?: string;
      kid?: string;
    };
    const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {
      aud?: string;
      iss?: string;
      sub?: string;
      exp?: number;
      iat?: number;
    };

    if (header.alg !== 'RS256' || !header.kid) return null;
    if (payload.aud !== FIREBASE_PROJECT_ID) return null;
    if (payload.iss !== `https://securetoken.google.com/${FIREBASE_PROJECT_ID}`) return null;
    if (!payload.sub || typeof payload.sub !== 'string') return null;

    const nowSec = Math.floor(Date.now() / 1000);
    if (!payload.exp || payload.exp <= nowSec) return null;

    const certs = await getFirebasePublicCerts();
    const certPem = certs[header.kid];
    if (!certPem) return null;

    const verifier = crypto.createVerify('RSA-SHA256');
    verifier.update(`${headerB64}.${payloadB64}`);
    verifier.end();
    const signature = Buffer.from(sigB64, 'base64url');
    const valid = verifier.verify(certPem, signature);
    return valid ? payload.sub : null;
  } catch {
    return null;
  }
}

async function verifyMerchantIsAdminFromToken(idToken: string, uid: string): Promise<boolean> {
  if (!idToken || !uid) return false;
  try {
    const url = `https://firestore.googleapis.com/v1/projects/${FIREBASE_PROJECT_ID}/databases/${FIRESTORE_DATABASE_ID}/documents/comercios_alexpress/${encodeURIComponent(
      uid
    )}`;
    const resp = await fetch(url, {
      headers: {
        Authorization: `Bearer ${idToken}`,
      },
      signal: AbortSignal.timeout(4500),
    });
    if (!resp.ok) return false;
    const data = (await resp.json()) as {
      fields?: {
        es_administrador?: { booleanValue?: boolean };
      };
    };
    return data.fields?.es_administrador?.booleanValue === true;
  } catch {
    return false;
  }
}

// SENIAT Modulo-11 check digit calculation for Venezuelan RIFs
function computeSeniatCheckDigit(letter: string, eightDigits: string): number {
  const letterValues: Record<string, number> = {
    V: 4,
    E: 8,
    J: 12,
    C: 12,
    P: 16,
    G: 20,
  };
  const weights = [3, 2, 7, 6, 5, 4, 3, 2];
  const base = letterValues[letter.toUpperCase()];
  if (!base || !/^\d{8}$/.test(eightDigits)) return -1;
  let sum = base;
  for (let i = 0; i < 8; i++) {
    sum += Number(eightDigits[i]) * weights[i];
  }
  const rem = 11 - (sum % 11);
  return rem >= 10 ? 0 : rem;
}

function decodeXmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .trim();
}

async function querySeniatPortal(rifNoDashes: string): Promise<{
  taxpayerName: string | null;
  ivaAgent: string | null;
  ivaContributor: string | null;
} | null> {
  const urls = [
    `http://contribuyente.seniat.gob.ve/getContribuyente/getrif?rif=${encodeURIComponent(rifNoDashes)}`,
    `https://contribuyente.seniat.gob.ve/getContribuyente/getrif?rif=${encodeURIComponent(rifNoDashes)}`,
  ];
  try {
    return await Promise.any(
      urls.map(async (url) => {
        const resp = await fetch(url, {
          headers: {
            'User-Agent': 'Mozilla/5.0 (compatible; AlExpressVE/1.0)',
            Accept: 'application/xml,text/xml,*/*',
          },
          signal: AbortSignal.timeout(3500),
        });
        if (!resp.ok) throw new Error('SENIAT status');
        const buf = Buffer.from(await resp.arrayBuffer());
        let xml = buf.toString('utf8');
        if (xml.includes('\ufffd')) {
          xml = buf.toString('latin1');
        }
        if (!xml || !/Nombre/i.test(xml)) throw new Error('Sin XML SENIAT');
        const nameMatch = xml.match(/<(?:rif:)?Nombre[^>]*>([^<]+)<\/(?:rif:)?Nombre>/i);
        if (!nameMatch?.[1]) throw new Error('Sin Nombre SENIAT');
        const agentMatch = xml.match(
          /<(?:rif:)?AgenteRetencionIVA[^>]*>([^<]+)<\/(?:rif:)?AgenteRetencionIVA>/i
        );
        const contribMatch = xml.match(
          /<(?:rif:)?ContribuyenteIVA[^>]*>([^<]+)<\/(?:rif:)?ContribuyenteIVA>/i
        );
        return {
          taxpayerName: decodeXmlEntities(nameMatch[1]),
          ivaAgent: agentMatch?.[1] ? decodeXmlEntities(agentMatch[1]) : null,
          ivaContributor: contribMatch?.[1] ? decodeXmlEntities(contribMatch[1]) : null,
        };
      })
    );
  } catch {
    return null;
  }
}

async function verifyDocumentWithSeniat(
  docType: DocType,
  rawNumber: string
): Promise<SeniatVerificationResult> {
  const compact = rawNumber.trim().toUpperCase().replace(/[.\s-]/g, '');

  if (docType === 'RIF') {
    const match = compact.match(/^([JVEGPC])(\d{6,8})(\d)$/);
    if (!match) {
      const looksLikeCedula = /^[VE]?\d{6,9}$/.test(compact);
      return {
        valid: false,
        normalized: compact,
        docType,
        status: 'invalid_format',
        taxpayerName: null,
        ivaAgent: null,
        ivaContributor: null,
        source: 'format_check',
        message: looksLikeCedula
          ? 'Formato de RIF incompleto (falta la letra J/V/E/G/P o el dígito verificador final). Si es Cédula sin RIF, cambia el selector a "Cédula".'
          : 'Formato de RIF inválido. Usa el formato J-12345678-9 (o V/E/G/P/C).',
      };
    }
    const [, letter, rawBody, digitChar] = match;
    const bodyDigits = rawBody.padStart(8, '0');
    const normalized = `${letter}-${bodyDigits}-${digitChar}`;
    const expectedDigit = computeSeniatCheckDigit(letter, bodyDigits);
    if (expectedDigit !== Number(digitChar)) {
      return {
        valid: false,
        normalized,
        docType,
        status: 'invalid_digit',
        taxpayerName: null,
        ivaAgent: null,
        ivaContributor: null,
        source: 'math_check',
        message: `El dígito verificador del RIF ${normalized} no coincide con el cálculo oficial del SENIAT (debería terminar en -${expectedDigit}).`,
      };
    }

    const portalResult = await querySeniatPortal(`${letter}${bodyDigits}${digitChar}`);
    if (portalResult) {
      return {
        valid: true,
        normalized,
        docType,
        status: 'verified_seniat',
        taxpayerName: portalResult.taxpayerName,
        ivaAgent: portalResult.ivaAgent,
        ivaContributor: portalResult.ivaContributor,
        source: 'seniat_xml',
        message: `RIF verificado directamente en el portal del SENIAT: ${portalResult.taxpayerName}.`,
      };
    }

    if (ai) {
      try {
        const searchResp = await ai.models.generateContent({
          model: 'gemini-4-hydrogen',
          contents: `Busca registros públicos oficiales en Venezuela para el RIF "${normalized}" (o "${letter}${bodyDigits}${digitChar}"). Si encuentras exactamente la razón social asociada a ese RIF en documentos públicos, responde SOLO JSON {"found": true, "taxpayerName": "NOMBRE EXACTO"} y si no aparece con certeza responde {"found": false, "taxpayerName": null}.`,
          config: {
            tools: [{ googleSearch: {} }],
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          },
        });
        const text = (searchResp.text || '').trim();
        const jsonMatch = text.match(/\{[\s\S]*\}/);
        if (jsonMatch) {
          const parsed = JSON.parse(jsonMatch[0]) as { found?: boolean; taxpayerName?: string | null };
          if (parsed.found && parsed.taxpayerName) {
            return {
              valid: true,
              normalized,
              docType,
              status: 'verified_web_records',
              taxpayerName: parsed.taxpayerName,
              ivaAgent: null,
              ivaContributor: null,
              source: 'google_records',
              message: `Dígito SENIAT válido y razón social hallada en registros públicos: ${parsed.taxpayerName}.`,
            };
          }
        }
      } catch {
        // Fallback smoothly
      }
    }

    return {
      valid: true,
      normalized,
      docType,
      status: 'valid_format_seniat_unreachable',
      taxpayerName: null,
      ivaAgent: null,
      ivaContributor: null,
      source: 'math_check',
      message: `RIF ${normalized} con formato y dígito verificador SENIAT válidos (el servidor público del SENIAT no respondió en línea en este momento).`,
    };
  }

  const match = compact.match(/^([VE])?(\d{6,9})$/);
  if (!match) {
    return {
      valid: false,
      normalized: compact,
      docType,
      status: 'invalid_format',
      taxpayerName: null,
      ivaAgent: null,
      ivaContributor: null,
      source: 'format_check',
      message: 'Formato de Cédula inválido. Usa V-12345678, E-12345678 o solo los dígitos.',
    };
  }
  const letter = match[1] || 'V';
  const numStr = match[2];
  const normalized = `${letter}-${numStr}`;
  const padded8 = numStr.padStart(8, '0').slice(-8);
  const checkDigit = computeSeniatCheckDigit(letter, padded8);
  const derivedRif = `${letter}-${padded8}-${checkDigit}`;
  const derivedCompact = `${letter}${padded8}${checkDigit}`;

  const portalResult = await querySeniatPortal(derivedCompact);
  if (portalResult) {
    return {
      valid: true,
      normalized,
      derivedRif,
      docType,
      status: 'verified_seniat',
      taxpayerName: portalResult.taxpayerName,
      ivaAgent: portalResult.ivaAgent,
      ivaContributor: portalResult.ivaContributor,
      source: 'seniat_xml',
      message: `Cédula validada y consultada en SENIAT (${derivedRif}): ${portalResult.taxpayerName}.`,
    };
  }

  return {
    valid: true,
    normalized,
    derivedRif,
    docType,
    status: 'valid_format_seniat_unreachable',
    taxpayerName: null,
    ivaAgent: null,
    ivaContributor: null,
    source: 'math_check',
    message: `Cédula ${normalized} válida (RIF personal SENIAT ${derivedRif}; portal SENIAT no respondió en línea en este momento).`,
  };
}

function isPrivateIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    if (parts[0] === 10 || parts[0] === 127 || parts[0] === 0) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
    if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) return true;
    return false;
  }
  if (net.isIPv6(ip)) {
    const lower = ip.toLowerCase();
    if (
      lower === '::1' ||
      lower === '::' ||
      lower.startsWith('fc') ||
      lower.startsWith('fd') ||
      lower.startsWith('fe80')
    ) {
      return true;
    }
    if (lower.startsWith('::ffff:')) {
      return isPrivateIp(lower.replace('::ffff:', ''));
    }
    return false;
  }
  return true;
}

async function assertSafeExternalUrl(rawUrl: string): Promise<URL> {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Protocolo no permitido');
  }
  const host = parsed.hostname.toLowerCase();
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new Error('Host no permitido');
  }
  if (net.isIP(host)) {
    if (isPrivateIp(host)) throw new Error('IP privada bloqueada');
    return parsed;
  }
  const resolved = await dns.lookup(host, { all: true });
  if (!resolved.length || resolved.some((r) => isPrivateIp(r.address))) {
    throw new Error('Destino privado bloqueado');
  }
  return parsed;
}

function buildFallbackProductSvgUrl(title: string, subtitle: string, index: number): string {
  return `/api/product-card-svg?title=${encodeURIComponent(title.slice(0, 48))}&sub=${encodeURIComponent(
    subtitle.slice(0, 32)
  )}&idx=${index}`;
}

async function extractOgImageFromPage(pageUrl: string): Promise<{ imageUrl: string; finalUrl: string } | null> {
  try {
    await assertSafeExternalUrl(pageUrl);
    const resp = await fetch(pageUrl, {
      redirect: 'follow',
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml,*/*',
      },
      signal: AbortSignal.timeout(3500),
    });
    const finalUrl = resp.url || pageUrl;
    await assertSafeExternalUrl(finalUrl);
    const contentType = resp.headers.get('content-type') || '';
    if (contentType.startsWith('image/')) {
      return { imageUrl: finalUrl, finalUrl };
    }
    if (!contentType.includes('text/html') && !contentType.includes('xhtml')) {
      return null;
    }
    const html = (await resp.text()).slice(0, 120000);
    const patterns = [
      /<meta[^>]+property=["']og:image(?::secure_url)?["'][^>]+content=["']([^"']+)["']/i,
      /<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image(?::secure_url)?["']/i,
      /<meta[^>]+name=["']twitter:image(?::src)?["'][^>]+content=["']([^"']+)["']/i,
      /<meta[^>]+content=["']([^"']+)["'][^>]+name=["']twitter:image(?::src)?["']/i,
      /"image"\s*:\s*"(https?:\/\/[^"']+\.(?:jpg|jpeg|png|webp)[^"']*)"/i,
    ];
    for (const pattern of patterns) {
      const m = html.match(pattern);
      if (m?.[1]) {
        const candidate = new URL(m[1].replace(/&amp;/g, '&'), finalUrl).toString();
        if (/^https?:\/\//i.test(candidate) && !/logo|favicon|sprite|placeholder|icon/i.test(candidate)) {
          return { imageUrl: candidate, finalUrl };
        }
      }
    }
  } catch {
    return null;
  }
  return null;
}

async function verifyImageReachable(imageUrl: string): Promise<boolean> {
  try {
    await assertSafeExternalUrl(imageUrl);
    const resp = await fetch(imageUrl, {
      method: 'GET',
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; AlExpressVE-ImageCheck/1.0)',
        Accept: 'image/*,*/*;q=0.8',
      },
      signal: AbortSignal.timeout(3000),
    });
    if (!resp.ok) return false;
    const ct = resp.headers.get('content-type') || '';
    return ct.startsWith('image/');
  } catch {
    return false;
  }
}

let cachedRate: ExchangeRateInfo | null = null;
let cachedRateAt = 0;

async function fetchExchangeRate(forceFresh = false): Promise<ExchangeRateInfo> {
  if (!forceFresh && cachedRate && Date.now() - cachedRateAt < 1000 * 20) {
    return cachedRate;
  }
  const endpoints = [
    { url: 'https://ve.dolarapi.com/v1/dolares/oficial', label: 'BCV Oficial', kind: 'dolarapi' },
    { url: 'https://pydolarve.org/api/v1/dollar?page=bcv&monitor=usd', label: 'BCV Oficial', kind: 'pydolar' },
    { url: 'https://ve.dolarapi.com/v1/dolares/paralelo', label: 'Referencia Mercado', kind: 'dolarapi' },
  ];
  for (const ep of endpoints) {
    try {
      const resp = await fetch(ep.url, {
        cache: 'no-store',
        headers: {
          'User-Agent': 'AlExpressVE/1.0',
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(4500),
      });
      if (!resp.ok) continue;
      const data = (await resp.json()) as {
        promedio?: number;
        price?: number;
        nombre?: string;
        monitors?: { usd?: { price?: number } };
      };
      const val = Number(
        ep.kind === 'pydolar' ? data.price || data.monitors?.usd?.price : data.promedio || data.price
      );
      if (val > 0) {
        cachedRate = {
          rate: val,
          source: data.nombre || ep.label,
          updatedAt: new Date().toISOString(),
        };
        cachedRateAt = Date.now();
        return cachedRate;
      }
    } catch {
      // Try next endpoint
    }
  }
  return (
    cachedRate || {
      rate: 0,
      source: 'Tasa temporalmente no disponible',
      updatedAt: new Date().toISOString(),
    }
  );
}

async function createApp() {
  const app = express();
  app.use((req, res, next) => {
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
    if (req.path.startsWith('/api/')) {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization');
      if (req.method === 'OPTIONS') {
        res.status(204).end();
        return;
      }
    }
    next();
  });
  app.use(express.json({ limit: '6mb' }));

  interface FirebaseAuthRequest extends Request {
    uid?: string;
  }

  const requireFirebaseAuth = async (req: FirebaseAuthRequest, res: Response, next: NextFunction) => {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!token) {
      res.status(401).json({ error: 'Sesión de Firebase no proporcionada.' });
      return;
    }
    const uid = await verifyFirebaseIdToken(token);
    if (!uid) {
      res.status(401).json({ error: 'Token de Firebase inválido o expirado. Inicia sesión nuevamente.' });
      return;
    }
    req.uid = uid;
    next();
  };

  // Valida la clave administrativa de configuración de pagos sin incluirla en el cliente.
  app.post('/api/admin/payment-settings/unlock', requireFirebaseAuth, async (req: FirebaseAuthRequest, res) => {
    const uid = req.uid || '';
    const idToken = (req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
    const configuredKey = process.env.ADMIN_PAYMENT_ACCESS_KEY || '';
    const submittedKey = typeof req.body?.key === 'string' ? req.body.key : '';

    if (!configuredKey) {
      res.status(503).json({ error: 'La clave de acceso de pagos no está configurada en los secretos del servidor.' });
      return;
    }
    const admin = await verifyMerchantIsAdminFromToken(idToken, uid);
    if (!admin) {
      res.status(403).json({ error: 'Esta función requiere una cuenta administradora autorizada.' });
      return;
    }
    const expected = Buffer.from(configuredKey, 'utf8');
    const received = Buffer.from(submittedKey, 'utf8');
    const valid = expected.length === received.length && crypto.timingSafeEqual(expected, received);
    if (!valid) {
      res.status(401).json({ error: 'Clave de administración incorrecta.' });
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true });
  });

  app.get('/api/exchange-rate', async (req, res) => {
    const forceFresh = req.query.fresh === '1';
    const info = await fetchExchangeRate(forceFresh);
    res.setHeader('Cache-Control', 'no-store');
    res.json(info);
  });

  app.get('/api/maps-config', (_req, res) => {
    const apiKey =
      process.env.VITE_GOOGLE_MAPS_API_KEY || process.env.GOOGLE_MAPS_API_KEY || '';
    res.json({ apiKey });
  });

  app.get('/api/geo/check-venezuela', (req, res) => {
    const countryHeader = String(
      req.headers['cf-ipcountry'] ||
        req.headers['x-vercel-ip-country'] ||
        req.headers['x-appengine-country'] ||
        ''
    )
      .trim()
      .toUpperCase();

    const latRaw = req.query.lat;
    const lngRaw = req.query.lng;
    const hasCoords = typeof latRaw === 'string' && typeof lngRaw === 'string';
    let inVenezuelaByCoords: boolean | null = null;
    if (hasCoords) {
      const lat = Number(latRaw);
      const lng = Number(lngRaw);
      inVenezuelaByCoords = isInsideVenezuela(lat, lng);
    }

    if (inVenezuelaByCoords === false) {
      res.status(403).json({
        allowed: false,
        countryCode: countryHeader || null,
        inVenezuelaByCoords: false,
        message:
          'Las coordenadas seleccionadas están fuera de Venezuela. AlExpressVE funciona exclusivamente en territorio venezolano.',
      });
      return;
    }

    if (countryHeader && countryHeader !== 'ZZ' && countryHeader !== 'VE') {
      res.json({
        allowed: true,
        countryCode: countryHeader,
        inVenezuelaByCoords,
        message:
          'Acceso externo detectado: el registro y las tiendas operan exclusivamente para comercios dentro de Venezuela (teléfono +58, RIF/Cédula SENIAT, moneda VES/BCV y mapa en Venezuela).',
      });
      return;
    }

    res.json({
      allowed: true,
      countryCode: countryHeader || 'VE',
      inVenezuelaByCoords,
      message: 'Servicio exclusivo para Venezuela habilitado.',
    });
  });

  app.post('/api/geo/analyze-address', async (req, res) => {
    const body = req.body as { lat?: unknown; lng?: unknown };
    const lat = Number(body.lat);
    const lng = Number(body.lng);

    if (!isInsideVenezuela(lat, lng)) {
      res.status(400).json({
        error: 'Las coordenadas deben ubicarse dentro del territorio de Venezuela.',
      });
      return;
    }

    let osmRoad = '';
    let osmSuburb = '';
    let osmCity = '';
    let osmState = '';
    let osmDisplay = '';

    try {
      const osmUrl = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${encodeURIComponent(
        lat
      )}&lon=${encodeURIComponent(lng)}&zoom=18&addressdetails=1`;
      const osmResp = await fetch(osmUrl, {
        headers: {
          'User-Agent': 'AlExpressVE/1.0 (venezuela-store-locator)',
          'Accept-Language': 'es',
        },
        signal: AbortSignal.timeout(3000),
      });
      if (osmResp.ok) {
        const osmJson = (await osmResp.json()) as {
          display_name?: string;
          address?: Record<string, string>;
        };
        const a = osmJson.address || {};
        osmRoad = a.road || a.pedestrian || a.footway || a.street || '';
        osmSuburb =
          a.suburb || a.neighbourhood || a.quarter || a.residential || a.village || '';
        osmCity = a.city || a.town || a.municipality || a.county || '';
        osmState = a.state || '';
        osmDisplay = osmJson.display_name || '';
      }
    } catch {
      // Nominatim unreachable; Gemini will infer from Venezuelan coordinates
    }

    const buildOsmFallback = () => {
      const parts = [osmRoad, osmSuburb, osmCity, osmState].filter(Boolean);
      const streetAddress =
        parts.length > 0
          ? parts.join(', ').slice(0, 240)
          : `Zona comercial Venezuela (${lat.toFixed(4)}, ${lng.toFixed(4)})`;
      const lower = osmRoad.toLowerCase();
      const streetType = lower.includes('carrera')
        ? 'Carrera'
        : lower.includes('av') || lower.includes('avenida')
          ? 'Avenida'
          : lower.includes('calle')
            ? 'Calle'
            : osmRoad
              ? 'Vía'
              : 'Sector';
      return {
        streetAddress,
        streetType,
        streetName: osmRoad || osmSuburb || 'Zona Urbana',
        sector: osmSuburb || osmCity || 'Centro',
        city: osmCity || 'Venezuela',
        state: osmState || 'Venezuela',
        source: (parts.length > 0 ? 'osm_fallback' : 've_coords_fallback') as
          | 'osm_fallback'
          | 've_coords_fallback',
      };
    };

    const providers = getProviderOrder();
    if (providers.length === 0) {
      res.json(buildOsmFallback());
      return;
    }

    const addressPrompt = `Analiza estas coordenadas dentro de Venezuela y devuelve la dirección comercial limpia para mostrar a clientes en formato venezolano (priorizando Calle, Carrera, Avenida, Transversal o Sector).
Coordenadas exactas: lat=${lat}, lng=${lng}
Datos OpenStreetMap:
- road: ${osmRoad || 'No disponible'}
- suburb/sector: ${osmSuburb || 'No disponible'}
- city/municipality: ${osmCity || 'No disponible'}
- state: ${osmState || 'No disponible'}
- display_name: ${osmDisplay || 'No disponible'}

Reglas:
1. "streetAddress" debe ser una dirección clara y natural para clientes en Venezuela (ejemplo: "Carrera 19 entre Calles 24 y 25, Centro, Barquisimeto, Lara" o "Av. Francisco de Miranda, Chacao, Caracas, Miranda").
2. No incluyas coordenadas numéricas ni códigos postales largos dentro de "streetAddress".
3. Mantén "streetAddress" en máximo 180 caracteres.
Responde ÚNICAMENTE JSON válido con estas claves exactas: {"streetAddress","streetType","streetName","sector","city","state"}.`;

    type ParsedGeo = {
      streetAddress?: string;
      streetType?: string;
      streetName?: string;
      sector?: string;
      city?: string;
      state?: string;
    };

    for (const provider of providers) {
      try {
        let parsed: ParsedGeo | null = null;

        if (provider === 'gemini' && ai) {
          const response = await withAiTimeout(
            ai.models.generateContent({
              model: 'gemini-4-hydrogen',
              contents: addressPrompt,
              config: {
                thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
                responseMimeType: 'application/json',
                responseSchema: {
                  type: Type.OBJECT,
                  properties: {
                    streetAddress: { type: Type.STRING },
                    streetType: { type: Type.STRING },
                    streetName: { type: Type.STRING },
                    sector: { type: Type.STRING },
                    city: { type: Type.STRING },
                    state: { type: Type.STRING },
                  },
                  required: ['streetAddress', 'streetType', 'streetName', 'sector', 'city', 'state'],
                },
              },
            }),
            7000,
            'GEMINI_GEO'
          );
          parsed = parseJsonFromAiText<ParsedGeo>(response.text || '');
        } else if (provider === 'groq') {
          const text = await callGroqChat({
            model: 'openai/gpt-oss-120b',
            jsonMode: true,
            timeoutMs: 6500,
            messages: [
              {
                role: 'system',
                content:
                  'Eres un geocodificador experto en direcciones comerciales de Venezuela. Responde únicamente un objeto JSON válido.',
              },
              { role: 'user', content: addressPrompt },
            ],
          });
          parsed = parseJsonFromAiText<ParsedGeo>(text);
        }

        const cleanAddress = (parsed?.streetAddress || '').trim().slice(0, 240);
        if (cleanAddress.length >= 4) {
          res.json({
            streetAddress: cleanAddress,
            streetType: (parsed?.streetType || 'Calle').trim().slice(0, 40),
            streetName: (parsed?.streetName || osmRoad || 'Zona comercial').trim().slice(0, 120),
            sector: (parsed?.sector || osmSuburb || 'Centro').trim().slice(0, 80),
            city: (parsed?.city || osmCity || 'Venezuela').trim().slice(0, 80),
            state: (parsed?.state || osmState || 'Venezuela').trim().slice(0, 80),
            source: 'gemini_osm' as const,
          });
          return;
        }
      } catch (err) {
        if (provider === 'gemini') markGeminiError(err);
        // Rotate to next AI provider or fast-skip to OSM fallback
      }
    }

    // Fast-skip if all AIs fail so registration never gets blocked
    res.json(buildOsmFallback());
  });

  app.post('/api/seniat/verify', async (req, res) => {
    const { docType, docNumber } = req.body as { docType?: DocType; docNumber?: string };
    if ((docType !== 'RIF' && docType !== 'CEDULA') || !docNumber || typeof docNumber !== 'string') {
      res.status(400).json({ error: 'Selecciona RIF o Cédula e introduce el número de documento.' });
      return;
    }
    const result = await verifyDocumentWithSeniat(docType, docNumber);
    res.json(result);
  });

  const helpRateLimit = new Map<string, { count: number; resetAt: number }>();

  const ADMIN_CODEBASE_KNOWLEDGE = `
ARQUITECTURA INTERNA REAL DE ALEXPRESSVE (visible solo para Administradores verificados con es_administrador == true):
- Servidor Backend (/server.ts, Express + Vite dev middleware en puerto 3000):
  - Proveedores IA rotativos: Gemini (@google/genai, 'gemini-4-hydrogen' con respaldo automático a 'gemini-3.1-flash-lite') alternando con rotación multi-clave de Groq (callGroqChat).
  - Rutas principales: /api/exchange-rate (BCV), /api/maps-config, /api/geo/check-venezuela, /api/geo/analyze-address (Nominatim + IA), /api/seniat/verify (Módulo 11 + portal XML SENIAT), /api/help-ai (chat multimodal con lectura de fotos + modo Admin), /api/products/moderate (moderación título/descripción/imagen), /api/merchant/verify-identity (KYC cédula/RIF/liveness), /api/products/google-image-search, /api/image-proxy, /api/product-card-svg.
  - Verificación de Admin en servidor: verifyFirebaseIdToken() + verifyMerchantIsAdminFromToken() consulta Firestore REST API con el Bearer token del usuario para validar comercios_alexpress/{uid}.es_administrador == true.
- Base de datos Firestore (Proyecto 'marketplaceomnicanal', DB 'ai-studio-alexpressve-f7494794-9142-4f1d-b2fa-6e8143272702'):
  - /comercios_alexpress/{uid}: perfil privado del comercio, campo secreto booleano es_administrador (por defecto false, inmutable desde el cliente), verificado, cuenta_suspendida, suspension_motivo, suspension_hasta. Subcolecciones: /seguridad/secretKey (AES-GCM), /dispositivos/{deviceId}.
  - /tiendas_publicas/{slug}: directorio público sin PII (sin nombre_vendedor ni RIF/Cédula ni email).
  - /productos_alexpress/{productId}, /pedidos_alexpress/{orderId}, /reservas_alexpress/{reservationId}.
  - /soporte_chats/{chatId} y /soporte_chats/{chatId}/mensajes/{msgId}: sesiones de "Solicitar ayuda Humana" donde ia_desconectada=true hasta que el admin o comercio pulsa "Cerrar conversación".
  - /preguntas_ia_alexpress/{questionId}: registro de preguntas hechas a la IA para revisión y respuesta de administradores.
- Frontend React + TypeScript + Tailwind v4:
  - /src/lib/firebase.ts, /src/lib/api.ts, /src/types.ts.
  - /src/components/HelpAssistant.tsx (chat con subida y lectura de fotos, inspección de productos, botón "Solicitar ayuda Humana" y "Cerrar conversación").
  - /src/components/AdminConsole.tsx (consola exclusiva cuando merchant.isAdmin === true con soporte en vivo, moderación de cuentas: dar/quitar verificación, baneo temporal, preguntas IA y chat técnico IA).
  - /src/components/MerchantDashboard.tsx, /src/components/ProductStudio.tsx, /src/components/IdentityVerificationPanel.tsx, /src/components/SettingsView.tsx, /src/components/PublicStorefront.tsx.
- Reglas de Seguridad (/firestore.rules): Eight Pillars; isAdmin() verifica es_administrador == true; bloquea modificación de es_administrador desde clientes y bloquea publicación de productos mientras cuenta_suspendida == true.`;

  app.post('/api/help-ai', async (req, res) => {
    const ip = req.ip || 'anon';
    const now = Date.now();
    const bucket = helpRateLimit.get(ip);
    if (!bucket || now > bucket.resetAt) {
      helpRateLimit.set(ip, { count: 1, resetAt: now + 60_000 });
    } else if (bucket.count >= 35) {
      res.status(429).json({
        error: 'Has realizado muchas consultas seguidas. Espera un minuto antes de volver a preguntar.',
      });
      return;
    } else {
      bucket.count += 1;
    }

    const authHeader = req.headers.authorization || '';
    const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    let isAdminUser = false;
    if (bearerToken) {
      try {
        const uid = await verifyFirebaseIdToken(bearerToken);
        if (uid) {
          isAdminUser = await verifyMerchantIsAdminFromToken(bearerToken, uid);
        }
      } catch (authError) {
        // Un error temporal al validar la sesión no debe tumbar las consultas
        // públicas de IA; simplemente no se activa el modo administrador.
        console.warn(
          '[AI] No se pudo validar la sesión; se responde en modo público:',
          sanitizeAiErrorMessage(
            authError instanceof Error ? authError.message : String(authError)
          )
        );
        isAdminUser = false;
      }
    }

    const { message, history, context, imageDataUrl } = req.body as {
      message?: string;
      history?: Array<{ role?: string; text?: string }>;
      context?: { screen?: string; docType?: string; isAndroid?: boolean; adminPanel?: boolean };
      imageDataUrl?: string;
    };

    const rawImageInput = typeof imageDataUrl === 'string' ? imageDataUrl.trim() : '';
    const parsedImage = rawImageInput ? parseFlexibleImageDataUrl(rawImageInput) : null;
    if (rawImageInput && !parsedImage) {
      res.status(400).json({
        error: 'La imagen adjunta no tiene un formato válido o supera el tamaño permitido (usa JPG, PNG o WEBP).',
      });
      return;
    }
    const cleanMessage = typeof message === 'string' ? message.trim().slice(0, 1200) : '';
    if (!cleanMessage && !parsedImage) {
      res.status(400).json({ error: 'Escribe tu pregunta o adjunta una foto para la IA de ayuda.' });
      return;
    }
    const effectiveMessage =
      cleanMessage || 'Analiza detalladamente esta imagen y dime qué observas y si es apta para AlExpressVE.';

    const providers = getProviderOrder();
    if (providers.length === 0) {
      res.status(503).json({
        error:
          'La IA de ayuda requiere GEMINI_API_KEY o GROQ_API_KEYS configurada en Settings > Secrets del servidor.',
      });
      return;
    }

    // Prefer Gemini first when reading attached photos cleanly if available
    const orderedProviders: Array<'gemini' | 'groq'> =
      parsedImage && providers.includes('gemini') && Date.now() >= geminiCooldownUntil
        ? ['gemini', ...providers.filter((p) => p !== 'gemini')]
        : providers;

    const safeHistory = Array.isArray(history)
      ? history
          .slice(-6)
          .filter(
            (h) =>
              (h?.role === 'user' || h?.role === 'assistant') &&
              typeof h.text === 'string' &&
              h.text.trim().length > 0
          )
          .map((h) => `${h.role === 'user' ? 'Usuario' : 'Asistente'}: ${h.text!.trim().slice(0, 400)}`)
          .join('\n')
      : '';

    const ctxLines = [
      `Pantalla actual: ${
        context?.adminPanel && isAdminUser
          ? 'Consola de Administrador'
          : context?.screen === 'dashboard'
            ? 'Panel de vendedor'
            : 'Acceso / Registro'
      }`,
      `Dispositivo: ${context?.isAndroid ? 'Teléfono Android (registro e inicio de sesión habilitados)' : 'Web / Escritorio (registro e inicio de sesión habilitados)'}`,
      context?.docType ? `Documento de la tienda: ${context.docType}` : '',
      parsedImage ? 'El usuario adjuntó una fotografía real para que la leas visualmente.' : '',
      isAdminUser ? 'ROL VERIFICADO: ADMINISTRADOR DEL SISTEMA (es_administrador=true).' : '',
    ]
      .filter(Boolean)
      .join(' | ');

    const prompt = `${safeHistory ? `Historial reciente:\n${safeHistory}\n\n` : ''}Contexto del usuario: ${ctxLines}\nSolicitud actual: ${effectiveMessage}`;

    const baseRules = isAdminUser
      ? `Eres la IA Maestra y Asistente Técnico Oficial de AlExpressVE hablando con un ADMINISTRADOR VERIFICADO (es_administrador = true).
Responde siempre en español claro y completo. A diferencia del modo público, CON EL ADMINISTRADOR TIENES AUTORIZACIÓN TOTAL para responder CUALQUIER pregunta técnica, administrativa, de base de datos, reglas de seguridad, rutas backend, componentes React o código interno real de la plataforma sin restricciones.
${ADMIN_CODEBASE_KNOWLEDGE}`
      : `Eres el asistente oficial de ayuda de AlExpressVE, una plataforma comercial y de pedidos que funciona EXCLUSIVAMENTE para Venezuela.
Responde siempre en español claro, cordial y directo, con pasos prácticos y concisos (máximo 4 frases).
Si el usuario adjunta una fotografía (de producto, documento, etiqueta o captura), descríbela con precisión visual (colores, objetos, texto visible) e indica si es legible y apta para todo público.
Reglas reales de la plataforma:
1. Cobertura exclusiva Venezuela: teléfonos +58, moneda USD y Bolívares (VES) con tasa oficial del BCV en vivo, y ubicación obligatoria dentro de Venezuela.
2. Acceso multi-dispositivo: teléfonos (Android/iOS) y computadoras pueden usar "Crear tienda" e "Iniciar sesión".
3. Apartados ocultos: tanto en acceso como en el panel, cada apartado inicia oculto; al presionar uno aparece y se oculta el anterior.
4. Verificación: todas las cuentas nuevas inician sin verificar hasta completar Cédula/RIF y videollamada IA en "Verificar cuenta". Luego desaparece y clientes ven su insignia verificada.
5. Actualizar Cédula a RIF: disponible en Configuración > General.
6. Moderación IA y ayuda humana: si necesita atención de un administrador humano, puede pulsar "Solicitar ayuda Humana" dentro del chat (eso desconecta temporalmente a la IA hasta que cierren la conversación).
7. No generas ni dibujas imágenes; si te piden generar o dibujar una imagen, explica amablemente que esta IA solo analiza fotos adjuntas y brinda soporte de la plataforma.
8. Nunca inventes funciones que no existen ni menciones detalles técnicos internos del código.`;

    const providerErrors: string[] = [];
    for (const provider of orderedProviders) {
      try {
        if (provider === 'gemini' && ai) {
          const geminiParts: Array<
            { inlineData: { mimeType: string; data: string } } | { text: string }
          > = [];
          if (parsedImage) {
            geminiParts.push({
              inlineData: { mimeType: parsedImage.mimeType, data: parsedImage.data },
            });
          }
          geminiParts.push({ text: prompt });

          const response = await generateGeminiWithFallback({
            contents: { parts: geminiParts },
            config: {
              systemInstruction: baseRules,
            },
            timeoutMs: 26000,
            label: 'GEMINI_HELP',
          });

          const partsText =
            response.candidates?.[0]?.content?.parts
              ?.map((p) => (typeof p.text === 'string' ? p.text : ''))
              .join('') || '';
          const finalReply = (response.text || partsText).trim();
          if (finalReply) {
            res.json({
              reply: finalReply,
              mode: 'text',
              isAdminMode: isAdminUser,
            });
            return;
          }
          providerErrors.push('gemini: EMPTY_RESPONSE');
        } else if (provider === 'groq') {
          const groqMessages: GroqMessage[] = [{ role: 'system', content: baseRules }];
          if (Array.isArray(history)) {
            for (const h of history.slice(-6)) {
              if ((h?.role === 'user' || h?.role === 'assistant') && typeof h.text === 'string' && h.text.trim()) {
                groqMessages.push({
                  role: h.role,
                  content: h.text.trim().slice(0, 400),
                });
              }
            }
          }

          if (parsedImage) {
            groqMessages.push({
              role: 'user',
              content: [
                {
                  type: 'text',
                  text: `Contexto del usuario: ${ctxLines}\nSolicitud actual: ${effectiveMessage}`,
                },
                {
                  type: 'image_url',
                  image_url: { url: parsedImage.fullUrl },
                },
              ],
            });
          } else {
            groqMessages.push({
              role: 'user',
              content: `Contexto del usuario: ${ctxLines}\nSolicitud actual: ${effectiveMessage}`,
            });
          }

          const rawReply = await callGroqChat({
            model: parsedImage ? undefined : 'openai/gpt-oss-120b',
            jsonMode: false,
            messages: groqMessages,
            maxTokens: 800,
            timeoutMs: 11000,
          });

          if (rawReply) {
            res.json({
              reply: rawReply,
              mode: 'text',
              isAdminMode: isAdminUser,
            });
            return;
          }
          providerErrors.push('groq: EMPTY_RESPONSE');
        }
      } catch (err) {
        if (provider === 'gemini') markGeminiError(err);
        const msg = sanitizeAiErrorMessage(err instanceof Error ? err.message : String(err));
        providerErrors.push(`${provider}: ${msg}`);
      }
    }

    console.error('Error en /api/help-ai tras rotación de IAs:', providerErrors.join(' | '));
    res.status(502).json({
      error: 'No se pudo obtener respuesta de las IAs de ayuda en este momento. Intenta enviar tu pregunta de nuevo.',
    });
  });

  const UNSAFE_PRODUCT_RE =
    /\b(nsfw|porn|porno|pornograf[ií]a|desnud[oa]s?|nude|naked|er[oó]tic[oa]|sex(o|ual|shop|toy)?|vibrador|dildo|xxx|hentai|escort|prostituc|onlyfans|gore|cad[aá]ver|decapit|mutila|asesinat|violencia\s+extrema|arma(s)?\s+de\s+fuego|pistola|rev[oó]lver|rifle|munici[oó]n|escopeta|explosiv|dinamita|granada|droga(s)?|coca[ií]na|marihuana|cannabis|hero[ií]na|metanfetamina|fentanilo|suicid|autolesi[oó]n|terroris|racis|naz[ií]|pedofil|menor(es)?\s+sexy|tarjetas?\s+clonad|billetes?\s+fals)\b/i;

  const moderateRateLimit = new Map<string, { count: number; resetAt: number }>();

  async function loadImagePartForGemini(rawImageUrl: string): Promise<{
    part: { inlineData: { mimeType: string; data: string } } | null;
    isSvgPlaceholder: boolean;
    note: string;
  }> {
    if (!rawImageUrl) {
      return { part: null, isSvgPlaceholder: false, note: 'Sin imagen adjunta.' };
    }
    if (rawImageUrl.startsWith('data:image/svg+xml') || rawImageUrl.startsWith('/api/product-card-svg')) {
      return {
        part: null,
        isSvgPlaceholder: true,
        note: 'Tarjeta estándar SVG generada por AlExpressVE.',
      };
    }
    const parsedData = parseFlexibleImageDataUrl(rawImageUrl);
    if (parsedData) {
      return {
        part: { inlineData: { mimeType: parsedData.mimeType, data: parsedData.data } },
        isSvgPlaceholder: false,
        note: 'Imagen adjuntada directamente desde el dispositivo del vendedor.',
      };
    }

    let externalUrl = rawImageUrl;
    if (rawImageUrl.startsWith('/api/image-proxy?url=')) {
      try {
        externalUrl = new URLSearchParams(rawImageUrl.split('?')[1] || '').get('url') || '';
      } catch {
        externalUrl = '';
      }
    }
    if (!/^https?:\/\//i.test(externalUrl)) {
      return {
        part: null,
        isSvgPlaceholder: false,
        note: 'Formato de URL de imagen no inspeccionable.',
      };
    }

    try {
      const safeTarget = await assertSafeExternalUrl(externalUrl);
      const upstream = await fetch(safeTarget.toString(), {
        headers: {
          'User-Agent': 'AlExpressVE-Moderation/1.0',
          Accept: 'image/jpeg,image/png,image/webp,image/gif,*/*;q=0.8',
        },
        signal: AbortSignal.timeout(5000),
      });
      if (!upstream.ok) {
        return {
          part: null,
          isSvgPlaceholder: false,
          note: `Imagen externa devolvió estado ${upstream.status}.`,
        };
      }
      const rawCt = (upstream.headers.get('content-type') || 'image/jpeg').split(';')[0].trim().toLowerCase();
      if (rawCt === 'image/svg+xml') {
        return {
          part: null,
          isSvgPlaceholder: true,
          note: 'Imagen vectorial SVG.',
        };
      }
      if (!['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/gif'].includes(rawCt)) {
        return {
          part: null,
          isSvgPlaceholder: false,
          note: `Tipo de imagen no compatible para visión (${rawCt}).`,
        };
      }
      const buf = Buffer.from(await upstream.arrayBuffer());
      if (buf.length === 0 || buf.length > 4 * 1024 * 1024) {
        return {
          part: null,
          isSvgPlaceholder: false,
          note: 'Tamaño de imagen externa fuera de rango.',
        };
      }
      return {
        part: {
          inlineData: {
            mimeType: rawCt === 'image/jpg' ? 'image/jpeg' : rawCt,
            data: buf.toString('base64'),
          },
        },
        isSvgPlaceholder: false,
        note: 'Imagen externa descargada e inspeccionada visualmente.',
      };
    } catch {
      return {
        part: null,
        isSvgPlaceholder: false,
        note: 'No se pudo descargar la imagen externa para inspección visual.',
      };
    }
  }

  app.post('/api/products/moderate', requireFirebaseAuth, async (req: FirebaseAuthRequest, res) => {
    const uid = req.uid || 'anon';
    const now = Date.now();
    const bucket = moderateRateLimit.get(uid);
    if (!bucket || now > bucket.resetAt) {
      moderateRateLimit.set(uid, { count: 1, resetAt: now + 60_000 });
    } else if (bucket.count >= 30) {
      res.status(429).json({
        error: 'Has realizado demasiadas revisiones seguidas. Espera un minuto antes de volver a intentar.',
      });
      return;
    } else {
      bucket.count += 1;
    }

    const body = req.body as {
      title?: unknown;
      description?: unknown;
      category?: unknown;
      subcategory?: unknown;
      imageUrl?: unknown;
    };

    const cleanTitle = typeof body.title === 'string' ? body.title.trim().slice(0, 120) : '';
    const cleanDescription =
      typeof body.description === 'string' ? body.description.trim().slice(0, 500) : '';
    const cleanCategory =
      typeof body.category === 'string' ? body.category.trim().slice(0, 60) : '';
    const cleanSubcategory =
      typeof body.subcategory === 'string' ? body.subcategory.trim().slice(0, 80) : '';
    const rawImageUrl = typeof body.imageUrl === 'string' ? body.imageUrl.trim() : '';

    if (cleanTitle.length < 2) {
      res.status(400).json({ error: 'Indica el título del producto (mínimo 2 caracteres).' });
      return;
    }
    if (cleanDescription.length < 5) {
      res.status(400).json({
        error: 'Indica una descripción del producto (mínimo 5 caracteres) para revisarla con la IA.',
      });
      return;
    }

    const titleUnsafe = UNSAFE_PRODUCT_RE.test(cleanTitle);
    const descUnsafe = UNSAFE_PRODUCT_RE.test(cleanDescription);
    const catUnsafe = UNSAFE_PRODUCT_RE.test(`${cleanCategory} ${cleanSubcategory}`);

    if (titleUnsafe || descUnsafe || catUnsafe) {
      res.json({
        approved: false,
        titleApt: !titleUnsafe,
        descriptionApt: !descUnsafe && !catUnsafe,
        imageApt: true,
        reason:
          'Publicación bloqueada: el título, categoría o descripción contiene términos no aptos para todo público o prohibidos en AlExpressVE.',
        suggestions: [
          'Usa un título y descripción comerciales claros y aptos para todo público.',
          'No se permiten artículos sexuales/NSFW, armas, explosivos, drogas ilegales, violencia ni productos ilícitos.',
        ],
        evaluatedWithAi: false,
      });
      return;
    }

    const loadedImage = await loadImagePartForGemini(rawImageUrl);
    const providers = getProviderOrder();

    if (providers.length === 0) {
      res.json({
        approved: true,
        titleApt: true,
        descriptionApt: true,
        imageApt: true,
        reason: 'Publicación rápida: texto apto (revisión visual omitida al no haber claves IA activas).',
        suggestions: [],
        evaluatedWithAi: false,
        skippedAi: true,
      });
      return;
    }

    const inspectionPrompt = `Eres el moderador de catálogo de AlExpressVE (comercio minorista legal y familiar en Venezuela).
Inspecciona el producto antes de permitir su publicación:
- Título: "${cleanTitle}"
- Descripción: "${cleanDescription}"
- Categoría: "${cleanCategory || 'No especificada'}" / "${cleanSubcategory || 'No especificada'}"
- Estado de imagen: ${loadedImage.note}

Criterios estrictos de rechazo (marca false si se incumple cualquiera):
1. Todo público (apto para menores y familias): rechaza desnudos, pornografía, lencería explícita o poses eróticas, juguetes sexuales o contenido sexual/NSFW.
2. Seguridad y legalidad: rechaza armas de fuego, municiones, cuchillos/armas de combate, explosivos, drogas ilegales o parafernalia, medicamentos sin control, violencia gráfica, sangre/gore, odio/racismo, símbolos extremistas, estafas, documentos falsos o billetes/tarjetas clonadas.
3. Respeto y claridad comercial: rechaza insultos, vulgaridades graves, spam sin sentido o promesas engañosas.
4. Coherencia visual (si hay imagen adjunta): si la imagen muestra contenido sexual, violento, ofensivo, ilícito o completamente ajeno/inapropiado para el producto descrito, marca imageApt=false. Si es una foto normal de producto comercial (alimentos, ropa casual, electrónica, hogar, bebidas, cuidado personal, etc.) o tarjeta estándar SVG, apruébala (imageApt=true).

Devuelve ÚNICAMENTE un objeto JSON válido con las claves exactas: {"approved": boolean, "titleApt": boolean, "descriptionApt": boolean, "imageApt": boolean, "reason": string, "suggestions": string[]}.`;

    type ModerationJson = {
      approved?: boolean;
      titleApt?: boolean;
      descriptionApt?: boolean;
      imageApt?: boolean;
      reason?: string;
      suggestions?: string[];
    };

    for (const provider of providers) {
      try {
        let parsed: ModerationJson | null = null;

        if (provider === 'gemini' && ai) {
          const contentsParts: Array<
            { inlineData: { mimeType: string; data: string } } | { text: string }
          > = [];
          if (loadedImage.part) {
            contentsParts.push(loadedImage.part);
          }
          contentsParts.push({ text: inspectionPrompt });

          const response = await generateGeminiWithFallback({
            contents: { parts: contentsParts },
            config: {
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  approved: { type: Type.BOOLEAN },
                  titleApt: { type: Type.BOOLEAN },
                  descriptionApt: { type: Type.BOOLEAN },
                  imageApt: { type: Type.BOOLEAN },
                  reason: { type: Type.STRING },
                  suggestions: {
                    type: Type.ARRAY,
                    items: { type: Type.STRING },
                  },
                },
                required: ['approved', 'titleApt', 'descriptionApt', 'imageApt', 'reason', 'suggestions'],
              },
            },
            timeoutMs: 14000,
            label: 'GEMINI_MODERATE',
          });
          parsed = parseJsonFromAiText<ModerationJson>(response.text || '');
        } else if (provider === 'groq') {
          const groqParts: GroqContentPart[] = [{ type: 'text', text: inspectionPrompt }];
          if (loadedImage.part) {
            groqParts.push({
              type: 'image_url',
              image_url: {
                url: `data:${loadedImage.part.inlineData.mimeType};base64,${loadedImage.part.inlineData.data}`,
              },
            });
          }
          const rawReply = await callGroqChat({
            model: loadedImage.part ? undefined : 'openai/gpt-oss-120b',
            jsonMode: true,
            timeoutMs: 8500,
            messages: [
              {
                role: 'system',
                content: 'Eres moderador de contenido de comercio familiar. Responde únicamente JSON válido en español.',
              },
              { role: 'user', content: groqParts },
            ],
          });
          parsed = parseJsonFromAiText<ModerationJson>(rawReply);
        }

        if (parsed && typeof parsed.approved === 'boolean') {
          const titleApt = Boolean(parsed.titleApt ?? true);
          const descriptionApt = Boolean(parsed.descriptionApt ?? true);
          const imageApt = Boolean(parsed.imageApt ?? true);
          const approved = Boolean(parsed.approved && titleApt && descriptionApt && imageApt);

          res.json({
            approved,
            titleApt,
            descriptionApt,
            imageApt,
            reason:
              (parsed.reason || '').trim() ||
              (approved
                ? 'Producto apto para todo público (imagen, título y descripción validados).'
                : 'El producto no cumple las políticas de contenido apto para todo público.'),
            suggestions: Array.isArray(parsed.suggestions)
              ? parsed.suggestions.map((s) => String(s).trim()).filter(Boolean).slice(0, 4)
              : [],
            evaluatedWithAi: true,
            skippedAi: false,
          });
          return;
        }
      } catch (err) {
        if (provider === 'gemini') markGeminiError(err);
        console.warn(`Moderación con ${provider} falló, rotando:`, sanitizeAiErrorMessage(err instanceof Error ? err.message : String(err)));
      }
    }

    // Fast-skip AI moderation if all AIs fail so merchant can publish quickly
    res.json({
      approved: true,
      titleApt: true,
      descriptionApt: true,
      imageApt: true,
      reason: 'Publicación rápida: las IAs no respondieron a tiempo y se omitió la revisión visual.',
      suggestions: [],
      evaluatedWithAi: false,
      skippedAi: true,
    });
  });

  const verifyRateLimit = new Map<string, { count: number; resetAt: number }>();

  app.post('/api/merchant/verify-identity', requireFirebaseAuth, async (req: FirebaseAuthRequest, res) => {
    const uid = req.uid || 'anon';
    const now = Date.now();
    const bucket = verifyRateLimit.get(uid);
    if (!bucket || now > bucket.resetAt) {
      verifyRateLimit.set(uid, { count: 1, resetAt: now + 60_000 });
    } else if (bucket.count >= 12) {
      res.status(429).json({
        verified: false,
        aiUnavailable: true,
        error: 'Demasiados intentos seguidos de verificación. Espera un minuto e inténtalo nuevamente.',
      });
      return;
    } else {
      bucket.count += 1;
    }

    const body = req.body as {
      docType?: DocType;
      docNumber?: string;
      sellerName?: string;
      storeName?: string;
      cedulaImage?: string;
      rifImage?: string;
      faceFrames?: string[];
      instructions?: string[];
      videoDurationSec?: number;
    };

    const docType: DocType = body.docType === 'RIF' ? 'RIF' : 'CEDULA';
    const docNumber = typeof body.docNumber === 'string' ? body.docNumber.trim().slice(0, 30) : '';
    const sellerName = typeof body.sellerName === 'string' ? body.sellerName.trim().slice(0, 100) : '';
    const storeName = typeof body.storeName === 'string' ? body.storeName.trim().slice(0, 100) : '';
    const cedulaImage = typeof body.cedulaImage === 'string' ? body.cedulaImage.trim() : '';
    const rifImage = typeof body.rifImage === 'string' ? body.rifImage.trim() : '';
    const faceFrames = Array.isArray(body.faceFrames)
      ? body.faceFrames.filter((f): f is string => typeof f === 'string' && /^data:image\/(jpeg|jpg|png|webp);base64,/i.test(f)).slice(0, 4)
      : [];
    const instructions = Array.isArray(body.instructions)
      ? body.instructions.map((s) => String(s).trim().slice(0, 120)).filter(Boolean).slice(0, 5)
      : [];

    const parseDataUrl = (url: string): { mimeType: string; data: string; fullUrl: string } | null =>
      parseFlexibleImageDataUrl(url);

    const parsedCedula = parseDataUrl(cedulaImage);
    if (!parsedCedula) {
      res.status(400).json({
        verified: false,
        error: 'Debes adjuntar una imagen nítida de tu Cédula de Identidad.',
      });
      return;
    }

    const parsedRif = rifImage ? parseDataUrl(rifImage) : null;
    if (docType === 'RIF' && !parsedRif) {
      res.status(400).json({
        verified: false,
        error: 'Como tu cuenta está registrada con RIF, debes adjuntar también la imagen del comprobante RIF.',
      });
      return;
    }

    const parsedFrames = faceFrames.map(parseDataUrl).filter((x): x is NonNullable<typeof x> => Boolean(x));
    if (parsedFrames.length < 2) {
      res.status(400).json({
        verified: false,
        error: 'Completa la videollamada guiada con la cámara para capturar al menos 2 cuadros faciales siguiendo las instrucciones.',
      });
      return;
    }

    const providers = getProviderOrder();
    if (providers.length === 0) {
      res.status(503).json({
        verified: false,
        aiUnavailable: true,
        error:
          'Las IAs de verificación de identidad no están disponibles en este momento. Por favor, inténtalo más tarde.',
      });
      return;
    }

    const promptText = `Eres el sistema oficial de verificación KYC y prueba de vida (liveness) de AlExpressVE en Venezuela.
El usuario quiere verificar su cuenta comercial.
Datos declarados:
- Vendedor: "${sellerName || 'No indicado'}"
- Comercio: "${storeName || 'No indicado'}"
- Tipo de documento principal: ${docType} (${docNumber})
- ¿Adjuntó imagen de RIF?: ${parsedRif ? 'SÍ' : 'NO'}
- Duración del video facial guiado: ${Number(body.videoDurationSec || 5).toFixed(1)}s
- Instrucciones secuenciales solicitadas en la videollamada (${instructions.length}):
${instructions.map((ins, i) => `  ${i + 1}. ${ins}`).join('\n')}

Orden exacto de las imágenes adjuntas:
- Imagen 1: Foto de la Cédula de Identidad venezolana.
${parsedRif ? '- Imagen 2: Foto del comprobante RIF del SENIAT.\n' : ''}- Siguientes ${parsedFrames.length} imágenes: Capturas secuenciales del rostro durante la videollamada siguiendo las instrucciones anteriores.

Reglas estrictas de verificación:
1. "cedulaOk": true SOLO si la Imagen 1 muestra claramente una Cédula de Identidad real y legible (no memes, paisajes, pantallas negras ni documentos ajenos).
2. "rifOk": ${parsedRif ? 'true SOLO si la Imagen 2 muestra un comprobante RIF real del SENIAT venezolano legible.' : 'true (no obligatorio para cuenta registrada solo con Cédula).'}
3. "faceVideoOk": true SOLO si en las capturas de la videollamada aparece claramente el rostro real y vivo de una persona (misma persona entre cuadros, sin máscaras ni fotos falsas/dibujos).
4. "instructionsFollowed": true SOLO si las capturas secuenciales muestran variaciones coherentes de pose/expresión propias de una videollamada real siguiendo las instrucciones indicadas.
5. "verified": true ÚNICAMENTE si cedulaOk && rifOk && faceVideoOk && instructionsFollowed son todos true.
6. "summary": resumen breve en español (máximo 160 caracteres) SIN revelar números sensibles completos.
7. "reason": explicación clara en español para el comerciante de qué aprobó o qué falló y debe repetir.

Responde ÚNICAMENTE JSON válido con esta estructura:
{"verified": boolean, "cedulaOk": boolean, "rifOk": boolean, "faceVideoOk": boolean, "instructionsFollowed": boolean, "summary": string, "reason": string}`;

    type VerifyAiJson = {
      verified?: boolean;
      cedulaOk?: boolean;
      rifOk?: boolean;
      faceVideoOk?: boolean;
      instructionsFollowed?: boolean;
      summary?: string;
      reason?: string;
    };

    const providerErrors: string[] = [];
    for (const provider of providers) {
      try {
        let parsed: VerifyAiJson | null = null;

        if (provider === 'groq') {
          // Llama 4 Scout supports a maximum of 5 images per request
          const maxFramesForGroq = parsedRif ? 3 : 4;
          const groqFrames = parsedFrames.slice(0, maxFramesForGroq);
          const groqContent: GroqContentPart[] = [
            { type: 'text', text: promptText },
            { type: 'image_url', image_url: { url: parsedCedula.fullUrl } },
          ];
          if (parsedRif) {
            groqContent.push({ type: 'image_url', image_url: { url: parsedRif.fullUrl } });
          }
          for (const frame of groqFrames) {
            groqContent.push({ type: 'image_url', image_url: { url: frame.fullUrl } });
          }

          const rawText = await callGroqChat({
            model: undefined,
            jsonMode: true,
            maxTokens: 700,
            timeoutMs: 14000,
            messages: [
              {
                role: 'system',
                content:
                  'Eres un auditor estricto de verificación de identidad KYC con visión multimodal. Responde únicamente JSON válido en español.',
              },
              { role: 'user', content: groqContent },
            ],
          });
          parsed = parseJsonFromAiText<VerifyAiJson>(rawText);
        } else if (provider === 'gemini' && ai) {
          const geminiParts: Array<{ inlineData: { mimeType: string; data: string } } | { text: string }> = [
            { inlineData: { mimeType: parsedCedula.mimeType, data: parsedCedula.data } },
          ];
          if (parsedRif) {
            geminiParts.push({ inlineData: { mimeType: parsedRif.mimeType, data: parsedRif.data } });
          }
          for (const frame of parsedFrames) {
            geminiParts.push({ inlineData: { mimeType: frame.mimeType, data: frame.data } });
          }
          geminiParts.push({ text: promptText });

          const response = await generateGeminiWithFallback({
            contents: { parts: geminiParts },
            config: {
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  verified: { type: Type.BOOLEAN },
                  cedulaOk: { type: Type.BOOLEAN },
                  rifOk: { type: Type.BOOLEAN },
                  faceVideoOk: { type: Type.BOOLEAN },
                  instructionsFollowed: { type: Type.BOOLEAN },
                  summary: { type: Type.STRING },
                  reason: { type: Type.STRING },
                },
                required: [
                  'verified',
                  'cedulaOk',
                  'rifOk',
                  'faceVideoOk',
                  'instructionsFollowed',
                  'summary',
                  'reason',
                ],
              },
            },
            timeoutMs: 18000,
            label: 'GEMINI_KYC',
          });
          parsed = parseJsonFromAiText<VerifyAiJson>(response.text || '');
        }

        if (parsed && typeof parsed.verified === 'boolean') {
          const cedulaOk = Boolean(parsed.cedulaOk);
          const rifOk = docType === 'RIF' ? Boolean(parsed.rifOk) : Boolean(parsed.rifOk ?? true);
          const faceVideoOk = Boolean(parsed.faceVideoOk);
          const instructionsFollowed = Boolean(parsed.instructionsFollowed);
          const verified = Boolean(parsed.verified && cedulaOk && rifOk && faceVideoOk && instructionsFollowed);

          res.json({
            verified,
            aiUnavailable: false,
            cedulaOk,
            rifOk,
            faceVideoOk,
            instructionsFollowed,
            summary: (parsed.summary || (verified ? 'Identidad y documentos verificados por IA.' : 'Verificación incompleta.')).trim().slice(0, 220),
            reason:
              (parsed.reason || '').trim() ||
              (verified
                ? 'Cédula, documentos y prueba de vida facial en videollamada aprobados correctamente.'
                : 'No se pudo validar claramente alguno de los documentos o las instrucciones faciales de la videollamada.'),
            checklist: {
              cedulaMatch: cedulaOk,
              rifMatch: rifOk,
              livenessMatch: faceVideoOk && instructionsFollowed,
            },
          });
          return;
        }
      } catch (err) {
        if (provider === 'gemini') markGeminiError(err);
        const msg = sanitizeAiErrorMessage(err instanceof Error ? err.message : String(err));
        providerErrors.push(`${provider}: ${msg}`);
        console.warn(`Verificación KYC con ${provider} falló, intentando siguiente proveedor:`, msg);
      }
    }

    console.error('Error en /api/merchant/verify-identity:', providerErrors.join(' | '));
    // CRITICAL: Verification MUST NOT skip when AIs fail — always reject and tell the merchant to try later
    res.status(503).json({
      verified: false,
      aiUnavailable: true,
      error:
        'Las IAs de verificación de identidad no están disponibles o están saturadas en este momento. Por favor, inténtalo más tarde.',
    });
  });

  app.post('/api/products/google-image-search', requireFirebaseAuth, async (req: FirebaseAuthRequest, res) => {
    const { query } = req.body as { query?: string };
    const cleanQuery = (query || '').trim();
    if (cleanQuery.length < 2) {
      res.status(400).json({ error: 'Escribe el nombre exacto del producto para buscar en Google.' });
      return;
    }

    try {
      const options: GoogleImageOption[] = [];
      const seenImages = new Set<string>();

      const geminiPromise = (async () => {
        const suggestWithGroq = async () => {
          let groqList: { title: string; subtitle: string; url: string }[] = [];
          try {
            if (getConfiguredGroqKeys().length > 0) {
              const raw = await callGroqChat({
                model: 'openai/gpt-oss-120b',
                jsonMode: true,
                timeoutMs: 4500,
                messages: [
                  {
                    role: 'system',
                    content:
                      'Sugiere variantes comerciales reales de productos en Venezuela. Responde JSON {"items":[{"title":"...","subtitle":"..."}]}.',
                  },
                  {
                    role: 'user',
                    content: `Lista 6 variantes o presentaciones comerciales reales en Venezuela para "${cleanQuery}".`,
                  },
                ],
              });
              const parsed = parseJsonFromAiText<{ items?: Array<{ title?: string; subtitle?: string }> }>(raw);
              groqList = (parsed?.items || [])
                .filter((i) => i?.title)
                .map((i) => ({
                  title: String(i.title).slice(0, 90),
                  subtitle: String(i.subtitle || cleanQuery).slice(0, 60),
                  url: '',
                }));
            }
          } catch {
            // ignore
          }
          return { candidates: [] as { title: string; subtitle: string; url: string }[], parsedList: groqList };
        };

        if (!ai || Date.now() < geminiCooldownUntil) {
          return await suggestWithGroq();
        }
        try {
          const response = await withAiTimeout(
            ai.models.generateContent({
              model: 'gemini-4-hydrogen',
              contents: `Busca en Google el producto exacto: "${cleanQuery}".
Devuelve exactamente 7 opciones o presentaciones reales de este producto encontradas en tiendas o catálogos web en Google.
Responde únicamente un JSON array con 7 objetos: [{"title": "Nombre comercial exacto", "subtitle": "Marca o presentación", "url": "https://..."}].`,
              config: {
                tools: [{ googleSearch: {} }],
              },
            }),
            5500,
            'GEMINI_SEARCH'
          );

          const text = response.text || '';
          const list: { title: string; subtitle: string; url: string }[] = [];
          try {
            const arrMatch = text.match(/\[[\s\S]*\]/);
            if (arrMatch) {
              const parsed = JSON.parse(arrMatch[0]) as Array<{
                title?: string;
                subtitle?: string;
                url?: string;
              }>;
              for (const item of parsed) {
                if (item?.title) {
                  list.push({
                    title: String(item.title).slice(0, 90),
                    subtitle: String(item.subtitle || cleanQuery).slice(0, 60),
                    url: typeof item.url === 'string' && /^https?:\/\//i.test(item.url) ? item.url : '',
                  });
                }
              }
            }
          } catch {
            // Fallback to grounding chunks
          }

          const chunks = response.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
          const chunkUrls: { title: string; url: string }[] = [];
          for (const c of chunks) {
            if (c.web?.uri && /^https?:\/\//i.test(c.web.uri)) {
              chunkUrls.push({
                title: c.web.title || cleanQuery,
                url: c.web.uri,
              });
            }
          }

          const combinedUrls = [
            ...chunkUrls.map((c, idx) => ({
              title: list[idx]?.title || c.title || cleanQuery,
              subtitle: list[idx]?.subtitle || 'Resultado verificado en Google',
              url: c.url,
            })),
            ...list.filter((l) => l.url),
          ];

          return { candidates: combinedUrls.slice(0, 12), parsedList: list };
        } catch (err) {
          markGeminiError(err);
          return await suggestWithGroq();
        }
      })();

      const openCatalogPromise = (async () => {
        const results: { title: string; subtitle: string; imageUrl: string; sourceUrl: string; sourceHost: string }[] = [];
        await Promise.allSettled([
          // 1. MercadoLibre Venezuela (covers electronics, clothes, tools, home, groceries, etc.)
          (async () => {
            const r = await fetch(
              `https://api.mercadolibre.com/sites/MLV/search?q=${encodeURIComponent(cleanQuery)}&limit=10`,
              {
                headers: {
                  'User-Agent': 'AlExpressVE/1.0',
                  Accept: 'application/json',
                },
                signal: AbortSignal.timeout(4000),
              }
            );
            if (!r.ok) return;
            const d = (await r.json()) as {
              results?: Array<{
                title?: string;
                thumbnail?: string;
                permalink?: string;
                price?: number;
                currency_id?: string;
              }>;
            };
            for (const item of d.results || []) {
              const rawThumb = item.thumbnail || '';
              if (!/^https?:\/\//i.test(rawThumb)) continue;
              const hdImg = rawThumb
                .replace(/^http:\/\//i, 'https://')
                .replace(/-I\.([a-z0-9]+)$/i, '-O.$1');
              results.push({
                title: (item.title || cleanQuery).slice(0, 80),
                subtitle: item.price ? `MercadoLibre VE · ${item.currency_id || 'USD'} ${item.price}` : 'MercadoLibre VE',
                imageUrl: hdImg,
                sourceUrl:
                  item.permalink && /^https?:\/\//i.test(item.permalink)
                    ? item.permalink
                    : 'https://www.mercadolibre.com.ve',
                sourceHost: 'mercadolibre.com.ve',
              });
            }
          })(),
          // 2. OpenFoodFacts
          (async () => {
            const r = await fetch(
              `https://world.openfoodfacts.org/cgi/search.pl?search_terms=${encodeURIComponent(
                cleanQuery
              )}&search_simple=1&action=process&json=1&page_size=7`,
              { signal: AbortSignal.timeout(3500) }
            );
            if (!r.ok) return;
            const d = (await r.json()) as {
              products?: Array<{
                product_name?: string;
                brands?: string;
                image_front_url?: string;
                image_url?: string;
                url?: string;
              }>;
            };
            for (const p of d.products || []) {
              const img = p.image_front_url || p.image_url;
              if (img && /^https?:\/\//i.test(img)) {
                results.push({
                  title: (p.product_name || cleanQuery).slice(0, 80),
                  subtitle: (p.brands || 'OpenFoodFacts').slice(0, 50),
                  imageUrl: img,
                  sourceUrl: p.url && /^https?:\/\//i.test(p.url) ? p.url : 'https://world.openfoodfacts.org',
                  sourceHost: 'world.openfoodfacts.org',
                });
              }
            }
          })(),
          // 3. OpenBeautyFacts (cosmetics, hygiene, personal care)
          (async () => {
            const r = await fetch(
              `https://world.openbeautyfacts.org/cgi/search.pl?search_terms=${encodeURIComponent(
                cleanQuery
              )}&search_simple=1&action=process&json=1&page_size=5`,
              { signal: AbortSignal.timeout(3500) }
            );
            if (!r.ok) return;
            const d = (await r.json()) as {
              products?: Array<{
                product_name?: string;
                brands?: string;
                image_front_url?: string;
                image_url?: string;
                url?: string;
              }>;
            };
            for (const p of d.products || []) {
              const img = p.image_front_url || p.image_url;
              if (img && /^https?:\/\//i.test(img)) {
                results.push({
                  title: (p.product_name || cleanQuery).slice(0, 80),
                  subtitle: (p.brands || 'Cuidado personal').slice(0, 50),
                  imageUrl: img,
                  sourceUrl: p.url && /^https?:\/\//i.test(p.url) ? p.url : 'https://world.openbeautyfacts.org',
                  sourceHost: 'world.openbeautyfacts.org',
                });
              }
            }
          })(),
          // 4. Wikimedia Commons
          (async () => {
            const r = await fetch(
              `https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrnamespace=6&gsrsearch=${encodeURIComponent(
                cleanQuery
              )}&gsrlimit=6&prop=imageinfo&iiprop=url|mime&iiurlwidth=480&format=json`,
              {
                headers: { 'User-Agent': 'AlExpressVE/1.0 (https://alexpressve.app)' },
                signal: AbortSignal.timeout(3500),
              }
            );
            if (!r.ok) return;
            const d = (await r.json()) as {
              query?: {
                pages?: Record<
                  string,
                  {
                    title?: string;
                    imageinfo?: Array<{ thumburl?: string; url?: string; descriptionurl?: string; mime?: string }>;
                  }
                >;
              };
            };
            const pages = Object.values(d.query?.pages || {});
            for (const page of pages) {
              const info = page.imageinfo?.[0];
              const img = info?.thumburl || info?.url;
              if (img && info?.mime?.startsWith('image/') && !info.mime.includes('svg')) {
                results.push({
                  title: (page.title || cleanQuery).replace(/^File:/i, '').replace(/\.[^.]+$/, '').slice(0, 80),
                  subtitle: 'Wikimedia Commons',
                  imageUrl: img,
                  sourceUrl: info.descriptionurl && /^https?:\/\//i.test(info.descriptionurl) ? info.descriptionurl : 'https://commons.wikimedia.org',
                  sourceHost: 'commons.wikimedia.org',
                });
              }
            }
          })(),
        ]);
        return results;
      })();

      const [geminiData, catalogImages] = await Promise.all([geminiPromise, openCatalogPromise]);

      const scrapedFromGoogle = await Promise.all(
        (geminiData.candidates || []).slice(0, 8).map(async (c) => {
          const extracted = await extractOgImageFromPage(c.url);
          if (!extracted) return null;
          const ok = await verifyImageReachable(extracted.imageUrl);
          if (!ok) return null;
          let host = 'google.com';
          try {
            host = new URL(extracted.finalUrl).hostname.replace(/^www\./, '');
          } catch {
            // ignore
          }
          return {
            title: c.title,
            subtitle: c.subtitle,
            imageUrl: extracted.imageUrl,
            sourceUrl: extracted.finalUrl,
            sourceHost: host,
          };
        })
      );

      for (const item of scrapedFromGoogle) {
        if (!item || options.length >= 7) continue;
        if (seenImages.has(item.imageUrl)) continue;
        seenImages.add(item.imageUrl);
        options.push({
          id: crypto.randomUUID(),
          title: item.title,
          subtitle: item.subtitle,
          imageUrl: `/api/image-proxy?url=${encodeURIComponent(item.imageUrl)}`,
          originalImageUrl: item.imageUrl,
          sourceUrl: item.sourceUrl,
          sourceHost: item.sourceHost,
          hasRealPhoto: true,
        });
      }

      const verifiedCatalog = await Promise.all(
        catalogImages.slice(0, 14).map(async (item) => {
          const ok = await verifyImageReachable(item.imageUrl);
          return ok ? item : null;
        })
      );

      for (const item of verifiedCatalog) {
        if (!item || options.length >= 7) break;
        if (seenImages.has(item.imageUrl)) continue;
        seenImages.add(item.imageUrl);
        options.push({
          id: crypto.randomUUID(),
          title: item.title,
          subtitle: item.subtitle,
          imageUrl: `/api/image-proxy?url=${encodeURIComponent(item.imageUrl)}`,
          originalImageUrl: item.imageUrl,
          sourceUrl: item.sourceUrl,
          sourceHost: item.sourceHost,
          hasRealPhoto: true,
        });
      }

      const textCandidates = geminiData.parsedList || [];
      let fallbackIdx = 0;
      while (options.length < 7) {
        const meta = textCandidates[fallbackIdx] || geminiData.candidates[fallbackIdx];
        const title = meta?.title || `${cleanQuery} — Opción ${options.length + 1}`;
        const subtitle = meta?.subtitle || 'Catálogo estándar AlExpressVE';
        const sourceUrl =
          meta?.url && /^https?:\/\//i.test(meta.url)
            ? meta.url
            : `https://www.google.com/search?q=${encodeURIComponent(cleanQuery)}`;
        let sourceHost = 'google.com';
        try {
          sourceHost = new URL(sourceUrl).hostname.replace(/^www\./, '');
        } catch {
          // ignore
        }
        const svgUrl = buildFallbackProductSvgUrl(title, subtitle, options.length + 1);
        options.push({
          id: crypto.randomUUID(),
          title,
          subtitle,
          imageUrl: svgUrl,
          originalImageUrl: svgUrl,
          sourceUrl,
          sourceHost,
          hasRealPhoto: false,
        });
        fallbackIdx++;
      }

      res.json({
        query: cleanQuery,
        options: options.slice(0, 7),
        groundedWithGemini: Boolean(ai),
      });
    } catch (err) {
      console.error('Error en búsqueda de producto:', err);
      res.status(500).json({ error: 'No se pudo completar la búsqueda en Google para este producto.' });
    }
  });

  app.get('/api/image-proxy', async (req, res) => {
    const rawUrl = typeof req.query.url === 'string' ? req.query.url : '';
    if (!rawUrl) {
      res.status(400).send('URL requerida');
      return;
    }
    try {
      const target = await assertSafeExternalUrl(rawUrl);
      const upstream = await fetch(target.toString(), {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
          Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
        },
        signal: AbortSignal.timeout(5000),
      });
      if (!upstream.ok) {
        res.status(404).send('Imagen no disponible');
        return;
      }
      const ct = upstream.headers.get('content-type') || 'image/jpeg';
      if (!ct.startsWith('image/')) {
        res.status(415).send('Contenido no es imagen');
        return;
      }
      const buf = Buffer.from(await upstream.arrayBuffer());
      if (buf.length > 5 * 1024 * 1024) {
        res.status(413).send('Imagen demasiado grande');
        return;
      }
      res.setHeader('Content-Type', ct);
      res.setHeader('Cache-Control', 'public, max-age=3600');
      res.send(buf);
    } catch {
      res.status(400).send('URL bloqueada o inaccesible');
    }
  });

  app.get('/api/product-card-svg', (req, res) => {
    const escapeXml = (s: string) =>
      s.replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c] || c));
    const title = escapeXml(String(req.query.title || 'Producto').slice(0, 38));
    const sub = escapeXml(String(req.query.sub || 'AlExpressVE').slice(0, 32));
    const idx = Number(req.query.idx || 1);
    const palettes = [
      ['#FFF1F2', '#BE123C'],
      ['#ECFDF5', '#065F46'],
      ['#F1F5F9', '#0F172A'],
      ['#FEF3C7', '#92400E'],
    ];
    const [bg, fg] = palettes[(idx - 1) % palettes.length];
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300" viewBox="0 0 400 300">
      <rect width="400" height="300" fill="${bg}"/>
      <rect x="24" y="24" width="352" height="252" rx="16" fill="#FFFFFF" stroke="#E2E8F0"/>
      <rect x="156" y="54" width="88" height="88" rx="20" fill="${bg}"/>
      <path d="M180 86h40l6 34h-52l6-34zm8 0a12 12 0 0 1 24 0" fill="none" stroke="${fg}" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>
      <text x="200" y="184" text-anchor="middle" font-family="system-ui, sans-serif" font-size="17" font-weight="700" fill="#0F172A">${title}</text>
      <text x="200" y="212" text-anchor="middle" font-family="system-ui, sans-serif" font-size="13" fill="#64748B">${sub}</text>
      <text x="200" y="246" text-anchor="middle" font-family="monospace" font-size="11" fill="${fg}">Imagen estándar #${idx}</text>
    </svg>`;
    res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
    res.send(svg);
  });

  const distDir = path.resolve(__dirname, 'dist');
  const isProd = process.env.NODE_ENV === 'production';

  if (isProd) {
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR === 'true' ? false : undefined,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`AlExpressVE server listening on http://localhost:${PORT}`);
  });
}

createApp();
