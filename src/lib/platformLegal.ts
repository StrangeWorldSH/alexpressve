import { useEffect, useState } from 'react';
import { doc, onSnapshot } from 'firebase/firestore';
import { db } from './firebase';

export interface PlatformLegalPublicConfig {
  platformRif: string;
  platformVersion: string;
  seniatVerified: false;
  rifUpdatedAt: string | null;
}

export const DEFAULT_PLATFORM_LEGAL_PUBLIC_CONFIG: PlatformLegalPublicConfig = {
  platformRif: '',
  platformVersion: 'V1.0',
  seniatVerified: false,
  rifUpdatedAt: null,
};

/**
 * Single centralized formatter consumed by all three legal documents:
 *   1. Términos y condiciones
 *   2. Política de cookies
 *   3. Política de privacidad
 */
export function formatPlatformFiscalIdentification(config: PlatformLegalPublicConfig): string {
  const rif = (config.platformRif || '').trim();
  if (rif) {
    return `Responsable: AlExpressVE · RIF: ${rif} (formato validado internamente; no implica certificación automática ante el SENIAT).`;
  }
  return 'Responsable: AlExpressVE · Los datos fiscales de la plataforma están pendientes de actualización.';
}

export function formatPlatformVersionBadge(config: PlatformLegalPublicConfig): string {
  const version = (config.platformVersion || 'V1.0').trim();
  return /^V\d+\.\d+$/.test(version) ? version : 'V1.0';
}

export function validateVenezuelanRifClient(raw: string): {
  valid: boolean;
  normalized: string;
  message: string;
} {
  const compact = String(raw || '').trim().toUpperCase().replace(/[.\s-]/g, '');
  if (!compact) {
    return { valid: true, normalized: '', message: 'Campo vacío: se dejarán los datos fiscales pendientes de actualización.' };
  }
  const match = compact.match(/^([JVEGPC])(\d{6,8})(\d)$/);
  if (!match) {
    return {
      valid: false,
      normalized: compact,
      message: 'Formato de RIF inválido. Usa el formato J-12345678-9 (o V/E/G/P/C).',
    };
  }
  const [, letter, rawBody, digitChar] = match;
  const body = rawBody.padStart(8, '0');
  const normalized = `${letter}-${body}-${digitChar}`;
  const letterValues: Record<string, number> = { V: 4, E: 8, J: 12, C: 12, P: 16, G: 20 };
  const weights = [3, 2, 7, 6, 5, 4, 3, 2];
  let sum = letterValues[letter] || 0;
  for (let i = 0; i < 8; i++) sum += Number(body[i]) * weights[i];
  const rem = 11 - (sum % 11);
  const expected = rem >= 10 ? 0 : rem;
  if (expected !== Number(digitChar)) {
    return {
      valid: false,
      normalized,
      message: `El dígito verificador de ${normalized} no coincide con Módulo-11 (debería terminar en -${expected}).`,
    };
  }
  return {
    valid: true,
    normalized,
    message: `Formato válido (${normalized}). Nota: la validación de formato no equivale a certificación automática ante el SENIAT.`,
  };
}

let cachedConfig: PlatformLegalPublicConfig = { ...DEFAULT_PLATFORM_LEGAL_PUBLIC_CONFIG };
const listeners = new Set<(cfg: PlatformLegalPublicConfig) => void>();
let unsubscribeFirestore: (() => void) | null = null;

function ensureSubscription() {
  if (unsubscribeFirestore) return;
  try {
    unsubscribeFirestore = onSnapshot(
      doc(db, 'configuracion_alexpress', 'plataforma_legal'),
      (snap) => {
        const d = snap.exists() ? (snap.data() as Record<string, unknown>) : {};
        const rawVer = String(d.platform_version || 'V1.0').trim();
        cachedConfig = {
          platformRif: String(d.platform_rif || '').trim(),
          platformVersion: /^V\d+\.\d+$/.test(rawVer) ? rawVer : 'V1.0',
          seniatVerified: false,
          rifUpdatedAt: typeof d.rif_updated_at === 'string' ? d.rif_updated_at : null,
        };
        listeners.forEach((fn) => fn(cachedConfig));
      },
      () => {
        // Keep last valid state silently on transient offline errors.
      }
    );
  } catch {
    // Ignore subscription init errors during non-browser tests.
  }
}

export function usePlatformLegalConfig(): PlatformLegalPublicConfig {
  const [cfg, setCfg] = useState<PlatformLegalPublicConfig>(cachedConfig);
  useEffect(() => {
    ensureSubscription();
    listeners.add(setCfg);
    setCfg(cachedConfig);
    return () => {
      listeners.delete(setCfg);
    };
  }, []);
  return cfg;
}
