import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  Clock,
  FileText,
  History,
  Landmark,
  ReceiptText,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import type { DocType, MerchantAccount, SubOrder } from '../types';
import {
  fetchMerchantFiscalHistory,
  resubmitMerchantRif,
  submitAdminRifReview,
  type FiscalAuditHistoryItem,
} from '../lib/api';

function formatUsd(value: number): string {
  const safe = Number.isFinite(value) ? value : 0;
  return `$${safe.toFixed(2)}`;
}

export interface FiscalStatusSnapshot {
  environment?: 'production' | 'development';
  turnstileConfigured: boolean;
  turnstileHostnamesConfigured: boolean;
  turnstileHostnamesCount?: number;
  turnstileHostnamesSeparator?: string;
  turnstileReady?: boolean;
  identityHmacConfigured?: boolean;
  firebaseAdminConfigured?: boolean;
  firebaseAdminCredentialSource?: string;
  firebaseAdminErrorCode?: string | null;
  firebaseProjectMatched?: boolean;
  firestoreDatabaseConfigured?: boolean;
  globalTurnstileReplayBacked?: boolean;
  registrationReady?: boolean;
  backendConfigComplete?: boolean;
  fiscalIntegrationAvailable?: boolean;
  fiscalManualReviewAvailable?: boolean;
  missingComponents?: string[];
  automatedSeniatLookupEnabled?: boolean;
  manualAdminRifReviewOnly?: boolean;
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
        label: 'Verificado por administración',
        className: 'bg-emerald-50 text-emerald-800 border-emerald-200',
        icon: <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />,
      };
    case 'rejected':
    case 'invalid_format':
    case 'invalid_digit':
      return {
        label: 'Rechazado',
        className: 'bg-rose-50 text-rose-800 border-rose-200',
        icon: <ShieldAlert className="w-3.5 h-3.5 shrink-0" />,
      };
    case 'correction_required':
      return {
        label: 'Requiere corrección',
        className: 'bg-orange-50 text-orange-900 border-orange-200',
        icon: <AlertTriangle className="w-3.5 h-3.5 shrink-0" />,
      };
    case 'manual_review':
      return {
        label: 'En revisión administrativa',
        className: 'bg-sky-50 text-sky-800 border-sky-200',
        icon: <Clock className="w-3.5 h-3.5 shrink-0" />,
      };
    case 'verified_seniat':
    case 'verified_web_records':
      return {
        label: 'Pendiente de revisión',
        className: 'bg-amber-50 text-amber-800 border-amber-200',
        icon: <AlertTriangle className="w-3.5 h-3.5 shrink-0" />,
      };
    default:
      return {
        label: 'Pendiente de revisión',
        className: 'bg-amber-50 text-amber-800 border-amber-200',
        icon: <Clock className="w-3.5 h-3.5 shrink-0" />,
      };
  }
}

export const MerchantFiscalPanel: React.FC<{
  merchant: MerchantAccount;
  subOrders: SubOrder[];
}> = ({ merchant, subOrders }) => {
  const effectiveStatus = merchant.fiscalStatus || merchant.seniatStatus || 'pending';
  const statusMeta = getCanonicalStatusMeta(effectiveStatus);
  const [newDocType, setNewDocType] = useState<DocType>(
    merchant.docType === 'CEDULA' ? 'CEDULA' : 'RIF'
  );
  const [newDocNumber, setNewDocNumber] = useState(merchant.docNumber || '');
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const canResubmit =
    effectiveStatus === 'correction_required' ||
    effectiveStatus === 'rejected';

  const handleResubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    setSubmitting(true);
    try {
      const res = await resubmitMerchantRif({
        docType: newDocType,
        docNumber: newDocNumber,
      });
      setFeedback({
        kind: 'ok',
        text: `Documento ${res.normalized} enviado nuevamente. Estado reiniciado a pendiente de revisión administrativa.`,
      });
    } catch (err) {
      setFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : 'No se pudo actualizar el documento.',
      });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section className="bg-white rounded-3xl border border-slate-200 p-5 sm:p-6 space-y-5 shadow-xs">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-2xl bg-slate-950 text-amber-400 flex items-center justify-center shrink-0">
            <Building2 className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-base font-extrabold text-slate-950">Estado de verificación del RIF</h3>
            <p className="text-xs text-slate-600 mt-0.5">
              La verificación del RIF es exclusivamente manual por el equipo administrativo de AlExpressVE.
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

      {effectiveStatus === 'verified' && (
        <div className="p-4 rounded-2xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-950 flex items-center gap-2.5">
          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
          <p className="font-bold">RIF revisado y aprobado por el equipo de AlExpressVE.</p>
        </div>
      )}

      {effectiveStatus === 'rejected' && (
        <div className="p-4 rounded-2xl bg-rose-50 border border-rose-200 text-xs text-rose-950 space-y-1">
          <p className="font-bold">Revisión rechazada por administración</p>
          <p>{merchant.fiscalMessage || 'Revisa tus datos fiscales y vuelve a enviar la información.'}</p>
        </div>
      )}

      {effectiveStatus === 'correction_required' && (
        <div className="p-4 rounded-2xl bg-orange-50 border border-orange-200 text-xs text-orange-950 space-y-1">
          <p className="font-bold">Corrección solicitada por administración</p>
          <p>{merchant.fiscalMessage || 'Actualiza tu documento fiscal y reenvíalo para revisión.'}</p>
        </div>
      )}

      {effectiveStatus !== 'verified' &&
        effectiveStatus !== 'rejected' &&
        effectiveStatus !== 'correction_required' && (
          <div className="p-4 rounded-2xl bg-amber-50 border border-amber-200 text-xs text-amber-950 flex items-start gap-2.5">
            <Clock className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
            <p className="leading-relaxed">
              Tu RIF está pendiente de revisión administrativa. Nuestro equipo verificará manualmente la
              información antes de habilitar las funciones que requieran esta validación.
            </p>
          </div>
        )}

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 text-xs">
        <div className="p-3 rounded-2xl bg-slate-50 border border-slate-200">
          <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
            Documento / RIF
          </p>
          <p className="font-mono font-bold text-slate-900 mt-1">
            {merchant.docType}: {merchant.docNumber || 'Sin registrar'}
          </p>
        </div>
        {merchant.representativeCedula && (
          <div className="p-3 rounded-2xl bg-slate-50 border border-slate-200">
            <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
              Cédula representante
            </p>
            <p className="font-mono font-bold text-slate-900 mt-1">{merchant.representativeCedula}</p>
          </div>
        )}
        <div className="p-3 rounded-2xl bg-slate-50 border border-slate-200">
          <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
            Razón social
          </p>
          <p className="font-bold text-slate-900 mt-1 truncate">
            {merchant.seniatTaxpayerName || merchant.storeName}
          </p>
        </div>
        <div className="p-3 rounded-2xl bg-slate-50 border border-slate-200 sm:col-span-2">
          <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
            Domicilio declarado
          </p>
          <p className="font-bold text-slate-900 mt-1">
            {merchant.fiscalAddress || merchant.address || 'Pendiente de registro'}
          </p>
        </div>
      </div>

      {canResubmit && (
        <form onSubmit={handleResubmit} className="p-4 rounded-2xl bg-slate-50 border border-slate-200 space-y-3">
          <p className="text-xs font-extrabold text-slate-900">
            Corregir y reenviar documento para revisión
          </p>
          <p className="text-[11px] text-slate-600">
            Al guardar un cambio, el estado volverá automáticamente a <strong>Pendiente de revisión</strong>.
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <select
              value={newDocType}
              onChange={(e) => setNewDocType(e.target.value as DocType)}
              className="px-3 py-2 text-xs bg-white border border-slate-300 rounded-xl"
            >
              <option value="RIF">RIF</option>
              <option value="CEDULA">Cédula</option>
            </select>
            <input
              type="text"
              required
              value={newDocNumber}
              onChange={(e) => setNewDocNumber(e.target.value.toUpperCase())}
              placeholder={newDocType === 'RIF' ? 'J-12345678-9' : 'V-12345678'}
              className="px-3 py-2 text-xs font-mono uppercase bg-white border border-slate-300 rounded-xl"
            />
            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-2 text-xs font-bold bg-slate-950 text-white rounded-xl hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
            >
              {submitting ? 'Enviando...' : 'Reenviar para revisión'}
            </button>
          </div>
          {feedback && (
            <p className={`text-xs font-semibold ${feedback.kind === 'ok' ? 'text-emerald-700' : 'text-rose-700'}`}>
              {feedback.text}
            </p>
          )}
        </form>
      )}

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
  const [filter, setFilter] = useState<'pending' | 'all' | 'verified' | 'rejected' | 'correction_required'>('pending');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [reference, setReference] = useState('');
  const [notes, setNotes] = useState('');
  const [manualConfirmed, setManualConfirmed] = useState(false);
  const [actionLoading, setActionLoading] = useState(false);
  const [actionFeedback, setActionFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [historyEntries, setHistoryEntries] = useState<FiscalAuditHistoryItem[]>([]);
  const [historyError, setHistoryError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    fetch(`${apiBaseUrl}/api/fiscal/status`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (active && data) setStatus(data as FiscalStatusSnapshot);
      })
      .catch(() => {
        // leave null
      });
    return () => {
      active = false;
    };
  }, [apiBaseUrl]);

  const selectedMerchant = merchants.find((m) => m.id === selectedId) || null;

  useEffect(() => {
    if (!selectedMerchant) {
      setHistoryEntries([]);
      setHistoryError(null);
      return;
    }
    let active = true;
    setHistoryError(null);
    fetchMerchantFiscalHistory(selectedMerchant.id)
      .then((res) => {
        if (active) setHistoryEntries(res.entries || []);
      })
      .catch((err) => {
        if (active) {
          setHistoryEntries([]);
          setHistoryError(
            err instanceof Error ? err.message : 'Historial no disponible.'
          );
        }
      });
    return () => {
      active = false;
    };
  }, [selectedMerchant?.id]);

  const runAction = async (
    action: 'approve' | 'reject' | 'request_correction' | 'mark_manual_review'
  ) => {
    if (!selectedMerchant) return;
    setActionFeedback(null);
    if (selectedMerchant.docType !== 'RIF') {
      setActionFeedback({
        kind: 'err',
        text:
          selectedMerchant.docType === 'CEDULA'
            ? 'Este flujo es exclusivo para comercios registrados con RIF. Las cuentas con Cédula se revisan en la sección de verificación de identidad.'
            : 'Este comercio tiene un tipo de documento ausente o no reconocido. Corrige el registro antes de ejecutar una revisión fiscal de RIF.',
      });
      return;
    }
    if (action === 'approve') {
      if (!manualConfirmed) {
        setActionFeedback({
          kind: 'err',
          text: 'Debes confirmar que revisaste manualmente la documentación antes de aprobar.',
        });
        return;
      }
      if (reference.trim().length < 4) {
        setActionFeedback({
          kind: 'err',
          text: 'Introduce una referencia o evidencia de la revisión (mínimo 4 caracteres).',
        });
        return;
      }
    }
    if ((action === 'reject' || action === 'request_correction') && notes.trim().length < 5) {
      setActionFeedback({
        kind: 'err',
        text: 'Introduce el motivo o instrucción para el comercio (mínimo 5 caracteres).',
      });
      return;
    }

    setActionLoading(true);
    try {
      const res = await submitAdminRifReview({
        merchantUid: selectedMerchant.id,
        rifNormalized: selectedMerchant.docNumber,
        docType: selectedMerchant.docType,
        action,
        manualReviewConfirmed: manualConfirmed,
        reference: reference.trim(),
        evidenceSummary: reference.trim(),
        notes: notes.trim(),
      });
      setActionFeedback({
        kind: 'ok',
        text: `Revisión guardada en auditoría (${res.auditId.slice(0, 8)}). Nuevo estado: ${res.newStatus}.`,
      });
      setReference('');
      setNotes('');
      setManualConfirmed(false);
      fetchMerchantFiscalHistory(selectedMerchant.id)
        .then((h) => setHistoryEntries(h.entries || []))
        .catch(() => undefined);
    } catch (err) {
      setActionFeedback({
        kind: 'err',
        text:
          err instanceof Error
            ? err.message
            : 'No se pudo persistir la revisión manual en el backend.',
      });
    } finally {
      setActionLoading(false);
    }
  };

  const filtered = merchants.filter((m) => {
    const st = m.fiscalStatus || m.seniatStatus || 'pending';
    if (filter === 'all') return true;
    if (filter === 'verified') return st === 'verified';
    if (filter === 'rejected') return st === 'rejected' || st === 'invalid_format' || st === 'invalid_digit';
    if (filter === 'correction_required') return st === 'correction_required';
    return (
      st !== 'verified' &&
      st !== 'rejected' &&
      st !== 'invalid_format' &&
      st !== 'invalid_digit' &&
      st !== 'correction_required'
    );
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
            Site Key activa: <span className="font-mono">0x4AAAAAAG2iseUbkhi2g8ma</span>.
            {typeof status?.turnstileHostnamesCount === 'number'
              ? ` Hostnames autorizados: ${status.turnstileHostnamesCount}.`
              : ''}
            {status?.missingComponents && status.missingComponents.length > 0
              ? ` Pendiente: ${status.missingComponents.join(', ')}.`
              : ''}
          </p>
        </div>

        <div className="bg-white rounded-3xl border border-slate-200 p-4 space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
              Verificación manual de RIF
            </span>
            <Clock className="w-4 h-4 text-amber-600" />
          </div>
          <p className="text-sm font-extrabold text-slate-950">100% manual por administración</p>
          <p className="text-[11px] text-slate-600">
            No existen consultas automáticas al SENIAT. Todo cambio de estado se audita en{' '}
            <span className="font-mono">auditoria_fiscal_rif</span>.
          </p>
        </div>

        <div className="bg-white rounded-3xl border border-slate-200 p-4 space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
              Facturación digital
            </span>
            <Landmark className="w-4 h-4 text-rose-600" />
          </div>
          <p className="text-sm font-extrabold text-slate-950">Deshabilitada (sin imprenta)</p>
          <p className="text-[11px] text-slate-600">
            No se emiten facturas fiscales legales hasta configurar una imprenta digital autorizada.
          </p>
        </div>
      </div>

      <div className="bg-white rounded-3xl border border-slate-200 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-extrabold text-slate-950">
              Verificación manual de RIF ({pendingCount} pendientes)
            </h3>
            <p className="text-xs text-slate-600">
              Selecciona un comercio para revisar su RIF, evidencia, historial y registrar la decisión administrativa.
            </p>
          </div>
          <div className="flex gap-1.5 flex-wrap">
            {(
              [
                ['pending', 'Pendientes'],
                ['correction_required', 'Corrección'],
                ['verified', 'Verificados'],
                ['rejected', 'Rechazados'],
                ['all', 'Todos'],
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
                <th className="py-2.5 px-3">Comercio / Titular</th>
                <th className="py-2.5 px-3">RIF declarado</th>
                <th className="py-2.5 px-3">UID</th>
                <th className="py-2.5 px-3">Registro</th>
                <th className="py-2.5 px-3">Estado</th>
                <th className="py-2.5 px-3 text-right">Acción</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-6 text-center text-slate-500">
                    No hay comercios en este filtro.
                  </td>
                </tr>
              ) : (
                filtered.map((m) => {
                  const meta = getCanonicalStatusMeta(m.fiscalStatus || m.seniatStatus);
                  const isSelected = selectedId === m.id;
                  return (
                    <tr
                      key={m.id}
                      className={isSelected ? 'bg-amber-50/60' : 'hover:bg-slate-50/70'}
                    >
                      <td className="py-2.5 px-3">
                        <p className="font-bold text-slate-900">{m.storeName}</p>
                        <p className="text-[11px] text-slate-500">
                          {m.seniatTaxpayerName || m.sellerName}
                        </p>
                      </td>
                      <td className="py-2.5 px-3 font-mono text-slate-800">
                        {m.docType}: {m.docNumber}
                        {m.representativeCedula && (
                          <p className="text-[10px] text-slate-500">
                            Rep: {m.representativeCedula}
                          </p>
                        )}
                      </td>
                      <td className="py-2.5 px-3 font-mono text-[11px] text-slate-500">
                        {m.id.slice(0, 12)}
                      </td>
                      <td className="py-2.5 px-3 text-[11px] text-slate-600">
                        {m.createdAt ? new Date(m.createdAt).toLocaleDateString('es-VE') : '—'}
                      </td>
                      <td className="py-2.5 px-3">
                        <span
                          className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-bold border ${meta.className}`}
                        >
                          {meta.icon}
                          {meta.label}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-right">
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedId(m.id);
                            setActionFeedback(null);
                            setManualConfirmed(false);
                          }}
                          className="px-3 py-1 rounded-lg text-[11px] font-bold bg-slate-950 text-white hover:bg-slate-800 cursor-pointer"
                        >
                          {isSelected ? 'Revisando' : 'Revisar'}
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {selectedMerchant && (
          <div className="p-5 rounded-2xl bg-slate-50 border border-slate-200 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h4 className="text-sm font-extrabold text-slate-950">
                  Revisión manual: {selectedMerchant.storeName}
                </h4>
                <p className="text-xs text-slate-600 font-mono">
                  UID: {selectedMerchant.id} · {selectedMerchant.docType}: {selectedMerchant.docNumber}
                  {selectedMerchant.representativeCedula
                    ? ` · Rep: ${selectedMerchant.representativeCedula}`
                    : ''}
                </p>
                {selectedMerchant.fiscalReference && (
                  <p className="text-[11px] text-slate-600 mt-1">
                    Evidencia registrada: <strong>{selectedMerchant.fiscalReference}</strong>
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={() => setSelectedId(null)}
                className="text-xs font-bold text-slate-500 hover:text-slate-900 cursor-pointer"
              >
                Cerrar
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
              <div>
                <label className="block font-bold text-slate-800 mb-1">
                  Referencia o evidencia de revisión (obligatoria para aprobar)
                </label>
                <input
                  type="text"
                  value={reference}
                  onChange={(e) => setReference(e.target.value)}
                  placeholder="Ej: ACTA-REV-2026-0042 / comprobante recibido"
                  className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-800 mb-1">
                  Motivo / instrucción al comercio (obligatorio para rechazar o pedir corrección)
                </label>
                <input
                  type="text"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Motivo claro visible para el comercio"
                  className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl"
                />
              </div>
            </div>

            <label className="flex items-start gap-2 text-xs text-slate-800 cursor-pointer">
              <input
                type="checkbox"
                checked={manualConfirmed}
                onChange={(e) => setManualConfirmed(e.target.checked)}
                className="mt-0.5"
              />
              <span>
                Confirmo que revisé manualmente la documentación y evidencia del RIF declarado.
              </span>
            </label>

            {selectedMerchant.docType !== 'RIF' && (
              <p className="text-xs font-semibold text-amber-900 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2">
                {selectedMerchant.docType === 'CEDULA'
                  ? `Este comercio está registrado con Cédula (${selectedMerchant.docNumber}). El flujo de revisión fiscal es exclusivo para documentos tipo RIF.`
                  : `Este comercio tiene un tipo de documento ausente o no reconocido (${selectedMerchant.docNumber || 'sin documento'}). El flujo de revisión fiscal permanece bloqueado hasta regularizar tipo_documento.`}
              </p>
            )}

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={actionLoading || selectedMerchant.docType !== 'RIF'}
                onClick={() => void runAction('approve')}
                className="px-4 py-2 rounded-xl text-xs font-bold bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50 cursor-pointer"
              >
                Aprobar RIF
              </button>
              <button
                type="button"
                disabled={actionLoading || selectedMerchant.docType !== 'RIF'}
                onClick={() => void runAction('reject')}
                className="px-4 py-2 rounded-xl text-xs font-bold bg-rose-600 text-white hover:bg-rose-700 disabled:opacity-50 cursor-pointer"
              >
                Rechazar RIF
              </button>
              <button
                type="button"
                disabled={actionLoading || selectedMerchant.docType !== 'RIF'}
                onClick={() => void runAction('request_correction')}
                className="px-4 py-2 rounded-xl text-xs font-bold bg-orange-600 text-white hover:bg-orange-700 disabled:opacity-50 cursor-pointer"
              >
                Solicitar corrección
              </button>
              <button
                type="button"
                disabled={actionLoading || selectedMerchant.docType !== 'RIF'}
                onClick={() => void runAction('mark_manual_review')}
                className="px-4 py-2 rounded-xl text-xs font-bold bg-sky-700 text-white hover:bg-sky-800 disabled:opacity-50 cursor-pointer"
              >
                Marcar para revisión posterior
              </button>
            </div>

            {actionFeedback && (
              <p
                className={`text-xs font-bold ${
                  actionFeedback.kind === 'ok' ? 'text-emerald-700' : 'text-rose-700'
                }`}
              >
                {actionFeedback.text}
              </p>
            )}

            <div className="pt-2 border-t border-slate-200 space-y-2">
              <h5 className="text-xs font-extrabold text-slate-900 flex items-center gap-1.5">
                <History className="w-3.5 h-3.5" />
                Historial de revisiones ({historyEntries.length})
              </h5>
              {historyError ? (
                <p className="text-[11px] text-amber-800">{historyError}</p>
              ) : historyEntries.length === 0 ? (
                <p className="text-[11px] text-slate-500">Sin registros previos en auditoria_fiscal_rif.</p>
              ) : (
                <div className="space-y-1.5 max-h-48 overflow-y-auto">
                  {historyEntries.map((h) => (
                    <div key={h.id} className="p-2.5 rounded-xl bg-white border border-slate-200 text-[11px]">
                      <div className="flex flex-wrap justify-between gap-2 font-bold text-slate-900">
                        <span>
                          {h.action} · {h.previousStatus} → {h.newStatus}
                        </span>
                        <span className="font-mono text-slate-500">
                          {h.createdAt ? new Date(h.createdAt).toLocaleString('es-VE') : 'fecha servidor'}
                        </span>
                      </div>
                      <p className="text-slate-600 mt-0.5">
                        Admin: {h.adminUid} · Rif prot.: <span className="font-mono">{h.protectedRif || h.docMasked}</span>
                        {h.reference ? ` · Ref: ${h.reference}` : ''}
                      </p>
                      {h.reason && <p className="text-slate-700 mt-0.5">Motivo: {h.reason}</p>}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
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
        Actualmente la emisión de facturas fiscales digitales está pendiente de configuración
        tributaria e imprenta digital autorizada. Ningún documento listado aquí es una factura
        fiscal ni posee número de control.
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
