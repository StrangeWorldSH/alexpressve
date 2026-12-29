import React, { useState } from 'react';
import { manageBuyerFamilyRecipient } from '../lib/api';
import type { BuyerAccount, BuyerFamilyRecipient } from '../types';

export function BuyerFamilyRecipientsPanel({ buyer }: { buyer: BuyerAccount }) {
  const [recipients, setRecipients] = useState<BuyerFamilyRecipient[]>(buyer.familyRecipients || []);
  const [name, setName] = useState('');
  const [relationship, setRelationship] = useState('');
  const [phone, setPhone] = useState('');
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    setMessage('');
    if (!consent) { setMessage('Necesitas confirmar el consentimiento declarado antes de continuar.'); return; }
    setBusy(true);
    try {
      const updated = await manageBuyerFamilyRecipient({
        operation: 'save', name, relationship, phone, consentAccepted: true,
      });
      setRecipients(updated);
      setName(''); setRelationship(''); setPhone(''); setConsent(false);
      setMessage('Familiar registrado. Su autorización está declarada, pero todavía no verificada.');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'No se pudo guardar el familiar.');
    } finally { setBusy(false); }
  };

  const revoke = async (id: string) => {
    setBusy(true); setMessage('');
    try {
      setRecipients(await manageBuyerFamilyRecipient({ operation: 'revoke', id }));
      setMessage('Autorización revocada.');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'No se pudo revocar.');
    } finally { setBusy(false); }
  };

  return (
    <section className="aev-card p-6 space-y-4">
      <div>
        <h2 className="font-display text-base font-extrabold text-slate-950">Familiares autorizados para recibir pedidos</h2>
        <p className="text-xs text-slate-600 mt-1">Registra personas de confianza que podrían recibir una entrega cuando no estés en casa. Solo se guarda la información de contacto declarada; no se crean perfiles biométricos.</p>
      </div>
      {recipients.filter((item) => item.active).length > 0 ? (
        <div className="space-y-2">
          {recipients.filter((item) => item.active).map((item) => (
            <div key={item.id} className="rounded-xl border border-slate-200 p-3 flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="text-sm font-bold text-slate-900">{item.name} <span className="font-normal text-slate-500">· {item.relationship}</span></p>
                <p className="text-xs text-slate-600">{item.phone}</p>
                <p className="text-[11px] text-amber-700">Autorización declarada · identidad aún no verificada</p>
              </div>
              <button type="button" disabled={busy} onClick={() => void revoke(item.id)} className="rounded-lg border border-red-200 px-3 py-2 text-xs font-bold text-red-700 disabled:opacity-50">Revocar</button>
            </div>
          ))}
        </div>
      ) : <p className="text-xs text-slate-500">Todavía no has registrado familiares autorizados.</p>}
      <form onSubmit={save} className="grid grid-cols-1 sm:grid-cols-2 gap-3 border-t border-slate-100 pt-4">
        <input required minLength={3} maxLength={100} value={name} onChange={(event) => setName(event.target.value)} placeholder="Nombre completo" className="rounded-xl border border-slate-300 px-3 py-2 text-xs" />
        <input required minLength={2} maxLength={40} value={relationship} onChange={(event) => setRelationship(event.target.value)} placeholder="Parentesco (ej. esposa, hijo adulto)" className="rounded-xl border border-slate-300 px-3 py-2 text-xs" />
        <input required minLength={8} maxLength={16} value={phone} onChange={(event) => setPhone(event.target.value)} placeholder="Teléfono de contacto" className="rounded-xl border border-slate-300 px-3 py-2 text-xs sm:col-span-2" />
        <label className="sm:col-span-2 flex items-start gap-2 text-xs text-slate-600">
          <input type="checkbox" checked={consent} onChange={(event) => setConsent(event.target.checked)} required className="mt-0.5" />
          Confirmo que esta persona me autorizó a registrar sus datos para coordinar entregas y que le informaré de esta finalidad.
        </label>
        <button type="submit" disabled={busy || !consent} className="sm:col-span-2 rounded-xl aev-btn-dark px-4 py-2.5 text-xs font-bold disabled:opacity-50">{busy ? 'Guardando...' : 'Agregar familiar autorizado'}</button>
      </form>
      {message && <p role="status" className="text-xs text-slate-700">{message}</p>}
      <p className="text-[11px] text-slate-500">Registrar a una persona no autoriza automáticamente ninguna entrega ni sustituye la confirmación de un solo uso. La identidad y la autorización para cada pedido deben comprobarse en el momento de la entrega.</p>
    </section>
  );
}
