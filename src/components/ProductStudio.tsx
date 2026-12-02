import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ExternalLink,
  ImagePlus,
  Loader2,
  Package,
  Pencil,
  Search,
  ShieldCheck,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import {
  DEFAULT_CATEGORIES,
  ProductModerationBlockedError,
  createProduct,
  deleteProduct,
  isStaticNoBackendHost,
  normalizeImageFileToDataUrl,
  resolveApiUrl,
  searchGoogleProductImages,
  subscribeCategories,
  updateProduct,
} from '../lib/api';
import type {
  CategoryRecord,
  ExchangeRateInfo,
  GoogleImageOption,
  MerchantAccount,
  Product,
  ProductModerationResult,
} from '../types';

interface ProductStudioProps {
  merchant: MerchantAccount;
  exchangeRate: ExchangeRateInfo | null;
  products: Product[];
  onProductsChanged: () => Promise<void>;
}

export const ProductStudio: React.FC<ProductStudioProps> = ({
  merchant,
  exchangeRate,
  products,
  onProductsChanged,
}) => {
  const isRif = merchant.docType === 'RIF';
  const [categoriesList, setCategoriesList] = useState<CategoryRecord[]>(DEFAULT_CATEGORIES);

  useEffect(() => {
    const unsub = subscribeCategories((items) => {
      if (items.length > 0) setCategoriesList(items.filter((c) => c.active));
    });
    return () => unsub();
  }, []);

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [category, setCategory] = useState('');
  const [subcategory, setSubcategory] = useState('');
  const [price, setPrice] = useState('');
  const [currency, setCurrency] = useState<'USD' | 'VES'>('USD');
  const [stock, setStock] = useState('');
  const [isOffer, setIsOffer] = useState(false);
  const [offerPriceUsd, setOfferPriceUsd] = useState('');
  const [available, setAvailable] = useState(true);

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
  const [moderationFeedback, setModerationFeedback] = useState<ProductModerationResult | null>(null);
  const [catalogSearch, setCatalogSearch] = useState('');
  const [deletingId, setDeletingId] = useState<string | null>(null);

  // Edit product modal
  const [editingProduct, setEditingProduct] = useState<Product | null>(null);
  const [editName, setEditName] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [editCategory, setEditCategory] = useState('');
  const [editSubcategory, setEditSubcategory] = useState('');
  const [editPrice, setEditPrice] = useState('');
  const [editCurrency, setEditCurrency] = useState<'USD' | 'VES'>('USD');
  const [editStock, setEditStock] = useState('');
  const [editIsOffer, setEditIsOffer] = useState(false);
  const [editOfferPriceUsd, setEditOfferPriceUsd] = useState('');
  const [editAvailable, setEditAvailable] = useState(true);
  const [editSaving, setEditSaving] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [editModeration, setEditModeration] = useState<ProductModerationResult | null>(null);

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
      const dataUrl = await normalizeImageFileToDataUrl(file, 860, 148000);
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
    setModerationFeedback(null);

    if (description.trim().length < 5) {
      setFormFeedback({
        type: 'error',
        text: 'Agrega una descripción clara del producto (mínimo 5 caracteres) para la revisión de la IA.',
      });
      return;
    }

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

    const parsedStock = Math.floor(Number(stock));
    if (stock.trim() === '' || !Number.isFinite(parsedStock) || parsedStock < 0) {
      setFormFeedback({
        type: 'error',
        text: 'Indica cuántas unidades disponibles (stock) tienes de este producto.',
      });
      return;
    }

    const parsedOffer = isOffer ? Number(offerPriceUsd) : null;
    if (isOffer && (!parsedOffer || parsedOffer <= 0)) {
      setFormFeedback({
        type: 'error',
        text: 'Ingresa un precio promocional válido en USD mayor a 0.',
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
        description: description.trim(),
        category,
        subcategory: subcategory.trim(),
        price: Number(price),
        currency,
        stock: parsedStock,
        isOffer,
        offerPriceUsd: parsedOffer,
        available,
        imageUrl: imageToSave,
        imageFile: usingGoogle ? null : uploadedFile,
        imageSource: usingGoogle ? 'google_preset' : 'upload',
        googleSourceUrl: selectedGoogleOption?.sourceUrl,
      });

      setName('');
      setDescription('');
      setCategory('');
      setSubcategory('');
      setPrice('');
      setStock('');
      setIsOffer(false);
      setOfferPriceUsd('');
      setAvailable(true);
      setUploadedDataUrl('');
      setUploadedFile(null);
      setGoogleOptions([]);
      setSelectedGoogleOption(null);
      setSearchedQuery('');
      setFormFeedback({
        type: 'success',
        text: createdRes.photoWarning
          ? `Producto publicado. ${createdRes.photoWarning}`
          : createdRes.moderation?.skippedAi
            ? 'Producto publicado.'
            : 'Producto validado por la IA de ayuda y publicado en el catálogo.',
      });
      await onProductsChanged();
    } catch (err) {
      if (err instanceof ProductModerationBlockedError) {
        setModerationFeedback(err.moderation);
      }
      setFormFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'No se pudo guardar el producto.',
      });
    } finally {
      setSaving(false);
    }
  };

  const openEditModal = (p: Product) => {
    setEditingProduct(p);
    setEditName(p.name);
    setEditDescription(p.description || '');
    setEditCategory(p.category);
    setEditSubcategory(p.subcategory);
    setEditPrice(String(p.price));
    setEditCurrency(p.currency);
    setEditStock(String(p.stock));
    setEditIsOffer(Boolean(p.isOffer));
    setEditOfferPriceUsd(p.offerPriceUsd ? String(p.offerPriceUsd) : '');
    setEditAvailable(p.available !== false);
    setEditError(null);
    setEditModeration(null);
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingProduct) return;
    setEditError(null);
    setEditModeration(null);
    if (editDescription.trim().length < 5) {
      setEditError('Indica una descripción válida (mínimo 5 caracteres).');
      return;
    }
    const parsedStock = Math.floor(Number(editStock));
    if (editStock.trim() === '' || !Number.isFinite(parsedStock) || parsedStock < 0) {
      setEditError('Indica una cantidad disponible válida (0 o más).');
      return;
    }
    const parsedOffer = editIsOffer ? Number(editOfferPriceUsd) : null;
    if (editIsOffer && (!parsedOffer || parsedOffer <= 0)) {
      setEditError('Ingresa un precio de oferta en USD válido.');
      return;
    }

    setEditSaving(true);
    try {
      await updateProduct({
        product: editingProduct,
        name: editName.trim(),
        description: editDescription.trim(),
        category: editCategory,
        subcategory: editSubcategory.trim(),
        price: Number(editPrice),
        currency: editCurrency,
        stock: parsedStock,
        isOffer: editIsOffer,
        offerPriceUsd: parsedOffer,
        available: editAvailable,
        exchangeRate: exchangeRate?.rate ?? null,
      });
      setEditingProduct(null);
      await onProductsChanged();
    } catch (err) {
      if (err instanceof ProductModerationBlockedError) {
        setEditModeration(err.moderation);
      }
      setEditError(err instanceof Error ? err.message : 'No se pudo actualizar el producto.');
    } finally {
      setEditSaving(false);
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
    if (url.startsWith('data:') || url.includes('res.cloudinary.com')) return url;
    const isStaticPages = isStaticNoBackendHost();

    if (url.startsWith('/api/image-proxy?url=')) {
      if (!isStaticPages) return resolveApiUrl(url);
      try {
        const inner = new URLSearchParams(url.split('?')[1] || '').get('url');
        return inner || url;
      } catch {
        return url;
      }
    }
    if (url.startsWith('/api/product-card-svg')) {
      if (!isStaticPages) return resolveApiUrl(url);
      const qs = new URLSearchParams(url.split('?')[1] || '');
      const title = (qs.get('title') || 'Producto').slice(0, 34);
      const sub = (qs.get('sub') || 'AlExpressVE').slice(0, 28);
      const safe = (s: string) =>
        s.replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c] || c));
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300" viewBox="0 0 400 300"><rect width="400" height="300" fill="#FEF3C7"/><rect x="24" y="24" width="352" height="252" rx="16" fill="#FFFFFF" stroke="#F59E0B"/><text x="200" y="140" text-anchor="middle" font-family="system-ui, sans-serif" font-size="16" font-weight="700" fill="#0F172A">${safe(title)}</text><text x="200" y="172" text-anchor="middle" font-family="system-ui, sans-serif" font-size="12" fill="#64748B">${safe(sub)}</text></svg>`;
      return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    }
    if ((url.startsWith('http://') || url.startsWith('https://')) && !isStaticPages) {
      return resolveApiUrl(`/api/image-proxy?url=${encodeURIComponent(url)}`);
    }
    return url;
  };

  return (
    <div className="space-y-8">
      <section className="aev-card p-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-5 border-b border-slate-100">
          <div>
            <h2 className="font-display text-xl font-extrabold text-slate-950">Nuevo producto</h2>
            <p className="text-sm text-slate-600 mt-0.5">
              {isRif
                ? 'Cuenta con RIF: puedes subir fotografías propias del producto o buscar en Google.'
                : 'Cuenta con Cédula: busca el nombre exacto del producto en Google y elige 1 de las 7 opciones.'}
            </p>
          </div>
          <span className="text-xs font-mono font-semibold text-amber-800 bg-amber-50 border border-amber-200 px-2.5 py-1 rounded-lg whitespace-nowrap">
            {isRif ? 'Modalidad RIF · Foto libre' : 'Modalidad Cédula · 7 opciones Google'}
          </span>
        </div>

        <form onSubmit={handleSubmit} className="mt-6 space-y-5">
          {merchant.suspended && (
            <div className="p-3.5 rounded-xl bg-red-50 border border-red-200 flex items-start gap-2.5 text-xs text-red-900">
              <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
              <span>
                <strong>Cuenta suspendida temporalmente:</strong> no puedes publicar ni editar productos hasta que finalice la suspensión.
                {merchant.suspensionReason ? ` Motivo: ${merchant.suspensionReason}.` : ''}
              </span>
            </div>
          )}

          <div className="p-3 rounded-xl bg-amber-50/70 border border-amber-200 flex items-start gap-2.5 text-xs text-slate-800">
            <ShieldCheck className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
            <span>
              <strong>Revisión automática con IA:</strong> al publicar o editar, validamos imagen, título y descripción para asegurar que el catálogo cumpla las normas comerciales de AlExpressVE.
            </span>
          </div>

          <div>
            <label htmlFor="prod-name" className="block text-sm font-semibold text-slate-800">
              {isRif ? 'Título del producto' : 'Título exacto del producto (obligatorio para buscar en Google)'}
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
                className="flex-1 px-3.5 py-2.5 text-sm border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-amber-400/50 focus:border-amber-500"
              />
              <button
                type="button"
                onClick={handleSearchGoogle}
                disabled={searchingGoogle || name.trim().length < 2}
                className={`px-4 py-2.5 text-sm font-bold rounded-xl transition-colors flex items-center justify-center gap-2 whitespace-nowrap shrink-0 cursor-pointer ${
                  isRif
                    ? 'bg-slate-100 text-slate-900 hover:bg-slate-200 border border-slate-300'
                    : 'bg-amber-400 text-slate-950 hover:bg-amber-300'
                } disabled:opacity-50`}
              >
                {searchingGoogle ? <Loader2 className="w-4 h-4 animate-spin" /> : <Search className="w-4 h-4" />}
                {searchingGoogle ? 'Buscando en Google...' : 'Buscar en Google (7 opciones)'}
              </button>
            </div>
          </div>

          <div>
            <label htmlFor="prod-desc" className="block text-sm font-semibold text-slate-800">
              Descripción del producto (obligatoria · revisada por IA)
            </label>
            <textarea
              id="prod-desc"
              rows={2}
              required
              minLength={5}
              maxLength={500}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Ej. Paquete sellado de 1 kg, ideal para arepas y empanadas. Entrega inmediata."
              className="mt-1.5 w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-amber-400/50 focus:border-amber-500"
            />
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
                className="mt-1.5 w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-xl"
              >
                <option value="">Selecciona una categoría</option>
                {categoriesList.map((c) => (
                  <option key={c.id} value={c.name}>
                    {c.name}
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
                className="mt-1.5 w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-xl"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div>
              <label htmlFor="prod-price" className="block text-sm font-semibold text-slate-800">
                Precio regular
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
                className="mt-1.5 w-full px-3.5 py-2.5 text-sm tabular-nums border border-slate-300 rounded-xl"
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
                className="mt-1.5 w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-xl"
              >
                <option value="USD">Dólares (USD)</option>
                <option value="VES">Bolívares (VES)</option>
              </select>
            </div>

            <div>
              <label htmlFor="prod-stock" className="block text-sm font-semibold text-slate-800">
                Stock disponible
              </label>
              <input
                id="prod-stock"
                type="number"
                min="0"
                max="1000000"
                step="1"
                required
                value={stock}
                onChange={(e) => setStock(e.target.value)}
                placeholder="Ej. 25"
                className="mt-1.5 w-full px-3.5 py-2.5 text-sm tabular-nums border border-slate-300 rounded-xl"
              />
            </div>

            <div>
              <span className="block text-sm font-semibold text-slate-800">Equivalente BCV</span>
              <div className="mt-1.5 px-3.5 py-2.5 text-sm font-mono font-semibold tabular-nums bg-slate-50 border border-slate-200 rounded-xl text-slate-900">
                {equivalentText}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 p-4 rounded-xl bg-slate-50 border border-slate-200">
            <div className="space-y-2">
              <label className="flex items-center gap-2.5 text-sm font-semibold text-slate-800 cursor-pointer">
                <input
                  type="checkbox"
                  checked={isOffer}
                  onChange={(e) => setIsOffer(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300 text-amber-500"
                />
                <Tag className="w-4 h-4 text-amber-700" />
                Activar precio promocional / Oferta
              </label>
              {isOffer && (
                <div>
                  <label htmlFor="prod-offer" className="block text-xs font-semibold text-slate-700">
                    Precio en oferta (USD)
                  </label>
                  <input
                    id="prod-offer"
                    type="number"
                    min="0.01"
                    step="0.01"
                    required={isOffer}
                    value={offerPriceUsd}
                    onChange={(e) => setOfferPriceUsd(e.target.value)}
                    placeholder="Ej. 3.90"
                    className="mt-1 w-full px-3 py-2 text-sm tabular-nums bg-white border border-slate-300 rounded-xl"
                  />
                </div>
              )}
            </div>

            <div className="flex items-center">
              <label className="flex items-center gap-2.5 text-sm font-semibold text-slate-800 cursor-pointer">
                <input
                  type="checkbox"
                  checked={available}
                  onChange={(e) => setAvailable(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300 text-emerald-600"
                />
                Visible y disponible inmediatamente para compradores
              </label>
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
                className="block w-full text-sm text-slate-600 file:mr-4 file:py-2 file:px-4 file:rounded-lg file:border-0 file:text-xs file:font-semibold file:bg-amber-100 file:text-amber-950 hover:file:bg-amber-200"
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
                      className="text-red-600 hover:underline font-medium cursor-pointer"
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
                          ? 'border-amber-500 ring-2 ring-amber-400/40 shadow-sm'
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
                            <span className="absolute top-1.5 right-1.5 h-6 w-6 rounded-full bg-amber-400 text-slate-950 flex items-center justify-center shadow">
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
                          className="text-amber-700 hover:text-amber-900 shrink-0"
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
              className={`space-y-2 p-3.5 rounded-xl border text-sm ${
                formFeedback.type === 'success'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : 'bg-red-50 border-red-200 text-red-900'
              }`}
            >
              <div className="flex items-start gap-2.5">
                {formFeedback.type === 'success' ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                ) : (
                  <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                )}
                <span>{formFeedback.text}</span>
              </div>

              {moderationFeedback && !moderationFeedback.approved && (
                <div className="pl-6 space-y-1.5 text-xs">
                  <div className="flex flex-wrap gap-2 font-semibold">
                    <span className={moderationFeedback.titleApt ? 'text-emerald-800' : 'text-red-800'}>
                      Título: {moderationFeedback.titleApt ? 'Apto' : 'No apto'}
                    </span>
                    <span>·</span>
                    <span className={moderationFeedback.descriptionApt ? 'text-emerald-800' : 'text-red-800'}>
                      Descripción: {moderationFeedback.descriptionApt ? 'Apta' : 'No apta'}
                    </span>
                    <span>·</span>
                    <span className={moderationFeedback.imageApt ? 'text-emerald-800' : 'text-red-800'}>
                      Imagen: {moderationFeedback.imageApt ? 'Apta' : 'No apta'}
                    </span>
                  </div>
                  {moderationFeedback.suggestions.length > 0 && (
                    <ul className="list-disc pl-4 space-y-0.5 text-red-800">
                      {moderationFeedback.suggestions.map((s, idx) => (
                        <li key={idx}>{s}</li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </div>
          )}

          <button
            type="submit"
            disabled={saving || merchant.suspended}
            className="w-full py-3 px-4 aev-btn-primary text-sm flex items-center justify-center gap-2 disabled:opacity-60"
          >
            {saving && <Loader2 className="w-4 h-4 animate-spin" />}
            {merchant.suspended
              ? 'Publicación bloqueada por suspensión'
              : saving
                ? 'Revisando imagen y texto con IA...'
                : 'Validar con IA y publicar producto'}
          </button>
        </form>
      </section>

      <section className="aev-card p-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-5 border-b border-slate-100">
          <div>
            <h2 className="font-display text-xl font-extrabold text-slate-950">Tus productos</h2>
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
              className="w-full pl-9 pr-3 py-2 text-sm border border-slate-300 rounded-xl"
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
                className="border border-slate-200 rounded-2xl overflow-hidden bg-white flex flex-col justify-between hover:-translate-y-0.5 transition-transform"
              >
                <div>
                  <div className="relative aspect-[4/3] w-full bg-slate-50 border-b border-slate-100 flex items-center justify-center overflow-hidden">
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
                    {p.isOffer && p.offerPriceUsd ? (
                      <span className="absolute top-2 left-2 px-2 py-0.5 rounded-lg bg-amber-400 text-slate-950 text-[11px] font-extrabold">
                        OFERTA ${p.offerPriceUsd.toFixed(2)}
                      </span>
                    ) : null}
                    {p.moderatedBlocked && (
                      <span className="absolute top-2 right-2 px-2 py-0.5 rounded-lg bg-red-600 text-white text-[10px] font-bold">
                        BLOQUEADO ADMIN
                      </span>
                    )}
                    {p.available === false && !p.moderatedBlocked && (
                      <span className="absolute top-2 right-2 px-2 py-0.5 rounded-lg bg-slate-800 text-white text-[10px] font-bold">
                        OCULTO
                      </span>
                    )}
                  </div>
                  <div className="p-4">
                    <p className="text-xs text-slate-500 truncate">
                      {p.category} · {p.subcategory} ·{' '}
                      {p.imageSource === 'google_preset' ? 'Google catálogo' : 'Foto propia'}
                    </p>
                    <h3 className="mt-1 text-base font-bold text-slate-900 line-clamp-2">{p.name}</h3>
                    {p.description && (
                      <p className="mt-1 text-xs text-slate-600 line-clamp-2">{p.description}</p>
                    )}
                    <div className="mt-2 flex items-center justify-between text-xs">
                      <span
                        className={`font-semibold tabular-nums ${
                          p.stock === 0
                            ? 'text-red-700'
                            : p.stock <= 5
                              ? 'text-amber-700'
                              : 'text-slate-700'
                        }`}
                      >
                        {p.stock === 0 ? 'Agotado (0 uds.)' : `Disponible: ${p.stock} uds.`}
                      </span>
                    </div>
                    <div className="mt-2.5 flex items-baseline justify-between gap-2">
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

                <div className="px-4 py-3 border-t border-slate-100 flex items-center justify-between gap-2 text-xs text-slate-500">
                  <span className="tabular-nums">{new Date(p.createdAt).toLocaleDateString('es-VE')}</span>
                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      onClick={() => openEditModal(p)}
                      aria-label={`Editar ${p.name}`}
                      className="inline-flex items-center gap-1 text-slate-700 hover:text-amber-700 font-semibold cursor-pointer"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                      Editar
                    </button>
                    <button
                      type="button"
                      disabled={deletingId === p.id}
                      onClick={() => handleDelete(p.id)}
                      className="inline-flex items-center gap-1 text-red-600 hover:text-red-800 font-semibold disabled:opacity-50 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      Eliminar
                    </button>
                  </div>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>

      {/* Edit modal */}
      {editingProduct && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="edit-prod-title"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-xs"
        >
          <div className="w-full max-w-lg bg-white border border-slate-200 rounded-2xl shadow-2xl overflow-hidden max-h-[92vh] overflow-y-auto">
            <header className="px-5 py-4 border-b border-slate-200 bg-amber-400 text-slate-950 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Pencil className="w-4 h-4" />
                <h3 id="edit-prod-title" className="font-display text-base font-extrabold">
                  Editar producto
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setEditingProduct(null)}
                aria-label="Cerrar editor"
                className="p-1.5 rounded-lg text-slate-900 hover:bg-amber-300 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </header>

            <form onSubmit={handleSaveEdit} className="p-5 space-y-4">
              {editError && (
                <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-900 space-y-1.5">
                  <div className="flex items-start gap-2">
                    <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                    <span>{editError}</span>
                  </div>
                  {editModeration && !editModeration.approved && (
                    <div className="pl-6 flex flex-wrap gap-2 font-semibold text-[11px]">
                      <span>Título: {editModeration.titleApt ? 'Apto' : 'No apto'}</span>
                      <span>·</span>
                      <span>Descripción: {editModeration.descriptionApt ? 'Apta' : 'No apta'}</span>
                      <span>·</span>
                      <span>Imagen: {editModeration.imageApt ? 'Apta' : 'No apta'}</span>
                    </div>
                  )}
                </div>
              )}

              <div>
                <label htmlFor="edit-prod-name" className="block text-xs font-semibold text-slate-800">
                  Título del producto
                </label>
                <input
                  id="edit-prod-name"
                  type="text"
                  required
                  maxLength={120}
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  className="mt-1 w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-xl"
                />
              </div>

              <div>
                <label htmlFor="edit-prod-desc" className="block text-xs font-semibold text-slate-800">
                  Descripción del producto
                </label>
                <textarea
                  id="edit-prod-desc"
                  rows={2}
                  required
                  minLength={5}
                  maxLength={500}
                  value={editDescription}
                  onChange={(e) => setEditDescription(e.target.value)}
                  className="mt-1 w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-xl"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="edit-prod-cat" className="block text-xs font-semibold text-slate-800">
                    Categoría
                  </label>
                  <select
                    id="edit-prod-cat"
                    required
                    value={editCategory}
                    onChange={(e) => setEditCategory(e.target.value)}
                    className="mt-1 w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-xl"
                  >
                    {categoriesList.map((c) => (
                      <option key={c.id} value={c.name}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label htmlFor="edit-prod-subcat" className="block text-xs font-semibold text-slate-800">
                    Subcategoría
                  </label>
                  <input
                    id="edit-prod-subcat"
                    type="text"
                    required
                    maxLength={80}
                    value={editSubcategory}
                    onChange={(e) => setEditSubcategory(e.target.value)}
                    className="mt-1 w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-xl"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label htmlFor="edit-prod-price" className="block text-xs font-semibold text-slate-800">
                    Precio
                  </label>
                  <input
                    id="edit-prod-price"
                    type="number"
                    min="0.01"
                    step="0.01"
                    required
                    value={editPrice}
                    onChange={(e) => setEditPrice(e.target.value)}
                    className="mt-1 w-full px-3.5 py-2.5 text-sm tabular-nums border border-slate-300 rounded-xl"
                  />
                </div>

                <div>
                  <label htmlFor="edit-prod-curr" className="block text-xs font-semibold text-slate-800">
                    Moneda
                  </label>
                  <select
                    id="edit-prod-curr"
                    value={editCurrency}
                    onChange={(e) => setEditCurrency(e.target.value as 'USD' | 'VES')}
                    className="mt-1 w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-xl"
                  >
                    <option value="USD">USD</option>
                    <option value="VES">VES</option>
                  </select>
                </div>

                <div>
                  <label htmlFor="edit-prod-stock" className="block text-xs font-semibold text-slate-800">
                    Stock restante
                  </label>
                  <input
                    id="edit-prod-stock"
                    type="number"
                    min="0"
                    max="1000000"
                    step="1"
                    required
                    value={editStock}
                    onChange={(e) => setEditStock(e.target.value)}
                    className="mt-1 w-full px-3.5 py-2.5 text-sm tabular-nums border border-slate-300 rounded-xl"
                  />
                </div>
              </div>

              <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-2.5">
                <label className="flex items-center gap-2 text-xs font-bold text-slate-800 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={editIsOffer}
                    onChange={(e) => setEditIsOffer(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300 text-amber-500"
                  />
                  Promoción / Oferta activa
                </label>
                {editIsOffer && (
                  <input
                    type="number"
                    min="0.01"
                    step="0.01"
                    required={editIsOffer}
                    value={editOfferPriceUsd}
                    onChange={(e) => setEditOfferPriceUsd(e.target.value)}
                    placeholder="Precio oferta USD"
                    className="w-full px-3 py-2 text-xs tabular-nums bg-white border border-slate-300 rounded-xl"
                  />
                )}
                <label className="flex items-center gap-2 text-xs font-bold text-slate-800 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={editAvailable}
                    onChange={(e) => setEditAvailable(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300 text-emerald-600"
                  />
                  Producto disponible en tienda
                </label>
              </div>

              <div className="pt-2 flex items-center justify-end gap-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setEditingProduct(null)}
                  className="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-bold cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={editSaving}
                  className="px-4 py-2 aev-btn-primary text-xs inline-flex items-center gap-1.5 disabled:opacity-60"
                >
                  {editSaving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  {editSaving ? 'Guardando...' : 'Guardar cambios'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
