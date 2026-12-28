import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import './index.css';
import { startAppUpdateMonitor } from './lib/appUpdates';
import { attemptChunkRecovery } from './lib/chunkRecovery';

// Tier 1 Google Maps Platform quota / auth defense
(window as unknown as { gm_authFailure?: () => void }).gm_authFailure = () => {
  window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
};

const origConsoleError = console.error;
console.error = (...args: unknown[]) => {
  origConsoleError.apply(console, args);
  const msg = args.map((a) => String(a)).join(' ');
  if (msg.includes('OverQuotaMapError') || msg.includes('QuotaExceededError')) {
    window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
  }
};


type RecoveryNoticeState = { message: string; tone: 'neutral' | 'warning' | 'success' } | null;
function NetworkRecoveryNotice() {
  const [notice, setNotice] = useState<RecoveryNoticeState>(null);
  useEffect(() => {
    let dismissTimer: ReturnType<typeof setTimeout> | undefined;
    const show = (next: RecoveryNoticeState, autoDismiss = false) => {
      if (dismissTimer) clearTimeout(dismissTimer);
      setNotice(next);
      if (autoDismiss) dismissTimer = setTimeout(() => setNotice(null), 3_500);
    };
    const onOffline = () => show({ message: 'Sin conexión. AlExpressVE intentará reconectarse automáticamente.', tone: 'warning' });
    const onOnline = () => show({ message: 'Internet disponible. Comprobando conexión con AlExpressVE…', tone: 'neutral' });
    const onNetworkStatus = (event: Event) => {
      const status = (event as CustomEvent<string>).detail;
      if (status === 'online') {
        if (dismissTimer) clearTimeout(dismissTimer);
        setNotice(null);
      }
      else if (status === 'reconnecting') show({ message: 'Reconectando con el servidor…', tone: 'neutral' });
      else if (status === 'offline') show({ message: 'No se pudo conectar con el servidor. Reintentaremos cuando sea posible.', tone: 'warning' });
      else if (status === 'backend-unavailable') show({ message: 'El servidor está temporalmente ocupado o no disponible. Inténtalo de nuevo en unos momentos.', tone: 'warning' });
    };
    const onSessionExpired = () => show({ message: 'Tu sesión puede haber expirado. Vuelve a iniciar sesión para continuar.', tone: 'warning' });
    window.addEventListener('offline', onOffline);
    window.addEventListener('online', onOnline);
    window.addEventListener('aev:network-status', onNetworkStatus);
    window.addEventListener('aev:session-expired', onSessionExpired);
    if (!navigator.onLine) onOffline();
    return () => {
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('aev:network-status', onNetworkStatus);
      window.removeEventListener('aev:session-expired', onSessionExpired);
      if (dismissTimer) clearTimeout(dismissTimer);
    };
  }, []);
  if (!notice) return null;
  const toneClass = notice.tone === 'warning' ? 'border-amber-300 bg-amber-50 text-amber-900'
    : notice.tone === 'success' ? 'border-emerald-300 bg-emerald-50 text-emerald-900'
      : 'border-sky-300 bg-sky-50 text-sky-900';
  return <div role="status" aria-live="polite" className={`fixed top-2 left-1/2 z-[10000] w-[calc(100%-1rem)] max-w-lg -translate-x-1/2 rounded-xl border px-4 py-3 text-center text-xs font-semibold shadow-lg ${toneClass}`}>{notice.message}</div>;
}

class AppErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { hasError: boolean; message: string }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error) {
    return { hasError: true, message: error?.message || 'Error inesperado en la interfaz.' };
  }

  componentDidCatch(error: Error) {
    if (attemptChunkRecovery(error?.message || '')) {
      window.setTimeout(() => window.location.reload(), 250);
    }
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
          <div className="max-w-md w-full bg-white border border-slate-200 rounded-2xl p-6 space-y-3 shadow-sm text-center">
            <h1 className="text-lg font-bold text-slate-900">AlExpressVE</h1>
            <p className="text-sm text-red-700">No pudimos cargar correctamente esta pantalla. Tu sesión no se borrará.</p>
            <p className="text-xs text-slate-600 break-words">{this.state.message}</p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="px-4 py-2 bg-rose-600 text-white text-xs font-bold rounded-xl cursor-pointer"
            >
              Intentar recuperar
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

window.addEventListener('vite:preloadError', (event: Event) => {
  event.preventDefault();
  if (attemptChunkRecovery('vite:preloadError')) {
    window.setTimeout(() => window.location.reload(), 250);
  }
});

startAppUpdateMonitor();

createRoot(document.getElementById('root')!).render(
  <AppErrorBoundary>
    <NetworkRecoveryNotice />
    <App />
  </AppErrorBoundary>
);
