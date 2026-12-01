import { useCallback, useEffect, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import { AuthPortal } from './components/AuthPortal';
import { HelpAssistant } from './components/HelpAssistant';
import { MerchantDashboard } from './components/MerchantDashboard';
import { PublicStorefront } from './components/PublicStorefront';
import {
  checkVenezuelaGeo,
  getExchangeRate,
  loadMerchantByUid,
  logoutFirebase,
  processGoogleRedirectResult,
  subscribeMerchantProfile,
} from './lib/api';
import { detectDeviceContext } from './lib/device';
import { auth } from './lib/firebase';
import type { ExchangeRateInfo, GeoCheckResult, MerchantAccount } from './types';

function readStoreSlugFromUrl(): string | null {
  if (typeof window === 'undefined') return null;
  const params = new URLSearchParams(window.location.search);
  const slug = params.get('tienda');
  return slug && slug.trim() ? slug.trim() : null;
}

export default function App() {
  const [merchant, setMerchant] = useState<MerchantAccount | null>(null);
  const [pendingGoogleUser, setPendingGoogleUser] = useState<User | null>(null);
  const [exchangeRate, setExchangeRate] = useState<ExchangeRateInfo | null>(null);
  const [geoStatus, setGeoStatus] = useState<GeoCheckResult | null>(null);
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [quotaExceeded, setQuotaExceeded] = useState(false);
  const [publicStoreSlug, setPublicStoreSlug] = useState<string | null>(() => readStoreSlugFromUrl());

  const device = detectDeviceContext();

  const refreshRate = useCallback(async (forceFresh = false) => {
    try {
      const info = await getExchangeRate(forceFresh);
      setExchangeRate(info);
    } catch {
      // Keep prior rate or null
    }
  }, []);

  useEffect(() => {
    const onPopState = () => setPublicStoreSlug(readStoreSlugFromUrl());
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useEffect(() => {
    const onQuotaExceeded = () => setQuotaExceeded(true);
    window.addEventListener('gmp-quota-exceeded', onQuotaExceeded);
    return () => window.removeEventListener('gmp-quota-exceeded', onQuotaExceeded);
  }, []);

  // Real-time USD/VES exchange rate polling every 25s + on window focus
  useEffect(() => {
    refreshRate(true);
    const intervalId = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        refreshRate(true);
      }
    }, 25000);
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        refreshRate(true);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [refreshRate]);

  useEffect(() => {
    let active = true;
    checkVenezuelaGeo()
      .then((res) => {
        if (active) setGeoStatus(res);
      })
      .catch(() => undefined);

    processGoogleRedirectResult(device.deviceName)
      .then((redirectRes) => {
        if (!active || !redirectRes) return;
        if (redirectRes.status === 'authenticated') {
          setMerchant(redirectRes.merchant);
          setPendingGoogleUser(null);
          setCheckingAuth(false);
        } else {
          setPendingGoogleUser(redirectRes.user);
          setCheckingAuth(false);
        }
      })
      .catch(() => undefined);

    const unsub = onAuthStateChanged(auth, async (user) => {
      if (!active) return;
      if (!user) {
        setMerchant(null);
        setPendingGoogleUser(null);
        setCheckingAuth(false);
        return;
      }
      try {
        const loaded = await loadMerchantByUid(user.uid);
        if (!active) return;
        if (loaded) {
          setMerchant(loaded);
          setPendingGoogleUser(null);
        } else {
          setMerchant(null);
          setPendingGoogleUser(user);
        }
      } catch {
        if (active) {
          setMerchant(null);
        }
      } finally {
        if (active) setCheckingAuth(false);
      }
    });
    return () => {
      active = false;
      unsub();
    };
  }, [device.deviceName]);

  useEffect(() => {
    if (!merchant?.id) return;
    const unsubProfile = subscribeMerchantProfile(merchant.id, setMerchant);
    return () => unsubProfile();
  }, [merchant?.id]);

  const handleOpenPublicStore = (slug: string) => {
    const nextUrl = `${window.location.pathname}?tienda=${encodeURIComponent(slug)}`;
    window.history.pushState({}, '', nextUrl);
    setPublicStoreSlug(slug);
  };

  const handleExitPublicStore = () => {
    window.history.pushState({}, '', window.location.pathname);
    setPublicStoreSlug(null);
  };

  const handleLogout = async () => {
    await logoutFirebase();
    setMerchant(null);
    setPendingGoogleUser(null);
  };

  if (publicStoreSlug) {
    return (
      <PublicStorefront
        slug={publicStoreSlug}
        exchangeRate={exchangeRate}
        onExitStorefront={handleExitPublicStore}
      />
    );
  }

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
          <div className="flex items-center gap-3 text-sm font-semibold text-slate-600 bg-white border border-slate-200 px-5 py-4 rounded-2xl shadow-sm">
            <img
              src="./assets/aistudio/favicon_36039323.jpeg"
              alt="AlExpressVE"
              className="w-10 h-10 rounded-xl object-cover border border-slate-200"
            />
            <span>Cargando sesión de AlExpressVE...</span>
          </div>
        </div>
      ) : !merchant ? (
        <AuthPortal
          exchangeRate={exchangeRate}
          geoStatus={geoStatus}
          pendingGoogleUser={pendingGoogleUser}
          onOpenPublicStore={handleOpenPublicStore}
          onAuthenticated={(authenticatedMerchant) => {
            setPendingGoogleUser(null);
            setMerchant(authenticatedMerchant);
          }}
        />
      ) : (
        <MerchantDashboard
          merchant={merchant}
          exchangeRate={exchangeRate}
          onRefreshRate={() => refreshRate(true)}
          onMerchantUpdated={setMerchant}
          onOpenPublicStore={handleOpenPublicStore}
          onLogout={handleLogout}
        />
      )}

      <HelpAssistant
        screen={merchant ? 'dashboard' : 'auth'}
        docType={merchant?.docType}
        isAndroid={device.isAndroid}
        merchantId={merchant?.id}
        merchant={merchant}
      />
    </>
  );
}
