import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Html5Qrcode, Html5QrcodeSupportedFormats } from 'html5-qrcode';
import {
  AlertCircle,
  AlertTriangle,
  Camera,
  Check,
  CheckCircle2,
  ExternalLink,
  ImagePlus,
  Loader2,
  Package,
  Pencil,
  ScanBarcode,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import {
  DEFAULT_CATEGORIES,
  ProductModerationBlockedError,
  bulkUpdateMerchantProducts,
  createProduct,
  deleteProduct,
  mapFirebaseError,
  normalizeImageFileToDataUrl,
  resolveProductImageSrc,
  searchGoogleProductImages,
  subscribeCategories,
  updateProduct,
} from '../lib/api';
import {
  listVideoCameras,
  mapCameraErrorToSpanish,
  type VideoCameraDevice,
} from '../lib/camera';
import {
  STORE_COMMISSION_PERCENT,
  calculateSuggestedProductPrice,
  isValidProductBarcode,
  normalizeBarcodeValue,
  round2,
  scoreProductSearchMatch,
} from '../lib/commission';
import {
  openAppPermissionsPrompt,
  requestNativeCameraPermissionIfAvailable,
} from '../lib/device';
import type {
  CategoryRecord,
  ExchangeRateInfo,
  GoogleImageOption,
  MerchantAccount,
  Product,
  ProductModerationResult,
} from '../types';

const BARCODE_SCANNER_FORMATS = [
  Html5QrcodeSupportedFormats.EAN_13,
  Html5QrcodeSupportedFormats.EAN_8,
  Html5QrcodeSupportedFormats.UPC_A,
  Html5QrcodeSupportedFormats.UPC_E,
  Html5QrcodeSupportedFormats.CODE_128,
  Html5QrcodeSupportedFormats.CODE_39,
  Html5QrcodeSupportedFormats.CODE_93,
  Html5QrcodeSupportedFormats.ITF,
  Html5QrcodeSupportedFormats.CODABAR,
  Html5QrcodeSupportedFormats.QR_CODE,
];

function nextAnimationFrame(): Promise<void> {
  return new Promise((resolve) => {
    window.requestAnimationFrame(() => resolve());
  });
}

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
  const [barcode, setBarcode] = useState('');
  const [barcodeScanning, setBarcodeScanning] = useState(false);
  const [barcodeScannerError, setBarcodeScannerError] = useState<string | null>(null);
  const [barcodeCameras, setBarcodeCameras] = useState<VideoCameraDevice[]>([]);
  const [barcodeCameraId, setBarcodeCameraId] = useState('');
  const [category, setCategory] = useState('');
  const [subcategory, setSubcategory] = useState('');
  const [price, setPrice] = useState('');
  const [packageCost, setPackageCost] = useState('');
  const [packageUnits, setPackageUnits] = useState('1');
  const [profitPercent, setProfitPercent] = useState('20');
  const [currency, setCurrency] = useState<'USD' | 'VES'>('USD');
  const [stock, setStock] = useState('');
  const [minStockAlert, setMinStockAlert] = useState('5');
  const [comboSummary, setComboSummary] = useState('');
  const [bulkDiscountMinQty, setBulkDiscountMinQty] = useState('');
  const [bulkDiscountPercent, setBulkDiscountPercent] = useState('');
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
  const [directFallbackImages, setDirectFallbackImages] = useState<Record<string, boolean>>({});

  const [saving, setSaving] = useState(false);
  const [formFeedback, setFormFeedback] = useState<{ type: 'error' | 'success'; text: string } | null>(null);
  const [moderationFeedback, setModerationFeedback] = useState<ProductModerationResult | null>(null);
  const [catalogSearch, setCatalogSearch] = useState('');
  const [deletingId, setDeletingId] = useState<string | null>(null);

  // Fast bulk stock/price editor
  const [bulkModalOpen, setBulkModalOpen] = useState(false);
  const [bulkRows, setBulkRows] = useState<
    Array<{
      product: Product;
      stock: string;
      minStockAlert: string;
      profitMarginPercent: string;
      priceUsd: string;
      available: boolean;
      dirty: boolean;
    }>
  >([]);
  const [bulkSaving, setBulkSaving] = useState(false);
  const [bulkError, setBulkError] = useState<string | null>(null);

  // Edit product modal
  const [editingProduct, setEditingProduct] = useState<Product | null>(null);
  const [editName, setEditName] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [editBarcode, setEditBarcode] = useState('');
  const [editBarcodeScanning, setEditBarcodeScanning] = useState(false);
  const [editBarcodeScannerError, setEditBarcodeScannerError] = useState<string | null>(null);
  const [editCategory, setEditCategory] = useState('');
  const [editSubcategory, setEditSubcategory] = useState('');
  const [editPackageCost, setEditPackageCost] = useState('');
  const [editPackageUnits, setEditPackageUnits] = useState('1');
  const [editProfitPercent, setEditProfitPercent] = useState('20');
  const [editPrice, setEditPrice] = useState('');
  const [editCurrency, setEditCurrency] = useState<'USD' | 'VES'>('USD');
  const [editStock, setEditStock] = useState('');
  const [editMinStockAlert, setEditMinStockAlert] = useState('5');
  const [editComboSummary, setEditComboSummary] = useState('');
  const [editBulkDiscountMinQty, setEditBulkDiscountMinQty] = useState('');
  const [editBulkDiscountPercent, setEditBulkDiscountPercent] = useState('');
  const [editIsOffer, setEditIsOffer] = useState(false);
  const [editOfferPriceUsd, setEditOfferPriceUsd] = useState('');
  const [editAvailable, setEditAvailable] = useState(true);
  const [editSaving, setEditSaving] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [editModeration, setEditModeration] = useState<ProductModerationResult | null>(null);

  const createScannerRef = useRef<Html5Qrcode | null>(null);
  const editScannerRef = useRef<Html5Qrcode | null>(null);

  const stopBarcodeScanner = async (mode: 'create' | 'edit') => {
    const ref = mode === 'create' ? createScannerRef : editScannerRef;
    if (ref.current) {
      const instance = ref.current;
      ref.current = null;
      try {
        await instance.stop();
      } catch {
        // ignore stop error
      }
      try {
        instance.clear();
      } catch {
        // ignore clear error
      }
    }
    if (mode === 'create') {
      setBarcodeScanning(false);
    } else {
      setEditBarcodeScanning(false);
    }
  };

  useEffect(() => {
    return () => {
      void stopBarcodeScanner('create');
      void stopBarcodeScanner('edit');
    };
  }, []);

  const startBarcodeScanner = async (mode: 'create' | 'edit', preferredCamId?: string) => {
    await stopBarcodeScanner(mode === 'create' ? 'edit' : 'create');
    await stopBarcodeScanner(mode);

    if (mode === 'create') {
      setBarcodeScannerError(null);
      setBarcodeScanning(true);
    } else {
      setEditBarcodeScannerError(null);
      setEditBarcodeScanning(true);
    }

    try {
      await requestNativeCameraPermissionIfAvailable();
      const cams = await listVideoCameras();
      setBarcodeCameras(cams);

      await nextAnimationFrame();
      await nextAnimationFrame();

      const targetElementId =
        mode === 'create' ? 'lector-codigo-barras-producto' : 'lector-codigo-barras-edicion';
      const el = document.getElementById(targetElementId);
      if (!el) {
        throw new Error('No se pudo inicializar el visor de la cámara en pantalla.');
      }

      const scanner = new Html5Qrcode(targetElementId, {
        formatsToSupport: BARCODE_SCANNER_FORMATS,
        verbose: false,
      });
      if (mode === 'create') {
        createScannerRef.current = scanner;
      } else {
        editScannerRef.current = scanner;
      }

      const activeCamId = preferredCamId || barcodeCameraId;
      const cameraConfig: string | MediaTrackConstraints = activeCamId
        ? activeCamId
        : { facingMode: 'environment' };

      await scanner.start(
        cameraConfig,
        {
          fps: 12,
          qrbox: { width: 260, height: 140 },
          aspectRatio: 1.6,
        },
        (decodedText) => {
          const normalized = normalizeBarcodeValue(decodedText);
          if (!normalized) return;
          if (mode === 'create') {
            setBarcode(normalized);
            setBarcodeScannerError(null);
          } else {
            setEditBarcode(normalized);
            setEditBarcodeScannerError(null);
          }
          void stopBarcodeScanner(mode);
        },
        () => undefined
      );
    } catch (err) {
      await stopBarcodeScanner(mode);
      const msg = mapCameraErrorToSpanish(err);
      if (mode === 'create') {
        setBarcodeScannerError(msg);
      } else {
        setEditBarcodeScannerError(msg);
      }
    }
  };

  const createPricingSummary = useMemo(() => {
    const cost = Number(packageCost);
    const units = Number(packageUnits) || 1;
    const profit = Number(profitPercent);
    if (!Number.isFinite(cost) || cost <= 0) return null;
    return calculateSuggestedProductPrice({
      packageCost: cost,
      packageUnits: units,
      profitPercent: Number.isFinite(profit) && profit >= 0 ? profit : 0,
    });
  }, [packageCost, packageUnits, profitPercent]);

  const editPricingSummary = useMemo(() => {
    const cost = Number(editPackageCost);
    const units = Number(editPackageUnits) || 1;
    const profit = Number(editProfitPercent);
    if (!Number.isFinite(cost) || cost <= 0) return null;
    return calculateSuggestedProductPrice({
      packageCost: cost,
      packageUnits: units,
      profitPercent: Number.isFinite(profit) && profit >= 0 ? profit : 0,
    });
  }, [editPackageCost, editPackageUnits, editProfitPercent]);

  const applyCreatePriceSuggestion = (nextCost: string, nextUnits: string, nextProfit: string) => {
    const c = Number(nextCost);
    const u = Number(nextUnits) || 1;
    const p = Number(nextProfit);
    if (Number.isFinite(c) && c > 0) {
      const calc = calculateSuggestedProductPrice({
        packageCost: c,
        packageUnits: u,
        profitPercent: Number.isFinite(p) && p >= 0 ? p : 0,
      });
      if (calc.suggestedPrice > 0) {
        setPrice(calc.suggestedPrice.toFixed(2));
      }
    }
  };

  const applyEditPriceSuggestion = (nextCost: string, nextUnits: string, nextProfit: string) => {
    const c = Number(nextCost);
    const u = Number(nextUnits) || 1;
    const p = Number(nextProfit);
    if (Number.isFinite(c) && c > 0) {
      const calc = calculateSuggestedProductPrice({
        packageCost: c,
        packageUnits: u,
        profitPercent: Number.isFinite(p) && p >= 0 ? p : 0,
      });
      if (calc.suggestedPrice > 0) {
        setEditPrice(calc.suggestedPrice.toFixed(2));
      }
    }
  };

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
      setUploadError(mapFirebaseError(err));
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
    setDirectFallbackImages({});
    try {
      const res = await searchGoogleProductImages(clean);
      setGoogleOptions(res.options);
      setSearchedQuery(res.query);
      setSelectedGoogleOption(null);
    } catch (err) {
      setFormFeedback({
        type: 'error',
        text: mapFirebaseError(err),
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
        text: 'Agrega una descripción clara del producto (mínimo 5 caracteres) para la revisión del equipo de administración.',
      });
      return;
    }

    const cleanBarcode = normalizeBarcodeValue(barcode);
    if (!isValidProductBarcode(cleanBarcode)) {
      setFormFeedback({
        type: 'error',
        text: 'El código de barras es obligatorio. Pulsa "Abrir cámara para escanear" o ingresa un código válido (4 a 64 caracteres).',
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
      await stopBarcodeScanner('create');
      const usingGoogle = Boolean(selectedGoogleOption);
      const imageToSave = usingGoogle
        ? selectedGoogleOption!.originalImageUrl || selectedGoogleOption!.imageUrl
        : uploadedDataUrl;

      const parsedMinAlert = Math.max(0, Math.floor(Number(minStockAlert || 5)));
      const parsedBulkMin = bulkDiscountMinQty ? Math.floor(Number(bulkDiscountMinQty)) : null;
      const parsedBulkPct = bulkDiscountPercent ? Number(bulkDiscountPercent) : null;

      const createdRes = await createProduct({
        merchant,
        exchangeRate: exchangeRate?.rate ?? null,
        name: name.trim(),
        description: description.trim(),
        barcode: cleanBarcode,
        category,
        subcategory: subcategory.trim(),
        price: Number(price),
        currency,
        stock: parsedStock,
        minStockAlert: parsedMinAlert,
        comboSummary: comboSummary.trim(),
        bulkDiscountMinQty: parsedBulkMin && parsedBulkMin >= 2 ? parsedBulkMin : null,
        bulkDiscountPercent: parsedBulkPct && parsedBulkPct > 0 ? parsedBulkPct : null,
        packageCostUsd: packageCost ? Number(packageCost) : null,
        packageUnits: packageUnits ? Math.max(1, Math.floor(Number(packageUnits) || 1)) : 1,
        unitCostUsd: createPricingSummary ? createPricingSummary.unitCost : null,
        profitMarginPercent: profitPercent !== '' ? Math.max(0, Number(profitPercent) || 0) : null,
        storeCommissionPercent: STORE_COMMISSION_PERCENT,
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
      setBarcode('');
      setCategory('');
      setSubcategory('');
      setPackageCost('');
      setPackageUnits('1');
      setProfitPercent('20');
      setPrice('');
      setStock('');
      setMinStockAlert('5');
      setComboSummary('');
      setBulkDiscountMinQty('');
      setBulkDiscountPercent('');
      setIsOffer(false);
      setOfferPriceUsd('');
      setAvailable(true);
      setUploadedDataUrl('');
      setUploadedFile(null);
      setGoogleOptions([]);
      setSelectedGoogleOption(null);
      setSearchedQuery('');
      const geminiApproved =
        createdRes.moderation.decision === 'approved' && createdRes.moderation.evaluatedWithAi;
      setFormFeedback({
        type: 'success',
        text: geminiApproved
          ? `¡Producto analizado y aprobado automáticamente por Gemini IA! Ya está visible para los compradores.${createdRes.photoWarning ? ` (${createdRes.photoWarning})` : ''}`
          : `Las APIs de Gemini no estuvieron disponibles en este momento, por lo que tu producto pasó a revisión humana de Administración.${createdRes.photoWarning ? ` (${createdRes.photoWarning})` : ''}`,
      });
      await onProductsChanged();
    } catch (err) {
      if (err instanceof ProductModerationBlockedError) {
        setModerationFeedback(err.moderation);
      }
      setFormFeedback({
        type: 'error',
        text: mapFirebaseError(err),
      });
    } finally {
      setSaving(false);
    }
  };

  const openEditModal = (p: Product) => {
    void stopBarcodeScanner('create');
    void stopBarcodeScanner('edit');
    setEditingProduct(p);
    setEditName(p.name);
    setEditDescription(p.description || '');
    setEditBarcode(p.barcode || '');
    setEditBarcodeScannerError(null);
    setEditCategory(p.category);
    setEditSubcategory(p.subcategory);
    setEditPackageCost(p.packageCostUsd ? String(p.packageCostUsd) : '');
    setEditPackageUnits(p.packageUnits ? String(p.packageUnits) : '1');
    setEditProfitPercent(p.profitMarginPercent != null ? String(p.profitMarginPercent) : '20');
    setEditPrice(String(p.price));
    setEditCurrency(p.currency);
    setEditStock(String(p.stock));
    setEditMinStockAlert(String(p.minStockAlert ?? 5));
    setEditComboSummary(p.comboSummary || '');
    setEditBulkDiscountMinQty(p.bulkDiscountMinQty ? String(p.bulkDiscountMinQty) : '');
    setEditBulkDiscountPercent(p.bulkDiscountPercent ? String(p.bulkDiscountPercent) : '');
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
    const cleanEditBarcode = normalizeBarcodeValue(editBarcode);
    if (!isValidProductBarcode(cleanEditBarcode)) {
      setEditError('El código de barras es obligatorio (4 a 64 caracteres). Puedes escanearlo con la cámara.');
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
      await stopBarcodeScanner('edit');
      const parsedEditMinAlert = Math.max(0, Math.floor(Number(editMinStockAlert || 5)));
      const parsedEditBulkMin = editBulkDiscountMinQty ? Math.floor(Number(editBulkDiscountMinQty)) : null;
      const parsedEditBulkPct = editBulkDiscountPercent ? Number(editBulkDiscountPercent) : null;

      const updatedRes = await updateProduct({
        product: editingProduct,
        name: editName.trim(),
        description: editDescription.trim(),
        barcode: cleanEditBarcode,
        category: editCategory,
        subcategory: editSubcategory.trim(),
        price: Number(editPrice),
        currency: editCurrency,
        stock: parsedStock,
        minStockAlert: parsedEditMinAlert,
        comboSummary: editComboSummary.trim(),
        bulkDiscountMinQty: parsedEditBulkMin && parsedEditBulkMin >= 2 ? parsedEditBulkMin : null,
        bulkDiscountPercent: parsedEditBulkPct && parsedEditBulkPct > 0 ? parsedEditBulkPct : null,
        packageCostUsd: editPackageCost ? Number(editPackageCost) : null,
        packageUnits: editPackageUnits ? Math.max(1, Math.floor(Number(editPackageUnits) || 1)) : 1,
        unitCostUsd: editPricingSummary ? editPricingSummary.unitCost : null,
        profitMarginPercent: editProfitPercent !== '' ? Math.max(0, Number(editProfitPercent) || 0) : null,
        storeCommissionPercent: STORE_COMMISSION_PERCENT,
        isOffer: editIsOffer,
        offerPriceUsd: parsedOffer,
        available: editAvailable,
        exchangeRate: exchangeRate?.rate ?? null,
      });
      setEditingProduct(null);
      const editGeminiApproved =
        updatedRes.moderation.decision === 'approved' && updatedRes.moderation.evaluatedWithAi;
      setFormFeedback({
        type: 'success',
        text:
          updatedRes.product.approvalStatus === 'pending_review'
            ? 'Cambios guardados. Gemini IA no estuvo disponible, por lo que el producto pasó a revisión humana administrativa.'
            : editGeminiApproved
              ? 'Cambios guardados y verificados automáticamente por Gemini IA.'
              : 'Producto actualizado correctamente.',
      });
      await onProductsChanged();
    } catch (err) {
      if (err instanceof ProductModerationBlockedError) {
        setEditModeration(err.moderation);
      }
      setEditError(mapFirebaseError(err));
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
        text: mapFirebaseError(err),
      });
    } finally {
      setDeletingId(null);
    }
  };

  const filteredProducts = useMemo(() => {
    if (!catalogSearch.trim()) return products;
    return products
      .map((p) => ({ p, score: scoreProductSearchMatch(p, catalogSearch) }))
      .filter((entry) => entry.score > 0)
      .sort((a, b) => b.score - a.score)
      .map((entry) => entry.p);
  }, [products, catalogSearch]);

  const resolveCatalogImgSrc = (url: string) => resolveProductImageSrc(url);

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
              <strong>Validación automática con Gemini IA (respaldo humano):</strong> al publicar, las APIs de Gemini analizan título, descripción, código de barras e imagen; si todo está en orden se publica al instante. Si Gemini no está disponible, el producto pasa automáticamente a revisión humana por Administración.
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
              Descripción del producto (obligatoria · revisada por Administración)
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

          {/* Mandatory Barcode Camera Scanner Section */}
          <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <ScanBarcode className="w-4 h-4 text-amber-700 shrink-0" />
                <div>
                  <label htmlFor="prod-barcode" className="block text-sm font-bold text-slate-900">
                    Código de barras del producto * (obligatorio)
                  </label>
                  <p className="text-xs text-slate-500">
                    Escanea el código de barras con la cámara de tu dispositivo para registrar el producto.
                  </p>
                </div>
              </div>
              {isValidProductBarcode(barcode) && (
                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-100 text-emerald-900 text-[11px] font-bold">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  Código listo
                </span>
              )}
            </div>

            <div className="flex flex-col sm:flex-row gap-2.5">
              <button
                type="button"
                onClick={() =>
                  barcodeScanning
                    ? void stopBarcodeScanner('create')
                    : void startBarcodeScanner('create')
                }
                className="px-4 py-2.5 rounded-xl bg-slate-950 hover:bg-slate-800 text-amber-300 text-xs font-extrabold inline-flex items-center justify-center gap-2 whitespace-nowrap cursor-pointer"
              >
                <Camera className="w-4 h-4 shrink-0" />
                {barcodeScanning ? 'Cerrar cámara' : 'Abrir cámara para escanear código de barras'}
              </button>

              <input
                id="prod-barcode"
                type="text"
                required
                minLength={4}
                maxLength={64}
                value={barcode}
                onChange={(e) => setBarcode(normalizeBarcodeValue(e.target.value))}
                placeholder="Código escaneado (EAN-13, UPC, Code-128...)"
                className="flex-1 px-3.5 py-2.5 text-sm font-mono bg-white border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-amber-400/50 focus:border-amber-500"
              />
            </div>

            {barcodeCameras.length > 1 && (
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <label htmlFor="prod-barcode-cam" className="font-semibold text-slate-700">
                  Cámara:
                </label>
                <select
                  id="prod-barcode-cam"
                  value={barcodeCameraId}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    setBarcodeCameraId(nextId);
                    if (barcodeScanning) {
                      void startBarcodeScanner('create', nextId);
                    }
                  }}
                  className="px-2.5 py-1.5 bg-white border border-slate-300 rounded-lg text-xs"
                >
                  <option value="">Automática (cámara trasera)</option>
                  {barcodeCameras.map((c) => (
                    <option key={c.deviceId} value={c.deviceId}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {barcodeScanning && (
              <div className="space-y-2 pt-1">
                <div
                  id="lector-codigo-barras-producto"
                  className="w-full max-w-md mx-auto rounded-2xl overflow-hidden border border-slate-300 bg-black min-h-[220px]"
                />
                <p className="text-[11px] text-center text-slate-600 font-medium">
                  Apunta el código de barras frente a la cámara hasta que se detecte automáticamente.
                </p>
              </div>
            )}

            {barcodeScannerError && (
              <div className="p-3 rounded-xl bg-red-50 border border-red-200 flex flex-wrap items-center justify-between gap-2 text-xs text-red-900">
                <span className="flex items-center gap-1.5">
                  <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />
                  {barcodeScannerError}
                </span>
                <button
                  type="button"
                  onClick={() =>
                    openAppPermissionsPrompt({
                      focusPermission: 'camera',
                      title: 'Habilitar cámara para código de barras',
                    })
                  }
                  className="px-3 py-1.5 rounded-lg bg-amber-400 hover:bg-amber-300 text-slate-950 font-extrabold cursor-pointer"
                >
                  Habilitar
                </button>
              </div>
            )}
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

          <div className="p-4 rounded-2xl bg-amber-50/70 border border-amber-200 space-y-3">
            <div>
              <h3 className="text-sm font-extrabold text-slate-950">
                1. Costo del paquete y ganancia antes de fijar el precio
              </h3>
              <p className="text-xs text-slate-700 mt-0.5">
                Indica cuánto te costó el paquete en total y qué porcentaje de ganancia deseas obtener. A tu porcentaje se le suma automáticamente el{' '}
                <strong>{STORE_COMMISSION_PERCENT}%</strong> de comisión de la tienda (ej. si pides 20% de ganancia, se suma +20% = 40% total).
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label htmlFor="prod-pkg-cost" className="block text-xs font-bold text-slate-800">
                  ¿Cuánto costó el paquete en total? ({currency})
                </label>
                <input
                  id="prod-pkg-cost"
                  type="number"
                  min="0"
                  step="0.01"
                  value={packageCost}
                  onChange={(e) => {
                    const nextVal = e.target.value;
                    setPackageCost(nextVal);
                    applyCreatePriceSuggestion(nextVal, packageUnits, profitPercent);
                  }}
                  placeholder="Ej. 100.00"
                  className="mt-1 w-full px-3 py-2 text-sm tabular-nums bg-white border border-slate-300 rounded-xl"
                />
              </div>

              <div>
                <label htmlFor="prod-pkg-units" className="block text-xs font-bold text-slate-800">
                  Unidades que trae el paquete
                </label>
                <input
                  id="prod-pkg-units"
                  type="number"
                  min="1"
                  step="1"
                  value={packageUnits}
                  onChange={(e) => {
                    const nextVal = e.target.value;
                    setPackageUnits(nextVal);
                    applyCreatePriceSuggestion(packageCost, nextVal, profitPercent);
                  }}
                  placeholder="Ej. 10"
                  className="mt-1 w-full px-3 py-2 text-sm tabular-nums bg-white border border-slate-300 rounded-xl"
                />
              </div>

              <div>
                <label htmlFor="prod-profit-pct" className="block text-xs font-bold text-slate-800">
                  Ganancia que quieres (%)
                </label>
                <input
                  id="prod-profit-pct"
                  type="number"
                  min="0"
                  max="500"
                  step="0.5"
                  value={profitPercent}
                  onChange={(e) => {
                    const nextVal = e.target.value;
                    setProfitPercent(nextVal);
                    applyCreatePriceSuggestion(packageCost, packageUnits, nextVal);
                  }}
                  placeholder="Ej. 20"
                  className="mt-1 w-full px-3 py-2 text-sm tabular-nums bg-white border border-slate-300 rounded-xl"
                />
              </div>
            </div>

            {createPricingSummary && (
              <div className="p-3 rounded-xl bg-white border border-amber-300 grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                <div>
                  <span className="text-slate-500 block">Costo por unidad</span>
                  <strong className="text-slate-900 tabular-nums">
                    {createPricingSummary.unitCost.toFixed(2)} {currency}
                  </strong>
                </div>
                <div>
                  <span className="text-slate-500 block">Tu ganancia ({createPricingSummary.profitPercent}%)</span>
                  <strong className="text-emerald-700 tabular-nums">
                    +{createPricingSummary.profitAmount.toFixed(2)} {currency}
                  </strong>
                </div>
                <div>
                  <span className="text-slate-500 block">Comisión tienda ({STORE_COMMISSION_PERCENT}%)</span>
                  <strong className="text-amber-700 tabular-nums">
                    +{createPricingSummary.commissionAmount.toFixed(2)} {currency}
                  </strong>
                </div>
                <div>
                  <span className="text-slate-500 block">Total ({createPricingSummary.totalAddedPercent}%)</span>
                  <strong className="text-slate-950 font-extrabold tabular-nums">
                    {createPricingSummary.suggestedPrice.toFixed(2)} {currency}
                  </strong>
                </div>
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div>
              <label htmlFor="prod-price" className="block text-sm font-semibold text-slate-800">
                Precio regular final ({currency})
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

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5 p-4 rounded-xl bg-amber-50/50 border border-amber-200">
            <div>
              <label htmlFor="prod-min-alert" className="block text-xs font-bold text-slate-800">
                Alerta stock mínimo
              </label>
              <input
                id="prod-min-alert"
                type="number"
                min="0"
                max="10000"
                step="1"
                value={minStockAlert}
                onChange={(e) => setMinStockAlert(e.target.value)}
                placeholder="5"
                className="mt-1 w-full px-3 py-2 text-xs tabular-nums bg-white border border-slate-300 rounded-xl"
              />
            </div>

            <div>
              <label htmlFor="prod-combo" className="block text-xs font-bold text-slate-800">
                Combo / Paquete (opcional)
              </label>
              <input
                id="prod-combo"
                type="text"
                maxLength={140}
                value={comboSummary}
                onChange={(e) => setComboSummary(e.target.value)}
                placeholder="Ej. Combo 2 harinas + 1 aceite"
                className="mt-1 w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-xl"
              />
            </div>

            <div>
              <label htmlFor="prod-bulk-min" className="block text-xs font-bold text-slate-800">
                Descuento desde (uds.)
              </label>
              <input
                id="prod-bulk-min"
                type="number"
                min="2"
                max="1000"
                step="1"
                value={bulkDiscountMinQty}
                onChange={(e) => setBulkDiscountMinQty(e.target.value)}
                placeholder="Ej. 3"
                className="mt-1 w-full px-3 py-2 text-xs tabular-nums bg-white border border-slate-300 rounded-xl"
              />
            </div>

            <div>
              <label htmlFor="prod-bulk-pct" className="block text-xs font-bold text-slate-800">
                % desc. por cantidad
              </label>
              <input
                id="prod-bulk-pct"
                type="number"
                min="1"
                max="80"
                step="0.5"
                value={bulkDiscountPercent}
                onChange={(e) => setBulkDiscountPercent(e.target.value)}
                placeholder="Ej. 10"
                className="mt-1 w-full px-3 py-2 text-xs tabular-nums bg-white border border-slate-300 rounded-xl"
              />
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
                  const useDirectFallback = directFallbackImages[opt.id] && opt.originalImageUrl;
                  const displayedSrc = useDirectFallback
                    ? opt.originalImageUrl!
                    : resolveCatalogImgSrc(opt.imageUrl);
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
                              src={displayedSrc}
                              alt={opt.title}
                              referrerPolicy="no-referrer"
                              onError={() => {
                                if (
                                  !directFallbackImages[opt.id] &&
                                  opt.originalImageUrl &&
                                  opt.originalImageUrl !== displayedSrc
                                ) {
                                  setDirectFallbackImages((prev) => ({
                                    ...prev,
                                    [opt.id]: true,
                                  }));
                                  return;
                                }
                                setFailedImages((prev) => ({
                                  ...prev,
                                  [opt.id]: true,
                                }));
                              }}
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
                          {opt.hasRealPhoto && !imgFailed && (
                            <span className="absolute bottom-1.5 left-1.5 text-[10px] font-bold bg-emerald-600/90 text-white px-1.5 py-0.5 rounded">
                              Foto real
                            </span>
                          )}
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
                ? 'Publicando producto...'
                : 'Publicar producto'}
          </button>
        </form>
      </section>

      <section className="aev-card p-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-5 border-b border-slate-100">
          <div>
            <h2 className="font-display text-xl font-extrabold text-slate-950">Tus productos</h2>
            <p className="text-sm text-slate-600 mt-0.5 tabular-nums">
              {products.length} {products.length === 1 ? 'producto publicado' : 'productos publicados'}
              {products.some((p) => p.stock <= (p.minStockAlert ?? 5))
                ? ` · ${products.filter((p) => p.stock <= (p.minStockAlert ?? 5)).length} con alerta de stock`
                : ''}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5 w-full sm:w-auto">
            {products.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setBulkError(null);
                  setBulkRows(
                    products.map((p) => ({
                      product: p,
                      stock: String(p.stock),
                      minStockAlert: String(p.minStockAlert ?? 5),
                      profitMarginPercent:
                        p.profitMarginPercent != null ? String(p.profitMarginPercent) : '20',
                      priceUsd: String(
                        p.priceUsd && p.priceUsd > 0
                          ? round2(p.priceUsd)
                          : p.currency === 'USD'
                            ? round2(p.price)
                            : exchangeRate?.rate
                              ? round2(p.price / exchangeRate.rate)
                              : round2(p.price)
                      ),
                      available: p.available !== false,
                      dirty: false,
                    }))
                  );
                  setBulkModalOpen(true);
                }}
                className="px-3.5 py-2 rounded-xl bg-amber-400 hover:bg-amber-300 text-slate-950 text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
                Edición rápida (stock y precios)
              </button>
            )}
            <div className="relative flex-1 sm:w-64">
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
                    {p.moderatedBlocked ? (
                      <span className="absolute top-2 right-2 px-2 py-0.5 rounded-lg bg-red-600 text-white text-[10px] font-bold">
                        BLOQUEADO ADMIN
                      </span>
                    ) : p.approvalStatus === 'rejected' ? (
                      <span className="absolute top-2 right-2 px-2 py-0.5 rounded-lg bg-red-600 text-white text-[10px] font-bold">
                        RECHAZADO ADMIN
                      </span>
                    ) : p.approvalStatus === 'pending_review' || p.adminApproved === false ? (
                      <span className="absolute top-2 right-2 px-2 py-0.5 rounded-lg bg-amber-400 text-slate-950 text-[10px] font-extrabold">
                        PENDIENTE ADMIN
                      </span>
                    ) : p.available === false ? (
                      <span className="absolute top-2 right-2 px-2 py-0.5 rounded-lg bg-slate-800 text-white text-[10px] font-bold">
                        OCULTO
                      </span>
                    ) : (
                      <span className="absolute top-2 right-2 px-2 py-0.5 rounded-lg bg-emerald-600 text-white text-[10px] font-bold">
                        {p.moderatedByAi === 'gemini' ? 'APROBADO · GEMINI' : 'APROBADO'}
                      </span>
                    )}
                  </div>
                  <div className="p-4">
                    <p className="text-xs text-slate-500 truncate">
                      {p.category} · {p.subcategory} ·{' '}
                      {p.imageSource === 'google_preset' ? 'Google catálogo' : 'Foto propia'}
                    </p>
                    <h3 className="mt-1 text-base font-bold text-slate-900 line-clamp-2">{p.name}</h3>
                    {p.barcode && (
                      <p className="mt-1 text-[11px] font-mono text-slate-600 inline-flex items-center gap-1">
                        <ScanBarcode className="w-3 h-3 text-slate-400" />
                        Cód: {p.barcode}
                      </p>
                    )}
                    {p.description && (
                      <p className="mt-1 text-xs text-slate-600 line-clamp-2">{p.description}</p>
                    )}
                    {p.approvalStatus === 'rejected' && p.rejectionReason && (
                      <p className="mt-1.5 text-[11px] font-semibold text-red-700 bg-red-50 border border-red-200 px-2 py-1 rounded-lg">
                        Motivo rechazo: {p.rejectionReason}
                      </p>
                    )}
                    <div className="mt-2 flex flex-wrap items-center justify-between gap-1.5 text-xs">
                      <span
                        className={`font-semibold tabular-nums inline-flex items-center gap-1 ${
                          p.stock === 0
                            ? 'text-red-700'
                            : p.stock <= (p.minStockAlert ?? 5)
                              ? 'text-amber-700'
                              : 'text-slate-700'
                        }`}
                      >
                        {p.stock <= (p.minStockAlert ?? 5) && (
                          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                        )}
                        {p.stock === 0
                          ? 'Agotado (0 uds.)'
                          : p.stock <= (p.minStockAlert ?? 5)
                            ? `Stock bajo: ${p.stock} uds. (mín. ${p.minStockAlert ?? 5})`
                            : `Disponible: ${p.stock} uds.`}
                      </span>
                    </div>
                    {(p.comboSummary || (p.bulkDiscountMinQty && p.bulkDiscountPercent)) && (
                      <div className="mt-1.5 flex flex-wrap gap-1">
                        {p.comboSummary && (
                          <span className="px-2 py-0.5 rounded-md bg-amber-50 border border-amber-200 text-amber-900 text-[10px] font-bold">
                            Combo: {p.comboSummary}
                          </span>
                        )}
                        {p.bulkDiscountMinQty && p.bulkDiscountPercent ? (
                          <span className="px-2 py-0.5 rounded-md bg-emerald-50 border border-emerald-200 text-emerald-900 text-[10px] font-bold">
                            -{p.bulkDiscountPercent}% desde {p.bulkDiscountMinQty} uds.
                          </span>
                        ) : null}
                      </div>
                    )}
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
                onClick={() => {
                  void stopBarcodeScanner('edit');
                  setEditingProduct(null);
                }}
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

              <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-2">
                <label htmlFor="edit-prod-barcode" className="block text-xs font-bold text-slate-800">
                  Código de barras * (obligatorio)
                </label>
                <div className="flex flex-col sm:flex-row gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      editBarcodeScanning
                        ? void stopBarcodeScanner('edit')
                        : void startBarcodeScanner('edit')
                    }
                    className="px-3 py-2 rounded-xl bg-slate-950 text-amber-300 text-xs font-bold inline-flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer"
                  >
                    <Camera className="w-3.5 h-3.5" />
                    {editBarcodeScanning ? 'Cerrar cámara' : 'Escanear cámara'}
                  </button>
                  <input
                    id="edit-prod-barcode"
                    type="text"
                    required
                    minLength={4}
                    maxLength={64}
                    value={editBarcode}
                    onChange={(e) => setEditBarcode(normalizeBarcodeValue(e.target.value))}
                    placeholder="Código de barras"
                    className="flex-1 px-3 py-2 text-xs font-mono bg-white border border-slate-300 rounded-xl"
                  />
                </div>
                {editBarcodeScanning && (
                  <div
                    id="lector-codigo-barras-edicion"
                    className="w-full rounded-xl overflow-hidden border border-slate-300 bg-black min-h-[180px]"
                  />
                )}
                {editBarcodeScannerError && (
                  <p className="text-[11px] text-red-700 font-semibold">{editBarcodeScannerError}</p>
                )}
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

              <div className="p-3 rounded-xl bg-amber-50/70 border border-amber-200 space-y-2.5">
                <p className="text-[11px] font-bold text-slate-900">
                  Calculadora previa al precio (ganancia + {STORE_COMMISSION_PERCENT}% comisión tienda)
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <div>
                    <label htmlFor="edit-pkg-cost" className="block text-[11px] font-semibold text-slate-700">
                      Costo paquete ({editCurrency})
                    </label>
                    <input
                      id="edit-pkg-cost"
                      type="number"
                      min="0"
                      step="0.01"
                      value={editPackageCost}
                      onChange={(e) => {
                        const v = e.target.value;
                        setEditPackageCost(v);
                        applyEditPriceSuggestion(v, editPackageUnits, editProfitPercent);
                      }}
                      placeholder="0.00"
                      className="mt-1 w-full px-2.5 py-1.5 text-xs tabular-nums bg-white border border-slate-300 rounded-lg"
                    />
                  </div>
                  <div>
                    <label htmlFor="edit-pkg-units" className="block text-[11px] font-semibold text-slate-700">
                      Unidades paquete
                    </label>
                    <input
                      id="edit-pkg-units"
                      type="number"
                      min="1"
                      step="1"
                      value={editPackageUnits}
                      onChange={(e) => {
                        const v = e.target.value;
                        setEditPackageUnits(v);
                        applyEditPriceSuggestion(editPackageCost, v, editProfitPercent);
                      }}
                      className="mt-1 w-full px-2.5 py-1.5 text-xs tabular-nums bg-white border border-slate-300 rounded-lg"
                    />
                  </div>
                  <div>
                    <label htmlFor="edit-profit-pct" className="block text-[11px] font-semibold text-slate-700">
                      Tu ganancia (%)
                    </label>
                    <input
                      id="edit-profit-pct"
                      type="number"
                      min="0"
                      max="500"
                      step="0.5"
                      value={editProfitPercent}
                      onChange={(e) => {
                        const v = e.target.value;
                        setEditProfitPercent(v);
                        applyEditPriceSuggestion(editPackageCost, editPackageUnits, v);
                      }}
                      className="mt-1 w-full px-2.5 py-1.5 text-xs tabular-nums bg-white border border-slate-300 rounded-lg"
                    />
                  </div>
                </div>
                {editPricingSummary && (
                  <p className="text-[11px] text-slate-800 bg-white border border-amber-200 rounded-lg px-2.5 py-1.5 tabular-nums">
                    Costo unitario: <strong>{editPricingSummary.unitCost.toFixed(2)}</strong> · +{editPricingSummary.profitPercent}% ganancia +{STORE_COMMISSION_PERCENT}% comisión ({editPricingSummary.totalAddedPercent}%) →{' '}
                    <strong>{editPricingSummary.suggestedPrice.toFixed(2)} {editCurrency}</strong>
                  </p>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label htmlFor="edit-prod-price" className="block text-xs font-semibold text-slate-800">
                    Precio final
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

              <div className="p-3 rounded-xl bg-amber-50/50 border border-amber-200 grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div>
                  <label htmlFor="edit-min-alert" className="block text-[11px] font-bold text-slate-800">
                    Alerta stock mínimo
                  </label>
                  <input
                    id="edit-min-alert"
                    type="number"
                    min="0"
                    max="10000"
                    step="1"
                    value={editMinStockAlert}
                    onChange={(e) => setEditMinStockAlert(e.target.value)}
                    className="mt-1 w-full px-2.5 py-1.5 text-xs tabular-nums bg-white border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label htmlFor="edit-combo" className="block text-[11px] font-bold text-slate-800">
                    Combo / Paquete
                  </label>
                  <input
                    id="edit-combo"
                    type="text"
                    maxLength={140}
                    value={editComboSummary}
                    onChange={(e) => setEditComboSummary(e.target.value)}
                    placeholder="Ej. Combo 2x1 o pack"
                    className="mt-1 w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label htmlFor="edit-bulk-min" className="block text-[11px] font-bold text-slate-800">
                    Descuento desde (uds.)
                  </label>
                  <input
                    id="edit-bulk-min"
                    type="number"
                    min="2"
                    max="1000"
                    step="1"
                    value={editBulkDiscountMinQty}
                    onChange={(e) => setEditBulkDiscountMinQty(e.target.value)}
                    className="mt-1 w-full px-2.5 py-1.5 text-xs tabular-nums bg-white border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label htmlFor="edit-bulk-pct" className="block text-[11px] font-bold text-slate-800">
                    % descuento volumen
                  </label>
                  <input
                    id="edit-bulk-pct"
                    type="number"
                    min="1"
                    max="80"
                    step="0.5"
                    value={editBulkDiscountPercent}
                    onChange={(e) => setEditBulkDiscountPercent(e.target.value)}
                    className="mt-1 w-full px-2.5 py-1.5 text-xs tabular-nums bg-white border border-slate-300 rounded-lg"
                  />
                </div>
              </div>

              <div className="pt-2 flex items-center justify-end gap-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => {
                    void stopBarcodeScanner('edit');
                    setEditingProduct(null);
                  }}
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

      {/* Fast bulk stock & price editor modal */}
      {bulkModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Edición rápida de inventario y precios"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/65 backdrop-blur-xs"
        >
          <div className="w-full max-w-5xl bg-white border border-slate-200 rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
            <header className="px-5 py-4 border-b border-slate-200 bg-slate-950 text-white flex items-center justify-between gap-3">
              <div>
                <h3 className="font-display text-base font-extrabold flex items-center gap-2">
                  <SlidersHorizontal className="w-4 h-4 text-amber-400" />
                  Edición rápida de stock, alerta mínima y precios (USD)
                </h3>
                <p className="text-[11px] text-slate-300 mt-0.5">
                  Modifica existencias y precios al instante. Si el producto tiene costo unitario registrado, ajustar la ganancia recalcula el precio (+20% tienda).
                </p>
              </div>
              <button
                type="button"
                onClick={() => setBulkModalOpen(false)}
                aria-label="Cerrar edición rápida"
                className="p-1.5 rounded-lg hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </header>

            <div className="p-4 overflow-auto flex-1">
              {bulkError && (
                <div className="mb-3 p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-900">
                  {bulkError}
                </div>
              )}
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 text-slate-500 uppercase text-[10px]">
                      <th className="py-2 pr-3">Producto</th>
                      <th className="py-2 px-2">Stock</th>
                      <th className="py-2 px-2">Alerta mín.</th>
                      <th className="py-2 px-2">Ganancia %</th>
                      <th className="py-2 px-2">Precio USD</th>
                      <th className="py-2 px-2">Disponible</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {bulkRows.map((row, idx) => (
                      <tr key={row.product.id} className={row.dirty ? 'bg-amber-50/40' : ''}>
                        <td className="py-2.5 pr-3 max-w-[220px]">
                          <p className="font-bold text-slate-900 truncate">{row.product.name}</p>
                          <p className="text-[10px] text-slate-500 font-mono">
                            {row.product.unitCostUsd ? `Costo unit: $${row.product.unitCostUsd.toFixed(2)}` : row.product.category}
                          </p>
                        </td>
                        <td className="py-2 px-2 w-24">
                          <input
                            type="number"
                            min="0"
                            step="1"
                            value={row.stock}
                            onChange={(e) => {
                              const v = e.target.value;
                              setBulkRows((prev) =>
                                prev.map((r, i) => (i === idx ? { ...r, stock: v, dirty: true } : r))
                              );
                            }}
                            className="w-20 px-2 py-1.5 border border-slate-300 rounded-lg tabular-nums"
                          />
                        </td>
                        <td className="py-2 px-2 w-24">
                          <input
                            type="number"
                            min="0"
                            step="1"
                            value={row.minStockAlert}
                            onChange={(e) => {
                              const v = e.target.value;
                              setBulkRows((prev) =>
                                prev.map((r, i) => (i === idx ? { ...r, minStockAlert: v, dirty: true } : r))
                              );
                            }}
                            className="w-20 px-2 py-1.5 border border-slate-300 rounded-lg tabular-nums"
                          />
                        </td>
                        <td className="py-2 px-2 w-28">
                          <input
                            type="number"
                            min="0"
                            max="500"
                            step="0.5"
                            value={row.profitMarginPercent}
                            onChange={(e) => {
                              const v = e.target.value;
                              setBulkRows((prev) =>
                                prev.map((r, i) => {
                                  if (i !== idx) return r;
                                  let nextPrice = r.priceUsd;
                                  if (r.product.unitCostUsd && r.product.unitCostUsd > 0) {
                                    const calc = calculateSuggestedProductPrice({
                                      packageCost: r.product.unitCostUsd,
                                      packageUnits: 1,
                                      profitPercent: Number(v) || 0,
                                    });
                                    if (calc.suggestedPrice > 0) nextPrice = calc.suggestedPrice.toFixed(2);
                                  }
                                  return { ...r, profitMarginPercent: v, priceUsd: nextPrice, dirty: true };
                                })
                              );
                            }}
                            className="w-20 px-2 py-1.5 border border-slate-300 rounded-lg tabular-nums"
                          />
                        </td>
                        <td className="py-2 px-2 w-28">
                          <input
                            type="number"
                            min="0.01"
                            step="0.01"
                            value={row.priceUsd}
                            onChange={(e) => {
                              const v = e.target.value;
                              setBulkRows((prev) =>
                                prev.map((r, i) => (i === idx ? { ...r, priceUsd: v, dirty: true } : r))
                              );
                            }}
                            className="w-24 px-2 py-1.5 border border-slate-300 rounded-lg tabular-nums font-bold"
                          />
                        </td>
                        <td className="py-2 px-2">
                          <input
                            type="checkbox"
                            checked={row.available}
                            onChange={(e) => {
                              const checked = e.target.checked;
                              setBulkRows((prev) =>
                                prev.map((r, i) => (i === idx ? { ...r, available: checked, dirty: true } : r))
                              );
                            }}
                            className="h-4 w-4 rounded border-slate-300 text-emerald-600"
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <footer className="px-5 py-3.5 border-t border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs text-slate-600">
                {bulkRows.filter((r) => r.dirty).length} producto(s) modificado(s)
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setBulkModalOpen(false)}
                  className="px-4 py-2 rounded-xl bg-slate-200 hover:bg-slate-300 text-slate-800 text-xs font-bold cursor-pointer"
                >
                  Cerrar
                </button>
                <button
                  type="button"
                  disabled={bulkSaving || bulkRows.filter((r) => r.dirty).length === 0}
                  onClick={async () => {
                    const changed = bulkRows.filter((r) => r.dirty);
                    if (changed.length === 0) return;
                    setBulkSaving(true);
                    setBulkError(null);
                    try {
                      const updatedCount = await bulkUpdateMerchantProducts(
                        changed.map((r) => ({
                          product: r.product,
                          stock: Math.max(0, Math.floor(Number(r.stock || 0))),
                          minStockAlert: Math.max(0, Math.floor(Number(r.minStockAlert || 5))),
                          priceUsd: Math.max(0.01, Number(r.priceUsd || 1)),
                          profitMarginPercent: Number(r.profitMarginPercent || 0),
                          available: r.available,
                        })),
                        merchant,
                        exchangeRate?.rate ?? null
                      );
                      setBulkModalOpen(false);
                      setFormFeedback({
                        type: 'success',
                        text: `Edición rápida guardada: ${updatedCount} producto(s) actualizado(s) en tiempo real.`,
                      });
                      await onProductsChanged();
                    } catch (err) {
                      setBulkError(mapFirebaseError(err));
                    } finally {
                      setBulkSaving(false);
                    }
                  }}
                  className="px-4 py-2 aev-btn-primary text-xs inline-flex items-center gap-1.5 disabled:opacity-50"
                >
                  {bulkSaving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  {bulkSaving ? 'Guardando cambios...' : 'Guardar cambios masivos'}
                </button>
              </div>
            </footer>
          </div>
        </div>
      )}
    </div>
  );
};
