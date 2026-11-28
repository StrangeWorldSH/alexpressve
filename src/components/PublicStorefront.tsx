import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  ExternalLink,
  Loader2,
  MapPin,
  MessageCircle,
  Package,
  ShieldCheck,
  ShoppingBag,
  Store,
  Truck,
} from 'lucide-react';
import { createOrder, loadPublicStoreBySlug } from '../lib/api';
import type { ExchangeRateInfo, Product, PublicStorePreview } from '../types';

interface PublicStorefrontProps {
  slug: string;
  exchangeRate: ExchangeRateInfo | null;
  onExitStorefront: () => void;
}

export const PublicStorefront: React.FC<PublicStorefrontProps> = ({
  slug,
  exchangeRate,
  onExitStorefront,
}) => {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [store, setStore] = useState<PublicStorePreview | null>(null);
  const [merchantId, setMerchantId] = useState('');
  const [merchantPhone, setMerchantPhone] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('Todas');

  const [selectedProduct, setSelectedProduct] = useState<Product | null>(null);
  const [customerName, setCustomerName] = useState('');
  const [deliveryAddress, setDeliveryAddress] = useState('');
  const [quantity, setQuantity] = useState(1);
  const [submittingOrder, setSubmittingOrder] = useState(false);
  const [orderMessage, setOrderMessage] = useState<string | null>(null);
  const [failedImgs, setFailedImgs] = useState<Record<string, boolean>>({});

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

  const resolveImg = (url: string) => {
    if (!url) return '';
    if (url.startsWith('data:') || url.includes('res.cloudinary.com')) return url;
    const isStaticPages =
      typeof window !== 'undefined' && window.location.hostname.endsWith('github.io');

    if (url.startsWith('/api/image-proxy?url=')) {
      if (!isStaticPages) return url;
      try {
        const inner = new URLSearchParams(url.split('?')[1] || '').get('url');
        return inner || url;
      } catch {
        return url;
      }
    }
    if (url.startsWith('/api/product-card-svg') && isStaticPages) {
      const qs = new URLSearchParams(url.split('?')[1] || '');
      const title = (qs.get('title') || 'Producto').slice(0, 34);
      const sub = (qs.get('sub') || 'AlExpressVE').slice(0, 28);
      const safe = (s: string) =>
        s.replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c] || c));
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300" viewBox="0 0 400 300"><rect width="400" height="300" fill="#FFF1F2"/><rect x="24" y="24" width="352" height="252" rx="16" fill="#FFFFFF" stroke="#E2E8F0"/><text x="200" y="140" text-anchor="middle" font-family="system-ui, sans-serif" font-size="16" font-weight="700" fill="#0F172A">${safe(title)}</text><text x="200" y="172" text-anchor="middle" font-family="system-ui, sans-serif" font-size="12" fill="#64748B">${safe(sub)}</text></svg>`;
      return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    }
    if ((url.startsWith('http://') || url.startsWith('https://')) && !isStaticPages) {
      return `/api/image-proxy?url=${encodeURIComponent(url)}`;
    }
    return url;
  };

  const whatsappHref = (product?: Product) => {
    const cleanDigits = merchantPhone.replace(/\D/g, '');
    if (!cleanDigits) return '#';
    const text = product
      ? `Hola ${store?.storeName || ''}, vi "${product.name}" en AlExpressVE y quiero realizar un pedido.`
      : `Hola ${store?.storeName || ''}, visité tu tienda en AlExpressVE.`;
    return `https://wa.me/${cleanDigits}?text=${encodeURIComponent(text)}`;
  };

  const handlePlaceOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedProduct || !merchantId) return;
    setSubmittingOrder(true);
    setOrderMessage(null);
    try {
      const res = await createOrder({
        merchantId,
        customerName: customerName.trim(),
        deliveryAddress: deliveryAddress.trim(),
        product: selectedProduct,
        quantity,
      });
      setOrderMessage(
        `Pedido #${res.order.id.slice(0, 8)} enviado a ${store?.storeName}. El comercio lo verá al instante en su panel.`
      );
      setCustomerName('');
      setDeliveryAddress('');
      setQuantity(1);
    } catch (err) {
      setOrderMessage(err instanceof Error ? err.message : 'No se pudo registrar el pedido.');
    } finally {
      setSubmittingOrder(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      <header className="bg-slate-950 text-white border-b border-slate-800 px-4 sm:px-8 py-4 sticky top-0 z-30">
        <div className="max-w-6xl mx-auto flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <img
              src="./assets/aistudio/favicon_36039323.jpeg"
              alt="AlExpressVE"
              className="w-9 h-9 rounded-lg object-cover border border-slate-700"
            />
            <span className="font-display text-lg font-extrabold tracking-tight">
              AlExpress<span className="text-rose-500">VE</span>
            </span>
          </div>

          <div className="flex items-center gap-3">
            {exchangeRate && exchangeRate.rate > 0 && (
              <span className="hidden sm:inline text-xs font-mono text-emerald-300 tabular-nums">
                BCV {exchangeRate.rate.toLocaleString('es-VE', { maximumFractionDigits: 2 })} VES/USD
              </span>
            )}
            <button
              type="button"
              onClick={onExitStorefront}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-bold text-white cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              Portal de comercios
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-8 py-8">
        {loading ? (
          <div className="bg-white border border-slate-200 rounded-2xl p-12 flex flex-col items-center justify-center gap-3 text-slate-600">
            <Loader2 className="w-7 h-7 animate-spin text-rose-600" />
            <p className="text-sm font-semibold">Cargando tienda en Venezuela...</p>
          </div>
        ) : error || !store ? (
          <div className="bg-white border border-slate-200 rounded-2xl p-10 text-center space-y-4">
            <Store className="w-10 h-10 text-slate-400 mx-auto" />
            <h1 className="font-display text-xl font-bold text-slate-900">Tienda no disponible</h1>
            <p className="text-sm text-slate-600">{error || 'Este enlace no corresponde a una tienda activa.'}</p>
            <button
              type="button"
              onClick={onExitStorefront}
              className="px-5 py-2.5 bg-rose-600 text-white text-sm font-bold rounded-xl cursor-pointer"
            >
              Volver a AlExpressVE
            </button>
          </div>
        ) : store.suspended ? (
          <div className="bg-white border border-amber-200 rounded-2xl p-10 text-center space-y-3">
            <h1 className="font-display text-xl font-bold text-slate-900">{store.storeName}</h1>
            <p className="text-sm text-amber-800">
              Esta tienda se encuentra temporalmente suspendida por el comercio.
            </p>
          </div>
        ) : (
          <div className="space-y-8">
            {/* Store Banner — private sellerName is never shown */}
            <section className="rounded-3xl bg-slate-950 text-white p-6 sm:p-8 border border-slate-800 shadow-lg flex flex-col md:flex-row md:items-center justify-between gap-6">
              <div className="flex items-start gap-4">
                <img
                  src={store.logoUrl || './assets/aistudio/favicon_36039323.jpeg'}
                  alt={store.storeName}
                  className="w-20 h-20 rounded-2xl object-cover border border-slate-700 bg-white shrink-0"
                />
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center gap-2 text-xs font-semibold">
                    <span className="inline-flex items-center gap-1 text-emerald-400">
                      <ShieldCheck className="w-4 h-4" />
                      Comercio verificado en Venezuela ({store.docType})
                    </span>
                    <span className="text-slate-500">·</span>
                    <span className="inline-flex items-center gap-1 text-sky-300">
                      <Truck className="w-4 h-4" />
                      {store.deliveryEnabled ? 'Delivery disponible' : 'Retiro en tienda'}
                    </span>
                  </div>
                  <h1 className="font-display text-2xl sm:text-3xl font-extrabold text-white">
                    {store.storeName}
                  </h1>
                  <p className="text-sm text-slate-300 max-w-2xl">{store.description}</p>
                  {store.address && (
                    <p className="text-xs text-slate-400 flex items-center gap-1.5">
                      <MapPin className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                      {store.address}
                    </p>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap gap-2.5 shrink-0">
                {store.location && (
                  <a
                    href={`https://www.google.com/maps?q=${store.location.lat},${store.location.lng}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-slate-900 border border-slate-700 hover:bg-slate-800 text-xs font-bold text-white"
                  >
                    <MapPin className="w-4 h-4 text-rose-400" />
                    Ver en Google Maps
                    <ExternalLink className="w-3 h-3" />
                  </a>
                )}
                {merchantPhone && (
                  <a
                    href={whatsappHref()}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-xs font-bold text-white"
                  >
                    <MessageCircle className="w-4 h-4" />
                    WhatsApp
                  </a>
                )}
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
                        ? 'bg-rose-600 text-white border-rose-600'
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
                  const usdVal =
                    p.currency === 'USD' ? p.price : rate && rate > 0 ? p.price / rate : p.priceUsd;
                  const vesVal =
                    p.currency === 'VES' ? p.price : rate && rate > 0 ? p.price * rate : p.priceVes;
                  return (
                    <article
                      key={p.id}
                      className="bg-white border border-slate-200 rounded-2xl overflow-hidden flex flex-col justify-between shadow-2xs"
                    >
                      <div>
                        <div className="aspect-[4/3] bg-slate-50 border-b border-slate-100 flex items-center justify-center p-3">
                          {p.imageUrl && !failedImgs[p.id] ? (
                            <img
                              src={resolveImg(p.imageUrl)}
                              alt={p.name}
                              referrerPolicy="no-referrer"
                              onError={() =>
                                setFailedImgs((prev) => ({
                                  ...prev,
                                  [p.id]: true,
                                }))
                              }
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
                          <div className="pt-1">
                            {usdVal != null && (
                              <p className="text-xl font-extrabold text-emerald-700 tabular-nums">
                                ${usdVal.toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} USD
                              </p>
                            )}
                            {vesVal != null && (
                              <p className="text-xs font-mono text-slate-500 tabular-nums">
                                Bs. {vesVal.toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                              </p>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="p-4 pt-0 flex gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedProduct(p);
                            setOrderMessage(null);
                          }}
                          className="flex-1 py-2.5 px-3 bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold rounded-xl inline-flex items-center justify-center gap-1.5 cursor-pointer"
                        >
                          <ShoppingBag className="w-3.5 h-3.5" />
                          Pedir ahora
                        </button>
                        {merchantPhone && (
                          <a
                            href={whatsappHref(p)}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="py-2.5 px-3 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 text-emerald-800 text-xs font-bold rounded-xl inline-flex items-center justify-center"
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

            {selectedProduct && (
              <section className="bg-white border-2 border-rose-200 rounded-2xl p-6 space-y-4 shadow-lg">
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <p className="text-xs font-bold text-rose-600">Nuevo pedido en {store.storeName}</p>
                    <h3 className="font-display text-lg font-bold text-slate-950">
                      {selectedProduct.name}
                    </h3>
                  </div>
                  <button
                    type="button"
                    onClick={() => setSelectedProduct(null)}
                    className="text-xs font-semibold text-slate-500 hover:text-slate-900 cursor-pointer"
                  >
                    Cerrar
                  </button>
                </div>

                <form onSubmit={handlePlaceOrder} className="grid grid-cols-1 md:grid-cols-4 gap-3 items-end">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700">Tu nombre</label>
                    <input
                      type="text"
                      required
                      value={customerName}
                      onChange={(e) => setCustomerName(e.target.value)}
                      placeholder="Ej. Andrea Silva"
                      className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-xl"
                    />
                  </div>
                  <div className="md:col-span-2">
                    <label className="block text-xs font-semibold text-slate-700">
                      Dirección de entrega en Venezuela
                    </label>
                    <input
                      type="text"
                      required
                      value={deliveryAddress}
                      onChange={(e) => setDeliveryAddress(e.target.value)}
                      placeholder="Ej. Av. Bolívar Norte, Valencia"
                      className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-xl"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700">Cantidad</label>
                    <input
                      type="number"
                      min={1}
                      max={99}
                      value={quantity}
                      onChange={(e) => setQuantity(Math.max(1, Number(e.target.value) || 1))}
                      className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-xl tabular-nums"
                    />
                  </div>
                  <div className="md:col-span-4 flex flex-wrap items-center justify-between gap-3 pt-1">
                    {orderMessage ? (
                      <div className="flex items-center gap-2 text-xs font-semibold text-emerald-700">
                        <CheckCircle2 className="w-4 h-4 shrink-0" />
                        <span>{orderMessage}</span>
                      </div>
                    ) : (
                      <span className="text-xs text-slate-500">
                        Tu dirección se guarda privada para el despacho del comercio.
                      </span>
                    )}
                    <button
                      type="submit"
                      disabled={submittingOrder}
                      className="px-5 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-xl cursor-pointer disabled:opacity-60"
                    >
                      {submittingOrder ? 'Enviando pedido...' : 'Confirmar pedido'}
                    </button>
                  </div>
                </form>
              </section>
            )}
          </div>
        )}
      </main>
    </div>
  );
};
