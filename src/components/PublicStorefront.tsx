import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  Clock,
  Download,
  ExternalLink,
  Globe2,
  Loader2,
  MapPin,
  MessageCircle,
  MessageSquare,
  Package,
  ShieldCheck,
  ShoppingBag,
  Star,
  Store,
  Truck,
  UserCheck,
} from 'lucide-react';
import {
  loadPublicStoreBySlug,
  resolveProductImageSrc,
  subscribeStoreReviews,
} from '../lib/api';
import { isStoreDeliveryAvailable, isStoreOpenNow } from '../lib/commission';
import { downloadStorePromotionalPoster } from '../lib/storePoster';
import type { ExchangeRateInfo, Product, PublicStorePreview, VerifiedReview } from '../types';
import { VerificationBadge } from './VerificationBadge';

interface PublicStorefrontProps {
  slug: string;
  exchangeRate: ExchangeRateInfo | null;
  onExitStorefront: () => void;
  onRequireBuyerLogin: (slug: string) => void;
}

export const PublicStorefront: React.FC<PublicStorefrontProps> = ({
  slug,
  exchangeRate,
  onExitStorefront,
  onRequireBuyerLogin,
}) => {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [store, setStore] = useState<PublicStorePreview | null>(null);
  const [merchantId, setMerchantId] = useState('');
  const [merchantPhone, setMerchantPhone] = useState('');
  const [reviews, setReviews] = useState<VerifiedReview[]>([]);
  const [categoryFilter, setCategoryFilter] = useState('Todas');
  const [failedImgs, setFailedImgs] = useState<Record<string, boolean>>({});
  const [downloadingPoster, setDownloadingPoster] = useState(false);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    loadPublicStoreBySlug(slug)
      .then((res) => {
        if (!active) return;
        if (!res) {
          setError('No encontramos ninguna tienda publicada con este enlace.');
          setStore(null);
          return;
        }
        setStore(res.preview);
        setMerchantId(res.merchantId);
        setMerchantPhone(res.phone);
      })
      .catch((err) => {
        if (active) {
          setError(err instanceof Error ? err.message : 'No se pudo cargar la tienda.');
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [slug]);

  useEffect(() => {
    if (!merchantId) return;
    const unsub = subscribeStoreReviews(merchantId, setReviews);
    return () => unsub();
  }, [merchantId]);

  const categories = useMemo(() => {
    if (!store) return ['Todas'];
    const set = new Set(store.products.map((p) => p.category || 'Otros'));
    return ['Todas', ...Array.from(set)];
  }, [store]);

  const filteredProducts = useMemo(() => {
    if (!store) return [];
    if (categoryFilter === 'Todas') return store.products;
    return store.products.filter((p) => p.category === categoryFilter);
  }, [store, categoryFilter]);

  const resolveImg = (url: string) => resolveProductImageSrc(url);

  const whatsappHref = (product?: Product) => {
    const cleanDigits = merchantPhone.replace(/\D/g, '');
    if (!cleanDigits) return '#';
    const text = product
      ? `Hola ${store?.storeName || ''}, vi "${product.name}" en AlExpressVE.`
      : `Hola ${store?.storeName || ''}, visité tu tienda en AlExpressVE.`;
    return `https://wa.me/${cleanDigits}?text=${encodeURIComponent(text)}`;
  };

  const storeDeliveryOk = useMemo(
    () => Boolean(store && isStoreDeliveryAvailable(store.deliveryEnabled, store.deliveryConfig)),
    [store]
  );

  const storeOpenStatus = useMemo(
    () => (store ? isStoreOpenNow(store.schedule) : { isOpen: true, label: 'Abierta ahora' }),
    [store]
  );

  const deliveryLabel = useMemo(() => {
    if (!store) return '';
    if (!isStoreDeliveryAvailable(store.deliveryEnabled, store.deliveryConfig)) {
      return 'Sin delivery · Solo observar y calificar';
    }
    if (store.deliveryConfig?.mode === 'free') return 'Delivery gratis';
    if (store.deliveryConfig?.mode === 'flat') {
      return `Delivery tarifa fija ($${Number(store.deliveryConfig.flatFeeUsd || 0).toFixed(2)})`;
    }
    if (store.deliveryConfig?.mode === 'zones') {
      return `Delivery por zonas (${store.deliveryConfig.zones?.length || 0} zonas)`;
    }
    return 'Delivery disponible';
  }, [store]);

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      <header className="bg-amber-400 text-slate-950 border-b border-amber-500/40 px-4 sm:px-8 py-3.5 sticky top-0 z-30 shadow-xs">
        <div className="max-w-6xl mx-auto flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <img
              src="./assets/aistudio/favicon_36039323.jpeg"
              alt="AlExpressVE"
              className="w-9 h-9 rounded-lg object-cover border border-slate-900/20 bg-white"
            />
            <div>
              <span className="font-display text-lg font-extrabold tracking-tight text-slate-950">
                AlExpress<span className="text-slate-900 underline decoration-2">VE</span>
              </span>
              <p className="text-[11px] font-bold text-slate-900/80">Vista previa pública de tienda</p>
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            {exchangeRate && exchangeRate.rate > 0 && (
              <span className="hidden sm:inline px-2.5 py-1 rounded-lg bg-white/90 text-xs font-mono font-bold text-slate-900 tabular-nums border border-amber-500/30">
                BCV {exchangeRate.rate.toLocaleString('es-VE', { maximumFractionDigits: 2 })} VES/USD
              </span>
            )}
            <button
              type="button"
              onClick={onExitStorefront}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white hover:bg-amber-50 text-xs font-bold text-slate-950 border border-slate-900/15 cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              Volver
            </button>
            {store && (
              <button
                type="button"
                onClick={() => onRequireBuyerLogin(store.slug)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-950 hover:bg-slate-800 text-xs font-bold text-white cursor-pointer"
              >
                <UserCheck className="w-3.5 h-3.5 text-amber-400" />
                {storeDeliveryOk ? 'Ingresar para comprar' : 'Ingresar para calificar'}
              </button>
            )}
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-8 py-7">
        {loading ? (
          <div className="bg-white border border-slate-200 rounded-2xl p-12 flex flex-col items-center justify-center gap-3 text-slate-600">
            <Loader2 className="w-7 h-7 animate-spin text-amber-500" />
            <p className="text-sm font-semibold">Cargando catálogo de la tienda en Venezuela...</p>
          </div>
        ) : error || !store ? (
          <div className="bg-white border border-slate-200 rounded-2xl p-10 text-center space-y-4">
            <Store className="w-10 h-10 text-slate-400 mx-auto" />
            <h1 className="font-display text-xl font-bold text-slate-900">Tienda no disponible</h1>
            <p className="text-sm text-slate-600">{error || 'Este enlace no corresponde a una tienda activa.'}</p>
            <button
              type="button"
              onClick={onExitStorefront}
              className="px-5 py-2.5 bg-amber-400 hover:bg-amber-300 text-slate-950 text-sm font-bold rounded-xl cursor-pointer"
            >
              Volver a AlExpressVE
            </button>
          </div>
        ) : store.suspended ? (
          <div className="bg-white border border-amber-300 rounded-2xl p-10 text-center space-y-3">
            <h1 className="font-display text-xl font-bold text-slate-900">{store.storeName}</h1>
            <p className="text-sm text-amber-900">
              {store.suspensionReason
                ? `Esta tienda fue suspendida temporalmente por moderación (${store.suspensionReason}).`
                : 'Esta tienda se encuentra temporalmente pausada por su comercio.'}
            </p>
            {store.suspendedUntil && (
              <p className="text-xs text-slate-500">
                Revisión programada: {new Date(store.suspendedUntil).toLocaleString('es-VE')}
              </p>
            )}
          </div>
        ) : (
          <div className="space-y-6">
            {/* Mandatory Buyer Auth / Delivery Policy Notice */}
            <div
              className={`rounded-2xl border p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                storeDeliveryOk
                  ? 'bg-amber-50 border-amber-300'
                  : 'bg-slate-100 border-slate-300'
              }`}
            >
              <div className="flex items-start gap-3">
                <ShieldCheck
                  className={`w-5 h-5 shrink-0 mt-0.5 ${storeDeliveryOk ? 'text-amber-700' : 'text-slate-700'}`}
                />
                <div>
                  <p className="text-xs font-extrabold text-slate-950">
                    {storeDeliveryOk
                      ? 'Compra segura con verificación de identidad (+18)'
                      : 'Modo solo observación y calificaciones (tienda sin delivery)'}
                  </p>
                  <p className="text-xs text-slate-700 mt-0.5">
                    {storeDeliveryOk
                      ? 'En AlExpressVE no se permiten compras como invitado. Inicia sesión en AlExpressVE Compradores para agregar productos de esta tienda a tu carrito multitienda.'
                      : 'Esta tienda no tiene servicio de delivery activo, por lo que no se pueden realizar compras en línea. Puedes observar su catálogo completo e iniciar sesión para ver o dejar tu calificación.'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => onRequireBuyerLogin(store.slug)}
                className="px-4 py-2 rounded-xl bg-slate-950 hover:bg-slate-800 text-amber-300 text-xs font-bold whitespace-nowrap cursor-pointer"
              >
                {storeDeliveryOk ? 'Iniciar sesión / Registrarme' : 'Ingresar para calificar'}
              </button>
            </div>

            {/* Store Banner — private owner identity and payout data are NEVER shown */}
            <section className="rounded-3xl bg-white border border-slate-200 p-6 sm:p-8 shadow-sm flex flex-col md:flex-row md:items-center justify-between gap-6">
              <div className="flex items-start gap-4">
                <img
                  src={store.logoUrl || './assets/aistudio/favicon_36039323.jpeg'}
                  alt={store.storeName}
                  className="w-20 h-20 rounded-2xl object-cover border border-slate-200 bg-white shrink-0"
                />
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center gap-2.5 text-xs">
                    <VerificationBadge verified={store.verified} size="md" />
                    <span
                      className={`px-2 py-0.5 rounded-md text-xs font-extrabold tabular-nums ${
                        (store.strikes ?? 0) > 0
                          ? 'bg-orange-100 text-orange-900 border border-orange-300'
                          : 'bg-slate-100 text-slate-700 border border-slate-200'
                      }`}
                    >
                      Strikes: {store.strikes ?? 0}/3
                    </span>
                    <span className="text-slate-300">·</span>
                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md font-extrabold border ${
                        storeOpenStatus.isOpen
                          ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                          : 'bg-rose-50 text-rose-800 border-rose-200'
                      }`}
                    >
                      <Clock className="w-3 h-3" />
                      {storeOpenStatus.label}
                    </span>
                    <span className="text-slate-300">·</span>
                    <span className="inline-flex items-center gap-1 font-semibold text-slate-700">
                      <Truck className="w-3.5 h-3.5 text-amber-600" />
                      {deliveryLabel}
                    </span>
                    <span className="text-slate-300">·</span>
                    <span className="inline-flex items-center gap-1 font-semibold text-slate-700 tabular-nums">
                      <Star className="w-3.5 h-3.5 text-amber-500 fill-amber-400" />
                      {store.ratingCount > 0 ? `${store.ratingAverage.toFixed(1)} (${store.ratingCount})` : 'Sin reseñas aún'}
                    </span>
                  </div>
                  <h1 className="font-display text-2xl sm:text-3xl font-extrabold text-slate-950">
                    {store.storeName}
                  </h1>
                  <p className="text-sm text-slate-600 max-w-2xl">{store.description}</p>
                  <div className="flex flex-wrap items-center gap-4 text-xs text-slate-600">
                    <span className="inline-flex items-center gap-1.5">
                      <MapPin className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                      {store.address || 'Dirección comercial en Venezuela'}
                    </span>
                    {store.scheduleSummary && (
                      <span className="inline-flex items-center gap-1.5">
                        <Clock className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                        {store.scheduleSummary}
                      </span>
                    )}
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap gap-2 shrink-0">
                {store.website && (
                  <a
                    href={store.website}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-xs font-bold text-slate-800 whitespace-nowrap"
                  >
                    <Globe2 className="w-3.5 h-3.5 text-sky-600" />
                    Sitio web
                    <ExternalLink className="w-3 h-3" />
                  </a>
                )}
                <a
                  href={
                    store.location
                      ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(
                          `${store.location.lat},${store.location.lng}`
                        )}`
                      : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(
                          `${store.storeName} ${store.address || 'Venezuela'}`
                        )}`
                  }
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-amber-50 hover:bg-amber-100 border border-amber-300 text-xs font-extrabold text-slate-950 whitespace-nowrap"
                >
                  <MapPin className="w-3.5 h-3.5 text-amber-700" />
                  Ver ubicación de la tienda
                  <ExternalLink className="w-3 h-3 text-amber-700" />
                </a>
                {merchantPhone && (
                  <a
                    href={whatsappHref()}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-xs font-bold text-white whitespace-nowrap"
                  >
                    <MessageCircle className="w-3.5 h-3.5" />
                    WhatsApp
                  </a>
                )}
                <button
                  type="button"
                  disabled={downloadingPoster}
                  onClick={async () => {
                    if (!store) return;
                    setDownloadingPoster(true);
                    try {
                      await downloadStorePromotionalPoster({
                        merchantId,
                        storeName: store.storeName,
                        slug: store.slug,
                        description: store.description,
                        address: store.address,
                        scheduleSummary: store.scheduleSummary,
                        verified: store.verified,
                        logoUrl: store.logoUrl,
                        products: store.products
                          .filter((p) => !merchantId || p.merchantId === merchantId)
                          .slice(0, 8)
                          .map((p) => ({
                            merchantId: p.merchantId,
                            name: p.name,
                            priceUsd: p.priceUsd || p.price,
                            imageUrl: p.imageUrl,
                          })),
                      });
                    } finally {
                      setDownloadingPoster(false);
                    }
                  }}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white hover:bg-amber-50 border border-amber-300 text-xs font-extrabold text-slate-950 whitespace-nowrap cursor-pointer disabled:opacity-55"
                >
                  {downloadingPoster ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-600" />
                  ) : (
                    <Download className="w-3.5 h-3.5 text-amber-700" />
                  )}
                  Descargar póster promocional
                </button>
                <button
                  type="button"
                  onClick={() => onRequireBuyerLogin(store.slug)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-950 hover:bg-slate-800 text-xs font-extrabold text-amber-300 whitespace-nowrap cursor-pointer"
                >
                  <MessageSquare className="w-3.5 h-3.5" />
                  Abrir chat con la tienda
                </button>
              </div>
            </section>

            {/* Category filter */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap gap-2">
                {categories.map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setCategoryFilter(cat)}
                    className={`px-3.5 py-2 rounded-xl text-xs font-bold border transition-colors cursor-pointer ${
                      categoryFilter === cat
                        ? 'bg-amber-400 text-slate-950 border-amber-500'
                        : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'
                    }`}
                  >
                    {cat}
                  </button>
                ))}
              </div>
              <span className="text-xs font-mono text-slate-500 tabular-nums">
                {filteredProducts.length} productos
              </span>
            </div>

            {filteredProducts.length === 0 ? (
              <div className="bg-white border border-slate-200 rounded-2xl p-12 text-center text-sm text-slate-500">
                Esta tienda aún no tiene productos publicados en esta categoría.
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
                {filteredProducts.map((p) => {
                  const rate = exchangeRate?.rate || p.exchangeRate;
                  const baseUsd =
                    p.currency === 'USD' ? p.price : rate && rate > 0 ? p.price / rate : p.priceUsd;
                  const finalUsd = p.isOffer && p.offerPriceUsd != null ? p.offerPriceUsd : baseUsd;
                  const vesVal =
                    finalUsd != null && rate && rate > 0
                      ? finalUsd * rate
                      : p.currency === 'VES'
                        ? p.price
                        : p.priceVes;
                  return (
                    <article
                      key={p.id}
                      className="bg-white border border-slate-200 rounded-2xl overflow-hidden flex flex-col justify-between shadow-2xs hover:shadow-md transition-shadow"
                    >
                      <div>
                        <div className="aspect-[4/3] bg-slate-50 border-b border-slate-100 flex items-center justify-center p-3 relative">
                          {p.isOffer && (
                            <span className="absolute top-3 left-3 px-2.5 py-1 rounded-lg bg-amber-400 text-slate-950 text-[10px] font-extrabold shadow-xs">
                              Oferta
                            </span>
                          )}
                          {p.imageUrl && !failedImgs[p.id] ? (
                            <img
                              src={resolveImg(p.imageUrl)}
                              alt={p.name}
                              referrerPolicy="no-referrer"
                              onError={() => setFailedImgs((prev) => ({ ...prev, [p.id]: true }))}
                              className="w-full h-full object-contain"
                            />
                          ) : (
                            <Package className="w-10 h-10 text-slate-300" />
                          )}
                        </div>
                        <div className="p-4 space-y-2">
                          <p className="text-[11px] font-semibold text-slate-500">
                            {p.category} · {p.subcategory}
                          </p>
                          <h2 className="font-bold text-base text-slate-950 line-clamp-2">{p.name}</h2>
                          {p.comboSummary && (
                            <p className="text-[11px] font-bold text-amber-900 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-md">
                              Combo: {p.comboSummary}
                            </p>
                          )}
                          {p.bulkDiscountMinQty && p.bulkDiscountPercent ? (
                            <p className="text-[11px] font-bold text-emerald-800 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-md">
                              -{p.bulkDiscountPercent}% desde {p.bulkDiscountMinQty} uds.
                            </p>
                          ) : null}
                          {p.description && (
                            <p className="text-xs text-slate-600 line-clamp-2">{p.description}</p>
                          )}
                          <div className="pt-1 space-y-1">
                            {finalUsd != null && (
                              <div className="flex items-baseline gap-2">
                                <p className="text-xl font-extrabold text-slate-950 tabular-nums">
                                  ${finalUsd.toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} USD
                                </p>
                                {p.isOffer && baseUsd != null && baseUsd > finalUsd && (
                                  <span className="text-xs text-slate-400 line-through tabular-nums">
                                    ${baseUsd.toFixed(2)}
                                  </span>
                                )}
                              </div>
                            )}
                            {vesVal != null && (
                              <p className="text-xs font-mono text-slate-500 tabular-nums">
                                Bs. {vesVal.toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                              </p>
                            )}
                            <p className={`text-xs font-semibold tabular-nums ${p.stock === 0 ? 'text-rose-700' : 'text-emerald-700'}`}>
                              {p.stock === 0 ? 'Agotado (0 uds.)' : `Disponible: ${p.stock} uds.`}
                            </p>
                          </div>
                        </div>
                      </div>

                      <div className="p-4 pt-0 flex gap-2">
                        {storeDeliveryOk ? (
                          <button
                            type="button"
                            disabled={p.stock === 0}
                            onClick={() => onRequireBuyerLogin(store.slug)}
                            className="flex-1 py-2.5 px-3 bg-amber-400 hover:bg-amber-300 disabled:opacity-50 text-slate-950 text-xs font-extrabold rounded-xl inline-flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
                          >
                            <ShoppingBag className="w-3.5 h-3.5" />
                            Comprar en AlExpressVE
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled
                            className="flex-1 py-2.5 px-3 bg-slate-100 text-slate-500 border border-slate-200 text-xs font-bold rounded-xl inline-flex items-center justify-center gap-1.5 cursor-not-allowed whitespace-nowrap"
                          >
                            Solo ver (sin delivery)
                          </button>
                        )}
                        {merchantPhone && (
                          <a
                            href={whatsappHref(p)}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="py-2.5 px-3 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 text-emerald-800 text-xs font-bold rounded-xl inline-flex items-center justify-center shrink-0"
                            title="Consultar por WhatsApp"
                          >
                            <MessageCircle className="w-4 h-4" />
                          </a>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>
            )}

            {/* Verified Reviews */}
            <section className="bg-white border border-slate-200 rounded-2xl p-6 space-y-4">
              <div className="flex items-center justify-between gap-3">
                <h2 className="font-display text-lg font-extrabold text-slate-950">
                  Valoraciones de compradores verificados
                </h2>
                <span className="text-xs font-mono text-slate-500 tabular-nums">
                  {reviews.length} reseñas
                </span>
              </div>
              {reviews.length === 0 ? (
                <p className="text-xs text-slate-500">
                  {storeDeliveryOk
                    ? 'Esta tienda aún no tiene reseñas verificadas. Solo compradores con pedidos entregados pueden calificar.'
                    : 'Esta tienda aún no tiene calificaciones. Inicia sesión para dejar tu valoración de observación.'}
                </p>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {reviews.slice(0, 6).map((rev) => (
                    <article key={rev.id} className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-bold text-slate-900">{rev.buyerAlias}</span>
                        <span className="inline-flex items-center gap-0.5 text-xs font-bold text-amber-600">
                          <Star className="w-3.5 h-3.5 fill-amber-400 text-amber-500" />
                          {rev.rating.toFixed(1)}
                        </span>
                      </div>
                      <p className="text-xs text-slate-700">{rev.comment}</p>
                      <p className="text-[10px] font-mono text-slate-400">
                        {new Date(rev.createdAt).toLocaleDateString('es-VE')}
                      </p>
                    </article>
                  ))}
                </div>
              )}
            </section>
          </div>
        )}
      </main>
    </div>
  );
};
