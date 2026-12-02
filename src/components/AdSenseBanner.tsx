import React, { useEffect, useRef } from 'react';

declare global {
  interface Window {
    adsbygoogle?: Array<Record<string, unknown>>;
  }
}

const ADSENSE_CLIENT_ID = 'ca-pub-5156908210602705';
const ENV_AD_SLOT_ID = (import.meta.env.VITE_ADSENSE_SLOT_ID || '').trim();

interface AdSenseBannerProps {
  slotId?: string;
  className?: string;
}

/**
 * Compact, visible, silent Google AdSense banner strip.
 * Keeps ad impressions policy-compliant (visible in layout, zero audio autoplay, never hidden off-screen).
 */
export const AdSenseBanner: React.FC<AdSenseBannerProps> = ({ slotId, className = '' }) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const pushedRef = useRef(false);
  const effectiveSlotId = (slotId || ENV_AD_SLOT_ID).trim();

  const isWebHttpOrigin =
    typeof window !== 'undefined' &&
    (window.location.protocol === 'http:' || window.location.protocol === 'https:');

  useEffect(() => {
    if (!isWebHttpOrigin || !effectiveSlotId || pushedRef.current) return;
    pushedRef.current = true;
    try {
      window.adsbygoogle = window.adsbygoogle || [];
      window.adsbygoogle.push({});
    } catch {
      // Ignore gracefully when AdSense script is blocked by adblockers or pending domain approval
    }
  }, [effectiveSlotId, isWebHttpOrigin]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const muteEmbeddedMedia = () => {
      el.querySelectorAll('video, audio').forEach((media) => {
        const m = media as HTMLMediaElement;
        m.muted = true;
        m.volume = 0;
      });
    };
    muteEmbeddedMedia();
    const observer = new MutationObserver(muteEmbeddedMedia);
    observer.observe(el, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, []);

  if (!isWebHttpOrigin) {
    return null;
  }

  return (
    <aside
      ref={containerRef}
      aria-label="Espacio publicitario"
      className={`w-full rounded-xl border border-slate-200/80 bg-white/90 px-3 py-1.5 shadow-2xs ${className}`}
    >
      <div className="flex items-center justify-between gap-2 text-[10px] font-semibold uppercase tracking-wider text-slate-400 mb-1">
        <span>Publicidad</span>
        <span>Anuncio silencioso</span>
      </div>
      {effectiveSlotId ? (
        <ins
          className="adsbygoogle block w-full min-h-[50px] max-h-[90px] overflow-hidden"
          data-ad-client={ADSENSE_CLIENT_ID}
          data-ad-slot={effectiveSlotId}
          data-ad-format="horizontal"
          data-full-width-responsive="true"
        />
      ) : (
        <div className="w-full min-h-[44px] max-h-[60px] rounded-lg bg-slate-50 border border-dashed border-slate-200 flex items-center justify-center px-3 text-[11px] text-slate-500 text-center">
          Espacio patrocinado compacto · Anuncios automáticos de Google AdSense activos
        </div>
      )}
    </aside>
  );
};
