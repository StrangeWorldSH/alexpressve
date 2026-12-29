import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Loader2,
  Play,
  RefreshCw,
  Save,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { adminApiRequest } from '../lib/api';

interface CategoryCfg {
  enabled: boolean;
  retentionHours: number;
}

interface AutoCleanupConfigDTO {
  globalEnabled: boolean;
  intervalMinutes: number;
  categories: {
    aiConversations: CategoryCfg;
    supportTickets: CategoryCfg;
    securityRequests: CategoryCfg;
    storeChats: CategoryCfg;
    supportChats: CategoryCfg;
  };
  updatedAt: string | null;
  updatedByEmail: string;
  lastRunAt: string | null;
  nextRunAt: string | null;
  lastDeletedTotal: number;
  lastErrorCount: number;
  lastErrors: string[];
  lastBreakdown: {
    aiConversations: number;
    aiMessages: number;
    supportTickets: number;
    supportReplies: number;
    securityRequests: number;
    securityMessages: number;
  };
}

interface Props {
  adminRole: 'admin' | 'super_admin';
  onNotify: (type: 'success' | 'error', text: string) => void;
}

function fmtDate(iso: string | null): string {
  if (!iso) return 'Sin ejecutar todavía';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString('es-VE');
}

export const AdminAutoCleanupPanel: React.FC<Props> = ({ adminRole, onNotify }) => {
  const [config, setConfig] = useState<AutoCleanupConfigDTO | null>(null);
  const [draft, setDraft] = useState<AutoCleanupConfigDTO | null>(null);
  const [protectedCols, setProtectedCols] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [running, setRunning] = useState(false);
  const [savedFlag, setSavedFlag] = useState(false);
  const [previewSummary, setPreviewSummary] = useState<string | null>(null);

  const canModify = adminRole === 'super_admin';
  const onNotifyRef = useRef(onNotify);
  useEffect(() => {
    onNotifyRef.current = onNotify;
  }, [onNotify]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await adminApiRequest<{
        config: AutoCleanupConfigDTO;
        protectedCollections: string[];
      }>('/api/admin/auto-cleanup/overview');
      setConfig(data.config);
      setDraft(structuredClone(data.config));
      setProtectedCols(data.protectedCollections || []);
    } catch (err) {
      onNotifyRef.current('error', err instanceof Error ? err.message : 'No se pudo cargar la configuración.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleSave = async () => {
    if (!draft) return;
    setSaving(true);
    setSavedFlag(false);
    try {
      const res = await adminApiRequest<{ ok: boolean; config: AutoCleanupConfigDTO }>(
        '/api/admin/auto-cleanup/config',
        {
          method: 'PUT',
          body: JSON.stringify({
            globalEnabled: draft.globalEnabled,
            intervalMinutes: draft.intervalMinutes,
            categories: draft.categories,
          }),
        }
      );
      setConfig(res.config);
      setDraft(structuredClone(res.config));
      setSavedFlag(true);
      onNotify('success', 'Configuración de limpieza automática guardada.');
      setTimeout(() => setSavedFlag(false), 3500);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'No se pudo guardar la configuración.');
    } finally {
      setSaving(false);
    }
  };

  const handleRun = async (dryRun: boolean) => {
    setRunning(true);
    setPreviewSummary(null);
    try {
      const res = await adminApiRequest<{
        deletedTotal: number;
        skippedGlobalDisabled: boolean;
        skippedProtected: number;
        skippedPendingOrUnresolved: number;
        errorCount: number;
      }>('/api/admin/auto-cleanup/run', {
        method: 'POST',
        body: JSON.stringify({ dryRun }),
      });
      if (res.skippedGlobalDisabled) {
        setPreviewSummary('Limpieza global desactivada: no se eliminaron documentos.');
      } else {
        setPreviewSummary(
          `${dryRun ? 'Vista previa' : 'Ejecución real'}: ${res.deletedTotal} eliminables/eliminados · ${res.skippedPendingOrUnresolved} pendientes/sin resolver · ${res.skippedProtected} protegidos · ${res.errorCount} errores.`
        );
      }
      onNotify('success', dryRun ? 'Vista previa completada.' : 'Limpieza automática ejecutada.');
      await load();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'No se pudo ejecutar la limpieza.');
    } finally {
      setRunning(false);
    }
  };

  if (loading && !draft) {
    return (
      <div className="aev-card p-10 flex items-center justify-center gap-2 text-xs text-slate-600">
        <Loader2 className="w-4 h-4 animate-spin text-amber-600" />
        Cargando configuración de limpieza automática...
      </div>
    );
  }

  if (!draft || !config) return null;

  const categoryRows: Array<{
    key: keyof AutoCleanupConfigDTO['categories'];
    title: string;
    description: string;
  }> = [
    {
      key: 'aiConversations',
      title: 'Conversaciones y mensajes del asistente',
      description:
        'Elimina registros inactivos en preguntas_ia_alexpress y sus mensajes asociados tras las horas configuradas. Omite conversaciones activas o pendientes.',
    },
    {
      key: 'supportTickets',
      title: 'Tickets de soporte resueltos',
      description:
        'Elimina tickets en estado resuelto/cerrado y sus respuestas tras las horas desde su fecha real de resolución en servidor. Protege tickets abiertos o con reembolsos activos.',
    },
    {
      key: 'securityRequests',
      title: 'Solicitudes de seguridad resueltas',
      description:
        'Incluye recuperación de PIN, apelaciones y solicitudes de cuenta resueltas, contando desde su fecha real de resolución. Nunca elimina pendientes ni cuentas creadas.',
    },
    {
      key: 'storeChats',
      title: 'Chats inactivos entre compradores y tiendas',
      description:
        'Elimina conversaciones inactivas en mensajes_tiendas y sus adjuntos seguros tras las horas configuradas (predeterminado: 24h, desactivado por seguridad hasta activarlo). Omite chats activos, en disputa, retenidos o con apelaciones.',
    },
    {
      key: 'supportChats',
      title: 'Chats de soporte inactivos',
      description:
        'Elimina hilos inactivos en soporte_chats y sus mensajes/adjuntos seguros tras las horas configuradas (predeterminado: 24h, desactivado por seguridad hasta activarlo). Protege hilos en investigación o retención legal.',
    },
  ];

  return (
    <div className="space-y-5">
      <div className="aev-card p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="font-display text-lg font-extrabold text-slate-950 flex items-center gap-2">
              <Trash2 className="w-5 h-5 text-amber-600" />
              Limpieza automática
            </h2>
            <p className="text-xs text-slate-600 mt-1">
              Ejecución centralizada y programada desde el backend (idempotente y por lotes). Nunca borra compras, pagos, evidencias, auditorías ni cuentas.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {savedFlag && (
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-100 text-emerald-800 text-xs font-bold">
                <CheckCircle2 className="w-3.5 h-3.5" /> Guardado
              </span>
            )}
            <button
              type="button"
              onClick={() => void load()}
              disabled={loading}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs font-bold text-slate-800 hover:bg-slate-50 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" /> Actualizar
            </button>
          </div>
        </div>

        {/* Status Summary */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
          <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
            <p className="text-slate-500 font-semibold">Última ejecución</p>
            <p className="font-bold text-slate-950 mt-0.5">{fmtDate(config.lastRunAt)}</p>
          </div>
          <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
            <p className="text-slate-500 font-semibold">Próxima ejecución</p>
            <p className="font-bold text-slate-950 mt-0.5 flex items-center gap-1">
              <Clock className="w-3.5 h-3.5 text-amber-600 shrink-0" />
              {draft.globalEnabled ? fmtDate(config.nextRunAt) : 'En pausa'}
            </p>
          </div>
          <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
            <p className="text-slate-500 font-semibold">Eliminados en última ejecución</p>
            <p className="font-extrabold text-slate-950 text-base mt-0.5">{config.lastDeletedTotal}</p>
          </div>
          <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
            <p className="text-slate-500 font-semibold">Errores última ejecución</p>
            <p className={`font-extrabold text-base mt-0.5 ${config.lastErrorCount > 0 ? 'text-rose-700' : 'text-emerald-700'}`}>
              {config.lastErrorCount}
            </p>
          </div>
        </div>

        {/* Global Switch */}
        <label className="flex items-center justify-between gap-3 p-4 rounded-xl bg-amber-50 border border-amber-200 text-xs cursor-pointer">
          <div>
            <p className="font-extrabold text-slate-950">Limpieza automática global</p>
            <p className="text-slate-700 mt-0.5">
              Activa o pausa todas las categorías programadas sin reiniciar el servidor.
            </p>
          </div>
          <input
            type="checkbox"
            checked={draft.globalEnabled}
            disabled={!canModify}
            onChange={(e) => setDraft({ ...draft, globalEnabled: e.target.checked })}
            className="w-5 h-5 accent-slate-950"
          />
        </label>

        {/* Per-category controls */}
        <div className="space-y-3">
          {categoryRows.map((row) => {
            const cat = draft.categories[row.key];
            return (
              <div
                key={row.key}
                className="p-4 rounded-xl bg-white border border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-4 text-xs"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex items-center gap-2.5">
                    <input
                      type="checkbox"
                      checked={cat.enabled}
                      disabled={!canModify}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          categories: {
                            ...draft.categories,
                            [row.key]: { ...cat, enabled: e.target.checked },
                          },
                        })
                      }
                      className="w-4 h-4 accent-slate-950"
                    />
                    <span className="font-extrabold text-slate-950">{row.title}</span>
                  </div>
                  <p className="text-slate-600 leading-relaxed pl-6">{row.description}</p>
                </div>

                <div className="flex items-center gap-2 shrink-0 pl-6 sm:pl-0">
                  <label className="text-slate-600 font-semibold">Retención (h)</label>
                  <input
                    type="number"
                    min={1}
                    max={720}
                    step={1}
                    disabled={!canModify}
                    value={cat.retentionHours}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        categories: {
                          ...draft.categories,
                          [row.key]: {
                            ...cat,
                            retentionHours: Math.max(1, Math.min(720, Math.floor(Number(e.target.value) || 1))),
                          },
                        },
                      })
                    }
                    className="w-20 px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white font-bold text-slate-950 text-center"
                  />
                </div>
              </div>
            );
          })}
        </div>

        {/* Action Buttons */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-200">
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void handleRun(true)}
              disabled={running}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-xs font-bold text-slate-800 cursor-pointer disabled:opacity-50"
            >
              <Play className="w-3.5 h-3.5" /> Vista previa (dry-run)
            </button>
            {canModify && (
              <button
                type="button"
                onClick={() => void handleRun(false)}
                disabled={running}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-xs font-bold text-white cursor-pointer disabled:opacity-50"
              >
                {running ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
                Ejecutar ahora
              </button>
            )}
          </div>

          {canModify ? (
            <button
              type="button"
              onClick={() => void handleSave()}
              disabled={saving}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-slate-950 hover:bg-slate-800 text-xs font-bold text-amber-300 cursor-pointer disabled:opacity-50"
            >
              {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
              Guardar configuración
            </button>
          ) : (
            <span className="text-[11px] font-semibold text-slate-500">
              Solo un superadministrador o admin con permiso explícito puede guardar cambios.
            </span>
          )}
        </div>

        {previewSummary && (
          <div className="p-3 rounded-xl bg-slate-100 border border-slate-200 text-xs font-semibold text-slate-800">
            {previewSummary}
          </div>
        )}

        {config.lastErrors.length > 0 && (
          <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-900 space-y-1">
            <p className="font-extrabold flex items-center gap-1.5">
              <AlertTriangle className="w-4 h-4 shrink-0" /> Errores de la última ejecución:
            </p>
            <ul className="list-disc pl-5 space-y-0.5 font-mono text-[11px]">
              {config.lastErrors.map((e, i) => (
                <li key={i}>{e}</li>
              ))}
            </ul>
          </div>
        )}
      </div>

      {/* Protected Collections Badge List */}
      <div className="aev-card p-4 text-xs space-y-2">
        <p className="font-extrabold text-slate-950 flex items-center gap-1.5">
          <ShieldCheck className="w-4 h-4 text-emerald-600" />
          Colecciones estrictamente protegidas (nunca se eliminan automáticamente)
        </p>
        <p className="text-[11px] text-slate-600 font-mono leading-relaxed">
          {protectedCols.join(' · ')}
        </p>
      </div>
    </div>
  );
};
