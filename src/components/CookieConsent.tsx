import React, { useEffect, useState } from 'react';
import {
  formatPlatformFiscalIdentification,
  formatPlatformVersionBadge,
  usePlatformLegalConfig,
} from '../lib/platformLegal';
const CONSENT_COOKIE = 'aev_cookie_preferences';
function readConsent(): 'accepted' | 'rejected' | null {
  const value = document.cookie.split('; ').find((item) => item.startsWith(`${CONSENT_COOKIE}=`))?.split('=')[1];
  return value === 'accepted' || value === 'rejected' ? value : null;
}
export const CookieConsent: React.FC = () => {
  const [choice, setChoice] = useState<'accepted' | 'rejected' | null>(() => readConsent());
  const [detailsOpen, setDetailsOpen] = useState(false);
  const legal = usePlatformLegalConfig();
  useEffect(() => {
    if (!choice) return;
    document.cookie = `${CONSENT_COOKIE}=${choice}; Max-Age=31536000; Path=/; SameSite=Lax; Secure`;
    if (choice === 'rejected') Object.keys(localStorage).filter((key) => key.startsWith('aev_recommendation_interests_')).forEach((key) => localStorage.removeItem(key));
  }, [choice]);
  if (choice) return null;
  return <div className="fixed bottom-3 left-3 right-3 z-[80] mx-auto max-w-3xl rounded-2xl border border-slate-300 bg-white p-4 shadow-2xl"><div className="flex flex-wrap items-start justify-between gap-3"><div className="min-w-0 flex-1"><h3 className="text-sm font-extrabold text-slate-950">Cookies y preferencias</h3><p className="mt-1 text-xs leading-relaxed text-slate-600">Usamos almacenamiento esencial para el funcionamiento de la app. Si aceptas, también guardaremos en este dispositivo tus intereses de categorías para personalizar los productos recomendados. No usamos esta preferencia para publicidad ni la compartimos con tiendas.</p><button type="button" onClick={() => setDetailsOpen((v) => !v)} className="mt-2 text-xs font-bold text-amber-800 underline">{detailsOpen ? 'Ocultar detalles' : 'Ver detalles'}</button>{detailsOpen && <div className="mt-2 space-y-1 text-xs text-slate-600"><p>Puedes rechazar la personalización y seguir usando AlExpressVE. La elección se guarda durante un año en una cookie propia. Puedes borrar cookies y datos del sitio desde el navegador; al volver, te preguntaremos de nuevo.</p><p className="font-semibold text-slate-800">{formatPlatformFiscalIdentification(legal)} · Versión {formatPlatformVersionBadge(legal)}</p></div>}</div><div className="flex shrink-0 flex-wrap gap-2"><button type="button" onClick={() => setChoice('rejected')} className="rounded-xl border border-slate-300 px-3 py-2 text-xs font-bold text-slate-700">Rechazar</button><button type="button" onClick={() => setChoice('accepted')} className="rounded-xl bg-slate-950 px-3 py-2 text-xs font-bold text-amber-300">Aceptar personalización</button></div></div></div>;
};
