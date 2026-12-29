import React, { useState } from 'react';
import { Clapperboard, Loader2, ShieldCheck, Sparkles, Video } from 'lucide-react';
import { adminApiRequest } from '../lib/api';
import { TrailerDemoStage } from './TrailerDemoStage';
import type { TrailerDirectorPlan } from '../../server/trailerDirector';

type TrailerDuration = 15 | 30 | 45 | 60 | 90;
type TrailerAspectRatio = '16:9' | '9:16' | '1:1';

interface TrailerPlanResponse {
  ok: true;
  plan: TrailerDirectorPlan;
}

export const AdminTrailerGeneratorPanel: React.FC = () => {
  const [prompt, setPrompt] = useState('');
  const [durationSeconds, setDurationSeconds] = useState<TrailerDuration>(30);
  const [aspectRatio, setAspectRatio] = useState<TrailerAspectRatio>('16:9');
  const [includeText, setIncludeText] = useState(true);
  const [includeCaptions, setIncludeCaptions] = useState(true);
  const [includeEffects, setIncludeEffects] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [plan, setPlan] = useState<TrailerDirectorPlan | null>(null);

  const generate = async (event: React.FormEvent) => {
    event.preventDefault();
    if (loading) return;
    const cleanPrompt = prompt.trim();
    if (cleanPrompt.length < 8) {
      setError('Describe el tráiler con al menos 8 caracteres.');
      return;
    }
    setLoading(true);
    setError('');
    setPlan(null);
    try {
      const result = await adminApiRequest<TrailerPlanResponse>('/api/admin/trailer/plan', {
        method: 'POST',
        body: JSON.stringify({
          prompt: cleanPrompt,
          durationSeconds,
          aspectRatio,
          includeText,
          includeCaptions,
          includeEffects,
        }),
      });
      if (!result?.ok || !result.plan || !Array.isArray(result.plan.scenes) || result.plan.scenes.length < 3) {
        throw new Error('Gemini devolvió un guion incompleto. Inténtalo nuevamente.');
      }
      setPlan(result.plan);
    } catch (err) {
      const status = (err as Error & { status?: number }).status;
      const message = err instanceof Error ? err.message : 'No se pudo generar el guion.';
      setError(status === 429 ? 'Alcanzaste el límite temporal de generación. Espera un minuto.' : message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="space-y-6">
      <section className="overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-sm">
        <div className="bg-slate-950 px-6 py-7 text-white sm:px-8">
          <div className="flex items-center gap-3">
            <div className="grid h-12 w-12 place-items-center rounded-2xl bg-amber-400 text-slate-950"><Clapperboard className="h-6 w-6" /></div>
            <div>
              <p className="text-xs font-bold uppercase tracking-[.2em] text-amber-300">Estudio creativo</p>
              <h2 className="text-xl font-black sm:text-2xl">Generar tráiler con Gemini</h2>
            </div>
          </div>
          <p className="mt-4 max-w-2xl text-sm leading-6 text-slate-300">Escribe la idea y Gemini organizará una secuencia de escenas visuales. Después podrás previsualizarla y grabar la pestaña desde el escenario.</p>
        </div>

        <form onSubmit={generate} className="space-y-5 p-5 sm:p-8">
          <div>
            <label htmlFor="trailer-prompt" className="mb-2 block text-sm font-extrabold text-slate-900">Prompt del tráiler</label>
            <textarea
              id="trailer-prompt"
              value={prompt}
              onChange={(event) => setPrompt(event.target.value.slice(0, 4000))}
              maxLength={4000}
              minLength={8}
              required
              rows={5}
              placeholder="Ejemplo: crea un tráiler dinámico que presente AlExpressVEN, muestre categorías, tiendas, productos y termine con un mensaje que invite a explorar..."
              className="w-full resize-y rounded-2xl border border-slate-300 bg-slate-50 px-4 py-3 text-sm text-slate-900 outline-none transition focus:border-amber-400 focus:ring-4 focus:ring-amber-100"
            />
            <p className="mt-1 text-right text-xs text-slate-400">{prompt.length}/4000</p>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="trailer-duration" className="mb-2 block text-sm font-bold text-slate-800">Duración máxima</label>
              <select id="trailer-duration" value={durationSeconds} onChange={(event) => setDurationSeconds(Number(event.target.value) as TrailerDuration)} className="w-full rounded-xl border border-slate-300 bg-white px-3 py-3 text-sm">
                {[15, 30, 45, 60, 90].map((value) => <option key={value} value={value}>{value} segundos</option>)}
              </select>
            </div>
            <div>
              <label htmlFor="trailer-ratio" className="mb-2 block text-sm font-bold text-slate-800">Formato del vídeo</label>
              <select id="trailer-ratio" value={aspectRatio} onChange={(event) => setAspectRatio(event.target.value as TrailerAspectRatio)} className="w-full rounded-xl border border-slate-300 bg-white px-3 py-3 text-sm">
                <option value="16:9">16:9 · Horizontal</option>
                <option value="9:16">9:16 · Vertical</option>
                <option value="1:1">1:1 · Cuadrado</option>
              </select>
            </div>
          </div>

          <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
            <p className="mb-3 text-sm font-extrabold text-slate-900">Elementos visuales</p>
            <div className="grid gap-3 sm:grid-cols-3">
              <label className="flex items-center gap-2 text-sm text-slate-700"><input type="checkbox" checked={includeText} onChange={(event) => setIncludeText(event.target.checked)} className="h-4 w-4 accent-amber-500" />Textos en pantalla</label>
              <label className="flex items-center gap-2 text-sm text-slate-700"><input type="checkbox" checked={includeCaptions} onChange={(event) => setIncludeCaptions(event.target.checked)} className="h-4 w-4 accent-amber-500" />Subtítulos breves</label>
              <label className="flex items-center gap-2 text-sm text-slate-700"><input type="checkbox" checked={includeEffects} onChange={(event) => setIncludeEffects(event.target.checked)} className="h-4 w-4 accent-amber-500" />Transiciones y efectos</label>
            </div>
          </div>

          <div className="flex flex-col gap-3 border-t border-slate-100 pt-5 sm:flex-row sm:items-center sm:justify-between">
            <p className="flex items-center gap-2 text-xs text-slate-500"><ShieldCheck className="h-4 w-4 shrink-0 text-emerald-600" />Gemini genera un guion visual; no ejecuta operaciones comerciales.</p>
            <button type="submit" disabled={loading || prompt.trim().length < 8} className="inline-flex items-center justify-center gap-2 rounded-xl bg-amber-400 px-5 py-3 text-sm font-extrabold text-slate-950 transition hover:bg-amber-300 disabled:cursor-not-allowed disabled:opacity-50">
              {loading ? <><Loader2 className="h-4 w-4 animate-spin" />Generando guion...</> : <><Sparkles className="h-4 w-4" />Generar con Gemini</>}
            </button>
          </div>

          {error && <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-semibold text-rose-800">{error}</div>}
        </form>
      </section>

      <section className="grid gap-4 md:grid-cols-3">
        <div className="rounded-2xl border border-slate-200 bg-white p-4"><Video className="mb-2 h-5 w-5 text-amber-600" /><p className="text-sm font-extrabold text-slate-900">Escenas visuales</p><p className="mt-1 text-xs leading-5 text-slate-500">Gemini organiza la secuencia según tu descripción.</p></div>
        <div className="rounded-2xl border border-slate-200 bg-white p-4"><ShieldCheck className="mb-2 h-5 w-5 text-emerald-600" /><p className="text-sm font-extrabold text-slate-900">Modo aislado</p><p className="mt-1 text-xs leading-5 text-slate-500">No modifica pedidos, pagos, inventario ni cuentas.</p></div>
        <div className="rounded-2xl border border-slate-200 bg-white p-4"><Clapperboard className="mb-2 h-5 w-5 text-sky-600" /><p className="text-sm font-extrabold text-slate-900">Grabación local</p><p className="mt-1 text-xs leading-5 text-slate-500">La captura se realiza desde el navegador y se descarga en tu equipo.</p></div>
      </section>

      {plan && <TrailerDemoStage plan={plan} onClose={() => setPlan(null)} />}
    </div>
  );
};
