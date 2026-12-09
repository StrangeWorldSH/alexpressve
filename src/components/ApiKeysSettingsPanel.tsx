import React, { useCallback, useEffect, useState } from 'react';
import {
  Bot,
  CheckCircle2,
  Cpu,
  Database,
  KeyRound,
  Loader2,
  MapPin,
  Play,
  PowerOff,
  RefreshCw,
  Save,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import {
  AI_PROVIDER_IDS,
  establishLocalAiPrimary,
  loadAdminConfigApiKeys,
  saveAdminConfigApiKeys,
  syncAdminApiKeysToBackend,
  testLocalAiEngine,
  type AiProviderSaveInput,
} from '../lib/api';
import type {
  ExternalAiProviderId,
  LocalAiStateSummary,
  LocalAiTestResult,
  PlatformApiKeyRecord,
  PlatformApiKeysRuntimeStatus,
} from '../types';
import { PasswordInput } from './PasswordInput';

interface ApiKeysSettingsPanelProps {
  onNotify?: (type: 'success' | 'error', text: string) => void;
}

interface AiProviderCardMeta {
  id: ExternalAiProviderId;
  title: string;
  keyLabel: string;
  placeholder: string;
  backupPlaceholder: string;
  accentClass: string;
  roleLabel: string;
}

const AI_PROVIDER_META: AiProviderCardMeta[] = [
  {
    id: 'groq',
    title: 'API de Groq',
    keyLabel: 'Clave principal Groq (gsk_...)',
    placeholder: 'gsk_...',
    backupPlaceholder: 'gsk_..., gsk_...',
    accentClass: 'text-amber-600',
    roleLabel: 'Respaldo #1 (o principal sin IA Local)',
  },
  {
    id: 'gemini',
    title: 'API de Gemini AI',
    keyLabel: 'Clave principal Gemini AI (AQ....)',
    placeholder: 'AQ....',
    backupPlaceholder: 'AQ...., AQ....',
    accentClass: 'text-indigo-600',
    roleLabel: 'Respaldo #2',
  },
  {
    id: 'openrouter',
    title: 'API de OpenRouter',
    keyLabel: 'Clave principal OpenRouter (sk-or-v1-...)',
    placeholder: 'sk-or-v1-...',
    backupPlaceholder: 'sk-or-v1-..., sk-or-v1-...',
    accentClass: 'text-violet-600',
    roleLabel: 'Respaldo #3',
  },
  {
    id: 'mistral',
    title: 'API de Mistral AI',
    keyLabel: 'Clave principal Mistral',
    placeholder: 'mistral_...',
    backupPlaceholder: 'clave_1, clave_2',
    accentClass: 'text-orange-600',
    roleLabel: 'Respaldo #4',
  },
  {
    id: 'cerebras',
    title: 'API de Cerebras',
    keyLabel: 'Clave principal Cerebras (csk-...)',
    placeholder: 'csk-...',
    backupPlaceholder: 'csk-..., csk-...',
    accentClass: 'text-cyan-700',
    roleLabel: 'Respaldo #5',
  },
];

function createEmptyAiProviderState(): Record<
  ExternalAiProviderId,
  AiProviderSaveInput & { savedInDb: boolean }
> {
  return {
    groq: { apiKey: '', apiKeys: '', active: true, savedInDb: false },
    gemini: { apiKey: '', apiKeys: '', active: true, savedInDb: false },
    openrouter: { apiKey: '', apiKeys: '', active: true, savedInDb: false },
    mistral: { apiKey: '', apiKeys: '', active: true, savedInDb: false },
    cerebras: { apiKey: '', apiKeys: '', active: true, savedInDb: false },
  };
}

export const ApiKeysSettingsPanel: React.FC<ApiKeysSettingsPanelProps> = ({ onNotify }) => {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [syncing, setSyncing] = useState(false);

  const [databaseApiKey, setDatabaseApiKey] = useState('');
  const [databaseId, setDatabaseId] = useState('');
  const [projectId, setProjectId] = useState('');
  const [authDomain, setAuthDomain] = useState('');
  const [appId, setAppId] = useState('');
  const [storageBucket, setStorageBucket] = useState('');
  const [databaseActive, setDatabaseActive] = useState(true);
  const [databaseSavedInDb, setDatabaseSavedInDb] = useState(false);

  const [localAiState, setLocalAiState] = useState<LocalAiStateSummary>({
    enabled: false,
    testedOk: false,
    activePrimary: false,
    mode: 'local_sin_api',
  });
  const [localAiSavedInDb, setLocalAiSavedInDb] = useState(false);
  const [testingLocalAi, setTestingLocalAi] = useState(false);
  const [establishingLocalAi, setEstablishingLocalAi] = useState(false);
  const [localAiTestResult, setLocalAiTestResult] = useState<LocalAiTestResult | null>(null);

  const [aiProviders, setAiProviders] = useState(createEmptyAiProviderState);

  const [googleMapsApiKey, setGoogleMapsApiKey] = useState('');
  const [googleMapsActive, setGoogleMapsActive] = useState(true);
  const [mapsSavedInDb, setMapsSavedInDb] = useState(false);

  const [runtime, setRuntime] = useState<PlatformApiKeysRuntimeStatus | undefined>(undefined);
  const [statusNote, setStatusNote] = useState<{ kind: 'success' | 'error' | 'info'; text: string } | null>(null);

  const refreshAll = useCallback(async () => {
    setLoading(true);
    try {
      const bundle = await loadAdminConfigApiKeys();
      setDatabaseApiKey(bundle.database.apiKey);
      setDatabaseId(bundle.database.databaseId || '');
      setProjectId(bundle.database.projectId || '');
      setAuthDomain(bundle.database.authDomain || '');
      setAppId(bundle.database.appId || '');
      setStorageBucket(bundle.database.storageBucket || '');
      setDatabaseActive(bundle.database.active);
      setDatabaseSavedInDb(bundle.database.existsInFirestore);

      setLocalAiSavedInDb(bundle.ia_local.existsInFirestore);
      const rtLocal = bundle.runtime?.localAi;
      setLocalAiState({
        enabled: Boolean(rtLocal?.enabled ?? (bundle.ia_local.active && bundle.ia_local.habilitadaPrincipal)),
        testedOk: Boolean(rtLocal?.testedOk ?? bundle.ia_local.probadaOk),
        activePrimary: Boolean(
          rtLocal?.activePrimary ?? (bundle.ia_local.active && bundle.ia_local.habilitadaPrincipal && bundle.ia_local.probadaOk)
        ),
        mode: 'local_sin_api',
        lastTestedAt: rtLocal?.lastTestedAt || bundle.ia_local.ultimoTestAt || undefined,
        lastSummary: rtLocal?.lastSummary || bundle.ia_local.ultimoTestResumen || undefined,
      });

      const bundleByAiId: Record<ExternalAiProviderId, PlatformApiKeyRecord> = {
        groq: bundle.groq,
        gemini: bundle.gemini,
        openrouter: bundle.openrouter,
        mistral: bundle.mistral,
        cerebras: bundle.cerebras,
      };
      const nextAi = createEmptyAiProviderState();
      for (const id of AI_PROVIDER_IDS) {
        const rec = bundleByAiId[id];
        nextAi[id] = {
          apiKey: rec.apiKey,
          apiKeys: rec.apiKeys || '',
          active: rec.active,
          savedInDb: rec.existsInFirestore,
        };
      }
      setAiProviders(nextAi);

      setGoogleMapsApiKey(bundle.google_maps.apiKey);
      setGoogleMapsActive(bundle.google_maps.active);
      setMapsSavedInDb(bundle.google_maps.existsInFirestore);

      setRuntime(bundle.runtime);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'No se pudieron cargar las API Keys.';
      setStatusNote({ kind: 'error', text: msg });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshAll();
  }, [refreshAll]);

  const updateProviderField = (
    id: ExternalAiProviderId,
    patch: Partial<AiProviderSaveInput>
  ) => {
    setAiProviders((prev) => ({
      ...prev,
      [id]: {
        ...prev[id],
        ...patch,
      },
    }));
  };

  const getRuntimeProviderSummary = (
    rt: PlatformApiKeysRuntimeStatus | undefined,
    id: ExternalAiProviderId
  ) => {
    if (!rt) return null;
    if (rt.aiProviders && rt.aiProviders[id]) {
      return rt.aiProviders[id];
    }
    if (id === 'groq') {
      return {
        id: 'groq' as const,
        label: 'Groq',
        configured: rt.groqKeyCount > 0,
        keyCount: rt.groqKeyCount,
        healthyCount: rt.groqHealthyCount,
        statusCounts: rt.groqStatusCounts,
        errorMessage: rt.groqErrorMessage,
      };
    }
    if (id === 'gemini') {
      return {
        id: 'gemini' as const,
        label: 'Gemini AI',
        configured: rt.geminiKeyCount > 0,
        keyCount: rt.geminiKeyCount,
        healthyCount: rt.geminiHealthyCount,
        statusCounts: rt.geminiStatusCounts,
        errorMessage: rt.geminiErrorMessage,
      };
    }
    return null;
  };

  const summarizeAiRuntime = (rt: PlatformApiKeysRuntimeStatus, prefix: string): { ok: boolean; text: string } => {
    const activeSummaries: string[] = [];
    const failedSummaries: string[] = [];

    if (rt.localAi?.activePrimary) {
      activeSummaries.push('IA Local Firestore (Principal · Sin APIs)');
    }

    for (const meta of AI_PROVIDER_META) {
      const summary = getRuntimeProviderSummary(rt, meta.id);
      if (!summary) continue;
      if (summary.healthyCount > 0) {
        activeSummaries.push(`${meta.id} (${summary.healthyCount}/${summary.keyCount})`);
      } else if (summary.keyCount > 0) {
        failedSummaries.push(`${meta.id}: ${summary.errorMessage || 'clave inválida'}`);
      }
    }

    if (activeSummaries.length > 0) {
      return {
        ok: true,
        text: `${prefix} Motores de IA activos: ${activeSummaries.join(', ')}.`,
      };
    }
    if (failedSummaries.length > 0) {
      return {
        ok: false,
        text: `${prefix} Firestore conectado, pero las APIs de respaldo reportan: ${failedSummaries.join(' · ')}. Puedes activar IA Local arriba sin usar APIs.`,
      };
    }
    return {
      ok: false,
      text: `${prefix} Firestore conectado. Prueba y establece la IA Local gratuita o configura claves de Groq, Gemini, OpenRouter, Mistral o Cerebras.`,
    };
  };

  const handleTestLocalAi = async () => {
    if (testingLocalAi) return;
    setTestingLocalAi(true);
    setStatusNote(null);
    try {
      const result = await testLocalAiEngine();
      setLocalAiTestResult(result);
      if (result.ok) {
        const msg = `Prueba de IA Local exitosa (${result.latencyMs} ms · ${result.storesCount} tiendas, ${result.productsCount} productos). Pulsa "Establecer cambios" para activarla como IA principal.`;
        setStatusNote({ kind: 'success', text: msg });
        onNotify?.('success', msg);
      } else {
        const msg = result.errorMessage || result.summary || 'La prueba de IA Local falló.';
        setStatusNote({ kind: 'error', text: msg });
        onNotify?.('error', msg);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'No se pudo ejecutar la prueba de IA Local.';
      setLocalAiTestResult({
        ok: false,
        dbConnected: false,
        databaseId: databaseId || 'ai-studio-alexpressve',
        storesCount: 0,
        productsCount: 0,
        categoriesCount: 0,
        exchangeRateUsd: null,
        latencyMs: 0,
        testedAt: new Date().toISOString(),
        summary: msg,
        sampleQuery: '',
        sampleReply: '',
        errorMessage: msg,
      });
      setStatusNote({ kind: 'error', text: msg });
      onNotify?.('error', msg);
    } finally {
      setTestingLocalAi(false);
    }
  };

  const handleEstablishLocalAi = async (enable: boolean) => {
    if (establishingLocalAi) return;
    if (enable && !localAiTestResult?.ok) {
      setStatusNote({
        kind: 'error',
        text: 'Primero pulsa "Probar IA Local" y verifica que la prueba termine en éxito.',
      });
      return;
    }
    setEstablishingLocalAi(true);
    setStatusNote(null);
    try {
      const testedSummary =
        localAiTestResult?.summary ||
        localAiState.lastSummary ||
        'IA Local AlExpressVE verificada en Firestore';
      const testedAt =
        localAiTestResult?.testedAt || localAiState.lastTestedAt || new Date().toISOString();

      const res = await establishLocalAiPrimary({
        enabled: enable,
        testedSummary,
        testedAt,
      });
      setLocalAiSavedInDb(true);
      setLocalAiState(res.localAi);
      if (res.runtime) {
        setRuntime(res.runtime);
      }
      const msg = enable
        ? 'IA Local establecida como IA Principal en Firebase y backend (sin APIs ni pagos). Si falla, respaldan automáticamente Groq, Gemini, OpenRouter, Mistral y Cerebras.'
        : 'IA Local desactivada como principal. El sistema usará las APIs externas configuradas.';
      setStatusNote({ kind: enable ? 'success' : 'info', text: msg });
      onNotify?.('success', msg);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'No se pudo establecer el cambio de IA Local.';
      setStatusNote({ kind: 'error', text: msg });
      onNotify?.('error', msg);
    } finally {
      setEstablishingLocalAi(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    setStatusNote(null);
    try {
      const aiPayload: Record<ExternalAiProviderId, AiProviderSaveInput> = {
        groq: {
          apiKey: aiProviders.groq.apiKey,
          apiKeys: aiProviders.groq.apiKeys,
          active: aiProviders.groq.active,
        },
        gemini: {
          apiKey: aiProviders.gemini.apiKey,
          apiKeys: aiProviders.gemini.apiKeys,
          active: aiProviders.gemini.active,
        },
        openrouter: {
          apiKey: aiProviders.openrouter.apiKey,
          apiKeys: aiProviders.openrouter.apiKeys,
          active: aiProviders.openrouter.active,
        },
        mistral: {
          apiKey: aiProviders.mistral.apiKey,
          apiKeys: aiProviders.mistral.apiKeys,
          active: aiProviders.mistral.active,
        },
        cerebras: {
          apiKey: aiProviders.cerebras.apiKey,
          apiKeys: aiProviders.cerebras.apiKeys,
          active: aiProviders.cerebras.active,
        },
      };
      const res = await saveAdminConfigApiKeys({
        databaseApiKey,
        databaseId,
        projectId,
        authDomain,
        appId,
        storageBucket,
        databaseActive,
        aiProviders: aiPayload,
        googleMapsApiKey,
        googleMapsActive,
      });
      setDatabaseSavedInDb(true);
      setAiProviders((prev) => ({
        groq: { ...prev.groq, savedInDb: true },
        gemini: { ...prev.gemini, savedInDb: true },
        openrouter: { ...prev.openrouter, savedInDb: true },
        mistral: { ...prev.mistral, savedInDb: true },
        cerebras: { ...prev.cerebras, savedInDb: true },
      }));
      setMapsSavedInDb(true);
      if (res.runtime) {
        setRuntime(res.runtime);
        if (res.runtime.localAi) {
          setLocalAiState(res.runtime.localAi);
        }
        const summary = summarizeAiRuntime(
          res.runtime,
          'API Keys guardadas en configuracion_alexpress/plataforma/API Keys.'
        );
        setStatusNote({ kind: summary.ok ? 'success' : 'info', text: summary.text });
        onNotify?.(summary.ok ? 'success' : 'error', summary.text);
      } else {
        const msg = res.syncError || 'API Keys guardadas en Firestore.';
        setStatusNote({ kind: 'info', text: msg });
        onNotify?.('success', msg);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'No se pudieron guardar las API Keys.';
      setStatusNote({ kind: 'error', text: msg });
      onNotify?.('error', msg);
    } finally {
      setSaving(false);
    }
  };

  const handleSync = async () => {
    if (syncing) return;
    setSyncing(true);
    setStatusNote(null);
    try {
      const res = await syncAdminApiKeysToBackend();
      setRuntime(res);
      if (res.localAi) {
        setLocalAiState(res.localAi);
      }
      const summary = summarizeAiRuntime(res, 'Sincronizado con el servidor.');
      setStatusNote({ kind: summary.ok ? 'success' : 'info', text: summary.text });
      onNotify?.(summary.ok ? 'success' : 'error', summary.text);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'No se pudo sincronizar con el servidor.';
      setStatusNote({ kind: 'error', text: msg });
      onNotify?.('error', msg);
    } finally {
      setSyncing(false);
    }
  };

  return (
    <section className="aev-card p-6 space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="font-display text-lg font-extrabold text-slate-950 flex items-center gap-2">
            <KeyRound className="w-5 h-5 text-amber-600" />
            IA Local en Base de Datos y Subcolección API Keys
          </h3>
          <p className="text-xs text-slate-600 mt-1">
            Ruta en Firestore:{' '}
            <span className="font-mono font-semibold text-slate-800">
              configuracion_alexpress / plataforma / API Keys
            </span>{' '}
            (<span className="font-mono">database</span>, <span className="font-mono">ia_local</span>,{' '}
            <span className="font-mono">google_maps</span> y respaldo API:{' '}
            <span className="font-mono">groq, gemini, openrouter, mistral, cerebras</span> — solo Administradores).
          </p>
        </div>

        <button
          type="button"
          onClick={() => void handleSync()}
          disabled={syncing || loading}
          className="px-3.5 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-xs font-bold text-slate-800 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
        >
          {syncing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
          Sincronizar y probar servidor
        </button>
      </div>

      {statusNote && (
        <div
          className={`p-3 rounded-xl text-xs font-medium border ${
            statusNote.kind === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-950'
              : statusNote.kind === 'error'
                ? 'bg-rose-50 border-rose-200 text-rose-900'
                : 'bg-amber-50 border-amber-200 text-amber-950'
          }`}
        >
          {statusNote.text}
        </div>
      )}

      {loading ? (
        <div className="flex items-center gap-2 py-6 text-xs text-slate-600">
          <Loader2 className="w-4 h-4 animate-spin text-amber-600" />
          <span>Cargando configuracion de IA Local y API Keys desde Firestore...</span>
        </div>
      ) : (
        <form onSubmit={handleSave} className="space-y-5">
          {/* IA Local en Firestore (Sin APIs ni pagos) */}
          <div className="rounded-2xl border-2 border-emerald-300 bg-gradient-to-br from-emerald-50/90 to-slate-50 p-5 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <Cpu className="w-5 h-5 text-emerald-700" />
                  <h4 className="font-display font-extrabold text-base text-slate-950">
                    IA Local AlExpressVE (Sin APIs · Gratis · Firestore)
                  </h4>
                  <span
                    className={`px-2 py-0.5 rounded-md text-[11px] font-bold ${
                      localAiState.activePrimary
                        ? 'bg-emerald-700 text-white'
                        : 'bg-amber-100 text-amber-900 border border-amber-300'
                    }`}
                  >
                    {localAiState.activePrimary ? 'Activa como IA Principal (#1)' : 'No establecida'}
                  </span>
                </div>
                <p className="text-xs text-slate-700">
                  Motor local inteligente conectado directamente a la base de datos Firestore (tiendas, productos,
                  tasa BCV, pagos, pedidos, fiados y colas admin) sin pagar APIs ni consumir tokens externos. Si la IA
                  Local llega a fallar, las APIs de Groq, Gemini, OpenRouter, Mistral y Cerebras actúan automáticamente como respaldo.
                </p>
              </div>

              <span className="text-[11px] font-mono text-slate-600">
                {localAiSavedInDb ? 'Configurada en Firebase' : 'Sin guardar aún'}
              </span>
            </div>

            {localAiState.lastSummary && (
              <div className="rounded-xl bg-white/90 border border-emerald-200 px-3.5 py-2.5 text-xs text-slate-800">
                <p className="font-bold text-emerald-900 flex items-center gap-1.5">
                  <ShieldCheck className="w-4 h-4 text-emerald-700" />
                  Estado guardado en Firestore ({localAiState.activePrimary ? 'Principal activa' : 'Solo probada'})
                </p>
                <p className="mt-1 text-slate-700">{localAiState.lastSummary}</p>
                {localAiState.lastTestedAt && (
                  <p className="mt-0.5 text-[10px] font-mono text-slate-500">
                    Última verificación: {new Date(localAiState.lastTestedAt).toLocaleString()}
                  </p>
                )}
              </div>
            )}

            {localAiTestResult && (
              <div
                className={`rounded-xl border p-3.5 text-xs space-y-2 ${
                  localAiTestResult.ok
                    ? 'bg-white border-emerald-300 text-slate-900'
                    : 'bg-rose-50 border-rose-300 text-rose-950'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-bold flex items-center gap-1.5">
                    <CheckCircle2
                      className={`w-4 h-4 ${localAiTestResult.ok ? 'text-emerald-600' : 'text-rose-600'}`}
                    />
                    {localAiTestResult.ok
                      ? 'Resultado de Probar IA Local: TODO FUNCIONA CORRECTAMENTE'
                      : 'Resultado de Probar IA Local: FALLO DETECTADO'}
                  </span>
                  <span className="font-mono text-[11px] text-slate-600">
                    {localAiTestResult.latencyMs} ms · DB: {localAiTestResult.storesCount} tiendas,{' '}
                    {localAiTestResult.productsCount} productos
                    {localAiTestResult.exchangeRateUsd
                      ? ` · BCV Bs. ${localAiTestResult.exchangeRateUsd.toFixed(2)}`
                      : ''}
                  </span>
                </div>
                <p className="text-slate-700">{localAiTestResult.summary}</p>
                {localAiTestResult.ok && localAiTestResult.sampleReply && (
                  <div className="rounded-lg bg-slate-50 border border-slate-200 p-2.5 text-[11px] text-slate-800 space-y-1">
                    <p className="font-semibold text-slate-600">
                      Respuesta de prueba ({localAiTestResult.sampleQuery}):
                    </p>
                    <p className="whitespace-pre-wrap">{localAiTestResult.sampleReply}</p>
                  </div>
                )}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <button
                type="button"
                onClick={() => void handleTestLocalAi()}
                disabled={testingLocalAi || establishingLocalAi}
                className="px-4 py-2 rounded-xl bg-slate-950 hover:bg-slate-800 text-white text-xs font-bold inline-flex items-center gap-2 cursor-pointer disabled:opacity-60"
              >
                {testingLocalAi ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5 text-emerald-400" />}
                Probar IA Local
              </button>

              {localAiTestResult?.ok && (
                <button
                  type="button"
                  onClick={() => void handleEstablishLocalAi(true)}
                  disabled={establishingLocalAi || testingLocalAi}
                  className="px-4 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-extrabold shadow-sm inline-flex items-center gap-2 cursor-pointer disabled:opacity-60"
                >
                  {establishingLocalAi ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <CheckCircle2 className="w-3.5 h-3.5" />
                  )}
                  Establecer cambios
                </button>
              )}

              {localAiState.activePrimary && (
                <button
                  type="button"
                  onClick={() => void handleEstablishLocalAi(false)}
                  disabled={establishingLocalAi || testingLocalAi}
                  className="px-3.5 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-100 text-xs font-bold text-slate-700 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                >
                  <PowerOff className="w-3.5 h-3.5 text-slate-500" />
                  Desactivar IA Local (usar solo APIs)
                </button>
              )}
            </div>
          </div>

          {/* Infraestructura Base: Base de Datos y Google Maps */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Database className="w-4 h-4 text-emerald-700" />
                  <h4 className="font-bold text-sm text-slate-950">API de Base de Datos</h4>
                </div>
                <span className="text-[11px] font-mono text-slate-600">
                  {databaseSavedInDb ? 'En Firestore' : 'Pendiente guardar'}
                </span>
              </div>

              <div className="space-y-2 text-xs">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">API Key de Firebase / Firestore</label>
                  <PasswordInput
                    value={databaseApiKey}
                    onChange={(e) => setDatabaseApiKey(e.target.value)}
                    placeholder="AIza..."
                    className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl font-mono text-xs"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Database ID</label>
                  <input
                    type="text"
                    value={databaseId}
                    onChange={(e) => setDatabaseId(e.target.value)}
                    placeholder="ai-studio-..."
                    className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl font-mono text-xs"
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">Project ID</label>
                    <input
                      type="text"
                      value={projectId}
                      onChange={(e) => setProjectId(e.target.value)}
                      className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded-lg font-mono text-[11px]"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">Auth Domain</label>
                    <input
                      type="text"
                      value={authDomain}
                      onChange={(e) => setAuthDomain(e.target.value)}
                      className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded-lg font-mono text-[11px]"
                    />
                  </div>
                </div>
                <label className="inline-flex items-center gap-2 pt-1 font-semibold text-slate-800 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={databaseActive}
                    onChange={(e) => setDatabaseActive(e.target.checked)}
                    className="rounded border-slate-300"
                  />
                  Base de datos activa
                </label>
              </div>
            </div>

            <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <MapPin className="w-4 h-4 text-rose-600" />
                  <h4 className="font-bold text-sm text-slate-950">API de Google Maps</h4>
                </div>
                <span className="text-[11px] font-mono text-slate-600">
                  {mapsSavedInDb ? 'En Firestore' : 'Pendiente guardar'}
                </span>
              </div>

              <div className="space-y-2 text-xs">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Google Maps API Key</label>
                  <PasswordInput
                    value={googleMapsApiKey}
                    onChange={(e) => setGoogleMapsApiKey(e.target.value)}
                    placeholder="AIza..."
                    className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl font-mono text-xs"
                  />
                </div>
                {runtime && (
                  <p className="text-[11px] text-slate-700 flex items-center gap-1.5">
                    <CheckCircle2
                      className={`w-3.5 h-3.5 ${
                        runtime.googleMapsConfigured ? 'text-emerald-600' : 'text-slate-400'
                      }`}
                    />
                    {runtime.googleMapsConfigured
                      ? 'Google Maps detectado en el servidor.'
                      : 'Sin clave de Google Maps configurada.'}
                  </p>
                )}
                <label className="inline-flex items-center gap-2 pt-1 font-semibold text-slate-800 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={googleMapsActive}
                    onChange={(e) => setGoogleMapsActive(e.target.checked)}
                    className="rounded border-slate-300"
                  />
                  Google Maps activo
                </label>
              </div>
            </div>
          </div>

          {/* APIs de IA de Respaldo (si falla la IA Local) */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <h4 className="text-xs font-extrabold uppercase tracking-wide text-slate-700 flex items-center gap-1.5">
                <Bot className="w-4 h-4 text-amber-600" />
                APIs de IA en Cascada (Respaldo si falla IA Local: Groq → Gemini → OpenRouter → Mistral → Cerebras)
              </h4>
              {runtime && typeof runtime.totalHealthyAiProviders === 'number' && (
                <span className="text-[11px] font-semibold text-slate-700">
                  {runtime.totalHealthyAiProviders}/6 motores de IA listos
                </span>
              )}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
              {AI_PROVIDER_META.map((meta) => {
                const entry = aiProviders[meta.id];
                const rtSummary = getRuntimeProviderSummary(runtime, meta.id);
                return (
                  <div key={meta.id} className="rounded-2xl border border-slate-200 bg-slate-50/70 p-4 space-y-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        {meta.id === 'groq' ? (
                          <Sparkles className={`w-4 h-4 shrink-0 ${meta.accentClass}`} />
                        ) : (
                          <Bot className={`w-4 h-4 shrink-0 ${meta.accentClass}`} />
                        )}
                        <div className="min-w-0">
                          <h5 className="font-bold text-sm text-slate-950 truncate">{meta.title}</h5>
                          <span className="text-[10px] font-mono text-slate-500">{meta.roleLabel}</span>
                        </div>
                      </div>
                      <span className="text-[11px] font-mono text-slate-600 shrink-0">
                        {entry.savedInDb ? 'En Firestore' : 'Pendiente'}
                      </span>
                    </div>

                    <div className="space-y-2 text-xs">
                      <div>
                        <label className="block font-semibold text-slate-700 mb-1">{meta.keyLabel}</label>
                        <PasswordInput
                          value={entry.apiKey}
                          onChange={(e) => updateProviderField(meta.id, { apiKey: e.target.value })}
                          placeholder={meta.placeholder}
                          className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl font-mono text-xs"
                        />
                      </div>

                      <div>
                        <label className="block font-semibold text-slate-700 mb-1">
                          Claves de respaldo (opcional, separadas por coma)
                        </label>
                        <textarea
                          rows={2}
                          value={entry.apiKeys}
                          onChange={(e) => updateProviderField(meta.id, { apiKeys: e.target.value })}
                          placeholder={meta.backupPlaceholder}
                          className="w-full px-3 py-1.5 bg-white border border-slate-300 rounded-xl font-mono text-[11px]"
                        />
                      </div>

                      {rtSummary && (
                        <p className="text-[11px] text-slate-700">
                          Servidor:{' '}
                          <span className="font-semibold">
                            {rtSummary.healthyCount}/{rtSummary.keyCount} activas
                          </span>
                          {rtSummary.errorMessage && rtSummary.healthyCount === 0
                            ? ` (${rtSummary.errorMessage})`
                            : ''}
                        </p>
                      )}

                      <label className="inline-flex items-center gap-2 pt-0.5 font-semibold text-slate-800 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={entry.active}
                          onChange={(e) => updateProviderField(meta.id, { active: e.target.checked })}
                          className="rounded border-slate-300"
                        />
                        Proveedor activo
                      </label>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <p className="text-[11px] text-slate-500">
              Las claves se guardan en{' '}
              <span className="font-mono">configuracion_alexpress/plataforma/API Keys</span> y se sincronizan con el backend
              (IA Local → Groq → Gemini → OpenRouter → Mistral → Cerebras).
            </p>
            <button
              type="submit"
              disabled={saving}
              className="px-5 py-2.5 aev-btn-primary text-xs font-bold inline-flex items-center gap-2 cursor-pointer disabled:opacity-60"
            >
              {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
              Guardar API Keys en Base de Datos
            </button>
          </div>
        </form>
      )}
    </section>
  );
};
