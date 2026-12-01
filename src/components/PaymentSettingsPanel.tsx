import React, { useEffect, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  Banknote,
  Building2,
  LockKeyhole,
  Save,
  ShieldCheck,
} from 'lucide-react';
import {
  doc,
  getDoc,
  serverTimestamp,
  setDoc,
} from 'firebase/firestore';

import { auth, db } from '../lib/firebase';

// ==========================================
// TIPOS Y CONFIGURACIÓN
// ==========================================

export interface PaymentMethodsConfig {
  mobileEnabled: boolean;
  mobileBank: string;
  mobilePhone: string;
  mobileDocument: string;
  mobileHolder: string;

  transferEnabled: boolean;
  transferBank: string;
  transferAccountType: string;
  transferAccountNumber: string;
  transferDocument: string;
  transferHolder: string;
}

export const EMPTY_PAYMENT_METHODS: PaymentMethodsConfig = {
  mobileEnabled: false,
  mobileBank: '',
  mobilePhone: '',
  mobileDocument: '',
  mobileHolder: '',

  transferEnabled: false,
  transferBank: '',
  transferAccountType: 'Corriente',
  transferAccountNumber: '',
  transferDocument: '',
  transferHolder: '',
};

const SECURITY_COLLECTION = 'Seguridad';
const PAYMENT_METHODS_DOC = 'metodos_pago';

// ==========================================
// CONVERSIÓN DE DATOS DE FIRESTORE
// ==========================================

const toConfig = (
  data: Record<string, unknown> | undefined
): PaymentMethodsConfig => ({
  mobileEnabled: data?.pago_movil_activo === true,
  mobileBank: String(data?.pago_movil_banco || ''),
  mobilePhone: String(data?.pago_movil_telefono || ''),
  mobileDocument: String(data?.pago_movil_documento || ''),
  mobileHolder: String(data?.pago_movil_titular || ''),

  transferEnabled: data?.transferencia_activa === true,
  transferBank: String(data?.transferencia_banco || ''),
  transferAccountType: String(
    data?.transferencia_tipo_cuenta || 'Corriente'
  ),
  transferAccountNumber: String(
    data?.transferencia_numero_cuenta || ''
  ),
  transferDocument: String(
    data?.transferencia_documento || ''
  ),
  transferHolder: String(
    data?.transferencia_titular || ''
  ),
});

// ==========================================
// CARGAR MÉTODOS DE PAGO DESDE "Seguridad"
// ==========================================

export async function loadPublicPaymentMethods(): Promise<PaymentMethodsConfig> {
  const reference = doc(
    db,
    SECURITY_COLLECTION,
    PAYMENT_METHODS_DOC
  );

  const snapshot = await getDoc(reference);

  return snapshot.exists()
    ? toConfig(snapshot.data())
    : EMPTY_PAYMENT_METHODS;
}

// ==========================================
// ESTILOS
// ==========================================

const inputClass =
  'w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-900 outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-100';

const sectionClass =
  'space-y-3 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm';

// ==========================================
// COMPONENTE PRINCIPAL
// ==========================================

export const PaymentSettingsPanel: React.FC = () => {
  const [currentUser, setCurrentUser] = useState<User | null>(
    () => auth.currentUser
  );
  const [authReady, setAuthReady] = useState<boolean>(
    () => Boolean(auth.currentUser)
  );
  const [loadingConfig, setLoadingConfig] = useState(false);
  const [busy, setBusy] = useState(false);

  const [notice, setNotice] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  const [config, setConfig] =
    useState<PaymentMethodsConfig>(EMPTY_PAYMENT_METHODS);

  // Escuchar sesión iniciada del administrador
  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (user) => {
      setCurrentUser(user);
      setAuthReady(true);

      if (!user) {
        setConfig(EMPTY_PAYMENT_METHODS);
      }
    });

    return () => unsubscribe();
  }, []);

  // Cargar configuración automáticamente al haber sesión activa
  useEffect(() => {
    if (!currentUser) return;

    let active = true;
    setLoadingConfig(true);
    setNotice(null);

    loadPublicPaymentMethods()
      .then((loaded) => {
        if (!active) return;
        setConfig(loaded);
      })
      .catch((error) => {
        if (!active) return;
        setNotice({
          type: 'error',
          text:
            error instanceof Error
              ? error.message
              : 'No se pudo cargar la configuración desde Seguridad.',
        });
      })
      .finally(() => {
        if (active) {
          setLoadingConfig(false);
        }
      });

    return () => {
      active = false;
    };
  }, [currentUser]);

  // Actualizar campos
  const update = (
    field: keyof PaymentMethodsConfig,
    value: string | boolean
  ) => {
    setConfig((current) => ({
      ...current,
      [field]: value,
    }));
  };

  // ==========================================
  // GUARDAR CONFIGURACIÓN EN "Seguridad"
  // ==========================================

  const save = async () => {
    if (!currentUser) {
      setNotice({
        type: 'error',
        text: 'Inicia sesión con tu cuenta administradora para guardar.',
      });
      return;
    }

    setBusy(true);
    setNotice(null);

    try {
      const reference = doc(
        db,
        SECURITY_COLLECTION,
        PAYMENT_METHODS_DOC
      );

      await setDoc(
        reference,
        {
          pago_movil_activo: config.mobileEnabled,
          pago_movil_banco: config.mobileBank.trim(),
          pago_movil_telefono: config.mobilePhone.trim(),
          pago_movil_documento: config.mobileDocument.trim(),
          pago_movil_titular: config.mobileHolder.trim(),

          transferencia_activa: config.transferEnabled,
          transferencia_banco: config.transferBank.trim(),
          transferencia_tipo_cuenta: config.transferAccountType,
          transferencia_numero_cuenta:
            config.transferAccountNumber.trim(),
          transferencia_documento:
            config.transferDocument.trim(),
          transferencia_titular:
            config.transferHolder.trim(),

          updated_by: currentUser.uid,
          updated_at: serverTimestamp(),
        },
        { merge: true }
      );

      setNotice({
        type: 'success',
        text: 'Datos de pago guardados en la colección Seguridad.',
      });
    } catch (error) {
      setNotice({
        type: 'error',
        text:
          error instanceof Error
            ? error.message
            : 'No se pudo guardar la configuración.',
      });
    } finally {
      setBusy(false);
    }
  };

  // ==========================================
  // SIN SESIÓN ADMINISTRADORA
  // ==========================================

  if (!authReady) {
    return (
      <section className="max-w-xl rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <p className="text-sm font-medium text-slate-600">
          Verificando sesión de administrador...
        </p>
      </section>
    );
  }

  if (!currentUser) {
    return (
      <section className="max-w-xl space-y-3 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <div className="flex items-center gap-3">
          <span className="rounded-xl bg-slate-950 p-3 text-white">
            <LockKeyhole className="h-5 w-5" />
          </span>

          <div>
            <h2 className="font-display text-lg font-bold text-slate-950">
              Configuración de cobros
            </h2>

            <p className="text-xs text-slate-500">
              Inicia sesión con tu cuenta administradora para acceder a la
              colección Seguridad y gestionar los datos bancarios.
            </p>
          </div>
        </div>
      </section>
    );
  }

  // ==========================================
  // PANEL DE CONFIGURACIÓN DESBLOQUEADO
  // ==========================================

  return (
    <section className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700">
            <ShieldCheck className="h-4 w-4" />
            Sesión activa: {currentUser.email || currentUser.uid}
          </div>

          <h2 className="font-display text-xl font-bold text-slate-950">
            Métodos de pago para compradores
          </h2>

          <p className="text-xs text-slate-500">
            Almacenado en la colección principal{' '}
            <code className="rounded bg-slate-100 px-1.5 py-0.5 text-slate-800">
              {SECURITY_COLLECTION}/{PAYMENT_METHODS_DOC}
            </code>
            .
          </p>
        </div>
      </div>

      {loadingConfig ? (
        <div className={sectionClass}>
          <p className="text-sm text-slate-600">
            Cargando datos bancarios desde Seguridad...
          </p>
        </div>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {/* PAGO MÓVIL */}

          <div className={sectionClass}>
            <label className="flex items-center gap-2 text-sm font-bold text-slate-900">
              <Banknote className="h-4 w-4" />
              Pago móvil

              <input
                type="checkbox"
                checked={config.mobileEnabled}
                onChange={(event) =>
                  update('mobileEnabled', event.target.checked)
                }
                className="ml-auto h-4 w-4"
              />
            </label>

            <input
              className={inputClass}
              value={config.mobileBank}
              onChange={(event) =>
                update('mobileBank', event.target.value)
              }
              placeholder="Banco receptor"
            />

            <input
              className={inputClass}
              value={config.mobilePhone}
              onChange={(event) =>
                update('mobilePhone', event.target.value)
              }
              placeholder="Teléfono de pago móvil"
            />

            <input
              className={inputClass}
              value={config.mobileDocument}
              onChange={(event) =>
                update('mobileDocument', event.target.value)
              }
              placeholder="Cédula / RIF del titular"
            />

            <input
              className={inputClass}
              value={config.mobileHolder}
              onChange={(event) =>
                update('mobileHolder', event.target.value)
              }
              placeholder="Nombre del titular"
            />
          </div>

          {/* TRANSFERENCIA */}

          <div className={sectionClass}>
            <label className="flex items-center gap-2 text-sm font-bold text-slate-900">
              <Building2 className="h-4 w-4" />
              Transferencia bancaria

              <input
                type="checkbox"
                checked={config.transferEnabled}
                onChange={(event) =>
                  update('transferEnabled', event.target.checked)
                }
                className="ml-auto h-4 w-4"
              />
            </label>

            <input
              className={inputClass}
              value={config.transferBank}
              onChange={(event) =>
                update('transferBank', event.target.value)
              }
              placeholder="Banco receptor"
            />

            <select
              className={inputClass}
              value={config.transferAccountType}
              onChange={(event) =>
                update('transferAccountType', event.target.value)
              }
            >
              <option value="Corriente">Corriente</option>
              <option value="Ahorro">Ahorro</option>
            </select>

            <input
              className={inputClass}
              value={config.transferAccountNumber}
              onChange={(event) =>
                update('transferAccountNumber', event.target.value)
              }
              placeholder="Número de cuenta"
            />

            <input
              className={inputClass}
              value={config.transferDocument}
              onChange={(event) =>
                update('transferDocument', event.target.value)
              }
              placeholder="Cédula / RIF del titular"
            />

            <input
              className={inputClass}
              value={config.transferHolder}
              onChange={(event) =>
                update('transferHolder', event.target.value)
              }
              placeholder="Nombre del titular"
            />
          </div>
        </div>
      )}

      {/* GUARDAR */}

      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={() => void save()}
          disabled={busy || loadingConfig}
          className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-5 py-2.5 text-sm font-bold text-white disabled:opacity-60"
        >
          <Save className="h-4 w-4" />
          {busy ? 'Guardando...' : 'Guardar métodos de pago'}
        </button>

        {notice && (
          <p
            role="status"
            className={`text-xs font-semibold ${
              notice.type === 'success'
                ? 'text-emerald-700'
                : 'text-red-700'
            }`}
          >
            {notice.text}
          </p>
        )}
      </div>
    </section>
  );
};
