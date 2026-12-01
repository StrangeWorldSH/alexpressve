import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  BadgeCheck,
  Ban,
  Bot,
  CheckCircle2,
  Code2,
  Headset,
  ImagePlus,
  Loader2,
  LockOpen,
  MessageSquareText,
  PhoneOff,
  Search,
  Send,
  ShieldAlert,
  ShieldCheck,
  ShieldX,
  Users,
  X,
} from 'lucide-react';
import {
  adminGrantVerification,
  adminRevokeVerification,
  adminSuspendMerchant,
  adminUnsuspendMerchant,
  askHelpAssistant,
  claimSupportChatAsAdmin,
  closeSupportChat,
  normalizeImageFileToDataUrl,
  replyToAiQuestionAsAdmin,
  sendSupportMessage,
  subscribeAiQuestionsForAdmin,
  subscribeAllMerchantsForAdmin,
  subscribeSupportMessages,
} from '../lib/api';
import { PaymentSettingsPanel } from './PaymentSettingsPanel';
import type {
  AiQuestionLog,
  HelpChatMessage,
  MerchantAccount,
  SupportChatMessage,
  SupportChatSession,
} from '../types';

interface AdminConsoleProps {
  admin: MerchantAccount;
  isAndroid: boolean;
  supportChats: SupportChatSession[];
}

type AdminTab = 'soporte' | 'cuentas' | 'preguntas' | 'pagos' | 'ia_admin';

const ADMIN_AI_PROMPTS = [
  'Explícame el código interno de /server.ts y la rotación Gemini/Groq',
  'Muestra la estructura real de Firestore y firestore.rules',
  '¿Cómo funciona la verificación de administrador en el servidor?',
  '¿Cómo funciona el soporte humano y desconexión temporal de la IA?',
];

export const AdminConsole: React.FC<AdminConsoleProps> = ({
  admin,
  isAndroid,
  supportChats,
}) => {
  const [tab, setTab] = useState<AdminTab>('soporte');
  const [selectedChatId, setSelectedChatId] = useState<string>('');
  const [chatMessages, setChatMessages] = useState<SupportChatMessage[]>([]);
  const [chatReply, setChatReply] = useState('');
  const [chatImage, setChatImage] = useState('');
  const [sendingChatMsg, setSendingChatMsg] = useState(false);
  const [chatActionBusy, setChatActionBusy] = useState(false);
  const [banHours, setBanHours] = useState<number>(24);
  const [banReason, setBanReason] = useState('');
  const [showBanForm, setShowBanForm] = useState(false);
  const [chatNotice, setChatNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const chatScrollRef = useRef<HTMLDivElement | null>(null);

  // Accounts & Verifications
  const [merchants, setMerchants] = useState<MerchantAccount[]>([]);
  const [merchantSearch, setMerchantSearch] = useState('');
  const [busyMerchantId, setBusyMerchantId] = useState<string | null>(null);
  const [banModalTarget, setBanModalTarget] = useState<MerchantAccount | null>(null);
  const [modalBanHours, setModalBanHours] = useState<number>(24);
  const [modalBanReason, setModalBanReason] = useState('');
  const [accountNotice, setAccountNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null
  );

  // AI Questions log
  const [aiQuestions, setAiQuestions] = useState<AiQuestionLog[]>([]);
  const [questionReplies, setQuestionReplies] = useState<Record<string, string>>({});
  const [sendingQuestionId, setSendingQuestionId] = useState<string | null>(null);

  // Unrestricted Admin Technical AI
  const [adminAiMessages, setAdminAiMessages] = useState<HelpChatMessage[]>([
    {
      role: 'assistant',
      text: 'Modo Administrador activo (es_administrador = true). Puedes consultarme cualquier detalle —incluyendo código interno del servidor, reglas de seguridad, estructura de Firestore o analizar fotografías.',
    },
  ]);
  const [adminAiInput, setAdminAiInput] = useState('');
  const [adminAiImage, setAdminAiImage] = useState('');
  const [adminAiLoading, setAdminAiLoading] = useState(false);
  const adminAiScrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!admin.isAdmin) return;
    const unsubMerchants = subscribeAllMerchantsForAdmin(setMerchants);
    const unsubQuestions = subscribeAiQuestionsForAdmin(setAiQuestions);
    return () => {
      unsubMerchants();
      unsubQuestions();
    };
  }, [admin.isAdmin]);

  useEffect(() => {
    if (!selectedChatId && supportChats.length > 0) {
      const waiting = supportChats.find((c) => c.status === 'waiting_admin');
      const connected = supportChats.find((c) => c.status === 'admin_connected');
      setSelectedChatId((waiting || connected || supportChats[0]).id);
    }
  }, [supportChats, selectedChatId]);

  const selectedChat = useMemo(
    () => supportChats.find((c) => c.id === selectedChatId) || null,
    [supportChats, selectedChatId]
  );

  const selectedChatMerchant = useMemo(
    () => (selectedChat ? merchants.find((m) => m.id === selectedChat.merchantId) || null : null),
    [selectedChat, merchants]
  );

  useEffect(() => {
    if (!selectedChatId) {
      setChatMessages([]);
      return;
    }
    const unsub = subscribeSupportMessages(selectedChatId, setChatMessages);
    return () => unsub();
  }, [selectedChatId]);

  useEffect(() => {
    if (chatScrollRef.current) {
      chatScrollRef.current.scrollTop = chatScrollRef.current.scrollHeight;
    }
  }, [chatMessages]);

  useEffect(() => {
    if (adminAiScrollRef.current) {
      adminAiScrollRef.current.scrollTop = adminAiScrollRef.current.scrollHeight;
    }
  }, [adminAiMessages, adminAiLoading]);

  const waitingCount = useMemo(
    () => supportChats.filter((c) => c.status === 'waiting_admin').length,
    [supportChats]
  );
  const activeCount = useMemo(
    () => supportChats.filter((c) => c.status !== 'closed').length,
    [supportChats]
  );
  const unverifiedMerchantsCount = useMemo(
    () => merchants.filter((m) => !m.verified).length,
    [merchants]
  );
  const pendingQuestionsCount = useMemo(
    () => aiQuestions.filter((q) => !q.adminReply).length,
    [aiQuestions]
  );

  const filteredMerchants = useMemo(() => {
    const q = merchantSearch.trim().toLowerCase();
    if (!q) return merchants;
    return merchants.filter(
      (m) =>
        m.storeName.toLowerCase().includes(q) ||
        m.sellerName.toLowerCase().includes(q) ||
        m.docNumber.toLowerCase().includes(q) ||
        m.email.toLowerCase().includes(q)
    );
  }, [merchants, merchantSearch]);

  const adminDisplayName = admin.storeName || admin.sellerName || 'Administrador';

  const handleClaimChat = async () => {
    if (!selectedChat) return;
    setChatActionBusy(true);
    setChatNotice(null);
    try {
      await claimSupportChatAsAdmin(selectedChat.id, selectedChat.merchantId, admin);
      setChatNotice({
        type: 'success',
        text: 'Conectado al chat en vivo. La IA del vendedor quedó pausada.',
      });
    } catch (err) {
      setChatNotice({
        type: 'error',
        text: err instanceof Error ? err.message : 'No se pudo tomar el chat.',
      });
    } finally {
      setChatActionBusy(false);
    }
  };

  const handleCloseSelectedChat = async () => {
    if (!selectedChat) return;
    setChatActionBusy(true);
    setChatNotice(null);
    try {
      await closeSupportChat({
        chatId: selectedChat.id,
        merchantId: selectedChat.merchantId,
        closedBy: 'admin',
        actorName: adminDisplayName,
      });
      setChatNotice({
        type: 'success',
        text: 'Conversación cerrada. La IA del vendedor volvió a activarse.',
      });
    } catch (err) {
      setChatNotice({
        type: 'error',
        text: err instanceof Error ? err.message : 'No se pudo cerrar la conversación.',
      });
    } finally {
      setChatActionBusy(false);
    }
  };

  const handleAttachChatImage = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const dataUrl = await normalizeImageFileToDataUrl(file, 800, 148000);
      setChatImage(dataUrl);
    } catch (err) {
      setChatNotice({
        type: 'error',
        text: err instanceof Error ? err.message : 'No se pudo leer la fotografía.',
      });
    } finally {
      e.target.value = '';
    }
  };

  const handleSendChatMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedChat || (!chatReply.trim() && !chatImage) || sendingChatMsg) return;
    setSendingChatMsg(true);
    setChatNotice(null);
    try {
      if (selectedChat.status === 'waiting_admin') {
        await claimSupportChatAsAdmin(selectedChat.id, selectedChat.merchantId, admin);
      }
      await sendSupportMessage({
        chatId: selectedChat.id,
        merchantId: selectedChat.merchantId,
        senderRole: 'admin',
        senderName: `${adminDisplayName} (Admin)`,
        text: chatReply,
        imageUrl: chatImage || undefined,
      });
      setChatReply('');
      setChatImage('');
    } catch (err) {
      setChatNotice({
        type: 'error',
        text: err instanceof Error ? err.message : 'Error al enviar mensaje.',
      });
    } finally {
      setSendingChatMsg(false);
    }
  };

  const handleChatModeration = async (action: 'verify' | 'revoke' | 'ban' | 'unban') => {
    if (!selectedChat) return;
    const target = {
      id: selectedChat.merchantId,
      slug: selectedChat.storeSlug,
      storeName: selectedChat.storeName,
    };
    setChatActionBusy(true);
    setChatNotice(null);
    try {
      if (action === 'verify') {
        await adminGrantVerification(target, adminDisplayName, selectedChat.id);
        setChatNotice({ type: 'success', text: `Verificación otorgada a ${target.storeName}.` });
      } else if (action === 'revoke') {
        await adminRevokeVerification(target, adminDisplayName, selectedChat.id);
        setChatNotice({ type: 'success', text: `Verificación retirada a ${target.storeName}.` });
      } else if (action === 'ban') {
        await adminSuspendMerchant(target, banReason, banHours, adminDisplayName, selectedChat.id);
        setShowBanForm(false);
        setBanReason('');
        setChatNotice({
          type: 'success',
          text: `Cuenta suspendida temporalmente (${banHours}h) para ${target.storeName}.`,
        });
      } else if (action === 'unban') {
        await adminUnsuspendMerchant(target, adminDisplayName, selectedChat.id);
        setChatNotice({ type: 'success', text: `Cuenta reactivada para ${target.storeName}.` });
      }
    } catch (err) {
      setChatNotice({
        type: 'error',
        text: err instanceof Error ? err.message : 'No se pudo completar la acción administrativa.',
      });
    } finally {
      setChatActionBusy(false);
    }
  };

  const handleAccountAction = async (
    target: MerchantAccount,
    action: 'verify' | 'revoke' | 'unban'
  ) => {
    setBusyMerchantId(target.id);
    setAccountNotice(null);
    try {
      if (action === 'verify') {
        await adminGrantVerification(target, adminDisplayName);
        setAccountNotice({ type: 'success', text: `${target.storeName} marcada como verificada.` });
      } else if (action === 'revoke') {
        await adminRevokeVerification(target, adminDisplayName);
        setAccountNotice({ type: 'success', text: `Se quitó la verificación a ${target.storeName}.` });
      } else {
        await adminUnsuspendMerchant(target, adminDisplayName);
        setAccountNotice({ type: 'success', text: `Se levantó la suspensión de ${target.storeName}.` });
      }
    } catch (err) {
      setAccountNotice({
        type: 'error',
        text: err instanceof Error ? err.message : 'Error aplicando cambio al comercio.',
      });
    } finally {
      setBusyMerchantId(null);
    }
  };

  const handleConfirmModalBan = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!banModalTarget) return;
    setBusyMerchantId(banModalTarget.id);
    setAccountNotice(null);
    try {
      await adminSuspendMerchant(banModalTarget, modalBanReason, modalBanHours, adminDisplayName);
      setAccountNotice({
        type: 'success',
        text: `Baneo temporal de ${modalBanHours}h aplicado a ${banModalTarget.storeName}.`,
      });
      setBanModalTarget(null);
      setModalBanReason('');
    } catch (err) {
      setAccountNotice({
        type: 'error',
        text: err instanceof Error ? err.message : 'No se pudo suspender la cuenta.',
      });
    } finally {
      setBusyMerchantId(null);
    }
  };

  const handleReplyQuestion = async (qId: string) => {
    const text = (questionReplies[qId] || '').trim();
    if (!text) return;
    setSendingQuestionId(qId);
    try {
      await replyToAiQuestionAsAdmin(qId, adminDisplayName, text);
      setQuestionReplies((prev) => ({ ...prev, [qId]: '' }));
    } finally {
      setSendingQuestionId(null);
    }
  };

  const handleAttachAdminAiImage = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const dataUrl = await normalizeImageFileToDataUrl(file, 920, 148000);
      setAdminAiImage(dataUrl);
    } catch (err) {
      setAdminAiMessages((prev) => [
        ...prev,
        {
          role: 'assistant',
          text: err instanceof Error ? err.message : 'No se pudo procesar la foto.',
        },
      ]);
    } finally {
      e.target.value = '';
    }
  };

  const sendAdminAiQuestion = async (textOverride?: string) => {
    const raw = (textOverride ?? adminAiInput).trim();
    if ((!raw && !adminAiImage) || adminAiLoading) return;
    const imgToSend = adminAiImage;
    const effectiveMsg = raw || 'Analiza esta imagen con detalle técnico.';

    setAdminAiMessages((prev) => [
      ...prev,
      { role: 'user', text: effectiveMsg, imageUrl: imgToSend || undefined },
    ]);
    if (!textOverride) setAdminAiInput('');
    setAdminAiImage('');
    setAdminAiLoading(true);

    try {
      const res = await askHelpAssistant({
        message: effectiveMsg,
        history: adminAiMessages.slice(-6),
        context: {
          screen: 'dashboard',
          docType: admin.docType,
          isAndroid,
          adminPanel: true,
        },
        imageDataUrl: imgToSend || undefined,
      });

      setAdminAiMessages((prev) => [
        ...prev,
        {
          role: 'assistant',
          text: res.reply,
        },
      ]);
    } catch (err) {
      setAdminAiMessages((prev) => [
        ...prev,
        {
          role: 'assistant',
          text: err instanceof Error ? err.message : 'Error consultando la IA de administrador.',
        },
      ]);
    } finally {
      setAdminAiLoading(false);
    }
  };

  if (!admin.isAdmin) {
    return (
      <div className="bg-white border border-red-200 rounded-2xl p-8 text-center space-y-2">
        <ShieldX className="w-8 h-8 text-red-600 mx-auto" />
        <h2 className="font-display text-lg font-bold text-slate-950">Acceso restringido</h2>
        <p className="text-sm text-slate-600">
          Esta consola requiere el campo <code>es_administrador: true</code> en tu documento de Firebase.
        </p>
      </div>
    );
  }

  const isTargetVerified = selectedChatMerchant ? selectedChatMerchant.verified : selectedChat?.verified;
  const isTargetSuspended = selectedChatMerchant
    ? selectedChatMerchant.suspended
    : selectedChat?.suspended;

  return (
    <div className="space-y-6">
      <div className="bg-slate-950 text-white rounded-2xl p-6 border border-slate-800 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <p className="text-xs font-bold text-rose-400 uppercase tracking-wider">
            Consola Secreta de Administración · AlExpressVE
          </p>
          <h1 className="font-display text-2xl font-extrabold mt-1">
            Panel de Moderación, Soporte Humano e IA Maestra
          </h1>
          <p className="text-xs text-slate-300 mt-1">
            Atiende chats humanos en vivo (desconectando la IA), otorga o retira verificaciones, aplica baneos temporales y consulta código o base de datos sin restricciones.
          </p>
        </div>

        <div className="grid grid-cols-3 gap-2.5 text-center shrink-0">
          <div className="px-3.5 py-2 rounded-xl bg-slate-900 border border-slate-800">
            <p className="text-lg font-extrabold text-amber-300 tabular-nums">{waitingCount}</p>
            <p className="text-[11px] text-slate-400">En espera</p>
          </div>
          <div className="px-3.5 py-2 rounded-xl bg-slate-900 border border-slate-800">
            <p className="text-lg font-extrabold text-white tabular-nums">{unverifiedMerchantsCount}</p>
            <p className="text-[11px] text-slate-400">Sin verificar</p>
          </div>
          <div className="px-3.5 py-2 rounded-xl bg-slate-900 border border-slate-800">
            <p className="text-lg font-extrabold text-emerald-300 tabular-nums">{pendingQuestionsCount}</p>
            <p className="text-[11px] text-slate-400">Preguntas IA</p>
          </div>
        </div>
      </div>

      <div className="flex flex-wrap gap-2 bg-white border border-slate-200 rounded-2xl p-2">
        <button
          type="button"
          onClick={() => setTab('soporte')}
          className={`flex-1 min-w-[160px] py-2.5 px-3.5 rounded-xl text-xs font-bold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer ${
            tab === 'soporte' ? 'bg-rose-600 text-white' : 'text-slate-700 hover:bg-slate-100'
          }`}
        >
          <Headset className="w-4 h-4 shrink-0" />
          Soporte Humano ({activeCount})
        </button>
        <button
          type="button"
          onClick={() => setTab('cuentas')}
          className={`flex-1 min-w-[160px] py-2.5 px-3.5 rounded-xl text-xs font-bold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer ${
            tab === 'cuentas' ? 'bg-rose-600 text-white' : 'text-slate-700 hover:bg-slate-100'
          }`}
        >
          <Users className="w-4 h-4 shrink-0" />
          Cuentas y Verificación ({merchants.length})
        </button>
        <button
          type="button"
          onClick={() => setTab('preguntas')}
          className={`flex-1 min-w-[160px] py-2.5 px-3.5 rounded-xl text-xs font-bold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer ${
            tab === 'preguntas' ? 'bg-rose-600 text-white' : 'text-slate-700 hover:bg-slate-100'
          }`}
        >
          <MessageSquareText className="w-4 h-4 shrink-0" />
          Preguntas IA ({aiQuestions.length})
        </button>
        <button
          type="button"
          onClick={() => setTab('pagos')}
          className={`flex-1 min-w-[160px] py-2.5 px-3.5 rounded-xl text-xs font-bold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer ${
            tab === 'pagos' ? 'bg-rose-600 text-white' : 'text-slate-700 hover:bg-slate-100'
          }`}
        >
          <LockOpen className="w-4 h-4 shrink-0" />
          Métodos de pago
        </button>
        <button
          type="button"
          onClick={() => setTab('ia_admin')}
          className={`flex-1 min-w-[160px] py-2.5 px-3.5 rounded-xl text-xs font-bold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer ${
            tab === 'ia_admin' ? 'bg-slate-950 text-white' : 'text-slate-700 hover:bg-slate-100'
          }`}
        >
          <Code2 className="w-4 h-4 shrink-0" />
          IA Técnica Admin
        </button>
      </div>

      {/* TAB 1: SOPORTE HUMANO EN VIVO */}
      {tab === 'soporte' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <section className="lg:col-span-4 bg-white border border-slate-200 rounded-2xl overflow-hidden">
            <div className="px-4 py-3.5 border-b border-slate-200 bg-slate-50 flex items-center justify-between">
              <h2 className="font-display text-sm font-bold text-slate-950">Solicitudes de ayuda humana</h2>
              <span className="text-xs font-mono text-slate-500 tabular-nums">{supportChats.length}</span>
            </div>

            {supportChats.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500">
                No hay solicitudes de soporte humano todavía. Cuando un vendedor presione &ldquo;Solicitar ayuda Humana&rdquo;, aparecerá aquí en tiempo real.
              </div>
            ) : (
              <div className="divide-y divide-slate-100 max-h-[540px] overflow-y-auto">
                {supportChats.map((c) => {
                  const selected = c.id === selectedChatId;
                  return (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => {
                        setSelectedChatId(c.id);
                        setChatNotice(null);
                        setShowBanForm(false);
                      }}
                      className={`w-full text-left p-4 transition-colors cursor-pointer ${
                        selected ? 'bg-rose-50' : 'hover:bg-slate-50'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-sm font-bold text-slate-950 truncate">{c.storeName}</span>
                        <span
                          className={`text-[11px] font-bold shrink-0 ${
                            c.status === 'waiting_admin'
                              ? 'text-amber-700'
                              : c.status === 'admin_connected'
                                ? 'text-emerald-700'
                                : 'text-slate-400'
                          }`}
                        >
                          {c.status === 'waiting_admin'
                            ? 'Esperando'
                            : c.status === 'admin_connected'
                              ? 'En vivo'
                              : 'Cerrado'}
                        </span>
                      </div>
                      <p className="text-[11px] font-mono text-slate-500 mt-0.5">
                        {c.docType}: {c.docNumber}
                      </p>
                      <p className="text-xs text-slate-600 mt-1.5 line-clamp-2">{c.lastMessagePreview}</p>
                    </button>
                  );
                })}
              </div>
            )}
          </section>

          <section className="lg:col-span-8 bg-white border border-slate-200 rounded-2xl overflow-hidden flex flex-col">
            {!selectedChat ? (
              <div className="p-12 text-center text-sm text-slate-500">
                Selecciona una conversación de la izquierda para responder o moderar la cuenta.
              </div>
            ) : (
              <>
                <header className="p-4 border-b border-slate-200 bg-slate-50 space-y-3">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="font-display text-base font-bold text-slate-950">
                          {selectedChat.storeName}
                        </h3>
                        <span className="text-xs font-mono text-slate-500">
                          {selectedChat.docType} {selectedChat.docNumber}
                        </span>
                      </div>
                      <p className="text-xs text-slate-600 mt-0.5">
                        {selectedChat.merchantEmail} ·{' '}
                        <span className={isTargetVerified ? 'text-emerald-700 font-bold' : 'text-amber-700 font-bold'}>
                          {isTargetVerified ? 'Verificada' : 'Sin verificar'}
                        </span>{' '}
                        ·{' '}
                        <span className={isTargetSuspended ? 'text-red-700 font-bold' : 'text-slate-600'}>
                          {isTargetSuspended ? 'Suspendida (Baneo)' : 'Cuenta activa'}
                        </span>
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {selectedChat.status === 'waiting_admin' && (
                        <button
                          type="button"
                          disabled={chatActionBusy}
                          onClick={handleClaimChat}
                          className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <Headset className="w-3.5 h-3.5" />
                          Atender y desconectar IA
                        </button>
                      )}
                      {selectedChat.status !== 'closed' && (
                        <button
                          type="button"
                          disabled={chatActionBusy}
                          onClick={handleCloseSelectedChat}
                          className="px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <PhoneOff className="w-3.5 h-3.5" />
                          Cerrar conversación
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Controles de Moderación en vivo dentro del chat */}
                  <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-200">
                    {!isTargetVerified ? (
                      <button
                        type="button"
                        disabled={chatActionBusy}
                        onClick={() => handleChatModeration('verify')}
                        className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <BadgeCheck className="w-3.5 h-3.5" />
                        Dar verificación
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={chatActionBusy}
                        onClick={() => handleChatModeration('revoke')}
                        className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <ShieldAlert className="w-3.5 h-3.5" />
                        Quitar verificación
                      </button>
                    )}

                    {!isTargetSuspended ? (
                      <button
                        type="button"
                        disabled={chatActionBusy}
                        onClick={() => setShowBanForm((v) => !v)}
                        className="px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <Ban className="w-3.5 h-3.5" />
                        Suspender cuenta (Baneo temporal)
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={chatActionBusy}
                        onClick={() => handleChatModeration('unban')}
                        className="px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <LockOpen className="w-3.5 h-3.5" />
                        Reactivar cuenta
                      </button>
                    )}
                  </div>

                  {showBanForm && (
                    <div className="p-3 rounded-xl bg-red-50 border border-red-200 space-y-2.5">
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                        <div>
                          <label className="block text-[11px] font-bold text-red-900">Duración del baneo</label>
                          <select
                            value={banHours}
                            onChange={(e) => setBanHours(Number(e.target.value))}
                            className="mt-1 w-full px-2.5 py-1.5 text-xs bg-white border border-red-200 rounded-lg"
                          >
                            <option value={1}>1 hora</option>
                            <option value={24}>24 horas (1 día)</option>
                            <option value={72}>3 días (72 horas)</option>
                            <option value={168}>7 días (1 semana)</option>
                            <option value={720}>30 días (1 mes)</option>
                          </select>
                        </div>
                        <div className="sm:col-span-2">
                          <label className="block text-[11px] font-bold text-red-900">Motivo del baneo</label>
                          <input
                            type="text"
                            value={banReason}
                            onChange={(e) => setBanReason(e.target.value)}
                            placeholder="Ej. Documentos ilegibles o contenido prohibido"
                            className="mt-1 w-full px-2.5 py-1.5 text-xs bg-white border border-red-200 rounded-lg"
                          />
                        </div>
                      </div>
                      <div className="flex justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => setShowBanForm(false)}
                          className="px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-white rounded-lg cursor-pointer"
                        >
                          Cancelar
                        </button>
                        <button
                          type="button"
                          disabled={chatActionBusy}
                          onClick={() => handleChatModeration('ban')}
                          className="px-3.5 py-1.5 rounded-lg bg-red-700 hover:bg-red-800 text-white text-xs font-bold cursor-pointer"
                        >
                          Aplicar baneo temporal
                        </button>
                      </div>
                    </div>
                  )}

                  {chatNotice && (
                    <div
                      className={`p-2.5 rounded-xl border text-xs flex items-center gap-2 ${
                        chatNotice.type === 'success'
                          ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                          : 'bg-red-50 border-red-200 text-red-900'
                      }`}
                    >
                      {chatNotice.type === 'success' ? (
                        <CheckCircle2 className="w-4 h-4 shrink-0" />
                      ) : (
                        <AlertCircle className="w-4 h-4 shrink-0" />
                      )}
                      <span>{chatNotice.text}</span>
                    </div>
                  )}
                </header>

                <div ref={chatScrollRef} className="p-4 space-y-3 bg-slate-50 h-80 overflow-y-auto">
                  {chatMessages.map((m) => (
                    <div
                      key={m.id}
                      className={`flex ${
                        m.senderRole === 'admin'
                          ? 'justify-end'
                          : m.senderRole === 'system'
                            ? 'justify-center'
                            : 'justify-start'
                      }`}
                    >
                      <div
                        className={`max-w-[82%] rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed whitespace-pre-wrap ${
                          m.senderRole === 'admin'
                            ? 'bg-slate-950 text-white rounded-br-sm'
                            : m.senderRole === 'system'
                              ? 'bg-amber-50 border border-amber-200 text-amber-950 text-[11px]'
                              : 'bg-white border border-slate-200 text-slate-900 rounded-bl-sm'
                        }`}
                      >
                        <p className="text-[10px] font-bold opacity-75 mb-1">
                          {m.senderName} · {new Date(m.createdAt).toLocaleTimeString('es-VE')}
                        </p>
                        {m.imageUrl && (
                          <img
                            src={m.imageUrl}
                            alt="Adjunto en chat"
                            className="mb-2 max-h-48 rounded-lg border border-slate-200 object-contain bg-white"
                          />
                        )}
                        <p>{m.text}</p>
                      </div>
                    </div>
                  ))}
                </div>

                {selectedChat.status !== 'closed' ? (
                  <form onSubmit={handleSendChatMessage} className="p-3 border-t border-slate-200 bg-white space-y-2">
                    {chatImage && (
                      <div className="flex items-center gap-2 p-2 rounded-xl bg-slate-50 border border-slate-200">
                        <img src={chatImage} alt="Preview" className="w-12 h-12 rounded-lg object-cover" />
                        <span className="text-xs text-slate-600 flex-1">Foto lista para enviar</span>
                        <button
                          type="button"
                          onClick={() => setChatImage('')}
                          className="p-1 text-red-600 hover:bg-red-50 rounded-lg cursor-pointer"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      </div>
                    )}
                    <div className="flex items-center gap-2">
                      <label
                        title="Adjuntar imagen"
                        className="p-2.5 rounded-xl border border-slate-300 bg-slate-50 hover:bg-slate-100 text-slate-700 cursor-pointer shrink-0"
                      >
                        <ImagePlus className="w-4 h-4" />
                        <input
                          type="file"
                          accept="image/*"
                          onChange={handleAttachChatImage}
                          className="sr-only"
                        />
                      </label>
                      <input
                        type="text"
                        value={chatReply}
                        onChange={(e) => setChatReply(e.target.value)}
                        placeholder="Responder directamente como Administrador (IA desconectada)..."
                        className="flex-1 px-3 py-2 text-xs border border-slate-300 rounded-xl"
                      />
                      <button
                        type="submit"
                        disabled={sendingChatMsg || (!chatReply.trim() && !chatImage)}
                        className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        {sendingChatMsg ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Send className="w-3.5 h-3.5" />
                        )}
                        Responder
                      </button>
                    </div>
                  </form>
                ) : (
                  <div className="p-3 border-t border-slate-200 bg-slate-100 text-center text-xs text-slate-600">
                    Conversación cerrada ({selectedChat.closedBy === 'admin' ? 'por administrador' : 'por comercio'}). La IA fue reactivada para este vendedor.
                  </div>
                )}
              </>
            )}
          </section>
        </div>
      )}

      {/* TAB 2: CUENTAS, VERIFICACIONES DE RIF/CÉDULA Y BANEOS */}
      {tab === 'cuentas' && (
        <section className="bg-white border border-slate-200 rounded-2xl p-6 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <h2 className="font-display text-lg font-bold text-slate-950">
                Cuentas registradas y verificaciones de RIF / Cédula
              </h2>
              <p className="text-xs text-slate-500">
                Administra verificaciones manuales y suspensiones temporales de cualquier tienda en Venezuela.
              </p>
            </div>
            <div className="relative w-full sm:w-80">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="search"
                value={merchantSearch}
                onChange={(e) => setMerchantSearch(e.target.value)}
                placeholder="Buscar tienda, RIF, cédula o correo..."
                className="w-full pl-9 pr-3 py-2 text-sm border border-slate-300 rounded-xl"
              />
            </div>
          </div>

          {accountNotice && (
            <div
              className={`p-3 rounded-xl border text-xs flex items-center gap-2 ${
                accountNotice.type === 'success'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : 'bg-red-50 border-red-200 text-red-900'
              }`}
            >
              {accountNotice.type === 'success' ? (
                <CheckCircle2 className="w-4 h-4 shrink-0" />
              ) : (
                <AlertCircle className="w-4 h-4 shrink-0" />
              )}
              <span>{accountNotice.text}</span>
            </div>
          )}

          <div className="space-y-3">
            {filteredMerchants.map((m) => (
              <article
                key={m.id}
                className="p-4 rounded-xl border border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-4"
              >
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="font-bold text-sm text-slate-950">{m.storeName}</h3>
                    <span className="text-xs font-mono text-slate-600">
                      {m.docType}: {m.docNumber}
                    </span>
                    {m.isAdmin && (
                      <span className="text-[11px] font-bold text-rose-700 bg-rose-50 border border-rose-200 px-2 py-0.5 rounded-md">
                        ADMIN
                      </span>
                    )}
                    <span
                      className={`text-xs font-semibold inline-flex items-center gap-1 ${
                        m.verified ? 'text-emerald-700' : 'text-amber-700'
                      }`}
                    >
                      {m.verified ? <BadgeCheck className="w-3.5 h-3.5" /> : <ShieldAlert className="w-3.5 h-3.5" />}
                      {m.verified ? 'Verificada' : 'No verificada'}
                    </span>
                    {m.suspended && (
                      <span className="text-xs font-bold text-red-700">
                        · Suspendida {m.suspendedUntil ? `hasta ${new Date(m.suspendedUntil).toLocaleString('es-VE')}` : ''}
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-slate-600">
                    Vendedor: <strong>{m.sellerName}</strong> · {m.email} · {m.phone}
                  </p>
                  {m.suspensionReason && m.suspended && (
                    <p className="text-xs text-red-700">Motivo baneo: {m.suspensionReason}</p>
                  )}
                  {m.verificationSummary && (
                    <p className="text-[11px] text-slate-500">{m.verificationSummary}</p>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {!m.verified ? (
                    <button
                      type="button"
                      disabled={busyMerchantId === m.id}
                      onClick={() => handleAccountAction(m, 'verify')}
                      className="px-3 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <ShieldCheck className="w-3.5 h-3.5" />
                      Dar verificación
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={busyMerchantId === m.id}
                      onClick={() => handleAccountAction(m, 'revoke')}
                      className="px-3 py-2 rounded-lg bg-amber-50 hover:bg-amber-100 border border-amber-300 text-amber-900 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <ShieldAlert className="w-3.5 h-3.5" />
                      Quitar verificación
                    </button>
                  )}

                  {!m.suspended ? (
                    <button
                      type="button"
                      disabled={busyMerchantId === m.id || m.id === admin.id}
                      onClick={() => {
                        setBanModalTarget(m);
                        setModalBanHours(24);
                        setModalBanReason('');
                      }}
                      className="px-3 py-2 rounded-lg bg-red-600 hover:bg-red-700 disabled:opacity-40 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <Ban className="w-3.5 h-3.5" />
                      Baneo temporal
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={busyMerchantId === m.id}
                      onClick={() => handleAccountAction(m, 'unban')}
                      className="px-3 py-2 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <LockOpen className="w-3.5 h-3.5" />
                      Reactivar
                    </button>
                  )}
                </div>
              </article>
            ))}
          </div>
        </section>
      )}

      {/* Modal baneo desde cuentas */}
      {banModalTarget && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-xs"
        >
          <form
            onSubmit={handleConfirmModalBan}
            className="w-full max-w-md bg-white border border-slate-200 rounded-2xl p-6 space-y-4 shadow-2xl"
          >
            <h3 className="font-display text-lg font-bold text-slate-950">
              Suspender cuenta temporalmente
            </h3>
            <p className="text-xs text-slate-600">
              Tienda: <strong>{banModalTarget.storeName}</strong> ({banModalTarget.docNumber})
            </p>
            <div>
              <label className="block text-xs font-bold text-slate-800">Duración</label>
              <select
                value={modalBanHours}
                onChange={(e) => setModalBanHours(Number(e.target.value))}
                className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-xl"
              >
                <option value={1}>1 hora</option>
                <option value={24}>24 horas (1 día)</option>
                <option value={72}>3 días</option>
                <option value={168}>7 días</option>
                <option value={720}>30 días</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-800">Motivo del baneo temporal</label>
              <textarea
                rows={2}
                required
                value={modalBanReason}
                onChange={(e) => setModalBanReason(e.target.value)}
                placeholder="Ej. Incumplimiento de verificación RIF/Cédula o catálogo prohibido"
                className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-xl"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setBanModalTarget(null)}
                className="px-4 py-2 rounded-xl border border-slate-300 text-xs font-bold text-slate-700 cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={busyMerchantId === banModalTarget.id}
                className="px-4 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-bold cursor-pointer"
              >
                Confirmar baneo temporal
              </button>
            </div>
          </form>
        </div>
      )}

      {/* TAB 3: PREGUNTAS HECHAS A LA IA POR VENDEDORES */}
      {tab === 'preguntas' && (
        <section className="bg-white border border-slate-200 rounded-2xl p-6 space-y-5">
          <div>
            <h2 className="font-display text-lg font-bold text-slate-950">
              Preguntas realizadas a la IA de ayuda
            </h2>
            <p className="text-xs text-slate-500">
              Supervisa las dudas e imágenes que los comercios consultan a la IA y envía una respuesta oficial como administrador si deseas intervenir.
            </p>
          </div>

          {aiQuestions.length === 0 ? (
            <p className="text-sm text-slate-500 py-8 text-center">
              Aún no se han registrado consultas de vendedores a la IA.
            </p>
          ) : (
            <div className="space-y-4">
              {aiQuestions.map((q) => (
                <article key={q.id} className="p-4 rounded-xl border border-slate-200 space-y-3 bg-slate-50">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="font-bold text-slate-950">
                      {q.storeName} ({q.docType}: {q.docNumber})
                    </span>
                    <span className="font-mono text-slate-500 tabular-nums">
                      {new Date(q.createdAt).toLocaleString('es-VE')}
                    </span>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <div className="p-3 rounded-xl bg-white border border-slate-200 text-xs space-y-2">
                      <p className="font-bold text-rose-700">Pregunta del vendedor:</p>
                      <p className="text-slate-800 whitespace-pre-wrap">{q.question}</p>
                      {q.imageUrl && (
                        <img
                          src={q.imageUrl}
                          alt="Foto adjuntada por vendedor"
                          className="max-h-40 rounded-lg border border-slate-200 object-contain"
                        />
                      )}
                    </div>
                    <div className="p-3 rounded-xl bg-white border border-slate-200 text-xs space-y-2">
                      <p className="font-bold text-slate-700">
                        Respuesta de la IA {q.hasCanvasDraw ? '(incluyó dibujo en canvas)' : ''}:
                      </p>
                      <p className="text-slate-700 whitespace-pre-wrap">{q.aiReply}</p>
                    </div>
                  </div>

                  {q.adminReply ? (
                    <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-950">
                      <p className="font-bold">
                        Respuesta oficial de {q.adminName || 'Administrador'}:
                      </p>
                      <p className="mt-1 whitespace-pre-wrap">{q.adminReply}</p>
                    </div>
                  ) : (
                    <div className="flex flex-col sm:flex-row gap-2">
                      <input
                        type="text"
                        value={questionReplies[q.id] || ''}
                        onChange={(e) =>
                          setQuestionReplies((prev) => ({ ...prev, [q.id]: e.target.value }))
                        }
                        placeholder="Escribir respuesta manual del administrador..."
                        className="flex-1 px-3 py-2 text-xs bg-white border border-slate-300 rounded-xl"
                      />
                      <button
                        type="button"
                        disabled={sendingQuestionId === q.id || !(questionReplies[q.id] || '').trim()}
                        onClick={() => handleReplyQuestion(q.id)}
                        className="px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white text-xs font-bold cursor-pointer"
                      >
                        {sendingQuestionId === q.id ? 'Guardando...' : 'Responder por la IA'}
                      </button>
                    </div>
                  )}
                </article>
              ))}
            </div>
          )}
        </section>
      )}

      {tab === 'pagos' && <PaymentSettingsPanel />}

      {/* TAB 4: IA TÉCNICA SIN RESTRICCIONES PARA ADMINISTRADOR */}
      {tab === 'ia_admin' && (
        <section className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
          <header className="px-5 py-4 bg-slate-950 text-white flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <Bot className="w-5 h-5 text-rose-400" />
              <div>
                <h2 className="font-display text-base font-bold">
                  IA Maestra del Administrador (Acceso Técnico Total)
                </h2>
                <p className="text-xs text-slate-400">
                  Responde sobre el código interno, base de datos, seguridad y lectura de fotografías.
                </p>
              </div>
            </div>
          </header>

          <div ref={adminAiScrollRef} className="p-4 space-y-4 bg-slate-50 max-h-[480px] overflow-y-auto">
            {adminAiMessages.map((m, idx) => (
              <div key={idx} className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                <div
                  className={`max-w-[90%] rounded-2xl px-4 py-3 text-xs leading-relaxed whitespace-pre-wrap ${
                    m.role === 'user'
                      ? 'bg-rose-600 text-white rounded-br-sm'
                      : 'bg-white border border-slate-200 text-slate-800 rounded-bl-sm shadow-2xs'
                  }`}
                >
                  {m.imageUrl && (
                    <img
                      src={m.imageUrl}
                      alt="Foto analizada"
                      className="mb-2 max-h-52 rounded-lg border border-slate-200 object-contain bg-white"
                    />
                  )}
                  <p>{m.text}</p>
                </div>
              </div>
            ))}
            {adminAiLoading && (
              <div className="flex justify-start">
                <div className="bg-white border border-slate-200 rounded-2xl px-4 py-2.5 text-xs text-slate-600 flex items-center gap-2">
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-rose-600" />
                  <span>Procesando consulta técnica de administrador...</span>
                </div>
              </div>
            )}
          </div>

          <div className="px-4 py-2.5 bg-white border-t border-slate-100 flex flex-wrap gap-1.5">
            {ADMIN_AI_PROMPTS.map((p) => (
              <button
                key={p}
                type="button"
                disabled={adminAiLoading}
                onClick={() => void sendAdminAiQuestion(p)}
                className="text-[11px] font-medium px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-rose-50 hover:text-rose-700 text-slate-700 cursor-pointer"
              >
                {p}
              </button>
            ))}
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void sendAdminAiQuestion();
            }}
            className="p-4 border-t border-slate-200 bg-white space-y-2.5"
          >
            {adminAiImage && (
              <div className="flex items-center gap-2.5 p-2 rounded-xl bg-slate-50 border border-slate-200">
                <img src={adminAiImage} alt="Adjunto" className="w-12 h-12 rounded-lg object-cover" />
                <span className="text-xs text-slate-700 flex-1">Fotografía lista para análisis IA</span>
                <button
                  type="button"
                  onClick={() => setAdminAiImage('')}
                  className="p-1 text-red-600 hover:bg-red-50 rounded-lg cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            )}
            <div className="flex flex-wrap items-center gap-2">
              <label
                title="Adjuntar foto para que la IA la lea"
                className="p-2.5 rounded-xl border border-slate-300 bg-slate-50 hover:bg-slate-100 text-slate-700 cursor-pointer shrink-0"
              >
                <ImagePlus className="w-4 h-4 text-rose-600" />
                <input
                  type="file"
                  accept="image/*"
                  onChange={handleAttachAdminAiImage}
                  className="sr-only"
                />
              </label>
              <input
                type="text"
                value={adminAiInput}
                onChange={(e) => setAdminAiInput(e.target.value)}
                placeholder="Pregunta lo que sea (código interno, Firestore, reglas o fotos)..."
                className="flex-1 min-w-[200px] px-3.5 py-2.5 text-xs border border-slate-300 rounded-xl"
              />
              <button
                type="submit"
                disabled={adminAiLoading || (!adminAiInput.trim() && !adminAiImage)}
                className="px-4 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Send className="w-4 h-4" />
                Enviar
              </button>
            </div>
          </form>
        </section>
      )}
    </div>
  );
};
