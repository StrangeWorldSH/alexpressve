import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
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
  DocType,
  ExchangeRateInfo,
  GoogleImageOption,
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

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = (process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '').trim();
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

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
      signal: AbortSignal.timeout(Math.min(3200, timeoutMs)),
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
        groqAuthFailedUntil.set(key, Date.now() + 30 * 60_000);
        groqCooldownUntil.set(key, Date.now() + 30 * 60_000);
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

function extractGeminiResponseText(response: {
  text?: string;
  candidates?: Array<{ content?: { parts?: Array<{ text?: string; thought?: boolean }> } }>;
}): string {
  const parts = response.candidates?.[0]?.content?.parts || [];
  const nonThoughtText = parts
    .filter((p) => !p.thought && typeof p.text === 'string')
    .map((p) => p.text || '')
    .join('')
    .trim();
  if (nonThoughtText) return nonThoughtText;

  try {
    if (typeof response.text === 'string' && response.text.trim()) {
      return response.text.trim();
    }
  } catch {
    // Fallback to joining candidate text parts below
  }
  const partsText = parts
    .map((p) => (typeof p.text === 'string' ? p.text : ''))
    .join('');
  return partsText.trim();
}

async function generateGeminiWithFallback(params: {
  contents: unknown;
  config?: Record<string, unknown>;
  timeoutMs?: number;
  label?: string;
  isMultimodal?: boolean;
}) {
  const aiClient = getGeminiClient();
  if (!aiClient) throw new Error('GEMINI_NOT_CONFIGURED');
  const timeoutMs = params.timeoutMs ?? (params.isMultimodal ? 32000 : 24000);
  const label = params.label ?? 'GEMINI';
  const baseConfig = params.config || {};

  if (Date.now() >= geminiH4CooldownUntil) {
    try {
      return await withAiTimeout(
        aiClient.models.generateContent({
          model: 'gemini-4-hydrogen',
          contents: params.contents as never,
          config: {
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
            ...baseConfig,
          },
        }),
        Math.min(timeoutMs, params.isMultimodal ? 26000 : 12000),
        `${label}_H4`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err || '');
      const isAuthInvalid = /API_KEY_INVALID|INVALID_ARGUMENT.*API key|401|403/i.test(msg);
      if (isAuthInvalid) throw err;
      geminiH4CooldownUntil = Date.now() + 90_000;
    }
  }

  const fallbackConfig = { ...baseConfig };
  delete fallbackConfig.thinkingConfig;
  return await withAiTimeout(
    aiClient.models.generateContent({
      model: 'gemini-3.1-flash-lite',
      contents: params.contents as never,
      config: fallbackConfig,
    }),
    Math.max(timeoutMs, params.isMultimodal ? 34000 : 24000),
    `${label}_LITE`
  );
}

function getProviderOrder(): Array<'gemini' | 'groq'> {
  const hasGemini = Boolean(getGeminiClient());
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

function getVisionProviderOrder(): Array<'gemini' | 'groq'> {
  const hasGemini = Boolean(getGeminiClient());
  const hasGroq = getReadyGroqKeys(true).length > 0;
  if (hasGemini && hasGroq) {
    return Date.now() < geminiCooldownUntil ? ['groq', 'gemini'] : ['gemini', 'groq'];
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

    if (getGeminiClient()) {
      try {
        const searchResp = await generateGeminiWithFallback({
          contents: `Busca registros públicos oficiales en Venezuela para el RIF "${normalized}" (o "${letter}${bodyDigits}${digitChar}"). Si encuentras exactamente la razón social asociada a ese RIF en documentos públicos, responde SOLO JSON {"found": true, "taxpayerName": "NOMBRE EXACTO"} y si no aparece con certeza responde {"found": false, "taxpayerName": null}.`,
          config: {
            tools: [{ googleSearch: {} }],
          },
          timeoutMs: 6500,
          label: 'SENIAT_GEMINI',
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
      } catch (err) {
        markGeminiError(err);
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

interface AdminFirestoreDeviceRecord {
  exists: boolean;
  uid: string;
  email: string;
  nombre: string;
  rol: 'admin' | 'super_admin';
  activo: boolean;
  authorizedDeviceId: string;
  authorizedDeviceName: string;
  authorizedDeviceUa: string;
  authorizedIp: string;
  deviceBoundAt: string;
  lastAccessIp: string;
  createdAt?: string;
}

interface PrimaryAdminLockRecord {
  exists: boolean;
  adminUid: string;
  adminEmail: string;
  adminNombre: string;
  authorizedDeviceId: string;
  authorizedDeviceName: string;
  authorizedDeviceUa: string;
  authorizedIp: string;
  deviceBoundAt: string;
  lastAccessIp: string;
  lastPingAt: string;
  createdAt?: string;
}

const PRIMARY_ADMIN_LOCK_DOC_ID = 'dispositivo_principal';

const adminDeviceMemoryFallback = new Map<
  string,
  {
    adminUid: string;
    adminEmail: string;
    adminNombre: string;
    deviceId: string;
    deviceName: string;
    userAgent: string;
    ip: string;
    boundAt: string;
  }
>();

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

async function readPrimaryAdminLockFromFirestore(
  idToken: string
): Promise<PrimaryAdminLockRecord | null> {
  const docUrl = `https://firestore.googleapis.com/v1/projects/${FIREBASE_PROJECT_ID}/databases/${FIRESTORE_DATABASE_ID}/documents/administradores/${PRIMARY_ADMIN_LOCK_DOC_ID}`;
  try {
    const resp = await fetch(docUrl, {
      headers: { Authorization: `Bearer ${idToken}` },
      signal: AbortSignal.timeout(4500),
    });
    if (resp.status === 404) {
      return {
        exists: false,
        adminUid: '',
        adminEmail: '',
        adminNombre: '',
        authorizedDeviceId: '',
        authorizedDeviceName: '',
        authorizedDeviceUa: '',
        authorizedIp: '',
        deviceBoundAt: '',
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
        dispositivo_autorizado_id?: { stringValue?: string };
        dispositivo_autorizado_nombre?: { stringValue?: string };
        dispositivo_autorizado_ua?: { stringValue?: string };
        ip_autorizada?: { stringValue?: string };
        dispositivo_vinculado_at?: { stringValue?: string };
        ultimo_acceso_ip?: { stringValue?: string };
        ultimo_ping_at?: { stringValue?: string };
        created_at?: { timestampValue?: string };
      };
    };
    const f = json.fields || {};
    return {
      exists: true,
      adminUid: f.admin_uid?.stringValue || '',
      adminEmail: f.admin_email?.stringValue || '',
      adminNombre: f.admin_nombre?.stringValue || '',
      authorizedDeviceId: f.dispositivo_autorizado_id?.stringValue || '',
      authorizedDeviceName: f.dispositivo_autorizado_nombre?.stringValue || '',
      authorizedDeviceUa: f.dispositivo_autorizado_ua?.stringValue || '',
      authorizedIp: f.ip_autorizada?.stringValue || '',
      deviceBoundAt: f.dispositivo_vinculado_at?.stringValue || '',
      lastAccessIp: f.ultimo_acceso_ip?.stringValue || '',
      lastPingAt: f.ultimo_ping_at?.stringValue || '',
      createdAt: f.created_at?.timestampValue,
    };
  } catch {
    return null;
  }
}

async function commitPrimaryAdminLockToFirestore(params: {
  idToken: string;
  createDoc: boolean;
  adminUid: string;
  adminEmail: string;
  adminNombre: string;
  deviceId: string;
  deviceName: string;
  userAgent: string;
  ip: string;
  boundAt: string;
  nowIso: string;
}): Promise<boolean> {
  const commitUrl = `https://firestore.googleapis.com/v1/projects/${FIREBASE_PROJECT_ID}/databases/${FIRESTORE_DATABASE_ID}/documents:commit`;
  const docName = `projects/${FIREBASE_PROJECT_ID}/databases/${FIRESTORE_DATABASE_ID}/documents/administradores/${PRIMARY_ADMIN_LOCK_DOC_ID}`;

  const fields: Record<string, unknown> = {
    ultimo_ping_at: { stringValue: params.nowIso.slice(0, 50) },
    ultimo_acceso_ip: { stringValue: params.ip.slice(0, 80) },
  };
  const fieldPaths: string[] = ['ultimo_ping_at', 'ultimo_acceso_ip'];

  if (params.createDoc) {
    fields.admin_uid = { stringValue: params.adminUid.slice(0, 128) };
    fields.admin_email = { stringValue: (params.adminEmail || 'admin@alexpressve.com').slice(0, 150) };
    fields.admin_nombre = {
      stringValue: (params.adminNombre.trim().length >= 2 ? params.adminNombre.trim() : 'Administrador').slice(0, 100),
    };
    fields.dispositivo_autorizado_id = { stringValue: params.deviceId.slice(0, 128) };
    fields.dispositivo_autorizado_nombre = {
      stringValue: (params.deviceName || 'Dispositivo').slice(0, 120),
    };
    fields.dispositivo_autorizado_ua = { stringValue: (params.userAgent || '').slice(0, 240) };
    fields.ip_autorizada = { stringValue: params.ip.slice(0, 80) };
    fields.dispositivo_vinculado_at = { stringValue: params.boundAt.slice(0, 50) };
    fieldPaths.push(
      'admin_uid',
      'admin_email',
      'admin_nombre',
      'dispositivo_autorizado_id',
      'dispositivo_autorizado_nombre',
      'dispositivo_autorizado_ua',
      'ip_autorizada',
      'dispositivo_vinculado_at'
    );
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
      console.warn('[AlExpressVE] Error escribiendo en administradores/dispositivo_principal:', resp.status, errText);
    }
    return resp.ok;
  } catch (err) {
    console.warn('[AlExpressVE] Excepción escribiendo en administradores/dispositivo_principal:', err);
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
  deviceId?: string;
  deviceName?: string;
  userAgent?: string;
  ip?: string;
  boundAt?: string;
  bindDeviceFields: boolean;
  nowIso: string;
}): Promise<boolean> {
  const commitUrl = `https://firestore.googleapis.com/v1/projects/${FIREBASE_PROJECT_ID}/databases/${FIRESTORE_DATABASE_ID}/documents:commit`;
  const docName = `projects/${FIREBASE_PROJECT_ID}/databases/${FIRESTORE_DATABASE_ID}/documents/admins_alexpress/${params.uid}`;

  const fields: Record<string, unknown> = {
    ultimo_ping_at: { stringValue: params.nowIso },
  };
  const fieldPaths: string[] = ['ultimo_ping_at'];

  if (params.ip) {
    fields.ultimo_acceso_ip = { stringValue: params.ip.slice(0, 80) };
    fieldPaths.push('ultimo_acceso_ip');
  }

  if (params.createDoc) {
    fields.uid = { stringValue: params.uid };
    fields.email = { stringValue: params.email };
    fields.nombre = { stringValue: params.nombre.slice(0, 100) || 'Administrador' };
    fields.rol = { stringValue: params.rol };
    fields.activo = { booleanValue: true };
    fieldPaths.push('uid', 'email', 'nombre', 'rol', 'activo');
  }

  if (params.bindDeviceFields && params.deviceId && params.ip) {
    fields.dispositivo_autorizado_id = { stringValue: params.deviceId.slice(0, 128) };
    fields.dispositivo_autorizado_nombre = {
      stringValue: (params.deviceName || 'Dispositivo').slice(0, 120),
    };
    fields.dispositivo_autorizado_ua = { stringValue: (params.userAgent || '').slice(0, 240) };
    fields.ip_autorizada = { stringValue: params.ip.slice(0, 80) };
    fields.dispositivo_vinculado_at = { stringValue: params.boundAt || params.nowIso };
    fieldPaths.push(
      'dispositivo_autorizado_id',
      'dispositivo_autorizado_nombre',
      'dispositivo_autorizado_ua',
      'ip_autorizada',
      'dispositivo_vinculado_at'
    );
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
  const primaryLock = await readPrimaryAdminLockFromFirestore(params.idToken);
  const memFallback = adminDeviceMemoryFallback.get(PRIMARY_ADMIN_LOCK_DOC_ID);

  const effectiveDeviceId = primaryLock?.authorizedDeviceId || memFallback?.deviceId || '';
  const effectiveIp = primaryLock?.authorizedIp
    ? normalizeIpAddress(primaryLock.authorizedIp)
    : memFallback?.ip || '';
  const effectiveDeviceName = primaryLock?.authorizedDeviceName || memFallback?.deviceName || cleanDeviceName;
  const effectiveBoundAt = primaryLock?.deviceBoundAt || memFallback?.boundAt || nowIso;
  const effectiveAdminEmail = primaryLock?.adminEmail || memFallback?.adminEmail || '';

  if (!effectiveDeviceId || !effectiveIp) {
    if (!params.bindIfMissing || !cleanDeviceId) {
      return {
        allowed: false,
        firstBinding: false,
        persistedInFirestore: false,
        collectionName: 'administradores',
        boundAdminEmail: '',
        boundDeviceId: '',
        boundDeviceName: '',
        boundIp: '',
        currentIp,
        boundAt: '',
        reason: 'Debes abrir la consola administrativa desde el dispositivo principal para registrarlo en administradores.',
      };
    }

    const adminRoleDoc = await readAdminDocFromFirestore(params.idToken, params.uid);
    const isBootstrap = claims?.email === 'carlosescalonash@gmail.com' && Boolean(claims.emailVerified);
    const defaultRole: 'admin' | 'super_admin' =
      adminRoleDoc?.exists ? adminRoleDoc.rol : isBootstrap ? 'super_admin' : 'admin';
    const resolvedEmail = adminRoleDoc?.email || claims?.email || 'admin@alexpressve.com';
    const resolvedName = adminRoleDoc?.nombre || (isBootstrap ? 'Super Admin' : 'Administrador');

    const savedPrimary = await commitPrimaryAdminLockToFirestore({
      idToken: params.idToken,
      createDoc: true,
      adminUid: params.uid,
      adminEmail: resolvedEmail,
      adminNombre: resolvedName,
      deviceId: cleanDeviceId,
      deviceName: cleanDeviceName,
      userAgent: cleanUa,
      ip: currentIp,
      boundAt: nowIso,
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
        deviceId: cleanDeviceId,
        deviceName: cleanDeviceName,
        userAgent: cleanUa,
        ip: currentIp,
        boundAt: nowIso,
        bindDeviceFields: !adminRoleDoc.authorizedDeviceId,
        nowIso,
      });
    }

    adminDeviceMemoryFallback.set(PRIMARY_ADMIN_LOCK_DOC_ID, {
      adminUid: params.uid,
      adminEmail: resolvedEmail,
      adminNombre: resolvedName,
      deviceId: cleanDeviceId,
      deviceName: cleanDeviceName,
      userAgent: cleanUa,
      ip: currentIp,
      boundAt: nowIso,
    });

    return {
      allowed: true,
      firstBinding: true,
      persistedInFirestore: savedPrimary,
      collectionName: 'administradores',
      boundAdminEmail: resolvedEmail,
      boundDeviceId: cleanDeviceId,
      boundDeviceName: cleanDeviceName,
      boundIp: currentIp,
      currentIp,
      boundAt: nowIso,
    };
  }

  const deviceMatches = Boolean(cleanDeviceId) && cleanDeviceId === effectiveDeviceId;
  const ipMatches = currentIp === effectiveIp;

  if (!deviceMatches || !ipMatches) {
    const mismatchDetail =
      !deviceMatches && !ipMatches
        ? 'Ni el identificador del dispositivo ni la dirección IP coinciden con el primer equipo autorizado en la colección administradores.'
        : !deviceMatches
          ? 'Este navegador/dispositivo no coincide con el primer dispositivo registrado en administradores para la administración.'
          : `La dirección IP actual (${currentIp}) no coincide con la IP autorizada en administradores (${effectiveIp}).`;

    return {
      allowed: false,
      firstBinding: false,
      persistedInFirestore: Boolean(primaryLock?.authorizedDeviceId),
      collectionName: 'administradores',
      boundAdminEmail: effectiveAdminEmail,
      boundDeviceId: effectiveDeviceId,
      boundDeviceName: effectiveDeviceName,
      boundIp: effectiveIp,
      currentIp,
      boundAt: effectiveBoundAt,
      reason: mismatchDetail,
    };
  }

  if (primaryLock?.exists) {
    void commitPrimaryAdminLockToFirestore({
      idToken: params.idToken,
      createDoc: false,
      adminUid: primaryLock.adminUid || params.uid,
      adminEmail: effectiveAdminEmail,
      adminNombre: primaryLock.adminNombre || 'Administrador',
      deviceId: effectiveDeviceId,
      deviceName: effectiveDeviceName,
      userAgent: cleanUa,
      ip: currentIp,
      boundAt: effectiveBoundAt,
      nowIso,
    });
  }

  return {
    allowed: true,
    firstBinding: false,
    persistedInFirestore: Boolean(primaryLock?.authorizedDeviceId),
    collectionName: 'administradores',
    boundAdminEmail: effectiveAdminEmail,
    boundDeviceId: effectiveDeviceId,
    boundDeviceName: effectiveDeviceName,
    boundIp: effectiveIp,
    currentIp,
    boundAt: effectiveBoundAt,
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
        error:
          'Acceso administrativo bloqueado: la consola solo puede abrirse desde el primer dispositivo e IP registrados en la colección administradores.',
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
    const raw = (process.env.GOOGLE_MAPS_API_KEY || process.env.VITE_GOOGLE_MAPS_API_KEY || '').trim();
    return raw && raw !== 'MY_GOOGLE_MAPS_API_KEY' ? raw : '';
  };

  app.get('/api/maps-config', (_req, res) => {
    const apiKey = getServerGoogleMapsApiKey();
    res.json({ apiKey });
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
    const geminiConfigured = Boolean(getGeminiClient());
    const groqKeys = getConfiguredGroqKeys();
    const shouldProbe = req.query.probe === '1';

    let groqHealthyCount = groqKeys.length;
    let geminiReady = geminiConfigured && Date.now() >= geminiCooldownUntil;
    let geminiError: string | undefined;
    if (shouldProbe) {
      if (groqKeys.length > 0) {
        const probeResults = await Promise.allSettled(
          groqKeys.slice(0, 8).map((k) => getGroqModelsForKey(k, 3200))
        );
        groqHealthyCount = probeResults.filter(
          (r) => r.status === 'fulfilled' && r.value.ok && r.value.models.length > 0
        ).length;
      }
      if (geminiConfigured) {
        try {
          const gTest = await generateGeminiWithFallback({
            contents: 'Responde OK',
            timeoutMs: 6500,
            label: 'PROBE',
          });
          geminiReady = Boolean(extractGeminiResponseText(gTest));
        } catch (err) {
          geminiReady = false;
          geminiError = sanitizeAiErrorMessage(err instanceof Error ? err.message : String(err));
        }
      }
    }

    res.setHeader('Cache-Control', 'no-store');
    res.json({
      configured: geminiConfigured || groqKeys.length > 0,
      geminiConfigured,
      geminiReady,
      ...(geminiError ? { geminiError } : {}),
      groqConfigured: groqKeys.length > 0,
      groqKeyCount: groqKeys.length,
      groqHealthyCount,
      groqModelsPreferred: GROQ_TEXT_PREFERRED.slice(0, 4),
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

    const providers = getProviderOrder();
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

        if (provider === 'gemini' && getGeminiClient()) {
          const response = await generateGeminiWithFallback({
            contents: addressPrompt,
            config: {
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
            timeoutMs: 7500,
            label: 'GEMINI_GEO',
          });
          parsed = parseJsonFromAiText<ParsedGeo>(response.text || '');
        } else if (provider === 'groq') {
          const text = await callGroqChat({
            model: 'llama-3.3-70b-versatile',
            jsonMode: true,
            timeoutMs: 7000,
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
  1. AlExpressVE Compradores: registro obligatorio 18+ con Cédula, GPS VE y Pago Móvil privado para reembolsos + verificación KYC guiada + carrito multitienda + checkout único dividido en subpedidos por tienda + tracking 9 estados + reseñas verificadas.
  2. AlExpressVE Comercios: registro RIF/Cédula SENIAT, horarios, tarifas de delivery por zonas, catálogo con ofertas y disponibilidad, subpedidos propios (sin poder aprobar pagos ni marcarse como pagado) y liquidaciones 80%/20%.
  3. AlExpressVE Administración: 15 secciones con roles admin/super_admin, verificación KYC, aprobación manual de pagos, transferencias 80% a tiendas, reembolsos a compradores, tickets/chat en vivo, categorías y auditoría.
- Regla financiera estricta: 20% comisión AlExpressVE y 80% ganancia tienda aplican SOLO al valor de productos; el delivery tiene 0% comisión y se calcula aparte.`;

  async function buildGroundedCatalogContext(idToken: string, uid: string | null): Promise<string> {
    const baseUrl = `https://firestore.googleapis.com/v1/projects/${FIREBASE_PROJECT_ID}/databases/${FIRESTORE_DATABASE_ID}/documents`;
    const headers: Record<string, string> = idToken ? { Authorization: `Bearer ${idToken}` } : {};

    const lines: string[] = [];
    try {
      const [storesResp, productsResp] = await Promise.all([
        fetch(`${baseUrl}/tiendas_publicas?pageSize=25`, { headers, signal: AbortSignal.timeout(3500) }),
        fetch(`${baseUrl}/productos_alexpress?pageSize=40`, { headers, signal: AbortSignal.timeout(3500) }),
      ]);

      if (storesResp.ok) {
        const sJson = (await storesResp.json()) as { documents?: Array<{ fields?: Record<string, any> }> };
        const stores = (sJson.documents || [])
          .filter((d) => d.fields?.cuenta_suspendida?.booleanValue !== true)
          .slice(0, 15)
          .map((d) => {
            const f = d.fields || {};
            const name = f.nombre_tienda?.stringValue || 'Tienda';
            const ver = f.verificado?.booleanValue ? 'Verificada' : 'No verificada';
            const dir = f.direccion?.stringValue || '';
            const deliv = f.delivery_habilitado?.booleanValue ? 'Con delivery' : 'Sin delivery (solo observación y calificaciones)';
            return `- ${name} (${ver}, ${deliv}, ${dir})`;
          });
        if (stores.length > 0) {
          lines.push(`TIENDAS REALES ACTIVAS:\n${stores.join('\n')}`);
        }
      }

      if (productsResp.ok) {
        const pJson = (await productsResp.json()) as { documents?: Array<{ fields?: Record<string, any> }> };
        const products = (pJson.documents || [])
          .filter((d) => d.fields?.disponible?.booleanValue !== false && Number(d.fields?.stock?.integerValue || 0) > 0)
          .slice(0, 25)
          .map((d) => {
            const f = d.fields || {};
            const name = f.nombre?.stringValue || 'Producto';
            const store = f.nombre_tienda?.stringValue || '';
            const cat = f.categoria?.stringValue || '';
            const usd = Number(f.precio_usd?.doubleValue ?? f.precio_usd?.integerValue ?? f.precio?.doubleValue ?? 0);
            const offer = f.en_oferta?.booleanValue ? Number(f.precio_oferta_usd?.doubleValue ?? 0) : 0;
            const stock = Number(f.stock?.integerValue || 0);
            return `- ${name} | Tienda: ${store} | Cat: ${cat} | Precio: $${usd.toFixed(2)}${offer > 0 ? ` (OFERTA $${offer.toFixed(2)})` : ''} | Stock: ${stock}`;
          });
        if (products.length > 0) {
          lines.push(`PRODUCTOS REALES EN CATÁLOGO:\n${products.join('\n')}`);
        }
      }

      if (uid && idToken) {
        const runQueryUrl = `${baseUrl}:runQuery`;
        const qResp = await fetch(runQueryUrl, {
          method: 'POST',
          headers: { ...headers, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            structuredQuery: {
              from: [{ collectionId: 'subpedidos_alexpress' }],
              where: {
                fieldFilter: {
                  field: { fieldPath: 'comprador_uid' },
                  op: 'EQUAL',
                  value: { stringValue: uid },
                },
              },
              limit: 8,
            },
          }),
          signal: AbortSignal.timeout(3500),
        });
        if (qResp.ok) {
          const rows = (await qResp.json()) as Array<{ document?: { name?: string; fields?: Record<string, any> } }>;
          const orders = rows
            .filter((r) => r.document?.fields)
            .map((r) => {
              const id = (r.document?.name || '').split('/').pop() || '';
              const f = r.document!.fields!;
              const store = f.nombre_tienda?.stringValue || 'Tienda';
              const est = f.estado?.stringValue || 'Pago pendiente';
              const total = Number(
                f.total_cobro_usd?.doubleValue ??
                  f.total_cobro_usd?.integerValue ??
                  f.total_cobrado_usd?.doubleValue ??
                  f.subtotal_productos_usd?.doubleValue ??
                  0
              );
              return `- Subpedido #${id.slice(0, 8)} (${store}): Estado "${est}", Total $${total.toFixed(2)}`;
            });
          if (orders.length > 0) {
            lines.push(`PEDIDOS REALES DEL USUARIO:\n${orders.join('\n')}`);
          }
        }
      }
    } catch {
      // Non-blocking grounding lookup
    }
    return lines.join('\n\n');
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
      environmentContext,
      environmentImageDataUrl,
      visibleMediaUrls,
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
      environmentContext?: string;
      environmentImageDataUrl?: string;
      visibleMediaUrls?: string[];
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
        const loadedExternal = await loadImagePartForGemini(rawImageInput);
        if (loadedExternal.part) {
          parsedImage = {
            mimeType: loadedExternal.part.inlineData.mimeType,
            data: loadedExternal.part.inlineData.data,
            fullUrl: `data:${loadedExternal.part.inlineData.mimeType};base64,${loadedExternal.part.inlineData.data}`,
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

    const parsedEnvironmentImg =
      typeof environmentImageDataUrl === 'string' && environmentImageDataUrl.trim()
        ? parseFlexibleImageDataUrl(environmentImageDataUrl.trim())
        : null;

    const visibleScreenMediaParts: Array<{ mimeType: string; data: string; fullUrl: string }> = [];
    if (Array.isArray(visibleMediaUrls) && visibleMediaUrls.length > 0 && parsedMediaItems.length === 0) {
      for (const vUrl of visibleMediaUrls.slice(0, 2)) {
        if (typeof vUrl !== 'string' || !vUrl.trim()) continue;
        const loadedVisible = await loadImagePartForGemini(vUrl.trim());
        if (loadedVisible.part && isAiVisionSafeImageMime(loadedVisible.part.inlineData.mimeType)) {
          visibleScreenMediaParts.push({
            mimeType: loadedVisible.part.inlineData.mimeType,
            data: loadedVisible.part.inlineData.data,
            fullUrl: `data:${loadedVisible.part.inlineData.mimeType};base64,${loadedVisible.part.inlineData.data}`,
          });
        }
      }
    }

    const cleanMessage = typeof message === 'string' ? message.trim().slice(0, 1600) : '';
    const cleanEnvText =
      typeof environmentContext === 'string' ? environmentContext.trim().slice(0, 3200) : '';
    if (!cleanMessage && parsedMediaItems.length === 0 && !parsedEnvironmentImg) {
      res.status(400).json({ error: 'Escribe tu pregunta o adjunta un audio, video o documento para la IA de ayuda.' });
      return;
    }
    const effectiveMessage =
      cleanMessage ||
      (parsedMediaItems.length > 0
        ? 'Analiza detalladamente los medios adjuntos (audio, video o documento) considerando el entorno actual.'
        : 'Observa el entorno actual en pantalla y explica qué ves o en qué puedes ayudarme aquí.');

    const hasUserMedia = parsedMediaItems.length > 0;
    const hasNativeNonImageMedia = parsedMediaItems.some(
      (m) => (m.kind === 'video' || m.kind === 'audio' || m.kind === 'document') && Boolean(m.data)
    );
    const hasAnyVisualOrMedia =
      hasUserMedia || Boolean(parsedEnvironmentImg) || visibleScreenMediaParts.length > 0;

    let orderedProviders = hasAnyVisualOrMedia ? getVisionProviderOrder() : getProviderOrder();
    if (hasNativeNonImageMedia && getGeminiClient()) {
      orderedProviders = ['gemini', ...orderedProviders.filter((p) => p !== 'gemini')];
    }
    if (orderedProviders.length === 0) {
      res.status(503).json({
        error:
          'La IA de ayuda requiere GEMINI_API_KEY o GROQ_API_KEYS configurada en los secretos del servidor.',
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

    const groundedData = await buildGroundedCatalogContext(bearerToken, verifiedUid);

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
      parsedEnvironmentImg || cleanEnvText
        ? 'ENTORNO EN VIVO ACTIVO: Observas la pantalla actual del usuario.'
        : '',
      isAdminUser ? 'ROL VERIFICADO: ADMINISTRADOR DEL SISTEMA.' : '',
    ]
      .filter(Boolean)
      .join(' | ');

    const textDocsNotes = parsedMediaItems
      .filter((m) => m.textContent)
      .map((m) => `[ARCHIVO DE TEXTO "${m.name}"]:\n${m.textContent}`)
      .join('\n\n');

    const prompt = `${safeHistory ? `Historial reciente:\n${safeHistory}\n\n` : ''}${
      groundedData ? `DATOS REALES DE FIRESTORE (ÚSALOS PARA CONSULTAS DE CATÁLOGO/TIENDAS/PEDIDOS):\n${groundedData}\n\n` : ''
    }${cleanEnvText ? `ENTORNO ACTUAL DE LA PANTALLA DEL USUARIO:\n${cleanEnvText}\n\n` : ''}${
      textDocsNotes ? `${textDocsNotes}\n\n` : ''
    }Contexto del usuario: ${ctxLines}\n${
      hasAnyVisualOrMedia
        ? 'IMPORTANTE: Tienes medios adjuntos y/o captura visual del entorno actual. Examínalos directamente, lee texto visible, interpreta videos/audios/documentos y responde basándote en lo que observas.\n'
        : ''
    }Solicitud actual: ${effectiveMessage}`;

    const baseRules = isAdminUser
      ? `Eres la IA Maestra y Asistente Técnico de AlExpressVE hablando con un ADMINISTRADOR VERIFICADO.
Responde en español claro y completo basándote únicamente en datos reales.
Tienes visión multimodal completa (fotogramas/videos, audio, PDFs) y también ves el entorno actual de la consola administrativa en pantalla. Analiza lo que ves y responde con precisión.
${ADMIN_CODEBASE_KNOWLEDGE}`
      : `Eres el asistente oficial de AlExpressVE (comercio electrónico exclusivo de Venezuela).
Responde siempre en español claro, preciso y amable (máximo 6 frases, o más si explicas un video, audio, documento o pantalla compleja).
REGLAS ESTRICTAS DE VERACIDAD, MEDIOS Y ENTORNO:
1. NUNCA inventes productos, precios, tiendas, ofertas, estados de pedidos ni tiempos ficticios. Para datos del catálogo/tiendas usa ÚNICAMENTE los DATOS REALES DE FIRESTORE incluidos en el contexto.
2. REGLA DE VISIÓN DE IMÁGENES Y ENTORNO: Tienes capacidad multimodal (videos, audios, documentos PDF/TXT y contexto/captura visual del entorno en pantalla). Analiza directamente los medios adjuntos y la información del entorno actual y responde directamente la pregunta del usuario (no rechaces analizar medios por la regla de Firestore).
3. En AlExpressVE NO existen reservas ni apartados de productos, NO existe pago contra entrega, NO existe Stripe ni Cashea, ni compras sin cuenta ni acceso con Google. Todo comprador es 18+ y verificado.
4. Si el usuario pregunta qué hay en su pantalla o qué debe hacer donde está parado, usa la información del ENTORNO ACTUAL DE LA PANTALLA para guiarlo paso a paso.
5. Si el usuario necesita atención de un administrador humano, puede usar "Hablar con soporte humano" o abrir un ticket desde el Centro de Ayuda.`;

    const buildGeminiParts = (opts: {
      includeEnvironmentMedia: boolean;
      preferVideoKeyframes: boolean;
      includeUserMedia: boolean;
    }): Array<{ inlineData: { mimeType: string; data: string } } | { text: string }> => {
      const parts: Array<{ inlineData: { mimeType: string; data: string } } | { text: string }> = [];
      if (opts.includeUserMedia) {
        for (const item of parsedMediaItems) {
          if (opts.preferVideoKeyframes && item.kind === 'video' && item.fallbackImages.length > 0) {
            parts.push({ text: `[FOTOGRAMAS DE VIDEO ADJUNTO: ${item.name}]` });
            for (const frame of item.fallbackImages) {
              parts.push({ inlineData: { mimeType: frame.mimeType, data: frame.data } });
            }
          } else if (item.data) {
            parts.push({ text: `[MEDIO ADJUNTO DEL USUARIO - ${item.kind.toUpperCase()}: ${item.name}]` });
            parts.push({ inlineData: { mimeType: item.mimeType, data: item.data } });
          } else if (item.fallbackImages.length > 0) {
            parts.push({ text: `[FOTOGRAMAS DE VIDEO ADJUNTO: ${item.name}]` });
            for (const frame of item.fallbackImages) {
              parts.push({ inlineData: { mimeType: frame.mimeType, data: frame.data } });
            }
          }
        }
      }
      if (opts.includeEnvironmentMedia) {
        if (parsedEnvironmentImg) {
          parts.push({ text: '[CAPTURA VISUAL DEL ENTORNO ACTUAL EN PANTALLA DEL USUARIO]' });
          parts.push({
            inlineData: { mimeType: parsedEnvironmentImg.mimeType, data: parsedEnvironmentImg.data },
          });
        }
        if (visibleScreenMediaParts.length > 0) {
          parts.push({ text: '[IMAGEN VISIBLE ACTUALMENTE EN LA PANTALLA]' });
          for (const vp of visibleScreenMediaParts) {
            parts.push({ inlineData: { mimeType: vp.mimeType, data: vp.data } });
          }
        }
      }
      parts.push({ text: prompt });
      return parts;
    };

    const providerErrors: string[] = [];
    for (const provider of orderedProviders) {
      try {
        if (provider === 'gemini' && getGeminiClient()) {
          const attemptPlans: Array<{
            includeEnvironmentMedia: boolean;
            preferVideoKeyframes: boolean;
            includeUserMedia: boolean;
            isMultimodal: boolean;
          }> = [
            {
              includeEnvironmentMedia: true,
              preferVideoKeyframes: false,
              includeUserMedia: true,
              isMultimodal: hasAnyVisualOrMedia,
            },
          ];

          if (parsedEnvironmentImg || visibleScreenMediaParts.length > 0 || parsedMediaItems.some((m) => m.kind === 'video' && m.fallbackImages.length > 0)) {
            attemptPlans.push({
              includeEnvironmentMedia: false,
              preferVideoKeyframes: true,
              includeUserMedia: hasUserMedia,
              isMultimodal: hasUserMedia,
            });
          }
          if (hasAnyVisualOrMedia) {
            attemptPlans.push({
              includeEnvironmentMedia: false,
              preferVideoKeyframes: false,
              includeUserMedia: false,
              isMultimodal: false,
            });
          }

          let lastGeminiErr: unknown = null;
          for (const plan of attemptPlans) {
            try {
              const geminiParts = buildGeminiParts(plan);
              const response = await generateGeminiWithFallback({
                contents: [{ role: 'user', parts: geminiParts }],
                config: {
                  systemInstruction: baseRules,
                },
                timeoutMs: plan.isMultimodal ? 36000 : 24000,
                label: 'GEMINI_HELP',
                isMultimodal: plan.isMultimodal,
              });

              const finalReply = extractGeminiResponseText(response);
              if (finalReply) {
                res.json({
                  reply: finalReply,
                  mode: plan.isMultimodal ? 'vision' : isAdminUser ? 'admin' : 'text',
                  isAdminMode: isAdminUser,
                });
                return;
              }
              lastGeminiErr = new Error('EMPTY_RESPONSE');
            } catch (gErr) {
              lastGeminiErr = gErr;
              const gMsg = gErr instanceof Error ? gErr.message : String(gErr || '');
              const isHardStop = /API_KEY_INVALID|401|403|429|RESOURCE_EXHAUSTED|NOT_FOUND|404/i.test(gMsg);
              if (isHardStop) break;
            }
          }
          if (lastGeminiErr) throw lastGeminiErr;
          providerErrors.push('gemini: EMPTY_RESPONSE');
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
          if (parsedEnvironmentImg && isAiVisionSafeImageMime(parsedEnvironmentImg.mimeType) && groqImages.length < 2) {
            groqImages.push(parsedEnvironmentImg.fullUrl);
          }
          if (groqImages.length === 0) {
            for (const vp of visibleScreenMediaParts) {
              if (groqImages.length < 1 && isAiVisionSafeImageMime(vp.mimeType)) {
                groqImages.push(vp.fullUrl);
              }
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

            const groqGroundedText = `${
              groundedData
                ? `DATOS REALES DE FIRESTORE (ÚSALOS PARA CONSULTAS DE CATÁLOGO/TIENDAS/PEDIDOS):\n${groundedData}\n\n`
                : ''
            }${cleanEnvText ? `ENTORNO ACTUAL DE LA PANTALLA DEL USUARIO:\n${cleanEnvText}\n\n` : ''}${
              textDocsNotes ? `${textDocsNotes}\n\n` : ''
            }${audioTranscripts.length > 0 ? `${audioTranscripts.join('\n')}\n\n` : ''}${
              unparsedMediaNotes.length > 0 ? `${unparsedMediaNotes.join('\n')}\n\n` : ''
            }Contexto del usuario: ${ctxLines}\n${
              imagesToAttach.length > 0
                ? 'IMPORTANTE: Observa directamente las imágenes adjuntas y/o la vista del entorno actual y responde sobre lo que ves.\n'
                : cleanEnvText
                  ? 'IMPORTANTE: Usa la descripción detallada del ENTORNO ACTUAL DE LA PANTALLA DEL USUARIO para responder qué hay en pantalla y guiarlo paso a paso.\n'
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
              // Always fall back to Groq text mode using rich DOM environment summary & transcripts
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

    const combinedErr = providerErrors.join(' | ');
    console.error('Error en /api/help-ai tras rotación de IAs:', combinedErr);
    const isRateLimited = /429|RESOURCE_EXHAUSTED|quota|rate/i.test(combinedErr);
    const isAuthProblem = /API_KEY_INVALID|401|403|GROQ_AUTH/i.test(combinedErr);
    res.status(isRateLimited ? 429 : 502).json({
      error: isRateLimited
        ? 'Las IAs de ayuda alcanzaron temporalmente su límite de consultas. Espera unos segundos e intenta de nuevo.'
        : isAuthProblem
          ? 'La clave de IA configurada en el servidor no es válida o no tiene permisos activos.'
          : 'No se pudo obtener respuesta de las IAs de ayuda en este momento.',
      detail: sanitizeAiErrorMessage(combinedErr),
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
                part: { inlineData: { mimeType, data: buf.toString('base64') } },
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
    const providers = loadedImage.part ? getVisionProviderOrder() : getProviderOrder();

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

        if (provider === 'gemini' && getGeminiClient()) {
          const contentsParts: Array<
            { inlineData: { mimeType: string; data: string } } | { text: string }
          > = [];
          if (loadedImage.part) {
            contentsParts.push(loadedImage.part);
          }
          contentsParts.push({ text: inspectionPrompt });

          const response = await generateGeminiWithFallback({
            contents: [{ role: 'user', parts: contentsParts }],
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
            timeoutMs: loadedImage.part ? 20000 : 14000,
            label: 'GEMINI_MODERATE',
            isMultimodal: Boolean(loadedImage.part),
          });
          parsed = parseJsonFromAiText<ModerationJson>(extractGeminiResponseText(response));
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
            model: loadedImage.part
              ? 'meta-llama/llama-4-scout-17b-16e-instruct'
              : 'llama-3.3-70b-versatile',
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

    const providers = getVisionProviderOrder();
    if (providers.length === 0) {
      res.status(503).json({
        verified: false,
        aiUnavailable: true,
        error:
          'Las IAs de verificación de identidad no están disponibles en este momento. Por favor, inténtalo más tarde.',
      });
      return;
    }

    const promptText = `Eres el sistema oficial de verificación KYC, comparación biométrica facial y prueba de vida (liveness) de AlExpressVE en Venezuela.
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
3. "faceVideoOk": true SOLO si en las capturas de la videollamada aparece claramente el rostro real y vivo de una persona bien iluminada (sin pantalla negra, dibujos ni máscaras).
4. "instructionsFollowed": true SOLO si las capturas secuenciales muestran variaciones coherentes de pose/expresión propias de una videollamada real siguiendo las instrucciones indicadas.
5. "faceMatchesDocument": true si el rostro en las capturas faciales es compatible/coincide con la foto de la Cédula (o si la foto de la cédula es antigua/pequeña pero corresponde claramente a la misma persona; marca false si es evidentemente otra persona o un rostro tapado).
6. "verified": true ÚNICAMENTE si cedulaOk && rifOk && faceVideoOk && instructionsFollowed && faceMatchesDocument son todos true.
7. "summary": resumen breve en español (máximo 160 caracteres) SIN revelar números sensibles completos.
8. "reason": explicación clara en español para el comerciante de qué aprobó o qué falló y debe repetir.

Responde ÚNICAMENTE JSON válido con esta estructura:
{"verified": boolean, "cedulaOk": boolean, "rifOk": boolean, "faceVideoOk": boolean, "instructionsFollowed": boolean, "faceMatchesDocument": boolean, "summary": string, "reason": string}`;

    type VerifyAiJson = {
      verified?: boolean;
      cedulaOk?: boolean;
      rifOk?: boolean;
      faceVideoOk?: boolean;
      instructionsFollowed?: boolean;
      faceMatchesDocument?: boolean;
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
            model: 'meta-llama/llama-4-scout-17b-16e-instruct',
            jsonMode: true,
            maxTokens: 700,
            timeoutMs: 18000,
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
        } else if (provider === 'gemini' && getGeminiClient()) {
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
            contents: [{ role: 'user', parts: geminiParts }],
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
                  faceMatchesDocument: { type: Type.BOOLEAN },
                  summary: { type: Type.STRING },
                  reason: { type: Type.STRING },
                },
                required: [
                  'verified',
                  'cedulaOk',
                  'rifOk',
                  'faceVideoOk',
                  'instructionsFollowed',
                  'faceMatchesDocument',
                  'summary',
                  'reason',
                ],
              },
            },
            timeoutMs: 24000,
            label: 'GEMINI_KYC',
            isMultimodal: true,
          });
          parsed = parseJsonFromAiText<VerifyAiJson>(extractGeminiResponseText(response));
        }

        if (parsed && typeof parsed.verified === 'boolean') {
          const cedulaOk = Boolean(parsed.cedulaOk);
          const rifOk = docType === 'RIF' ? Boolean(parsed.rifOk) : Boolean(parsed.rifOk ?? true);
          const faceVideoOk = Boolean(parsed.faceVideoOk);
          const instructionsFollowed = Boolean(parsed.instructionsFollowed);
          const faceMatchesDocument = Boolean(parsed.faceMatchesDocument ?? parsed.verified);
          const verified = Boolean(
            parsed.verified && cedulaOk && rifOk && faceVideoOk && instructionsFollowed && faceMatchesDocument
          );

          res.json({
            verified,
            aiUnavailable: false,
            cedulaOk,
            rifOk,
            faceVideoOk,
            instructionsFollowed,
            faceMatchesDocument,
            summary: (parsed.summary || (verified ? 'Identidad y documentos verificados por IA.' : 'Verificación incompleta.')).trim().slice(0, 220),
            reason:
              (parsed.reason || '').trim() ||
              (verified
                ? 'Cédula, documentos, coincidencia facial y prueba de vida aprobados correctamente.'
                : 'No se pudo validar claramente alguno de los documentos o los movimientos faciales de la videollamada.'),
            checklist: {
              cedulaMatch: cedulaOk,
              rifMatch: rifOk,
              livenessMatch: faceVideoOk && instructionsFollowed,
              faceMatch: faceMatchesDocument,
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
    res.status(503).json({
      verified: false,
      aiUnavailable: true,
      error:
        'Las IAs de verificación de identidad no están disponibles o están saturadas en este momento. Por favor, inténtalo más tarde.',
    });
  });

  // Pluggable Buyer KYC Verification (external provider adapter + honest AI pre-check -> human admin review)
  app.get('/api/kyc/provider-status', (_req, res) => {
    const providerUrl = (process.env.KYC_PROVIDER_API_URL || '').trim();
    const providerKey = (process.env.KYC_PROVIDER_API_KEY || '').trim();
    const providerName = (process.env.KYC_PROVIDER_NAME || '').trim();
    const configured = Boolean(providerUrl && providerKey);
    res.json({
      configured,
      providerName: configured ? providerName || 'Proveedor KYC Externo' : null,
      mode: configured ? 'external_provider' : 'assisted_precheck_human_review',
      missingCredentials: configured
        ? []
        : ['KYC_PROVIDER_NAME', 'KYC_PROVIDER_API_URL', 'KYC_PROVIDER_API_KEY', 'KYC_WEBHOOK_SECRET'],
    });
  });

  app.post('/api/kyc/verify-buyer', requireFirebaseAuth, async (req: FirebaseAuthRequest, res) => {
    const uid = req.uid || 'anon';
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

    // 1. If specialized KYC provider credentials exist, call the real external provider API
    const kycUrl = (process.env.KYC_PROVIDER_API_URL || '').trim();
    const kycKey = (process.env.KYC_PROVIDER_API_KEY || '').trim();
    const kycName = (process.env.KYC_PROVIDER_NAME || 'ExternalKYC').trim();

    if (kycUrl && kycKey) {
      try {
        const providerResp = await fetch(`${kycUrl.replace(/\/+$/, '')}/verifications`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${kycKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            externalUserId: uid,
            country: 'VE',
            documentType: 'CEDULA',
            documentNumber: String(body.cedula || '').slice(0, 25),
            fullName: String(body.fullName || '').slice(0, 120),
            documentImage: parsedCedula.fullUrl,
            livenessFrames: faceFrames.map((f) => f.fullUrl),
            instructions: Array.isArray(body.instructions) ? body.instructions : [],
          }),
          signal: AbortSignal.timeout(15000),
        });
        if (!providerResp.ok) {
          throw new Error(`Proveedor KYC respondió HTTP ${providerResp.status}`);
        }
        const ext = (await providerResp.json()) as {
          approved?: boolean;
          sessionId?: string;
          reason?: string;
        };
        res.json({
          verified: Boolean(ext.approved),
          requiresHumanReview: !ext.approved,
          provider: kycName,
          externalSessionId: ext.sessionId || '',
          cedulaOk: Boolean(ext.approved),
          rifOk: true,
          faceVideoOk: Boolean(ext.approved),
          instructionsFollowed: Boolean(ext.approved),
          faceMatchesDocument: Boolean(ext.approved),
          summary: ext.approved
            ? `Identidad aprobada por ${kycName}.`
            : `Validación delegada a revisión (${kycName}).`,
          reason:
            ext.reason ||
            (ext.approved
              ? 'Documento y prueba de vida facial verificados por proveedor especializado.'
              : 'No se pudo aprobar automáticamente; intenta nuevamente o espera revisión humana.'),
        });
        return;
      } catch (err) {
        res.status(502).json({
          verified: false,
          requiresHumanReview: true,
          provider: kycName,
          error: `Error al contactar al proveedor KYC (${err instanceof Error ? err.message : 'red'}). Puedes enviar a revisión humana.`,
        });
        return;
      }
    }

    // 2. Real AI multimodal evaluation + human admin review (never passes blank/invalid photos silently)
    const instructions = Array.isArray(body.instructions)
      ? body.instructions.map((s) => String(s).trim().slice(0, 120)).filter(Boolean).slice(0, 5)
      : ['Mirar al frente', 'Parpadear', 'Girar levemente la cabeza'];

    const promptText = `Eres un auditor biométrico estricto de KYC y prueba de vida (liveness) para AlExpressVE en Venezuela.
Evalúa las imágenes capturadas del comprador (${String(body.fullName || 'Usuario')}, Cédula ${String(body.cedula || '')}):
- Imagen 1: Fotografía de la Cédula de identidad venezolana.
- Siguientes ${faceFrames.length} imágenes: Capturas secuenciales del rostro durante la videollamada guiada siguiendo:
${instructions.map((ins, i) => `  ${i + 1}. ${ins}`).join('\n')}

Criterios estrictos (marca false si cualquiera falla):
1. "cedulaLegible": true SOLO si la Imagen 1 muestra claramente una Cédula de identidad real, nítida y sin reflejos que tapen rostro o datos (NO pantallas negras, dibujos, objetos ni fotos borrosas).
2. "faceDetected": true SOLO si TODAS las capturas faciales muestran claramente un rostro humano real y bien iluminado (sin cámara tapada, pantalla negra ni fotos impresas/pantallas).
3. "livenessConsistent": true SOLO si las capturas secuenciales muestran variaciones reales de pose/expresión/ángulo acordes a una persona viva siguiendo las instrucciones.
4. "faceMatchesDocument": true si el rostro en la videollamada coincide razonablemente con la fotografía de la Cédula presentada (marca false si es claramente otra persona).

Devuelve ÚNICAMENTE JSON válido:
{"cedulaLegible": boolean, "faceDetected": boolean, "livenessConsistent": boolean, "faceMatchesDocument": boolean, "summary": string, "reason": string}`;

    type BuyerPrecheckJson = {
      cedulaLegible: boolean;
      faceDetected: boolean;
      livenessConsistent: boolean;
      faceMatchesDocument: boolean;
      summary: string;
      reason: string;
    };

    let precheck: BuyerPrecheckJson | null = null;
    const providers = getVisionProviderOrder();
    const providerErrors: string[] = [];

    for (const provider of providers) {
      try {
        let parsed: Partial<BuyerPrecheckJson> | null = null;
        if (provider === 'gemini' && getGeminiClient()) {
          const parts: Array<{ inlineData: { mimeType: string; data: string } } | { text: string }> = [
            { inlineData: { mimeType: parsedCedula.mimeType, data: parsedCedula.data } },
            ...faceFrames.map((f) => ({ inlineData: { mimeType: f.mimeType, data: f.data } })),
            { text: promptText },
          ];
          const r = await generateGeminiWithFallback({
            contents: [{ role: 'user', parts }],
            config: {
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  cedulaLegible: { type: Type.BOOLEAN },
                  faceDetected: { type: Type.BOOLEAN },
                  livenessConsistent: { type: Type.BOOLEAN },
                  faceMatchesDocument: { type: Type.BOOLEAN },
                  summary: { type: Type.STRING },
                  reason: { type: Type.STRING },
                },
                required: [
                  'cedulaLegible',
                  'faceDetected',
                  'livenessConsistent',
                  'faceMatchesDocument',
                  'summary',
                  'reason',
                ],
              },
            },
            timeoutMs: 24000,
            label: 'BUYER_KYC_PRECHECK',
            isMultimodal: true,
          });
          parsed = parseJsonFromAiText<Partial<BuyerPrecheckJson>>(extractGeminiResponseText(r));
        } else if (provider === 'groq') {
          const content: GroqContentPart[] = [
            { type: 'text', text: promptText },
            { type: 'image_url', image_url: { url: parsedCedula.fullUrl } },
            ...faceFrames.slice(0, 3).map((f) => ({
              type: 'image_url' as const,
              image_url: { url: f.fullUrl },
            })),
          ];
          const raw = await callGroqChat({
            model: 'meta-llama/llama-4-scout-17b-16e-instruct',
            jsonMode: true,
            timeoutMs: 13000,
            messages: [
              { role: 'system', content: 'Eres auditor estricto de KYC facial. Responde únicamente JSON válido en español.' },
              { role: 'user', content },
            ],
          });
          parsed = parseJsonFromAiText<Partial<BuyerPrecheckJson>>(raw);
        }
        if (parsed && typeof parsed.cedulaLegible === 'boolean') {
          precheck = {
            cedulaLegible: Boolean(parsed.cedulaLegible),
            faceDetected: Boolean(parsed.faceDetected),
            livenessConsistent: Boolean(parsed.livenessConsistent),
            faceMatchesDocument: Boolean(parsed.faceMatchesDocument),
            summary: String(parsed.summary || '').trim().slice(0, 220),
            reason: String(parsed.reason || '').trim().slice(0, 360),
          };
          break;
        }
      } catch (err) {
        if (provider === 'gemini') markGeminiError(err);
        providerErrors.push(`${provider}: ${sanitizeAiErrorMessage(err instanceof Error ? err.message : String(err))}`);
      }
    }

    if (!precheck) {
      console.error('Error en /api/kyc/verify-buyer:', providerErrors.join(' | '));
      res.status(503).json({
        verified: false,
        requiresHumanReview: false,
        aiUnavailable: true,
        error:
          'El análisis facial con IA no pudo completarse en este instante (proveedores saturados). Inténtalo nuevamente en unos segundos con buena iluminación.',
      });
      return;
    }

    const passedQuality =
      precheck.cedulaLegible &&
      precheck.faceDetected &&
      precheck.livenessConsistent &&
      precheck.faceMatchesDocument;

    const failReasons: string[] = [];
    if (!precheck.cedulaLegible) failReasons.push('cédula ilegible o poco nítida');
    if (!precheck.faceDetected) failReasons.push('rostro no visible con claridad');
    if (!precheck.livenessConsistent) failReasons.push('no se apreciaron los movimientos solicitados');
    if (!precheck.faceMatchesDocument) failReasons.push('el rostro capturado no coincide con la cédula');

    res.json({
      verified: false,
      requiresHumanReview: passedQuality,
      aiEvaluated: true,
      provider: 'assisted_precheck_human_review',
      cedulaOk: precheck.cedulaLegible,
      rifOk: true,
      faceVideoOk: precheck.faceDetected,
      instructionsFollowed: precheck.livenessConsistent,
      faceMatchesDocument: precheck.faceMatchesDocument,
      summary: passedQuality
        ? `Verificación facial IA aprobada · En cola de revisión humana (${precheck.summary || 'Biometría consistente'})`
        : `Captura rechazada (${failReasons.join(', ')})`,
      reason: passedQuality
        ? precheck.reason ||
          'Tu cédula, coincidencia facial y movimientos de prueba de vida superaron la validación con IA. Un administrador aprobará tu cuenta en breve.'
        : precheck.reason ||
          `Repite la verificación corrigiendo: ${failReasons.join(', ')}.`,
      checklist: {
        cedulaMatch: precheck.cedulaLegible,
        rifMatch: true,
        livenessMatch: precheck.faceDetected && precheck.livenessConsistent,
        faceMatch: precheck.faceMatchesDocument,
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

      const geminiPromise = (async () => {
        const suggestWithGroq = async () => {
          let groqList: { title: string; subtitle: string; url: string }[] = [];
          try {
            if (getConfiguredGroqKeys().length > 0) {
              const raw = await callGroqChat({
                model: 'llama-3.3-70b-versatile',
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

        if (!getGeminiClient() || Date.now() < geminiCooldownUntil) {
          return await suggestWithGroq();
        }
        try {
          const response = await generateGeminiWithFallback({
            contents: `Busca en Google el producto exacto: "${cleanQuery}".
Devuelve exactamente 7 opciones o presentaciones reales de este producto encontradas en tiendas o catálogos web en Google.
Responde únicamente un JSON array con 7 objetos: [{"title": "Nombre comercial exacto", "subtitle": "Marca o presentación", "url": "https://..."}].`,
            config: {
              tools: [{ googleSearch: {} }],
            },
            timeoutMs: 6500,
            label: 'GEMINI_SEARCH',
          });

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

      const [geminiData, catalogImages] = await Promise.all([geminiPromise, webImageSearchPromise]);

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
        groundedWithGemini: Boolean(getGeminiClient()),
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
