import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  Clock,
  ExternalLink,
  FileText,
  Landmark,
  ReceiptText,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import type { MerchantAccount, SubOrder } from '../types';

function formatUsd(value: number): string {
  const safe = Number.isFinite(value) ? value : 0;
  return `$${safe.toFixed(2)}`;
}

export interface FiscalStatusSnapshot {
  turnstileConfigured: boolean;
  turnstileHostnamesConfigured: boolean;
  seniat?: {
    portalUrl: string;
    declaracionesUrl: string;
    officialRifRestApiAvailable: boolean;
    officialDigitalEmissionEnabled: boolean;
    regulations: Array<{
      id: string;
      gazette: string;
      status: string;
      summary: string;
    }>;
  };
}

function getCanonicalStatusMeta(rawStatus?: string | null): {
  label: string;
  className: string;
  icon: React.ReactNode;
} {
  switch (rawStatus) {
    case 'verified':
      return {
        label: 'Verificado (revisión registrada)',
        className: 'bg-emerald-50 text-emerald-800 border-emerald-200',
        icon: <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />,
      };
    case 'rejected':
    case 'invalid_format':
    case 'invalid_digit':
      return {
        label: 'Rechazado / Formato inválido',
        className: 'bg-rose-50 text-rose-800 border-rose-200',
        icon: <ShieldAlert className="w-3.5 h-3.5 shrink-0" />,
      };
    case 'manual_review':
      return {
        label: 'En revisión manual',
        className: 'bg-sky-50 text-sky-800 border-sky-200',
        icon: <Clock className="w-3.5 h-3.5 shrink-0" />,
      };
    case 'unavailable':
      return {
        label: 'Consulta no disponible',
        className: 'bg-slate-100 text-slate-700 border-slate-200',
        icon: <AlertTriangle className="w-3.5 h-3.5 shrink-0" />,
      };
    case 'verified_seniat':
    case 'verified_web_records':
      return {
        label: 'Registro previo (requiere auditoría)',
        className: 'bg-amber-50 text-amber-800 border-amber-200',
        icon: <AlertTriangle className="w-3.5 h-3.5 shrink-0" />,
      };
    default:
      return {
        label: 'Pendiente de verificación manual',
        className: 'bg-amber-50 text-amber-800 border-amber-200',
        icon: <Clock className="w-3.5 h-3.5 shrink-0" />,
      };
  }
}

export const MerchantFiscalPanel: React.FC<{
  merchant: MerchantAccount;
  subOrders: SubOrder[];
}> = ({ merchant, subOrders }) => {
  const statusMeta = getCanonicalStatusMeta(merchant.fiscalStatus || merchant.seniatStatus);

  return (
    <section className="bg-white rounded-3xl border border-slate-200 p-5 sm:p-6 space-y-5 shadow-xs">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-2xl bg-slate-950 text-amber-400 flex items-center justify-center shrink-0">
            <Building2 className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-base font-extrabold text-slate-950">Datos fiscales y SENIAT</h3>
            <p className="text-xs text-slate-600 mt-0.5">
              Estado de validación fiscal del comercio y borradores internos por subpedido.
            </p>
          </div>
        </div>
        <span
          className={`inline-flex items-center gap-1.5 text-[11px] font-bold px-3 py-1.5 rounded-full border ${statusMeta.className}`}
        >
          {statusMeta.icon}
          {statusMeta.label}
        </span>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 text-xs">
        <div className="p-3 rounded-2xl bg-slate-50 border border-slate-200">
          <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
            Documento / RIF
          </p>
          <p className="font-mono font-bold text-slate-900 mt-1">
            {merchant.docType}: {merchant.docNumber || 'Sin registrar'}
          </p>
        </div>
        <div className="p-3 rounded-2xl bg-slate-50 border border-slate-200">
          <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
            Razón social
          </p>
          <p className="font-bold text-slate-900 mt-1 truncate">
            {merchant.seniatTaxpayerName || 'Pendiente de confirmación'}
          </p>
        </div>
        <div className="p-3 rounded-2xl bg-slate-50 border border-slate-200">
          <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
            Tipo de contribuyente
          </p>
          <p className="font-bold text-slate-900 mt-1 capitalize">
            {(merchant.fiscalTaxpayerType || 'sin_definir').replace('_', ' ')}
          </p>
        </div>
        <div className="p-3 rounded-2xl bg-slate-50 border border-slate-200">
          <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
            Nombre comercial
          </p>
          <p className="font-bold text-slate-900 mt-1 truncate">
            {merchant.fiscalTradeName || merchant.storeName}
          </p>
        </div>
        <div className="p-3 rounded-2xl bg-slate-50 border border-slate-200 sm:col-span-2">
          <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
            Domicilio fiscal
          </p>
          <p className="font-bold text-slate-900 mt-1">
            {merchant.fiscalAddress || merchant.address || 'Pendiente de registro'}
          </p>
        </div>
      </div>

      <div className="p-4 rounded-2xl bg-amber-50 border border-amber-200 text-xs text-amber-950 flex items-start gap-2.5">
        <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
        <div className="space-y-1">
          <p className="font-bold">
            Emisión fiscal digital aún no habilitada (sin imprenta digital autorizada configurada)
          </p>
          <p className="text-amber-900/90 leading-relaxed">
            La validación automática de formato Módulo-11 no sustituye la verificación oficial del
            SENIAT. El comercio no puede marcar su RIF como verificado por cuenta propia. Los
            resúmenes mostrados abajo son <strong>borradores internos</strong> (NO válidos como
            factura fiscal ni con número de control).
          </p>
          <a
            href="https://declaraciones.seniat.gob.ve/"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 font-bold text-amber-900 underline mt-1"
          >
            Consultar portal oficial SENIAT
            <ExternalLink className="w-3 h-3" />
          </a>
        </div>
      </div>

      <div className="space-y-2.5">
        <h4 className="text-xs font-extrabold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
          <ReceiptText className="w-3.5 h-3.5" />
          Borradores internos por subpedido ({subOrders.length})
        </h4>
        {subOrders.length === 0 ? (
          <p className="text-xs text-slate-500 py-3">
            Aún no hay subpedidos para generar borradores internos.
          </p>
        ) : (
          <div className="overflow-x-auto border border-slate-200 rounded-2xl">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-slate-600 font-bold border-b border-slate-200">
                <tr>
                  <th className="py-2.5 px-3">Subpedido</th>
                  <th className="py-2.5 px-3">Tipo de documento</th>
                  <th className="py-2.5 px-3 text-right">Productos</th>
                  <th className="py-2.5 px-3 text-right">Comisión (20%)</th>
                  <th className="py-2.5 px-3 text-right">Neto tienda (80%)</th>
                  <th className="py-2.5 px-3 text-right">Delivery (0%)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {subOrders.slice(0, 12).map((so) => (
                  <tr key={so.id} className="hover:bg-slate-50/70">
                    <td className="py-2.5 px-3 font-mono font-bold text-slate-900">
                      #{so.id.slice(0, 8)}
                    </td>
                    <td className="py-2.5 px-3">
                      <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 text-slate-700 border border-slate-200">
                        Borrador · NO fiscal
                      </span>
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono">
                      {formatUsd(so.productsSubtotalUsd)}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono text-slate-600">
                      {formatUsd(so.alExpressCommissionUsd)}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono font-bold text-emerald-700">
                      {formatUsd(so.storeNetProductsUsd)}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono text-slate-600">
                      {formatUsd(so.deliveryCostUsd)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
};

export const AdminFiscalPanel: React.FC<{
  merchants: MerchantAccount[];
  apiBaseUrl?: string;
}> = ({ merchants, apiBaseUrl = '' }) => {
  const [status, setStatus] = useState<FiscalStatusSnapshot | null>(null);
  const [filter, setFilter] = useState<'all' | 'pending' | 'verified' | 'rejected'>('all');

  useEffect(() => {
    let active = true;
    fetch(`${apiBaseUrl}/api/fiscal/status`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (active && data) setStatus(data as FiscalStatusSnapshot);
      })
      .catch(() => {
        // leave null — UI displays honestly that backend status could not be loaded
      });
    return () => {
      active = false;
    };
  }, [apiBaseUrl]);

  const filtered = merchants.filter((m) => {
    const st = m.fiscalStatus || m.seniatStatus || 'pending';
    if (filter === 'all') return true;
    if (filter === 'verified') return st === 'verified';
    if (filter === 'rejected') {
      return st === 'rejected' || st === 'invalid_format' || st === 'invalid_digit';
    }
    return st !== 'verified' && st !== 'rejected' && st !== 'invalid_format' && st !== 'invalid_digit';
  });

  const pendingCount = merchants.filter((m) => {
    const st = m.fiscalStatus || m.seniatStatus || 'pending';
    return st !== 'verified' && st !== 'rejected' && st !== 'invalid_format' && st !== 'invalid_digit';
  }).length;

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="bg-white rounded-3xl border border-slate-200 p-4 space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
              Cloudflare Turnstile
            </span>
            <ShieldCheck
              className={`w-4 h-4 ${
                status?.turnstileConfigured && status?.turnstileHostnamesConfigured
                  ? 'text-emerald-600'
                  : 'text-amber-600'
              }`}
            />
          </div>
          <p className="text-sm font-extrabold text-slate-950">
            {status === null
              ? 'Estado no consultado'
              : status.turnstileConfigured && status.turnstileHostnamesConfigured
                ? 'Configurado en servidor'
                : 'Configuración incompleta'}
          </p>
          <p className="text-[11px] text-slate-600">
            Site Key activa: <span className="font-mono">0x4AAAAAAG2iseUbkhi2g8ma</span>. Secreto y{' '}
            <span className="font-mono">TURNSTILE_HOSTNAMES</span> se gestionan solo en Render.
          </p>
        </div>

        <div className="bg-white rounded-3xl border border-slate-200 p-4 space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
              Consulta RIF SENIAT
            </span>
            <Clock className="w-4 h-4 text-amber-600" />
          </div>
          <p className="text-sm font-extrabold text-slate-950">Revisión manual oficial</p>
          <p className="text-[11px] text-slate-600">
            Sin API REST pública oficial del SENIAT. Solo validación local Módulo-11 + verificación
            manual en{' '}
            <a
              href="https://declaraciones.seniat.gob.ve/"
              target="_blank"
              rel="noopener noreferrer"
              className="underline font-semibold"
            >
              declaraciones.seniat.gob.ve
            </a>
            .
          </p>
        </div>

        <div className="bg-white rounded-3xl border border-slate-200 p-4 space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
              Facturación digital
            </span>
            <Landmark className="w-4 h-4 text-rose-600" />
          </div>
          <p className="text-sm font-extrabold text-slate-950">Bloqueada (sin imprenta)</p>
          <p className="text-[11px] text-slate-600">
            No se emiten facturas fiscales legales hasta definir RIF/razón social, impuestos y
            contratar una imprenta digital autorizada (SNAT/2024/000102 y SNAT/2026/00093).
          </p>
        </div>
      </div>

      <div className="bg-white rounded-3xl border border-slate-200 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-extrabold text-slate-950">
              Cola fiscal de comercios ({pendingCount} pendientes)
            </h3>
            <p className="text-xs text-slate-600">
              Las verificaciones de formato NO equivalen a aprobación fiscal. Los registros antiguos
              marcados con endpoint XML legado requieren auditoría.
            </p>
          </div>
          <div className="flex gap-1.5 flex-wrap">
            {(
              [
                ['all', 'Todos'],
                ['pending', 'Pendientes'],
                ['verified', 'Verificados'],
                ['rejected', 'Rechazados'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setFilter(id)}
                className={`px-3 py-1.5 rounded-full text-xs font-bold cursor-pointer border transition ${
                  filter === id
                    ? 'bg-slate-950 text-white border-slate-950'
                    : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="overflow-x-auto border border-slate-200 rounded-2xl">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-slate-600 font-bold border-b border-slate-200">
              <tr>
                <th className="py-2.5 px-3">Comercio</th>
                <th className="py-2.5 px-3">Documento</th>
                <th className="py-2.5 px-3">Razón social</th>
                <th className="py-2.5 px-3">Estado fiscal</th>
                <th className="py-2.5 px-3">Fuente</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-6 text-center text-slate-500">
                    No hay comercios en este filtro.
                  </td>
                </tr>
              ) : (
                filtered.map((m) => {
                  const meta = getCanonicalStatusMeta(m.fiscalStatus || m.seniatStatus);
                  return (
                    <tr key={m.id} className="hover:bg-slate-50/70">
                      <td className="py-2.5 px-3 font-bold text-slate-900">{m.storeName}</td>
                      <td className="py-2.5 px-3 font-mono text-slate-800">
                        {m.docType}: {m.docNumber}
                      </td>
                      <td className="py-2.5 px-3 text-slate-700">
                        {m.seniatTaxpayerName || '—'}
                      </td>
                      <td className="py-2.5 px-3">
                        <span
                          className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-bold border ${meta.className}`}
                        >
                          {meta.icon}
                          {meta.label}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 font-mono text-[11px] text-slate-600">
                        {m.fiscalSource || m.seniatStatus || 'pendiente'}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {status?.seniat?.regulations && (
        <div className="bg-white rounded-3xl border border-slate-200 p-5 space-y-3">
          <h4 className="text-sm font-extrabold text-slate-950">
            Referencia normativa SENIAT verificada
          </h4>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
            {status.seniat.regulations.map((reg) => (
              <div key={reg.id} className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200 space-y-1">
                <p className="font-mono font-extrabold text-slate-900">{reg.id}</p>
                <p className="text-[10px] font-bold text-slate-500">{reg.gazette}</p>
                <p className="text-slate-700 leading-relaxed">{reg.summary}</p>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};

export const BuyerInvoicesPanel: React.FC<{
  subOrders: SubOrder[];
}> = ({ subOrders }) => {
  return (
    <section className="bg-white rounded-3xl border border-slate-200 p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <div className="w-9 h-9 rounded-2xl bg-slate-950 text-amber-400 flex items-center justify-center shrink-0">
            <FileText className="w-4 h-4" />
          </div>
          <div>
            <h3 className="text-base font-extrabold text-slate-950">Mis facturas</h3>
            <p className="text-xs text-slate-600">
              Separado por comercio emisor. Cada tienda es independiente (no se mezclan comercios).
            </p>
          </div>
        </div>
        <span className="inline-flex items-center gap-1.5 text-[11px] font-bold px-3 py-1 rounded-full bg-amber-50 text-amber-900 border border-amber-200">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
          Solo comprobantes internos disponibles
        </span>
      </div>

      <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200 text-[11px] text-slate-700">
        Actualmente la emisión de facturas fiscales digitales del SENIAT está pendiente de
        configuración tributaria e imprenta digital autorizada. Ningún documento listado aquí es una
        factura fiscal ni posee número de control.
      </div>

      {subOrders.length === 0 ? (
        <p className="text-xs text-slate-500 py-4 text-center">
          Todavía no tienes subpedidos con comprobantes internos.
        </p>
      ) : (
        <div className="space-y-3">
          {subOrders.map((so) => (
            <div
              key={so.id}
              className="p-4 rounded-2xl border border-slate-200 bg-white flex flex-wrap items-center justify-between gap-3 text-xs"
            >
              <div className="space-y-1 min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-extrabold text-slate-900 truncate">{so.storeName}</span>
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 text-slate-700 border border-slate-200">
                    Borrador / Comprobante interno (NO fiscal)
                  </span>
                </div>
                <p className="text-[11px] text-slate-500 font-mono">
                  Subpedido #{so.id.slice(0, 8)} · Estado: {so.status}
                </p>
              </div>
              <div className="text-right font-mono shrink-0">
                <p className="font-extrabold text-slate-950">
                  {formatUsd(so.totalChargeUsd)}
                </p>
                <p className="text-[10px] text-slate-500">
                  Productos {formatUsd(so.productsSubtotalUsd)} · Delivery {formatUsd(so.deliveryCostUsd)}
                </p>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
};
