import React, { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import {
  AlertCircle,
  Building2,
  CheckCircle2,
  Copy,
  KeyRound,
  Laptop,
  Loader2,
  ShieldAlert,
  User,
} from 'lucide-react';
import {
  changeEmail,
  changePassword,
  requestAccountDeletion,
  revealSecretKey,
  updateProfile,
  upgradeMerchantToRif,
} from '../lib/api';
import type { MerchantAccount } from '../types';

interface SettingsViewProps {
  merchant: MerchantAccount;
  onMerchantUpdated: (merchant: MerchantAccount) => void;
}

export const SettingsView: React.FC<SettingsViewProps> = ({ merchant, onMerchantUpdated }) => {
  // Los sub-apartados inician ocultos; al presionar uno aparece y desaparece el anterior
  const [tab, setTab] = useState<'general' | 'compartir' | 'cuenta' | null>(null);

  const [phone, setPhone] = useState(merchant.phone);
  const [description, setDescription] = useState(merchant.description);
  const [website, setWebsite] = useState(merchant.website);
  const [logoUrl, setLogoUrl] = useState(merchant.logoUrl);
  const [logoFile, setLogoFile] = useState<File | null>(null);
  const previewUrlRef = useRef<string | null>(null);
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileMsg, setProfileMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  useEffect(() => {
    setPhone(merchant.phone);
    setDescription(merchant.description);
    setWebsite(merchant.website);
    setLogoUrl(merchant.logoUrl);
  }, [merchant.id, merchant.phone, merchant.description, merchant.website, merchant.logoUrl]);

  useEffect(() => {
    return () => {
      if (previewUrlRef.current) {
        URL.revokeObjectURL(previewUrlRef.current);
      }
    };
  }, []);

  const [newEmail, setNewEmail] = useState('');
  const [emailPassword, setEmailPassword] = useState('');
  const [savingEmail, setSavingEmail] = useState(false);
  const [emailMsg, setEmailMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const [curPass, setCurPass] = useState('');
  const [newPass, setNewPass] = useState('');
  const [confirmPass, setConfirmPass] = useState('');
  const [savingPass, setSavingPass] = useState(false);
  const [passMsg, setPassMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const [secretPassword, setSecretPassword] = useState('');
  const [revealedSecret, setRevealedSecret] = useState<string | null>(null);
  const [revealingSecret, setRevealingSecret] = useState(false);
  const [secretMsg, setSecretMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const qrCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const [suspending, setSuspending] = useState(false);
  const [suspendMsg, setSuspendMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [delText, setDelText] = useState('');
  const [delPass, setDelPass] = useState('');
  const [deletingAcc, setDeletingAcc] = useState(false);
  const [delMsg, setDelMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const [newRifInput, setNewRifInput] = useState('');
  const [upgradingRif, setUpgradingRif] = useState(false);
  const [rifUpgradeMsg, setRifUpgradeMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  useEffect(() => {
    if (revealedSecret && qrCanvasRef.current) {
      QRCode.toCanvas(qrCanvasRef.current, `alexpressve://pair?key=${encodeURIComponent(revealedSecret)}`, {
        width: 196,
        margin: 2,
        color: { dark: '#0F172A', light: '#FFFFFF' },
      }).catch(() => undefined);
    }
  }, [revealedSecret]);

  const toggleTab = (target: 'general' | 'compartir' | 'cuenta') => {
    setTab((prev) => (prev === target ? null : target));
  };

  const handleLogoFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) {
      setLogoFile(null);
      return;
    }
    if (!file.type.startsWith('image/') || file.size > 5 * 1024 * 1024) {
      setProfileMsg({ type: 'error', text: 'El logo debe ser una imagen menor a 5 MB.' });
      setLogoFile(null);
      return;
    }
    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current);
    }
    const nextUrl = URL.createObjectURL(file);
    previewUrlRef.current = nextUrl;
    setLogoFile(file);
    setLogoUrl(nextUrl);
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingProfile(true);
    setProfileMsg(null);
    try {
      const res = await updateProfile({ phone, description, website, logoFile });
      onMerchantUpdated(res.merchant);
      setLogoFile(null);
      setProfileMsg({
        type: 'success',
        text: res.warning || 'Perfil del comercio actualizado en Firestore y Cloudinary.',
      });
    } catch (err) {
      setProfileMsg({ type: 'error', text: err instanceof Error ? err.message : 'Error al guardar.' });
    } finally {
      setSavingProfile(false);
    }
  };

  const handleEmailChange = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingEmail(true);
    setEmailMsg(null);
    try {
      const res = await changeEmail({ newEmail, currentPassword: emailPassword });
      onMerchantUpdated(res.merchant);
      setNewEmail('');
      setEmailPassword('');
      setEmailMsg({ type: 'success', text: 'Correo actualizado. Revisa el nuevo correo para verificarlo.' });
    } catch (err) {
      setEmailMsg({ type: 'error', text: err instanceof Error ? err.message : 'Error al actualizar correo.' });
    } finally {
      setSavingEmail(false);
    }
  };

  const handlePassChange = async (e: React.FormEvent) => {
    e.preventDefault();
    setPassMsg(null);
    if (newPass !== confirmPass) {
      setPassMsg({ type: 'error', text: 'Las contraseñas nuevas no coinciden.' });
      return;
    }
    setSavingPass(true);
    try {
      await changePassword({ currentPassword: curPass, newPassword: newPass });
      setCurPass('');
      setNewPass('');
      setConfirmPass('');
      setRevealedSecret(null);
      setPassMsg({
        type: 'success',
        text: 'Contraseña actualizada y Secret Key renovada automáticamente.',
      });
    } catch (err) {
      setPassMsg({ type: 'error', text: err instanceof Error ? err.message : 'Error al cambiar contraseña.' });
    } finally {
      setSavingPass(false);
    }
  };

  const handleRevealSecret = async (e: React.FormEvent) => {
    e.preventDefault();
    setRevealingSecret(true);
    setSecretMsg(null);
    try {
      const res = await revealSecretKey(secretPassword);
      setRevealedSecret(res.secretKey);
      setSecretPassword('');
      setSecretMsg({
        type: 'success',
        text: 'Identidad verificada en Firebase. Protege esta Secret Key y su código QR.',
      });
    } catch (err) {
      setSecretMsg({ type: 'error', text: err instanceof Error ? err.message : 'Contraseña incorrecta.' });
    } finally {
      setRevealingSecret(false);
    }
  };

  const handleCopySecret = async () => {
    if (!revealedSecret) return;
    try {
      await navigator.clipboard.writeText(revealedSecret);
      setSecretMsg({ type: 'success', text: 'Secret Key copiada al portapapeles.' });
    } catch {
      setSecretMsg({ type: 'error', text: 'Selecciona y copia la clave manualmente.' });
    }
  };

  const handleToggleSuspend = async () => {
    setSuspending(true);
    setSuspendMsg(null);
    try {
      const nextSuspended = !merchant.suspended;
      const res = await updateProfile({ suspended: nextSuspended });
      onMerchantUpdated(res.merchant);
      setSuspendMsg({
        type: 'success',
        text: nextSuspended
          ? 'Tu tienda quedó marcada como suspendida y oculta para clientes.'
          : 'Tu tienda está activa nuevamente.',
      });
    } catch (err) {
      setSuspendMsg({ type: 'error', text: err instanceof Error ? err.message : 'Error.' });
    } finally {
      setSuspending(false);
    }
  };

  const handleDeleteRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    setDeletingAcc(true);
    setDelMsg(null);
    try {
      const res = await requestAccountDeletion({ currentPassword: delPass, confirmation: delText });
      onMerchantUpdated(res.merchant);
      setDelText('');
      setDelPass('');
      setDelMsg({
        type: 'success',
        text: 'Solicitud de eliminación registrada en Firestore. La tienda fue desactivada.',
      });
    } catch (err) {
      setDelMsg({ type: 'error', text: err instanceof Error ? err.message : 'Error al solicitar eliminación.' });
    } finally {
      setDeletingAcc(false);
    }
  };

  const handleUpgradeToRif = async (e: React.FormEvent) => {
    e.preventDefault();
    setUpgradingRif(true);
    setRifUpgradeMsg(null);
    try {
      const res = await upgradeMerchantToRif(merchant, newRifInput);
      onMerchantUpdated(res.merchant);
      setNewRifInput('');
      setRifUpgradeMsg({
        type: 'success',
        text: `Cuenta actualizada a RIF (${res.seniat.normalized}). Ya puedes subir fotografías propias de tus productos.`,
      });
    } catch (err) {
      setRifUpgradeMsg({
        type: 'error',
        text: err instanceof Error ? err.message : 'No se pudo validar o actualizar el RIF.',
      });
    } finally {
      setUpgradingRif(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="font-display text-2xl font-bold text-slate-950">Configuración</h2>
        <p className="text-sm text-slate-600 mt-1">
          Selecciona un sub-apartado para editarlo; al abrir otro, el anterior se ocultará automáticamente.
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <nav className="lg:col-span-3 bg-white border border-slate-200 rounded-2xl p-2 flex lg:flex-col gap-1">
          <button
            type="button"
            onClick={() => toggleTab('general')}
            className={`flex-1 lg:flex-none flex items-center gap-2.5 px-3.5 py-2.5 rounded-xl text-sm font-semibold text-left transition-colors whitespace-nowrap ${
              tab === 'general' ? 'bg-rose-600 text-white' : 'text-slate-600 hover:bg-slate-50'
            }`}
          >
            <User className="w-4 h-4 shrink-0" />
            General
          </button>
          <button
            type="button"
            onClick={() => toggleTab('compartir')}
            className={`flex-1 lg:flex-none flex items-center gap-2.5 px-3.5 py-2.5 rounded-xl text-sm font-semibold text-left transition-colors whitespace-nowrap ${
              tab === 'compartir' ? 'bg-rose-600 text-white' : 'text-slate-600 hover:bg-slate-50'
            }`}
          >
            <KeyRound className="w-4 h-4 shrink-0" />
            Compartir inicio
          </button>
          <button
            type="button"
            onClick={() => toggleTab('cuenta')}
            className={`flex-1 lg:flex-none flex items-center gap-2.5 px-3.5 py-2.5 rounded-xl text-sm font-semibold text-left transition-colors whitespace-nowrap ${
              tab === 'cuenta' ? 'bg-rose-600 text-white' : 'text-slate-600 hover:bg-slate-50'
            }`}
          >
            <ShieldAlert className="w-4 h-4 shrink-0" />
            Cuenta
          </button>
        </nav>

        <div className="lg:col-span-9 space-y-6">
          {tab === null && (
            <div className="bg-white border border-slate-200 rounded-2xl p-8 text-center text-sm text-slate-500">
              Selecciona <strong>General</strong>, <strong>Compartir inicio</strong> o <strong>Cuenta</strong> para mostrar sus opciones.
            </div>
          )}

          {tab === 'general' && (
            <>
              <div className="bg-white border border-slate-200 rounded-2xl p-6">
                <h3 className="font-display text-lg font-bold text-slate-950">Perfil del comercio</h3>
                <p className="text-sm text-slate-500 mt-0.5">
                  Vendedor registrado (interno): <span className="font-medium text-slate-800">{merchant.sellerName}</span>
                </p>

                <form onSubmit={handleSaveProfile} className="mt-5 space-y-4">
                  <div className="flex items-center gap-4">
                    <div className="h-16 w-16 rounded-xl border border-slate-200 bg-slate-100 overflow-hidden flex items-center justify-center shrink-0">
                      <img
                        src={logoUrl || './assets/aistudio/favicon_36039323.jpeg'}
                        alt={merchant.storeName}
                        className="w-full h-full object-cover"
                      />
                    </div>
                    <div className="flex-1 min-w-0">
                      <label htmlFor="set-logo" className="block text-sm font-semibold text-slate-800">
                        Logo de la tienda
                      </label>
                      <input
                        id="set-logo"
                        type="file"
                        accept="image/*"
                        onChange={handleLogoFile}
                        className="mt-1 block w-full text-xs text-slate-600 file:mr-3 file:py-1.5 file:px-3 file:rounded-lg file:border-0 file:font-semibold file:bg-slate-100 file:text-slate-800 hover:file:bg-slate-200"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label htmlFor="set-phone" className="block text-sm font-semibold text-slate-800">
                        Teléfono de contacto
                      </label>
                      <input
                        id="set-phone"
                        type="tel"
                        value={phone}
                        onChange={(e) => setPhone(e.target.value)}
                        className="mt-1.5 w-full px-3.5 py-2.5 text-sm tabular-nums border border-slate-300 rounded-lg"
                      />
                    </div>
                    <div>
                      <label htmlFor="set-web" className="block text-sm font-semibold text-slate-800">
                        Página web
                      </label>
                      <input
                        id="set-web"
                        type="url"
                        value={website}
                        onChange={(e) => setWebsite(e.target.value)}
                        placeholder="https://tutienda.com"
                        className="mt-1.5 w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg"
                      />
                    </div>
                  </div>

                  <div>
                    <label htmlFor="set-desc" className="block text-sm font-semibold text-slate-800">
                      Descripción de la tienda
                    </label>
                    <textarea
                      id="set-desc"
                      rows={3}
                      maxLength={500}
                      value={description}
                      onChange={(e) => setDescription(e.target.value)}
                      className="mt-1.5 w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg"
                    />
                  </div>

                  {profileMsg && (
                    <div
                      className={`p-3 rounded-lg border text-sm flex items-center gap-2 ${
                        profileMsg.type === 'success'
                          ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                          : 'bg-red-50 border-red-200 text-red-900'
                      }`}
                    >
                      {profileMsg.type === 'success' ? (
                        <CheckCircle2 className="w-4 h-4 shrink-0" />
                      ) : (
                        <AlertCircle className="w-4 h-4 shrink-0" />
                      )}
                      <span>{profileMsg.text}</span>
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={savingProfile}
                    className="px-5 py-2.5 bg-rose-600 hover:bg-rose-700 disabled:opacity-60 text-white text-sm font-bold rounded-lg transition-colors inline-flex items-center gap-2"
                  >
                    {savingProfile && <Loader2 className="w-4 h-4 animate-spin" />}
                    Guardar perfil
                  </button>
                </form>
              </div>

              <div className="bg-white border border-slate-200 rounded-2xl p-6">
                <h3 className="font-display text-lg font-bold text-slate-950">Cambiar correo electrónico</h3>
                <p className="text-sm text-slate-500 mt-0.5">Actual: {merchant.email}</p>
                <form onSubmit={handleEmailChange} className="mt-4 space-y-3">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label htmlFor="set-new-email" className="block text-sm font-semibold text-slate-800">
                        Nuevo correo
                      </label>
                      <input
                        id="set-new-email"
                        type="email"
                        required
                        value={newEmail}
                        onChange={(e) => setNewEmail(e.target.value)}
                        className="mt-1.5 w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg"
                      />
                    </div>
                    <div>
                      <label htmlFor="set-email-pass" className="block text-sm font-semibold text-slate-800">
                        Contraseña actual
                      </label>
                      <input
                        id="set-email-pass"
                        type="password"
                        required
                        value={emailPassword}
                        onChange={(e) => setEmailPassword(e.target.value)}
                        className="mt-1.5 w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg"
                      />
                    </div>
                  </div>
                  {emailMsg && (
                    <p className={`text-sm font-medium ${emailMsg.type === 'success' ? 'text-emerald-700' : 'text-red-600'}`}>
                      {emailMsg.text}
                    </p>
                  )}
                  <button
                    type="submit"
                    disabled={savingEmail}
                    className="px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white text-sm font-semibold rounded-lg"
                  >
                    {savingEmail ? 'Actualizando...' : 'Actualizar correo'}
                  </button>
                </form>
              </div>

              <div className="bg-white border border-slate-200 rounded-2xl p-6">
                <h3 className="font-display text-lg font-bold text-slate-950">Cambiar contraseña</h3>
                <form onSubmit={handlePassChange} className="mt-4 space-y-3">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                    <div>
                      <label htmlFor="set-cur-pass" className="block text-sm font-semibold text-slate-800">
                        Contraseña actual
                      </label>
                      <input
                        id="set-cur-pass"
                        type="password"
                        required
                        value={curPass}
                        onChange={(e) => setCurPass(e.target.value)}
                        className="mt-1.5 w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg"
                      />
                    </div>
                    <div>
                      <label htmlFor="set-new-pass" className="block text-sm font-semibold text-slate-800">
                        Nueva contraseña
                      </label>
                      <input
                        id="set-new-pass"
                        type="password"
                        minLength={8}
                        required
                        value={newPass}
                        onChange={(e) => setNewPass(e.target.value)}
                        className="mt-1.5 w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg"
                      />
                    </div>
                    <div>
                      <label htmlFor="set-conf-pass" className="block text-sm font-semibold text-slate-800">
                        Confirmar nueva
                      </label>
                      <input
                        id="set-conf-pass"
                        type="password"
                        minLength={8}
                        required
                        value={confirmPass}
                        onChange={(e) => setConfirmPass(e.target.value)}
                        className="mt-1.5 w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg"
                      />
                    </div>
                  </div>
                  {passMsg && (
                    <p className={`text-sm font-medium ${passMsg.type === 'success' ? 'text-emerald-700' : 'text-red-600'}`}>
                      {passMsg.text}
                    </p>
                  )}
                  <button
                    type="submit"
                    disabled={savingPass}
                    className="px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white text-sm font-semibold rounded-lg"
                  >
                    {savingPass ? 'Actualizando...' : 'Cambiar contraseña'}
                  </button>
                </form>
              </div>

              {merchant.docType === 'CEDULA' && (
                <div className="bg-white border border-rose-200 rounded-2xl p-6 space-y-4">
                  <div className="flex items-start gap-3">
                    <Building2 className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
                    <div>
                      <h3 className="font-display text-lg font-bold text-slate-950">Actualizar a RIF</h3>
                      <p className="text-sm text-slate-600 mt-0.5">
                        Tu comercio fue registrado con Cédula ({merchant.docNumber}). Si ya tramitaste tu RIF ante el SENIAT, actualiza tu documento aquí para habilitar la subida directa de fotografías propias en tus productos.
                      </p>
                    </div>
                  </div>
                  <form onSubmit={handleUpgradeToRif} className="space-y-3 max-w-md">
                    <div>
                      <label htmlFor="set-upgrade-rif" className="block text-sm font-semibold text-slate-800">
                        Número de RIF (ej. J-12345678-9 o V-12345678-9)
                      </label>
                      <input
                        id="set-upgrade-rif"
                        type="text"
                        required
                        value={newRifInput}
                        onChange={(e) => setNewRifInput(e.target.value)}
                        placeholder="J-12345678-9"
                        className="mt-1.5 w-full px-3.5 py-2.5 text-sm font-mono uppercase border border-slate-300 rounded-lg"
                      />
                    </div>
                    {rifUpgradeMsg && (
                      <div
                        className={`p-3 rounded-lg border text-sm flex items-center gap-2 ${
                          rifUpgradeMsg.type === 'success'
                            ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                            : 'bg-red-50 border-red-200 text-red-900'
                        }`}
                      >
                        {rifUpgradeMsg.type === 'success' ? (
                          <CheckCircle2 className="w-4 h-4 shrink-0" />
                        ) : (
                          <AlertCircle className="w-4 h-4 shrink-0" />
                        )}
                        <span>{rifUpgradeMsg.text}</span>
                      </div>
                    )}
                    <button
                      type="submit"
                      disabled={upgradingRif}
                      className="px-4 py-2.5 bg-rose-600 hover:bg-rose-700 disabled:opacity-60 text-white text-sm font-bold rounded-lg inline-flex items-center gap-2 cursor-pointer"
                    >
                      {upgradingRif && <Loader2 className="w-4 h-4 animate-spin" />}
                      {upgradingRif ? 'Validando RIF en SENIAT...' : 'Validar y actualizar a RIF'}
                    </button>
                  </form>
                </div>
              )}
            </>
          )}

          {tab === 'compartir' && (
            <div className="bg-white border border-slate-200 rounded-2xl p-6 space-y-5">
              <div>
                <h3 className="font-display text-lg font-bold text-slate-950">Secret Key de AlExpressVE</h3>
                <p className="text-sm text-slate-600 mt-1">
                  Clave privada cifrada en Firestore para vincular otros dispositivos autorizados.
                </p>
              </div>

              <form onSubmit={handleRevealSecret} className="space-y-3 max-w-md">
                <label htmlFor="sec-pass" className="block text-sm font-semibold text-slate-800">
                  Confirma tu contraseña actual para mostrarla
                </label>
                <input
                  id="sec-pass"
                  type="password"
                  required
                  value={secretPassword}
                  onChange={(e) => setSecretPassword(e.target.value)}
                  placeholder="Tu contraseña"
                  className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg"
                />
                <button
                  type="submit"
                  disabled={revealingSecret}
                  className="px-4 py-2.5 bg-rose-600 hover:bg-rose-700 text-white text-sm font-bold rounded-lg"
                >
                  {revealingSecret ? 'Verificando...' : 'Verificar y mostrar Secret Key'}
                </button>
              </form>

              {secretMsg && (
                <p className={`text-sm font-medium ${secretMsg.type === 'success' ? 'text-emerald-700' : 'text-red-600'}`}>
                  {secretMsg.text}
                </p>
              )}

              {revealedSecret && (
                <div className="pt-4 border-t border-slate-200 grid grid-cols-1 md:grid-cols-2 gap-6 items-center">
                  <div className="p-5 rounded-xl bg-slate-900 text-white space-y-3">
                    <p className="text-xs text-slate-400 uppercase tracking-wider">Tu Secret Key</p>
                    <p className="font-mono text-base font-bold break-all select-all">{revealedSecret}</p>
                    <button
                      type="button"
                      onClick={handleCopySecret}
                      className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-xs font-semibold"
                    >
                      <Copy className="w-3.5 h-3.5" />
                      Copiar clave
                    </button>
                  </div>
                  <div className="flex flex-col items-center justify-center p-4 border border-slate-200 rounded-xl bg-slate-50">
                    <canvas ref={qrCanvasRef} />
                    <p className="text-xs text-slate-500 mt-2 text-center">
                      Código QR privado de vinculación
                    </p>
                  </div>
                </div>
              )}
            </div>
          )}

          {tab === 'cuenta' && (
            <div className="space-y-6">
              <div className="bg-white border border-slate-200 rounded-2xl p-6">
                <h3 className="font-display text-lg font-bold text-slate-950">Dispositivos conectados</h3>
                <p className="text-sm text-slate-500 mt-0.5">
                  Historial de navegadores y dispositivos registrados en Firestore.
                </p>
                <div className="mt-4 divide-y divide-slate-100">
                  {merchant.devices.length === 0 ? (
                    <p className="py-3 text-sm text-slate-500">Sin dispositivos registrados aún.</p>
                  ) : (
                    merchant.devices.map((d) => (
                      <div key={d.id} className="py-3 flex items-center justify-between gap-4">
                        <div className="flex items-center gap-3 min-w-0">
                          <Laptop className="w-4 h-4 text-slate-500 shrink-0" />
                          <div className="min-w-0">
                            <p className="text-sm font-semibold text-slate-900 truncate">{d.name}</p>
                            <p className="text-xs text-slate-500 tabular-nums">
                              Último acceso: {new Date(d.lastAccess).toLocaleString('es-VE')}
                            </p>
                          </div>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>

              <div className="bg-white border border-slate-200 rounded-2xl p-6">
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div>
                    <h3 className="font-display text-lg font-bold text-slate-950">Estado de la tienda</h3>
                    <p className="text-sm text-slate-600 mt-0.5">
                      Estado actual: <strong>{merchant.suspended ? 'Suspendida' : 'Activa'}</strong>. Una tienda suspendida queda oculta en la app de clientes.
                    </p>
                    {merchant.suspended && merchant.suspensionReason && (
                      <p className="text-xs font-semibold text-red-700 mt-1">
                        Suspensión administrativa: {merchant.suspensionReason}
                        {merchant.suspendedUntil
                          ? ` · Vigente hasta: ${new Date(merchant.suspendedUntil).toLocaleString('es-VE')}`
                          : ''}
                      </p>
                    )}
                  </div>
                  <button
                    type="button"
                    disabled={suspending || Boolean(merchant.suspended && merchant.suspensionReason)}
                    onClick={handleToggleSuspend}
                    className={`px-4 py-2 text-sm font-bold rounded-lg border transition-colors disabled:opacity-50 ${
                      merchant.suspended
                        ? 'bg-emerald-600 text-white border-emerald-600 hover:bg-emerald-700'
                        : 'bg-amber-50 text-amber-800 border-amber-300 hover:bg-amber-100'
                    }`}
                  >
                    {merchant.suspended
                      ? merchant.suspensionReason
                        ? 'Suspendida por moderación'
                        : 'Reactivar tienda'
                      : 'Suspender tienda'}
                  </button>
                </div>
                {suspendMsg && (
                  <p className={`mt-3 text-sm font-medium ${suspendMsg.type === 'success' ? 'text-emerald-700' : 'text-red-600'}`}>
                    {suspendMsg.text}
                  </p>
                )}
              </div>

              <div className="bg-white border border-red-200 rounded-2xl p-6">
                <h3 className="font-display text-lg font-bold text-red-700">Solicitar eliminación de cuenta</h3>
                <p className="text-sm text-slate-600 mt-1">
                  Suspende inmediatamente la tienda y registra la solicitud de baja definitiva.
                </p>
                {merchant.deletionRequested ? (
                  <p className="mt-4 text-sm font-semibold text-red-700">
                    Ya existe una solicitud de eliminación registrada para esta cuenta.
                  </p>
                ) : (
                  <form onSubmit={handleDeleteRequest} className="mt-4 space-y-3 max-w-md">
                    <div>
                      <label htmlFor="del-word" className="block text-sm font-semibold text-slate-800">
                        Escribe ELIMINAR para confirmar
                      </label>
                      <input
                        id="del-word"
                        type="text"
                        required
                        value={delText}
                        onChange={(e) => setDelText(e.target.value)}
                        placeholder="ELIMINAR"
                        className="mt-1.5 w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg"
                      />
                    </div>
                    <div>
                      <label htmlFor="del-pass" className="block text-sm font-semibold text-slate-800">
                        Contraseña actual
                      </label>
                      <input
                        id="del-pass"
                        type="password"
                        required
                        value={delPass}
                        onChange={(e) => setDelPass(e.target.value)}
                        className="mt-1.5 w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg"
                      />
                    </div>
                    {delMsg && (
                      <p className={`text-sm font-medium ${delMsg.type === 'success' ? 'text-emerald-700' : 'text-red-600'}`}>
                        {delMsg.text}
                      </p>
                    )}
                    <button
                      type="submit"
                      disabled={deletingAcc}
                      className="px-4 py-2.5 bg-red-600 hover:bg-red-700 text-white text-sm font-bold rounded-lg"
                    >
                      {deletingAcc ? 'Procesando...' : 'Solicitar eliminación'}
                    </button>
                  </form>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
