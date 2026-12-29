import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Camera,
  CheckCircle2,
  Clock,
  Eye,
  IdCard,
  KeyRound,
  Loader2,
  Lock,
  LogOut,
  Mail,
  MailCheck,
  MoreVertical,
  Phone,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  ShoppingBag,
  Sparkles,
  Store,
  Trash2,
  Upload,
  UserCheck,
  Video,
} from 'lucide-react';
import {
  checkBuyerIdentifierExists,
  deleteBuyerBiometrics,
  getKycProviderStatus,
  loginBuyer,
  logoutFirebase,
  normalizeImageFileToDataUrl,
  registerBuyer,
  sendEmailOtp,
  submitBuyerKycVerification,
  subscribeBuyerKycSessions,
  verifySeniat,
  verifyTurnstileCaptcha,
} from '../lib/api';
import { calculateAgeYears, isAdult18Plus, normalizeBuyerIdentifier, normalizePhoneVEInput } from '../lib/commission';
import {
  captureLitVideoFrame,
  listVideoCameras,
  mapCameraErrorToSpanish,
  openCameraStream,
  waitForVideoFrameReady,
  type VideoCameraDevice,
} from '../lib/camera';
import { openAppPermissionsPrompt } from '../lib/device';
import type {
  BuyerAccount,
  BuyerKycSession,
  IdentityVerificationResult,
  StoreLocation,
} from '../types';
import { PasswordInput } from './PasswordInput';
import { PasswordRecoveryPanel } from './PasswordRecoveryPanel';
import { TermsDocument, TermsModal } from './TermsModal';
import { TurnstileCaptcha } from './TurnstileCaptcha';
import { VenezuelaMapPicker } from './VenezuelaMapPicker';

interface BuyerAuthAndKycProps {
  buyer: BuyerAccount | null;
  onAuthenticated: (buyer: BuyerAccount) => void;
  onEnterAsGuest?: () => void;
  onSwitchToMerchant: () => void;
}

const BUYER_CHALLENGES = [
  'Parpadea lentamente 2 veces mirando a la cámara',
  'Gira suavemente la cabeza a la izquierda y vuelve al centro',
  'Gira suavemente la cabeza a la derecha y sonríe',
  'Asiente con la cabeza hacia abajo y vuelve al frente',
];

function buildBuyerInstructions(): string[] {
  const pool = [...BUYER_CHALLENGES];
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return ['Mira directamente de frente a la cámara', pool[0], pool[1]];
}

const inputCls =
  'mt-1 w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-xl text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-amber-400/50 focus:border-amber-500';

export const BuyerAuthAndKyc: React.FC<BuyerAuthAndKycProps> = ({
  buyer,
  onAuthenticated,
  onEnterAsGuest,
  onSwitchToMerchant,
}) => {
  const [mode, setMode] = useState<'welcome' | 'login' | 'register'>('welcome');
  const [welcomeIdentifier, setWelcomeIdentifier] = useState('');
  const [checkingIdentifier, setCheckingIdentifier] = useState(false);
  const [recognizedInfo, setRecognizedInfo] = useState<{
    exists: boolean;
    kind: 'email' | 'phone';
    normalized: string;
  } | null>(null);
  const [kebabOpen, setKebabOpen] = useState(false);
  const [loginEmail, setLoginEmail] = useState('');
  const [loginPass, setLoginPass] = useState('');
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);

  // Registration fields
  const [cedula, setCedula] = useState('');
  const [fullName, setFullName] = useState('');
  const [birthDate, setBirthDate] = useState('');
  const [phone, setPhone] = useState('');
  const [address, setAddress] = useState('');
  const [location, setLocation] = useState<StoreLocation | null>(null);
  const [pmBank, setPmBank] = useState('');
  const [pmPhone, setPmPhone] = useState('');
  const [pmDoc, setPmDoc] = useState('');
  const [pmHolder, setPmHolder] = useState('');
  const [regEmail, setRegEmail] = useState('');
  const [regPass, setRegPass] = useState('');
  const [biometricConsent, setBiometricConsent] = useState(false);
  const [acceptedBuyerTerms, setAcceptedBuyerTerms] = useState(false);
  const [showTermsModal, setShowTermsModal] = useState(false);

  // Email OTP for buyer registration & recovery panel
  const [regPhase, setRegPhase] = useState<'form' | 'otp'>('form');
  const [expectedOtp, setExpectedOtp] = useState('');
  const [otpExpiresAt, setOtpExpiresAt] = useState(0);
  const [otpInput, setOtpInput] = useState('');
  const [otpResendCooldown, setOtpResendCooldown] = useState(0);
  const [recoveryOpen, setRecoveryOpen] = useState(false);
  const [loginCaptchaToken, setLoginCaptchaToken] = useState('');
  const [loginCaptchaReset, setLoginCaptchaReset] = useState(0);
  const [regCaptchaToken, setRegCaptchaToken] = useState('');
  const [regCaptchaReset, setRegCaptchaReset] = useState(0);

  // KYC Video Call State
  const [providerStatus, setProviderStatus] = useState<{
    configured: boolean;
    providerName: string | null;
    mode: string;
  } | null>(null);
  const [kycSessions, setKycSessions] = useState<BuyerKycSession[]>([]);
  const [cedulaPhoto, setCedulaPhoto] = useState('');
  const [instructions, setInstructions] = useState<string[]>(() => buildBuyerInstructions());
  const [callState, setCallState] = useState<'idle' | 'requesting' | 'recording' | 'done'>('idle');
  const [stepIdx, setStepIdx] = useState(0);
  const [countdown, setCountdown] = useState(0);
  const [faceFrames, setFaceFrames] = useState<string[]>([]);
  const [kycResult, setKycResult] = useState<IdentityVerificationResult | null>(null);
  const [kycError, setKycError] = useState<string | null>(null);
  const [submittingKyc, setSubmittingKyc] = useState(false);
  const [cameras, setCameras] = useState<VideoCameraDevice[]>([]);
  const [selectedCameraId, setSelectedCameraId] = useState('');
  const [warmingUpCamera, setWarmingUpCamera] = useState(false);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const timersRef = useRef<number[]>([]);
  const framesAccRef = useRef<string[]>([]);
  const darkFramesCountRef = useRef(0);
  const callRunIdRef = useRef(0);
  const authErrorRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    void getKycProviderStatus().then(setProviderStatus);
    void listVideoCameras().then(setCameras);
  }, []);

  useEffect(() => {
    if (!buyer?.id) return;
    const unsub = subscribeBuyerKycSessions(buyer.id, setKycSessions);
    return () => unsub();
  }, [buyer?.id]);

  useEffect(() => {
    if (callState === 'recording' && videoRef.current && streamRef.current) {
      videoRef.current.srcObject = streamRef.current;
      videoRef.current.play().catch(() => undefined);
    }
  }, [callState]);

  useEffect(() => {
    if (errorMsg && authErrorRef.current) {
      authErrorRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [errorMsg]);

  useEffect(() => {
    if (otpResendCooldown <= 0) return;
    const t = window.setTimeout(() => setOtpResendCooldown((v) => Math.max(0, v - 1)), 1000);
    return () => window.clearTimeout(t);
  }, [otpResendCooldown]);

  useEffect(() => {
    return () => {
      timersRef.current.forEach((t) => window.clearTimeout(t));
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((tr) => tr.stop());
      }
    };
  }, []);

  const maxAdultBirthDate = React.useMemo(() => {
    const d = new Date();
    d.setFullYear(d.getFullYear() - 18);
    return d.toISOString().slice(0, 10);
  }, []);

  const computedAge = birthDate ? calculateAgeYears(birthDate) : null;
  const adultOk = birthDate ? isAdult18Plus(birthDate) : false;
  const detectedWelcomeInput = welcomeIdentifier.trim()
    ? normalizeBuyerIdentifier(welcomeIdentifier)
    : null;

  const handleCheckWelcomeIdentifier = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setInfoMsg(null);
    setCheckingIdentifier(true);
    try {
      const res = await checkBuyerIdentifierExists(welcomeIdentifier);
      setRecognizedInfo(res);
      if (res.exists) {
        if (res.kind === 'email') {
          setLoginEmail(res.normalized);
          setInfoMsg(
            `¡Qué bueno verte de nuevo! Encontramos ${res.normalized} en AlExpressVE. Ingresa tu contraseña para continuar.`
          );
        } else {
          setInfoMsg(
            `¡Encontramos una cuenta asociada al ${res.normalized}! Ingresa tu correo electrónico y contraseña para iniciar sesión.`
          );
        }
        setMode('login');
      } else {
        if (res.kind === 'email') {
          setRegEmail(res.normalized);
          setInfoMsg(
            `¡Bienvenido por primera vez! ${res.normalized} aún no tiene cuenta. Completa tu registro (+18) para comenzar.`
          );
        } else {
          setPhone(res.normalized);
          if (!pmPhone.trim()) setPmPhone(res.normalized);
          setInfoMsg(
            `¡Bienvenido por primera vez! El número ${res.normalized} es nuevo en AlExpressVE. Completa tus datos (+18) para crear tu cuenta.`
          );
        }
        setMode('register');
      }
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Ingresa un correo electrónico o teléfono venezolano válido (ej. 04121234567).'
      );
    } finally {
      setCheckingIdentifier(false);
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setInfoMsg(null);
    if (!loginCaptchaToken.trim()) {
      setErrorMsg('Completa la verificación CAPTCHA de Cloudflare antes de iniciar sesión.');
      return;
    }
    setBusy(true);
    try {
      await verifyTurnstileCaptcha(loginCaptchaToken, 'buyer_login');
      const b = await loginBuyer(loginEmail, loginPass);
      onAuthenticated(b);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'No se pudo iniciar sesión.');
    } finally {
      setLoginCaptchaToken('');
      setLoginCaptchaReset((n) => n + 1);
      setBusy(false);
    }
  };

  const dispatchBuyerRegistrationOtp = async () => {
    const cleanEmail = regEmail.trim().toLowerCase();
    const res = await sendEmailOtp({
      storeName: fullName.trim() || cleanEmail,
      email: cleanEmail,
      purpose: 'register',
    });
    if (!res.sentViaEmailJs || !res.otp) {
      throw new Error(
        res.errorMessage ||
          'No pudimos enviar el código de verificación a tu correo. Revisa tu dirección e intenta nuevamente.'
      );
    }
    setExpectedOtp(res.otp);
    setOtpExpiresAt(Date.now() + 10 * 60 * 1000);
    setOtpResendCooldown(45);
    setOtpInput('');
    setInfoMsg(`Enviamos un código de 6 dígitos a ${cleanEmail}. Ingrésalo para activar tu cuenta.`);
  };

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setInfoMsg(null);

    if (fullName.trim().length < 3) {
      setErrorMsg('Ingresa tu nombre completo.');
      return;
    }
    if (!birthDate || !isAdult18Plus(birthDate)) {
      setErrorMsg('Debes indicar tu fecha de nacimiento y ser mayor de 18 años para registrarte.');
      return;
    }
    if (!normalizePhoneVEInput(phone)) {
      setErrorMsg('Teléfono venezolano inválido. Ej: 04121234567.');
      return;
    }
    if (address.trim().length < 5) {
      setErrorMsg('Ingresa tu dirección de residencia en Venezuela.');
      return;
    }
    if (!location) {
      setErrorMsg('Selecciona tu ubicación GPS en Venezuela usando "Ubicarme" o eligiendo tu ciudad en el mapa.');
      return;
    }
    if (
      !pmBank.trim() ||
      !normalizePhoneVEInput(pmPhone) ||
      pmDoc.trim().length < 5 ||
      pmHolder.trim().length < 3
    ) {
      setErrorMsg('Completa los datos privados de Pago Móvil para posibles reembolsos.');
      return;
    }
    const cleanEmail = regEmail.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setErrorMsg('Ingresa un correo electrónico válido.');
      return;
    }
    if (regPass.length < 8) {
      setErrorMsg('La contraseña debe tener al menos 8 caracteres.');
      return;
    }
    if (!biometricConsent) {
      setErrorMsg('Debes marcar la casilla de consentimiento biométrico para continuar con la verificación.');
      return;
    }
    if (!acceptedBuyerTerms) {
      setErrorMsg('Debes aceptar los Términos y Condiciones del Comprador, incluyendo la foto obligatoria en cada delivery.');
      return;
    }
    if (!regCaptchaToken.trim()) {
      setErrorMsg('Completa la verificación CAPTCHA de Cloudflare antes de registrarte.');
      return;
    }

    setBusy(true);
    try {
      const seniatCedula = await verifySeniat('CEDULA', cedula);
      if (!seniatCedula.valid) {
        throw new Error(seniatCedula.message);
      }
      await dispatchBuyerRegistrationOtp();
      setRegPhase('otp');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'No se pudo enviar el código al correo.');
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyBuyerOtpAndRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    const cleanOtp = otpInput.trim();
    if (Date.now() > otpExpiresAt) {
      setErrorMsg('El código venció. Presiona "Reenviar código" para recibir uno nuevo.');
      return;
    }
    if (!/^\d{6}$/.test(cleanOtp) || cleanOtp !== expectedOtp) {
      setErrorMsg('Código incorrecto. Verifica los 6 dígitos enviados a tu correo.');
      return;
    }

    setBusy(true);
    try {
      if (!regCaptchaToken.trim()) {
        throw new Error('Completa la verificación CAPTCHA de Cloudflare antes de finalizar el registro.');
      }
      const { buyer: created } = await registerBuyer({
        cedula,
        fullName,
        birthDate,
        phone,
        address,
        location,
        refundPagoMovil: {
          bankName: pmBank,
          phone: pmPhone,
          documentId: pmDoc,
          holderName: pmHolder,
        },
        email: regEmail,
        password: regPass,
        biometricConsentAccepted: biometricConsent,
        turnstileToken: regCaptchaToken,
      });
      onAuthenticated(created);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'No se pudo completar el registro.');
    } finally {
      setRegCaptchaToken('');
      setRegCaptchaReset((n) => n + 1);
      setBusy(false);
    }
  };

  const stopTracks = () => {
    timersRef.current.forEach((t) => window.clearTimeout(t));
    timersRef.current = [];
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((tr) => tr.stop());
      streamRef.current = null;
    }
    if (videoRef.current) videoRef.current.srcObject = null;
    setWarmingUpCamera(false);
  };

  const captureFrame = () => {
    const res = captureLitVideoFrame(videoRef.current, 480);
    if (res.ok && res.dataUrl) {
      framesAccRef.current.push(res.dataUrl);
      return;
    }
    if (res.tooDark) {
      darkFramesCountRef.current += 1;
    }
  };

  const startKycVideoCall = async () => {
    setKycError(null);
    setKycResult(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      setKycError('Tu navegador no permite acceso a la cámara frontal en este contexto.');
      return;
    }
    const runId = ++callRunIdRef.current;
    stopTracks();
    framesAccRef.current = [];
    darkFramesCountRef.current = 0;
    setFaceFrames([]);
    setCallState('requesting');
    setWarmingUpCamera(true);

    try {
      const stream = await openCameraStream(selectedCameraId || undefined);
      if (runId !== callRunIdRef.current) {
        stream.getTracks().forEach((tr) => tr.stop());
        return;
      }
      streamRef.current = stream;
      void listVideoCameras().then(setCameras);
      setCallState('recording');
      setStepIdx(0);
      setCountdown(8);

      await new Promise((r) => window.setTimeout(r, 60));
      if (runId !== callRunIdRef.current) return;
      if (videoRef.current) {
        await waitForVideoFrameReady(videoRef.current, 4000);
      }
      if (runId !== callRunIdRef.current || !streamRef.current) return;
      setWarmingUpCamera(false);

      timersRef.current.push(window.setTimeout(() => captureFrame(), 1600));
      timersRef.current.push(window.setTimeout(() => setStepIdx(1), 2500));
      timersRef.current.push(window.setTimeout(() => captureFrame(), 4300));
      timersRef.current.push(window.setTimeout(() => setStepIdx(2), 5100));
      timersRef.current.push(window.setTimeout(() => captureFrame(), 6900));

      for (let s = 1; s <= 7; s++) {
        timersRef.current.push(window.setTimeout(() => setCountdown(Math.max(0, 8 - s)), s * 1000));
      }

      timersRef.current.push(
        window.setTimeout(() => {
          if (framesAccRef.current.length < 2) {
            captureFrame();
          }
          const captured = [...framesAccRef.current];
          stopTracks();
          if (captured.length < 2) {
            setFaceFrames([]);
            setCallState('idle');
            if (darkFramesCountRef.current > 0) {
              setKycError(
                'Tu cámara devolvió cuadros completamente oscuros o cubiertos. Destapa el lente, mejora la iluminación o elige otra cámara.'
              );
            } else {
              setKycError(
                'La cámara frontal no devolvió imagen visible en este dispositivo. Verifica los permisos o selecciona otra cámara.'
              );
            }
            return;
          }
          setFaceFrames(captured);
          setCallState('done');
        }, 7800)
      );
    } catch (err) {
      stopTracks();
      setCallState('idle');
      setKycError(mapCameraErrorToSpanish(err));
    }
  };

  const handleCedulaUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    setKycError(null);
    const f = e.target.files?.[0];
    if (!f) return;
    try {
      const url = await normalizeImageFileToDataUrl(f, 920, 145000);
      setCedulaPhoto(url);
    } catch (err) {
      setKycError(err instanceof Error ? err.message : 'No se pudo leer la foto de Cédula.');
    } finally {
      e.target.value = '';
    }
  };

  const handleSubmitKyc = async () => {
    if (!buyer) return;
    setKycError(null);
    if (!cedulaPhoto) {
      setKycError('Adjunta una foto clara de tu Cédula de Identidad.');
      return;
    }
    if (faceFrames.length < 2) {
      setKycError('Completa la videollamada guiada frente a la cámara.');
      return;
    }
    setSubmittingKyc(true);
    try {
      const res = await submitBuyerKycVerification({
        buyer,
        cedulaImage: cedulaPhoto,
        faceFrames,
        instructions,
      });
      setKycResult(res.result);
    } catch (err) {
      setKycError(err instanceof Error ? err.message : 'Error al enviar verificación.');
    } finally {
      setSubmittingKyc(false);
    }
  };

  // ======================================================
  // 1. BUYER SIGNED IN BUT NOT YET KYC-APPROVED -> MANDATORY GATE
  // ======================================================
  if (buyer && buyer.kycStatus !== 'approved') {
    return (
      <div className="max-w-4xl mx-auto px-4 py-8 space-y-6">
        <div className="aev-card p-6 flex flex-wrap items-center justify-between gap-4 bg-amber-50 border-amber-300">
          <div className="flex items-start gap-3">
            <span className="p-2.5 rounded-xl bg-amber-400 text-slate-950 shrink-0">
              <UserCheck className="w-5 h-5" />
            </span>
            <div>
              <h1 className="font-display text-lg font-extrabold text-slate-950">
                Verificación de identidad obligatoria · {buyer.fullName}
              </h1>
              <p className="text-xs text-slate-700 mt-0.5">
                Cédula {buyer.cedula} · Para proteger a compradores y comercios, solo puedes entrar a comprar cuando tu identidad haya sido aprobada.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void logoutFirebase()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-xs font-bold text-slate-800 hover:bg-slate-100 cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            Cerrar sesión
          </button>
        </div>

        {buyer.accountApprovalStatus === 'pending_review' && (
          <div className="p-4 rounded-xl border border-sky-200 bg-sky-50 text-xs text-sky-950 flex items-start gap-2.5">
            <Clock className="w-4 h-4 text-sky-700 shrink-0 mt-0.5" />
            <div>
              <p className="font-bold">Solicitud de creación de cuenta enviada a la Consola de Administración</p>
              <p className="mt-0.5">
                Tu registro de comprador ya fue enviado al panel administrativo. Completa también tu verificación KYC abajo para habilitar las compras.
              </p>
            </div>
          </div>
        )}

        {buyer.accountApprovalStatus === 'rejected' && (
          <div className="p-4 rounded-xl border border-red-200 bg-red-50 text-xs text-red-950 flex items-start gap-2.5">
            <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
            <div>
              <p className="font-bold">Creación de cuenta rechazada por Administración</p>
              <p className="mt-0.5">
                {buyer.accountRejectionReason || 'Tu solicitud fue rechazada por el equipo de administración.'}
              </p>
            </div>
          </div>
        )}

        {/* Verification Process Notice */}
        <div className="p-4 rounded-xl border border-slate-200 bg-white text-xs text-slate-700 flex items-start gap-2.5">
          <ShieldAlert className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
          <div>
            <p className="font-bold text-slate-900">
              {providerStatus?.configured
                ? `Proveedor KYC conectado: ${providerStatus.providerName}`
                : 'Modo de verificación: Revisión y aprobación humana por Administración de AlExpressVE'}
            </p>
            <p className="mt-0.5 text-slate-600">
              {providerStatus?.configured
                ? 'Tus capturas serán validadas mediante el proveedor especializado configurado.'
                : 'La validación de identidad, cédula y capturas faciales de la videollamada la realiza directamente un administrador humano de AlExpressVE para proteger tu seguridad.'}
            </p>
          </div>
        </div>

        {buyer.kycStatus === 'pending_review' && (
          <div className="p-5 rounded-2xl border border-amber-300 bg-amber-50 space-y-2">
            <div className="flex items-center gap-2 font-bold text-amber-950 text-sm">
              <Clock className="w-4 h-4 text-amber-700" />
              Tu verificación está en cola de revisión humana
            </div>
            <p className="text-xs text-amber-900">
              Ya enviaste tus capturas ({buyer.kycAttempts} intento(s)). Un administrador de AlExpressVE aprobará tu identidad en el panel de Verificaciones. Esta pantalla se desbloqueará automáticamente al aprobarse.
            </p>
            {buyer.kycSummary && <p className="text-xs font-mono text-amber-800">{buyer.kycSummary}</p>}
          </div>
        )}

        {buyer.kycStatus === 'rejected' && (
          <div className="p-5 rounded-2xl border border-red-200 bg-red-50 space-y-1.5">
            <div className="flex items-center gap-2 font-bold text-red-900 text-sm">
              <AlertCircle className="w-4 h-4 text-red-600" />
              Verificación anterior rechazada — puedes reintentar
            </div>
            <p className="text-xs text-red-800">
              {buyer.kycRejectionReason || 'Repite la fotografía de tu cédula y la videollamada en un lugar bien iluminado.'}
            </p>
          </div>
        )}

        {/* Capture Cédula + Video Call */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <section className="aev-card p-6 space-y-4">
            <div className="flex items-center gap-2">
              <IdCard className="w-5 h-5 text-amber-600" />
              <h2 className="font-display text-base font-bold text-slate-950">
                1. Muestra tu Cédula de Identidad
              </h2>
            </div>
            <p className="text-xs text-slate-600">
              Fotografía nítida del anverso de tu cédula venezolana ({buyer.cedula}). Nunca se mostrará a las tiendas.
            </p>
            <label className="flex items-center justify-center gap-2 px-4 py-3 rounded-xl border border-slate-300 bg-slate-50 hover:bg-amber-50 text-xs font-bold text-slate-900 cursor-pointer">
              <Upload className="w-4 h-4 text-amber-600" />
              {cedulaPhoto ? 'Cambiar foto de Cédula' : 'Capturar / Subir foto de Cédula'}
              <input type="file" accept="image/*" onChange={handleCedulaUpload} className="sr-only" />
            </label>
            {cedulaPhoto && (
              <img
                src={cedulaPhoto}
                alt="Cédula cargada"
                className="w-full h-44 object-contain rounded-xl border border-slate-200 bg-slate-50"
              />
            )}
          </section>

          <section className="aev-card p-6 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Video className="w-5 h-5 text-amber-600" />
                <h2 className="font-display text-base font-bold text-slate-950">
                  2. Videollamada guiada de verificación
                </h2>
              </div>
              {callState === 'idle' && (
                <button
                  type="button"
                  onClick={() => setInstructions(buildBuyerInstructions())}
                  className="text-xs font-bold text-slate-600 hover:text-slate-950 inline-flex items-center gap-1 cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  Cambiar retos
                </button>
              )}
            </div>

            <ol className="space-y-1.5 text-xs">
              {instructions.map((ins, idx) => {
                const active = callState === 'recording' && stepIdx === idx;
                const done = callState === 'done' || (callState === 'recording' && stepIdx > idx);
                return (
                  <li
                    key={idx}
                    className={`px-3 py-2 rounded-lg border ${
                      active
                        ? 'bg-amber-100 border-amber-500 font-bold text-slate-950'
                        : done
                          ? 'bg-emerald-50 border-emerald-300 text-emerald-900'
                          : 'bg-slate-50 border-slate-200 text-slate-700'
                    }`}
                  >
                    {idx + 1}. {ins}
                  </li>
                );
              })}
            </ol>

            {callState === 'idle' && (
              <div className="space-y-2.5">
                {cameras.length > 1 && (
                  <div>
                    <label
                      htmlFor="buyer-camera-select"
                      className="block text-[11px] font-bold text-slate-700 mb-1"
                    >
                      Cámara a utilizar
                    </label>
                    <select
                      id="buyer-camera-select"
                      value={selectedCameraId}
                      onChange={(e) => setSelectedCameraId(e.target.value)}
                      className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-amber-400"
                    >
                      <option value="">Cámara frontal automática</option>
                      {cameras.map((cam) => (
                        <option key={cam.deviceId} value={cam.deviceId}>
                          {cam.label}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
                <button
                  type="button"
                  onClick={startKycVideoCall}
                  className="w-full py-3 rounded-xl aev-btn-primary text-sm inline-flex items-center justify-center gap-2 cursor-pointer"
                >
                  <Camera className="w-4 h-4" />
                  Iniciar videollamada facial (~8s)
                </button>
              </div>
            )}

            {callState === 'requesting' && (
              <div className="p-6 rounded-xl bg-slate-950 text-white text-center text-xs">
                <Loader2 className="w-6 h-6 animate-spin text-amber-400 mx-auto mb-2" />
                Conectando cámara frontal...
              </div>
            )}

            {callState === 'recording' && (
              <div className="relative rounded-xl overflow-hidden bg-black aspect-video">
                <video ref={videoRef} autoPlay playsInline muted className="w-full h-full object-cover scale-x-[-1]" />
                <div className="absolute top-2.5 left-2.5 px-2.5 py-1 rounded-lg bg-amber-400 text-slate-950 text-xs font-extrabold tabular-nums">
                  {warmingUpCamera ? 'AJUSTANDO CÁMARA...' : `VIDEO · ${countdown}s`}
                </div>
                <div className="absolute bottom-2.5 inset-x-2.5 p-2.5 rounded-xl bg-slate-950/90 text-white text-center">
                  <p className="text-[11px] text-amber-300 font-bold">Paso {stepIdx + 1} de 3</p>
                  <p className="text-xs font-bold">{instructions[stepIdx]}</p>
                </div>
              </div>
            )}

            {callState === 'done' && (
              <div className="space-y-2">
                <p className="text-xs font-bold text-emerald-700 flex items-center gap-1.5">
                  <CheckCircle2 className="w-4 h-4" />
                  {faceFrames.length} cuadros faciales capturados correctamente
                </p>
                <div className="grid grid-cols-3 gap-2">
                  {faceFrames.map((f, i) => (
                    <img key={i} src={f} alt={`Rostro ${i + 1}`} className="aspect-square rounded-lg object-cover border border-slate-200" />
                  ))}
                </div>
                <button
                  type="button"
                  onClick={startKycVideoCall}
                  className="text-xs font-bold text-slate-700 underline cursor-pointer"
                >
                  Repetir videollamada
                </button>
              </div>
            )}
          </section>
        </div>

        {kycError && (
          <div className="p-4 rounded-xl bg-red-50 border border-red-200 text-xs font-semibold text-red-900 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />
              <span>{kycError}</span>
            </div>
            <button
              type="button"
              onClick={() =>
                openAppPermissionsPrompt({
                  focusPermission: 'camera',
                  title: 'Habilitar Cámara en AlExpressVE',
                })
              }
              className="px-3 py-1.5 rounded-lg bg-amber-400 hover:bg-amber-300 text-slate-950 text-xs font-extrabold cursor-pointer shrink-0"
            >
              Habilitar
            </button>
          </div>
        )}

        {kycResult && (
          <div
            className={`p-4 rounded-xl border text-xs space-y-2 ${
              kycResult.verified || kycResult.requiresHumanReview
                ? 'bg-amber-50 border-amber-300 text-amber-950'
                : 'bg-red-50 border-red-200 text-red-900'
            }`}
          >
            <p className="font-bold">{kycResult.summary}</p>
            <p>{kycResult.reason}</p>
            {kycResult.checklist && (
              <div className="flex flex-wrap gap-3 pt-1 font-semibold">
                <span className={kycResult.checklist.cedulaMatch ? 'text-emerald-700' : 'text-red-700'}>
                  Cédula: {kycResult.checklist.cedulaMatch ? 'Cargada' : 'Repetir foto'}
                </span>
                <span>·</span>
                <span className={kycResult.checklist.livenessMatch ? 'text-emerald-700' : 'text-red-700'}>
                  Capturas faciales: {kycResult.checklist.livenessMatch ? 'Completadas' : 'Repetir videollamada'}
                </span>
              </div>
            )}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-4">
          <p className="text-xs text-slate-500">
            Consentimiento biométrico registrado el {new Date(buyer.biometricConsentAt || buyer.createdAt).toLocaleDateString('es-VE')}. Retención máxima 30 días.
          </p>
          <button
            type="button"
            disabled={submittingKyc || !cedulaPhoto || faceFrames.length < 2}
            onClick={() => void handleSubmitKyc()}
            className="px-6 py-3 rounded-xl aev-btn-dark text-sm inline-flex items-center gap-2 disabled:opacity-50 cursor-pointer"
          >
            {submittingKyc ? <Loader2 className="w-4 h-4 animate-spin" /> : <ShieldCheck className="w-4 h-4 text-amber-400" />}
            {submittingKyc ? 'Enviando documentos a Administración...' : 'Enviar verificación de identidad'}
          </button>
        </div>

        {/* Biometric Deletion Controls */}
        {kycSessions.length > 0 && (
          <section className="aev-card p-5 space-y-3">
            <h3 className="text-xs font-bold text-slate-900 uppercase tracking-wider">
              Control y privacidad de tus datos biométricos
            </h3>
            {kycSessions.map((s) => (
              <div key={s.id} className="flex items-center justify-between gap-3 p-3 rounded-xl bg-slate-50 border border-slate-200 text-xs">
                <div>
                  <p className="font-bold text-slate-900">Sesión {s.id.slice(0, 8)} · Estado: {s.status}</p>
                  <p className="text-slate-500">Auto-eliminación programada: {new Date(s.deleteAfter).toLocaleDateString('es-VE')}</p>
                </div>
                <button
                  type="button"
                  onClick={() => void deleteBuyerBiometrics(s.id)}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-red-200 bg-white text-red-700 font-bold hover:bg-red-50 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Eliminar capturas
                </button>
              </div>
            ))}
          </section>
        )}
      </div>
    );
  }

  // ======================================================
  // 2. WELCOME GATE + SMART ROUTING (LOGIN / 18+ REGISTER)
  // ======================================================
  return (
    <div className="min-h-[calc(100vh-2rem)] bg-linear-to-b from-amber-50/70 via-white to-slate-50 py-6 sm:py-10 px-4">
      <div className="max-w-5xl mx-auto">
        <AnimatePresence mode="wait">
          {mode === 'welcome' ? (
            <motion.div
              key="welcome-step"
              initial={{ opacity: 0, y: 14 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -12 }}
              transition={{ duration: 0.24 }}
              className="aev-card overflow-hidden border-amber-300/80 shadow-xl shadow-amber-950/5"
            >
              {/* Welcome Hero Header (Yellow & White) */}
              <div className="bg-linear-to-r from-amber-400 via-amber-300 to-amber-400 px-6 py-6 sm:px-9 sm:py-8 text-slate-950 flex flex-wrap items-center justify-between gap-4 border-b border-amber-500/30">
                <div className="flex items-center gap-4">
                  <img
                    src="./assets/aistudio/favicon_36039323.jpeg"
                    alt="AlExpressVE"
                    className="w-14 h-14 sm:w-16 sm:h-16 rounded-2xl object-cover border-2 border-white shadow-sm bg-white shrink-0"
                  />
                  <div>
                    <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-lg bg-slate-950 text-amber-300 text-[11px] font-extrabold uppercase tracking-wider mb-1">
                      <Sparkles className="w-3 h-3" />
                      Compradores · Venezuela
                    </div>
                    <h1 className="font-display text-2xl sm:text-3xl font-extrabold tracking-tight text-slate-950">
                      ¡Bienvenido a AlExpressVE!
                    </h1>
                    <p className="text-xs sm:text-sm font-semibold text-slate-900/90 mt-0.5">
                      Compra en tiendas verificadas de Venezuela desde un solo lugar.
                    </p>
                  </div>
                </div>

                {/* Kebab menu for quick switching */}
                <div className="relative">
                  <button
                    type="button"
                    aria-label="Abrir opciones"
                    aria-expanded={kebabOpen}
                    onClick={() => setKebabOpen((v) => !v)}
                    className="p-2.5 rounded-xl bg-white/90 hover:bg-white text-slate-950 border border-amber-500/40 shadow-2xs cursor-pointer"
                  >
                    <MoreVertical className="w-5 h-5" />
                  </button>
                  {kebabOpen && (
                    <div className="absolute right-0 mt-2 w-60 rounded-2xl bg-white border border-slate-200 shadow-xl p-1.5 z-20 space-y-1 text-xs">
                      <button
                        type="button"
                        onClick={() => {
                          setKebabOpen(false);
                          setMode('login');
                        }}
                        className="w-full text-left px-3 py-2.5 rounded-xl font-bold text-slate-800 hover:bg-amber-50 flex items-center gap-2 cursor-pointer"
                      >
                        <KeyRound className="w-4 h-4 text-amber-600" />
                        Ya tengo cuenta (Iniciar sesión)
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setKebabOpen(false);
                          setMode('register');
                        }}
                        className="w-full text-left px-3 py-2.5 rounded-xl font-bold text-slate-800 hover:bg-amber-50 flex items-center gap-2 cursor-pointer"
                      >
                        <UserCheck className="w-4 h-4 text-amber-600" />
                        Crear cuenta nueva (+18)
                      </button>
                      {onEnterAsGuest && (
                        <button
                          type="button"
                          onClick={() => {
                            setKebabOpen(false);
                            onEnterAsGuest();
                          }}
                          className="w-full text-left px-3 py-2.5 rounded-xl font-bold text-slate-900 hover:bg-amber-50 flex items-center gap-2 cursor-pointer"
                        >
                          <Eye className="w-4 h-4 text-amber-600" />
                          Iniciar sesión como invitado
                        </button>
                      )}
                      <div className="border-t border-slate-100 my-1" />
                      <button
                        type="button"
                        onClick={() => {
                          setKebabOpen(false);
                          onSwitchToMerchant();
                        }}
                        className="w-full text-left px-3 py-2.5 rounded-xl font-bold text-slate-700 hover:bg-slate-50 flex items-center gap-2 cursor-pointer"
                      >
                        <Store className="w-4 h-4 text-slate-600" />
                        Ir a AlExpressVE Comercios
                      </button>
                    </div>
                  )}
                </div>
              </div>

              {/* Single-Step Identifier Gate */}
              <div className="p-6 sm:p-10 grid grid-cols-1 lg:grid-cols-12 gap-8 items-center">
                <form
                  onSubmit={handleCheckWelcomeIdentifier}
                  className="lg:col-span-7 space-y-5"
                >
                  <div className="space-y-1.5">
                    <span className="text-xs font-extrabold uppercase tracking-wider text-amber-700">
                      Acceso inteligente
                    </span>
                    <h2 className="font-display text-xl sm:text-2xl font-extrabold text-slate-950">
                      Ingresa tu teléfono o correo electrónico
                    </h2>
                    <p className="text-xs sm:text-sm text-slate-600">
                      Verificaremos si ya tienes cuenta en nuestra base de datos para llevarte directo a iniciar sesión o a crear tu cuenta.
                    </p>
                  </div>

                  {errorMsg && (
                    <div className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-xs font-semibold text-red-900 flex items-start gap-2">
                      <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                      <span>{errorMsg}</span>
                    </div>
                  )}

                  <div className="space-y-2">
                    <label
                      htmlFor="welcome-identifier"
                      className="block text-xs font-bold text-slate-800"
                    >
                      Número de teléfono (+58) o correo electrónico *
                    </label>
                    <div className="relative">
                      <div className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none">
                        {detectedWelcomeInput?.kind === 'phone' ? (
                          <Phone className="w-4 h-4 text-amber-600" />
                        ) : (
                          <Mail className="w-4 h-4 text-amber-600" />
                        )}
                      </div>
                      <input
                        id="welcome-identifier"
                        type="text"
                        required
                        autoFocus
                        value={welcomeIdentifier}
                        onChange={(e) => {
                          setWelcomeIdentifier(e.target.value);
                          if (errorMsg) setErrorMsg(null);
                        }}
                        placeholder="Ej. 04121234567 o tucorreo@ejemplo.com"
                        className="w-full pl-10 pr-4 py-3.5 text-sm sm:text-base bg-white border-2 border-slate-200 rounded-2xl text-slate-950 placeholder:text-slate-400 focus:outline-none focus:border-amber-500 focus:ring-4 focus:ring-amber-400/20"
                      />
                    </div>
                    {detectedWelcomeInput && (
                      <p className="text-[11px] font-bold text-emerald-700 flex items-center gap-1.5">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        {detectedWelcomeInput.kind === 'email'
                          ? `Correo detectado: ${detectedWelcomeInput.normalized}`
                          : `Teléfono venezolano detectado: ${detectedWelcomeInput.normalized}`}
                      </p>
                    )}
                  </div>

                  <div className="space-y-2.5">
                    <button
                      type="submit"
                      disabled={checkingIdentifier || !welcomeIdentifier.trim()}
                      className="w-full py-3.5 px-6 rounded-2xl aev-btn-primary text-sm sm:text-base inline-flex items-center justify-center gap-2 shadow-sm"
                    >
                      {checkingIdentifier ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin" />
                          Verificando en la base de datos...
                        </>
                      ) : (
                        <>
                          Continuar
                          <ArrowRight className="w-4 h-4" />
                        </>
                      )}
                    </button>

                    {onEnterAsGuest && (
                      <button
                        type="button"
                        onClick={onEnterAsGuest}
                        className="w-full py-3 px-6 rounded-2xl bg-slate-950 hover:bg-slate-800 text-amber-300 text-xs sm:text-sm font-extrabold inline-flex items-center justify-center gap-2 shadow-sm cursor-pointer transition-colors"
                      >
                        <Eye className="w-4 h-4" />
                        Iniciar sesión como invitado
                      </button>
                    )}
                  </div>

                  <div className="pt-2 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
                    <div className="flex items-center gap-3">
                      <button
                        type="button"
                        onClick={() => {
                          setErrorMsg(null);
                          setInfoMsg(null);
                          setMode('login');
                        }}
                        className="font-bold text-slate-800 hover:text-amber-700 underline cursor-pointer"
                      >
                        Ir a iniciar sesión
                      </button>
                      <span className="text-slate-300">|</span>
                      <button
                        type="button"
                        onClick={() => {
                          setErrorMsg(null);
                          setInfoMsg(null);
                          setMode('register');
                        }}
                        className="font-bold text-slate-800 hover:text-amber-700 underline cursor-pointer"
                      >
                        Crear cuenta nueva
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={onSwitchToMerchant}
                      className="font-bold text-slate-700 hover:text-slate-950 cursor-pointer"
                    >
                      ¿Tienes tienda? Comercios →
                    </button>
                  </div>
                </form>

                {/* Trust Highlights Cards */}
                <div className="lg:col-span-5 space-y-3">
                  <div className="p-4 rounded-2xl bg-amber-50/90 border border-amber-200 flex items-start gap-3">
                    <div className="w-9 h-9 rounded-xl bg-amber-400 text-slate-950 flex items-center justify-center shrink-0">
                      <ShoppingBag className="w-4 h-4" />
                    </div>
                    <div>
                      <p className="text-xs font-extrabold text-slate-950">
                        Carrito único multitienda
                      </p>
                      <p className="text-[11px] text-slate-700 mt-0.5">
                        Agrega productos de distintas tiendas de Venezuela y paga en una sola transacción a tasa BCV.
                      </p>
                    </div>
                  </div>

                  <div className="p-4 rounded-2xl bg-white border border-slate-200 flex items-start gap-3">
                    <div className="w-9 h-9 rounded-xl bg-slate-950 text-amber-400 flex items-center justify-center shrink-0">
                      <ShieldCheck className="w-4 h-4" />
                    </div>
                    <div>
                      <p className="text-xs font-extrabold text-slate-950">
                        Modo invitado y cuentas verificadas (+18)
                      </p>
                      <p className="text-[11px] text-slate-600 mt-0.5">
                        Explora tiendas y búsquedas al instante como invitado (compras y reseñas simuladas), o verifica tu identidad para compras reales.
                      </p>
                    </div>
                  </div>

                  <div className="p-4 rounded-2xl bg-white border border-slate-200 flex items-start gap-3">
                    <div className="w-9 h-9 rounded-xl bg-emerald-100 text-emerald-700 flex items-center justify-center shrink-0">
                      <Lock className="w-4 h-4" />
                    </div>
                    <div>
                      <p className="text-xs font-extrabold text-slate-950">
                        Privacidad bancaria garantizada
                      </p>
                      <p className="text-[11px] text-slate-600 mt-0.5">
                        Tu cédula, dirección exacta y Pago Móvil de reembolsos son 100% privados.
                      </p>
                    </div>
                  </div>
                </div>
              </div>
            </motion.div>
          ) : (
            <motion.div
              key={`auth-${mode}`}
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -12 }}
              transition={{ duration: 0.22 }}
              className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start"
            >
              <section className="lg:col-span-5 space-y-5">
                <button
                  type="button"
                  onClick={() => {
                    setErrorMsg(null);
                    setInfoMsg(null);
                    setMode('welcome');
                  }}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white border border-slate-200 hover:border-amber-400 text-xs font-bold text-slate-800 cursor-pointer"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  Cambiar teléfono o correo
                </button>

                <div className="p-6 rounded-2xl bg-amber-400 text-slate-950 space-y-3 shadow-sm">
                  <div className="flex items-center gap-3">
                    <img
                      src="./assets/aistudio/favicon_36039323.jpeg"
                      alt="AlExpressVE"
                      className="w-12 h-12 rounded-xl object-cover border border-slate-950/15 bg-white"
                    />
                    <div>
                      <h1 className="font-display text-2xl font-extrabold tracking-tight">
                        AlExpressVE
                      </h1>
                      <p className="text-xs font-bold text-slate-900">
                        Marketplace Venezolano Verificado
                      </p>
                    </div>
                  </div>
                  <p className="text-sm font-medium text-slate-950 leading-relaxed">
                    Explora tiendas y búsquedas en Venezuela como invitado con compras y reseñas simuladas, o ingresa con tu cuenta verificada (+18 años) para pedidos reales.
                  </p>
                </div>

                {recognizedInfo && (
                  <div
                    className={`p-4 rounded-2xl border text-xs space-y-1 ${
                      recognizedInfo.exists
                        ? 'bg-emerald-50 border-emerald-200 text-emerald-950'
                        : 'bg-amber-50 border-amber-300 text-amber-950'
                    }`}
                  >
                    <p className="font-extrabold">
                      {recognizedInfo.exists
                        ? 'Cuenta reconocida en la base de datos'
                        : 'Primer ingreso detectado'}
                    </p>
                    <p>
                      Dato consultado:{' '}
                      <span className="font-mono font-bold">{recognizedInfo.normalized}</span>
                    </p>
                  </div>
                )}

                <div className="aev-card p-5 space-y-3 text-xs text-slate-700">
                  <div className="flex items-start gap-2.5">
                    <Lock className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                    <div>
                      <p className="font-bold text-slate-950">Privacidad garantizada</p>
                      <p>
                        Tu cédula, dirección exacta y datos de Pago Móvil para reembolsos jamás se muestran en perfiles públicos de tiendas.
                      </p>
                    </div>
                  </div>
                  <div className="flex items-start gap-2.5">
                    <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                    <div>
                      <p className="font-bold text-slate-950">
                        Acceso exclusivo por correo y contraseña
                      </p>
                      <p>
                        Para mayor seguridad en compras y reembolsos venezolanos, no utilizamos inicio de sesión con Google.
                      </p>
                    </div>
                  </div>
                </div>

                {onEnterAsGuest && (
                  <button
                    type="button"
                    onClick={onEnterAsGuest}
                    className="w-full py-3 px-4 rounded-xl bg-slate-950 hover:bg-slate-800 text-xs font-extrabold text-amber-300 inline-flex items-center justify-center gap-2 cursor-pointer"
                  >
                    <Eye className="w-4 h-4" />
                    Iniciar sesión como invitado
                  </button>
                )}

                <button
                  type="button"
                  onClick={onSwitchToMerchant}
                  className="w-full py-3 px-4 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-xs font-bold text-slate-800 cursor-pointer"
                >
                  ¿Tienes una tienda en Venezuela? Ir a AlExpressVE Comercios →
                </button>
              </section>

              <section className="lg:col-span-7 aev-card overflow-hidden">
                <div className="grid grid-cols-2 border-b border-slate-200 bg-slate-50 p-1.5 gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setMode('login');
                      setErrorMsg(null);
                    }}
                    className={`py-2.5 rounded-xl text-xs font-extrabold cursor-pointer ${
                      mode === 'login' ? 'bg-amber-400 text-slate-950 shadow-2xs' : 'text-slate-600'
                    }`}
                  >
                    Iniciar sesión (Comprador)
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMode('register');
                      setErrorMsg(null);
                    }}
                    className={`py-2.5 rounded-xl text-xs font-extrabold cursor-pointer ${
                      mode === 'register'
                        ? 'bg-amber-400 text-slate-950 shadow-2xs'
                        : 'text-slate-600'
                    }`}
                  >
                    Crear cuenta (+18 años)
                  </button>
                </div>

                <div className="p-6">
                  {errorMsg && (
                    <div
                      ref={authErrorRef}
                      className="mb-4 p-3.5 rounded-xl bg-red-50 border border-red-200 text-xs font-semibold text-red-900 flex items-start gap-2"
                    >
                      <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                      <span>{errorMsg}</span>
                    </div>
                  )}
                  {infoMsg && (
                    <div className="mb-4 p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-xs font-semibold text-emerald-900">
                      {infoMsg}
                    </div>
                  )}

                  {mode === 'login' ? (
                    recoveryOpen ? (
                      <PasswordRecoveryPanel
                        initialEmail={loginEmail}
                        accountLabel="AlExpressVE Compradores"
                        onClose={() => setRecoveryOpen(false)}
                        onRecovered={(recoveredEmail) => {
                          setLoginEmail(recoveredEmail);
                          setInfoMsg(
                            `Contraseña actualizada para ${recoveredEmail}. Inicia sesión con tu nueva clave.`
                          );
                        }}
                      />
                    ) : (
                      <form onSubmit={handleLogin} className="space-y-4">
                        <div>
                          <label
                            htmlFor="buyer-login-email"
                            className="block text-xs font-bold text-slate-700"
                          >
                            Correo electrónico
                          </label>
                          <input
                            id="buyer-login-email"
                            type="email"
                            required
                            value={loginEmail}
                            onChange={(e) => setLoginEmail(e.target.value)}
                            placeholder="tucorreo@ejemplo.com"
                            className={inputCls}
                          />
                        </div>
                        <div>
                          <label
                            htmlFor="buyer-login-pass"
                            className="block text-xs font-bold text-slate-700"
                          >
                            Contraseña
                          </label>
                          <PasswordInput
                            id="buyer-login-pass"
                            required
                            autoComplete="current-password"
                            value={loginPass}
                            onChange={(e) => setLoginPass(e.target.value)}
                            placeholder="Tu contraseña"
                            className={inputCls}
                          />
                        </div>

                        <div className="flex items-center justify-between">
                          <button
                            type="button"
                            onClick={() => {
                              setErrorMsg(null);
                              setInfoMsg(null);
                              setRecoveryOpen(true);
                            }}
                            className="text-xs font-bold text-slate-600 hover:text-slate-950 underline cursor-pointer"
                          >
                            ¿Olvidaste tu contraseña?
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setErrorMsg(null);
                              setRegPhase('form');
                              setMode('register');
                            }}
                            className="text-xs font-bold text-amber-800 hover:underline cursor-pointer"
                          >
                            ¿No tienes cuenta? Regístrate →
                          </button>
                        </div>

                        <TurnstileCaptcha
                          action="buyer_login"
                          token={loginCaptchaToken}
                          onTokenChange={setLoginCaptchaToken}
                          resetNonce={loginCaptchaReset}
                        />

                        <button
                          type="submit"
                          disabled={busy || !loginCaptchaToken}
                          className="w-full py-3 rounded-xl aev-btn-primary text-sm inline-flex items-center justify-center gap-2 disabled:opacity-60 cursor-pointer"
                        >
                          {busy ? (
                            <Loader2 className="w-4 h-4 animate-spin" />
                          ) : (
                            <KeyRound className="w-4 h-4" />
                          )}
                          {busy ? 'Validando acceso...' : 'Entrar a AlExpressVE Compradores'}
                        </button>
                      </form>
                    )
                  ) : regPhase === 'otp' ? (
                    <form onSubmit={handleVerifyBuyerOtpAndRegister} className="space-y-4">
                      <div className="p-4 rounded-2xl bg-amber-50 border border-amber-200 flex items-start gap-3">
                        <MailCheck className="w-5 h-5 text-amber-800 shrink-0 mt-0.5" />
                        <div>
                          <h3 className="font-bold text-sm text-slate-950">
                            Verifica tu correo electrónico
                          </h3>
                          <p className="text-xs text-slate-700 mt-0.5">
                            Enviamos un código de 6 dígitos a{' '}
                            <strong>{regEmail.trim().toLowerCase()}</strong> para confirmar que el correo te pertenece antes de crear tu cuenta.
                          </p>
                        </div>
                      </div>

                      <div>
                        <label htmlFor="buyer-reg-otp" className="block text-xs font-bold text-slate-800">
                          Código de verificación (6 dígitos)
                        </label>
                        <input
                          id="buyer-reg-otp"
                          type="text"
                          inputMode="numeric"
                          maxLength={6}
                          required
                          value={otpInput}
                          onChange={(e) => setOtpInput(e.target.value.replace(/\D/g, ''))}
                          placeholder="000000"
                          className="mt-1 w-full px-4 py-3 text-center font-mono text-xl tracking-[0.4em] bg-white border border-slate-300 rounded-xl"
                        />
                      </div>

                      {!regCaptchaToken && (
                        <TurnstileCaptcha
                          action="signup_buyer"
                          token={regCaptchaToken}
                          onTokenChange={setRegCaptchaToken}
                          resetNonce={regCaptchaReset}
                          label="Renueva la verificación Cloudflare antes de finalizar"
                        />
                      )}

                      <button
                        type="submit"
                        disabled={busy || !regCaptchaToken}
                        className="w-full py-3 rounded-xl aev-btn-dark text-sm inline-flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer"
                      >
                        {busy ? (
                          <Loader2 className="w-4 h-4 animate-spin" />
                        ) : (
                          <UserCheck className="w-4 h-4 text-amber-400" />
                        )}
                        {busy ? 'Creando cuenta...' : 'Verificar código y continuar a KYC facial'}
                      </button>

                      <div className="flex items-center justify-center gap-4 text-xs">
                        <button
                          type="button"
                          disabled={busy || otpResendCooldown > 0}
                          onClick={() => {
                            setErrorMsg(null);
                            setBusy(true);
                            void dispatchBuyerRegistrationOtp()
                              .catch((err) =>
                                setErrorMsg(
                                  err instanceof Error ? err.message : 'No se pudo reenviar el código.'
                                )
                              )
                              .finally(() => setBusy(false));
                          }}
                          className="font-bold text-amber-800 hover:underline disabled:opacity-50 cursor-pointer"
                        >
                          {otpResendCooldown > 0
                            ? `Reenviar en ${otpResendCooldown}s`
                            : 'Reenviar código'}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setRegPhase('form');
                            setErrorMsg(null);
                          }}
                          className="text-slate-600 hover:text-slate-950 underline cursor-pointer"
                        >
                          Editar mis datos
                        </button>
                      </div>
                    </form>
                  ) : (
                    <form onSubmit={handleRegister} className="space-y-5">
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <div>
                          <label className="block text-xs font-bold text-slate-700">
                            Cédula de identidad *
                          </label>
                          <input
                            type="text"
                            required
                            value={cedula}
                            onChange={(e) => setCedula(e.target.value)}
                            placeholder="V-25123456"
                            className={inputCls}
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-bold text-slate-700">
                            Nombre completo *
                          </label>
                          <input
                            type="text"
                            required
                            value={fullName}
                            onChange={(e) => setFullName(e.target.value)}
                            placeholder="María Alejandra Pérez"
                            className={inputCls}
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-bold text-slate-700">
                            Fecha de nacimiento (+18 años obligatorio) *
                          </label>
                          <input
                            type="date"
                            required
                            min="1920-01-01"
                            max={maxAdultBirthDate}
                            value={birthDate}
                            onChange={(e) => setBirthDate(e.target.value)}
                            className={inputCls}
                          />
                          {birthDate && computedAge !== null && (
                            <p
                              className={`text-[11px] font-bold mt-1 ${
                                adultOk ? 'text-emerald-700' : 'text-red-700'
                              }`}
                            >
                              {adultOk
                                ? `Edad verificada: ${computedAge} años (mayor de edad)`
                                : `Edad calculada: ${computedAge} años — debes ser mayor de 18 años.`}
                            </p>
                          )}
                        </div>
                        <div>
                          <label className="block text-xs font-bold text-slate-700">
                            Teléfono (+58) *
                          </label>
                          <input
                            type="tel"
                            required
                            value={phone}
                            onChange={(e) => setPhone(e.target.value)}
                            placeholder="04121234567"
                            className={inputCls}
                          />
                        </div>
                      </div>

                      <div>
                        <label className="block text-xs font-bold text-slate-700">
                          Dirección de residencia *
                        </label>
                        <input
                          type="text"
                          required
                          value={address}
                          onChange={(e) => setAddress(e.target.value)}
                          placeholder="Urbanización, calle, edificio o punto de referencia"
                          className={inputCls}
                        />
                      </div>

                      <VenezuelaMapPicker
                        value={location}
                        onChange={setLocation}
                        title="Tu ubicación GPS en Venezuela *"
                        onAddressAnalyzed={(a) => {
                          if (!address.trim() && a.streetAddress) setAddress(a.streetAddress);
                        }}
                      />

                      {/* Private Pago Móvil Refund Account */}
                      <div className="p-4 rounded-xl bg-amber-50/70 border border-amber-200 space-y-3">
                        <div>
                          <h3 className="text-xs font-extrabold text-slate-950 uppercase tracking-wider">
                            Datos privados de Pago Móvil (para reembolsos)
                          </h3>
                          <p className="text-[11px] text-slate-600">
                            Solo el equipo de administración de AlExpressVE puede ver estos datos en caso de necesitar devolverte un dinero.
                          </p>
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <input
                            type="text"
                            required
                            value={pmBank}
                            onChange={(e) => setPmBank(e.target.value)}
                            placeholder="Banco (ej. Banesco, Venezuela)"
                            className={inputCls}
                          />
                          <input
                            type="tel"
                            required
                            value={pmPhone}
                            onChange={(e) => setPmPhone(e.target.value)}
                            placeholder="Teléfono Pago Móvil (0412...)"
                            className={inputCls}
                          />
                          <input
                            type="text"
                            required
                            value={pmDoc}
                            onChange={(e) => setPmDoc(e.target.value)}
                            placeholder="Cédula titular (V-25123456)"
                            className={inputCls}
                          />
                          <input
                            type="text"
                            required
                            value={pmHolder}
                            onChange={(e) => setPmHolder(e.target.value)}
                            placeholder="Nombre del titular"
                            className={inputCls}
                          />
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <div>
                          <label className="block text-xs font-bold text-slate-700">
                            Correo electrónico *
                          </label>
                          <input
                            type="email"
                            required
                            value={regEmail}
                            onChange={(e) => setRegEmail(e.target.value)}
                            placeholder="tucorreo@ejemplo.com"
                            className={inputCls}
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-bold text-slate-700">
                            Contraseña (mín. 8 caracteres) *
                          </label>
                          <PasswordInput
                            id="buyer-reg-pass"
                            required
                            minLength={8}
                            autoComplete="new-password"
                            value={regPass}
                            onChange={(e) => setRegPass(e.target.value)}
                            placeholder="Mínimo 8 caracteres"
                            className={inputCls}
                          />
                        </div>
                      </div>

                      <label className="flex items-start gap-2.5 p-3.5 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-700 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={biometricConsent}
                          onChange={(e) => setBiometricConsent(e.target.checked)}
                          className="mt-0.5 w-4 h-4 accent-amber-500 shrink-0"
                        />
                        <span>
                          Autorizo el tratamiento de la fotografía de mi Cédula y mis capturas faciales para la verificación de identidad y prevención de fraude. También autorizo una revisión documental automatizada preliminar de la imagen de mi Cédula únicamente para revisar legibilidad y coherencia de los datos; no realizará reconocimiento facial ni aprobará mi identidad. Cualquier alerta pasará a revisión humana. Puedo solicitar la eliminación de mis evidencias, sujetas al plazo máximo de retención informado de 30 días.
                        </span>
                      </label>

                      <div className="p-3.5 rounded-xl bg-amber-50/70 border border-amber-200 space-y-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-xs font-extrabold text-slate-950">
                            Términos y Condiciones del Comprador
                          </span>
                          <button
                            type="button"
                            onClick={() => setShowTermsModal(true)}
                            className="text-xs font-bold text-amber-800 hover:underline cursor-pointer"
                          >
                            Leer documento completo
                          </button>
                        </div>
                        <div className="p-2.5 rounded-lg bg-white border border-amber-200/80">
                          <TermsDocument compact audience="buyer" />
                        </div>
                        <label className="flex items-start gap-2.5 text-xs text-slate-800 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={acceptedBuyerTerms}
                            onChange={(e) => setAcceptedBuyerTerms(e.target.checked)}
                            className="mt-0.5 w-4 h-4 accent-amber-500 shrink-0"
                          />
                          <span className="font-semibold">
                            Acepto los Términos y Condiciones del Comprador y confirmo que en cada delivery debo aceptar obligatoriamente que el vendedor o repartidor tome una fotografía de entrega para Administración.
                          </span>
                        </label>
                      </div>

                      <TurnstileCaptcha
                        action="signup_buyer"
                        token={regCaptchaToken}
                        onTokenChange={setRegCaptchaToken}
                        resetNonce={regCaptchaReset}
                      />

                      <button
                        type="submit"
                        disabled={busy || !regCaptchaToken}
                        className="w-full py-3 rounded-xl aev-btn-dark text-sm inline-flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer"
                      >
                        {busy ? (
                          <Loader2 className="w-4 h-4 animate-spin" />
                        ) : (
                          <UserCheck className="w-4 h-4 text-amber-400" />
                        )}
                        {busy
                          ? 'Creando cuenta...'
                          : 'Registrarme y continuar a verificación facial'}
                      </button>
                    </form>
                  )}
                </div>
              </section>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
      <TermsModal open={showTermsModal} onClose={() => setShowTermsModal(false)} audience="buyer" />
    </div>
  );
};
