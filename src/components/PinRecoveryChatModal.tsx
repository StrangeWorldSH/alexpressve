import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Headset,
  KeyRound,
  Loader2,
  Send,
  ShieldCheck,
  X,
} from 'lucide-react';
import {
  openOrGetPinRecoveryRequest,
  sendPinRecoveryMessage,
  subscribePinRecoveryMessages,
  subscribePinRecoveryRequest,
  verifyPinRecoveryCodesAndClose,
} from '../lib/api';
import { isValidFourDigitCode } from '../lib/cryptoCompat';
import type { PinRecoveryMessage, PinRecoveryRequest } from '../types';

interface PinRecoveryChatModalProps {
  open: boolean;
  userEmail: string | null;
  userName?: string | null;
  userPhone?: string | null;
  roleLabel?: string | null;
  onClose: () => void;
  onVerifiedSuccess: () => void;
}

export const PinRecoveryChatModal: React.FC<PinRecoveryChatModalProps> = ({
  open,
  userEmail,
  userName,
  userPhone,
  roleLabel,
  onClose,
  onVerifiedSuccess,
}) => {
  const [loading, setLoading] = useState(true);
  const [request, setRequest] = useState<PinRecoveryRequest | null>(null);
  const [messages, setMessages] = useState<PinRecoveryMessage[]>([]);
  const [chatText, setChatText] = useState('');
  const [sendingMsg, setSendingMsg] = useState(false);

  const [numeroCode, setNumeroCode] = useState('');
  const [correoCode, setCorreoCode] = useState('');
  const [verifying, setVerifying] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [codeError, setCodeError] = useState<string | null>(null);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const autoCheckedPairRef = useRef<string>('');
  const onVerifiedRef = useRef(onVerifiedSuccess);
  onVerifiedRef.current = onVerifiedSuccess;

  useEffect(() => {
    if (!open) {
      setRequest(null);
      setMessages([]);
      setChatText('');
      setNumeroCode('');
      setCorreoCode('');
      setErrorMsg(null);
      setCodeError(null);
      autoCheckedPairRef.current = '';
      return;
    }

    let cancelled = false;
    setLoading(true);
    setErrorMsg(null);

    openOrGetPinRecoveryRequest({
      name: userName,
      email: userEmail,
      phone: userPhone,
      role: roleLabel || 'Usuario',
    })
      .then((reqDoc) => {
        if (!cancelled) {
          setRequest(reqDoc);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setErrorMsg(
            err instanceof Error
              ? err.message
              : 'No se pudo abrir el chat de recuperación PIN con Administración.'
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open, userEmail, userName, userPhone, roleLabel]);

  useEffect(() => {
    if (!open || !request?.id) return;
    const unsubReq = subscribePinRecoveryRequest(
      request.id,
      (updated) => {
        if (updated) setRequest(updated);
      },
      (err) =>
        setErrorMsg(err instanceof Error ? err.message : 'Error sincronizando estado de recuperación.')
    );
    const unsubMsgs = subscribePinRecoveryMessages(
      request.id,
      setMessages,
      (err) => setErrorMsg(err instanceof Error ? err.message : 'Error cargando chat con Admin.')
    );
    return () => {
      unsubReq();
      unsubMsgs();
    };
  }, [open, request?.id]);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages]);

  const submitCodesVerification = async (numVal: string, mailVal: string) => {
    if (!request || verifying) return;
    setCodeError(null);
    if (!request.codesConfigured || request.status !== 'codigos_enviados') {
      setCodeError(
        'Un administrador aún está preparando y enviando tus códigos. Escríbele en el chat o espera unos segundos.'
      );
      return;
    }
    if (!isValidFourDigitCode(numVal) || !isValidFourDigitCode(mailVal)) {
      setCodeError('Ingresa los 4 números en "Numero" y los 4 números en "Correo".');
      return;
    }

    setVerifying(true);
    try {
      const ok = await verifyPinRecoveryCodesAndClose({
        request,
        numeroCode: numVal,
        correoCode: mailVal,
      });
      if (ok) {
        onVerifiedRef.current();
      } else {
        setCodeError(
          'Los códigos ingresados en Numero o Correo no coinciden con los enviados por el administrador.'
        );
      }
    } catch (err) {
      setCodeError(
        err instanceof Error ? err.message : 'No se pudieron verificar los códigos.'
      );
    } finally {
      setVerifying(false);
    }
  };

  // Automatically verify & close chat as soon as the user types both 4-digit codes matching what the Admin set
  useEffect(() => {
    if (
      !open ||
      !request ||
      !request.codesConfigured ||
      request.status !== 'codigos_enviados' ||
      verifying
    ) {
      return;
    }
    if (isValidFourDigitCode(numeroCode) && isValidFourDigitCode(correoCode)) {
      const pairKey = `${request.id}:${request.updatedAt}:${numeroCode}:${correoCode}`;
      if (autoCheckedPairRef.current === pairKey) return;
      autoCheckedPairRef.current = pairKey;
      void submitCodesVerification(numeroCode, correoCode);
    }
  });

  if (!open) return null;

  const handleSendChat = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!request || !chatText.trim() || sendingMsg) return;
    setErrorMsg(null);
    setSendingMsg(true);
    try {
      await sendPinRecoveryMessage({
        requestId: request.id,
        ownerUid: request.ownerUid,
        senderRole: 'usuario',
        senderName: userName || userEmail || 'Usuario',
        text: chatText,
        currentStatus: request.status,
      });
      setChatText('');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'No se pudo enviar el mensaje.');
    } finally {
      setSendingMsg(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/65 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="w-full max-w-2xl bg-white border border-slate-200 rounded-3xl shadow-2xl overflow-hidden flex flex-col max-h-[92vh]">
        {/* Header */}
        <div className="bg-slate-950 text-white px-5 py-4 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <span className="p-2 rounded-xl bg-amber-400 text-slate-950 shrink-0">
              <Headset className="w-5 h-5" />
            </span>
            <div className="min-w-0">
              <h2 className="font-display text-base font-extrabold truncate">
                Recuperación de PIN · Chat con Administrador
              </h2>
              <p className="text-[11px] text-amber-300 truncate">
                {userEmail || request?.ownerEmail} {roleLabel ? `· ${roleLabel}` : ''}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar ventana"
            className="p-2 rounded-xl hover:bg-white/10 text-slate-300 hover:text-white cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {loading ? (
          <div className="p-10 flex flex-col items-center justify-center gap-3 text-center">
            <Loader2 className="w-8 h-8 text-amber-500 animate-spin" />
            <p className="text-sm font-semibold text-slate-700">
              Conectando chat de recuperación con un administrador...
            </p>
          </div>
        ) : (
          <div className="flex-1 overflow-y-auto p-5 space-y-4">
            {errorMsg && (
              <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs font-semibold text-rose-800 flex items-start gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600" />
                <span>{errorMsg}</span>
              </div>
            )}

            {/* Status banner */}
            <div
              className={`p-3 rounded-2xl border text-xs flex items-center justify-between gap-2 ${
                request?.codesConfigured
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-950'
                  : 'bg-amber-50 border-amber-200 text-amber-950'
              }`}
            >
              <div className="flex items-center gap-2 font-bold">
                {request?.codesConfigured ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                ) : (
                  <ShieldCheck className="w-4 h-4 text-amber-700 shrink-0" />
                )}
                <span>
                  {request?.codesConfigured
                    ? 'Códigos configurados por Administración. Ingrésalos abajo para crear un nuevo PIN.'
                    : 'Solicitud abierta. Conversa con el administrador para recibir tus códigos de verificación.'}
                </span>
              </div>
            </div>

            {/* Live Chat Thread */}
            <div className="border border-slate-200 rounded-2xl overflow-hidden bg-slate-50">
              <div
                ref={scrollRef}
                className="h-52 overflow-y-auto p-3.5 space-y-2.5 text-xs"
              >
                {messages.length === 0 ? (
                  <p className="text-center text-slate-400 py-8">
                    Iniciando conversación con el equipo administrativo...
                  </p>
                ) : (
                  messages.map((m) => (
                    <div
                      key={m.id}
                      className={`p-2.5 rounded-xl max-w-[88%] ${
                        m.senderRole === 'system'
                          ? 'bg-amber-50 border border-amber-200 text-slate-800 mx-auto max-w-full text-center'
                          : m.senderRole === 'usuario'
                            ? 'bg-slate-950 text-white ml-auto'
                            : 'bg-white border border-slate-200 text-slate-900 mr-auto'
                      }`}
                    >
                      <p className="text-[10px] font-bold opacity-75">
                        {m.senderName}
                      </p>
                      <p className="mt-0.5 whitespace-pre-wrap leading-relaxed">{m.text}</p>
                    </div>
                  ))
                )}
              </div>

              <form
                onSubmit={handleSendChat}
                className="p-2.5 bg-white border-t border-slate-200 flex items-center gap-2"
              >
                <input
                  type="text"
                  value={chatText}
                  onChange={(e) => setChatText(e.target.value)}
                  placeholder="Escribe un mensaje al administrador..."
                  className="flex-1 px-3 py-2 text-xs border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-amber-400"
                />
                <button
                  type="submit"
                  disabled={sendingMsg || !chatText.trim()}
                  className="px-3.5 py-2 rounded-xl bg-slate-950 hover:bg-slate-800 text-amber-300 text-xs font-extrabold inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                >
                  {sendingMsg ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Send className="w-3.5 h-3.5" />
                  )}
                  Enviar
                </button>
              </form>
            </div>

            {/* Dual 4-digit codes form */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void submitCodesVerification(numeroCode, correoCode);
              }}
              className="p-4 rounded-2xl bg-amber-50/70 border border-amber-200 space-y-3"
            >
              <p className="text-xs font-bold text-slate-900 leading-relaxed">
                Por favor se está enviando un correo a su número de WhatsApp y correo electrónico, por favor ponga los códigos a continuación aquí por separado:
              </p>

              {codeError && (
                <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-xs font-semibold text-rose-800 flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600" />
                  <span>{codeError}</span>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="pin-recovery-numero"
                    className="block text-xs font-extrabold text-slate-800"
                  >
                    Numero (4 dígitos WhatsApp)
                  </label>
                  <input
                    id="pin-recovery-numero"
                    type="text"
                    inputMode="numeric"
                    maxLength={4}
                    value={numeroCode}
                    onChange={(e) => {
                      setCodeError(null);
                      setNumeroCode(e.target.value.replace(/\D/g, '').slice(0, 4));
                    }}
                    placeholder="0000"
                    className="mt-1 w-full px-3.5 py-2.5 text-center font-mono text-lg font-extrabold tracking-[0.4em] bg-white border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-amber-400"
                  />
                </div>
                <div>
                  <label
                    htmlFor="pin-recovery-correo"
                    className="block text-xs font-extrabold text-slate-800"
                  >
                    Correo (4 dígitos Email)
                  </label>
                  <input
                    id="pin-recovery-correo"
                    type="text"
                    inputMode="numeric"
                    maxLength={4}
                    value={correoCode}
                    onChange={(e) => {
                      setCodeError(null);
                      setCorreoCode(e.target.value.replace(/\D/g, '').slice(0, 4));
                    }}
                    placeholder="0000"
                    className="mt-1 w-full px-3.5 py-2.5 text-center font-mono text-lg font-extrabold tracking-[0.4em] bg-white border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-amber-400"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={
                  verifying ||
                  !request?.codesConfigured ||
                  numeroCode.length !== 4 ||
                  correoCode.length !== 4
                }
                className="w-full py-2.5 rounded-xl bg-slate-950 hover:bg-slate-800 text-amber-300 text-xs font-extrabold inline-flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer"
              >
                {verifying ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    Verificando códigos...
                  </>
                ) : (
                  <>
                    <KeyRound className="w-4 h-4" />
                    Validar códigos y crear nuevo PIN
                  </>
                )}
              </button>
            </form>
          </div>
        )}
      </div>
    </div>
  );
};
