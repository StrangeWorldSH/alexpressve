import React, { useState } from 'react';
import { CheckCircle2, Eye, EyeOff, KeyRound, Loader2, Lock, ShieldCheck } from 'lucide-react';
import { changePassword, changeUserSecurityPin, mapFirebaseError } from '../lib/api';
import { isValidSixDigitPin } from '../lib/cryptoCompat';
import { PasswordInput } from './PasswordInput';

interface AccountSecurityPanelProps {
  roleLabel: 'comprador' | 'comercio';
  onPasswordChanged?: () => void;
  onPinChanged?: () => void;
}

export const AccountSecurityPanel: React.FC<AccountSecurityPanelProps> = ({
  roleLabel,
  onPasswordChanged,
  onPinChanged,
}) => {
  const [curPass, setCurPass] = useState('');
  const [newPass, setNewPass] = useState('');
  const [confirmPass, setConfirmPass] = useState('');
  const [savingPass, setSavingPass] = useState(false);
  const [passMsg, setPassMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const [curPin, setCurPin] = useState('');
  const [newPin, setNewPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [showPins, setShowPins] = useState(false);
  const [savingPin, setSavingPin] = useState(false);
  const [pinMsg, setPinMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const handlePassSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setPassMsg(null);
    if (newPass.length < 8) {
      setPassMsg({ type: 'error', text: 'La nueva contraseña debe tener al menos 8 caracteres.' });
      return;
    }
    if (newPass !== confirmPass) {
      setPassMsg({ type: 'error', text: 'Las contraseñas nuevas no coinciden.' });
      return;
    }
    if (curPass === newPass) {
      setPassMsg({ type: 'error', text: 'La nueva contraseña debe ser diferente a la actual.' });
      return;
    }
    setSavingPass(true);
    try {
      await changePassword({ currentPassword: curPass, newPassword: newPass });
      setCurPass('');
      setNewPass('');
      setConfirmPass('');
      onPasswordChanged?.();
      setPassMsg({
        type: 'success',
        text:
          roleLabel === 'comercio'
            ? 'Contraseña actualizada y Secret Key renovada automáticamente.'
            : 'Contraseña actualizada correctamente.',
      });
    } catch (err) {
      setPassMsg({ type: 'error', text: mapFirebaseError(err) });
    } finally {
      setSavingPass(false);
    }
  };

  const handlePinSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setPinMsg(null);
    if (!isValidSixDigitPin(curPin)) {
      setPinMsg({ type: 'error', text: 'Ingresa tu PIN actual de exactamente 6 dígitos.' });
      return;
    }
    if (!isValidSixDigitPin(newPin)) {
      setPinMsg({ type: 'error', text: 'El nuevo PIN debe contener exactamente 6 dígitos.' });
      return;
    }
    if (newPin !== confirmPin) {
      setPinMsg({ type: 'error', text: 'Los campos del nuevo PIN no coinciden.' });
      return;
    }
    if (curPin === newPin) {
      setPinMsg({ type: 'error', text: 'El nuevo PIN debe ser diferente al PIN actual.' });
      return;
    }
    setSavingPin(true);
    try {
      await changeUserSecurityPin({ currentPin: curPin, newPin });
      setCurPin('');
      setNewPin('');
      setConfirmPin('');
      onPinChanged?.();
      setPinMsg({
        type: 'success',
        text: 'PIN de seguridad de 6 dígitos actualizado. Se solicitará este nuevo PIN en tu próximo ingreso.',
      });
    } catch (err) {
      setPinMsg({ type: 'error', text: mapFirebaseError(err) });
    } finally {
      setSavingPin(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Cambiar contraseña */}
      <div className="aev-card p-6 space-y-4">
        <div className="flex items-start gap-2.5">
          <Lock className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
          <div>
            <h3 className="font-display text-lg font-extrabold text-slate-950">Cambiar contraseña</h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Verifica tu contraseña actual para actualizar tu clave de acceso de forma segura.
            </p>
          </div>
        </div>

        <form onSubmit={handlePassSubmit} className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label htmlFor={`sec-cur-pass-${roleLabel}`} className="block text-xs font-bold text-slate-800">
                Contraseña actual
              </label>
              <PasswordInput
                id={`sec-cur-pass-${roleLabel}`}
                required
                autoComplete="current-password"
                value={curPass}
                onChange={(e) => setCurPass(e.target.value)}
                placeholder="Tu contraseña actual"
                wrapperClassName="relative mt-1"
                className="w-full px-3.5 py-2.5 text-xs sm:text-sm border border-slate-300 rounded-xl"
              />
            </div>
            <div>
              <label htmlFor={`sec-new-pass-${roleLabel}`} className="block text-xs font-bold text-slate-800">
                Nueva contraseña (mín. 8)
              </label>
              <PasswordInput
                id={`sec-new-pass-${roleLabel}`}
                minLength={8}
                required
                autoComplete="new-password"
                value={newPass}
                onChange={(e) => setNewPass(e.target.value)}
                placeholder="Mínimo 8 caracteres"
                wrapperClassName="relative mt-1"
                className="w-full px-3.5 py-2.5 text-xs sm:text-sm border border-slate-300 rounded-xl"
              />
            </div>
            <div>
              <label htmlFor={`sec-conf-pass-${roleLabel}`} className="block text-xs font-bold text-slate-800">
                Confirmar nueva contraseña
              </label>
              <PasswordInput
                id={`sec-conf-pass-${roleLabel}`}
                minLength={8}
                required
                autoComplete="new-password"
                value={confirmPass}
                onChange={(e) => setConfirmPass(e.target.value)}
                placeholder="Repite la contraseña"
                wrapperClassName="relative mt-1"
                className="w-full px-3.5 py-2.5 text-xs sm:text-sm border border-slate-300 rounded-xl"
              />
            </div>
          </div>

          {passMsg && (
            <div
              className={`p-3 rounded-xl border text-xs font-semibold flex items-center gap-2 ${
                passMsg.type === 'success'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : 'bg-red-50 border-red-200 text-red-900'
              }`}
            >
              {passMsg.type === 'success' && <CheckCircle2 className="w-4 h-4 shrink-0" />}
              <span>{passMsg.text}</span>
            </div>
          )}

          <button
            type="submit"
            disabled={savingPass}
            className="px-4 py-2.5 aev-btn-dark text-xs sm:text-sm inline-flex items-center gap-2 disabled:opacity-60"
          >
            {savingPass && <Loader2 className="w-4 h-4 animate-spin" />}
            {savingPass ? 'Actualizando...' : 'Cambiar contraseña'}
          </button>
        </form>
      </div>

      {/* Cambiar PIN de seguridad (6 dígitos) */}
      <div className="aev-card p-6 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex items-start gap-2.5">
            <KeyRound className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
            <div>
              <h3 className="font-display text-lg font-extrabold text-slate-950">
                Cambiar PIN de seguridad (6 dígitos)
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Ingresa tu PIN actual y define un nuevo PIN de 6 números para desbloquear tu sesión.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setShowPins((v) => !v)}
            className="inline-flex items-center gap-1 text-xs font-bold text-slate-700 hover:text-slate-950 cursor-pointer"
          >
            {showPins ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
            {showPins ? 'Ocultar PIN' : 'Mostrar PIN'}
          </button>
        </div>

        <form onSubmit={handlePinSubmit} className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label htmlFor={`sec-cur-pin-${roleLabel}`} className="block text-xs font-bold text-slate-800">
                PIN actual (6 dígitos)
              </label>
              <input
                id={`sec-cur-pin-${roleLabel}`}
                type={showPins ? 'text' : 'password'}
                inputMode="numeric"
                pattern="\d{6}"
                maxLength={6}
                required
                autoComplete="off"
                value={curPin}
                onChange={(e) => setCurPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder="••••••"
                className="mt-1 w-full px-3.5 py-2.5 text-center font-mono text-base font-extrabold tracking-[0.35em] border border-slate-300 rounded-xl bg-white"
              />
            </div>
            <div>
              <label htmlFor={`sec-new-pin-${roleLabel}`} className="block text-xs font-bold text-slate-800">
                Nuevo PIN (6 dígitos)
              </label>
              <input
                id={`sec-new-pin-${roleLabel}`}
                type={showPins ? 'text' : 'password'}
                inputMode="numeric"
                pattern="\d{6}"
                maxLength={6}
                required
                autoComplete="off"
                value={newPin}
                onChange={(e) => setNewPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder="••••••"
                className="mt-1 w-full px-3.5 py-2.5 text-center font-mono text-base font-extrabold tracking-[0.35em] border border-slate-300 rounded-xl bg-white"
              />
            </div>
            <div>
              <label htmlFor={`sec-conf-pin-${roleLabel}`} className="block text-xs font-bold text-slate-800">
                Confirmar nuevo PIN
              </label>
              <input
                id={`sec-conf-pin-${roleLabel}`}
                type={showPins ? 'text' : 'password'}
                inputMode="numeric"
                pattern="\d{6}"
                maxLength={6}
                required
                autoComplete="off"
                value={confirmPin}
                onChange={(e) => setConfirmPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder="••••••"
                className="mt-1 w-full px-3.5 py-2.5 text-center font-mono text-base font-extrabold tracking-[0.35em] border border-slate-300 rounded-xl bg-white"
              />
            </div>
          </div>

          {pinMsg && (
            <div
              className={`p-3 rounded-xl border text-xs font-semibold flex items-center gap-2 ${
                pinMsg.type === 'success'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : 'bg-red-50 border-red-200 text-red-900'
              }`}
            >
              {pinMsg.type === 'success' && <ShieldCheck className="w-4 h-4 shrink-0" />}
              <span>{pinMsg.text}</span>
            </div>
          )}

          <button
            type="submit"
            disabled={savingPin || curPin.length !== 6 || newPin.length !== 6 || confirmPin.length !== 6}
            className="px-4 py-2.5 aev-btn-primary text-xs sm:text-sm inline-flex items-center gap-2 disabled:opacity-60"
          >
            {savingPin && <Loader2 className="w-4 h-4 animate-spin" />}
            {savingPin ? 'Actualizando PIN...' : 'Cambiar PIN de seguridad'}
          </button>
        </form>
      </div>
    </div>
  );
};
