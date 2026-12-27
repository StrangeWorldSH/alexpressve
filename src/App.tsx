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
  completePasswordResetWithOobCode,
  createOrUpdateUserPin,
  createSupportTicket,
  detectUserContext,
  fetchClientIpInfo,
  getExchangeRate,
  isRegistrationAuthTransition,
  logoutFirebase,
  mapFirebaseError,
  MAX_ADMIN_DEVICES,
  recoverRevokeAdminDevice,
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
import { detectDeviceContext, isCapacitorNativeApp, registerNativePushNotificationsIfAvailable, subscribeCapacitorAppPause } from './lib/device';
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

  // The installed Android app locks again whenever it leaves the foreground.
  useEffect(() => {
    if (!isCapacitorNativeApp()) return;
    return subscribeCapacitorAppPause(() => {
      setPinGate((prev) =>
        prev.uid && prev.status === 'unlocked'
          ? { uid: prev.uid, status: 'locked', error: null }
          : prev
      );
    });
  }, []);

  const [exchangeRate, setExchangeRate] = useState<ExchangeRateInfo | null>(null);
  const [quotaExceeded, setQuotaExceeded] = useState(false);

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
    status:
      | 'idle'
      | 'checking'
      | 'allowed'
      | 'unauthorized'
      | 'email_unverified'
      | 'claims_outdated'
      | 'uid_not_configured'
      | 'uid_mismatch'
      | 'revoked'
      | 'limit_reached'
      | 'temporary_error';
    info: AdminDeviceLockStatus | null;
    error?: string;
  }>({ status: 'idle', info: null });
  const [adminDeviceRetryTick, setAdminDeviceRetryTick] = useState(0);
  const [adminRecoverBusyId, setAdminRecoverBusyId] = useState<string | null>(null);
  const [adminRecoverFeedback, setAdminRecoverFeedback] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);
  const [adminRefreshingSession, setAdminRefreshingSession] = useState(false);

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

  // Firebase auth state listener (with fail-safe boot timeout for slow static hosts)
  useEffect(() => {
    let active = true;
    const bootFailsafeTimer = window.setTimeout(() => {
      if (active) setCheckingAuth(false);
    }, 4500);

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

  // Enforce max authorized devices per admin (MAX_ADMIN_DEVICES = 7) whenever an admin opens the Admin Console (after 6-digit PIN unlock)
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

    const mapCodeToStatus = (code?: string) => {
      switch (code) {
        case 'ADMIN_EMAIL_UNVERIFIED':
          return 'email_unverified' as const;
        case 'ADMIN_CLAIMS_OUTDATED':
          return 'claims_outdated' as const;
        case 'ADMIN_UID_NOT_CONFIGURED':
          return 'uid_not_configured' as const;
        case 'ADMIN_UID_MISMATCH':
          return 'uid_mismatch' as const;
        case 'ADMIN_UNAUTHORIZED':
          return 'unauthorized' as const;
        case 'ADMIN_DEVICE_REVOKED':
          return 'revoked' as const;
        case 'ADMIN_DEVICE_LOCKED':
          return 'limit_reached' as const;
        case 'TEMPORARY_FIREBASE_ERROR':
          return 'temporary_error' as const;
        default:
          return 'temporary_error' as const;
      }
    };

    verifyOrBindAdminDevice({
      uid: userCtx.uid,
      email: userCtx.email,
      name: userCtx.adminName,
    })
      .then((res) => {
        if (cancelled) return;
        if (res.allowed) {
          setAdminRecoverFeedback(null);
          setAdminDeviceLock({ status: 'allowed', info: res });
          return;
        }
        const status = mapCodeToStatus(res.code);
        const maxDev = res.maxDevices || MAX_ADMIN_DEVICES;
        setAdminDeviceLock({
          status,
          info: res,
          error:
            res.reason ||
            (status === 'limit_reached'
              ? `Límite de dispositivos administrativos alcanzado (${res.usedDevices ?? maxDev}/${maxDev}).`
              : 'No se pudo autorizar el acceso administrativo para este dispositivo.'),
        });
      })
      .catch((err) => {
        if (cancelled) return;
        const e = err as { status?: number; payload?: { code?: string; reason?: string; error?: string }; message?: string };
        const payloadCode = e?.payload?.code;
        const status = payloadCode
          ? mapCodeToStatus(payloadCode)
          : e?.status === 401 || e?.status === 403
            ? 'unauthorized'
            : 'temporary_error';
        setAdminDeviceLock({
          status,
          info: null,
          error:
            e?.payload?.reason ||
            e?.payload?.error ||
            (err instanceof Error
              ? err.message
              : 'No se pudo verificar los dispositivos autorizados para la consola administrativa.'),
        });
      });

    return () => {
      cancelled = true;
    };
  }, [
    checkingAuth,
    activeModule,
    firebaseUser,
    userCtx?.isAdmin,
    userCtx?.uid,
    userCtx?.email,
    userCtx?.adminName,
    pinGate.uid,
    pinGate.status,
    adminDeviceRetryTick,
  ]);

  const handleRefreshAdminSession = useCallback(async () => {
    if (!firebaseUser) return;
    setAdminRefreshingSession(true);
    setAdminRecoverFeedback(null);
    try {
      await firebaseUser.reload().catch(() => undefined);
      await firebaseUser.getIdToken(true);
      const refreshedCtx = await detectUserContext(firebaseUser);
      setUserCtx(refreshedCtx);
      setAdminDeviceRetryTick((prev) => prev + 1);
    } catch (err) {
      setAdminRecoverFeedback({
        type: 'error',
        message:
          err instanceof Error
            ? err.message
            : 'No se pudo actualizar la sesión. Intenta cerrar sesión e iniciar de nuevo.',
      });
    } finally {
      setAdminRefreshingSession(false);
    }
  }, [firebaseUser]);

  const handleRecoverRevokeDevice = useCallback(
    async (targetDeviceId: string, deviceName: string) => {
      setAdminRecoverBusyId(targetDeviceId);
      setAdminRecoverFeedback(null);
      try {
        await recoverRevokeAdminDevice({
          targetDeviceId,
          reason: `Recuperación segura de acceso por superadministrador (dispositivo "${deviceName}")`,
        });
        setAdminRecoverFeedback({
          type: 'success',
          message: `Dispositivo "${deviceName}" revocado correctamente. Reintentando acceso en este equipo...`,
        });
        setAdminDeviceRetryTick((prev) => prev + 1);
      } catch (err) {
        setAdminRecoverFeedback({
          type: 'error',
          message:
            err instanceof Error
              ? err.message
              : 'No se pudo revocar el dispositivo para recuperar el acceso.',
        });
      } finally {
        setAdminRecoverBusyId(null);
      }
    },
    []
  );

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

  const resolvedPinGateMode: 'checking' | 'create' | 'unlock' | 'biometric' | 'error' =
    !activeSignedInUid ||
    pinGate.uid !== activeSignedInUid ||
    pinGate.status === 'idle' ||
    pinGate.status === 'checking'
      ? 'checking'
      : pinGate.status === 'needs_setup'
        ? 'create'
        : pinGate.status === 'error'
          ? 'error'
          : isCapacitorNativeApp()
            ? 'biometric'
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
                setPinGate({
                  uid: activeSignedInUid,
                  status: isCapacitorNativeApp() ? 'locked' : 'unlocked',
                  error: null,
                });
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
              {userCtx?.adminAuthIssue === 'email_unverified' ? (
                <>
                  <AlertCircle className="w-10 h-10 text-amber-600 mx-auto" />
                  <h1 className="font-display text-xl font-extrabold text-slate-950">
                    Correo electrónico no verificado
                  </h1>
                  <p className="text-xs text-slate-600 leading-relaxed">
                    Tu cuenta administrativa secundaria ({firebaseUser.email}) requiere correo electrónico verificado en Firebase Authentication.
                  </p>
                </>
              ) : userCtx?.adminAuthIssue === 'uid_not_configured' ? (
                <>
                  <KeyRound className="w-10 h-10 text-amber-600 mx-auto" />
                  <h1 className="font-display text-xl font-extrabold text-slate-950">
                    UID permanente no configurado en el servidor
                  </h1>
                  <p className="text-xs text-slate-600 leading-relaxed">
                    El servidor requiere configurar el UID permanente de Firebase Authentication para esta cuenta Super Admin oficial antes de otorgar acceso.
                  </p>
                </>
              ) : userCtx?.adminAuthIssue === 'uid_mismatch' ? (
                <>
                  <ShieldAlert className="w-10 h-10 text-rose-600 mx-auto" />
                  <h1 className="font-display text-xl font-extrabold text-slate-950">
                    UID no autorizado para esta cuenta
                  </h1>
                  <p className="text-xs text-slate-600 leading-relaxed">
                    El identificador permanente (UID) de la sesión no coincide con el UID autorizado para esta cuenta Super Admin. Acceso bloqueado por seguridad.
                  </p>
                </>
              ) : userCtx?.adminAuthIssue === 'claims_outdated' ? (
                <>
                  <KeyRound className="w-10 h-10 text-amber-600 mx-auto" />
                  <h1 className="font-display text-xl font-extrabold text-slate-950">
                    Permisos administrativos desactualizados (Custom Claims)
                  </h1>
                  <p className="text-xs text-slate-600 leading-relaxed">
                    Tu sesión ({firebaseUser.email}) aún no contiene los Custom Claims administrativos firmados por el servidor (<span className="font-mono">admin: true</span>). Ejecuta la sincronización de claims con los UID permanentes verificados y pulsa «Actualizar sesión y reintentar».
                  </p>
                </>
              ) : (
                <>
                  <ShieldCheck className="w-10 h-10 text-rose-600 mx-auto" />
                  <h1 className="font-display text-xl font-extrabold text-slate-950">
                    Acceso administrativo no autorizado
                  </h1>
                  <p className="text-xs text-slate-600 leading-relaxed">
                    Tu sesión actual ({firebaseUser.email}) no tiene privilegios de administrador activos en AlExpressVE (<span className="font-mono">admins_alexpress</span>).
                  </p>
                </>
              )}
              {adminRecoverFeedback && (
                <p
                  className={`text-[11px] font-semibold px-3 py-2 rounded-xl border ${
                    adminRecoverFeedback.type === 'success'
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                      : 'bg-rose-50 border-rose-200 text-rose-700'
                  }`}
                >
                  {adminRecoverFeedback.message}
                </p>
              )}
              <div className="flex flex-wrap justify-center gap-2 pt-2">
                <button
                  type="button"
                  disabled={adminRefreshingSession}
                  onClick={() => void handleRefreshAdminSession()}
                  className="px-4 py-2 rounded-xl bg-slate-900 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
                >
                  {adminRefreshingSession ? 'Actualizando...' : 'Actualizar sesión y reintentar'}
                </button>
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
                Comprobando tu lista de dispositivos autorizados en la base de datos (máximo {MAX_ADMIN_DEVICES} dispositivos por administrador).
              </p>
            </div>
          </div>
        ) : adminDeviceLock.status !== 'allowed' ? (
          <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
            <div className="max-w-lg w-full bg-white border border-rose-200 rounded-3xl p-7 text-center space-y-4 shadow-lg">
              {(() => {
                const status = adminDeviceLock.status;
                const maxDev = adminDeviceLock.info?.maxDevices ?? MAX_ADMIN_DEVICES;
                const usedDev =
                  adminDeviceLock.info?.usedDevices ??
                  adminDeviceLock.info?.devices?.length ??
                  0;
                const canRecover =
                  Boolean(adminDeviceLock.info?.canRecover) || userCtx?.adminRole === 'super_admin';

                const heading =
                  status === 'limit_reached'
                    ? `Límite de dispositivos administrativos alcanzado (${usedDev}/${maxDev})`
                    : status === 'revoked'
                      ? 'Dispositivo revocado'
                      : status === 'email_unverified'
                        ? 'Correo electrónico no verificado'
                        : status === 'uid_not_configured'
                          ? 'UID permanente no configurado en el servidor'
                          : status === 'uid_mismatch'
                            ? 'UID no autorizado para esta cuenta'
                            : status === 'claims_outdated'
                              ? 'Permisos administrativos desactualizados (Custom Claims)'
                              : status === 'unauthorized'
                                ? 'Acceso administrativo no autorizado'
                                : 'Error temporal verificando acceso administrativo';

                const IconComp =
                  status === 'limit_reached'
                    ? Lock
                    : status === 'revoked'
                      ? Ban
                      : status === 'email_unverified' || status === 'temporary_error'
                        ? AlertCircle
                        : status === 'claims_outdated' || status === 'uid_not_configured'
                          ? KeyRound
                          : ShieldAlert;

                const iconColor =
                  status === 'temporary_error' ||
                  status === 'email_unverified' ||
                  status === 'claims_outdated' ||
                  status === 'uid_not_configured'
                    ? 'text-amber-600'
                    : 'text-rose-600';

                return (
                  <>
                    <IconComp className={`w-10 h-10 ${iconColor} mx-auto`} />
                    <h1 className="font-display text-xl font-extrabold text-slate-950">
                      {heading}
                    </h1>
                    <p className="text-xs text-slate-700 leading-relaxed">
                      {adminDeviceLock.error ||
                        (status === 'limit_reached'
                          ? `Los administradores solo pueden tener hasta ${maxDev} dispositivos autorizados para usar la consola administrativa.`
                          : 'No se pudo validar tu acceso administrativo en este momento.')}
                    </p>
                    {adminRecoverFeedback && (
                      <p
                        className={`text-[11px] font-semibold px-3 py-2 rounded-xl border ${
                          adminRecoverFeedback.type === 'success'
                            ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                            : 'bg-rose-50 border-rose-200 text-rose-700'
                        }`}
                      >
                        {adminRecoverFeedback.message}
                      </p>
                    )}
                    {adminDeviceLock.info && (
                      <div className="text-left p-3.5 rounded-2xl bg-slate-50 border border-slate-200 text-[11px] font-mono space-y-2 text-slate-700">
                        <p>
                          <span className="font-bold text-slate-950">Colección Firebase:</span>{' '}
                          {adminDeviceLock.info.collectionName || 'administradores'}
                        </p>
                        <p>
                          <span className="font-bold text-slate-950">Dispositivos registrados:</span>{' '}
                          {usedDev}/{maxDev}
                        </p>
                        {adminDeviceLock.info.boundAdminEmail && (
                          <p>
                            <span className="font-bold text-slate-950">Administrador:</span>{' '}
                            {adminDeviceLock.info.boundAdminEmail}
                          </p>
                        )}
                        {Array.isArray(adminDeviceLock.info.devices) &&
                          adminDeviceLock.info.devices.length > 0 && (
                            <div className="pt-2 space-y-1.5 border-t border-slate-200">
                              <p className="font-sans text-[11px] font-bold text-slate-900">
                                Dispositivos registrados ({adminDeviceLock.info.devices.length}/{maxDev})
                              </p>
                              {adminDeviceLock.info.devices.map((dev, idx) => (
                                <div
                                  key={dev.id}
                                  className="flex items-center justify-between gap-2 p-2 rounded-xl bg-white border border-slate-200"
                                >
                                  <div className="min-w-0">
                                    <p className="truncate font-bold text-slate-900">
                                      #{idx + 1}: {dev.name}
                                    </p>
                                    <p className="truncate text-[10px] text-slate-500">
                                      IP {dev.lastAccessIp || dev.ip} ·{' '}
                                      {dev.lastPingAt
                                        ? new Date(dev.lastPingAt).toLocaleDateString('es-VE')
                                        : 'Sin actividad reciente'}
                                      {dev.status ? ` · ${dev.status.toUpperCase()}` : ''}
                                    </p>
                                  </div>
                                  {status === 'limit_reached' &&
                                    canRecover &&
                                    adminDeviceLock.info!.devices!.length > 1 && (
                                      <button
                                        type="button"
                                        disabled={adminRecoverBusyId === dev.id}
                                        onClick={() =>
                                          void handleRecoverRevokeDevice(dev.id, dev.name)
                                        }
                                        className="shrink-0 px-2.5 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-sans font-bold text-[10px] cursor-pointer disabled:opacity-50"
                                      >
                                        {adminRecoverBusyId === dev.id
                                          ? 'Revocando...'
                                          : 'Revocar'}
                                      </button>
                                    )}
                                </div>
                              ))}
                            </div>
                          )}
                        {adminDeviceLock.info.currentIp && (
                          <p>
                            <span className="font-bold text-rose-700">Tu IP actual:</span>{' '}
                            {adminDeviceLock.info.currentIp}
                          </p>
                        )}
                        {status === 'limit_reached' && (
                          <p className="text-[10px] font-sans text-slate-600 pt-1">
                            {canRecover
                              ? `Como Super Administrador puedes revocar un dispositivo antiguo arriba para liberar un cupo (máx. ${maxDev}) y volver a entrar desde este equipo.`
                              : `Para usar este equipo, abre la consola en uno de tus ${maxDev} dispositivos autorizados y desvincula uno en Configuración, o solicita a un Super Administrador que revoque un equipo obsoleto.`}
                          </p>
                        )}
                      </div>
                    )}
                    <div className="flex flex-wrap justify-center gap-2 pt-2">
                      <button
                        type="button"
                        disabled={adminRefreshingSession}
                        onClick={() => void handleRefreshAdminSession()}
                        className="px-4 py-2 rounded-xl bg-slate-900 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
                      >
                        {adminRefreshingSession
                          ? 'Actualizando...'
                          : status === 'claims_outdated'
                            ? 'Actualizar sesión y reintentar'
                            : 'Reintentar'}
                      </button>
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
                  </>
                );
              })()}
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
                        adminRole: prev.adminRole || null,
                      }
                    : {
                        uid: authenticatedMerchant.id,
                        email: authenticatedMerchant.email,
                        buyer: null,
                        merchant: authenticatedMerchant,
                        isAdmin: false,
                        adminRole: null,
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
