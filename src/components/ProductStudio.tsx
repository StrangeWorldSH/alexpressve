import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ExternalLink,
  ImagePlus,
  Loader2,
  Package,
  Search,
  Trash2,
} from 'lucide-react';
import { createProduct, deleteProduct, searchGoogleProductImages } from '../lib/api';
import type { ExchangeRateInfo, GoogleImageOption, MerchantAccount, Product } from '../types';

interface ProductStudioProps {
  merchant: MerchantAccount;
  exchangeRate: ExchangeRateInfo | null;
  products: Product[];
  onProductsChanged: () => Promise<void>;
}

const CATEGORIES = [
  'Alimentos',
  'Bebidas',
  'Hogar',
  'Higiene y cuidado personal',
  'Electrónica',
  'Ropa y accesorios',
  'Otros',
];

function fileToCompressedDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!file.type.startsWith('image/')) {
      reject(new Error('Selecciona un archivo de imagen válido.'));
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      reject(new Error('La imagen no puede superar los 5 MB.'));
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('No se pudo leer la imagen seleccionada.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Formato de imagen no soportado.'));
      img.onload = () => {
        const maxDim = 820;
        const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(String(reader.result));
          return;
        }
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL('image/jpeg', 0.8));
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

export const ProductStudio: React.FC<ProductStudioProps> = ({
  merchant,
  exchangeRate,
  products,
  onProductsChanged,
}) => {
  const isRif = merchant.docType === 'RIF';

  const [name, setName] = useState('');
  const [category, setCategory] = useState('');
  const [subcategory, setSubcategory] = useState('');
  const [price, setPrice] = useState('');
  const [currency, setCurrency] = useState<'USD' | 'VES'>('USD');

  const [uploadedDataUrl, setUploadedDataUrl] = useState<string>('');
  const [uploadedFile, setUploadedFile] = useState<File | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);

  const [searchingGoogle, setSearchingGoogle] = useState(false);
  const [googleOptions, setGoogleOptions] = useState<GoogleImageOption[]>([]);
  const [selectedGoogleOption, setSelectedGoogleOption] = useState<GoogleImageOption | null>(null);
  const [searchedQuery, setSearchedQuery] = useState('');
  const [failedImages, setFailedImages] = useState<Record<string, boolean>>({});

  const [saving, setSaving] = useState(false);
  const [formFeedback, setFormFeedback] = useState<{ type: 'error' | 'success'; text: string } | null>(null);
  const [catalogSearch, setCatalogSearch] = useState('');
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const equivalentText = useMemo(() => {
    const val = Number(price);
    if (!val || val <= 0) return '—';
    if (!exchangeRate || exchangeRate.rate <= 0) return 'Tasa BCV no disponible';
    if (currency === 'USD') {
      return `${(val * exchangeRate.rate).toLocaleString('es-VE', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      })} VES`;
    }
    return `$${(val / exchangeRate.rate).toLocaleString('es-VE', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })} USD`;
  }, [price, currency, exchangeRate]);

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    setUploadError(null);
    const file = e.target.files?.[0];
    if (!file) {
      setUploadedDataUrl('');
      setUploadedFile(null);
      return;
    }
    try {
      const dataUrl = await fileToCompressedDataUrl(file);
      setUploadedDataUrl(dataUrl);
      setUploadedFile(file);
      setSelectedGoogleOption(null);
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Error al procesar la imagen.');
      setUploadedFile(null);
      e.target.value = '';
    }
  };

  const handleSearchGoogle = async () => {
    const clean = name.trim();
    if (clean.length < 2) {
      setFormFeedback({
        type: 'error',
        text: 'Escribe primero el nombre exacto del producto antes de buscar en Google.',
      });
      return;
    }
    setSearchingGoogle(true);
    setFormFeedback(null);
    setFailedImages({});
    try {
      const res = await searchGoogleProductImages(clean);
      setGoogleOptions(res.options);
      setSearchedQuery(res.query);
      setSelectedGoogleOption(null);
    } catch (err) {
      setFormFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Error al buscar imágenes en Google.',
      });
    } finally {
      setSearchingGoogle(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormFeedback(null);

    if (!isRif && !selectedGoogleOption) {
      setFormFeedback({
        type: 'error',
        text: 'Como negocio sin RIF (Cédula), es obligatorio buscar el producto en Google y seleccionar 1 de las 7 opciones.',
      });
      return;
    }

    if (isRif && !uploadedDataUrl && !selectedGoogleOption) {
      setFormFeedback({
        type: 'error',
        text: 'Sube una fotografía propia de tu producto o selecciona una imagen de la búsqueda.',
      });
      return;
    }

    setSaving(true);
    try {
      const usingGoogle = Boolean(selectedGoogleOption);
      const imageToSave = usingGoogle
        ? selectedGoogleOption!.originalImageUrl || selectedGoogleOption!.imageUrl
        : uploadedDataUrl;

      const createdRes = await createProduct({
        merchant,
        exchangeRate: exchangeRate?.rate ?? null,
        name: name.trim(),
        category,
        subcategory: subcategory.trim(),
        price: Number(price),
        currency,
        imageUrl: imageToSave,
        imageFile: usingGoogle ? null : uploadedFile,
        imageSource: usingGoogle ? 'google_preset' : 'upload',
        googleSourceUrl: selectedGoogleOption?.sourceUrl,
      });

      setName('');
      setCategory('');
      setSubcategory('');
      setPrice('');
      setUploadedDataUrl('');
      setUploadedFile(null);
      setGoogleOptions([]);
      setSelectedGoogleOption(null);
      setSearchedQuery('');
      setFormFeedback({
        type: 'success',
        text: createdRes.photoWarning
          ? `Producto publicado. ${createdRes.photoWarning}`
          : 'Producto publicado en Firebase Firestore y Cloudinary.',
      });
      await onProductsChanged();
    } catch (err) {
      setFormFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'No se pudo guardar el producto.',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id: string) => {
    setDeletingId(id);
    setFormFeedback(null);
    try {
      await deleteProduct(id);
      await onProductsChanged();
    } catch (err) {
      setFormFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'No se pudo eliminar el producto.',
      });
    } finally {
      setDeletingId(null);
    }
  };

  const filteredProducts = useMemo(() => {
    const q = catalogSearch.trim().toLowerCase();
    if (!q) return products;
    return products.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        p.category.toLowerCase().includes(q) ||
        p.subcategory.toLowerCase().includes(q)
    );
  }, [products, catalogSearch]);

  const resolveCatalogImgSrc = (url: string) => {
    if (!url) return '';
    if (url.startsWith('data:') || url.includes('res.cloudinary.com')) {
      return url;
    }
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

  return (
    <div className="space-y-8">
      <section className="bg-white border border-slate-200 rounded-2xl p-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-5 border-b border-slate-100">
          <div>
            <h2 className="font-display text-xl font-bold text-slate-950">Nuevo producto</h2>
            <p className="text-sm text-slate-600 mt-0.5">
              {isRif
                ? 'Cuenta con RIF: puedes subir fotografías propias del producto o buscar en Google.'
                : 'Cuenta con Cédula: busca el nombre exacto del producto en Google y elige 1 de las 7 opciones.'}
            </p>
          </div>
          <span className="text-xs font-mono font-semibold text-slate-500 whitespace-nowrap">
            {isRif ? 'Modalidad RIF · Foto libre' : 'Modalidad Cédula · 7 opciones Google'}
          </span>
        </div>

        <form onSubmit={handleSubmit} className="mt-6 space-y-5">
          <div>
            <label htmlFor="prod-name" className="block text-sm font-semibold text-slate-800">
              {isRif ? 'Nombre del producto' : 'Nombre exacto del producto (obligatorio para buscar en Google)'}
            </label>
            <div className="mt-1.5 flex flex-col sm:flex-row gap-2.5">
              <input
                id="prod-name"
                type="text"
                required
                maxLength={120}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Ej. Harina de maíz precocida P.A.N. 1 kg"
                className="flex-1 px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-rose-500/30 focus:border-rose-600"
              />
              <button
                type="button"
                onClick={handleSearchGoogle}
                disabled={searchingGoogle || name.trim().length < 2}
                className={`px-4 py-2.5 text-sm font-semibold rounded-lg transition-colors flex items-center justify-center gap-2 whitespace-nowrap shrink-0 ${
                  isRif
                    ? 'bg-slate-100 text-slate-800 hover:bg-slate-200 border border-slate-300'
                    : 'bg-rose-600 text-white hover:bg-rose-700'
                } disabled:opacity-50`}
              >
                {searchingGoogle ? <Loader2 className="w-4 h-4 animate-spin" /> : <Search className="w-4 h-4" />}
                {searchingGoogle ? 'Buscando en Google...' : 'Buscar en Google (7 opciones)'}
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="prod-cat" className="block text-sm font-semibold text-slate-800">
                Categoría
              </label>
              <select
                id="prod-cat"
                required
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                className="mt-1.5 w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg"
              >
                <option value="">Selecciona una categoría</option>
                {CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="prod-subcat" className="block text-sm font-semibold text-slate-800">
                Subcategoría
              </label>
              <input
                id="prod-subcat"
                type="text"
                required
                maxLength={80}
                value={subcategory}
                onChange={(e) => setSubcategory(e.target.value)}
                placeholder="Ej. Harinas / Despensa"
                className="mt-1.5 w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label htmlFor="prod-price" className="block text-sm font-semibold text-slate-800">
                Precio
              </label>
              <input
                id="prod-price"
                type="number"
                min="0.01"
                step="0.01"
                required
                value={price}
                onChange={(e) => setPrice(e.target.value)}
                placeholder="0.00"
                className="mt-1.5 w-full px-3.5 py-2.5 text-sm tabular-nums border border-slate-300 rounded-lg"
              />
            </div>

            <div>
              <label htmlFor="prod-currency" className="block text-sm font-semibold text-slate-800">
                Moneda
              </label>
              <select
                id="prod-currency"
                value={currency}
                onChange={(e) => setCurrency(e.target.value as 'USD' | 'VES')}
                className="mt-1.5 w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg"
              >
                <option value="USD">Dólares (USD)</option>
                <option value="VES">Bolívares (VES)</option>
              </select>
            </div>

            <div>
              <span className="block text-sm font-semibold text-slate-800">Equivalente BCV</span>
              <div className="mt-1.5 px-3.5 py-2.5 text-sm font-mono font-semibold tabular-nums bg-slate-50 border border-slate-200 rounded-lg text-slate-900">
                {equivalentText}
              </div>
            </div>
          </div>

          {isRif && (
            <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-3">
              <div className="flex items-center justify-between gap-4">
                <div>
                  <label htmlFor="prod-file" className="block text-sm font-semibold text-slate-900">
                    Subir imagen propia del producto
                  </label>
                  <p className="text-xs text-slate-500 mt-0.5">
                    PNG, JPG o WEBP. También puedes usar el buscador de Google arriba si lo prefieres.
                  </p>
                </div>
                <ImagePlus className="w-5 h-5 text-slate-500 shrink-0" />
              </div>

              <input
                id="prod-file"
                type="file"
                accept="image/*"
                onChange={handleFileChange}
                className="block w-full text-sm text-slate-600 file:mr-4 file:py-2 file:px-4 file:rounded-lg file:border-0 file:text-xs file:font-semibold file:bg-rose-50 file:text-rose-700 hover:file:bg-rose-100"
              />

              {uploadError && <p className="text-xs text-red-600 font-medium">{uploadError}</p>}

              {uploadedDataUrl && (
                <div className="flex items-center gap-4 pt-2">
                  <img
                    src={uploadedDataUrl}
                    alt="Vista previa del producto"
                    className="h-24 w-24 rounded-lg object-cover border border-slate-200 bg-white"
                  />
                  <div className="text-xs text-slate-600 space-y-1">
                    <p className="font-semibold text-emerald-700">Imagen propia lista para publicar</p>
                    <button
                      type="button"
                      onClick={() => {
                        setUploadedDataUrl('');
                        setUploadedFile(null);
                      }}
                      className="text-red-600 hover:underline font-medium"
                    >
                      Quitar imagen
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {googleOptions.length > 0 && (
            <div className="space-y-3 pt-2">
              <div className="flex items-center justify-between gap-4">
                <div>
                  <h3 className="text-sm font-bold text-slate-900">
                    Resultados en Google para &ldquo;{searchedQuery}&rdquo; (7 opciones)
                  </h3>
                  <p className="text-xs text-slate-500">
                    Selecciona la imagen que corresponde exactamente a tu producto.
                  </p>
                </div>
                {selectedGoogleOption && (
                  <span className="text-xs font-semibold text-emerald-700 whitespace-nowrap">
                    Opción seleccionada
                  </span>
                )}
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3.5">
                {googleOptions.map((opt, idx) => {
                  const isSelected = selectedGoogleOption?.id === opt.id;
                  const imgFailed = failedImages[opt.id];
                  return (
                    <div
                      key={opt.id}
                      onClick={() => {
                        setSelectedGoogleOption(opt);
                        setUploadedDataUrl('');
                      }}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(ev) => {
                        if (ev.key === 'Enter' || ev.key === ' ') {
                          ev.preventDefault();
                          setSelectedGoogleOption(opt);
                          setUploadedDataUrl('');
                        }
                      }}
                      className={`group cursor-pointer rounded-xl border p-2.5 transition-all flex flex-col justify-between bg-white ${
                        isSelected
                          ? 'border-rose-600 ring-2 ring-rose-600/20 shadow-sm'
                          : 'border-slate-200 hover:border-slate-300'
                      }`}
                    >
                      <div>
                        <div className="relative aspect-[4/3] w-full rounded-lg overflow-hidden bg-slate-50 border border-slate-100 flex items-center justify-center">
                          {!imgFailed ? (
                            <img
                              src={opt.imageUrl}
                              alt={opt.title}
                              referrerPolicy="no-referrer"
                              onError={() =>
                                setFailedImages((prev) => ({
                                  ...prev,
                                  [opt.id]: true,
                                }))
                              }
                              className="w-full h-full object-contain p-1.5"
                            />
                          ) : (
                            <div className="w-full h-full flex flex-col items-center justify-center p-2 text-center bg-slate-100 text-slate-500">
                              <Package className="w-6 h-6 mb-1 text-slate-400" />
                              <span className="text-[11px] font-medium line-clamp-2">{opt.title}</span>
                            </div>
                          )}
                          <span className="absolute top-1.5 left-1.5 text-[11px] font-mono font-bold bg-white/90 text-slate-800 px-1.5 py-0.5 rounded border border-slate-200">
                            #{idx + 1}
                          </span>
                          {isSelected && (
                            <span className="absolute top-1.5 right-1.5 h-6 w-6 rounded-full bg-rose-600 text-white flex items-center justify-center shadow">
                              <Check className="w-3.5 h-3.5" />
                            </span>
                          )}
                        </div>
                        <p className="mt-2 text-xs font-semibold text-slate-900 line-clamp-2">{opt.title}</p>
                        <p className="mt-0.5 text-[11px] text-slate-500 truncate">{opt.subtitle}</p>
                      </div>

                      <div className="mt-2 pt-2 border-t border-slate-100 flex items-center justify-between gap-1 text-[11px] text-slate-500">
                        <span className="truncate">{opt.sourceHost}</span>
                        <a
                          href={opt.sourceUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={(ev) => ev.stopPropagation()}
                          title="Abrir fuente en Google"
                          className="text-rose-600 hover:text-rose-800 shrink-0"
                        >
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {formFeedback && (
            <div
              role="status"
              className={`flex items-start gap-2.5 p-3.5 rounded-xl border text-sm ${
                formFeedback.type === 'success'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : 'bg-red-50 border-red-200 text-red-900'
              }`}
            >
              {formFeedback.type === 'success' ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
              ) : (
                <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
              )}
              <span>{formFeedback.text}</span>
            </div>
          )}

          <button
            type="submit"
            disabled={saving}
            className="w-full py-3 px-4 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-sm font-bold rounded-lg transition-colors flex items-center justify-center gap-2"
          >
            {saving && <Loader2 className="w-4 h-4 animate-spin" />}
            {saving ? 'Publicando producto...' : 'Guardar producto en catálogo'}
          </button>
        </form>
      </section>

      <section className="bg-white border border-slate-200 rounded-2xl p-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-5 border-b border-slate-100">
          <div>
            <h2 className="font-display text-xl font-bold text-slate-950">Tus productos</h2>
            <p className="text-sm text-slate-600 mt-0.5 tabular-nums">
              {products.length} {products.length === 1 ? 'producto publicado' : 'productos publicados'}
            </p>
          </div>
          <div className="relative w-full sm:w-72">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="search"
              value={catalogSearch}
              onChange={(e) => setCatalogSearch(e.target.value)}
              placeholder="Filtrar catálogo..."
              className="w-full pl-9 pr-3 py-2 text-sm border border-slate-300 rounded-lg"
            />
          </div>
        </div>

        {filteredProducts.length === 0 ? (
          <div className="py-12 text-center text-sm text-slate-500">
            {products.length === 0
              ? 'Todavía no has publicado productos. Usa el formulario superior para agregar el primero.'
              : 'Ningún producto coincide con tu búsqueda.'}
          </div>
        ) : (
          <div className="mt-6 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
            {filteredProducts.map((p) => (
              <article
                key={p.id}
                className="border border-slate-200 rounded-xl overflow-hidden bg-white flex flex-col justify-between hover:-translate-y-0.5 transition-transform"
              >
                <div>
                  <div className="aspect-[4/3] w-full bg-slate-50 border-b border-slate-100 flex items-center justify-center overflow-hidden">
                    {p.imageUrl && !failedImages[p.id] ? (
                      <img
                        src={resolveCatalogImgSrc(p.imageUrl)}
                        alt={p.name}
                        referrerPolicy="no-referrer"
                        onError={() =>
                          setFailedImages((prev) => ({
                            ...prev,
                            [p.id]: true,
                          }))
                        }
                        className="w-full h-full object-contain p-3"
                      />
                    ) : (
                      <div className="flex flex-col items-center justify-center p-3 text-center text-slate-400">
                        <Package className="w-8 h-8 mb-1" />
                        <span className="text-[11px] font-medium line-clamp-2">{p.name}</span>
                      </div>
                    )}
                  </div>
                  <div className="p-4">
                    <p className="text-xs text-slate-500 truncate">
                      {p.category} · {p.subcategory} ·{' '}
                      {p.imageSource === 'google_preset' ? 'Google catálogo' : 'Foto propia'}
                    </p>
                    <h3 className="mt-1 text-base font-bold text-slate-900 line-clamp-2">{p.name}</h3>
                    <div className="mt-3 flex items-baseline justify-between gap-2">
                      <span className="text-lg font-extrabold text-emerald-700 tabular-nums">
                        {p.price.toLocaleString('es-VE', {
                          minimumFractionDigits: 2,
                          maximumFractionDigits: 2,
                        })}{' '}
                        {p.currency}
                      </span>
                      {p.currency === 'USD' && p.priceVes != null && (
                        <span className="text-xs text-slate-500 font-mono tabular-nums">
                          ≈ {p.priceVes.toLocaleString('es-VE', { maximumFractionDigits: 2 })} VES
                        </span>
                      )}
                      {p.currency === 'VES' && p.priceUsd != null && (
                        <span className="text-xs text-slate-500 font-mono tabular-nums">
                          ≈ ${p.priceUsd.toLocaleString('es-VE', { maximumFractionDigits: 2 })} USD
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                <div className="px-4 py-3 border-t border-slate-100 flex items-center justify-between text-xs text-slate-500">
                  <span>{new Date(p.createdAt).toLocaleDateString('es-VE')}</span>
                  <button
                    type="button"
                    disabled={deletingId === p.id}
                    onClick={() => handleDelete(p.id)}
                    className="inline-flex items-center gap-1 text-red-600 hover:text-red-800 font-semibold disabled:opacity-50"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Eliminar
                  </button>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>
    </div>
  );
};
