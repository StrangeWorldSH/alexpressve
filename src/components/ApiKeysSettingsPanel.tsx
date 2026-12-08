import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Database,
  KeyRound,
  Loader2,
  MapPin,
  RefreshCw,
  Save,
  Sparkles,
} from 'lucide-react';
import {
  loadAdminConfigApiKeys,
  saveAdminConfigApiKeys,
  syncAdminApiKeysToBackend,
} from '../lib/api';
import type { PlatformApiKeysRuntimeStatus } from '../types';
import { PasswordInput } from './PasswordInput';

interface ApiKeysSettingsPanelProps {
  onNotify?: (type: 'success' | 'error', text: string) => void;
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

  const [groqApiKey, setGroqApiKey] = useState('');
  const [groqApiKeys, setGroqApiKeys] = useState('');
  const [groqActive, setGroqActive] = useState(true);
  const [groqSavedInDb, setGroqSavedInDb] = useState(false);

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

      setGroqApiKey(bundle.groq.apiKey);
      setGroqApiKeys(bundle.groq.apiKeys || '');
      setGroqActive(bundle.groq.active);
      setGroqSavedInDb(bundle.groq.existsInFirestore);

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

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    setStatusNote(null);
    try {
      const res = await saveAdminConfigApiKeys({
        databaseApiKey,
        databaseId,
        projectId,
        authDomain,
        appId,
        storageBucket,
        databaseActive,
        groqApiKey,
        groqApiKeys,
        groqActive,
        googleMapsApiKey,
        googleMapsActive,
      });
      setDatabaseSavedInDb(true);
      setGroqSavedInDb(true);
      setMapsSavedInDb(true);
      if (res.runtime) {
        setRuntime(res.runtime);
        const groqOk = res.runtime.groqHealthyCount > 0;
        const msg = groqOk
          ? `API Keys guardadas en configuracion_alexpress/plataforma/API Keys. Groq activo (${res.runtime.groqHealthyCount}/${res.runtime.groqKeyCount} claves válidas).`
          : `API Keys guardadas en Firestore. ${
              res.runtime.groqKeyCount > 0
                ? `Groq devolvió ${res.runtime.groqErrorMessage || 'error de clave'}; revisa que tu clave gsk_... esté activa en console.groq.com.`
                : 'Agrega una clave Groq gsk_... para activar el asistente.'
            }`;
        setStatusNote({ kind: groqOk ? 'success' : 'info', text: msg });
        onNotify?.(groqOk ? 'success' : 'error', msg);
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
      const msg =
        res.groqHealthyCount > 0
          ? `Sincronizado con el servidor: Firestore conectado y Groq activo (${res.groqHealthyCount}/${res.groqKeyCount}).`
          : `Sincronizado. Firestore conectado${
              res.groqKeyCount > 0
                ? `, pero Groq reporta: ${res.groqErrorMessage || 'clave inválida'}.`
                : ', sin claves Groq válidas configuradas.'
            }`;
      setStatusNote({ kind: res.groqHealthyCount > 0 ? 'success' : 'info', text: msg });
      onNotify?.(res.groqHealthyCount > 0 ? 'success' : 'error', msg);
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
            Subcolección API Keys en Base de Datos
          </h3>
          <p className="text-xs text-slate-600 mt-1">
            Ruta en Firestore:{' '}
            <span className="font-mono font-semibold text-slate-800">
              configuracion_alexpress / plataforma / API Keys
            </span>{' '}
            (documentos <span className="font-mono">database</span>,{' '}
            <span className="font-mono">groq</span> y <span className="font-mono">google_maps</span>, protegidos solo para Administradores).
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
          <span>Cargando documentos de configuracion_alexpress/plataforma/API Keys...</span>
        </div>
      ) : (
        <form onSubmit={handleSave} className="space-y-4">
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            {/* 1. API de Base de Datos */}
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

            {/* 2. API de Groq */}
            <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Sparkles className="w-4 h-4 text-amber-600" />
                  <h4 className="font-bold text-sm text-slate-950">API de Groq</h4>
                </div>
                <span className="text-[11px] font-mono text-slate-600">
                  {groqSavedInDb ? 'En Firestore' : 'Pendiente guardar'}
                </span>
              </div>

              <div className="space-y-2 text-xs">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Clave principal Groq (gsk_...)</label>
                  <PasswordInput
                    value={groqApiKey}
                    onChange={(e) => setGroqApiKey(e.target.value)}
                    placeholder="gsk_..."
                    className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl font-mono text-xs"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Claves de respaldo (opcional, separadas por coma)
                  </label>
                  <textarea
                    rows={2}
                    value={groqApiKeys}
                    onChange={(e) => setGroqApiKeys(e.target.value)}
                    placeholder="gsk_..., gsk_..."
                    className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl font-mono text-[11px]"
                  />
                </div>
                {runtime && (
                  <p className="text-[11px] text-slate-700">
                    Estado en servidor:{' '}
                    <span className="font-semibold">
                      {runtime.groqHealthyCount}/{runtime.groqKeyCount} claves activas
                    </span>
                    {runtime.groqErrorMessage && runtime.groqHealthyCount === 0
                      ? ` (${runtime.groqErrorMessage})`
                      : ''}
                  </p>
                )}
                <label className="inline-flex items-center gap-2 pt-1 font-semibold text-slate-800 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={groqActive}
                    onChange={(e) => setGroqActive(e.target.checked)}
                    className="rounded border-slate-300"
                  />
                  Groq IA activo
                </label>
              </div>
            </div>

            {/* 3. API de Google Maps */}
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

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <p className="text-[11px] text-slate-500">
              Las 3 API Keys se guardan en <span className="font-mono">configuracion_alexpress/plataforma/API Keys</span> y se sincronizan con el backend para los módulos autorizados.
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
