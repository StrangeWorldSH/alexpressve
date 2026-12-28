import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  FileText,
  History,
  Loader2,
  RefreshCw,
  Save,
  Trash2,
} from 'lucide-react';
import { auth } from '../lib/firebase';
import { validateVenezuelanRifClient } from '../lib/platformLegal';

interface PlatformLegalStateDTO {
  platformRif: string;
  platformVersion: string;
  seniatVerified: false;
  rifUpdatedAt: string | null;
  rifUpdatedByEmail: string;
  lastChangeReason: string;
}

interface VersionEntryDTO {
  id: string;
  version: string;
  previousVersion: string;
  previousRif: string;
  newRif: string;
  reason: string;
  actorEmail: string;
  createdAt: string;
}

interface Props {
  adminRole: 'admin' | 'super_admin';
  onNotify: (type: 'success' | 'error', text: string) => void;
}

async function authedJson<T>(url: string, init?: RequestInit): Promise<T> {
  const token = auth.currentUser ? await auth.currentUser.getIdToken() : '';
  const resp = await fetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(init?.headers || {}),
    },
  });
  const data = (await resp.json().catch(() => ({}))) as T & { error?: string };
  if (!resp.ok) throw new Error(data.error || `Error HTTP ${resp.status}`);
  return data;
}

export const AdminPlatformRifPanel: React.FC<Props> = ({ adminRole, onNotify }) => {
  const [state, setState] = useState<PlatformLegalStateDTO | null>(null);
  const [versions, setVersions] = useState<VersionEntryDTO[]>([]);
  const [rifInput, setRifInput] = useState('');
  const [reasonInput, setReasonInput] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [confirmReplaceOpen, setConfirmReplaceOpen] = useState(false);
  const [pendingActionRif, setPendingActionRif] = useState<string | null>(null);

  const canModify = adminRole === 'super_admin';
  const validation = validateVenezuelanRifClient(rifInput);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await authedJson<{
        state: PlatformLegalStateDTO;
        versions: VersionEntryDTO[];
      }>('/api/admin/platform-legal/overview');
      setState(data.state);
      setVersions(data.versions || []);
      setRifInput(data.state.platformRif || '');
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'No se pudo cargar el RIF de plataforma.');
    } finally {
      setLoading(false);
    }
  }, [onNotify]);

  useEffect(() => {
    void load();
  }, [load]);

  const commitSave = async (targetRif: string) => {
    setSaving(true);
    try {
      const res = await authedJson<{
        ok: boolean;
        unchanged: boolean;
        versionCreated?: string;
        validationNote: string;
        state: PlatformLegalStateDTO;
      }>('/api/admin/platform-legal/rif', {
        method: 'PUT',
        body: JSON.stringify({
          rif: targetRif,
          reason: reasonInput.trim(),
        }),
      });
      setState(res.state);
      setRifInput(res.state.platformRif);
      setReasonInput('');
      setConfirmReplaceOpen(false);
      setPendingActionRif(null);
      if (res.unchanged) {
        onNotify('success', 'Sin cambios: el RIF ya estaba registrado y no se incrementó la versión.');
      } else {
        onNotify(
          'success',
          `RIF actualizado correctamente. Nueva versión de documentos: ${res.state.platformVersion}.`
        );
      }
      await load();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'No se pudo guardar el RIF.');
    } finally {
      setSaving(false);
    }
  };

  const requestSave = (targetRif: string) => {
    const check = validateVenezuelanRifClient(targetRif);
    if (!check.valid) {
      onNotify('error', check.message);
      return;
    }
    const current = state?.platformRif || '';
    if (current && current !== check.normalized) {
      setPendingActionRif(check.normalized);
      setConfirmReplaceOpen(true);
      return;
    }
    void commitSave(check.normalized);
  };

  if (loading && !state) {
    return (
      <div className="aev-card p-10 flex items-center justify-center gap-2 text-xs text-slate-600">
        <Loader2 className="w-4 h-4 animate-spin text-amber-600" />
        Cargando configuración fiscal de plataforma...
      </div>
    );
  }

  if (!state) return null;

  return (
    <div className="space-y-5">
      <div className="aev-card p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="font-display text-lg font-extrabold text-slate-950 flex items-center gap-2">
              <FileText className="w-5 h-5 text-amber-600" />
              RIF de plataforma
            </h2>
            <p className="text-xs text-slate-600 mt-1">
              Fuente única centralizada que actualiza en tiempo real los Términos y condiciones, la Política de cookies y la Política de privacidad.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <span className="px-3 py-1 rounded-xl bg-slate-950 text-amber-300 font-mono text-xs font-extrabold">
              Versión {state.platformVersion}
            </span>
            <button
              type="button"
              onClick={() => void load()}
              disabled={loading}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-300 bg-white text-xs font-bold text-slate-800 hover:bg-slate-50 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" /> Actualizar
            </button>
          </div>
        </div>

        {/* Current RIF display */}
        <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
          <div>
            <p className="text-slate-500 font-semibold">RIF actualmente configurado</p>
            {state.platformRif ? (
              <p className="font-mono font-extrabold text-base text-slate-950 mt-0.5">
                {state.platformRif}
              </p>
            ) : (
              <p className="font-semibold text-amber-900 mt-0.5">
                Datos fiscales de la plataforma pendientes de actualización.
              </p>
            )}
          </div>
          <div>
            <p className="text-slate-500 font-semibold">Última actualización</p>
            <p className="font-bold text-slate-900 mt-0.5">
              {state.rifUpdatedAt
                ? `${new Date(state.rifUpdatedAt).toLocaleString('es-VE')} (${state.rifUpdatedByEmail || 'Admin'})`
                : 'Sin modificaciones fiscales aún'}
            </p>
          </div>
        </div>

        {/* Disclaimer */}
        <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-[11px] text-amber-950 flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
          <span>
            La validación de formato y dígito Módulo-11 es exclusivamente local y <strong>no equivale a una certificación automática ante el SENIAT</strong>. No introduzcas un RIF provisional ni inventado.
          </span>
        </div>

        {/* Input Form */}
        <div className="space-y-3 text-xs">
          <div>
            <label className="block font-bold text-slate-800 mb-1">
              RIF fiscal oficial venezolano (ej. J-12345678-9)
            </label>
            <input
              type="text"
              value={rifInput}
              disabled={!canModify || saving}
              onChange={(e) => setRifInput(e.target.value)}
              placeholder="Dejar vacío mientras esté pendiente"
              className="w-full sm:w-80 px-3 py-2 rounded-xl border border-slate-300 bg-white font-mono text-sm text-slate-950"
            />
            <p
              className={`mt-1 text-[11px] font-medium ${
                validation.valid ? 'text-slate-600' : 'text-rose-700'
              }`}
            >
              {validation.message}
            </p>
          </div>

          <div>
            <label className="block font-bold text-slate-800 mb-1">
              Motivo del cambio (opcional, se registra en auditoría y versión)
            </label>
            <input
              type="text"
              maxLength={240}
              value={reasonInput}
              disabled={!canModify || saving}
              onChange={(e) => setReasonInput(e.target.value)}
              placeholder="Ej: Obtención del registro fiscal oficial de AlExpressVE"
              className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs text-slate-950"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-1">
            {canModify ? (
              <>
                <button
                  type="button"
                  disabled={saving || !validation.valid}
                  onClick={() => requestSave(rifInput)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-slate-950 hover:bg-slate-800 text-amber-300 font-bold cursor-pointer disabled:opacity-50"
                >
                  {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                  Guardar
                </button>
                {state.platformRif && (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => requestSave('')}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-rose-300 bg-rose-50 hover:bg-rose-100 text-rose-800 font-bold cursor-pointer disabled:opacity-50"
                  >
                    <Trash2 className="w-3.5 h-3.5" /> Retirar RIF
                  </button>
                )}
              </>
            ) : (
              <span className="text-[11px] font-semibold text-slate-500">
                Solo un superadministrador o administrador con permiso explícito puede modificar el RIF de plataforma.
              </span>
            )}
          </div>
        </div>

        {/* Inline Confirmation before replacing/clearing an existing RIF */}
        {confirmReplaceOpen && pendingActionRif !== null && (
          <div className="p-4 rounded-xl bg-amber-100 border border-amber-400 space-y-2.5 text-xs">
            <p className="font-extrabold text-slate-950">
              Confirmar cambio de RIF oficial existente
            </p>
            <p className="text-slate-800">
              Vas a reemplazar <strong className="font-mono">{state.platformRif}</strong> por{' '}
              <strong className="font-mono">{pendingActionRif || '(pendiente de actualización)'}</strong>.
              Esto creará una nueva versión de los documentos legales y quedará registrado en auditoría.
            </p>
            <div className="flex gap-2">
              <button
                type="button"
                disabled={saving}
                onClick={() => void commitSave(pendingActionRif)}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-slate-950 text-amber-300 font-bold cursor-pointer disabled:opacity-50"
              >
                <CheckCircle2 className="w-3.5 h-3.5" /> Confirmar y actualizar versión
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => {
                  setConfirmReplaceOpen(false);
                  setPendingActionRif(null);
                }}
                className="px-3.5 py-1.5 rounded-xl bg-white border border-slate-300 text-slate-700 font-bold cursor-pointer"
              >
                Cancelar
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Version History */}
      <div className="aev-card p-5 space-y-3 text-xs">
        <h3 className="font-extrabold text-slate-950 flex items-center gap-1.5">
          <History className="w-4 h-4 text-slate-700" />
          Historial de versiones de la plataforma ({versions.length})
        </h3>
        {versions.length === 0 ? (
          <p className="text-slate-500">
            Versión inicial {state.platformVersion} activa sin modificaciones fiscales registradas aún.
          </p>
        ) : (
          <div className="space-y-2">
            {versions.map((v) => (
              <div
                key={v.id}
                className="p-3 rounded-xl bg-slate-50 border border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
              >
                <div className="space-y-0.5">
                  <p className="font-bold text-slate-950">
                    <span className="font-mono text-amber-800">{v.version}</span>
                    {v.previousVersion ? ` (desde ${v.previousVersion})` : ''} · RIF:{' '}
                    <span className="font-mono">{v.newRif || '(pendiente)'}</span>
                  </p>
                  <p className="text-[11px] text-slate-600">{v.reason}</p>
                </div>
                <p className="text-[11px] text-slate-500 font-mono shrink-0">
                  {v.createdAt ? new Date(v.createdAt).toLocaleString('es-VE') : '—'} · {v.actorEmail}
                </p>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
