import React, { useEffect, useRef, useState } from 'react';
import { Html5Qrcode, Html5QrcodeSupportedFormats } from 'html5-qrcode';
import { AnimatePresence, MotionConfig, motion } from 'motion/react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  FileText,
  Globe2,
  ImagePlus,
  KeyRound,
  Loader2,
  Lock,
  MailCheck,
  MapPin,
  MoreVertical,
  QrCode,
  Search,
  ShieldCheck,
  ShoppingBag,
  Smartphone,
  Sparkles,
  Store,
  Truck,
  UserPlus,
} from 'lucide-react';
import {
  checkVenezuelaGeo,
  listActivePublicStores,
  loginMerchant,
  normalizeImageFileToDataUrl,
  normalizePhoneVE,
  redeemSecretKeyLogin,
  registerMerchant,
  sendEmailOtp,
  validateBeforeOtp,
  verifySeniat,
  verifyTurnstileCaptcha,
} from '../lib/api';
import { normalizeSearchText } from '../lib/commission';
import {
  detectDeviceContext,
  openAppPermissionsPrompt,
  requestNativeCameraPermissionIfAvailable,
} from '../lib/device';
import { isInsideVenezuela } from '../lib/venezuela';
import type {
  DocType,
  ExchangeRateInfo,
  GeoCheckResult,
  MerchantAccount,
  PublicStoreDirectoryItem,
  SeniatVerificationResult,
  StoreLocation,
} from '../types';
import { TermsDocument, TermsModal } from './TermsModal';
import { TurnstileCaptcha } from './TurnstileCaptcha';
import { PasswordInput } from './PasswordInput';
import { PasswordRecoveryPanel } from './PasswordRecoveryPanel';
import { VenezuelaMapPicker } from './VenezuelaMapPicker';
import { VerificationBadge } from './VerificationBadge';

interface AuthPortalProps {
  exchangeRate: ExchangeRateInfo | null;
  geoStatus: GeoCheckResult | null;
  onOpenPublicStore?: (slug: string) => void;
  onAuthenticated: (merchant: MerchantAccount) => void;
  onSwitchToBuyer?: () => void;
}

const VENEZUELAN_BANKS = [
  'Banco de Venezuela',
  'Banesco',
  'Banco Mercantil',
  'BBVA Provincial',
  'Bancaribe',
  'Banco Nacional de Crédito (BNC)',
  'Banco Exterior',
  'Banco del Tesoro',
  'Banco Activo',
  'Bancamiga',
  'Banco Plaza',
  'Otro',
];

export const AuthPortal: React.FC<AuthPortalProps> = ({
  exchangeRate,
  geoStatus,
  onOpenPublicStore,
  onAuthenticated,
  onSwitchToBuyer,
}) => {
  const device = detectDeviceContext();
  const [activeTab, setActiveTab] = useState<'login' | 'register' | 'explore' | null>('login');
  const [menuOpen, setMenuOpen] = useState(false);

  // Store directory preview
  const [publicStores, setPublicStores] = useState<PublicStoreDirectoryItem[]>([]);
  const [loadingStores, setLoadingStores] = useState(false);
  const [storeSearch, setStoreSearch] = useState('');

  // Registration sub-mode
  const [regMode, setRegMode] = useState<'form' | 'otp'>('form');
  const [regStep, setRegStep] = useState<1 | 2 | 3 | 4>(1);

  // Registration fields
  const [sellerName, setSellerName] = useState('');
  const [storeName, setStoreName] = useState('');
  const [docType, setDocType] = useState<DocType>('RIF');
  const [docNumber, setDocNumber] = useState('');
  const [representativeCedula, setRepresentativeCedula] = useState('');
  const [seniatResult, setSeniatResult] = useState<SeniatVerificationResult | null>(null);
  const [checkingSeniat, setCheckingSeniat] = useState(false);
  const [regLogoFile, setRegLogoFile] = useState<File | null>(null);
  const [regLogoPreview, setRegLogoPreview] = useState<string>('');
  const [regWebsite, setRegWebsite] = useState('');
  const [storeLocation, setStoreLocation] = useState<StoreLocation | null>(null);
  const [regAddress, setRegAddress] = useState('');
  const [regStreetBadge, setRegStreetBadge] = useState('');
  const [regDeliveryEnabled, setRegDeliveryEnabled] = useState(true);
  const [phone, setPhone] = useState('');
  const [payoutBank, setPayoutBank] = useState('');
  const [payoutPhone, setPayoutPhone] = useState('');
  const [payoutDocument, setPayoutDocument] = useState('');
  const [regEmail, setRegEmail] = useState('');
  const [regPassword, setRegPassword] = useState('');
  const [regConfirmPassword, setRegConfirmPassword] = useState('');
  const [description, setDescription] = useState('');
  const [acceptedTerms, setAcceptedTerms] = useState(false);
  const [showTermsModal, setShowTermsModal] = useState(false);
  const [regLoading, setRegLoading] = useState(false);
  const [regError, setRegError] = useState<string | null>(null);

  // OTP state
  const [expectedOtp, setExpectedOtp] = useState('');
  const [otpExpiresAt, setOtpExpiresAt] = useState(0);
  const [otpResendCooldown, setOtpResendCooldown] = useState(0);
  const [otpInput, setOtpInput] = useState('');
  const [otpVerifiedSeniat, setOtpVerifiedSeniat] = useState<SeniatVerificationResult | null>(null);
  const [otpStatus, setOtpStatus] = useState<string | null>(null);

  // Login state
  const [loginEmail, setLoginEmail] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [loginLoading, setLoginLoading] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);
  const [loginSuccess, setLoginSuccess] = useState<string | null>(null);
  const [recoveryOpen, setRecoveryOpen] = useState(false);
  const [loginCaptchaToken, setLoginCaptchaToken] = useState('');
  const [loginCaptchaReset, setLoginCaptchaReset] = useState(0);
  const [regCaptchaToken, setRegCaptchaToken] = useState('');
  const [regCaptchaReset, setRegCaptchaReset] = useState(0);

  // Secret Key + QR pairing
  const [showMobilePair, setShowMobilePair] = useState(false);
  const [secretKeyInput, setSecretKeyInput] = useState('');
  const [qrScanning, setQrScanning] = useState(false);
  const [mobilePairMsg, setMobilePairMsg] = useState<{ type: 'error' | 'info' | 'success'; text: string } | null>(null);

  const qrScannerRef = useRef<Html5Qrcode | null>(null);
  const seniatReqIdRef = useRef(0);
  const regLogoUrlRef = useRef<string | null>(null);

  useEffect(() => {
    if (otpResendCooldown <= 0) return;
    const t = window.setTimeout(() => setOtpResendCooldown((v) => Math.max(0, v - 1)), 1000);
    return () => window.clearTimeout(t);
  }, [otpResendCooldown]);

  useEffect(() => {
    if (activeTab !== 'explore') return;
    let active = true;
    setLoadingStores(true);
    listActivePublicStores()
      .then((items) => {
        if (active) setPublicStores(items);
      })
      .finally(() => {
        if (active) setLoadingStores(false);
      });
    return () => {
      active = false;
    };
  }, [activeTab]);

  useEffect(() => {
    return () => {
      if (qrScannerRef.current) {
        const instance = qrScannerRef.current;
        qrScannerRef.current = null;
        instance
          .stop()
          .catch(() => undefined)
          .finally(() => {
            try {
              instance.clear();
            } catch {
              // ignore clear error
            }
          });
      }
      if (regLogoUrlRef.current) {
        URL.revokeObjectURL(regLogoUrlRef.current);
      }
    };
  }, []);

  const stopQrScanner = async () => {
    if (qrScannerRef.current) {
      const instance = qrScannerRef.current;
      qrScannerRef.current = null;
      try {
        await instance.stop();
      } catch {
        // ignore stop failure
      }
      try {
        instance.clear();
      } catch {
        // ignore clear failure
      }
    }
    setQrScanning(false);
  };

  const openSection = (target: 'login' | 'register' | 'explore') => {
    setRegError(null);
    setLoginError(null);
    void stopQrScanner();
    setActiveTab(target);
  };

  const handleVerifySeniat = async (force = false) => {
    const trimmed = docNumber.trim();
    if (!trimmed) {
      seniatReqIdRef.current += 1;
      setSeniatResult(null);
      return;
    }
    if (!force && checkingSeniat) return;
    const reqId = ++seniatReqIdRef.current;
    setCheckingSeniat(true);
    setRegError(null);
    try {
      const result = await verifySeniat(docType, trimmed);
      if (reqId === seniatReqIdRef.current) setSeniatResult(result);
    } catch (err) {
      if (reqId === seniatReqIdRef.current) {
        setRegError(err instanceof Error ? err.message : 'No se pudo consultar el SENIAT.');
      }
    } finally {
      if (reqId === seniatReqIdRef.current) setCheckingSeniat(false);
    }
  };

  const handleRegLogoChange = async (file: File | null) => {
    setRegError(null);
    if (regLogoUrlRef.current) {
      URL.revokeObjectURL(regLogoUrlRef.current);
      regLogoUrlRef.current = null;
    }
    if (!file) {
      setRegLogoFile(null);
      setRegLogoPreview('');
      return;
    }
    try {
      const normalizedPreview = await normalizeImageFileToDataUrl(file, 480, 120000);
      setRegLogoFile(file);
      setRegLogoPreview(normalizedPreview);
    } catch (err) {
      setRegLogoFile(null);
      setRegLogoPreview('');
      setRegError(err instanceof Error ? err.message : 'No se pudo procesar el logo seleccionado.');
    }
  };

  const handleNextSection = async () => {
    setRegError(null);
    if (regStep === 1) {
      if (sellerName.trim().length < 2) {
        setRegError('Introduce el nombre completo del propietario (mínimo 2 caracteres).');
        return;
      }
      if (storeName.trim().length < 2) {
        setRegError('Introduce el nombre comercial de tu tienda.');
        return;
      }
      if (!regLogoFile && !regLogoPreview.trim()) {
        setRegError('La foto de perfil o logo del comercio es obligatoria para continuar.');
        return;
      }
      const cleanWeb = regWebsite.trim();
      if (cleanWeb && !/^https?:\/\/.+/i.test(cleanWeb)) {
        setRegError('La página web opcional debe iniciar con https:// o http://.');
        return;
      }
      if (!docNumber.trim()) {
        setRegError(`Introduce el número de ${docType === 'RIF' ? 'RIF' : 'Cédula'}.`);
        return;
      }
      let currentSeniat = seniatResult;
      if (!currentSeniat) {
        setCheckingSeniat(true);
        try {
          currentSeniat = await verifySeniat(docType, docNumber.trim());
          setSeniatResult(currentSeniat);
        } catch (err) {
          setRegError(err instanceof Error ? err.message : 'No se pudo validar el formato del documento.');
          setCheckingSeniat(false);
          return;
        }
        setCheckingSeniat(false);
      }
      if (!currentSeniat.valid) {
        setRegError(currentSeniat.message);
        return;
      }
      if (docType === 'RIF') {
        const repCompact = representativeCedula.trim().toUpperCase().replace(/[.\s\-/]/g, '');
        if (!repCompact) {
          setRegError('La cédula del representante legal es obligatoria para comercios con RIF.');
          return;
        }
        if (!/^([VE])?\d{6,9}$/.test(repCompact)) {
          setRegError('Formato inválido de cédula del representante legal. Usa V-12345678 o E-12345678.');
          return;
        }
      }
      setRegStep(2);
      return;
    }

    if (regStep === 2) {
      if (!storeLocation || !isInsideVenezuela(storeLocation.lat, storeLocation.lng)) {
        setRegError('Marca la ubicación de tu tienda dentro del mapa de Venezuela.');
        return;
      }
      if (regAddress.trim().length < 4) {
        setRegError('Verifica la dirección en Calle, Carrera o Avenida.');
        return;
      }
      setRegStep(3);
      return;
    }

    if (regStep === 3) {
      if (!normalizePhoneVE(phone)) {
        setRegError('Teléfono venezolano inválido. Usa formato +58 / 0412 / 0414 / 0424 / 0416 / 0426.');
        return;
      }
      if (!payoutBank.trim() || !normalizePhoneVE(payoutPhone) || payoutDocument.trim().length < 5) {
        setRegError('Completa banco, teléfono de Pago Móvil y cédula del titular para recibir liquidaciones.');
        return;
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(regEmail.trim().toLowerCase())) {
        setRegError('Introduce un correo electrónico válido.');
        return;
      }
      if (regPassword.length < 8) {
        setRegError('La contraseña debe tener al menos 8 caracteres.');
        return;
      }
      if (regPassword !== regConfirmPassword) {
        setRegError('Las contraseñas no coinciden.');
        return;
      }
      if (description.trim().length < 5) {
        setRegError('Agrega una descripción breve de tu comercio (mínimo 5 caracteres).');
        return;
      }
      setRegStep(4);
    }
  };

  const finalizeEmailRegistration = async (verifiedSeniat?: SeniatVerificationResult | null) => {
    if (!regCaptchaToken.trim()) {
      throw new Error('Completa la verificación CAPTCHA de Cloudflare antes de finalizar el registro.');
    }
    if (docType === 'RIF') {
      const repCompact = representativeCedula.trim().toUpperCase().replace(/[.\s\-/]/g, '');
      if (!repCompact || !/^([VE])?\d{6,9}$/.test(repCompact)) {
        throw new Error('La cédula válida del representante legal es obligatoria para comercios registrados con RIF.');
      }
    }
    const res = await registerMerchant({
      sellerName,
      storeName,
      docType,
      docNumber,
      phone,
      payoutBank,
      payoutPhone,
      payoutDocument,
      representativeCedula: docType === 'RIF' ? representativeCedula.trim() : undefined,
      email: regEmail,
      password: regPassword,
      description,
      website: regWebsite,
      address: regAddress,
      deliveryEnabled: regDeliveryEnabled,
      logoFile: regLogoFile,
      logoUrl: regLogoPreview && !regLogoPreview.startsWith('blob:') ? regLogoPreview : '',
      location: storeLocation,
      verifiedSeniat: verifiedSeniat || undefined,
      turnstileToken: regCaptchaToken,
    });

    setSellerName('');
    setStoreName('');
    setDocNumber('');
    setRepresentativeCedula('');
    setSeniatResult(null);
    handleRegLogoChange(null);
    setRegWebsite('');
    setStoreLocation(null);
    setRegAddress('');
    setRegStreetBadge('');
    setRegDeliveryEnabled(true);
    setPhone('');
    setPayoutBank('');
    setPayoutPhone('');
    setPayoutDocument('');
    setRegEmail('');
    setRegPassword('');
    setRegConfirmPassword('');
    setDescription('');
    setAcceptedTerms(false);
    setExpectedOtp('');
    setOtpInput('');
    setOtpStatus(null);
    setRegMode('form');
    setRegStep(1);

    setLoginEmail(res.email);
    setLoginPassword('');
    setLoginError(null);
    setLoginSuccess(
      `Tienda "${res.storeName}" registrada en Venezuela. Tu RIF está pendiente de revisión administrativa. Nuestro equipo verificará manualmente la información antes de habilitar las funciones que requieran esta validación.`
    );
    setActiveTab('login');
  };

  const handleRegisterSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setRegError(null);

    if (!regLogoFile && !regLogoPreview.trim()) {
      setRegError('La foto de perfil del comercio es obligatoria.');
      setRegStep(1);
      return;
    }
    if (!storeLocation) {
      setRegError('Debes marcar la ubicación de tu tienda en el mapa de Venezuela.');
      setRegStep(2);
      return;
    }
    if (regAddress.trim().length < 4) {
      setRegError('Indica la calle, carrera o avenida para mostrar a tus compradores.');
      setRegStep(2);
      return;
    }
    if (!payoutBank.trim() || !normalizePhoneVE(payoutPhone) || payoutDocument.trim().length < 5) {
      setRegError('Completa banco, teléfono de pago y cédula del titular.');
      setRegStep(3);
      return;
    }
    if (regPassword !== regConfirmPassword) {
      setRegError('Las contraseñas no coinciden.');
      setRegStep(3);
      return;
    }
    if (!acceptedTerms) {
      setRegError('Debes leer y aceptar los Términos y Condiciones de AlExpressVE.');
      setRegStep(4);
      return;
    }
    if (!regCaptchaToken.trim()) {
      setRegError('Completa la verificación CAPTCHA de Cloudflare antes de registrarte.');
      setRegStep(4);
      return;
    }

    setRegLoading(true);
    try {
      const geoCheck = await checkVenezuelaGeo({
        lat: storeLocation.lat,
        lng: storeLocation.lng,
      });
      if (!geoCheck.allowed) throw new Error(geoCheck.message);

      const pre = await validateBeforeOtp({
        sellerName,
        storeName,
        docType,
        docNumber,
        phone,
        email: regEmail,
        password: regPassword,
        description,
        website: regWebsite,
        address: regAddress,
        hasLogo: Boolean(regLogoFile || regLogoPreview.trim()),
        location: storeLocation,
      });

      setSeniatResult(pre.seniat);
      setOtpVerifiedSeniat(pre.seniat);

      const otpRes = await sendEmailOtp({
        storeName: storeName.trim(),
        email: pre.cleanEmail,
        description: description.trim(),
        purpose: 'register',
      });

      if (!otpRes.sentViaEmailJs || !otpRes.otp) {
        throw new Error(
          otpRes.errorMessage ||
            'No pudimos enviar el código de verificación a tu correo. Verifica la dirección e inténtalo de nuevo.'
        );
      }
      setExpectedOtp(otpRes.otp);
      setOtpExpiresAt(Date.now() + 10 * 60 * 1000);
      setOtpResendCooldown(45);
      setOtpInput('');
      setOtpStatus(`Enviamos un código de 6 dígitos a ${pre.cleanEmail}. Revisa tu bandeja o spam.`);
      setRegMode('otp');
    } catch (err) {
      const e2 = err as Error & { seniat?: SeniatVerificationResult };
      if (e2.seniat) setSeniatResult(e2.seniat);
      setRegError(e2.message || 'No se pudo completar el registro.');
    } finally {
      setRegLoading(false);
    }
  };

  const handleVerifyOtpAndRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setRegError(null);
    const cleanOtp = otpInput.trim();
    if (Date.now() > otpExpiresAt) {
      setRegError('El código de verificación venció. Presiona "Reenviar código" para recibir uno nuevo.');
      return;
    }
    if (!/^\d{6}$/.test(cleanOtp) || cleanOtp !== expectedOtp) {
      setRegError('Código incorrecto. Verifica los 6 dígitos enviados a tu correo.');
      return;
    }
    setRegLoading(true);
    try {
      await finalizeEmailRegistration(otpVerifiedSeniat);
    } catch (err) {
      const e2 = err as Error & { seniat?: SeniatVerificationResult };
      if (e2.seniat) setSeniatResult(e2.seniat);
      setRegError(e2.message || 'No se pudo finalizar el registro.');
    } finally {
      setRegCaptchaToken('');
      setRegCaptchaReset((n) => n + 1);
      setRegLoading(false);
    }
  };

  const handleResendOtp = async () => {
    if (otpResendCooldown > 0) return;
    setRegError(null);
    setRegLoading(true);
    try {
      const cleanEmail = regEmail.trim().toLowerCase();
      const otpRes = await sendEmailOtp({
        storeName: storeName.trim(),
        email: cleanEmail,
        description: description.trim(),
        purpose: 'register',
      });
      if (!otpRes.sentViaEmailJs || !otpRes.otp) {
        throw new Error(
          otpRes.errorMessage ||
            'No pudimos reenviar el código de verificación a tu correo en este momento.'
        );
      }
      setExpectedOtp(otpRes.otp);
      setOtpExpiresAt(Date.now() + 10 * 60 * 1000);
      setOtpResendCooldown(45);
      setOtpStatus(`Nuevo código enviado a ${cleanEmail}.`);
    } catch (err) {
      setRegError(err instanceof Error ? err.message : 'No se pudo reenviar el código.');
    } finally {
      setRegLoading(false);
    }
  };

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError(null);
    setLoginSuccess(null);
    if (!loginCaptchaToken.trim()) {
      setLoginError('Completa la verificación CAPTCHA de Cloudflare antes de iniciar sesión.');
      return;
    }
    setLoginLoading(true);

    try {
      await verifyTurnstileCaptcha(loginCaptchaToken, 'merchant_login');
      const res = await loginMerchant({
        email: loginEmail,
        password: loginPassword,
        deviceName: device.deviceName,
      });
      onAuthenticated(res.merchant);
    } catch (err) {
      setLoginError(err instanceof Error ? err.message : 'No se pudo iniciar sesión.');
    } finally {
      setLoginCaptchaToken('');
      setLoginCaptchaReset((n) => n + 1);
      setLoginLoading(false);
    }
  };

  const handleSecretKeyRedeem = async (rawKey: string) => {
    if (!loginCaptchaToken.trim()) {
      setMobilePairMsg({
        type: 'error',
        text: 'Completa la verificación CAPTCHA de Cloudflare antes de vincular tu sesión.',
      });
      return;
    }
    setMobilePairMsg({ type: 'info', text: 'Validando Secret Key en Firebase Functions...' });
    setLoginLoading(true);
    try {
      await verifyTurnstileCaptcha(loginCaptchaToken, 'merchant_login');
      const res = await redeemSecretKeyLogin(rawKey, device.deviceName);
      setSecretKeyInput('');
      setMobilePairMsg({ type: 'success', text: 'Sesión vinculada correctamente.' });
      onAuthenticated(res.merchant);
    } catch (err) {
      setMobilePairMsg({
        type: 'error',
        text: err instanceof Error ? err.message : 'No se pudo validar la Secret Key.',
      });
    } finally {
      setLoginCaptchaToken('');
      setLoginCaptchaReset((n) => n + 1);
      setLoginLoading(false);
    }
  };

  const handleToggleQrScanner = async () => {
    if (qrScanning) {
      await stopQrScanner();
      return;
    }
    setMobilePairMsg(null);
    setQrScanning(true);
    try {
      await requestNativeCameraPermissionIfAvailable();
      await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));
      await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));

      const containerEl = document.getElementById('lector-qr-alexpress');
      if (!containerEl) {
        throw new Error('No se encontró el contenedor del visor QR.');
      }

      const scanner = new Html5Qrcode('lector-qr-alexpress', {
        formatsToSupport: [Html5QrcodeSupportedFormats.QR_CODE],
        verbose: false,
      });
      qrScannerRef.current = scanner;
      await scanner.start(
        { facingMode: 'environment' },
        { fps: 10, qrbox: { width: 220, height: 220 } },
        async (decodedText) => {
          let key = decodedText.trim();
          try {
            const parsed = new URL(decodedText);
            if (parsed.protocol === 'alexpressve:' || parsed.searchParams.has('key')) {
              key = parsed.searchParams.get('key') || key;
            }
          } catch {
            // raw key
          }
          await stopQrScanner();
          setSecretKeyInput(key);
          await handleSecretKeyRedeem(key);
        },
        () => undefined
      );
    } catch {
      await stopQrScanner();
      setMobilePairMsg({
        type: 'error',
        text: 'No se pudo abrir la cámara. Habilita el permiso de cámara o pega tu Secret Key manualmente.',
      });
      openAppPermissionsPrompt({
        focusPermission: 'camera',
        title: 'Habilitar cámara para escanear QR',
      });
    }
  };

  const filteredStores = publicStores.filter((s) => {
    const tokens = normalizeSearchText(storeSearch).split(' ').filter(Boolean);
    if (tokens.length === 0) return true;
    const hay = normalizeSearchText(`${s.storeName} ${s.description} ${s.address}`);
    return tokens.every((t) => hay.includes(t));
  });

  return (
    <MotionConfig reducedMotion="user">
      <div className="min-h-screen bg-slate-50 flex flex-col">
        {/* Top Bar: Yellow & Dark Slate commercial header */}
        <header className="bg-amber-400 text-slate-950 border-b border-amber-500/40 px-4 sm:px-8 py-3 sticky top-0 z-30 shadow-xs">
          <div className="max-w-7xl mx-auto flex items-center justify-between gap-4">
            <div className="flex items-center gap-3 min-w-0">
              <img
                src="./assets/aistudio/favicon_36039323.jpeg"
                alt="AlExpressVE Logo"
                className="w-10 h-10 rounded-xl object-cover border-2 border-slate-950/15 shrink-0"
              />
              <div className="min-w-0">
                <p className="font-display text-lg font-extrabold tracking-tight text-slate-950 truncate">
                  AlExpress<span className="text-white drop-shadow-xs">VE</span>{' '}
                  <span className="text-xs font-bold bg-slate-950 text-amber-300 px-2 py-0.5 rounded-lg ml-1">
                    Comercios
                  </span>
                </p>
                {exchangeRate && exchangeRate.rate > 0 && (
                  <p className="text-[11px] font-mono font-bold text-slate-900 tabular-nums">
                    BCV: Bs. {exchangeRate.rate.toLocaleString('es-VE', { maximumFractionDigits: 2 })} / USD
                  </p>
                )}
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => openSection('register')}
                className={`px-3 py-2 text-xs font-bold rounded-xl transition-colors cursor-pointer ${
                  activeTab === 'register'
                    ? 'bg-slate-950 text-amber-300'
                    : 'bg-white/80 hover:bg-white text-slate-950 border border-slate-950/15'
                }`}
              >
                Crear tienda
              </button>
              <button
                type="button"
                onClick={() => openSection('login')}
                className={`px-3.5 py-2 text-xs font-bold rounded-xl transition-colors cursor-pointer ${
                  activeTab === 'login'
                    ? 'bg-slate-950 text-amber-300'
                    : 'bg-white text-slate-950 hover:bg-amber-50 border border-slate-950/15'
                }`}
              >
                Iniciar sesión
              </button>

              {/* Kebab menu */}
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setMenuOpen((v) => !v)}
                  aria-label="Opciones del módulo"
                  className="p-2 rounded-xl bg-white/80 hover:bg-white text-slate-950 border border-slate-950/15 cursor-pointer"
                >
                  <MoreVertical className="w-4 h-4" />
                </button>
                {menuOpen && (
                  <div className="absolute right-0 mt-2 w-56 rounded-2xl bg-white border border-slate-200 shadow-xl py-1.5 z-40 text-xs">
                    {onSwitchToBuyer && (
                      <button
                        type="button"
                        onClick={() => {
                          setMenuOpen(false);
                          onSwitchToBuyer();
                        }}
                        className="w-full px-3.5 py-2 text-left font-bold text-slate-800 hover:bg-amber-50 flex items-center gap-2 cursor-pointer"
                      >
                        <ShoppingBag className="w-4 h-4 text-amber-600" />
                        Ir a AlExpressVE Compradores
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setMenuOpen(false);
                        openSection('explore');
                      }}
                      className="w-full px-3.5 py-2 text-left font-semibold text-slate-700 hover:bg-slate-50 flex items-center gap-2 cursor-pointer"
                    >
                      <Store className="w-4 h-4 text-slate-500" />
                      Ver directorio de tiendas
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>
        </header>

        <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-10 py-8 lg:py-10">
          {geoStatus && geoStatus.countryCode && geoStatus.countryCode !== 'VE' && (
            <div className="mb-6 p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-950 text-xs sm:text-sm flex items-start gap-2.5">
              <Globe2 className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
              <span>{geoStatus.message}</span>
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
            {/* Left Showcase Column */}
            <div className="lg:col-span-5 space-y-5">
              <section className="rounded-3xl bg-white border border-slate-200 p-6 sm:p-7 shadow-sm space-y-5 relative overflow-hidden">
                <div className="flex items-center gap-4">
                  <img
                    src="./assets/aistudio/favicon_36039323.jpeg"
                    alt="AlExpressVE"
                    className="w-16 h-16 rounded-2xl object-cover border border-amber-300 shadow-xs shrink-0"
                  />
                  <div>
                    <p className="text-xs font-extrabold text-amber-700">
                      Portal Independiente de Vendedores
                    </p>
                    <p className="font-display text-xl font-extrabold text-slate-950 tracking-tight">
                      AlExpress<span className="text-amber-500">VE</span> Comercios
                    </p>
                    <p className="text-xs text-slate-500 mt-0.5">{device.platformLabel}</p>
                  </div>
                </div>

                <div className="space-y-2.5">
                  <h1 className="font-display text-2xl sm:text-3xl font-extrabold tracking-tight text-slate-950 leading-tight">
                    Vende en toda Venezuela con pagos verificados
                  </h1>
                  <p className="text-sm text-slate-600 leading-relaxed">
                    Registra tu RIF o Cédula para revisión administrativa manual, configura tus zonas de delivery y recibe el{' '}
                    <strong>80%</strong> del valor de tus productos más el <strong>100% del delivery</strong> sin comisiones sobre envío.
                  </p>
                </div>

                {exchangeRate && exchangeRate.rate > 0 && (
                  <div className="grid grid-cols-2 gap-3 pt-1">
                    <div className="p-3.5 rounded-2xl bg-amber-50 border border-amber-200">
                      <p className="text-[11px] font-semibold text-amber-900">
                        Tasa BCV ({exchangeRate.source})
                      </p>
                      <p className="mt-1 font-mono text-lg font-extrabold text-slate-950 tabular-nums">
                        Bs. {exchangeRate.rate.toLocaleString('es-VE', { maximumFractionDigits: 2 })}
                      </p>
                    </div>
                    <div className="p-3.5 rounded-2xl bg-slate-950 text-white">
                      <p className="text-[11px] font-medium text-slate-400">Liquidación</p>
                      <p className="mt-1 font-display text-lg font-extrabold text-amber-300">
                        80% + Delivery
                      </p>
                    </div>
                  </div>
                )}
              </section>

              <div className="aev-card p-6 space-y-4">
                <div className="flex items-start gap-3">
                  <span className="w-9 h-9 rounded-xl bg-amber-100 border border-amber-200 flex items-center justify-center shrink-0">
                    <ShieldCheck className="w-5 h-5 text-amber-800" />
                  </span>
                  <div>
                    <h2 className="text-sm font-bold text-slate-950">Revisión manual de RIF + Verificación</h2>
                    <p className="text-xs text-slate-600 mt-0.5 leading-relaxed">
                      Tiendas con RIF suben fotos propias; comercios con Cédula eligen referencias oficiales del catálogo.
                    </p>
                  </div>
                </div>
                <div className="flex items-start gap-3">
                  <span className="w-9 h-9 rounded-xl bg-emerald-50 border border-emerald-200 flex items-center justify-center shrink-0">
                    <Truck className="w-5 h-5 text-emerald-700" />
                  </span>
                  <div>
                    <h2 className="text-sm font-bold text-slate-950">Delivery configurado por tu tienda</h2>
                    <p className="text-xs text-slate-600 mt-0.5 leading-relaxed">
                      Gratis, tarifa fija o tarifas personalizadas por zonas con 0% de comisión de plataforma.
                    </p>
                  </div>
                </div>
                <div className="flex items-start gap-3">
                  <span className="w-9 h-9 rounded-xl bg-slate-100 border border-slate-200 flex items-center justify-center shrink-0">
                    <Lock className="w-5 h-5 text-slate-700" />
                  </span>
                  <div>
                    <h2 className="text-sm font-bold text-slate-950">Privacidad estricta</h2>
                    <p className="text-xs text-slate-600 mt-0.5 leading-relaxed">
                      Tu nombre personal, documento fiscal y cuenta bancaria nunca se muestran al comprador.
                    </p>
                  </div>
                </div>
              </div>
            </div>

            {/* Right Auth / Register Column */}
            <div className="lg:col-span-7">
              <div className="aev-card p-6 sm:p-7 space-y-5">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <button
                    type="button"
                    onClick={() => openSection('login')}
                    className={`p-3.5 rounded-2xl border text-left transition-all flex items-center justify-between gap-2 cursor-pointer ${
                      activeTab === 'login'
                        ? 'bg-slate-950 text-white border-slate-950 shadow-sm'
                        : 'bg-slate-50 text-slate-900 border-slate-200 hover:bg-white'
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <Smartphone className="w-4 h-4 shrink-0 text-amber-400" />
                      <div className="min-w-0">
                        <p className="font-bold text-xs sm:text-sm truncate">Iniciar sesión</p>
                        <p className="text-[11px] opacity-75 truncate">Panel comercial</p>
                      </div>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => openSection('register')}
                    className={`p-3.5 rounded-2xl border text-left transition-all flex items-center justify-between gap-2 cursor-pointer ${
                      activeTab === 'register'
                        ? 'bg-amber-400 text-slate-950 border-amber-500 shadow-sm'
                        : 'bg-slate-50 text-slate-900 border-slate-200 hover:bg-white'
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <UserPlus className="w-4 h-4 shrink-0" />
                      <div className="min-w-0">
                        <p className="font-bold text-xs sm:text-sm truncate">Crear tienda</p>
                        <p className="text-[11px] opacity-80 truncate">RIF o Cédula</p>
                      </div>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => openSection('explore')}
                    className={`p-3.5 rounded-2xl border text-left transition-all flex items-center justify-between gap-2 cursor-pointer ${
                      activeTab === 'explore'
                        ? 'bg-emerald-600 text-white border-emerald-600 shadow-sm'
                        : 'bg-slate-50 text-slate-900 border-slate-200 hover:bg-white'
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <Store className="w-4 h-4 shrink-0" />
                      <div className="min-w-0">
                        <p className="font-bold text-xs sm:text-sm truncate">Directorio</p>
                        <p className="text-[11px] opacity-80 truncate">Tiendas activas</p>
                      </div>
                    </div>
                  </button>
                </div>

                <AnimatePresence mode="wait">
                  {/* EXPLORE DIRECTORY */}
                  {activeTab === 'explore' && (
                    <motion.div
                      key="explore"
                      initial={{ opacity: 0, y: 6 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: -6 }}
                      className="pt-4 border-t border-slate-200 space-y-4"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <h3 className="font-display text-lg font-extrabold text-slate-950">
                            Tiendas activas en AlExpressVE
                          </h3>
                          <p className="text-xs text-slate-500">
                            Para comprar en cualquier tienda se requiere cuenta de comprador +18 verificada.
                          </p>
                        </div>
                        {onSwitchToBuyer && (
                          <button
                            type="button"
                            onClick={onSwitchToBuyer}
                            className="px-3 py-1.5 aev-btn-primary text-xs"
                          >
                            Ir a Compradores
                          </button>
                        )}
                      </div>

                      <div className="relative">
                        <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                        <input
                          type="search"
                          value={storeSearch}
                          onChange={(e) => setStoreSearch(e.target.value)}
                          placeholder="Buscar tienda por nombre, sector o descripción..."
                          className="w-full pl-9 pr-3 py-2 text-sm border border-slate-300 rounded-xl"
                        />
                      </div>

                      {loadingStores ? (
                        <div className="py-10 flex items-center justify-center gap-2 text-xs text-slate-500">
                          <Loader2 className="w-4 h-4 animate-spin" /> Cargando tiendas...
                        </div>
                      ) : filteredStores.length === 0 ? (
                        <p className="py-8 text-center text-xs text-slate-500">
                          No encontramos tiendas con ese filtro.
                        </p>
                      ) : (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 max-h-[420px] overflow-y-auto pr-1">
                          {filteredStores.map((s) => (
                            <div
                              key={s.slug}
                              className="p-3.5 rounded-2xl border border-slate-200 bg-slate-50 flex flex-col justify-between gap-2.5"
                            >
                              <div className="flex items-start gap-3">
                                <img
                                  src={s.logoUrl || './assets/aistudio/favicon_36039323.jpeg'}
                                  alt={s.storeName}
                                  className="w-12 h-12 rounded-xl object-cover border border-slate-200 bg-white shrink-0"
                                />
                                <div className="min-w-0">
                                  <h4 className="font-bold text-sm text-slate-950 truncate">{s.storeName}</h4>
                                  <VerificationBadge verified={s.verified} size="sm" />
                                  <p className="text-[11px] text-slate-500 line-clamp-2 mt-1">{s.description}</p>
                                </div>
                              </div>
                              <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-200/70">
                                <span className="text-[11px] text-slate-500 truncate">{s.address || 'Venezuela'}</span>
                                {onOpenPublicStore && (
                                  <button
                                    type="button"
                                    onClick={() => onOpenPublicStore(s.slug)}
                                    className="text-xs font-bold text-amber-800 hover:underline shrink-0 cursor-pointer"
                                  >
                                    Ver tienda →
                                  </button>
                                )}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </motion.div>
                  )}

                  {/* LOGIN */}
                  {activeTab === 'login' && (
                    <motion.div
                      key="login"
                      initial={{ opacity: 0, y: 6 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: -6 }}
                      className="pt-4 border-t border-slate-200 space-y-5"
                    >
                      <div>
                        <h3 className="font-display text-xl font-extrabold text-slate-950">
                          Acceso a AlExpressVE Comercios
                        </h3>
                        <p className="text-xs text-slate-500 mt-0.5">
                          Ingresa con tu correo comercial y contraseña, o vincula un dispositivo con Secret Key / QR.
                        </p>
                      </div>

                      {loginSuccess && (
                        <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs flex items-start gap-2">
                          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                          <span>{loginSuccess}</span>
                        </div>
                      )}
                      {loginError && (
                        <div className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-red-900 text-xs flex items-start gap-2">
                          <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                          <span>{loginError}</span>
                        </div>
                      )}

                      {recoveryOpen ? (
                        <PasswordRecoveryPanel
                          initialEmail={loginEmail}
                          accountLabel="AlExpressVE Comercios"
                          onClose={() => setRecoveryOpen(false)}
                          onRecovered={(recoveredEmail) => {
                            setLoginEmail(recoveredEmail);
                            setLoginSuccess(
                              `Contraseña actualizada para ${recoveredEmail}. Inicia sesión con tu nueva clave.`
                            );
                          }}
                        />
                      ) : (
                        <form onSubmit={handleLoginSubmit} className="space-y-4">
                          <div>
                            <label htmlFor="login-email" className="block text-xs font-bold text-slate-800">
                              Correo del comercio
                            </label>
                            <input
                              id="login-email"
                              type="email"
                              required
                              autoComplete="email"
                              value={loginEmail}
                              onChange={(e) => setLoginEmail(e.target.value)}
                              placeholder="tienda@correo.com"
                              className="mt-1 w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-xl"
                            />
                          </div>

                          <div>
                            <div className="flex items-center justify-between">
                              <label htmlFor="login-pass" className="block text-xs font-bold text-slate-800">
                                Contraseña
                              </label>
                              <button
                                type="button"
                                onClick={() => {
                                  setLoginError(null);
                                  setLoginSuccess(null);
                                  setRecoveryOpen(true);
                                }}
                                className="text-xs font-semibold text-amber-800 hover:underline cursor-pointer"
                              >
                                ¿Olvidaste tu contraseña?
                              </button>
                            </div>
                            <PasswordInput
                              id="login-pass"
                              required
                              autoComplete="current-password"
                              value={loginPassword}
                              onChange={(e) => setLoginPassword(e.target.value)}
                              placeholder="Tu contraseña"
                              wrapperClassName="relative mt-1"
                              className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-xl"
                            />
                          </div>

                          <TurnstileCaptcha
                            action="merchant_login"
                            token={loginCaptchaToken}
                            onTokenChange={setLoginCaptchaToken}
                            resetNonce={loginCaptchaReset}
                          />

                          <button
                            type="submit"
                            disabled={loginLoading || !loginCaptchaToken}
                            className="w-full py-3 px-4 aev-btn-primary text-sm flex items-center justify-center gap-2 disabled:opacity-60"
                          >
                            {loginLoading && <Loader2 className="w-4 h-4 animate-spin" />}
                            Entrar al panel comercial
                          </button>
                        </form>
                      )}

                      <div className="pt-3 border-t border-slate-200 space-y-3">
                        <button
                          type="button"
                          onClick={() => setShowMobilePair((v) => !v)}
                          className="text-xs font-bold text-slate-700 hover:text-slate-950 inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <KeyRound className="w-4 h-4 text-amber-700" />
                          {showMobilePair ? 'Ocultar vinculación Secret Key / QR' : 'Vincular con Secret Key o código QR'}
                        </button>

                        {showMobilePair && (
                          <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 space-y-3">
                            <div className="flex gap-2">
                              <input
                                type="text"
                                value={secretKeyInput}
                                onChange={(e) => setSecretKeyInput(e.target.value)}
                                placeholder="Pega tu Secret Key"
                                className="flex-1 px-3 py-2 text-xs font-mono border border-slate-300 rounded-xl bg-white"
                              />
                              <button
                                type="button"
                                disabled={loginLoading || !secretKeyInput.trim() || !loginCaptchaToken}
                                onClick={() => void handleSecretKeyRedeem(secretKeyInput)}
                                className="px-3.5 py-2 aev-btn-dark text-xs disabled:opacity-50"
                              >
                                Vincular
                              </button>
                            </div>
                            <button
                              type="button"
                              onClick={() => void handleToggleQrScanner()}
                              className="inline-flex items-center gap-1.5 text-xs font-bold text-amber-800 hover:underline cursor-pointer"
                            >
                              <QrCode className="w-4 h-4" />
                              {qrScanning ? 'Detener cámara QR' : 'Escanear QR desde la app'}
                            </button>
                            {qrScanning && <div id="lector-qr-alexpress" className="w-full max-w-xs mx-auto rounded-xl overflow-hidden" />}
                            {mobilePairMsg && (
                              <p
                                className={`text-xs font-medium ${
                                  mobilePairMsg.type === 'error'
                                    ? 'text-red-600'
                                    : mobilePairMsg.type === 'success'
                                      ? 'text-emerald-700'
                                      : 'text-slate-600'
                                }`}
                              >
                                {mobilePairMsg.text}
                              </p>
                            )}
                          </div>
                        )}
                      </div>
                    </motion.div>
                  )}

                  {/* REGISTER */}
                  {activeTab === 'register' && (
                    <motion.div
                      key="register"
                      initial={{ opacity: 0, y: 6 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: -6 }}
                      className="pt-4 border-t border-slate-200 space-y-5"
                    >
                      {regError && (
                        <div className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-red-900 text-xs flex items-start gap-2">
                          <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                          <span>{regError}</span>
                        </div>
                      )}

                      {regMode === 'otp' ? (
                        <form onSubmit={handleVerifyOtpAndRegister} className="space-y-4">
                          <div className="p-4 rounded-2xl bg-amber-50 border border-amber-200 flex items-start gap-3">
                            <MailCheck className="w-5 h-5 text-amber-800 shrink-0 mt-0.5" />
                            <div>
                              <h3 className="font-bold text-sm text-slate-950">Verificación de correo comercial</h3>
                              <p className="text-xs text-slate-700 mt-0.5">{otpStatus}</p>
                            </div>
                          </div>

                          <div>
                            <label htmlFor="otp-code" className="block text-xs font-bold text-slate-800">
                              Código de 6 dígitos
                            </label>
                            <input
                              id="otp-code"
                              type="text"
                              inputMode="numeric"
                              maxLength={6}
                              required
                              value={otpInput}
                              onChange={(e) => setOtpInput(e.target.value.replace(/\D/g, ''))}
                              placeholder="000000"
                              className="mt-1 w-full px-4 py-3 text-center font-mono text-xl tracking-[0.4em] border border-slate-300 rounded-xl"
                            />
                          </div>

                          {!regCaptchaToken && (
                            <TurnstileCaptcha
                              action="signup_merchant"
                              token={regCaptchaToken}
                              onTokenChange={setRegCaptchaToken}
                              resetNonce={regCaptchaReset}
                              label="Renueva la verificación Cloudflare antes de finalizar"
                            />
                          )}

                          <button
                            type="submit"
                            disabled={regLoading || !regCaptchaToken}
                            className="w-full py-3 aev-btn-primary text-sm flex items-center justify-center gap-2 disabled:opacity-60"
                          >
                            {regLoading && <Loader2 className="w-4 h-4 animate-spin" />}
                            {regLoading ? 'Finalizando registro...' : 'Verificar código y crear tienda'}
                          </button>

                          <div className="flex items-center justify-center gap-4 text-xs">
                            <button
                              type="button"
                              disabled={regLoading || otpResendCooldown > 0}
                              onClick={() => void handleResendOtp()}
                              className="font-bold text-amber-800 hover:underline disabled:opacity-50 cursor-pointer"
                            >
                              {otpResendCooldown > 0
                                ? `Reenviar en ${otpResendCooldown}s`
                                : 'Reenviar código'}
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setRegMode('form');
                                setRegError(null);
                              }}
                              className="text-slate-600 hover:text-slate-950 underline cursor-pointer"
                            >
                              Volver al formulario
                            </button>
                          </div>
                        </form>
                      ) : (
                        <form onSubmit={handleRegisterSubmit} className="space-y-5">
                          <nav aria-label="Secciones de registro" className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                            {(
                              [
                                { id: 1, label: '1. Comercio' },
                                { id: 2, label: '2. Mapa VE' },
                                { id: 3, label: '3. Acceso y Banco' },
                                { id: 4, label: '4. Términos' },
                              ] as const
                            ).map((sec) => {
                              const active = regStep === sec.id;
                              const passed = regStep > sec.id;
                              return (
                                <button
                                  key={sec.id}
                                  type="button"
                                  onClick={() => {
                                    if (sec.id <= regStep) {
                                      setRegError(null);
                                      setRegStep(sec.id);
                                    }
                                  }}
                                  className={`px-3 py-2 rounded-xl border text-left text-xs font-bold transition-colors ${
                                    active
                                      ? 'bg-slate-950 border-slate-950 text-amber-300'
                                      : passed
                                        ? 'bg-emerald-50 border-emerald-200 text-emerald-900 cursor-pointer'
                                        : 'bg-slate-50 border-slate-200 text-slate-400 cursor-default'
                                  }`}
                                >
                                  {sec.label}
                                </button>
                              );
                            })}
                          </nav>

                          {regStep === 1 && (
                            <div className="space-y-4">
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                                <div>
                                  <label htmlFor="reg-seller" className="block text-xs font-bold text-slate-800">
                                    Nombre completo del propietario (privado)
                                  </label>
                                  <input
                                    id="reg-seller"
                                    type="text"
                                    required
                                    maxLength={100}
                                    value={sellerName}
                                    onChange={(e) => setSellerName(e.target.value)}
                                    placeholder="Ej. Carlos Pérez"
                                    className="mt-1 w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-xl"
                                  />
                                </div>
                                <div>
                                  <label htmlFor="reg-store" className="block text-xs font-bold text-slate-800">
                                    Nombre comercial de la tienda
                                  </label>
                                  <input
                                    id="reg-store"
                                    type="text"
                                    required
                                    maxLength={100}
                                    value={storeName}
                                    onChange={(e) => setStoreName(e.target.value)}
                                    placeholder="Ej. Bodega La Esquina"
                                    className="mt-1 w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-xl"
                                  />
                                </div>
                              </div>

                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 p-4 rounded-xl bg-slate-50 border border-slate-200">
                                <div>
                                  <label htmlFor="reg-logo" className="block text-xs font-bold text-slate-800">
                                    Logo del comercio <span className="text-red-600">*</span>
                                  </label>
                                  <div className="mt-1.5 flex items-center gap-3">
                                    {regLogoPreview ? (
                                      <img
                                        src={regLogoPreview}
                                        alt="Logo"
                                        className="w-12 h-12 rounded-xl object-cover border border-slate-300 shrink-0"
                                      />
                                    ) : (
                                      <div className="w-12 h-12 rounded-xl bg-white border border-dashed border-slate-300 flex items-center justify-center text-slate-400 shrink-0">
                                        <ImagePlus className="w-5 h-5" />
                                      </div>
                                    )}
                                    <input
                                      id="reg-logo"
                                      type="file"
                                      accept="image/*"
                                      onChange={(e) => handleRegLogoChange(e.target.files?.[0] || null)}
                                      className="w-full text-xs text-slate-600 file:mr-2 file:py-1.5 file:px-3 file:rounded-lg file:border-0 file:bg-amber-100 file:text-amber-950 file:font-semibold"
                                    />
                                  </div>
                                </div>
                                <div>
                                  <label htmlFor="reg-website" className="block text-xs font-bold text-slate-800">
                                    Página web (opcional)
                                  </label>
                                  <input
                                    id="reg-website"
                                    type="url"
                                    maxLength={300}
                                    value={regWebsite}
                                    onChange={(e) => setRegWebsite(e.target.value)}
                                    placeholder="https://mitienda.com"
                                    className="mt-1.5 w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-xl"
                                  />
                                </div>
                              </div>

                              <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-3">
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                                  <div>
                                    <label htmlFor="reg-doctype" className="block text-xs font-bold text-slate-800">
                                      Documento fiscal
                                    </label>
                                    <select
                                      id="reg-doctype"
                                      value={docType}
                                      onChange={(e) => {
                                        setDocType(e.target.value as DocType);
                                        setSeniatResult(null);
                                      }}
                                      className="mt-1 w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-xl"
                                    >
                                      <option value="RIF">RIF de la tienda (Empresa)</option>
                                      <option value="CEDULA">Cédula (Emprendedor sin RIF)</option>
                                    </select>
                                  </div>
                                  <div>
                                    <label htmlFor="reg-docnum" className="block text-xs font-bold text-slate-800">
                                      {docType === 'RIF' ? 'Número de RIF' : 'Número de Cédula'}
                                    </label>
                                    <div className="mt-1 flex gap-2">
                                      <input
                                        id="reg-docnum"
                                        type="text"
                                        required
                                        value={docNumber}
                                        onChange={(e) => {
                                          setDocNumber(e.target.value.toUpperCase());
                                          setSeniatResult(null);
                                        }}
                                        onBlur={() => {
                                          if (!seniatResult) void handleVerifySeniat(false);
                                        }}
                                        placeholder={docType === 'RIF' ? 'J-12345678-9' : 'V-12345678'}
                                        className="w-full px-3 py-2 text-sm font-mono uppercase bg-white border border-slate-300 rounded-xl"
                                      />
                                      <button
                                        type="button"
                                        onClick={() => void handleVerifySeniat(true)}
                                        disabled={checkingSeniat || !docNumber.trim()}
                                        className="px-3 py-2 text-xs font-bold bg-amber-400 hover:bg-amber-300 text-slate-950 rounded-xl disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
                                      >
                                        {checkingSeniat ? '...' : 'Validar formato'}
                                      </button>
                                    </div>
                                  </div>
                                </div>

                                {docType === 'RIF' && (
                                  <div>
                                    <label htmlFor="reg-rep-cedula" className="block text-xs font-bold text-slate-800">
                                      Cédula del representante legal *
                                    </label>
                                    <input
                                      id="reg-rep-cedula"
                                      type="text"
                                      required
                                      aria-required="true"
                                      value={representativeCedula}
                                      onChange={(e) => setRepresentativeCedula(e.target.value.toUpperCase())}
                                      placeholder="V-12345678"
                                      className="mt-1 w-full px-3 py-2 text-sm font-mono uppercase bg-white border border-slate-300 rounded-xl"
                                    />
                                    <p className="text-[11px] text-slate-500 mt-1">
                                      Obligatoria. Identificador personal único vinculado al comercio (distinto del RIF empresarial).
                                    </p>
                                  </div>
                                )}

                                {seniatResult && (
                                  <div
                                    className={`text-xs p-3 rounded-lg border flex items-start gap-2 ${
                                      seniatResult.valid
                                        ? 'bg-amber-50 border-amber-200 text-amber-950'
                                        : 'bg-red-50 border-red-200 text-red-900'
                                    }`}
                                  >
                                    <span>{seniatResult.message}</span>
                                  </div>
                                )}
                              </div>
                            </div>
                          )}

                          {regStep === 2 && (
                            <div className="space-y-4">
                              <VenezuelaMapPicker
                                value={storeLocation}
                                onChange={setStoreLocation}
                                onAddressAnalyzed={(analysis) => {
                                  setRegAddress(analysis.streetAddress);
                                  setRegStreetBadge(`${analysis.streetType} · ${analysis.city}`);
                                }}
                                title="Ubicación del comercio en Venezuela"
                              />

                              <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-2">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <label htmlFor="reg-street-addr" className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
                                    <Sparkles className="w-4 h-4 text-amber-600 shrink-0" />
                                    Dirección comercial visible (Calle / Carrera / Avenida)
                                  </label>
                                  {regStreetBadge && (
                                    <span className="text-[11px] font-semibold text-slate-600">{regStreetBadge}</span>
                                  )}
                                </div>
                                <input
                                  id="reg-street-addr"
                                  type="text"
                                  required
                                  maxLength={300}
                                  value={regAddress}
                                  onChange={(e) => setRegAddress(e.target.value)}
                                  placeholder="Ej. Carrera 19 entre Calles 24 y 25, Barquisimeto"
                                  className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-xl"
                                />
                              </div>

                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                <button
                                  type="button"
                                  onClick={() => setRegDeliveryEnabled(true)}
                                  className={`p-3 rounded-xl border text-left cursor-pointer ${
                                    regDeliveryEnabled
                                      ? 'bg-emerald-50 border-emerald-500 text-emerald-950'
                                      : 'bg-white border-slate-200 text-slate-700'
                                  }`}
                                >
                                  <p className="text-xs font-bold">Delivery habilitado</p>
                                  <p className="text-[11px] opacity-80">Podrás ajustar zonas y tarifas en Configuración.</p>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setRegDeliveryEnabled(false)}
                                  className={`p-3 rounded-xl border text-left cursor-pointer ${
                                    !regDeliveryEnabled
                                      ? 'bg-slate-950 border-slate-950 text-white'
                                      : 'bg-white border-slate-200 text-slate-700'
                                  }`}
                                >
                                  <p className="text-xs font-bold">Sin delivery (solo catálogo)</p>
                                  <p className="text-[11px] opacity-75">Los clientes solo observan y califican (sin compra en línea).</p>
                                </button>
                              </div>
                            </div>
                          )}

                          {regStep === 3 && (
                            <div className="space-y-4">
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                                <div>
                                  <label htmlFor="reg-phone" className="block text-xs font-bold text-slate-800">
                                    Teléfono comercial VE (+58)
                                  </label>
                                  <input
                                    id="reg-phone"
                                    type="tel"
                                    required
                                    value={phone}
                                    onChange={(e) => setPhone(e.target.value)}
                                    placeholder="04121234567"
                                    className="mt-1 w-full px-3.5 py-2.5 text-sm tabular-nums border border-slate-300 rounded-xl"
                                  />
                                </div>
                                <div>
                                  <label htmlFor="reg-email" className="block text-xs font-bold text-slate-800">
                                    Correo electrónico
                                  </label>
                                  <input
                                    id="reg-email"
                                    type="email"
                                    required
                                    value={regEmail}
                                    onChange={(e) => setRegEmail(e.target.value)}
                                    placeholder="tienda@correo.com"
                                    className="mt-1 w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-xl"
                                  />
                                </div>
                              </div>

                              <div className="p-4 rounded-xl border border-amber-200 bg-amber-50/60 space-y-3">
                                <div>
                                  <h4 className="text-xs font-extrabold text-slate-950">
                                    Datos privados para recibir tus transferencias (80% + Delivery)
                                  </h4>
                                  <p className="text-[11px] text-slate-600 mt-0.5">
                                    Nunca comparten con compradores. Jamás pedimos claves ni PIN.
                                  </p>
                                </div>
                                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                                  <div>
                                    <label htmlFor="payout-bank" className="block text-[11px] font-bold text-slate-800">
                                      Banco receptor
                                    </label>
                                    <select
                                      id="payout-bank"
                                      required
                                      value={payoutBank}
                                      onChange={(e) => setPayoutBank(e.target.value)}
                                      className="mt-1 w-full px-2.5 py-2 text-xs border border-slate-300 rounded-xl bg-white"
                                    >
                                      <option value="">Selecciona banco</option>
                                      {VENEZUELAN_BANKS.map((bank) => (
                                        <option key={bank} value={bank}>
                                          {bank}
                                        </option>
                                      ))}
                                    </select>
                                  </div>
                                  <div>
                                    <label htmlFor="payout-phone" className="block text-[11px] font-bold text-slate-800">
                                      Teléfono Pago Móvil
                                    </label>
                                    <input
                                      id="payout-phone"
                                      type="tel"
                                      required
                                      value={payoutPhone}
                                      onChange={(e) => setPayoutPhone(e.target.value)}
                                      placeholder="04121234567"
                                      className="mt-1 w-full px-2.5 py-2 text-xs border border-slate-300 rounded-xl bg-white"
                                    />
                                  </div>
                                  <div>
                                    <label htmlFor="payout-document" className="block text-[11px] font-bold text-slate-800">
                                      Cédula / RIF titular
                                    </label>
                                    <input
                                      id="payout-document"
                                      type="text"
                                      required
                                      maxLength={20}
                                      value={payoutDocument}
                                      onChange={(e) => setPayoutDocument(e.target.value.toUpperCase())}
                                      placeholder="V-12345678"
                                      className="mt-1 w-full px-2.5 py-2 text-xs border border-slate-300 rounded-xl bg-white"
                                    />
                                  </div>
                                </div>
                              </div>

                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                                <div>
                                  <label htmlFor="reg-pass" className="block text-xs font-bold text-slate-800">
                                    Contraseña (mín. 8 caracteres)
                                  </label>
                                  <PasswordInput
                                    id="reg-pass"
                                    required
                                    minLength={8}
                                    autoComplete="new-password"
                                    value={regPassword}
                                    onChange={(e) => setRegPassword(e.target.value)}
                                    placeholder="Mínimo 8 caracteres"
                                    wrapperClassName="relative mt-1"
                                    className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-xl"
                                  />
                                </div>
                                <div>
                                  <label htmlFor="reg-pass2" className="block text-xs font-bold text-slate-800">
                                    Confirmar contraseña
                                  </label>
                                  <PasswordInput
                                    id="reg-pass2"
                                    required
                                    minLength={8}
                                    autoComplete="new-password"
                                    value={regConfirmPassword}
                                    onChange={(e) => setRegConfirmPassword(e.target.value)}
                                    placeholder="Repite tu contraseña"
                                    wrapperClassName="relative mt-1"
                                    className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-xl"
                                  />
                                </div>
                              </div>

                              <div>
                                <label htmlFor="reg-desc" className="block text-xs font-bold text-slate-800">
                                  Descripción breve del comercio
                                </label>
                                <textarea
                                  id="reg-desc"
                                  required
                                  rows={2}
                                  maxLength={500}
                                  value={description}
                                  onChange={(e) => setDescription(e.target.value)}
                                  placeholder="¿Qué productos ofreces en Venezuela?"
                                  className="mt-1 w-full px-3.5 py-2 text-sm border border-slate-300 rounded-xl"
                                />
                              </div>
                            </div>
                          )}

                          {regStep === 4 && (
                            <div className="space-y-4">
                              <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-3">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <h4 className="font-display text-sm font-bold text-slate-950 flex items-center gap-2">
                                    <FileText className="w-4 h-4 text-amber-700" />
                                    Términos y Condiciones de AlExpressVE
                                  </h4>
                                  <button
                                    type="button"
                                    onClick={() => setShowTermsModal(true)}
                                    className="text-xs font-bold text-amber-800 hover:underline cursor-pointer"
                                  >
                                    Ver documento ampliado
                                  </button>
                                </div>
                                <div className="p-3 rounded-xl bg-white border border-slate-200">
                                  <TermsDocument compact audience="seller" />
                                </div>
                              </div>

                              <label className="flex items-start gap-2.5 text-xs text-slate-700 cursor-pointer p-3 rounded-xl bg-white border border-slate-200">
                                <input
                                  type="checkbox"
                                  checked={acceptedTerms}
                                  onChange={(e) => setAcceptedTerms(e.target.checked)}
                                  className="mt-0.5 h-4 w-4 rounded border-slate-300 text-amber-500"
                                />
                                <span className="font-semibold">
                                  Confirmo que mi comercio opera en Venezuela y acepto los Términos y Condiciones (20% comisión solo en productos, 0% en delivery, y toma obligatoria de foto o video en el paso final para confirmar cada entrega por delivery y enviarlo a Administración).
                                </span>
                              </label>

                              <TurnstileCaptcha
                                action="signup_merchant"
                                token={regCaptchaToken}
                                onTokenChange={setRegCaptchaToken}
                                resetNonce={regCaptchaReset}
                              />
                            </div>
                          )}

                          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-200">
                            {regStep > 1 ? (
                              <button
                                type="button"
                                disabled={regLoading}
                                onClick={() => {
                                  setRegError(null);
                                  setRegStep((prev) => (prev > 1 ? ((prev - 1) as 1 | 2 | 3 | 4) : 1));
                                }}
                                className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-bold cursor-pointer"
                              >
                                <ArrowLeft className="w-3.5 h-3.5" />
                                Anterior
                              </button>
                            ) : (
                              <span className="text-xs text-slate-500 font-medium">Paso {regStep} de 4</span>
                            )}

                            {regStep < 4 ? (
                              <button
                                type="button"
                                disabled={checkingSeniat}
                                onClick={() => void handleNextSection()}
                                className="inline-flex items-center gap-2 px-5 py-2.5 aev-btn-dark text-xs ml-auto"
                              >
                                {checkingSeniat ? 'Validando...' : 'Siguiente sección'}
                                <ArrowRight className="w-3.5 h-3.5" />
                              </button>
                            ) : (
                              <button
                                type="submit"
                                disabled={regLoading || !regCaptchaToken}
                                className="inline-flex items-center justify-center gap-2 px-5 py-3 aev-btn-primary text-sm ml-auto disabled:opacity-60"
                              >
                                {regLoading && <Loader2 className="w-4 h-4 animate-spin" />}
                                {regLoading ? 'Registrando tienda...' : 'Continuar y verificar correo'}
                              </button>
                            )}
                          </div>
                        </form>
                      )}
                    </motion.div>
                  )}
                </AnimatePresence>

                <div className="pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
                  <span>AlExpressVE · Comercio exclusivo para Venezuela</span>
                  <button
                    type="button"
                    onClick={() => setShowTermsModal(true)}
                    className="font-semibold text-slate-700 hover:text-amber-800 underline cursor-pointer"
                  >
                    Términos y Condiciones
                  </button>
                </div>
              </div>
            </div>
          </div>
        </main>
        <TermsModal open={showTermsModal} onClose={() => setShowTermsModal(false)} audience="seller" />
      </div>
    </MotionConfig>
  );
};
