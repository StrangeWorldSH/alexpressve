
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
  getDocFromServer,
  serverTimestamp,
  setDoc,
} from 'firebase/firestore';

import { auth, db } from '../lib/firebase';
import firebaseConfig from '../../firebase-applet-config.json';

// ==================================================
// TIPOS
// ==================================================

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

// ==================================================
// CONFIGURACIÓN
// ==================================================

const PAYMENT_COLLECTION = 'configuracion_alexpress';
const PAYMENT_DOCUMENT = 'metodos_pago';
const MERCHANT_COLLECTION = 'comercios_alexpress';

const PAYMENT_PATH =
  `${PAYMENT_COLLECTION}/${PAYMENT_DOCUMENT}`;

const inputClass =
  'w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-900 outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-100';

const sectionClass =
  'space-y-3 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm';

// ==================================================
// CONVERSIÓN DE DATOS
// ==================================================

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

// ==================================================
// DIAGNÓSTICO FIREBASE
// ==================================================

function getFirebaseError(error: unknown): string {
  const err = error as {
    code?: string;
    message?: string;
  };

  switch (err?.code) {
    case 'permission-denied':
    case 'firestore/permission-denied':
      return (
        'Firestore rechazó esta operación por permisos insuficientes. ' +
        'Comprueba las reglas publicadas en la base de datos utilizada.'
      );

    case 'unauthenticated':
      return 'Tu sesión expiró. Inicia sesión nuevamente.';

    case 'unavailable':
      return 'Firestore no está disponible. Comprueba tu conexión.';

    default:
      return err?.message || 'Ocurrió un error inesperado.';
  }
}

function logDiagnostic(
  operation: string,
  error: unknown,
  user?: User | null
) {
  const err = error as {
    code?: string;
    message?: string;
  };

  console.error(
    `[PaymentSettingsPanel] ${operation}`,
    {
      errorCode: err?.code || 'unknown',
      errorMessage: err?.message || String(error),

      projectId: firebaseConfig.projectId,

      databaseId: firebaseConfig.firestoreDatabaseId,

      collection: PAYMENT_COLLECTION,

      document: PAYMENT_DOCUMENT,

      uid: user?.uid || null,

      email: user?.email || null,

      emailVerified: user?.emailVerified ?? null,

      authenticated: Boolean(user),
    }
  );
}

// ==================================================
// VERIFICAR ADMINISTRADOR
// ==================================================

async function verifyAdministrator(
  user: User
): Promise<boolean> {
  const merchantRef = doc(
    db,
    MERCHANT_COLLECTION,
    user.uid
  );

  const snapshot = await getDoc(merchantRef);

  if (!snapshot.exists()) {
    return false;
  }

  return snapshot.data().es_administrador === true;
}

// ==================================================
// LEER CONFIGURACIÓN DE PAGOS
// ==================================================

export async function loadPublicPaymentMethods():
  Promise<PaymentMethodsConfig> {

  const reference = doc(
    db,
    PAYMENT_COLLECTION,
    PAYMENT_DOCUMENT
  );

  // Lectura directamente desde el servidor.
  // Así evitamos confundir datos de caché con datos actuales.
  const snapshot = await getDocFromServer(reference);

  if (!snapshot.exists()) {
    console.warn(
      `[PaymentSettingsPanel] El documento ${PAYMENT_PATH} todavía no existe.`
    );

    return EMPTY_PAYMENT_METHODS;
  }

  return toConfig(snapshot.data());
}

// ==================================================
// COMPONENTE PRINCIPAL
// ==================================================

export const PaymentSettingsPanel: React.FC = () => {
  const [currentUser, setCurrentUser] = useState<User | null>(
    auth.currentUser
  );

  const [authReady, setAuthReady] = useState(false);
  const [isAdmin, setIsAdmin] = useState(false);
  const [loadingConfig, setLoadingConfig] = useState(true);
  const [busy, setBusy] = useState(false);

  const [notice, setNotice] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  const [config, setConfig] =
    useState<PaymentMethodsConfig>(EMPTY_PAYMENT_METHODS);

  // ==================================================
  // DETECTAR SESIÓN
  // ==================================================

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(
      auth,
      (user) => {
        setCurrentUser(user);
        setAuthReady(true);
      }
    );

    return () => unsubscribe();
  }, []);

  // ==================================================
  // VERIFICAR ADMINISTRADOR Y CARGAR PAGOS
  // ==================================================

  useEffect(() => {
    let active = true;

    const initialize = async () => {
      setLoadingConfig(true);
      setNotice(null);
      setIsAdmin(false);

      if (!currentUser) {
        setConfig(EMPTY_PAYMENT_METHODS);
        setLoadingConfig(false);
        return;
      }

      // ----------------------------------------------
      // PASO 1: verificar administrador
      // ----------------------------------------------

      let administrator = false;

      try {
        administrator = await verifyAdministrator(currentUser);
      } catch (error) {
        logDiagnostic(
          'ERROR VERIFICANDO DOCUMENTO DEL ADMINISTRADOR',
          error,
          currentUser
        );

        if (active) {
          setNotice({
            type: 'error',
            text:
              'No se pudo verificar tu documento en ' +
              'comercios_alexpress. ' +
              getFirebaseError(error),
          });

          setLoadingConfig(false);
        }

        return;
      }

      if (!active) return;

      setIsAdmin(administrator);

      if (!administrator) {
        setNotice({
          type: 'error',
          text:
            'Tu cuenta no tiene permisos de administrador. ' +
            'Se necesita es_administrador: true en tu documento de comercio.',
        });

        setLoadingConfig(false);
        return;
      }

      // ----------------------------------------------
      // PASO 2: leer métodos de pago
      // ----------------------------------------------

      try {
        const loaded = await loadPublicPaymentMethods();

        if (!active) return;

        setConfig(loaded);

        console.info(
          '[PaymentSettingsPanel] Configuración cargada correctamente.',
          {
            projectId: firebaseConfig.projectId,
            databaseId: firebaseConfig.firestoreDatabaseId,
            path: PAYMENT_PATH,
            administrator: true,
          }
        );
      } catch (error) {
        logDiagnostic(
          'ERROR LEYENDO configuracion_alexpress/metodos_pago',
          error,
          currentUser
        );

        if (active) {
          setNotice({
            type: 'error',
            text:
              'No se pudo leer la configuración de métodos de pago. ' +
              getFirebaseError(error),
          });
        }
      } finally {
        if (active) {
          setLoadingConfig(false);
        }
      }
    };

    void initialize();

    return () => {
      active = false;
    };
  }, [currentUser]);

  // ==================================================
  // ACTUALIZAR CAMPOS
  // ==================================================

  const update = (
    field: keyof PaymentMethodsConfig,
    value: string | boolean
  ) => {
    setConfig((current) => ({
      ...current,
      [field]: value,
    }));
  };

  // ==================================================
  // GUARDAR CONFIGURACIÓN
  // ==================================================

  const save = async () => {
    const user = auth.currentUser;

    if (!user) {
      setNotice({
        type: 'error',
        text: 'Tu sesión no está activa. Inicia sesión nuevamente.',
      });

      return;
    }

    if (!isAdmin) {
      setNotice({
        type: 'error',
        text:
          'No tienes permisos para modificar los métodos de pago.',
      });

      return;
    }

    setBusy(true);
    setNotice(null);

    try {
      // ----------------------------------------------
      // Verificar nuevamente los permisos
      // ----------------------------------------------

      const administrator = await verifyAdministrator(user);

      if (!administrator) {
        setIsAdmin(false);

        throw new Error(
          'Tu cuenta ya no tiene permisos de administrador.'
        );
      }

      // ----------------------------------------------
      // Preparar información
      // ----------------------------------------------

      const reference = doc(
        db,
        PAYMENT_COLLECTION,
        PAYMENT_DOCUMENT
      );

      const paymentData = {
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

        updated_by: user.uid,
        updated_at: serverTimestamp(),
      };

      // ----------------------------------------------
      // Guardar en Firestore
      // ----------------------------------------------

      await setDoc(
        reference,
        paymentData,
        { merge: true }
      );

      setNotice({
        type: 'success',
        text: '¡Métodos de pago actualizados correctamente!',
      });

      console.info(
        '[PaymentSettingsPanel] Configuración guardada.',
        {
          path: PAYMENT_PATH,
          uid: user.uid,
          projectId: firebaseConfig.projectId,
          databaseId: firebaseConfig.firestoreDatabaseId,
        }
      );
    } catch (error) {
      logDiagnostic(
        'ERROR GUARDANDO MÉTODOS DE PAGO',
        error,
        user
      );

      setNotice({
        type: 'error',
        text:
          `No se pudo guardar la configuración. ` +
          `${getFirebaseError(error)} Ruta: ${PAYMENT_PATH}`,
      });
    } finally {
      setBusy(false);
    }
  };

  // ==================================================
  // ESTADO DE CARGA
  // ==================================================

  if (!authReady || loadingConfig) {
    return (
      <section className="max-w-xl rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <p className="text-sm font-medium text-slate-600">
          {!authReady
            ? 'Verificando sesión...'
            : 'Verificando permisos y cargando métodos de pago...'}
        </p>
      </section>
    );
  }

  // ==================================================
  // SIN SESIÓN
  // ==================================================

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
              Inicia sesión con tu cuenta administradora.
            </p>
          </div>
        </div>
      </section>
    );
  }

  // ==================================================
  // SIN PERMISOS DE ADMINISTRADOR
  // ==================================================

  if (!isAdmin) {
    return (
      <section className="max-w-xl space-y-3 rounded-2xl border border-red-200 bg-white p-6 shadow-sm">
        <div className="flex items-center gap-3">
          <LockKeyhole className="h-6 w-6 text-red-600" />

          <h2 className="font-display text-lg font-bold text-slate-950">
            Acceso restringido
          </h2>
        </div>

        <p className="text-sm text-red-700">
          Tu cuenta está autenticada, pero no está autorizada como
          administradora en Firestore.
        </p>

        {notice && (
          <p className="text-xs text-red-700">
            {notice.text}
          </p>
        )}

        <p className="break-all text-xs text-slate-500">
          Proyecto: {firebaseConfig.projectId}
          <br />
          Base de datos: {firebaseConfig.firestoreDatabaseId}
        </p>
      </section>
    );
  }

  // ==================================================
  // PANEL DE ADMINISTRACIÓN
  // ==================================================

  return (
    <section className="space-y-5">

      {/* ENCABEZADO */}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700">
            <ShieldCheck className="h-4 w-4" />

            Administrador: {currentUser.email || currentUser.uid}
          </div>

          <h2 className="font-display text-xl font-bold text-slate-950">
            Métodos de pago para compradores
          </h2>

          <p className="text-xs text-slate-500">
            Configuración almacenada en{' '}
            <code className="rounded bg-slate-100 px-1.5 py-0.5 text-slate-800">
              {PAYMENT_PATH}
            </code>
          </p>

          <p className="mt-1 break-all text-xs text-slate-400">
            Proyecto: {firebaseConfig.projectId}
            {' · '}
            Base de datos: {firebaseConfig.firestoreDatabaseId}
          </p>
        </div>
      </div>

      {/* FORMULARIOS */}

      <div className="grid gap-4 lg:grid-cols-2">

        {/* ==========================================
            PAGO MÓVIL
        ========================================== */}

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

        {/* ==========================================
            TRANSFERENCIA
        ========================================== */}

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
            <option value="Corriente">
              Corriente
            </option>

            <option value="Ahorro">
              Ahorro
            </option>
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

      {/* BOTÓN GUARDAR */}

      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={() => void save()}
          disabled={busy}
          className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-5 py-2.5 text-sm font-bold text-white disabled:opacity-60"
        >
          <Save className="h-4 w-4" />

          {busy
            ? 'Guardando...'
            : 'Guardar métodos de pago'}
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

export default PaymentSettingsPanel;
