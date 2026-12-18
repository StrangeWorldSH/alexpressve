import React from 'react';
import { FileText, ShieldCheck, X } from 'lucide-react';

export type TermsAudience = 'all' | 'seller' | 'buyer';

export const TermsDocument: React.FC<{ compact?: boolean; audience?: TermsAudience }> = ({
  compact = false,
  audience = 'all',
}) => {
  return (
    <div
      className={`space-y-4 text-xs text-slate-700 leading-relaxed ${
        compact ? 'max-h-64 overflow-y-auto pr-2' : ''
      }`}
    >
      <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 flex items-start gap-2.5">
        <ShieldCheck className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
        <div>
          <p className="font-bold text-slate-950">
            Términos y Condiciones de Uso Comercial — AlExpressVE Venezuela
          </p>
          <p className="text-[11px] text-slate-600 mt-0.5">
            {audience === 'seller'
              ? 'Normativa oficial vigente para comercios y vendedores en la República Bolivariana de Venezuela.'
              : audience === 'buyer'
                ? 'Normativa oficial vigente para compradores verificados en la República Bolivariana de Venezuela.'
                : 'Vigente para compradores, comercios y operaciones dentro de la República Bolivariana de Venezuela.'}
          </p>
        </div>
      </div>

      <section className="space-y-1.5">
        <h5 className="font-bold text-slate-950">1. Alcance Territorial, Edad Mínima y Moneda</h5>
        <p>
          AlExpressVE opera exclusivamente dentro de Venezuela. Toda cuenta de comprador requiere
          mayoría de edad (+18 años), verificación biométrica y validación de identidad antes de
          ingresar al marketplace. Toda tienda debe registrar un teléfono venezolano válido (+58),
          ubicación verificada dentro del territorio nacional y precios referenciados a la tasa
          oficial del Banco Central de Venezuela (BCV).
        </p>
      </section>

      <section className="space-y-1.5">
        <h5 className="font-bold text-slate-950">2. Registro SENIAT (RIF vs. Cédula)</h5>
        <p>
          El comercio declara bajo fe de juramento que los datos suministrados en su registro (RIF o
          Cédula de Identidad) son reales y le pertenecen. La plataforma valida el dígito verificador
          Módulo 11 y consulta registros fiscales del SENIAT:
        </p>
        <ul className="list-disc pl-5 space-y-1">
          <li>
            <strong>Comercios con RIF:</strong> habilitados para subir fotografías reales propias o
            seleccionar referencias de catálogo en Google.
          </li>
          <li>
            <strong>Emprendedores con Cédula:</strong> deben publicar sus productos seleccionando una
            de las 7 imágenes referenciales arrojadas por el buscador integrado para garantizar la
            estandarización visual del catálogo.
          </li>
        </ul>
      </section>

      <section className="space-y-1.5">
        <h5 className="font-bold text-slate-950">3. Privacidad de Datos y Ubicación</h5>
        <p>
          La cédula, fecha de nacimiento, teléfono, datos bancarios de reembolso o liquidación y el
          nombre completo personal del propietario se resguardan de forma privada y nunca se muestran
          públicamente en el perfil de las tiendas. Los mapas interactivos de geolocalización integran
          Google Maps Platform y están sujetos a las Condiciones de Servicio Adicionales de Google Maps
          y la Política de Privacidad de Google; el acceso a la ubicación del dispositivo requiere
          consentimiento explícito y revocable del usuario.
        </p>
      </section>

      <section className="space-y-1.5">
        <h5 className="font-bold text-slate-950">4. Compras Pagadas por Adelantado y Pedidos Fiado</h5>
        <p>
          Las compras en el marketplace se procesan con pago verificado por la administración de
          AlExpressVE a las cuentas centrales oficiales antes de autorizar el despacho por parte del
          comercio. Las tiendas con entrega a domicilio habilitada también pueden recibir solicitudes
          de crédito directo (Fiado) gestionadas en su sección Almacén / Despensa.
        </p>
      </section>

      <section className="space-y-1.5">
        <h5 className="font-bold text-slate-950">5. Distribución de Ingresos, Delivery y Liquidación</h5>
        <p>
          Por cada venta confirmada, AlExpressVE retiene una comisión del <strong>20%</strong>{' '}
          únicamente sobre el valor de los productos y el comercio/vendedor recibe el <strong>80%</strong>{' '}
          neto de los productos. Ejemplo: si vendes un producto en <strong>$6.00 USD</strong>, recibirás{' '}
          <strong>$4.80 USD</strong> (80% neto). El costo del delivery configurado por el comercio tiene{' '}
          <strong>0% de comisión</strong> y corresponde íntegramente a la tienda.
        </p>
        <p>
          Los fondos pasan a estado <strong>Disponible para transferencia</strong> únicamente después
          de que <strong>Administración</strong> revisa y aprueba la evidencia fotográfica o de video
          obligatoria enviada por el comercio al confirmar la entrega. Luego Administración ejecuta y
          registra manualmente las transferencias hacia el banco, teléfono y cédula registrados por la
          tienda, cambiando el estado a <strong>Transferencia en proceso</strong> y finalmente a{' '}
          <strong>Pagado</strong> al adjuntar el comprobante bancario.
        </p>
      </section>

      <section className="space-y-1.5">
        <h5 className="font-bold text-slate-950">
          6. Evidencia Obligatoria de Entrega por Delivery (Foto o Video)
        </h5>
        <ul className="list-disc pl-5 space-y-1">
          {audience !== 'buyer' && (
            <li>
              <strong>Obligación del vendedor / comercio:</strong> cuando vayas a realizar un
              delivery, en el último paso de confirmación (<strong>Confirmar entrega</strong>) debes
              tomar obligatoriamente una fotografía o adjuntar una imagen o video real de la entrega.
              Sin esta imagen o video obligatorio no se podrá completar la entrega, y dicha evidencia
              se enviará automáticamente a la <strong>Administración de AlExpressVE</strong>.
            </li>
          )}
          {audience !== 'seller' && (
            <li>
              <strong>Obligación del comprador:</strong> al solicitar cualquier pedido con delivery,
              el comprador acepta de forma obligatoria que en cada entrega el comercio o repartidor
              tome una fotografía (o video de respaldo) al momento de entregar el pedido como prueba
              verificable para la Administración de AlExpressVE.
            </li>
          )}
        </ul>
      </section>

      <section className="space-y-1.5">
        <h5 className="font-bold text-slate-950">7. Seguridad, Moderación y Auditoría</h5>
        <p>
          AlExpressVE podrá suspender cuentas o bloquear productos que incurran en suplantación de
          identidad, comprobantes falsos, evidencias de entrega adulteradas, precios engañosos o
          artículos prohibidos por la legislación venezolana. Todas las acciones administrativas quedan
          registradas en auditoría.
        </p>
      </section>
    </div>
  );
};

interface TermsModalProps {
  open: boolean;
  onClose: () => void;
  audience?: TermsAudience;
}

export const TermsModal: React.FC<TermsModalProps> = ({ open, onClose, audience = 'all' }) => {
  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="terms-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-xs"
    >
      <div className="w-full max-w-2xl bg-white border border-slate-200 rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[85vh]">
        <header className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3 bg-amber-400 text-slate-950">
          <div className="flex items-center gap-2.5">
            <span className="w-8 h-8 rounded-lg bg-slate-950 text-amber-400 flex items-center justify-center shrink-0">
              <FileText className="w-4 h-4" />
            </span>
            <div>
              <h3 id="terms-modal-title" className="font-display text-base font-extrabold text-slate-950">
                Términos y Condiciones
                {audience === 'seller' ? ' del Vendedor' : audience === 'buyer' ? ' del Comprador' : ''}
              </h3>
              <p className="text-xs text-slate-800">AlExpressVE · Normativa oficial en Venezuela</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar términos y condiciones"
            className="p-2 rounded-lg text-slate-900 hover:bg-amber-300 transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </header>

        <div className="p-5 overflow-y-auto flex-1">
          <TermsDocument audience={audience} />
        </div>

        <footer className="px-5 py-3.5 border-t border-slate-200 bg-slate-50 flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl bg-slate-950 hover:bg-slate-800 text-white text-xs font-bold transition-colors cursor-pointer"
          >
            Entendido
          </button>
        </footer>
      </div>
    </div>
  );
};
