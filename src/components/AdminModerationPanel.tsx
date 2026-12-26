import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Loader2,
  MessageSquare,
  RefreshCw,
  Scale,
  ShieldAlert,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import {
  adminFetchModerationOverview,
  adminLiftMessagingSanction,
  adminResolveModerationAppeal,
  adminReviewHeldChatMessage,
} from '../lib/api';
import type { ModerationOverviewPayload } from '../types';

export type ModerationSubTab = 'held' | 'infractions' | 'appeals';

interface AdminModerationPanelProps {
  activeTab: ModerationSubTab;
  showToast: (type: 'success' | 'error', text: string) => void;
  onCountsChange?: (counts: {
    pendingHeld: number;
    activeSanctions: number;
    pendingAppeals: number;
    circuitState: 'closed' | 'open' | 'half_open' | null;
  }) => void;
}

function providerLabel(provider: string): string {
  if (provider === 'gemini') return 'Gemini (principal)';
  if (provider === 'local_engine') return 'Motor local (respaldo)';
  if (provider === 'human_admin') return 'Revisión humana';
  return 'Respaldo admin';
}

function formatDateTime(iso: string): string {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleString('es-VE', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso.slice(0, 16);
  }
}

export const AdminModerationPanel: React.FC<AdminModerationPanelProps> = ({
  activeTab,
  showToast,
  onCountsChange,
}) => {
  const [data, setData] = useState<ModerationOverviewPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [reviewNotes, setReviewNotes] = useState<Record<string, string>>({});
  const [confirmInfMap, setConfirmInfMap] = useState<Record<string, boolean>>({});
  const [liftNotes, setLiftNotes] = useState<Record<string, string>>({});
  const [appealNotes, setAppealNotes] = useState<Record<string, string>>({});
  const [appealLiftMap, setAppealLiftMap] = useState<Record<string, boolean>>({});

  const load = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const overview = await adminFetchModerationOverview();
      setData(overview);
      onCountsChange?.({
        pendingHeld: overview.heldMessages.filter((m) => m.status === 'pending_review').length,
        activeSanctions: overview.sanctions.filter((s) => s.active).length,
        pendingAppeals: overview.appeals.filter((a) => a.status === 'pending_review').length,
        circuitState: overview.circuit.state,
      });
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'No se pudo cargar la información de moderación.'
      );
    } finally {
      setLoading(false);
    }
  }, [onCountsChange]);

  useEffect(() => {
    void load();
  }, [load]);

  const circuitState = data?.circuit.state;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 p-3 rounded-2xl bg-slate-100 border border-slate-200 text-xs">
        <div className="flex items-center gap-2">
          {circuitState === 'closed' ? (
            <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0" />
          ) : circuitState === 'half_open' ? (
            <RefreshCw className="w-4 h-4 text-amber-600 shrink-0" />
          ) : (
            <ShieldAlert className="w-4 h-4 text-amber-700 shrink-0" />
          )}
          <span className="font-bold text-slate-900">
            Estado del motor de moderación:{' '}
            {circuitState === 'closed'
              ? 'Gemini activo (primario)'
              : circuitState === 'half_open'
                ? 'Verificando recuperación de Gemini'
                : circuitState === 'open'
                  ? 'Respaldo determinístico local activo'
                  : 'Cargando...'}
          </span>
          {data?.circuit.lastFailureReason && circuitState !== 'closed' && (
            <span className="text-[11px] text-slate-600 hidden md:inline">
              · {data.circuit.lastFailureReason}
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={() => void load()}
          disabled={loading}
          className="inline-flex items-center gap-1.5 px-3 py-1 rounded-xl bg-white border border-slate-300 text-xs font-bold text-slate-800 hover:bg-slate-50 cursor-pointer disabled:opacity-50"
        >
          {loading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
          Actualizar
        </button>
      </div>

      {errorMsg && (
        <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-900 flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0 text-red-600" />
          <span>{errorMsg}</span>
        </div>
      )}

      {loading && !data ? (
        <div className="py-10 flex items-center justify-center gap-2 text-xs text-slate-500">
          <Loader2 className="w-4 h-4 animate-spin text-amber-600" />
          Cargando registros de moderación...
        </div>
      ) : activeTab === 'held' ? (
        <div className="space-y-3">
          {!data || data.heldMessages.length === 0 ? (
            <div className="p-8 text-center rounded-2xl border border-slate-200 bg-slate-50 text-xs text-slate-500">
              <MessageSquare className="w-6 h-6 mx-auto mb-2 text-slate-400" />
              No hay mensajes retenidos para revisión.
            </div>
          ) : (
            data.heldMessages.map((msg) => {
              const isPending = msg.status === 'pending_review';
              return (
                <div
                  key={msg.id}
                  className="p-4 rounded-2xl border border-slate-200 bg-slate-50 space-y-2.5 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="font-bold text-slate-950">
                        {msg.senderName} ({msg.senderRole}) → {msg.storeName}
                      </p>
                      <p className="text-[11px] text-slate-500 font-mono">
                        Chat: {msg.chatId} · {formatDateTime(msg.createdAt)}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="px-2 py-0.5 rounded-md bg-white border border-slate-300 text-[11px] font-bold text-slate-700">
                        {providerLabel(msg.provider)}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded-md text-[11px] font-bold ${
                          isPending
                            ? 'bg-amber-100 text-amber-950'
                            : msg.status === 'approved'
                              ? 'bg-emerald-100 text-emerald-800'
                              : 'bg-red-100 text-red-800'
                        }`}
                      >
                        {isPending ? 'Pendiente' : msg.status === 'approved' ? 'Aprobado' : 'Rechazado'}
                      </span>
                    </div>
                  </div>

                  <p className="p-2.5 rounded-xl bg-white border border-slate-200 text-slate-900 whitespace-pre-wrap">
                    {msg.text}
                  </p>
                  <p className="text-[11px] text-slate-600">
                    <strong>Motivo retención:</strong> {msg.reason}
                  </p>

                  {isPending ? (
                    <div className="space-y-2 pt-2 border-t border-slate-200">
                      <input
                        type="text"
                        value={reviewNotes[msg.id] || ''}
                        onChange={(e) =>
                          setReviewNotes((prev) => ({ ...prev, [msg.id]: e.target.value }))
                        }
                        placeholder="Observación o motivo de rechazo (mín. 4 caracteres si rechazas)"
                        className="w-full px-2.5 py-1.5 text-[11px] bg-white border border-slate-300 rounded-lg"
                      />
                      <label className="inline-flex items-center gap-2 text-[11px] text-slate-700 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={Boolean(confirmInfMap[msg.id])}
                          onChange={(e) =>
                            setConfirmInfMap((prev) => ({ ...prev, [msg.id]: e.target.checked }))
                          }
                        />
                        Si rechazas, contabilizar como infracción confirmada (5 en el mismo chat → 30 días sin mensajería)
                      </label>
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          disabled={busyId === msg.id}
                          onClick={async () => {
                            setBusyId(msg.id);
                            try {
                              await adminReviewHeldChatMessage({
                                heldId: msg.id,
                                decision: 'approved',
                                reason: reviewNotes[msg.id] || 'Aprobado por Administración.',
                              });
                              showToast('success', 'Mensaje aprobado y publicado en la conversación.');
                              await load();
                            } catch (err) {
                              showToast(
                                'error',
                                err instanceof Error ? err.message : 'No se pudo aprobar el mensaje.'
                              );
                            } finally {
                              setBusyId(null);
                            }
                          }}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold cursor-pointer disabled:opacity-50"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          Aprobar y publicar
                        </button>
                        <button
                          type="button"
                          disabled={busyId === msg.id}
                          onClick={async () => {
                            const note = (reviewNotes[msg.id] || '').trim();
                            if (note.length < 4) {
                              showToast('error', 'Indica un motivo de rechazo (mínimo 4 caracteres).');
                              return;
                            }
                            setBusyId(msg.id);
                            try {
                              await adminReviewHeldChatMessage({
                                heldId: msg.id,
                                decision: 'rejected',
                                reason: note,
                                confirmInfraction: Boolean(confirmInfMap[msg.id]),
                              });
                              showToast('success', 'Mensaje rechazado.');
                              await load();
                            } catch (err) {
                              showToast(
                                'error',
                                err instanceof Error ? err.message : 'No se pudo rechazar el mensaje.'
                              );
                            } finally {
                              setBusyId(null);
                            }
                          }}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-red-600 hover:bg-red-700 text-white font-bold cursor-pointer disabled:opacity-50"
                        >
                          <XCircle className="w-3.5 h-3.5" />
                          Rechazar
                        </button>
                      </div>
                    </div>
                  ) : (
                    <p className="text-[11px] text-slate-500">
                      Revisado por {msg.reviewedBy || 'Admin'} · {msg.reviewReason}
                    </p>
                  )}
                </div>
              );
            })
          )}
        </div>
      ) : activeTab === 'infractions' ? (
        <div className="space-y-5">
          {/* Sanctions */}
          <div className="space-y-2.5">
            <h3 className="text-sm font-extrabold text-slate-950">
              Restricciones de mensajería de 30 días ({data?.sanctions.length || 0})
            </h3>
            {!data || data.sanctions.length === 0 ? (
              <p className="p-4 rounded-2xl bg-slate-50 border border-slate-200 text-xs text-slate-500">
                No hay usuarios con restricciones de mensajería registradas.
              </p>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {data.sanctions.map((s) => (
                  <div
                    key={s.userUid}
                    className="p-4 rounded-2xl border border-slate-200 bg-slate-50 space-y-2 text-xs"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="font-bold text-slate-950">
                          {s.userName || s.userUid} ({s.userRole})
                        </p>
                        <p className="font-mono text-[10px] text-slate-500">{s.userUid}</p>
                      </div>
                      <span
                        className={`px-2 py-0.5 rounded-md font-bold text-[11px] ${
                          s.active ? 'bg-red-100 text-red-800' : 'bg-slate-200 text-slate-700'
                        }`}
                      >
                        {s.active ? 'Activa' : 'Expirada / Levantada'}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-700">{s.reason}</p>
                    <p className="text-[11px] text-slate-500">
                      Inicio: {formatDateTime(s.startDate)} · Fin: {formatDateTime(s.endDate)} · Infracciones: {s.totalInfractions}
                    </p>
                    {s.active ? (
                      <div className="flex gap-2 pt-2 border-t border-slate-200">
                        <input
                          type="text"
                          value={liftNotes[s.userUid] || ''}
                          onChange={(e) =>
                            setLiftNotes((prev) => ({ ...prev, [s.userUid]: e.target.value }))
                          }
                          placeholder="Motivo para levantar restricción"
                          className="flex-1 px-2.5 py-1.5 text-[11px] bg-white border border-slate-300 rounded-lg"
                        />
                        <button
                          type="button"
                          disabled={busyId === s.userUid}
                          onClick={async () => {
                            const note = (liftNotes[s.userUid] || '').trim();
                            if (note.length < 4) {
                              showToast('error', 'Indica un motivo (mínimo 4 caracteres).');
                              return;
                            }
                            setBusyId(s.userUid);
                            try {
                              await adminLiftMessagingSanction({
                                targetUid: s.userUid,
                                reason: note,
                              });
                              showToast('success', 'Restricción de mensajería levantada.');
                              await load();
                            } catch (err) {
                              showToast(
                                'error',
                                err instanceof Error ? err.message : 'No se pudo levantar la restricción.'
                              );
                            } finally {
                              setBusyId(null);
                            }
                          }}
                          className="px-3 py-1.5 rounded-xl bg-slate-900 text-amber-300 font-bold cursor-pointer disabled:opacity-50"
                        >
                          Levantar
                        </button>
                      </div>
                    ) : (
                      s.liftReason && (
                        <p className="text-[11px] text-emerald-700">
                          Levantada por {s.liftedBy || 'Admin'}: {s.liftReason}
                        </p>
                      )
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Infractions log */}
          <div className="space-y-2.5">
            <h3 className="text-sm font-extrabold text-slate-950">
              Historial de infracciones por usuario y chat ({data?.infractions.length || 0})
            </h3>
            {!data || data.infractions.length === 0 ? (
              <p className="p-4 rounded-2xl bg-slate-50 border border-slate-200 text-xs text-slate-500">
                No hay infracciones de chat confirmadas.
              </p>
            ) : (
              <div className="space-y-2">
                {data.infractions.map((inf) => (
                  <div
                    key={inf.id}
                    className="p-3 rounded-xl border border-slate-200 bg-white flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
                  >
                    <div className="space-y-0.5">
                      <p className="font-bold text-slate-950">
                        {inf.userName || inf.userUid} ({inf.userRole}) · Infracción {inf.chatInfractionNumber}/5
                      </p>
                      <p className="text-[11px] text-slate-600">{inf.reason}</p>
                      <p className="text-[11px] text-slate-500 font-mono">
                        Chat: {inf.chatId} · Tienda: {inf.storeName} · {formatDateTime(inf.createdAt)}
                      </p>
                    </div>
                    <span className="px-2 py-0.5 rounded-md bg-slate-100 border border-slate-200 text-[11px] font-bold text-slate-700 shrink-0">
                      {providerLabel(inf.provider)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          {!data || data.appeals.length === 0 ? (
            <div className="p-8 text-center rounded-2xl border border-slate-200 bg-slate-50 text-xs text-slate-500">
              <Scale className="w-6 h-6 mx-auto mb-2 text-slate-400" />
              No hay apelaciones de moderación registradas.
            </div>
          ) : (
            data.appeals.map((a) => {
              const isPending = a.status === 'pending_review';
              return (
                <div
                  key={a.id}
                  className="p-4 rounded-2xl border border-slate-200 bg-slate-50 space-y-2 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="font-bold text-slate-950">
                        Apelación ({a.type}) · {a.userEmail || a.userUid}
                      </p>
                      <p className="text-[11px] font-mono text-slate-500">
                        Ref: {a.referenceId} · {formatDateTime(a.createdAt)}
                      </p>
                    </div>
                    <span
                      className={`px-2 py-0.5 rounded-md font-bold text-[11px] ${
                        isPending
                          ? 'bg-amber-100 text-amber-950'
                          : a.status === 'approved'
                            ? 'bg-emerald-100 text-emerald-800'
                            : 'bg-red-100 text-red-800'
                      }`}
                    >
                      {isPending ? 'Pendiente' : a.status === 'approved' ? 'Aprobada' : 'Rechazada'}
                    </span>
                  </div>
                  <p className="p-2.5 rounded-xl bg-white border border-slate-200 text-slate-800 whitespace-pre-wrap">
                    {a.message}
                  </p>
                  {isPending ? (
                    <div className="space-y-2 pt-2 border-t border-slate-200">
                      <input
                        type="text"
                        value={appealNotes[a.id] || ''}
                        onChange={(e) =>
                          setAppealNotes((prev) => ({ ...prev, [a.id]: e.target.value }))
                        }
                        placeholder="Respuesta administrativa (mín. 4 caracteres)"
                        className="w-full px-2.5 py-1.5 text-[11px] bg-white border border-slate-300 rounded-lg"
                      />
                      <label className="inline-flex items-center gap-2 text-[11px] text-slate-700 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={Boolean(appealLiftMap[a.id])}
                          onChange={(e) =>
                            setAppealLiftMap((prev) => ({ ...prev, [a.id]: e.target.checked }))
                          }
                        />
                        Si apruebas, levantar también la restricción de mensajería activa
                      </label>
                      <div className="flex gap-2">
                        <button
                          type="button"
                          disabled={busyId === a.id}
                          onClick={async () => {
                            const resp = (appealNotes[a.id] || '').trim();
                            if (resp.length < 4) {
                              showToast('error', 'Indica una respuesta (mínimo 4 caracteres).');
                              return;
                            }
                            setBusyId(a.id);
                            try {
                              await adminResolveModerationAppeal({
                                appealId: a.id,
                                decision: 'approved',
                                response: resp,
                                liftSanction: Boolean(appealLiftMap[a.id]),
                              });
                              showToast('success', 'Apelación aprobada.');
                              await load();
                            } catch (err) {
                              showToast(
                                'error',
                                err instanceof Error ? err.message : 'No se pudo aprobar la apelación.'
                              );
                            } finally {
                              setBusyId(null);
                            }
                          }}
                          className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold cursor-pointer disabled:opacity-50"
                        >
                          Aprobar apelación
                        </button>
                        <button
                          type="button"
                          disabled={busyId === a.id}
                          onClick={async () => {
                            const resp = (appealNotes[a.id] || '').trim();
                            if (resp.length < 4) {
                              showToast('error', 'Indica una respuesta (mínimo 4 caracteres).');
                              return;
                            }
                            setBusyId(a.id);
                            try {
                              await adminResolveModerationAppeal({
                                appealId: a.id,
                                decision: 'rejected',
                                response: resp,
                              });
                              showToast('success', 'Apelación rechazada.');
                              await load();
                            } catch (err) {
                              showToast(
                                'error',
                                err instanceof Error ? err.message : 'No se pudo rechazar la apelación.'
                              );
                            } finally {
                              setBusyId(null);
                            }
                          }}
                          className="px-3 py-1.5 rounded-xl bg-red-600 hover:bg-red-700 text-white font-bold cursor-pointer disabled:opacity-50"
                        >
                          Rechazar apelación
                        </button>
                      </div>
                    </div>
                  ) : (
                    <p className="text-[11px] text-slate-500">
                      Resuelta por {a.reviewedBy || 'Admin'} · {a.adminResponse}
                    </p>
                  )}
                </div>
              );
            })
          )}
        </div>
      )}
    </div>
  );
};
