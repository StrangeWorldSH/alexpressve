import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Eye,
  Headset,
  ImagePlus,
  Loader2,
  Lock,
  MessageSquareText,
  PhoneOff,
  Send,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react';
import {
  askHelpAssistant,
  closeSupportChat,
  getProducts,
  logAiQuestionToFirestore,
  moderateProductContent,
  normalizeImageFileToDataUrl,
  requestHumanSupportChat,
  sendSupportMessage,
  subscribeMerchantActiveSupportChat,
  subscribeSupportMessages,
} from '../lib/api';
import type {
  DocType,
  HelpChatMessage,
  MerchantAccount,
  Product,
  ProductModerationResult,
  SupportChatMessage,
  SupportChatSession,
} from '../types';

interface HelpAssistantProps {
  screen: 'auth' | 'dashboard';
  docType?: DocType;
  isAndroid: boolean;
  merchantId?: string;
  merchant?: MerchantAccount | null;
}

const AUTH_PROMPTS = [
  '¿Puedo crear mi tienda desde teléfono?',
  '¿Cómo detecta mi calle, carrera o avenida en el mapa?',
  'Diferencia entre RIF y Cédula',
  '¿Cómo actualizo mi Cédula a RIF después?',
];

const DASHBOARD_PROMPTS = [
  '¿Qué revisa la IA en imagen, título y descripción?',
  '¿Cómo verifico mi cuenta con videollamada IA?',
  '¿Cómo busco imágenes reales en Google?',
  '¿Cómo vinculo otro equipo con QR?',
];

export const HelpAssistant: React.FC<HelpAssistantProps> = ({
  screen,
  docType,
  isAndroid,
  merchantId,
  merchant,
}) => {
  const isAuthenticated = screen === 'dashboard' && Boolean(merchantId);

  const [open, setOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<'chat' | 'inspect'>('chat');
  const [input, setInput] = useState('');
  const [chatImageDataUrl, setChatImageDataUrl] = useState('');
  const [loading, setLoading] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);
  const [lastFailedQuestion, setLastFailedQuestion] = useState<string | null>(null);
  const [messages, setMessages] = useState<HelpChatMessage[]>([
    {
      role: 'assistant',
      text: '¡Hola! Soy la IA de ayuda de AlExpressVE. Puedo leer y analizar las fotografías que adjuntes, revisar tus productos y conectarte con un administrador humano si lo necesitas.',
    },
  ]);

  // Human support live takeover state
  const [activeSupportChat, setActiveSupportChat] = useState<SupportChatSession | null>(null);
  const [supportMessages, setSupportMessages] = useState<SupportChatMessage[]>([]);
  const [supportBusy, setSupportBusy] = useState(false);

  // Estado de inspección visual y textual (solo tras iniciar sesión)
  const [catalogProducts, setCatalogProducts] = useState<Product[]>([]);
  const [selectedProductId, setSelectedProductId] = useState('');
  const [inspectTitle, setInspectTitle] = useState('');
  const [inspectDescription, setInspectDescription] = useState('');
  const [inspectCategory, setInspectCategory] = useState('');
  const [inspectImageUrl, setInspectImageUrl] = useState('');
  const [inspecting, setInspecting] = useState(false);
  const [inspectError, setInspectError] = useState<string | null>(null);
  const [inspectResult, setInspectResult] = useState<ProductModerationResult | null>(null);

  const scrollRef = useRef<HTMLDivElement | null>(null);

  const aiDisconnected = Boolean(activeSupportChat && activeSupportChat.aiDisconnected);

  useEffect(() => {
    if (!isAuthenticated && activeTab === 'inspect') {
      setActiveTab('chat');
    }
  }, [isAuthenticated, activeTab]);

  useEffect(() => {
    if (!isAuthenticated || !merchantId) {
      setActiveSupportChat(null);
      setSupportMessages([]);
      return;
    }
    const unsub = subscribeMerchantActiveSupportChat(merchantId, (session) => {
      setActiveSupportChat(session);
    });
    return () => unsub();
  }, [isAuthenticated, merchantId]);

  useEffect(() => {
    if (!activeSupportChat?.id) {
      setSupportMessages([]);
      return;
    }
    const unsub = subscribeSupportMessages(activeSupportChat.id, setSupportMessages);
    return () => unsub();
  }, [activeSupportChat?.id]);

  useEffect(() => {
    if (open && activeTab === 'inspect' && isAuthenticated && merchantId) {
      getProducts(merchantId)
        .then((res) => setCatalogProducts(res.products))
        .catch(() => setCatalogProducts([]));
    }
  }, [open, activeTab, isAuthenticated, merchantId]);

  useEffect(() => {
    if (open && activeTab === 'chat' && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [open, activeTab, messages, supportMessages, loading, aiDisconnected]);

  const handleAttachChatImage = async (e: React.ChangeEvent<HTMLInputElement>) => {
    setChatError(null);
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const normalized = await normalizeImageFileToDataUrl(file, 920, 148000);
      setChatImageDataUrl(normalized);
    } catch (err) {
      setChatError(err instanceof Error ? err.message : 'No se pudo cargar la fotografía.');
    } finally {
      e.target.value = '';
    }
  };

  const handleRequestHumanSupport = async () => {
    if (!merchant || supportBusy || activeSupportChat) return;
    setSupportBusy(true);
    setChatError(null);
    try {
      const lastUserMsg = [...messages].reverse().find((m) => m.role === 'user')?.text;
      const session = await requestHumanSupportChat(merchant, lastUserMsg);
      setActiveSupportChat(session);
      setMessages((prev) => [
        ...prev,
        {
          role: 'system',
          text: 'Solicitaste ayuda humana. La IA se desconectó temporalmente hasta cerrar esta conversación con el administrador.',
        },
      ]);
    } catch (err) {
      setChatError(
        err instanceof Error ? err.message : 'No se pudo enviar la solicitud de ayuda humana.'
      );
    } finally {
      setSupportBusy(false);
    }
  };

  const handleCloseHumanSupport = async () => {
    if (!activeSupportChat || !merchant || supportBusy) return;
    setSupportBusy(true);
    setChatError(null);
    try {
      await closeSupportChat({
        chatId: activeSupportChat.id,
        merchantId: merchant.id,
        closedBy: 'merchant',
        actorName: merchant.storeName,
      });
      setActiveSupportChat(null);
      setMessages((prev) => [
        ...prev,
        {
          role: 'system',
          text: 'Conversación humana cerrada. El administrador se desconectó y la IA de ayuda vuelve a estar activa.',
        },
      ]);
    } catch (err) {
      setChatError(err instanceof Error ? err.message : 'No se pudo cerrar la conversación.');
    } finally {
      setSupportBusy(false);
    }
  };

  const sendQuestion = async (questionText: string) => {
    const trimmed = questionText.trim();
    const attachedImg = chatImageDataUrl;
    if ((!trimmed && !attachedImg) || loading) return;

    setChatError(null);

    // If AI is disconnected (human support active), route directly to support_chats/mensajes
    if (aiDisconnected && activeSupportChat && merchant) {
      setLoading(true);
      try {
        await sendSupportMessage({
          chatId: activeSupportChat.id,
          merchantId: merchant.id,
          senderRole: 'merchant',
          senderName: merchant.storeName,
          text: trimmed,
          imageUrl: attachedImg || undefined,
        });
        setInput('');
        setChatImageDataUrl('');
      } catch (err) {
        setChatError(err instanceof Error ? err.message : 'No se pudo enviar el mensaje al administrador.');
      } finally {
        setLoading(false);
      }
      return;
    }

    const effectiveQuestion =
      trimmed || 'Lee esta fotografía e indícame lo que ves y si cumple con AlExpressVE.';
    setLastFailedQuestion(null);
    const nextHistory: HelpChatMessage[] = [
      ...messages,
      {
        role: 'user',
        text: effectiveQuestion,
        imageUrl: attachedImg || undefined,
      },
    ];
    setMessages(nextHistory);
    setInput('');
    setChatImageDataUrl('');
    setLoading(true);

    try {
      const res = await askHelpAssistant({
        message: effectiveQuestion,
        history: messages.filter((m) => m.role === 'user' || m.role === 'assistant').slice(-6),
        context: { screen, docType, isAndroid },
        imageDataUrl: attachedImg || undefined,
      });

      setMessages((prev) => [
        ...prev,
        {
          role: 'assistant',
          text: res.reply,
        },
      ]);

      if (merchant) {
        void logAiQuestionToFirestore({
          merchant,
          question: effectiveQuestion,
          aiReply: res.reply,
          imageUrl: attachedImg || undefined,
          hasCanvasDraw: false,
        });
      }
    } catch (err) {
      setLastFailedQuestion(effectiveQuestion);
      setMessages((prev) => [
        ...prev,
        {
          role: 'assistant',
          text:
            err instanceof Error
              ? err.message
              : 'No pude responder en este momento. Intenta de nuevo en unos segundos.',
        },
      ]);
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void sendQuestion(input);
  };

  const handleSelectExistingProduct = (productId: string) => {
    setSelectedProductId(productId);
    setInspectResult(null);
    setInspectError(null);
    const found = catalogProducts.find((p) => p.id === productId);
    if (!found) return;
    setInspectTitle(found.name);
    setInspectDescription(found.description || `${found.category} - ${found.subcategory}`);
    setInspectCategory(found.category);
    setInspectImageUrl(found.imageUrl);
  };

  const handleInspectFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    setInspectError(null);
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const compressed = await normalizeImageFileToDataUrl(file, 800, 148000);
      setInspectImageUrl(compressed);
      setSelectedProductId('');
      setInspectResult(null);
    } catch (err) {
      setInspectError(err instanceof Error ? err.message : 'No se pudo cargar la foto.');
    } finally {
      e.target.value = '';
    }
  };

  const handleRunInspection = async (e: React.FormEvent) => {
    e.preventDefault();
    setInspectError(null);
    setInspectResult(null);
    setInspecting(true);
    try {
      const res = await moderateProductContent({
        title: inspectTitle,
        description: inspectDescription,
        category: inspectCategory,
        imageUrl: inspectImageUrl,
      });
      setInspectResult(res);
    } catch (err) {
      setInspectError(
        err instanceof Error ? err.message : 'No se pudo completar la inspección del producto.'
      );
    } finally {
      setInspecting(false);
    }
  };

  const prompts = screen === 'dashboard' ? DASHBOARD_PROMPTS : AUTH_PROMPTS;

  return (
    <div className="fixed bottom-20 lg:bottom-6 right-4 sm:right-6 z-40">
      {!open ? (
        <button
          type="button"
          onClick={() => setOpen(true)}
          aria-label="Abrir IA de ayuda"
          className="inline-flex items-center gap-2.5 px-4 py-3 rounded-2xl bg-slate-950 hover:bg-slate-900 text-white text-sm font-bold shadow-lg border border-slate-800 transition-transform hover:-translate-y-0.5 cursor-pointer"
        >
          <span className="w-7 h-7 rounded-lg bg-rose-600 flex items-center justify-center shrink-0">
            {aiDisconnected ? (
              <Headset className="w-4 h-4 text-white" />
            ) : (
              <Sparkles className="w-4 h-4 text-white" />
            )}
          </span>
          <span>{aiDisconnected ? 'Soporte Humano' : 'IA de Ayuda'}</span>
        </button>
      ) : (
        <section
          aria-label="Asistente IA de ayuda"
          className="w-[calc(100vw-2rem)] sm:w-[440px] max-h-[86vh] bg-white border border-slate-200 rounded-2xl shadow-2xl flex flex-col overflow-hidden"
        >
          <header className="px-4 py-3.5 bg-slate-950 text-white flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <span
                className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 ${
                  aiDisconnected ? 'bg-emerald-600' : 'bg-rose-600'
                }`}
              >
                {aiDisconnected ? (
                  <Headset className="w-4 h-4 text-white" />
                ) : (
                  <MessageSquareText className="w-4 h-4 text-white" />
                )}
              </span>
              <div className="min-w-0">
                <h3 className="font-display text-sm font-bold truncate">
                  {aiDisconnected ? 'Soporte Humano · AlExpressVE' : 'IA de Ayuda · AlExpressVE'}
                </h3>
                <p className="text-[11px] text-slate-400 truncate">
                  {aiDisconnected
                    ? activeSupportChat?.status === 'admin_connected'
                      ? `IA desconectada · Admin ${activeSupportChat.assignedAdminName || ''}`
                      : 'IA desconectada · Esperando administrador'
                    : isAuthenticated
                      ? 'Lectura de fotos, ayuda y moderación activa'
                      : 'Soporte Venezuela · Lectura de fotos'}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Cerrar IA de ayuda"
              className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </header>

          {isAuthenticated ? (
            <div className="grid grid-cols-2 border-b border-slate-200 bg-slate-100 p-1 gap-1">
              <button
                type="button"
                onClick={() => setActiveTab('chat')}
                className={`py-1.5 px-2.5 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
                  activeTab === 'chat'
                    ? 'bg-white text-slate-950 shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {aiDisconnected ? 'Chat humano en vivo' : 'Chat IA'}
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('inspect')}
                className={`py-1.5 px-2.5 rounded-lg text-xs font-bold transition-colors inline-flex items-center justify-center gap-1.5 cursor-pointer ${
                  activeTab === 'inspect'
                    ? 'bg-white text-rose-700 shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Eye className="w-3.5 h-3.5" />
                Revisar producto (IA)
              </button>
            </div>
          ) : (
            <div className="px-4 py-2 bg-slate-100 border-b border-slate-200 flex items-center gap-2 text-[11px] text-slate-600">
              <Lock className="w-3.5 h-3.5 text-slate-500 shrink-0" />
              <span>
                Puedes hacer consultas o subir fotos para que la IA las lea. La revisión de catálogo se activa al iniciar sesión.
              </span>
            </div>
          )}

          {activeTab === 'chat' ? (
            <>
              {/* Human Support Takeover Action Bar */}
              {isAuthenticated && merchant && (
                <div
                  className={`px-3.5 py-2 border-b flex items-center justify-between gap-2 text-[11px] ${
                    aiDisconnected
                      ? 'bg-amber-50 border-amber-200 text-amber-950'
                      : 'bg-white border-slate-200 text-slate-700'
                  }`}
                >
                  {aiDisconnected ? (
                    <>
                      <span className="font-semibold truncate">
                        {activeSupportChat?.status === 'admin_connected'
                          ? `Conectado con ${activeSupportChat.assignedAdminName || 'Administrador'}`
                          : 'Notificación enviada. Esperando administrador...'}
                      </span>
                      <button
                        type="button"
                        disabled={supportBusy}
                        onClick={handleCloseHumanSupport}
                        className="px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-[11px] font-bold inline-flex items-center gap-1 shrink-0 cursor-pointer"
                      >
                        <PhoneOff className="w-3 h-3" />
                        Cerrar conversación
                      </button>
                    </>
                  ) : (
                    <>
                      <span className="truncate text-slate-500">¿Necesitas un agente humano?</span>
                      <button
                        type="button"
                        disabled={supportBusy}
                        onClick={handleRequestHumanSupport}
                        className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold inline-flex items-center gap-1 shrink-0 cursor-pointer"
                      >
                        <Headset className="w-3 h-3" />
                        {supportBusy ? 'Conectando...' : 'Solicitar ayuda Humana'}
                      </button>
                    </>
                  )}
                </div>
              )}

              <div ref={scrollRef} className="flex-1 overflow-y-auto p-4 space-y-3 bg-slate-50 max-h-96">
                {aiDisconnected ? (
                  <>
                    <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-[11px] text-amber-950 text-center">
                      La IA está desconectada mientras hablas con un administrador. Pulsa <strong>Cerrar conversación</strong> cuando termines para reactivar la IA.
                    </div>
                    {supportMessages.map((sm) => (
                      <div
                        key={sm.id}
                        className={`flex ${
                          sm.senderRole === 'merchant'
                            ? 'justify-end'
                            : sm.senderRole === 'system'
                              ? 'justify-center'
                              : 'justify-start'
                        }`}
                      >
                        <div
                          className={`max-w-[88%] rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed whitespace-pre-wrap ${
                            sm.senderRole === 'merchant'
                              ? 'bg-rose-600 text-white rounded-br-sm'
                              : sm.senderRole === 'system'
                                ? 'bg-slate-200 text-slate-800 text-[11px]'
                                : 'bg-emerald-700 text-white rounded-bl-sm shadow-2xs'
                          }`}
                        >
                          <p className="text-[10px] font-bold opacity-80 mb-1">{sm.senderName}</p>
                          {sm.imageUrl && (
                            <img
                              src={sm.imageUrl}
                              alt="Adjunto"
                              className="mb-2 max-h-44 rounded-lg border border-white/20 object-contain bg-white"
                            />
                          )}
                          <p>{sm.text}</p>
                        </div>
                      </div>
                    ))}
                  </>
                ) : (
                  <>
                    {messages.map((m, idx) => (
                      <div
                        key={idx}
                        className={`flex ${
                          m.role === 'user'
                            ? 'justify-end'
                            : m.role === 'system'
                              ? 'justify-center'
                              : 'justify-start'
                        }`}
                      >
                        <div
                          className={`max-w-[92%] rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed whitespace-pre-wrap ${
                            m.role === 'user'
                              ? 'bg-rose-600 text-white rounded-br-sm'
                              : m.role === 'system'
                                ? 'bg-amber-50 border border-amber-200 text-amber-950 text-[11px]'
                                : 'bg-white border border-slate-200 text-slate-800 rounded-bl-sm shadow-2xs'
                          }`}
                        >
                          {m.imageUrl && (
                            <img
                              src={m.imageUrl}
                              alt="Imagen adjuntada"
                              className="mb-2 max-h-44 rounded-lg border border-slate-200 object-contain bg-white"
                            />
                          )}
                          <p>{m.text}</p>
                        </div>
                      </div>
                    ))}
                    {loading && (
                      <div className="flex justify-start">
                        <div className="bg-white border border-slate-200 rounded-2xl rounded-bl-sm px-3.5 py-2.5 text-xs text-slate-500 flex items-center gap-2">
                          <Loader2 className="w-3.5 h-3.5 animate-spin text-rose-600" />
                          <span>Procesando respuesta y visión IA...</span>
                        </div>
                      </div>
                    )}
                    {lastFailedQuestion && !loading && (
                      <div className="flex justify-start">
                        <button
                          type="button"
                          onClick={() => void sendQuestion(lastFailedQuestion)}
                          className="text-xs font-semibold text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-200 px-3 py-1.5 rounded-xl transition-colors cursor-pointer"
                        >
                          Reintentar consulta
                        </button>
                      </div>
                    )}
                  </>
                )}
              </div>

              {!aiDisconnected && (
                <div className="px-3.5 py-2 border-t border-slate-100 bg-white flex flex-wrap gap-1.5">
                  {prompts.map((p) => (
                    <button
                      key={p}
                      type="button"
                      disabled={loading}
                      onClick={() => void sendQuestion(p)}
                      className="text-[11px] font-medium px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-rose-50 hover:text-rose-700 text-slate-700 transition-colors text-left cursor-pointer"
                    >
                      {p}
                    </button>
                  ))}
                </div>
              )}

              <form onSubmit={handleSubmit} className="p-3 border-t border-slate-200 bg-white space-y-2">
                {chatError && (
                  <p className="text-[11px] font-semibold text-red-600">{chatError}</p>
                )}
                {chatImageDataUrl && (
                  <div className="flex items-center gap-2 p-2 rounded-xl bg-slate-50 border border-slate-200">
                    <img
                      src={chatImageDataUrl}
                      alt="Foto adjunta"
                      className="w-11 h-11 rounded-lg object-cover border border-slate-200"
                    />
                    <span className="text-[11px] text-slate-600 flex-1">
                      Foto lista para enviar {aiDisconnected ? 'al administrador' : 'a la IA'}
                    </span>
                    <button
                      type="button"
                      onClick={() => setChatImageDataUrl('')}
                      className="p-1 text-red-600 hover:bg-red-50 rounded-lg cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}

                <div className="flex items-center gap-1.5">
                  <label
                    title="Subir foto para que la IA la lea"
                    className="p-2 rounded-xl border border-slate-300 bg-slate-50 hover:bg-slate-100 text-slate-700 cursor-pointer shrink-0"
                  >
                    <ImagePlus className="w-4 h-4 text-rose-600" />
                    <input
                      type="file"
                      accept="image/*"
                      onChange={handleAttachChatImage}
                      className="sr-only"
                    />
                  </label>
                  <input
                    type="text"
                    value={input}
                    onChange={(e) => setInput(e.target.value)}
                    maxLength={800}
                    placeholder={
                      aiDisconnected
                        ? 'Escribe al administrador humano...'
                        : 'Pregunta o sube una foto para que la IA la lea...'
                    }
                    className="flex-1 min-w-0 px-3 py-2 text-xs border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-rose-500/30 focus:border-rose-600"
                  />
                  <button
                    type="submit"
                    disabled={loading || (!input.trim() && !chatImageDataUrl)}
                    aria-label="Enviar consulta"
                    className="px-3 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white transition-colors flex items-center justify-center shrink-0 cursor-pointer"
                  >
                    <Send className="w-4 h-4" />
                  </button>
                </div>
              </form>
            </>
          ) : (
            <form onSubmit={handleRunInspection} className="flex-1 overflow-y-auto p-4 space-y-3.5 bg-slate-50">
              <div className="p-3 rounded-xl bg-white border border-slate-200 text-[11px] text-slate-700 flex items-start gap-2">
                <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                <span>
                  La IA visualiza la foto, el título y la descripción de tu producto. Si alguno no es apto para todo público, la plataforma bloqueará su publicación.
                </span>
              </div>

              {catalogProducts.length > 0 && (
                <div>
                  <label htmlFor="ai-select-prod" className="block text-[11px] font-bold text-slate-700">
                    Cargar un producto publicado (opcional)
                  </label>
                  <select
                    id="ai-select-prod"
                    value={selectedProductId}
                    onChange={(e) => handleSelectExistingProduct(e.target.value)}
                    className="mt-1 w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-xl"
                  >
                    <option value="">-- Probar borrador manual --</option>
                    {catalogProducts.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div>
                <label htmlFor="ai-prod-title" className="block text-[11px] font-bold text-slate-700">
                  Título del producto
                </label>
                <input
                  id="ai-prod-title"
                  type="text"
                  required
                  maxLength={120}
                  value={inspectTitle}
                  onChange={(e) => setInspectTitle(e.target.value)}
                  placeholder="Ej. Café molido artesanal 500g"
                  className="mt-1 w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-xl"
                />
              </div>

              <div>
                <label htmlFor="ai-prod-desc" className="block text-[11px] font-bold text-slate-700">
                  Descripción del producto
                </label>
                <textarea
                  id="ai-prod-desc"
                  rows={2}
                  required
                  maxLength={500}
                  value={inspectDescription}
                  onChange={(e) => setInspectDescription(e.target.value)}
                  placeholder="Ej. Café tostado medio 100% venezolano en empaque sellado."
                  className="mt-1 w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-xl"
                />
              </div>

              <div className="space-y-1.5">
                <label className="block text-[11px] font-bold text-slate-700">
                  Imagen del producto a visualizar
                </label>
                <div className="flex items-center gap-2">
                  <label className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white border border-slate-300 hover:bg-slate-100 text-xs font-semibold text-slate-800 cursor-pointer shrink-0">
                    <ImagePlus className="w-3.5 h-3.5 text-rose-600" />
                    Subir foto
                    <input
                      type="file"
                      accept="image/*"
                      onChange={handleInspectFile}
                      className="sr-only"
                    />
                  </label>
                  <input
                    type="url"
                    value={inspectImageUrl.startsWith('data:') ? '' : inspectImageUrl}
                    onChange={(e) => {
                      setInspectImageUrl(e.target.value);
                      setInspectResult(null);
                    }}
                    placeholder="o pega URL https://..."
                    className="flex-1 px-3 py-2 text-xs bg-white border border-slate-300 rounded-xl"
                  />
                </div>
                {inspectImageUrl && (
                  <div className="flex items-center gap-3 pt-1">
                    <img
                      src={inspectImageUrl}
                      alt="Vista previa a revisar"
                      referrerPolicy="no-referrer"
                      className="w-16 h-16 rounded-lg object-cover border border-slate-200 bg-white"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        setInspectImageUrl('');
                        setInspectResult(null);
                      }}
                      className="text-[11px] font-semibold text-red-600 hover:underline cursor-pointer"
                    >
                      Quitar imagen
                    </button>
                  </div>
                )}
              </div>

              {inspectError && (
                <div className="p-2.5 rounded-xl bg-red-50 border border-red-200 text-xs text-red-900 flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                  <span>{inspectError}</span>
                </div>
              )}

              {inspectResult && (
                <div
                  className={`p-3 rounded-xl border text-xs space-y-2 ${
                    inspectResult.approved
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-950'
                      : 'bg-red-50 border-red-200 text-red-950'
                  }`}
                >
                  <div className="flex items-center gap-2 font-bold">
                    {inspectResult.approved ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                    ) : (
                      <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />
                    )}
                    <span>
                      {inspectResult.approved
                        ? 'Apto para publicar'
                        : 'No apto — publicación bloqueada'}
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-2 text-[11px] font-semibold">
                    <span>Imagen: {inspectResult.imageApt ? 'Apta' : 'Rechazada'}</span>
                    <span>·</span>
                    <span>Título: {inspectResult.titleApt ? 'Apto' : 'Rechazado'}</span>
                    <span>·</span>
                    <span>Descripción: {inspectResult.descriptionApt ? 'Apta' : 'Rechazada'}</span>
                  </div>
                  <p className="leading-relaxed">{inspectResult.reason}</p>
                  {inspectResult.suggestions.length > 0 && (
                    <ul className="list-disc pl-4 space-y-0.5 text-[11px]">
                      {inspectResult.suggestions.map((s, idx) => (
                        <li key={idx}>{s}</li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              <button
                type="submit"
                disabled={inspecting || !inspectTitle.trim() || !inspectDescription.trim()}
                className="w-full py-2.5 px-4 rounded-xl bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white text-xs font-bold flex items-center justify-center gap-2 cursor-pointer"
              >
                {inspecting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Eye className="w-3.5 h-3.5" />}
                {inspecting ? 'Visualizando imagen y texto...' : 'Analizar producto con IA'}
              </button>
            </form>
          )}
        </section>
      )}
    </div>
  );
};
