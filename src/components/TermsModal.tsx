import React, { useState } from 'react';
import { Cookie, FileText, Lock, ShieldCheck, X } from 'lucide-react';
import {
  formatPlatformFiscalIdentification,
  formatPlatformVersionBadge,
  usePlatformLegalConfig,
  type PlatformLegalPublicConfig,
} from '../lib/platformLegal';

export type TermsAudience = 'all' | 'seller' | 'buyer';
export type LegalDocTab = 'terms' | 'cookies' | 'privacy';

const LegalFiscalHeader: React.FC<{
  title: string;
  subtitle: string;
  config: PlatformLegalPublicConfig;
}> = ({ title, subtitle, config }) => (
  <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 flex items-start gap-2.5">
    <ShieldCheck className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
    <div className="min-w-0 flex-1">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-bold text-slate-950">{title}</p>
        <span className="px-2 py-0.5 rounded-md bg-slate-950 text-amber-300 font-mono text-[10px] font-extrabold">
          {formatPlatformVersionBadge(config)}
        </span>
      </div>
      <p className="text-[11px] text-slate-600 mt-0.5">{subtitle}</p>
      <p className="text-[11px] font-semibold text-slate-900 mt-1.5">
        {formatPlatformFiscalIdentification(config)}
      </p>
    </div>
  </div>
);

export const TermsDocument: React.FC<{
  compact?: boolean;
  audience?: TermsAudience;
  configOverride?: PlatformLegalPublicConfig;
}> = ({ compact = false, configOverride }) => {
  const liveConfig = usePlatformLegalConfig();
  const cfg = configOverride || liveConfig;
  return (
    <div className={`space-y-4 text-xs text-slate-700 leading-relaxed ${compact ? 'max-h-64 overflow-y-auto pr-2' : ''}`}>
      <LegalFiscalHeader
        title="Términos y Condiciones — AlExpressVE"
        subtitle="Condiciones de uso para compradores y comercios."
        config={cfg}
      />
      <section className="space-y-1.5"><h5 className="font-bold text-slate-950">1. Plataforma y cuentas</h5><p>AlExpressVE es una plataforma digital que facilita la conexión entre compradores y comercios. El uso de las funciones de compra y venta está destinado a personas mayores de 18 años. Cada usuario debe suministrar información veraz, proteger sus credenciales y utilizar una sola cuenta conforme a las reglas de identidad. La marca AlExpressVE identifica el servicio. {formatPlatformFiscalIdentification(cfg)}</p></section>
      <section className="space-y-1.5"><h5 className="font-bold text-slate-950">2. Verificación de comercios</h5><p>Los comercios deben aportar la documentación solicitada. La revisión de RIF y demás datos fiscales se realiza mediante el procedimiento de verificación administrativa disponible. La validación de formato o dígito de un documento no equivale a una certificación del SENIAT ni acredita por sí sola la inscripción fiscal.</p></section>
      <section className="space-y-1.5"><h5 className="font-bold text-slate-950">3. Privacidad de datos</h5><p>La plataforma trata los datos necesarios para crear cuentas, verificar identidad, gestionar pedidos, prevenir fraude, prestar soporte y cumplir obligaciones aplicables. Los datos de identificación, contacto, dirección y pago no son información pública; el acceso se limita según funciones y permisos. Algunos datos pueden ser procesados por proveedores tecnológicos necesarios para operar la app, como alojamiento, base de datos, imágenes, seguridad, mapas y sistemas automatizados de asistencia cuando estén habilitados. No se promete confidencialidad absoluta.</p></section>
      <section className="space-y-1.5"><h5 className="font-bold text-slate-950">4. Compras y pagos</h5><p>Los pagos del marketplace se realizan mediante los métodos habilitados en el checkout, actualmente Pago Móvil y transferencia bancaria. El comprador debe suministrar datos correctos y conservar el comprobante. El despacho procede conforme a la confirmación del pago y al estado del pedido. Las funciones separadas de crédito o Despensa, cuando estén habilitadas, se rigen por las condiciones que se muestran en esa función.</p></section>
      <section className="space-y-1.5"><h5 className="font-bold text-slate-950">5. Comisiones y liquidaciones</h5><p>En las ventas del marketplace, la comisión de AlExpressVE es del <strong>20%</strong> sobre el valor de los productos y corresponde al comercio el <strong>80%</strong> restante. El delivery configurado por el comercio tiene <strong>0% de comisión</strong>. La liquidación se procesa de acuerdo con los estados del pedido, la confirmación de entrega, la revisión de evidencias cuando corresponda y los procedimientos administrativos.</p></section>
      <section className="space-y-1.5"><h5 className="font-bold text-slate-950">6. Evidencia Obligatoria de Entrega por Delivery (Foto o Video)</h5><p>Para los pedidos con delivery, el comercio debe aportar la evidencia fotográfica o de video solicitada por la aplicación antes de completar la entrega. El flujo incluye la acción <strong>Confirmar entrega</strong> y el envío de la evidencia correspondiente.</p><p><strong>Obligación del comprador:</strong> el comprador debe seguir las instrucciones de recepción y comunicar oportunamente cualquier incidencia mediante los canales habilitados.</p><p>La <strong>Administración</strong> revisa y aprueba la evidencia cuando corresponda antes de habilitar la liquidación. La evidencia se utiliza para verificar incidencias y gestionar la operación.</p></section>
      <section className="space-y-1.5"><h5 className="font-bold text-slate-950">7. Promociones y recomendaciones</h5><p>Los precios, disponibilidad y promociones son publicados por los comercios y pueden cambiar. Las recomendaciones pueden ordenar productos según categorías consultadas y favoritos cuando el usuario haya aceptado la personalización; también pueden considerar disponibilidad y actividad general del catálogo. No constituyen garantía de calidad ni publicidad pagada.</p></section>
      <section className="space-y-1.5"><h5 className="font-bold text-slate-950">8. Cookies y almacenamiento local</h5><p>AlExpressVE utiliza almacenamiento técnico necesario para conservar la sesión, el carrito y preferencias esenciales. Con consentimiento, guarda una preferencia propia para recordar categorías de interés y personalizar recomendaciones en el mismo dispositivo. Si rechazas la personalización, no se guardará ese historial. Puedes borrar cookies y datos del sitio desde el navegador; se volverá a mostrar el aviso.</p></section>
      <section className="space-y-1.5"><h5 className="font-bold text-slate-950">9. Seguridad y conductas prohibidas</h5><p>Se prohíben la suplantación, fraude, comprobantes falsos, manipulación de evidencias, publicación de artículos ilícitos, precios engañosos y abuso de la plataforma. AlExpressVE puede limitar, suspender o revisar cuentas y publicaciones conforme a sus controles de seguridad y moderación.</p></section>
      <section className="space-y-1.5"><h5 className="font-bold text-slate-950">10. Cambios y contacto</h5><p>Estas condiciones pueden actualizarse para reflejar cambios operativos, técnicos o regulatorios. La versión vigente ({formatPlatformVersionBadge(cfg)}) se muestra en la aplicación. Las solicitudes relacionadas con cuentas, privacidad o soporte podrán enviarse mediante los canales de contacto disponibles dentro de AlExpressVE.</p></section>
    </div>
  );
};

export const CookiePolicyDocument: React.FC<{
  configOverride?: PlatformLegalPublicConfig;
}> = ({ configOverride }) => {
  const liveConfig = usePlatformLegalConfig();
  const cfg = configOverride || liveConfig;
  return (
    <div className="space-y-4 text-xs text-slate-700 leading-relaxed">
      <LegalFiscalHeader
        title="Política de Cookies — AlExpressVE"
        subtitle="Uso de cookies técnicas y almacenamiento local en el dispositivo."
        config={cfg}
      />
      <section className="space-y-1.5"><h5 className="font-bold text-slate-950">1. Almacenamiento esencial</h5><p>AlExpressVE utiliza almacenamiento técnico necesario para conservar la sesión, el carrito y preferencias esenciales de funcionamiento.</p></section>
      <section className="space-y-1.5"><h5 className="font-bold text-slate-950">2. Preferencia de personalización</h5><p>Si aceptas la personalización, guardamos en tu mismo dispositivo una preferencia propia para recordar categorías de interés y personalizar los productos recomendados. No usamos esta preferencia para publicidad ni la compartimos con tiendas.</p></section>
      <section className="space-y-1.5"><h5 className="font-bold text-slate-950">3. Control y revocación</h5><p>Puedes rechazar la personalización y seguir usando AlExpressVE. Tu elección se guarda durante un año en la cookie propia <code className="font-mono text-[11px]">aev_cookie_preferences</code>. Si borras las cookies y datos del sitio desde el navegador, el aviso volverá a mostrarse.</p></section>
    </div>
  );
};

export const PrivacyPolicyDocument: React.FC<{
  configOverride?: PlatformLegalPublicConfig;
}> = ({ configOverride }) => {
  const liveConfig = usePlatformLegalConfig();
  const cfg = configOverride || liveConfig;
  return (
    <div className="space-y-4 text-xs text-slate-700 leading-relaxed">
      <LegalFiscalHeader
        title="Política de Privacidad — AlExpressVE"
        subtitle="Tratamiento y protección de datos personales en la plataforma."
        config={cfg}
      />
      <section className="space-y-1.5"><h5 className="font-bold text-slate-950">1. Datos tratados y finalidad</h5><p>La plataforma trata los datos necesarios para crear cuentas, verificar identidad, gestionar pedidos, prevenir fraude, prestar soporte y cumplir obligaciones aplicables.</p></section>
      <section className="space-y-1.5"><h5 className="font-bold text-slate-950">2. Acceso limitado</h5><p>Los datos de identificación, contacto, dirección y pago no son información pública; el acceso se limita según funciones y permisos establecidos por la plataforma.</p></section>
      <section className="space-y-1.5"><h5 className="font-bold text-slate-950">3. Proveedores tecnológicos</h5><p>Algunos datos pueden ser procesados por proveedores tecnológicos necesarios para operar la app, como alojamiento, base de datos, imágenes, seguridad, mapas y sistemas automatizados de asistencia cuando estén habilitados. No se promete confidencialidad absoluta.</p></section>
      <section className="space-y-1.5"><h5 className="font-bold text-slate-950">4. Solicitudes de privacidad</h5><p>Las solicitudes relacionadas con cuentas, privacidad o soporte podrán enviarse mediante los canales de contacto disponibles dentro de AlExpressVE. Versión vigente: {formatPlatformVersionBadge(cfg)}.</p></section>
    </div>
  );
};

interface TermsModalProps {
  open: boolean;
  onClose: () => void;
  audience?: TermsAudience;
  initialTab?: LegalDocTab;
}

export const TermsModal: React.FC<TermsModalProps> = ({
  open,
  onClose,
  audience = 'all',
  initialTab = 'terms',
}) => {
  const [tab, setTab] = useState<LegalDocTab>(initialTab);
  const cfg = usePlatformLegalConfig();
  if (!open) return null;

  return (
    <div role="dialog" aria-modal="true" aria-labelledby="terms-modal-title" className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-xs">
      <div className="w-full max-w-2xl bg-white border border-slate-200 rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[85vh]">
        <header className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3 bg-amber-400 text-slate-950">
          <div className="flex items-center gap-2.5">
            <span className="w-8 h-8 rounded-lg bg-slate-950 text-amber-400 flex items-center justify-center shrink-0">
              <FileText className="w-4 h-4" />
            </span>
            <div>
              <h3 id="terms-modal-title" className="font-display text-base font-extrabold text-slate-950">
                Documentos Legales{audience === 'seller' ? ' del Vendedor' : audience === 'buyer' ? ' del Comprador' : ''}
              </h3>
              <p className="text-xs text-slate-800">AlExpressVE · {formatPlatformVersionBadge(cfg)}</p>
            </div>
          </div>
          <button type="button" onClick={onClose} aria-label="Cerrar documentos legales" className="p-2 rounded-lg text-slate-900 hover:bg-amber-300 transition-colors cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </header>

        <div className="px-5 pt-3 border-b border-slate-200 bg-slate-50 flex flex-wrap gap-1.5">
          <button
            type="button"
            onClick={() => setTab('terms')}
            className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-bold border-b-2 cursor-pointer ${
              tab === 'terms' ? 'border-slate-950 text-slate-950' : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            <FileText className="w-3.5 h-3.5" /> Términos y condiciones
          </button>
          <button
            type="button"
            onClick={() => setTab('cookies')}
            className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-bold border-b-2 cursor-pointer ${
              tab === 'cookies' ? 'border-slate-950 text-slate-950' : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            <Cookie className="w-3.5 h-3.5" /> Política de cookies
          </button>
          <button
            type="button"
            onClick={() => setTab('privacy')}
            className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-bold border-b-2 cursor-pointer ${
              tab === 'privacy' ? 'border-slate-950 text-slate-950' : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            <Lock className="w-3.5 h-3.5" /> Política de privacidad
          </button>
        </div>

        <div className="p-5 overflow-y-auto flex-1">
          {tab === 'terms' ? (
            <TermsDocument audience={audience} configOverride={cfg} />
          ) : tab === 'cookies' ? (
            <CookiePolicyDocument configOverride={cfg} />
          ) : (
            <PrivacyPolicyDocument configOverride={cfg} />
          )}
        </div>
        <footer className="px-5 py-3.5 border-t border-slate-200 bg-slate-50 flex items-center justify-between gap-2">
          <span className="text-[11px] font-mono text-slate-500">Versión {formatPlatformVersionBadge(cfg)}</span>
          <button type="button" onClick={onClose} className="px-4 py-2 rounded-xl bg-slate-950 hover:bg-slate-800 text-white text-xs font-bold transition-colors cursor-pointer">Entendido</button>
        </footer>
      </div>
    </div>
  );
};
