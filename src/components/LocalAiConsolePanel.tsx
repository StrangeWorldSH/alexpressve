import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  Cpu,
  Database,
  Loader2,
  Play,
  PowerOff,
  Send,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import {
  establishLocalAiPrimary,
  loadAdminConfigApiKeys,
  sendLocalAiConsoleMessage,
  testLocalAiEngine,
} from '../lib/api';
import type { LocalAiStateSummary, LocalAiTestResult } from '../types';

interface LocalAiConsolePanelProps {
  onNotify?: (type: 'success' | 'error', text: string) => void;
}

interface LocalAiConsoleEntry {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  createdAt: string;
  providerLabel?: string;
  usedFallback?: boolean;
  latencyMs?: number;
  dbSummary?: string;
  isError?: boolean;
}

const QUICK_PROMPTS = [
  'Reporte general y métricas en vivo',
  'Detalle completo de colas pendientes',
  'Lista completa de tiendas y productos',
  'Tasa BCV y cálculo 80%/20% sobre $25',
  'Dime más detalles',
];

export const LocalAiConsolePanel: React.FC<LocalAiConsolePanelProps> = ({ onNotify }) => {
  const [loadingState, setLoadingState] = useState(true);
  const [localAiState, setLocalAiState] = useState<LocalAiStateSummary>({
    enabled: false,
    testedOk: false,
    activePrimary: false,
    mode: 'local_sin_api',
  });
  const [testing, setTesting] = useState(false);
  const [establishing, setEstablishing] = useState(false);
  const [testResult, setTestResult] = useState<LocalAiTestResult | null>(null);

  const [promptInput, setPromptInput] = useState('');
  const [sending, setSending] = useState(false);
  const [dbStatsBanner, setDbStatsBanner] = useState<string>('');
  const [messages, setMessages] = useState<LocalAiConsoleEntry[]>([
    {
      id: 'welcome-local-ai',
      role: 'assistant',
      text: 'Motor local listo y conectado a Firestore sin consumir APIs pagas. Escríbeme abajo cualquier consulta sobre tiendas, productos, códigos de barra, tasa BCV, cuentas de pago, fiados, comisiones o colas administrativas.',
      createdAt: new Date().toISOString(),
      providerLabel: 'Motor local · Firestore',
    },
  ]);

  const bottomRef = useRef<HTMLDivElement | null>(null);

  const loadState = useCallback(async () => {
    setLoadingState(true);
    try {
      const bundle = await loadAdminConfigApiKeys();
      const rt = bundle.runtime?.localAi;
      setLocalAiState({
        enabled: Boolean(rt?.enabled ?? (bundle.ia_local.active && bundle.ia_local.habilitadaPrincipal)),
        testedOk: Boolean(rt?.testedOk ?? bundle.ia_local.probadaOk),
        activePrimary: Boolean(
          rt?.activePrimary ??
            (bundle.ia_local.active && bundle.ia_local.habilitadaPrincipal && bundle.ia_local.probadaOk)
        ),
        mode: 'local_sin_api',
        lastTestedAt: rt?.lastTestedAt || bundle.ia_local.ultimoTestAt || undefined,
        lastSummary: rt?.lastSummary || bundle.ia_local.ultimoTestResumen || undefined,
      });
      if (bundle.runtime) {
        setDbStatsBanner(`Base conectada: ${bundle.runtime.databaseId}`);
      }
    } catch {
      // Mantiene estado por defecto si la carga inicial falla
    } finally {
      setLoadingState(false);
    }
  }, []);

  useEffect(() => {
    void loadState();
  }, [loadState]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, sending]);

  const handleRunTest = async () => {
    if (testing) return;
    setTesting(true);
    setTestResult(null);
    try {
      const res = await testLocalAiEngine();
      setTestResult(res);
      setLocalAiState((prev) => ({
        ...prev,
        testedOk: res.ok,
        lastTestedAt: res.testedAt,
        lastSummary: res.summary,
      }));
      if (res.dbConnected) {
        setDbStatsBanner(
          `${res.storesCount} tiendas · ${res.productsCount} productos · ${res.categoriesCount} categorías${
            res.exchangeRateUsd ? ` · BCV Bs. ${res.exchangeRateUsd.toFixed(2)}` : ''
          }`
        );
      }
      if (res.ok) {
        onNotify?.('success', 'Prueba del motor local exitosa. Ya puedes pulsar "Establecer cambios".');
      } else {
        onNotify?.('error', res.errorMessage || res.summary);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Error probando el motor local.';
      setTestResult({
        ok: false,
        dbConnected: false,
        databaseId: '',
        storesCount: 0,
        productsCount: 0,
        categoriesCount: 0,
        exchangeRateUsd: null,
        latencyMs: 0,
        testedAt: new Date().toISOString(),
        summary: msg,
        sampleQuery: '',
        sampleReply: '',
        errorMessage: msg,
      });
      onNotify?.('error', msg);
    } finally {
      setTesting(false);
    }
  };

  const handleEstablish = async (enable: boolean) => {
    if (establishing) return;
    if (enable && !testResult?.ok) {
      onNotify?.('error', 'Primero pulsa "Probar motor local" y verifica que todo funcione.');
      return;
    }
    setEstablishing(true);
    try {
      const res = await establishLocalAiPrimary({
        enabled: enable,
        testedSummary: testResult?.summary || localAiState.lastSummary || 'Motor Local verificado con Firestore',
        testedAt: testResult?.testedAt || localAiState.lastTestedAt || new Date().toISOString(),
      });
      setLocalAiState(res.localAi);
      onNotify?.(
        'success',
        enable
          ? 'Motor Local establecido como motor principal en Firebase y servidor.'
          : 'Motor Local desactivado como principal. Se usarán los proveedores externos configurados.'
      );
    } catch (err) {
      onNotify?.('error', err instanceof Error ? err.message : 'No se pudo actualizar el motor local.');
    } finally {
      setEstablishing(false);
    }
  };

  const submitMessage = async (textOverride?: string) => {
    const clean = (textOverride !== undefined ? textOverride : promptInput).trim();
    if (!clean || sending) return;

    const userEntry: LocalAiConsoleEntry = {
      id: `user-${Date.now()}`,
      role: 'user',
      text: clean,
      createdAt: new Date().toISOString(),
    };
    const historyPayload = messages.slice(-8).map((m) => ({ role: m.role, text: m.text }));

    setMessages((prev) => [...prev, userEntry]);
    if (textOverride === undefined) {
      setPromptInput('');
    }
    setSending(true);

    try {
      const res = await sendLocalAiConsoleMessage(clean, historyPayload);
      if (res.dbConnected) {
        setDbStatsBanner(
          `${res.storesCount} tiendas · ${res.productsCount} productos · ${res.categoriesCount} categorías${
            res.exchangeRateUsd ? ` · BCV Bs. ${res.exchangeRateUsd.toFixed(2)}` : ''
          }`
        );
      }
      setMessages((prev) => [
        ...prev,
        {
          id: `ai-${Date.now()}`,
          role: 'assistant',
          text: res.reply,
          createdAt: new Date().toISOString(),
          providerLabel: res.usedFallback
            ? 'Respaldo automático'
            : 'Motor Local · Firestore directo',
          usedFallback: res.usedFallback,
          latencyMs: res.latencyMs,
          dbSummary: `${res.storesCount} tiendas · ${res.productsCount} productos`,
        },
      ]);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'No se pudo obtener respuesta del motor local.';
      setMessages((prev) => [
        ...prev,
        {
          id: `err-${Date.now()}`,
          role: 'assistant',
          text: msg,
          createdAt: new Date().toISOString(),
          providerLabel: 'Error de consulta',
          isError: true,
        },
      ]);
      onNotify?.('error', msg);
    } finally {
      setSending(false);
    }
  };

  const handleFormSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void submitMessage();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void submitMessage();
    }
  };

  return (
    <div className="space-y-4">
      {/* Cabecera y estado de IA Local */}
      <section className="aev-card p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <Cpu className="w-5 h-5 text-emerald-700" />
              <h2 className="font-display text-lg font-extrabold text-slate-950">
                Motor Local (Firestore en vivo)
              </h2>
              <span
                className={`px-2 py-0.5 rounded-md text-[11px] font-bold ${
                  loadingState
                    ? 'bg-slate-200 text-slate-700'
                    : localAiState.activePrimary
                      ? 'bg-emerald-700 text-white'
                      : 'bg-amber-100 text-amber-900 border border-amber-300'
                }`}
              >
                {loadingState
                  ? 'Verificando...'
                  : localAiState.activePrimary
                    ? 'Activo como motor principal'
                    : 'Modo consola / sin establecer'}
              </span>
            </div>
            <p className="text-xs text-slate-600">
              Consulta directamente la base de datos Firestore sin gastar saldo ni tokens. No observa pantalla ni realiza
              verificaciones sensibles de identidad o productos.
            </p>
            {dbStatsBanner && (
              <p className="text-[11px] font-mono text-emerald-800 flex items-center gap-1.5 pt-0.5">
                <Database className="w-3.5 h-3.5" />
                {dbStatsBanner}
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleRunTest()}
              disabled={testing || establishing}
              className="px-3.5 py-2 rounded-xl bg-slate-950 hover:bg-slate-800 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
            >
              {testing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5 text-emerald-400" />}
              Probar motor local
            </button>

            {testResult?.ok && (
              <button
                type="button"
                onClick={() => void handleEstablish(true)}
                disabled={establishing || testing}
                className="px-3.5 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
              >
                {establishing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
                Establecer cambios
              </button>
            )}

            {localAiState.activePrimary && (
              <button
                type="button"
                onClick={() => void handleEstablish(false)}
                disabled={establishing || testing}
                className="px-3 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-100 text-xs font-bold text-slate-700 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
              >
                <PowerOff className="w-3.5 h-3.5 text-slate-500" />
                Desactivar
              </button>
            )}
          </div>
        </div>

        {testResult && (
          <div
            className={`rounded-xl border p-3 text-xs ${
              testResult.ok
                ? 'bg-emerald-50 border-emerald-200 text-emerald-950'
                : 'bg-rose-50 border-rose-200 text-rose-900'
            }`}
          >
            <p className="font-bold flex items-center gap-1.5">
              <ShieldCheck className="w-4 h-4 shrink-0" />
              {testResult.ok
                ? `Prueba aprobada (${testResult.latencyMs} ms). Pulsa "Establecer cambios" para fijarla como principal.`
                : `Prueba fallida: ${testResult.errorMessage || testResult.summary}`}
            </p>
            <p className="mt-1 text-[11px]">{testResult.summary}</p>
          </div>
        )}
      </section>

      {/* Consola de conversación directa con campo de texto */}
      <section className="aev-card p-5 flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="font-display text-base font-extrabold text-slate-950">
              Escribir al motor local
            </h3>
            <p className="text-[11px] text-slate-600">
              Pregúntale en lenguaje natural sobre tu catálogo, tasa BCV, colas admin, pagos o reglas de negocio.
            </p>
          </div>
          <button
            type="button"
            onClick={() =>
              setMessages([
                {
                  id: `reset-${Date.now()}`,
                  role: 'assistant',
                  text: 'Conversación reiniciada. Escríbeme tu consulta abajo para consultar Firestore en vivo.',
                  createdAt: new Date().toISOString(),
                  providerLabel: 'Motor Local · Firestore directo',
                },
              ])
            }
            className="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-[11px] font-bold text-slate-700 inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
            Limpiar chat
          </button>
        </div>

        {/* Botones de consulta rápida */}
        <div className="flex flex-wrap gap-1.5">
          {QUICK_PROMPTS.map((qText) => (
            <button
              key={qText}
              type="button"
              disabled={sending}
              onClick={() => void submitMessage(qText)}
              className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-amber-50 hover:border-amber-300 text-[11px] font-semibold text-slate-800 transition-colors cursor-pointer disabled:opacity-50"
            >
              {qText}
            </button>
          ))}
        </div>

        {/* Historial de mensajes */}
        <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4 space-y-3 min-h-[260px] max-h-[440px] overflow-y-auto">
          {messages.map((m) => (
            <div
              key={m.id}
              className={`flex flex-col ${m.role === 'user' ? 'items-end' : 'items-start'}`}
            >
              <div
                className={`max-w-[88%] rounded-2xl px-4 py-2.5 text-xs whitespace-pre-wrap leading-relaxed ${
                  m.role === 'user'
                    ? 'bg-slate-950 text-white'
                    : m.isError
                      ? 'bg-rose-50 border border-rose-300 text-rose-950'
                      : 'bg-white border border-slate-200 text-slate-900 shadow-xs'
                }`}
              >
                {m.text}
              </div>
              <div className="mt-1 px-1 flex items-center gap-2 text-[10px] text-slate-500 font-mono">
                <span>{m.role === 'user' ? 'Administrador' : m.providerLabel || 'Motor Local'}</span>
                {typeof m.latencyMs === 'number' && <span>· {m.latencyMs} ms</span>}
                {m.dbSummary && <span>· {m.dbSummary}</span>}
              </div>
            </div>
          ))}

          {sending && (
            <div className="flex items-center gap-2 text-xs text-slate-600 py-1">
              <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-700" />
              <span>Consultando base de datos Firestore con el motor local...</span>
            </div>
          )}
          <div ref={bottomRef} />
        </div>

        {/* Campo de texto para escribirle */}
        <form onSubmit={handleFormSubmit} className="space-y-2">
          <label htmlFor="local-ai-console-input" className="block text-xs font-bold text-slate-800">
            Mensaje para el motor local
          </label>
          <div className="flex flex-col sm:flex-row gap-2 items-stretch sm:items-end">
            <textarea
              id="local-ai-console-input"
              rows={2}
              value={promptInput}
              onChange={(e) => setPromptInput(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder="Escríbele aquí al motor local (ej: resumen de colas pendientes, precio de harina, tasa BCV, cuentas de pago...)"
              className="flex-1 px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white text-xs text-slate-950 focus:outline-none focus:ring-2 focus:ring-emerald-500 resize-y min-h-[48px]"
            />
            <button
              type="submit"
              disabled={sending || !promptInput.trim()}
              className="px-5 py-3 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-extrabold inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50 shrink-0"
            >
              {sending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
              Enviar al motor local
            </button>
          </div>
          <p className="text-[10px] text-slate-500">
            Pulsa <span className="font-mono font-semibold">Enter</span> para enviar o{' '}
            <span className="font-mono font-semibold">Shift + Enter</span> para salto de línea.
          </p>
        </form>
      </section>
    </div>
  );
};
