import React, { useEffect, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import { Html5Qrcode } from 'html5-qrcode';
import { AnimatePresence, MotionConfig, motion } from 'motion/react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  BadgeCheck,
  CheckCircle2,
  Eye,
  EyeOff,
  FileText,
  Globe2,
  ImagePlus,
  KeyRound,
  Loader2,
  Lock,
  MailCheck,
  MapPin,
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
  completeGoogleMerchantRegistration,
  listActivePublicStores,
  loginMerchant,
  logoutFirebase,
  normalizePhoneVE,
  redeemSecretKeyLogin,
  registerMerchant,
  sendEmailOtp,
  sendResetPassword,
  startGoogleAuthFlow,
  validateBeforeOtp,
  verifySeniat,
} from '../lib/api';
import { detectDeviceContext } from '../lib/device';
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
import { VenezuelaMapPicker } from './VenezuelaMapPicker';

interface AuthPortalProps {
  exchangeRate: ExchangeRateInfo | null;
  geoStatus: GeoCheckResult | null;
  pendingGoogleUser?: User | null;
  onOpenPublicStore?: (slug: string) => void;
  onAuthenticated: (merchant: MerchantAccount) => void;
}

export const AuthPortal: React.FC<AuthPortalProps> = ({
  exchangeRate,
  geoStatus,
  pendingGoogleUser,
  onOpenPublicStore,
  onAuthenticated,
}) => {
  const device = detectDeviceContext();
  // Los apartados inician ocultos; al presionar uno aparece y desaparece el anterior
  const [activeTab, setActiveTab] = useState<'login' | 'register' | 'explore' | null>(null);

  // Public directory state (guest / non-AI-Studio visitors on phone or PC)
  const [publicStores, setPublicStores] = useState<PublicStoreDirectoryItem[]>([]);
  const [loadingStores, setLoadingStores] = useState(false);
  const [storeSearch, setStoreSearch] = useState('');
  const [directSlugInput, setDirectSlugInput] = useState('');

  // Sub-modo dentro de Crear tienda: formulario por secciones, paso OTP 6 dígitos o "Completa tu comercio" con Google
  const [regMode, setRegMode] = useState<'form' | 'otp' | 'google_complete'>('form');
  const [regStep, setRegStep] = useState<1 | 2 | 3 | 4>(1);

  // Registration state
  const [sellerName, setSellerName] = useState('');
  const [storeName, setStoreName] = useState('');
  const [docType, setDocType] = useState<DocType>('RIF');
  const [docNumber, setDocNumber] = useState('');
  const [seniatResult, setSeniatResult] = useState<SeniatVerificationResult | null>(null);
  const [checkingSeniat, setCheckingSeniat] = useState(false);
  const [regLogoFile, setRegLogoFile] = useState<File | null>(null);
  const [regLogoPreview, setRegLogoPreview] = useState<string>('');
  const [regWebsite, setRegWebsite] = useState('');
  const [storeLocation, setStoreLocation] = useState<StoreLocation | null>(null);
  const [regAddress, setRegAddress] = useState('');
  const [regStreetBadge, setRegStreetBadge] = useState('');
  const [regDeliveryEnabled, setRegDeliveryEnabled] = useState(false);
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
  const [showAuthExistingShortcuts, setShowAuthExistingShortcuts] = useState(false);
  const [showOpenTabHint, setShowOpenTabHint] = useState(false);

  // OTP state (EmailJS 6 dígitos)
  const [expectedOtp, setExpectedOtp] = useState('');
  const [otpInput, setOtpInput] = useState('');
  const [otpVerifiedSeniat, setOtpVerifiedSeniat] = useState<SeniatVerificationResult | null>(null);
  const [otpStatus, setOtpStatus] = useState<string | null>(null);

  // Google "Completa tu comercio" state
  const [googleEmail, setGoogleEmail] = useState('');
  const [googleMessage, setGoogleMessage] = useState<string | null>(null);

  // Login state
  const [loginEmail, setLoginEmail] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [showLoginPassword, setShowLoginPassword] = useState(false);
  const [loginLoading, setLoginLoading] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);
  const [loginSuccess, setLoginSuccess] = useState<string | null>(null);

  // Android / Móvil Secret Key + QR Scanner state
  const [showMobilePair, setShowMobilePair] = useState(false);
  const [secretKeyInput, setSecretKeyInput] = useState('');
  const [qrScanning, setQrScanning] = useState(false);
  const [mobilePairMsg, setMobilePairMsg] = useState<{ type: 'error' | 'info' | 'success'; text: string } | null>(
    null
  );
  const qrScannerRef = useRef<Html5Qrcode | null>(null);
  const seniatReqIdRef = useRef(0);
  const regLogoUrlRef = useRef<string | null>(null);

  useEffect(() => {
    if (pendingGoogleUser) {
      setGoogleEmail(pendingGoogleUser.email || '');
      if (!sellerName && pendingGoogleUser.displayName) {
        setSellerName(pendingGoogleUser.displayName);
      }
      if (!regLogoFile && !regLogoPreview && pendingGoogleUser.photoURL) {
        setRegLogoPreview(pendingGoogleUser.photoURL);
      }
      setGoogleMessage(
        'Cuenta de Google validada sin OTP. Completa las 4 secciones (incluyendo foto de perfil, calle/avenida IA, delivery y términos).'
      );
      setActiveTab('register');
      setRegMode('google_complete');
      setRegStep(1);
    }
  }, [pendingGoogleUser]);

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
        qrScannerRef.current.stop().catch(() => undefined);
        qrScannerRef.current = null;
      }
      if (regLogoUrlRef.current) {
        URL.revokeObjectURL(regLogoUrlRef.current);
      }
    };
  }, []);

  const stopQrScanner = async () => {
    if (qrScannerRef.current) {
      try {
        await qrScannerRef.current.stop();
      } catch {
        // ignore stop failure
      }
      qrScannerRef.current = null;
    }
    setQrScanning(false);
  };

  const openSection = (target: 'login' | 'register' | 'explore') => {
    setRegError(null);
    setLoginError(null);
    setShowAuthExistingShortcuts(false);
    setShowOpenTabHint(false);
    void stopQrScanner();
    setActiveTab(target);
  };

  const toggleSection = (target: 'login' | 'register' | 'explore') => {
    setRegError(null);
    setLoginError(null);
    setShowAuthExistingShortcuts(false);
    setShowOpenTabHint(false);
    void stopQrScanner();
    setActiveTab((prev) => (prev === target ? null : target));
  };

  const handleVerifySeniat = async (force = false) => {
    const trimmed = docNumber.trim();
    if (!trimmed) {
      seniatReqIdRef.current += 1;
      setSeniatResult(null);
      return;
    }
    if (!force && checkingSeniat) {
      return;
    }
    const reqId = ++seniatReqIdRef.current;
    setCheckingSeniat(true);
    setRegError(null);
    try {
      const result = await verifySeniat(docType, trimmed);
      if (reqId === seniatReqIdRef.current) {
        setSeniatResult(result);
      }
    } catch (err) {
      if (reqId === seniatReqIdRef.current) {
        setRegError(err instanceof Error ? err.message : 'No se pudo consultar el SENIAT.');
      }
    } finally {
      if (reqId === seniatReqIdRef.current) {
        setCheckingSeniat(false);
      }
    }
  };

  const handleRegLogoChange = (file: File | null) => {
    if (regLogoUrlRef.current) {
      URL.revokeObjectURL(regLogoUrlRef.current);
      regLogoUrlRef.current = null;
    }
    setRegLogoFile(file);
    if (file) {
      const url = URL.createObjectURL(file);
      regLogoUrlRef.current = url;
      setRegLogoPreview(url);
    } else {
      setRegLogoPreview('');
    }
  };

  const handleNextSection = async () => {
    setRegError(null);
    if (regStep === 1) {
      if (sellerName.trim().length < 2) {
        setRegError('Introduce el nombre completo del vendedor (mínimo 2 caracteres).');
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
          setRegError(err instanceof Error ? err.message : 'No se pudo consultar el SENIAT.');
          setCheckingSeniat(false);
          return;
        }
        setCheckingSeniat(false);
      }
      if (!currentSeniat.valid) {
        setRegError(currentSeniat.message);
        return;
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
        setRegError(
          'Verifica la dirección en Calle, Carrera o Avenida (la IA la genera al tocar el mapa, y puedes ajustarla).'
        );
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
        setRegError('Completa banco, teléfono de pago y cédula del titular.');
        return;
      }
      if (regMode === 'form' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(regEmail.trim().toLowerCase())) {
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
    const res = await registerMerchant({
      sellerName,
      storeName,
      docType,
      docNumber,
      phone,
      payoutBank,
      payoutPhone,
      payoutDocument,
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
    });

    setSellerName('');
    setStoreName('');
    setDocNumber('');
    setSeniatResult(null);
    handleRegLogoChange(null);
    setRegWebsite('');
    setStoreLocation(null);
    setRegAddress('');
    setRegStreetBadge('');
    setRegDeliveryEnabled(false);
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
    setShowAuthExistingShortcuts(false);

    setLoginEmail(res.email);
    setLoginPassword('');
    setLoginError(null);
    setLoginSuccess(
      `Tienda "${res.storeName}" registrada en Venezuela (${res.seniat.message}). Inicia sesión para acceder a tu panel.`
    );
    setActiveTab('login');
  };

  const handleRegisterSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setRegError(null);
    setShowAuthExistingShortcuts(false);

    if (!regLogoFile && !regLogoPreview.trim()) {
      setRegError('La foto de perfil del comercio es obligatoria.');
      setRegStep(1);
      return;
    }
    if (!storeLocation) {
      setRegError(
        'Debes marcar la ubicación de tu tienda en el mapa de Venezuela (usa "Ubicarme" o haz clic sobre el mapa).'
      );
      setRegStep(2);
      return;
    }
    if (regAddress.trim().length < 4) {
      setRegError('Indica la calle, carrera o avenida para mostrar a tus clientes.');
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

    setRegLoading(true);
    try {
      const geoCheck = await checkVenezuelaGeo({
        lat: storeLocation.lat,
        lng: storeLocation.lng,
      });
      if (!geoCheck.allowed) {
        throw new Error(geoCheck.message);
      }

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
      });

      if (otpRes.sentViaEmailJs) {
        setExpectedOtp(otpRes.otp);
        setOtpInput('');
        setOtpStatus(
          `Enviamos un código de 6 dígitos a ${pre.cleanEmail}. Revisa tu bandeja o spam.`
        );
        setRegMode('otp');
      } else {
        await finalizeEmailRegistration(pre.seniat);
      }
    } catch (err) {
      const e2 = err as Error & { seniat?: SeniatVerificationResult; code?: string };
      if (e2.seniat) setSeniatResult(e2.seniat);
      if (e2.code === 'AUTH_EXISTING_DIFFERENT_CREDS') {
        setShowAuthExistingShortcuts(true);
      }
      setRegError(e2.message || 'No se pudo completar el registro.');
    } finally {
      setRegLoading(false);
    }
  };

  const handleVerifyOtpAndRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setRegError(null);
    const cleanOtp = otpInput.trim();
    if (!/^\d{6}$/.test(cleanOtp) || cleanOtp !== expectedOtp) {
      setRegError('Código incorrecto. Verifica los 6 dígitos enviados a tu correo.');
      return;
    }
    setRegLoading(true);
    try {
      await finalizeEmailRegistration(otpVerifiedSeniat);
    } catch (err) {
      const e2 = err as Error & { seniat?: SeniatVerificationResult; code?: string };
      if (e2.seniat) setSeniatResult(e2.seniat);
      if (e2.code === 'AUTH_EXISTING_DIFFERENT_CREDS') {
        setShowAuthExistingShortcuts(true);
        setRegMode('form');
      }
      setRegError(e2.message || 'No se pudo finalizar el registro.');
    } finally {
      setRegLoading(false);
    }
  };

  const handleResendOtp = async () => {
    setRegError(null);
    setRegLoading(true);
    try {
      const otpRes = await sendEmailOtp({
        storeName: storeName.trim(),
        email: regEmail.trim().toLowerCase(),
        description: description.trim(),
      });
      if (otpRes.sentViaEmailJs) {
        setExpectedOtp(otpRes.otp);
        setOtpStatus(`Nuevo código enviado a ${regEmail.trim().toLowerCase()}.`);
      } else {
        await finalizeEmailRegistration(otpVerifiedSeniat);
      }
    } catch (err) {
      setRegError(err instanceof Error ? err.message : 'No se pudo reenviar el código.');
    } finally {
      setRegLoading(false);
    }
  };

  const handleGoogleAuth = async (origin: 'login' | 'register') => {
    setLoginError(null);
    setRegError(null);
    setLoginSuccess(null);
    setShowAuthExistingShortcuts(false);
    if (origin === 'login') setLoginLoading(true);
    else setRegLoading(true);

    try {
      const res = await startGoogleAuthFlow(device.deviceName);
      if (res.status === 'redirecting') {
        return;
      }
      if (res.status === 'authenticated') {
        onAuthenticated(res.merchant);
        return;
      }

      setGoogleEmail(res.user.email || '');
      if (!sellerName && res.user.displayName) setSellerName(res.user.displayName);
      if (!regLogoFile && !regLogoPreview && res.user.photoURL) {
        setRegLogoPreview(res.user.photoURL);
      }
      setGoogleMessage(
        'Cuenta de Google validada sin OTP. Completa las 4 secciones (incluyendo foto de perfil, calle/avenida IA, delivery y términos).'
      );
      setActiveTab('register');
      setRegMode('google_complete');
      setRegStep(1);
    } catch (err) {
      const e2 = err as Error & { code?: string };
      const msg = e2.message || 'No se pudo conectar con Google.';
      if (
        e2.code === 'auth/popup-blocked' ||
        e2.code === 'auth/popup-closed-by-user' ||
        e2.code === 'auth/cancelled-popup-request'
      ) {
        setShowOpenTabHint(true);
      }
      if (origin === 'login') setLoginError(msg);
      else setRegError(msg);
    } finally {
      setLoginLoading(false);
      setRegLoading(false);
    }
  };

  const handleCompleteGoogleRegistration = async (e: React.FormEvent) => {
    e.preventDefault();
    setRegError(null);
    if (!payoutBank.trim() || !normalizePhoneVE(payoutPhone) || payoutDocument.trim().length < 5) {
      setRegError('Completa banco, teléfono de pago y cédula del titular.');
      setRegStep(3);
      return;
    }
    if (!regLogoFile && !regLogoPreview.trim()) {
      setRegError('La foto de perfil o logo del comercio es obligatoria.');
      setRegStep(1);
      return;
    }
    if (!storeLocation) {
      setRegError('Marca la ubicación de tu comercio en el mapa de Venezuela.');
      setRegStep(2);
      return;
    }
    if (regAddress.trim().length < 4) {
      setRegError('Indica la calle, carrera o avenida de tu comercio para tus clientes.');
      setRegStep(2);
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

    setRegLoading(true);
    try {
      const geoCheck = await checkVenezuelaGeo({
        lat: storeLocation.lat,
        lng: storeLocation.lng,
      });
      if (!geoCheck.allowed) {
        throw new Error(geoCheck.message);
      }

      const res = await completeGoogleMerchantRegistration({
        sellerName,
        storeName,
        docType,
        docNumber,
        phone,
        payoutBank,
        payoutPhone,
        payoutDocument,
        password: regPassword,
        description,
        website: regWebsite,
        address: regAddress,
        deliveryEnabled: regDeliveryEnabled,
        location: storeLocation,
        logoFile: regLogoFile,
        logoUrl: regLogoPreview && !regLogoPreview.startsWith('blob:') ? regLogoPreview : '',
        deviceName: device.deviceName,
      });
      if (res.photoWarning) {
        setGoogleMessage(res.photoWarning);
      }
      onAuthenticated(res.merchant);
    } catch (err) {
      const e2 = err as Error & { seniat?: SeniatVerificationResult };
      if (e2.seniat) setSeniatResult(e2.seniat);
      setRegError(e2.message || 'No se pudo completar el comercio con Google.');
    } finally {
      setRegLoading(false);
    }
  };

  const handleCancelGoogleRegistration = async () => {
    await logoutFirebase().catch(() => undefined);
    setRegMode('form');
    setRegStep(1);
    setGoogleMessage(null);
    handleRegLogoChange(null);
    setRegError(null);
  };

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError(null);
    setLoginSuccess(null);
    setLoginLoading(true);

    try {
      const res = await loginMerchant({
        email: loginEmail,
        password: loginPassword,
        deviceName: device.deviceName,
      });
      if (res.status === 'authenticated') {
        onAuthenticated(res.merchant);
        return;
      }

      setGoogleEmail(res.user.email || loginEmail);
      setGoogleMessage(
        'Tu cuenta de Firebase Auth ya está autenticada. Completa los datos de tu tienda para activarla en AlExpressVE.'
      );
      setActiveTab('register');
      setRegMode('google_complete');
    } catch (err) {
      setLoginError(err instanceof Error ? err.message : 'No se pudo iniciar sesión.');
    } finally {
      setLoginLoading(false);
    }
  };

  const handleSecretKeyRedeem = async (rawKey: string) => {
    setMobilePairMsg({ type: 'info', text: 'Validando Secret Key en Firebase Functions...' });
    setLoginLoading(true);
    try {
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
    window.setTimeout(async () => {
      try {
        const scanner = new Html5Qrcode('lector-qr-alexpress');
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
        setQrScanning(false);
        setMobilePairMsg({
          type: 'error',
          text: 'No se pudo abrir la cámara. Permite el acceso a la cámara o pega tu Secret Key manualmente.',
        });
      }
    }, 60);
  };

  const handleResetPassword = async () => {
    setLoginError(null);
    setLoginSuccess(null);
    if (!loginEmail.trim()) {
      setLoginError('Escribe tu correo electrónico arriba y luego presiona "¿Olvidaste tu contraseña?".');
      return;
    }
    try {
      await sendResetPassword(loginEmail);
      setLoginSuccess('Si el correo está registrado, recibirás un enlace para restablecer tu contraseña.');
    } catch (err) {
      setLoginError(err instanceof Error ? err.message : 'No se pudo enviar el correo.');
    }
  };

  return (
    <MotionConfig reducedMotion="user">
      <div className="min-h-screen bg-slate-50 flex flex-col">
        {/* Top Bar Contract: 3 zones */}
        <header className="bg-slate-950 text-white border-b border-slate-800 px-6 lg:px-10 py-3.5 sticky top-0 z-30">
          <div className="max-w-7xl mx-auto flex items-center justify-between gap-6">
            <a
              href="#acceso"
              className="flex items-center gap-3 font-display text-xl font-extrabold tracking-tight text-white whitespace-nowrap shrink-0"
            >
              <img
                src="./assets/aistudio/favicon_36039323.jpeg"
                alt="AlExpress Logo"
                className="w-9 h-9 rounded-lg object-cover border border-slate-700"
              />
              <span>
                AlExpress<span className="text-rose-500">VE</span>
              </span>
            </a>

            <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-300">
              <span className="text-amber-300 font-semibold whitespace-nowrap shrink-0">
                Solo Venezuela (VE)
              </span>
              <a href="#beneficios" className="hover:text-white transition-colors whitespace-nowrap shrink-0">
                Validación SENIAT
              </a>
              <a href="#catalogo" className="hover:text-white transition-colors whitespace-nowrap shrink-0">
                Catálogo Google
              </a>
              {exchangeRate && exchangeRate.rate > 0 && (
                <span
                  className="text-emerald-300 font-mono text-xs tabular-nums whitespace-nowrap shrink-0"
                  title={`Última actualización: ${new Date(exchangeRate.updatedAt).toLocaleTimeString('es-VE')}`}
                >
                  BCV {exchangeRate.rate.toLocaleString('es-VE', { maximumFractionDigits: 2 })} VES/USD ·{' '}
                  {new Date(exchangeRate.updatedAt).toLocaleTimeString('es-VE', {
                    hour: '2-digit',
                    minute: '2-digit',
                    second: '2-digit',
                  })}
                </span>
              )}
            </nav>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => openSection('explore')}
                className="hidden sm:inline-flex px-3 py-2 text-xs font-bold text-emerald-300 border border-emerald-700/60 hover:bg-slate-900 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                Ver tiendas
              </button>
              <button
                type="button"
                onClick={() => openSection('register')}
                className="px-3 py-2 text-xs font-bold text-slate-200 border border-slate-700 hover:bg-slate-900 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                Crear tienda
              </button>
              <button
                type="button"
                onClick={() => openSection('login')}
                className="px-3.5 py-2 text-xs sm:text-sm font-bold text-white bg-rose-600 rounded-lg hover:bg-rose-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                Iniciar sesión
              </button>
            </div>
          </div>
        </header>

        <main id="acceso" className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-10 py-8 lg:py-12">
          {geoStatus && geoStatus.countryCode && geoStatus.countryCode !== 'VE' && (
            <div className="mb-6 p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-950 text-xs sm:text-sm flex items-start gap-2.5">
              <Globe2 className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
              <span>{geoStatus.message}</span>
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-10 items-start">
            {/* Left Showcase Column */}
            <div className="lg:col-span-5 space-y-6">
              <section className="rounded-3xl bg-slate-950 text-white p-6 sm:p-7 shadow-xl border border-slate-800 space-y-6 relative overflow-hidden">
                <div className="flex items-center gap-4">
                  <img
                    src="./assets/aistudio/favicon_36039323.jpeg"
                    alt="AlExpress Hasta donde estés"
                    className="w-16 h-16 rounded-2xl object-cover border border-slate-700 shadow-md shrink-0"
                  />
                  <div>
                    <p className="text-xs font-semibold text-rose-400">
                      Portal Oficial de Comercios · Venezuela
                    </p>
                    <p className="font-display text-xl font-extrabold text-white tracking-tight">
                      AlExpress<span className="text-rose-500">VE</span>
                    </p>
                    <p className="text-xs text-slate-400 mt-0.5">{device.platformLabel}</p>
                  </div>
                </div>

                <div className="space-y-3">
                  <h1
                    className="font-display text-2xl sm:text-3xl font-extrabold tracking-tight text-white leading-tight"
                    style={{ textWrap: 'balance' }}
                  >
                    Vende en línea en toda Venezuela
                  </h1>
                  <p className="text-sm text-slate-300 leading-relaxed">
                    Verifica tu RIF o Cédula en el SENIAT, ubica tu local en Google Maps, cobra con tasa BCV en tiempo real y comparte tu tienda pública en línea.
                  </p>
                </div>

                {exchangeRate && exchangeRate.rate > 0 && (
                  <div className="grid grid-cols-2 gap-3 pt-2">
                    <div className="p-3.5 rounded-2xl bg-slate-900 border border-slate-800">
                      <p className="text-[11px] font-medium text-slate-400">
                        Tasa BCV en vivo ({exchangeRate.source})
                      </p>
                      <p className="mt-1 font-mono text-lg font-extrabold text-emerald-400 tabular-nums">
                        {exchangeRate.rate.toLocaleString('es-VE', { maximumFractionDigits: 2 })} VES
                      </p>
                      <p className="mt-0.5 text-[10px] font-mono text-slate-400 tabular-nums">
                        Act.{' '}
                        {new Date(exchangeRate.updatedAt).toLocaleTimeString('es-VE', {
                          hour: '2-digit',
                          minute: '2-digit',
                          second: '2-digit',
                        })}
                      </p>
                    </div>
                    <div className="p-3.5 rounded-2xl bg-slate-900 border border-slate-800">
                      <p className="text-[11px] font-medium text-slate-400">Territorio activo</p>
                      <p className="mt-1 font-display text-lg font-extrabold text-white">
                        Venezuela VE
                      </p>
                    </div>
                  </div>
                )}
              </section>

              <div id="beneficios" className="bg-white border border-slate-200 rounded-2xl p-6 space-y-5 shadow-xs">
                <div className="flex items-start gap-3.5">
                  <span className="w-9 h-9 rounded-xl bg-rose-50 border border-rose-100 flex items-center justify-center shrink-0">
                    <ShieldCheck className="w-5 h-5 text-rose-600" />
                  </span>
                  <div>
                    <h2 className="text-sm font-bold text-slate-900">Verificación SENIAT + OTP por correo</h2>
                    <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                      Validamos tu RIF o Cédula en el SENIAT y protegemos el registro con verificación por correo o cuenta Google.
                    </p>
                  </div>
                </div>

                <div className="flex items-start gap-3.5">
                  <span className="w-9 h-9 rounded-xl bg-sky-50 border border-sky-100 flex items-center justify-center shrink-0">
                    <MapPin className="w-5 h-5 text-sky-600" />
                  </span>
                  <div>
                    <h2 className="text-sm font-bold text-slate-900">Mapa interactivo + Ubicarme</h2>
                    <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                      Marca tu negocio en Google Maps dentro de Venezuela o usa el botón de geolocalización con permiso del navegador.
                    </p>
                  </div>
                </div>

                <div id="catalogo" className="flex items-start gap-3.5">
                  <span className="w-9 h-9 rounded-xl bg-emerald-50 border border-emerald-100 flex items-center justify-center shrink-0">
                    <Store className="w-5 h-5 text-emerald-600" />
                  </span>
                  <div>
                    <h2 className="text-sm font-bold text-slate-900">Reglas claras de catálogo + Cloudinary</h2>
                    <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                      Comercios con RIF suben fotos propias a Cloudinary. Comercios con Cédula eligen entre 7 opciones reales de Google.
                    </p>
                  </div>
                </div>

                <div className="flex items-start gap-3.5">
                  <span className="w-9 h-9 rounded-xl bg-slate-100 border border-slate-200 flex items-center justify-center shrink-0">
                    <Lock className="w-5 h-5 text-slate-700" />
                  </span>
                  <div>
                    <h2 className="text-sm font-bold text-slate-900">Privacidad del vendedor</h2>
                    <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                      Tu nombre personal permanece interno; los compradores solo ven el nombre comercial y catálogo público de tu tienda.
                    </p>
                  </div>
                </div>
              </div>
            </div>

            {/* Right Auth Column: Apartados ocultos hasta que se presiona uno */}
            <div className="lg:col-span-7 space-y-4">
              <div className="bg-white border border-slate-200 rounded-3xl p-6 sm:p-7 shadow-sm space-y-5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h2 className="font-display text-xl sm:text-2xl font-extrabold text-slate-950">
                      Comienza en AlExpressVE
                    </h2>
                    <p className="text-sm text-slate-600 mt-1">
                      Disponible en teléfonos y computadoras. Presiona un apartado para desplegarlo.
                    </p>
                  </div>
                </div>

                {/* Section selector cards */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <button
                    type="button"
                    onClick={() => toggleSection('explore')}
                    className={`p-4 rounded-2xl border text-left transition-all flex items-center justify-between gap-2.5 cursor-pointer ${
                      activeTab === 'explore'
                        ? 'bg-emerald-600 text-white border-emerald-600 shadow-md'
                        : 'bg-slate-50 text-slate-900 border-slate-200 hover:bg-white hover:border-emerald-300'
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <span
                        className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                          activeTab === 'explore'
                            ? 'bg-white/20 text-white'
                            : 'bg-emerald-50 text-emerald-600 border border-emerald-100'
                        }`}
                      >
                        <ShoppingBag className="w-5 h-5" />
                      </span>
                      <div className="min-w-0">
                        <p className="font-bold text-sm">Explorar tiendas</p>
                        <p
                          className={`text-xs truncate ${
                            activeTab === 'explore' ? 'text-emerald-100' : 'text-slate-500'
                          }`}
                        >
                          Comprar sin cuenta
                        </p>
                      </div>
                    </div>
                    <ArrowRight className="w-4 h-4 shrink-0" />
                  </button>

                  <button
                    type="button"
                    onClick={() => toggleSection('register')}
                    className={`p-4 rounded-2xl border text-left transition-all flex items-center justify-between gap-2.5 cursor-pointer ${
                      activeTab === 'register'
                        ? 'bg-rose-600 text-white border-rose-600 shadow-md'
                        : 'bg-slate-50 text-slate-900 border-slate-200 hover:bg-white hover:border-rose-300'
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <span
                        className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                          activeTab === 'register'
                            ? 'bg-white/20 text-white'
                            : 'bg-rose-50 text-rose-600 border border-rose-100'
                        }`}
                      >
                        <UserPlus className="w-5 h-5" />
                      </span>
                      <div className="min-w-0">
                        <p className="font-bold text-sm">Crear tienda</p>
                        <p
                          className={`text-xs truncate ${
                            activeTab === 'register' ? 'text-rose-100' : 'text-slate-500'
                          }`}
                        >
                          RIF o Cédula + Mapa VE
                        </p>
                      </div>
                    </div>
                    <ArrowRight className="w-4 h-4 shrink-0" />
                  </button>

                  <button
                    type="button"
                    onClick={() => toggleSection('login')}
                    className={`p-4 rounded-2xl border text-left transition-all flex items-center justify-between gap-2.5 cursor-pointer ${
                      activeTab === 'login'
                        ? 'bg-slate-950 text-white border-slate-950 shadow-md'
                        : 'bg-slate-50 text-slate-900 border-slate-200 hover:bg-white hover:border-slate-400'
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <span
                        className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                          activeTab === 'login'
                            ? 'bg-white/15 text-white'
                            : 'bg-white text-slate-900 border border-slate-200'
                        }`}
                      >
                        <Smartphone className="w-5 h-5" />
                      </span>
                      <div className="min-w-0">
                        <p className="font-bold text-sm">Iniciar sesión</p>
                        <p
                          className={`text-xs truncate ${
                            activeTab === 'login' ? 'text-slate-300' : 'text-slate-500'
                          }`}
                        >
                          Panel comercial
                        </p>
                      </div>
                    </div>
                    <ArrowRight className="w-4 h-4 shrink-0" />
                  </button>
                </div>

                {activeTab === null && (
                  <div className="py-8 px-5 rounded-2xl bg-slate-50 border border-dashed border-slate-300 text-center space-y-2">
                    <p className="font-display text-sm font-bold text-slate-800">
                      Acceso abierto para cualquier usuario en teléfono o PC
                    </p>
                    <p className="text-xs text-slate-500 max-w-md mx-auto">
                      Elige &quot;Explorar tiendas&quot; para comprar sin crear cuenta, &quot;Crear tienda&quot; para registrar un comercio o &quot;Iniciar sesión&quot; si ya tienes cuenta.
                    </p>
                  </div>
                )}

                {device.isInAppBrowser && activeTab && activeTab !== 'explore' && (
                  <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-950 text-xs flex items-start gap-2.5">
                    <Smartphone className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                    <span>
                      Abriste AlExpressVE desde un navegador interno (WhatsApp/Instagram). Puedes entrar al instante con <strong>Correo y contraseña</strong>, o tocar el menú <strong>⋮ → Abrir en Chrome / Safari</strong> para usar Google Sign-In, cámara y GPS sin restricciones.
                    </span>
                  </div>
                )}

                <AnimatePresence mode="wait">
                  {/* APARTADO: EXPLORAR TIENDAS (Cualquier comprador/usuario sin cuenta ni AI Studio) */}
                  {activeTab === 'explore' && (
                    <motion.div
                      key="explore-panel"
                      initial={{ opacity: 0, y: 8 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: -6 }}
                      transition={{ duration: 0.18 }}
                      className="pt-5 border-t border-slate-200 space-y-4"
                    >
                      <div>
                        <h3 className="font-display text-xl font-bold text-slate-950">
                          Tiendas activas en Venezuela
                        </h3>
                        <p className="text-sm text-slate-600 mt-1">
                          Entra directamente a cualquier tienda desde tu teléfono o PC sin necesitar cuenta ni registro previo.
                        </p>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div className="relative">
                          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                          <input
                            type="text"
                            value={storeSearch}
                            onChange={(e) => setStoreSearch(e.target.value)}
                            placeholder="Buscar tienda, ciudad o descripción..."
                            className="w-full pl-9 pr-3.5 py-2.5 text-xs sm:text-sm border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-600"
                          />
                        </div>

                        <form
                          onSubmit={(e) => {
                            e.preventDefault();
                            const raw = directSlugInput.trim();
                            if (!raw || !onOpenPublicStore) return;
                            let extractedSlug = raw;
                            try {
                              if (raw.includes('tienda=')) {
                                const urlObj = new URL(raw.startsWith('http') ? raw : `https://example.com/${raw}`);
                                extractedSlug = urlObj.searchParams.get('tienda') || raw;
                              }
                            } catch {
                              // keep raw slug
                            }
                            onOpenPublicStore(extractedSlug.trim().toLowerCase());
                          }}
                          className="flex gap-2"
                        >
                          <input
                            type="text"
                            value={directSlugInput}
                            onChange={(e) => setDirectSlugInput(e.target.value)}
                            placeholder="O pega el enlace / código (?tienda=...)"
                            className="flex-1 min-w-0 px-3 py-2.5 text-xs sm:text-sm border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-600"
                          />
                          <button
                            type="submit"
                            disabled={!directSlugInput.trim()}
                            className="px-3.5 py-2.5 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-bold rounded-xl whitespace-nowrap cursor-pointer"
                          >
                            Entrar
                          </button>
                        </form>
                      </div>

                      {loadingStores ? (
                        <div className="py-10 flex items-center justify-center gap-2 text-xs text-slate-500">
                          <Loader2 className="w-4 h-4 animate-spin text-emerald-600" />
                          <span>Cargando comercios de Venezuela...</span>
                        </div>
                      ) : (
                        (() => {
                          const q = storeSearch.trim().toLowerCase();
                          const filtered = q
                            ? publicStores.filter(
                                (s) =>
                                  s.storeName.toLowerCase().includes(q) ||
                                  s.description.toLowerCase().includes(q) ||
                                  s.address.toLowerCase().includes(q) ||
                                  s.slug.toLowerCase().includes(q)
                              )
                            : publicStores;

                          if (filtered.length === 0) {
                            return (
                              <div className="p-6 rounded-2xl bg-slate-50 border border-slate-200 text-center text-xs text-slate-600 space-y-2">
                                <Store className="w-7 h-7 text-slate-400 mx-auto" />
                                <p>
                                  {q
                                    ? 'No encontramos tiendas que coincidan con tu búsqueda.'
                                    : 'Aún no hay tiendas públicas activas registradas.'}
                                </p>
                              </div>
                            );
                          }

                          return (
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 max-h-96 overflow-y-auto pr-1">
                              {filtered.map((st) => (
                                <button
                                  key={st.slug}
                                  type="button"
                                  onClick={() => onOpenPublicStore?.(st.slug)}
                                  className="p-3.5 rounded-2xl border border-slate-200 bg-slate-50/70 hover:bg-white hover:border-emerald-400 text-left transition-all flex items-start gap-3 cursor-pointer"
                                >
                                  <img
                                    src={st.logoUrl || './assets/aistudio/favicon_36039323.jpeg'}
                                    alt={st.storeName}
                                    className="w-12 h-12 rounded-xl object-cover border border-slate-200 bg-white shrink-0"
                                  />
                                  <div className="min-w-0 flex-1 space-y-1">
                                    <div className="flex items-center gap-1.5">
                                      <p className="font-bold text-sm text-slate-950 truncate">
                                        {st.storeName}
                                      </p>
                                      {st.verified && (
                                        <BadgeCheck className="w-4 h-4 text-emerald-600 shrink-0" />
                                      )}
                                    </div>
                                    <p className="text-[11px] text-slate-600 line-clamp-2">
                                      {st.description}
                                    </p>
                                    <div className="flex flex-wrap items-center gap-2 text-[10px] font-semibold text-slate-500">
                                      {st.address && (
                                        <span className="inline-flex items-center gap-1 truncate max-w-[180px]">
                                          <MapPin className="w-3 h-3 text-rose-500 shrink-0" />
                                          {st.address}
                                        </span>
                                      )}
                                      {st.deliveryEnabled && (
                                        <span className="inline-flex items-center gap-1 text-sky-700">
                                          <Truck className="w-3 h-3 shrink-0" />
                                          Delivery
                                        </span>
                                      )}
                                    </div>
                                  </div>
                                </button>
                              ))}
                            </div>
                          );
                        })()
                      )}
                    </motion.div>
                  )}

                  {/* APARTADO: INICIAR SESIÓN */}
                  {activeTab === 'login' && (
                    <motion.div
                      key="login-panel"
                      initial={{ opacity: 0, y: 8 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: -6 }}
                      transition={{ duration: 0.18 }}
                      className="pt-5 border-t border-slate-200 space-y-5"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div>
                          <h3 className="font-display text-xl font-bold text-slate-950">
                            Iniciar sesión en tu comercio
                          </h3>
                          <p className="text-sm text-slate-600 mt-1">
                            Accede con tu correo y contraseña o con tu cuenta de Google.
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            setShowMobilePair((p) => !p);
                            void stopQrScanner();
                          }}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-xs font-bold text-slate-800 cursor-pointer"
                        >
                          <QrCode className="w-3.5 h-3.5 text-rose-600" />
                          {showMobilePair ? 'Usar correo' : 'Secret Key / QR'}
                        </button>
                      </div>

                      {loginSuccess && (
                        <div
                          role="status"
                          className="flex items-start gap-3 p-4 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 text-sm"
                        >
                          <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
                          <span>{loginSuccess}</span>
                        </div>
                      )}

                      {loginError && (
                        <div
                          role="alert"
                          className="p-4 rounded-xl bg-red-50 border border-red-200 text-red-900 text-sm space-y-2"
                        >
                          <div className="flex items-start gap-3">
                            <AlertCircle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
                            <span>{loginError}</span>
                          </div>
                          {showOpenTabHint && typeof window !== 'undefined' && (
                            <div className="pl-8">
                              <a
                                href={window.location.href}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-block px-3 py-1.5 rounded-lg bg-white border border-red-200 text-xs font-bold text-slate-900 hover:bg-slate-50"
                              >
                                Abrir en pestaña nueva para Google
                              </a>
                            </div>
                          )}
                        </div>
                      )}

                      {showMobilePair ? (
                        <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 space-y-4">
                          <div className="flex items-start gap-3">
                            <KeyRound className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
                            <div>
                              <h4 className="text-sm font-bold text-slate-900">
                                Vincular dispositivo con Secret Key o QR
                              </h4>
                              <p className="text-xs text-slate-600 mt-0.5">
                                Pega tu Secret Key o escanea el QR generado en Configuración → Compartir inicio.
                              </p>
                            </div>
                          </div>

                          <form
                            onSubmit={(e) => {
                              e.preventDefault();
                              void handleSecretKeyRedeem(secretKeyInput);
                            }}
                            className="space-y-3"
                          >
                            <input
                              type="text"
                              required
                              value={secretKeyInput}
                              onChange={(e) => setSecretKeyInput(e.target.value.toUpperCase())}
                              placeholder="AEV-XXXX-XXXX-XXXX-XXXX-XXXX"
                              className="w-full px-3.5 py-2.5 text-sm font-mono bg-white border border-slate-300 rounded-xl"
                            />
                            <div className="flex flex-wrap gap-2">
                              <button
                                type="submit"
                                disabled={loginLoading}
                                className="flex-1 py-2.5 px-4 bg-slate-950 hover:bg-slate-800 text-white text-xs font-bold rounded-xl cursor-pointer disabled:opacity-60"
                              >
                                Iniciar con Secret Key
                              </button>
                              <button
                                type="button"
                                onClick={handleToggleQrScanner}
                                className="py-2.5 px-4 bg-white border border-slate-300 hover:bg-slate-100 text-slate-800 text-xs font-bold rounded-xl inline-flex items-center gap-1.5 cursor-pointer"
                              >
                                <QrCode className="w-4 h-4 text-rose-600" />
                                {qrScanning ? 'Cerrar cámara' : 'Escanear QR'}
                              </button>
                            </div>
                          </form>

                          {qrScanning && (
                            <div
                              id="lector-qr-alexpress"
                              className="w-full max-w-xs mx-auto rounded-xl overflow-hidden border border-slate-300 bg-black"
                            />
                          )}

                          {mobilePairMsg && (
                            <p
                              className={`text-xs font-semibold ${
                                mobilePairMsg.type === 'error'
                                  ? 'text-red-700'
                                  : mobilePairMsg.type === 'success'
                                    ? 'text-emerald-700'
                                    : 'text-slate-600'
                              }`}
                            >
                              {mobilePairMsg.text}
                            </p>
                          )}
                        </div>
                      ) : (
                        <>
                          <button
                            type="button"
                            disabled={loginLoading}
                            onClick={() => void handleGoogleAuth('login')}
                            className="w-full py-2.5 px-4 border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-sm font-semibold rounded-xl transition-colors flex items-center justify-center gap-2.5 cursor-pointer"
                          >
                            <span className="font-bold text-blue-600">G</span>
                            Continuar con Google
                          </button>

                          <form onSubmit={handleLoginSubmit} className="space-y-4">
                            <div>
                              <label htmlFor="login-email" className="block text-sm font-semibold text-slate-800">
                                Correo electrónico
                              </label>
                              <input
                                id="login-email"
                                type="email"
                                required
                                autoComplete="email"
                                value={loginEmail}
                                onChange={(e) => setLoginEmail(e.target.value)}
                                placeholder="comercio@correo.com"
                                className="mt-1.5 w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-rose-500/30 focus:border-rose-600"
                              />
                            </div>

                            <div>
                              <label htmlFor="login-password" className="block text-sm font-semibold text-slate-800">
                                Contraseña
                              </label>
                              <div className="relative mt-1.5">
                                <input
                                  id="login-password"
                                  type={showLoginPassword ? 'text' : 'password'}
                                  required
                                  autoComplete="current-password"
                                  value={loginPassword}
                                  onChange={(e) => setLoginPassword(e.target.value)}
                                  placeholder="Tu contraseña"
                                  className="w-full px-3.5 py-2.5 pr-11 text-sm border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-rose-500/30 focus:border-rose-600"
                                />
                                <button
                                  type="button"
                                  onClick={() => setShowLoginPassword((prev) => !prev)}
                                  aria-label={showLoginPassword ? 'Ocultar contraseña' : 'Ver contraseña'}
                                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 text-slate-500 hover:text-slate-800 cursor-pointer"
                                >
                                  {showLoginPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                                </button>
                              </div>
                            </div>

                            <button
                              type="submit"
                              disabled={loginLoading}
                              className="w-full py-3 px-4 bg-rose-600 hover:bg-rose-700 disabled:opacity-60 text-white text-sm font-bold rounded-xl transition-colors flex items-center justify-center gap-2 cursor-pointer"
                            >
                              {loginLoading && <Loader2 className="w-4 h-4 animate-spin" />}
                              {loginLoading ? 'Validando acceso...' : 'Acceder a mi Panel'}
                            </button>
                          </form>
                        </>
                      )}

                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs pt-1">
                        <button
                          type="button"
                          onClick={handleResetPassword}
                          className="font-semibold text-rose-700 hover:underline cursor-pointer"
                        >
                          ¿Olvidaste tu contraseña?
                        </button>
                        <button
                          type="button"
                          onClick={() => setActiveTab('register')}
                          className="text-slate-600 hover:text-slate-900 font-semibold cursor-pointer"
                        >
                          ¿No tienes cuenta? Crear tienda
                        </button>
                      </div>
                    </motion.div>
                  )}

                  {/* APARTADO: CREAR TIENDA (Disponible en teléfonos y PC) */}
                  {activeTab === 'register' && (
                    <motion.div
                      key="register-panel"
                      initial={{ opacity: 0, y: 8 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: -6 }}
                      transition={{ duration: 0.18 }}
                      className="pt-5 border-t border-slate-200 space-y-5"
                    >
                      <div>
                        <h3 className="font-display text-xl font-bold text-slate-950">
                          {regMode === 'google_complete'
                            ? 'Completa tu comercio con Google'
                            : regMode === 'otp'
                              ? 'Verifica tu correo electrónico'
                              : 'Registrar nuevo comercio en Venezuela'}
                        </h3>
                        <p className="text-sm text-slate-600 mt-1">
                          {regMode === 'google_complete'
                            ? `Cuenta Google: ${googleEmail || 'conectada'}. Vincula tus datos comerciales y ubicación en Venezuela.`
                            : regMode === 'otp'
                              ? 'Introduce el código de 6 dígitos enviado a tu correo para activar tu tienda.'
                              : 'Completa tus datos, valida tu documento en el SENIAT y marca tu ubicación en el mapa.'}
                        </p>
                      </div>

                      {regError && (
                        <div
                          role="alert"
                          className="p-4 rounded-xl bg-red-50 border border-red-200 text-red-900 text-sm space-y-2.5"
                        >
                          <div className="flex items-start gap-3">
                            <AlertCircle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
                            <span>{regError}</span>
                          </div>
                          {showAuthExistingShortcuts && (
                            <div className="flex flex-wrap gap-2 pl-8">
                              <button
                                type="button"
                                onClick={() => void handleGoogleAuth('register')}
                                className="px-3 py-1.5 rounded-lg bg-white border border-red-200 text-xs font-bold text-slate-900 hover:bg-slate-50 cursor-pointer"
                              >
                                Registrarme con Google
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setLoginEmail(regEmail);
                                  setActiveTab('login');
                                }}
                                className="px-3 py-1.5 rounded-lg bg-rose-600 text-xs font-bold text-white hover:bg-rose-700 cursor-pointer"
                              >
                                Ir a Iniciar sesión
                              </button>
                              <button
                                type="button"
                                onClick={async () => {
                                  try {
                                    await sendResetPassword(regEmail);
                                    setLoginEmail(regEmail);
                                    setLoginSuccess(
                                      `Enviamos un enlace de recuperación a ${regEmail}. Revisa tu bandeja.`
                                    );
                                    setActiveTab('login');
                                  } catch (err) {
                                    setRegError(
                                      err instanceof Error
                                        ? err.message
                                        : 'No se pudo enviar el enlace.'
                                    );
                                  }
                                }}
                                className="px-3 py-1.5 rounded-lg bg-white border border-red-200 text-xs font-bold text-rose-700 hover:bg-rose-50 cursor-pointer"
                              >
                                Restablecer contraseña
                              </button>
                            </div>
                          )}
                          {showOpenTabHint && typeof window !== 'undefined' && (
                            <div className="pl-8">
                              <a
                                href={window.location.href}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-block px-3 py-1.5 rounded-lg bg-white border border-red-200 text-xs font-bold text-slate-900 hover:bg-slate-50"
                              >
                                Abrir en pestaña nueva para Google
                              </a>
                            </div>
                          )}
                        </div>
                      )}

                      {regMode === 'otp' ? (
                        <form onSubmit={handleVerifyOtpAndRegister} className="space-y-4 py-2 text-center">
                          <div className="p-4 rounded-2xl bg-sky-50 border border-sky-200 text-sky-950 text-xs space-y-1">
                            <MailCheck className="w-6 h-6 text-sky-600 mx-auto" />
                            <p className="font-bold text-sm">Código de verificación enviado</p>
                            <p>{otpStatus}</p>
                          </div>

                          <div className="max-w-xs mx-auto">
                            <label htmlFor="otp-code" className="block text-xs font-semibold text-slate-700">
                              Código de 6 dígitos
                            </label>
                            <input
                              id="otp-code"
                              type="text"
                              inputMode="numeric"
                              maxLength={6}
                              required
                              value={otpInput}
                              onChange={(e) => setOtpInput(e.target.value.replace(/\D/g, '').slice(0, 6))}
                              placeholder="123456"
                              className="mt-1.5 w-full text-center font-mono text-2xl tracking-[0.35em] px-4 py-3 border-2 border-rose-500 rounded-xl"
                            />
                          </div>

                          <button
                            type="submit"
                            disabled={regLoading}
                            className="w-full py-3 px-4 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-sm font-bold rounded-xl flex items-center justify-center gap-2 cursor-pointer"
                          >
                            {regLoading && <Loader2 className="w-4 h-4 animate-spin" />}
                            {regLoading ? 'Finalizando registro...' : 'Verificar código y crear tienda'}
                          </button>

                          <div className="flex items-center justify-center gap-4 text-xs">
                            <button
                              type="button"
                              disabled={regLoading}
                              onClick={() => void handleResendOtp()}
                              className="font-semibold text-rose-700 hover:underline cursor-pointer"
                            >
                              Reenviar código
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setRegMode('form');
                                setRegError(null);
                              }}
                              className="text-slate-600 hover:text-slate-900 underline cursor-pointer"
                            >
                              Volver al formulario
                            </button>
                          </div>
                        </form>
                      ) : (
                        <>
                          {regMode === 'form' && (
                            <div className="space-y-2">
                              <button
                                type="button"
                                disabled={regLoading}
                                onClick={() => void handleGoogleAuth('register')}
                                className="w-full py-2.5 px-4 border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-sm font-semibold rounded-xl transition-colors flex items-center justify-center gap-2.5 cursor-pointer"
                              >
                                <span className="font-bold text-blue-600">G</span>
                                Registrarme con Google (sin código OTP)
                              </button>
                              <div className="flex items-center gap-3 text-[11px] text-slate-400">
                                <div className="h-px flex-1 bg-slate-200" />
                                <span>o registra con correo electrónico</span>
                                <div className="h-px flex-1 bg-slate-200" />
                              </div>
                            </div>
                          )}

                          {regMode === 'google_complete' && googleMessage && (
                            <div className="p-3.5 rounded-xl bg-sky-50 border border-sky-200 text-sky-900 text-xs">
                              {googleMessage}
                            </div>
                          )}

                          <form
                            onSubmit={
                              regMode === 'google_complete'
                                ? handleCompleteGoogleRegistration
                                : handleRegisterSubmit
                            }
                            className="space-y-5"
                          >
                            {/* Indicador de Secciones (1..4) */}
                            <nav
                              aria-label="Secciones de registro"
                              className="grid grid-cols-2 sm:grid-cols-4 gap-2"
                            >
                              {(
                                [
                                  { id: 1, label: '1. Comercio y Foto' },
                                  { id: 2, label: '2. Ubicación y Delivery' },
                                  { id: 3, label: '3. Acceso y Datos' },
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
                                        ? 'bg-slate-950 border-slate-950 text-white'
                                        : passed
                                          ? 'bg-emerald-50 border-emerald-200 text-emerald-900 hover:bg-emerald-100 cursor-pointer'
                                          : 'bg-slate-50 border-slate-200 text-slate-400 cursor-default'
                                    }`}
                                  >
                                    {sec.label}
                                  </button>
                                );
                              })}
                            </nav>

                            {/* SECCIÓN 1: Comercio, SENIAT, Foto de Perfil Obligatoria y Web Opcional */}
                            {regStep === 1 && (
                              <div className="space-y-4">
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                                  <div>
                                    <label htmlFor="reg-seller" className="block text-sm font-semibold text-slate-800">
                                      Nombre completo del vendedor
                                    </label>
                                    <input
                                      id="reg-seller"
                                      type="text"
                                      required
                                      maxLength={100}
                                      value={sellerName}
                                      onChange={(e) => setSellerName(e.target.value)}
                                      placeholder="Ej. Carlos Pérez"
                                      className="mt-1.5 w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-rose-500/30 focus:border-rose-600"
                                    />
                                    <p className="mt-1 text-xs text-slate-500">
                                      Privado: nunca se muestra a los clientes.
                                    </p>
                                  </div>

                                  <div>
                                    <label htmlFor="reg-store" className="block text-sm font-semibold text-slate-800">
                                      Nombre de la tienda
                                    </label>
                                    <input
                                      id="reg-store"
                                      type="text"
                                      required
                                      maxLength={100}
                                      value={storeName}
                                      onChange={(e) => setStoreName(e.target.value)}
                                      placeholder="Ej. Bodega La Esquina"
                                      className="mt-1.5 w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-rose-500/30 focus:border-rose-600"
                                    />
                                  </div>
                                </div>

                                {/* Foto de perfil obligatoria + Página web opcional */}
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 p-4 rounded-xl bg-slate-50 border border-slate-200">
                                  <div>
                                    <label htmlFor="reg-logo" className="block text-sm font-semibold text-slate-800">
                                      Foto de perfil / Logo <span className="text-rose-600">*</span>
                                    </label>
                                    <div className="mt-1.5 flex items-center gap-3">
                                      {regLogoPreview ? (
                                        <img
                                          src={regLogoPreview}
                                          alt="Foto de perfil de tienda"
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
                                        className="w-full text-xs text-slate-600 file:mr-2 file:py-2 file:px-3 file:rounded-lg file:border-0 file:bg-rose-50 file:text-rose-700 file:font-semibold"
                                      />
                                    </div>
                                    <p className="mt-1 text-[11px] text-slate-500">
                                      Obligatoria sin importar si te registras con correo o con Google.
                                    </p>
                                  </div>

                                  <div>
                                    <label htmlFor="reg-website" className="block text-sm font-semibold text-slate-800">
                                      Página web (opcional)
                                    </label>
                                    <div className="relative mt-1.5">
                                      <Globe2 className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                                      <input
                                        id="reg-website"
                                        type="url"
                                        maxLength={300}
                                        value={regWebsite}
                                        onChange={(e) => setRegWebsite(e.target.value)}
                                        placeholder="https://mitienda.com"
                                        className="w-full pl-9 pr-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-rose-500/30 focus:border-rose-600"
                                      />
                                    </div>
                                    <p className="mt-1 text-[11px] text-slate-500">
                                      Opcional: enlace web o catálogo externo de tu comercio.
                                    </p>
                                  </div>
                                </div>

                                {/* Documento SENIAT */}
                                <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-3">
                                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                                    <div>
                                      <label htmlFor="reg-doctype" className="block text-sm font-semibold text-slate-800">
                                        Documento fiscal / identidad
                                      </label>
                                      <select
                                        id="reg-doctype"
                                        value={docType}
                                        onChange={(e) => {
                                          setDocType(e.target.value as DocType);
                                          setSeniatResult(null);
                                        }}
                                        className="mt-1.5 w-full px-3.5 py-2.5 text-sm font-medium bg-white border border-slate-300 rounded-xl"
                                      >
                                        <option value="RIF">RIF de la tienda (Empresa)</option>
                                        <option value="CEDULA">Cédula (Negocio sin RIF)</option>
                                      </select>
                                    </div>

                                    <div>
                                      <label htmlFor="reg-docnum" className="block text-sm font-semibold text-slate-800">
                                        {docType === 'RIF' ? 'Número de RIF' : 'Número de Cédula'}
                                      </label>
                                      <div className="mt-1.5 flex gap-2">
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
                                            if (!seniatResult) {
                                              void handleVerifySeniat(false);
                                            }
                                          }}
                                          placeholder={docType === 'RIF' ? 'J-12345678-9' : 'V-12345678'}
                                          className="w-full px-3.5 py-2.5 text-sm font-mono uppercase bg-white border border-slate-300 rounded-xl"
                                        />
                                        <button
                                          type="button"
                                          onClick={() => void handleVerifySeniat(true)}
                                          disabled={checkingSeniat || !docNumber.trim()}
                                          className="px-3 py-2 text-xs font-bold text-rose-700 bg-rose-50 border border-rose-200 rounded-xl hover:bg-rose-100 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
                                        >
                                          {checkingSeniat ? 'Revisando...' : 'Revisar SENIAT'}
                                        </button>
                                      </div>
                                    </div>
                                  </div>

                                  <p className="text-xs text-slate-600">
                                    {docType === 'RIF'
                                      ? 'Con RIF podrás subir fotografías propias de tus productos.'
                                      : 'Sin RIF (Cédula): tus productos usarán imágenes predeterminadas eligiendo entre 7 resultados de Google.'}
                                  </p>

                                  {seniatResult && (
                                    <div
                                      className={`text-xs p-3 rounded-lg border flex items-start gap-2 ${
                                        seniatResult.valid
                                          ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                                          : 'bg-red-50 border-red-200 text-red-900'
                                      }`}
                                    >
                                      {seniatResult.valid ? (
                                        <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                                      ) : (
                                        <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                                      )}
                                      <div>
                                        <p className="font-semibold">{seniatResult.message}</p>
                                        {seniatResult.derivedRif && (
                                          <p className="mt-0.5 font-mono text-emerald-800">
                                            RIF personal consultado: {seniatResult.derivedRif}
                                          </p>
                                        )}
                                      </div>
                                    </div>
                                  )}
                                </div>
                              </div>
                            )}

                            {/* SECCIÓN 2: Mapa de Venezuela + Análisis IA de Calle/Carrera/Avenida + Delivery */}
                            {regStep === 2 && (
                              <div className="space-y-4">
                                <VenezuelaMapPicker
                                  value={storeLocation}
                                  onChange={setStoreLocation}
                                  onAddressAnalyzed={(analysis) => {
                                    setRegAddress(analysis.streetAddress);
                                    setRegStreetBadge(`${analysis.streetType} · ${analysis.city}`);
                                  }}
                                  title="Ubicación en Venezuela (Coordenadas privadas + Calle pública por IA)"
                                />

                                <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-2">
                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                    <label htmlFor="reg-street-addr" className="text-sm font-semibold text-slate-800 flex items-center gap-1.5">
                                      <Sparkles className="w-4 h-4 text-rose-600 shrink-0" />
                                      Dirección en Calle / Carrera / Avenida para clientes
                                    </label>
                                    {regStreetBadge && (
                                      <span className="text-[11px] font-semibold text-slate-600">
                                        {regStreetBadge}
                                      </span>
                                    )}
                                  </div>
                                  <input
                                    id="reg-street-addr"
                                    type="text"
                                    required
                                    maxLength={300}
                                    value={regAddress}
                                    onChange={(e) => setRegAddress(e.target.value)}
                                    placeholder="Ej. Carrera 19 entre Calles 24 y 25, Centro, Barquisimeto"
                                    className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-rose-500/30 focus:border-rose-600"
                                  />
                                  <p className="text-[11px] text-slate-500">
                                    La base de datos guarda tus coordenadas exactas y a tus clientes se les mostrará esta dirección en calle/carrera/avenida.
                                  </p>
                                </div>

                                <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-3">
                                  <p className="text-sm font-semibold text-slate-800 flex items-center gap-2">
                                    <Truck className="w-4 h-4 text-rose-600" />
                                    ¿Tu comercio cuenta con servicio de delivery?
                                  </p>
                                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                    <button
                                      type="button"
                                      onClick={() => setRegDeliveryEnabled(true)}
                                      className={`p-3 rounded-xl border text-left transition-colors cursor-pointer ${
                                        regDeliveryEnabled
                                          ? 'bg-emerald-50 border-emerald-500 text-emerald-950'
                                          : 'bg-white border-slate-200 text-slate-700 hover:border-slate-300'
                                      }`}
                                    >
                                      <p className="text-xs font-bold">Sí, delivery habilitado</p>
                                      <p className="text-[11px] text-slate-500 mt-0.5">
                                        Realizamos envíos a domicilio a nuestros compradores.
                                      </p>
                                    </button>

                                    <button
                                      type="button"
                                      onClick={() => setRegDeliveryEnabled(false)}
                                      className={`p-3 rounded-xl border text-left transition-colors cursor-pointer ${
                                        !regDeliveryEnabled
                                          ? 'bg-slate-950 border-slate-950 text-white'
                                          : 'bg-white border-slate-200 text-slate-700 hover:border-slate-300'
                                      }`}
                                    >
                                      <p className="text-xs font-bold">No, solo retiro en tienda</p>
                                      <p
                                        className={`text-[11px] mt-0.5 ${
                                          !regDeliveryEnabled ? 'text-slate-300' : 'text-slate-500'
                                        }`}
                                      >
                                        Los clientes retiran pedidos y reservas en tu local.
                                      </p>
                                    </button>
                                  </div>
                                </div>
                              </div>
                            )}

                            {/* SECCIÓN 3: Teléfono, Correo, Contraseña y Descripción */}
                            {regStep === 3 && (
                              <div className="space-y-4">
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                                  <div>
                                    <label htmlFor="reg-phone" className="block text-sm font-semibold text-slate-800">
                                      Teléfono venezolano (+58)
                                    </label>
                                    <input
                                      id="reg-phone"
                                      type="tel"
                                      required
                                      autoComplete="tel"
                                      value={phone}
                                      onChange={(e) => setPhone(e.target.value)}
                                      placeholder="04121234567"
                                      className="mt-1.5 w-full px-3.5 py-2.5 text-sm tabular-nums border border-slate-300 rounded-xl"
                                    />
                                  </div>

                                  {regMode === 'form' ? (
                                    <div>
                                      <label htmlFor="reg-email" className="block text-sm font-semibold text-slate-800">
                                        Correo electrónico
                                      </label>
                                      <input
                                        id="reg-email"
                                        type="email"
                                        required
                                        autoComplete="email"
                                        value={regEmail}
                                        onChange={(e) => setRegEmail(e.target.value)}
                                        placeholder="tienda@correo.com"
                                        className="mt-1.5 w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-xl"
                                      />
                                    </div>
                                  ) : (
                                    <div>
                                      <label className="block text-sm font-semibold text-slate-800">
                                        Correo verificado con Google
                                      </label>
                                      <input
                                        type="email"
                                        disabled
                                        value={googleEmail}
                                        className="mt-1.5 w-full px-3.5 py-2.5 text-sm bg-slate-100 text-slate-600 border border-slate-200 rounded-xl"
                                      />
                                    </div>
                                  )}
                                </div>

                                <div className="p-4 rounded-xl border border-emerald-200 bg-emerald-50/60 space-y-3">
                                  <div>
                                    <h4 className="text-sm font-bold text-slate-900">Datos para recibir tus ganancias</h4>
                                    <p className="text-xs text-slate-600 mt-1">Se usarán únicamente para gestionar las transferencias de tu tienda. Nunca compartas claves, PIN ni códigos bancarios.</p>
                                  </div>
                                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                    <div>
                                      <label htmlFor="payout-bank" className="block text-xs font-semibold text-slate-800">Banco receptor</label>
                                      <select id="payout-bank" required value={payoutBank} onChange={(e) => setPayoutBank(e.target.value)} className="mt-1 w-full px-3 py-2.5 text-sm border border-slate-300 rounded-xl bg-white">
                                        <option value="">Selecciona tu banco</option>
                                        {['Banco de Venezuela','Banesco','Banco Mercantil','BBVA Provincial','Bancaribe','Banco Nacional de Crédito (BNC)','Banco Exterior','Banco del Tesoro','Banco Activo','Bancamiga','Banco Plaza','Otro'].map((bank) => <option key={bank} value={bank}>{bank}</option>)}
                                      </select>
                                    </div>
                                    <div>
                                      <label htmlFor="payout-phone" className="block text-xs font-semibold text-slate-800">Teléfono asociado al pago móvil</label>
                                      <input id="payout-phone" type="tel" required value={payoutPhone} onChange={(e) => setPayoutPhone(e.target.value)} placeholder="04121234567" className="mt-1 w-full px-3 py-2.5 text-sm border border-slate-300 rounded-xl" />
                                    </div>
                                  </div>
                                  <div>
                                    <label htmlFor="payout-document" className="block text-xs font-semibold text-slate-800">Cédula del titular de la cuenta</label>
                                    <input id="payout-document" type="text" required maxLength={20} value={payoutDocument} onChange={(e) => setPayoutDocument(e.target.value.toUpperCase())} placeholder="V-12345678" className="mt-1 w-full px-3 py-2.5 text-sm border border-slate-300 rounded-xl" />
                                  </div>
                                </div>

                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                                  <div>
                                    <label htmlFor="reg-pass" className="block text-sm font-semibold text-slate-800">
                                      Contraseña {regMode === 'google_complete' ? '(para acceso directo)' : ''}
                                    </label>
                                    <input
                                      id="reg-pass"
                                      type="password"
                                      required
                                      minLength={8}
                                      autoComplete="new-password"
                                      value={regPassword}
                                      onChange={(e) => setRegPassword(e.target.value)}
                                      placeholder="Mínimo 8 caracteres"
                                      className="mt-1.5 w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-xl"
                                    />
                                  </div>

                                  <div>
                                    <label htmlFor="reg-pass2" className="block text-sm font-semibold text-slate-800">
                                      Confirmar contraseña
                                    </label>
                                    <input
                                      id="reg-pass2"
                                      type="password"
                                      required
                                      minLength={8}
                                      autoComplete="new-password"
                                      value={regConfirmPassword}
                                      onChange={(e) => setRegConfirmPassword(e.target.value)}
                                      placeholder="Repite la contraseña"
                                      className="mt-1.5 w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-xl"
                                    />
                                  </div>
                                </div>

                                <div>
                                  <label htmlFor="reg-desc" className="block text-sm font-semibold text-slate-800">
                                    Descripción breve de la tienda o negocio
                                  </label>
                                  <textarea
                                    id="reg-desc"
                                    required
                                    rows={3}
                                    maxLength={500}
                                    value={description}
                                    onChange={(e) => setDescription(e.target.value)}
                                    placeholder="¿Qué productos o servicios ofreces en Venezuela?"
                                    className="mt-1.5 w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-xl"
                                  />
                                </div>
                              </div>
                            )}

                            {/* SECCIÓN 4: Términos y Condiciones + Envío Final */}
                            {regStep === 4 && (
                              <div className="space-y-4">
                                <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-3">
                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                    <h4 className="font-display text-sm font-bold text-slate-900 flex items-center gap-2">
                                      <FileText className="w-4 h-4 text-rose-600" />
                                      Términos y Condiciones de AlExpressVE
                                    </h4>
                                    <button
                                      type="button"
                                      onClick={() => setShowTermsModal(true)}
                                      className="text-xs font-bold text-rose-700 hover:underline cursor-pointer"
                                    >
                                      Ver documento ampliado
                                    </button>
                                  </div>
                                  <div className="p-3.5 rounded-xl bg-white border border-slate-200">
                                    <TermsDocument compact />
                                  </div>
                                </div>

                                <label className="flex items-start gap-2.5 text-xs text-slate-700 cursor-pointer p-3 rounded-xl bg-white border border-slate-200">
                                  <input
                                    type="checkbox"
                                    checked={acceptedTerms}
                                    onChange={(e) => setAcceptedTerms(e.target.checked)}
                                    className="mt-0.5 h-4 w-4 rounded border-slate-300 text-rose-600 focus:ring-rose-500"
                                  />
                                  <span className="font-medium">
                                    Confirmo que mi comercio opera en Venezuela y he leído y aceptado los Términos y Condiciones de AlExpressVE.
                                  </span>
                                </label>
                              </div>
                            )}

                            {/* Navegación por secciones */}
                            <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-200">
                              {regStep > 1 ? (
                                <button
                                  type="button"
                                  disabled={regLoading}
                                  onClick={() => {
                                    setRegError(null);
                                    setRegStep((prev) => (prev > 1 ? ((prev - 1) as 1 | 2 | 3 | 4) : 1));
                                  }}
                                  className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-bold transition-colors cursor-pointer"
                                >
                                  <ArrowLeft className="w-3.5 h-3.5" />
                                  Sección anterior
                                </button>
                              ) : (
                                <span className="text-xs text-slate-500 font-medium">
                                  Paso {regStep} de 4
                                </span>
                              )}

                              {regStep < 4 ? (
                                <button
                                  type="button"
                                  disabled={checkingSeniat}
                                  onClick={() => void handleNextSection()}
                                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-slate-950 hover:bg-slate-800 disabled:opacity-60 text-white text-xs font-bold transition-colors cursor-pointer ml-auto"
                                >
                                  {checkingSeniat ? 'Validando...' : 'Siguiente sección'}
                                  <ArrowRight className="w-3.5 h-3.5" />
                                </button>
                              ) : (
                                <button
                                  type="submit"
                                  disabled={regLoading}
                                  className="inline-flex items-center justify-center gap-2 px-5 py-3 bg-rose-600 hover:bg-rose-700 disabled:opacity-60 text-white text-sm font-bold rounded-xl transition-colors cursor-pointer shadow-sm ml-auto"
                                >
                                  {regLoading && <Loader2 className="w-4 h-4 animate-spin" />}
                                  {regLoading
                                    ? 'Validando y registrando tienda...'
                                    : regMode === 'google_complete'
                                      ? 'Guardar tienda y entrar al panel'
                                      : 'Continuar y verificar correo'}
                                </button>
                              )}
                            </div>

                            {regMode === 'google_complete' && (
                              <button
                                type="button"
                                onClick={() => void handleCancelGoogleRegistration()}
                                className="w-full py-2 text-xs font-semibold text-slate-600 hover:text-slate-900 underline cursor-pointer"
                              >
                                Cancelar registro con Google
                              </button>
                            )}
                          </form>
                        </>
                      )}
                    </motion.div>
                  )}
                </AnimatePresence>

                <div className="pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
                  <span>AlExpressVE · Comercio exclusivo para Venezuela</span>
                  <button
                    type="button"
                    onClick={() => setShowTermsModal(true)}
                    className="font-semibold text-slate-700 hover:text-rose-700 underline cursor-pointer"
                  >
                    Términos y Condiciones
                  </button>
                </div>
              </div>
            </div>
          </div>
        </main>
        <TermsModal open={showTermsModal} onClose={() => setShowTermsModal(false)} />
      </div>
    </MotionConfig>
  );
};
