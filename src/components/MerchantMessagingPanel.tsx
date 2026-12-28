import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  Flag,
  Loader2,
  MessageSquare,
  Search,
  Send,
  ShieldCheck,
  User,
  X,
} from 'lucide-react';
import {
  mapFirebaseError,
  markStoreChatRead,
  sendStoreChatMessage,
  submitChatReport,
  subscribeStoreChatMessages,
} from '../lib/api';
import type { MerchantAccount, StoreChatMessage, StoreChatThread } from '../types';

interface MerchantMessagingPanelProps {
  merchant: MerchantAccount;
  threads: StoreChatThread[];
  loadingThreads?: boolean;
}

function formatThreadStamp(iso: string): string {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleString('es-VE', {
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

export const MerchantMessagingPanel: React.FC<MerchantMessagingPanelProps> = ({
  merchant,
  threads,
  loadingThreads = false,
}) => {
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedChatId, setSelectedChatId] = useState<string>(() => threads[0]?.id || '');
  const [mobileThreadOpen, setMobileThreadOpen] = useState(false);
  const [messages, setMessages] = useState<StoreChatMessage[]>([]);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [replyText, setReplyText] = useState('');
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

  const filteredThreads = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    if (!q) return threads;
    return threads.filter(
      (t) =>
        t.buyerName.toLowerCase().includes(q) ||
        t.lastMessage.toLowerCase().includes(q)
    );
  }, [threads, searchTerm]);

  useEffect(() => {
    if (threads.length === 0) {
      setSelectedChatId('');
      setMobileThreadOpen(false);
      return;
    }
    if (!selectedChatId || !threads.some((t) => t.id === selectedChatId)) {
      setSelectedChatId(threads[0].id);
    }
  }, [threads, selectedChatId]);

  const selectedThread = useMemo(
    () => threads.find((t) => t.id === selectedChatId) || null,
    [threads, selectedChatId]
  );

  useEffect(() => {
    if (!selectedChatId) {
      setMessages([]);
      return;
    }
    setLoadingMessages(true);
    setErrorMsg(null);
    const unsub = subscribeStoreChatMessages(
      selectedChatId,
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
  }, [selectedChatId]);

  useEffect(() => {
    if (selectedThread && selectedThread.unreadMerchant > 0) {
      void markStoreChatRead(selectedThread.id, 'vendedor');
    }
  }, [selectedThread?.id, selectedThread?.unreadMerchant]);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages]);

  const totalUnread = useMemo(
    () => threads.reduce((acc, t) => acc + t.unreadMerchant, 0),
    [threads]
  );

  const handleSendReply = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedThread || sending) return;
    const text = replyText.trim();
    if (!text) return;

    setSending(true);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      if (!attemptKeyRef.current || attemptKeyRef.current.text !== text) {
        attemptKeyRef.current = {
          text,
          key: `mchat_${Date.now()}_${Math.random().toString(36).slice(2, 12)}`,
        };
      }
      const res = await sendStoreChatMessage({
        buyerUid: selectedThread.buyerUid,
        buyerName: selectedThread.buyerName,
        merchantId: merchant.id,
        storeSlug: merchant.slug,
        storeName: merchant.storeName,
        storeLogoUrl: merchant.logoUrl,
        senderRole: 'vendedor',
        senderName: merchant.storeName,
        text,
        idempotencyKey: attemptKeyRef.current.key,
      });
      attemptKeyRef.current = null;
      if (res.status === 'approved') {
        setReplyText('');
      } else if (res.status === 'pending_review') {
        setReplyText('');
        setNoticeMsg(
          res.reason || 'Tu respuesta quedó retenida para revisión administrativa antes de publicarse.'
        );
      } else if (res.status === 'sanctioned') {
        setSanctionUntil(res.sanctionUntil || null);
        setErrorMsg(res.reason || 'Tu mensajería está restringida temporalmente.');
      } else {
        if (res.sanctionApplied && res.sanctionUntil) {
          setSanctionUntil(res.sanctionUntil);
        }
        setErrorMsg(res.reason || 'Tu mensaje infringe las normas de seguridad del chat.');
      }
    } catch (err) {
      setErrorMsg(mapFirebaseError(err));
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Header */}
      <section className="aev-card p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-xs font-semibold text-slate-500">
            <span>{merchant.storeName}</span>
            <span aria-hidden="true">·</span>
            <span>Mensajería con clientes</span>
          </div>
          <h2 className="font-display text-2xl font-extrabold text-slate-950">
            Mensajería
          </h2>
          <p className="text-xs sm:text-sm text-slate-600 max-w-2xl">
            Aquí llegan en tiempo real todos los mensajes que envían los compradores desde el botón “Abrir chat con la tienda”.
          </p>
        </div>
        <div className="flex items-center gap-3 shrink-0 tabular-nums">
          <div className="px-3.5 py-2 rounded-2xl bg-slate-100 border border-slate-200 text-xs">
            <span className="text-slate-500 font-semibold">Chats: </span>
            <strong className="text-slate-950">{threads.length}</strong>
          </div>
          <div className="px-3.5 py-2 rounded-2xl bg-amber-100 border border-amber-300 text-xs">
            <span className="text-amber-950 font-semibold">Sin leer: </span>
            <strong className="text-slate-950">{totalUnread}</strong>
          </div>
        </div>
      </section>

      {loadingThreads && threads.length === 0 ? (
        <div className="aev-card p-12 text-center space-y-2">
          <Loader2 className="w-6 h-6 animate-spin text-amber-500 mx-auto" />
          <p className="text-xs text-slate-500">Sincronizando bandeja de mensajería...</p>
        </div>
      ) : threads.length === 0 ? (
        <div className="aev-card p-12 text-center space-y-3">
          <div className="w-12 h-12 rounded-2xl bg-amber-100 text-amber-700 flex items-center justify-center mx-auto">
            <MessageSquare className="w-6 h-6" />
          </div>
          <h3 className="font-display text-lg font-extrabold text-slate-950">
            Aún no tienes mensajes de clientes
          </h3>
          <p className="text-xs sm:text-sm text-slate-600 max-w-md mx-auto">
            Cuando un comprador pulse “Abrir chat con la tienda” en tu página pública y te escriba, la conversación aparecerá aquí al instante para que puedas responderle.
          </p>
        </div>
      ) : (
        <section className="aev-card overflow-hidden grid grid-cols-1 lg:grid-cols-12 min-h-[540px] max-h-[72vh]">
          {/* Conversations Inbox List */}
          <aside
            className={`lg:col-span-4 border-b lg:border-b-0 lg:border-r border-slate-200 bg-slate-50/70 flex flex-col min-h-0 ${
              mobileThreadOpen ? 'hidden lg:flex' : 'flex'
            }`}
          >
            <div className="p-3 border-b border-slate-200 bg-white">
              <div className="relative">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="search"
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  placeholder="Buscar cliente o mensaje..."
                  className="w-full pl-9 pr-3 py-2 text-xs border border-slate-300 rounded-xl bg-slate-50 focus:bg-white focus:outline-none focus:border-amber-500"
                />
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-2 space-y-1.5">
              {filteredThreads.length === 0 ? (
                <p className="p-6 text-center text-xs text-slate-500">
                  No hay conversaciones que coincidan con “{searchTerm}”.
                </p>
              ) : (
                filteredThreads.map((t) => {
                  const selected = t.id === selectedChatId;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => {
                        setSelectedChatId(t.id);
                        setMobileThreadOpen(true);
                      }}
                      className={`w-full text-left p-3 rounded-2xl border transition-colors cursor-pointer space-y-1 ${
                        selected
                          ? 'bg-amber-100 border-amber-400 text-slate-950'
                          : 'bg-white border-slate-200 hover:border-amber-300 text-slate-800'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 text-xs font-extrabold truncate">
                          <User className="w-3.5 h-3.5 text-amber-700 shrink-0" />
                          <span className="truncate">{t.buyerName}</span>
                        </span>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {t.unreadMerchant > 0 && (
                            <span className="px-2 py-0.5 rounded-full bg-slate-950 text-amber-300 text-[10px] font-extrabold tabular-nums">
                              {t.unreadMerchant}
                            </span>
                          )}
                        </div>
                      </div>
                      <p className="text-[11px] text-slate-600 truncate">
                        {t.lastSenderRole === 'vendedor' ? 'Tú: ' : ''}
                        {t.lastMessage}
                      </p>
                      <p className="text-[10px] font-mono text-slate-400 tabular-nums">
                        {formatThreadStamp(t.updatedAt)}
                      </p>
                    </button>
                  );
                })
              )}
            </div>
          </aside>

          {/* Active Conversation Pane */}
          <div
            className={`lg:col-span-8 flex flex-col min-h-0 bg-white ${
              mobileThreadOpen ? 'flex' : 'hidden lg:flex'
            }`}
          >
            {!selectedThread ? (
              <div className="flex-1 flex items-center justify-center p-8 text-xs text-slate-500">
                Selecciona una conversación a la izquierda para responder.
              </div>
            ) : (
              <>
                <header className="px-4 py-3 border-b border-slate-200 flex items-center justify-between gap-3 bg-white shrink-0">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <button
                      type="button"
                      onClick={() => setMobileThreadOpen(false)}
                      aria-label="Volver a conversaciones"
                      className="lg:hidden p-1.5 rounded-lg bg-slate-100 text-slate-700 cursor-pointer"
                    >
                      <ArrowLeft className="w-4 h-4" />
                    </button>
                    <div className="w-9 h-9 rounded-xl bg-amber-100 text-amber-800 flex items-center justify-center shrink-0">
                      <User className="w-4 h-4" />
                    </div>
                    <div className="min-w-0">
                      <h3 className="font-display text-sm font-extrabold text-slate-950 truncate">
                        {selectedThread.buyerName}
                      </h3>
                      <p className="text-[11px] text-slate-500">
                        Cliente en AlExpressVE · Actualizado {formatThreadStamp(selectedThread.updatedAt)}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setReportOpen((v) => !v)}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-rose-50 hover:bg-rose-100 border border-rose-200 text-xs font-bold text-rose-800 cursor-pointer shrink-0"
                  >
                    <Flag className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">Reportar</span>
                  </button>
                </header>

                <div
                  ref={scrollRef}
                  className="flex-1 overflow-y-auto p-4 space-y-3 bg-slate-50/70"
                >
                  {loadingMessages && messages.length === 0 ? (
                    <div className="py-10 flex items-center justify-center gap-2 text-xs text-slate-500">
                      <Loader2 className="w-4 h-4 animate-spin text-amber-600" />
                      Cargando mensajes...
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
                                <span className="text-[10px] font-mono text-amber-800/80 tabular-nums">
                                  {formatThreadStamp(m.createdAt)}
                                </span>
                              </div>
                              <p className="whitespace-pre-wrap break-words leading-relaxed">{m.text}</p>
                            </div>
                          </div>
                        );
                      }
                      const isMerchant = m.senderRole === 'vendedor';
                      return (
                        <div
                          key={m.id}
                          className={`flex ${isMerchant ? 'justify-end' : 'justify-start'}`}
                        >
                          <div
                            className={`max-w-[82%] sm:max-w-[74%] rounded-2xl px-3.5 py-2.5 text-xs shadow-xs ${
                              isMerchant
                                ? 'bg-slate-950 text-white rounded-br-xs'
                                : 'bg-white border border-slate-200 text-slate-900 rounded-bl-xs'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-3 mb-1">
                              <span
                                className={`text-[10px] font-extrabold ${
                                  isMerchant ? 'text-amber-300' : 'text-amber-700'
                                }`}
                              >
                                {isMerchant ? merchant.storeName : selectedThread.buyerName}
                              </span>
                              <span className="text-[10px] font-mono text-slate-400 tabular-nums">
                                {formatThreadStamp(m.createdAt)}
                              </span>
                            </div>
                            <p className="whitespace-pre-wrap break-words leading-relaxed">{m.text}</p>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>

                {reportOpen && selectedThread && (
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
                              chatId: selectedThread.id,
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
                    Mensajería restringida hasta {sanctionUntil.slice(0, 10)}. Tu tienda y ventas siguen activas.
                  </div>
                )}

                <form
                  onSubmit={(e) => void handleSendReply(e)}
                  className="p-3 sm:p-4 border-t border-slate-200 bg-white flex items-end gap-2 shrink-0"
                >
                  <textarea
                    rows={2}
                    value={replyText}
                    onChange={(e) => setReplyText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        void handleSendReply(e);
                      }
                    }}
                    placeholder={`Responder a ${selectedThread.buyerName}...`}
                    maxLength={1500}
                    className="flex-1 px-3.5 py-2.5 text-xs bg-slate-50 border border-slate-300 rounded-2xl resize-none focus:outline-none focus:border-amber-500 focus:bg-white"
                  />
                  <button
                    type="submit"
                    disabled={sending || !replyText.trim()}
                    className="px-4 py-2.5 rounded-2xl aev-btn-primary text-xs inline-flex items-center gap-1.5 disabled:opacity-45 cursor-pointer shrink-0"
                  >
                    {sending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
                    <span>Responder</span>
                  </button>
                </form>
              </>
            )}
          </div>
        </section>
      )}
    </div>
  );
};
