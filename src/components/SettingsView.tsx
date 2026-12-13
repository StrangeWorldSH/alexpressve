import React, { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import {
  AlertCircle,
  Building2,
  CheckCircle2,
  Clock,
  Copy,
  KeyRound,
  Landmark,
  Laptop,
  Loader2,
  Plus,
  ShieldAlert,
  Trash2,
  Truck,
  User,
} from 'lucide-react';
import {
  DEFAULT_DELIVERY_CONFIG,
  DEFAULT_STORE_SCHEDULE,
  changeEmail,
  changePassword,
  mapFirebaseError,
  normalizeImageFileToDataUrl,
  requestAccountDeletion,
  revealSecretKey,
  updateProfile,
  upgradeMerchantToRif,
} from '../lib/api';
import { openAppPermissionsPrompt } from '../lib/device';
import type {
  DeliveryConfig,
  DeliveryMode,
  DeliveryZoneTariff,
  MerchantAccount,
  StoreScheduleDay,
} from '../types';
import { PasswordInput } from './PasswordInput';

export type SettingsTab = 'general' | 'delivery_horarios' | 'liquidacion' | 'compartir' | 'cuenta';

interface SettingsViewProps {
  merchant: MerchantAccount;
  initialTab?: SettingsTab;
  onMerchantUpdated: (merchant: MerchantAccount) => void;
}

const VENEZUELAN_BANKS = [
  'Banco de Venezuela',
  'Banesco',
  'Banco Mercantil',
  'BBVA Provincial',
  'Bancaribe',
  'Banco Nacional de Crédito (BNC)',
  'Banco Exterior',
  'Banco del Tesoro',
  'Banco Activo',
  'Bancamiga',
  'Banco Plaza',
  'Otro',
];

export const SettingsView: React.FC<SettingsViewProps> = ({ merchant, initialTab, onMerchantUpdated }) => {
  const [tab, setTab] = useState<SettingsTab>(initialTab || 'general');

  useEffect(() => {
    if (initialTab) {
      setTab(initialTab);
    }
  }, [initialTab]);

  const [phone, setPhone] = useState(merchant.phone);
  const [description, setDescription] = useState(merchant.description);
  const [website, setWebsite] = useState(merchant.website);
  const [logoUrl, setLogoUrl] = useState(merchant.logoUrl);
  const [logoFile, setLogoFile] = useState<File | null>(null);
  const previewUrlRef = useRef<string | null>(null);
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileMsg, setProfileMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Schedule & Delivery Config
  const [scheduleSummary, setScheduleSummary] = useState(merchant.scheduleSummary || 'Lun a Sáb 8:00 AM - 6:00 PM');
  const [schedule, setSchedule] = useState<StoreScheduleDay[]>(
    merchant.schedule && merchant.schedule.length === 7 ? merchant.schedule : DEFAULT_STORE_SCHEDULE
  );
  const [deliveryConfig, setDeliveryConfig] = useState<DeliveryConfig>(
    merchant.deliveryConfig || { ...DEFAULT_DELIVERY_CONFIG, mode: merchant.deliveryEnabled ? 'free' : 'disabled' }
  );
  const [savingLogistics, setSavingLogistics] = useState(false);
  const [logisticsMsg, setLogisticsMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Private payout banking
  const [payoutBank, setPayoutBank] = useState(merchant.payoutBank || '');
  const [payoutPhone, setPayoutPhone] = useState(merchant.payoutPhone || '');
  const [payoutDocument, setPayoutDocument] = useState(merchant.payoutDocument || '');
  const [payoutHolderName, setPayoutHolderName] = useState(merchant.payoutHolderName || merchant.sellerName);
  const [savingPayout, setSavingPayout] = useState(false);
  const [payoutMsg, setPayoutMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  useEffect(() => {
    setPhone(merchant.phone);
    setDescription(merchant.description);
    setWebsite(merchant.website);
    setLogoUrl(merchant.logoUrl);
    setScheduleSummary(merchant.scheduleSummary || 'Lun a Sáb 8:00 AM - 6:00 PM');
    setSchedule(merchant.schedule && merchant.schedule.length === 7 ? merchant.schedule : DEFAULT_STORE_SCHEDULE);
    setDeliveryConfig(
      merchant.deliveryConfig || { ...DEFAULT_DELIVERY_CONFIG, mode: merchant.deliveryEnabled ? 'free' : 'disabled' }
    );
    setPayoutBank(merchant.payoutBank || '');
    setPayoutPhone(merchant.payoutPhone || '');
    setPayoutDocument(merchant.payoutDocument || '');
    setPayoutHolderName(merchant.payoutHolderName || merchant.sellerName);
  }, [merchant.id, merchant.updatedAt]);

  useEffect(() => {
    return () => {
      if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current);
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
  const [newRifProofUrl, setNewRifProofUrl] = useState('');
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

  const handleLogoFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) {
      setLogoFile(null);
      return;
    }
    try {
      const normalizedUrl = await normalizeImageFileToDataUrl(file, 480, 120000);
      if (previewUrlRef.current) {
        URL.revokeObjectURL(previewUrlRef.current);
        previewUrlRef.current = null;
      }
      setLogoFile(file);
      setLogoUrl(normalizedUrl);
      setProfileMsg(null);
    } catch (err) {
      setProfileMsg({
        type: 'error',
        text: mapFirebaseError(err),
      });
      setLogoFile(null);
    } finally {
      e.target.value = '';
    }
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
        text: res.warning || 'Perfil del comercio actualizado.',
      });
    } catch (err) {
      setProfileMsg({ type: 'error', text: mapFirebaseError(err) });
    } finally {
      setSavingProfile(false);
    }
  };

  const handleAddDeliveryZone = () => {
    const nextZone: DeliveryZoneTariff = {
      id: `zona_${Date.now()}`,
      name: '',
      cityOrState: '',
      priceUsd: 2.5,
      maxDistanceKm: 12,
      notes: '',
    };
    setDeliveryConfig((prev) => ({
      ...prev,
      mode: 'zones',
      zones: [...prev.zones, nextZone],
    }));
  };

  const handleUpdateZone = (id: string, patch: Partial<DeliveryZoneTariff>) => {
    setDeliveryConfig((prev) => ({
      ...prev,
      zones: prev.zones.map((z) => (z.id === id ? { ...z, ...patch } : z)),
    }));
  };

  const handleRemoveZone = (id: string) => {
    setDeliveryConfig((prev) => ({
      ...prev,
      zones: prev.zones.filter((z) => z.id !== id),
    }));
  };

  const handleSaveLogistics = async (e: React.FormEvent) => {
    e.preventDefault();
    setLogisticsMsg(null);
    if (deliveryConfig.mode === 'zones') {
      if (deliveryConfig.zones.length === 0) {
        setLogisticsMsg({
          type: 'error',
          text: 'Agrega al menos una zona de cobertura o selecciona otra modalidad de delivery.',
        });
        return;
      }
      if (deliveryConfig.zones.some((z) => !z.name.trim())) {
        setLogisticsMsg({
          type: 'error',
          text: 'Completa el nombre de todas las zonas de delivery antes de guardar.',
        });
        return;
      }
    }
    setSavingLogistics(true);
    try {
      const res = await updateProfile({
        scheduleSummary,
        schedule,
        deliveryConfig,
      });
      onMerchantUpdated(res.merchant);
      setLogisticsMsg({
        type: 'success',
        text: 'Horarios y configuración de delivery guardados correctamente.',
      });
    } catch (err) {
      setLogisticsMsg({ type: 'error', text: mapFirebaseError(err) });
    } finally {
      setSavingLogistics(false);
    }
  };

  const handleSavePayoutInfo = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingPayout(true);
    setPayoutMsg(null);
    try {
      const res = await updateProfile({
        payoutBank,
        payoutPhone,
        payoutDocument,
        payoutHolderName,
      });
      onMerchantUpdated(res.merchant);
      setPayoutMsg({
        type: 'success',
        text: 'Datos bancarios privados de liquidación actualizados.',
      });
    } catch (err) {
      setPayoutMsg({ type: 'error', text: mapFirebaseError(err) });
    } finally {
      setSavingPayout(false);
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
      setEmailMsg({ type: 'error', text: mapFirebaseError(err) });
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
      setPassMsg({ type: 'error', text: mapFirebaseError(err) });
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
        text: 'Identidad verificada. Protege esta Secret Key y su código QR.',
      });
    } catch (err) {
      setSecretMsg({ type: 'error', text: mapFirebaseError(err) });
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
          ? 'Tu tienda quedó marcada como suspendida y oculta para compradores.'
          : 'Tu tienda está activa nuevamente.',
      });
    } catch (err) {
      setSuspendMsg({ type: 'error', text: mapFirebaseError(err) });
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
        text: 'Solicitud de eliminación registrada. La tienda fue desactivada.',
      });
    } catch (err) {
      setDelMsg({ type: 'error', text: mapFirebaseError(err) });
    } finally {
      setDeletingAcc(false);
    }
  };

  const handleRifProofFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) {
      setNewRifProofUrl('');
      return;
    }
    try {
      const normalized = await normalizeImageFileToDataUrl(file, 980, 150000);
      setNewRifProofUrl(normalized);
      setRifUpgradeMsg(null);
    } catch (err) {
      setRifUpgradeMsg({
        type: 'error',
        text: mapFirebaseError(err),
      });
    } finally {
      e.target.value = '';
    }
  };

  const handleUpgradeToRif = async (e: React.FormEvent) => {
    e.preventDefault();
    setUpgradingRif(true);
    setRifUpgradeMsg(null);
    try {
      const res = await upgradeMerchantToRif(merchant, newRifInput, newRifProofUrl || undefined);
      onMerchantUpdated(res.merchant);
      setNewRifInput('');
      setNewRifProofUrl('');
      setRifUpgradeMsg({
        type: 'success',
        text: `Cuenta actualizada a RIF (${res.seniat.normalized}) y enviada a la Consola de Administración para aprobación de verificación.`,
      });
    } catch (err) {
      setRifUpgradeMsg({
        type: 'error',
        text: mapFirebaseError(err),
      });
    } finally {
      setUpgradingRif(false);
    }
  };

  const navButtons: { id: typeof tab; label: string; icon: React.ReactNode }[] = [
    { id: 'general', label: 'Perfil general', icon: <User className="w-4 h-4 shrink-0" /> },
    { id: 'delivery_horarios', label: 'Delivery y horarios', icon: <Truck className="w-4 h-4 shrink-0" /> },
    { id: 'liquidacion', label: 'Cuenta bancaria (80%)', icon: <Landmark className="w-4 h-4 shrink-0" /> },
    { id: 'compartir', label: 'Secret Key / QR', icon: <KeyRound className="w-4 h-4 shrink-0" /> },
    { id: 'cuenta', label: 'Dispositivos y cuenta', icon: <ShieldAlert className="w-4 h-4 shrink-0" /> },
  ];

  return (
    <div className="space-y-6">
      <div>
        <h2 className="font-display text-2xl font-extrabold text-slate-950">Configuración del comercio</h2>
        <p className="text-sm text-slate-600 mt-1">
          Administra el perfil público, tarifas de delivery por zonas, horarios y datos bancarios privados.
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <nav className="lg:col-span-3 aev-card p-2 flex lg:flex-col gap-1 overflow-x-auto">
          {navButtons.map((btn) => (
            <button
              key={btn.id}
              type="button"
              onClick={() => setTab(btn.id)}
              className={`flex-1 lg:flex-none flex items-center gap-2.5 px-3.5 py-2.5 rounded-xl text-xs sm:text-sm font-bold text-left transition-colors whitespace-nowrap cursor-pointer ${
                tab === btn.id ? 'bg-amber-400 text-slate-950' : 'text-slate-600 hover:bg-slate-50'
              }`}
            >
              {btn.icon}
              {btn.label}
            </button>
          ))}
        </nav>

        <div className="lg:col-span-9 space-y-6">
          {tab === 'general' && (
            <>
              <div className="aev-card p-6">
                <h3 className="font-display text-lg font-extrabold text-slate-950">Perfil del comercio</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Propietario interno (privado, nunca visible al público):{' '}
                  <span className="font-semibold text-slate-800">{merchant.sellerName}</span>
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
                        className="mt-1 block w-full text-xs text-slate-600 file:mr-3 file:py-1.5 file:px-3 file:rounded-lg file:border-0 file:font-semibold file:bg-amber-100 file:text-amber-950 hover:file:bg-amber-200"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label htmlFor="set-phone" className="block text-sm font-semibold text-slate-800">
                        Teléfono / WhatsApp comercial
                      </label>
                      <input
                        id="set-phone"
                        type="tel"
                        value={phone}
                        onChange={(e) => setPhone(e.target.value)}
                        className="mt-1.5 w-full px-3.5 py-2.5 text-sm tabular-nums border border-slate-300 rounded-xl"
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
                        className="mt-1.5 w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-xl"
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
                      className="mt-1.5 w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-xl"
                    />
                  </div>

                  {profileMsg && (
                    <div
                      className={`p-3 rounded-xl border text-sm flex items-center gap-2 ${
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
                    className="px-5 py-2.5 aev-btn-primary text-sm inline-flex items-center gap-2 disabled:opacity-60"
                  >
                    {savingProfile && <Loader2 className="w-4 h-4 animate-spin" />}
                    Guardar perfil
                  </button>
                </form>
              </div>

              <div className="aev-card p-6">
                <h3 className="font-display text-lg font-extrabold text-slate-950">Cambiar correo electrónico</h3>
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
                        className="mt-1.5 w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-xl"
                      />
                    </div>
                    <div>
                      <label htmlFor="set-email-pass" className="block text-sm font-semibold text-slate-800">
                        Contraseña actual
                      </label>
                      <PasswordInput
                        id="set-email-pass"
                        required
                        autoComplete="current-password"
                        value={emailPassword}
                        onChange={(e) => setEmailPassword(e.target.value)}
                        wrapperClassName="relative mt-1.5"
                        className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-xl"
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
                    className="px-4 py-2 aev-btn-dark text-sm"
                  >
                    {savingEmail ? 'Actualizando...' : 'Actualizar correo'}
                  </button>
                </form>
              </div>

              <div className="aev-card p-6">
                <h3 className="font-display text-lg font-extrabold text-slate-950">Cambiar contraseña</h3>
                <form onSubmit={handlePassChange} className="mt-4 space-y-3">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                    <div>
                      <label htmlFor="set-cur-pass" className="block text-sm font-semibold text-slate-800">
                        Contraseña actual
                      </label>
                      <PasswordInput
                        id="set-cur-pass"
                        required
                        autoComplete="current-password"
                        value={curPass}
                        onChange={(e) => setCurPass(e.target.value)}
                        wrapperClassName="relative mt-1.5"
                        className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-xl"
                      />
                    </div>
                    <div>
                      <label htmlFor="set-new-pass" className="block text-sm font-semibold text-slate-800">
                        Nueva contraseña
                      </label>
                      <PasswordInput
                        id="set-new-pass"
                        minLength={8}
                        required
                        autoComplete="new-password"
                        value={newPass}
                        onChange={(e) => setNewPass(e.target.value)}
                        wrapperClassName="relative mt-1.5"
                        className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-xl"
                      />
                    </div>
                    <div>
                      <label htmlFor="set-conf-pass" className="block text-sm font-semibold text-slate-800">
                        Confirmar nueva
                      </label>
                      <PasswordInput
                        id="set-conf-pass"
                        minLength={8}
                        required
                        autoComplete="new-password"
                        value={confirmPass}
                        onChange={(e) => setConfirmPass(e.target.value)}
                        wrapperClassName="relative mt-1.5"
                        className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-xl"
                      />
                    </div>
                  </div>
                  {passMsg && (
                    <p className={`text-sm font-medium ${passMsg.type === 'success' ? 'text-emerald-700' : 'text-red-600'}`}>
                      {passMsg.text}
                    </p>
                  )}
                  <button type="submit" disabled={savingPass} className="px-4 py-2 aev-btn-dark text-sm">
                    {savingPass ? 'Actualizando...' : 'Cambiar contraseña'}
                  </button>
                </form>
              </div>

              {merchant.docType === 'CEDULA' && (
                <div className="aev-card p-6 border-amber-300 space-y-4">
                  <div className="flex items-start gap-3">
                    <Building2 className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
                    <div>
                      <h3 className="font-display text-lg font-extrabold text-slate-950">Actualizar a RIF</h3>
                      <p className="text-sm text-slate-600 mt-0.5">
                        Tu comercio fue registrado con Cédula ({merchant.docNumber}). Si ya tramitaste tu RIF ante el SENIAT, actualiza tu documento aquí para habilitar la subida directa de fotografías propias en tus productos.
                      </p>
                    </div>
                  </div>
                  <form onSubmit={handleUpgradeToRif} className="space-y-3 max-w-md">
                    <div>
                      <label htmlFor="set-upgrade-rif" className="block text-sm font-semibold text-slate-800">
                        Número de RIF (ej. J-12345678-9)
                      </label>
                      <input
                        id="set-upgrade-rif"
                        type="text"
                        required
                        value={newRifInput}
                        onChange={(e) => setNewRifInput(e.target.value)}
                        placeholder="J-12345678-9"
                        className="mt-1.5 w-full px-3.5 py-2.5 text-sm font-mono uppercase border border-slate-300 rounded-xl"
                      />
                    </div>
                    <div>
                      <label htmlFor="set-upgrade-rif-file" className="block text-xs font-semibold text-slate-700">
                        Foto del comprobante RIF (opcional, se enviará a Consola Admin)
                      </label>
                      <input
                        id="set-upgrade-rif-file"
                        type="file"
                        accept="image/*"
                        onChange={handleRifProofFile}
                        className="mt-1 block w-full text-xs text-slate-600 file:mr-3 file:py-1.5 file:px-3 file:rounded-lg file:border-0 file:font-semibold file:bg-amber-100 file:text-amber-950 hover:file:bg-amber-200"
                      />
                    </div>
                    {rifUpgradeMsg && (
                      <div
                        className={`p-3 rounded-xl border text-sm flex items-center gap-2 ${
                          rifUpgradeMsg.type === 'success'
                            ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                            : 'bg-red-50 border-red-200 text-red-900'
                        }`}
                      >
                        <span>{rifUpgradeMsg.text}</span>
                      </div>
                    )}
                    <button
                      type="submit"
                      disabled={upgradingRif}
                      className="px-4 py-2.5 aev-btn-primary text-sm inline-flex items-center gap-2 disabled:opacity-60"
                    >
                      {upgradingRif && <Loader2 className="w-4 h-4 animate-spin" />}
                      {upgradingRif ? 'Validando y enviando a Admin...' : 'Actualizar RIF y enviar a Administración'}
                    </button>
                  </form>
                </div>
              )}
            </>
          )}

          {tab === 'delivery_horarios' && (
            <form onSubmit={handleSaveLogistics} className="space-y-6">
              <div className="aev-card p-6 space-y-4">
                <div className="flex items-center gap-2.5">
                  <Truck className="w-5 h-5 text-amber-700" />
                  <div>
                    <h3 className="font-display text-lg font-extrabold text-slate-950">
                      Configuración de Delivery (0% comisión AlExpressVE)
                    </h3>
                    <p className="text-xs text-slate-500">
                      El costo de envío que configures se cobra aparte en el checkout y se transfiere 100% íntegro a tu comercio.
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                  {(
                    [
                      { id: 'disabled', title: 'Sin delivery', sub: 'Solo observación y calificaciones (sin ventas)' },
                      { id: 'free', title: 'Delivery gratis', sub: '$0.00 en toda cobertura' },
                      { id: 'flat', title: 'Tarifa única', sub: 'Monto fijo en USD' },
                      { id: 'zones', title: 'Por zonas / distancia', sub: 'Tarifas personalizadas' },
                    ] as const
                  ).map((modeOpt) => (
                    <button
                      key={modeOpt.id}
                      type="button"
                      onClick={() =>
                        setDeliveryConfig((prev) => ({
                          ...prev,
                          mode: modeOpt.id as DeliveryMode,
                          enabled: modeOpt.id !== 'disabled',
                        }))
                      }
                      className={`p-3 rounded-xl border text-left transition-colors cursor-pointer ${
                        deliveryConfig.mode === modeOpt.id
                          ? 'bg-amber-400 border-amber-500 text-slate-950'
                          : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-white'
                      }`}
                    >
                      <p className="text-xs font-extrabold">{modeOpt.title}</p>
                      <p className="text-[11px] opacity-80 mt-0.5">{modeOpt.sub}</p>
                    </button>
                  ))}
                </div>

                {deliveryConfig.mode === 'flat' && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-bold text-slate-800">Tarifa fija de delivery (USD)</label>
                      <input
                        type="number"
                        min="0"
                        step="0.1"
                        value={deliveryConfig.flatFeeUsd}
                        onChange={(e) =>
                          setDeliveryConfig((prev) => ({
                            ...prev,
                            flatFeeUsd: Math.max(0, Number(e.target.value) || 0),
                          }))
                        }
                        className="mt-1 w-full px-3 py-2 text-sm tabular-nums border border-slate-300 rounded-xl"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-slate-800">
                        Envío gratis a partir de (USD, 0 = desactivado)
                      </label>
                      <input
                        type="number"
                        min="0"
                        step="1"
                        value={deliveryConfig.freeOverUsd || 0}
                        onChange={(e) =>
                          setDeliveryConfig((prev) => ({
                            ...prev,
                            freeOverUsd: Math.max(0, Number(e.target.value) || 0),
                          }))
                        }
                        className="mt-1 w-full px-3 py-2 text-sm tabular-nums border border-slate-300 rounded-xl"
                      />
                    </div>
                  </div>
                )}

                {deliveryConfig.mode === 'zones' && (
                  <div className="space-y-3">
                    <div className="flex items-center justify-between">
                      <p className="text-xs font-bold text-slate-800">Zonas de cobertura y tarifas</p>
                      <button
                        type="button"
                        onClick={handleAddDeliveryZone}
                        className="px-3 py-1.5 rounded-xl bg-slate-950 text-white text-xs font-bold inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Plus className="w-3.5 h-3.5" /> Agregar zona
                      </button>
                    </div>
                    {deliveryConfig.zones.length === 0 ? (
                      <p className="text-xs text-slate-500 p-3 rounded-xl bg-slate-50 border border-slate-200">
                        Agrega al menos una zona de cobertura para calcular el delivery por ubicación/distancia.
                      </p>
                    ) : (
                      <div className="space-y-2.5">
                        {deliveryConfig.zones.map((z) => (
                          <div
                            key={z.id}
                            className="p-3 rounded-xl bg-slate-50 border border-slate-200 grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-end"
                          >
                            <div className="sm:col-span-4">
                              <label className="block text-[11px] font-bold text-slate-700">Zona / Sector</label>
                              <input
                                type="text"
                                required
                                value={z.name}
                                onChange={(e) => handleUpdateZone(z.id, { name: e.target.value })}
                                placeholder="Ej. Este de Barquisimeto"
                                className="mt-1 w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-lg"
                              />
                            </div>
                            <div className="sm:col-span-3">
                              <label className="block text-[11px] font-bold text-slate-700">Ciudad / Estado</label>
                              <input
                                type="text"
                                value={z.cityOrState}
                                onChange={(e) => handleUpdateZone(z.id, { cityOrState: e.target.value })}
                                placeholder="Ej. Lara"
                                className="mt-1 w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-lg"
                              />
                            </div>
                            <div className="sm:col-span-2">
                              <label className="block text-[11px] font-bold text-slate-700">Tarifa USD</label>
                              <input
                                type="number"
                                min="0"
                                step="0.1"
                                value={z.priceUsd}
                                onChange={(e) =>
                                  handleUpdateZone(z.id, { priceUsd: Math.max(0, Number(e.target.value) || 0) })
                                }
                                className="mt-1 w-full px-2.5 py-1.5 text-xs tabular-nums bg-white border border-slate-300 rounded-lg"
                              />
                            </div>
                            <div className="sm:col-span-2">
                              <label className="block text-[11px] font-bold text-slate-700">Máx km</label>
                              <input
                                type="number"
                                min="0"
                                step="1"
                                value={z.maxDistanceKm || 0}
                                onChange={(e) =>
                                  handleUpdateZone(z.id, { maxDistanceKm: Math.max(0, Number(e.target.value) || 0) })
                                }
                                className="mt-1 w-full px-2.5 py-1.5 text-xs tabular-nums bg-white border border-slate-300 rounded-lg"
                              />
                            </div>
                            <div className="sm:col-span-1 flex justify-end">
                              <button
                                type="button"
                                onClick={() => handleRemoveZone(z.id)}
                                className="p-2 rounded-lg text-red-600 hover:bg-red-50 cursor-pointer"
                                title="Eliminar zona"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                <div>
                  <label className="block text-xs font-bold text-slate-800">Condiciones o tiempos de entrega</label>
                  <input
                    type="text"
                    maxLength={280}
                    value={deliveryConfig.conditions || ''}
                    onChange={(e) => setDeliveryConfig((prev) => ({ ...prev, conditions: e.target.value }))}
                    placeholder="Ej. Entregas mismo día para pedidos aprobados antes de las 4:00 PM."
                    className="mt-1 w-full px-3 py-2 text-xs border border-slate-300 rounded-xl"
                  />
                </div>
              </div>

              <div className="aev-card p-6 space-y-4">
                <div className="flex items-center gap-2.5">
                  <Clock className="w-5 h-5 text-amber-700" />
                  <div>
                    <h3 className="font-display text-lg font-extrabold text-slate-950">Horarios de atención</h3>
                    <p className="text-xs text-slate-500">Se muestran en la ficha pública de tu tienda.</p>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-800">Resumen visible</label>
                  <input
                    type="text"
                    maxLength={160}
                    value={scheduleSummary}
                    onChange={(e) => setScheduleSummary(e.target.value)}
                    placeholder="Ej. Lun a Sáb 8:30 AM - 6:30 PM"
                    className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-xl"
                  />
                </div>

                <div className="space-y-2">
                  {schedule.map((d, idx) => (
                    <div
                      key={d.day}
                      className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-xl bg-slate-50 border border-slate-200 text-xs"
                    >
                      <label className="flex items-center gap-2 font-bold text-slate-800 min-w-[120px] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={d.open}
                          onChange={(e) =>
                            setSchedule((prev) =>
                              prev.map((item, i) => (i === idx ? { ...item, open: e.target.checked } : item))
                            )
                          }
                          className="h-4 w-4 rounded text-amber-500"
                        />
                        {d.day}
                      </label>
                      {d.open ? (
                        <div className="flex items-center gap-2">
                          <input
                            type="time"
                            value={d.from}
                            onChange={(e) =>
                              setSchedule((prev) =>
                                prev.map((item, i) => (i === idx ? { ...item, from: e.target.value } : item))
                              )
                            }
                            className="px-2 py-1 bg-white border border-slate-300 rounded-lg tabular-nums"
                          />
                          <span>a</span>
                          <input
                            type="time"
                            value={d.to}
                            onChange={(e) =>
                              setSchedule((prev) =>
                                prev.map((item, i) => (i === idx ? { ...item, to: e.target.value } : item))
                              )
                            }
                            className="px-2 py-1 bg-white border border-slate-300 rounded-lg tabular-nums"
                          />
                        </div>
                      ) : (
                        <span className="text-slate-400 font-semibold">Cerrado</span>
                      )}
                    </div>
                  ))}
                </div>

                {logisticsMsg && (
                  <div
                    className={`p-3 rounded-xl border text-xs flex items-center gap-2 ${
                      logisticsMsg.type === 'success'
                        ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                        : 'bg-red-50 border-red-200 text-red-900'
                    }`}
                  >
                    <span>{logisticsMsg.text}</span>
                  </div>
                )}

                <button
                  type="submit"
                  disabled={savingLogistics}
                  className="px-5 py-2.5 aev-btn-primary text-sm inline-flex items-center gap-2 disabled:opacity-60"
                >
                  {savingLogistics && <Loader2 className="w-4 h-4 animate-spin" />}
                  Guardar horarios y delivery
                </button>
              </div>
            </form>
          )}

          {tab === 'liquidacion' && (
            <form onSubmit={handleSavePayoutInfo} className="aev-card p-6 space-y-4">
              <div>
                <h3 className="font-display text-lg font-extrabold text-slate-950">
                  Cuenta privada para liquidaciones (80% productos + 100% delivery)
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Solo el equipo administrativo de AlExpressVE ve estos datos para enviarte tus transferencias manuales. Nunca se muestran a compradores.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-bold text-slate-800">Banco receptor</label>
                  <select
                    required
                    value={payoutBank}
                    onChange={(e) => setPayoutBank(e.target.value)}
                    className="mt-1 w-full px-3 py-2.5 text-sm bg-white border border-slate-300 rounded-xl"
                  >
                    <option value="">Selecciona tu banco</option>
                    {VENEZUELAN_BANKS.map((b) => (
                      <option key={b} value={b}>
                        {b}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-800">Teléfono Pago Móvil (+58)</label>
                  <input
                    type="tel"
                    required
                    value={payoutPhone}
                    onChange={(e) => setPayoutPhone(e.target.value)}
                    placeholder="04121234567"
                    className="mt-1 w-full px-3 py-2.5 text-sm tabular-nums border border-slate-300 rounded-xl"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-800">Cédula / RIF del titular</label>
                  <input
                    type="text"
                    required
                    value={payoutDocument}
                    onChange={(e) => setPayoutDocument(e.target.value.toUpperCase())}
                    placeholder="V-12345678"
                    className="mt-1 w-full px-3 py-2.5 text-sm font-mono uppercase border border-slate-300 rounded-xl"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-800">Nombre completo del titular</label>
                  <input
                    type="text"
                    required
                    value={payoutHolderName}
                    onChange={(e) => setPayoutHolderName(e.target.value)}
                    className="mt-1 w-full px-3 py-2.5 text-sm border border-slate-300 rounded-xl"
                  />
                </div>
              </div>

              {payoutMsg && (
                <div
                  className={`p-3 rounded-xl border text-xs ${
                    payoutMsg.type === 'success'
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                      : 'bg-red-50 border-red-200 text-red-900'
                  }`}
                >
                  {payoutMsg.text}
                </div>
              )}

              <button
                type="submit"
                disabled={savingPayout}
                className="px-5 py-2.5 aev-btn-primary text-sm inline-flex items-center gap-2 disabled:opacity-60"
              >
                {savingPayout && <Loader2 className="w-4 h-4 animate-spin" />}
                Guardar cuenta receptora
              </button>
            </form>
          )}

          {tab === 'compartir' && (
            <div className="aev-card p-6 space-y-5">
              <div>
                <h3 className="font-display text-lg font-extrabold text-slate-950">Secret Key de AlExpressVE</h3>
                <p className="text-sm text-slate-600 mt-1">
                  Clave privada cifrada para vincular otros dispositivos autorizados de tu comercio.
                </p>
              </div>

              <form onSubmit={handleRevealSecret} className="space-y-3 max-w-md">
                <label htmlFor="sec-pass" className="block text-sm font-semibold text-slate-800">
                  Confirma tu contraseña actual para mostrarla
                </label>
                <PasswordInput
                  id="sec-pass"
                  required
                  autoComplete="current-password"
                  value={secretPassword}
                  onChange={(e) => setSecretPassword(e.target.value)}
                  placeholder="Tu contraseña"
                  className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-xl"
                />
                <button type="submit" disabled={revealingSecret} className="px-4 py-2.5 aev-btn-primary text-sm">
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
                  <div className="p-5 rounded-xl bg-slate-950 text-white space-y-3">
                    <p className="text-xs text-slate-400 uppercase tracking-wider">Tu Secret Key</p>
                    <p className="font-mono text-base font-bold break-all select-all">{revealedSecret}</p>
                    <button
                      type="button"
                      onClick={handleCopySecret}
                      className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-xs font-semibold cursor-pointer"
                    >
                      <Copy className="w-3.5 h-3.5" />
                      Copiar clave
                    </button>
                  </div>
                  <div className="flex flex-col items-center justify-center p-4 border border-slate-200 rounded-xl bg-slate-50">
                    <canvas ref={qrCanvasRef} />
                    <p className="text-xs text-slate-500 mt-2 text-center">Código QR privado de vinculación</p>
                  </div>
                </div>
              )}
            </div>
          )}

          {tab === 'cuenta' && (
            <div className="space-y-6">
              <div className="aev-card p-6">
                <h3 className="font-display text-lg font-extrabold text-slate-950">Dispositivos conectados</h3>
                <p className="text-sm text-slate-500 mt-0.5">Historial de navegadores y dispositivos registrados.</p>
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

              <div className="aev-card p-6 flex flex-wrap items-center justify-between gap-4">
                <div>
                  <h3 className="font-display text-lg font-extrabold text-slate-950">
                    Permisos de la aplicación
                  </h3>
                  <p className="text-sm text-slate-600 mt-0.5">
                    Activa ubicación GPS, cámara, notificaciones, micrófono y archivos directamente desde tu navegador/sistema o en Ajustes → Aplicaciones → AlExpressVE (APK).
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    openAppPermissionsPrompt({
                      title: 'Habilitar permisos de AlExpressVE',
                    })
                  }
                  className="px-4 py-2 rounded-xl bg-amber-400 hover:bg-amber-300 text-slate-950 text-xs font-extrabold cursor-pointer shrink-0"
                >
                  Habilitar permisos
                </button>
              </div>

              <div className="aev-card p-6">
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div>
                    <h3 className="font-display text-lg font-extrabold text-slate-950">Estado de la tienda</h3>
                    <p className="text-sm text-slate-600 mt-0.5">
                      Estado actual: <strong>{merchant.suspended ? 'Suspendida' : 'Activa'}</strong>. Una tienda suspendida queda oculta en AlExpressVE Compradores.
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
                    className={`px-4 py-2 text-sm font-bold rounded-xl border transition-colors disabled:opacity-50 cursor-pointer ${
                      merchant.suspended
                        ? 'bg-emerald-600 text-white border-emerald-600 hover:bg-emerald-700'
                        : 'bg-amber-50 text-amber-900 border-amber-300 hover:bg-amber-100'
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

              <div className="aev-card p-6 border-red-200">
                <h3 className="font-display text-lg font-extrabold text-red-700">Solicitar eliminación de cuenta</h3>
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
                        className="mt-1.5 w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-xl"
                      />
                    </div>
                    <div>
                      <label htmlFor="del-pass" className="block text-sm font-semibold text-slate-800">
                        Contraseña actual
                      </label>
                      <PasswordInput
                        id="del-pass"
                        required
                        autoComplete="current-password"
                        value={delPass}
                        onChange={(e) => setDelPass(e.target.value)}
                        wrapperClassName="relative mt-1.5"
                        className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-xl"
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
                      className="px-4 py-2.5 bg-red-600 hover:bg-red-700 text-white text-sm font-bold rounded-xl cursor-pointer"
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
