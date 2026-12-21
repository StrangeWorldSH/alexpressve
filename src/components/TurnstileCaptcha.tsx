import React, { useEffect, useRef, useState } from 'react';
import { RefreshCw, ShieldCheck } from 'lucide-react';

export const TURNSTILE_SITE_KEY = '0x4AAAAAAG2iseUbkhi2g8ma';

interface TurnstileApi {
  render: (
    container: HTMLElement,
    options: {
      sitekey: string;
      action?: string;
      theme?: 'light' | 'dark' | 'auto';
      size?: 'normal' | 'compact' | 'flexible';
      callback?: (token: string) => void;
      'expired-callback'?: () => void;
      'error-callback'?: () => void;
    }
  ) => string;
  reset: (widgetId?: string) => void;
  remove: (widgetId?: string) => void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

function ensureTurnstileScriptLoaded(): Promise<TurnstileApi> {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('Window no disponible'));
  }
  if (window.turnstile) {
    return Promise.resolve(window.turnstile);
  }

  return new Promise((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(
      'script[src*="challenges.cloudflare.com/turnstile/v0/api.js"]'
    );
    let settled = false;
    const timeoutId = window.setTimeout(() => {
      if (!settled) {
        settled = true;
        reject(new Error('Tiempo de espera agotado al cargar Cloudflare Turnstile.'));
      }
    }, 10000);

    const pollInterval = window.setInterval(() => {
      if (window.turnstile && !settled) {
        settled = true;
        window.clearTimeout(timeoutId);
        window.clearInterval(pollInterval);
        resolve(window.turnstile);
      }
    }, 120);

    if (!existing) {
      const script = document.createElement('script');
      script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
      script.async = true;
      script.defer = true;
      script.onerror = () => {
        if (!settled) {
          settled = true;
          window.clearTimeout(timeoutId);
          window.clearInterval(pollInterval);
          reject(new Error('No se pudo cargar el script de verificación Cloudflare Turnstile.'));
        }
      };
      document.head.appendChild(script);
    }
  });
}

interface TurnstileCaptchaProps {
  action:
    | 'signup_buyer'
    | 'signup_merchant'
    | 'buyer_login'
    | 'buyer_register'
    | 'merchant_login'
    | 'merchant_register'
    | 'admin_login';
  token: string;
  onTokenChange: (nextToken: string) => void;
  resetNonce?: number;
  label?: string;
}

export const TurnstileCaptcha: React.FC<TurnstileCaptchaProps> = ({
  action,
  token,
  onTokenChange,
  resetNonce = 0,
  label = 'Verificación humana obligatoria (Cloudflare)',
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const widgetIdRef = useRef<string | null>(null);
  const callbackRef = useRef(onTokenChange);
  callbackRef.current = onTokenChange;

  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);

  useEffect(() => {
    let active = true;
    setLoadError(null);

    ensureTurnstileScriptLoaded()
      .then((api) => {
        if (!active || !containerRef.current) return;
        if (widgetIdRef.current) {
          try {
            api.remove(widgetIdRef.current);
          } catch {
            // ignore cleanup errors
          }
          widgetIdRef.current = null;
        }
        containerRef.current.innerHTML = '';
        widgetIdRef.current = api.render(containerRef.current, {
          sitekey: TURNSTILE_SITE_KEY,
          action,
          theme: 'light',
          size: 'flexible',
          callback: (nextToken: string) => {
            if (!active) return;
            setLoadError(null);
            callbackRef.current(nextToken);
          },
          'expired-callback': () => {
            if (!active) return;
            callbackRef.current('');
          },
          'error-callback': () => {
            if (!active) return;
            callbackRef.current('');
            setLoadError('La verificación CAPTCHA falló. Presiona "Recargar" e intenta de nuevo.');
          },
        });
      })
      .catch((err) => {
        if (!active) return;
        setLoadError(
          err instanceof Error
            ? err.message
            : 'No se pudo cargar Cloudflare Turnstile. Verifica tu conexión.'
        );
      });

    return () => {
      active = false;
      if (widgetIdRef.current && window.turnstile) {
        try {
          window.turnstile.remove(widgetIdRef.current);
        } catch {
          // ignore remove error
        }
        widgetIdRef.current = null;
      }
    };
  }, [action, reloadTick]);

  // Reset single-use token whenever parent increments resetNonce after a form submit attempt
  useEffect(() => {
    if (resetNonce <= 0) return;
    callbackRef.current('');
    if (widgetIdRef.current && window.turnstile) {
      try {
        window.turnstile.reset(widgetIdRef.current);
      } catch {
        setReloadTick((t) => t + 1);
      }
    }
  }, [resetNonce]);

  return (
    <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200 space-y-2">
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="inline-flex items-center gap-1.5 font-bold text-slate-800">
          <ShieldCheck
            className={`w-4 h-4 shrink-0 ${token ? 'text-emerald-600' : 'text-amber-600'}`}
          />
          {label}
        </span>
        <button
          type="button"
          onClick={() => {
            callbackRef.current('');
            setReloadTick((t) => t + 1);
          }}
          className="inline-flex items-center gap-1 text-[11px] font-bold text-slate-600 hover:text-slate-950 cursor-pointer shrink-0"
        >
          <RefreshCw className="w-3 h-3" />
          Recargar
        </button>
      </div>

      <div ref={containerRef} className="min-h-[65px] flex items-center justify-center" />

      {loadError && (
        <p className="text-[11px] font-semibold text-rose-700">{loadError}</p>
      )}
      {!loadError && !token && (
        <p className="text-[11px] text-slate-500">
          Completa la casilla de verificación de arriba para habilitar el envío.
        </p>
      )}
    </div>
  );
};
