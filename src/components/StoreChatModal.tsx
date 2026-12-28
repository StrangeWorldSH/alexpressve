import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Flag,
  Loader2,
  MessageSquare,
  Send,
  ShieldCheck,
  Store,
  X,
} from 'lucide-react';
import {
  buildStoreChatId,
  mapFirebaseError,
  markStoreChatRead,
  sendStoreChatMessage,
  submitChatReport,
  subscribeStoreChatMessages,
} from '../lib/api';
import type { BuyerAccount, StoreChatMessage, StoreChatThread } from '../types';

export interface StoreChatTarget {
  merchantId: string;
  storeSlug: string;
  storeName: string;
  storeLogoUrl?: string;
}

interface StoreChatModalProps {
  buyer: BuyerAccount;
  isGuest?: boolean;
  initialTarget: StoreChatTarget | null;
  threads: StoreChatThread[];
  onClose: () => void;
  onOpenStore?: (slug: string) => void;
}

function formatMessageTime(iso: string): string {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleTimeString('es-VE', {
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

export const StoreChatModal: React.FC<StoreChatModalProps> = ({
  buyer,
  isGuest = false,
  initialTarget,
  threads,
  onClose,
  onOpenStore,
}) => {
  const [selectedTarget, setSelectedTarget] = useState<StoreChatTarget | null>(() => {
    if (initialTarget) return initialTarget;
    if (threads[0]) {
      return {
        merchantId: threads[0].merchantId,
        storeSlug: threads[0].storeSlug,
        storeName: threads[0].storeName,
        storeLogoUrl: threads[0].storeLogoUrl,
      };
    }
    return null;
  });
  const [messages, setMessages] = useState<StoreChatMessage[]>([]);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);
  const [sanctionUntil, setSanctionUntil] = useState<string | null>(null);
  const [reportOpen, setReportOpen] = useState(false);
  const [reportCategory, setReportCategory] = useState<
    'scam' | 'harassment' | 'threats' | 'spam' | 'off_platform' | 'inappropriate' | 'other'
  >('scam');
  const [reportDesc, setReportDesc] = useState('');
  const [reportBusy, setReportBusy] = useState(false);
  const attemptKeyRef = useRef<{ text: string; key: string } | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (initialTarget) {
      setSelectedTarget(initialTarget);
    }
  }, [initialTarget]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const activeChatId = useMemo(() => {
    if (!selectedTarget) return '';
    return buildStoreChatId(buyer.id, selectedTarget.merchantId);
  }, [buyer.id, selectedTarget]);

  const activeThread = useMemo(
    () => threads.find((t) => t.id === activeChatId) || null,
    [threads, activeChatId]
  );

  useEffect(() => {
    if (!activeChatId) {
      setMessages([]);
      return;
    }
    if (isGuest) {
      try {
        const raw = localStorage.getItem(`aev_guest_chat_${activeChatId}`);
        setMessages(raw ? (JSON.parse(raw) as StoreChatMessage[]) : []);
      } catch {
        setMessages([]);
      }
      setLoadingMessages(false);
      setErrorMsg(null);
      return;
    }
    setLoadingMessages(true);
    setErrorMsg(null);
    const unsub = subscribeStoreChatMessages(
      activeChatId,
      (rows) => {
        setMessages(rows);
        setLoadingMessages(false);
      },
      (err) => {
        setLoadingMessages(false);
        setErrorMsg(mapFirebaseError(err));
      }
    );
    return () => unsub();
  }, [activeChatId, isGuest]);

  useEffect(() => {
    if (isGuest) return;
    if (activeThread && activeThread.unreadBuyer > 0) {
      void markStoreChatRead(activeThread.id, 'comprador');
    }
  }, [activeThread?.id, activeThread?.unreadBuyer, isGuest]);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages]);

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedTarget || sending) return;
    const text = draft.trim();
    if (!text) return;

    if (isGuest) {
      const nowIso = new Date().toISOString();
      const guestMsg: StoreChatMessage = {
        id: `sim_msg_${Date.now()}`,
        chatId: activeChatId,
        buyerUid: buyer.id,
        merchantId: selectedTarget.merchantId,
        senderUid: buyer.id,
        senderRole: 'comprador',
        senderName: 'Invitado',
        text,
        createdAt: nowIso,
      };
      const autoReply: StoreChatMessage = {
        id: `sim_rep_${Date.now() + 1}`,
        chatId: activeChatId,
        buyerUid: buyer.id,
        merchantId: selectedTarget.merchantId,
        senderUid: selectedTarget.merchantId,
        senderRole: 'vendedor',
        senderName: selectedTarget.storeName,
        text: `Vista previa en modo invitado: tu mensaje para ${selectedTarget.storeName} se simuló localmente. Inicia sesión con una cuenta verificada para conversar en tiempo real.`,
        createdAt: nowIso,
      };
      const next = [...messages, guestMsg, autoReply];
      setMessages(next);
      try {
        localStorage.setItem(`aev_guest_chat_${activeChatId}`, JSON.stringify(next));
      } catch {
        // ignore storage quota
      }
      setDraft('');
      return;
    }

    setSending(true);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      if (!attemptKeyRef.current || attemptKeyRef.current.text !== text) {
        attemptKeyRef.current = {
          text,
          key: `chat_${Date.now()}_${Math.random().toString(36).slice(2, 12)}`,
        };
      }
      const res = await sendStoreChatMessage({
        buyerUid: buyer.id,
        buyerName: buyer.fullName,
        merchantId: selectedTarget.merchantId,
        storeSlug: selectedTarget.storeSlug,
        storeName: selectedTarget.storeName,
        storeLogoUrl: selectedTarget.storeLogoUrl,
        senderRole: 'comprador',
        senderName: buyer.fullName,
        text,
        idempotencyKey: attemptKeyRef.current.key,
      });
      attemptKeyRef.current = null;
      if (res.status === 'approved') {
        setDraft('');
      } else if (res.status === 'pending_review') {
        setDraft('');
        setNoticeMsg(
          res.reason || 'Tu mensaje quedó retenido para revisión administrativa antes de publicarse.'
        );
      } else if (res.status === 'sanctioned') {
        setSanctionUntil(res.sanctionUntil || null);
        setErrorMsg(res.reason || 'Tu mensajería está restringida temporalmente.');
      } else {
        if (res.sanctionApplied && res.sanctionUntil) {
          setSanctionUntil(res.sanctionUntil);
        }
        setErrorMsg(res.reason || 'El mensaje infringe las normas de seguridad del chat.');
      }
    } catch (err) {
      setErrorMsg(mapFirebaseError(err));
    } finally {
      setSending(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Chat directo con la tienda"
      className="fixed inset-0 z-50 bg-slate-950/65 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4"
    >
      <div className="w-full max-w-4xl h-[86vh] max-h-[700px] bg-white rounded-3xl border border-slate-200 shadow-2xl overflow-hidden flex flex-col">
        {/* Header */}
        <header className="px-4 sm:px-5 py-3.5 bg-slate-950 text-white flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-amber-400 text-slate-950 flex items-center justify-center shrink-0">
              <MessageSquare className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <p className="font-display text-sm sm:text-base font-extrabold truncate">
                {selectedTarget ? `Chat con ${selectedTarget.storeName}` : 'Mensajes con tiendas'}
              </p>
              <p className="text-[11px] text-amber-300 truncate">
                Mensajería directa en tiempo real · Los mensajes llegan a la sección Mensajería del comercio
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {selectedTarget && !isGuest && activeChatId && (
              <button
                type="button"
                onClick={() => setReportOpen((v) => !v)}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-rose-950/70 hover:bg-rose-900 border border-rose-700/60 text-xs font-bold text-rose-100 cursor-pointer"
              >
                <Flag className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Reportar</span>
              </button>
            )}
            {selectedTarget && onOpenStore && selectedTarget.storeSlug && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenStore(selectedTarget.storeSlug);
                }}
                className="hidden sm:inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-bold text-slate-100 cursor-pointer"
              >
                <Store className="w-3.5 h-3.5 text-amber-400" />
                Ver tienda
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Cerrar chat con la tienda"
              className="p-2 rounded-xl hover:bg-slate-800 text-slate-200 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </header>

        {/* Main Body */}
        <div className="flex-1 min-h-0 flex flex-col md:flex-row">
          {/* Threads list (shown if buyer has conversations) */}
          {threads.length > 0 && (
            <aside className="md:w-72 border-b md:border-b-0 md:border-r border-slate-200 bg-slate-50/80 overflow-y-auto shrink-0 max-h-40 md:max-h-none">
              <div className="px-3 py-2 text-[11px] font-extrabold uppercase tracking-wider text-slate-500 border-b border-slate-200 bg-slate-100/70">
                Tus conversaciones ({threads.length})
              </div>
              <div className="p-2 space-y-1">
                {threads.map((t) => {
                  const selected = selectedTarget?.merchantId === t.merchantId;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() =>
                        setSelectedTarget({
                          merchantId: t.merchantId,
                          storeSlug: t.storeSlug,
                          storeName: t.storeName,
                          storeLogoUrl: t.storeLogoUrl,
                        })
                      }
                      className={`w-full text-left p-2.5 rounded-xl border transition-colors cursor-pointer flex items-center gap-2.5 ${
                        selected
                          ? 'bg-amber-100 border-amber-400 text-slate-950'
                          : 'bg-white border-slate-200 hover:border-amber-300 text-slate-800'
                      }`}
                    >
                      <img
                        src={t.storeLogoUrl || './assets/aistudio/favicon_36039323.jpeg'}
                        alt={t.storeName}
                        className="w-9 h-9 rounded-lg object-cover border border-slate-200 bg-white shrink-0"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-1.5">
                          <span className="text-xs font-extrabold truncate">{t.storeName}</span>
                          {t.unreadBuyer > 0 && (
                            <span className="px-1.5 py-0.5 rounded-full bg-slate-950 text-amber-300 text-[10px] font-extrabold tabular-nums">
                              {t.unreadBuyer}
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] text-slate-500 truncate mt-0.5">{t.lastMessage}</p>
                      </div>
                    </button>
                  );
                })}
              </div>
            </aside>
          )}

          {/* Active Chat Pane */}
          <section className="flex-1 min-h-0 flex flex-col bg-white">
            {!selectedTarget ? (
              <div className="flex-1 flex flex-col items-center justify-center p-8 text-center space-y-2">
                <MessageSquare className="w-9 h-9 text-amber-500" />
                <p className="text-sm font-extrabold text-slate-900">
                  Aún no has iniciado un chat con ninguna tienda
                </p>
                <p className="text-xs text-slate-500 max-w-sm">
                  Entra en cualquier tienda verificada del marketplace y pulsa “Abrir chat con la tienda” para preguntarle directamente sobre precios, stock o delivery.
                </p>
              </div>
            ) : (
              <>
                <div
                  ref={scrollRef}
                  className="flex-1 overflow-y-auto p-4 space-y-3 bg-slate-50/70"
                >
                  {loadingMessages && messages.length === 0 ? (
                    <div className="py-10 flex items-center justify-center gap-2 text-xs text-slate-500">
                      <Loader2 className="w-4 h-4 animate-spin text-amber-600" />
                      Cargando conversación...
                    </div>
                  ) : messages.length === 0 ? (
                    <div className="p-5 rounded-2xl bg-amber-50 border border-amber-200 text-xs text-amber-950 space-y-1.5 max-w-md mx-auto my-6 text-center">
                      <p className="font-extrabold">Inicia la conversación con {selectedTarget.storeName}</p>
                      <p className="text-amber-900/90">
                        Tu mensaje llegará directamente al panel <strong>Mensajería</strong> del comercio para que te respondan por aquí.
                      </p>
                    </div>
                  ) : (
                    messages.map((m) => {
                      if (m.senderRole === 'system') {
                        return (
                          <div key={m.id} className="flex justify-center">
                            <div className="max-w-[90%] sm:max-w-[78%] rounded-2xl px-3.5 py-2.5 text-xs bg-amber-50 border border-amber-300 text-amber-950 shadow-xs space-y-1">
                              <div className="flex items-center justify-between gap-3">
                                <span className="inline-flex items-center gap-1 text-[10px] font-extrabold uppercase tracking-wide text-amber-900">
                                  <ShieldCheck className="w-3.5 h-3.5 text-amber-700" />
                                  {m.senderName || 'Sistema AlExpressVE'}
                                </span>
                                <span className="text-[10px] font-mono tabular-nums text-amber-800/80">
                                  {formatMessageTime(m.createdAt)}
                                </span>
                              </div>
                              <p className="whitespace-pre-wrap break-words leading-relaxed">{m.text}</p>
                            </div>
                          </div>
                        );
                      }
                      const isMine = m.senderRole === 'comprador';
                      return (
                        <div
                          key={m.id}
                          className={`flex ${isMine ? 'justify-end' : 'justify-start'}`}
                        >
                          <div
                            className={`max-w-[82%] sm:max-w-[72%] rounded-2xl px-3.5 py-2.5 text-xs shadow-xs ${
                              isMine
                                ? 'bg-slate-950 text-white rounded-br-xs'
                                : 'bg-white border border-slate-200 text-slate-900 rounded-bl-xs'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-3 mb-1">
                              <span
                                className={`text-[10px] font-extrabold ${
                                  isMine ? 'text-amber-300' : 'text-amber-700'
                                }`}
                              >
                                {isMine ? 'Tú' : selectedTarget.storeName}
                              </span>
                              <span className="text-[10px] font-mono tabular-nums text-slate-400">
                                {formatMessageTime(m.createdAt)}
                              </span>
                            </div>
                            <p className="whitespace-pre-wrap break-words leading-relaxed">{m.text}</p>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>

                {reportOpen && selectedTarget && !isGuest && (
                  <div className="mx-4 mt-2 p-3 rounded-2xl bg-rose-50 border border-rose-200 space-y-2 text-xs">
                    <div className="flex items-center justify-between">
                      <p className="font-extrabold text-rose-950">Reportar conversación a AlExpressVE</p>
                      <button
                        type="button"
                        onClick={() => setReportOpen(false)}
                        className="text-rose-700 cursor-pointer"
                        aria-label="Cerrar reporte"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <select
                      value={reportCategory}
                      onChange={(e) => setReportCategory(e.target.value as typeof reportCategory)}
                      className="w-full px-2.5 py-1.5 rounded-lg border border-rose-300 bg-white text-xs"
                    >
                      <option value="scam">Posible estafa o fraude</option>
                      <option value="off_platform">Intento de sacar la venta/contacto fuera de AlExpressVE</option>
                      <option value="harassment">Acoso o trato indebido</option>
                      <option value="threats">Amenazas</option>
                      <option value="spam">Spam</option>
                      <option value="inappropriate">Contenido inapropiado</option>
                      <option value="other">Otro motivo</option>
                    </select>
                    <input
                      type="text"
                      value={reportDesc}
                      onChange={(e) => setReportDesc(e.target.value)}
                      maxLength={500}
                      placeholder="Describe brevemente el problema (mín. 8 caracteres)"
                      className="w-full px-2.5 py-1.5 rounded-lg border border-rose-300 bg-white text-xs"
                    />
                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setReportOpen(false)}
                        className="px-3 py-1 rounded-lg bg-white border border-slate-300 text-slate-700 font-bold cursor-pointer"
                      >
                        Cancelar
                      </button>
                      <button
                        type="button"
                        disabled={reportBusy || reportDesc.trim().length < 8}
                        onClick={async () => {
                          setReportBusy(true);
                          setErrorMsg(null);
                          try {
                            await submitChatReport({
                              chatId: activeChatId,
                              reasonCategory: reportCategory,
                              description: reportDesc.trim(),
                            });
                            setReportDesc('');
                            setReportOpen(false);
                            setNoticeMsg('Tu denuncia fue enviada a Administración para revisión confidencial.');
                          } catch (err) {
                            setErrorMsg(mapFirebaseError(err));
                          } finally {
                            setReportBusy(false);
                          }
                        }}
                        className="px-3 py-1 rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-bold cursor-pointer disabled:opacity-50"
                      >
                        {reportBusy ? 'Enviando...' : 'Enviar denuncia'}
                      </button>
                    </div>
                  </div>
                )}

                {noticeMsg && (
                  <div className="mx-4 mt-2 p-2.5 rounded-xl bg-amber-50 border border-amber-300 text-xs text-amber-950 flex items-center gap-2">
                    <AlertCircle className="w-4 h-4 shrink-0 text-amber-600" />
                    <span className="flex-1">{noticeMsg}</span>
                    <button type="button" onClick={() => setNoticeMsg(null)} className="cursor-pointer">
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}

                {errorMsg && (
                  <div className="mx-4 mt-2 p-2.5 rounded-xl bg-red-50 border border-red-200 text-xs text-red-900 flex items-center gap-2">
                    <AlertCircle className="w-4 h-4 shrink-0 text-red-600" />
                    <span className="flex-1">{errorMsg}</span>
                    <button type="button" onClick={() => setErrorMsg(null)} className="cursor-pointer">
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}

                {sanctionUntil && (
                  <div className="mx-4 mt-2 px-3 py-2 rounded-xl bg-slate-900 text-amber-300 text-[11px] font-semibold">
                    Mensajería restringida hasta {sanctionUntil.slice(0, 10)}. Tu cuenta y compras siguen activas.
                  </div>
                )}

                <form
                  onSubmit={(e) => void handleSend(e)}
                  className="p-3 sm:p-4 border-t border-slate-200 bg-white flex items-end gap-2 shrink-0"
                >
                  <textarea
                    rows={2}
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        void handleSend(e);
                      }
                    }}
                    placeholder={`Escribe tu mensaje para ${selectedTarget.storeName}...`}
                    maxLength={1500}
                    className="flex-1 px-3.5 py-2.5 text-xs bg-slate-50 border border-slate-300 rounded-2xl resize-none focus:outline-none focus:border-amber-500 focus:bg-white"
                  />
                  <button
                    type="submit"
                    disabled={sending || !draft.trim()}
                    className="px-4 py-2.5 rounded-2xl aev-btn-primary text-xs inline-flex items-center gap-1.5 disabled:opacity-45 cursor-pointer shrink-0"
                  >
                    {sending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
                    <span>Enviar</span>
                  </button>
                </form>
              </>
            )}
          </section>
        </div>
      </div>
    </div>
  );
};
