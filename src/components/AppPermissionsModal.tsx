import React, { useCallback, useEffect, useState } from 'react';
import {
  Bell,
  Camera,
  CheckCircle2,
  ExternalLink,
  FolderOpen,
  Globe,
  Loader2,
  MapPin,
  Mic,
  Monitor,
  RefreshCw,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  X,
} from 'lucide-react';
import {
  checkAllAppPermissions,
  getRuntimePlatformKind,
  openAppSettingsForPermissions,
  requestSinglePermissionRuntime,
  subscribeAppPermissionsPrompt,
  subscribeCapacitorAppResume,
  type AppPermissionKey,
  type AppPermissionStatus,
  type AppPermissionsModalRequest,
  type AppPermissionsSnapshot,
  type OpenAppSettingsResult,
} from '../lib/device';

interface PermissionMeta {
  key: AppPermissionKey;
  label: string;
  androidName: string;
  purpose: string;
  icon: React.ReactNode;
}

const PERMISSION_ITEMS: PermissionMeta[] = [
  {
    key: 'location',
    label: 'Ubicación (GPS)',
    androidName: 'Ubicación',
    purpose: 'Ubicar tu tienda o dirección de entrega en Venezuela.',
    icon: <MapPin className="w-4 h-4 text-rose-600 shrink-0" />,
  },
  {
    key: 'camera',
    label: 'Cámara',
    androidName: 'Cámara',
    purpose: 'Escáner de código de barras, verificación KYC, cédula/RIF y catálogo.',
    icon: <Camera className="w-4 h-4 text-amber-600 shrink-0" />,
  },
  {
    key: 'notifications',
    label: 'Notificaciones',
    androidName: 'Notificaciones',
    purpose: 'Alertas en tiempo real de pedidos, pagos, fiados y soporte.',
    icon: <Bell className="w-4 h-4 text-sky-600 shrink-0" />,
  },
  {
    key: 'microphone',
    label: 'Micrófono / Audio',
    androidName: 'Micrófono',
    purpose: 'Notas de voz y videollamadas en soporte o verificación.',
    icon: <Mic className="w-4 h-4 text-indigo-600 shrink-0" />,
  },
  {
    key: 'storage',
    label: 'Fotos y Archivos',
    androidName: 'Fotos y videos / Almacenamiento',
    purpose: 'Subir comprobantes de pago, fotos de productos y descargar reportes PDF.',
    icon: <FolderOpen className="w-4 h-4 text-emerald-600 shrink-0" />,
  },
];

function getStatusBadge(
  status: AppPermissionStatus,
  platformKind: 'apk' | 'exe' | 'web'
): {
  text: string;
  cls: string;
} {
  if (status === 'granted') {
    return {
      text: 'Activado',
      cls: 'bg-emerald-100 text-emerald-900 border-emerald-300',
    };
  }
  if (status === 'denied') {
    return {
      text:
        platformKind === 'apk'
          ? 'Desactivado · Activar en Ajustes'
          : platformKind === 'exe'
            ? 'Bloqueado · Revisar sistema'
            : 'Bloqueado · Activar en navegador',
      cls: 'bg-red-100 text-red-900 border-red-300',
    };
  }
  if (status === 'unsupported') {
    return {
      text: 'No disponible aquí',
      cls: 'bg-slate-100 text-slate-600 border-slate-300',
    };
  }
  return {
    text: 'Por activar',
    cls: 'bg-amber-100 text-amber-950 border-amber-300',
  };
}

export const AppPermissionsModal: React.FC = () => {
  const [open, setOpen] = useState(false);
  const [stage, setStage] = useState<'prompt' | 'activation_list'>('prompt');
  const [requestMeta, setRequestMeta] = useState<AppPermissionsModalRequest>({});
  const [snapshot, setSnapshot] = useState<AppPermissionsSnapshot>({
    location: 'unknown',
    camera: 'unknown',
    notifications: 'unknown',
    microphone: 'unknown',
    storage: 'unknown',
  });
  const [checking, setChecking] = useState(false);
  const [openingSettings, setOpeningSettings] = useState(false);
  const [busyPermKey, setBusyPermKey] = useState<AppPermissionKey | null>(null);
  const [settingsResult, setSettingsResult] = useState<OpenAppSettingsResult | null>(null);
  const [directFeedback, setDirectFeedback] = useState<{
    type: 'success' | 'warning';
    text: string;
  } | null>(null);

  const platformKind = getRuntimePlatformKind();
  const isApk = platformKind === 'apk';
  const isExe = platformKind === 'exe';

  const refreshSnapshot = useCallback(async () => {
    setChecking(true);
    try {
      const next = await checkAllAppPermissions();
      setSnapshot(next);
      return next;
    } finally {
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    return subscribeAppPermissionsPrompt((req) => {
      setRequestMeta(req);
      setSettingsResult(null);
      setDirectFeedback(null);
      setStage(req.autoJumpToActivationList ? 'activation_list' : 'prompt');
      setOpen(true);
      void refreshSnapshot();
    });
  }, [refreshSnapshot]);

  useEffect(() => {
    if (!open) return;
    return subscribeCapacitorAppResume(() => {
      void refreshSnapshot();
    });
  }, [open, refreshSnapshot]);

  const handleEnableAllClick = async () => {
    setOpeningSettings(true);
    setDirectFeedback(null);
    try {
      if (isApk) {
        // Android .apk: open Ajustes -> Aplicaciones -> AlExpressVE directly for the requested permission
        const res = await openAppSettingsForPermissions(true, requestMeta.focusPermission);
        setSettingsResult(res);
        setStage('activation_list');
        await refreshSnapshot();
        return;
      }

      // Web browser or Windows .exe (Electron): request and activate directly in-app / OS without Android route
      const keysToRequest: AppPermissionKey[] = requestMeta.focusPermission
        ? [requestMeta.focusPermission]
        : (['location', 'camera', 'notifications', 'microphone'] as AppPermissionKey[]).filter(
            (k) => snapshot[k] !== 'granted' && snapshot[k] !== 'unsupported'
          );

      const results: Partial<Record<AppPermissionKey, AppPermissionStatus>> = {};
      for (const k of keysToRequest.length > 0 ? keysToRequest : (['location'] as AppPermissionKey[])) {
        results[k] = await requestSinglePermissionRuntime(k);
      }

      const fresh = await refreshSnapshot();
      const focusKey = requestMeta.focusPermission;
      if (focusKey) {
        const finalStatus = results[focusKey] || fresh[focusKey];
        if (finalStatus === 'granted') {
          const item = PERMISSION_ITEMS.find((p) => p.key === focusKey);
          setDirectFeedback({
            type: 'success',
            text: `Permiso de ${item?.label || focusKey} activado directamente.`,
          });
          setStage('activation_list');
          return;
        }
        if (finalStatus === 'denied') {
          if (isExe) {
            const res = await openAppSettingsForPermissions(true, focusKey);
            setSettingsResult(res);
          }
          setDirectFeedback({
            type: 'warning',
            text: isExe
              ? 'El sistema tiene bloqueado este permiso. Actívalo en Privacidad del sistema y pulsa Verificar.'
              : 'El navegador bloqueó este permiso. Haz clic en el ícono del candado/ajustes junto a la URL para permitirlo.',
          });
        }
      } else {
        const grantedCount = Object.values(results).filter((v) => v === 'granted').length;
        setDirectFeedback({
          type: grantedCount > 0 ? 'success' : 'warning',
          text:
            grantedCount > 0
              ? 'Permisos activados directamente. Revisa el estado de cada uno abajo.'
              : 'Si algún permiso quedó bloqueado, actívalo desde el navegador o la configuración del sistema.',
        });
      }

      setStage('activation_list');
    } finally {
      setOpeningSettings(false);
    }
  };

  const handleOpenSettingsAgain = async () => {
    setOpeningSettings(true);
    try {
      const res = await openAppSettingsForPermissions(true, requestMeta.focusPermission);
      setSettingsResult(res);
      await refreshSnapshot();
    } finally {
      setOpeningSettings(false);
    }
  };

  const handleActivateSinglePermission = async (key: AppPermissionKey) => {
    setBusyPermKey(key);
    setDirectFeedback(null);
    try {
      if (isApk) {
        const resultStatus = await requestSinglePermissionRuntime(key);
        await refreshSnapshot();
        if (resultStatus !== 'granted') {
          const res = await openAppSettingsForPermissions(true, key);
          setSettingsResult(res);
        }
        return;
      }

      const resultStatus = await requestSinglePermissionRuntime(key);
      const fresh = await refreshSnapshot();
      const item = PERMISSION_ITEMS.find((p) => p.key === key);
      if (resultStatus === 'granted' || fresh[key] === 'granted') {
        setDirectFeedback({
          type: 'success',
          text: `Permiso de ${item?.label || key} activado.`,
        });
      } else if (resultStatus === 'denied') {
        if (isExe) {
          const res = await openAppSettingsForPermissions(true, key);
          setSettingsResult(res);
        }
        setDirectFeedback({
          type: 'warning',
          text: isExe
            ? `Permiso de ${item?.label || key} bloqueado en el sistema. Actívalo en Privacidad de Windows/macOS.`
            : `Permiso de ${item?.label || key} bloqueado en el navegador. Habilítalo en el candado de la URL.`,
        });
      }
    } finally {
      setBusyPermKey(null);
    }
  };

  if (!open) return null;

  const focusedItem = PERMISSION_ITEMS.find((p) => p.key === requestMeta.focusPermission);
  const orderedItems = focusedItem
    ? [focusedItem, ...PERMISSION_ITEMS.filter((p) => p.key !== focusedItem.key)]
    : PERMISSION_ITEMS;
  const allCoreGranted =
    snapshot.location === 'granted' &&
    snapshot.camera === 'granted' &&
    snapshot.notifications === 'granted';

  const defaultPromptDescription = isApk
    ? focusedItem
      ? `Al pulsar "Habilitar", abriremos Ajustes → Aplicaciones → AlExpressVE en el permiso "${focusedItem.androidName}" para activarlo.`
      : 'Al pulsar "Habilitar", abriremos Ajustes → Aplicaciones → AlExpressVE y luego verás los permisos a activar.'
    : isExe
      ? focusedItem
        ? `Al pulsar "Habilitar", AlExpressVE (.exe) activará directamente el permiso de ${focusedItem.label} en tu equipo.`
        : 'Al pulsar "Habilitar", AlExpressVE (.exe) solicitará y activará directamente los permisos del sistema.'
      : focusedItem
        ? `Al pulsar "Habilitar", tu navegador te pedirá activar directamente el permiso de ${focusedItem.label}.`
        : 'Al pulsar "Habilitar", tu navegador solicitará directamente los permisos necesarios para AlExpressVE.';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="aev-permissions-modal-title"
      className="fixed inset-0 z-50 bg-slate-950/65 backdrop-blur-xs flex items-center justify-center p-4"
    >
      <div className="w-full max-w-lg bg-white border border-slate-200 rounded-3xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        <header className="px-5 py-4 bg-slate-950 text-white flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <span className="w-9 h-9 rounded-xl bg-amber-400 text-slate-950 flex items-center justify-center shrink-0">
              {isApk ? (
                <Settings className="w-5 h-5" />
              ) : isExe ? (
                <Monitor className="w-5 h-5" />
              ) : (
                <Globe className="w-5 h-5" />
              )}
            </span>
            <div className="min-w-0">
              <h2 id="aev-permissions-modal-title" className="font-display text-base font-extrabold truncate">
                {stage === 'prompt'
                  ? requestMeta.title || 'Permisos requeridos · AlExpressVE'
                  : 'Permisos a activar en AlExpressVE'}
              </h2>
              <p className="text-[11px] text-amber-300 truncate">
                {isApk
                  ? `Ajustes → Aplicaciones → AlExpressVE → Permisos${focusedItem ? ` → ${focusedItem.androidName}` : ''}`
                  : isExe
                    ? 'Activación directa en aplicación de escritorio (.exe)'
                    : 'Activación directa desde tu navegador web'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setOpen(false)}
            aria-label="Cerrar ventana de permisos"
            className="p-1.5 rounded-lg text-slate-300 hover:text-white hover:bg-slate-800 cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </header>

        <div className="p-5 overflow-y-auto space-y-4">
          {stage === 'prompt' ? (
            <>
              <div className="p-4 rounded-2xl bg-amber-50 border border-amber-200 flex items-start gap-3">
                {isApk ? (
                  <Smartphone className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
                ) : isExe ? (
                  <Monitor className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
                ) : (
                  <Globe className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
                )}
                <div className="text-xs text-slate-800 space-y-1.5 leading-relaxed">
                  <p className="font-extrabold text-slate-950">
                    {focusedItem
                      ? `AlExpressVE necesita permiso de ${focusedItem.label}`
                      : isApk
                        ? 'Habilitar permisos de AlExpressVE en Ajustes'
                        : 'Habilitar permisos de AlExpressVE'}
                  </p>
                  <p>
                    {isApk
                      ? requestMeta.description || defaultPromptDescription
                      : defaultPromptDescription}
                  </p>
                </div>
              </div>

              {focusedItem && (
                <div className="p-3.5 rounded-2xl border border-slate-200 bg-slate-50 flex items-center gap-3">
                  <div className="w-9 h-9 rounded-xl bg-white border border-slate-200 flex items-center justify-center shrink-0">
                    {focusedItem.icon}
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-extrabold text-slate-950">{focusedItem.label}</p>
                    <p className="text-[11px] text-slate-600">{focusedItem.purpose}</p>
                  </div>
                </div>
              )}

              {isApk && (
                <div className="rounded-2xl border border-slate-200 p-3.5 bg-white space-y-2 text-xs text-slate-700">
                  <p className="font-bold text-slate-950">Ruta automática en Android (.apk):</p>
                  <p className="font-mono text-[11px] px-2.5 py-1.5 rounded-lg bg-slate-100 text-slate-900">
                    Ajustes → Aplicaciones → AlExpressVE → Permisos
                    {focusedItem ? ` → ${focusedItem.androidName}` : ''}
                  </p>
                </div>
              )}
            </>
          ) : (
            <>
              {isApk ? (
                <div className="p-3.5 rounded-2xl bg-slate-950 text-white space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-xs font-extrabold text-amber-300 flex items-center gap-1.5">
                      <ShieldAlert className="w-4 h-4 shrink-0" />
                      Ajustes → Aplicaciones → AlExpressVE
                      {focusedItem ? ` → ${focusedItem.androidName}` : ''}
                    </p>
                    <button
                      type="button"
                      disabled={openingSettings}
                      onClick={() => void handleOpenSettingsAgain()}
                      className="px-2.5 py-1 rounded-lg bg-amber-400 hover:bg-amber-300 text-slate-950 text-[11px] font-extrabold inline-flex items-center gap-1 cursor-pointer shrink-0"
                    >
                      <ExternalLink className="w-3 h-3" />
                      Abrir Ajustes
                    </button>
                  </div>
                  <p className="text-[11px] text-slate-300 leading-relaxed">
                    {settingsResult?.message ||
                      'Entra en AlExpressVE dentro de Ajustes → Aplicaciones, abre "Permisos" y activa el permiso solicitado.'}
                  </p>
                </div>
              ) : (
                <div className="p-3.5 rounded-2xl bg-slate-950 text-white space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-xs font-extrabold text-amber-300 flex items-center gap-1.5">
                      {isExe ? <Monitor className="w-4 h-4 shrink-0" /> : <Globe className="w-4 h-4 shrink-0" />}
                      {isExe ? 'Permisos del sistema (.exe)' : 'Permisos directos en navegador web'}
                    </p>
                    {isExe && (
                      <button
                        type="button"
                        disabled={openingSettings}
                        onClick={() => void handleOpenSettingsAgain()}
                        className="px-2.5 py-1 rounded-lg bg-amber-400 hover:bg-amber-300 text-slate-950 text-[11px] font-extrabold inline-flex items-center gap-1 cursor-pointer shrink-0"
                      >
                        <ExternalLink className="w-3 h-3" />
                        Privacidad PC
                      </button>
                    )}
                  </div>
                  <p className="text-[11px] text-slate-300 leading-relaxed">
                    {settingsResult?.message ||
                      (isExe
                        ? 'Pulsa "Habilitar" en cualquier permiso pendiente para activarlo directamente en la app o en la configuración de privacidad de tu PC.'
                        : 'Pulsa "Habilitar" en cualquier permiso pendiente para que el navegador lo active directamente. Si estaba bloqueado, habilítalo desde el candado de la URL.')}
                  </p>
                </div>
              )}

              {directFeedback && (
                <div
                  className={`p-3 rounded-xl border text-xs font-semibold ${
                    directFeedback.type === 'success'
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                      : 'bg-amber-50 border-amber-300 text-amber-950'
                  }`}
                >
                  {directFeedback.text}
                </div>
              )}

              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <p className="text-xs font-extrabold text-slate-950 uppercase tracking-wider">
                    Permisos a activar en AlExpressVE
                  </p>
                  <button
                    type="button"
                    disabled={checking}
                    onClick={() => void refreshSnapshot()}
                    className="inline-flex items-center gap-1 text-[11px] font-bold text-slate-700 hover:text-slate-950 cursor-pointer"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${checking ? 'animate-spin' : ''}`} />
                    Verificar estado
                  </button>
                </div>

                {orderedItems.map((item) => {
                  const status = snapshot[item.key];
                  const badge = getStatusBadge(status, platformKind);
                  const isFocused = requestMeta.focusPermission === item.key;
                  const isGranted = status === 'granted';

                  return (
                    <div
                      key={item.key}
                      className={`p-3 rounded-2xl border transition-colors flex items-center justify-between gap-3 ${
                        isFocused
                          ? 'bg-amber-50/90 border-amber-400 ring-2 ring-amber-300/40'
                          : isGranted
                            ? 'bg-emerald-50/40 border-emerald-200'
                            : 'bg-white border-slate-200'
                      }`}
                    >
                      <div className="flex items-start gap-2.5 min-w-0">
                        <div className="w-8 h-8 rounded-xl bg-white border border-slate-200 flex items-center justify-center shrink-0 mt-0.5">
                          {item.icon}
                        </div>
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <p className="text-xs font-extrabold text-slate-950">{item.label}</p>
                            <span
                              className={`text-[10px] font-bold px-2 py-0.5 rounded-md border ${badge.cls}`}
                            >
                              {badge.text}
                            </span>
                          </div>
                          <p className="text-[11px] text-slate-600 mt-0.5 leading-snug">
                            {item.purpose}
                          </p>
                          {isApk && (
                            <p className="text-[10px] font-mono text-slate-500 mt-0.5">
                              Ajustes → Aplicaciones → AlExpressVE → Permisos → {item.androidName}
                            </p>
                          )}
                        </div>
                      </div>

                      <div className="shrink-0">
                        {isGranted ? (
                          <span className="inline-flex items-center gap-1 text-xs font-bold text-emerald-700 px-2 py-1">
                            <CheckCircle2 className="w-4 h-4" />
                            Listo
                          </span>
                        ) : (
                          <button
                            type="button"
                            disabled={busyPermKey === item.key}
                            onClick={() => void handleActivateSinglePermission(item.key)}
                            className="px-3 py-1.5 rounded-xl bg-amber-400 hover:bg-amber-300 disabled:opacity-60 text-slate-950 text-xs font-extrabold cursor-pointer whitespace-nowrap"
                          >
                            {busyPermKey === item.key ? 'Activando...' : 'Habilitar'}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>

              {allCoreGranted && (
                <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs font-bold text-emerald-900 flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0" />
                  <span>Los permisos principales de AlExpressVE ya están activos.</span>
                </div>
              )}
            </>
          )}
        </div>

        <footer className="px-5 py-3.5 border-t border-slate-200 bg-slate-50 flex flex-wrap items-center justify-end gap-2">
          {stage === 'prompt' ? (
            <>
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="px-4 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-100 text-slate-800 text-xs font-bold cursor-pointer"
              >
                Ahora no
              </button>
              <button
                type="button"
                disabled={openingSettings}
                onClick={() => void handleEnableAllClick()}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-amber-400 hover:bg-amber-300 disabled:opacity-60 text-slate-950 text-xs font-extrabold cursor-pointer"
              >
                {openingSettings ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Settings className="w-3.5 h-3.5" />
                )}
                Habilitar
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={() => void refreshSnapshot()}
                disabled={checking}
                className="px-3.5 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-100 text-slate-800 text-xs font-bold cursor-pointer inline-flex items-center gap-1.5"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${checking ? 'animate-spin' : ''}`} />
                Ya los activé · Verificar
              </button>
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="px-4 py-2 rounded-xl bg-slate-950 hover:bg-slate-800 text-amber-300 text-xs font-extrabold cursor-pointer"
              >
                Listo, volver a la app
              </button>
            </>
          )}
        </footer>
      </div>
    </div>
  );
};
