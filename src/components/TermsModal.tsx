import React from 'react';
import { FileText, ShieldCheck, X } from 'lucide-react';

export const TermsDocument: React.FC<{ compact?: boolean }> = ({ compact = false }) => {
  return (
    <div
      className={`space-y-4 text-xs text-slate-700 leading-relaxed ${
        compact ? 'max-h-64 overflow-y-auto pr-2' : ''
      }`}
    >
      <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 flex items-start gap-2.5">
        <ShieldCheck className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
        <div>
          <p className="font-bold text-slate-900">
            Términos y Condiciones de Uso Comercial — AlExpressVE Venezuela
          </p>
          <p className="text-[11px] text-slate-500 mt-0.5">
            Vigente para comercios y compradores dentro de la República Bolivariana de Venezuela.
          </p>
        </div>
      </div>

      <section className="space-y-1.5">
        <h5 className="font-bold text-slate-900">1. Alcance Territorial y Moneda</h5>
        <p>
          AlExpressVE opera exclusivamente para comercios domiciliados en Venezuela. Toda tienda debe
          registrar un teléfono venezolano válido (+58), ubicación verificada dentro del territorio
          nacional y precios expresados en Dólares (USD) o Bolívares (VES) referenciados a la tasa
          oficial publicada por el Banco Central de Venezuela (BCV).
        </p>
      </section>

      <section className="space-y-1.5">
        <h5 className="font-bold text-slate-900">2. Registro SENIAT (RIF vs. Cédula)</h5>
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
        <h5 className="font-bold text-slate-900">3. Privacidad de Datos y Ubicación en Calle</h5>
        <p>
          El nombre completo personal del representante o vendedor y su documento fiscal se almacenan
          de forma privada y nunca se exponen en la tienda pública de clientes. Las coordenadas GPS
          marcadas en el mapa se resguardan internamente para precisión logística, mientras que a los
          compradores se les presenta la dirección comercial analizada en formato de Calle, Carrera,
          Avenida y Sector.
        </p>
      </section>

      <section className="space-y-1.5">
        <h5 className="font-bold text-slate-900">4. Inventario (Stock), Pedidos y Reservas</h5>
        <p>
          Cada producto publicado debe declarar su cantidad disponible real (stock). El vendedor se
          compromete a mantener actualizado su inventario mediante las herramientas de edición del
          panel y a honrar los pedidos y reservas confirmadas respetando la fecha de retiro o las
          condiciones de delivery (activado o desactivado según su configuración).
        </p>
      </section>

      <section className="space-y-1.5">
        <h5 className="font-bold text-slate-900">5. Distribución de ingresos y comisión de plataforma</h5>
        <p>Por cada venta completada, el comercio recibirá el 80% del importe de los productos y AlExpressVE retendrá el 20% como comisión de servicio. Ejemplo: en una venta de US$6,00, el comercio recibirá US$4,80 y la comisión será US$1,20. Cualquier coste adicional aplicable deberá mostrarse antes de confirmar el pago.</p>
        <p>Los pagos al comercio se procesarán después de que el equipo administrativo verifique el comprobante del comprador. El estado «Transferencia en proceso» indica que la transferencia está pendiente de ejecución; «Pagado» solo se mostrará cuando el envío de fondos haya sido confirmado. El registro de datos bancarios no garantiza una transferencia automática.</p>
      </section>

      <section className="space-y-1.5">
        <h5 className="font-bold text-slate-900">6. Datos de pago y privacidad</h5>
        <p>Los datos de banco receptor, teléfono de pago móvil y documento del titular se utilizan para gestionar los pagos al comercio y deben mantenerse actualizados. AlExpressVE limitará su acceso a personal autorizado. Nunca se solicitarán claves bancarias, PIN ni códigos de autenticación.</p>
      </section>

      <section className="space-y-1.5">
        <h5 className="font-bold text-slate-900">7. Seguridad, Suspensión y Eliminación</h5>
        <p>
          El comercio es responsable del resguardo de su contraseña y de su Secret Key cifrada.
          AlExpressVE podrá suspender tiendas que incurran en suplantación de identidad, precios
          engañosos, incumplimiento reiterado de reservas o publicación de artículos prohibidos por la
          legislación venezolana. El titular puede suspender o solicitar la eliminación de su cuenta en
          cualquier momento desde Configuración.
        </p>
      </section>
    </div>
  );
};

interface TermsModalProps {
  open: boolean;
  onClose: () => void;
}

export const TermsModal: React.FC<TermsModalProps> = ({ open, onClose }) => {
  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="terms-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-xs"
    >
      <div className="w-full max-w-2xl bg-white border border-slate-200 rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[85vh]">
        <header className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3 bg-slate-50">
          <div className="flex items-center gap-2.5">
            <span className="w-8 h-8 rounded-lg bg-rose-600 text-white flex items-center justify-center shrink-0">
              <FileText className="w-4 h-4" />
            </span>
            <div>
              <h3 id="terms-modal-title" className="font-display text-base font-bold text-slate-950">
                Términos y Condiciones
              </h3>
              <p className="text-xs text-slate-500">AlExpressVE · Normativa de comercios en Venezuela</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar términos y condiciones"
            className="p-2 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-200/70 transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </header>

        <div className="p-5 overflow-y-auto flex-1">
          <TermsDocument />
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
