import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, signInWithEmailAndPassword, type User } from 'firebase/auth';
import {
  AlertCircle,
  ArrowLeft,
  Ban,
  KeyRound,
  Lock,
  Megaphone,
  Send,
  ShieldAlert,
  ShieldCheck,
  Store,
  Ticket,
  UserCheck,
  X,
} from 'lucide-react';
import { AlExpressLogoMark } from './components/AlExpressLogoMark';
import { AppPermissionsModal } from './components/AppPermissionsModal';
import { HelpAssistant } from './components/HelpAssistant';
import { NotificationsPanel } from './components/NotificationsPanel';
import { OfflineOverlay } from './components/OfflineOverlay';
import { PasswordInput } from './components/PasswordInput';
import { PasswordRecoveryPanel } from './components/PasswordRecoveryPanel';
import { PinRecoveryChatModal } from './components/PinRecoveryChatModal';
import { PinSecurityGate } from './components/PinSecurityGate';
import { TurnstileCaptcha } from './components/TurnstileCaptcha';

const AdminConsole = lazy(() =>
  import('./components/AdminConsole').then((m) => ({ default: m.AdminConsole }))
);
const AuthPortal = lazy(() =>
  import('./components/AuthPortal').then((m) => ({ default: m.AuthPortal }))
);
const BuyerAuthAndKyc = lazy(() =>
  import('./components/BuyerAuthAndKyc').then((m) => ({ default: m.BuyerAuthAndKyc }))
);
const BuyerMarketplace = lazy(() =>
  import('./components/BuyerMarketplace').then((m) => ({ default: m.BuyerMarketplace }))
);
const MerchantDashboard = lazy(() =>
  import('./components/MerchantDashboard').then((m) => ({ default: m.MerchantDashboard }))
);
const PublicStorefront = lazy(() =>
  import('./components/PublicStorefront').then((m) => ({ default: m.PublicStorefront }))
);
import {
  addTicketReply,
  checkUserPinConfigured,
  checkVenezuelaGeo,
  completePasswordResetWithOobCode,
  createOrUpdateUserPin,
  createSupportTicket,
  detectUserContext,
  fetchClientIpInfo,
  getExchangeRate,
  isRegistrationAuthTransition,
  logoutFirebase,
  mapFirebaseError,
  resolveApiUrl,
  subscribeBuyerProfile,
  subscribeGlobalBanner,
  subscribeIpBlockStatus,
  subscribeMerchantProfile,
  subscribeRegistrationAuthTransition,
  subscribeTicketReplies,
  subscribeUserNotifications,
  subscribeUserTickets,
  updateBuyerNotificationPrefs,
  verifyOrBindAdminDevice,
  verifyPasswordResetOobCode,
  verifyTurnstileCaptcha,
  verifyUserPin,
  type DetectedUserContext,
} from './lib/api';
import { defaultNotificationPreferences } from './lib/commission';
import { useKeyboardViewportAdapter } from './lib/keyboardViewport';
import { OFFLINE_OVERLAY_DELAY_MS, useDelayedOfflineStatus } from './lib/networkStatus';
import { detectDeviceContext, registerNativePushNotificationsIfAvailable } from './lib/device';
import { auth } from './lib/firebase';
import {
  registerNotificationServiceWorker,
  subscribeInAppNotificationToast,
  triggerBrowserPushNotification,
  type InAppNotificationToast,
} from './lib/notifications';
import type {
  AdminDeviceLockStatus,
  AppModule,
  BuyerAccount,
  ExchangeRateInfo,
  GeoCheckResult,
  GlobalBannerConfig,
  IpBlockRecord,
  NotificationItem,
  SupportTicket,
  SupportTicketMessage,
} from './types';

function readDefaultModule(): AppModule {
  if (typeof window !== 'undefined') {
    const params = new URLSearchParams(window.location.search);
    const mod = params.get('modulo');
    if (mod === 'compradores' || mod === 'comercios' || mod === 'admin') {
      return mod;
    }
    const winDefault = (window as unknown as {
      __ALEXPRESS_DEFAULT_MODULE__?: string;
      __ALEXPRESS_DESKTOP__?: { module?: string };
    });
    const declaredMod = winDefault.__ALEXPRESS_DEFAULT_MODULE__ || winDefault.__ALEXPRESS_DESKTOP__?.module;
    if (declaredMod === 'compradores' || declaredMod === 'comercios' || declaredMod === 'admin') {
      return declaredMod;
    }
  }
  const envDefault = import.meta.env.VITE_DEFAULT_MODULE;
  if (envDefault === 'compradores' || envDefault === 'comercios' || envDefault === 'admin') {
    return envDefault;
  }
  return 'compradores';
}

function readStoreSlugFromUrl(): string | null {
  if (typeof window === 'undefined') return null;
  const params = new URLSearchParams(window.location.search);
  const slug = params.get('tienda');
  return slug && slug.trim() ? slug.trim() : null;
}

export default function App() {
  useKeyboardViewportAdapter();
  const [activeModule, setActiveModule] = useState<AppModule>(() => readDefaultModule());
  const [publicStoreSlug, setPublicStoreSlug] = useState<string | null>(() => readStoreSlugFromUrl());
  const [pendingStoreSlug, setPendingStoreSlug] = useState<string | null>(() => readStoreSlugFromUrl());

  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [userCtx, setUserCtx] = useState<DetectedUserContext | null>(null);
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [guestBuyerActive, setGuestBuyerActive] = useState(false);
  const [guestBuyerAccount, setGuestBuyerAccount] = useState<BuyerAccount>(() => ({
    id: 'guest_invitado_ve',
    role: 'comprador',
    cedula: 'Invitado',
    fullName: 'Invitado AlExpressVE',
    birthDate: '1995-01-01',
    phone: '04120000000',
    address: 'Caracas, Venezuela',
    location: { lat: 10.4806, lng: -66.9036, country: 'VE', source: 'map_click' },
    refundPagoMovil: {
      bankName: 'Pago Móvil Simulado',
      phone: '04120000000',
      documentId: 'V-00000000',
      holderName: 'Invitado AlExpressVE',
    },
    email: 'invitado@alexpressve.demo',
    kycStatus: 'approved',
    kycAttempts: 0,
    biometricConsentAccepted: false,
    notificationPrefs: defaultNotificationPreferences(),
    suspended: false,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  }));
  // In-memory only: intentionally NOT saved to localStorage/sessionStorage so closing the app always re-prompts for the 6-digit PIN
  const [pinGate, setPinGate] = useState<{
    uid: string | null;
    status: 'idle' | 'checking' | 'needs_setup' | 'locked' | 'unlocked' | 'error';
    error?: string | null;
  }>({ uid: null, status: 'idle', error: null });
  const [pinCheckNonce, setPinCheckNonce] = useState(0);
  const [pinRecoveryOpen, setPinRecoveryOpen] = useState(false);

  const [exchangeRate, setExchangeRate] = useState<ExchangeRateInfo | null>(null);
  const [geoStatus, setGeoStatus] = useState<GeoCheckResult | null>(null);
  const [quotaExceeded, setQuotaExceeded] = useState(false);

  const healthProbeUrl = useMemo(() => resolveApiUrl('/api/health'), []);
  const {
    isOfflineTooLong,
    retrying: retryingConnection,
    retryConnectionNow,
  } = useDelayedOfflineStatus(healthProbeUrl, OFFLINE_OVERLAY_DELAY_MS);

  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [liveToast, setLiveToast] = useState<InAppNotificationToast | null>(null);
  const seenNotificationIdsRef = useRef<Set<string> | null>(null);

  // Global announcement banner & IP block enforcement
  const [globalBanner, setGlobalBanner] = useState<GlobalBannerConfig | null>(null);
  const [dismissedBannerAt, setDismissedBannerAt] = useState('');
  const [clientIpInfo, setClientIpInfo] = useState<{ ip: string; ipKey: string; ipMask: string } | null>(null);
  const [blockedIpRecord, setBlockedIpRecord] = useState<IpBlockRecord | null>(null);
  const [ipLoginEmail, setIpLoginEmail] = useState('');
  const [ipLoginPassword, setIpLoginPassword] = useState('');
  const [ipAuthBusy, setIpAuthBusy] = useState(false);
  const [ipAuthError, setIpAuthError] = useState<string | null>(null);
  const [ipTickets, setIpTickets] = useState<SupportTicket[]>([]);
  const [selectedIpTicketId, setSelectedIpTicketId] = useState('');
  const [ipTicketReplies, setIpTicketReplies] = useState<SupportTicketMessage[]>([]);
  const [ipAppealText, setIpAppealText] = useState('');
  const [ipReplyText, setIpReplyText] = useState('');
  const [ipTicketBusy, setIpTicketBusy] = useState(false);
  const [ipTicketFeedback, setIpTicketFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Admin login form state
  const [adminEmail, setAdminEmail] = useState('');
  const [adminPassword, setAdminPassword] = useState('');
  const [adminAuthLoading, setAdminAuthLoading] = useState(false);
  const [adminAuthError, setAdminAuthError] = useState<string | null>(null);
  const [adminResetMsg, setAdminResetMsg] = useState<string | null>(null);
  const [adminLoginAttempted, setAdminLoginAttempted] = useState(false);
  const [adminRecoveryOpen, setAdminRecoveryOpen] = useState(false);
  const [adminCaptchaToken, setAdminCaptchaToken] = useState('');
  const [adminCaptchaReset, setAdminCaptchaReset] = useState(0);
  const [adminDeviceLock, setAdminDeviceLock] = useState<{
    status: 'idle' | 'checking' | 'allowed' | 'blocked';
    info: AdminDeviceLockStatus | null;
    error?: string;
  }>({ status: 'idle', info: null });

  // Firebase ?mode=resetPassword&oobCode=... redirect handler
  const [urlResetCode, setUrlResetCode] = useState<string | null>(() => {
    if (typeof window === 'undefined') return null;
    const params = new URLSearchParams(window.location.search);
    return params.get('mode') === 'resetPassword' && params.get('oobCode')
      ? params.get('oobCode')
      : null;
  });
  const [urlResetEmail, setUrlResetEmail] = useState<string | null>(null);
  const [urlResetPassword, setUrlResetPassword] = useState('');
  const [urlResetConfirm, setUrlResetConfirm] = useState('');
  const [urlResetBusy, setUrlResetBusy] = useState(false);
  const [urlResetError, setUrlResetError] = useState<string | null>(null);
  const [urlResetDone, setUrlResetDone] = useState(false);

  const device = useMemo(() => detectDeviceContext(), []);
  const buyerPrefsRef = useRef(userCtx?.buyer?.notificationPrefs);
  buyerPrefsRef.current = userCtx?.buyer?.notificationPrefs;
  const lastRateFetchAtRef = useRef(0);

  const refreshRate = useCallback(async (forceFresh = false) => {
    const now = Date.now();
    if (forceFresh && now - lastRateFetchAtRef.current < 15000) return;
    lastRateFetchAtRef.current = now;
    try {
      const info = await getExchangeRate(forceFresh);
      setExchangeRate((prev) => {
        if (
          prev &&
          prev.rate === info.rate &&
          prev.source === info.source &&
          prev.mode === info.mode
        ) {
          return prev;
        }
        return info;
      });
    } catch {
      // Keep prior rate or null
    }
  }, []);

  const syncUrl = useCallback((mod: AppModule, slug: string | null) => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams();
    params.set('modulo', mod);
    if (slug) params.set('tienda', slug);
    const nextUrl = `${window.location.pathname}?${params.toString()}`;
    window.history.replaceState({}, '', nextUrl);
  }, []);

  const handleSwitchModule = useCallback(
    (mod: AppModule) => {
      if (mod !== 'admin') {
        setAdminLoginAttempted(false);
      }
      setActiveModule(mod);
      setPublicStoreSlug(null);
      syncUrl(mod, null);
    },
    [syncUrl]
  );

  const handleOpenPublicStore = useCallback(
    (slug: string) => {
      setPublicStoreSlug(slug);
      setPendingStoreSlug(slug);
      syncUrl(activeModule, slug);
    },
    [activeModule, syncUrl]
  );

  const handleExitPublicStore = useCallback(() => {
    setPublicStoreSlug(null);
    syncUrl(activeModule, null);
  }, [activeModule, syncUrl]);

  useEffect(() => {
    if (!urlResetCode) return;
    verifyPasswordResetOobCode(urlResetCode)
      .then((email) => setUrlResetEmail(email))
      .catch((err) =>
        setUrlResetError(
          err instanceof Error ? err.message : 'El enlace de recuperación venció o es inválido.'
        )
      );
  }, [urlResetCode]);

  useEffect(() => {
    const onPopState = () => {
      const nextMod = readDefaultModule();
      if (nextMod !== 'admin') {
        setAdminLoginAttempted(false);
      }
      setActiveModule(nextMod);
      setPublicStoreSlug(readStoreSlugFromUrl());
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useEffect(() => {
    const onQuotaExceeded = () => setQuotaExceeded(true);
    window.addEventListener('gmp-quota-exceeded', onQuotaExceeded);
    return () => window.removeEventListener('gmp-quota-exceeded', onQuotaExceeded);
  }, []);

  // Global Announcement Banner + Current IP Block Subscription
  useEffect(() => {
    const unsubBanner = subscribeGlobalBanner(setGlobalBanner);
    let active = true;
    void fetchClientIpInfo().then((info) => {
      if (active) setClientIpInfo(info);
    });
    return () => {
      active = false;
      unsubBanner();
    };
  }, []);

  useEffect(() => {
    if (!clientIpInfo?.ipKey || clientIpInfo.ipKey === 'ip_browser_client') {
      setBlockedIpRecord(null);
      return;
    }
    return subscribeIpBlockStatus(clientIpInfo.ipKey, setBlockedIpRecord);
  }, [clientIpInfo?.ipKey]);

  useEffect(() => {
    const uid = firebaseUser?.uid;
    if (!blockedIpRecord?.active || !uid) {
      setIpTickets([]);
      setSelectedIpTicketId('');
      return;
    }
    return subscribeUserTickets(uid, (rows) => {
      setIpTickets(rows);
      setSelectedIpTicketId((prev) => (prev && rows.some((t) => t.id === prev) ? prev : rows[0]?.id || ''));
    });
  }, [blockedIpRecord?.active, firebaseUser?.uid]);

  useEffect(() => {
    if (!selectedIpTicketId) {
      setIpTicketReplies([]);
      return;
    }
    return subscribeTicketReplies(selectedIpTicketId, setIpTicketReplies);
  }, [selectedIpTicketId]);

  // Real-time USD/VES exchange rate polling every 25s + visibility focus
  useEffect(() => {
    void refreshRate(false);
    const intervalId = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void refreshRate(true);
      }
    }, 25000);
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void refreshRate(true);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [refreshRate]);

  // Venezuela geo check + Firebase auth state listener (with fail-safe boot timeout for slow static hosts)
  useEffect(() => {
    let active = true;
    const bootFailsafeTimer = window.setTimeout(() => {
      if (active) setCheckingAuth(false);
    }, 4500);

    checkVenezuelaGeo()
      .then((res) => {
        if (active) setGeoStatus(res);
      })
      .catch(() => undefined);

    const syncAuthUser = async (user: User | null) => {
      if (!active || isRegistrationAuthTransition()) return;
      setFirebaseUser(user);
      if (!user) {
        setUserCtx(null);
        setPinGate({ uid: null, status: 'idle', error: null });
        setPinRecoveryOpen(false);
        setNotifications([]);
        seenNotificationIdsRef.current = null;
        window.clearTimeout(bootFailsafeTimer);
        setCheckingAuth(false);
        return;
      }
      try {
        const detected = await Promise.race<DetectedUserContext | null>([
          detectUserContext(user),
          new Promise<null>((resolve) => window.setTimeout(() => resolve(null), 7000)),
        ]);
        if (active && !isRegistrationAuthTransition() && detected) {
          setGuestBuyerActive(false);
          setUserCtx(detected);
        }
      } catch {
        if (active && !isRegistrationAuthTransition()) setUserCtx(null);
      } finally {
        window.clearTimeout(bootFailsafeTimer);
        if (active && !isRegistrationAuthTransition()) setCheckingAuth(false);
      }
    };

    const unsub = onAuthStateChanged(auth, (user) => {
      void syncAuthUser(user);
    });
    const unsubHold = subscribeRegistrationAuthTransition(() => {
      void syncAuthUser(auth.currentUser);
    });

    return () => {
      active = false;
      window.clearTimeout(bootFailsafeTimer);
      unsub();
      unsubHold();
    };
  }, []);

  // Verify whether the signed-in account already has a 6-digit PIN configured (never caches unlock across full app close)
  useEffect(() => {
    const uid = firebaseUser?.uid || userCtx?.uid || null;
    if (!uid || isRegistrationAuthTransition()) {
      if (!uid) {
        setPinGate({ uid: null, status: 'idle', error: null });
      }
      return;
    }

    let cancelled = false;
    setPinGate((prev) => {
      if (prev.uid === uid && prev.status === 'unlocked') {
        return prev;
      }
      return { uid, status: 'checking', error: null };
    });

    checkUserPinConfigured(uid)
      .then((hasPin) => {
        if (cancelled) return;
        setPinGate((prev) => {
          if (prev.uid === uid && prev.status === 'unlocked') {
            return prev;
          }
          return {
            uid,
            status: hasPin ? 'locked' : 'needs_setup',
            error: null,
          };
        });
      })
      .catch((err) => {
        if (cancelled) return;
        setPinGate({
          uid,
          status: 'error',
          error:
            err instanceof Error
              ? err.message
              : 'No se pudo comprobar tu PIN de seguridad.',
        });
      });

    return () => {
      cancelled = true;
    };
  }, [firebaseUser?.uid, userCtx?.uid, pinCheckNonce]);

  // Live subscription to buyer profile
  useEffect(() => {
    const uid = userCtx?.buyer?.id;
    if (!uid) return;
    const unsub = subscribeBuyerProfile(uid, (updatedBuyer) => {
      setUserCtx((prev) => (prev ? { ...prev, buyer: updatedBuyer } : prev));
    });
    return () => unsub();
  }, [userCtx?.buyer?.id]);

  // Live subscription to merchant profile
  useEffect(() => {
    const uid = userCtx?.merchant?.id;
    if (!uid) return;
    const unsub = subscribeMerchantProfile(uid, (updatedMerchant) => {
      setUserCtx((prev) => (prev ? { ...prev, merchant: updatedMerchant } : prev));
    });
    return () => unsub();
  }, [userCtx?.merchant?.id]);

  // Register mobile notification Service Worker + live in-app banner listener
  useEffect(() => {
    void registerNotificationServiceWorker();
    let hideTimer: number | undefined;
    const unsubToast = subscribeInAppNotificationToast((toast) => {
      setLiveToast(toast);
      if (hideTimer !== undefined) window.clearTimeout(hideTimer);
      hideTimer = window.setTimeout(() => setLiveToast(null), 6500);
    });
    return () => {
      unsubToast();
      if (hideTimer !== undefined) window.clearTimeout(hideTimer);
    };
  }, []);

  // Live subscription to notifications + push alert on newly arrived unread notifications
  useEffect(() => {
    const uid = firebaseUser?.uid;
    if (!uid) return;
    void registerNativePushNotificationsIfAvailable();
    const unsub = subscribeUserNotifications(
      uid,
      (items) => {
        setNotifications(items);
        if (seenNotificationIdsRef.current === null) {
          seenNotificationIdsRef.current = new Set(items.map((n) => n.id));
          return;
        }
        const seen = seenNotificationIdsRef.current;
        for (const item of items) {
          if (!seen.has(item.id)) {
            seen.add(item.id);
            if (!item.read) {
              triggerBrowserPushNotification(
                item.title,
                item.body,
                buyerPrefsRef.current,
                item.eventKey
              );
            }
          }
        }
      },
      Boolean(userCtx?.isAdmin)
    );
    return () => unsub();
  }, [firebaseUser?.uid, userCtx?.isAdmin]);

  // Prevent signed-in non-admin users (especially on Android back/tab restore) from getting stranded on unauthorized admin screen
  useEffect(() => {
    if (
      !checkingAuth &&
      activeModule === 'admin' &&
      firebaseUser &&
      userCtx &&
      !userCtx.isAdmin &&
      !adminLoginAttempted
    ) {
      const targetMod: AppModule = userCtx.merchant && !userCtx.buyer ? 'comercios' : 'compradores';
      setActiveModule(targetMod);
      syncUrl(targetMod, null);
    }
  }, [checkingAuth, activeModule, firebaseUser, userCtx, adminLoginAttempted, syncUrl]);

  // Enforce max 3 authorized devices per admin whenever an admin opens the Admin Console (after 6-digit PIN unlock)
  useEffect(() => {
    const pinUnlocked =
      Boolean(firebaseUser?.uid) &&
      pinGate.uid === firebaseUser?.uid &&
      pinGate.status === 'unlocked';
    if (
      checkingAuth ||
      activeModule !== 'admin' ||
      !firebaseUser ||
      !userCtx?.isAdmin ||
      !pinUnlocked
    ) {
      setAdminDeviceLock({ status: 'idle', info: null });
      return;
    }

    let cancelled = false;
    setAdminDeviceLock({ status: 'checking', info: null });

    verifyOrBindAdminDevice({
      uid: userCtx.uid,
      email: userCtx.email,
      name: userCtx.adminName,
    })
      .then((res) => {
        if (cancelled) return;
        if (res.allowed) {
          setAdminDeviceLock({ status: 'allowed', info: res });
        } else {
          setAdminDeviceLock({
            status: 'blocked',
            info: res,
            error:
              res.reason ||
              'Límite de dispositivos administrativos alcanzado (máximo 3 dispositivos autorizados por administrador).',
          });
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setAdminDeviceLock({
          status: 'blocked',
          info: null,
          error:
            err instanceof Error
              ? err.message
              : 'No se pudo verificar los dispositivos autorizados para la consola administrativa.',
        });
      });

    return () => {
      cancelled = true;
    };
  }, [checkingAuth, activeModule, firebaseUser, userCtx?.isAdmin, userCtx?.uid, userCtx?.email, userCtx?.adminName, pinGate.uid, pinGate.status]);

  const unreadNotifications = useMemo(
    () => notifications.filter((n) => !n.read).length,
    [notifications]
  );

  const handleLogout = async () => {
    await logoutFirebase();
    setFirebaseUser(null);
    setUserCtx(null);
    setGuestBuyerActive(false);
    setPinGate({ uid: null, status: 'idle', error: null });
    setPinRecoveryOpen(false);
    setNotifications([]);
    setAdminLoginAttempted(false);
    setAdminDeviceLock({ status: 'idle', info: null });
    seenNotificationIdsRef.current = null;
  };

  const handleAdminLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setAdminAuthError(null);
    setAdminResetMsg(null);
    if (!adminCaptchaToken.trim()) {
      setAdminAuthError('Completa la verificación CAPTCHA de Cloudflare antes de iniciar sesión.');
      return;
    }
    setAdminLoginAttempted(true);
    setAdminAuthLoading(true);
    try {
      await verifyTurnstileCaptcha(adminCaptchaToken, 'admin_login');
      const cred = await signInWithEmailAndPassword(
        auth,
        adminEmail.trim().toLowerCase(),
        adminPassword
      );
      const detected = await detectUserContext(cred.user);
      setUserCtx(detected);
      if (!detected.isAdmin) {
        setAdminAuthError(
          'Esta cuenta no tiene privilegios de administrador activos en AlExpressVE.'
        );
      }
    } catch (err) {
      setAdminAuthError(mapFirebaseError(err));
    } finally {
      setAdminCaptchaToken('');
      setAdminCaptchaReset((n) => n + 1);
      setAdminAuthLoading(false);
    }
  };

  const loadingFallback = (
    <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
      <div className="flex items-center gap-3 text-sm font-semibold text-slate-700 bg-white border border-amber-300 px-5 py-4 rounded-2xl shadow-sm">
        <img
          src="./assets/aistudio/favicon_36039323.jpeg"
          alt="AlExpressVE"
          className="w-10 h-10 rounded-xl object-cover border border-amber-300"
        />
        <span>Cargando plataforma AlExpressVE...</span>
      </div>
    </div>
  );

  const activeSignedInUid = firebaseUser?.uid || userCtx?.uid || null;
  const shouldRequirePinGate =
    Boolean(activeSignedInUid) &&
    !urlResetCode &&
    !isRegistrationAuthTransition() &&
    !(pinGate.uid === activeSignedInUid && pinGate.status === 'unlocked');

  const resolvedPinGateMode: 'checking' | 'create' | 'unlock' | 'error' =
    !activeSignedInUid ||
    pinGate.uid !== activeSignedInUid ||
    pinGate.status === 'idle' ||
    pinGate.status === 'checking'
      ? 'checking'
      : pinGate.status === 'needs_setup'
        ? 'create'
        : pinGate.status === 'error'
          ? 'error'
          : 'unlock';

  // Public storefront preview when visiting ?tienda=slug before approved buyer entry (only when not gated behind PIN)
  if (
    !checkingAuth &&
    !shouldRequirePinGate &&
    publicStoreSlug &&
    !(activeModule === 'compradores' && (userCtx?.buyer?.kycStatus === 'approved' || guestBuyerActive))
  ) {
    return (
      <>
        <OfflineOverlay
          visible={isOfflineTooLong}
          retrying={retryingConnection}
          onRetry={() => void retryConnectionNow()}
        />
        <Suspense fallback={loadingFallback}>
          <PublicStorefront
            slug={publicStoreSlug}
            exchangeRate={exchangeRate}
            onExitStorefront={handleExitPublicStore}
            onRequireBuyerLogin={(slug) => {
              setPendingStoreSlug(slug);
              setPublicStoreSlug(null);
              setActiveModule('compradores');
              syncUrl('compradores', null);
            }}
          />
        </Suspense>
      </>
    );
  }

  const helpScreen: 'auth' | 'dashboard' | 'buyer' | 'admin' =
    activeModule === 'admin'
      ? 'admin'
      : activeModule === 'comercios'
        ? userCtx?.merchant
          ? 'dashboard'
          : 'auth'
        : 'buyer';

  const isIpBlockedForUser = Boolean(blockedIpRecord?.active && !userCtx?.isAdmin);

  if (!checkingAuth && isIpBlockedForUser && blockedIpRecord) {
    const activeIpTicket = ipTickets.find((t) => t.id === selectedIpTicketId) || null;
    const ownerName =
      userCtx?.merchant?.storeName ||
      userCtx?.buyer?.fullName ||
      firebaseUser?.displayName ||
      firebaseUser?.email ||
      'Usuario';
    const ownerRole: 'comprador' | 'vendedor' =
      userCtx?.merchant && !userCtx?.buyer ? 'vendedor' : 'comprador';

    return (
      <>
        <OfflineOverlay
          visible={isOfflineTooLong}
          retrying={retryingConnection}
          onRetry={() => void retryConnectionNow()}
        />
        <div className="min-h-screen bg-slate-950 text-slate-900 flex items-center justify-center p-4 sm:p-6">
          <div className="w-full max-w-2xl bg-white rounded-3xl border-2 border-rose-300 shadow-2xl overflow-hidden">
            <header className="bg-rose-600 text-white px-6 py-5 flex items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <span className="p-2.5 rounded-2xl bg-white/15 shrink-0">
                  <Ban className="w-6 h-6" />
                </span>
                <div>
                  <h1 className="font-display text-lg font-extrabold">
                    Acceso restringido · IP bloqueada
                  </h1>
                  <p className="text-xs text-rose-100 font-mono">
                    IP: {blockedIpRecord.ipMask}
                  </p>
                </div>
              </div>
              {firebaseUser && (
                <button
                  type="button"
                  onClick={() => void handleLogout()}
                  className="px-3 py-1.5 rounded-xl bg-white/15 hover:bg-white/25 text-xs font-bold cursor-pointer"
                >
                  Cerrar sesión
                </button>
              )}
            </header>

            <div className="p-6 space-y-5 text-xs">
              <div className="p-4 rounded-2xl bg-rose-50 border border-rose-200 text-rose-950 space-y-1.5">
                <p className="font-extrabold flex items-center gap-1.5">
                  <ShieldAlert className="w-4 h-4 text-rose-600 shrink-0" />
                  Tu conexión ha sido bloqueada preventivamente por el equipo de seguridad
                </p>
                <p>
                  <strong>Motivo registrado:</strong> {blockedIpRecord.reason}
                </p>
                <p className="text-rose-800">
                  Si consideras que se trata de un error, abre un ticket de asistencia aquí abajo. Un administrador humano revisará tu caso y podrá desbloquear tu IP al instante.
                </p>
              </div>

              {!firebaseUser ? (
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    setIpAuthError(null);
                    setIpAuthBusy(true);
                    try {
                      await signInWithEmailAndPassword(
                        auth,
                        ipLoginEmail.trim().toLowerCase(),
                        ipLoginPassword
                      );
                    } catch (err) {
                      setIpAuthError(mapFirebaseError(err));
                    } finally {
                      setIpAuthBusy(false);
                    }
                  }}
                  className="p-4 rounded-2xl bg-slate-50 border border-slate-200 space-y-3"
                >
                  <p className="font-extrabold text-slate-950">
                    Inicia sesión con tu cuenta para enviar tu ticket de asistencia
                  </p>
                  {ipAuthError && (
                    <p className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 font-semibold">
                      {ipAuthError}
                    </p>
                  )}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <input
                      type="email"
                      required
                      value={ipLoginEmail}
                      onChange={(e) => setIpLoginEmail(e.target.value)}
                      placeholder="Tu correo electrónico"
                      className="px-3 py-2 bg-white border border-slate-300 rounded-xl"
                    />
                    <PasswordInput
                      required
                      value={ipLoginPassword}
                      onChange={(e) => setIpLoginPassword(e.target.value)}
                      placeholder="Tu contraseña"
                      className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={ipAuthBusy}
                    className="px-4 py-2 aev-btn-dark text-xs disabled:opacity-50"
                  >
                    {ipAuthBusy ? 'Ingresando...' : 'Ingresar para abrir ticket'}
                  </button>
                </form>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <form
                    onSubmit={async (e) => {
                      e.preventDefault();
                      if (ipAppealText.trim().length < 8) {
                        setIpTicketFeedback({
                          type: 'error',
                          text: 'Explica brevemente tu caso (mínimo 8 caracteres).',
                        });
                        return;
                      }
                      setIpTicketBusy(true);
                      setIpTicketFeedback(null);
                      try {
                        const created = await createSupportTicket({
                          ownerRole,
                          ownerName,
                          ownerEmail: firebaseUser.email || '',
                          subject: `Revisión de bloqueo IP (${blockedIpRecord.ipMask})`,
                          category: 'soporte_tecnico',
                          priority: 'alta',
                          message: `${ipAppealText.trim()} [IP: ${blockedIpRecord.ipKey}]`,
                        });
                        setSelectedIpTicketId(created.id);
                        setIpAppealText('');
                        setIpTicketFeedback({
                          type: 'success',
                          text: 'Ticket enviado a soporte humano. Cuando el administrador desbloquee tu IP, recuperarás acceso automáticamente.',
                        });
                      } catch (err) {
                        setIpTicketFeedback({
                          type: 'error',
                          text: mapFirebaseError(err),
                        });
                      } finally {
                        setIpTicketBusy(false);
                      }
                    }}
                    className="p-4 rounded-2xl bg-slate-50 border border-slate-200 space-y-2.5"
                  >
                    <p className="font-extrabold text-slate-950 flex items-center gap-1.5">
                      <Ticket className="w-4 h-4 text-rose-600" />
                      Ticket de asistencia (Desbloqueo IP)
                    </p>
                    <textarea
                      required
                      rows={4}
                      value={ipAppealText}
                      onChange={(e) => setIpAppealText(e.target.value)}
                      placeholder="Explica por qué el bloqueo fue un error o confirma tu identidad para revisión..."
                      className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl"
                    />
                    {ipTicketFeedback && (
                      <p
                        className={`font-semibold ${
                          ipTicketFeedback.type === 'success' ? 'text-emerald-700' : 'text-rose-700'
                        }`}
                      >
                        {ipTicketFeedback.text}
                      </p>
                    )}
                    <button
                      type="submit"
                      disabled={ipTicketBusy}
                      className="w-full py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-extrabold cursor-pointer disabled:opacity-50"
                    >
                      {ipTicketBusy ? 'Enviando...' : 'Enviar ticket de asistencia'}
                    </button>
                  </form>

                  <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 flex flex-col gap-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <p className="font-extrabold text-slate-950">
                        Tus tickets ({ipTickets.length})
                      </p>
                      {ipTickets.length > 0 && (
                        <select
                          value={selectedIpTicketId}
                          onChange={(e) => setSelectedIpTicketId(e.target.value)}
                          className="px-2 py-1 rounded-lg bg-white border border-slate-300 text-[11px] max-w-[170px]"
                        >
                          {ipTickets.map((t) => (
                            <option key={t.id} value={t.id}>
                              {t.subject}
                            </option>
                          ))}
                        </select>
                      )}
                    </div>
                    {activeIpTicket ? (
                      <>
                        <div className="flex-1 max-h-40 overflow-y-auto space-y-1.5 p-2 rounded-xl bg-white border border-slate-200">
                          {ipTicketReplies.map((r) => (
                            <div
                              key={r.id}
                              className={`p-2 rounded-lg text-[11px] ${
                                r.senderRole === 'admin'
                                  ? 'bg-amber-100 text-slate-950'
                                  : 'bg-slate-100 text-slate-800'
                              }`}
                            >
                              <p className="font-bold">
                                {r.senderRole === 'admin' ? 'Soporte Humano' : r.senderName}
                              </p>
                              <p className="whitespace-pre-wrap">{r.text}</p>
                            </div>
                          ))}
                        </div>
                        <form
                          onSubmit={async (e) => {
                            e.preventDefault();
                            if (!ipReplyText.trim()) return;
                            try {
                              await addTicketReply({
                                ticket: activeIpTicket,
                                senderRole: ownerRole,
                                senderName: ownerName,
                                text: ipReplyText.trim(),
                              });
                              setIpReplyText('');
                            } catch (err) {
                              setIpTicketFeedback({
                                type: 'error',
                                text: mapFirebaseError(err),
                              });
                            }
                          }}
                          className="flex gap-1.5"
                        >
                          <input
                            type="text"
                            value={ipReplyText}
                            onChange={(e) => setIpReplyText(e.target.value)}
                            placeholder="Responder a soporte..."
                            className="flex-1 px-2.5 py-1.5 bg-white border border-slate-300 rounded-xl"
                          />
                          <button
                            type="submit"
                            className="px-3 py-1.5 rounded-xl bg-slate-950 text-amber-300 font-bold cursor-pointer"
                          >
                            <Send className="w-3.5 h-3.5" />
                          </button>
                        </form>
                      </>
                    ) : (
                      <p className="text-slate-500 my-auto text-center py-6">
                        Aún no tienes tickets activos. Envía uno a la izquierda para solicitar el desbloqueo.
                      </p>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      </>
    );
  }

  const showGlobalBanner =
    Boolean(globalBanner?.active) &&
    Boolean(globalBanner?.message?.trim() || globalBanner?.title?.trim()) &&
    (globalBanner?.level !== 'info' || dismissedBannerAt !== (globalBanner?.updatedAt || 'active'));

  return (
    <>
      <OfflineOverlay
        visible={isOfflineTooLong}
        retrying={retryingConnection}
        onRetry={() => void retryConnectionNow()}
      />
      {showGlobalBanner && globalBanner && (
        <div
          role="status"
          className={`px-4 py-2.5 text-xs border-b flex items-center justify-between gap-3 ${
            globalBanner.level === 'urgent'
              ? 'bg-red-600 text-white border-red-700'
              : globalBanner.level === 'warning'
                ? 'bg-amber-400 text-slate-950 border-amber-500'
                : 'bg-slate-950 text-amber-200 border-slate-800'
          }`}
        >
          <div className="max-w-6xl mx-auto flex items-center gap-2.5 flex-1 min-w-0">
            <Megaphone className="w-4 h-4 shrink-0" />
            <p className="truncate sm:whitespace-normal font-medium">
              {globalBanner.title && <strong className="font-extrabold mr-1.5">{globalBanner.title}:</strong>}
              <span>{globalBanner.message}</span>
            </p>
          </div>
          {globalBanner.level === 'info' && (
            <button
              type="button"
              onClick={() => setDismissedBannerAt(globalBanner.updatedAt || 'active')}
              aria-label="Ocultar aviso"
              className="p-1 rounded-lg hover:bg-white/15 cursor-pointer shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      )}
      <Suspense fallback={loadingFallback}>
      {quotaExceeded && (
        <div className="bg-amber-50 border-b border-amber-200 text-amber-900 px-4 py-2.5 text-xs md:text-sm text-center sticky top-0 z-50 shadow-sm">
          <span>
            Google Maps Platform quota reached. If you are the app owner, visit{' '}
            <a
              href="https://developers.google.com/maps/ai/ai-studio?utm_campaign=gmp_mcp_codeassist_v1_aistudio#quota_exceeded_errors"
              target="_blank"
              rel="noopener noreferrer"
              className="underline font-semibold text-amber-950 hover:text-amber-800"
            >
              maps developer site
            </a>{' '}
            for instructions to update your account.
          </span>
        </div>
      )}

      {checkingAuth ? (
        loadingFallback
      ) : shouldRequirePinGate ? (
        <>
          <PinSecurityGate
            mode={resolvedPinGateMode}
            userUid={activeSignedInUid}
            userEmail={userCtx?.email || firebaseUser?.email || null}
            userLabel={
              userCtx?.merchant?.storeName ||
              userCtx?.buyer?.fullName ||
              userCtx?.adminName ||
              firebaseUser?.displayName ||
              null
            }
            roleLabel={
              userCtx?.isAdmin
                ? 'Administrador'
                : userCtx?.merchant
                  ? 'Comercio'
                  : userCtx?.buyer
                    ? 'Comprador'
                    : null
            }
            userRole={
              userCtx?.isAdmin
                ? 'admin'
                : userCtx?.merchant
                  ? 'vendedor'
                  : userCtx?.buyer
                    ? 'comprador'
                    : 'usuario'
            }
            errorMessage={pinGate.error}
            onRetryCheck={() => setPinCheckNonce((n) => n + 1)}
            onCreatePin={createOrUpdateUserPin}
            onVerifyPin={verifyUserPin}
            onPinSetupComplete={() => {
              if (activeSignedInUid) {
                setPinGate({ uid: activeSignedInUid, status: 'unlocked', error: null });
              }
            }}
            onPinUnlockComplete={() => {
              if (activeSignedInUid) {
                setPinGate({ uid: activeSignedInUid, status: 'unlocked', error: null });
              }
            }}
            onForgotPin={() => setPinRecoveryOpen(true)}
            onLogout={handleLogout}
          />
          <PinRecoveryChatModal
            open={pinRecoveryOpen}
            userEmail={userCtx?.email || firebaseUser?.email || null}
            userName={
              userCtx?.merchant?.storeName ||
              userCtx?.buyer?.fullName ||
              userCtx?.adminName ||
              firebaseUser?.displayName ||
              null
            }
            userPhone={userCtx?.buyer?.phone || userCtx?.merchant?.phone || null}
            roleLabel={
              userCtx?.isAdmin
                ? 'Administrador'
                : userCtx?.merchant
                  ? 'Comercio'
                  : userCtx?.buyer
                    ? 'Comprador'
                    : 'Usuario'
            }
            onClose={() => setPinRecoveryOpen(false)}
            onVerifiedSuccess={() => {
              setPinRecoveryOpen(false);
              if (activeSignedInUid) {
                setPinGate({ uid: activeSignedInUid, status: 'needs_setup', error: null });
              }
            }}
          />
        </>
      ) : activeModule === 'admin' ? (
        !firebaseUser ? (
          <div className="min-h-screen bg-slate-50 flex flex-col justify-center items-center p-4 sm:p-6">
            <div className="w-full max-w-md bg-white border border-slate-200 rounded-3xl shadow-xl overflow-hidden">
              <div className="bg-amber-400 px-6 py-5 border-b border-amber-500/40 flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <img
                    src="./assets/aistudio/favicon_36039323.jpeg"
                    alt="AlExpressVE"
                    className="w-10 h-10 rounded-xl object-cover border border-slate-900/15 bg-white"
                  />
                  <div>
                    <h1 className="font-display text-lg font-extrabold text-slate-950">
                      AlExpressVE Administración
                    </h1>
                    <p className="text-xs font-bold text-slate-900/80">Acceso restringido al equipo</p>
                  </div>
                </div>
                <ShieldCheck className="w-6 h-6 text-slate-950" />
              </div>

                {adminRecoveryOpen ? (
                  <div className="p-6">
                    <PasswordRecoveryPanel
                      initialEmail={adminEmail}
                      accountLabel="Consola Administrativa AlExpressVE"
                      onClose={() => setAdminRecoveryOpen(false)}
                      onRecovered={(email) => {
                        setAdminEmail(email);
                        setAdminResetMsg('Contraseña actualizada. Inicia sesión con tu nueva clave.');
                      }}
                    />
                  </div>
                ) : (
                  <form onSubmit={handleAdminLogin} className="p-6 space-y-4">
                    {adminAuthError && (
                      <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs font-semibold text-rose-800 flex items-start gap-2">
                        <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                        <span>{adminAuthError}</span>
                      </div>
                    )}
                    {adminResetMsg && (
                      <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs font-semibold text-emerald-800">
                        {adminResetMsg}
                      </div>
                    )}

                    <div>
                      <label className="block text-xs font-bold text-slate-700">Correo administrativo</label>
                      <input
                        type="email"
                        required
                        value={adminEmail}
                        onChange={(e) => setAdminEmail(e.target.value)}
                        placeholder="carlosescalonash@gmail.com"
                        className="mt-1 w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-amber-400"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-slate-700">Contraseña</label>
                      <PasswordInput
                        required
                        autoComplete="current-password"
                        value={adminPassword}
                        onChange={(e) => setAdminPassword(e.target.value)}
                        placeholder="••••••••"
                        wrapperClassName="relative mt-1"
                        className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-amber-400"
                      />
                    </div>

                    <div className="flex items-center justify-between text-xs">
                      <button
                        type="button"
                        onClick={() => {
                          setAdminAuthError(null);
                          setAdminResetMsg(null);
                          setAdminRecoveryOpen(true);
                        }}
                        className="font-semibold text-slate-600 hover:text-slate-950 inline-flex items-center gap-1 cursor-pointer"
                      >
                        <KeyRound className="w-3.5 h-3.5" />
                        Olvidé mi contraseña
                      </button>
                    </div>

                    <TurnstileCaptcha
                      action="admin_login"
                      token={adminCaptchaToken}
                      onTokenChange={setAdminCaptchaToken}
                      resetNonce={adminCaptchaReset}
                    />

                    <button
                      type="submit"
                      disabled={adminAuthLoading || !adminCaptchaToken}
                      className="w-full py-3 rounded-xl bg-slate-950 hover:bg-slate-800 text-amber-300 text-sm font-extrabold inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
                    >
                      <Lock className="w-4 h-4" />
                      {adminAuthLoading ? 'Verificando acceso...' : 'Entrar a Consola Central'}
                    </button>

                    <div className="pt-3 border-t border-slate-100 flex items-center justify-between gap-2 text-xs">
                      <button
                        type="button"
                        onClick={() => handleSwitchModule('compradores')}
                        className="inline-flex items-center gap-1 font-bold text-slate-700 hover:text-slate-950 cursor-pointer"
                      >
                        <UserCheck className="w-3.5 h-3.5 text-amber-600" />
                        Ir a Compradores
                      </button>
                      <button
                        type="button"
                        onClick={() => handleSwitchModule('comercios')}
                        className="inline-flex items-center gap-1 font-bold text-slate-700 hover:text-slate-950 cursor-pointer"
                      >
                        <Store className="w-3.5 h-3.5 text-amber-600" />
                        Ir a Comercios
                      </button>
                    </div>
                  </form>
                )}
            </div>
          </div>
        ) : !userCtx?.isAdmin ? (
          <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
            <div className="max-w-md w-full bg-white border border-rose-200 rounded-3xl p-7 text-center space-y-4 shadow-lg">
              <ShieldCheck className="w-10 h-10 text-rose-600 mx-auto" />
              <h1 className="font-display text-xl font-extrabold text-slate-950">
                Acceso administrativo no autorizado
              </h1>
              <p className="text-xs text-slate-600 leading-relaxed">
                Tu sesión actual ({firebaseUser.email}) no tiene rol de administrador activo en{' '}
                <span className="font-mono">admins_alexpress</span>.
              </p>
              <div className="flex flex-wrap justify-center gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => handleSwitchModule('compradores')}
                  className="px-4 py-2 rounded-xl bg-amber-400 text-slate-950 text-xs font-bold cursor-pointer"
                >
                  Ir a Compradores
                </button>
                <button
                  type="button"
                  onClick={() => handleSwitchModule('comercios')}
                  className="px-4 py-2 rounded-xl bg-slate-100 text-slate-900 text-xs font-bold cursor-pointer"
                >
                  Ir a Comercios
                </button>
                <button
                  type="button"
                  onClick={() => void handleLogout()}
                  className="px-4 py-2 rounded-xl bg-rose-600 text-white text-xs font-bold cursor-pointer"
                >
                  Cerrar sesión
                </button>
              </div>
            </div>
          </div>
        ) : adminDeviceLock.status === 'idle' || adminDeviceLock.status === 'checking' ? (
          <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
            <div className="max-w-md w-full bg-white border border-amber-300 rounded-3xl p-7 text-center space-y-3 shadow-lg">
              <ShieldCheck className="w-10 h-10 text-amber-600 mx-auto animate-pulse" />
              <h1 className="font-display text-lg font-extrabold text-slate-950">
                Verificando dispositivo autorizado...
              </h1>
              <p className="text-xs text-slate-600 leading-relaxed">
                Comprobando tu lista de dispositivos autorizados en la base de datos (máximo 3 dispositivos por administrador).
              </p>
            </div>
          </div>
        ) : adminDeviceLock.status === 'blocked' ? (
          <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
            <div className="max-w-md w-full bg-white border border-rose-200 rounded-3xl p-7 text-center space-y-4 shadow-lg">
              <Lock className="w-10 h-10 text-rose-600 mx-auto" />
              <h1 className="font-display text-xl font-extrabold text-slate-950">
                Límite de dispositivos administrativos alcanzado (3/3)
              </h1>
              <p className="text-xs text-slate-700 leading-relaxed">
                {adminDeviceLock.error ||
                  'Los administradores solo pueden tener hasta 3 dispositivos autorizados para usar la consola administrativa.'}
              </p>
              {adminDeviceLock.info && (
                <div className="text-left p-3.5 rounded-2xl bg-slate-50 border border-slate-200 text-[11px] font-mono space-y-1.5 text-slate-700">
                  <p>
                    <span className="font-bold text-slate-950">Colección Firebase:</span>{' '}
                    {adminDeviceLock.info.collectionName || 'administradores'}
                  </p>
                  <p>
                    <span className="font-bold text-slate-950">Dispositivos registrados:</span>{' '}
                    {adminDeviceLock.info.usedDevices ?? 3}/{adminDeviceLock.info.maxDevices ?? 3}
                  </p>
                  {adminDeviceLock.info.boundAdminEmail && (
                    <p>
                      <span className="font-bold text-slate-950">Administrador:</span>{' '}
                      {adminDeviceLock.info.boundAdminEmail}
                    </p>
                  )}
                  {Array.isArray(adminDeviceLock.info.devices) && adminDeviceLock.info.devices.length > 0 && (
                    <div className="pt-1 space-y-1 border-t border-slate-200">
                      {adminDeviceLock.info.devices.map((dev, idx) => (
                        <p key={dev.id} className="truncate">
                          #{idx + 1}: {dev.name} · IP {dev.lastAccessIp || dev.ip}
                        </p>
                      ))}
                    </div>
                  )}
                  {adminDeviceLock.info.currentIp && (
                    <p>
                      <span className="font-bold text-rose-700">Tu IP actual:</span>{' '}
                      {adminDeviceLock.info.currentIp}
                    </p>
                  )}
                  <p className="text-[10px] font-sans text-slate-600 pt-1">
                    Para usar este equipo, abre la consola en uno de tus 3 dispositivos autorizados y desvincula uno en Configuración.
                  </p>
                </div>
              )}
              <div className="flex flex-wrap justify-center gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => handleSwitchModule('compradores')}
                  className="px-4 py-2 rounded-xl bg-amber-400 text-slate-950 text-xs font-bold cursor-pointer"
                >
                  Ir a Compradores
                </button>
                <button
                  type="button"
                  onClick={() => handleSwitchModule('comercios')}
                  className="px-4 py-2 rounded-xl bg-slate-100 text-slate-900 text-xs font-bold cursor-pointer"
                >
                  Ir a Comercios
                </button>
                <button
                  type="button"
                  onClick={() => void handleLogout()}
                  className="px-4 py-2 rounded-xl bg-rose-600 text-white text-xs font-bold cursor-pointer"
                >
                  Cerrar sesión
                </button>
              </div>
            </div>
          </div>
        ) : (
          <AdminConsole
            key={userCtx.uid}
            adminUid={userCtx.uid}
            adminEmail={userCtx.email}
            adminName={userCtx.adminName}
            adminRole={userCtx.adminRole || 'admin'}
            deviceLockInfo={adminDeviceLock.info}
            exchangeRate={exchangeRate}
            onRefreshRate={() => refreshRate(true)}
            unreadNotifications={unreadNotifications}
            onOpenNotifications={() => setNotificationsOpen(true)}
            onLogout={() => void handleLogout()}
            onSwitchModule={handleSwitchModule}
          />
        )
      ) : activeModule === 'comercios' ? (
        !userCtx?.merchant ? (
          <div className="min-h-screen flex flex-col">
            {userCtx?.isAdmin && (
              <div className="bg-slate-950 text-amber-300 px-4 py-2 text-xs flex items-center justify-between">
                <span>Sesión administrativa activa ({userCtx.email})</span>
                <button
                  type="button"
                  onClick={() => handleSwitchModule('admin')}
                  className="px-3 py-1 rounded-lg bg-amber-400 text-slate-950 font-bold cursor-pointer inline-flex items-center gap-1"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  Volver a Admin
                </button>
              </div>
            )}
            <AuthPortal
              exchangeRate={exchangeRate}
              geoStatus={geoStatus}
              onOpenPublicStore={handleOpenPublicStore}
              onAuthenticated={(authenticatedMerchant) => {
                if (auth.currentUser) {
                  setFirebaseUser(auth.currentUser);
                }
                setUserCtx((prev) =>
                  prev
                    ? {
                        ...prev,
                        merchant: authenticatedMerchant,
                        isAdmin: prev.isAdmin || authenticatedMerchant.isAdmin,
                        adminRole:
                          prev.adminRole || authenticatedMerchant.adminRole || null,
                      }
                    : {
                        uid: authenticatedMerchant.id,
                        email: authenticatedMerchant.email,
                        buyer: null,
                        merchant: authenticatedMerchant,
                        isAdmin: authenticatedMerchant.isAdmin,
                        adminRole: authenticatedMerchant.adminRole || null,
                        adminName: authenticatedMerchant.sellerName,
                      }
                );
              }}
              onSwitchToBuyer={() => handleSwitchModule('compradores')}
            />
          </div>
        ) : (
          <MerchantDashboard
            key={userCtx.merchant.id}
            merchant={userCtx.merchant}
            exchangeRate={exchangeRate}
            onRefreshRate={() => refreshRate(true)}
            onMerchantUpdated={(updated) =>
              setUserCtx((prev) => (prev ? { ...prev, merchant: updated } : prev))
            }
            onOpenPublicStore={handleOpenPublicStore}
            onLogout={() => void handleLogout()}
            unreadNotifications={unreadNotifications}
            onOpenNotifications={() => setNotificationsOpen(true)}
            canAccessAdmin={userCtx.isAdmin}
            onSwitchModule={handleSwitchModule}
          />
        )
      ) : !guestBuyerActive && (!userCtx?.buyer || userCtx.buyer.kycStatus !== 'approved') ? (
        <div className="min-h-screen flex flex-col">
          {(userCtx?.isAdmin || userCtx?.merchant) && (
            <div className="bg-slate-950 text-amber-300 px-4 py-2 text-xs flex flex-wrap items-center justify-between gap-2">
              <span>
                Sesión detectada ({firebaseUser?.email}) sin perfil comprador verificado aún.
              </span>
              <div className="flex items-center gap-2">
                {userCtx?.merchant && (
                  <button
                    type="button"
                    onClick={() => handleSwitchModule('comercios')}
                    className="px-3 py-1 rounded-lg bg-white text-slate-950 font-bold cursor-pointer"
                  >
                    Ir a mi Comercio
                  </button>
                )}
                {userCtx?.isAdmin && (
                  <button
                    type="button"
                    onClick={() => handleSwitchModule('admin')}
                    className="px-3 py-1 rounded-lg bg-amber-400 text-slate-950 font-bold cursor-pointer"
                  >
                    Ir a Consola Admin
                  </button>
                )}
              </div>
            </div>
          )}
          <BuyerAuthAndKyc
            buyer={userCtx?.buyer || null}
            onAuthenticated={(authenticatedBuyer) => {
              setGuestBuyerActive(false);
              if (auth.currentUser) {
                setFirebaseUser(auth.currentUser);
              }
              setUserCtx((prev) =>
                prev
                  ? { ...prev, buyer: authenticatedBuyer }
                  : {
                      uid: authenticatedBuyer.id,
                      email: authenticatedBuyer.email,
                      buyer: authenticatedBuyer,
                      merchant: null,
                      isAdmin: false,
                      adminRole: null,
                      adminName: authenticatedBuyer.fullName,
                    }
              );
            }}
            onEnterAsGuest={() => setGuestBuyerActive(true)}
            onSwitchToMerchant={() => handleSwitchModule('comercios')}
          />
        </div>
      ) : (
        <BuyerMarketplace
          key={userCtx?.buyer?.kycStatus === 'approved' ? userCtx.buyer.id : 'guest_invitado_ve'}
          buyer={
            userCtx?.buyer && userCtx.buyer.kycStatus === 'approved'
              ? userCtx.buyer
              : guestBuyerAccount
          }
          isGuest={!(userCtx?.buyer && userCtx.buyer.kycStatus === 'approved')}
          onBuyerUpdated={(updatedBuyer) => {
            if (userCtx?.buyer && userCtx.buyer.kycStatus === 'approved') {
              setUserCtx((prev) => (prev ? { ...prev, buyer: updatedBuyer } : prev));
            } else {
              setGuestBuyerAccount(updatedBuyer);
            }
          }}
          onExitGuest={() => setGuestBuyerActive(false)}
          exchangeRate={exchangeRate}
          onRefreshRate={() => void refreshRate(true)}
          unreadNotifications={unreadNotifications}
          onOpenNotifications={() => setNotificationsOpen(true)}
          initialStoreSlug={publicStoreSlug || pendingStoreSlug}
          canAccessMerchant={Boolean(userCtx?.merchant)}
          canAccessAdmin={Boolean(userCtx?.isAdmin)}
          onSwitchModule={handleSwitchModule}
        />
      )}

      {urlResetCode && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white rounded-3xl border border-slate-200 shadow-2xl p-6 space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <span className="p-2 rounded-xl bg-amber-400 text-slate-950">
                  <KeyRound className="w-4 h-4" />
                </span>
                <div>
                  <h2 className="font-display text-base font-extrabold text-slate-950">
                    Crear nueva contraseña
                  </h2>
                  {urlResetEmail && (
                    <p className="text-xs text-slate-500">{urlResetEmail}</p>
                  )}
                </div>
              </div>
            </div>

            {urlResetError && (
              <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs font-semibold text-rose-900">
                {urlResetError}
              </div>
            )}

            {urlResetDone ? (
              <div className="space-y-3">
                <p className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs font-semibold text-emerald-900">
                  ¡Contraseña actualizada! Ya puedes iniciar sesión con tu nueva clave.
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setUrlResetCode(null);
                    syncUrl(activeModule, null);
                  }}
                  className="w-full py-2.5 rounded-xl bg-slate-950 text-amber-300 text-xs font-extrabold cursor-pointer"
                >
                  Continuar a AlExpressVE
                </button>
              </div>
            ) : (
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  setUrlResetError(null);
                  if (urlResetPassword.length < 8) {
                    setUrlResetError('La contraseña debe tener al menos 8 caracteres.');
                    return;
                  }
                  if (urlResetPassword !== urlResetConfirm) {
                    setUrlResetError('Las contraseñas no coinciden.');
                    return;
                  }
                  setUrlResetBusy(true);
                  try {
                    await completePasswordResetWithOobCode(urlResetCode, urlResetPassword);
                    setUrlResetDone(true);
                  } catch (err) {
                    setUrlResetError(
                      err instanceof Error ? err.message : 'No se pudo actualizar la contraseña.'
                    );
                  } finally {
                    setUrlResetBusy(false);
                  }
                }}
                className="space-y-3"
              >
                <div>
                  <label className="block text-xs font-bold text-slate-700">Nueva contraseña</label>
                  <PasswordInput
                    required
                    minLength={8}
                    autoComplete="new-password"
                    value={urlResetPassword}
                    onChange={(e) => setUrlResetPassword(e.target.value)}
                    placeholder="Mínimo 8 caracteres"
                    className="mt-1 w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-xl"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700">Confirmar contraseña</label>
                  <PasswordInput
                    required
                    minLength={8}
                    autoComplete="new-password"
                    value={urlResetConfirm}
                    onChange={(e) => setUrlResetConfirm(e.target.value)}
                    placeholder="Repite la contraseña"
                    className="mt-1 w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-xl"
                  />
                </div>
                <div className="flex gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      setUrlResetCode(null);
                      syncUrl(activeModule, null);
                    }}
                    className="px-4 py-2.5 rounded-xl border border-slate-300 text-xs font-bold text-slate-700 cursor-pointer"
                  >
                    Cancelar
                  </button>
                  <button
                    type="submit"
                    disabled={urlResetBusy}
                    className="flex-1 py-2.5 rounded-xl bg-slate-950 text-amber-300 text-xs font-extrabold cursor-pointer disabled:opacity-60"
                  >
                    {urlResetBusy ? 'Guardando...' : 'Guardar nueva contraseña'}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}

      {!shouldRequirePinGate && (
        <>
          <NotificationsPanel
            open={notificationsOpen}
            onClose={() => setNotificationsOpen(false)}
            notifications={notifications}
            prefs={userCtx?.buyer?.notificationPrefs}
            onSavePrefs={
              userCtx?.buyer
                ? async (nextPrefs) => {
                    const buyerId = userCtx.buyer!.id;
                    await updateBuyerNotificationPrefs(buyerId, nextPrefs);
                    setUserCtx((prev) =>
                      prev && prev.buyer
                        ? { ...prev, buyer: { ...prev.buyer, notificationPrefs: nextPrefs } }
                        : prev
                    );
                  }
                : undefined
            }
          />

          <HelpAssistant
            screen={helpScreen}
            docType={userCtx?.merchant?.docType}
            isAndroid={device.isAndroid}
            merchant={userCtx?.merchant}
            buyer={
              userCtx?.buyer && userCtx.buyer.kycStatus === 'approved' ? userCtx.buyer : null
            }
          />

          <AppPermissionsModal />
        </>
      )}

      {!shouldRequirePinGate && liveToast && (
        <div className="fixed top-3 left-1/2 -translate-x-1/2 z-50 w-[calc(100%-1.5rem)] max-w-md pointer-events-auto">
          <div className="rounded-2xl bg-slate-950 text-white border border-amber-400/70 shadow-2xl p-3.5 flex items-start gap-3">
            <AlExpressLogoMark className="w-9 h-9 rounded-xl shrink-0" />
            <button
              type="button"
              onClick={() => {
                setLiveToast(null);
                setNotificationsOpen(true);
              }}
              className="flex-1 text-left min-w-0 cursor-pointer"
            >
              <p className="text-xs font-extrabold text-amber-300 truncate">{liveToast.title}</p>
              <p className="text-[11px] text-slate-200 mt-0.5 line-clamp-2 leading-snug">
                {liveToast.body}
              </p>
            </button>
            <button
              type="button"
              onClick={() => setLiveToast(null)}
              aria-label="Cerrar alerta"
              className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}
      </Suspense>
    </>
  );
}
