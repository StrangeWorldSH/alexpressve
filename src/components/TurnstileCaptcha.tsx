import React, { useEffect, useRef, useState } from 'react';
import { RefreshCw, ShieldCheck } from 'lucide-react';

export const TURNSTILE_SITE_KEY = '0x4AAAAAAG2iseUbkhi2g8ma';
const TURNSTILE_SCRIPT_SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

interface TurnstileRenderOptions {
  sitekey: string;
  action?: string;
  theme?: 'light' | 'dark' | 'auto';
  size?: 'normal' | 'compact' | 'flexible';
  callback?: (token: string) => void;
  'expired-callback'?: () => void;
  'timeout-callback'?: () => void;
  'error-callback'?: (errorCode?: string | number) => boolean | void;
}

interface TurnstileApi {
  render: (container: HTMLElement, options: TurnstileRenderOptions) => string;
  reset: (widgetId?: string) => void;
  remove: (widgetId?: string) => void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

let turnstileScriptPromise: Promise<TurnstileApi> | null = null;

function describeTurnstileClientError(errorCode?: string | number): string {
  const code = String(errorCode ?? '').trim();
  if (!code) {
    return 'La verificación CAPTCHA falló. Presiona "Recargar" e intenta de nuevo.';
  }
  if (code === '110200') {
    return 'Este dominio no está autorizado en el widget de Cloudflare Turnstile (código 110200). Contacta al administrador.';
  }
  if (code === '110100' || code === '110110') {
    return `La clave pública del widget Turnstile es inválida o no está activa (código ${code}).`;
  }
  if (code === '200100') {
    return 'La hora de tu dispositivo está desfasada (código 200100). Ajústala y recarga el desafío.';
  }
  if (code === '400020' || code === '400070') {
    return `El desafío Turnstile no está habilitado para este sitio (código ${code}).`;
  }
  return `La verificación CAPTCHA falló (código ${code}). Presiona "Recargar" e intenta de nuevo.`;
}

function ensureTurnstileScriptLoaded(): Promise<TurnstileApi> {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('Window no disponible'));
  }
  if (window.turnstile) {
    return Promise.resolve(window.turnstile);
  }
  if (turnstileScriptPromise) {
    return turnstileScriptPromise;
  }

  turnstileScriptPromise = new Promise<TurnstileApi>((resolve, reject) => {
    let settled = false;
    let pollId: number | null = null;
    let timeoutId: number | null = null;
    let scriptEl: HTMLScriptElement | null = null;

    const cleanup = () => {
      if (pollId !== null) {
        window.clearInterval(pollId);
        pollId = null;
      }
      if (timeoutId !== null) {
        window.clearTimeout(timeoutId);
        timeoutId = null;
      }
      if (scriptEl) {
        scriptEl.removeEventListener('load', onLoad);
        scriptEl.removeEventListener('error', onError);
      }
    };

    const fail = (message: string) => {
      if (settled) return;
      settled = true;
      cleanup();
      // Reset cached promise so user can retry loading after transient network issues.
      turnstileScriptPromise = null;
      reject(new Error(message));
    };

    const succeed = () => {
      if (settled || !window.turnstile) return;
      settled = true;
      cleanup();
      resolve(window.turnstile);
    };

    const onLoad = () => {
      if (window.turnstile) {
        succeed();
      }
    };

    const onError = () => {
      fail('No se pudo cargar el script de verificación Cloudflare Turnstile.');
    };

    timeoutId = window.setTimeout(() => {
      fail('Tiempo de espera agotado al cargar Cloudflare Turnstile.');
    }, 10000);

    scriptEl = document.querySelector<HTMLScriptElement>(
      'script[src*="challenges.cloudflare.com/turnstile/v0/api.js"]'
    );
    if (!scriptEl) {
      scriptEl = document.createElement('script');
      scriptEl.src = TURNSTILE_SCRIPT_SRC;
      scriptEl.async = true;
      scriptEl.defer = true;
      scriptEl.addEventListener('load', onLoad);
      scriptEl.addEventListener('error', onError);
      document.head.appendChild(scriptEl);
    } else {
      scriptEl.addEventListener('load', onLoad);
      scriptEl.addEventListener('error', onError);
    }

    pollId = window.setInterval(() => {
      if (window.turnstile) {
        succeed();
      }
    }, 150);
  });

  return turnstileScriptPromise;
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
  const hostNodeRef = useRef<HTMLDivElement | null>(null);
  const widgetIdRef = useRef<string | null>(null);
  const callbackRef = useRef(onTokenChange);
  callbackRef.current = onTokenChange;

  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);

  useEffect(() => {
    let active = true;
    setLoadError(null);

    const mountContainer = containerRef.current;
    if (!mountContainer) return;

    ensureTurnstileScriptLoaded()
      .then((api) => {
        if (!active || !containerRef.current) return;

        // Safely tear down any previous widget via Turnstile API before detaching its dedicated host node.
        if (widgetIdRef.current) {
          try {
            api.remove(widgetIdRef.current);
          } catch {
            // ignore cleanup errors from already detached iframe
          }
          widgetIdRef.current = null;
        }
        if (hostNodeRef.current && hostNodeRef.current.parentNode === containerRef.current) {
          containerRef.current.removeChild(hostNodeRef.current);
          hostNodeRef.current = null;
        }

        const hostNode = document.createElement('div');
        hostNode.className = 'w-full flex justify-center';
        containerRef.current.appendChild(hostNode);
        hostNodeRef.current = hostNode;

        widgetIdRef.current = api.render(hostNode, {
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
            setLoadError('El desafío CAPTCHA expiró. Completa la verificación nuevamente.');
          },
          'timeout-callback': () => {
            if (!active) return;
            callbackRef.current('');
            setLoadError('El desafío CAPTCHA tardó demasiado. Presiona "Recargar" e intenta de nuevo.');
          },
          'error-callback': (errorCode?: string | number) => {
            if (!active) return true;
            callbackRef.current('');
            setLoadError(describeTurnstileClientError(errorCode));
            return true;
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
      const widgetId = widgetIdRef.current;
      const hostNode = hostNodeRef.current;
      widgetIdRef.current = null;
      hostNodeRef.current = null;

      if (widgetId && window.turnstile) {
        try {
          window.turnstile.remove(widgetId);
        } catch {
          // ignore remove error when Cloudflare iframe was still initializing
        }
      }
      if (hostNode && hostNode.parentNode) {
        hostNode.parentNode.removeChild(hostNode);
      }
    };
  }, [action, reloadTick]);

  // Reset single-use token whenever parent increments resetNonce after a form submit attempt.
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

      <div
        ref={containerRef}
        className="w-full min-w-[260px] min-h-[65px] flex items-center justify-center"
      />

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
