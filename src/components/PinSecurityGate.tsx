import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  Delete,
  Eye,
  EyeOff,
  Fingerprint,
  KeyRound,
  Loader2,
  Lock,
  LogOut,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import { reportPinFailure } from '../lib/api';
import { isValidSixDigitPin } from '../lib/cryptoCompat';
import { authenticateNativeBiometric, isNativeBiometricAvailable } from '../lib/device';

export interface PinSecurityGateProps {
  mode: 'checking' | 'create' | 'unlock' | 'biometric' | 'error';
  userUid?: string | null;
  userEmail: string | null;
  userLabel?: string | null;
  roleLabel?: string | null;
  userRole?: string | null;
  errorMessage?: string | null;
  onRetryCheck?: () => void;
  onCreatePin: (pin: string) => Promise<void>;
  onVerifyPin: (pin: string) => Promise<boolean>;
  onPinSetupComplete: () => void;
  onPinUnlockComplete: () => void;
  onForgotPin?: () => void;
  onLogout: () => Promise<void> | void;
}

const MAX_FAILED_ATTEMPTS = 5;
const COOLDOWN_SECONDS = 30;

export const PinSecurityGate: React.FC<PinSecurityGateProps> = ({
  mode,
  userEmail,
  userLabel,
  roleLabel,
  errorMessage,
  onRetryCheck,
  onCreatePin,
  onVerifyPin,
  onPinSetupComplete,
  onPinUnlockComplete,
  onForgotPin,
  onLogout,
}) => {
  const [createStep, setCreateStep] = useState<'enter' | 'confirm'>('enter');
  const [firstPin, setFirstPin] = useState('');
  const [pinInput, setPinInput] = useState('');
  const [showDigits, setShowDigits] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [failedAttempts, setFailedAttempts] = useState(0);
  const [cooldownLeft, setCooldownLeft] = useState(0);
  const [showPinFallback, setShowPinFallback] = useState(false);
  const [biometricStatus, setBiometricStatus] = useState<'checking' | 'prompting' | 'unavailable' | 'failed'>('checking');
  const [biometricAttempt, setBiometricAttempt] = useState(0);
  const onPinUnlockCompleteRef = useRef(onPinUnlockComplete);
  onPinUnlockCompleteRef.current = onPinUnlockComplete;

  const inputRef = useRef<HTMLInputElement | null>(null);
  const autoSubmitLockRef = useRef(false);

  // Reset form inputs when mode changes
  useEffect(() => {
    setCreateStep('enter');
    setFirstPin('');
    setPinInput('');
    setLocalError(null);
    setBusy(false);
    setShowPinFallback(false);
    setBiometricStatus('checking');
    autoSubmitLockRef.current = false;
  }, [mode]);

  // Android performs biometric verification locally; AlExpressVE never receives
  // or stores fingerprint data. A failed/cancelled prompt never unlocks the app.
  useEffect(() => {
    if (mode !== 'biometric') return;
    let cancelled = false;
    let running = false;

    const runBiometric = async () => {
      if (cancelled || running) return;
      running = true;
      setBiometricStatus('checking');
      try {
        const available = await isNativeBiometricAvailable();
        if (cancelled) return;
        if (!available) {
          setBiometricStatus('unavailable');
          return;
        }
        setBiometricStatus('prompting');
        const authenticated = await authenticateNativeBiometric();
        if (cancelled) return;
        if (authenticated) {
          onPinUnlockCompleteRef.current();
        } else {
          setBiometricStatus('failed');
        }
      } catch {
        if (!cancelled) setBiometricStatus('failed');
      } finally {
        running = false;
      }
    };

    void runBiometric();
    return () => {
      cancelled = true;
    };
  }, [mode, userUid, biometricAttempt]);

  // Cooldown countdown after repeated failed PIN attempts
  useEffect(() => {
    if (cooldownLeft <= 0) return;
    const t = window.setTimeout(() => {
      setCooldownLeft((prev) => Math.max(0, prev - 1));
    }, 1000);
    return () => window.clearTimeout(t);
  }, [cooldownLeft]);

  const submitPin = useCallback(
    async (value: string) => {
      if (busy || cooldownLeft > 0 || !isValidSixDigitPin(value)) return;
      if (autoSubmitLockRef.current) return;
      autoSubmitLockRef.current = true;
      setLocalError(null);

      if (mode === 'create') {
        if (createStep === 'enter') {
          setFirstPin(value);
          setPinInput('');
          setCreateStep('confirm');
          autoSubmitLockRef.current = false;
          return;
        }
        if (value !== firstPin) {
          setLocalError('Los 6 dígitos no coinciden. Vuelve a confirmar tu PIN.');
          setPinInput('');
          autoSubmitLockRef.current = false;
          return;
        }
        setBusy(true);
        try {
          await onCreatePin(value);
          setPinInput('');
          setFirstPin('');
          onPinSetupComplete();
        } catch (err) {
          setLocalError(
            err instanceof Error ? err.message : 'No se pudo guardar tu PIN de seguridad.'
          );
          setPinInput('');
        } finally {
          setBusy(false);
          autoSubmitLockRef.current = false;
        }
        return;
      }

      if (mode === 'unlock' || mode === 'biometric') {
        setBusy(true);
        try {
          const valid = await onVerifyPin(value);
          if (valid) {
            setPinInput('');
            setFailedAttempts(0);
            onPinUnlockComplete();
          } else {
            const nextAttempts = failedAttempts + 1;
            setFailedAttempts(nextAttempts);
            setPinInput('');
            void reportPinFailure();
            if (nextAttempts >= MAX_FAILED_ATTEMPTS) {
              setCooldownLeft(COOLDOWN_SECONDS);
              setFailedAttempts(0);
              setLocalError(
                `Demasiados intentos incorrectos. Espera ${COOLDOWN_SECONDS} segundos o cierra sesión.`
              );
            } else {
              const remaining = MAX_FAILED_ATTEMPTS - nextAttempts;
              setLocalError(
                `PIN incorrecto. Te quedan ${remaining} ${remaining === 1 ? 'intento' : 'intentos'}.`
              );
            }
          }
        } catch (err) {
          setLocalError(
            err instanceof Error ? err.message : 'No se pudo validar tu PIN de seguridad.'
          );
          setPinInput('');
        } finally {
          setBusy(false);
          autoSubmitLockRef.current = false;
        }
      }
    },
    [
      busy,
      cooldownLeft,
      createStep,
      failedAttempts,
      firstPin,
      mode,
      onCreatePin,
      onPinSetupComplete,
      onPinUnlockComplete,
      onVerifyPin,
    ]
  );

  const handleSetDigits = useCallback(
    (raw: string) => {
      if (busy || cooldownLeft > 0) return;
      const digits = raw.replace(/\D/g, '').slice(0, 6);
      setPinInput(digits);
      if (localError && digits.length > 0) {
        setLocalError(null);
      }
      if (digits.length === 6) {
        void submitPin(digits);
      }
    },
    [busy, cooldownLeft, localError, submitPin]
  );

  const handlePadDigit = (digit: string) => {
    if (busy || cooldownLeft > 0 || pinInput.length >= 6) return;
    handleSetDigits(pinInput + digit);
  };

  const handlePadBackspace = () => {
    if (busy || cooldownLeft > 0 || pinInput.length === 0) return;
    setPinInput((prev) => prev.slice(0, -1));
    setLocalError(null);
  };

  const handlePadClear = () => {
    if (busy || cooldownLeft > 0) return;
    setPinInput('');
    setLocalError(null);
  };

  const handleSignOutClick = async () => {
    if (loggingOut || busy) return;
    setLoggingOut(true);
    try {
      await onLogout();
    } finally {
      setLoggingOut(false);
    }
  };

  const headerTitle =
    mode === 'create'
      ? createStep === 'enter'
        ? 'Crea tu PIN de 6 dígitos'
        : 'Confirma tu PIN de 6 dígitos'
      : mode === 'unlock' || (mode === 'biometric' && showPinFallback)
        ? 'Ingresa tu PIN de seguridad'
        : mode === 'biometric'
          ? 'Desbloquea con huella'
          : mode === 'error'
          ? 'Verificación PIN requerida'
          : 'Verificando seguridad PIN';

  const headerSubtitle =
    mode === 'create'
      ? 'Protege tu cuenta al iniciar sesión o al volver a abrir la aplicación.'
      : mode === 'unlock' || (mode === 'biometric' && showPinFallback)
        ? 'Sesión iniciada. Introduce tu PIN de 6 dígitos para acceder a tu cuenta.'
        : mode === 'biometric'
          ? 'Confirma tu identidad con la biometría fuerte configurada en este dispositivo.'
          : mode === 'error'
          ? 'No pudimos comprobar tu PIN de seguridad en este momento.'
          : 'Comprobando configuración de seguridad de tu cuenta...';

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col justify-center items-center p-4 sm:p-6">
      <div className="w-full max-w-md bg-white border border-slate-200 rounded-3xl shadow-xl overflow-hidden">
        <div className="bg-amber-400 px-6 py-5 border-b border-amber-500/40 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <img
              src="./assets/aistudio/favicon_36039323.jpeg"
              alt="AlExpressVE"
              className="w-11 h-11 rounded-xl object-cover border border-slate-900/15 bg-white shrink-0"
            />
            <div className="min-w-0">
              <h1 className="font-display text-lg font-extrabold text-slate-950 truncate">
                {headerTitle}
              </h1>
              <p className="text-xs font-bold text-slate-900/80 leading-snug">
                {headerSubtitle}
              </p>
            </div>
          </div>
          <span className="p-2 rounded-xl bg-slate-950 text-amber-300 shrink-0">
            {mode === 'create' ? (
              <KeyRound className="w-5 h-5" />
            ) : (
              <Lock className="w-5 h-5" />
            )}
          </span>
        </div>

        <div className="p-6 space-y-5">
          {(userLabel || userEmail || roleLabel) && (
            <div className="flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-2xl bg-slate-50 border border-slate-200">
              <div className="min-w-0">
                {userLabel && (
                  <p className="text-xs font-extrabold text-slate-950 truncate">{userLabel}</p>
                )}
                {userEmail && (
                  <p className="text-[11px] font-medium text-slate-600 truncate">{userEmail}</p>
                )}
              </div>
              {roleLabel && (
                <span className="px-2.5 py-1 rounded-lg bg-amber-100 border border-amber-300 text-[11px] font-extrabold text-slate-950 shrink-0">
                  {roleLabel}
                </span>
              )}
            </div>
          )}

          {mode === 'biometric' && !showPinFallback ? (
            <div className="py-7 flex flex-col items-center justify-center gap-4 text-center">
              <div className="w-20 h-20 rounded-3xl bg-amber-50 border border-amber-200 flex items-center justify-center">
                <Fingerprint className="w-11 h-11 text-amber-700" />
              </div>
              <div className="space-y-1">
                <h2 className="text-lg font-extrabold text-slate-950">Verificación biométrica</h2>
                <p className="text-sm text-slate-600">
                  Usa la huella o la biometría fuerte que admita tu teléfono. La comprobación ocurre dentro de Android.
                </p>
              </div>
              <p className="text-xs font-semibold text-slate-500" aria-live="polite">
                {biometricStatus === 'checking'
                  ? 'Comprobando disponibilidad...'
                  : biometricStatus === 'prompting'
                    ? 'Completa la verificación del dispositivo.'
                    : biometricStatus === 'unavailable'
                      ? 'No hay biometría fuerte configurada. Puedes entrar con tu PIN de AlExpressVE.'
                      : 'La verificación no se completó. Puedes reintentar o usar tu PIN.'}
              </p>
              <div className="w-full space-y-2">
                <button
                  type="button"
                  onClick={() => setBiometricAttempt((value) => value + 1)}
                  disabled={biometricStatus === 'checking' || biometricStatus === 'prompting'}
                  className="w-full py-3 rounded-xl bg-slate-950 hover:bg-slate-800 text-amber-300 text-sm font-extrabold inline-flex items-center justify-center gap-2 disabled:opacity-50"
                >
                  <Fingerprint className="w-4 h-4" />
                  Reintentar biometría
                </button>
                <button
                  type="button"
                  onClick={() => setShowPinFallback(true)}
                  className="w-full py-3 rounded-xl border border-slate-300 hover:bg-slate-50 text-slate-800 text-sm font-extrabold"
                >
                  Iniciar con PIN
                </button>
              </div>
              <div className="pt-3 border-t border-slate-100 w-full flex justify-center">
                <button
                  type="button"
                  disabled={loggingOut || busy}
                  onClick={() => void handleSignOutClick()}
                  className="inline-flex items-center gap-1.5 text-xs font-bold text-rose-600 hover:text-rose-700 disabled:opacity-50"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  {loggingOut ? 'Saliendo...' : 'Cerrar sesión'}
                </button>
              </div>
            </div>
          ) : mode === 'checking' ? (
            <div className="py-10 flex flex-col items-center justify-center gap-3 text-center">
              <Loader2 className="w-8 h-8 text-amber-500 animate-spin" />
              <p className="text-sm font-semibold text-slate-700">
                Verificando tu PIN de seguridad de 6 dígitos...
              </p>
            </div>
          ) : mode === 'error' ? (
            <div className="space-y-4">
              <div className="p-3.5 rounded-2xl bg-rose-50 border border-rose-200 text-xs font-semibold text-rose-900 flex items-start gap-2.5">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600" />
                <span>
                  {errorMessage ||
                    'Ocurrió un error al consultar la seguridad PIN de tu cuenta en Firebase.'}
                </span>
              </div>
              <div className="flex flex-col sm:flex-row gap-2.5">
                {onRetryCheck && (
                  <button
                    type="button"
                    onClick={onRetryCheck}
                    className="flex-1 py-3 px-4 rounded-xl bg-slate-950 hover:bg-slate-800 text-amber-300 text-xs font-extrabold inline-flex items-center justify-center gap-2 cursor-pointer"
                  >
                    <RefreshCw className="w-4 h-4" />
                    Reintentar
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void handleSignOutClick()}
                  disabled={loggingOut}
                  className="py-3 px-4 rounded-xl border border-slate-300 hover:bg-slate-50 text-slate-700 text-xs font-bold inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
                >
                  <LogOut className="w-4 h-4" />
                  Cerrar sesión
                </button>
              </div>
            </div>
          ) : (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void submitPin(pinInput);
              }}
              className="space-y-5"
            >
              {mode === 'create' && (
                <div className="flex items-center justify-between text-xs">
                  <span className="font-bold text-slate-700 inline-flex items-center gap-1.5">
                    <ShieldCheck className="w-4 h-4 text-amber-600" />
                    {createStep === 'enter'
                      ? 'Paso 1 de 2 · Elige un PIN de 6 números'
                      : 'Paso 2 de 2 · Repite tu PIN para confirmar'}
                  </span>
                  {createStep === 'confirm' && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        setCreateStep('enter');
                        setFirstPin('');
                        setPinInput('');
                        setLocalError(null);
                      }}
                      className="font-bold text-slate-600 hover:text-slate-950 inline-flex items-center gap-1 cursor-pointer"
                    >
                      <ArrowLeft className="w-3.5 h-3.5" />
                      Cambiar PIN
                    </button>
                  )}
                </div>
              )}

              {(localError || errorMessage) && (
                <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs font-semibold text-rose-800 flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600" />
                  <span>{localError || errorMessage}</span>
                </div>
              )}

              {/* Hidden native input synced with 6 tactile boxes for desktop/mobile keyboard support */}
              <div
                onClick={() => inputRef.current?.focus()}
                className="relative cursor-text select-none"
              >
                <input
                  ref={inputRef}
                  type={showDigits ? 'text' : 'password'}
                  inputMode="numeric"
                  pattern="[0-9]*"
                  maxLength={6}
                  autoComplete="one-time-code"
                  aria-label="PIN de seguridad de 6 dígitos"
                  value={pinInput}
                  disabled={busy || cooldownLeft > 0}
                  onChange={(e) => handleSetDigits(e.target.value)}
                  className="sr-only"
                />
                <div className="grid grid-cols-6 gap-2.5">
                  {[0, 1, 2, 3, 4, 5].map((idx) => {
                    const digit = pinInput[idx] || '';
                    const isActive = idx === pinInput.length && !busy && cooldownLeft === 0;
                    return (
                      <div
                        key={idx}
                        className={`h-14 rounded-2xl border-2 flex items-center justify-center font-mono text-xl font-extrabold transition-colors ${
                          digit
                            ? 'border-amber-500 bg-amber-50 text-slate-950'
                            : isActive
                              ? 'border-slate-900 bg-white text-slate-400 shadow-xs'
                              : 'border-slate-200 bg-slate-50 text-slate-400'
                        }`}
                      >
                        {digit ? (showDigits ? digit : '•') : ''}
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="flex items-center justify-between text-xs">
                <button
                  type="button"
                  onClick={() => setShowDigits((prev) => !prev)}
                  className="inline-flex items-center gap-1.5 font-semibold text-slate-600 hover:text-slate-950 cursor-pointer"
                >
                  {showDigits ? (
                    <>
                      <EyeOff className="w-3.5 h-3.5" />
                      Ocultar dígitos
                    </>
                  ) : (
                    <>
                      <Eye className="w-3.5 h-3.5" />
                      Mostrar dígitos
                    </>
                  )}
                </button>
                {cooldownLeft > 0 ? (
                  <span className="font-bold text-rose-600">
                    Reintenta en {cooldownLeft}s
                  </span>
                ) : (
                  <span className="font-medium text-slate-500">
                    {pinInput.length}/6 dígitos
                  </span>
                )}
              </div>

              {/* Touch-friendly 3x4 numeric keypad for mobile WebViews / APK */}
              <div className="grid grid-cols-3 gap-2.5">
                {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((digit) => (
                  <button
                    key={digit}
                    type="button"
                    disabled={busy || cooldownLeft > 0 || pinInput.length >= 6}
                    onClick={() => handlePadDigit(digit)}
                    className="h-12 rounded-2xl bg-slate-100 hover:bg-amber-100 active:bg-amber-200 border border-slate-200 font-display text-lg font-extrabold text-slate-950 transition-colors cursor-pointer disabled:opacity-50"
                  >
                    {digit}
                  </button>
                ))}
                <button
                  type="button"
                  disabled={busy || cooldownLeft > 0 || pinInput.length === 0}
                  onClick={handlePadClear}
                  className="h-12 rounded-2xl bg-slate-50 hover:bg-slate-100 border border-slate-200 text-xs font-bold text-slate-600 transition-colors cursor-pointer disabled:opacity-50"
                >
                  Limpiar
                </button>
                <button
                  type="button"
                  disabled={busy || cooldownLeft > 0 || pinInput.length >= 6}
                  onClick={() => handlePadDigit('0')}
                  className="h-12 rounded-2xl bg-slate-100 hover:bg-amber-100 active:bg-amber-200 border border-slate-200 font-display text-lg font-extrabold text-slate-950 transition-colors cursor-pointer disabled:opacity-50"
                >
                  0
                </button>
                <button
                  type="button"
                  disabled={busy || cooldownLeft > 0 || pinInput.length === 0}
                  onClick={handlePadBackspace}
                  aria-label="Borrar último dígito"
                  className="h-12 rounded-2xl bg-slate-50 hover:bg-slate-100 border border-slate-200 flex items-center justify-center text-slate-700 transition-colors cursor-pointer disabled:opacity-50"
                >
                  <Delete className="w-5 h-5" />
                </button>
              </div>

              <button
                type="submit"
                disabled={busy || cooldownLeft > 0 || pinInput.length !== 6}
                className="w-full py-3 rounded-xl bg-slate-950 hover:bg-slate-800 text-amber-300 text-sm font-extrabold inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
              >
                {busy ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    {mode === 'create' ? 'Guardando PIN...' : 'Verificando PIN...'}
                  </>
                ) : mode === 'create' ? (
                  <>
                    <CheckCircle2 className="w-4 h-4" />
                    {createStep === 'enter' ? 'Continuar' : 'Guardar PIN de 6 dígitos'}
                  </>
                ) : (
                  <>
                    <Lock className="w-4 h-4" />
                    Desbloquear cuenta
                  </>
                )}
              </button>

              {(mode === 'unlock' || (mode === 'biometric' && showPinFallback)) && onForgotPin && (
                <div className="flex justify-center">
                  <button
                    type="button"
                    disabled={busy || loggingOut}
                    onClick={onForgotPin}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-extrabold text-amber-800 hover:bg-amber-50 hover:text-amber-950 underline cursor-pointer disabled:opacity-50"
                  >
                    <KeyRound className="w-3.5 h-3.5" />
                    Olvidé mi PIN
                  </button>
                </div>
              )}

              <div className="pt-3 border-t border-slate-100 flex items-center justify-between gap-3">
                <p className="text-[11px] text-slate-500 leading-snug">
                  Se pedirá tu PIN al volver a iniciar sesión o si cierras y reabres la app.
                </p>
                <button
                  type="button"
                  disabled={loggingOut || busy}
                  onClick={() => void handleSignOutClick()}
                  className="shrink-0 inline-flex items-center gap-1.5 text-xs font-bold text-rose-600 hover:text-rose-700 cursor-pointer disabled:opacity-50"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  {loggingOut ? 'Saliendo...' : 'Cerrar sesión'}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
};
