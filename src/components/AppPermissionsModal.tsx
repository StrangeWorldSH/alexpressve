import React, { useCallback, useEffect, useState } from 'react';
import {
  Bell,
  Camera,
  CheckCircle2,
  ExternalLink,
  FolderOpen,
  Loader2,
  MapPin,
  Mic,
  RefreshCw,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  X,
} from 'lucide-react';
import {
  checkAllAppPermissions,
  isCapacitorNativeApp,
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
    purpose: 'Videollamada de verificación KYC, foto de cédula/RIF y catálogo.',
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

function getStatusBadge(status: AppPermissionStatus): {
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
      text: 'Desactivado · Activar en Ajustes',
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

  const refreshSnapshot = useCallback(async () => {
    setChecking(true);
    try {
      const next = await checkAllAppPermissions();
      setSnapshot(next);
    } finally {
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    return subscribeAppPermissionsPrompt((req) => {
      setRequestMeta(req);
      setSettingsResult(null);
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
    try {
      // 1. Open Android Ajustes -> Aplicaciones -> AlExpressVE directly when running as .apk
      const res = await openAppSettingsForPermissions(true);
      setSettingsResult(res);

      // 2. If a focused permission is still in browser prompt mode on web, attempt runtime prompt too
      if (!res.openedNativeSettings && requestMeta.focusPermission) {
        const current = snapshot[requestMeta.focusPermission];
        if (current === 'prompt' || current === 'unknown') {
          await requestSinglePermissionRuntime(requestMeta.focusPermission);
        }
      }

      // 3. Always show the permissions checklist to activate in AlExpressVE
      setStage('activation_list');
      await refreshSnapshot();
    } finally {
      setOpeningSettings(false);
    }
  };

  const handleOpenSettingsAgain = async () => {
    setOpeningSettings(true);
    try {
      const res = await openAppSettingsForPermissions(true);
      setSettingsResult(res);
      await refreshSnapshot();
    } finally {
      setOpeningSettings(false);
    }
  };

  const handleActivateSinglePermission = async (key: AppPermissionKey) => {
    setBusyPermKey(key);
    try {
      const resultStatus = await requestSinglePermissionRuntime(key);
      await refreshSnapshot();
      if (resultStatus === 'denied' || isCapacitorNativeApp()) {
        const res = await openAppSettingsForPermissions(true);
        setSettingsResult(res);
      }
    } finally {
      setBusyPermKey(null);
    }
  };

  if (!open) return null;

  const focusedItem = PERMISSION_ITEMS.find((p) => p.key === requestMeta.focusPermission);
  const allCoreGranted =
    snapshot.location === 'granted' &&
    snapshot.camera === 'granted' &&
    snapshot.notifications === 'granted';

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
              <Settings className="w-5 h-5" />
            </span>
            <div className="min-w-0">
              <h2 id="aev-permissions-modal-title" className="font-display text-base font-extrabold truncate">
                {stage === 'prompt'
                  ? requestMeta.title || 'Permisos requeridos · AlExpressVE'
                  : 'Permisos a activar en AlExpressVE'}
              </h2>
              <p className="text-[11px] text-amber-300 truncate">
                Ajustes → Aplicaciones → AlExpressVE → Permisos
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
                <Smartphone className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
                <div className="text-xs text-slate-800 space-y-1.5 leading-relaxed">
                  <p className="font-extrabold text-slate-950">
                    {focusedItem
                      ? `AlExpressVE necesita permiso de ${focusedItem.label}`
                      : 'Habilitar permisos de AlExpressVE en Ajustes'}
                  </p>
                  <p>
                    {requestMeta.description ||
                      'Al pulsar "Habilitar", la aplicación abrirá la configuración del sistema en Ajustes → Aplicaciones → AlExpressVE y luego te mostrará los permisos a activar.'}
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

              <div className="rounded-2xl border border-slate-200 p-3.5 bg-white space-y-2 text-xs text-slate-700">
                <p className="font-bold text-slate-950">Ruta automática en Android (.apk):</p>
                <p className="font-mono text-[11px] px-2.5 py-1.5 rounded-lg bg-slate-100 text-slate-900">
                  Ajustes → Aplicaciones → AlExpressVE → Permisos
                </p>
              </div>
            </>
          ) : (
            <>
              <div className="p-3.5 rounded-2xl bg-slate-950 text-white space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs font-extrabold text-amber-300 flex items-center gap-1.5">
                    <ShieldAlert className="w-4 h-4 shrink-0" />
                    Ruta en tu teléfono: Ajustes → Aplicaciones → AlExpressVE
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
                    'Entra en AlExpressVE dentro de Ajustes → Aplicaciones, abre "Permisos" y activa los que necesites de la lista inferior.'}
                </p>
              </div>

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

                {PERMISSION_ITEMS.map((item) => {
                  const status = snapshot[item.key];
                  const badge = getStatusBadge(status);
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
                          <p className="text-[10px] font-mono text-slate-500 mt-0.5">
                            Ajustes → AlExpressVE → Permisos → {item.androidName}
                          </p>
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
                            {busyPermKey === item.key ? 'Abriendo...' : 'Habilitar'}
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
