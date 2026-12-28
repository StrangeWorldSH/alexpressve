import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  Ban,
  CheckCircle2,
  Eye,
  Flag,
  Loader2,
  MessageSquare,
  RefreshCw,
  Scale,
  Search,
  Send,
  ShieldAlert,
  ShieldCheck,
  X,
  XCircle,
} from 'lucide-react';
import {
  adminApplyMessagingRestriction,
  adminFetchModerationOverview,
  adminInspectChat,
  adminLiftMessagingSanction,
  adminListChats,
  adminResolveChatReport,
  adminResolveModerationAppeal,
  adminReviewHeldChatMessage,
  adminSendChatSystemMessage,
  isOfficialSuperAdminUid,
} from '../lib/api';
import type {
  AdminChatInspectionResult,
  AdminChatSummary,
  ModerationOverviewPayload,
} from '../types';

export type ModerationSubTab = 'chats' | 'reports' | 'held' | 'infractions' | 'appeals';

interface AdminModerationPanelProps {
  activeTab: ModerationSubTab;
  adminRole?: 'admin' | 'super_admin';
  showToast: (type: 'success' | 'error', text: string) => void;
  onSelectTab?: (tab: ModerationSubTab) => void;
  onCountsChange?: (counts: {
    pendingHeld: number;
    activeSanctions: number;
    pendingAppeals: number;
    pendingReports: number;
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

function reportCategoryLabel(cat: string): string {
  switch (cat) {
    case 'scam':
      return 'Estafa / fraude';
    case 'harassment':
      return 'Acoso';
    case 'threats':
      return 'Amenazas';
    case 'spam':
      return 'Spam';
    case 'off_platform':
      return 'Contacto externo';
    case 'inappropriate':
      return 'Contenido inapropiado';
    default:
      return 'Otro';
  }
}

export const AdminModerationPanel: React.FC<AdminModerationPanelProps> = ({
  activeTab,
  adminRole = 'admin',
  showToast,
  onSelectTab,
  onCountsChange,
}) => {
  const isSuperAdmin = adminRole === 'super_admin';

  const [data, setData] = useState<ModerationOverviewPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Held / Sanctions / Appeals state
  const [reviewNotes, setReviewNotes] = useState<Record<string, string>>({});
  const [confirmInfMap, setConfirmInfMap] = useState<Record<string, boolean>>({});
  const [liftNotes, setLiftNotes] = useState<Record<string, string>>({});
  const [appealNotes, setAppealNotes] = useState<Record<string, string>>({});
  const [appealLiftMap, setAppealLiftMap] = useState<Record<string, boolean>>({});

  // Manual restriction state
  const [manualUid, setManualUid] = useState('');
  const [manualDays, setManualDays] = useState('7');
  const [manualPermanent, setManualPermanent] = useState(false);
  const [manualReason, setManualReason] = useState('');
  const [manualBusy, setManualBusy] = useState(false);

  // Reports state
  const [reportNotes, setReportNotes] = useState<Record<string, string>>({});
  const [reportDays, setReportDays] = useState<Record<string, string>>({});
  const [reportPerm, setReportPerm] = useState<Record<string, boolean>>({});

  // Centralized chats state
  const [chatSearch, setChatSearch] = useState('');
  const [chats, setChats] = useState<AdminChatSummary[]>([]);
  const [chatsLoading, setChatsLoading] = useState(false);
  const [inspectTarget, setInspectTarget] = useState<AdminChatSummary | null>(null);
  const [inspectCategory, setInspectCategory] = useState<
    'moderation' | 'support' | 'report_investigation'
  >('moderation');
  const [inspectReason, setInspectReason] = useState('');
  const [inspectBusy, setInspectBusy] = useState(false);
  const [inspected, setInspected] = useState<AdminChatInspectionResult | null>(null);
  const [sysMsgText, setSysMsgText] = useState('');
  const [sysMsgBusy, setSysMsgBusy] = useState(false);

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
        pendingReports: (overview.reports || []).filter(
          (r) => r.status === 'pending_review' || r.status === 'escalated'
        ).length,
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

  const loadChats = useCallback(async (q: string) => {
    setChatsLoading(true);
    setErrorMsg(null);
    try {
      const res = await adminListChats(q);
      setChats(res.chats || []);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'No se pudo cargar la lista de conversaciones.'
      );
    } finally {
      setChatsLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (activeTab === 'chats') {
      void loadChats(chatSearch);
    }
  }, [activeTab, loadChats]);

  const handleOpenInspectForChatId = (
    chatId: string,
    defaultCategory: 'moderation' | 'support' | 'report_investigation' = 'report_investigation'
  ) => {
    const found = chats.find((c) => c.id === chatId);
    setInspectTarget(
      found || {
        id: chatId,
        buyerUid: '',
        buyerName: 'Comprador',
        merchantUid: '',
        storeSlug: '',
        storeName: 'Tienda',
        lastMessagePreview: '',
        lastSenderRole: '',
        unreadBuyer: 0,
        unreadMerchant: 0,
        underInvestigation: true,
        updatedAt: '',
        createdAt: '',
      }
    );
    setInspectCategory(defaultCategory);
    setInspectReason('');
    setInspected(null);
    onSelectTab?.('chats');
  };

  const circuitState = data?.circuit.state;
  const reportsList = data?.reports || [];
  const restrictionHistory = data?.restrictionHistory || [];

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
          onClick={() => {
            void load();
            if (activeTab === 'chats') void loadChats(chatSearch);
          }}
          disabled={loading || chatsLoading}
          className="inline-flex items-center gap-1.5 px-3 py-1 rounded-xl bg-white border border-slate-300 text-xs font-bold text-slate-800 hover:bg-slate-50 cursor-pointer disabled:opacity-50"
        >
          {loading || chatsLoading ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
          ) : (
            <RefreshCw className="w-3.5 h-3.5" />
          )}
          Actualizar
        </button>
      </div>

      {errorMsg && (
        <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-900 flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0 text-red-600" />
          <span>{errorMsg}</span>
        </div>
      )}

      {activeTab === 'chats' ? (
        <div className="space-y-4">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void loadChats(chatSearch);
            }}
            className="flex flex-wrap gap-2 items-center"
          >
            <div className="relative flex-1 min-w-[220px]">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="search"
                value={chatSearch}
                onChange={(e) => setChatSearch(e.target.value)}
                placeholder="Buscar por comprador, tienda, UID o ID de chat..."
                className="w-full pl-9 pr-3 py-2 text-xs bg-white border border-slate-300 rounded-xl"
              />
            </div>
            <button
              type="submit"
              disabled={chatsLoading}
              className="px-4 py-2 rounded-xl bg-slate-900 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
            >
              Buscar
            </button>
          </form>

          <p className="text-[11px] text-slate-600 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2">
            Por privacidad, el listado muestra solo metadatos de conversación. Para leer los mensajes completos debes indicar un motivo legítimo que quedará registrado en <span className="font-mono">audit_logs</span>.
          </p>

          {inspectTarget && (
            <div className="p-4 rounded-2xl border-2 border-amber-400 bg-white space-y-3 text-xs shadow-sm">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="font-extrabold text-slate-950">
                    Inspección auditada · {inspectTarget.buyerName} ↔ {inspectTarget.storeName}
                  </p>
                  <p className="font-mono text-[10px] text-slate-500">Chat ID: {inspectTarget.id}</p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setInspectTarget(null);
                    setInspected(null);
                  }}
                  className="p-1 rounded-lg hover:bg-slate-100 text-slate-500 cursor-pointer"
                  aria-label="Cerrar inspección"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {!inspected ? (
                <div className="space-y-2.5">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <select
                      value={inspectCategory}
                      onChange={(e) =>
                        setInspectCategory(
                          e.target.value as 'moderation' | 'support' | 'report_investigation'
                        )
                      }
                      className="px-2.5 py-2 rounded-lg border border-slate-300 bg-slate-50 text-xs"
                    >
                      <option value="moderation">Moderación</option>
                      <option value="support">Soporte</option>
                      <option value="report_investigation">Investigación de denuncia</option>
                    </select>
                    <input
                      type="text"
                      value={inspectReason}
                      onChange={(e) => setInspectReason(e.target.value)}
                      placeholder="Motivo obligatorio de acceso (mín. 8 caracteres)"
                      maxLength={300}
                      className="sm:col-span-2 px-3 py-2 rounded-lg border border-slate-300 bg-white text-xs"
                    />
                  </div>
                  <button
                    type="button"
                    disabled={inspectBusy || inspectReason.trim().length < 8}
                    onClick={async () => {
                      setInspectBusy(true);
                      try {
                        const res = await adminInspectChat({
                          chatId: inspectTarget.id,
                          reasonCategory: inspectCategory,
                          reason: inspectReason.trim(),
                        });
                        setInspected(res);
                        showToast('success', 'Acceso registrado en auditoría.');
                      } catch (err) {
                        showToast(
                          'error',
                          err instanceof Error ? err.message : 'No se pudo inspeccionar el chat.'
                        );
                      } finally {
                        setInspectBusy(false);
                      }
                    }}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-slate-950 text-amber-300 font-bold cursor-pointer disabled:opacity-50"
                  >
                    {inspectBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Eye className="w-3.5 h-3.5" />}
                    Registrar motivo y ver mensajes
                  </button>
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="max-h-72 overflow-y-auto p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-2">
                    {inspected.messages.length === 0 ? (
                      <p className="text-center text-slate-500 py-4">Sin mensajes en esta conversación.</p>
                    ) : (
                      inspected.messages.map((m) => (
                        <div
                          key={m.id}
                          className={`p-2.5 rounded-xl border text-xs ${
                            m.senderRole === 'system'
                              ? 'bg-amber-50 border-amber-300 text-amber-950'
                              : m.senderRole === 'vendedor'
                                ? 'bg-slate-900 border-slate-800 text-white'
                                : 'bg-white border-slate-200 text-slate-900'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2 mb-0.5 text-[10px]">
                            <span className="font-extrabold">
                              {m.senderRole === 'system'
                                ? 'SISTEMA ALXPRESSVE'
                                : `${m.senderName} (${m.senderRole})`}
                            </span>
                            <span className="font-mono opacity-75">{formatDateTime(m.createdAt)}</span>
                          </div>
                          <p className="whitespace-pre-wrap break-words">{m.text}</p>
                        </div>
                      ))
                    )}
                  </div>

                  <div className="flex flex-col sm:flex-row gap-2 pt-2 border-t border-slate-200">
                    <input
                      type="text"
                      value={sysMsgText}
                      onChange={(e) => setSysMsgText(e.target.value)}
                      maxLength={1000}
                      placeholder="Enviar mensaje oficial del sistema AlExpressVE a este chat..."
                      className="flex-1 px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs"
                    />
                    <button
                      type="button"
                      disabled={sysMsgBusy || sysMsgText.trim().length < 4}
                      onClick={async () => {
                        setSysMsgBusy(true);
                        try {
                          await adminSendChatSystemMessage({
                            chatId: inspectTarget.id,
                            text: sysMsgText.trim(),
                            reason: inspectReason.trim(),
                          });
                          setSysMsgText('');
                          showToast('success', 'Mensaje oficial del sistema enviado.');
                          const refreshed = await adminInspectChat({
                            chatId: inspectTarget.id,
                            reasonCategory: inspectCategory,
                            reason: inspectReason.trim() || 'Seguimiento de mensaje del sistema',
                          });
                          setInspected(refreshed);
                        } catch (err) {
                          showToast(
                            'error',
                            err instanceof Error ? err.message : 'No se pudo enviar el mensaje.'
                          );
                        } finally {
                          setSysMsgBusy(false);
                        }
                      }}
                      className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-amber-400 hover:bg-amber-500 text-slate-950 font-bold cursor-pointer disabled:opacity-50 shrink-0"
                    >
                      {sysMsgBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                      Enviar aviso sistema
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {chatsLoading && chats.length === 0 ? (
            <div className="py-10 flex items-center justify-center gap-2 text-xs text-slate-500">
              <Loader2 className="w-4 h-4 animate-spin text-amber-600" />
              Cargando conversaciones...
            </div>
          ) : chats.length === 0 ? (
            <div className="p-8 text-center rounded-2xl border border-slate-200 bg-slate-50 text-xs text-slate-500">
              <MessageSquare className="w-6 h-6 mx-auto mb-2 text-slate-400" />
              No se encontraron conversaciones internas.
            </div>
          ) : (
            <div className="space-y-2">
              {chats.map((c) => (
                <div
                  key={c.id}
                  className="p-3.5 rounded-2xl border border-slate-200 bg-slate-50 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="font-extrabold text-slate-950">
                        {c.buyerName} ↔ {c.storeName}
                      </p>
                      {c.underInvestigation && (
                        <span className="px-2 py-0.5 rounded-md bg-rose-100 text-rose-800 text-[10px] font-extrabold">
                          En investigación
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] font-mono text-slate-500 truncate">
                      ID: {c.id} · Actualizado: {formatDateTime(c.updatedAt)}
                    </p>
                    <p className="text-[11px] text-slate-600 truncate">
                      Último rol: {c.lastSenderRole || '—'} · No leídos C:{c.unreadBuyer} / V:{c.unreadMerchant}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setInspectTarget(c);
                      setInspectCategory(c.underInvestigation ? 'report_investigation' : 'moderation');
                      setInspectReason('');
                      setInspected(null);
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-amber-300 font-bold cursor-pointer shrink-0"
                  >
                    <Eye className="w-3.5 h-3.5" />
                    Inspeccionar (auditado)
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : activeTab === 'reports' ? (
        <div className="space-y-3">
          {reportsList.length === 0 ? (
            <div className="p-8 text-center rounded-2xl border border-slate-200 bg-slate-50 text-xs text-slate-500">
              <Flag className="w-6 h-6 mx-auto mb-2 text-slate-400" />
              No hay denuncias de chat registradas.
            </div>
          ) : (
            reportsList.map((r) => {
              const isPending = r.status === 'pending_review' || r.status === 'escalated';
              return (
                <div
                  key={r.id}
                  className="p-4 rounded-2xl border border-slate-200 bg-slate-50 space-y-2.5 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="font-bold text-slate-950">
                        {reportCategoryLabel(r.reasonCategory)} · Reportado por {r.reporterName} ({r.reporterRole})
                      </p>
                      <p className="text-[11px] font-mono text-slate-500">
                        Chat: {r.chatId} · Contra: {r.reportedName} ({r.reportedUid}) · {formatDateTime(r.createdAt)}
                      </p>
                    </div>
                    <span
                      className={`px-2 py-0.5 rounded-md font-bold text-[11px] ${
                        isPending
                          ? 'bg-rose-100 text-rose-800'
                          : r.status === 'resolved'
                            ? 'bg-emerald-100 text-emerald-800'
                            : 'bg-slate-200 text-slate-700'
                      }`}
                    >
                      {r.status === 'pending_review'
                        ? 'Pendiente'
                        : r.status === 'escalated'
                          ? 'Escalada'
                          : r.status === 'resolved'
                            ? 'Resuelta'
                            : 'Desestimada'}
                    </span>
                  </div>
                  <p className="p-2.5 rounded-xl bg-white border border-slate-200 text-slate-800 whitespace-pre-wrap">
                    {r.description}
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => handleOpenInspectForChatId(r.chatId, 'report_investigation')}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white border border-slate-300 text-slate-800 font-bold hover:bg-slate-100 cursor-pointer"
                    >
                      <Eye className="w-3.5 h-3.5" />
                      Inspeccionar chat
                    </button>
                  </div>
                  {isPending ? (
                    <div className="space-y-2 pt-2 border-t border-slate-200">
                      <input
                        type="text"
                        value={reportNotes[r.id] || ''}
                        onChange={(e) =>
                          setReportNotes((prev) => ({ ...prev, [r.id]: e.target.value }))
                        }
                        placeholder="Respuesta / resolución administrativa (mín. 4 caracteres)"
                        className="w-full px-2.5 py-1.5 text-[11px] bg-white border border-slate-300 rounded-lg"
                      />
                      <div className="flex flex-wrap items-center gap-2 text-[11px]">
                        <label className="text-slate-700 font-semibold">
                          Restringir días (opcional, 0 = sin sanción):
                        </label>
                        <input
                          type="number"
                          min={0}
                          max={isSuperAdmin ? 365 : 30}
                          value={reportDays[r.id] || '0'}
                          onChange={(e) =>
                            setReportDays((prev) => ({ ...prev, [r.id]: e.target.value }))
                          }
                          className="w-20 px-2 py-1 rounded-lg border border-slate-300 bg-white"
                        />
                        {isSuperAdmin && (
                          <label className="inline-flex items-center gap-1.5 cursor-pointer text-slate-700">
                            <input
                              type="checkbox"
                              checked={Boolean(reportPerm[r.id])}
                              onChange={(e) =>
                                setReportPerm((prev) => ({ ...prev, [r.id]: e.target.checked }))
                              }
                            />
                            Permanente (solo Super Admin)
                          </label>
                        )}
                      </div>
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          disabled={busyId === r.id}
                          onClick={async () => {
                            const resp = (reportNotes[r.id] || '').trim();
                            if (resp.length < 4) {
                              showToast('error', 'Indica una resolución (mín. 4 caracteres).');
                              return;
                            }
                            setBusyId(r.id);
                            try {
                              await adminResolveChatReport({
                                reportId: r.id,
                                decision: 'resolved',
                                response: resp,
                                restrictReportedDays: Number(reportDays[r.id] || 0),
                                restrictPermanent: isSuperAdmin && Boolean(reportPerm[r.id]),
                              });
                              showToast('success', 'Denuncia resuelta.');
                              await load();
                            } catch (err) {
                              showToast(
                                'error',
                                err instanceof Error ? err.message : 'No se pudo resolver la denuncia.'
                              );
                            } finally {
                              setBusyId(null);
                            }
                          }}
                          className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold cursor-pointer disabled:opacity-50"
                        >
                          Resolver denuncia
                        </button>
                        <button
                          type="button"
                          disabled={busyId === r.id}
                          onClick={async () => {
                            const resp = (reportNotes[r.id] || '').trim();
                            if (resp.length < 4) {
                              showToast('error', 'Indica el motivo (mín. 4 caracteres).');
                              return;
                            }
                            setBusyId(r.id);
                            try {
                              await adminResolveChatReport({
                                reportId: r.id,
                                decision: 'dismissed',
                                response: resp,
                              });
                              showToast('success', 'Denuncia desestimada.');
                              await load();
                            } catch (err) {
                              showToast(
                                'error',
                                err instanceof Error ? err.message : 'No se pudo desestimar.'
                              );
                            } finally {
                              setBusyId(null);
                            }
                          }}
                          className="px-3 py-1.5 rounded-xl bg-slate-700 hover:bg-slate-800 text-white font-bold cursor-pointer disabled:opacity-50"
                        >
                          Desestimar
                        </button>
                      </div>
                    </div>
                  ) : (
                    <p className="text-[11px] text-slate-500">
                      Resuelta por {r.resolvedBy || 'Admin'} · {r.adminResponse}
                    </p>
                  )}
                </div>
              );
            })
          )}
        </div>
      ) : loading && !data ? (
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
          {/* Manual restriction form */}
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              const target = manualUid.trim();
              if (!target) return;
              if (isOfficialSuperAdminUid(target)) {
                showToast('error', 'Los superadministradores permanentes no pueden ser restringidos.');
                return;
              }
              if (manualReason.trim().length < 8) {
                showToast('error', 'Indica un motivo detallado (mín. 8 caracteres).');
                return;
              }
              setManualBusy(true);
              try {
                await adminApplyMessagingRestriction({
                  targetUid: target,
                  durationDays: Number(manualDays || 7),
                  permanent: isSuperAdmin && manualPermanent,
                  reason: manualReason.trim(),
                });
                setManualUid('');
                setManualReason('');
                setManualPermanent(false);
                showToast('success', 'Restricción temporal de mensajería aplicada.');
                await load();
              } catch (err) {
                showToast(
                  'error',
                  err instanceof Error ? err.message : 'No se pudo aplicar la restricción.'
                );
              } finally {
                setManualBusy(false);
              }
            }}
            className="p-4 rounded-2xl border border-amber-300 bg-amber-50/70 space-y-2.5 text-xs"
          >
            <p className="font-extrabold text-slate-950 flex items-center gap-1.5">
              <Ban className="w-4 h-4 text-amber-700" />
              Aplicar restricción manual de mensajería (
              {isSuperAdmin ? 'hasta 365 días o permanente' : 'máx. 30 días para admin'})
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
              <input
                type="text"
                required
                value={manualUid}
                onChange={(e) => setManualUid(e.target.value)}
                placeholder="UID del usuario"
                className="px-2.5 py-2 rounded-lg border border-slate-300 bg-white font-mono"
              />
              <input
                type="number"
                min={1}
                max={isSuperAdmin ? 365 : 30}
                disabled={manualPermanent}
                value={manualDays}
                onChange={(e) => setManualDays(e.target.value)}
                placeholder="Días"
                className="px-2.5 py-2 rounded-lg border border-slate-300 bg-white disabled:opacity-50"
              />
              <input
                type="text"
                required
                value={manualReason}
                onChange={(e) => setManualReason(e.target.value)}
                placeholder="Motivo obligatorio (mín. 8 caracteres)"
                className="sm:col-span-2 px-2.5 py-2 rounded-lg border border-slate-300 bg-white"
              />
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              {isSuperAdmin ? (
                <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-800 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={manualPermanent}
                    onChange={(e) => setManualPermanent(e.target.checked)}
                  />
                  Restricción permanente (exclusivo Super Admin)
                </label>
              ) : (
                <span className="text-[11px] text-slate-600">
                  Las restricciones mayores a 30 días o permanentes requieren Super Admin.
                </span>
              )}
              <button
                type="submit"
                disabled={manualBusy}
                className="px-4 py-1.5 rounded-xl bg-slate-950 text-amber-300 font-bold cursor-pointer disabled:opacity-50"
              >
                {manualBusy ? 'Aplicando...' : 'Aplicar restricción'}
              </button>
            </div>
          </form>

          {/* Sanctions */}
          <div className="space-y-2.5">
            <h3 className="text-sm font-extrabold text-slate-950">
              Restricciones de mensajería ({data?.sanctions.length || 0})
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

          {/* Restriction history */}
          {restrictionHistory.length > 0 && (
            <div className="space-y-2.5">
              <h3 className="text-sm font-extrabold text-slate-950">
                Historial de restricciones aplicadas y levantadas ({restrictionHistory.length})
              </h3>
              <div className="space-y-1.5">
                {restrictionHistory.map((h) => (
                  <div
                    key={h.id}
                    className="p-2.5 rounded-xl border border-slate-200 bg-white flex flex-wrap items-center justify-between gap-2 text-[11px]"
                  >
                    <div>
                      <span className="font-bold text-slate-900">
                        {h.action === 'applied' ? 'Aplicada' : 'Levantada'}
                      </span>{' '}
                      · <span className="font-mono">{h.targetUid}</span>
                      {h.action === 'applied' && (
                        <span> · {h.permanent ? 'Permanente' : `${h.durationDays}d`}</span>
                      )}{' '}
                      · {h.reason}
                    </div>
                    <span className="text-slate-500 font-mono">
                      {h.actorName} ({h.actorRole}) · {formatDateTime(h.createdAt)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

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
