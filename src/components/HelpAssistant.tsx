import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Eye,
  Headset,
  ImagePlus,
  Loader2,
  MessageSquareText,
  Paperclip,
  PhoneOff,
  Plus,
  Send,
  ShieldCheck,
  Ticket,
  X,
} from 'lucide-react';
import {
  addTicketReply,
  askHelpAssistant,
  closeSupportChat,
  createSupportTicket,
  getAiStatus,
  getProducts,
  getSupportWaitEstimate,
  logAiQuestionToFirestore,
  moderateProductContent,
  normalizeImageFileToDataUrl,
  requestHumanSupportChat,
  sendSupportMessage,
  subscribeSupportMessages,
  subscribeTicketReplies,
  subscribeUserActiveSupportChat,
  subscribeUserTickets,
} from '../lib/api';
import type {
  BuyerAccount,
  DocType,
  HelpChatMessage,
  MerchantAccount,
  Product,
  ProductModerationResult,
  SupportChatMessage,
  SupportChatSession,
  SupportTicket,
  SupportTicketMessage,
  TicketPriority,
} from '../types';

interface HelpAssistantProps {
  screen: 'auth' | 'dashboard' | 'buyer' | 'admin';
  docType?: DocType;
  isAndroid: boolean;
  merchant?: MerchantAccount | null;
  buyer?: BuyerAccount | null;
}

const BUYER_PROMPTS = [
  '¿Cómo funciona el carrito multitienda y el delivery?',
  '¿Cómo verifico mi identidad con videollamada?',
  '¿Cuándo puedo cancelar un pedido o pedir reembolso?',
  '¿A dónde realizo el pago de mi compra?',
];

const SELLER_PROMPTS = [
  '¿Cómo se calcula la comisión del 20% y el 80%?',
  '¿Cuándo pasa mi saldo a Disponible para transferencia?',
  '¿Cómo configuro tarifas de delivery por zonas?',
  '¿Cómo busco imágenes reales en Google?',
];

function getStaticOfficialGuideNote(question: string): string | null {
  const q = question.toLowerCase();
  if (/comisi[oó]n|80%|20%|ganancia|cu[aá]nto/.test(q)) {
    return 'Comisión oficial: AlExpressVE retiene 20% sobre productos y la tienda recibe el 80% neto (ej. $6.00 -> $4.80 para la tienda). El delivery tiene 0% de comisión.';
  }
  if (/disponible|transferencia|liquidaci[oó]n|pagado/.test(q)) {
    return 'Los fondos pasan a "Disponible para transferencia" cuando el comprador confirma la recepción; luego Administración procesa la transferencia y marca el estado como Pagado.';
  }
  if (/delivery|env[ií]o|zona|tarifa/.test(q)) {
    return 'Puedes configurar delivery gratis, tarifa fija o zonas en tu panel de tienda. Las tiendas sin delivery activo solo permiten observar y calificar productos.';
  }
  if (/kyc|videollamada|identidad|verific/.test(q)) {
    return 'La verificación KYC requiere mayoría de edad (+18), consentimiento biométrico, foto de cédula y capturas faciales guiadas.';
  }
  if (/cancelar|reembolso/.test(q)) {
    return 'Puedes cancelar directamente desde tus pedidos mientras el estado sea "Pago pendiente", "Pago aprobado" o "Pedido recibido por la tienda".';
  }
  if (/pago|bcv|pago m[oó]vil|tasa/.test(q)) {
    return 'Todos los pedidos se pagan por adelantado a las cuentas oficiales de AlExpressVE a tasa BCV y quedan verificados por Administración antes del despacho.';
  }
  return null;
}

export const HelpAssistant: React.FC<HelpAssistantProps> = ({
  screen,
  docType,
  isAndroid,
  merchant,
  buyer,
}) => {
  const activeUserUid = merchant?.id || buyer?.id || '';
  const activeUserRole: 'comprador' | 'vendedor' = merchant ? 'vendedor' : 'comprador';
  const activeDisplayName = merchant?.storeName || buyer?.fullName || 'Usuario';
  const activeEmail = merchant?.email || buyer?.email || '';
  const activeDocNumber = merchant?.docNumber || buyer?.cedula || '';
  const isAuthenticated = Boolean(activeUserUid);

  const [open, setOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<'chat' | 'tickets' | 'inspect'>('chat');
  const [input, setInput] = useState('');
  const [chatImageDataUrl, setChatImageDataUrl] = useState('');
  const [chatFile, setChatFile] = useState<File | null>(null);
  const [loading, setLoading] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);
  const [waitEstimateNote, setWaitEstimateNote] = useState('');

  const [messages, setMessages] = useState<Array<HelpChatMessage & { isSystem?: boolean }>>([
    {
      role: 'model',
      text: '¡Hola! Soy el asistente de AlExpressVE. Puedo responder tus dudas sobre compras, verificaciones, tiendas, pagos y soporte.',
      createdAt: new Date().toISOString(),
    },
  ]);

  // Human support live session
  const [activeSupportChat, setActiveSupportChat] = useState<SupportChatSession | null>(null);
  const [supportMessages, setSupportMessages] = useState<SupportChatMessage[]>([]);
  const [supportBusy, setSupportBusy] = useState(false);

  // Tickets
  const [tickets, setTickets] = useState<SupportTicket[]>([]);
  const [selectedTicket, setSelectedTicket] = useState<SupportTicket | null>(null);
  const [ticketReplies, setTicketReplies] = useState<SupportTicketMessage[]>([]);
  const [creatingTicket, setCreatingTicket] = useState(false);
  const [tSubject, setTSubject] = useState('');
  const [tCategory, setTCategory] = useState<SupportTicket['category']>('pedidos');
  const [tPriority, setTPriority] = useState<TicketPriority>('media');
  const [tMessage, setTMessage] = useState('');
  const [tFile, setTFile] = useState<File | null>(null);
  const [tReplyText, setTReplyText] = useState('');
  const [tReplyFile, setTReplyFile] = useState<File | null>(null);
  const [ticketBusy, setTicketBusy] = useState(false);

  // Merchant product inspect
  const [catalogProducts, setCatalogProducts] = useState<Product[]>([]);
  const [selectedProductId, setSelectedProductId] = useState('');
  const [inspectTitle, setInspectTitle] = useState('');
  const [inspectDescription, setInspectDescription] = useState('');
  const [inspectCategory, setInspectCategory] = useState('');
  const [inspectImageUrl, setInspectImageUrl] = useState('');
  const [inspecting, setInspecting] = useState(false);
  const [inspectError, setInspectError] = useState<string | null>(null);
  const [inspectResult, setInspectResult] = useState<ProductModerationResult | null>(null);
  const [previewAttachment, setPreviewAttachment] = useState<{ url: string; name: string } | null>(null);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const aiDisconnected = Boolean(activeSupportChat && activeSupportChat.aiDisconnected);

  useEffect(() => {
    if (!merchant && activeTab === 'inspect') setActiveTab('chat');
  }, [merchant, activeTab]);

  useEffect(() => {
    if (!activeUserUid) {
      setActiveSupportChat(null);
      setSupportMessages([]);
      setTickets([]);
      return;
    }
    const u1 = subscribeUserActiveSupportChat(activeUserUid, setActiveSupportChat);
    const u2 = subscribeUserTickets(activeUserUid, (list) => {
      setTickets(list);
      setSelectedTicket((cur) => (cur ? list.find((t) => t.id === cur.id) || null : null));
    });
    return () => {
      u1();
      u2();
    };
  }, [activeUserUid]);

  useEffect(() => {
    if (!activeSupportChat?.id) {
      setSupportMessages([]);
      return;
    }
    return subscribeSupportMessages(activeSupportChat.id, setSupportMessages);
  }, [activeSupportChat?.id]);

  useEffect(() => {
    if (!selectedTicket?.id) {
      setTicketReplies([]);
      return;
    }
    return subscribeTicketReplies(selectedTicket.id, setTicketReplies);
  }, [selectedTicket?.id]);

  const [aiOnline, setAiOnline] = useState<boolean | null>(null);

  useEffect(() => {
    if (open && isAuthenticated) {
      void getSupportWaitEstimate().then((r) => setWaitEstimateNote(r.note));
    }
    if (open) {
      void getAiStatus(true)
        .then((s) => setAiOnline(s.configured))
        .catch(() => setAiOnline(false));
    }
  }, [open, isAuthenticated]);

  useEffect(() => {
    if (open && activeTab === 'inspect' && merchant?.id) {
      getProducts(merchant.id)
        .then((res) => setCatalogProducts(res.products))
        .catch(() => setCatalogProducts([]));
    }
  }, [open, activeTab, merchant?.id]);

  useEffect(() => {
    if (open && activeTab === 'chat' && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [open, activeTab, messages, supportMessages, loading, aiDisconnected]);

  const [attachingImage, setAttachingImage] = useState(false);

  const handleAttachChatFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    setChatError(null);
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    const mime = (file.type || '').toLowerCase();
    const hasImageExt = /\.(jpe?g|png|webp|gif|bmp|avif|ico|jfif|heic|heif)$/i.test(file.name);
    const isPdf = mime === 'application/pdf' || /\.pdf$/i.test(file.name);
    const isLikelyImage =
      mime.startsWith('image/') || hasImageExt || (!mime && !/\.(pdf|txt|csv|doc|docx|zip|rar)$/i.test(file.name));

    if (!aiDisconnected && !isLikelyImage) {
      setChatFile(null);
      setChatImageDataUrl('');
      setChatError(
        isPdf
          ? 'El chat con IA solo analiza imágenes (JPG, PNG, WEBP). Para enviar PDF usa "Soporte humano" o "Tickets".'
          : 'Formato no soportado para el chat con IA. Adjunta una imagen JPG, PNG o WEBP.'
      );
      return;
    }

    if (isLikelyImage) {
      setAttachingImage(true);
      setChatFile(file);
      try {
        const normalized = await normalizeImageFileToDataUrl(file, 920, 145000);
        setChatImageDataUrl(normalized);
      } catch (err) {
        setChatFile(null);
        setChatImageDataUrl('');
        setChatError(err instanceof Error ? err.message : 'No se pudo procesar la imagen seleccionada.');
      } finally {
        setAttachingImage(false);
      }
      return;
    }

    setChatFile(file);
    setChatImageDataUrl('');
  };

  const handleRequestHumanSupport = async () => {
    if (!activeUserUid || supportBusy || activeSupportChat) return;
    setSupportBusy(true);
    setChatError(null);
    try {
      const lastUserMsg = [...messages].reverse().find((m) => m.role === 'user')?.text;
      const session = await requestHumanSupportChat({
        userUid: activeUserUid,
        userRole: activeUserRole,
        displayName: activeDisplayName,
        email: activeEmail,
        docNumber: activeDocNumber,
        verified: Boolean(merchant?.verified || buyer?.kycStatus === 'approved'),
        suspended: Boolean(merchant?.suspended || buyer?.suspended),
        storeSlug: merchant?.slug,
        docType: merchant?.docType || 'CEDULA',
        contextSummary: merchant
          ? `Tienda ${merchant.storeName} (${merchant.docNumber})`
          : `Comprador ${buyer?.fullName} (KYC: ${buyer?.kycStatus})`,
        initialNote: lastUserMsg,
      });
      setActiveSupportChat(session);
      setMessages((prev) => [
        ...prev,
        {
          role: 'model',
          isSystem: true,
          text: `Soporte humano conectado. Espera estimada: ~${session.estimatedWaitMinutes} min. La IA se desconectó hasta finalizar la atención.`,
          createdAt: new Date().toISOString(),
        },
      ]);
    } catch (err) {
      setChatError(err instanceof Error ? err.message : 'No se pudo solicitar soporte humano.');
    } finally {
      setSupportBusy(false);
    }
  };

  const handleCloseHumanSupport = async () => {
    if (!activeSupportChat || !activeUserUid || supportBusy) return;
    setSupportBusy(true);
    try {
      await closeSupportChat({
        chatId: activeSupportChat.id,
        ownerUid: activeUserUid,
        closedBy: 'user',
        actorName: activeDisplayName,
      });
      setActiveSupportChat(null);
    } finally {
      setSupportBusy(false);
    }
  };

  const sendQuestion = async (questionText: string) => {
    const trimmed = questionText.trim();
    const attachedImg = chatImageDataUrl;
    const attachedFile = chatFile;
    if (attachingImage) {
      setChatError('Espera un instante mientras se procesa la imagen adjunta.');
      return;
    }
    if ((!trimmed && !attachedImg && !attachedFile) || loading) return;
    if (!aiDisconnected && attachedFile && !attachedImg) {
      setChatError('La imagen adjunta no pudo procesarse para la IA. Adjúntala nuevamente en JPG, PNG o WEBP.');
      return;
    }
    setChatError(null);

    if (aiDisconnected && activeSupportChat && activeUserUid) {
      setLoading(true);
      try {
        await sendSupportMessage({
          chatId: activeSupportChat.id,
          ownerUid: activeUserUid,
          senderRole: activeUserRole === 'comprador' ? 'comprador' : 'merchant',
          senderName: activeDisplayName,
          text: trimmed,
          imageUrl: attachedImg || undefined,
          attachmentFile: attachedFile,
        });
        setInput('');
        setChatImageDataUrl('');
        setChatFile(null);
      } catch (err) {
        setChatError(err instanceof Error ? err.message : 'No se pudo enviar el mensaje.');
      } finally {
        setLoading(false);
      }
      return;
    }

    const effectiveQuestion = trimmed || 'Analiza esta fotografía.';
    const userMsg: HelpChatMessage = {
      role: 'user',
      text: effectiveQuestion,
      imagePreview: attachedImg || undefined,
      createdAt: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, userMsg]);
    setInput('');
    setChatImageDataUrl('');
    setChatFile(null);
    setLoading(true);

    try {
      const historyForApi = messages
        .filter((m) => !m.isSystem)
        .slice(-6)
        .map((m) => ({ role: m.role, text: m.text, createdAt: m.createdAt }));
      const res = await askHelpAssistant({
        message: effectiveQuestion,
        history: historyForApi,
        context: { screen, userRole: activeUserRole, docType, isAndroid },
        imageDataUrl: attachedImg || undefined,
      });

      setAiOnline(true);
      setMessages((prev) => [
        ...prev,
        { role: 'model', text: res.reply, createdAt: new Date().toISOString() },
      ]);

      if (activeUserUid) {
        void logAiQuestionToFirestore({
          userUid: activeUserUid,
          userRole: activeUserRole,
          displayName: activeDisplayName,
          docNumber: activeDocNumber,
          question: effectiveQuestion,
          aiReply: res.reply,
          imageUrl: attachedImg || undefined,
          hasCanvasDraw: false,
        });
      }
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : '';
      const isStatic = rawMsg === 'STATIC_NO_BACKEND_AI';
      const guideNote = isStatic ? getStaticOfficialGuideNote(effectiveQuestion) : null;
      const friendlyText = isStatic
        ? `${guideNote ? `${guideNote}\n\n` : ''}El servidor backend de IA configurado aún no responde (404 o fuera de línea). Verifica que el servicio esté publicado o que VITE_API_BASE_URL apunte a tu backend activo en GitHub Secrets; mientras tanto puedes usar "Soporte humano" o abrir un ticket arriba.`
        : `${rawMsg || 'La IA tuvo un inconveniente temporal.'} Intenta enviar tu consulta nuevamente o pulsa "Hablar con soporte humano".`;
      setMessages((prev) => [
        ...prev,
        {
          role: 'model',
          text: friendlyText,
          isSystem: true,
          createdAt: new Date().toISOString(),
        },
      ]);
      setChatError(isStatic ? 'Backend de IA no alcanzable (verifica VITE_API_BASE_URL o servidor activo).' : null);
    } finally {
      setLoading(false);
    }
  };

  const handleCreateTicket = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeUserUid) return;
    setTicketBusy(true);
    try {
      const created = await createSupportTicket({
        ownerRole: activeUserRole,
        ownerName: activeDisplayName,
        ownerEmail: activeEmail,
        subject: tSubject,
        category: tCategory,
        priority: tPriority,
        message: tMessage,
        attachmentFile: tFile,
      });
      setCreatingTicket(false);
      setTSubject('');
      setTMessage('');
      setTFile(null);
      setSelectedTicket(created);
    } catch (err) {
      setChatError(err instanceof Error ? err.message : 'No se pudo crear el ticket.');
    } finally {
      setTicketBusy(false);
    }
  };

  const handleSendTicketReply = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedTicket || !activeUserUid) return;
    setTicketBusy(true);
    try {
      await addTicketReply({
        ticket: selectedTicket,
        senderRole: activeUserRole,
        senderName: activeDisplayName,
        text: tReplyText,
        attachmentFile: tReplyFile,
      });
      setTReplyText('');
      setTReplyFile(null);
    } finally {
      setTicketBusy(false);
    }
  };

  const handleInspectFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      setInspectImageUrl(await normalizeImageFileToDataUrl(file, 800, 145000));
      setInspectResult(null);
    } catch (err) {
      setInspectError(err instanceof Error ? err.message : 'No se pudo cargar foto.');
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
      setInspectResult(
        await moderateProductContent({
          title: inspectTitle,
          description: inspectDescription,
          category: inspectCategory,
          imageUrl: inspectImageUrl,
        })
      );
    } catch (err) {
      setInspectError(err instanceof Error ? err.message : 'Error de inspección.');
    } finally {
      setInspecting(false);
    }
  };

  const prompts = merchant ? SELLER_PROMPTS : BUYER_PROMPTS;

  const hasTopStickyHeader = Boolean(
    merchant || (buyer && buyer.kycStatus === 'approved') || screen === 'auth' || screen === 'admin'
  );

  return (
    <div
      className={`fixed ${
        hasTopStickyHeader ? 'top-[4.35rem]' : 'top-3 sm:top-4'
      } right-3 sm:right-5 z-40`}
    >
      {!open ? (
        <button
          type="button"
          onClick={() => setOpen(true)}
          aria-label="Abrir Asistente Gemini ¿Necesitas ayuda?"
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-slate-950 hover:bg-slate-900 text-white text-xs font-bold shadow-lg border border-amber-400/40 transition-transform hover:-translate-y-0.5 cursor-pointer"
        >
          <span className="w-5 h-5 rounded-md bg-slate-900 border border-slate-700/80 flex items-center justify-center shrink-0">
            {aiDisconnected ? (
              <Headset className="w-3.5 h-3.5 text-amber-400" />
            ) : (
              <svg viewBox="0 0 24 24" className="w-3.5 h-3.5" aria-hidden="true">
                <defs>
                  <linearGradient id="aev-gemini-btn-grad" x1="0%" y1="0%" x2="100%" y2="100%">
                    <stop offset="0%" stopColor="#4285F4" />
                    <stop offset="50%" stopColor="#9B72CB" />
                    <stop offset="100%" stopColor="#D96570" />
                  </linearGradient>
                </defs>
                <path
                  fill="url(#aev-gemini-btn-grad)"
                  d="M12 1.5C12 7.2 16.8 12 22.5 12C16.8 12 12 16.8 12 22.5C12 16.8 7.2 12 1.5 12C7.2 12 12 7.2 12 1.5Z"
                />
              </svg>
            )}
          </span>
          <span>{aiDisconnected ? 'Soporte Humano' : '¿Necesitas ayuda?'}</span>
        </button>
      ) : (
        <section
          aria-label="Centro de ayuda y soporte"
          className="w-[calc(100vw-1.5rem)] sm:w-[420px] max-h-[calc(100vh-5.5rem)] bg-white border border-slate-200 rounded-2xl shadow-2xl flex flex-col overflow-hidden"
        >
          <header className="px-4 py-3.5 bg-slate-950 text-white flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <span className="w-8 h-8 rounded-xl bg-amber-400 text-slate-950 flex items-center justify-center shrink-0">
                {aiDisconnected ? <Headset className="w-4 h-4" /> : <MessageSquareText className="w-4 h-4" />}
              </span>
              <div className="min-w-0">
                <h3 className="font-display text-sm font-bold truncate">
                  {aiDisconnected ? 'Soporte Humano · AlExpressVE' : 'Centro de Ayuda · AlExpressVE'}
                </h3>
                <p className="text-[11px] text-amber-300 truncate">
                  {aiDisconnected
                    ? activeSupportChat?.status === 'admin_connected'
                      ? `Conectado con ${activeSupportChat.assignedAdminName || 'Administrador'}`
                      : `Esperando agente (~${activeSupportChat?.estimatedWaitMinutes || 10} min)`
                    : aiOnline === false
                      ? 'Soporte humano y tickets disponibles'
                      : waitEstimateNote || 'IA en línea (Gemini + Groq), soporte humano y tickets'}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </header>

          {isAuthenticated && (
            <div className={`grid ${merchant ? 'grid-cols-3' : 'grid-cols-2'} border-b border-slate-200 bg-slate-100 p-1 gap-1`}>
              <button
                type="button"
                onClick={() => setActiveTab('chat')}
                className={`py-1.5 px-2 rounded-lg text-xs font-bold cursor-pointer ${
                  activeTab === 'chat' ? 'bg-white text-slate-950 shadow-2xs' : 'text-slate-600'
                }`}
              >
                {aiDisconnected ? 'Chat en vivo' : 'Chat IA'}
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('tickets')}
                className={`py-1.5 px-2 rounded-lg text-xs font-bold inline-flex items-center justify-center gap-1 cursor-pointer ${
                  activeTab === 'tickets' ? 'bg-white text-slate-950 shadow-2xs' : 'text-slate-600'
                }`}
              >
                <Ticket className="w-3.5 h-3.5 text-amber-600" />
                Tickets ({tickets.length})
              </button>
              {merchant && (
                <button
                  type="button"
                  onClick={() => setActiveTab('inspect')}
                  className={`py-1.5 px-2 rounded-lg text-xs font-bold inline-flex items-center justify-center gap-1 cursor-pointer ${
                    activeTab === 'inspect' ? 'bg-white text-slate-950 shadow-2xs' : 'text-slate-600'
                  }`}
                >
                  <Eye className="w-3.5 h-3.5 text-amber-600" />
                  Revisar
                </button>
              )}
            </div>
          )}

          {activeTab === 'chat' && (
            <>
              {isAuthenticated && (
                <div className="px-3.5 py-2 border-b bg-amber-50/70 border-amber-200 flex items-center justify-between gap-2 text-[11px]">
                  {aiDisconnected ? (
                    <>
                      <span className="font-bold text-slate-900 truncate flex items-center gap-1">
                        <Clock className="w-3.5 h-3.5 text-amber-700 shrink-0" />
                        {activeSupportChat?.status === 'admin_connected'
                          ? `Atendido por ${activeSupportChat.assignedAdminName || 'Admin'}`
                          : `En cola (~${activeSupportChat?.estimatedWaitMinutes || 10} min)`}
                      </span>
                      <button
                        type="button"
                        disabled={supportBusy}
                        onClick={() => void handleCloseHumanSupport()}
                        className="px-2.5 py-1 rounded-lg bg-slate-950 text-white font-bold inline-flex items-center gap-1 cursor-pointer"
                      >
                        <PhoneOff className="w-3 h-3" />
                        Cerrar chat
                      </button>
                    </>
                  ) : (
                    <>
                      <span className="text-slate-700 font-medium truncate">
                        {waitEstimateNote || '¿Prefieres hablar con un administrador?'}
                      </span>
                      <button
                        type="button"
                        disabled={supportBusy}
                        onClick={() => void handleRequestHumanSupport()}
                        className="px-2.5 py-1 rounded-lg bg-slate-950 text-amber-400 font-bold inline-flex items-center gap-1 shrink-0 cursor-pointer"
                      >
                        <Headset className="w-3 h-3" />
                        Soporte humano
                      </button>
                    </>
                  )}
                </div>
              )}

              <div ref={scrollRef} className="flex-1 overflow-y-auto p-4 space-y-3 bg-slate-50 max-h-80">
                {aiDisconnected ? (
                  supportMessages.map((sm) => (
                    <div
                      key={sm.id}
                      className={`flex ${
                        sm.senderRole === 'comprador' || sm.senderRole === 'merchant'
                          ? 'justify-end'
                          : sm.senderRole === 'system'
                            ? 'justify-center'
                            : 'justify-start'
                      }`}
                    >
                      <div
                        className={`max-w-[88%] rounded-2xl px-3.5 py-2.5 text-xs ${
                          sm.senderRole === 'comprador' || sm.senderRole === 'merchant'
                            ? 'bg-slate-950 text-white'
                            : sm.senderRole === 'system'
                              ? 'bg-amber-100 text-slate-900 text-[11px]'
                              : 'bg-white border border-slate-200 text-slate-900'
                        }`}
                      >
                        <p className="text-[10px] font-bold opacity-75 mb-0.5">{sm.senderName}</p>
                        {sm.imageUrl && (
                          <img src={sm.imageUrl} alt="Adjunto" className="mb-1.5 max-h-40 rounded-lg bg-white" />
                        )}
                        <p className="whitespace-pre-wrap">{sm.text}</p>
                      </div>
                    </div>
                  ))
                ) : (
                  messages.map((m, idx) => (
                    <div key={idx} className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                      <div
                        className={`max-w-[90%] rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed whitespace-pre-wrap ${
                          m.role === 'user'
                            ? 'bg-slate-950 text-white'
                            : m.isSystem
                              ? 'bg-amber-50 border border-amber-200 text-amber-950'
                              : 'bg-white border border-slate-200 text-slate-800'
                        }`}
                      >
                        {m.imagePreview && (
                          <img src={m.imagePreview} alt="Adjunto" className="mb-2 max-h-40 rounded-lg bg-white" />
                        )}
                        <p>{m.text}</p>
                      </div>
                    </div>
                  ))
                )}
                {loading && (
                  <div className="flex items-center gap-2 text-xs text-slate-500">
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-600" />
                    <span>Consultando respuesta...</span>
                  </div>
                )}
              </div>

              {!aiDisconnected && (
                <div className="px-3.5 py-2 border-t border-slate-100 bg-white flex flex-wrap gap-1.5">
                  {prompts.map((p) => (
                    <button
                      key={p}
                      type="button"
                      onClick={() => void sendQuestion(p)}
                      className="text-[11px] font-semibold px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-amber-100 text-slate-800 cursor-pointer text-left"
                    >
                      {p}
                    </button>
                  ))}
                </div>
              )}

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void sendQuestion(input);
                }}
                className="p-3 border-t border-slate-200 bg-white space-y-2"
              >
                {chatError && <p className="text-[11px] font-semibold text-red-600">{chatError}</p>}
                {(attachingImage || chatImageDataUrl || chatFile) && (
                  <div className="flex items-center gap-2 p-2 rounded-xl bg-slate-50 border border-slate-200 text-[11px]">
                    {chatImageDataUrl && (
                      <img
                        src={chatImageDataUrl}
                        alt="Vista previa"
                        className="w-9 h-9 rounded-lg object-cover border border-slate-200 bg-white shrink-0"
                      />
                    )}
                    <span className="flex-1 truncate font-medium">
                      {attachingImage ? 'Procesando imagen para IA...' : chatFile?.name || 'Imagen lista'}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setChatImageDataUrl('');
                        setChatFile(null);
                      }}
                      className="text-red-600 font-bold cursor-pointer"
                    >
                      Quitar
                    </button>
                  </div>
                )}
                <div className="flex items-center gap-1.5">
                  <label className="p-2 rounded-xl border border-slate-300 bg-slate-50 hover:bg-slate-100 cursor-pointer shrink-0">
                    <Paperclip className="w-4 h-4 text-slate-700" />
                    <input
                      type="file"
                      accept={aiDisconnected ? 'image/*,.pdf' : 'image/*'}
                      onChange={handleAttachChatFile}
                      className="sr-only"
                    />
                  </label>
                  <input
                    type="text"
                    value={input}
                    onChange={(e) => setInput(e.target.value)}
                    placeholder={aiDisconnected ? 'Escribe al administrador...' : 'Escribe tu consulta o adjunta una foto...'}
                    className="flex-1 min-w-0 px-3 py-2 text-xs border border-slate-300 rounded-xl"
                  />
                  <button
                    type="submit"
                    disabled={loading || attachingImage}
                    className="px-3 py-2 rounded-xl bg-amber-400 hover:bg-amber-300 text-slate-950 font-bold cursor-pointer disabled:opacity-60"
                  >
                    <Send className="w-4 h-4" />
                  </button>
                </div>
              </form>
            </>
          )}

          {activeTab === 'tickets' && (
            <div className="flex-1 overflow-y-auto p-4 space-y-3 bg-slate-50 max-h-[420px]">
              {!creatingTicket && !selectedTicket && (
                <>
                  <div className="flex items-center justify-between">
                    <p className="text-xs font-bold text-slate-800">Tus tickets de soporte</p>
                    <button
                      type="button"
                      onClick={() => setCreatingTicket(true)}
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg aev-btn-primary text-xs cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      Nuevo ticket
                    </button>
                  </div>
                  {tickets.length === 0 ? (
                    <div className="p-6 text-center bg-white rounded-xl border border-slate-200 text-xs text-slate-500">
                      No tienes tickets abiertos. Crea uno si necesitas seguimiento de pagos, envíos o reembolsos.
                    </div>
                  ) : (
                    tickets.map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => setSelectedTicket(t)}
                        className="w-full text-left p-3.5 rounded-xl bg-white border border-slate-200 hover:border-amber-400 space-y-1 cursor-pointer"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-bold text-slate-950 truncate">{t.subject}</span>
                          <span className="text-[10px] font-mono font-bold uppercase px-2 py-0.5 rounded bg-amber-100 text-slate-900">
                            {t.status}
                          </span>
                        </div>
                        <p className="text-[11px] text-slate-600 truncate">{t.lastReplyPreview}</p>
                      </button>
                    ))
                  )}
                </>
              )}

              {creatingTicket && (
                <form onSubmit={handleCreateTicket} className="space-y-3 bg-white p-4 rounded-xl border border-slate-200">
                  <div className="flex items-center justify-between">
                    <h4 className="text-xs font-extrabold text-slate-950">Abrir Ticket de Soporte</h4>
                    <button type="button" onClick={() => setCreatingTicket(false)} className="text-xs text-slate-500 underline">
                      Cancelar
                    </button>
                  </div>
                  <input
                    type="text"
                    required
                    value={tSubject}
                    onChange={(e) => setTSubject(e.target.value)}
                    placeholder="Asunto del ticket"
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-xl"
                  />
                  <div className="grid grid-cols-2 gap-2">
                    <select
                      value={tCategory}
                      onChange={(e) => setTCategory(e.target.value as SupportTicket['category'])}
                      className="px-3 py-2 text-xs border border-slate-300 rounded-xl bg-white"
                    >
                      <option value="pedidos">Pedidos</option>
                      <option value="pagos">Pagos</option>
                      <option value="reembolso">Reembolso</option>
                      <option value="verificacion">Verificación</option>
                      <option value="soporte_tecnico">Soporte técnico</option>
                      <option value="otro">Otro</option>
                    </select>
                    <select
                      value={tPriority}
                      onChange={(e) => setTPriority(e.target.value as TicketPriority)}
                      className="px-3 py-2 text-xs border border-slate-300 rounded-xl bg-white"
                    >
                      <option value="baja">Prioridad baja</option>
                      <option value="media">Prioridad media</option>
                      <option value="alta">Prioridad alta</option>
                    </select>
                  </div>
                  <textarea
                    rows={3}
                    required
                    value={tMessage}
                    onChange={(e) => setTMessage(e.target.value)}
                    placeholder="Detalla tu caso..."
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-xl"
                  />
                  <input
                    type="file"
                    accept="image/*,.pdf"
                    onChange={(e) => setTFile(e.target.files?.[0] || null)}
                    className="text-xs"
                  />
                  <button
                    type="submit"
                    disabled={ticketBusy}
                    className="w-full py-2.5 rounded-xl aev-btn-dark text-xs cursor-pointer"
                  >
                    {ticketBusy ? 'Enviando ticket...' : 'Enviar ticket'}
                  </button>
                </form>
              )}

              {selectedTicket && (
                <div className="space-y-3">
                  <button
                    type="button"
                    onClick={() => setSelectedTicket(null)}
                    className="text-xs font-bold text-slate-700 underline cursor-pointer"
                  >
                    ← Volver a mis tickets
                  </button>
                  <div className="p-3 rounded-xl bg-white border border-slate-200">
                    <p className="text-xs font-bold text-slate-950">{selectedTicket.subject}</p>
                    <p className="text-[11px] text-slate-500">
                      Estado: {selectedTicket.status} · Espera est. ~{selectedTicket.estimatedWaitMinutes} min
                    </p>
                  </div>
                  <div className="space-y-2">
                    {ticketReplies.map((r) => (
                      <div key={r.id} className="p-3 rounded-xl bg-white border border-slate-200 text-xs space-y-1">
                        <p className="text-[10px] font-bold text-slate-500">
                          {r.senderName} ({r.senderRole})
                        </p>
                        <p className="text-slate-800">{r.text}</p>
                        {r.attachmentUrl && (
                          <button
                            type="button"
                            onClick={() =>
                              setPreviewAttachment({
                                url: r.attachmentUrl || '',
                                name: r.attachmentName || 'archivo',
                              })
                            }
                            className="inline-block text-[11px] font-bold text-amber-700 underline cursor-pointer"
                          >
                            Ver adjunto ({r.attachmentName || 'archivo'})
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                  {selectedTicket.status !== 'cerrado' && (
                    <form onSubmit={handleSendTicketReply} className="space-y-2 bg-white p-3 rounded-xl border border-slate-200">
                      <input
                        type="text"
                        value={tReplyText}
                        onChange={(e) => setTReplyText(e.target.value)}
                        placeholder="Responder al ticket..."
                        className="w-full px-3 py-2 text-xs border border-slate-300 rounded-xl"
                      />
                      <div className="flex items-center justify-between gap-2">
                        <input
                          type="file"
                          accept="image/*,.pdf"
                          onChange={(e) => setTReplyFile(e.target.files?.[0] || null)}
                          className="text-[11px]"
                        />
                        <button type="submit" disabled={ticketBusy} className="px-3 py-1.5 rounded-lg aev-btn-primary text-xs cursor-pointer">
                          Responder
                        </button>
                      </div>
                    </form>
                  )}
                </div>
              )}
            </div>
          )}

          {activeTab === 'inspect' && merchant && (
            <form onSubmit={handleRunInspection} className="flex-1 overflow-y-auto p-4 space-y-3 bg-slate-50 max-h-[420px]">
              <div className="p-3 rounded-xl bg-white border border-slate-200 text-[11px] text-slate-700 flex items-start gap-2">
                <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                <span>La IA evalúa la foto, el título y la descripción antes de publicar.</span>
              </div>
              {catalogProducts.length > 0 && (
                <select
                  value={selectedProductId}
                  onChange={(e) => {
                    setSelectedProductId(e.target.value);
                    const found = catalogProducts.find((p) => p.id === e.target.value);
                    if (found) {
                      setInspectTitle(found.name);
                      setInspectDescription(found.description);
                      setInspectCategory(found.category);
                      setInspectImageUrl(found.imageUrl);
                    }
                  }}
                  className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-xl"
                >
                  <option value="">-- Probar borrador manual --</option>
                  {catalogProducts.map((p) => (
                    <option key={p.id} value={p.id}>{p.name}</option>
                  ))}
                </select>
              )}
              <input
                type="text"
                required
                value={inspectTitle}
                onChange={(e) => setInspectTitle(e.target.value)}
                placeholder="Título del producto"
                className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-xl"
              />
              <textarea
                rows={2}
                required
                value={inspectDescription}
                onChange={(e) => setInspectDescription(e.target.value)}
                placeholder="Descripción del producto"
                className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-xl"
              />
              <label className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white border border-slate-300 text-xs font-bold cursor-pointer">
                <ImagePlus className="w-3.5 h-3.5 text-amber-600" />
                Subir foto
                <input type="file" accept="image/*" onChange={handleInspectFile} className="sr-only" />
              </label>
              {inspectError && (
                <div className="p-2 rounded-xl bg-red-50 text-xs text-red-900 flex items-center gap-1.5">
                  <AlertCircle className="w-4 h-4" />
                  {inspectError}
                </div>
              )}
              {inspectResult && (
                <div className={`p-3 rounded-xl border text-xs ${inspectResult.approved ? 'bg-emerald-50 border-emerald-200' : 'bg-red-50 border-red-200'}`}>
                  <p className="font-bold flex items-center gap-1.5">
                    <CheckCircle2 className="w-4 h-4" />
                    {inspectResult.approved ? 'Apto para publicar' : 'No apto'}
                  </p>
                  <p className="mt-1">{inspectResult.reason}</p>
                </div>
              )}
              <button type="submit" disabled={inspecting} className="w-full py-2.5 rounded-xl aev-btn-dark text-xs cursor-pointer">
                {inspecting ? 'Analizando...' : 'Analizar producto con IA'}
              </button>
            </form>
          )}
        </section>
      )}

      {previewAttachment && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-slate-950/75 flex items-center justify-center p-4"
        >
          <div className="w-full max-w-lg bg-white rounded-2xl border border-slate-200 shadow-2xl overflow-hidden flex flex-col max-h-[85vh]">
            <header className="px-4 py-3 bg-slate-950 text-white flex items-center justify-between gap-2">
              <p className="text-xs font-bold truncate">{previewAttachment.name}</p>
              <button
                type="button"
                onClick={() => setPreviewAttachment(null)}
                aria-label="Cerrar adjunto"
                className="p-1 rounded-lg hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </header>
            <div className="p-4 bg-slate-100 overflow-auto flex-1 flex flex-col items-center justify-center gap-3">
              {previewAttachment.url.startsWith('data:application/pdf') ? (
                <iframe
                  src={previewAttachment.url}
                  title={previewAttachment.name}
                  className="w-full h-[55vh] rounded-xl border border-slate-300 bg-white"
                />
              ) : (
                <img
                  src={previewAttachment.url}
                  alt={previewAttachment.name}
                  className="max-h-[60vh] w-auto object-contain rounded-xl border border-slate-300 bg-white"
                />
              )}
              <a
                href={previewAttachment.url}
                download={previewAttachment.name}
                className="text-xs font-bold text-amber-800 underline"
              >
                Descargar archivo
              </a>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
