import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  KeyRound,
  Loader2,
  MailCheck,
  RefreshCw,
} from 'lucide-react';
import {
  completePasswordResetWithOobCode,
  sendEmailOtp,
  sendResetPassword,
} from '../lib/api';
import { PasswordInput } from './PasswordInput';

interface PasswordRecoveryPanelProps {
  initialEmail?: string;
  accountLabel?: string;
  onClose: () => void;
  onRecovered?: (email: string) => void;
}

export const PasswordRecoveryPanel: React.FC<PasswordRecoveryPanelProps> = ({
  initialEmail = '',
  accountLabel = 'Tu cuenta AlExpressVE',
  onClose,
  onRecovered,
}) => {
  const [step, setStep] = useState<'email' | 'otp' | 'link_sent' | 'done'>('email');
  const [email, setEmail] = useState(initialEmail);
  const [expectedOtp, setExpectedOtp] = useState('');
  const [otpExpiresAt, setOtpExpiresAt] = useState(0);
  const [otpInput, setOtpInput] = useState('');
  const [resendCooldown, setResendCooldown] = useState(0);

  const [oobCodeInput, setOobCodeInput] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const id = window.setTimeout(() => setResendCooldown((v) => Math.max(0, v - 1)), 1000);
    return () => window.clearTimeout(id);
  }, [resendCooldown]);

  const dispatchRecoveryOtp = async (targetEmail: string) => {
    const clean = targetEmail.trim().toLowerCase();
    const res = await sendEmailOtp({
      storeName: accountLabel,
      email: clean,
      purpose: 'recovery',
    });
    if (!res.sentViaEmailJs || !res.otp) {
      throw new Error(
        res.errorMessage ||
          'No pudimos enviar el código de verificación a tu correo. Verifica tu dirección e inténtalo nuevamente.'
      );
    }
    setExpectedOtp(res.otp);
    setOtpExpiresAt(Date.now() + 10 * 60 * 1000);
    setOtpInput('');
    setResendCooldown(45);
    setInfo(`Enviamos un código de 6 dígitos a ${clean}. Revisa tu bandeja de entrada o spam.`);
  };

  const handleSendOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfo(null);
    const clean = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) {
      setError('Ingresa un correo electrónico válido.');
      return;
    }
    setBusy(true);
    try {
      await dispatchRecoveryOtp(clean);
      setStep('otp');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo enviar el código por correo.');
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfo(null);
    const cleanOtp = otpInput.trim();
    if (Date.now() > otpExpiresAt) {
      setError('El código venció. Presiona "Reenviar código" para recibir uno nuevo.');
      return;
    }
    if (!/^\d{6}$/.test(cleanOtp) || cleanOtp !== expectedOtp) {
      setError('Código incorrecto. Verifica los 6 dígitos enviados a tu correo.');
      return;
    }
    setBusy(true);
    try {
      const clean = email.trim().toLowerCase();
      await sendResetPassword(clean);
      setInfo(
        `Código verificado. También enviamos el enlace oficial de cambio de contraseña a ${clean}.`
      );
      setStep('link_sent');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo enviar el enlace de recuperación.');
    } finally {
      setBusy(false);
    }
  };

  const handleCompleteWithOobCode = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (newPassword.length < 8) {
      setError('La nueva contraseña debe tener al menos 8 caracteres.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('Las contraseñas no coinciden.');
      return;
    }
    setBusy(true);
    try {
      const recoveredEmail = await completePasswordResetWithOobCode(oobCodeInput, newPassword);
      setStep('done');
      setInfo(`Contraseña actualizada para ${recoveredEmail}. Ya puedes iniciar sesión.`);
      onRecovered?.(recoveredEmail);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo actualizar la contraseña.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="rounded-2xl border border-amber-300 bg-amber-50/70 p-4 sm:p-5 space-y-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="p-2 rounded-xl bg-amber-400 text-slate-950 shrink-0">
            <KeyRound className="w-4 h-4" />
          </span>
          <div>
            <h4 className="text-sm font-extrabold text-slate-950">Recuperar contraseña</h4>
            <p className="text-[11px] text-slate-600">
              Verificación en dos pasos con código enviado a tu correo
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="inline-flex items-center gap-1 text-xs font-bold text-slate-600 hover:text-slate-950 cursor-pointer"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          Volver
        </button>
      </div>

      {error && (
        <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs font-semibold text-rose-900 flex items-start gap-2">
          <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      {info && (
        <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs font-semibold text-emerald-900 flex items-start gap-2">
          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
          <span>{info}</span>
        </div>
      )}

      {step === 'email' && (
        <form onSubmit={handleSendOtp} className="space-y-3">
          <div>
            <label className="block text-xs font-bold text-slate-800">
              Correo de tu cuenta
            </label>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="tucorreo@ejemplo.com"
              className="mt-1 w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-xl"
            />
          </div>
          <button
            type="submit"
            disabled={busy}
            className="w-full py-2.5 px-4 rounded-xl bg-slate-950 hover:bg-slate-800 text-amber-300 text-xs font-extrabold inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
          >
            {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <MailCheck className="w-4 h-4" />}
            {busy ? 'Enviando código...' : 'Enviar código de verificación'}
          </button>
        </form>
      )}

      {step === 'otp' && (
        <form onSubmit={handleVerifyOtp} className="space-y-3">
          <div>
            <label className="block text-xs font-bold text-slate-800">
              Código de 6 dígitos enviado a {email.trim().toLowerCase()}
            </label>
            <input
              type="text"
              inputMode="numeric"
              maxLength={6}
              required
              value={otpInput}
              onChange={(e) => setOtpInput(e.target.value.replace(/\D/g, ''))}
              placeholder="000000"
              className="mt-1 w-full px-4 py-3 text-center font-mono text-xl tracking-[0.35em] bg-white border border-slate-300 rounded-xl"
            />
          </div>
          <button
            type="submit"
            disabled={busy}
            className="w-full py-2.5 px-4 rounded-xl bg-slate-950 hover:bg-slate-800 text-amber-300 text-xs font-extrabold inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
          >
            {busy && <Loader2 className="w-4 h-4 animate-spin" />}
            Verificar código y enviar enlace de recuperación
          </button>
          <div className="flex items-center justify-between text-xs pt-1">
            <button
              type="button"
              disabled={busy || resendCooldown > 0}
              onClick={() => void dispatchRecoveryOtp(email).catch((err) => setError(err instanceof Error ? err.message : 'Error'))}
              className="font-bold text-amber-900 hover:underline disabled:opacity-50 inline-flex items-center gap-1 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              {resendCooldown > 0 ? `Reenviar en ${resendCooldown}s` : 'Reenviar código'}
            </button>
            <button
              type="button"
              onClick={() => {
                setStep('email');
                setError(null);
              }}
              className="text-slate-600 hover:text-slate-950 underline cursor-pointer"
            >
              Cambiar correo
            </button>
          </div>
        </form>
      )}

      {step === 'link_sent' && (
        <div className="space-y-3">
          <p className="text-xs text-slate-700 leading-relaxed">
            Abre el enlace enviado a <strong>{email.trim().toLowerCase()}</strong> para crear tu nueva contraseña (revisa Spam si no aparece). También puedes pegar el enlace o código del correo aquí abajo para cambiarla directamente:
          </p>

          <form onSubmit={handleCompleteWithOobCode} className="space-y-2.5 pt-2 border-t border-amber-200">
            <div>
              <label className="block text-[11px] font-bold text-slate-800">
                Enlace o código (oobCode) recibido en el correo
              </label>
              <input
                type="text"
                required
                value={oobCodeInput}
                onChange={(e) => setOobCodeInput(e.target.value)}
                placeholder="Pega aquí el enlace o código del correo"
                className="mt-1 w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-xl font-mono"
              />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div>
                <label className="block text-[11px] font-bold text-slate-800">
                  Nueva contraseña
                </label>
                <PasswordInput
                  required
                  minLength={8}
                  autoComplete="new-password"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="Mín. 8 caracteres"
                  className="mt-1 w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-xl"
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-800">
                  Confirmar contraseña
                </label>
                <PasswordInput
                  required
                  minLength={8}
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Repite la clave"
                  className="mt-1 w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-xl"
                />
              </div>
            </div>
            <button
              type="submit"
              disabled={busy}
              className="w-full py-2.5 px-4 rounded-xl bg-amber-400 hover:bg-amber-300 text-slate-950 text-xs font-extrabold inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
            >
              {busy && <Loader2 className="w-4 h-4 animate-spin" />}
              Guardar nueva contraseña aquí
            </button>
          </form>
        </div>
      )}

      {step === 'done' && (
        <button
          type="button"
          onClick={onClose}
          className="w-full py-2.5 px-4 rounded-xl bg-slate-950 text-amber-300 text-xs font-extrabold cursor-pointer"
        >
          Ir a iniciar sesión
        </button>
      )}
    </div>
  );
};
