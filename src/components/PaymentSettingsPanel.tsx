
import React, { useEffect, useState } from 'react';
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
import { resolveApiUrl } from '../lib/api';
import { PasswordInput } from './PasswordInput';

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
// CARGAR MÉTODOS DE PAGO PÚBLICOS
// ==========================================

export async function loadPublicPaymentMethods(): Promise<PaymentMethodsConfig> {
  const reference = doc(
    db,
    'configuracion_alexpress',
    'metodos_pago'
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
  const [key, setKey] = useState('');
  const [confirmKey, setConfirmKey] = useState('');
  const [setupMode, setSetupMode] = useState(false);
  const [checkingStatus, setCheckingStatus] = useState(true);
  const [unlocked, setUnlocked] = useState(false);
  const [busy, setBusy] = useState(false);

  const [notice, setNotice] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  const [config, setConfig] =
    useState<PaymentMethodsConfig>(EMPTY_PAYMENT_METHODS);

  useEffect(() => {
    let active = true;
    const checkStatus = async () => {
      const user = auth.currentUser;
      if (!user) {
        if (active) setCheckingStatus(false);
        return;
      }
      try {
        const token = await user.getIdToken();
        const response = await fetch(
          resolveApiUrl('/api/admin/payment-settings/status'),
          {
            headers: {
              Authorization: `Bearer ${token}`,
            },
          }
        );
        if (!response.ok) return;
        const data = (await response.json()) as { configured?: boolean };
        if (active && data.configured === false) {
          setSetupMode(true);
        }
      } catch {
        // Fallback to unlock attempt if status endpoint is unreachable
      } finally {
        if (active) setCheckingStatus(false);
      }
    };
    void checkStatus();
    return () => {
      active = false;
    };
  }, []);

  // Cargar configuración al desbloquear
  useEffect(() => {
    if (!unlocked) return;

    loadPublicPaymentMethods()
      .then(setConfig)
      .catch(() => {
        setNotice({
          type: 'error',
          text: 'No se pudo cargar la configuración guardada.',
        });
      });
  }, [unlocked]);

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
  // VERIFICAR O INICIALIZAR CLAVE ADMINISTRATIVA
  // ==========================================

  const unlock = async (event: React.FormEvent) => {
    event.preventDefault();

    const user = auth.currentUser;

    if (!user) {
      setNotice({
        type: 'error',
        text: 'Inicia sesión con tu cuenta administradora.',
      });
      return;
    }

    if (setupMode) {
      if (key.trim().length < 8) {
        setNotice({
          type: 'error',
          text: 'La clave debe tener al menos 8 caracteres.',
        });
        return;
      }
      if (key !== confirmKey) {
        setNotice({
          type: 'error',
          text: 'Las claves ingresadas no coinciden.',
        });
        return;
      }
    }

    setBusy(true);
    setNotice(null);

    try {
      const token = await user.getIdToken();

      const response = await fetch(
        resolveApiUrl('/api/admin/payment-settings/unlock'),
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            key: setupMode ? key.trim() : key,
            setup: setupMode,
          }),
        }
      );

      const result = (await response.json().catch(() => ({}))) as {
        error?: string;
        needsSetup?: boolean;
        initialized?: boolean;
      };

      if (response.status === 412 || result.needsSetup) {
        setSetupMode(true);
        setConfirmKey('');
        setNotice({
          type: 'error',
          text:
            result.error ||
            'Aún no se ha creado una clave administrativa. Define una ahora para proteger las cuentas de cobro.',
        });
        return;
      }

      if (!response.ok) {
        throw new Error(
          result.error || 'No se pudo validar la clave.'
        );
      }

      setKey('');
      setConfirmKey('');
      setSetupMode(false);
      setUnlocked(true);

      setNotice({
        type: 'success',
        text: result.initialized
          ? 'Clave administrativa creada y bóveda desbloqueada.'
          : 'Acceso autorizado. Puedes editar los métodos de pago.',
      });
    } catch (error) {
      setNotice({
        type: 'error',
        text:
          error instanceof Error
            ? error.message
            : 'Error de validación.',
      });
    } finally {
      setBusy(false);
    }
  };

  // ==========================================
  // GUARDAR CONFIGURACIÓN
  // ==========================================

  const save = async () => {
    if (!unlocked) return;

    if (
      config.mobileEnabled &&
      (!config.mobileBank.trim() ||
        !config.mobilePhone.trim() ||
        !config.mobileDocument.trim() ||
        !config.mobileHolder.trim())
    ) {
      setNotice({
        type: 'error',
        text: 'Completa banco, teléfono, cédula/RIF y titular antes de activar Pago Móvil.',
      });
      return;
    }

    if (
      config.transferEnabled &&
      (!config.transferBank.trim() ||
        !config.transferAccountNumber.trim() ||
        !config.transferDocument.trim() ||
        !config.transferHolder.trim())
    ) {
      setNotice({
        type: 'error',
        text: 'Completa banco, número de cuenta, cédula/RIF y titular antes de activar Transferencia.',
      });
      return;
    }

    setBusy(true);
    setNotice(null);

    try {
      const reference = doc(
        db,
        'configuracion_alexpress',
        'metodos_pago'
      );

      await setDoc(reference, {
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

        updated_at: serverTimestamp(),
      });

      setNotice({
        type: 'success',
        text: 'Métodos de pago actualizados correctamente.',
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
  // PANTALLA DE ACCESO
  // ==========================================

  if (!unlocked) {
    return (
      <section className="max-w-xl space-y-4 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <div className="flex items-center gap-3">
          <span className="rounded-xl bg-slate-950 p-3 text-white">
            <LockKeyhole className="h-5 w-5" />
          </span>

          <div>
            <h2 className="font-display text-lg font-bold text-slate-950">
              Configuración de cobros
            </h2>

            <p className="text-xs text-slate-500">
              {setupMode
                ? 'Primera configuración: crea la clave privada que protegerá los datos bancarios.'
                : 'Acceso protegido para modificar los datos bancarios que verá el comprador.'}
            </p>
          </div>
        </div>

        <form onSubmit={unlock} className="space-y-3">
          <label
            htmlFor="payment-admin-key"
            className="block text-xs font-semibold text-slate-700"
          >
            {setupMode
              ? 'Nueva clave privada de cobros (mín. 8 caracteres)'
              : 'Clave de administración'}
          </label>

          <PasswordInput
            id="payment-admin-key"
            autoComplete={setupMode ? 'new-password' : 'off'}
            value={key}
            onChange={(event) => setKey(event.target.value)}
            className={inputClass}
            placeholder={
              setupMode
                ? 'Crea una clave privada segura (mín. 8 caracteres)'
                : 'Introduce la clave privada'
            }
            required
          />

          {setupMode && (
            <div>
              <label
                htmlFor="payment-admin-key-confirm"
                className="mb-1 block text-xs font-semibold text-slate-700"
              >
                Confirmar nueva clave
              </label>
              <PasswordInput
                id="payment-admin-key-confirm"
                autoComplete="new-password"
                value={confirmKey}
                onChange={(event) => setConfirmKey(event.target.value)}
                className={inputClass}
                placeholder="Repite la clave privada"
                required
              />
            </div>
          )}

          <button
            type="submit"
            disabled={busy || checkingStatus}
            className="inline-flex items-center gap-2 rounded-xl bg-slate-950 px-4 py-2.5 text-sm font-bold text-white disabled:opacity-60 cursor-pointer"
          >
            <ShieldCheck className="h-4 w-4" />
            {checkingStatus
              ? 'Verificando estado...'
              : busy
                ? 'Procesando...'
                : setupMode
                  ? 'Crear clave y desbloquear'
                  : 'Desbloquear configuración'}
          </button>
        </form>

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
      </section>
    );
  }

  // ==========================================
  // PANEL DE CONFIGURACIÓN
  // ==========================================

  return (
    <section className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-xl font-bold text-slate-950">
            Métodos de pago para compradores
          </h2>

          <p className="text-xs text-slate-500">
            Configura los datos bancarios que aparecerán al realizar
            un pedido.
          </p>
        </div>

        <button
          type="button"
          onClick={() => {
            setUnlocked(false);
            setConfig(EMPTY_PAYMENT_METHODS);
            setNotice(null);
          }}
          className="text-xs font-bold text-slate-600 underline"
        >
          Bloquear ajustes
        </button>
      </div>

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

      {/* GUARDAR */}

      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={() => void save()}
          disabled={busy}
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
