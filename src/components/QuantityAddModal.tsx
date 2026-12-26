import React, { useEffect, useMemo, useState } from 'react';
import { AlertCircle, CheckCircle2, Loader2, Minus, Plus, ShoppingCart, X } from 'lucide-react';
import type { Product } from '../types';
import { calculateCartItemEffectivePricing } from '../lib/commission';

export interface QuantityAddModalProps {
  open: boolean;
  product: Product | null;
  storeName: string;
  unitPriceUsd: number;
  exchangeRate: number;
  existingQtyInCart: number;
  onCancel: () => void;
  onConfirm: (product: Product, quantity: number) => Promise<{ ok: boolean; error?: string }>;
}

const round2 = (n: number) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

export function parseStrictPositiveInt(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const n = Number(trimmed);
  if (!Number.isSafeInteger(n) || n < 1 || n > 9999) return null;
  return n;
}

export const QuantityAddModal: React.FC<QuantityAddModalProps> = ({
  open,
  product,
  storeName,
  unitPriceUsd,
  exchangeRate,
  existingQtyInCart,
  onCancel,
  onConfirm,
}) => {
  const [rawInput, setRawInput] = useState('1');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  // Reset quantity to 1 every time the modal opens for a product
  useEffect(() => {
    if (open && product) {
      setRawInput('1');
      setErrorMsg('');
      setSubmitting(false);
    }
  }, [open, product?.id]);

  const liveStock = Math.max(0, Math.floor(Number(product?.stock ?? 0)));
  const isAvailable = Boolean(product && product.available && liveStock > 0);
  const remainingAllowed = Math.max(0, liveStock - Math.max(0, Math.floor(existingQtyInCart)));

  const parsedQty = useMemo(() => parseStrictPositiveInt(rawInput), [rawInput]);
  const effectiveQty = parsedQty ?? 0;

  const pricing = useMemo(() => {
    if (!product || effectiveQty <= 0) {
      return {
        effectiveUnitPriceUsd: unitPriceUsd,
        lineTotalUsd: 0,
        discountApplied: false,
      };
    }
    const calc = calculateCartItemEffectivePricing({
      unitPriceUsd,
      quantity: existingQtyInCart + effectiveQty,
      bulkDiscountMinQty: product.bulkDiscountMinQty ?? null,
      bulkDiscountPercent: product.bulkDiscountPercent ?? null,
    });
    return {
      effectiveUnitPriceUsd: calc.effectiveUnitPriceUsd,
      lineTotalUsd: round2(calc.effectiveUnitPriceUsd * effectiveQty),
      discountApplied: calc.discountAppliedPercent > 0,
    };
  }, [product, unitPriceUsd, effectiveQty, existingQtyInCart]);

  if (!open || !product) return null;

  const lineTotalVes = exchangeRate > 0 ? round2(pricing.lineTotalUsd * exchangeRate) : 0;

  const stockChangedToZero = !isAvailable || remainingAllowed <= 0;
  const exceedsStock = parsedQty !== null && parsedQty > remainingAllowed;
  const isValid = isAvailable && parsedQty !== null && parsedQty >= 1 && !exceedsStock && unitPriceUsd > 0;

  const handleDecrease = () => {
    setErrorMsg('');
    const cur = parsedQty ?? 1;
    const next = Math.max(1, cur - 1);
    setRawInput(String(next));
  };

  const handleIncrease = () => {
    setErrorMsg('');
    if (remainingAllowed <= 0) return;
    const cur = parsedQty ?? 0;
    const next = Math.min(remainingAllowed, Math.max(1, cur + 1));
    setRawInput(String(next));
  };

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = e.target.value;
    setErrorMsg('');
    // Allow temporary empty input while typing, digits only (blocks negatives, decimals, letters)
    if (val === '' || /^\d{1,4}$/.test(val)) {
      setRawInput(val);
    }
  };

  const handleConfirmClick = async () => {
    setErrorMsg('');
    if (stockChangedToZero) {
      setErrorMsg(
        liveStock <= 0 || !product.available
          ? 'El producto ya no tiene inventario disponible.'
          : `Ya tienes ${existingQtyInCart} de ${liveStock} unidad(es) en tu carrito.`
      );
      return;
    }
    const qty = parseStrictPositiveInt(rawInput);
    if (qty === null) {
      setErrorMsg('Ingresa un número entero positivo (mínimo 1).');
      return;
    }
    if (qty > remainingAllowed) {
      setErrorMsg(
        `Solo puedes agregar hasta ${remainingAllowed} unidad(es) adicional(es) (inventario total: ${liveStock}).`
      );
      return;
    }

    setSubmitting(true);
    try {
      const res = await onConfirm(product, qty);
      if (!res.ok) {
        setErrorMsg(res.error || 'No se pudo verificar el inventario disponible.');
        setSubmitting(false);
        return;
      }
      setSubmitting(false);
      onCancel();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Error verificando disponibilidad.');
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="qty-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget && !submitting) onCancel();
      }}
    >
      <div className="w-full max-w-md rounded-2xl bg-white border border-slate-200 shadow-2xl overflow-hidden animate-in fade-in zoom-in-95 duration-150">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-100 bg-slate-50/70">
          <div>
            <h2 id="qty-modal-title" className="text-lg font-extrabold text-slate-900">
              ¿Cuánto vas a querer?
            </h2>
            <p className="text-xs text-slate-500 mt-0.5 truncate max-w-[280px]">{storeName}</p>
          </div>
          <button
            type="button"
            onClick={onCancel}
            disabled={submitting}
            aria-label="Cerrar"
            className="p-1.5 rounded-xl text-slate-500 hover:bg-slate-200/70 transition cursor-pointer disabled:opacity-40"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-4">
          <div className="flex gap-3.5 items-center">
            <div className="w-20 h-20 rounded-xl bg-slate-100 border border-slate-200 overflow-hidden shrink-0">
              {product.imageUrl ? (
                <img
                  src={product.imageUrl}
                  alt={product.name}
                  className="w-full h-full object-cover"
                />
              ) : (
                <div className="w-full h-full flex items-center justify-center text-xs text-slate-400">
                  Sin foto
                </div>
              )}
            </div>
            <div className="min-w-0 flex-1 space-y-1">
              <p className="text-sm font-bold text-slate-900 line-clamp-2">{product.name}</p>
              <p className="text-xs text-slate-600">
                Precio unitario:{' '}
                <strong className="text-slate-900">${pricing.effectiveUnitPriceUsd.toFixed(2)}</strong>
                {pricing.discountApplied && (
                  <span className="ml-1.5 inline-flex items-center px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 text-[10px] font-bold">
                    Mayorista
                  </span>
                )}
              </p>
              <p className="text-xs text-slate-500">
                Disponible:{' '}
                <strong className={liveStock > 0 && product.available ? 'text-emerald-700' : 'text-rose-700'}>
                  {liveStock > 0 && product.available ? `${liveStock} und.` : 'Agotado'}
                </strong>
                {existingQtyInCart > 0 && (
                  <span className="ml-1.5 text-slate-500">
                    ({existingQtyInCart} ya en carrito)
                  </span>
                )}
              </p>
            </div>
          </div>

          {/* Quantity selector */}
          <div className="rounded-xl bg-slate-50 border border-slate-200 p-3.5 space-y-3">
            <div className="flex items-center justify-between gap-3">
              <span className="text-xs font-bold text-slate-700 uppercase tracking-wide">
                Cantidad
              </span>
              <div className="inline-flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleDecrease}
                  disabled={submitting || stockChangedToZero || (parsedQty !== null && parsedQty <= 1)}
                  aria-label="Disminuir cantidad"
                  className="w-9 h-9 rounded-xl bg-white border border-slate-300 text-slate-800 flex items-center justify-center hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                >
                  <Minus className="w-4 h-4" />
                </button>
                <input
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  value={rawInput}
                  onChange={handleInputChange}
                  disabled={submitting || stockChangedToZero}
                  aria-label="Cantidad de unidades"
                  className="w-16 h-9 rounded-xl border border-slate-300 bg-white text-center text-sm font-extrabold text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500/40 focus:border-emerald-500 disabled:bg-slate-100"
                />
                <button
                  type="button"
                  onClick={handleIncrease}
                  disabled={submitting || stockChangedToZero || (parsedQty !== null && parsedQty >= remainingAllowed)}
                  aria-label="Aumentar cantidad"
                  className="w-9 h-9 rounded-xl bg-white border border-slate-300 text-slate-800 flex items-center justify-center hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="flex items-center justify-between pt-2.5 border-t border-slate-200/80">
              <span className="text-xs font-semibold text-slate-600">Subtotal</span>
              <div className="text-right">
                <p className="text-base font-extrabold text-slate-900">
                  ${pricing.lineTotalUsd.toFixed(2)}
                </p>
                {lineTotalVes > 0 && (
                  <p className="text-[11px] text-slate-500">
                    ≈ Bs. {lineTotalVes.toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                  </p>
                )}
              </div>
            </div>
          </div>

          {stockChangedToZero && !errorMsg && (
            <div className="flex items-start gap-2 rounded-xl bg-rose-50 border border-rose-200 px-3 py-2.5 text-xs text-rose-800">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                {liveStock <= 0 || !product.available
                  ? 'Este producto se quedó sin inventario disponible.'
                  : `Ya alcanzaste el inventario máximo (${liveStock} und.) en tu carrito.`}
              </span>
            </div>
          )}

          {exceedsStock && !stockChangedToZero && !errorMsg && (
            <div className="flex items-start gap-2 rounded-xl bg-amber-50 border border-amber-200 px-3 py-2.5 text-xs text-amber-800">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                La cantidad supera el inventario disponible. Máximo adicional permitido: <strong>{remainingAllowed}</strong>.
              </span>
            </div>
          )}

          {errorMsg && (
            <div className="flex items-start gap-2 rounded-xl bg-rose-50 border border-rose-200 px-3 py-2.5 text-xs text-rose-800">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          <p className="text-[11px] text-slate-500 flex items-center gap-1.5">
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
            El inventario se verifica al confirmar y solo se descuenta al completar tu pedido.
          </p>
        </div>

        {/* Footer */}
        <div className="flex items-center gap-2.5 px-5 py-3.5 border-t border-slate-100 bg-slate-50/70">
          <button
            type="button"
            onClick={onCancel}
            disabled={submitting}
            className="flex-1 py-2.5 rounded-xl border border-slate-300 bg-white text-slate-700 text-xs font-bold hover:bg-slate-100 transition cursor-pointer disabled:opacity-40"
          >
            Cancelar
          </button>
          <button
            type="button"
            onClick={handleConfirmClick}
            disabled={submitting || !isValid || stockChangedToZero}
            className="flex-1 py-2.5 rounded-xl aev-btn-primary text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
          >
            {submitting ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                Verificando...
              </>
            ) : (
              <>
                <ShoppingCart className="w-4 h-4" />
                Añadir al carrito
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
};
