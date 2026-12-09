import { GoogleGenAI } from '@google/genai';
import crypto from 'crypto';
import dns from 'dns/promises';
import dotenv from 'dotenv';
import express, { NextFunction, Request, Response } from 'express';
import fs from 'fs';
import net from 'net';
import path from 'path';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';
import {
  calculateSubOrderFinancials,
  isAdult18Plus,
  normalizeBuyerIdentifier,
  round2,
} from './src/lib/commission.ts';
import { isInsideVenezuela } from './src/lib/venezuela.ts';
import type {
  AiProviderId,
  AiProviderRuntimeSummary,
  DocType,
  ExchangeRateInfo,
  ExternalAiProviderId,
  GoogleImageOption,
  LocalAiStateSummary,
  SeniatVerificationResult,
} from './src/types.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = Number(process.env.PORT || 3000);
const FIREBASE_PROJECT_ID = 'marketplaceomnicanal';
const FIRESTORE_DATABASE_ID = 'ai-studio-alexpressve-f7494794-9142-4f1d-b2fa-6e8143272702';
let FIREBASE_WEB_API_KEY = '';
try {
  const fbCfg = JSON.parse(
    fs.readFileSync(path.resolve(__dirname, 'firebase-applet-config.json'), 'utf8')
  ) as { apiKey?: string };
  FIREBASE_WEB_API_KEY = String(fbCfg.apiKey || '');
} catch {
  FIREBASE_WEB_API_KEY = '';
}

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
  if (!/^image\/(png|jpeg|jpg|webp|gif|heic|heif|avif|bmp)$/i.test(rawMime)) return null;
  const mimeType = rawMime === 'image/jpg' ? 'image/jpeg' : rawMime;
  const base64Data = trimmed.slice(commaIdx + 1).replace(/\s+/g, '');
  if (!base64Data || !/^[A-Za-z0-9+/=]+$/.test(base64Data)) return null;
  const estimatedBytes = Math.floor((base64Data.length * 3) / 4);
  if (estimatedBytes > 5 * 1024 * 1024) return null;
  return {
    mimeType,
    data: base64Data,
    fullUrl: `data:${mimeType};base64,${base64Data}`,
  };
}

function parseFlexibleMediaDataUrl(rawUrl: string): {
  kind: 'image' | 'video' | 'audio' | 'document';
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

  let kind: 'image' | 'video' | 'audio' | 'document' | null = null;
  let mimeType = rawMime;
  if (/^image\/(png|jpeg|jpg|webp|gif|heic|heif|avif|bmp)$/i.test(rawMime)) {
    kind = 'image';
    mimeType = rawMime === 'image/jpg' ? 'image/jpeg' : rawMime;
  } else if (/^video\/(mp4|webm|quicktime|mpeg|3gpp|x-m4v|x-matroska)$/i.test(rawMime)) {
    kind = 'video';
    mimeType = rawMime === 'video/x-m4v' ? 'video/mp4' : rawMime;
  } else if (/^audio\/(mpeg|mp3|wav|x-wav|wave|ogg|webm|mp4|aac|flac|x-m4a|m4a|opus)$/i.test(rawMime)) {
    kind = 'audio';
    mimeType =
      rawMime === 'audio/mp3'
        ? 'audio/mpeg'
        : rawMime === 'audio/x-m4a' || rawMime === 'audio/m4a'
          ? 'audio/mp4'
          : rawMime === 'audio/x-wav' || rawMime === 'audio/wave'
            ? 'audio/wav'
            : rawMime === 'audio/opus'
              ? 'audio/ogg'
              : rawMime;
  } else if (rawMime === 'application/pdf') {
    kind = 'document';
  }

  if (!kind) return null;
  const base64Data = trimmed.slice(commaIdx + 1).replace(/\s+/g, '');
  if (!base64Data || !/^[A-Za-z0-9+/=]+$/.test(base64Data)) return null;
  const estimatedBytes = Math.floor((base64Data.length * 3) / 4);
  if (estimatedBytes > 13 * 1024 * 1024) return null;

  return {
    kind,
    mimeType,
    data: base64Data,
    fullUrl: `data:${mimeType};base64,${base64Data}`,
  };
}

function cleanEnvSecretValue(raw: string | undefined): string {
  const trimmed = (raw || '').trim().replace(/^["']+|["']+$/g, '').trim();
  if (!trimmed || /^MY_[A-Z0-9_]+$/i.test(trimmed) || /^YOUR_[A-Z0-9_]+$/i.test(trimmed)) {
    return '';
  }
  return trimmed;
}

function sanitizeAiErrorMessage(msg: string): string {
  return msg
    .replace(/gsk_[A-Za-z0-9_-]+/g, '[GROQ_KEY]')
    .replace(/AQ\.[A-Za-z0-9._-]+/g, '[GEMINI_KEY]')
    .replace(/AIza[A-Za-z0-9_-]+/g, '[KEY]')
    .replace(/sk-or-(?:v1-)?[A-Za-z0-9_-]+/g, '[OPENROUTER_KEY]')
    .replace(/csk-[A-Za-z0-9_-]+/g, '[CEREBRAS_KEY]')
    .replace(/key=[A-Za-z0-9._-]+/gi, 'key=[REDACTED]')
    .replace(/Bearer\s+[^\s"']+/gi, 'Bearer [REDACTED]')
    .slice(0, 220);
}

type ExtraOpenAiProviderId = 'openrouter' | 'mistral' | 'cerebras';
type ExtraProviderId = ExtraOpenAiProviderId;

const EXTERNAL_AI_PROVIDER_ORDER: ExternalAiProviderId[] = [
  'groq',
  'gemini',
  'openrouter',
  'mistral',
  'cerebras',
];

const ALL_AI_PROVIDER_ORDER: AiProviderId[] = [
  'ia_local',
  ...EXTERNAL_AI_PROVIDER_ORDER,
];

const EXTRA_PROVIDER_IDS: ExtraProviderId[] = [
  'openrouter',
  'mistral',
  'cerebras',
];

const EXTRA_PROVIDER_LABELS: Record<ExtraProviderId, string> = {
  openrouter: 'OpenRouter',
  mistral: 'Mistral AI',
  cerebras: 'Cerebras',
};

let runtimeLocalAiState: LocalAiStateSummary & { syncedAt: number } = {
  enabled: false,
  testedOk: false,
  activePrimary: false,
  mode: 'local_sin_api',
  syncedAt: 0,
};

let runtimeAdminGroqKeys: string[] = [];
let runtimeAdminGeminiKeys: string[] = [];
let runtimeAdminGoogleMapsKey = '';
const runtimeAdminExtraProviderKeys = new Map<ExtraProviderId, string[]>();
let runtimeAdminDatabaseConfig: {
  apiKey?: string;
  databaseId?: string;
  projectId?: string;
  active?: boolean;
} | null = null;

function extractGroqKeysFromValues(values: string[]): string[] {
  const seen = new Set<string>();
  const keys: string[] = [];
  const pushKey = (raw: string) => {
    const clean = cleanEnvSecretValue(raw).replace(/[.,;:'"\])]+$/g, '');
    if (/^gsk_[A-Za-z0-9_-]{16,}$/.test(clean) && !seen.has(clean)) {
      seen.add(clean);
      keys.push(clean);
    }
  };

  for (const val of values) {
    if (!val) continue;
    for (const chunk of val.split(/[\s,;'"\[\]\(\)|=]+/)) {
      const part = chunk.trim();
      if (!part) continue;
      const prefixMatches = part.match(/gsk_/g) || [];
      if (prefixMatches.length > 1) {
        for (const sub of part.split(/(?=gsk_)/)) {
          const m = sub.match(/gsk_[A-Za-z0-9_-]{16,}/);
          if (m?.[0]) pushKey(m[0]);
        }
      } else {
        const m = part.match(/gsk_[A-Za-z0-9_-]{16,}/);
        if (m?.[0]) {
          pushKey(m[0]);
        }
      }
    }
  }
  return keys;
}

function getConfiguredGroqKeys(): string[] {
  const groqValues: string[] = [...runtimeAdminGroqKeys];
  if (process.env.GROQ_API_KEYS) groqValues.push(process.env.GROQ_API_KEYS);
  if (process.env.GROQ_API_KEY) groqValues.push(process.env.GROQ_API_KEY);
  for (const [envName, envVal] of Object.entries(process.env)) {
    if (
      envVal &&
      envName !== 'GROQ_API_KEYS' &&
      envName !== 'GROQ_API_KEY' &&
      /^GROQ_(?:API_)?KEYS?(?:_\d+)?$/i.test(envName)
    ) {
      groqValues.push(envVal);
    }
  }
  return extractGroqKeysFromValues(groqValues);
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

const GEMINI_FALLBACK_MODEL = 'gemini-4-hydrogen';
let geminiRotationIdx = 0;
const geminiCooldownUntil = new Map<string, number>();
const geminiAuthFailedUntil = new Map<string, number>();
const geminiHealthCache = new Map<string, { ok: boolean; status: number; errorMessage?: string; expiresAt: number }>();

function extractGeminiKeysFromValues(values: string[]): string[] {
  const seen = new Set<string>();
  const keys: string[] = [];
  const pushKey = (raw: string) => {
    const clean = cleanEnvSecretValue(raw).replace(/[,;:'"\])]+$/g, '');
    if (
      clean.length >= 20 &&
      !/^gsk_/i.test(clean) &&
      /^[A-Za-z0-9._-]+$/.test(clean) &&
      !seen.has(clean)
    ) {
      seen.add(clean);
      keys.push(clean);
    }
  };

  for (const val of values) {
    if (!val) continue;
    for (const chunk of val.split(/[\s,;'"\[\]\(\)|]+/)) {
      const part = chunk.trim();
      if (!part) continue;
      if (part.includes('AQ.')) {
        const prefixMatches = part.match(/AQ\./g) || [];
        if (prefixMatches.length > 1) {
          for (const sub of part.split(/(?=AQ\.)/)) {
            const m = sub.match(/AQ\.[A-Za-z0-9._-]{17,}/);
            if (m?.[0]) pushKey(m[0]);
          }
          continue;
        }
      }
      if (part.includes('AIza')) {
        const prefixMatches = part.match(/AIza/g) || [];
        if (prefixMatches.length > 1) {
          for (const sub of part.split(/(?=AIza)/)) {
            const m = sub.match(/AIza[A-Za-z0-9_-]{20,}/);
            if (m?.[0]) pushKey(m[0]);
          }
          continue;
        }
      }
      pushKey(part);
    }
  }
  return keys;
}

function getConfiguredGeminiKeys(): string[] {
  const geminiValues: string[] = [...runtimeAdminGeminiKeys];
  if (process.env.GEMINI_API_KEYS) geminiValues.push(process.env.GEMINI_API_KEYS);
  if (process.env.GEMINI_API_KEY) geminiValues.push(process.env.GEMINI_API_KEY);
  if (process.env.GOOGLE_API_KEY) geminiValues.push(process.env.GOOGLE_API_KEY);
  for (const [envName, envVal] of Object.entries(process.env)) {
    if (
      envVal &&
      envName !== 'GEMINI_API_KEYS' &&
      envName !== 'GEMINI_API_KEY' &&
      envName !== 'GOOGLE_API_KEY' &&
      /^GEMINI_(?:API_)?KEYS?(?:_\d+)?$/i.test(envName)
    ) {
      geminiValues.push(envVal);
    }
  }
  return extractGeminiKeysFromValues(geminiValues);
}

function getReadyGeminiKeys(includeRateLimitedFallback = true): string[] {
  const all = getConfiguredGeminiKeys();
  if (all.length === 0) return [];
  const start = geminiRotationIdx % all.length;
  geminiRotationIdx = (geminiRotationIdx + 1) % all.length;
  const ordered = [...all.slice(start), ...all.slice(0, start)];
  const now = Date.now();
  const nonAuthFailed = ordered.filter((k) => (geminiAuthFailedUntil.get(k) || 0) <= now);
  if (nonAuthFailed.length === 0) return [];
  const ready = nonAuthFailed.filter((k) => (geminiCooldownUntil.get(k) || 0) <= now);
  if (ready.length > 0) return ready;
  return includeRateLimitedFallback ? nonAuthFailed : [];
}

function createGeminiClient(apiKey: string): GoogleGenAI {
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

function parseGeminiErrorDetails(err: unknown): { status: number; message: string } {
  const e = err as { status?: number; code?: number; message?: string };
  const rawMsg = typeof e?.message === 'string' ? e.message : String(err || '');
  let status = typeof e?.status === 'number' ? e.status : typeof e?.code === 'number' ? e.code : 0;
  let cleanMsg = rawMsg;

  try {
    const jsonMatch = rawMsg.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      const parsed = JSON.parse(jsonMatch[0]) as {
        error?: { code?: number; status?: string; message?: string };
      };
      if (parsed?.error) {
        if (!status && typeof parsed.error.code === 'number') {
          status = parsed.error.code;
        }
        const detail = [parsed.error.status, parsed.error.message].filter(Boolean).join(': ');
        if (detail) cleanMsg = detail;
      }
    }
  } catch {
    // ignore JSON parse errors
  }

  if (!status) {
    const m = cleanMsg.match(/\b(400|401|403|404|429|500|502|503|504)\b/);
    if (m?.[1]) status = Number(m[1]);
  }
  if (/API_KEY_INVALID|API key not valid|invalid api key/i.test(cleanMsg) && !status) {
    status = 400;
  }
  return { status, message: sanitizeAiErrorMessage(cleanMsg) };
}

async function probeGeminiKey(
  key: string,
  timeoutMs = 3500
): Promise<{ ok: boolean; status: number; errorMessage?: string }> {
  const cached = geminiHealthCache.get(key);
  if (cached && cached.expiresAt > Date.now()) {
    return { ok: cached.ok, status: cached.status, ...(cached.errorMessage ? { errorMessage: cached.errorMessage } : {}) };
  }
  try {
    const ai = createGeminiClient(key);
    await Promise.race([
      ai.models.get({ model: GEMINI_FALLBACK_MODEL }),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('GEMINI_PROBE_TIMEOUT')), Math.min(4000, timeoutMs))
      ),
    ]);
    geminiAuthFailedUntil.delete(key);
    geminiCooldownUntil.delete(key);
    geminiHealthCache.set(key, { ok: true, status: 200, expiresAt: Date.now() + 3 * 60_000 });
    return { ok: true, status: 200 };
  } catch (err) {
    const parsed = parseGeminiErrorDetails(err);
    const isAuthErr =
      parsed.status === 401 ||
      parsed.status === 403 ||
      (parsed.status === 400 && /API_KEY_INVALID|API key not valid|PERMISSION_DENIED/i.test(parsed.message));
    if (isAuthErr) {
      geminiAuthFailedUntil.set(key, Date.now() + 60_000);
      geminiCooldownUntil.set(key, Date.now() + 60_000);
    } else if (parsed.status === 429) {
      geminiCooldownUntil.set(key, Date.now() + 60_000);
    }
    const result = { ok: false, status: parsed.status || 0, errorMessage: parsed.message };
    geminiHealthCache.set(key, { ...result, expiresAt: Date.now() + 30_000 });
    return result;
  }
}

async function probeGeminiKeysSummary(keys: string[], timeoutMs = 3500): Promise<{
  geminiKeyCount: number;
  geminiHealthyCount: number;
  geminiStatusCounts: Record<string, number>;
  geminiErrorMessage?: string;
}> {
  if (keys.length === 0) {
    return { geminiKeyCount: 0, geminiHealthyCount: 0, geminiStatusCounts: {} };
  }
  const results = await Promise.allSettled(keys.slice(0, 8).map((k) => probeGeminiKey(k, timeoutMs)));
  let geminiHealthyCount = 0;
  const geminiStatusCounts: Record<string, number> = {};
  let geminiErrorMessage: string | undefined;
  for (const r of results) {
    if (r.status === 'fulfilled') {
      const codeKey = String(r.value.status || (r.value.ok ? 200 : 'err'));
      geminiStatusCounts[codeKey] = (geminiStatusCounts[codeKey] || 0) + 1;
      if (r.value.ok) {
        geminiHealthyCount += 1;
      } else if (!geminiErrorMessage && r.value.errorMessage) {
        geminiErrorMessage = r.value.errorMessage;
      }
    } else {
      geminiStatusCounts.rejected = (geminiStatusCounts.rejected || 0) + 1;
    }
  }
  return {
    geminiKeyCount: keys.length,
    geminiHealthyCount,
    geminiStatusCounts,
    ...(geminiErrorMessage && geminiHealthyCount === 0 ? { geminiErrorMessage } : {}),
  };
}

type GeminiInputPart =
  | { text: string }
  | { inlineData: { mimeType: string; data: string } };

interface GeminiContentTurn {
  role: 'user' | 'model';
  parts: GeminiInputPart[];
}

async function callGeminiChat(params: {
  systemInstruction?: string;
  contents: string | GeminiContentTurn[];
  jsonMode?: boolean;
  timeoutMs?: number;
}): Promise<string> {
  const keys = getReadyGeminiKeys(true);
  if (keys.length === 0) {
    throw new Error('NO_GEMINI_KEYS');
  }
  const timeoutMs = params.timeoutMs ?? 15000;
  let lastErr: unknown = null;

  for (const key of keys) {
    if ((geminiAuthFailedUntil.get(key) || 0) > Date.now()) continue;
    try {
      const ai = createGeminiClient(key);
      const config: Record<string, unknown> = {};
      if (params.systemInstruction) {
        config.systemInstruction = params.systemInstruction;
      }
      if (params.jsonMode) {
        config.responseMimeType = 'application/json';
      }
      const resp = await Promise.race([
        ai.models.generateContent({
          model: GEMINI_FALLBACK_MODEL,
          contents: params.contents as never,
          ...(Object.keys(config).length > 0 ? { config: config as never } : {}),
        }),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('GEMINI_TIMEOUT')), timeoutMs)
        ),
      ]);
      const text = (resp.text || '').trim();
      if (!text) {
        lastErr = new Error('GEMINI_EMPTY');
        continue;
      }
      geminiAuthFailedUntil.delete(key);
      geminiCooldownUntil.delete(key);
      geminiHealthCache.set(key, { ok: true, status: 200, expiresAt: Date.now() + 3 * 60_000 });
      return text;
    } catch (err) {
      const parsed = parseGeminiErrorDetails(err);
      const isAuthErr =
        parsed.status === 401 ||
        parsed.status === 403 ||
        (parsed.status === 400 && /API_KEY_INVALID|API key not valid|PERMISSION_DENIED/i.test(parsed.message));
      if (isAuthErr) {
        geminiAuthFailedUntil.set(key, Date.now() + 60_000);
        geminiCooldownUntil.set(key, Date.now() + 60_000);
        geminiHealthCache.delete(key);
      } else if (parsed.status === 429) {
        geminiCooldownUntil.set(key, Date.now() + 60_000);
      }
      lastErr = new Error(`GEMINI_${parsed.status || 'ERR'}: ${parsed.message}`);
    }
  }

  throw lastErr instanceof Error ? lastErr : new Error('GEMINI_UNAVAILABLE');
}

type GroqContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } };

interface GroqMessage {
  role: 'system' | 'user' | 'assistant';
  content: string | GroqContentPart[];
}

const GROQ_TEXT_PREFERRED = [
  'llama-3.3-70b-versatile',
  'openai/gpt-oss-120b',
  'openai/gpt-oss-20b',
  'meta-llama/llama-4-scout-17b-16e-instruct',
  'meta-llama/llama-4-maverick-17b-128e-instruct',
  'qwen/qwen3-32b',
  'llama-3.1-8b-instant',
];

const GROQ_VISION_PREFERRED = [
  'meta-llama/llama-4-scout-17b-16e-instruct',
  'meta-llama/llama-4-maverick-17b-128e-instruct',
];

const groqModelsCache = new Map<string, { models: string[]; expiresAt: number }>();
const groqDeadModelsByKey = new Map<string, Set<string>>();

function isChatCapableGroqModel(id: string): boolean {
  const lower = id.toLowerCase();
  return !/(whisper|tts|orpheus|guard|safeguard|embed|rerank|playai)/i.test(lower);
}

function isVisionCapableGroqModel(id: string): boolean {
  const lower = id.toLowerCase();
  return isChatCapableGroqModel(id) && /(llama-4|vision)/i.test(lower);
}

async function getGroqModelsForKey(
  key: string,
  timeoutMs: number
): Promise<{ ok: boolean; status?: number; errorMessage?: string; models: string[] }> {
  const cached = groqModelsCache.get(key);
  if (cached && cached.expiresAt > Date.now() && cached.models.length > 0) {
    return { ok: true, status: 200, models: cached.models };
  }
  try {
    const resp = await fetch('https://api.groq.com/openai/v1/models', {
      headers: {
        Authorization: `Bearer ${key}`,
        'User-Agent': 'AlExpressVE/1.0',
      },
      signal: AbortSignal.timeout(Math.min(3500, timeoutMs)),
    });
    if (!resp.ok) {
      let errorDetail = '';
      try {
        const errJson = (await resp.json()) as { error?: { message?: string; code?: string } };
        errorDetail = [errJson?.error?.code, errJson?.error?.message].filter(Boolean).join(': ');
      } catch {
        errorDetail = '';
      }
      if (resp.status === 401) {
        groqAuthFailedUntil.set(key, Date.now() + 60_000);
        groqCooldownUntil.set(key, Date.now() + 60_000);
      } else if (resp.status === 403) {
        groqAuthFailedUntil.set(key, Date.now() + 60_000);
        groqCooldownUntil.set(key, Date.now() + 60_000);
      } else if (resp.status === 429) {
        groqCooldownUntil.set(key, Date.now() + 60_000);
      }
      return {
        ok: false,
        status: resp.status,
        ...(errorDetail ? { errorMessage: sanitizeAiErrorMessage(errorDetail) } : {}),
        models: [],
      };
    }
    const data = (await resp.json()) as { data?: Array<{ id?: string }> };
    const ids = (data.data || [])
      .map((m) => (m?.id || '').trim())
      .filter((id) => Boolean(id) && isChatCapableGroqModel(id));
    groqAuthFailedUntil.delete(key);
    groqCooldownUntil.delete(key);
    if (ids.length > 0) {
      groqModelsCache.set(key, { models: ids, expiresAt: Date.now() + 10 * 60_000 });
    }
    return { ok: true, status: 200, models: ids };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      errorMessage: sanitizeAiErrorMessage(err instanceof Error ? err.message : String(err)),
      models: [],
    };
  }
}

async function prewarmGroqKeys(keys: string[], timeoutMs: number) {
  const now = Date.now();
  const uncached = keys.filter((k) => {
    const cached = groqModelsCache.get(k);
    return !cached || cached.expiresAt <= now || cached.models.length === 0;
  });
  if (uncached.length <= 1) return;
  await Promise.allSettled(uncached.slice(0, 8).map((k) => getGroqModelsForKey(k, Math.min(3000, timeoutMs))));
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
  const timeoutMs = params.timeoutMs ?? 10000;
  let lastErr: unknown = null;

  await prewarmGroqKeys(keys, timeoutMs);

  const deadlineAt = Date.now() + Math.max(timeoutMs + 6000, 14000);
  const collectedErrors: string[] = [];

  for (const key of keys) {
    if (Date.now() >= deadlineAt) break;
    if ((groqAuthFailedUntil.get(key) || 0) > Date.now()) continue;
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
              max_tokens: params.maxTokens ?? 900,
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
            groqAuthFailedUntil.set(key, Date.now() + 60_000);
            groqCooldownUntil.set(key, Date.now() + 60_000);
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

function isAiVisionSafeImageMime(mimeType: string): boolean {
  return /^image\/(jpeg|png|webp|gif)$/i.test((mimeType || '').trim());
}

async function transcribeAudioWithGroq(mimeType: string, base64Data: string): Promise<string | null> {
  const keys = getReadyGroqKeys(true);
  if (keys.length === 0) return null;
  const ext = mimeType.includes('wav')
    ? 'wav'
    : mimeType.includes('ogg') || mimeType.includes('opus')
      ? 'ogg'
      : mimeType.includes('mp4') || mimeType.includes('m4a')
        ? 'm4a'
        : mimeType.includes('webm')
          ? 'webm'
          : mimeType.includes('flac')
            ? 'flac'
            : 'mp3';
  const buffer = Buffer.from(base64Data, 'base64');
  for (const key of keys.slice(0, 6)) {
    if ((groqAuthFailedUntil.get(key) || 0) > Date.now()) continue;
    try {
      const form = new FormData();
      form.append('file', new Blob([buffer], { type: mimeType }), `audio.${ext}`);
      form.append('model', 'whisper-large-v3-turbo');
      form.append('language', 'es');
      const resp = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${key}`,
          'User-Agent': 'AlExpressVE/1.0',
        },
        body: form,
        signal: AbortSignal.timeout(14000),
      });
      if (resp.status === 401 || resp.status === 403) {
        groqAuthFailedUntil.set(key, Date.now() + 60_000);
        groqCooldownUntil.set(key, Date.now() + 60_000);
        continue;
      }
      if (resp.status === 429) {
        groqCooldownUntil.set(key, Date.now() + 60_000);
        continue;
      }
      if (!resp.ok) continue;
      const json = (await resp.json()) as { text?: string };
      if (json.text && json.text.trim()) {
        return json.text.trim();
      }
    } catch {
      // try next key
    }
  }
  return null;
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

const EXTRA_OPENAI_COMPAT_CONFIG: Record<
  ExtraOpenAiProviderId,
  {
    chatUrl: () => string;
    probeUrl: () => string;
    textModels: string[];
    visionModels: string[];
    extraHeaders?: Record<string, string>;
  }
> = {
  openrouter: {
    chatUrl: () => 'https://openrouter.ai/api/v1/chat/completions',
    probeUrl: () => 'https://openrouter.ai/api/v1/auth/key',
    textModels: [
      'openai/gpt-4o-mini',
      'meta-llama/llama-3.3-70b-instruct:free',
      'google/gemini-2.0-flash-exp:free',
    ],
    visionModels: [
      'openai/gpt-4o-mini',
      'meta-llama/llama-3.2-11b-vision-instruct:free',
    ],
    extraHeaders: {
      'HTTP-Referer': 'https://alexpressve.app',
      'X-Title': 'AlExpressVE',
    },
  },
  mistral: {
    chatUrl: () => 'https://api.mistral.ai/v1/chat/completions',
    probeUrl: () => 'https://api.mistral.ai/v1/models',
    textModels: ['mistral-small-latest', 'mistral-large-latest', 'open-mistral-nemo'],
    visionModels: ['pixtral-12b-2409', 'pixtral-large-latest'],
  },
  cerebras: {
    chatUrl: () => 'https://api.cerebras.ai/v1/chat/completions',
    probeUrl: () => 'https://api.cerebras.ai/v1/models',
    textModels: ['llama-3.3-70b', 'llama3.1-8b'],
    visionModels: [],
  },
};

const extraRotationIdx = new Map<ExtraProviderId, number>();
const extraCooldownUntil = new Map<string, number>();
const extraAuthFailedUntil = new Map<string, number>();
const extraHealthCache = new Map<
  string,
  { ok: boolean; status: number; errorMessage?: string; expiresAt: number }
>();

function extractGenericKeysFromValues(values: string[]): string[] {
  const seen = new Set<string>();
  const keys: string[] = [];
  for (const val of values) {
    if (!val) continue;
    for (const chunk of val.split(/[\s,;'"\[\]\(\)|]+/)) {
      const clean = cleanEnvSecretValue(chunk).replace(/[.,;:'"\])]+$/g, '');
      if (
        clean.length >= 16 &&
        !/^gsk_/i.test(clean) &&
        /^[A-Za-z0-9._-]+$/.test(clean) &&
        !seen.has(clean)
      ) {
        seen.add(clean);
        keys.push(clean);
      }
    }
  }
  return keys;
}

function getConfiguredExtraProviderKeys(id: ExtraProviderId): string[] {
  const values: string[] = [...(runtimeAdminExtraProviderKeys.get(id) || [])];
  const envNameMap: Record<ExtraProviderId, string[]> = {
    openrouter: ['OPENROUTER_API_KEYS', 'OPENROUTER_API_KEY'],
    mistral: ['MISTRAL_API_KEYS', 'MISTRAL_API_KEY'],
    cerebras: ['CEREBRAS_API_KEYS', 'CEREBRAS_API_KEY'],
  };
  for (const name of envNameMap[id]) {
    if (process.env[name]) values.push(process.env[name]!);
  }
  const upperPrefix = id.toUpperCase();
  const prefixRegex = new RegExp(`^${upperPrefix}_(?:API_)?(?:KEYS?|TOKENS?)(?:_\\d+)?$`, 'i');
  for (const [envName, envVal] of Object.entries(process.env)) {
    if (envVal && !envNameMap[id].includes(envName) && prefixRegex.test(envName)) {
      values.push(envVal);
    }
  }
  return extractGenericKeysFromValues(values);
}

function getReadyExtraProviderKeys(id: ExtraProviderId, includeRateLimitedFallback = true): string[] {
  const all = getConfiguredExtraProviderKeys(id);
  if (all.length === 0) return [];
  const curIdx = extraRotationIdx.get(id) || 0;
  const start = curIdx % all.length;
  extraRotationIdx.set(id, (start + 1) % all.length);
  const ordered = [...all.slice(start), ...all.slice(0, start)];
  const now = Date.now();
  const nonAuthFailed = ordered.filter((k) => (extraAuthFailedUntil.get(`${id}:${k}`) || 0) <= now);
  if (nonAuthFailed.length === 0) return [];
  const ready = nonAuthFailed.filter((k) => (extraCooldownUntil.get(`${id}:${k}`) || 0) <= now);
  if (ready.length > 0) return ready;
  return includeRateLimitedFallback ? nonAuthFailed : [];
}

async function probeExtraProviderKey(
  id: ExtraProviderId,
  key: string,
  timeoutMs = 3500
): Promise<{ ok: boolean; status: number; errorMessage?: string }> {
  const cacheKey = `${id}:${key}`;
  const cached = extraHealthCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return {
      ok: cached.ok,
      status: cached.status,
      ...(cached.errorMessage ? { errorMessage: cached.errorMessage } : {}),
    };
  }
  const probeUrl = EXTRA_OPENAI_COMPAT_CONFIG[id].probeUrl();
  try {
    const resp = await fetch(probeUrl, {
      headers: {
        Authorization: `Bearer ${key}`,
        'User-Agent': 'AlExpressVE/1.0',
        ...(EXTRA_OPENAI_COMPAT_CONFIG[id].extraHeaders
          ? EXTRA_OPENAI_COMPAT_CONFIG[id].extraHeaders
          : {}),
      },
      signal: AbortSignal.timeout(Math.min(4000, timeoutMs)),
    });
    if (!resp.ok) {
      let detail = `HTTP ${resp.status}`;
      try {
        const body = (await resp.json()) as {
          error?: { message?: string } | string;
          message?: string;
          errors?: Array<{ message?: string }>;
        };
        const msg =
          (typeof body.error === 'string' ? body.error : body.error?.message) ||
          body.message ||
          body.errors?.[0]?.message ||
          '';
        if (msg) detail = `${detail}: ${msg}`;
      } catch {
        // ignore parse failure
      }
      if (resp.status === 401 || resp.status === 403) {
        extraAuthFailedUntil.set(`${id}:${key}`, Date.now() + 60_000);
        extraCooldownUntil.set(`${id}:${key}`, Date.now() + 60_000);
      } else if (resp.status === 429) {
        extraCooldownUntil.set(`${id}:${key}`, Date.now() + 60_000);
      }
      const resObj = { ok: false, status: resp.status, errorMessage: sanitizeAiErrorMessage(detail) };
      extraHealthCache.set(cacheKey, { ...resObj, expiresAt: Date.now() + 30_000 });
      return resObj;
    }
    extraAuthFailedUntil.delete(`${id}:${key}`);
    extraCooldownUntil.delete(`${id}:${key}`);
    extraHealthCache.set(cacheKey, { ok: true, status: 200, expiresAt: Date.now() + 3 * 60_000 });
    return { ok: true, status: 200 };
  } catch (err) {
    const resObj = {
      ok: false,
      status: 0,
      errorMessage: sanitizeAiErrorMessage(err instanceof Error ? err.message : String(err)),
    };
    extraHealthCache.set(cacheKey, { ...resObj, expiresAt: Date.now() + 20_000 });
    return resObj;
  }
}

async function probeExtraProviderSummary(
  id: ExtraProviderId,
  timeoutMs = 3500
): Promise<AiProviderRuntimeSummary> {
  const keys = getConfiguredExtraProviderKeys(id);
  const label = EXTRA_PROVIDER_LABELS[id];
  if (keys.length === 0) {
    return {
      id,
      label,
      configured: false,
      keyCount: 0,
      healthyCount: 0,
      statusCounts: {},
    };
  }
  const results = await Promise.allSettled(
    keys.slice(0, 6).map((k) => probeExtraProviderKey(id, k, timeoutMs))
  );
  let healthyCount = 0;
  const statusCounts: Record<string, number> = {};
  let errorMessage: string | undefined;
  for (const r of results) {
    if (r.status === 'fulfilled') {
      const codeKey = String(r.value.status || (r.value.ok ? 200 : 'err'));
      statusCounts[codeKey] = (statusCounts[codeKey] || 0) + 1;
      if (r.value.ok) {
        healthyCount += 1;
      } else if (!errorMessage && r.value.errorMessage) {
        errorMessage = r.value.errorMessage;
      }
    } else {
      statusCounts.rejected = (statusCounts.rejected || 0) + 1;
    }
  }
  return {
    id,
    label,
    configured: true,
    keyCount: keys.length,
    healthyCount,
    statusCounts,
    ...(errorMessage && healthyCount === 0 ? { errorMessage } : {}),
  };
}

async function callOpenAiCompatibleProviderChat(
  id: ExtraOpenAiProviderId,
  params: {
    messages: GroqMessage[];
    jsonMode?: boolean;
    temperature?: number;
    maxTokens?: number;
    timeoutMs?: number;
  }
): Promise<string> {
  const keys = getReadyExtraProviderKeys(id, true);
  if (keys.length === 0) {
    throw new Error(`NO_${id.toUpperCase()}_KEYS`);
  }
  const cfg = EXTRA_OPENAI_COMPAT_CONFIG[id];
  const chatUrl = cfg.chatUrl();
  const isVision = params.messages.some(
    (m) => Array.isArray(m.content) && m.content.some((p) => p.type === 'image_url')
  );
  const candidateModels = isVision
    ? cfg.visionModels.length > 0
      ? cfg.visionModels
      : []
    : cfg.textModels;

  if (candidateModels.length === 0) {
    throw new Error(`${id.toUpperCase()}_NO_VISION_MODELS`);
  }

  const timeoutMs = params.timeoutMs ?? 12000;
  let lastErr: unknown = null;

  for (const key of keys) {
    if ((extraAuthFailedUntil.get(`${id}:${key}`) || 0) > Date.now()) continue;
    let keyAuthOrRate = false;
    for (const model of candidateModels) {
      let useJsonMode = Boolean(params.jsonMode);
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const resp = await fetch(chatUrl, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${key}`,
              'Content-Type': 'application/json',
              'User-Agent': 'AlExpressVE/1.0',
              ...(cfg.extraHeaders || {}),
            },
            body: JSON.stringify({
              model,
              messages: params.messages,
              temperature: params.temperature ?? 0.2,
              max_tokens: params.maxTokens ?? 900,
              ...(useJsonMode ? { response_format: { type: 'json_object' } } : {}),
            }),
            signal: AbortSignal.timeout(timeoutMs),
          });
          if (resp.status === 401 || resp.status === 403) {
            extraAuthFailedUntil.set(`${id}:${key}`, Date.now() + 60_000);
            extraCooldownUntil.set(`${id}:${key}`, Date.now() + 60_000);
            lastErr = new Error(`${id.toUpperCase()}_AUTH_${resp.status}`);
            keyAuthOrRate = true;
            break;
          }
          if (resp.status === 429) {
            extraCooldownUntil.set(`${id}:${key}`, Date.now() + 60_000);
            lastErr = new Error(`${id.toUpperCase()}_429(${model})`);
            keyAuthOrRate = true;
            break;
          }
          if (resp.status === 400 && useJsonMode && attempt === 0) {
            useJsonMode = false;
            continue;
          }
          if (!resp.ok) {
            const errBody = await resp.text().catch(() => '');
            lastErr = new Error(sanitizeAiErrorMessage(`${id.toUpperCase()}_${resp.status}(${model}): ${errBody}`));
            break;
          }
          const json = (await resp.json()) as {
            choices?: Array<{ message?: { content?: string | Array<{ text?: string }> | null } }>;
          };
          const rawContent = json.choices?.[0]?.message?.content;
          const content =
            typeof rawContent === 'string'
              ? rawContent.trim()
              : Array.isArray(rawContent)
                ? rawContent.map((p) => p?.text || '').join('').trim()
                : '';
          if (!content) {
            lastErr = new Error(`${id.toUpperCase()}_EMPTY(${model})`);
            break;
          }
          extraAuthFailedUntil.delete(`${id}:${key}`);
          extraCooldownUntil.delete(`${id}:${key}`);
          return content;
        } catch (err) {
          lastErr = err;
          break;
        }
      }
      if (keyAuthOrRate) break;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(`${id.toUpperCase()}_UNAVAILABLE`);
}

async function getEffectiveLocalAiState(
  forceRefresh = false,
  idToken = ''
): Promise<LocalAiStateSummary> {
  if (!forceRefresh && runtimeLocalAiState.syncedAt > Date.now() - 25_000) {
    return {
      enabled: runtimeLocalAiState.enabled,
      testedOk: runtimeLocalAiState.testedOk,
      activePrimary: runtimeLocalAiState.activePrimary,
      mode: 'local_sin_api',
      ...(runtimeLocalAiState.lastTestedAt ? { lastTestedAt: runtimeLocalAiState.lastTestedAt } : {}),
      ...(runtimeLocalAiState.lastSummary ? { lastSummary: runtimeLocalAiState.lastSummary } : {}),
    };
  }

  try {
    const publicDocUrl = `https://firestore.googleapis.com/v1/projects/${FIREBASE_PROJECT_ID}/databases/${FIRESTORE_DATABASE_ID}/documents/configuracion_alexpress/ia_local`;
    let fields: Record<string, { stringValue?: string; booleanValue?: boolean }> | null = null;
    const resp = await fetch(publicDocUrl, {
      ...(idToken ? { headers: { Authorization: `Bearer ${idToken}` } } : {}),
      signal: AbortSignal.timeout(3500),
    });
    if (resp.ok) {
      const json = (await resp.json()) as {
        fields?: Record<string, { stringValue?: string; booleanValue?: boolean }>;
      };
      fields = json.fields || null;
    }

    if (!fields && idToken) {
      const adminSubDocUrl = `https://firestore.googleapis.com/v1/projects/${FIREBASE_PROJECT_ID}/databases/${FIRESTORE_DATABASE_ID}/documents/configuracion_alexpress/plataforma/API%20Keys/ia_local`;
      const adminResp = await fetch(adminSubDocUrl, {
        headers: { Authorization: `Bearer ${idToken}` },
        signal: AbortSignal.timeout(3500),
      });
      if (adminResp.ok) {
        const json = (await adminResp.json()) as {
          fields?: Record<string, { stringValue?: string; booleanValue?: boolean }>;
        };
        fields = json.fields || null;
      }
    }

    if (fields) {
      const enabled =
        fields.activa?.booleanValue === true && fields.habilitada_principal?.booleanValue === true;
      const testedOk = fields.probada_ok?.booleanValue === true;
      runtimeLocalAiState = {
        enabled,
        testedOk,
        activePrimary: enabled && testedOk,
        mode: 'local_sin_api',
        lastTestedAt: fields.ultimo_test_at?.stringValue || undefined,
        lastSummary: fields.ultimo_test_resumen?.stringValue || undefined,
        syncedAt: Date.now(),
      };
    } else {
      runtimeLocalAiState = {
        ...runtimeLocalAiState,
        syncedAt: Date.now(),
      };
    }
  } catch {
    runtimeLocalAiState = {
      ...runtimeLocalAiState,
      syncedAt: Date.now(),
    };
  }

  return {
    enabled: runtimeLocalAiState.enabled,
    testedOk: runtimeLocalAiState.testedOk,
    activePrimary: runtimeLocalAiState.activePrimary,
    mode: 'local_sin_api',
    ...(runtimeLocalAiState.lastTestedAt ? { lastTestedAt: runtimeLocalAiState.lastTestedAt } : {}),
    ...(runtimeLocalAiState.lastSummary ? { lastSummary: runtimeLocalAiState.lastSummary } : {}),
  };
}

function getProviderOrder(includeLocalPrimary = runtimeLocalAiState.activePrimary): AiProviderId[] {
  const providers: AiProviderId[] = [];
  if (includeLocalPrimary) providers.push('ia_local');
  if (getReadyGroqKeys(true).length > 0) providers.push('groq');
  if (getReadyGeminiKeys(true).length > 0) providers.push('gemini');
  for (const extraId of EXTRA_PROVIDER_IDS) {
    if (getReadyExtraProviderKeys(extraId, true).length > 0) {
      providers.push(extraId);
    }
  }
  return providers;
}

function getVisionProviderOrder(includeLocalPrimary = runtimeLocalAiState.activePrimary): AiProviderId[] {
  const providers: AiProviderId[] = [];
  if (includeLocalPrimary) providers.push('ia_local');
  if (getReadyGroqKeys(true).length > 0) providers.push('groq');
  if (getReadyGeminiKeys(true).length > 0) providers.push('gemini');
  const visionExtras: ExtraProviderId[] = ['openrouter', 'mistral'];
  const textFallbackOnly: ExtraProviderId[] = ['cerebras'];
  for (const id of visionExtras) {
    if (getReadyExtraProviderKeys(id, true).length > 0) providers.push(id);
  }
  for (const id of textFallbackOnly) {
    if (getReadyExtraProviderKeys(id, true).length > 0) providers.push(id);
  }
  return providers;
}

async function probeAllAiProvidersStatus(shouldProbe: boolean): Promise<{
  localAi: LocalAiStateSummary;
  groqKeys: string[];
  groqHealthyCount: number;
  groqStatusCounts: Record<string, number>;
  groqErrorMessage?: string;
  geminiKeys: string[];
  geminiHealthyCount: number;
  geminiStatusCounts: Record<string, number>;
  geminiErrorMessage?: string;
  aiProviders: Record<AiProviderId, AiProviderRuntimeSummary>;
  totalHealthyAiProviders: number;
}> {
  const localAiPromise = getEffectiveLocalAiState(shouldProbe);
  const groqKeys = getConfiguredGroqKeys();
  const geminiKeys = getConfiguredGeminiKeys();

  let groqHealthyCount = groqKeys.length;
  const groqStatusCounts: Record<string, number> = {};
  let groqErrorMessage: string | undefined;

  let geminiHealthyCount = geminiKeys.length;
  let geminiStatusCounts: Record<string, number> = {};
  let geminiErrorMessage: string | undefined;

  const aiProviders = {} as Record<AiProviderId, AiProviderRuntimeSummary>;

  if (shouldProbe) {
    const [, groqResults, geminiSummary, extraSummaries] = await Promise.all([
      localAiPromise,
      Promise.allSettled(groqKeys.slice(0, 8).map((k) => getGroqModelsForKey(k, 3500))),
      probeGeminiKeysSummary(geminiKeys, 3500),
      Promise.all(EXTRA_PROVIDER_IDS.map((id) => probeExtraProviderSummary(id, 3500))),
    ]);

    groqHealthyCount = 0;
    for (const r of groqResults) {
      if (r.status === 'fulfilled') {
        const codeKey = String(r.value.status ?? (r.value.ok ? 200 : 'err'));
        groqStatusCounts[codeKey] = (groqStatusCounts[codeKey] || 0) + 1;
        if (r.value.ok && r.value.models.length > 0) {
          groqHealthyCount += 1;
        } else if (!groqErrorMessage && r.value.errorMessage) {
          groqErrorMessage = r.value.errorMessage;
        }
      } else {
        groqStatusCounts.rejected = (groqStatusCounts.rejected || 0) + 1;
      }
    }

    geminiHealthyCount = geminiSummary.geminiHealthyCount;
    geminiStatusCounts = geminiSummary.geminiStatusCounts;
    geminiErrorMessage = geminiSummary.geminiErrorMessage;

    for (const summary of extraSummaries) {
      aiProviders[summary.id] = summary;
    }
  } else {
    await localAiPromise;
    for (const extraId of EXTRA_PROVIDER_IDS) {
      const k = getConfiguredExtraProviderKeys(extraId);
      aiProviders[extraId] = {
        id: extraId,
        label: EXTRA_PROVIDER_LABELS[extraId],
        configured: k.length > 0,
        keyCount: k.length,
        healthyCount: k.length,
      };
    }
  }

  const localAi = await localAiPromise;
  aiProviders.ia_local = {
    id: 'ia_local',
    label: 'IA Local AlExpressVE (Firestore · Sin APIs)',
    configured: localAi.testedOk || localAi.enabled,
    keyCount: localAi.activePrimary ? 1 : 0,
    healthyCount: localAi.activePrimary ? 1 : 0,
    ...(localAi.activePrimary ? { statusCounts: { active: 1 } } : {}),
  };

  aiProviders.groq = {
    id: 'groq',
    label: 'Groq',
    configured: groqKeys.length > 0,
    keyCount: groqKeys.length,
    healthyCount: groqHealthyCount,
    ...(Object.keys(groqStatusCounts).length > 0 ? { statusCounts: groqStatusCounts } : {}),
    ...(groqErrorMessage && groqHealthyCount === 0 ? { errorMessage: groqErrorMessage } : {}),
  };

  aiProviders.gemini = {
    id: 'gemini',
    label: 'Gemini AI',
    configured: geminiKeys.length > 0,
    keyCount: geminiKeys.length,
    healthyCount: geminiHealthyCount,
    ...(Object.keys(geminiStatusCounts).length > 0 ? { statusCounts: geminiStatusCounts } : {}),
    ...(geminiErrorMessage && geminiHealthyCount === 0 ? { errorMessage: geminiErrorMessage } : {}),
  };

  const orderedAiProviders = {} as Record<AiProviderId, AiProviderRuntimeSummary>;
  let totalHealthyAiProviders = 0;
  for (const id of ALL_AI_PROVIDER_ORDER) {
    orderedAiProviders[id] = aiProviders[id];
    if (aiProviders[id].healthyCount > 0) {
      totalHealthyAiProviders += 1;
    }
  }

  return {
    localAi,
    groqKeys,
    groqHealthyCount,
    groqStatusCounts,
    groqErrorMessage,
    geminiKeys,
    geminiHealthyCount,
    geminiStatusCounts,
    geminiErrorMessage,
    aiProviders: orderedAiProviders,
    totalHealthyAiProviders,
  };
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

async function getFirebaseTokenClaims(idToken: string): Promise<{ uid: string; email?: string; emailVerified?: boolean } | null> {
  const parts = idToken.split('.');
  if (parts.length !== 3) return null;
  const uid = await verifyFirebaseIdToken(idToken);
  if (!uid) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as {
      email?: string;
      email_verified?: boolean;
    };
    return {
      uid,
      email: typeof payload.email === 'string' ? payload.email.toLowerCase() : undefined,
      emailVerified: Boolean(payload.email_verified),
    };
  } catch {
    return { uid };
  }
}

async function verifyMerchantIsAdminFromToken(idToken: string, uid: string): Promise<boolean> {
  if (!idToken || !uid) return false;
  try {
    const claims = await getFirebaseTokenClaims(idToken);
    if (claims?.email === 'carlosescalonash@gmail.com' && claims.emailVerified) {
      return true;
    }

    const adminDocUrl = `https://firestore.googleapis.com/v1/projects/${FIREBASE_PROJECT_ID}/databases/${FIRESTORE_DATABASE_ID}/documents/admins_alexpress/${encodeURIComponent(
      uid
    )}`;
    const adminResp = await fetch(adminDocUrl, {
      headers: { Authorization: `Bearer ${idToken}` },
      signal: AbortSignal.timeout(4000),
    });
    if (adminResp.ok) {
      const adminData = (await adminResp.json()) as {
        fields?: {
          activo?: { booleanValue?: boolean };
          rol?: { stringValue?: string };
        };
      };
      if (
        adminData.fields?.activo?.booleanValue === true &&
        (adminData.fields?.rol?.stringValue === 'admin' ||
          adminData.fields?.rol?.stringValue === 'super_admin')
      ) {
        return true;
      }
    }

    const url = `https://firestore.googleapis.com/v1/projects/${FIREBASE_PROJECT_ID}/databases/${FIRESTORE_DATABASE_ID}/documents/comercios_alexpress/${encodeURIComponent(
      uid
    )}`;
    const resp = await fetch(url, {
      headers: {
        Authorization: `Bearer ${idToken}`,
      },
      signal: AbortSignal.timeout(4000),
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
    const headers = {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
      Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
    };
    try {
      const headResp = await fetch(imageUrl, {
        method: 'HEAD',
        redirect: 'follow',
        headers,
        signal: AbortSignal.timeout(2200),
      });
      if (headResp.ok) {
        const ct = (headResp.headers.get('content-type') || '').toLowerCase();
        if (ct.startsWith('image/') && !ct.includes('svg')) return true;
      }
    } catch {
      // Fall back to lightweight ranged GET below
    }
    const resp = await fetch(imageUrl, {
      method: 'GET',
      redirect: 'follow',
      headers: {
        ...headers,
        Range: 'bytes=0-2048',
      },
      signal: AbortSignal.timeout(2600),
    });
    const ct = (resp.headers.get('content-type') || '').toLowerCase();
    await resp.body?.cancel().catch(() => undefined);
    if (!resp.ok && resp.status !== 206) return false;
    return ct.startsWith('image/') && !ct.includes('svg');
  } catch {
    return false;
  }
}

let cachedRate: ExchangeRateInfo | null = null;
let cachedRateAt = 0;

async function fetchAdminRateOverride(): Promise<ExchangeRateInfo | null> {
  try {
    const url = `https://firestore.googleapis.com/v1/projects/${FIREBASE_PROJECT_ID}/databases/${FIRESTORE_DATABASE_ID}/documents/configuracion_alexpress/tasa_cambio`;
    const resp = await fetch(url, { signal: AbortSignal.timeout(3000) });
    if (!resp.ok) return null;
    const json = (await resp.json()) as {
      fields?: {
        manual_enabled?: { booleanValue?: boolean };
        manual_rate?: { doubleValue?: number; integerValue?: string };
        updated_at_iso?: { stringValue?: string };
        fuente_label?: { stringValue?: string };
        modo?: { stringValue?: string };
        tasa_manual?: { doubleValue?: number; integerValue?: string };
        fuente?: { stringValue?: string };
        updated_at?: { timestampValue?: string; stringValue?: string };
      };
    };
    const f = json.fields;
    const enabled =
      f?.modo?.stringValue === 'manual_admin' ||
      (f?.modo?.stringValue !== 'bcv_auto' && f?.manual_enabled?.booleanValue === true);
    const rawVal = Number(
      f?.tasa_manual?.doubleValue ??
        f?.tasa_manual?.integerValue ??
        f?.manual_rate?.doubleValue ??
        f?.manual_rate?.integerValue ??
        0
    );
    if (enabled && rawVal > 0) {
      return {
        rate: rawVal,
        source:
          f?.fuente?.stringValue ||
          f?.fuente_label?.stringValue ||
          'Tasa BCV (Configuración Admin)',
        updatedAt:
          f?.updated_at_iso?.stringValue ||
          f?.updated_at?.timestampValue ||
          f?.updated_at?.stringValue ||
          new Date().toISOString(),
        mode: 'manual_admin',
        note: 'Tasa oficial fijada manualmente desde AlExpressVE Administración.',
      };
    }
  } catch {
    // Ignore when no manual rate doc exists
  }
  return null;
}

async function fetchExchangeRate(forceFresh = false): Promise<ExchangeRateInfo> {
  const adminOverride = await fetchAdminRateOverride();
  if (adminOverride) {
    cachedRate = adminOverride;
    cachedRateAt = Date.now();
    return adminOverride;
  }

  if (!forceFresh && cachedRate && Date.now() - cachedRateAt < 1000 * 20) {
    return cachedRate;
  }

  // Optional configured Al Cambio commercial feed if credentials are supplied
  const alCambioUrl = (process.env.AL_CAMBIO_API_URL || '').trim();
  const alCambioToken = (process.env.AL_CAMBIO_API_TOKEN || '').trim();
  if (alCambioUrl) {
    try {
      const resp = await fetch(alCambioUrl, {
        headers: {
          Accept: 'application/json',
          ...(alCambioToken ? { Authorization: `Bearer ${alCambioToken}` } : {}),
        },
        signal: AbortSignal.timeout(4500),
      });
      if (resp.ok) {
        const d = (await resp.json()) as Record<string, unknown>;
        const candidate = Number(d.rate || d.bcv || d.usd || d.promedio || d.price || 0);
        if (candidate > 0) {
          cachedRate = {
            rate: candidate,
            source: 'Al Cambio (Feed configurado)',
            updatedAt: new Date().toISOString(),
            mode: 'alcambio_api',
          };
          cachedRateAt = Date.now();
          return cachedRate;
        }
      }
    } catch {
      // Fall back to open BCV feeds
    }
  }

  const endpoints = [
    { url: 'https://rates.dolarvzla.com/bcv/current.json', label: 'BCV Oficial (dolarvzla)', kind: 'dolarvzla' },
    { url: 'https://ve.dolarapi.com/v1/dolares/oficial', label: 'BCV Oficial (dolarapi)', kind: 'dolarapi' },
    { url: 'https://pydolarve.org/api/v1/dollar?page=bcv&monitor=usd', label: 'BCV Oficial (pydolarve)', kind: 'pydolar' },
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
        current?: { usd?: number };
        monitors?: { usd?: { price?: number } };
      };
      const val = Number(
        ep.kind === 'dolarvzla'
          ? data.current?.usd
          : ep.kind === 'pydolar'
            ? data.price || data.monitors?.usd?.price
            : data.promedio || data.price
      );
      if (val > 0) {
        cachedRate = {
          rate: val,
          source: data.nombre || ep.label,
          updatedAt: new Date().toISOString(),
          mode: 'bcv_auto',
          note: 'Al Cambio no expone API pública oficial; usando referencia BCV verificada.',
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
      mode: 'bcv_auto',
    }
  );
}

const EXTRA_ALLOWED_ORIGINS = new Set(
  (process.env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean)
);

function isAllowedCorsOrigin(origin: string): boolean {
  if (!origin) return false;
  if (origin === 'null' || origin.startsWith('file://')) return true;
  if (EXTRA_ALLOWED_ORIGINS.has(origin)) return true;
  if (/^https:\/\/[a-z0-9-]+\.github\.io$/i.test(origin)) return true;
  if (/^https:\/\/[a-z0-9-]+\.(web\.app|firebaseapp\.com)$/i.test(origin)) return true;
  if (/^https:\/\/[a-z0-9-]+\.(?:[a-z0-9-]+\.)?run\.app$/i.test(origin)) return true;
  if (/^https:\/\/[a-z0-9-]+\.(onrender\.com|up\.railway\.app|vercel\.app|netlify\.app)$/i.test(origin)) return true;
  if (/^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?$/i.test(origin)) return true;
  if (/^https:\/\/localhost(:\d{1,5})?$/i.test(origin)) return true;
  if (origin === 'capacitor://localhost' || origin === 'ionic://localhost') return true;
  return false;
}

const paymentUnlockRateLimit = new Map<string, { count: number; resetAt: number; lockedUntil: number }>();

async function verifyAdminAndRole(idToken: string, uid: string): Promise<{ isAdmin: boolean; isSuperAdmin: boolean }> {
  const isAdmin = await verifyMerchantIsAdminFromToken(idToken, uid);
  if (!isAdmin) return { isAdmin: false, isSuperAdmin: false };
  const claims = await getFirebaseTokenClaims(idToken);
  if (claims?.email === 'carlosescalonash@gmail.com' && claims.emailVerified) {
    return { isAdmin: true, isSuperAdmin: true };
  }
  try {
    const adminDocUrl = `https://firestore.googleapis.com/v1/projects/${FIREBASE_PROJECT_ID}/databases/${FIRESTORE_DATABASE_ID}/documents/admins_alexpress/${encodeURIComponent(
      uid
    )}`;
    const resp = await fetch(adminDocUrl, {
      headers: { Authorization: `Bearer ${idToken}` },
      signal: AbortSignal.timeout(4000),
    });
    if (resp.ok) {
      const json = (await resp.json()) as { fields?: { rol?: { stringValue?: string } } };
      return {
        isAdmin: true,
        isSuperAdmin: json.fields?.rol?.stringValue === 'super_admin',
      };
    }
  } catch {
    // ignore
  }
  return { isAdmin: true, isSuperAdmin: false };
}

async function readStoredPaymentKeyRecord(idToken: string): Promise<{ hash: string; salt: string } | null> {
  const docUrl = `https://firestore.googleapis.com/v1/projects/${FIREBASE_PROJECT_ID}/databases/${FIRESTORE_DATABASE_ID}/documents/configuracion_alexpress/seguridad_pagos`;
  try {
    const resp = await fetch(docUrl, {
      headers: { Authorization: `Bearer ${idToken}` },
      signal: AbortSignal.timeout(4000),
    });
    if (!resp.ok) return null;
    const json = (await resp.json()) as {
      fields?: {
        key_hash?: { stringValue?: string };
        key_salt?: { stringValue?: string };
      };
    };
    const hash = json.fields?.key_hash?.stringValue || '';
    const salt = json.fields?.key_salt?.stringValue || '';
    if (hash && salt) return { hash, salt };
  } catch {
    // ignore
  }
  return null;
}

function normalizeIpAddress(rawIp: string): string {
  const clean = rawIp.trim().replace(/^\[|\]$/g, '');
  if (!clean) return 'unknown';
  const noPrefix = clean.replace(/^::ffff:/i, '');
  if (noPrefix === '::1') return '127.0.0.1';
  return noPrefix.slice(0, 80);
}

function getClientIp(req: Request): string {
  const cfIp = typeof req.headers['cf-connecting-ip'] === 'string' ? req.headers['cf-connecting-ip'] : '';
  if (cfIp.trim()) return normalizeIpAddress(cfIp);

  const xff = req.headers['x-forwarded-for'];
  const xffFirst = Array.isArray(xff)
    ? xff[0]
    : typeof xff === 'string'
      ? xff.split(',')[0]
      : '';
  if (xffFirst && xffFirst.trim()) return normalizeIpAddress(xffFirst);

  const xRealIp = typeof req.headers['x-real-ip'] === 'string' ? req.headers['x-real-ip'] : '';
  if (xRealIp.trim()) return normalizeIpAddress(xRealIp);

  return normalizeIpAddress(req.ip || req.socket.remoteAddress || 'unknown');
}

interface AdminDeviceEntryServer {
  id: string;
  nombre: string;
  ua: string;
  ip: string;
  vinculado_at: string;
  ultimo_acceso_ip: string;
  ultimo_ping_at: string;
}

interface AdminFirestoreDeviceRecord {
  exists: boolean;
  uid: string;
  email: string;
  nombre: string;
  rol: 'admin' | 'super_admin';
  activo: boolean;
  devices: AdminDeviceEntryServer[];
  authorizedDeviceId: string;
  authorizedDeviceName: string;
  authorizedDeviceUa: string;
  authorizedIp: string;
  deviceBoundAt: string;
  lastAccessIp: string;
  createdAt?: string;
}

interface AdminDevicesDocRecord {
  exists: boolean;
  adminUid: string;
  adminEmail: string;
  adminNombre: string;
  maxDevices: number;
  devices: AdminDeviceEntryServer[];
  lastAccessIp: string;
  lastPingAt: string;
  createdAt?: string;
}

const MAX_ADMIN_DEVICES = 3;

const adminDeviceMemoryFallback = new Map<
  string,
  {
    adminUid: string;
    adminEmail: string;
    adminNombre: string;
    devices: AdminDeviceEntryServer[];
  }
>();

function parseFirestoreDeviceArray(rawArrayVal?: {
  arrayValue?: {
    values?: Array<{
      mapValue?: {
        fields?: Record<string, { stringValue?: string }>;
      };
    }>;
  };
}): AdminDeviceEntryServer[] {
  const vals = rawArrayVal?.arrayValue?.values || [];
  const parsed: AdminDeviceEntryServer[] = [];
  for (const item of vals) {
    const f = item?.mapValue?.fields;
    if (!f) continue;
    const id = (f.id?.stringValue || '').trim();
    if (!id) continue;
    parsed.push({
      id: id.slice(0, 128),
      nombre: (f.nombre?.stringValue || 'Dispositivo').slice(0, 120),
      ua: (f.ua?.stringValue || '').slice(0, 240),
      ip: (f.ip?.stringValue || 'unknown').slice(0, 80),
      vinculado_at: (f.vinculado_at?.stringValue || '').slice(0, 50),
      ultimo_acceso_ip: (f.ultimo_acceso_ip?.stringValue || '').slice(0, 80),
      ultimo_ping_at: (f.ultimo_ping_at?.stringValue || '').slice(0, 50),
    });
  }
  return parsed.slice(0, MAX_ADMIN_DEVICES);
}

function encodeFirestoreDeviceArray(devices: AdminDeviceEntryServer[]) {
  return {
    arrayValue: {
      values: devices.slice(0, MAX_ADMIN_DEVICES).map((d) => ({
        mapValue: {
          fields: {
            id: { stringValue: d.id.slice(0, 128) },
            nombre: { stringValue: (d.nombre || 'Dispositivo').slice(0, 120) },
            ua: { stringValue: (d.ua || '').slice(0, 240) },
            ip: { stringValue: (d.ip || 'unknown').slice(0, 80) },
            vinculado_at: { stringValue: (d.vinculado_at || new Date().toISOString()).slice(0, 50) },
            ultimo_acceso_ip: { stringValue: (d.ultimo_acceso_ip || d.ip || '').slice(0, 80) },
            ultimo_ping_at: { stringValue: (d.ultimo_ping_at || '').slice(0, 50) },
          },
        },
      })),
    },
  };
}

function toClientDeviceEntries(devices: AdminDeviceEntryServer[]) {
  return devices.map((d) => ({
    id: d.id,
    name: d.nombre,
    userAgent: d.ua,
    ip: d.ip,
    boundAt: d.vinculado_at,
    lastAccessIp: d.ultimo_acceso_ip,
    lastPingAt: d.ultimo_ping_at,
  }));
}

async function readAdminDocFromFirestore(
  idToken: string,
  uid: string
): Promise<AdminFirestoreDeviceRecord | null> {
  const docUrl = `https://firestore.googleapis.com/v1/projects/${FIREBASE_PROJECT_ID}/databases/${FIRESTORE_DATABASE_ID}/documents/admins_alexpress/${encodeURIComponent(
    uid
  )}`;
  try {
    const resp = await fetch(docUrl, {
      headers: { Authorization: `Bearer ${idToken}` },
      signal: AbortSignal.timeout(4500),
    });
    if (resp.status === 404) {
      return {
        exists: false,
        uid,
        email: '',
        nombre: '',
        rol: 'admin',
        activo: true,
        devices: [],
        authorizedDeviceId: '',
        authorizedDeviceName: '',
        authorizedDeviceUa: '',
        authorizedIp: '',
        deviceBoundAt: '',
        lastAccessIp: '',
      };
    }
    if (!resp.ok) return null;
    const json = (await resp.json()) as {
      fields?: {
        uid?: { stringValue?: string };
        email?: { stringValue?: string };
        nombre?: { stringValue?: string };
        rol?: { stringValue?: string };
        activo?: { booleanValue?: boolean };
        dispositivos_autorizados?: {
          arrayValue?: {
            values?: Array<{ mapValue?: { fields?: Record<string, { stringValue?: string }> } }>;
          };
        };
        dispositivo_autorizado_id?: { stringValue?: string };
        dispositivo_autorizado_nombre?: { stringValue?: string };
        dispositivo_autorizado_ua?: { stringValue?: string };
        ip_autorizada?: { stringValue?: string };
        dispositivo_vinculado_at?: { stringValue?: string };
        ultimo_acceso_ip?: { stringValue?: string };
        created_at?: { timestampValue?: string };
      };
    };
    const f = json.fields || {};
    return {
      exists: true,
      uid: f.uid?.stringValue || uid,
      email: f.email?.stringValue || '',
      nombre: f.nombre?.stringValue || '',
      rol: f.rol?.stringValue === 'super_admin' ? 'super_admin' : 'admin',
      activo: f.activo?.booleanValue !== false,
      devices: parseFirestoreDeviceArray(f.dispositivos_autorizados),
      authorizedDeviceId: f.dispositivo_autorizado_id?.stringValue || '',
      authorizedDeviceName: f.dispositivo_autorizado_nombre?.stringValue || '',
      authorizedDeviceUa: f.dispositivo_autorizado_ua?.stringValue || '',
      authorizedIp: f.ip_autorizada?.stringValue || '',
      deviceBoundAt: f.dispositivo_vinculado_at?.stringValue || '',
      lastAccessIp: f.ultimo_acceso_ip?.stringValue || '',
      createdAt: f.created_at?.timestampValue,
    };
  } catch {
    return null;
  }
}

async function readAdminDevicesFromFirestore(
  idToken: string,
  uid: string
): Promise<AdminDevicesDocRecord | null> {
  const docUrl = `https://firestore.googleapis.com/v1/projects/${FIREBASE_PROJECT_ID}/databases/${FIRESTORE_DATABASE_ID}/documents/administradores/${encodeURIComponent(
    uid
  )}`;
  try {
    const resp = await fetch(docUrl, {
      headers: { Authorization: `Bearer ${idToken}` },
      signal: AbortSignal.timeout(4500),
    });
    if (resp.status === 404) {
      return {
        exists: false,
        adminUid: uid,
        adminEmail: '',
        adminNombre: '',
        maxDevices: MAX_ADMIN_DEVICES,
        devices: [],
        lastAccessIp: '',
        lastPingAt: '',
      };
    }
    if (!resp.ok) return null;
    const json = (await resp.json()) as {
      fields?: {
        admin_uid?: { stringValue?: string };
        admin_email?: { stringValue?: string };
        admin_nombre?: { stringValue?: string };
        max_dispositivos?: { integerValue?: string };
        dispositivos_autorizados?: {
          arrayValue?: {
            values?: Array<{ mapValue?: { fields?: Record<string, { stringValue?: string }> } }>;
          };
        };
        ultimo_acceso_ip?: { stringValue?: string };
        ultimo_ping_at?: { stringValue?: string };
        created_at?: { timestampValue?: string };
      };
    };
    const f = json.fields || {};
    return {
      exists: true,
      adminUid: f.admin_uid?.stringValue || uid,
      adminEmail: f.admin_email?.stringValue || '',
      adminNombre: f.admin_nombre?.stringValue || '',
      maxDevices: Number(f.max_dispositivos?.integerValue || MAX_ADMIN_DEVICES),
      devices: parseFirestoreDeviceArray(f.dispositivos_autorizados),
      lastAccessIp: f.ultimo_acceso_ip?.stringValue || '',
      lastPingAt: f.ultimo_ping_at?.stringValue || '',
      createdAt: f.created_at?.timestampValue,
    };
  } catch {
    return null;
  }
}

async function commitAdminDevicesToFirestore(params: {
  idToken: string;
  createDoc: boolean;
  adminUid: string;
  adminEmail: string;
  adminNombre: string;
  devices: AdminDeviceEntryServer[];
  currentIp: string;
  nowIso: string;
}): Promise<boolean> {
  const commitUrl = `https://firestore.googleapis.com/v1/projects/${FIREBASE_PROJECT_ID}/databases/${FIRESTORE_DATABASE_ID}/documents:commit`;
  const docName = `projects/${FIREBASE_PROJECT_ID}/databases/${FIRESTORE_DATABASE_ID}/documents/administradores/${params.adminUid}`;

  const fields: Record<string, unknown> = {
    admin_email: { stringValue: (params.adminEmail || 'admin@alexpressve.com').slice(0, 150) },
    admin_nombre: {
      stringValue: (params.adminNombre.trim().length >= 2 ? params.adminNombre.trim() : 'Administrador').slice(0, 100),
    },
    dispositivos_autorizados: encodeFirestoreDeviceArray(params.devices),
    ultimo_ping_at: { stringValue: params.nowIso.slice(0, 50) },
    ultimo_acceso_ip: { stringValue: params.currentIp.slice(0, 80) },
  };
  const fieldPaths: string[] = [
    'admin_email',
    'admin_nombre',
    'dispositivos_autorizados',
    'ultimo_ping_at',
    'ultimo_acceso_ip',
  ];

  if (params.createDoc) {
    fields.admin_uid = { stringValue: params.adminUid.slice(0, 128) };
    fields.max_dispositivos = { integerValue: String(MAX_ADMIN_DEVICES) };
    fieldPaths.push('admin_uid', 'max_dispositivos');
  }

  const updateTransforms: Array<{ fieldPath: string; setToServerValue: 'REQUEST_TIME' }> = [
    { fieldPath: 'updated_at', setToServerValue: 'REQUEST_TIME' },
  ];
  if (params.createDoc) {
    updateTransforms.push({ fieldPath: 'created_at', setToServerValue: 'REQUEST_TIME' });
  }

  try {
    const resp = await fetch(commitUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${params.idToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        writes: [
          {
            update: {
              name: docName,
              fields,
            },
            updateMask: { fieldPaths },
            updateTransforms,
            currentDocument: { exists: !params.createDoc },
          },
        ],
      }),
      signal: AbortSignal.timeout(5000),
    });
    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      console.warn(`[AlExpressVE] Error escribiendo en administradores/${params.adminUid}:`, resp.status, errText);
    }
    return resp.ok;
  } catch (err) {
    console.warn(`[AlExpressVE] Excepción escribiendo en administradores/${params.adminUid}:`, err);
    return false;
  }
}

async function commitAdminDeviceRecord(params: {
  idToken: string;
  uid: string;
  createDoc: boolean;
  email: string;
  nombre: string;
  rol: 'admin' | 'super_admin';
  devices: AdminDeviceEntryServer[];
  ip?: string;
  nowIso: string;
}): Promise<boolean> {
  const commitUrl = `https://firestore.googleapis.com/v1/projects/${FIREBASE_PROJECT_ID}/databases/${FIRESTORE_DATABASE_ID}/documents:commit`;
  const docName = `projects/${FIREBASE_PROJECT_ID}/databases/${FIRESTORE_DATABASE_ID}/documents/admins_alexpress/${params.uid}`;

  const first = params.devices[0];
  const fields: Record<string, unknown> = {
    ultimo_ping_at: { stringValue: params.nowIso },
    dispositivos_autorizados: encodeFirestoreDeviceArray(params.devices),
  };
  const fieldPaths: string[] = ['ultimo_ping_at', 'dispositivos_autorizados'];

  if (params.ip) {
    fields.ultimo_acceso_ip = { stringValue: params.ip.slice(0, 80) };
    fieldPaths.push('ultimo_acceso_ip');
  }

  if (first) {
    fields.dispositivo_autorizado_id = { stringValue: first.id.slice(0, 128) };
    fields.dispositivo_autorizado_nombre = { stringValue: first.nombre.slice(0, 120) };
    fields.dispositivo_autorizado_ua = { stringValue: first.ua.slice(0, 240) };
    fields.ip_autorizada = { stringValue: first.ip.slice(0, 80) };
    fields.dispositivo_vinculado_at = { stringValue: first.vinculado_at.slice(0, 50) };
    fieldPaths.push(
      'dispositivo_autorizado_id',
      'dispositivo_autorizado_nombre',
      'dispositivo_autorizado_ua',
      'ip_autorizada',
      'dispositivo_vinculado_at'
    );
  }

  if (params.createDoc) {
    fields.uid = { stringValue: params.uid };
    fields.email = { stringValue: params.email };
    fields.nombre = { stringValue: params.nombre.slice(0, 100) || 'Administrador' };
    fields.rol = { stringValue: params.rol };
    fields.activo = { booleanValue: true };
    fieldPaths.push('uid', 'email', 'nombre', 'rol', 'activo');
  }

  const updateTransforms: Array<{ fieldPath: string; setToServerValue: 'REQUEST_TIME' }> = [
    { fieldPath: 'updated_at', setToServerValue: 'REQUEST_TIME' },
  ];
  if (params.createDoc) {
    updateTransforms.push({ fieldPath: 'created_at', setToServerValue: 'REQUEST_TIME' });
  }

  try {
    const resp = await fetch(commitUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${params.idToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        writes: [
          {
            update: {
              name: docName,
              fields,
            },
            updateMask: { fieldPaths },
            updateTransforms,
            currentDocument: { exists: !params.createDoc },
          },
        ],
      }),
      signal: AbortSignal.timeout(5000),
    });
    return resp.ok;
  } catch {
    return false;
  }
}

async function verifyAdminDeviceAccess(params: {
  req: Request;
  idToken: string;
  uid: string;
  deviceId: string;
  deviceName?: string;
  userAgent?: string;
  bindIfMissing: boolean;
}): Promise<{
  allowed: boolean;
  firstBinding: boolean;
  persistedInFirestore: boolean;
  collectionName: string;
  maxDevices: number;
  usedDevices: number;
  devices: ReturnType<typeof toClientDeviceEntries>;
  boundAdminEmail: string;
  boundDeviceId: string;
  boundDeviceName: string;
  boundIp: string;
  currentIp: string;
  boundAt: string;
  reason?: string;
}> {
  const currentIp = getClientIp(params.req);
  const nowIso = new Date().toISOString();
  const cleanDeviceId = params.deviceId.trim().slice(0, 128);
  const cleanDeviceName = (params.deviceName || 'Navegador').trim().slice(0, 120) || 'Navegador';
  const cleanUa = (params.userAgent || String(params.req.headers['user-agent'] || ''))
    .trim()
    .slice(0, 240);

  const claims = await getFirebaseTokenClaims(params.idToken);
  const [adminDevicesDoc, adminRoleDoc] = await Promise.all([
    readAdminDevicesFromFirestore(params.idToken, params.uid),
    readAdminDocFromFirestore(params.idToken, params.uid),
  ]);
  const memFallback = adminDeviceMemoryFallback.get(params.uid);

  const isBootstrap = claims?.email === 'carlosescalonash@gmail.com' && Boolean(claims.emailVerified);
  const defaultRole: 'admin' | 'super_admin' =
    adminRoleDoc?.exists ? adminRoleDoc.rol : isBootstrap ? 'super_admin' : 'admin';
  const resolvedEmail =
    adminDevicesDoc?.adminEmail || adminRoleDoc?.email || memFallback?.adminEmail || claims?.email || 'admin@alexpressve.com';
  const resolvedName =
    adminDevicesDoc?.adminNombre ||
    adminRoleDoc?.nombre ||
    memFallback?.adminNombre ||
    (isBootstrap ? 'Super Admin' : 'Administrador');

  const existingDevices: AdminDeviceEntryServer[] =
    adminDevicesDoc?.exists && adminDevicesDoc.devices.length > 0
      ? [...adminDevicesDoc.devices]
      : memFallback?.devices
        ? [...memFallback.devices]
        : [];

  const existingIdx = cleanDeviceId ? existingDevices.findIndex((d) => d.id === cleanDeviceId) : -1;

  if (existingIdx >= 0) {
    const matched = existingDevices[existingIdx];
    const updatedDevices = existingDevices.map((d, idx) =>
      idx === existingIdx
        ? {
            ...d,
            nombre: cleanDeviceName || d.nombre,
            ua: cleanUa || d.ua,
            ultimo_acceso_ip: currentIp,
            ultimo_ping_at: nowIso,
          }
        : d
    );

    const persisted = await commitAdminDevicesToFirestore({
      idToken: params.idToken,
      createDoc: !adminDevicesDoc?.exists,
      adminUid: params.uid,
      adminEmail: resolvedEmail,
      adminNombre: resolvedName,
      devices: updatedDevices,
      currentIp,
      nowIso,
    });

    if (adminRoleDoc) {
      void commitAdminDeviceRecord({
        idToken: params.idToken,
        uid: params.uid,
        createDoc: !adminRoleDoc.exists,
        email: resolvedEmail,
        nombre: resolvedName,
        rol: defaultRole,
        devices: updatedDevices,
        ip: currentIp,
        nowIso,
      });
    }

    adminDeviceMemoryFallback.set(params.uid, {
      adminUid: params.uid,
      adminEmail: resolvedEmail,
      adminNombre: resolvedName,
      devices: updatedDevices,
    });

    return {
      allowed: true,
      firstBinding: false,
      persistedInFirestore: persisted || Boolean(adminDevicesDoc?.exists),
      collectionName: 'administradores',
      maxDevices: MAX_ADMIN_DEVICES,
      usedDevices: updatedDevices.length,
      devices: toClientDeviceEntries(updatedDevices),
      boundAdminEmail: resolvedEmail,
      boundDeviceId: matched.id,
      boundDeviceName: cleanDeviceName || matched.nombre,
      boundIp: matched.ip,
      currentIp,
      boundAt: matched.vinculado_at,
    };
  }

  if (existingDevices.length >= MAX_ADMIN_DEVICES) {
    const primary = existingDevices[0];
    return {
      allowed: false,
      firstBinding: false,
      persistedInFirestore: Boolean(adminDevicesDoc?.exists),
      collectionName: 'administradores',
      maxDevices: MAX_ADMIN_DEVICES,
      usedDevices: existingDevices.length,
      devices: toClientDeviceEntries(existingDevices),
      boundAdminEmail: resolvedEmail,
      boundDeviceId: primary?.id || '',
      boundDeviceName: primary?.nombre || 'Dispositivos autorizados (3/3)',
      boundIp: primary?.ip || '',
      currentIp,
      boundAt: primary?.vinculado_at || '',
      reason: `Límite máximo alcanzado (${existingDevices.length}/${MAX_ADMIN_DEVICES}): los administradores solo pueden tener hasta 3 dispositivos autorizados para usar la consola.`,
    };
  }

  if (!params.bindIfMissing || !cleanDeviceId) {
    return {
      allowed: false,
      firstBinding: false,
      persistedInFirestore: Boolean(adminDevicesDoc?.exists),
      collectionName: 'administradores',
      maxDevices: MAX_ADMIN_DEVICES,
      usedDevices: existingDevices.length,
      devices: toClientDeviceEntries(existingDevices),
      boundAdminEmail: resolvedEmail,
      boundDeviceId: existingDevices[0]?.id || '',
      boundDeviceName: existingDevices[0]?.nombre || '',
      boundIp: existingDevices[0]?.ip || '',
      currentIp,
      boundAt: existingDevices[0]?.vinculado_at || '',
      reason: 'Debes abrir la consola administrativa desde uno de tus 3 dispositivos autorizados.',
    };
  }

  const newEntry: AdminDeviceEntryServer = {
    id: cleanDeviceId,
    nombre: cleanDeviceName,
    ua: cleanUa,
    ip: currentIp,
    vinculado_at: nowIso,
    ultimo_acceso_ip: currentIp,
    ultimo_ping_at: nowIso,
  };
  const nextDevices = [...existingDevices, newEntry].slice(0, MAX_ADMIN_DEVICES);

  const savedPrimary = await commitAdminDevicesToFirestore({
    idToken: params.idToken,
    createDoc: !adminDevicesDoc?.exists,
    adminUid: params.uid,
    adminEmail: resolvedEmail,
    adminNombre: resolvedName,
    devices: nextDevices,
    currentIp,
    nowIso,
  });

  if (adminRoleDoc) {
    void commitAdminDeviceRecord({
      idToken: params.idToken,
      uid: params.uid,
      createDoc: !adminRoleDoc.exists,
      email: resolvedEmail,
      nombre: resolvedName,
      rol: defaultRole,
      devices: nextDevices,
      ip: currentIp,
      nowIso,
    });
  }

  adminDeviceMemoryFallback.set(params.uid, {
    adminUid: params.uid,
    adminEmail: resolvedEmail,
    adminNombre: resolvedName,
    devices: nextDevices,
  });

  return {
    allowed: true,
    firstBinding: true,
    persistedInFirestore: savedPrimary,
    collectionName: 'administradores',
    maxDevices: MAX_ADMIN_DEVICES,
    usedDevices: nextDevices.length,
    devices: toClientDeviceEntries(nextDevices),
    boundAdminEmail: resolvedEmail,
    boundDeviceId: newEntry.id,
    boundDeviceName: newEntry.nombre,
    boundIp: currentIp,
    currentIp,
    boundAt: nowIso,
  };
}

async function createApp() {
  const app = express();
  app.set('trust proxy', true);
  app.use((req, res, next) => {
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
    if (req.path.startsWith('/api/')) {
      const origin = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
      const allowed = origin ? isAllowedCorsOrigin(origin) : false;
      if (allowed) {
        res.setHeader('Access-Control-Allow-Origin', origin === 'null' ? '*' : origin);
        res.setHeader('Vary', 'Origin');
        res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization,X-Admin-Device-Id');
      }
      if (req.method === 'OPTIONS') {
        if (origin && !allowed) {
          res.status(403).json({ error: 'Origen no autorizado.' });
          return;
        }
        res.status(204).end();
        return;
      }
    }
    next();
  });
  app.use(express.json({ limit: '24mb' }));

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

  app.post('/api/admin/device-lock/verify', requireFirebaseAuth, async (req: FirebaseAuthRequest, res) => {
    const uid = req.uid || '';
    const idToken = (req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
    const role = await verifyAdminAndRole(idToken, uid);
    if (!role.isAdmin) {
      res.status(403).json({
        allowed: false,
        error: 'Esta cuenta no tiene privilegios de administrador activos en AlExpressVE.',
      });
      return;
    }

    const body = req.body as {
      deviceId?: unknown;
      deviceName?: unknown;
      userAgent?: unknown;
    };
    const headerDeviceId =
      typeof req.headers['x-admin-device-id'] === 'string' ? req.headers['x-admin-device-id'] : '';
    const rawDeviceId =
      typeof body?.deviceId === 'string' && body.deviceId.trim()
        ? body.deviceId.trim()
        : headerDeviceId.trim();

    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(rawDeviceId)) {
      res.status(400).json({
        allowed: false,
        error: 'Identificador de dispositivo inválido o faltante.',
      });
      return;
    }

    const result = await verifyAdminDeviceAccess({
      req,
      idToken,
      uid,
      deviceId: rawDeviceId,
      deviceName: typeof body?.deviceName === 'string' ? body.deviceName : undefined,
      userAgent: typeof body?.userAgent === 'string' ? body.userAgent : undefined,
      bindIfMissing: true,
    });

    res.setHeader('Cache-Control', 'no-store');
    if (!result.allowed) {
      res.status(403).json({
        allowed: false,
        code: 'ADMIN_DEVICE_LOCKED',
        collectionName: 'administradores',
        maxDevices: result.maxDevices,
        usedDevices: result.usedDevices,
        devices: result.devices,
        error:
          result.reason ||
          'Acceso administrativo bloqueado: cada administrador puede usar máximo 3 dispositivos autorizados en la colección administradores.',
        reason: result.reason,
        boundAdminEmail: result.boundAdminEmail,
        boundDeviceName: result.boundDeviceName,
        boundIp: result.boundIp,
        currentIp: result.currentIp,
        boundAt: result.boundAt,
      });
      return;
    }

    res.json(result);
  });

  app.post('/api/admin/device-lock/revoke', requireFirebaseAuth, async (req: FirebaseAuthRequest, res) => {
    const uid = req.uid || '';
    const idToken = (req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
    const role = await verifyAdminAndRole(idToken, uid);
    if (!role.isAdmin) {
      res.status(403).json({ error: 'Solo administradores autorizados pueden gestionar dispositivos.' });
      return;
    }

    const body = req.body as {
      targetAdminUid?: unknown;
      targetDeviceId?: unknown;
      callerDeviceId?: unknown;
    };
    const callerDeviceId =
      typeof body?.callerDeviceId === 'string' && body.callerDeviceId.trim()
        ? body.callerDeviceId.trim()
        : typeof req.headers['x-admin-device-id'] === 'string'
          ? req.headers['x-admin-device-id'].trim()
          : '';
    const targetDeviceId = typeof body?.targetDeviceId === 'string' ? body.targetDeviceId.trim() : '';
    const targetAdminUid =
      typeof body?.targetAdminUid === 'string' && body.targetAdminUid.trim()
        ? body.targetAdminUid.trim()
        : uid;

    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(callerDeviceId) || !/^[a-zA-Z0-9_-]{1,128}$/.test(targetDeviceId)) {
      res.status(400).json({ error: 'Identificador de dispositivo inválido.' });
      return;
    }
    if (targetAdminUid !== uid && !role.isSuperAdmin) {
      res.status(403).json({ error: 'Solo un Super Admin puede revocar dispositivos de otro administrador.' });
      return;
    }

    // Verify caller is using an already-authorized device
    const callerAccess = await verifyAdminDeviceAccess({
      req,
      idToken,
      uid,
      deviceId: callerDeviceId,
      bindIfMissing: false,
    });
    if (!callerAccess.allowed) {
      res.status(403).json({ error: 'Solo puedes revocar dispositivos desde un equipo ya autorizado.' });
      return;
    }

    const targetDoc = await readAdminDevicesFromFirestore(idToken, targetAdminUid);
    const currentList =
      targetDoc?.exists && targetDoc.devices.length > 0
        ? targetDoc.devices
        : adminDeviceMemoryFallback.get(targetAdminUid)?.devices || [];
    const nextList = currentList.filter((d) => d.id !== targetDeviceId);

    if (nextList.length === 0) {
      res.status(400).json({ error: 'Debe permanecer al menos 1 dispositivo autorizado activo para este administrador.' });
      return;
    }

    const nowIso = new Date().toISOString();
    const currentIp = getClientIp(req);
    const persisted = await commitAdminDevicesToFirestore({
      idToken,
      createDoc: false,
      adminUid: targetAdminUid,
      adminEmail: targetDoc?.adminEmail || 'admin@alexpressve.com',
      adminNombre: targetDoc?.adminNombre || 'Administrador',
      devices: nextList,
      currentIp,
      nowIso,
    });

    const targetRoleDoc = await readAdminDocFromFirestore(idToken, targetAdminUid);
    if (targetRoleDoc?.exists) {
      void commitAdminDeviceRecord({
        idToken,
        uid: targetAdminUid,
        createDoc: false,
        email: targetRoleDoc.email,
        nombre: targetRoleDoc.nombre,
        rol: targetRoleDoc.rol,
        devices: nextList,
        ip: currentIp,
        nowIso,
      });
    }

    const prevMem = adminDeviceMemoryFallback.get(targetAdminUid);
    if (prevMem) {
      adminDeviceMemoryFallback.set(targetAdminUid, { ...prevMem, devices: nextList });
    }

    res.json({
      ok: true,
      persistedInFirestore: persisted,
      maxDevices: MAX_ADMIN_DEVICES,
      usedDevices: nextList.length,
      devices: toClientDeviceEntries(nextList),
    });
  });

  app.get('/api/admin/payment-settings/status', requireFirebaseAuth, async (req: FirebaseAuthRequest, res) => {
    const uid = req.uid || '';
    const idToken = (req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
    const role = await verifyAdminAndRole(idToken, uid);
    if (!role.isAdmin) {
      res.status(403).json({ error: 'Esta función requiere una cuenta administradora autorizada.' });
      return;
    }
    const headerDeviceId =
      typeof req.headers['x-admin-device-id'] === 'string' ? req.headers['x-admin-device-id'].trim() : '';
    if (headerDeviceId) {
      const lockCheck = await verifyAdminDeviceAccess({
        req,
        idToken,
        uid,
        deviceId: headerDeviceId,
        bindIfMissing: false,
      });
      if (!lockCheck.allowed && lockCheck.boundDeviceId) {
        res.status(403).json({ error: lockCheck.reason || 'Dispositivo o IP no autorizados para administración.' });
        return;
      }
    }
    res.setHeader('Cache-Control', 'no-store');
    if ((process.env.ADMIN_PAYMENT_ACCESS_KEY || '').trim()) {
      res.json({ configured: true, source: 'env' });
      return;
    }
    const stored = await readStoredPaymentKeyRecord(idToken);
    if (stored) {
      res.json({ configured: true, source: 'admin_vault' });
      return;
    }
    res.json({ configured: false, source: 'unconfigured', canInitialize: role.isAdmin });
  });

  // Valida o inicializa la clave administrativa de configuración de pagos sin incluirla en el cliente.
  app.post('/api/admin/payment-settings/unlock', requireFirebaseAuth, async (req: FirebaseAuthRequest, res) => {
    const uid = req.uid || '';
    const idToken = (req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
    const role = await verifyAdminAndRole(idToken, uid);
    if (!role.isAdmin) {
      res.status(403).json({ error: 'Esta función requiere una cuenta administradora autorizada.' });
      return;
    }
    const headerDeviceId =
      typeof req.headers['x-admin-device-id'] === 'string' ? req.headers['x-admin-device-id'].trim() : '';
    if (headerDeviceId) {
      const lockCheck = await verifyAdminDeviceAccess({
        req,
        idToken,
        uid,
        deviceId: headerDeviceId,
        bindIfMissing: false,
      });
      if (!lockCheck.allowed && lockCheck.boundDeviceId) {
        res.status(403).json({ error: lockCheck.reason || 'Dispositivo o IP no autorizados para administración.' });
        return;
      }
    }

    const now = Date.now();
    const bucketKey = `${uid}_${req.ip || 'ip'}`;
    const bucket = paymentUnlockRateLimit.get(bucketKey);
    if (bucket && bucket.lockedUntil > now) {
      res.status(429).json({ error: 'Demasiados intentos fallidos. Espera unos minutos antes de reintentar.' });
      return;
    }

    const configuredKey = (process.env.ADMIN_PAYMENT_ACCESS_KEY || '').trim();
    const submittedKey = typeof req.body?.key === 'string' ? req.body.key : '';
    const setupMode = req.body?.setup === true;

    let valid = false;
    if (configuredKey) {
      const expected = Buffer.from(configuredKey, 'utf8');
      const received = Buffer.from(submittedKey, 'utf8');
      valid = expected.length === received.length && crypto.timingSafeEqual(expected, received);
    } else {
      const stored = await readStoredPaymentKeyRecord(idToken);
      if (!stored) {
        if (!setupMode) {
          res.status(412).json({
            needsSetup: true,
            error: 'Aún no se ha definido una clave administrativa de cobros. Crea una nueva clave (mínimo 8 caracteres).',
          });
          return;
        }
        if (submittedKey.trim().length < 8 || submittedKey.trim().length > 128) {
          res.status(400).json({ error: 'La nueva clave administrativa debe tener entre 8 y 128 caracteres.' });
          return;
        }
        const salt = crypto.randomBytes(16).toString('hex');
        const derived = crypto.scryptSync(submittedKey, salt, 64).toString('hex');
        const docUrl = `https://firestore.googleapis.com/v1/projects/${FIREBASE_PROJECT_ID}/databases/${FIRESTORE_DATABASE_ID}/documents/configuracion_alexpress/seguridad_pagos`;
        const saveResp = await fetch(docUrl, {
          method: 'PATCH',
          headers: {
            Authorization: `Bearer ${idToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            fields: {
              key_hash: { stringValue: derived },
              key_salt: { stringValue: salt },
              configured_by: { stringValue: uid },
              updated_at: { timestampValue: new Date().toISOString() },
            },
          }),
          signal: AbortSignal.timeout(5000),
        });
        if (!saveResp.ok) {
          res.status(502).json({ error: 'No se pudo guardar la clave administrativa inicial.' });
          return;
        }
        paymentUnlockRateLimit.delete(bucketKey);
        res.setHeader('Cache-Control', 'no-store');
        res.json({ ok: true, initialized: true });
        return;
      }

      const expectedHex = Buffer.from(stored.hash, 'hex');
      const derivedHex = crypto.scryptSync(submittedKey, stored.salt, 64);
      valid = expectedHex.length === derivedHex.length && crypto.timingSafeEqual(expectedHex, derivedHex);
    }

    if (!valid) {
      const nextCount = bucket && bucket.resetAt > now ? bucket.count + 1 : 1;
      const lockedUntil = nextCount >= 5 ? now + 10 * 60 * 1000 : 0;
      paymentUnlockRateLimit.set(bucketKey, {
        count: nextCount,
        resetAt: bucket && bucket.resetAt > now ? bucket.resetAt : now + 15 * 60 * 1000,
        lockedUntil,
      });
      res.status(401).json({ error: 'Clave de administración incorrecta.' });
      return;
    }

    paymentUnlockRateLimit.delete(bucketKey);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true });
  });

  app.get('/api/exchange-rate', async (req, res) => {
    const forceFresh = req.query.fresh === '1';
    const info = await fetchExchangeRate(forceFresh);
    res.setHeader('Cache-Control', 'no-store');
    res.json(info);
  });

  const getServerGoogleMapsApiKey = () => {
    if (runtimeAdminGoogleMapsKey) return runtimeAdminGoogleMapsKey;
    const raw = (process.env.GOOGLE_MAPS_API_KEY || process.env.VITE_GOOGLE_MAPS_API_KEY || '').trim();
    return raw && raw !== 'MY_GOOGLE_MAPS_API_KEY' ? raw : '';
  };

  async function syncPlatformApiKeysFromFirestore(idToken: string): Promise<{
    loadedFromFirestore: boolean;
    groqSyncedCount: number;
    geminiSyncedCount: number;
    googleMapsConfigured: boolean;
    databaseConfigured: boolean;
  }> {
    const baseDocUrl = `https://firestore.googleapis.com/v1/projects/${FIREBASE_PROJECT_ID}/databases/${FIRESTORE_DATABASE_ID}/documents/configuracion_alexpress/plataforma/API%20Keys`;
    const fetchKeyDoc = async (docId: string) => {
      try {
        const resp = await fetch(`${baseDocUrl}/${encodeURIComponent(docId)}`, {
          headers: { Authorization: `Bearer ${idToken}` },
          signal: AbortSignal.timeout(4000),
        });
        if (!resp.ok) return null;
        const json = (await resp.json()) as {
          fields?: Record<string, { stringValue?: string; booleanValue?: boolean }>;
        };
        return json.fields || null;
      } catch {
        return null;
      }
    };

    const [dbFields, iaLocalFields, groqFields, geminiFields, mapsFields, ...extraFieldsList] =
      await Promise.all([
        fetchKeyDoc('database'),
        fetchKeyDoc('ia_local'),
        fetchKeyDoc('groq'),
        fetchKeyDoc('gemini'),
        fetchKeyDoc('google_maps'),
        ...EXTRA_PROVIDER_IDS.map((id) => fetchKeyDoc(id)),
      ]);

    let loadedFromFirestore = false;
    if (dbFields) {
      loadedFromFirestore = true;
      runtimeAdminDatabaseConfig = {
        apiKey: dbFields.api_key?.stringValue || undefined,
        databaseId: dbFields.database_id?.stringValue || undefined,
        projectId: dbFields.project_id?.stringValue || undefined,
        active: dbFields.activa?.booleanValue !== false,
      };
    }

    if (iaLocalFields) {
      loadedFromFirestore = true;
      const enabled =
        iaLocalFields.activa?.booleanValue === true &&
        iaLocalFields.habilitada_principal?.booleanValue === true;
      const testedOk = iaLocalFields.probada_ok?.booleanValue === true;
      runtimeLocalAiState = {
        enabled,
        testedOk,
        activePrimary: enabled && testedOk,
        mode: 'local_sin_api',
        lastTestedAt: iaLocalFields.ultimo_test_at?.stringValue || undefined,
        lastSummary: iaLocalFields.ultimo_test_resumen?.stringValue || undefined,
        syncedAt: Date.now(),
      };
    } else {
      await getEffectiveLocalAiState(true, idToken);
    }

    if (groqFields) {
      loadedFromFirestore = true;
      const isActive = groqFields.activa?.booleanValue !== false;
      if (isActive) {
        const synced = extractGroqKeysFromValues([
          groqFields.api_key?.stringValue || '',
          groqFields.api_keys?.stringValue || '',
        ]);
        runtimeAdminGroqKeys = synced;
        for (const k of synced) {
          groqAuthFailedUntil.delete(k);
          groqCooldownUntil.delete(k);
          groqModelsCache.delete(k);
        }
      } else {
        runtimeAdminGroqKeys = [];
      }
    }

    if (geminiFields) {
      loadedFromFirestore = true;
      const isActive = geminiFields.activa?.booleanValue !== false;
      if (isActive) {
        const synced = extractGeminiKeysFromValues([
          geminiFields.api_key?.stringValue || '',
          geminiFields.api_keys?.stringValue || '',
        ]);
        runtimeAdminGeminiKeys = synced;
        for (const k of synced) {
          geminiAuthFailedUntil.delete(k);
          geminiCooldownUntil.delete(k);
          geminiHealthCache.delete(k);
        }
      } else {
        runtimeAdminGeminiKeys = [];
      }
    }

    EXTRA_PROVIDER_IDS.forEach((providerId, idx) => {
      const f = extraFieldsList[idx];
      if (!f) return;
      loadedFromFirestore = true;
      const isActive = f.activa?.booleanValue !== false;
      if (isActive) {
        const synced = extractGenericKeysFromValues([
          f.api_key?.stringValue || '',
          f.api_keys?.stringValue || '',
        ]);
        runtimeAdminExtraProviderKeys.set(providerId, synced);
        for (const k of synced) {
          extraAuthFailedUntil.delete(`${providerId}:${k}`);
          extraCooldownUntil.delete(`${providerId}:${k}`);
        }
        for (const cacheKey of Array.from(extraHealthCache.keys())) {
          if (cacheKey.startsWith(`${providerId}:`)) {
            extraHealthCache.delete(cacheKey);
          }
        }
      } else {
        runtimeAdminExtraProviderKeys.set(providerId, []);
      }
    });

    if (mapsFields) {
      loadedFromFirestore = true;
      const isActive = mapsFields.activa?.booleanValue !== false;
      const rawMapsKey = (mapsFields.api_key?.stringValue || '').trim();
      runtimeAdminGoogleMapsKey = isActive && rawMapsKey && rawMapsKey !== 'MY_GOOGLE_MAPS_API_KEY' ? rawMapsKey : '';
    }

    return {
      loadedFromFirestore,
      groqSyncedCount: runtimeAdminGroqKeys.length,
      geminiSyncedCount: runtimeAdminGeminiKeys.length,
      googleMapsConfigured: Boolean(getServerGoogleMapsApiKey()),
      databaseConfigured: Boolean(runtimeAdminDatabaseConfig?.apiKey || FIREBASE_WEB_API_KEY),
    };
  }

  app.get('/api/maps-config', (_req, res) => {
    const apiKey = getServerGoogleMapsApiKey();
    res.setHeader('Cache-Control', 'no-store');
    res.json({ apiKey });
  });

  app.get('/api/admin/api-keys/runtime-status', requireFirebaseAuth, async (req: FirebaseAuthRequest, res) => {
    const uid = req.uid || '';
    const idToken = (req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
    const role = await verifyAdminAndRole(idToken, uid);
    if (!role.isAdmin) {
      res.status(403).json({ error: 'Solo administradores autorizados pueden consultar la configuración de API Keys.' });
      return;
    }

    const callerDeviceId =
      typeof req.headers['x-admin-device-id'] === 'string' ? req.headers['x-admin-device-id'].trim() : '';
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(callerDeviceId)) {
      res.status(403).json({ error: 'Dispositivo de administrador no verificado.' });
      return;
    }
    const callerAccess = await verifyAdminDeviceAccess({
      req,
      idToken,
      uid,
      deviceId: callerDeviceId,
      bindIfMissing: false,
    });
    if (!callerAccess.allowed) {
      res.status(403).json({ error: 'Solo un dispositivo autorizado puede consultar el estado de API Keys.' });
      return;
    }

    await syncPlatformApiKeysFromFirestore(idToken);
    const probe = await probeAllAiProvidersStatus(true);

    res.setHeader('Cache-Control', 'no-store');
    res.json({
      localAi: probe.localAi,
      groqKeyCount: probe.groqKeys.length,
      groqHealthyCount: probe.groqHealthyCount,
      groqStatusCounts: probe.groqStatusCounts,
      ...(probe.groqErrorMessage && probe.groqHealthyCount === 0 ? { groqErrorMessage: probe.groqErrorMessage } : {}),
      geminiKeyCount: probe.geminiKeys.length,
      geminiHealthyCount: probe.geminiHealthyCount,
      geminiStatusCounts: probe.geminiStatusCounts,
      ...(probe.geminiErrorMessage && probe.geminiHealthyCount === 0
        ? { geminiErrorMessage: probe.geminiErrorMessage }
        : {}),
      aiProviders: probe.aiProviders,
      totalHealthyAiProviders: probe.totalHealthyAiProviders,
      googleMapsConfigured: Boolean(getServerGoogleMapsApiKey()),
      databaseConnected: true,
      databaseId: FIRESTORE_DATABASE_ID,
    });
  });

  app.post('/api/admin/api-keys/sync', requireFirebaseAuth, async (req: FirebaseAuthRequest, res) => {
    const uid = req.uid || '';
    const idToken = (req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
    const role = await verifyAdminAndRole(idToken, uid);
    if (!role.isAdmin) {
      res.status(403).json({ error: 'Solo administradores autorizados pueden sincronizar API Keys.' });
      return;
    }

    const callerDeviceId =
      typeof req.headers['x-admin-device-id'] === 'string' ? req.headers['x-admin-device-id'].trim() : '';
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(callerDeviceId)) {
      res.status(403).json({ error: 'Dispositivo de administrador no verificado.' });
      return;
    }
    const callerAccess = await verifyAdminDeviceAccess({
      req,
      idToken,
      uid,
      deviceId: callerDeviceId,
      bindIfMissing: false,
    });
    if (!callerAccess.allowed) {
      res.status(403).json({ error: 'Solo un dispositivo autorizado puede sincronizar API Keys.' });
      return;
    }

    const syncResult = await syncPlatformApiKeysFromFirestore(idToken);
    const probe = await probeAllAiProvidersStatus(true);

    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ok: true,
      loadedFromFirestore: syncResult.loadedFromFirestore,
      localAi: probe.localAi,
      groqKeyCount: probe.groqKeys.length,
      groqHealthyCount: probe.groqHealthyCount,
      groqStatusCounts: probe.groqStatusCounts,
      ...(probe.groqErrorMessage && probe.groqHealthyCount === 0 ? { groqErrorMessage: probe.groqErrorMessage } : {}),
      geminiKeyCount: probe.geminiKeys.length,
      geminiHealthyCount: probe.geminiHealthyCount,
      geminiStatusCounts: probe.geminiStatusCounts,
      ...(probe.geminiErrorMessage && probe.geminiHealthyCount === 0
        ? { geminiErrorMessage: probe.geminiErrorMessage }
        : {}),
      aiProviders: probe.aiProviders,
      totalHealthyAiProviders: probe.totalHealthyAiProviders,
      googleMapsConfigured: Boolean(getServerGoogleMapsApiKey()),
      databaseConnected: true,
      databaseId: FIRESTORE_DATABASE_ID,
    });
  });

  app.post('/api/admin/local-ai/test', requireFirebaseAuth, async (req: FirebaseAuthRequest, res) => {
    const uid = req.uid || '';
    const idToken = (req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
    const role = await verifyAdminAndRole(idToken, uid);
    if (!role.isAdmin) {
      res.status(403).json({ error: 'Solo administradores autorizados pueden probar la IA Local.' });
      return;
    }

    const callerDeviceId =
      typeof req.headers['x-admin-device-id'] === 'string' ? req.headers['x-admin-device-id'].trim() : '';
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(callerDeviceId)) {
      res.status(403).json({ error: 'Dispositivo de administrador no verificado.' });
      return;
    }
    const callerAccess = await verifyAdminDeviceAccess({
      req,
      idToken,
      uid,
      deviceId: callerDeviceId,
      bindIfMissing: false,
    });
    if (!callerAccess.allowed) {
      res.status(403).json({ error: 'Solo un dispositivo autorizado puede probar la IA Local.' });
      return;
    }

    const startedAt = Date.now();
    try {
      const grounded = await buildGroundedCatalogContext(idToken, uid, true);
      if (!grounded.stats.connected) {
        res.json({
          ok: false,
          dbConnected: false,
          databaseId: FIRESTORE_DATABASE_ID,
          storesCount: grounded.stats.storesCount,
          productsCount: grounded.stats.productsCount,
          categoriesCount: grounded.stats.categoriesCount,
          exchangeRateUsd: grounded.stats.exchangeRateUsd,
          latencyMs: Date.now() - startedAt,
          testedAt: new Date().toISOString(),
          summary: `No se pudo conectar a Firestore (${grounded.stats.dbError || 'sin respuesta'}).`,
          sampleQuery: '¿Qué tiendas y productos hay disponibles y cuál es la tasa BCV?',
          sampleReply: '',
          errorMessage: grounded.stats.dbError || 'Firestore no respondió al diagnóstico de IA Local.',
        });
        return;
      }

      const sampleQuery = '¿Qué tiendas y productos hay disponibles y cuál es la tasa BCV?';
      const sampleReply = runLocalAiHelpQuery({
        message: sampleQuery,
        history: [],
        grounded,
        isAdminUser: true,
        context: { screen: 'admin', userRole: 'admin', isAndroid: false, adminPanel: true },
        parsedMediaItems: [],
        textDocsNotes: '',
      });
      const adminQueueReply = runLocalAiHelpQuery({
        message: 'Resumen de colas pendientes y regla de comisión 20% y fiado',
        history: [],
        grounded,
        isAdminUser: true,
        context: { screen: 'admin', userRole: 'admin', isAndroid: false, adminPanel: true },
        parsedMediaItems: [],
        textDocsNotes: '',
      });

      const ok = Boolean(sampleReply && sampleReply.length >= 25 && adminQueueReply && adminQueueReply.length >= 25);
      const latencyMs = Date.now() - startedAt;
      const testedAt = new Date().toISOString();
      const summary = ok
        ? `Motor local operativo sin APIs externas (${latencyMs} ms). Firestore conectado: ${grounded.stats.storesCount} tiendas, ${grounded.stats.productsCount} productos, ${grounded.stats.categoriesCount} categorías${
            grounded.stats.exchangeRateUsd ? `, BCV Bs. ${grounded.stats.exchangeRateUsd.toFixed(2)}` : ''
          }.`
        : 'La IA Local devolvió una respuesta incompleta en la prueba.';

      runtimeLocalAiState = {
        ...runtimeLocalAiState,
        testedOk: ok,
        lastTestedAt: testedAt,
        lastSummary: summary,
        syncedAt: Date.now(),
      };

      res.setHeader('Cache-Control', 'no-store');
      res.json({
        ok,
        dbConnected: grounded.stats.connected,
        databaseId: FIRESTORE_DATABASE_ID,
        storesCount: grounded.stats.storesCount,
        productsCount: grounded.stats.productsCount,
        categoriesCount: grounded.stats.categoriesCount,
        exchangeRateUsd: grounded.stats.exchangeRateUsd,
        latencyMs,
        testedAt,
        summary,
        sampleQuery,
        sampleReply,
      });
    } catch (err) {
      const msg = sanitizeAiErrorMessage(err instanceof Error ? err.message : String(err));
      res.status(500).json({
        ok: false,
        dbConnected: false,
        databaseId: FIRESTORE_DATABASE_ID,
        storesCount: 0,
        productsCount: 0,
        categoriesCount: 0,
        exchangeRateUsd: null,
        latencyMs: Date.now() - startedAt,
        testedAt: new Date().toISOString(),
        summary: `Error al probar IA Local: ${msg}`,
        sampleQuery: '¿Qué tiendas y productos hay disponibles y cuál es la tasa BCV?',
        sampleReply: '',
        errorMessage: msg,
      });
    }
  });

  app.post('/api/admin/local-ai/establish', requireFirebaseAuth, async (req: FirebaseAuthRequest, res) => {
    const uid = req.uid || '';
    const idToken = (req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
    const role = await verifyAdminAndRole(idToken, uid);
    if (!role.isAdmin) {
      res.status(403).json({ error: 'Solo administradores autorizados pueden establecer la IA Local.' });
      return;
    }

    const callerDeviceId =
      typeof req.headers['x-admin-device-id'] === 'string' ? req.headers['x-admin-device-id'].trim() : '';
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(callerDeviceId)) {
      res.status(403).json({ error: 'Dispositivo de administrador no verificado.' });
      return;
    }
    const callerAccess = await verifyAdminDeviceAccess({
      req,
      idToken,
      uid,
      deviceId: callerDeviceId,
      bindIfMissing: false,
    });
    if (!callerAccess.allowed) {
      res.status(403).json({ error: 'Solo un dispositivo autorizado puede establecer cambios de IA Local.' });
      return;
    }

    const { enabled, testedOk, testedSummary, testedAt } = req.body as {
      enabled?: boolean;
      testedOk?: boolean;
      testedSummary?: string;
      testedAt?: string;
    };
    const nextEnabled = Boolean(enabled);
    const nextTestedOk = Boolean(testedOk || runtimeLocalAiState.testedOk || !nextEnabled);

    if (nextEnabled && !nextTestedOk) {
      res.status(400).json({ error: 'Debes probar primero la IA Local con éxito antes de establecer los cambios.' });
      return;
    }

    runtimeLocalAiState = {
      enabled: nextEnabled,
      testedOk: nextTestedOk,
      activePrimary: nextEnabled && nextTestedOk,
      mode: 'local_sin_api',
      lastTestedAt: (typeof testedAt === 'string' && testedAt.trim()) || runtimeLocalAiState.lastTestedAt,
      lastSummary: (typeof testedSummary === 'string' && testedSummary.trim()) || runtimeLocalAiState.lastSummary,
      syncedAt: Date.now(),
    };

    const probe = await probeAllAiProvidersStatus(true);
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ok: true,
      localAi: runtimeLocalAiState,
      runtime: {
        ok: true,
        loadedFromFirestore: true,
        localAi: probe.localAi,
        groqKeyCount: probe.groqKeys.length,
        groqHealthyCount: probe.groqHealthyCount,
        groqStatusCounts: probe.groqStatusCounts,
        ...(probe.groqErrorMessage && probe.groqHealthyCount === 0
          ? { groqErrorMessage: probe.groqErrorMessage }
          : {}),
        geminiKeyCount: probe.geminiKeys.length,
        geminiHealthyCount: probe.geminiHealthyCount,
        geminiStatusCounts: probe.geminiStatusCounts,
        ...(probe.geminiErrorMessage && probe.geminiHealthyCount === 0
          ? { geminiErrorMessage: probe.geminiErrorMessage }
          : {}),
        aiProviders: probe.aiProviders,
        totalHealthyAiProviders: probe.totalHealthyAiProviders,
        googleMapsConfigured: Boolean(getServerGoogleMapsApiKey()),
        databaseConnected: true,
        databaseId: FIRESTORE_DATABASE_ID,
      },
    });
  });

  app.post('/api/admin/local-ai/chat', requireFirebaseAuth, async (req: FirebaseAuthRequest, res) => {
    const uid = req.uid || '';
    const idToken = (req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
    const role = await verifyAdminAndRole(idToken, uid);
    if (!role.isAdmin) {
      res.status(403).json({ error: 'Solo administradores autorizados pueden consultar la IA Local.' });
      return;
    }

    const callerDeviceId =
      typeof req.headers['x-admin-device-id'] === 'string' ? req.headers['x-admin-device-id'].trim() : '';
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(callerDeviceId)) {
      res.status(403).json({ error: 'Dispositivo de administrador no verificado.' });
      return;
    }
    const callerAccess = await verifyAdminDeviceAccess({
      req,
      idToken,
      uid,
      deviceId: callerDeviceId,
      bindIfMissing: false,
    });
    if (!callerAccess.allowed) {
      res.status(403).json({ error: 'Solo un dispositivo autorizado puede usar la consola de IA Local.' });
      return;
    }

    const { message, history } = req.body as {
      message?: string;
      history?: Array<{ role?: string; text?: string }>;
    };
    const cleanMessage = typeof message === 'string' ? message.trim().slice(0, 2000) : '';
    if (!cleanMessage) {
      res.status(400).json({ error: 'Escribe una consulta o mensaje para la IA Local.' });
      return;
    }

    const startedAt = Date.now();
    const grounded = await buildGroundedCatalogContext(idToken, uid, true);
    try {
      const reply = runLocalAiHelpQuery({
        message: cleanMessage,
        history,
        grounded,
        isAdminUser: true,
        context: { screen: 'admin', userRole: 'admin', isAndroid: false, adminPanel: true },
        parsedMediaItems: [],
        textDocsNotes: '',
      });
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        ok: true,
        reply,
        provider: 'ia_local',
        usedFallback: false,
        dbConnected: grounded.stats.connected,
        databaseId: FIRESTORE_DATABASE_ID,
        storesCount: grounded.stats.storesCount,
        productsCount: grounded.stats.productsCount,
        categoriesCount: grounded.stats.categoriesCount,
        exchangeRateUsd: grounded.stats.exchangeRateUsd,
        latencyMs: Date.now() - startedAt,
      });
      return;
    } catch (localErr) {
      const localReason = sanitizeAiErrorMessage(
        localErr instanceof Error ? localErr.message : String(localErr)
      );
      // Respaldo automático con APIs externas configuradas si IA Local falló
      const backupProviders = getProviderOrder(false);
      const safeContext = grounded.summaryText ? `DATOS EN FIRESTORE:\n${grounded.summaryText}\n\n` : '';
      const sysPrompt = `Eres el asistente administrativo de AlExpressVE. IA Local falló (${localReason}); estás respondiendo como respaldo con base de datos Firestore (${FIRESTORE_DATABASE_ID}). Responde claro y en español.`;
      for (const provider of backupProviders) {
        if (provider === 'ia_local') continue;
        try {
          if (provider === 'groq') {
            const reply = (
              await callGroqChat({
                messages: [
                  { role: 'system', content: sysPrompt },
                  { role: 'user', content: `${safeContext}Consulta admin: ${cleanMessage}` },
                ],
                temperature: 0.25,
                maxTokens: 700,
              })
            ).trim();
            if (reply) {
              res.json({
                ok: true,
                reply,
                provider: 'groq',
                usedFallback: true,
                dbConnected: grounded.stats.connected,
                databaseId: FIRESTORE_DATABASE_ID,
                storesCount: grounded.stats.storesCount,
                productsCount: grounded.stats.productsCount,
                categoriesCount: grounded.stats.categoriesCount,
                exchangeRateUsd: grounded.stats.exchangeRateUsd,
                latencyMs: Date.now() - startedAt,
              });
              return;
            }
          } else if (provider === 'gemini') {
            const reply = (
              await callGeminiChat({
                systemInstruction: sysPrompt,
                contents: `${safeContext}Consulta admin: ${cleanMessage}`,
              })
            ).trim();
            if (reply) {
              res.json({
                ok: true,
                reply,
                provider: 'gemini',
                usedFallback: true,
                dbConnected: grounded.stats.connected,
                databaseId: FIRESTORE_DATABASE_ID,
                storesCount: grounded.stats.storesCount,
                productsCount: grounded.stats.productsCount,
                categoriesCount: grounded.stats.categoriesCount,
                exchangeRateUsd: grounded.stats.exchangeRateUsd,
                latencyMs: Date.now() - startedAt,
              });
              return;
            }
          } else {
            const reply = (
              await callOpenAiCompatibleProviderChat(provider, {
                messages: [
                  { role: 'system', content: sysPrompt },
                  { role: 'user', content: `${safeContext}Consulta admin: ${cleanMessage}` },
                ],
                temperature: 0.25,
                maxTokens: 700,
              })
            ).trim();
            if (reply) {
              res.json({
                ok: true,
                reply,
                provider,
                usedFallback: true,
                dbConnected: grounded.stats.connected,
                databaseId: FIRESTORE_DATABASE_ID,
                storesCount: grounded.stats.storesCount,
                productsCount: grounded.stats.productsCount,
                categoriesCount: grounded.stats.categoriesCount,
                exchangeRateUsd: grounded.stats.exchangeRateUsd,
                latencyMs: Date.now() - startedAt,
              });
              return;
            }
          }
        } catch {
          // continúa al siguiente proveedor de respaldo
        }
      }

      res.status(503).json({
        ok: false,
        reply: '',
        provider: 'ia_local',
        usedFallback: false,
        dbConnected: grounded.stats.connected,
        databaseId: FIRESTORE_DATABASE_ID,
        storesCount: grounded.stats.storesCount,
        productsCount: grounded.stats.productsCount,
        categoriesCount: grounded.stats.categoriesCount,
        exchangeRateUsd: grounded.stats.exchangeRateUsd,
        latencyMs: Date.now() - startedAt,
        errorMessage: `IA Local no disponible (${localReason}) y ninguna API de respaldo pudo responder.`,
      });
    }
  });

  app.get('/api/health', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ok: true,
      service: 'alexpressve-backend',
      timestamp: new Date().toISOString(),
    });
  });

  app.get('/api/ai-status', async (req, res) => {
    const authToken = (req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
    if (authToken) {
      const uid = await verifyFirebaseIdToken(authToken);
      if (uid) {
        const role = await verifyAdminAndRole(authToken, uid);
        if (role.isAdmin) {
          await syncPlatformApiKeysFromFirestore(authToken).catch(() => null);
        }
      }
    }
    const shouldProbe = req.query.probe === '1';

    let dbConnected = false;
    let dbError: string | undefined;
    let storesCount = 0;
    let categoriesCount = 0;
    let exchangeRateUsd: number | null = null;

    const dbProbePromise = shouldProbe
      ? (async () => {
          try {
            const [rateRes, storesResp, catsResp, paymentCfgResp] = await Promise.all([
              fetchExchangeRate(false).catch(() => null),
              fetch(
                `https://firestore.googleapis.com/v1/projects/${FIREBASE_PROJECT_ID}/databases/${FIRESTORE_DATABASE_ID}/documents:runQuery`,
                {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                    structuredQuery: {
                      from: [{ collectionId: 'tiendas_publicas' }],
                      where: {
                        compositeFilter: {
                          op: 'AND',
                          filters: [
                            {
                              fieldFilter: {
                                field: { fieldPath: 'cuenta_suspendida' },
                                op: 'EQUAL',
                                value: { booleanValue: false },
                              },
                            },
                            {
                              fieldFilter: {
                                field: { fieldPath: 'pais' },
                                op: 'EQUAL',
                                value: { stringValue: 'VE' },
                              },
                            },
                          ],
                        },
                      },
                      limit: 25,
                    },
                  }),
                  signal: AbortSignal.timeout(4500),
                }
              ).catch(() => null),
              fetch(
                `https://firestore.googleapis.com/v1/projects/${FIREBASE_PROJECT_ID}/databases/${FIRESTORE_DATABASE_ID}/documents:runQuery`,
                {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                    structuredQuery: {
                      from: [{ collectionId: 'categorias_alexpress' }],
                      where: {
                        fieldFilter: {
                          field: { fieldPath: 'activa' },
                          op: 'EQUAL',
                          value: { booleanValue: true },
                        },
                      },
                      limit: 30,
                    },
                  }),
                  signal: AbortSignal.timeout(4500),
                }
              ).catch(() => null),
              fetch(
                `https://firestore.googleapis.com/v1/projects/${FIREBASE_PROJECT_ID}/databases/${FIRESTORE_DATABASE_ID}/documents/configuracion_alexpress/metodos_pago`,
                { signal: AbortSignal.timeout(3500) }
              ).catch(() => null),
            ]);

            if (rateRes && rateRes.rate > 0) {
              exchangeRateUsd = rateRes.rate;
            }
            if (storesResp?.ok) {
              dbConnected = true;
              const sRows = (await storesResp.json()) as Array<{ document?: unknown }>;
              storesCount = sRows.filter((r) => Boolean(r.document)).length;
            } else if (storesResp) {
              dbError = `tiendas_publicas HTTP ${storesResp.status}`;
            }
            if (catsResp?.ok) {
              dbConnected = true;
              const cRows = (await catsResp.json()) as Array<{ document?: unknown }>;
              categoriesCount = cRows.filter((r) => Boolean(r.document)).length;
            } else if (catsResp && !dbError) {
              dbError = `categorias_alexpress HTTP ${catsResp.status}`;
            }
            if (paymentCfgResp?.ok) {
              dbConnected = true;
            }
          } catch (err) {
            dbConnected = false;
            dbError = sanitizeAiErrorMessage(err instanceof Error ? err.message : String(err));
          }
        })()
      : Promise.resolve();

    const [, aiProbe] = await Promise.all([dbProbePromise, probeAllAiProvidersStatus(shouldProbe)]);

    const firstHealthyProvider = ALL_AI_PROVIDER_ORDER.find(
      (id) => (aiProbe.aiProviders[id]?.healthyCount ?? 0) > 0
    );
    const anyConfigured = ALL_AI_PROVIDER_ORDER.some((id) => aiProbe.aiProviders[id]?.configured);
    const ready = Boolean(aiProbe.localAi.activePrimary || aiProbe.totalHealthyAiProviders > 0);
    const activeProvider = aiProbe.localAi.activePrimary ? 'ia_local' : firstHealthyProvider || 'groq';

    res.setHeader('Cache-Control', 'no-store');
    res.json({
      configured: anyConfigured,
      ready,
      provider: activeProvider,
      localAi: aiProbe.localAi,
      groqConfigured: aiProbe.groqKeys.length > 0,
      groqKeyCount: aiProbe.groqKeys.length,
      groqHealthyCount: aiProbe.groqHealthyCount,
      groqKeyLengths: aiProbe.groqKeys.map((k) => k.length),
      ...(Object.keys(aiProbe.groqStatusCounts).length > 0 ? { groqStatusCounts: aiProbe.groqStatusCounts } : {}),
      ...(aiProbe.groqErrorMessage && aiProbe.groqHealthyCount === 0
        ? { groqErrorMessage: aiProbe.groqErrorMessage }
        : {}),
      groqModelsPreferred: GROQ_TEXT_PREFERRED.slice(0, 4),
      geminiConfigured: aiProbe.geminiKeys.length > 0,
      geminiKeyCount: aiProbe.geminiKeys.length,
      geminiHealthyCount: aiProbe.geminiHealthyCount,
      ...(Object.keys(aiProbe.geminiStatusCounts).length > 0
        ? { geminiStatusCounts: aiProbe.geminiStatusCounts }
        : {}),
      ...(aiProbe.geminiErrorMessage && aiProbe.geminiHealthyCount === 0
        ? { geminiErrorMessage: aiProbe.geminiErrorMessage }
        : {}),
      geminiFallbackModel: GEMINI_FALLBACK_MODEL,
      aiProviders: aiProbe.aiProviders,
      totalHealthyAiProviders: aiProbe.totalHealthyAiProviders,
      dbConnected,
      dbDatabaseId: FIRESTORE_DATABASE_ID,
      ...(dbError ? { dbError } : {}),
      storesCount,
      categoriesCount,
      exchangeRateUsd,
    });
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

  interface GeoSearchResultItem {
    id: string;
    label: string;
    streetAddress: string;
    sector: string;
    city: string;
    state: string;
    lat: number;
    lng: number;
    source: string;
  }

  app.post('/api/geo/search', async (req, res) => {
    const body = req.body as { query?: unknown; lat?: unknown; lng?: unknown };
    const query = typeof body.query === 'string' ? body.query.trim().slice(0, 140) : '';
    if (query.length < 2) {
      res.status(400).json({ error: 'Escribe al menos 2 caracteres de la dirección, sector o ciudad en Venezuela.' });
      return;
    }

    const biasLat = Number(body.lat);
    const biasLng = Number(body.lng);
    const hasBias = isInsideVenezuela(biasLat, biasLng);
    const mapsKey = getServerGoogleMapsApiKey();
    const candidates: GeoSearchResultItem[] = [];

    const pushCandidate = (item: GeoSearchResultItem) => {
      if (!isInsideVenezuela(item.lat, item.lng)) return;
      const duplicate = candidates.some(
        (existing) =>
          Math.abs(existing.lat - item.lat) < 0.0007 &&
          Math.abs(existing.lng - item.lng) < 0.0007 &&
          existing.streetAddress.toLowerCase() === item.streetAddress.toLowerCase()
      );
      if (!duplicate) {
        candidates.push(item);
      }
    };

    const gmpTasks: Array<Promise<void>> = [];

    if (mapsKey) {
      gmpTasks.push(
        (async () => {
          try {
            const url = `https://geocode.googleapis.com/v4/geocode/address/${encodeURIComponent(
              query
            )}?languageCode=es&regionCode=ve`;
            const resp = await fetch(url, {
              headers: {
                'X-Goog-Api-Key': mapsKey,
                'X-Goog-Maps-Solution-ID': 'gmp_git_agentskills_v1',
                'User-Agent': 'AlExpressVE/1.0',
              },
              signal: AbortSignal.timeout(4000),
            });
            if (!resp.ok) return;
            const json = (await resp.json()) as {
              results?: Array<{
                placeId?: string;
                formattedAddress?: string;
                location?: { latitude?: number; longitude?: number };
                addressComponents?: Array<{ longText?: string; types?: string[] }>;
              }>;
            };
            for (const r of json.results || []) {
              const lat = Number(r.location?.latitude);
              const lng = Number(r.location?.longitude);
              if (!isInsideVenezuela(lat, lng)) continue;
              const comps = r.addressComponents || [];
              const findComp = (t: string) =>
                comps.find((c) => c.types?.includes(t))?.longText || '';
              const route = findComp('route');
              const sector =
                findComp('sublocality') || findComp('neighborhood') || findComp('sublocality_level_1') || '';
              const city = findComp('locality') || findComp('administrative_area_level_2') || '';
              const state = findComp('administrative_area_level_1') || '';
              const formatted = (r.formattedAddress || '').trim();
              pushCandidate({
                id: r.placeId || `ggeo_${lat.toFixed(5)}_${lng.toFixed(5)}`,
                label: formatted || [route, sector, city, state].filter(Boolean).join(', '),
                streetAddress: formatted || [route, sector, city, state].filter(Boolean).join(', '),
                sector: sector || city || 'Zona Urbana',
                city: city || 'Venezuela',
                state: state || 'Venezuela',
                lat,
                lng,
                source: 'google_geocode_v4',
              });
            }
          } catch {
            // Fallback seamlessly
          }
        })()
      );

      gmpTasks.push(
        (async () => {
          try {
            const acResp = await fetch('https://places.googleapis.com/v1/places:autocomplete', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'X-Goog-Api-Key': mapsKey,
                'X-Goog-Maps-Solution-ID': 'gmp_git_agentskills_v1',
                'X-Goog-FieldMask':
                  'suggestions.placePrediction.placeId,suggestions.placePrediction.text.text',
                'User-Agent': 'AlExpressVE/1.0',
              },
              body: JSON.stringify({
                input: query,
                includedRegionCodes: ['ve'],
                languageCode: 'es',
                ...(hasBias
                  ? {
                      locationBias: {
                        circle: {
                          center: { latitude: biasLat, longitude: biasLng },
                          radius: 50000.0,
                        },
                      },
                    }
                  : {}),
              }),
              signal: AbortSignal.timeout(4000),
            });
            if (!acResp.ok) return;
            const acJson = (await acResp.json()) as {
              suggestions?: Array<{
                placePrediction?: {
                  placeId?: string;
                  text?: { text?: string };
                };
              }>;
            };
            const predictions = (acJson.suggestions || [])
              .map((s) => s.placePrediction)
              .filter((p): p is { placeId: string; text?: { text?: string } } => Boolean(p?.placeId))
              .slice(0, 4);

            await Promise.allSettled(
              predictions.map(async (p) => {
                const detResp = await fetch(
                  `https://places.googleapis.com/v1/places/${encodeURIComponent(p.placeId)}?languageCode=es`,
                  {
                    headers: {
                      'X-Goog-Api-Key': mapsKey,
                      'X-Goog-Maps-Solution-ID': 'gmp_git_agentskills_v1',
                      'X-Goog-FieldMask': 'id,displayName,formattedAddress,location,addressComponents',
                    },
                    signal: AbortSignal.timeout(3500),
                  }
                );
                if (!detResp.ok) return;
                const det = (await detResp.json()) as {
                  id?: string;
                  displayName?: { text?: string };
                  formattedAddress?: string;
                  location?: { latitude?: number; longitude?: number };
                  addressComponents?: Array<{ longText?: string; types?: string[] }>;
                };
                const lat = Number(det.location?.latitude);
                const lng = Number(det.location?.longitude);
                if (!isInsideVenezuela(lat, lng)) return;
                const comps = det.addressComponents || [];
                const findComp = (t: string) =>
                  comps.find((c) => c.types?.includes(t))?.longText || '';
                const sector = findComp('sublocality') || findComp('neighborhood') || '';
                const city = findComp('locality') || findComp('administrative_area_level_2') || '';
                const state = findComp('administrative_area_level_1') || '';
                const label = det.formattedAddress || p.text?.text || det.displayName?.text || query;
                pushCandidate({
                  id: det.id || p.placeId,
                  label,
                  streetAddress: label,
                  sector: sector || det.displayName?.text || city || 'Zona Urbana',
                  city: city || 'Venezuela',
                  state: state || 'Venezuela',
                  lat,
                  lng,
                  source: 'google_places_v1',
                });
              })
            );
          } catch {
            // Fallback seamlessly
          }
        })()
      );
    }

    const osmTask = (async () => {
      try {
        const viewbox = hasBias
          ? `&viewbox=${(biasLng - 0.5).toFixed(4)},${(biasLat + 0.5).toFixed(4)},${(biasLng + 0.5).toFixed(4)},${(biasLat - 0.5).toFixed(4)}`
          : '';
        const osmUrl = `https://nominatim.openstreetmap.org/search?format=jsonv2&countrycodes=ve&limit=6&addressdetails=1&q=${encodeURIComponent(
          query
        )}${viewbox}`;
        const resp = await fetch(osmUrl, {
          headers: {
            'User-Agent': 'AlExpressVE/1.0 (venezuela-store-locator)',
            'Accept-Language': 'es',
          },
          signal: AbortSignal.timeout(4000),
        });
        if (!resp.ok) return;
        const rows = (await resp.json()) as Array<{
          place_id?: number;
          lat?: string;
          lon?: string;
          display_name?: string;
          address?: Record<string, string>;
        }>;
        for (const r of rows) {
          const lat = Number(r.lat);
          const lng = Number(r.lon);
          if (!isInsideVenezuela(lat, lng)) continue;
          const a = r.address || {};
          const road = a.road || a.pedestrian || a.amenity || '';
          const sector = a.suburb || a.neighbourhood || a.quarter || a.residential || '';
          const city = a.city || a.town || a.municipality || a.county || '';
          const state = a.state || '';
          const clean =
            [road, sector, city, state].filter(Boolean).join(', ') ||
            (r.display_name || '').slice(0, 160);
          pushCandidate({
            id: `osm_${r.place_id || lat.toFixed(5)}_${lng.toFixed(5)}`,
            label: clean,
            streetAddress: clean,
            sector: sector || city || 'Centro',
            city: city || 'Venezuela',
            state: state || 'Venezuela',
            lat,
            lng,
            source: 'osm_nominatim',
          });
        }
      } catch {
        // Fallback to Photon
      }
    })();

    const photonTask = (async () => {
      try {
        const photonUrl = `https://photon.komoot.io/api/?q=${encodeURIComponent(
          `${query}, Venezuela`
        )}&limit=6&lang=es&lat=${hasBias ? biasLat : 10.4806}&lon=${hasBias ? biasLng : -66.9036}&bbox=-73.5,0.6,-59.5,12.5`;
        const resp = await fetch(photonUrl, {
          headers: { 'User-Agent': 'AlExpressVE/1.0' },
          signal: AbortSignal.timeout(3500),
        });
        if (!resp.ok) return;
        const json = (await resp.json()) as {
          features?: Array<{
            geometry?: { coordinates?: [number, number] };
            properties?: {
              osm_id?: number;
              name?: string;
              street?: string;
              district?: string;
              city?: string;
              county?: string;
              state?: string;
              countrycode?: string;
            };
          }>;
        };
        for (const f of json.features || []) {
          const coords = f.geometry?.coordinates;
          if (!coords || coords.length < 2) continue;
          const lng = Number(coords[0]);
          const lat = Number(coords[1]);
          const p = f.properties || {};
          if (p.countrycode && p.countrycode.toUpperCase() !== 'VE') continue;
          if (!isInsideVenezuela(lat, lng)) continue;
          const road = p.street || p.name || '';
          const sector = p.district || '';
          const city = p.city || p.county || '';
          const state = p.state || '';
          const clean = [road, sector, city, state].filter(Boolean).join(', ');
          if (!clean) continue;
          pushCandidate({
            id: `photon_${p.osm_id || lat.toFixed(5)}_${lng.toFixed(5)}`,
            label: clean,
            streetAddress: clean,
            sector: sector || city || 'Centro',
            city: city || 'Venezuela',
            state: state || 'Venezuela',
            lat,
            lng,
            source: 'photon_ve',
          });
        }
      } catch {
        // Ignore
      }
    })();

    await Promise.allSettled([...gmpTasks, osmTask, photonTask]);

    res.json({
      query,
      results: candidates.slice(0, 8),
      googleEnabled: Boolean(mapsKey),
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

    let googleFormatted = '';
    let osmRoad = '';
    let osmSuburb = '';
    let osmCity = '';
    let osmState = '';
    let osmDisplay = '';

    const mapsKey = getServerGoogleMapsApiKey();

    await Promise.allSettled([
      (async () => {
        if (!mapsKey) return;
        try {
          const resp = await fetch(
            `https://geocode.googleapis.com/v4/geocode/location/${lat},${lng}?languageCode=es&regionCode=ve`,
            {
              headers: {
                'X-Goog-Api-Key': mapsKey,
                'X-Goog-Maps-Solution-ID': 'gmp_git_agentskills_v1',
                'User-Agent': 'AlExpressVE/1.0',
              },
              signal: AbortSignal.timeout(3500),
            }
          );
          if (!resp.ok) return;
          const json = (await resp.json()) as {
            results?: Array<{
              formattedAddress?: string;
              addressComponents?: Array<{ longText?: string; types?: string[] }>;
            }>;
          };
          const first = json.results?.[0];
          if (first) {
            googleFormatted = (first.formattedAddress || '').trim();
            const comps = first.addressComponents || [];
            const findComp = (t: string) =>
              comps.find((c) => c.types?.includes(t))?.longText || '';
            osmRoad = osmRoad || findComp('route');
            osmSuburb = osmSuburb || findComp('sublocality') || findComp('neighborhood');
            osmCity = osmCity || findComp('locality') || findComp('administrative_area_level_2');
            osmState = osmState || findComp('administrative_area_level_1');
          }
        } catch {
          // Fall back smoothly
        }
      })(),
      (async () => {
        try {
          const osmUrl = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${encodeURIComponent(
            lat
          )}&lon=${encodeURIComponent(lng)}&zoom=18&addressdetails=1`;
          const osmResp = await fetch(osmUrl, {
            headers: {
              'User-Agent': 'AlExpressVE/1.0 (venezuela-store-locator)',
              'Accept-Language': 'es',
            },
            signal: AbortSignal.timeout(3200),
          });
          if (osmResp.ok) {
            const osmJson = (await osmResp.json()) as {
              display_name?: string;
              address?: Record<string, string>;
            };
            const a = osmJson.address || {};
            osmRoad = a.road || a.pedestrian || a.footway || a.street || osmRoad;
            osmSuburb =
              a.suburb || a.neighbourhood || a.quarter || a.residential || a.village || osmSuburb;
            osmCity = a.city || a.town || a.municipality || a.county || osmCity;
            osmState = a.state || osmState;
            osmDisplay = osmJson.display_name || '';
          }
        } catch {
          // Nominatim unreachable
        }
      })(),
    ]);

    const buildOsmFallback = () => {
      const parts = [osmRoad, osmSuburb, osmCity, osmState].filter(Boolean);
      const streetAddress =
        googleFormatted && googleFormatted.length >= 6
          ? googleFormatted.slice(0, 240)
          : parts.length > 0
            ? parts.join(', ').slice(0, 240)
            : `Zona comercial Venezuela (${lat.toFixed(4)}, ${lng.toFixed(4)})`;
      const lower = (osmRoad || streetAddress).toLowerCase();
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
        source: (googleFormatted
          ? 'google_geocode_v4'
          : parts.length > 0
            ? 'osm_fallback'
            : 've_coords_fallback') as 'google_geocode_v4' | 'osm_fallback' | 've_coords_fallback',
      };
    };

    const localAiState = await getEffectiveLocalAiState();
    const providers = getProviderOrder(localAiState.activePrimary);
    if (providers.length === 0) {
      res.json(buildOsmFallback());
      return;
    }

    const addressPrompt = `Analiza estas coordenadas dentro de Venezuela y devuelve la dirección comercial limpia para mostrar a clientes en formato venezolano (priorizando Calle, Carrera, Avenida, Transversal o Sector).
Coordenadas exactas: lat=${lat}, lng=${lng}
Datos geográficos reales:
- Google Geocoding: ${googleFormatted || 'No disponible'}
- road/vía: ${osmRoad || 'No disponible'}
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
        const usedSource = `${provider}_osm` as
          | 'ia_local_osm'
          | 'groq_osm'
          | 'gemini_osm'
          | 'openrouter_osm'
          | 'mistral_osm'
          | 'cerebras_osm';

        const geoSystem =
          'Eres un geocodificador experto en direcciones comerciales de Venezuela. Responde únicamente un objeto JSON válido.';

        if (provider === 'ia_local') {
          const fallbackGeo = buildOsmFallback();
          if (fallbackGeo.streetAddress && fallbackGeo.streetAddress.length >= 4) {
            res.json({
              ...fallbackGeo,
              source: 'ia_local_osm',
            });
            return;
          }
          continue;
        } else if (provider === 'groq') {
          const text = await callGroqChat({
            model: 'llama-3.3-70b-versatile',
            jsonMode: true,
            timeoutMs: 7000,
            messages: [
              { role: 'system', content: geoSystem },
              { role: 'user', content: addressPrompt },
            ],
          });
          parsed = parseJsonFromAiText<ParsedGeo>(text);
        } else if (provider === 'gemini') {
          const text = await callGeminiChat({
            systemInstruction: geoSystem,
            contents: addressPrompt,
            jsonMode: true,
            timeoutMs: 8000,
          });
          parsed = parseJsonFromAiText<ParsedGeo>(text);
        } else {
          const text = await callOpenAiCompatibleProviderChat(provider, {
            messages: [
              { role: 'system', content: geoSystem },
              { role: 'user', content: addressPrompt },
            ],
            jsonMode: true,
            timeoutMs: 8000,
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
            source: usedSource,
          });
          return;
        }
      } catch {
        // Fallback to next provider or OSM below
      }
    }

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
ARQUITECTURA REAL DE ALEXPRESSVE (visible solo para Administradores autorizados):
- Módulos compartiendo 1 base de datos Firestore ('marketplaceomnicanal' / DB 'ai-studio-alexpressve-f7494794-9142-4f1d-b2fa-6e8143272702'):
  1. AlExpressVE Compradores: registro obligatorio 18+ con Cédula, GPS VE y Pago Móvil privado para reembolsos + verificación KYC enviada a revisión humana + carrito multitienda + Pago Móvil, Transferencia y Fiado confirmado con descuento inmediato de stock + tracking y reseñas verificadas.
  2. AlExpressVE Comercios: registro RIF/Cédula SENIAT, horarios, tarifas de delivery por zonas, catálogo con código de barras obligatorio por cámara y aprobación administrativa, Almacén/Despensa con ventas en tienda y fiados confirmados, subpedidos propios y liquidaciones 80%/20%.
  3. AlExpressVE Administración: 15 secciones con roles admin/super_admin (máximo 3 dispositivos por admin), validación humana exclusiva de identidad/KYC/RIF y aprobación/rechazo de productos, aprobación manual de pagos, transferencias 80% a tiendas, reembolsos, tickets/chat en vivo, categorías y auditoría.
- Regla financiera estricta: 20% comisión AlExpressVE y 80% ganancia tienda aplican SOLO al valor de productos; el delivery tiene 0% comisión y se calcula aparte.`;

  async function runFirestoreQuery(
    structuredQuery: Record<string, unknown>,
    headers: Record<string, string>
  ): Promise<{ ok: boolean; status?: number; errorMessage?: string; rows: Array<{ id: string; fields: Record<string, any> }> }> {
    const runQueryUrl = `https://firestore.googleapis.com/v1/projects/${FIREBASE_PROJECT_ID}/databases/${FIRESTORE_DATABASE_ID}/documents:runQuery`;
    try {
      const resp = await fetch(runQueryUrl, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ structuredQuery }),
        signal: AbortSignal.timeout(4500),
      });
      if (!resp.ok) {
        const errText = await resp.text().catch(() => '');
        const cleanErr = sanitizeAiErrorMessage(`HTTP ${resp.status}: ${errText}`);
        console.warn(`[Firestore REST runQuery ${cleanErr}]`);
        return { ok: false, status: resp.status, errorMessage: cleanErr, rows: [] };
      }
      const rows = (await resp.json()) as Array<{ document?: { name?: string; fields?: Record<string, any> } }>;
      return {
        ok: true,
        status: 200,
        rows: rows
          .filter((r) => Boolean(r.document?.fields))
          .map((r) => ({
            id: (r.document?.name || '').split('/').pop() || '',
            fields: r.document!.fields!,
          })),
      };
    } catch (err) {
      return {
        ok: false,
        status: 0,
        errorMessage: sanitizeAiErrorMessage(err instanceof Error ? err.message : String(err)),
        rows: [],
      };
    }
  }

  async function readFirestoreDoc(
    docPath: string,
    headers: Record<string, string>
  ): Promise<Record<string, any> | null> {
    const url = `https://firestore.googleapis.com/v1/projects/${FIREBASE_PROJECT_ID}/databases/${FIRESTORE_DATABASE_ID}/documents/${docPath}`;
    try {
      const resp = await fetch(url, { headers, signal: AbortSignal.timeout(3500) });
      if (!resp.ok) return null;
      const json = (await resp.json()) as { fields?: Record<string, any> };
      return json.fields || null;
    } catch {
      return null;
    }
  }

  interface GroundedStructuredCatalog {
    exchangeRate: { rate: number; source: string } | null;
    payment: {
      pagoMovilBank: string;
      pagoMovilPhone: string;
      pagoMovilDoc: string;
      transferenciaBank: string;
      transferenciaAccount: string;
      transferenciaHolder: string;
    };
    categories: string[];
    stores: Array<{
      name: string;
      verified: boolean;
      deliveryEnabled: boolean;
      deliveryMode: string;
      rating: number;
      reviewsCount: number;
      address: string;
    }>;
    products: Array<{
      name: string;
      store: string;
      category: string;
      description: string;
      barcode: string;
      priceUsd: number;
      offerPriceUsd: number;
      isOffer: boolean;
      stock: number;
      vesPrice: number | null;
    }>;
    productStatusCounts: {
      approvedInStock: number;
      pendingApproval: number;
      outOfStock: number;
      totalRaw: number;
    };
    buyerProfile: { name: string; kycStatus: string } | null;
    merchantProfile: { storeName: string; verificationStatus: string; deliveryEnabled: boolean } | null;
    userOrders: Array<{ id: string; store: string; status: string; totalUsd: number }>;
    despensaSales: Array<{
      id: string;
      customer: string;
      paymentType: string;
      status: string;
      deliveryStatus: string;
      totalUsd: number;
    }>;
    tickets: Array<{ subject: string; status: string }>;
    refunds: Array<{ amountUsd: number; status: string }>;
    unreadNotifications: number;
    adminQueues: {
      accounts: number;
      rif: number;
      kyc: number;
      products: number;
      payments: number;
      openTickets: number;
      details: {
        accounts: string[];
        rif: string[];
        kyc: string[];
        products: string[];
        payments: string[];
        tickets: string[];
      };
    } | null;
    adminMetrics: {
      buyersCount: number;
      buyersKycVerified: number;
      ordersCount: number;
      ordersGmvUsd: number;
      ordersCommissionUsd: number;
      ordersStoreNetUsd: number;
      payoutReadyCount: number;
      payoutReadyUsd: number;
      refundsCount: number;
      refundsPendingCount: number;
      refundsPendingUsd: number;
      recentOrders: Array<{ id: string; store: string; buyer: string; status: string; totalUsd: number }>;
    } | null;
  }

  async function buildGroundedCatalogContext(
    idToken: string,
    uid: string | null,
    isAdminUser = false
  ): Promise<{
    summaryText: string;
    stats: {
      connected: boolean;
      databaseId: string;
      dbError?: string;
      storesCount: number;
      productsCount: number;
      categoriesCount: number;
      exchangeRateUsd: number | null;
      userOrdersCount: number;
      despensaCount: number;
      ticketsCount: number;
      adminQueueCount: number;
    };
    structured: GroundedStructuredCatalog;
  }> {
    const headers: Record<string, string> = idToken ? { Authorization: `Bearer ${idToken}` } : {};
    const lines: string[] = [];
    const stats: {
      connected: boolean;
      databaseId: string;
      dbError?: string;
      storesCount: number;
      productsCount: number;
      categoriesCount: number;
      exchangeRateUsd: number | null;
      userOrdersCount: number;
      despensaCount: number;
      ticketsCount: number;
      adminQueueCount: number;
    } = {
      connected: false,
      databaseId: FIRESTORE_DATABASE_ID,
      storesCount: 0,
      productsCount: 0,
      categoriesCount: 0,
      exchangeRateUsd: null,
      userOrdersCount: 0,
      despensaCount: 0,
      ticketsCount: 0,
      adminQueueCount: 0,
    };

    const structured: GroundedStructuredCatalog = {
      exchangeRate: null,
      payment: {
        pagoMovilBank: '',
        pagoMovilPhone: '',
        pagoMovilDoc: '',
        transferenciaBank: '',
        transferenciaAccount: '',
        transferenciaHolder: '',
      },
      categories: [],
      stores: [],
      products: [],
      productStatusCounts: {
        approvedInStock: 0,
        pendingApproval: 0,
        outOfStock: 0,
        totalRaw: 0,
      },
      buyerProfile: null,
      merchantProfile: null,
      userOrders: [],
      despensaSales: [],
      tickets: [],
      refunds: [],
      unreadNotifications: 0,
      adminQueues: null,
      adminMetrics: null,
    };

    try {
      const [rateInfo, paymentFields, storeQueryRes, categoryQueryRes] = await Promise.all([
        fetchExchangeRate(false).catch(() => null),
        readFirestoreDoc('configuracion_alexpress/metodos_pago', headers),
        runFirestoreQuery(
          {
            from: [{ collectionId: 'tiendas_publicas' }],
            where: {
              compositeFilter: {
                op: 'AND',
                filters: [
                  {
                    fieldFilter: {
                      field: { fieldPath: 'cuenta_suspendida' },
                      op: 'EQUAL',
                      value: { booleanValue: false },
                    },
                  },
                  {
                    fieldFilter: {
                      field: { fieldPath: 'pais' },
                      op: 'EQUAL',
                      value: { stringValue: 'VE' },
                    },
                  },
                ],
              },
            },
            limit: 30,
          },
          headers
        ),
        runFirestoreQuery(
          {
            from: [{ collectionId: 'categorias_alexpress' }],
            where: {
              fieldFilter: {
                field: { fieldPath: 'activa' },
                op: 'EQUAL',
                value: { booleanValue: true },
              },
            },
            limit: 30,
          },
          headers
        ),
      ]);

      stats.connected = Boolean(paymentFields || storeQueryRes.ok || categoryQueryRes.ok);
      if (!storeQueryRes.ok && storeQueryRes.errorMessage) {
        stats.dbError = storeQueryRes.errorMessage;
      } else if (!categoryQueryRes.ok && categoryQueryRes.errorMessage) {
        stats.dbError = categoryQueryRes.errorMessage;
      }

      if (rateInfo && rateInfo.rate > 0) {
        stats.exchangeRateUsd = rateInfo.rate;
        structured.exchangeRate = { rate: rateInfo.rate, source: rateInfo.source };
        lines.push(`TASA BCV EN FIRESTORE/SERVIDOR: Bs. ${rateInfo.rate.toFixed(2)} / USD (${rateInfo.source})`);
      }

      if (paymentFields) {
        const pmBank = paymentFields.pago_movil_banco?.stringValue || paymentFields.banco_pago_movil?.stringValue || '';
        const pmPhone = paymentFields.pago_movil_telefono?.stringValue || paymentFields.telefono_pago_movil?.stringValue || '';
        const pmDoc = paymentFields.pago_movil_documento?.stringValue || paymentFields.documento_pago_movil?.stringValue || '';
        const trBank = paymentFields.transferencia_banco?.stringValue || '';
        const trAcct = paymentFields.transferencia_cuenta?.stringValue || '';
        const trHolder = paymentFields.transferencia_titular?.stringValue || '';
        structured.payment = {
          pagoMovilBank: pmBank,
          pagoMovilPhone: pmPhone,
          pagoMovilDoc: pmDoc,
          transferenciaBank: trBank,
          transferenciaAccount: trAcct,
          transferenciaHolder: trHolder,
        };
        if (pmBank || pmPhone || trBank) {
          lines.push(
            `CUENTAS OFICIALES DE PAGO ALEXPRESSVE (BD): Pago Móvil ${pmBank || 'Banco VE'} (${pmPhone || 'en checkout'})${
              trBank ? ` · Transferencia ${trBank}` : ''
            }.`
          );
        }
      }

      const categoryRows = categoryQueryRes.rows;
      stats.categoriesCount = categoryRows.length;
      if (categoryRows.length > 0) {
        const cats = categoryRows
          .map((c) => c.fields.nombre?.stringValue || '')
          .filter(Boolean)
          .slice(0, 20);
        structured.categories = cats;
        if (cats.length > 0) {
          lines.push(`CATEGORÍAS ACTIVAS EN FIRESTORE: ${cats.join(', ')}`);
        }
      }

      const activeStores = storeQueryRes.rows
        .filter((d) => d.fields.cuenta_suspendida?.booleanValue !== true)
        .slice(0, 25);
      stats.storesCount = activeStores.length;

      if (activeStores.length > 0) {
        const storesText = activeStores.map((d) => {
          const f = d.fields;
          const name = f.nombre_tienda?.stringValue || 'Tienda';
          const ver = f.verificado?.booleanValue ? 'Verificada' : 'Sin check';
          const dir = f.direccion?.stringValue || '';
          const deliveryEnabled = Boolean(f.delivery_habilitado?.booleanValue);
          const deliveryMode = f.delivery_modo?.stringValue || (deliveryEnabled ? 'flat' : 'disabled');
          const rating = Number(f.calificacion_promedio?.doubleValue ?? f.calificacion_promedio?.integerValue ?? 0);
          const reviewsCount = Number(f.calificacion_total?.integerValue ?? f.calificacion_total?.doubleValue ?? 0);
          const deliv = deliveryEnabled
            ? 'Con delivery'
            : 'Sin delivery (solo observación y calificaciones)';
          structured.stores.push({
            name,
            verified: Boolean(f.verificado?.booleanValue),
            deliveryEnabled,
            deliveryMode,
            rating,
            reviewsCount,
            address: dir,
          });
          return `- ${name} (${ver}, ${deliv}${dir ? `, ${dir}` : ''})`;
        });
        lines.push(`TIENDAS ACTIVAS EN FIRESTORE (${activeStores.length}):\n${storesText.join('\n')}`);

        const storeUids = Array.from(
          new Set(
            activeStores
              .map((s) => s.fields.vendedor_uid?.stringValue || '')
              .filter(Boolean)
          )
        );
        const productChunks: Array<Array<{ id: string; fields: Record<string, any> }>> = [];
        for (let i = 0; i < storeUids.length && i < 30; i += 10) {
          const chunk = storeUids.slice(i, i + 10);
          const qRes = await runFirestoreQuery(
            {
              from: [{ collectionId: 'productos_alexpress' }],
              where: {
                fieldFilter: {
                  field: { fieldPath: 'vendedor_uid' },
                  op: 'IN',
                  value: { arrayValue: { values: chunk.map((v) => ({ stringValue: v })) } },
                },
              },
              limit: 60,
            },
            headers
          );
          if (qRes.ok) stats.connected = true;
          productChunks.push(qRes.rows);
        }

        const liveRate = rateInfo && rateInfo.rate > 0 ? rateInfo.rate : 0;
        const rawProducts = productChunks.flat();
        let pendingApprovalCount = 0;
        let outOfStockCount = 0;
        for (const d of rawProducts) {
          const approvalStatus = d.fields.estado_aprobacion?.stringValue || '';
          const isRejected = approvalStatus === 'rejected';
          const isPending =
            !isRejected &&
            (approvalStatus === 'pending_review' || d.fields.aprobado_admin?.booleanValue === false);
          const st = Number(d.fields.stock?.integerValue || d.fields.stock?.doubleValue || 0);
          if (isPending) {
            pendingApprovalCount += 1;
          } else if (!isRejected && st <= 0) {
            outOfStockCount += 1;
          }
        }
        const products = rawProducts
          .filter(
            (d) =>
              d.fields.disponible?.booleanValue !== false &&
              d.fields.bloqueado_admin?.booleanValue !== true &&
              d.fields.estado_aprobacion?.stringValue !== 'pending_review' &&
              d.fields.estado_aprobacion?.stringValue !== 'rejected' &&
              d.fields.aprobado_admin?.booleanValue !== false &&
              Number(d.fields.stock?.integerValue || d.fields.stock?.doubleValue || 0) > 0
          )
          .slice(0, 80)
          .map((d) => {
            const f = d.fields;
            const name = f.nombre?.stringValue || 'Producto';
            const store = f.nombre_tienda?.stringValue || '';
            const cat = f.categoria?.stringValue || '';
            const description = (f.descripcion?.stringValue || '').trim().slice(0, 140);
            const barcode = f.codigo_barras?.stringValue || '';
            const usd = Number(
              f.precio_usd?.doubleValue ?? f.precio_usd?.integerValue ?? f.precio?.doubleValue ?? 0
            );
            const offer = f.en_oferta?.booleanValue
              ? Number(f.precio_oferta_usd?.doubleValue ?? f.precio_oferta_usd?.integerValue ?? 0)
              : 0;
            const stock = Number(f.stock?.integerValue ?? f.stock?.doubleValue ?? 0);
            const effectiveUsd = offer > 0 ? offer : usd;
            const vesPrice = liveRate > 0 ? Number((effectiveUsd * liveRate).toFixed(2)) : null;
            structured.products.push({
              name,
              store,
              category: cat,
              description,
              barcode,
              priceUsd: usd,
              offerPriceUsd: offer,
              isOffer: offer > 0,
              stock,
              vesPrice,
            });
            const vesNote = vesPrice !== null ? ` (~Bs. ${vesPrice.toFixed(2)})` : '';
            return `- ${name} | Tienda: ${store} | Cat: ${cat} | Precio: $${usd.toFixed(2)}${
              offer > 0 ? ` (OFERTA $${offer.toFixed(2)})` : ''
            }${vesNote} | Stock: ${stock}${barcode ? ` | Cód: ${barcode}` : ''}`;
          });
        structured.productStatusCounts = {
          approvedInStock: products.length,
          pendingApproval: pendingApprovalCount,
          outOfStock: outOfStockCount,
          totalRaw: rawProducts.length,
        };
        stats.productsCount = products.length;
        if (products.length > 0) {
          lines.push(`PRODUCTOS REALES EN FIRESTORE (${products.length}):\n${products.join('\n')}`);
        } else {
          lines.push(
            `PRODUCTOS EN FIRESTORE: Actualmente hay 0 productos aprobados con stock en las tiendas activas` +
              `${pendingApprovalCount > 0 || outOfStockCount > 0 ? ` (${pendingApprovalCount} pendiente(s) de aprobación, ${outOfStockCount} sin stock)` : ''}.`
          );
        }
      }

      if (uid && idToken) {
        const [
          buyerDoc,
          merchantDoc,
          buyerOrdersRes,
          sellerOrdersRes,
          sellerDespensaRes,
          buyerDespensaRes,
          userTicketsRes,
          userRefundsRes,
          userNotifRes,
        ] = await Promise.all([
          readFirestoreDoc(`compradores_alexpress/${encodeURIComponent(uid)}`, headers),
          readFirestoreDoc(`comercios_alexpress/${encodeURIComponent(uid)}`, headers),
          runFirestoreQuery(
            {
              from: [{ collectionId: 'subpedidos_alexpress' }],
              where: {
                fieldFilter: {
                  field: { fieldPath: 'comprador_uid' },
                  op: 'EQUAL',
                  value: { stringValue: uid },
                },
              },
              limit: 12,
            },
            headers
          ),
          runFirestoreQuery(
            {
              from: [{ collectionId: 'subpedidos_alexpress' }],
              where: {
                fieldFilter: {
                  field: { fieldPath: 'vendedor_uid' },
                  op: 'EQUAL',
                  value: { stringValue: uid },
                },
              },
              limit: 12,
            },
            headers
          ),
          runFirestoreQuery(
            {
              from: [{ collectionId: 'ventas_despensa' }],
              where: {
                fieldFilter: {
                  field: { fieldPath: 'vendedor_uid' },
                  op: 'EQUAL',
                  value: { stringValue: uid },
                },
              },
              limit: 12,
            },
            headers
          ),
          runFirestoreQuery(
            {
              from: [{ collectionId: 'ventas_despensa' }],
              where: {
                fieldFilter: {
                  field: { fieldPath: 'comprador_uid' },
                  op: 'EQUAL',
                  value: { stringValue: uid },
                },
              },
              limit: 12,
            },
            headers
          ),
          runFirestoreQuery(
            {
              from: [{ collectionId: 'tickets_soporte' }],
              where: {
                fieldFilter: {
                  field: { fieldPath: 'owner_uid' },
                  op: 'EQUAL',
                  value: { stringValue: uid },
                },
              },
              limit: 8,
            },
            headers
          ),
          runFirestoreQuery(
            {
              from: [{ collectionId: 'reembolsos_alexpress' }],
              where: {
                fieldFilter: {
                  field: { fieldPath: 'comprador_uid' },
                  op: 'EQUAL',
                  value: { stringValue: uid },
                },
              },
              limit: 6,
            },
            headers
          ),
          runFirestoreQuery(
            {
              from: [{ collectionId: 'notificaciones_alexpress' }],
              where: {
                fieldFilter: {
                  field: { fieldPath: 'target_uid' },
                  op: 'EQUAL',
                  value: { stringValue: uid },
                },
              },
              limit: 8,
            },
            headers
          ),
        ]);

        if (buyerDoc) {
          const bName = buyerDoc.nombre_completo?.stringValue || 'Comprador';
          const kyc = buyerDoc.kyc_estado?.stringValue || 'pending';
          structured.buyerProfile = { name: bName, kycStatus: kyc };
          lines.push(`PERFIL COMPRADOR EN FIRESTORE: ${bName} | KYC: ${kyc}`);
        }

        if (merchantDoc) {
          const sName = merchantDoc.nombre_tienda?.stringValue || 'Comercio';
          const ver = merchantDoc.verificado?.booleanValue ? 'Verificado' : merchantDoc.verificacion_estado?.stringValue || 'Sin verificar';
          const deliv = Boolean(merchantDoc.delivery_habilitado?.booleanValue);
          structured.merchantProfile = { storeName: sName, verificationStatus: ver, deliveryEnabled: deliv };
          lines.push(`PERFIL COMERCIO EN FIRESTORE: ${sName} | Estado verificación: ${ver} | ${deliv ? 'Delivery activo' : 'Delivery desactivado'}`);
        }

        const mergedOrders = [...buyerOrdersRes.rows, ...sellerOrdersRes.rows];
        if (mergedOrders.length > 0) {
          const seenOrderIds = new Set<string>();
          const uniqueOrders = mergedOrders.filter((r) => {
            if (!r.id || seenOrderIds.has(r.id)) return false;
            seenOrderIds.add(r.id);
            return true;
          });
          stats.userOrdersCount = uniqueOrders.length;
          const orders = uniqueOrders.slice(0, 12).map((r) => {
            const f = r.fields;
            const store = f.nombre_tienda?.stringValue || 'Tienda';
            const est = f.estado?.stringValue || 'Pago pendiente';
            const total = Number(
              f.total_cobro_usd?.doubleValue ??
                f.total_cobro_usd?.integerValue ??
                f.total_cobrado_usd?.doubleValue ??
                f.subtotal_productos_usd?.doubleValue ??
                0
            );
            structured.userOrders.push({ id: r.id, store, status: est, totalUsd: total });
            return `- Subpedido #${r.id.slice(0, 8)} (${store}): Estado "${est}", Total $${total.toFixed(2)}`;
          });
          lines.push(`PEDIDOS REALES DEL USUARIO EN FIRESTORE:\n${orders.join('\n')}`);
        }

        const mergedDespensa = [...sellerDespensaRes.rows, ...buyerDespensaRes.rows];
        if (mergedDespensa.length > 0) {
          const seenSaleIds = new Set<string>();
          const uniqueSales = mergedDespensa.filter((r) => {
            if (!r.id || seenSaleIds.has(r.id)) return false;
            seenSaleIds.add(r.id);
            return true;
          });
          stats.despensaCount = uniqueSales.length;
          const sales = uniqueSales.slice(0, 12).map((r) => {
            const f = r.fields;
            const cliente = f.cliente_nombre?.stringValue || 'Cliente';
            const tipo = f.tipo_pago?.stringValue || 'contado';
            const est = f.estado?.stringValue || 'pendiente';
            const entrega = f.entrega_estado?.stringValue || '';
            const total = Number(f.total_usd?.doubleValue ?? f.total_usd?.integerValue ?? 0);
            structured.despensaSales.push({
              id: r.id,
              customer: cliente,
              paymentType: tipo,
              status: est,
              deliveryStatus: entrega,
              totalUsd: total,
            });
            return `- Venta Despensa #${r.id.slice(0, 8)} (${cliente}): ${tipo} | Estado "${est}"${
              entrega ? ` | Entrega "${entrega}"` : ''
            } | $${total.toFixed(2)}`;
          });
          lines.push(`DESPENSA Y FIADOS EN FIRESTORE:\n${sales.join('\n')}`);
        }

        stats.ticketsCount = userTicketsRes.rows.length;
        if (userTicketsRes.rows.length > 0) {
          const tLines = userTicketsRes.rows.map((t) => {
            const subj = t.fields.asunto?.stringValue || 'Ticket';
            const est = t.fields.estado?.stringValue || 'abierto';
            structured.tickets.push({ subject: subj, status: est });
            return `- Ticket "${subj}": Estado "${est}"`;
          });
          lines.push(`TICKETS DE SOPORTE DEL USUARIO:\n${tLines.join('\n')}`);
        }

        if (userRefundsRes.rows.length > 0) {
          const rLines = userRefundsRes.rows.map((rf) => {
            const est = rf.fields.estado?.stringValue || 'Pendiente';
            const monto = Number(rf.fields.monto_usd?.doubleValue ?? rf.fields.monto_usd?.integerValue ?? 0);
            structured.refunds.push({ amountUsd: monto, status: est });
            return `- Reembolso $${monto.toFixed(2)}: Estado "${est}"`;
          });
          lines.push(`REEMBOLSOS DEL USUARIO:\n${rLines.join('\n')}`);
        }

        const unreadNotifs = userNotifRes.rows.filter((n) => n.fields.leida?.booleanValue !== true).length;
        structured.unreadNotifications = unreadNotifs;
        if (unreadNotifs > 0) {
          lines.push(`NOTIFICACIONES SIN LEER EN FIRESTORE: ${unreadNotifs}`);
        }

        if (isAdminUser) {
          const [
            pendingAccRes,
            pendingRifRes,
            pendingKycRes,
            pendingProdRes,
            pendingPayRes,
            openTicketsRes,
            allBuyersRes,
            allOrdersRes,
            allRefundsRes,
          ] = await Promise.all([
            runFirestoreQuery(
              {
                from: [{ collectionId: 'solicitudes_cuentas' }],
                where: {
                  fieldFilter: {
                    field: { fieldPath: 'estado' },
                    op: 'EQUAL',
                    value: { stringValue: 'pending_review' },
                  },
                },
                limit: 25,
              },
              headers
            ),
            runFirestoreQuery(
              {
                from: [{ collectionId: 'verificaciones_rif_comercios' }],
                where: {
                  fieldFilter: {
                    field: { fieldPath: 'estado' },
                    op: 'EQUAL',
                    value: { stringValue: 'pending_review' },
                  },
                },
                limit: 25,
              },
              headers
            ),
            runFirestoreQuery(
              {
                from: [{ collectionId: 'biometria_verificaciones' }],
                where: {
                  fieldFilter: {
                    field: { fieldPath: 'estado' },
                    op: 'EQUAL',
                    value: { stringValue: 'pending_review' },
                  },
                },
                limit: 25,
              },
              headers
            ),
            runFirestoreQuery(
              {
                from: [{ collectionId: 'productos_alexpress' }],
                where: {
                  fieldFilter: {
                    field: { fieldPath: 'estado_aprobacion' },
                    op: 'EQUAL',
                    value: { stringValue: 'pending_review' },
                  },
                },
                limit: 25,
              },
              headers
            ),
            runFirestoreQuery(
              {
                from: [{ collectionId: 'subpedidos_alexpress' }],
                where: {
                  fieldFilter: {
                    field: { fieldPath: 'estado' },
                    op: 'EQUAL',
                    value: { stringValue: 'Comprobante enviado' },
                  },
                },
                limit: 25,
              },
              headers
            ),
            runFirestoreQuery(
              {
                from: [{ collectionId: 'tickets_soporte' }],
                where: {
                  fieldFilter: {
                    field: { fieldPath: 'estado' },
                    op: 'EQUAL',
                    value: { stringValue: 'abierto' },
                  },
                },
                limit: 20,
              },
              headers
            ),
            runFirestoreQuery(
              {
                from: [{ collectionId: 'compradores_alexpress' }],
                limit: 50,
              },
              headers
            ),
            runFirestoreQuery(
              {
                from: [{ collectionId: 'subpedidos_alexpress' }],
                limit: 50,
              },
              headers
            ),
            runFirestoreQuery(
              {
                from: [{ collectionId: 'reembolsos_alexpress' }],
                limit: 25,
              },
              headers
            ),
          ]);

          const detailAccounts = pendingAccRes.rows.slice(0, 8).map((r) => {
            const f = r.fields;
            const who = f.nombre_tienda?.stringValue || f.nombre_completo?.stringValue || f.email?.stringValue || r.id;
            const roleTag = f.rol?.stringValue || 'usuario';
            return `${who} (${roleTag})`;
          });
          const detailRif = pendingRifRes.rows.slice(0, 8).map((r) => {
            const f = r.fields;
            const who = f.nombre_tienda?.stringValue || f.documento?.stringValue || r.id;
            return `${who} (${f.documento?.stringValue || 'RIF/Cédula'})`;
          });
          const detailKyc = pendingKycRes.rows.slice(0, 8).map((r) => {
            const f = r.fields;
            return f.nombre_completo?.stringValue || f.comprador_nombre?.stringValue || `Sesión #${r.id.slice(0, 8)}`;
          });
          const detailProducts = pendingProdRes.rows.slice(0, 8).map((r) => {
            const f = r.fields;
            const pName = f.nombre?.stringValue || 'Producto';
            const sName = f.nombre_tienda?.stringValue || '';
            return sName ? `${pName} (${sName})` : pName;
          });
          const detailPayments = pendingPayRes.rows.slice(0, 8).map((r) => {
            const f = r.fields;
            const store = f.nombre_tienda?.stringValue || 'Tienda';
            const amt = Number(f.total_cobro_usd?.doubleValue ?? f.total_cobro_usd?.integerValue ?? 0);
            return `#${r.id.slice(0, 8)} ${store} ($${amt.toFixed(2)})`;
          });
          const detailTickets = openTicketsRes.rows.slice(0, 8).map((r) => {
            const f = r.fields;
            const subj = f.asunto?.stringValue || 'Soporte';
            const prio = f.prioridad?.stringValue || 'normal';
            return `"${subj}" [${prio}]`;
          });

          structured.adminQueues = {
            accounts: pendingAccRes.rows.length,
            rif: pendingRifRes.rows.length,
            kyc: pendingKycRes.rows.length,
            products: pendingProdRes.rows.length,
            payments: pendingPayRes.rows.length,
            openTickets: openTicketsRes.rows.length,
            details: {
              accounts: detailAccounts,
              rif: detailRif,
              kyc: detailKyc,
              products: detailProducts,
              payments: detailPayments,
              tickets: detailTickets,
            },
          };

          const buyersKycVerified = allBuyersRes.rows.filter(
            (b) => b.fields.kyc_estado?.stringValue === 'approved'
          ).length;

          let ordersGmvUsd = 0;
          let ordersCommissionUsd = 0;
          let ordersStoreNetUsd = 0;
          let payoutReadyCount = 0;
          let payoutReadyUsd = 0;
          const recentOrders: Array<{ id: string; store: string; buyer: string; status: string; totalUsd: number }> = [];

          for (const o of allOrdersRes.rows) {
            const f = o.fields;
            const total = Number(f.total_cobro_usd?.doubleValue ?? f.total_cobro_usd?.integerValue ?? f.subtotal_productos_usd?.doubleValue ?? 0);
            const comm = Number(f.comision_alexpress_usd?.doubleValue ?? f.comision_alexpress_usd?.integerValue ?? 0);
            const net = Number(f.neto_tienda_usd?.doubleValue ?? f.neto_tienda_usd?.integerValue ?? 0);
            const deliv = Number(f.costo_delivery_usd?.doubleValue ?? f.costo_delivery_usd?.integerValue ?? 0);
            const est = f.estado?.stringValue || 'Pago pendiente';
            const payOutEst = f.estado_liquidacion?.stringValue || '';
            ordersGmvUsd += total;
            ordersCommissionUsd += comm;
            ordersStoreNetUsd += net;
            if (est === 'Disponible para transferencia' && payOutEst !== 'Pagado') {
              payoutReadyCount += 1;
              payoutReadyUsd += net + deliv;
            }
            if (recentOrders.length < 8) {
              recentOrders.push({
                id: o.id,
                store: f.nombre_tienda?.stringValue || 'Tienda',
                buyer: f.comprador_nombre?.stringValue || 'Comprador',
                status: est,
                totalUsd: total,
              });
            }
          }

          let refundsPendingCount = 0;
          let refundsPendingUsd = 0;
          for (const rf of allRefundsRes.rows) {
            const est = rf.fields.estado?.stringValue || 'Pendiente';
            const amt = Number(rf.fields.monto_usd?.doubleValue ?? rf.fields.monto_usd?.integerValue ?? 0);
            if (est !== 'Reembolsado') {
              refundsPendingCount += 1;
              refundsPendingUsd += amt;
            }
          }

          structured.adminMetrics = {
            buyersCount: allBuyersRes.rows.length,
            buyersKycVerified,
            ordersCount: allOrdersRes.rows.length,
            ordersGmvUsd: round2(ordersGmvUsd),
            ordersCommissionUsd: round2(ordersCommissionUsd),
            ordersStoreNetUsd: round2(ordersStoreNetUsd),
            payoutReadyCount,
            payoutReadyUsd: round2(payoutReadyUsd),
            refundsCount: allRefundsRes.rows.length,
            refundsPendingCount,
            refundsPendingUsd: round2(refundsPendingUsd),
            recentOrders,
          };

          stats.adminQueueCount =
            pendingAccRes.rows.length +
            pendingRifRes.rows.length +
            pendingKycRes.rows.length +
            pendingProdRes.rows.length +
            pendingPayRes.rows.length +
            openTicketsRes.rows.length;

          lines.push(
            `COLAS PENDIENTES EN CONSOLA DE ADMINISTRACIÓN (FIRESTORE EN VIVO):\n` +
              `- Solicitudes de cuenta por aprobar: ${pendingAccRes.rows.length}${detailAccounts.length ? ` [${detailAccounts.join(', ')}]` : ''}\n` +
              `- Verificaciones RIF/Cédula comercios por revisar: ${pendingRifRes.rows.length}${detailRif.length ? ` [${detailRif.join(', ')}]` : ''}\n` +
              `- Verificaciones KYC biométricas por revisar: ${pendingKycRes.rows.length}${detailKyc.length ? ` [${detailKyc.join(', ')}]` : ''}\n` +
              `- Productos nuevos esperando aprobación: ${pendingProdRes.rows.length}${detailProducts.length ? ` [${detailProducts.join(', ')}]` : ''}\n` +
              `- Comprobantes de pago por verificar: ${pendingPayRes.rows.length}${detailPayments.length ? ` [${detailPayments.join(', ')}]` : ''}\n` +
              `- Tickets de soporte abiertos: ${openTicketsRes.rows.length}${detailTickets.length ? ` [${detailTickets.join(', ')}]` : ''}\n` +
              `- Compradores registrados: ${allBuyersRes.rows.length} (KYC aprobado: ${buyersKycVerified}) | Pedidos totales muestreados: ${allOrdersRes.rows.length} (GMV $${ordersGmvUsd.toFixed(2)}, Comisión 20%: $${ordersCommissionUsd.toFixed(2)})`
          );
        }
      }
    } catch {
      // Non-blocking grounding lookup
    }

    return {
      summaryText: lines.join('\n\n'),
      stats,
      structured,
    };
  }

  function normalizeLocalAiText(input: string): string {
    return input
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9\s.$]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function runLocalAiProductSuggest(cleanQuery: string): Array<{ title: string; subtitle: string; url: string }> {
    const clean = cleanQuery.trim().slice(0, 60);
    const variants = [
      { title: clean, subtitle: 'Presentación estándar', url: '' },
      { title: `${clean} · Empaque 1 Kg / Unidad`, subtitle: 'Formato comercial', url: '' },
      { title: `${clean} · Presentación 500 g`, subtitle: 'Uso diario', url: '' },
      { title: `${clean} · Pack Familiar x3`, subtitle: 'Ahorro familiar', url: '' },
      { title: `${clean} · Edición Premium`, subtitle: 'Selección destacada', url: '' },
      { title: `${clean} · Combo Mayorista`, subtitle: 'Abastecimiento', url: '' },
    ];
    return variants;
  }

  function stemSpanishWord(token: string): string {
    if (token.length <= 4) return token;
    if (token.endsWith('es') && token.length > 5) return token.slice(0, -2);
    if (token.endsWith('s') && token.length > 4) return token.slice(0, -1);
    return token;
  }

  function computeLocalAiOverlap(a: string, b: string): number {
    if (!a || !b) return 0;
    const tokA = new Set(
      normalizeLocalAiText(a)
        .split(/\s+/)
        .filter((t) => t.length >= 4)
    );
    const tokB = new Set(
      normalizeLocalAiText(b)
        .split(/\s+/)
        .filter((t) => t.length >= 4)
    );
    if (tokA.size === 0 || tokB.size === 0) return 0;
    let common = 0;
    for (const t of tokA) {
      if (tokB.has(t)) common += 1;
    }
    return common / Math.min(tokA.size, tokB.size);
  }

  function runLocalAiHelpQuery(params: {
    message: string;
    history?: Array<{ role?: string; text?: string }>;
    grounded: Awaited<ReturnType<typeof buildGroundedCatalogContext>>;
    isAdminUser: boolean;
    context?: {
      screen?: string;
      userRole?: 'comprador' | 'vendedor' | 'admin';
      docType?: string;
      isAndroid?: boolean;
      adminPanel?: boolean;
    };
    parsedMediaItems: Array<{
      kind: 'image' | 'video' | 'audio' | 'document';
      name: string;
      mimeType: string;
      data?: string;
      textContent?: string;
    }>;
    textDocsNotes: string;
  }): string {
    const { message, history = [], grounded, isAdminUser, parsedMediaItems, textDocsNotes } = params;

    if (!grounded.stats.connected && grounded.stats.storesCount === 0 && grounded.stats.productsCount === 0) {
      throw new Error('LOCAL_AI_DB_UNAVAILABLE');
    }

    const requiresCloudMedia = parsedMediaItems.some(
      (item) =>
        item.kind === 'audio' ||
        item.kind === 'image' ||
        item.kind === 'video' ||
        (item.kind === 'document' && !item.textContent)
    );
    if (requiresCloudMedia) {
      throw new Error('LOCAL_AI_MEDIA_NEEDS_CLOUD_AI');
    }

    const { structured, stats } = grounded;
    const rawClean = message.trim();
    const norm = normalizeLocalAiText(rawClean);
    const rate = structured.exchangeRate?.rate || stats.exchangeRateUsd || 0;
    const safeHistory = Array.isArray(history)
      ? history.filter((h) => typeof h?.text === 'string' && h.text.trim().length > 0)
      : [];
    const lastAssistantMsg =
      [...safeHistory].reverse().find((h) => h.role === 'assistant' || h.role === 'model')?.text || '';
    const lastUserMsg = [...safeHistory].reverse().find((h) => h.role === 'user')?.text || '';
    const prevContextNorm = normalizeLocalAiText(`${lastUserMsg} ${lastAssistantMsg}`);

    const formatProductLine = (p: GroundedStructuredCatalog['products'][number], detailed = false): string => {
      const eff = p.isOffer && p.offerPriceUsd > 0 ? p.offerPriceUsd : p.priceUsd;
      const discountPct =
        p.isOffer && p.priceUsd > 0 && p.offerPriceUsd > 0 && p.offerPriceUsd < p.priceUsd
          ? Math.round(((p.priceUsd - p.offerPriceUsd) / p.priceUsd) * 100)
          : 0;
      const bsTxt = p.vesPrice !== null ? ` (~Bs. ${p.vesPrice.toFixed(2)})` : '';
      const offerTag = p.isOffer
        ? ` [OFERTA${discountPct > 0 ? ` -${discountPct}%` : ''}, antes $${p.priceUsd.toFixed(2)}]`
        : '';
      const base = `• ${p.name} — ${p.store || 'Tienda'}: $${eff.toFixed(2)}${bsTxt}${offerTag} | Stock: ${p.stock} uds`;
      if (!detailed) return base;
      const extraParts = [
        p.category ? `Cat: ${p.category}` : '',
        p.barcode ? `Cód. barras: ${p.barcode}` : '',
        p.description ? p.description : '',
      ].filter(Boolean);
      return `${base}${extraParts.length > 0 ? `\n  ${extraParts.join(' · ')}` : ''}`;
    };

    const formatStoreLine = (s: GroundedStructuredCatalog['stores'][number], detailed = false): string => {
      const prodCount = structured.products.filter(
        (p) => normalizeLocalAiText(p.store) === normalizeLocalAiText(s.name)
      ).length;
      const ratingTxt = s.rating > 0 ? ` ★ ${s.rating.toFixed(1)} (${s.reviewsCount})` : '';
      const delivTxt = s.deliveryEnabled ? `Delivery (${s.deliveryMode || 'activo'})` : 'Solo observación/catálogo';
      const base = `• ${s.name} — ${s.verified ? 'Verificada' : 'Sin check'} · ${delivTxt}${ratingTxt} · ${prodCount} producto(s) activos`;
      if (!detailed || !s.address) return base;
      return `${base}\n  Dirección: ${s.address}`;
    };

    const buildAdminSnapshotBlock = (detailed = false): string => {
      const q = structured.adminQueues;
      const m = structured.adminMetrics;
      const parts: string[] = [];

      if (m) {
        parts.push(
          `Panorama General del Marketplace (Firestore en vivo):\n` +
            `• Comercios visibles: ${structured.stores.length} (${structured.stores.filter((s) => s.verified).length} verificados, ${structured.stores.filter((s) => s.deliveryEnabled).length} con delivery)\n` +
            `• Catálogo aprobado con stock: ${structured.products.length} productos (${structured.products.filter((p) => p.isOffer).length} en oferta, ${structured.products.reduce((s, p) => s + p.stock, 0)} unidades totales)\n` +
            `• Compradores registrados (muestra): ${m.buyersCount} (${m.buyersKycVerified} con KYC aprobado)\n` +
            `• Pedidos registrados (muestra ${m.ordersCount}): GMV $${m.ordersGmvUsd.toFixed(2)}${rate > 0 ? ` (~Bs. ${(m.ordersGmvUsd * rate).toFixed(2)})` : ''} · Neto comercios 80%: $${m.ordersStoreNetUsd.toFixed(2)} · Comisión AlExpressVE 20%: $${m.ordersCommissionUsd.toFixed(2)}\n` +
            `• Liquidaciones listas para transferir: ${m.payoutReadyCount} ($${m.payoutReadyUsd.toFixed(2)})\n` +
            `• Reembolsos pendientes: ${m.refundsPendingCount} ($${m.refundsPendingUsd.toFixed(2)})`
        );
      }

      if (q) {
        const totalPending = q.accounts + q.rif + q.kyc + q.products + q.payments + q.openTickets;
        const linesQ: string[] = [
          `Colas Administrativas Pendientes (${totalPending} elemento(s) por revisar):`,
          `• Solicitudes de cuenta (4. Verificaciones): ${q.accounts}${detailed && q.details.accounts.length ? ` → ${q.details.accounts.join(', ')}` : ''}`,
          `• Verificaciones RIF/Cédula (4. Verificaciones): ${q.rif}${detailed && q.details.rif.length ? ` → ${q.details.rif.join(', ')}` : ''}`,
          `• Biometría KYC +18 (4. Verificaciones): ${q.kyc}${detailed && q.details.kyc.length ? ` → ${q.details.kyc.join(', ')}` : ''}`,
          `• Productos nuevos con código de barras (5. Productos): ${q.products}${detailed && q.details.products.length ? ` → ${q.details.products.join(', ')}` : ''}`,
          `• Comprobantes de pago por validar (8. Pagos): ${q.payments}${detailed && q.details.payments.length ? ` → ${q.details.payments.join(', ')}` : ''}`,
          `• Tickets de soporte abiertos (12. Soporte y Tickets): ${q.openTickets}${detailed && q.details.tickets.length ? ` → ${q.details.tickets.join(', ')}` : ''}`,
        ];
        parts.push(linesQ.join('\n'));
      }

      if (detailed && m && m.recentOrders.length > 0) {
        parts.push(
          `Últimos pedidos en plataforma:\n` +
            m.recentOrders
              .slice(0, 6)
              .map((o) => `• #${o.id.slice(0, 8)} · ${o.store} → ${o.buyer} · ${o.status} · $${o.totalUsd.toFixed(2)}`)
              .join('\n')
        );
      }

      return parts.join('\n\n');
    };

    const isGreetingOnly =
      /^(hola+|buen[oa]s(\s+(dias|tardes|noches))?|saludos|hey|hi|alo|que\s+tal|como\s+estas|quien\s+eres|que\s+eres|que\s+haces|ayuda|menu|opciones)(\s|[!.?])*$/.test(
        norm
      );

    const isConfidentialityIntent =
      /(confidencial|privad|privacidad|secreto|sensible|filtrar|filtra|exponer|expone|revelar|revela|divulgar|terceros|proteg|no\s+diras\s+nada|no\s+digas|callad|seguro\s+publicar|si\s+(te\s+|lo\s+|la\s+)?public|cuando\s+se\s+publique|quien\s+puede\s+ver|datos\s+personales|informacion\s+privada)/.test(
        norm
      ) ||
      (/(publicar|publico|publica|produccion|salir\s+en\s+vivo)/.test(norm) &&
        !/(producto|articulo|catalogo|tienda)/.test(norm));

    const isMetaCritiqueIntent =
      /(por\s+que\s+(dices|respondes|repites|haces|pones|sale|respondiste|dijiste)|no\s+(me\s+)?entend|repites|repetitiv|mensajes?\s+cortos|mejor(a|ar|ate))/.test(
        norm
      );

    const isCapabilityAskIntent =
      /(habilidad|habilidades|capacidad|capacidades|funcion(es)?|para\s+que\s+sirve|que\s+(sabes|puedes)\s+hacer|que\s+sabes|que\s+haces|en\s+que\s+(me\s+)?(puedes\s+)?ayud|como\s+me\s+(puedes\s+)?ayud|como\s+(funcionas|trabajas|operas)|eres\s+(inteligente|real|ia|bot)|de\s+donde\s+sacas|tienes\s+(memoria|inteligencia|acceso)|cual\s+es\s+tu\s+(nombre|funcion|proposito|rol)|presentate|cuentame\s+de\s+ti|quien\s+(eres|te\s+creo))/.test(
        norm
      );

    const isMetaOrCapabilityIntent = isMetaCritiqueIntent || isCapabilityAskIntent;

    const isUserIdentityIntent =
      /^(quien\s+soy|cual\s+es\s+mi\s+(cuenta|perfil|rol)|que\s+rol\s+tengo|mi\s+perfil|mi\s+sesion|estoy\s+conectado)(\s|[!.?])*$/.test(
        norm
      );

    const hasConcreteDomainAsk =
      /(tasa|bcv|dolar|bolivar|ves|\bbs\b|comision|80%|20%|fiado|despensa|pago\s*movil|transferencia|pedido|reembolso|ticket|kyc|rif|barcode|codigo\s+de\s+barra|cola|pendiente|reporte|metrica|venta|producto|tienda|catalogo|oferta|precio|stock|categoria|delivery|api\s*key)/.test(
        norm
      );

    const isAckOrPraiseIntent =
      !hasConcreteDomainAsk &&
      !isConfidentialityIntent &&
      !isMetaOrCapabilityIntent &&
      !isUserIdentityIntent &&
      /(gracias|muchas\s+gracias|perfecto|excelente|genial|chevere|brutal|buen\s+trabajo|vamos\s+por\s+buen\s+camino|vas\s+bien|funciona(\s+bien)?|entendido|listo|de\s+acuerdo|me\s+parece|estupendo|super|^(ok|vale|bien|claro|si|sip|aja)(\s|[!.])*$)/.test(
        norm
      );

    const isFollowUpRequest =
      !isGreetingOnly &&
      !isConfidentialityIntent &&
      !isAckOrPraiseIntent &&
      (/(^(y\s+|pero\s+)?(dime\s+mas|mas\s+detalle|detalla|amplia|profundiza|explica(\s+mejor|\s+mas)?|cuales\s+son|lista(\s+completa|\s+todos)?|todos|muestra(\s+mas|\s+todos)?|sigue|continua|dame\s+ejemplos|otro|otra|por\s+que|como\s+funciona\s+eso|y\s+en\s+bolivares|en\s+bs|en\s+dolares)\b)/.test(
        norm
      ) ||
        (norm.split(/\s+/).length <= 3 && /^(mas|detalles|ejemplos|todos|siguiente|resumen|como|donde)\??$/.test(norm)));

    const responses: string[] = [];
    const turnVariant = safeHistory.length % 3;
    let skipAntiRepetitionSuffix = false;

    if (textDocsNotes.trim()) {
      const docChunks = parsedMediaItems
        .filter((m) => m.textContent)
        .map((m) => {
          const preview = m.textContent!.replace(/\s+/g, ' ').trim().slice(0, 500);
          return `Archivo "${m.name}":\n${preview}${m.textContent!.length > 500 ? '...' : ''}`;
        });
      if (docChunks.length > 0) {
        responses.push(`Lectura local de documento(s) adjunto(s):\n${docChunks.join('\n\n')}`);
      }
    }

    if (isGreetingOnly) {
      const offerCount = structured.products.filter((p) => p.isOffer).length;
      const delivCount = structured.stores.filter((s) => s.deliveryEnabled).length;
      if (isAdminUser) {
        const q = structured.adminQueues;
        const pendingTotal = q
          ? q.accounts + q.rif + q.kyc + q.products + q.payments + q.openTickets
          : 0;
        const snapshot = buildAdminSnapshotBlock(false);
        return (
          `¡Hola! Soy la IA Local de AlExpressVE operando en vivo sobre tu base de datos Firestore sin consumir APIs pagas.\n\n` +
          `${snapshot ? `${snapshot}\n\n` : ''}` +
          `Estado rápido: ${pendingTotal > 0 ? `Tienes ${pendingTotal} revisión(es) esperando atención humana en la Consola Admin.` : 'No hay revisiones críticas acumuladas ahora mismo.'} ${rate > 0 ? `Tasa BCV activa: Bs. ${rate.toFixed(2)}/USD.` : ''}\n\n` +
          `Puedes escribirme cosas específicas como:\n` +
          `• "Dame el detalle exacto de las colas pendientes"\n` +
          `• "Lista completa de tiendas y productos en Firestore"\n` +
          `• "Calcula la comisión de $45 y pásalo a bolívares"\n` +
          `• "¿Cómo va la facturación, liquidaciones y reembolsos?"`
        );
      }
      return (
        `¡Hola! Soy la IA Local oficial de AlExpressVE conectada en vivo a Firestore.\n\n` +
        `Ahora mismo tenemos ${structured.stores.length} tienda(s) activa(s) (${delivCount} con delivery), ${structured.products.length} producto(s) con stock${offerCount > 0 ? ` (${offerCount} en oferta)` : ''}${rate > 0 ? ` y tasa BCV oficial de Bs. ${rate.toFixed(2)} / USD` : ''}.\n\n` +
        `Puedes preguntarme precios exactos en $ o bolívares, buscar un producto o código de barras, consultar tiendas con delivery, cuentas de Pago Móvil, cómo funciona el Fiado o el estado de tus pedidos.`
      );
    }

    if (isConfidentialityIntent) {
      skipAntiRepetitionSuffix = true;
      const openings = [
        'Tranquilo, puedes publicar con total confianza: nunca revelaré nada confidencial ni datos privados de la plataforma.',
        'Sí, totalmente garantizado: al publicar la aplicación jamás expondré claves, métricas internas ni información confidencial.',
        'Por supuesto, no diré ni filtraré ningún dato confidencial cuando la app salga publicada al público.',
      ];
      const adminPrivateNote = isAdminUser
        ? '\n• Separación Admin vs. Público: aquí en la Consola Admin sí puedo mostrarte tus métricas y colas porque estás autenticado como administrador en un dispositivo autorizado; en la vista pública de compradores, esos datos ni siquiera se cargan en el contexto de la IA.'
        : '\n• En esta sesión pública únicamente consulto información visible de catálogo (tiendas activas, productos aprobados, tasa BCV y cuentas oficiales de pago), sin acceso a datos de otros usuarios ni administración.';
      responses.push(
        `${openings[turnVariant]}\n\n` +
          `Así funciona la protección real en AlExpressVE:\n` +
          `• Bloqueo estricto por reglas (firestore.rules): las claves en API Keys, bóveda de seguridad de pagos, biometría KYC, cédulas, RIFs, tickets ajenos y auditorías están protegidos; ningún visitante ni consulta de chat puede leerlos o extraerlos.\n` +
          `• Ejecución 100% local en tu servidor: mientras opere con IA Local, tus conversaciones no se envían a proveedores externos ni observo ni capturo la pantalla del usuario.${adminPrivateNote}`
      );
    }

    if (isAckOrPraiseIntent) {
      skipAntiRepetitionSuffix = true;
      const praiseReplies = isAdminUser
        ? [
            `¡Excelente! Seguimos avanzando. La IA Local está conectada en vivo con ${structured.stores.length} tienda(s) y ${structured.products.length} producto(s) aprobados${rate > 0 ? ` (tasa BCV Bs. ${rate.toFixed(2)}/USD)` : ''}. ¿Qué quieres consultar o probar ahora?`,
            `¡Me alegra mucho! Estoy lista en tiempo real sobre Firestore para ayudarte con colas de revisión, tiendas, cálculos en bolívares, pagos o dudas técnicas de la plataforma.`,
            `¡Perfecto! Cuando quieras podemos revisar las solicitudes pendientes, probar un cálculo de comisión 80/20 o verificar el estado de los comercios.`,
          ]
        : [
            `¡Con mucho gusto! Si necesitas consultar otro producto, revisar precios a tasa BCV o ver cómo funciona el Fiado o el delivery, aquí estoy para ayudarte.`,
            `¡Perfecto! Estoy conectada en vivo al catálogo de AlExpressVE para responder cualquier duda que tengas.`,
            `¡Genial! Escríbeme cuando quieras buscar alguna tienda, método de pago o revisar tus pedidos.`,
          ];
      return praiseReplies[turnVariant];
    }

    if (isUserIdentityIntent) {
      skipAntiRepetitionSuffix = true;
      if (isAdminUser) {
        responses.push(
          `Estás autenticado como Administrador verificado en un dispositivo autorizado de AlExpressVE.\n\n` +
            `• Base de datos conectada: ${FIRESTORE_DATABASE_ID}\n` +
            `• Visibilidad en esta consola: acceso completo a métricas globales, colas de verificación, pedidos, liquidaciones y pruebas de IA Local.\n` +
            `• En la vista pública para compradores, esos datos administrativos permanecen completamente ocultos.`
        );
      } else if (structured.merchantProfile) {
        responses.push(
          `Tu sesión está activa como comercio (${structured.merchantProfile.storeName}, estado: ${structured.merchantProfile.verificationStatus}, delivery: ${structured.merchantProfile.deliveryEnabled ? 'activo' : 'desactivado'}).`
        );
      } else if (structured.buyerProfile) {
        responses.push(
          `Tu sesión está activa como comprador (${structured.buyerProfile.name}, KYC: ${structured.buyerProfile.kycStatus}).`
        );
      } else {
        responses.push(
          `Estás navegando en modo público dentro de AlExpressVE (tienes acceso al catálogo aprobado, tiendas activas, tasa BCV y cuentas oficiales de pago).`
        );
      }
    }

    if (isMetaOrCapabilityIntent) {
      skipAntiRepetitionSuffix = true;
      const pCounts = structured.productStatusCounts;
      const catalogSummaryNote =
        pCounts.approvedInStock > 0
          ? `${pCounts.approvedInStock} producto(s) aprobados con stock`
          : `0 productos aprobados con stock${pCounts.pendingApproval > 0 ? ` (${pCounts.pendingApproval} esperando aprobación en 5. Productos)` : ''}${pCounts.outOfStock > 0 ? ` y ${pCounts.outOfStock} sin stock` : ''}`;

      if (isMetaCritiqueIntent && !isCapabilityAskIntent) {
        responses.push(
          `Tienes razón en exigir respuestas naturales — ajusté cómo analizo tus mensajes para no confundir frases conversacionales con búsquedas de catálogo:\n\n` +
            `• Ya no muestro errores de "no hay productos" ni resúmenes repetitivos cuando haces preguntas abiertas o de privacidad.\n` +
            `• Ahora distingo entre dudas generales, privacidad, cálculos BCV/80-20, estado operativo y búsquedas reales de productos o tiendas.\n` +
            `• Estado real conectado en este instante: ${structured.stores.length} tienda(s) activa(s) y ${catalogSummaryNote}${rate > 0 ? `, BCV Bs. ${rate.toFixed(2)}/USD` : ''}.`
        );
      } else {
        const adminSkills = isAdminUser
          ? `\n• Monitoreo administrativo en vivo: consulto al instante colas pendientes (solicitudes de cuenta, RIF, biometría KYC, productos por aprobar, pagos y tickets), ventas globales (GMV), liquidaciones listas y reembolsos.`
          : '';
        const exampleIdeas = isAdminUser
          ? `Por ejemplo, pruébame con: "¿Cómo están las colas pendientes?", "Lista las 2 tiendas activas", "Calcula $35 en bolívares y el reparto 80/20" o "¿Qué datos protegen las reglas al publicar?"`
          : `Por ejemplo, pregúntame: "¿Qué tiendas tienen delivery?", "¿Cuánto son $15 en bolívares?", "¿Cómo funciona el Fiado?" o el nombre de un producto.`;
        responses.push(
          `Estas son mis habilidades principales operando 100% gratis en vivo sobre tu Firestore (sin APIs externas pagas):\n\n` +
            `• Datos reales del marketplace: consulto tiendas activas (${structured.stores.length} ahora), productos aprobados (${catalogSummaryNote}), categorías, cuentas oficiales de Pago Móvil/Transferencia y la tasa BCV oficial${rate > 0 ? ` (Bs. ${rate.toFixed(2)}/USD hoy)` : ''}.` +
            adminSkills +
            `\n• Cálculos en USD y Bolívares: convierto montos exactos a tasa BCV y desgloso el reparto 80% tienda / 20% AlExpressVE (con 0% de comisión en delivery).` +
            `\n• Soporte operativo y seguridad: explico flujos de Fiado y Despensa POS, cancelaciones, permisos por plataforma (Web, Windows y APK), privacidad de datos y respaldo automático de APIs.` +
            `\n• Conversación contextual y documentos: recuerdo tus turnos anteriores cuando pides "dime más" o "en bolívares", y leo archivos de texto/CSV adjuntos.\n\n` +
            exampleIdeas
        );
      }
    }

    // Seguimiento inteligente sobre el turno anterior cuando el usuario pide ampliar/detallar
    if (isFollowUpRequest && prevContextNorm) {
      if (/(cola|pendiente|aprobar|revisar|kyc|rif|solicitud|reporte|balance|ventas|ingresos|gmv|comision)/.test(prevContextNorm) && isAdminUser) {
        responses.push(`Ampliación detallada sobre la consulta anterior:\n\n${buildAdminSnapshotBlock(true)}`);
      } else if (/(producto|catalogo|harina|oferta|precio|stock|tienda|comercio|categoria)/.test(prevContextNorm)) {
        const extraProds = structured.products.slice(0, 18).map((p) => formatProductLine(p, true));
        const extraStores = structured.stores.slice(0, 12).map((s) => formatStoreLine(s, true));
        if (extraProds.length > 0) {
          responses.push(`Listado ampliado del catálogo en Firestore (${structured.products.length} productos disponibles):\n${extraProds.join('\n')}`);
        }
        if (extraStores.length > 0) {
          responses.push(`Detalle de tiendas registradas (${structured.stores.length}):\n${extraStores.join('\n')}`);
        }
      } else if (/(tasa|bcv|dolar|bolivar|ves|comision|80%|20%|liquidacion)/.test(prevContextNorm) && rate > 0) {
        const tableRows = [1, 5, 10, 20, 50, 100].map((usd) => {
          const fin = calculateSubOrderFinancials(usd, 0, rate);
          return `• $${usd.toFixed(2)} = Bs. ${(usd * rate).toFixed(2)} → Tienda 80%: $${fin.storeNetProductsUsd.toFixed(2)} | Comisión AlExpressVE 20%: $${fin.alExpressCommissionUsd.toFixed(2)}`;
        });
        responses.push(
          `Tabla de conversión y reparto 80%/20% a tasa BCV (Bs. ${rate.toFixed(2)} / USD):\n${tableRows.join('\n')}\nNota: el delivery se suma aparte con 0% de comisión para AlExpressVE.`
        );
      } else if (/(fiado|despensa|almacen|pago|pedido|reembolso|ticket)/.test(prevContextNorm)) {
        responses.push(
          `Detalle operativo paso a paso:\n` +
            `1. Si un comprador solicita Fiado en línea desde una tienda con delivery activo, el pedido queda esperando confirmación del comprador antes de consolidarse.\n` +
            `2. Al registrarse fiado en Despensa o confirmarse la solicitud de fiado, el stock de cada producto se descuenta atómicamente de inmediato en Firestore, incluso antes de marcar el pago como verificado.\n` +
            `3. Cuando el cliente abona o paga después, el comercio verifica el pago en Almacén → Despensa/Fiados sin descontar stock por duplicado.\n` +
            (structured.despensaSales.length > 0
              ? `\nMovimientos recientes en Despensa (${structured.despensaSales.length}):\n` +
                structured.despensaSales
                  .slice(0, 8)
                  .map((d) => `• #${d.id.slice(0, 8)} (${d.customer}): ${d.paymentType} · ${d.status} · $${d.totalUsd.toFixed(2)}`)
                  .join('\n')
              : '')
        );
      }
    }

    // Reporte ejecutivo / analítica / estado general del negocio (especialmente para Admin)
    if (
      isAdminUser &&
      /(reporte|estadistica|metrica|balance|venta|ingreso|ganancia|gmv|auditoria|dashboard|como\s+va|estado\s+general|cuantos\s+(comprador|comercio|usuario|pedido|reembolso))/.test(
        norm
      )
    ) {
      responses.push(buildAdminSnapshotBlock(true));
    }

    // Colas pendientes detalladas para Admin
    if (
      isAdminUser &&
      structured.adminQueues &&
      /(cola|pendiente|aprobar|revisar|admin|kyc|rif|solicitud|moderaci|resumen|comprobante|por\s+validar)/.test(norm)
    ) {
      const q = structured.adminQueues;
      const totalQ = q.accounts + q.rif + q.kyc + q.products + q.payments + q.openTickets;
      responses.push(
        `Colas pendientes en Consola Admin (${totalQ} por revisar en Firestore):\n` +
          `• Solicitudes de cuenta: ${q.accounts}${q.details.accounts.length ? ` (${q.details.accounts.join(', ')})` : ''}\n` +
          `• Verificaciones RIF/Cédula: ${q.rif}${q.details.rif.length ? ` (${q.details.rif.join(', ')})` : ''}\n` +
          `• Verificaciones KYC biométricas (+18): ${q.kyc}${q.details.kyc.length ? ` (${q.details.kyc.join(', ')})` : ''}\n` +
          `• Productos por aprobar: ${q.products}${q.details.products.length ? ` (${q.details.products.join(', ')})` : ''}\n` +
          `• Comprobantes de pago por verificar: ${q.payments}${q.details.payments.length ? ` (${q.details.payments.join(', ')})` : ''}\n` +
          `• Tickets de soporte abiertos: ${q.openTickets}${q.details.tickets.length ? ` (${q.details.tickets.join(', ')})` : ''}\n\n` +
          `Todas las validaciones de cuentas, RIF, KYC y productos requieren aprobación manual humana desde la Consola Admin.`
      );
    }

    // Calculadora de tasa BCV y divisas
    if (/(tasa|bcv|dolar|cambio|bolivar|ves|\bbs\b|cuanto\s+(es|son)\s+\d+|convierte|convertir|tabla|\$\s*\d+)/.test(norm)) {
      if (rate > 0) {
        const usdMatch = rawClean.match(/\$\s*(\d+(?:[.,]\d+)?)|(\d+(?:[.,]\d+)?)\s*(?:usd|d[oó]lares?)/i);
        const bsMatch = rawClean.match(/(\d+(?:[.,]\d+)?)\s*(?:bs\.?|bol[ií]vares?|ves)\b/i);
        let convBlock = '';
        if (usdMatch) {
          const num = Number((usdMatch[1] || usdMatch[2]).replace(',', '.'));
          if (num > 0) {
            const fin = calculateSubOrderFinancials(num, 0, rate);
            convBlock =
              `\nConversión exacta para $${num.toFixed(2)} USD:\n` +
              `• Monto en bolívares: Bs. ${(num * rate).toFixed(2)}\n` +
              `• Si corresponde a venta de productos: Comercio 80% = $${fin.storeNetProductsUsd.toFixed(2)} (Bs. ${(fin.storeNetProductsUsd * rate).toFixed(2)}) | AlExpressVE 20% = $${fin.alExpressCommissionUsd.toFixed(2)} (Bs. ${(fin.alExpressCommissionUsd * rate).toFixed(2)}).`;
          }
        } else if (bsMatch) {
          const num = Number(bsMatch[1].replace(',', '.'));
          if (num > 0) {
            convBlock = `\nConversión exacta: Bs. ${num.toFixed(2)} equivalen a $${(num / rate).toFixed(2)} USD a tasa BCV.`;
          }
        } else {
          convBlock = `\nReferencias rápidas: $5 = Bs. ${(5 * rate).toFixed(2)} | $10 = Bs. ${(10 * rate).toFixed(2)} | $20 = Bs. ${(20 * rate).toFixed(2)} | $50 = Bs. ${(50 * rate).toFixed(2)}.`;
        }
        responses.push(
          `Tasa de cambio BCV en vivo: Bs. ${rate.toFixed(2)} / USD (Fuente: ${structured.exchangeRate?.source || 'BCV'}).${convBlock}`
        );
      } else {
        responses.push('La tasa BCV se encuentra en proceso de sincronización con Firestore. Puedes verificar o fijar una tasa manual desde 16. Config y Auditoría.');
      }
    }

    // Reglas financieras 80/20 + liquidaciones + calculadora explícita
    if (/(comisi|80%|20%|reparto|porcentaje|liquidaci|disponible\s+para\s+transferencia|transferir\s+a\s+tienda|payout)/.test(norm)) {
      const amountMatch = rawClean.match(/\$?\s*(\d+(?:[.,]\d+)?)/);
      const val = amountMatch ? Number(amountMatch[1].replace(',', '.')) : 10;
      const calcAmount = val > 0 && val <= 100_000 ? val : 10;
      const fin = calculateSubOrderFinancials(calcAmount, 0, rate > 0 ? rate : 1);
      const payoutNote =
        isAdminUser && structured.adminMetrics
          ? `\nEstado actual en plataforma: ${structured.adminMetrics.payoutReadyCount} liquidación(es) disponible(s) por transferir ($${structured.adminMetrics.payoutReadyUsd.toFixed(2)}).`
          : '';
      responses.push(
        `Modelo financiero AlExpressVE (cálculo sobre $${calcAmount.toFixed(2)} en productos):\n` +
          `• Neto para la tienda (80%): $${fin.storeNetProductsUsd.toFixed(2)}${rate > 0 ? ` (~Bs. ${(fin.storeNetProductsUsd * rate).toFixed(2)})` : ''}\n` +
          `• Comisión AlExpressVE (20%): $${fin.alExpressCommissionUsd.toFixed(2)}${rate > 0 ? ` (~Bs. ${(fin.alExpressCommissionUsd * rate).toFixed(2)})` : ''}\n` +
          `• Delivery: 0% de comisión (100% íntegro para el comercio).\n` +
          `Ciclo de liquidación: el monto pasa a "Disponible para transferencia" cuando el comprador confirma recepción, y luego Administración ejecuta la transferencia en 9. Transferencias marcando el pago como "Pagado".${payoutNote}`
      );
    }

    // Fiado y Despensa POS
    if (/(fiado|fiao|credito|despensa|almacen|pos)/.test(norm)) {
      let despensaLive = '';
      if (structured.despensaSales.length > 0) {
        const fiados = structured.despensaSales.filter((d) => d.paymentType === 'fiado' || /fiado/.test(d.status));
        const totalFiadoUsd = fiados.reduce((acc, f) => acc + f.totalUsd, 0);
        const list = structured.despensaSales
          .slice(0, 6)
          .map(
            (d) =>
              `• #${d.id.slice(0, 8)} (${d.customer}): ${d.paymentType} · Estado "${d.status}"${d.deliveryStatus ? ` · Entrega "${d.deliveryStatus}"` : ''} · $${d.totalUsd.toFixed(2)}`
          )
          .join('\n');
        despensaLive = `\n\nRegistros reales en Despensa (${structured.despensaSales.length} movimientos, ${fiados.length} fiado(s) por $${totalFiadoUsd.toFixed(2)}):\n${list}`;
      }
      responses.push(
        `Flujo de Fiado y Despensa:\n` +
          `• En pedidos de Fiado online, la opción solo se habilita si el comercio tiene delivery activo y requiere que el comprador confirme explícitamente la solicitud.\n` +
          `• En cuanto el comercio registra el fiado o se confirma la solicitud de fiado, el stock se descuenta de inmediato en Firestore aunque el pago quede pendiente.\n` +
          `• El comercio gestiona el cobro posterior desde Almacén → Despensa / Fiados (con selección múltiple "+", gráficas y exportación PDF).${despensaLive}`
      );
    }

    // Cuentas oficiales y métodos de pago
    if (/(pago\s*movil|donde\s+pago|cuenta\s+oficial|transferencia|pagar|checkout|metodo\s+de\s+pago)/.test(norm)) {
      const pm = structured.payment;
      const linesPago: string[] = [];
      if (pm.pagoMovilBank || pm.pagoMovilPhone) {
        linesPago.push(
          `• Pago Móvil: ${pm.pagoMovilBank || 'Banco'} · Teléfono: ${pm.pagoMovilPhone || 'Ver checkout'}${pm.pagoMovilDoc ? ` · Cédula/RIF: ${pm.pagoMovilDoc}` : ''}`
        );
      }
      if (pm.transferenciaBank || pm.transferenciaAccount) {
        linesPago.push(
          `• Transferencia Bancaria: ${pm.transferenciaBank || 'Banco'} · Cuenta: ${pm.transferenciaAccount || 'Ver checkout'}${pm.transferenciaHolder ? ` · Titular: ${pm.transferenciaHolder}` : ''}`
        );
      }
      responses.push(
        `Cuentas receptoras oficiales de AlExpressVE en Firestore:\n` +
          `${linesPago.length > 0 ? linesPago.join('\n') : '• Configuradas en el panel de métodos de pago para el checkout.'}\n` +
          `Los comprobantes enviados por compradores son verificados manualmente por un administrador en 8. Pagos antes de autorizar el despacho. No se usa Stripe ni Cashea.`
      );
    }

    // Pedidos, reembolsos, cancelaciones, tickets y notificaciones
    if (/(pedido|subpedido|estado\s+de\s+mis|compra|reembolso|ticket|cancelar|notificaci)/.test(norm)) {
      const parts: string[] = [];
      if (structured.userOrders.length > 0) {
        parts.push(
          `Tus subpedidos recientes (${structured.userOrders.length}):\n` +
            structured.userOrders
              .slice(0, 8)
              .map((o) => `• #${o.id.slice(0, 8)} (${o.store}): ${o.status} · $${o.totalUsd.toFixed(2)}`)
              .join('\n')
        );
      } else if (isAdminUser && structured.adminMetrics && structured.adminMetrics.recentOrders.length > 0) {
        parts.push(
          `Últimos pedidos en la plataforma (${structured.adminMetrics.ordersCount} muestreados):\n` +
            structured.adminMetrics.recentOrders
              .map((o) => `• #${o.id.slice(0, 8)} (${o.store} → ${o.buyer}): ${o.status} · $${o.totalUsd.toFixed(2)}`)
              .join('\n')
        );
      } else {
        parts.push('No hay subpedidos personales asociados a esta cuenta en Firestore en este momento.');
      }

      if (structured.refunds.length > 0) {
        parts.push(
          `Tus reembolsos (${structured.refunds.length}): ` +
            structured.refunds.map((r) => `$${r.amountUsd.toFixed(2)} (${r.status})`).join(', ')
        );
      } else if (isAdminUser && structured.adminMetrics) {
        parts.push(
          `Reembolsos globales: ${structured.adminMetrics.refundsCount} total(es), ${structured.adminMetrics.refundsPendingCount} pendiente(s) por $${structured.adminMetrics.refundsPendingUsd.toFixed(2)}.`
        );
      }

      if (structured.tickets.length > 0) {
        parts.push(
          `Tus tickets (${structured.tickets.length}): ` +
            structured.tickets.map((t) => `"${t.subject}" (${t.status})`).join(', ')
        );
      }

      parts.push(
        'Regla de cancelación: el comprador puede cancelar directamente cuando el estado es "Pago pendiente", "Pago aprobado" o "Pedido recibido por la tienda"; en etapas posteriores pasa por solicitud de cancelación al administrador.'
      );
      responses.push(parts.join('\n\n'));
    }

    // Seguridad, KYC, RIF, códigos de barras, cámara, pantalla
    if (/(kyc|identidad|cedula|rif|biometr|validar\s+producto|aprobar\s+producto|publicar\s+(un\s+)?producto|codigo\s+de\s+barra|barcode|camara|pantalla|seguridad|regla)/.test(norm)) {
      responses.push(
        `Políticas de Seguridad y Validación Humana:\n` +
          `1. Privacidad visual: ni la IA ni el navegador observan la pantalla ni el entorno del usuario.\n` +
          `2. Moderación exclusivamente humana: la verificación de Cédula (+18), biometría KYC, RIF SENIAT de comercios y aprobación de productos nuevos la realizan únicamente administradores humanos (nunca la IA).\n` +
          `3. Código de barras obligatorio: todo producto nuevo exige escanear su código de barras abriendo la cámara antes de enviarse a revisión.`
      );
    }

    // Permisos de cámara, ubicación, notificaciones y plataformas (Web / EXE / APK)
    if (/(permiso|apk|android|windows|exe|ubicacion|gps|instal|capacitor|electron)/.test(norm)) {
      responses.push(
        `Gestión de Permisos por Plataforma:\n` +
          `• Web y Escritorio Windows (.exe): la aplicación solicita los permisos (cámara, micrófono, ubicación GPS y notificaciones) directamente mediante los diálogos nativos del navegador o sistema operativo.\n` +
          `• Android APK: cuando un permiso fue denegado o requiere activación manual, se abre directamente la pantalla de Ajustes → Aplicaciones → AlExpressVE enfocada en el permiso solicitado.`
      );
    }

    // Configuración de IA Local, API Keys y dispositivos admin
    if (/(api\s*key|ia\s*local|groq|gemini|openrouter|mistral|cerebras|maps|dispositivo|configuracion)/.test(norm)) {
      responses.push(
        `Arquitectura de IA y Seguridad de Consola:\n` +
          `• IA Local (Firestore): funciona gratis sin APIs pagas leyendo datos en vivo desde Firestore (${FIRESTORE_DATABASE_ID}). Puedes probarla con "Probar IA Local" y activarla como principal (#1) con "Establecer cambios".\n` +
          `• Respaldo en cascada: si IA Local falla (o se adjuntan audios/imágenes/videos), actúan automáticamente Groq → Gemini AI → OpenRouter → Mistral → Cerebras según las claves guardadas en configuracion_alexpress/plataforma/API Keys.\n` +
          `• Control de dispositivos Admin: máximo 3 dispositivos autorizados por cuenta administrativa verificada.`
      );
    }

    // Delivery y carrito multitienda
    if (/(delivery|envio|zona|tarifa|carrito\s+multitienda)/.test(norm)) {
      const withDeliv = structured.stores.filter((s) => s.deliveryEnabled);
      const noDeliv = structured.stores.filter((s) => !s.deliveryEnabled);
      responses.push(
        `Delivery y Carrito Multitienda:\n` +
          `• El carrito agrupa automáticamente los ítems por comercio y calcula el envío según la configuración de cada tienda (gratis, tarifa fija, gratis sobre mínimo o por zonas).\n` +
          `• En vivo: ${withDeliv.length} tienda(s) con delivery activo${withDeliv.length ? ` (${withDeliv.slice(0, 5).map((s) => s.name).join(', ')})` : ''} y ${noDeliv.length} tienda(s) en modo solo observación/calificación.`
      );
    }

    // Búsqueda inteligente de catálogo / tiendas / ofertas / categorías / código de barras
    // Importante: palabras conversacionales NO deben convertirse en búsquedas fallidas de catálogo
    const stopWords = new Set([
      'que', 'cual', 'cuales', 'como', 'donde', 'cuando', 'cuanto', 'cuantos', 'cuantas', 'cuesta', 'vale', 'hay',
      'tiene', 'tienen', 'tienda', 'tiendas', 'comercio', 'comercios', 'producto', 'productos', 'disponible', 'disponibles',
      'ahora', 'hoy', 'para', 'con', 'sin', 'por', 'del', 'las', 'los', 'una', 'uno', 'unos', 'unas', 'sobre', 'esta',
      'estan', 'quiero', 'busco', 'buscar', 'necesito', 'hola', 'buenas', 'dias', 'tardes', 'noches', 'precio', 'precios',
      'oferta', 'ofertas', 'dime', 'muestra', 'ver', 'alexpressve', 'base', 'datos', 'firestore', 'y', 'o', 'de', 'la',
      'el', 'en', 'un', 'dame', 'lista', 'todos', 'todas', 'completa', 'completo', 'mas', 'detalle', 'detalles', 'favor',
      'puedes', 'puedo', 'decir', 'explica', 'explicame', 'acerca', 'info', 'informacion', 'cualquier', 'cosa',
      'si', 'no', 'te', 'me', 'se', 'lo', 'le', 'les', 'nos', 'su', 'sus', 'tu', 'tus', 'mi', 'mis', 'es', 'son', 'fue',
      'era', 'ser', 'estar', 'esto', 'eso', 'esa', 'ese', 'algo', 'nada', 'todo', 'muy', 'menos', 'pero', 'porque',
      'aunque', 'hacer', 'hace', 'haces', 'dices', 'diras', 'digo', 'hablar', 'hablas', 'sabes', 'quieres', 'tengo',
      'tienes', 'eres', 'soy', 'estoy', 'estas', 'habilidad', 'habilidades', 'capacidad', 'capacidades', 'funcion',
      'funciones', 'sirves', 'sirve', 'memoria', 'nombre', 'rol', 'ayudas', 'ayudame', 'cuentame', 'presentate',
      'publico', 'publicar', 'publicas', 'confidencial', 'privado', 'secreto', 'seguro', 'pasa', 'creo', 'crees',
      'bueno', 'malo', 'solo', 'solamente', 'tambien', 'aqui', 'alla', 'asi', 'ya', 'aun', 'todavia', 'bien', 'mal',
      'favor', 'mejora', 'mejor', 'repites', 'gracias', 'ok', 'vale', 'claro', 'listo', 'perfecto', 'genial',
    ]);
    const rawTokens = norm
      .split(/\s+/)
      .filter((t) => t.length >= 2 && !stopWords.has(t));
    const wantsCatalogOverview =
      /(tienda|comercio|producto|catalogo|disponible|oferta|descuento|categoria|comprar|vende|venden|stock|inventario|articulo|busco|buscar|tienen)/.test(
        norm
      );
    const barcodeMatch = rawClean.match(/\b\d{6,14}\b/);
    const startsAsConversationalClause =
      /^(que|cual|cuales|quien|quienes|donde|cuando|como|porque|por\s+que|para\s+que|si|no|te|me|tienes|sabes|puedes|eres|soy|estoy|estas|son|dime|cuentame|explicame|ayudame|crees|piensas|opinas)\b/.test(
        norm
      );
    const looksLikeShortCatalogKeyword =
      !isConfidentialityIntent &&
      !isMetaOrCapabilityIntent &&
      !isUserIdentityIntent &&
      !rawClean.includes('?') &&
      rawClean.split(/\s+/).length <= 3 &&
      rawTokens.length >= 1 &&
      !startsAsConversationalClause &&
      structured.products.length > 0;

    if (
      !isConfidentialityIntent &&
      !isMetaOrCapabilityIntent &&
      !isUserIdentityIntent &&
      (barcodeMatch || rawTokens.length > 0 || wantsCatalogOverview)
    ) {
      let matchedProducts = structured.products;
      let matchMode: 'barcode' | 'offers' | 'search' | 'overview' = 'overview';

      if (barcodeMatch) {
        matchMode = 'barcode';
        const code = barcodeMatch[0];
        matchedProducts = structured.products.filter((p) => p.barcode.includes(code));
      } else if (/(oferta|descuento|promoci|barat)/.test(norm) && rawTokens.length <= 1) {
        matchMode = 'offers';
        const offers = structured.products.filter((p) => p.isOffer);
        if (offers.length > 0) matchedProducts = offers;
      } else if (rawTokens.length > 0) {
        matchMode = 'search';
        const stemmedTokens = rawTokens.map(stemSpanishWord);
        const scored = structured.products
          .map((p) => {
            const hay = normalizeLocalAiText(`${p.name} ${p.category} ${p.store} ${p.description} ${p.barcode}`);
            let score = 0;
            for (let idx = 0; idx < rawTokens.length; idx++) {
              const tok = rawTokens[idx];
              const stem = stemmedTokens[idx];
              if (hay.includes(tok)) {
                score += tok.length >= 4 ? 3 : 2;
              } else if (stem.length >= 3 && hay.includes(stem)) {
                score += 2;
              }
            }
            return { p, score };
          })
          .filter((item) => item.score > 0)
          .sort((a, b) => b.score - a.score);
        matchedProducts = scored.map((s) => s.p);
      }

      const isExplicitCatalogSearch =
        Boolean(barcodeMatch) ||
        matchedProducts.length > 0 ||
        (wantsCatalogOverview && rawTokens.length > 0 && rawTokens.length <= 5) ||
        looksLikeShortCatalogKeyword;

      if (matchedProducts.length > 0 && (matchMode === 'search' || matchMode === 'barcode' || matchMode === 'offers' || wantsCatalogOverview)) {
        const limitCount = /(todos|todas|lista\s+completa|completo)/.test(norm) ? 18 : 8;
        const topProds = matchedProducts.slice(0, limitCount).map((p) => formatProductLine(p, true));
        const avgPrice =
          matchedProducts.reduce((sum, p) => sum + (p.isOffer && p.offerPriceUsd > 0 ? p.offerPriceUsd : p.priceUsd), 0) /
          matchedProducts.length;
        const headerLabel =
          matchMode === 'offers'
            ? `Ofertas activas en Firestore (${matchedProducts.length})`
            : matchMode === 'barcode'
              ? `Coincidencias por código de barras (${matchedProducts.length})`
              : matchMode === 'search'
                ? `Resultados en catálogo para "${rawTokens.join(' ')}" (${matchedProducts.length})`
                : `Productos activos en Firestore (${matchedProducts.length}, promedio $${avgPrice.toFixed(2)})`;
        responses.push(`${headerLabel}:\n${topProds.join('\n')}`);
      } else if (
        (wantsCatalogOverview || (isExplicitCatalogSearch && matchMode === 'search')) &&
        responses.length === 0
      ) {
        const pCounts = structured.productStatusCounts;
        const suggestions = structured.products.slice(0, 4).map((p) => formatProductLine(p, false));
        const catsText = structured.categories.length > 0 ? structured.categories.join(', ') : 'General';
        if (structured.products.length === 0) {
          const pendingHint =
            pCounts.pendingApproval > 0
              ? ` Hay ${pCounts.pendingApproval} producto(s) esperando aprobación humana en 5. Productos.`
              : pCounts.outOfStock > 0
                ? ` Hay ${pCounts.outOfStock} producto(s) sin stock disponible.`
                : ' Los comercios aún no han publicado artículos aprobados con inventario.';
          responses.push(
            `En este momento no hay productos aprobados con stock en el catálogo público de las ${structured.stores.length} tienda(s) activa(s).${pendingHint}\n` +
              `Categorías disponibles: ${catsText}.`
          );
        } else if (isExplicitCatalogSearch && rawTokens.length > 0) {
          responses.push(
            `No encontré "${rawTokens.join(' ')}" entre los ${structured.products.length} productos activos del catálogo.\n` +
              `Categorías disponibles: ${catsText}.` +
              (suggestions.length > 0 ? `\n\nAlgunos productos disponibles ahora:\n${suggestions.join('\n')}` : '')
          );
        }
      }

      if (wantsCatalogOverview || /(tienda|comercio|negocio)/.test(norm)) {
        if (structured.stores.length > 0) {
          const topStores = structured.stores.slice(0, 10).map((s) => formatStoreLine(s, true));
          responses.push(`Tiendas activas en Firestore (${structured.stores.length}):\n${topStores.join('\n')}`);
        } else {
          responses.push('Actualmente hay 0 tiendas activas visibles en Firestore.');
        }
      }

      if (/(categoria|categorias|rubro)/.test(norm)) {
        if (structured.categories.length > 0) {
          responses.push(
            `Categorías registradas en Firestore (${structured.categories.length}): ${structured.categories.join(', ')}.`
          );
        } else {
          responses.push('Actualmente hay 0 categorías personalizadas activas en Firestore (puedes gestionarlas en 6. Categorías).');
        }
      }
    }

    // Respuesta conversacional inteligente cuando la consulta es abierta o fuera de catálogo
    if (responses.length === 0) {
      skipAntiRepetitionSuffix = true;
      const isQuestion = rawClean.includes('?') || /^(si\b|como\b|que\b|cual\b|por\s+que\b|puedo\b|puedes\b|se\s+puede\b)/.test(norm);
      const pCounts = structured.productStatusCounts;
      const liveHint = isAdminUser
        ? `Actualmente la BD reporta ${stats.storesCount} tienda(s) activa(s), ${stats.productsCount} producto(s) aprobados${pCounts.pendingApproval > 0 ? ` (${pCounts.pendingApproval} por aprobar)` : ''}${rate > 0 ? ` y tasa BCV Bs. ${rate.toFixed(2)}/USD` : ''}.`
        : `Actualmente hay ${stats.storesCount} tienda(s) activa(s) y ${stats.productsCount} producto(s) con stock en línea${rate > 0 ? ` (tasa BCV Bs. ${rate.toFixed(2)}/USD)` : ''}.`;

      const leadIns = isQuestion
        ? [
            'Buena pregunta. Como IA Local opero directamente con la información real de Firestore y las reglas de AlExpressVE, sin inventar datos ni depender de APIs externas.',
            'Te respondo directo: trabajo conectado únicamente a los registros reales de tu base de datos Firestore y a la operativa oficial de AlExpressVE.',
            'Con gusto te oriento sobre eso según los datos en vivo y las políticas reales de AlExpressVE.',
          ]
        : [
            'Entiendo lo que comentas. Estoy operando en modo IA Local directamente sobre Firestore, sin APIs pagas ni salidas hacia servicios externos.',
            'Recibido. Como IA Local de AlExpressVE puedo responderte de forma directa sobre el estado real del marketplace y su funcionamiento.',
            'Perfecto, aquí estoy atento. Trabajo en vivo con los datos reales de AlExpressVE en Firestore.',
          ];

      const guidance = isAdminUser
        ? 'Para darte una respuesta más precisa, dime qué deseas revisar o confirmar (por ejemplo: privacidad al publicar, colas pendientes, tiendas y productos, conversión BCV/80-20, Fiado o configuración de API Keys).'
        : 'Si buscas algo concreto, indícame el nombre de un producto o tienda, un monto para convertir a bolívares, o pregúntame sobre pagos, delivery, Fiado o estado de tus pedidos.';

      responses.push(`${leadIns[turnVariant]}\n\n${liveHint}\n\n${guidance}`);
    }

    let finalReply = responses.join('\n\n');

    // Guardia anti-repetición contextual: solo agrega detalle útil del mismo tema si hubo mucha similitud con el turno anterior
    if (!skipAntiRepetitionSuffix && lastAssistantMsg && computeLocalAiOverlap(finalReply, lastAssistantMsg) >= 0.78) {
      const followUpHints = [
        'Si quieres que profundice en un punto distinto, dime el módulo o dato exacto que quieres ver (por ejemplo: detalles de colas pendientes, cálculo en bolívares o configuración de tiendas).',
        '¿Deseas que revisemos otro aspecto específico de la plataforma o algún listado completo en particular?',
        'Puedo darte otro enfoque si me indicas el nombre exacto de una tienda, un monto específico o el módulo administrativo que necesitas revisar.',
      ];
      if (isAdminUser && structured.adminQueues && /(cola|pendiente|revisar|aprobar)/.test(norm)) {
        const q = structured.adminQueues;
        const pendingItems = [
          ...q.details.accounts.map((x) => `Cuenta: ${x}`),
          ...q.details.rif.map((x) => `RIF: ${x}`),
          ...q.details.kyc.map((x) => `KYC: ${x}`),
          ...q.details.products.map((x) => `Producto: ${x}`),
          ...q.details.payments.map((x) => `Pago: ${x}`),
          ...q.details.tickets.map((x) => `Ticket: ${x}`),
        ];
        if (pendingItems.length > 0) {
          finalReply = `${finalReply}\n\nElementos concretos pendientes:\n• ${pendingItems.slice(0, 8).join('\n• ')}`;
          return finalReply;
        }
      }
      finalReply = `${finalReply}\n\n${followUpHints[turnVariant]}`;
    }

    return finalReply;
  }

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
    let verifiedUid: string | null = null;
    if (bearerToken) {
      verifiedUid = await verifyFirebaseIdToken(bearerToken);
      if (verifiedUid) {
        isAdminUser = await verifyMerchantIsAdminFromToken(bearerToken, verifiedUid);
      }
    }

    const {
      message,
      history,
      context,
      imageDataUrl,
      imageUrl,
      mediaAttachments,
    } = req.body as {
      message?: string;
      history?: Array<{ role?: string; text?: string }>;
      context?: {
        screen?: string;
        userRole?: 'comprador' | 'vendedor' | 'admin';
        docType?: string;
        isAndroid?: boolean;
        adminPanel?: boolean;
      };
      imageDataUrl?: string;
      imageUrl?: string;
      mediaAttachments?: Array<{
        kind?: string;
        name?: string;
        mimeType?: string;
        dataUrl?: string;
        previewUrl?: string;
        fallbackFrames?: string[];
        textContent?: string;
      }>;
    };

    const parsedMediaItems: Array<{
      kind: 'image' | 'video' | 'audio' | 'document';
      name: string;
      mimeType: string;
      data?: string;
      fullUrl?: string;
      fallbackImages: Array<{ mimeType: string; data: string; fullUrl: string }>;
      textContent?: string;
    }> = [];

    const rawImageInput =
      typeof imageDataUrl === 'string' && imageDataUrl.trim()
        ? imageDataUrl.trim()
        : typeof imageUrl === 'string' && imageUrl.trim()
          ? imageUrl.trim()
          : '';
    let parsedImage = rawImageInput ? parseFlexibleImageDataUrl(rawImageInput) : null;
    if (rawImageInput && !parsedImage) {
      const parsedGeneric = parseFlexibleMediaDataUrl(rawImageInput);
      if (parsedGeneric) {
        parsedMediaItems.push({
          kind: parsedGeneric.kind,
          name: 'adjunto',
          mimeType: parsedGeneric.mimeType,
          data: parsedGeneric.data,
          fullUrl: parsedGeneric.fullUrl,
          fallbackImages: [],
        });
      } else {
        const loadedExternal = await loadImageBase64ForVision(rawImageInput);
        if (loadedExternal.part) {
          parsedImage = {
            mimeType: loadedExternal.part.mimeType,
            data: loadedExternal.part.data,
            fullUrl: `data:${loadedExternal.part.mimeType};base64,${loadedExternal.part.data}`,
          };
        }
      }
    }
    if (parsedImage) {
      parsedMediaItems.push({
        kind: 'image',
        name: 'imagen_adjunta',
        mimeType: parsedImage.mimeType,
        data: parsedImage.data,
        fullUrl: parsedImage.fullUrl,
        fallbackImages: [parsedImage],
      });
    }

    if (Array.isArray(mediaAttachments)) {
      for (const att of mediaAttachments.slice(0, 4)) {
        if (!att || typeof att !== 'object') continue;
        const safeName = typeof att.name === 'string' ? att.name.trim().slice(0, 80) : 'medio';
        const fallbackImgs: Array<{ mimeType: string; data: string; fullUrl: string }> = [];
        if (Array.isArray(att.fallbackFrames)) {
          for (const frame of att.fallbackFrames.slice(0, 3)) {
            const p = typeof frame === 'string' ? parseFlexibleImageDataUrl(frame) : null;
            if (p) fallbackImgs.push(p);
          }
        }
        if (typeof att.dataUrl === 'string' && att.dataUrl.trim()) {
          const parsedM = parseFlexibleMediaDataUrl(att.dataUrl.trim());
          if (parsedM) {
            if (parsedM.kind === 'image' && fallbackImgs.length === 0) {
              fallbackImgs.push({ mimeType: parsedM.mimeType, data: parsedM.data, fullUrl: parsedM.fullUrl });
            }
            parsedMediaItems.push({
              kind: parsedM.kind,
              name: safeName,
              mimeType: parsedM.mimeType,
              data: parsedM.data,
              fullUrl: parsedM.fullUrl,
              fallbackImages: fallbackImgs,
            });
            continue;
          }
        }
        if (typeof att.textContent === 'string' && att.textContent.trim()) {
          parsedMediaItems.push({
            kind: 'document',
            name: safeName,
            mimeType: typeof att.mimeType === 'string' ? att.mimeType : 'text/plain',
            textContent: att.textContent.trim().slice(0, 12_000),
            fallbackImages: fallbackImgs,
          });
        } else if (fallbackImgs.length > 0) {
          parsedMediaItems.push({
            kind: 'video',
            name: safeName,
            mimeType: 'video/mp4',
            fallbackImages: fallbackImgs,
          });
        }
      }
    }

    if (rawImageInput && parsedMediaItems.length === 0) {
      res.status(400).json({
        error: 'El archivo adjunto no tiene un formato válido o supera el tamaño permitido (usa JPG, PNG, WEBP, MP4, WEBM, MP3, WAV o PDF).',
      });
      return;
    }

    const cleanMessage = typeof message === 'string' ? message.trim().slice(0, 1600) : '';
    if (!cleanMessage && parsedMediaItems.length === 0) {
      res.status(400).json({ error: 'Escribe tu pregunta o adjunta un audio, video o documento para la IA de ayuda.' });
      return;
    }
    const effectiveMessage =
      cleanMessage ||
      'Analiza detalladamente los medios adjuntos (audio, video o documento) usando los datos oficiales de la base de datos.';

    const hasUserMedia = parsedMediaItems.length > 0;
    const localAiState = await getEffectiveLocalAiState(false, bearerToken);
    const orderedProviders = hasUserMedia
      ? getVisionProviderOrder(localAiState.activePrimary)
      : getProviderOrder(localAiState.activePrimary);
    if (orderedProviders.length === 0) {
      const totalConfiguredAll =
        getConfiguredGroqKeys().length +
        getConfiguredGeminiKeys().length +
        EXTRA_PROVIDER_IDS.reduce((acc, id) => acc + getConfiguredExtraProviderKeys(id).length, 0);
      res.status(503).json({
        error:
          totalConfiguredAll > 0
            ? 'Las claves de IA configuradas fueron rechazadas o están suspendidas temporalmente. Prueba y establece la IA Local gratuita o verifica tus claves (Groq, Gemini, OpenRouter, Mistral, Cerebras) en Consola Admin → API Keys.'
            : 'La IA de ayuda requiere activar la IA Local gratuita (Consola Admin → Probar IA Local → Establecer cambios) o configurar al menos un proveedor (Groq, Gemini, OpenRouter, Mistral o Cerebras).',
      });
      return;
    }

    const safeHistory = Array.isArray(history)
      ? history
          .slice(-6)
          .filter(
            (h) =>
              (h?.role === 'user' || h?.role === 'assistant' || h?.role === 'model') &&
              typeof h.text === 'string' &&
              h.text.trim().length > 0
          )
          .map((h) => `${h.role === 'user' ? 'Usuario' : 'Asistente'}: ${h.text!.trim().slice(0, 400)}`)
          .join('\n')
      : '';

    const grounded = await buildGroundedCatalogContext(bearerToken, verifiedUid, isAdminUser);
    const groundedData = grounded.summaryText;

    const ctxLines = [
      `Módulo actual: ${
        context?.adminPanel && isAdminUser
          ? 'AlExpressVE Administración'
          : context?.userRole === 'comprador'
            ? 'AlExpressVE Compradores'
            : context?.screen === 'dashboard'
              ? 'AlExpressVE Comercios'
              : 'Acceso / Registro'
      }`,
      `Dispositivo: ${context?.isAndroid ? 'Móvil / APK Android' : 'Web / Escritorio'}`,
      context?.docType ? `Documento de la tienda: ${context.docType}` : '',
      hasUserMedia
        ? `MEDIOS ADJUNTOS (${parsedMediaItems.map((m) => `${m.kind}:${m.name}`).join(', ')}): Analízalos directamente.`
        : '',
      `BASE DE DATOS FIRESTORE CONECTADA (${FIRESTORE_DATABASE_ID}): ${
        grounded.stats.connected
          ? `${grounded.stats.storesCount} tiendas, ${grounded.stats.productsCount} productos`
          : 'Consulta pública activa'
      }.`,
      isAdminUser ? 'ROL VERIFICADO: ADMINISTRADOR DEL SISTEMA.' : '',
    ]
      .filter(Boolean)
      .join(' | ');

    const textDocsNotes = parsedMediaItems
      .filter((m) => m.textContent)
      .map((m) => `[ARCHIVO DE TEXTO "${m.name}"]:\n${m.textContent}`)
      .join('\n\n');

    const baseRules = isAdminUser
      ? `Eres la IA de ayuda de AlExpressVE hablando con un ADMINISTRADOR VERIFICADO en el Centro de Ayuda.
Responde en español claro y completo basándote únicamente en los datos reales conectados de la base de datos Firestore (${FIRESTORE_DATABASE_ID}).
IMPORTANTE: NO observas ni capturas la pantalla del usuario (el modo de entorno visual está desactivado). Si el usuario adjunta audio, video o documento PDF/TXT, analízalo directamente junto con los registros de Firestore.
Tu rol es exclusivamente responder dudas y orientar; nunca verificas identidades, cédulas, RIFs, pagos ni información sensible (eso lo hacen únicamente los administradores humanos en la Consola de Administración).
${ADMIN_CODEBASE_KNOWLEDGE}`
      : `Eres el asistente oficial de AlExpressVE en la sección "¿Necesitas ayuda?" (comercio electrónico exclusivo de Venezuela).
Responde siempre en español claro, preciso y amable (máximo 6 frases, o más si explicas un video, audio o documento).
REGLAS ESTRICTAS DE VERACIDAD Y BASE DE DATOS:
1. NUNCA inventes productos, precios, tiendas, ofertas, estados de pedidos ni tiempos ficticios. Para datos del catálogo, tasa BCV, tiendas, pedidos, despensa/fiados, reembolsos y tickets usa ÚNICAMENTE los DATOS REALES EN VIVO DE FIRESTORE incluidos en el contexto.
2. SIN OBSERVACIÓN DE PANTALLA: NO ves ni capturas la pantalla del usuario. Si el usuario adjunta un audio, video o documento PDF/TXT, analízalo directamente; de lo contrario apóyate en los registros de la base de datos Firestore.
3. NO VERIFICACIÓN DE IDENTIDAD NI DATOS SENSIBLES: Tu función es únicamente ayudar y responder dudas aquí en "¿Necesitas ayuda?". Nunca apruebes, rechaces ni verifiques cédulas, RIFs, biometría, pagos o cuentas; indica siempre que esas verificaciones delicadas las realizan exclusivamente los administradores humanos en la Consola de Administración.
4. En AlExpressVE existen pagos por adelantado (Pago Móvil y Transferencia a cuentas de AlExpressVE a tasa BCV) y la opción de Fiado en tiendas con delivery habilitado (que llega a Despensa → Fiados del comercio). NO existen apartados/reservas de productos, NO existe Stripe ni Cashea, ni acceso con Google. Todo comprador es 18+ y verificado por Administración.
5. Si el usuario necesita atención de un administrador humano, puede usar "Hablar con soporte humano" o abrir un ticket desde el Centro de Ayuda.`;

    const providerErrors: string[] = [];
    for (const provider of orderedProviders) {
      try {
        if (provider === 'ia_local') {
          const localReply = runLocalAiHelpQuery({
            message: effectiveMessage,
            history,
            grounded,
            isAdminUser,
            context,
            parsedMediaItems,
            textDocsNotes,
          });
          if (localReply) {
            res.json({
              reply: localReply,
              mode: isAdminUser ? 'admin' : 'text',
              isAdminMode: isAdminUser,
              provider: 'ia_local',
              dbGrounded: grounded.stats,
            });
            return;
          }
          providerErrors.push('ia_local: EMPTY_RESPONSE');
        } else if (provider === 'groq') {
          const groqImages: string[] = [];
          const audioTranscripts: string[] = [];
          const unparsedMediaNotes: string[] = [];

          for (const item of parsedMediaItems) {
            if (item.kind === 'image' && item.fullUrl && isAiVisionSafeImageMime(item.mimeType) && groqImages.length < 2) {
              groqImages.push(item.fullUrl);
            } else if (item.kind === 'video') {
              for (const frame of item.fallbackImages) {
                if (groqImages.length < 2 && isAiVisionSafeImageMime(frame.mimeType)) {
                  groqImages.push(frame.fullUrl);
                }
              }
            } else if (item.kind === 'audio' && item.data) {
              const transcript = await transcribeAudioWithGroq(item.mimeType, item.data);
              if (transcript) {
                audioTranscripts.push(`[AUDIO "${item.name}" TRANSCRITO]: ${transcript}`);
              } else {
                unparsedMediaNotes.push(
                  `El usuario adjuntó el audio "${item.name}", pero no pudo transcribirse automáticamente.`
                );
              }
            } else if (item.kind === 'document' && !item.textContent) {
              unparsedMediaNotes.push(
                `El usuario adjuntó el documento PDF "${item.name}". Si necesitas leer su contenido binario exacto y no está en texto, indícale amablemente que puede copiar el texto o abrir un ticket con soporte.`
              );
            }
          }

          const buildGroqMessages = (imagesToAttach: string[]): GroqMessage[] => {
            const msgs: GroqMessage[] = [{ role: 'system', content: baseRules }];
            if (Array.isArray(history)) {
              for (const h of history.slice(-6)) {
                if (
                  (h?.role === 'user' || h?.role === 'assistant' || h?.role === 'model') &&
                  typeof h.text === 'string' &&
                  h.text.trim()
                ) {
                  msgs.push({
                    role: h.role === 'user' ? 'user' : 'assistant',
                    content: h.text.trim().slice(0, 400),
                  });
                }
              }
            }

            const groqGroundedText = `${safeHistory ? `Historial reciente:\n${safeHistory}\n\n` : ''}${
              groundedData
                ? `DATOS REALES EN VIVO DE FIRESTORE (${FIRESTORE_DATABASE_ID}):\n${groundedData}\n\n`
                : ''
            }${textDocsNotes ? `${textDocsNotes}\n\n` : ''}${
              audioTranscripts.length > 0 ? `${audioTranscripts.join('\n')}\n\n` : ''
            }${unparsedMediaNotes.length > 0 ? `${unparsedMediaNotes.join('\n')}\n\n` : ''}Contexto del usuario: ${ctxLines}\n${
              imagesToAttach.length > 0
                ? 'IMPORTANTE: Analiza los medios adjuntos del usuario junto con los datos de Firestore.\n'
                : ''
            }Solicitud actual: ${effectiveMessage}`;

            if (imagesToAttach.length > 0) {
              msgs.push({
                role: 'user',
                content: [
                  {
                    type: 'text',
                    text: groqGroundedText,
                  },
                  ...imagesToAttach.map((imgUrl) => ({
                    type: 'image_url' as const,
                    image_url: { url: imgUrl },
                  })),
                ],
              });
            } else {
              msgs.push({
                role: 'user',
                content: groqGroundedText,
              });
            }
            return msgs;
          };

          let rawReply = '';
          if (groqImages.length > 0) {
            try {
              rawReply = await callGroqChat({
                model: 'meta-llama/llama-4-scout-17b-16e-instruct',
                jsonMode: false,
                messages: buildGroqMessages(groqImages),
                maxTokens: 900,
                timeoutMs: 18000,
              });
            } catch (visionErr) {
              providerErrors.push(
                `groq_vision: ${sanitizeAiErrorMessage(visionErr instanceof Error ? visionErr.message : String(visionErr))}`
              );
              rawReply = await callGroqChat({
                model: 'llama-3.3-70b-versatile',
                jsonMode: false,
                messages: buildGroqMessages([]),
                maxTokens: 900,
                timeoutMs: 12000,
              });
            }
          } else {
            rawReply = await callGroqChat({
              model: 'llama-3.3-70b-versatile',
              jsonMode: false,
              messages: buildGroqMessages([]),
              maxTokens: 900,
              timeoutMs: 12000,
            });
          }

          if (rawReply) {
            res.json({
              reply: rawReply,
              mode: groqImages.length > 0 || audioTranscripts.length > 0 ? 'vision' : isAdminUser ? 'admin' : 'text',
              isAdminMode: isAdminUser,
              provider: 'groq',
              dbGrounded: grounded.stats,
            });
            return;
          }
          providerErrors.push('groq: EMPTY_RESPONSE');
        } else if (provider === 'gemini') {
          const geminiMediaParts: GeminiInputPart[] = [];
          for (const item of parsedMediaItems) {
            if (item.kind === 'image' && item.data && isAiVisionSafeImageMime(item.mimeType) && geminiMediaParts.length < 4) {
              geminiMediaParts.push({ inlineData: { mimeType: item.mimeType, data: item.data } });
            } else if (item.kind === 'audio' && item.data && geminiMediaParts.length < 4) {
              geminiMediaParts.push({ inlineData: { mimeType: item.mimeType, data: item.data } });
            } else if (item.kind === 'document' && item.data && item.mimeType === 'application/pdf' && geminiMediaParts.length < 4) {
              geminiMediaParts.push({ inlineData: { mimeType: 'application/pdf', data: item.data } });
            } else if (item.kind === 'video') {
              if (item.data && geminiMediaParts.length < 4) {
                geminiMediaParts.push({ inlineData: { mimeType: item.mimeType, data: item.data } });
              } else {
                for (const frame of item.fallbackImages) {
                  if (geminiMediaParts.length < 4 && isAiVisionSafeImageMime(frame.mimeType)) {
                    geminiMediaParts.push({ inlineData: { mimeType: frame.mimeType, data: frame.data } });
                  }
                }
              }
            }
          }

          const geminiGroundedPrompt = `${
            groundedData
              ? `DATOS REALES EN VIVO DE FIRESTORE (${FIRESTORE_DATABASE_ID}):\n${groundedData}\n\n`
              : ''
          }${textDocsNotes ? `${textDocsNotes}\n\n` : ''}Contexto del usuario: ${ctxLines}\n${
            geminiMediaParts.length > 0
              ? 'IMPORTANTE: Analiza los medios adjuntos del usuario junto con los datos de Firestore.\n'
              : ''
          }Solicitud actual: ${effectiveMessage}`;

          const geminiTurns: GeminiContentTurn[] = [];
          if (Array.isArray(history)) {
            for (const h of history.slice(-6)) {
              if (
                (h?.role === 'user' || h?.role === 'assistant' || h?.role === 'model') &&
                typeof h.text === 'string' &&
                h.text.trim()
              ) {
                geminiTurns.push({
                  role: h.role === 'user' ? 'user' : 'model',
                  parts: [{ text: h.text.trim().slice(0, 400) }],
                });
              }
            }
          }
          geminiTurns.push({
            role: 'user',
            parts: [{ text: geminiGroundedPrompt }, ...geminiMediaParts],
          });

          const rawReply = await callGeminiChat({
            systemInstruction: baseRules,
            contents: geminiTurns,
            jsonMode: false,
            timeoutMs: geminiMediaParts.length > 0 ? 22000 : 15000,
          });

          if (rawReply) {
            res.json({
              reply: rawReply,
              mode: geminiMediaParts.length > 0 ? 'vision' : isAdminUser ? 'admin' : 'text',
              isAdminMode: isAdminUser,
              provider: 'gemini',
              dbGrounded: grounded.stats,
            });
            return;
          }
          providerErrors.push('gemini: EMPTY_RESPONSE');
        } else {
          const compatImages: string[] = [];
          const compatVisionCapable =
            EXTRA_OPENAI_COMPAT_CONFIG[provider].visionModels.length > 0;
          if (compatVisionCapable) {
            for (const item of parsedMediaItems) {
              if (
                item.kind === 'image' &&
                item.fullUrl &&
                isAiVisionSafeImageMime(item.mimeType) &&
                compatImages.length < 2
              ) {
                compatImages.push(item.fullUrl);
              } else if (item.kind === 'video') {
                for (const frame of item.fallbackImages) {
                  if (compatImages.length < 2 && isAiVisionSafeImageMime(frame.mimeType)) {
                    compatImages.push(frame.fullUrl);
                  }
                }
              }
            }
          }

          const compatMessages: GroqMessage[] = [{ role: 'system', content: baseRules }];
          if (Array.isArray(history)) {
            for (const h of history.slice(-6)) {
              if (
                (h?.role === 'user' || h?.role === 'assistant' || h?.role === 'model') &&
                typeof h.text === 'string' &&
                h.text.trim()
              ) {
                compatMessages.push({
                  role: h.role === 'user' ? 'user' : 'assistant',
                  content: h.text.trim().slice(0, 400),
                });
              }
            }
          }
          const compatGroundedText = `${safeHistory ? `Historial reciente:\n${safeHistory}\n\n` : ''}${
            groundedData
              ? `DATOS REALES EN VIVO DE FIRESTORE (${FIRESTORE_DATABASE_ID}):\n${groundedData}\n\n`
              : ''
          }${textDocsNotes ? `${textDocsNotes}\n\n` : ''}Contexto del usuario: ${ctxLines}\n${
            compatImages.length > 0
              ? 'IMPORTANTE: Analiza los medios adjuntos del usuario junto con los datos de Firestore.\n'
              : ''
          }Solicitud actual: ${effectiveMessage}`;

          if (compatImages.length > 0) {
            compatMessages.push({
              role: 'user',
              content: [
                { type: 'text', text: compatGroundedText },
                ...compatImages.map((imgUrl) => ({
                  type: 'image_url' as const,
                  image_url: { url: imgUrl },
                })),
              ],
            });
          } else {
            compatMessages.push({ role: 'user', content: compatGroundedText });
          }

          const rawReply = await callOpenAiCompatibleProviderChat(provider, {
            messages: compatMessages,
            jsonMode: false,
            maxTokens: 900,
            timeoutMs: compatImages.length > 0 ? 18000 : 14000,
          });
          if (rawReply) {
            res.json({
              reply: rawReply,
              mode: compatImages.length > 0 ? 'vision' : isAdminUser ? 'admin' : 'text',
              isAdminMode: isAdminUser,
              provider,
              dbGrounded: grounded.stats,
            });
            return;
          }
          providerErrors.push(`${provider}: EMPTY_RESPONSE`);
        }
      } catch (err) {
        const msg = sanitizeAiErrorMessage(err instanceof Error ? err.message : String(err));
        providerErrors.push(`${provider}: ${msg}`);
      }
    }

    const combinedErr = providerErrors.join(' | ');
    console.error('Error en /api/help-ai (multi-proveedor):', combinedErr);
    const isRateLimited = /429|RESOURCE_EXHAUSTED|quota|rate/i.test(combinedErr);
    const isAuthProblem =
      /401|403|GROQ_AUTH|key_status_401|key_status_403|API_KEY_INVALID|_AUTH_401|_AUTH_403/i.test(combinedErr);
    const dbNote = grounded.stats.connected
      ? `Base de datos Firestore conectada (${grounded.stats.storesCount} tiendas).`
      : 'Base de datos Firestore lista.';
    res.status(isRateLimited ? 429 : 502).json({
      error: isRateLimited
        ? `Los proveedores de IA alcanzaron temporalmente su límite de consultas. ${dbNote} Espera unos segundos e intenta de nuevo.`
        : isAuthProblem
          ? `Las claves de IA configuradas en el servidor fueron rechazadas. Verifica tus claves activas en Consola Admin → API Keys o Settings > Secrets. ${dbNote}`
          : `No se pudo obtener respuesta de ningún proveedor de IA configurado en este momento. ${dbNote}`,
      detail: sanitizeAiErrorMessage(combinedErr),
      dbGrounded: grounded.stats,
    });
  });

  const UNSAFE_PRODUCT_RE =
    /\b(nsfw|porn|porno|pornograf[ií]a|desnud[oa]s?|nude|naked|er[oó]tic[oa]|sex(o|ual|shop|toy)?|vibrador|dildo|xxx|hentai|escort|prostituc|onlyfans|gore|cad[aá]ver|decapit|mutila|asesinat|violencia\s+extrema|arma(s)?\s+de\s+fuego|pistola|rev[oó]lver|rifle|munici[oó]n|escopeta|explosiv|dinamita|granada|droga(s)?|coca[ií]na|marihuana|cannabis|hero[ií]na|metanfetamina|fentanilo|suicid|autolesi[oó]n|terroris|racis|naz[ií]|pedofil|menor(es)?\s+sexy|tarjetas?\s+clonad|billetes?\s+fals)\b/i;

  const moderateRateLimit = new Map<string, { count: number; resetAt: number }>();

  async function loadImageBase64ForVision(rawImageUrl: string): Promise<{
    part: { mimeType: string; data: string } | null;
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
        part: { mimeType: parsedData.mimeType, data: parsedData.data },
        isSvgPlaceholder: false,
        note: 'Imagen adjuntada directamente desde el dispositivo del usuario.',
      };
    }

    // Safely support local static assets in public/ (e.g. ./assets/... or /assets/...)
    if (rawImageUrl.startsWith('./assets/') || rawImageUrl.startsWith('/assets/')) {
      try {
        const publicDir = path.resolve(__dirname, 'public');
        const relPath = rawImageUrl.replace(/^\.?\//, '').split('?')[0];
        const resolvedPath = path.resolve(publicDir, relPath);
        if (resolvedPath.startsWith(publicDir + path.sep) && fs.existsSync(resolvedPath)) {
          const stat = fs.statSync(resolvedPath);
          if (stat.isFile() && stat.size > 0 && stat.size <= 4 * 1024 * 1024) {
            const ext = path.extname(resolvedPath).toLowerCase();
            const mimeMap: Record<string, string> = {
              '.jpg': 'image/jpeg',
              '.jpeg': 'image/jpeg',
              '.png': 'image/png',
              '.webp': 'image/webp',
              '.gif': 'image/gif',
              '.avif': 'image/avif',
              '.bmp': 'image/bmp',
            };
            const mimeType = mimeMap[ext];
            if (mimeType) {
              const buf = fs.readFileSync(resolvedPath);
              return {
                part: { mimeType, data: buf.toString('base64') },
                isSvgPlaceholder: false,
                note: 'Recurso gráfico local inspeccionado visualmente.',
              };
            }
          }
        }
      } catch {
        // fallback below
      }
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
          Accept: 'image/jpeg,image/png,image/webp,image/gif,image/avif,*/*;q=0.8',
        },
        signal: AbortSignal.timeout(5500),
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
      if (!['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/gif', 'image/avif', 'image/bmp', 'image/heic', 'image/heif'].includes(rawCt)) {
        return {
          part: null,
          isSvgPlaceholder: false,
          note: `Tipo de imagen no compatible para visión (${rawCt}).`,
        };
      }
      const buf = Buffer.from(await upstream.arrayBuffer());
      if (buf.length === 0 || buf.length > 4.5 * 1024 * 1024) {
        return {
          part: null,
          isSvgPlaceholder: false,
          note: 'Tamaño de imagen externa fuera de rango.',
        };
      }
      return {
        part: {
          mimeType: rawCt === 'image/jpg' ? 'image/jpeg' : rawCt,
          data: buf.toString('base64'),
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
        error: 'Has realizado demasiadas solicitudes seguidas. Espera un minuto antes de volver a intentar.',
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
    };

    const cleanTitle = typeof body.title === 'string' ? body.title.trim().slice(0, 120) : '';
    const cleanDescription =
      typeof body.description === 'string' ? body.description.trim().slice(0, 500) : '';
    const cleanCategory =
      typeof body.category === 'string' ? body.category.trim().slice(0, 60) : '';
    const cleanSubcategory =
      typeof body.subcategory === 'string' ? body.subcategory.trim().slice(0, 80) : '';

    if (cleanTitle.length < 2) {
      res.status(400).json({ error: 'Indica el título del producto (mínimo 2 caracteres).' });
      return;
    }
    if (cleanDescription.length < 5) {
      res.status(400).json({
        error: 'Indica una descripción del producto (mínimo 5 caracteres).',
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
          'Publicación bloqueada: el título, categoría o descripción contiene términos prohibidos en AlExpressVE.',
        suggestions: [
          'Usa un título y descripción comerciales claros y aptos para todo público.',
          'No se permiten artículos sexuales/NSFW, armas, explosivos, drogas ilegales, violencia ni productos ilícitos.',
        ],
        evaluatedWithAi: false,
      });
      return;
    }

    // La IA no verifica productos; la moderación sensible recae en el equipo de Administración.
    res.json({
      approved: true,
      titleApt: true,
      descriptionApt: true,
      imageApt: true,
      reason: 'Formato del producto válido. La supervisión de catálogo corresponde a los administradores.',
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
        error: 'Demasiados intentos seguidos de envío. Espera un minuto e inténtalo nuevamente.',
      });
      return;
    } else {
      bucket.count += 1;
    }

    const body = req.body as {
      docType?: DocType;
      cedulaImage?: string;
      rifImage?: string;
      faceFrames?: string[];
      instructions?: string[];
    };

    const docType: DocType = body.docType === 'RIF' ? 'RIF' : 'CEDULA';
    const cedulaImage = typeof body.cedulaImage === 'string' ? body.cedulaImage.trim() : '';
    const rifImage = typeof body.rifImage === 'string' ? body.rifImage.trim() : '';
    const faceFrames = Array.isArray(body.faceFrames)
      ? body.faceFrames.filter((f): f is string => typeof f === 'string' && /^data:image\/(jpeg|jpg|png|webp);base64,/i.test(f)).slice(0, 4)
      : [];
    const instructions = Array.isArray(body.instructions)
      ? body.instructions.map((s) => String(s).trim().slice(0, 120)).filter(Boolean).slice(0, 5)
      : [];

    const parsedCedula = parseFlexibleImageDataUrl(cedulaImage);
    if (!parsedCedula) {
      res.status(400).json({
        verified: false,
        error: 'Debes adjuntar una imagen nítida de tu Cédula de Identidad.',
      });
      return;
    }

    const parsedRif = rifImage ? parseFlexibleImageDataUrl(rifImage) : null;
    if (docType === 'RIF' && !parsedRif) {
      res.status(400).json({
        verified: false,
        error: 'Como tu cuenta está registrada con RIF, debes adjuntar también la imagen del comprobante RIF.',
      });
      return;
    }

    const parsedFrames = faceFrames.map(parseFlexibleImageDataUrl).filter((x): x is NonNullable<typeof x> => Boolean(x));
    if (parsedFrames.length < 2) {
      res.status(400).json({
        verified: false,
        error: 'Completa la videollamada guiada con la cámara para capturar al menos 2 cuadros faciales.',
      });
      return;
    }

    // La IA nunca verifica identidades: se remite directamente a los administradores humanos.
    res.json({
      verified: false,
      requiresHumanReview: true,
      provider: 'human_admin_review',
      aiUnavailable: false,
      cedulaOk: true,
      rifOk: true,
      faceVideoOk: true,
      instructionsFollowed: instructions.length > 0,
      summary: 'Recaudos recibidos · Pendiente de verificación exclusiva por Administración.',
      reason:
        'Tus documentos y capturas faciales fueron recibidos correctamente y enviados a la Consola de Administración para verificación manual por un administrador.',
      checklist: {
        cedulaMatch: true,
        rifMatch: true,
        livenessMatch: true,
      },
    });
  });

  // Human Admin Buyer KYC Verification (AI never verifies identity)
  app.get('/api/kyc/provider-status', (_req, res) => {
    res.json({
      configured: false,
      providerName: null,
      mode: 'human_admin_review',
      missingCredentials: [],
    });
  });

  app.post('/api/kyc/verify-buyer', requireFirebaseAuth, async (req: FirebaseAuthRequest, res) => {
    const body = req.body as {
      fullName?: string;
      cedula?: string;
      birthDate?: string;
      biometricConsentAccepted?: boolean;
      cedulaImage?: string;
      faceFrames?: string[];
      instructions?: string[];
    };

    if (!body.biometricConsentAccepted) {
      res.status(400).json({
        verified: false,
        error: 'Debes aceptar explícitamente el consentimiento de tratamiento de datos biométricos antes de iniciar.',
      });
      return;
    }

    if (!body.birthDate || !isAdult18Plus(body.birthDate)) {
      res.status(403).json({
        verified: false,
        error: 'Debes ser mayor de 18 años para verificar tu identidad en AlExpressVE.',
      });
      return;
    }

    const parsedCedula = parseFlexibleImageDataUrl(String(body.cedulaImage || ''));
    if (!parsedCedula) {
      res.status(400).json({
        verified: false,
        error: 'Adjunta una fotografía nítida de tu Cédula de Identidad venezolana.',
      });
      return;
    }

    const faceFrames = Array.isArray(body.faceFrames)
      ? body.faceFrames
          .map((f) => parseFlexibleImageDataUrl(String(f || '')))
          .filter((x): x is NonNullable<typeof x> => Boolean(x))
          .slice(0, 4)
      : [];

    if (faceFrames.length < 2) {
      res.status(400).json({
        verified: false,
        error: 'Completa la videollamada guiada capturando al menos 2 cuadros faciales siguiendo los movimientos solicitados.',
      });
      return;
    }

    const instructions = Array.isArray(body.instructions)
      ? body.instructions.map((s) => String(s).trim().slice(0, 120)).filter(Boolean).slice(0, 5)
      : [];

    // La IA nunca verifica identidades ni biometría; todo pasa exclusivamente a los administradores humanos.
    res.json({
      verified: false,
      requiresHumanReview: true,
      aiEvaluated: false,
      provider: 'human_admin_review',
      cedulaOk: true,
      rifOk: true,
      faceVideoOk: true,
      instructionsFollowed: instructions.length > 0,
      summary: 'Recaudos recibidos · En cola de verificación manual por Administración',
      reason:
        'Tu fotografía de cédula y capturas faciales se enviaron a la Consola de Administración. Un administrador humano verificará tu identidad.',
      checklist: {
        cedulaMatch: true,
        rifMatch: true,
        livenessMatch: true,
      },
    });
  });

  app.post('/api/kyc/webhook', (req, res) => {
    const secret = (process.env.KYC_WEBHOOK_SECRET || '').trim();
    const sig = String(req.headers['x-kyc-signature'] || '');
    if (!secret) {
      res.status(503).json({ error: 'KYC_WEBHOOK_SECRET no configurado.' });
      return;
    }
    const computed = crypto
      .createHmac('sha256', secret)
      .update(JSON.stringify(req.body || {}))
      .digest('hex');
    if (sig.length !== computed.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(computed))) {
      res.status(401).json({ error: 'Firma webhook KYC inválida.' });
      return;
    }
    res.json({ received: true });
  });

  const identifierRateLimit = new Map<string, { count: number; resetAt: number }>();

  // Zero-PII buyer identifier check (email or VE phone) for welcome screen routing
  app.post('/api/buyers/check-identifier', async (req, res) => {
    const ipKey = req.ip || 'unknown';
    const now = Date.now();
    const idBucket = identifierRateLimit.get(ipKey);
    if (idBucket && idBucket.resetAt > now) {
      if (idBucket.count >= 25) {
        res.status(429).json({ error: 'Demasiadas consultas seguidas. Espera un minuto.' });
        return;
      }
      idBucket.count += 1;
    } else {
      identifierRateLimit.set(ipKey, { count: 1, resetAt: now + 60_000 });
    }

    const raw = typeof req.body?.identifier === 'string' ? req.body.identifier : '';
    const parsed = normalizeBuyerIdentifier(raw);
    if (!parsed) {
      res.status(400).json({
        error: 'Ingresa un correo electrónico o número de teléfono venezolano válido.',
      });
      return;
    }

    const digest = crypto.createHash('sha256').update(parsed.normalized, 'utf8').digest('hex');
    const hashId = `${parsed.kind}_${digest}`;
    const docUrl = `https://firestore.googleapis.com/v1/projects/${FIREBASE_PROJECT_ID}/databases/${FIRESTORE_DATABASE_ID}/documents/identificadores_compradores/${hashId}`;

    try {
      const fsResp = await fetch(docUrl, { signal: AbortSignal.timeout(2500) });
      if (fsResp.ok) {
        const docJson = (await fsResp.json()) as { fields?: { existe?: { booleanValue?: boolean } } };
        if (docJson.fields?.existe?.booleanValue === true) {
          res.json({
            exists: true,
            kind: parsed.kind,
            normalized: parsed.normalized,
            source: 'firestore_index',
          });
          return;
        }
      }
    } catch {
      // Fallback below
    }

    if (parsed.kind === 'email' && FIREBASE_WEB_API_KEY) {
      try {
        const authResp = await fetch(
          `https://identitytoolkit.googleapis.com/v1/accounts:createAuthUri?key=${encodeURIComponent(FIREBASE_WEB_API_KEY)}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              identifier: parsed.normalized,
              continueUri: 'https://marketplaceomnicanal.firebaseapp.com',
            }),
            signal: AbortSignal.timeout(2500),
          }
        );
        if (authResp.ok) {
          const authJson = (await authResp.json()) as { registered?: boolean };
          if (authJson.registered === true) {
            res.json({
              exists: true,
              kind: 'email',
              normalized: parsed.normalized,
              source: 'firebase_auth',
            });
            return;
          }
        }
      } catch {
        // Fallback smoothly
      }
    }

    res.json({
      exists: false,
      kind: parsed.kind,
      normalized: parsed.normalized,
      source: 'none',
    });
  });

  // Server-side financial checkout calculator (20% products only, 80% store, 0% delivery commission)
  // Also verifies each store in Firestore has delivery active (cannot buy from no-delivery stores)
  app.post('/api/orders/validate-checkout', requireFirebaseAuth, async (req: FirebaseAuthRequest, res) => {
    const body = req.body as {
      groups?: Array<{
        merchantId?: string;
        storeSlug?: string;
        productsSubtotalUsd?: number;
        deliveryCostUsd?: number;
      }>;
    };
    if (!Array.isArray(body.groups) || body.groups.length === 0 || body.groups.length > 25) {
      res.status(400).json({ error: 'El carrito no contiene tiendas válidas.' });
      return;
    }
    for (const g of body.groups) {
      const sub = Number(g?.productsSubtotalUsd);
      const del = Number(g?.deliveryCostUsd ?? 0);
      if (
        typeof g?.merchantId !== 'string' ||
        !g.merchantId.trim() ||
        g.merchantId.length > 128 ||
        !Number.isFinite(sub) ||
        sub <= 0 ||
        sub > 100000 ||
        !Number.isFinite(del) ||
        del < 0 ||
        del > 5000
      ) {
        res.status(400).json({ error: 'Montos o identificadores de tienda inválidos en el checkout.' });
        return;
      }
    }

    const baseUrl = `https://firestore.googleapis.com/v1/projects/${FIREBASE_PROJECT_ID}/databases/${FIRESTORE_DATABASE_ID}/documents`;
    const authHeader = req.headers.authorization || '';
    const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const fsHeaders: Record<string, string> = bearerToken ? { Authorization: `Bearer ${bearerToken}` } : {};

    try {
      for (const g of body.groups) {
        const merchantId = String(g.merchantId || '').trim();
        const rawSlug = typeof g.storeSlug === 'string' ? g.storeSlug.trim().toLowerCase() : '';
        let storeFields: Record<string, any> | null = null;

        if (rawSlug && /^[a-z0-9-]+$/.test(rawSlug)) {
          const storeResp = await fetch(`${baseUrl}/tiendas_publicas/${rawSlug}`, {
            headers: fsHeaders,
            signal: AbortSignal.timeout(3500),
          });
          if (storeResp.ok) {
            const storeDoc = (await storeResp.json()) as { fields?: Record<string, any> };
            if (storeDoc.fields && storeDoc.fields.vendedor_uid?.stringValue === merchantId) {
              storeFields = storeDoc.fields;
            }
          }
        }

        if (!storeFields) {
          const queryResp = await fetch(`${baseUrl}:runQuery`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...fsHeaders,
            },
            body: JSON.stringify({
              structuredQuery: {
                from: [{ collectionId: 'tiendas_publicas' }],
                where: {
                  fieldFilter: {
                    field: { fieldPath: 'vendedor_uid' },
                    op: 'EQUAL',
                    value: { stringValue: merchantId },
                  },
                },
                limit: 1,
              },
            }),
            signal: AbortSignal.timeout(3500),
          });
          if (queryResp.ok) {
            const rows = (await queryResp.json()) as Array<{ document?: { fields?: Record<string, any> } }>;
            storeFields = rows.find((r) => r.document?.fields)?.document?.fields || null;
          }
        }

        if (!storeFields) {
          res.status(400).json({ error: 'Una de las tiendas del carrito no está publicada o no existe.' });
          return;
        }
        if (storeFields.cuenta_suspendida?.booleanValue === true) {
          const name = storeFields.nombre_tienda?.stringValue || 'Una tienda';
          res.status(400).json({ error: `"${name}" se encuentra suspendida temporalmente.` });
          return;
        }
        const deliveryEnabled = storeFields.delivery_habilitado?.booleanValue === true;
        const deliveryMode = storeFields.delivery_modo?.stringValue || '';
        if (!deliveryEnabled || deliveryMode === 'disabled') {
          const name = storeFields.nombre_tienda?.stringValue || 'Una tienda';
          res.status(400).json({
            error: `"${name}" no tiene delivery activo. Solo se permite observar su catálogo y calificar.`,
          });
          return;
        }
      }
    } catch (err) {
      console.warn('Error validando delivery en tiendas_publicas:', err);
    }

    const rateInfo = await fetchExchangeRate(false);
    const computed = body.groups.map((g) => {
      const split = calculateSubOrderFinancials(
        Number(g.productsSubtotalUsd),
        Number(g.deliveryCostUsd || 0),
        rateInfo.rate
      );
      return {
        merchantId: String(g.merchantId || '').trim(),
        ...split,
      };
    });
    const grandTotalUsd = round2(computed.reduce((acc, g) => acc + g.totalChargeUsd, 0));
    const grandTotalVes = rateInfo.rate > 0 ? round2(grandTotalUsd * rateInfo.rate) : 0;
    res.json({
      exchangeRate: rateInfo.rate,
      rateSource: rateInfo.source,
      groups: computed,
      grandTotalUsd,
      grandTotalVes,
    });
  });

  // Realistic human-support wait-time estimate based on active admin count & queue
  app.get('/api/support/wait-estimate', async (req, res) => {
    const authHeader = req.headers.authorization || '';
    const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const baseUrl = `https://firestore.googleapis.com/v1/projects/${FIREBASE_PROJECT_ID}/databases/${FIRESTORE_DATABASE_ID}/documents`;
    const headers: Record<string, string> = bearerToken ? { Authorization: `Bearer ${bearerToken}` } : {};

    let onlineAdminsCount = 0;
    let queueCount = 0;

    try {
      const statusResp = await fetch(`${baseUrl}/configuracion_alexpress/soporte_estado`, {
        ...(bearerToken ? { headers } : {}),
        signal: AbortSignal.timeout(2500),
      });
      if (statusResp.ok) {
        const sJson = (await statusResp.json()) as {
          fields?: {
            admins_en_linea?: { integerValue?: string | number };
            ultimo_ping_iso?: { stringValue?: string };
          };
        };
        const lastPingMs = Date.parse(sJson.fields?.ultimo_ping_iso?.stringValue || '');
        if (Number.isFinite(lastPingMs) && Date.now() - lastPingMs <= 15 * 60 * 1000) {
          onlineAdminsCount = Math.max(0, Number(sJson.fields?.admins_en_linea?.integerValue || 0));
        }
      }
    } catch {
      // Fallback smoothly
    }

    if (bearerToken && onlineAdminsCount === 0) {
      try {
        const [adminsResp, chatsResp] = await Promise.all([
          fetch(`${baseUrl}/admins_alexpress?pageSize=20`, { headers, signal: AbortSignal.timeout(2500) }),
          fetch(`${baseUrl}/soporte_chats?pageSize=30`, { headers, signal: AbortSignal.timeout(2500) }),
        ]);
        if (adminsResp.ok) {
          const aJson = (await adminsResp.json()) as { documents?: Array<{ fields?: Record<string, any> }> };
          const cutoff = Date.now() - 15 * 60 * 1000;
          onlineAdminsCount = (aJson.documents || []).filter((d) => {
            const active = d.fields?.activo?.booleanValue === true;
            const ping = Date.parse(d.fields?.ultimo_ping_at?.stringValue || '');
            return active && Number.isFinite(ping) && ping >= cutoff;
          }).length;
        }
        if (chatsResp.ok) {
          const cJson = (await chatsResp.json()) as { documents?: Array<{ fields?: Record<string, any> }> };
          queueCount = (cJson.documents || []).filter(
            (d) => d.fields?.estado?.stringValue === 'waiting_admin'
          ).length;
        }
      } catch {
        // Fallback smoothly
      }
    }

    const effectiveAdmins = Math.max(1, onlineAdminsCount);
    const estimatedWaitMinutes = Math.min(45, Math.max(5, Math.round(10 + (queueCount / effectiveAdmins) * 4)));
    res.json({
      onlineAdminsCount,
      queueCount,
      estimatedWaitMinutes,
      note:
        onlineAdminsCount > 0
          ? `${onlineAdminsCount} administrador(es) en línea · Espera estimada: ~${estimatedWaitMinutes} min.`
          : 'Sin administradores activos en línea en este instante. Tiempo referencial ~10 min o abre un ticket de soporte.',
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

      const groqSuggestPromise = (async () => {
        let suggestedList: { title: string; subtitle: string; url: string }[] = [];
        const localAi = await getEffectiveLocalAiState();
        const suggestSystem =
          'Sugiere variantes comerciales reales de productos en Venezuela. Responde JSON {"items":[{"title":"...","subtitle":"..."}]}.';
        const suggestPrompt = `Lista 6 variantes o presentaciones comerciales reales en Venezuela para "${cleanQuery}".`;
        for (const provider of getProviderOrder(localAi.activePrimary)) {
          try {
            if (provider === 'ia_local') {
              suggestedList = runLocalAiProductSuggest(cleanQuery);
              if (suggestedList.length > 0) break;
              continue;
            }
            let raw = '';
            if (provider === 'groq') {
              raw = await callGroqChat({
                model: 'llama-3.3-70b-versatile',
                jsonMode: true,
                timeoutMs: 4500,
                messages: [
                  { role: 'system', content: suggestSystem },
                  { role: 'user', content: suggestPrompt },
                ],
              });
            } else if (provider === 'gemini') {
              raw = await callGeminiChat({
                systemInstruction: suggestSystem,
                contents: suggestPrompt,
                jsonMode: true,
                timeoutMs: 5500,
              });
            } else {
              raw = await callOpenAiCompatibleProviderChat(provider, {
                messages: [
                  { role: 'system', content: suggestSystem },
                  { role: 'user', content: suggestPrompt },
                ],
                jsonMode: true,
                timeoutMs: 5500,
              });
            }
            const parsed = parseJsonFromAiText<{ items?: Array<{ title?: string; subtitle?: string }> }>(raw);
            suggestedList = (parsed?.items || [])
              .filter((i) => i?.title)
              .map((i) => ({
                title: String(i.title).slice(0, 90),
                subtitle: String(i.subtitle || cleanQuery).slice(0, 60),
                url: '',
              }));
            if (suggestedList.length > 0) break;
          } catch {
            // Cascade to next AI provider
          }
        }
        return { candidates: [] as { title: string; subtitle: string; url: string }[], parsedList: suggestedList };
      })();

      const webImageSearchPromise = (async () => {
        const results: { title: string; subtitle: string; imageUrl: string; sourceUrl: string; sourceHost: string }[] = [];
        const browserUa =
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
        const isJunkImage = (url: string) =>
          /favicon|logo|sprite|placeholder|1x1|\.svg(\?|$)/i.test(url);

        await Promise.allSettled([
          // 1. DuckDuckGo Images (fast, real commercial product photography)
          (async () => {
            const pageResp = await fetch(
              `https://duckduckgo.com/?q=${encodeURIComponent(cleanQuery)}&iax=images&ia=images`,
              {
                headers: {
                  'User-Agent': browserUa,
                  'Accept-Language': 'es-VE,es;q=0.9,en;q=0.8',
                },
                signal: AbortSignal.timeout(3500),
              }
            );
            if (!pageResp.ok) return;
            const html = await pageResp.text();
            const vqdMatch =
              html.match(/vqd=['"]([^'"]+)['"]/) ||
              html.match(/vqd=([0-9-]+)&/);
            if (!vqdMatch?.[1]) return;
            const apiResp = await fetch(
              `https://duckduckgo.com/i.js?l=ve-es&o=json&q=${encodeURIComponent(
                cleanQuery
              )}&vqd=${encodeURIComponent(vqdMatch[1])}&f=,,,&p=1`,
              {
                headers: {
                  'User-Agent': browserUa,
                  Referer: 'https://duckduckgo.com/',
                  Accept: 'application/json',
                },
                signal: AbortSignal.timeout(3800),
              }
            );
            if (!apiResp.ok) return;
            const json = (await apiResp.json()) as {
              results?: Array<{
                title?: string;
                image?: string;
                thumbnail?: string;
                url?: string;
                width?: number;
                height?: number;
              }>;
            };
            for (const item of json.results || []) {
              if (results.length >= 16) break;
              const img = item.image || item.thumbnail || '';
              if (!/^https?:\/\//i.test(img) || isJunkImage(img)) continue;
              if (item.width && item.width < 120) continue;
              const sourceUrl =
                item.url && /^https?:\/\//i.test(item.url) ? item.url : 'https://duckduckgo.com';
              let sourceHost = 'web';
              try {
                sourceHost = new URL(sourceUrl).hostname.replace(/^www\./, '');
              } catch {
                // ignore
              }
              results.push({
                title: (item.title || cleanQuery).slice(0, 85),
                subtitle: `Imagen comercial · ${sourceHost}`.slice(0, 55),
                imageUrl: img,
                sourceUrl,
                sourceHost,
              });
            }
          })(),
          // 2. Bing Images fallback
          (async () => {
            const r = await fetch(
              `https://www.bing.com/images/search?q=${encodeURIComponent(cleanQuery)}&first=1&FORM=HDRSC3`,
              {
                headers: {
                  'User-Agent': browserUa,
                  'Accept-Language': 'es-VE,es;q=0.9',
                },
                signal: AbortSignal.timeout(3800),
              }
            );
            if (!r.ok) return;
            const html = await r.text();
            const matches = html.matchAll(/murl&quot;:&quot;(https?:\/\/[^&"]+)&quot;/g);
            let count = 0;
            for (const m of matches) {
              if (count >= 10) break;
              const rawImg = (m[1] || '').replace(/\\u002f/gi, '/');
              if (!/^https?:\/\//i.test(rawImg) || isJunkImage(rawImg)) continue;
              let sourceHost = 'bing.com';
              try {
                sourceHost = new URL(rawImg).hostname.replace(/^www\./, '');
              } catch {
                // ignore
              }
              results.push({
                title: cleanQuery.slice(0, 85),
                subtitle: `Catálogo web · ${sourceHost}`.slice(0, 55),
                imageUrl: rawImg,
                sourceUrl: `https://www.bing.com/images/search?q=${encodeURIComponent(cleanQuery)}`,
                sourceHost,
              });
              count++;
            }
          })(),
          // 3. Wikimedia Commons (high-availability CC product & ingredient photos)
          (async () => {
            const r = await fetch(
              `https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrnamespace=6&gsrsearch=${encodeURIComponent(
                cleanQuery
              )}&gsrlimit=6&prop=imageinfo&iiprop=url|mime&iiurlwidth=480&format=json`,
              {
                headers: { 'User-Agent': 'AlExpressVE/1.0 (https://alexpressve.app)' },
                signal: AbortSignal.timeout(3200),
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
                  sourceUrl:
                    info.descriptionurl && /^https?:\/\//i.test(info.descriptionurl)
                      ? info.descriptionurl
                      : 'https://commons.wikimedia.org',
                  sourceHost: 'commons.wikimedia.org',
                });
              }
            }
          })(),
          // 4. OpenBeautyFacts (non-blocking)
          (async () => {
            const r = await fetch(
              `https://world.openbeautyfacts.org/cgi/search.pl?search_terms=${encodeURIComponent(
                cleanQuery
              )}&search_simple=1&action=process&json=1&page_size=4`,
              { signal: AbortSignal.timeout(3000) }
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
        ]);
        return results;
      })();

      const [groqData, catalogImages] = await Promise.all([groqSuggestPromise, webImageSearchPromise]);

      const scrapedFromGoogle = await Promise.all(
        (groqData.candidates || []).slice(0, 8).map(async (c) => {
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
        catalogImages.slice(0, 18).map(async (item) => {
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

      const textCandidates = groqData.parsedList || [];
      let fallbackIdx = 0;
      while (options.length < 7) {
        const meta = textCandidates[fallbackIdx] || groqData.candidates[fallbackIdx];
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
        groundedWithGroq: getConfiguredGroqKeys().length > 0,
        groundedWithGemini: getConfiguredGeminiKeys().length > 0,
        groundedWithAi: getProviderOrder().length > 0,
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
        redirect: 'follow',
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
          Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
          Referer: `${target.origin}/`,
        },
        signal: AbortSignal.timeout(5500),
      });
      if (!upstream.ok) {
        res.status(404).send('Imagen no disponible');
        return;
      }
      const ct = upstream.headers.get('content-type') || 'image/jpeg';
      if (!ct.toLowerCase().startsWith('image/')) {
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
  const publicDir = path.resolve(__dirname, 'public');
  const isProd = process.env.NODE_ENV === 'production';

  const sendFaviconAsset = (fileName: string, contentType: string) => (_req: Request, res: Response) => {
    const candidates = [
      path.join(publicDir, fileName),
      path.join(distDir, fileName),
    ];
    const target = candidates.find((p) => fs.existsSync(p));
    if (!target) {
      res.status(404).end();
      return;
    }
    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.sendFile(target);
  };

  app.get(['/favicon.ico', '*/favicon.ico'], sendFaviconAsset('favicon.ico', 'image/x-icon'));
  app.get(['/favicon-32x32.png', '*/favicon-32x32.png'], sendFaviconAsset('favicon-32x32.png', 'image/png'));
  app.get(['/favicon-192x192.png', '*/favicon-192x192.png'], sendFaviconAsset('favicon-192x192.png', 'image/png'));
  app.get(['/apple-touch-icon.png', '*/apple-touch-icon.png'], sendFaviconAsset('apple-touch-icon.png', 'image/png'));

  if (isProd) {
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        allowedHosts: true,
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
