import React, { useEffect, useRef, useState } from 'react';
import { Loader2, MessageSquareText, Send, Sparkles, X } from 'lucide-react';
import { askHelpAssistant } from '../lib/api';
import type { DocType, HelpChatMessage } from '../types';

interface HelpAssistantProps {
  screen: 'auth' | 'dashboard';
  docType?: DocType;
  isAndroid: boolean;
}

const AUTH_PROMPTS = [
  '¿Cómo activo mi ubicación en el mapa?',
  'Diferencia entre RIF y Cédula',
  '¿Por qué en Android no sale Crear tienda?',
  '¿Cómo revisan el RIF en el SENIAT?',
];

const DASHBOARD_PROMPTS = [
  '¿Cómo subo productos con Cédula (7 opciones)?',
  '¿Cómo funciona la tasa BCV en bolívares?',
  '¿Cómo vinculo otro equipo con QR?',
  '¿El nombre del vendedor es público?',
];

export const HelpAssistant: React.FC<HelpAssistantProps> = ({ screen, docType, isAndroid }) => {
  const [open, setOpen] = useState(false);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [lastFailedQuestion, setLastFailedQuestion] = useState<string | null>(null);
  const [messages, setMessages] = useState<HelpChatMessage[]>([
    {
      role: 'assistant',
      text: '¡Hola! Soy la IA de ayuda de AlExpressVE (exclusivo para comercios en Venezuela). Pregúntame sobre el registro con SENIAT, el mapa de ubicación, la subida de productos o la gestión de pedidos.',
    },
  ]);

  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (open && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [open, messages, loading]);

  const sendQuestion = async (questionText: string) => {
    const trimmed = questionText.trim();
    if (!trimmed || loading) return;

    setLastFailedQuestion(null);
    const nextHistory: HelpChatMessage[] = [...messages, { role: 'user', text: trimmed }];
    setMessages(nextHistory);
    setInput('');
    setLoading(true);

    try {
      const res = await askHelpAssistant({
        message: trimmed,
        history: messages.slice(-6),
        context: { screen, docType, isAndroid },
      });
      setMessages((prev) => [...prev, { role: 'assistant', text: res.reply }]);
    } catch (err) {
      setLastFailedQuestion(trimmed);
      setMessages((prev) => [
        ...prev,
        {
          role: 'assistant',
          text:
            err instanceof Error
              ? err.message
              : 'No pude responder en este momento. Intenta de nuevo en unos segundos.',
        },
      ]);
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    sendQuestion(input);
  };

  const prompts = screen === 'dashboard' ? DASHBOARD_PROMPTS : AUTH_PROMPTS;

  return (
    <div className="fixed bottom-20 lg:bottom-6 right-4 sm:right-6 z-40">
      {!open ? (
        <button
          type="button"
          onClick={() => setOpen(true)}
          aria-label="Abrir IA de ayuda"
          className="inline-flex items-center gap-2.5 px-4 py-3 rounded-2xl bg-slate-950 hover:bg-slate-900 text-white text-sm font-bold shadow-lg border border-slate-800 transition-transform hover:-translate-y-0.5 cursor-pointer"
        >
          <span className="w-7 h-7 rounded-lg bg-rose-600 flex items-center justify-center shrink-0">
            <Sparkles className="w-4 h-4 text-white" />
          </span>
          <span>IA de Ayuda</span>
        </button>
      ) : (
        <section
          aria-label="Asistente IA de ayuda"
          className="w-[calc(100vw-2rem)] sm:w-96 max-h-[75vh] bg-white border border-slate-200 rounded-2xl shadow-2xl flex flex-col overflow-hidden"
        >
          <header className="px-4 py-3.5 bg-slate-950 text-white flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <span className="w-8 h-8 rounded-xl bg-rose-600 flex items-center justify-center shrink-0">
                <MessageSquareText className="w-4 h-4 text-white" />
              </span>
              <div className="min-w-0">
                <h3 className="font-display text-sm font-bold truncate">IA de Ayuda · AlExpressVE</h3>
                <p className="text-[11px] text-slate-400 truncate">Soporte exclusivo Venezuela</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Cerrar IA de ayuda"
              className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </header>

          <div ref={scrollRef} className="flex-1 overflow-y-auto p-4 space-y-3 bg-slate-50 max-h-80">
            {messages.map((m, idx) => (
              <div
                key={idx}
                className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}
              >
                <div
                  className={`max-w-[85%] rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed whitespace-pre-wrap ${
                    m.role === 'user'
                      ? 'bg-rose-600 text-white rounded-br-sm'
                      : 'bg-white border border-slate-200 text-slate-800 rounded-bl-sm shadow-2xs'
                  }`}
                >
                  {m.text}
                </div>
              </div>
            ))}
            {loading && (
              <div className="flex justify-start">
                <div className="bg-white border border-slate-200 rounded-2xl rounded-bl-sm px-3.5 py-2.5 text-xs text-slate-500 flex items-center gap-2">
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-rose-600" />
                  <span>Pensando respuesta...</span>
                </div>
              </div>
            )}
            {lastFailedQuestion && !loading && (
              <div className="flex justify-start">
                <button
                  type="button"
                  onClick={() => void sendQuestion(lastFailedQuestion)}
                  className="text-xs font-semibold text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-200 px-3 py-1.5 rounded-xl transition-colors cursor-pointer"
                >
                  Reintentar consulta
                </button>
              </div>
            )}
          </div>

          <div className="px-3.5 py-2 border-t border-slate-100 bg-white flex flex-wrap gap-1.5">
            {prompts.map((p) => (
              <button
                key={p}
                type="button"
                disabled={loading}
                onClick={() => sendQuestion(p)}
                className="text-[11px] font-medium px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-rose-50 hover:text-rose-700 text-slate-700 transition-colors text-left cursor-pointer"
              >
                {p}
              </button>
            ))}
          </div>

          <form onSubmit={handleSubmit} className="p-3 border-t border-slate-200 bg-white flex gap-2">
            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              maxLength={600}
              placeholder="Escribe tu duda sobre AlExpressVE..."
              className="flex-1 px-3 py-2 text-xs border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-rose-500/30 focus:border-rose-600"
            />
            <button
              type="submit"
              disabled={loading || !input.trim()}
              aria-label="Enviar consulta"
              className="px-3 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white transition-colors flex items-center justify-center shrink-0 cursor-pointer"
            >
              <Send className="w-4 h-4" />
            </button>
          </form>
        </section>
      )}
    </div>
  );
};
