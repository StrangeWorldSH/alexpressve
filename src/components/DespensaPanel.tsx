import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  BarChart3,
  Camera,
  CheckCircle2,
  Clock,
  FileDown,
  Mail,
  MapPin,
  Minus,
  Package,
  Phone,
  Plus,
  Search,
  ShoppingBasket,
  Trash2,
  Truck,
  User,
  Wallet,
  X,
} from 'lucide-react';
import {
  confirmSellerFiadoAndDeductStock,
  createDespensaSale,
  deleteUnverifiedDespensaSale,
  mapFirebaseError,
  updateDespensaDeliveryStatus,
  verifyDespensaSalePayment,
} from '../lib/api';
import { formatLocalDateKey, round2 } from '../lib/commission';
import { exportDespensaReportPdf } from '../lib/despensaPdf';
import type {
  DeliveryProofPayload,
  DespensaPaymentType,
  DespensaSaleRecord,
  ExchangeRateInfo,
  MerchantAccount,
  Product,
  SubOrder,
} from '../types';
import { DeliveryProofModal } from './DeliveryProofModal';

interface DespensaPanelProps {
  merchant: MerchantAccount;
  products: Product[];
  sales: DespensaSaleRecord[];
  subOrders: SubOrder[];
  exchangeRate: ExchangeRateInfo | null;
  loadingSales?: boolean;
  onInventoryUpdated: () => Promise<void>;
}

const PAYMENT_METHODS_STORE = [
  'Efectivo USD',
  'Efectivo Bs.',
  'Pago Móvil en tienda',
  'Punto de venta (Débito/Crédito)',
  'Zelle / Transferencia',
];

function getUnitUsd(product: Product, rate: number): number {
  if (product.isOffer && product.offerPriceUsd && product.offerPriceUsd > 0) {
    return round2(product.offerPriceUsd);
  }
  if (product.priceUsd && product.priceUsd > 0) {
    return round2(product.priceUsd);
  }
  if (rate > 0 && product.priceVes && product.priceVes > 0) {
    return round2(product.priceVes / rate);
  }
  return round2(product.price || 0);
}

export const DespensaPanel: React.FC<DespensaPanelProps> = ({
  merchant,
  products,
  sales,
  subOrders,
  exchangeRate,
  loadingSales = false,
  onInventoryUpdated,
}) => {
  const rate = exchangeRate?.rate && exchangeRate.rate > 0 ? exchangeRate.rate : 0;

  // Ledger filters
  const [statusFilter, setStatusFilter] = useState<'all' | 'verified' | 'fiado' | 'pending_store'>('all');
  const [searchLedger, setSearchLedger] = useState('');
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [busySaleId, setBusySaleId] = useState<string | null>(null);
  const [exportingPdf, setExportingPdf] = useState(false);

  // Verification modal for pending / fiado entries
  const [verifyTarget, setVerifyTarget] = useState<DespensaSaleRecord | null>(null);
  const [verifyMethodNote, setVerifyMethodNote] = useState(PAYMENT_METHODS_STORE[0]);
  const [verifyNote, setVerifyNote] = useState('');
  const [deliveryProofTarget, setDeliveryProofTarget] = useState<DespensaSaleRecord | null>(null);

  // "+" New Sale Wizard Modal
  const [modalOpen, setModalOpen] = useState(false);
  const [wizardStep, setWizardStep] = useState<'products' | 'customer'>('products');
  const [productSearch, setProductSearch] = useState('');
  const [selectedQuantities, setSelectedQuantities] = useState<Record<string, number>>({});

  // Step 2 fields
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [paymentType, setPaymentType] = useState<DespensaPaymentType>('pago_tienda');
  const [verifyPaymentNow, setVerifyPaymentNow] = useState(true);
  const [confirmFiadoNow, setConfirmFiadoNow] = useState(true);
  const [paymentMethodNote, setPaymentMethodNote] = useState(PAYMENT_METHODS_STORE[0]);
  const [saleNotes, setSaleNotes] = useState('');
  const [submittingSale, setSubmittingSale] = useState(false);
  const [wizardError, setWizardError] = useState<string | null>(null);

  const resetWizard = () => {
    setWizardStep('products');
    setProductSearch('');
    setSelectedQuantities({});
    setCustomerName('');
    setCustomerPhone('');
    setPaymentType('pago_tienda');
    setVerifyPaymentNow(true);
    setConfirmFiadoNow(true);
    setPaymentMethodNote(PAYMENT_METHODS_STORE[0]);
    setSaleNotes('');
    setWizardError(null);
  };

  const openWizard = () => {
    resetWizard();
    setModalOpen(true);
  };

  const filteredCatalog = useMemo(() => {
    const q = productSearch.trim().toLowerCase();
    return products
      .filter((p) => !p.moderatedBlocked)
      .filter((p) => {
        if (!q) return true;
        return (
          p.name.toLowerCase().includes(q) ||
          p.category.toLowerCase().includes(q) ||
          p.subcategory.toLowerCase().includes(q) ||
          (p.barcode || '').toLowerCase().includes(q)
        );
      })
      .sort((a, b) => Number(b.stock > 0) - Number(a.stock > 0) || a.name.localeCompare(b.name, 'es'));
  }, [products, productSearch]);

  const selectedItems = useMemo(() => {
    return products
      .map((p) => {
        const qty = selectedQuantities[p.id] || 0;
        if (qty <= 0) return null;
        const unitUsd = getUnitUsd(p, rate);
        const unitVes = rate > 0 ? round2(unitUsd * rate) : round2(p.priceVes || 0);
        return {
          product: p,
          quantity: qty,
          unitUsd,
          unitVes,
          subtotalUsd: round2(unitUsd * qty),
          subtotalVes: round2(unitVes * qty),
        };
      })
      .filter((row): row is NonNullable<typeof row> => Boolean(row));
  }, [products, selectedQuantities, rate]);

  const selectionTotals = useMemo(() => {
    const units = selectedItems.reduce((acc, it) => acc + it.quantity, 0);
    const usd = round2(selectedItems.reduce((acc, it) => acc + it.subtotalUsd, 0));
    const ves = round2(selectedItems.reduce((acc, it) => acc + it.subtotalVes, 0));
    return { productsCount: selectedItems.length, units, usd, ves };
  }, [selectedItems]);

  const setProductQty = (product: Product, nextQty: number) => {
    setWizardError(null);
    const maxAllowed = Math.max(0, Math.floor(product.stock));
    const clamped = Math.max(0, Math.min(maxAllowed, Math.floor(nextQty)));
    setSelectedQuantities((prev) => {
      const copy = { ...prev };
      if (clamped <= 0) {
        delete copy[product.id];
      } else {
        copy[product.id] = clamped;
      }
      return copy;
    });
  };

  const customerInfoReady = customerName.trim().length >= 2 && customerPhone.trim().length >= 7;

  // Metrics & Charts
  const metrics = useMemo(() => {
    const verified = sales.filter((s) => s.paymentVerified);
    const fiados = sales.filter((s) => !s.paymentVerified && s.paymentType === 'fiado');
    const pendingStore = sales.filter((s) => !s.paymentVerified && s.paymentType === 'pago_tienda');

    const verifiedUsd = round2(verified.reduce((acc, s) => acc + s.totalUsd, 0));
    const fiadoUsd = round2(fiados.reduce((acc, s) => acc + s.totalUsd, 0));
    const pendingStoreUsd = round2(pendingStore.reduce((acc, s) => acc + s.totalUsd, 0));
    const verifiedUnits = verified.reduce((acc, s) => acc + s.totalItemsCount, 0);
    const inventoryValueUsd = round2(
      products.reduce((acc, p) => acc + getUnitUsd(p, rate) * Math.max(0, p.stock), 0)
    );
    const totalStockUnits = products.reduce((acc, p) => acc + Math.max(0, p.stock), 0);

    return {
      verifiedCount: verified.length,
      fiadoCount: fiados.length,
      pendingStoreCount: pendingStore.length,
      verifiedUsd,
      fiadoUsd,
      pendingStoreUsd,
      verifiedUnits,
      inventoryValueUsd,
      totalStockUnits,
    };
  }, [sales, products, rate]);

  const dailyChartData = useMemo(() => {
    const days: Array<{ key: string; label: string; verifiedUsd: number; pendingUsd: number }> = [];
    for (let offset = 6; offset >= 0; offset--) {
      const d = new Date();
      d.setDate(d.getDate() - offset);
      const key = formatLocalDateKey(d);
      const label = `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}`;
      days.push({ key, label, verifiedUsd: 0, pendingUsd: 0 });
    }
    for (const s of sales) {
      const parsed = s.createdAt ? new Date(s.createdAt) : null;
      const k = parsed && !Number.isNaN(parsed.getTime()) ? formatLocalDateKey(parsed) : '';
      const bucket = days.find((d) => d.key === k);
      if (!bucket) continue;
      if (s.paymentVerified) {
        bucket.verifiedUsd = round2(bucket.verifiedUsd + s.totalUsd);
      } else {
        bucket.pendingUsd = round2(bucket.pendingUsd + s.totalUsd);
      }
    }
    const maxVal = Math.max(1, ...days.map((d) => d.verifiedUsd + d.pendingUsd));
    return { days, maxVal };
  }, [sales]);

  const topSoldProducts = useMemo(() => {
    const map = new Map<string, { productId: string; name: string; qty: number; usd: number }>();
    for (const s of sales) {
      for (const it of s.items) {
        const cur = map.get(it.productId) || { productId: it.productId, name: it.name, qty: 0, usd: 0 };
        cur.qty += it.quantity;
        cur.usd = round2(cur.usd + it.subtotalUsd);
        map.set(it.productId, cur);
      }
    }
    return Array.from(map.values())
      .sort((a, b) => b.qty - a.qty || b.usd - a.usd)
      .slice(0, 5);
  }, [sales]);

  const filteredSales = useMemo(() => {
    const q = searchLedger.trim().toLowerCase();
    return sales.filter((s) => {
      if (statusFilter === 'verified' && !s.paymentVerified) return false;
      if (statusFilter === 'fiado' && !(s.paymentType === 'fiado' && !s.paymentVerified)) return false;
      if (statusFilter === 'pending_store' && !(s.paymentType === 'pago_tienda' && !s.paymentVerified)) return false;
      if (!q) return true;
      return (
        s.customerName.toLowerCase().includes(q) ||
        s.customerPhone.toLowerCase().includes(q) ||
        (s.customerCedula || '').toLowerCase().includes(q) ||
        (s.customerEmail || '').toLowerCase().includes(q) ||
        (s.deliveryAddress || '').toLowerCase().includes(q) ||
        s.items.some((it) => it.name.toLowerCase().includes(q))
      );
    });
  }, [sales, statusFilter, searchLedger]);

  const handleSubmitSale = async (e: React.FormEvent) => {
    e.preventDefault();
    if (selectedItems.length === 0) {
      setWizardError('Selecciona al menos un producto con cantidad válida.');
      return;
    }
    if (!customerInfoReady) {
      setWizardError('Ingresa el nombre y número telefónico del cliente para continuar.');
      return;
    }
    setSubmittingSale(true);
    setWizardError(null);
    setFeedback(null);
    try {
      const res = await createDespensaSale({
        merchant,
        customerName,
        customerPhone,
        paymentType,
        verifyPaymentNow: paymentType === 'pago_tienda' && verifyPaymentNow,
        confirmFiadoNow: paymentType === 'fiado' && confirmFiadoNow,
        paymentMethodNote: paymentType === 'pago_tienda' ? paymentMethodNote : undefined,
        notes: saleNotes,
        exchangeRate: rate || null,
        items: selectedItems.map((it) => ({ product: it.product, quantity: it.quantity })),
      });
      await onInventoryUpdated();
      setModalOpen(false);
      resetWizard();
      setFeedback({
        type: 'success',
        text: res.sale.paymentVerified
          ? `Venta verificada para ${res.sale.customerName} ($${res.sale.totalUsd.toFixed(2)}). Se descontaron ${res.sale.totalItemsCount} unidades del inventario.`
          : res.sale.paymentType === 'fiado'
            ? res.sale.stockDeducted
              ? `Fiado confirmado para ${res.sale.customerName} ($${res.sale.totalUsd.toFixed(2)}). Se descontaron ${res.sale.totalItemsCount} unidades de inmediato (pago pendiente).`
              : `Fiado registrado para ${res.sale.customerName} ($${res.sale.totalUsd.toFixed(2)}). Pendiente de confirmación para descontar el stock.`
            : `Venta guardada por verificar para ${res.sale.customerName}. Confirma el pago para descontar el inventario.`,
      });
    } catch (err) {
      setWizardError(mapFirebaseError(err));
    } finally {
      setSubmittingSale(false);
    }
  };

  const handleConfirmVerifyExisting = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!verifyTarget) return;
    setBusySaleId(verifyTarget.id);
    setFeedback(null);
    try {
      await verifyDespensaSalePayment(verifyTarget, {
        paymentMethodNote: verifyMethodNote,
        notes: verifyNote || verifyTarget.notes,
      });
      await onInventoryUpdated();
      setFeedback({
        type: 'success',
        text: verifyTarget.stockDeducted
          ? `Pago verificado para ${verifyTarget.customerName}. El inventario ya había sido descontado al confirmar el fiado.`
          : `Pago verificado para ${verifyTarget.customerName}. Se descontaron ${verifyTarget.totalItemsCount} unidades del catálogo.`,
      });
      setVerifyTarget(null);
      setVerifyNote('');
    } catch (err) {
      setFeedback({
        type: 'error',
        text: mapFirebaseError(err),
      });
    } finally {
      setBusySaleId(null);
    }
  };

  const handleConfirmSellerFiado = async (sale: DespensaSaleRecord) => {
    setBusySaleId(sale.id);
    setFeedback(null);
    try {
      await confirmSellerFiadoAndDeductStock(sale);
      await onInventoryUpdated();
      setFeedback({
        type: 'success',
        text: `Fiado confirmado para ${sale.customerName}. Se descontaron ${sale.totalItemsCount} unidades del inventario (pago pendiente).`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: mapFirebaseError(err),
      });
    } finally {
      setBusySaleId(null);
    }
  };

  const handleDeleteUnverified = async (sale: DespensaSaleRecord) => {
    setBusySaleId(sale.id);
    setFeedback(null);
    try {
      await deleteUnverifiedDespensaSale(sale.id);
      if (sale.stockDeducted) {
        await onInventoryUpdated();
      }
      setFeedback({
        type: 'success',
        text: sale.stockDeducted
          ? `Registro pendiente de ${sale.customerName} eliminado y stock restaurado.`
          : `Registro pendiente de ${sale.customerName} eliminado.`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: mapFirebaseError(err),
      });
    } finally {
      setBusySaleId(null);
    }
  };

  const handleAdvanceDelivery = async (sale: DespensaSaleRecord, nextStatus: 'en_camino' | 'entregado') => {
    setBusySaleId(sale.id);
    setFeedback(null);
    try {
      await updateDespensaDeliveryStatus(sale, nextStatus);
      setFeedback({
        type: 'success',
        text:
          nextStatus === 'en_camino'
            ? `Despacho de ${sale.customerName} marcado como "En camino a su casa".`
            : `Pedido Fiado de ${sale.customerName} marcado como "Entregado en su casa".`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: mapFirebaseError(err),
      });
    } finally {
      setBusySaleId(null);
    }
  };

  const handleDownloadPdf = () => {
    setExportingPdf(true);
    setFeedback(null);
    try {
      exportDespensaReportPdf({
        merchant,
        exchangeRate,
        sales,
        products,
        subOrders,
      });
      setFeedback({
        type: 'success',
        text: 'PDF completo descargado con gráficas, ventas, fiados, productos e información de tu tienda.',
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'No se pudo generar el PDF.',
      });
    } finally {
      setExportingPdf(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header Toolbar */}
      <section className="rounded-3xl bg-white border border-slate-200 p-5 sm:p-6 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-xs font-semibold text-slate-500">
            <span>{merchant.storeName}</span>
            <span aria-hidden="true">·</span>
            <span>Almacén / Despensa y Fiados</span>
            {rate > 0 && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums">BCV Bs. {rate.toFixed(2)}</span>
              </>
            )}
          </div>
          <h2 className="font-display text-2xl font-extrabold text-slate-950">
            Almacén / Despensa
          </h2>
          <p className="text-xs sm:text-sm text-slate-600 max-w-2xl">
            Registra salidas en tienda o administra los pedidos Fiados que envían tus clientes para llevarlos hasta su casa. Al verificar el pago, el inventario se descuenta automáticamente.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={handleDownloadPdf}
            disabled={exportingPdf}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 border border-slate-200 text-slate-900 text-xs font-bold whitespace-nowrap cursor-pointer"
          >
            <FileDown className="w-4 h-4 shrink-0" />
            <span>{exportingPdf ? 'Generando PDF...' : 'Descargar PDF completo'}</span>
          </button>

          <button
            type="button"
            onClick={openWizard}
            aria-label="Registrar nueva venta o fiado en Despensa"
            className="inline-flex items-center gap-2 px-4 py-2.5 aev-btn-primary text-xs whitespace-nowrap cursor-pointer"
          >
            <Plus className="w-4 h-4 stroke-[2.5] shrink-0" />
            <span>Nueva venta</span>
          </button>
        </div>
      </section>

      {feedback && (
        <div
          className={`p-3.5 rounded-2xl border text-xs flex items-center justify-between gap-3 ${
            feedback.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-950'
              : 'bg-red-50 border-red-200 text-red-950'
          }`}
        >
          <span className="flex items-center gap-2 font-semibold">
            {feedback.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />
            )}
            <span>{feedback.text}</span>
          </span>
          <button type="button" onClick={() => setFeedback(null)} className="cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* 4-Column KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4 tabular-nums">
        <article className="aev-card p-5">
          <p className="text-xs font-semibold text-slate-500">Pagado en tienda (Verificado)</p>
          <p className="mt-2 text-2xl font-extrabold text-emerald-700">
            ${metrics.verifiedUsd.toFixed(2)}
          </p>
          <p className="mt-1 text-[11px] text-slate-500">
            {metrics.verifiedCount} ventas{rate > 0 ? ` · Bs. ${(metrics.verifiedUsd * rate).toLocaleString('es-VE', { maximumFractionDigits: 2 })}` : ''}
          </p>
        </article>

        <article className="aev-card p-5">
          <p className="text-xs font-semibold text-slate-500">Fiados por cobrar</p>
          <p className="mt-2 text-2xl font-extrabold text-amber-700">
            ${metrics.fiadoUsd.toFixed(2)}
          </p>
          <p className="mt-1 text-[11px] text-slate-500">
            {metrics.fiadoCount} cuentas fiadas{metrics.pendingStoreCount > 0 ? ` · ${metrics.pendingStoreCount} por verificar` : ''}
          </p>
        </article>

        <article className="aev-card p-5">
          <p className="text-xs font-semibold text-slate-500">Unidades verificadas</p>
          <p className="mt-2 text-2xl font-extrabold text-slate-950">
            {metrics.verifiedUnits}
          </p>
          <p className="mt-1 text-[11px] text-slate-500">
            {sales.length} operaciones totales en Despensa
          </p>
        </article>

        <article className="aev-card p-5">
          <p className="text-xs font-semibold text-slate-500">Valor inventario publicado</p>
          <p className="mt-2 text-2xl font-extrabold text-slate-950">
            ${metrics.inventoryValueUsd.toFixed(2)}
          </p>
          <p className="mt-1 text-[11px] text-slate-500">
            {products.length} productos · {metrics.totalStockUnits} unidades en stock
          </p>
        </article>
      </div>

      {/* Charts Row */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <section className="lg:col-span-7 aev-card p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <BarChart3 className="w-4 h-4 text-amber-700 shrink-0" />
              <h3 className="font-display text-base font-extrabold text-slate-950">
                Gráfica de ventas diarias (7 días)
              </h3>
            </div>
            <div className="flex items-center gap-4 text-[11px] font-semibold text-slate-600">
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-xs bg-emerald-600 inline-block" />
                Pagado verificado
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-xs bg-amber-500 inline-block" />
                Fiado / Por verificar
              </span>
            </div>
          </div>

          <div className="pt-2">
            <div className="grid grid-cols-7 gap-2 items-end h-44 border-b border-slate-200 pb-2 px-1">
              {dailyChartData.days.map((d) => {
                const totalDay = round2(d.verifiedUsd + d.pendingUsd);
                const verPct = Math.round((d.verifiedUsd / dailyChartData.maxVal) * 100);
                const penPct = Math.round((d.pendingUsd / dailyChartData.maxVal) * 100);
                return (
                  <div key={d.key} className="flex flex-col items-center justify-end h-full gap-1">
                    <span className="text-[10px] font-mono font-bold text-slate-700 tabular-nums">
                      {totalDay > 0 ? `$${totalDay.toFixed(0)}` : ''}
                    </span>
                    <div className="w-full max-w-[36px] flex flex-col justify-end flex-1 bg-slate-100 rounded-t-md overflow-hidden">
                      {penPct > 0 && (
                        <div
                          style={{ height: `${Math.max(4, penPct)}%` }}
                          className="w-full bg-amber-500 transition-all"
                          title={`Fiado / Pendiente: $${d.pendingUsd.toFixed(2)}`}
                        />
                      )}
                      {verPct > 0 && (
                        <div
                          style={{ height: `${Math.max(4, verPct)}%` }}
                          className="w-full bg-emerald-600 transition-all"
                          title={`Pagado verificado: $${d.verifiedUsd.toFixed(2)}`}
                        />
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
            <div className="grid grid-cols-7 gap-2 pt-1.5 px-1 text-center text-[11px] font-mono text-slate-500 tabular-nums">
              {dailyChartData.days.map((d) => (
                <span key={d.key}>{d.label}</span>
              ))}
            </div>
          </div>
        </section>

        <section className="lg:col-span-5 aev-card p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-display text-base font-extrabold text-slate-950">
              Productos más vendidos
            </h3>
            <span className="text-[11px] text-slate-500">Top 5 en Despensa</span>
          </div>

          {topSoldProducts.length === 0 ? (
            <div className="py-10 text-center text-xs text-slate-500">
              Registra tu primera venta con el botón + para ver la gráfica de productos.
            </div>
          ) : (
            <div className="space-y-3 tabular-nums">
              {topSoldProducts.map((tp) => {
                const maxQty = topSoldProducts[0]?.qty || 1;
                const widthPct = Math.max(8, Math.round((tp.qty / maxQty) * 100));
                return (
                  <div key={tp.productId} className="space-y-1">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-semibold text-slate-800 truncate">{tp.name}</span>
                      <span className="font-mono text-slate-600 shrink-0">
                        {tp.qty} uds · ${tp.usd.toFixed(2)}
                      </span>
                    </div>
                    <div className="h-2 rounded-full bg-slate-100 overflow-hidden">
                      <div
                        style={{ width: `${widthPct}%` }}
                        className="h-full rounded-full bg-amber-400"
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Stacked Proportion Bar */}
          <div className="pt-3 border-t border-slate-100 space-y-1.5 tabular-nums">
            <div className="flex justify-between text-[11px] font-semibold text-slate-600">
              <span>Proporción pagado vs fiado</span>
              <span>
                ${round2(metrics.verifiedUsd + metrics.fiadoUsd + metrics.pendingStoreUsd).toFixed(2)}
              </span>
            </div>
            {(() => {
              const sum = metrics.verifiedUsd + metrics.fiadoUsd + metrics.pendingStoreUsd;
              const pVer = sum > 0 ? (metrics.verifiedUsd / sum) * 100 : 0;
              const pFia = sum > 0 ? (metrics.fiadoUsd / sum) * 100 : 0;
              const pPen = sum > 0 ? (metrics.pendingStoreUsd / sum) * 100 : 0;
              return (
                <div className="h-2.5 rounded-full bg-slate-100 overflow-hidden flex">
                  {pVer > 0 && <div style={{ width: `${pVer}%` }} className="bg-emerald-600 h-full" />}
                  {pFia > 0 && <div style={{ width: `${pFia}%` }} className="bg-amber-500 h-full" />}
                  {pPen > 0 && <div style={{ width: `${pPen}%` }} className="bg-sky-500 h-full" />}
                </div>
              );
            })()}
          </div>
        </section>
      </div>

      {/* Ledger Section */}
      <section className="aev-card p-5 sm:p-6 space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="flex flex-wrap gap-1.5">
            {(
              [
                { id: 'all', label: `Todos (${sales.length})` },
                { id: 'fiado', label: `Fiados (${metrics.fiadoCount})` },
                { id: 'verified', label: `Pagados verificados (${metrics.verifiedCount})` },
                { id: 'pending_store', label: `Por verificar (${metrics.pendingStoreCount})` },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setStatusFilter(tab.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold whitespace-nowrap cursor-pointer transition-colors ${
                  statusFilter === tab.id
                    ? 'bg-slate-950 text-amber-300'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="relative w-full md:w-72">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchLedger}
              onChange={(e) => setSearchLedger(e.target.value)}
              placeholder="Buscar cliente, teléfono o producto..."
              className="w-full pl-9 pr-3 py-2 text-xs border border-slate-300 rounded-xl bg-white"
            />
          </div>
        </div>

        {loadingSales ? (
          <div className="space-y-2 py-4">
            <div className="h-11 rounded-xl bg-slate-100 animate-pulse" />
            <div className="h-11 rounded-xl bg-slate-100 animate-pulse" />
            <div className="h-11 rounded-xl bg-slate-100 animate-pulse" />
          </div>
        ) : filteredSales.length === 0 ? (
          <div className="py-12 text-center space-y-3 border border-dashed border-slate-200 rounded-2xl">
            <ShoppingBasket className="w-8 h-8 text-slate-400 mx-auto" />
            <div className="space-y-1">
              <p className="text-sm font-bold text-slate-900">
                No hay registros en esta vista de Despensa
              </p>
              <p className="text-xs text-slate-500">
                Usa el botón + para seleccionar productos publicados, indicar el cliente y marcar si pagó en tienda o es fiado.
              </p>
            </div>
            <button
              type="button"
              onClick={openWizard}
              className="inline-flex items-center gap-1.5 px-4 py-2 aev-btn-primary text-xs cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              Registrar primera venta
            </button>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500 font-semibold">
                  <th className="py-2.5 pr-3">Fecha</th>
                  <th className="py-2.5 pr-3">Cliente</th>
                  <th className="py-2.5 pr-3">Productos</th>
                  <th className="py-2.5 pr-3">Modalidad / Estado</th>
                  <th className="py-2.5 pr-3 text-right">Total</th>
                  <th className="py-2.5 text-right">Acciones</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredSales.map((s) => {
                  const busy = busySaleId === s.id;
                  return (
                    <tr key={s.id} className="hover:bg-slate-50/80 align-top">
                      <td className="py-3 pr-3 font-mono text-[11px] text-slate-500 whitespace-nowrap tabular-nums">
                        {s.createdAt ? new Date(s.createdAt).toLocaleString('es-VE', { dateStyle: 'short', timeStyle: 'short' }) : '—'}
                      </td>
                      <td className="py-3 pr-3 min-w-[210px]">
                        <p className="font-bold text-slate-950">{s.customerName}</p>
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] font-mono text-slate-600 tabular-nums">
                          <a href={`tel:${s.customerPhone}`} className="hover:underline inline-flex items-center gap-1">
                            <Phone className="w-3 h-3 text-slate-400" />
                            {s.customerPhone}
                          </a>
                          {s.customerCedula && <span>CI: {s.customerCedula}</span>}
                        </div>
                        {s.customerEmail && (
                          <p className="text-[11px] text-slate-500 flex items-center gap-1 mt-0.5 truncate max-w-[230px]">
                            <Mail className="w-3 h-3 text-slate-400 shrink-0" />
                            <span className="truncate">{s.customerEmail}</span>
                          </p>
                        )}
                        {(s.requiresDelivery || s.origin === 'comprador_online') && (
                          <div className="mt-2 p-2.5 rounded-xl bg-amber-50 border border-amber-200 space-y-1 text-[11px]">
                            <p className="font-extrabold text-amber-950 flex items-center gap-1">
                              <Truck className="w-3.5 h-3.5 text-amber-700 shrink-0" />
                              Fiado online · Entrega en casa
                            </p>
                            {s.deliveryAddress && (
                              <p className="text-slate-800 flex items-start gap-1 leading-snug">
                                <MapPin className="w-3.5 h-3.5 text-amber-700 shrink-0 mt-0.5" />
                                <span>{s.deliveryAddress}</span>
                              </p>
                            )}
                            <p className="text-[10px] text-slate-600">
                              Zona: {s.deliveryZoneLabel || 'Domicilio'}
                              {s.deliveryCostUsd !== undefined ? ` · Delivery $${s.deliveryCostUsd.toFixed(2)}` : ''}
                            </p>
                            {s.deliveryLocation && (
                              <a
                                href={`https://www.google.com/maps?q=${s.deliveryLocation.lat},${s.deliveryLocation.lng}`}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1 font-mono text-[10px] font-bold text-sky-800 hover:underline"
                              >
                                Abrir ubicación GPS ({s.deliveryLocation.lat.toFixed(4)}, {s.deliveryLocation.lng.toFixed(4)})
                              </a>
                            )}
                          </div>
                        )}
                      </td>
                      <td className="py-3 pr-3 max-w-xs">
                        <ul className="space-y-0.5 text-slate-700">
                          {s.items.map((it) => (
                            <li key={it.productId} className="truncate">
                              <span className="font-mono font-bold tabular-nums">{it.quantity}×</span> {it.name}
                            </li>
                          ))}
                        </ul>
                        {s.notes && <p className="text-[11px] text-slate-500 mt-1">{s.notes}</p>}
                      </td>
                      <td className="py-3 pr-3 whitespace-nowrap">
                        <div className="space-y-1">
                          <span
                            className={`inline-flex items-center gap-1 font-bold ${
                              s.paymentVerified
                                ? 'text-emerald-700'
                                : s.paymentType === 'fiado'
                                  ? 'text-amber-700'
                                  : 'text-sky-700'
                            }`}
                          >
                            {s.paymentVerified ? (
                              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                            ) : (
                              <Clock className="w-3.5 h-3.5 shrink-0" />
                            )}
                            <span>
                              {s.paymentVerified
                                ? 'Pago verificado · Stock descontado'
                                : s.paymentType === 'fiado'
                                  ? s.stockDeducted
                                    ? 'Fiado confirmado · Stock descontado (Pago pend.)'
                                    : 'Fiado por confirmar (sin descontar stock)'
                                  : 'Pagó en tienda · Por verificar'}
                            </span>
                          </span>
                          <p className="text-[11px] text-slate-500">
                            {s.paymentType === 'fiado' ? 'Crédito / Fiado' : 'Pago en tienda'}
                            {s.paymentMethodNote ? ` · ${s.paymentMethodNote}` : ''}
                          </p>
                          {s.requiresDelivery && (
                            <span
                              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold ${
                                s.deliveryStatus === 'entregado'
                                  ? 'bg-emerald-100 text-emerald-900'
                                  : s.deliveryStatus === 'en_camino'
                                    ? 'bg-sky-100 text-sky-900'
                                    : 'bg-amber-100 text-amber-950'
                              }`}
                            >
                              <Truck className="w-3 h-3" />
                              {s.deliveryStatus === 'entregado'
                                ? 'Entregado en su casa'
                                : s.deliveryStatus === 'en_camino'
                                  ? 'En camino a su casa'
                                  : 'Pendiente de llevar a casa'}
                            </span>
                          )}
                          {s.deliveryProofUrl && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-50 border border-emerald-200 text-emerald-900 text-[10px] font-bold">
                              <Camera className="w-3 h-3" /> Evidencia enviada al Admin
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="py-3 pr-3 text-right font-mono tabular-nums whitespace-nowrap">
                        <p className="font-extrabold text-slate-950">${s.totalUsd.toFixed(2)}</p>
                        <p className="text-[11px] text-slate-500">
                          Bs. {(s.totalVes > 0 ? s.totalVes : rate > 0 ? s.totalUsd * rate : 0).toLocaleString('es-VE', { maximumFractionDigits: 2 })}
                        </p>
                      </td>
                      <td className="py-3 text-right whitespace-nowrap">
                        <div className="inline-flex flex-col items-end gap-1.5">
                          {s.requiresDelivery && s.deliveryStatus !== 'entregado' && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => {
                                if (s.deliveryStatus === 'en_camino') {
                                  setDeliveryProofTarget(s);
                                } else {
                                  void handleAdvanceDelivery(s, 'en_camino');
                                }
                              }}
                              className="px-3 py-1.5 rounded-lg bg-slate-950 hover:bg-slate-800 text-amber-300 text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer"
                            >
                              {s.deliveryStatus === 'en_camino' ? (
                                <Camera className="w-3.5 h-3.5" />
                              ) : (
                                <Truck className="w-3.5 h-3.5" />
                              )}
                              {s.deliveryStatus === 'en_camino' ? 'Marcar entregado en casa (Foto/Video)' : 'Salir a entregar'}
                            </button>
                          )}

                          {!s.paymentVerified && s.paymentType === 'fiado' && !s.stockDeducted && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleConfirmSellerFiado(s)}
                              className="px-3 py-1.5 rounded-lg bg-amber-400 hover:bg-amber-300 text-slate-950 text-[11px] font-extrabold cursor-pointer"
                            >
                              Confirmar fiado (-Stock)
                            </button>
                          )}

                          {!s.paymentVerified ? (
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => {
                                  setVerifyTarget(s);
                                  setVerifyMethodNote(s.paymentMethodNote || PAYMENT_METHODS_STORE[0]);
                                  setVerifyNote(s.notes || '');
                                }}
                                className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold cursor-pointer"
                              >
                                Verificar pago
                              </button>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => void handleDeleteUnverified(s)}
                                aria-label="Eliminar registro pendiente"
                                className="p-1.5 rounded-lg bg-slate-100 hover:bg-red-50 text-slate-600 hover:text-red-700 cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          ) : (
                            <span className="text-[11px] font-semibold text-slate-400">Completado</span>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* "+" NEW DESPENSA SALE MODAL */}
      {modalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5"
        >
          <div className="w-full max-w-3xl bg-white rounded-3xl border border-slate-200 shadow-2xl overflow-hidden flex flex-col max-h-[92vh]">
            <header className="px-5 py-4 bg-slate-950 text-white flex items-center justify-between gap-3 shrink-0">
              <div>
                <p className="text-[11px] font-semibold text-amber-300">
                  {wizardStep === 'products' ? 'Paso 1 de 2 · Selecciona productos y cantidades' : 'Paso 2 de 2 · Cliente y modalidad de pago'}
                </p>
                <h3 className="font-display text-lg font-extrabold">
                  Registrar despacho en Despensa
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                aria-label="Cerrar modal de Despensa"
                className="p-2 rounded-xl hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </header>

            {wizardStep === 'products' ? (
              <>
                <div className="p-4 sm:p-5 border-b border-slate-200 bg-slate-50 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shrink-0">
                  <div className="relative flex-1">
                    <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={productSearch}
                      onChange={(e) => setProductSearch(e.target.value)}
                      placeholder="Buscar entre tus productos publicados..."
                      className="w-full pl-9 pr-3 py-2 text-xs sm:text-sm border border-slate-300 rounded-xl bg-white"
                    />
                  </div>
                  <div className="text-xs font-semibold text-slate-600 tabular-nums shrink-0">
                    {products.length} productos publicados
                  </div>
                </div>

                <div className="p-4 sm:p-5 overflow-y-auto flex-1 space-y-2.5">
                  {filteredCatalog.length === 0 ? (
                    <div className="py-12 text-center space-y-2">
                      <Package className="w-8 h-8 text-slate-400 mx-auto" />
                      <p className="text-sm font-bold text-slate-800">No hay productos publicados que coincidan</p>
                      <p className="text-xs text-slate-500">
                        Publica productos en la sección Productos para poder seleccionarlos en Despensa.
                      </p>
                    </div>
                  ) : (
                    filteredCatalog.map((prod) => {
                      const qty = selectedQuantities[prod.id] || 0;
                      const unitUsd = getUnitUsd(prod, rate);
                      const outOfStock = prod.stock <= 0;
                      return (
                        <div
                          key={prod.id}
                          className={`p-3 rounded-2xl border flex flex-wrap sm:flex-nowrap items-center justify-between gap-3 transition-colors ${
                            qty > 0
                              ? 'border-amber-400 bg-amber-50/50'
                              : 'border-slate-200 bg-white'
                          }`}
                        >
                          <div className="flex items-center gap-3 min-w-0 flex-1">
                            {prod.imageUrl ? (
                              <img
                                src={prod.imageUrl}
                                alt={prod.name}
                                referrerPolicy="no-referrer"
                                className="w-12 h-12 rounded-xl object-cover border border-slate-200 shrink-0"
                              />
                            ) : (
                              <div className="w-12 h-12 rounded-xl bg-slate-100 flex items-center justify-center shrink-0">
                                <Package className="w-5 h-5 text-slate-400" />
                              </div>
                            )}
                            <div className="min-w-0">
                              <p className="text-sm font-bold text-slate-950 truncate">{prod.name}</p>
                              <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-500 tabular-nums">
                                <span>{prod.category}</span>
                                <span aria-hidden="true">·</span>
                                <span className="font-mono font-bold text-slate-800">
                                  ${unitUsd.toFixed(2)}
                                </span>
                                {rate > 0 && (
                                  <span>(Bs. {(unitUsd * rate).toFixed(2)})</span>
                                )}
                                <span aria-hidden="true">·</span>
                                <span className={outOfStock ? 'text-red-600 font-bold' : 'text-slate-600'}>
                                  {outOfStock ? 'Sin stock' : `Stock: ${prod.stock}`}
                                </span>
                              </div>
                            </div>
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              disabled={outOfStock || qty <= 0}
                              onClick={() => setProductQty(prod, qty - 1)}
                              aria-label={`Restar cantidad de ${prod.name}`}
                              className="w-8 h-8 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 disabled:opacity-40 flex items-center justify-center cursor-pointer"
                            >
                              <Minus className="w-3.5 h-3.5" />
                            </button>
                            <input
                              type="number"
                              min={0}
                              max={Math.max(0, prod.stock)}
                              disabled={outOfStock}
                              value={qty}
                              onChange={(e) => setProductQty(prod, Number(e.target.value || 0))}
                              aria-label={`Cantidad de ${prod.name}`}
                              className="w-14 h-8 text-center text-xs font-mono font-bold border border-slate-300 rounded-lg bg-white tabular-nums"
                            />
                            <button
                              type="button"
                              disabled={outOfStock || qty >= prod.stock}
                              onClick={() => setProductQty(prod, qty + 1)}
                              aria-label={`Sumar cantidad de ${prod.name}`}
                              className="w-8 h-8 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 disabled:opacity-40 flex items-center justify-center cursor-pointer"
                            >
                              <Plus className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>

                <footer className="px-5 py-4 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-3 shrink-0 tabular-nums">
                  <div>
                    <p className="text-xs font-semibold text-slate-600">
                      {selectionTotals.productsCount} productos · {selectionTotals.units} unidades seleccionadas
                    </p>
                    <p className="text-base font-extrabold text-slate-950">
                      Total: ${selectionTotals.usd.toFixed(2)} USD
                      {selectionTotals.ves > 0 && (
                        <span className="text-xs font-mono font-normal text-slate-500 ml-2">
                          (Bs. {selectionTotals.ves.toLocaleString('es-VE', { maximumFractionDigits: 2 })})
                        </span>
                      )}
                    </p>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setModalOpen(false)}
                      className="px-4 py-2.5 rounded-xl bg-white border border-slate-300 text-xs font-bold text-slate-700 cursor-pointer"
                    >
                      Cancelar
                    </button>
                    <button
                      type="button"
                      disabled={selectedItems.length === 0}
                      onClick={() => {
                        setWizardError(null);
                        setWizardStep('customer');
                      }}
                      className="px-6 py-2.5 aev-btn-primary text-xs font-extrabold disabled:opacity-40 cursor-pointer"
                    >
                      OK
                    </button>
                  </div>
                </footer>
              </>
            ) : (
              <form onSubmit={handleSubmitSale} className="flex flex-col flex-1 min-h-0">
                <div className="p-5 overflow-y-auto flex-1 space-y-5">
                  {/* Selected products compact summary */}
                  <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200 flex flex-wrap items-center justify-between gap-3">
                    <div className="space-y-0.5 text-xs">
                      <p className="font-bold text-slate-900">
                        {selectionTotals.productsCount} productos ({selectionTotals.units} uds) · Total ${selectionTotals.usd.toFixed(2)}
                      </p>
                      <p className="text-slate-600">
                        {selectedItems.map((it) => `${it.quantity}× ${it.product.name}`).join(', ')}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setWizardStep('products')}
                      className="text-xs font-bold text-amber-800 hover:underline cursor-pointer shrink-0"
                    >
                      ← Cambiar productos
                    </button>
                  </div>

                  {/* Customer Info */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label htmlFor="despensa-customer-name" className="block text-xs font-bold text-slate-800 mb-1">
                        Nombre del cliente
                      </label>
                      <div className="relative">
                        <User className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                        <input
                          id="despensa-customer-name"
                          type="text"
                          required
                          minLength={2}
                          value={customerName}
                          onChange={(e) => setCustomerName(e.target.value)}
                          placeholder="Ej. María Fernanda Pérez"
                          className="w-full pl-9 pr-3 py-2.5 text-sm border border-slate-300 rounded-xl"
                        />
                      </div>
                    </div>

                    <div>
                      <label htmlFor="despensa-customer-phone" className="block text-xs font-bold text-slate-800 mb-1">
                        Número telefónico del cliente
                      </label>
                      <div className="relative">
                        <Phone className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                        <input
                          id="despensa-customer-phone"
                          type="tel"
                          required
                          minLength={7}
                          value={customerPhone}
                          onChange={(e) => setCustomerPhone(e.target.value)}
                          placeholder="Ej. 0412-1234567"
                          className="w-full pl-9 pr-3 py-2.5 text-sm border border-slate-300 rounded-xl font-mono"
                        />
                      </div>
                    </div>
                  </div>

                  {/* Progressive Payment Type Selection once both name and phone are filled */}
                  {!customerInfoReady ? (
                    <div className="p-4 rounded-2xl bg-slate-50 border border-dashed border-slate-300 text-xs text-slate-600">
                      Completa el nombre y número telefónico del cliente para elegir si pagó en la tienda o es fiado.
                    </div>
                  ) : (
                    <div className="space-y-4 pt-2 border-t border-slate-200">
                      <p className="text-xs font-bold text-slate-800">
                        ¿El cliente pagó en la tienda o es fiado?
                      </p>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <button
                          type="button"
                          onClick={() => {
                            setPaymentType('pago_tienda');
                            setVerifyPaymentNow(true);
                          }}
                          className={`p-4 rounded-2xl border text-left transition-colors cursor-pointer ${
                            paymentType === 'pago_tienda'
                              ? 'border-emerald-500 bg-emerald-50/70'
                              : 'border-slate-200 bg-white hover:bg-slate-50'
                          }`}
                        >
                          <div className="flex items-center gap-2 font-extrabold text-sm text-slate-950">
                            <Wallet className="w-4 h-4 text-emerald-700 shrink-0" />
                            <span>Pagó en la tienda</span>
                          </div>
                          <p className="text-xs text-slate-600 mt-1">
                            Al verificar el pago, se restará automáticamente esta cantidad de los productos seleccionados.
                          </p>
                        </button>

                        <button
                          type="button"
                          onClick={() => {
                            setPaymentType('fiado');
                            setVerifyPaymentNow(false);
                          }}
                          className={`p-4 rounded-2xl border text-left transition-colors cursor-pointer ${
                            paymentType === 'fiado'
                              ? 'border-amber-500 bg-amber-50/80'
                              : 'border-slate-200 bg-white hover:bg-slate-50'
                          }`}
                        >
                          <div className="flex items-center gap-2 font-extrabold text-sm text-slate-950">
                            <Clock className="w-4 h-4 text-amber-700 shrink-0" />
                            <span>Es fiado</span>
                          </div>
                          <p className="text-xs text-slate-600 mt-1">
                            Queda anotado a nombre del cliente. Si confirmas el fiado, se descuenta del stock inmediatamente aunque el pago no esté listo.
                          </p>
                        </button>
                      </div>

                      {paymentType === 'pago_tienda' ? (
                        <div className="p-4 rounded-2xl bg-emerald-50/60 border border-emerald-200 space-y-3">
                          <div>
                            <label htmlFor="despensa-method" className="block text-xs font-bold text-slate-800 mb-1">
                              Forma de pago en tienda
                            </label>
                            <select
                              id="despensa-method"
                              value={paymentMethodNote}
                              onChange={(e) => setPaymentMethodNote(e.target.value)}
                              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-xl bg-white"
                            >
                              {PAYMENT_METHODS_STORE.map((m) => (
                                <option key={m} value={m}>
                                  {m}
                                </option>
                              ))}
                            </select>
                          </div>

                          <label className="flex items-start gap-2.5 text-xs text-slate-800 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={verifyPaymentNow}
                              onChange={(e) => setVerifyPaymentNow(e.target.checked)}
                              className="mt-0.5 rounded border-slate-300"
                            />
                            <span>
                              <strong>Verifico que el pago fue recibido:</strong> restar estas cantidades del inventario publicado al guardar.
                            </span>
                          </label>
                        </div>
                      ) : (
                        <div className="p-4 rounded-2xl bg-amber-50 border border-amber-200 space-y-2 text-xs text-amber-950">
                          <label className="flex items-start gap-2.5 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={confirmFiadoNow}
                              onChange={(e) => setConfirmFiadoNow(e.target.checked)}
                              className="mt-0.5 rounded border-amber-400"
                            />
                            <span>
                              <strong>Confirmar fiado ahora y descontar del stock inmediatamente</strong> (aunque el pago del cliente aún no esté listo).
                            </span>
                          </label>
                          {!confirmFiadoNow && (
                            <p className="text-[11px] text-amber-900">
                              Si lo dejas sin confirmar, podrás confirmarlo luego con <strong>Confirmar fiado (-Stock)</strong> o al verificar el pago.
                            </p>
                          )}
                        </div>
                      )}

                      <div>
                        <label htmlFor="despensa-notes" className="block text-xs font-bold text-slate-800 mb-1">
                          Nota opcional (fecha de abono o detalle)
                        </label>
                        <input
                          id="despensa-notes"
                          type="text"
                          maxLength={350}
                          value={saleNotes}
                          onChange={(e) => setSaleNotes(e.target.value)}
                          placeholder="Ej. Paga completo el viernes / Retiró en mostrador"
                          className="w-full px-3 py-2 text-xs border border-slate-300 rounded-xl"
                        />
                      </div>
                    </div>
                  )}

                  {wizardError && (
                    <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-900 font-semibold">
                      {wizardError}
                    </div>
                  )}
                </div>

                <footer className="px-5 py-4 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-end gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => setModalOpen(false)}
                    className="px-4 py-2.5 rounded-xl bg-white border border-slate-300 text-xs font-bold text-slate-700 cursor-pointer"
                  >
                    Cancelar
                  </button>
                  <button
                    type="submit"
                    disabled={!customerInfoReady || submittingSale}
                    className="px-5 py-2.5 aev-btn-primary text-xs font-extrabold disabled:opacity-40 cursor-pointer"
                  >
                    {submittingSale
                      ? 'Guardando...'
                      : paymentType === 'fiado'
                        ? confirmFiadoNow
                          ? 'Confirmar fiado y descontar stock'
                          : 'Guardar fiado pendiente'
                        : verifyPaymentNow
                          ? 'Verificar pago y descontar stock'
                          : 'Guardar pago por verificar'}
                  </button>
                </footer>
              </form>
            )}
          </div>
        </div>
      )}

      {/* VERIFY EXISTING SALE / FIADO MODAL */}
      {verifyTarget && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <form onSubmit={handleConfirmVerifyExisting} className="w-full max-w-md aev-card p-6 space-y-4">
            <div>
              <h3 className="font-display text-lg font-extrabold text-slate-950">
                Verificar pago de {verifyTarget.customerName}
              </h3>
              <p className="text-xs text-slate-600 mt-1">
                {verifyTarget.stockDeducted ? (
                  <>
                    El inventario ({verifyTarget.totalItemsCount} unidades) ya fue descontado al confirmar el fiado. Al guardar se marcará el pago de{' '}
                    <strong>${verifyTarget.totalUsd.toFixed(2)}</strong> como recibido.
                  </>
                ) : (
                  <>
                    Al confirmar que el cliente pagó <strong>${verifyTarget.totalUsd.toFixed(2)}</strong>, se descontarán{' '}
                    <strong>{verifyTarget.totalItemsCount} unidades</strong> de los productos en tu inventario.
                  </>
                )}
              </p>
            </div>

            <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 text-xs space-y-1">
              {verifyTarget.items.map((it) => (
                <div key={it.productId} className="flex justify-between">
                  <span>
                    {it.quantity}× {it.name}
                  </span>
                  <span className="font-mono tabular-nums">${it.subtotalUsd.toFixed(2)}</span>
                </div>
              ))}
            </div>

            <div>
              <label htmlFor="verify-method" className="block text-xs font-bold text-slate-800 mb-1">
                Método con el que pagó
              </label>
              <select
                id="verify-method"
                value={verifyMethodNote}
                onChange={(e) => setVerifyMethodNote(e.target.value)}
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-xl bg-white"
              >
                {PAYMENT_METHODS_STORE.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="verify-note" className="block text-xs font-bold text-slate-800 mb-1">
                Observación (opcional)
              </label>
              <input
                id="verify-note"
                type="text"
                maxLength={350}
                value={verifyNote}
                onChange={(e) => setVerifyNote(e.target.value)}
                placeholder="Ej. Liquidado completo en caja"
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-xl"
              />
            </div>

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setVerifyTarget(null)}
                className="px-4 py-2 rounded-xl bg-slate-100 text-xs font-bold text-slate-700 cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={busySaleId === verifyTarget.id}
                className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold cursor-pointer"
              >
                {busySaleId === verifyTarget.id
                  ? 'Verificando...'
                  : verifyTarget.stockDeducted
                    ? 'Confirmar pago recibido'
                    : 'Confirmar pago y descontar stock'}
              </button>
            </div>
          </form>
        </div>
      )}
      <DeliveryProofModal
        open={Boolean(deliveryProofTarget)}
        merchantUid={merchant.id}
        orderLabel={deliveryProofTarget ? `Fiado a domicilio #${deliveryProofTarget.id.slice(0, 8)}` : ''}
        customerName={deliveryProofTarget?.customerName || ''}
        deliveryAddress={deliveryProofTarget?.deliveryAddress || 'Entrega a domicilio'}
        onClose={() => setDeliveryProofTarget(null)}
        onConfirm={async (proof: DeliveryProofPayload) => {
          if (!deliveryProofTarget) return;
          await updateDespensaDeliveryStatus(deliveryProofTarget, 'entregado', proof);
          setFeedback({
            type: 'success',
            text: `Pedido Fiado de ${deliveryProofTarget.customerName} entregado en su casa y evidencia enviada a Administración.`,
          });
        }}
      />
    </div>
  );
};
