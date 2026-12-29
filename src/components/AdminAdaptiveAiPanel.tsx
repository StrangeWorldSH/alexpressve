import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  History,
  Loader2,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Trash2,
  XCircle,
} from 'lucide-react';
import {
  adminActOnPendingAttachment,
  adminFetchAdaptiveAiOverview,
  adminFetchCleanupOverview,
  adminFetchPendingAttachments,
  adminResolveHelpAiReview,
  adminReviewAdaptiveExample,
  adminReviewAdaptiveRule,
  adminRunInactiveChatCleanup,
} from '../lib/api';

type AdaptiveSubTab = 'rules' | 'examples' | 'help' | 'logs' | 'cleanup';

interface AdaptiveOverview {
  engineVersion?: string;
  knowledgeVersion?: number;
  note?: string;
  circuit?: {
    state?: string;
    lastProviderUsed?: string;
    lastFailureReason?: string;
    groq?: {
      state?: string;
      lastFailureReason?: string;
    };
  };
  counts?: {
    examplesTotal?: number;
    examplesValidated?: number;
    examplesContradicted?: number;
    rulesActive?: number;
    rulesProposed?: number;
    rulesReverted?: number;
    helpReviewsPending?: number;
  };
  rules?: Array<Record<string, unknown>>;
  examples?: Array<Record<string, unknown>>;
  contradictions?: Array<Record<string, unknown>>;
  helpReviews?: Array<Record<string, unknown>>;
  evaluationLogs?: Array<Record<string, unknown>>;
  versionHistory?: Array<Record<string, unknown>>;
}

interface CleanupOverview {
  retentionDays?: number;
  schedulerEnabled?: boolean;
  lockActive?: boolean;
  pendingAttachmentsCount?: number;
  preview?: {
    scannedCount?: number;
    eligibleCount?: number;
    skippedProtectedCount?: number;
    candidates?: Array<Record<string, unknown>>;
  };
  recentRuns?: Array<Record<string, unknown>>;
}

interface PendingAttachmentItem {
  id?: string;
  url?: string;
  provider?: string;
  publicId?: string;
  objectPath?: string;
  sourceCollection?: string;
  sourceChatId?: string;
  status?: string;
  attempts?: number;
  lastError?: string;
  lastAdminAction?: string;
  lastAdminReason?: string;
}

interface PendingAttachmentsState {
  counts?: Record<string, number>;
  items?: PendingAttachmentItem[];
}

export const AdminAdaptiveAiPanel: React.FC<{ initialTab?: AdaptiveSubTab }> = ({
  initialTab = 'rules',
}) => {
  const [tab, setTab] = useState<AdaptiveSubTab>(initialTab);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState('');
  const [noticeMsg, setNoticeMsg] = useState('');
  const [aiData, setAiData] = useState<AdaptiveOverview | null>(null);
  const [cleanupData, setCleanupData] = useState<CleanupOverview | null>(null);
  const [pendingAttachments, setPendingAttachments] = useState<PendingAttachmentsState | null>(null);
  const [reasonDrafts, setReasonDrafts] = useState<Record<string, string>>({});
  const [faqAnswerDrafts, setFaqAnswerDrafts] = useState<Record<string, string>>({});

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setErrorMsg('');
    try {
      const [aiRes, cleanRes, attachRes] = await Promise.all([
        adminFetchAdaptiveAiOverview(),
        adminFetchCleanupOverview(),
        adminFetchPendingAttachments().catch(() => ({ counts: {}, items: [] })),
      ]);
      setAiData(aiRes as unknown as AdaptiveOverview);
      setCleanupData(cleanRes as unknown as CleanupOverview);
      setPendingAttachments(attachRes as unknown as PendingAttachmentsState);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'No se pudo cargar el estado del motor adaptativo.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleRuleAction = async (ruleId: string, action: 'approve' | 'reject' | 'revert') => {
    setBusyId(ruleId);
    setErrorMsg('');
    setNoticeMsg('');
    try {
      const reason = (reasonDrafts[ruleId] || `Decisión administrativa: ${action}`).trim();
      await adminReviewAdaptiveRule(ruleId, action, reason);
      setNoticeMsg(`Regla ${ruleId} actualizada (${action}).`);
      await loadAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Error actualizando la regla.');
    } finally {
      setBusyId(null);
    }
  };

  const handleExampleAction = async (exampleId: string, action: 'validate' | 'revert') => {
    setBusyId(exampleId);
    setErrorMsg('');
    setNoticeMsg('');
    try {
      const reason = (reasonDrafts[exampleId] || `Decisión administrativa: ${action}`).trim();
      await adminReviewAdaptiveExample(exampleId, action, reason);
      setNoticeMsg(`Ejemplo ${exampleId} actualizado (${action}).`);
      await loadAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Error actualizando el ejemplo.');
    } finally {
      setBusyId(null);
    }
  };

  const handleHelpReviewAction = async (reviewId: string, action: 'approve_faq' | 'reject' | 'resolve') => {
    setBusyId(reviewId);
    setErrorMsg('');
    setNoticeMsg('');
    try {
      const reason = (reasonDrafts[reviewId] || `Revisión ayuda: ${action}`).trim();
      const correctedAnswer = (faqAnswerDrafts[reviewId] || '').trim() || undefined;
      await adminResolveHelpAiReview(reviewId, action, reason, correctedAnswer);
      setNoticeMsg(`Revisión del asistente de ayuda resuelta (${action}).`);
      await loadAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Error resolviendo la revisión.');
    } finally {
      setBusyId(null);
    }
  };

  const handleRunCleanup = async (dryRun: boolean) => {
    setBusyId(dryRun ? 'cleanup_dry' : 'cleanup_real');
    setErrorMsg('');
    setNoticeMsg('');
    try {
      const res = await adminRunInactiveChatCleanup(dryRun);
      setNoticeMsg(
        dryRun
          ? `Vista previa completada: ${Number(res.eligibleCount ?? 0)} conversación(es) elegible(s), ${Number(res.skippedProtectedCount ?? 0)} protegida(s).`
          : `Limpieza ejecutada: ${Number(res.deletedCount ?? 0)} conversación(es) eliminada(s), ${Number(res.deletedMessagesCount ?? 0)} mensaje(s), ${Number(res.skippedProtectedCount ?? 0)} protegida(s).`
      );
      await loadAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'No se pudo ejecutar la limpieza.');
    } finally {
      setBusyId(null);
    }
  };

  const handlePendingAttachmentAction = async (
    docId: string,
    action: 'retry' | 'resolve_manual' | 'mark_shared_keep'
  ) => {
    setBusyId(`att_${docId}`);
    setErrorMsg('');
    setNoticeMsg('');
    try {
      const reason = (reasonDrafts[`att_${docId}`] || `Acción administrativa: ${action}`).trim();
      const res = await adminActOnPendingAttachment(docId, action, reason);
      const nextStatus = String(res.newStatus || action);
      setNoticeMsg(`Adjunto ${docId.slice(0, 10)}… actualizado a estado "${nextStatus}".`);
      await loadAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'No se pudo actualizar el adjunto pendiente.');
    } finally {
      setBusyId(null);
    }
  };

  const attachmentStatusBadge = (status?: string) => {
    const s = String(status || 'pending');
    if (s === 'max_attempts') return 'bg-rose-100 text-rose-800 border-rose-200';
    if (s === 'pending') return 'bg-amber-100 text-amber-800 border-amber-200';
    if (s === 'skipped_shared') return 'bg-sky-100 text-sky-800 border-sky-200';
    if (s === 'deleted') return 'bg-emerald-100 text-emerald-800 border-emerald-200';
    return 'bg-slate-100 text-slate-700 border-slate-200';
  };

  const stateBadge = (state?: string) => {
    const s = String(state || 'closed');
    if (s === 'closed') return 'bg-emerald-100 text-emerald-800 border-emerald-200';
    if (s === 'half_open') return 'bg-amber-100 text-amber-800 border-amber-200';
    return 'bg-rose-100 text-rose-800 border-rose-200';
  };

  return (
    <div className="space-y-4">
      {/* Status Summary Cards */}
      <div className="rounded-2xl border border-slate-200 bg-white p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-slate-900 text-white flex items-center justify-center">
              <Bot className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-sm font-extrabold text-slate-900">
                Motor Local Adaptativo Unificado ({aiData?.engineVersion || 'adaptive-local-v2.0'})
              </h3>
              <p className="text-[11px] text-slate-500">
                {aiData?.note ||
                  'Motor determinista basado en ejemplos etiquetados, reglas versionadas y similitud normalizada (no es ML entrenado).'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void loadAll()}
            disabled={loading}
            className="px-3 py-1.5 rounded-xl border border-slate-300 bg-white text-xs font-bold text-slate-700 inline-flex items-center gap-1.5 hover:bg-slate-50 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Actualizar
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-1">
            <div className="flex items-center justify-between">
              <span className="font-bold text-slate-700">Motor principal</span>
              <span className={`px-2 py-0.5 rounded-full border text-[10px] font-bold ${stateBadge(aiData?.circuit?.state)}`}>
                {aiData?.circuit?.state || 'closed'}
              </span>
            </div>
            {aiData?.circuit?.lastFailureReason && (
              <p className="text-[10px] text-rose-700 truncate">{aiData.circuit.lastFailureReason}</p>
            )}
          </div>

          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-1">
            <div className="flex items-center justify-between">
              <span className="font-bold text-slate-700">Motor complementario</span>
              <span className={`px-2 py-0.5 rounded-full border text-[10px] font-bold ${stateBadge(aiData?.circuit?.groq?.state)}`}>
                {aiData?.circuit?.groq?.state || 'closed'}
              </span>
            </div>
            {aiData?.circuit?.groq?.lastFailureReason && (
              <p className="text-[10px] text-rose-700 truncate">{aiData.circuit.groq.lastFailureReason}</p>
            )}
          </div>

          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-1">
            <div className="flex items-center justify-between">
              <span className="font-bold text-slate-700">Conocimiento Local</span>
              <span className="px-2 py-0.5 rounded-full border border-emerald-200 bg-emerald-100 text-emerald-800 text-[10px] font-bold">
                v{aiData?.knowledgeVersion || 1}
              </span>
            </div>
            <p className="text-[10px] text-slate-600">
              {aiData?.counts?.rulesActive ?? 0} activas · {aiData?.counts?.rulesProposed ?? 0} propuestas ·{' '}
              {aiData?.counts?.examplesContradicted ?? 0} contradicciones
            </p>
          </div>
        </div>

        {/* Sub-tabs */}
        <div className="flex flex-wrap gap-1.5 pt-2 border-t border-slate-100">
          {(
            [
              { id: 'rules', label: `Reglas (${(aiData?.rules || []).length})` },
              {
                id: 'examples',
                label: `Ejemplos / Contradicciones (${aiData?.counts?.examplesTotal ?? 0})`,
              },
              {
                id: 'help',
                label: `Asistente de Ayuda (${aiData?.counts?.helpReviewsPending ?? 0})`,
              },
              { id: 'logs', label: `Historial y Logs (${(aiData?.evaluationLogs || []).length})` },
              {
                id: 'cleanup',
                label: `Limpieza 7 días (${cleanupData?.preview?.eligibleCount ?? 0})`,
              },
            ] as Array<{ id: AdaptiveSubTab; label: string }>
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold transition cursor-pointer ${
                tab === t.id
                  ? 'bg-slate-900 text-white'
                  : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {errorMsg && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-800">
          {errorMsg}
        </div>
      )}
      {noticeMsg && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-800">
          {noticeMsg}
        </div>
      )}

      {loading && !aiData ? (
        <div className="flex items-center justify-center py-10 text-slate-500 text-xs gap-2">
          <Loader2 className="w-4 h-4 animate-spin" />
          Cargando panel del motor adaptativo...
        </div>
      ) : (
        <>
          {/* RULES */}
          {tab === 'rules' && (
            <div className="space-y-2.5">
              {(aiData?.rules || []).length === 0 ? (
                <div className="rounded-xl border border-slate-200 bg-white p-6 text-center text-xs text-slate-500">
                  Aún no hay reglas aprendidas registradas.
                </div>
              ) : (
                (aiData?.rules || []).map((r) => {
                  const id = String(r.id || '');
                  const status = String(r.status || 'proposed');
                  return (
                    <div key={id} className="rounded-xl border border-slate-200 bg-white p-3.5 space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2 text-xs">
                          <ShieldCheck className="w-4 h-4 text-slate-600" />
                          <strong className="text-slate-900">
                            {String(r.domain)} / {String(r.category)}
                          </strong>
                          <span className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 font-bold text-[10px]">
                            acción: {String(r.action)}
                          </span>
                          <span
                            className={`px-2 py-0.5 rounded-md font-bold text-[10px] ${
                              status === 'active'
                                ? 'bg-emerald-100 text-emerald-800'
                                : status === 'reverted' || status === 'rejected'
                                  ? 'bg-rose-100 text-rose-800'
                                  : 'bg-amber-100 text-amber-800'
                            }`}
                          >
                            {status}
                          </span>
                          <span className="text-[10px] text-slate-500">v{Number(r.version || 1)}</span>
                        </div>
                        <span className="text-[10px] text-slate-500">
                          Proveedor: {String(r.sourceProvider || '')} · Conf: {Math.round(Number(r.confidence || 0) * 100)}%
                        </span>
                      </div>
                      <p className="text-xs text-slate-700">{String(r.justification || '')}</p>
                      <div className="flex flex-wrap gap-1">
                        {(Array.isArray(r.patterns) ? r.patterns : []).map((p, idx) => (
                          <span key={idx} className="px-2 py-0.5 rounded bg-slate-100 text-slate-600 text-[10px]">
                            {String(p)}
                          </span>
                        ))}
                      </div>
                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        <input
                          type="text"
                          placeholder="Motivo administrativo (opcional)"
                          value={reasonDrafts[id] || ''}
                          onChange={(e) => setReasonDrafts((prev) => ({ ...prev, [id]: e.target.value }))}
                          className="flex-1 min-w-[180px] px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs"
                        />
                        {status === 'proposed' && (
                          <>
                            <button
                              type="button"
                              disabled={busyId === id}
                              onClick={() => void handleRuleAction(id, 'approve')}
                              className="px-2.5 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-bold inline-flex items-center gap-1 cursor-pointer disabled:opacity-40"
                            >
                              <CheckCircle2 className="w-3.5 h-3.5" /> Aprobar
                            </button>
                            <button
                              type="button"
                              disabled={busyId === id}
                              onClick={() => void handleRuleAction(id, 'reject')}
                              className="px-2.5 py-1.5 rounded-lg bg-rose-600 text-white text-xs font-bold inline-flex items-center gap-1 cursor-pointer disabled:opacity-40"
                            >
                              <XCircle className="w-3.5 h-3.5" /> Rechazar
                            </button>
                          </>
                        )}
                        {status === 'active' && (
                          <button
                            type="button"
                            disabled={busyId === id}
                            onClick={() => void handleRuleAction(id, 'revert')}
                            className="px-2.5 py-1.5 rounded-lg bg-amber-600 text-white text-xs font-bold inline-flex items-center gap-1 cursor-pointer disabled:opacity-40"
                          >
                            <RotateCcw className="w-3.5 h-3.5" /> Revertir
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          )}

          {/* EXAMPLES & CONTRADICTIONS */}
          {tab === 'examples' && (
            <div className="space-y-2.5">
              {(aiData?.examples || []).length === 0 ? (
                <div className="rounded-xl border border-slate-200 bg-white p-6 text-center text-xs text-slate-500">
                  No hay ejemplos etiquetados todavía.
                </div>
              ) : (
                (aiData?.examples || []).map((ex) => {
                  const id = String(ex.id || '');
                  const status = String(ex.status || 'candidate');
                  return (
                    <div
                      key={id}
                      className={`rounded-xl border p-3.5 space-y-2 ${
                        status === 'contradicted'
                          ? 'border-amber-300 bg-amber-50/40'
                          : 'border-slate-200 bg-white'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div className="flex items-center gap-2">
                          {status === 'contradicted' && (
                            <AlertTriangle className="w-4 h-4 text-amber-600" />
                          )}
                          <strong className="text-slate-900">
                            {String(ex.domain)} · {String(ex.category)} ({String(ex.decision)})
                          </strong>
                          <span className="px-2 py-0.5 rounded bg-slate-100 text-[10px] font-bold">
                            {status}
                          </span>
                        </div>
                        <span className="text-[10px] text-slate-500">
                          {String(ex.sourceProvider)} ({String(ex.sourceModel || '')}) · v{Number(ex.version || 1)}
                        </span>
                      </div>
                      <p className="text-xs text-slate-800 bg-slate-50 rounded-lg p-2 border border-slate-100">
                        {String(ex.sanitizedSample || '')}
                      </p>
                      <p className="text-[11px] text-slate-600">{String(ex.justification || '')}</p>
                      <div className="flex flex-wrap gap-2">
                        {status !== 'validated' && (
                          <button
                            type="button"
                            disabled={busyId === id}
                            onClick={() => void handleExampleAction(id, 'validate')}
                            className="px-2.5 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-bold cursor-pointer disabled:opacity-40"
                          >
                            Validar
                          </button>
                        )}
                        {status !== 'reverted' && (
                          <button
                            type="button"
                            disabled={busyId === id}
                            onClick={() => void handleExampleAction(id, 'revert')}
                            className="px-2.5 py-1.5 rounded-lg bg-rose-600 text-white text-xs font-bold cursor-pointer disabled:opacity-40"
                          >
                            Revertir
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          )}

          {/* HELP AI REVIEWS */}
          {tab === 'help' && (
            <div className="space-y-2.5">
              {(aiData?.helpReviews || []).length === 0 ? (
                <div className="rounded-xl border border-slate-200 bg-white p-6 text-center text-xs text-slate-500">
                  No hay respuestas problemáticas del asistente de ayuda pendientes.
                </div>
              ) : (
                (aiData?.helpReviews || []).map((item) => {
                  const id = String(item.id || '');
                  const status = String(item.status || 'pending_review');
                  return (
                    <div key={id} className="rounded-xl border border-slate-200 bg-white p-3.5 space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <strong className="text-slate-900">{String(item.issueType || '')}</strong>
                        <span className="px-2 py-0.5 rounded bg-slate-100 text-[10px] font-bold">
                          {status} · {String(item.providerUsed || '')}
                        </span>
                      </div>
                      <p className="text-xs text-slate-800">
                        <strong>Pregunta:</strong> {String(item.questionSanitized || '')}
                      </p>
                      <p className="text-xs text-slate-600">
                        <strong>Respuesta evaluada:</strong> {String(item.replySanitized || '')}
                      </p>
                      <p className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1.5">
                        {String(item.reason || '')}
                      </p>
                      {status === 'pending_review' && (
                        <div className="space-y-2 pt-1">
                          <textarea
                            rows={2}
                            placeholder="Respuesta corregida oficial (si deseas aprobar como FAQ validada)"
                            value={faqAnswerDrafts[id] || ''}
                            onChange={(e) => setFaqAnswerDrafts((prev) => ({ ...prev, [id]: e.target.value }))}
                            className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs"
                          />
                          <div className="flex flex-wrap gap-2">
                            <button
                              type="button"
                              disabled={busyId === id}
                              onClick={() => void handleHelpReviewAction(id, 'approve_faq')}
                              className="px-2.5 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-bold cursor-pointer disabled:opacity-40"
                            >
                              Aprobar FAQ oficial
                            </button>
                            <button
                              type="button"
                              disabled={busyId === id}
                              onClick={() => void handleHelpReviewAction(id, 'resolve')}
                              className="px-2.5 py-1.5 rounded-lg bg-slate-700 text-white text-xs font-bold cursor-pointer disabled:opacity-40"
                            >
                              Marcar resuelto
                            </button>
                            <button
                              type="button"
                              disabled={busyId === id}
                              onClick={() => void handleHelpReviewAction(id, 'reject')}
                              className="px-2.5 py-1.5 rounded-lg bg-rose-600 text-white text-xs font-bold cursor-pointer disabled:opacity-40"
                            >
                              Rechazar
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          )}

          {/* HISTORY & EVALUATION LOGS */}
          {tab === 'logs' && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
              <div className="rounded-xl border border-slate-200 bg-white p-3.5 space-y-2">
                <h4 className="text-xs font-extrabold text-slate-900 flex items-center gap-1.5">
                  <History className="w-4 h-4" /> Historial de cambios de conocimiento
                </h4>
                <div className="max-h-80 overflow-y-auto space-y-1.5">
                  {(aiData?.versionHistory || []).map((v, idx) => (
                    <div key={String(v.id || idx)} className="rounded-lg bg-slate-50 border border-slate-100 p-2 text-[11px]">
                      <div className="flex justify-between font-bold text-slate-700">
                        <span>v{Number(v.version || 1)} · {String(v.action)}</span>
                        <span className="text-slate-400">{String(v.domain)}</span>
                      </div>
                      <p className="text-slate-600 mt-0.5">{String(v.summary || '')}</p>
                    </div>
                  ))}
                  {(aiData?.versionHistory || []).length === 0 && (
                    <p className="text-xs text-slate-400 py-4 text-center">Sin cambios registrados aún.</p>
                  )}
                </div>
              </div>

              <div className="rounded-xl border border-slate-200 bg-white p-3.5 space-y-2">
                <h4 className="text-xs font-extrabold text-slate-900">Evaluaciones recientes</h4>
                <div className="max-h-80 overflow-y-auto space-y-1.5">
                  {(aiData?.evaluationLogs || []).map((l, idx) => (
                    <div key={String(l.id || idx)} className="rounded-lg bg-slate-50 border border-slate-100 p-2 text-[11px]">
                      <div className="flex justify-between font-bold text-slate-700">
                        <span>{String(l.domain)} · {String(l.providerUsed)} → {String(l.decision)}</span>
                        <span className="text-slate-400">{l.fallbackUsed ? 'fallback' : 'principal'}</span>
                      </div>
                      <p className="text-slate-600 mt-0.5">{String(l.reason || '')}</p>
                    </div>
                  ))}
                  {(aiData?.evaluationLogs || []).length === 0 && (
                    <p className="text-xs text-slate-400 py-4 text-center">Sin evaluaciones recientes.</p>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* 7-DAY CLEANUP */}
          {tab === 'cleanup' && (
            <div className="space-y-3">
              <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h4 className="text-sm font-extrabold text-slate-900 flex items-center gap-1.5">
                      <Trash2 className="w-4 h-4 text-slate-700" />
                      Limpieza automática de conversaciones inactivas ({cleanupData?.retentionDays ?? 1} día(s) · configurable)
                    </h4>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Programador automático:{' '}
                      <strong>{cleanupData?.schedulerEnabled ? 'ACTIVO (configuración central)' : 'MODO SEGURO (desactivado en Limpieza automática)'}</strong>
                      {' · '}
                      Candado concurrente: <strong>{cleanupData?.lockActive ? 'En ejecución' : 'Libre'}</strong>
                      {' · '}
                      Adjuntos pendientes: <strong>{cleanupData?.pendingAttachmentsCount ?? 0}</strong>
                    </p>
                  </div>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      disabled={busyId !== null}
                      onClick={() => void handleRunCleanup(true)}
                      className="px-3 py-1.5 rounded-xl border border-slate-300 bg-white text-xs font-bold text-slate-700 cursor-pointer disabled:opacity-40"
                    >
                      Vista previa (dry-run)
                    </button>
                    <button
                      type="button"
                      disabled={busyId !== null}
                      onClick={() => void handleRunCleanup(false)}
                      className="px-3 py-1.5 rounded-xl bg-rose-600 text-white text-xs font-bold cursor-pointer disabled:opacity-40"
                    >
                      Ejecutar limpieza
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-2 text-center text-xs">
                  <div className="rounded-lg bg-slate-50 border border-slate-200 p-2.5">
                    <p className="text-lg font-extrabold text-slate-900">{cleanupData?.preview?.scannedCount ?? 0}</p>
                    <p className="text-[10px] text-slate-500">Revisadas</p>
                  </div>
                  <div className="rounded-lg bg-amber-50 border border-amber-200 p-2.5">
                    <p className="text-lg font-extrabold text-amber-800">{cleanupData?.preview?.eligibleCount ?? 0}</p>
                    <p className="text-[10px] text-amber-700">Elegibles (&gt;7 días)</p>
                  </div>
                  <div className="rounded-lg bg-emerald-50 border border-emerald-200 p-2.5">
                    <p className="text-lg font-extrabold text-emerald-800">{cleanupData?.preview?.skippedProtectedCount ?? 0}</p>
                    <p className="text-[10px] text-emerald-700">Protegidas</p>
                  </div>
                </div>

                <p className="text-[11px] text-slate-500">
                  Nunca elimina pedidos, comprobantes, pagos, pruebas de entrega, reembolsos, infracciones, sanciones ni apelaciones.
                </p>

                {(cleanupData?.preview?.candidates || []).length > 0 && (
                  <div className="space-y-1.5 max-h-56 overflow-y-auto">
                    {(cleanupData?.preview?.candidates || []).map((c, idx) => (
                      <div key={idx} className="flex items-center justify-between text-[11px] rounded-lg bg-slate-50 border border-slate-100 px-2.5 py-1.5">
                        <span className="truncate font-medium text-slate-700">
                          {String(c.collection)} / {String(c.chatId)}
                        </span>
                        <span className={c.eligible ? 'text-amber-700 font-bold' : 'text-emerald-700 font-bold'}>
                          {c.eligible ? `${String(c.inactiveDays)}d · elegible` : `protegida (${String(c.skipReason || '')})`}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h4 className="text-xs font-extrabold text-slate-900">
                      Adjuntos pendientes y recuperables (incluye max_attempts)
                    </h4>
                    <p className="text-[11px] text-slate-500 mt-0.5">
                      Los registros de auditoría nunca se eliminan; puedes reintentar o resolver manualmente.
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-1.5 text-[10px] font-bold">
                    <span className="px-2 py-0.5 rounded bg-rose-100 text-rose-800 border border-rose-200">
                      max_attempts: {Number(pendingAttachments?.counts?.max_attempts ?? 0)}
                    </span>
                    <span className="px-2 py-0.5 rounded bg-amber-100 text-amber-800 border border-amber-200">
                      pending: {Number(pendingAttachments?.counts?.pending ?? 0)}
                    </span>
                    <span className="px-2 py-0.5 rounded bg-sky-100 text-sky-800 border border-sky-200">
                      compartidos: {Number(pendingAttachments?.counts?.skipped_shared ?? 0)}
                    </span>
                    <span className="px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 border border-emerald-200">
                      eliminados: {Number(pendingAttachments?.counts?.deleted ?? 0)}
                    </span>
                    <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-700 border border-slate-200">
                      resueltos: {Number(pendingAttachments?.counts?.resolved_manual ?? 0)}
                    </span>
                  </div>
                </div>

                {(pendingAttachments?.items || []).length === 0 ? (
                  <p className="text-xs text-slate-400">No hay adjuntos registrados en la cola de auditoría.</p>
                ) : (
                  <div className="space-y-2 max-h-80 overflow-y-auto">
                    {(pendingAttachments?.items || []).map((item) => {
                      const docId = String(item.id || '');
                      const status = String(item.status || 'pending');
                      const isTerminalDeleted = status === 'deleted';
                      const draftKey = `att_${docId}`;
                      return (
                        <div key={docId} className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-2 text-xs">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2 min-w-0">
                              <span className={`px-2 py-0.5 rounded border text-[10px] font-bold ${attachmentStatusBadge(status)}`}>
                                {status}
                              </span>
                              <span className="font-bold text-slate-800 truncate">
                                {String(item.provider || 'unknown')} · {String(item.sourceCollection || '')}/{String(item.sourceChatId || '')}
                              </span>
                            </div>
                            <span className="text-[10px] text-slate-500">
                              intentos: {Number(item.attempts ?? 0)}
                            </span>
                          </div>
                          <p className="text-[11px] text-slate-700 break-all">
                            {String(item.publicId || item.objectPath || item.url || '')}
                          </p>
                          {item.lastError && (
                            <p className="text-[10px] text-rose-700">Último error: {String(item.lastError)}</p>
                          )}
                          {item.lastAdminAction && (
                            <p className="text-[10px] text-slate-500">
                              Última acción admin: {String(item.lastAdminAction)} — {String(item.lastAdminReason || '')}
                            </p>
                          )}
                          {!isTerminalDeleted && (
                            <div className="flex flex-wrap items-center gap-2 pt-1">
                              <input
                                type="text"
                                placeholder="Motivo administrativo (opcional)"
                                value={reasonDrafts[draftKey] || ''}
                                onChange={(e) =>
                                  setReasonDrafts((prev) => ({ ...prev, [draftKey]: e.target.value }))
                                }
                                className="flex-1 min-w-[160px] px-2.5 py-1 rounded-lg border border-slate-300 bg-white text-[11px]"
                              />
                              <button
                                type="button"
                                disabled={busyId === draftKey}
                                onClick={() => void handlePendingAttachmentAction(docId, 'retry')}
                                className="px-2.5 py-1 rounded-lg bg-amber-600 text-white text-[11px] font-bold cursor-pointer disabled:opacity-40"
                              >
                                Reintentar ahora
                              </button>
                              <button
                                type="button"
                                disabled={busyId === draftKey}
                                onClick={() => void handlePendingAttachmentAction(docId, 'mark_shared_keep')}
                                className="px-2.5 py-1 rounded-lg bg-sky-700 text-white text-[11px] font-bold cursor-pointer disabled:opacity-40"
                              >
                                Conservar (compartido)
                              </button>
                              <button
                                type="button"
                                disabled={busyId === draftKey}
                                onClick={() => void handlePendingAttachmentAction(docId, 'resolve_manual')}
                                className="px-2.5 py-1 rounded-lg bg-slate-700 text-white text-[11px] font-bold cursor-pointer disabled:opacity-40"
                              >
                                Marcar resuelto
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-2">
                <h4 className="text-xs font-extrabold text-slate-900">Ejecuciones recientes</h4>
                {(cleanupData?.recentRuns || []).length === 0 ? (
                  <p className="text-xs text-slate-400">No hay ejecuciones registradas aún.</p>
                ) : (
                  <div className="space-y-1.5 max-h-48 overflow-y-auto">
                    {(cleanupData?.recentRuns || []).map((r) => (
                      <div key={String(r.id)} className="flex flex-wrap justify-between text-[11px] rounded-lg bg-slate-50 border border-slate-100 px-2.5 py-1.5">
                        <span className="font-bold text-slate-700">
                          {r.dry_run ? 'SIMULACIÓN' : 'REAL'} · {String(r.run_id || r.id)}
                        </span>
                        <span className="text-slate-600">
                          elim={Number(r.deleted_count ?? 0)} · msgs={Number(r.deleted_messages_count ?? 0)} · prot={Number(r.skipped_protected_count ?? 0)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
};
