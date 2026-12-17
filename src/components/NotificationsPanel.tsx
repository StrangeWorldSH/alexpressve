import React, { useEffect, useState } from 'react';
import { Check, CheckCheck, SlidersHorizontal, X } from 'lucide-react';
import { markAllNotificationsRead, markNotificationRead } from '../lib/api';
import {
  isCapacitorNativeApp,
  openAppPermissionsPrompt,
  subscribeCapacitorAppResume,
} from '../lib/device';
import {
  NOTIFICATION_EVENT_LABELS,
  getBrowserNotificationPermission,
  requestBrowserNotificationPermission,
} from '../lib/notifications';
import type { NotificationEventKey, NotificationItem, NotificationPreferences } from '../types';
import { AlExpressLogoMark } from './AlExpressLogoMark';

interface NotificationsPanelProps {
  open: boolean;
  onClose: () => void;
  notifications: NotificationItem[];
  prefs?: NotificationPreferences;
  onSavePrefs?: (prefs: NotificationPreferences) => Promise<void>;
}

export const NotificationsPanel: React.FC<NotificationsPanelProps> = ({
  open,
  onClose,
  notifications,
  prefs,
  onSavePrefs,
}) => {
  const [tab, setTab] = useState<'inbox' | 'prefs'>('inbox');
  const [pushState, setPushState] = useState<NotificationPermission | 'unsupported'>('default');
  const [savingPrefs, setSavingPrefs] = useState(false);

  useEffect(() => {
    void getBrowserNotificationPermission().then(setPushState);
    if (!open) return;
    return subscribeCapacitorAppResume(() => {
      void getBrowserNotificationPermission().then(setPushState);
    });
  }, [open]);

  if (!open) return null;

  const unreadIds = notifications.filter((n) => !n.read).map((n) => n.id);

  const handleTogglePref = async (key: NotificationEventKey) => {
    if (!prefs || !onSavePrefs || savingPrefs) return;
    setSavingPrefs(true);
    try {
      await onSavePrefs({ ...prefs, [key]: !prefs[key] });
    } finally {
      setSavingPrefs(false);
    }
  };

  const handleEnableBrowserPush = async () => {
    if (isCapacitorNativeApp() || pushState === 'denied' || pushState === 'unsupported') {
      openAppPermissionsPrompt({
        focusPermission: 'notifications',
        title: 'Habilitar Notificaciones en AlExpressVE',
      });
      return;
    }
    const res = await requestBrowserNotificationPermission();
    setPushState(res);
    if (res !== 'granted') {
      openAppPermissionsPrompt({
        focusPermission: 'notifications',
        title: 'Habilitar Notificaciones en AlExpressVE',
      });
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-xs flex justify-end">
      <div className="w-full max-w-md bg-white h-full shadow-2xl flex flex-col border-l border-slate-200">
        <header className="px-5 py-4 bg-amber-400 text-slate-950 flex items-center justify-between border-b border-amber-500/40">
          <div className="flex items-center gap-2.5">
            <AlExpressLogoMark className="w-9 h-9" title="Logo Notificaciones AlExpressVE" />
            <div>
              <h2 className="font-display text-base font-extrabold">Notificaciones</h2>
              <p className="text-xs font-medium text-slate-900">
                {unreadIds.length} sin leer · Tiempo real
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar notificaciones"
            className="p-2 rounded-lg hover:bg-amber-300 text-slate-950 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </header>

        <div className="grid grid-cols-2 border-b border-slate-200 bg-slate-50 p-1 gap-1">
          <button
            type="button"
            onClick={() => setTab('inbox')}
            className={`py-2 px-3 rounded-lg text-xs font-bold cursor-pointer ${
              tab === 'inbox' ? 'bg-white text-slate-950 shadow-2xs' : 'text-slate-600'
            }`}
          >
            Bandeja ({notifications.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('prefs')}
            className={`py-2 px-3 rounded-lg text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer ${
              tab === 'prefs' ? 'bg-white text-slate-950 shadow-2xs' : 'text-slate-600'
            }`}
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            Preferencias
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-3 bg-slate-50">
          {/* Web Push / APK Permission Card */}
          <div className="p-3.5 rounded-xl bg-white border border-slate-200 flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-xs font-bold text-slate-900 flex items-center gap-2">
                <AlExpressLogoMark className="w-5 h-5 rounded-md" />
                Alertas Push / Celular AlExpressVE
              </p>
              <p className="text-[11px] text-slate-500 mt-0.5">
                {pushState === 'granted'
                  ? 'Activadas en este dispositivo (push del sistema + alertas en vivo).'
                  : pushState === 'denied'
                    ? 'Bloqueadas en el sistema. Pulsa "Habilitar" para ir a Ajustes → AlExpressVE → Permisos.'
                    : pushState === 'unsupported'
                      ? 'En esta vista móvil las alertas en vivo y vibración están activas. Para push del sistema usa el APK con google-services.json o Chrome.'
                      : 'Activa avisos instantáneos para pedidos, pagos, fiados, chats y envíos.'}
              </p>
            </div>
            {pushState !== 'granted' && (
              <button
                type="button"
                onClick={handleEnableBrowserPush}
                className="px-3 py-1.5 rounded-lg bg-amber-400 hover:bg-amber-300 text-slate-950 text-xs font-extrabold whitespace-nowrap cursor-pointer"
              >
                Habilitar
              </button>
            )}
          </div>

          {tab === 'inbox' ? (
            <>
              {unreadIds.length > 0 && (
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={() => void markAllNotificationsRead(unreadIds)}
                    className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-700 hover:text-slate-950 cursor-pointer"
                  >
                    <CheckCheck className="w-3.5 h-3.5 text-emerald-600" />
                    Marcar todas como leídas
                  </button>
                </div>
              )}

              {notifications.length === 0 ? (
                <div className="p-8 text-center bg-white rounded-2xl border border-slate-200">
                  <AlExpressLogoMark className="w-12 h-12 mx-auto mb-2.5 opacity-90" />
                  <p className="text-sm font-bold text-slate-800">Sin notificaciones aún</p>
                  <p className="text-xs text-slate-500 mt-1">
                    Aquí verás avisos en vivo de mensajes, pedidos, pagos, tickets, strikes y verificaciones.
                  </p>
                </div>
              ) : (
                notifications.map((item) => (
                  <article
                    key={item.id}
                    className={`p-3.5 rounded-xl border transition-colors ${
                      item.read
                        ? 'bg-white border-slate-200'
                        : 'bg-amber-50/90 border-amber-300 shadow-2xs'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2.5">
                      <div className="flex items-start gap-2.5 min-w-0">
                        <AlExpressLogoMark className="w-6 h-6 rounded-lg mt-0.5" />
                        <div className="min-w-0">
                          <h3 className="text-xs font-bold text-slate-950">{item.title}</h3>
                          <p className="text-xs text-slate-700 mt-1 leading-relaxed">{item.body}</p>
                        </div>
                      </div>
                      {!item.read && (
                        <button
                          type="button"
                          onClick={() => void markNotificationRead(item.id)}
                          title="Marcar leída"
                          className="p-1 rounded-md hover:bg-amber-200/70 text-slate-700 cursor-pointer shrink-0"
                        >
                          <Check className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                    <p className="text-[10px] font-mono text-slate-400 mt-2 pl-8">
                      {new Date(item.createdAt).toLocaleString('es-VE')}
                    </p>
                  </article>
                ))
              )}
            </>
          ) : (
            <div className="space-y-2">
              {!prefs ? (
                <p className="text-xs text-slate-500 p-4 bg-white rounded-xl border border-slate-200">
                  Inicia sesión como comprador para personalizar los 12 tipos de notificaciones.
                </p>
              ) : (
                (Object.keys(NOTIFICATION_EVENT_LABELS) as NotificationEventKey[]).map((key) => {
                  const meta = NOTIFICATION_EVENT_LABELS[key];
                  const enabled = prefs[key] !== false;
                  return (
                    <label
                      key={key}
                      className="flex items-center justify-between gap-3 p-3 rounded-xl bg-white border border-slate-200 cursor-pointer"
                    >
                      <div className="min-w-0">
                        <p className="text-xs font-bold text-slate-900">{meta.title}</p>
                        <p className="text-[11px] text-slate-500">{meta.description}</p>
                      </div>
                      <input
                        type="checkbox"
                        checked={enabled}
                        disabled={savingPrefs}
                        onChange={() => void handleTogglePref(key)}
                        className="w-4 h-4 accent-amber-500 shrink-0"
                      />
                    </label>
                  );
                })
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
