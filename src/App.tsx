import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, signInWithEmailAndPassword, type User } from 'firebase/auth';
import { AlertCircle, ArrowLeft, KeyRound, Lock, ShieldCheck, Store, UserCheck } from 'lucide-react';
import { AdminConsole } from './components/AdminConsole';
import { AuthPortal } from './components/AuthPortal';
import { BuyerAuthAndKyc } from './components/BuyerAuthAndKyc';
import { BuyerMarketplace } from './components/BuyerMarketplace';
import { HelpAssistant } from './components/HelpAssistant';
import { MerchantDashboard } from './components/MerchantDashboard';
import { NotificationsPanel } from './components/NotificationsPanel';
import { PasswordInput } from './components/PasswordInput';
import { PublicStorefront } from './components/PublicStorefront';
import {
  checkVenezuelaGeo,
  detectUserContext,
  getExchangeRate,
  logoutFirebase,
  mapFirebaseError,
  sendResetPassword,
  subscribeBuyerProfile,
  subscribeMerchantProfile,
  subscribeUserNotifications,
  updateBuyerNotificationPrefs,
  type DetectedUserContext,
} from './lib/api';
import { detectDeviceContext } from './lib/device';
import { auth } from './lib/firebase';
import { triggerBrowserPushNotification } from './lib/notifications';
import type {
  AppModule,
  ExchangeRateInfo,
  GeoCheckResult,
  NotificationItem,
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
  const [activeModule, setActiveModule] = useState<AppModule>(() => readDefaultModule());
  const [publicStoreSlug, setPublicStoreSlug] = useState<string | null>(() => readStoreSlugFromUrl());
  const [pendingStoreSlug, setPendingStoreSlug] = useState<string | null>(() => readStoreSlugFromUrl());

  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [userCtx, setUserCtx] = useState<DetectedUserContext | null>(null);
  const [checkingAuth, setCheckingAuth] = useState(true);

  const [exchangeRate, setExchangeRate] = useState<ExchangeRateInfo | null>(null);
  const [geoStatus, setGeoStatus] = useState<GeoCheckResult | null>(null);
  const [quotaExceeded, setQuotaExceeded] = useState(false);

  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const seenNotificationIdsRef = useRef<Set<string> | null>(null);

  // Admin login form state
  const [adminEmail, setAdminEmail] = useState('');
  const [adminPassword, setAdminPassword] = useState('');
  const [adminAuthLoading, setAdminAuthLoading] = useState(false);
  const [adminAuthError, setAdminAuthError] = useState<string | null>(null);
  const [adminResetMsg, setAdminResetMsg] = useState<string | null>(null);

  const device = detectDeviceContext();

  const refreshRate = useCallback(async (forceFresh = false) => {
    try {
      const info = await getExchangeRate(forceFresh);
      setExchangeRate(info);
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
    window.history.pushState({}, '', nextUrl);
  }, []);

  const handleSwitchModule = useCallback(
    (mod: AppModule) => {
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
    const onPopState = () => {
      setActiveModule(readDefaultModule());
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

  // Real-time USD/VES exchange rate polling every 25s + visibility focus
  useEffect(() => {
    void refreshRate(true);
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

  // Venezuela geo check + Firebase auth state listener
  useEffect(() => {
    let active = true;
    checkVenezuelaGeo()
      .then((res) => {
        if (active) setGeoStatus(res);
      })
      .catch(() => undefined);

    const unsub = onAuthStateChanged(auth, async (user) => {
      if (!active) return;
      setFirebaseUser(user);
      if (!user) {
        setUserCtx(null);
        setNotifications([]);
        seenNotificationIdsRef.current = null;
        setCheckingAuth(false);
        return;
      }
      try {
        const detected = await detectUserContext(user);
        if (active) setUserCtx(detected);
      } catch {
        if (active) setUserCtx(null);
      } finally {
        if (active) setCheckingAuth(false);
      }
    });

    return () => {
      active = false;
      unsub();
    };
  }, []);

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

  // Live subscription to notifications + push alert on newly arrived unread notifications
  useEffect(() => {
    const uid = firebaseUser?.uid;
    if (!uid) return;
    const unsub = subscribeUserNotifications(uid, (items) => {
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
              userCtx?.buyer?.notificationPrefs,
              item.eventKey
            );
          }
        }
      }
    });
    return () => unsub();
  }, [firebaseUser?.uid, userCtx?.buyer?.notificationPrefs]);

  const unreadNotifications = useMemo(
    () => notifications.filter((n) => !n.read).length,
    [notifications]
  );

  const handleLogout = async () => {
    await logoutFirebase();
    setFirebaseUser(null);
    setUserCtx(null);
    setNotifications([]);
    seenNotificationIdsRef.current = null;
  };

  const handleAdminLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setAdminAuthError(null);
    setAdminResetMsg(null);
    setAdminAuthLoading(true);
    try {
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
      setAdminAuthLoading(false);
    }
  };

  const handleAdminResetPassword = async () => {
    if (!adminEmail.trim()) {
      setAdminAuthError('Escribe tu correo administrativo para recuperar la clave.');
      return;
    }
    setAdminAuthError(null);
    try {
      await sendResetPassword(adminEmail.trim().toLowerCase());
      setAdminResetMsg('Te enviamos un enlace de recuperación a tu correo.');
    } catch (err) {
      setAdminAuthError(mapFirebaseError(err));
    }
  };

  const handleRefreshContext = async () => {
    if (!auth.currentUser) return;
    const detected = await detectUserContext(auth.currentUser);
    setUserCtx(detected);
  };

  // Public storefront preview when visiting ?tienda=slug before approved buyer entry
  if (
    publicStoreSlug &&
    !(activeModule === 'compradores' && userCtx?.buyer?.kycStatus === 'approved')
  ) {
    return (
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

  return (
    <>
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
                    onClick={() => void handleAdminResetPassword()}
                    className="font-semibold text-slate-600 hover:text-slate-950 inline-flex items-center gap-1 cursor-pointer"
                  >
                    <KeyRound className="w-3.5 h-3.5" />
                    Olvidé mi contraseña
                  </button>
                </div>

                <button
                  type="submit"
                  disabled={adminAuthLoading}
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
        ) : (
          <AdminConsole
            key={userCtx.uid}
            adminUid={userCtx.uid}
            adminEmail={userCtx.email}
            adminName={userCtx.adminName}
            adminRole={userCtx.adminRole || 'admin'}
            exchangeRate={exchangeRate}
            onRefreshRate={() => refreshRate(true)}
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
      ) : !userCtx?.buyer || userCtx.buyer.kycStatus !== 'approved' ? (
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
              void handleRefreshContext();
            }}
            onSwitchToMerchant={() => handleSwitchModule('comercios')}
          />
        </div>
      ) : (
        <BuyerMarketplace
          key={userCtx.buyer.id}
          buyer={userCtx.buyer}
          onBuyerUpdated={(updatedBuyer) =>
            setUserCtx((prev) => (prev ? { ...prev, buyer: updatedBuyer } : prev))
          }
          exchangeRate={exchangeRate}
          onRefreshRate={() => void refreshRate(true)}
          unreadNotifications={unreadNotifications}
          onOpenNotifications={() => setNotificationsOpen(true)}
          initialStoreSlug={publicStoreSlug || pendingStoreSlug}
          canAccessMerchant={Boolean(userCtx.merchant)}
          canAccessAdmin={userCtx.isAdmin}
          onSwitchModule={handleSwitchModule}
        />
      )}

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
        buyer={userCtx?.buyer}
      />
    </>
  );
}
