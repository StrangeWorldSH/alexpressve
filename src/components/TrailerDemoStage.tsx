import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, Download, Pause, Play, SkipForward, Square, Video, X } from 'lucide-react';
import type { TrailerDirectorPlan, TrailerScene } from '../../server/trailerDirector';

interface TrailerDemoStageProps {
  plan: TrailerDirectorPlan;
  onClose: () => void;
}

const CATEGORY_TILES = ['Alimentos', 'Tecnología', 'Hogar', 'Moda'];
const PRODUCT_TILES = [
  { name: 'Producto destacado', price: 'Vista de demostración', tone: 'bg-amber-100' },
  { name: 'Selección de tienda', price: 'Información ilustrativa', tone: 'bg-sky-100' },
  { name: 'Recomendado', price: 'Contenido de muestra', tone: 'bg-emerald-100' },
];

function SceneContent({ scene }: { scene: TrailerScene }) {
  const [pulse, setPulse] = useState(false);
  useEffect(() => {
    setPulse(false);
    const id = window.setTimeout(() => setPulse(true), 80);
    return () => window.clearTimeout(id);
  }, [scene.id]);

  const heading =
    scene.action === 'show_categories' ? 'Explora por categorías'
      : scene.action === 'show_stores' ? 'Tiendas en un solo lugar'
        : scene.action === 'show_products' ? 'Descubre productos'
          : scene.action === 'show_offers' ? 'Encuentra tus favoritos'
            : scene.action === 'show_cart_preview' ? 'Tu selección, organizada'
              : scene.action === 'show_order_tracking_preview' ? 'Sigue el estado de tu pedido'
                : 'Todo lo que buscas, más cerca';

  return (
    <div className="relative h-full min-h-[360px] overflow-hidden rounded-[26px] bg-slate-50 text-slate-900">
      <div className="flex items-center justify-between border-b border-slate-200 bg-white px-5 py-3">
        <div className="flex items-center gap-2">
          <div className="grid h-8 w-8 place-items-center rounded-xl bg-amber-400 font-black">A</div>
          <span className="font-extrabold tracking-tight">AlExpressVEN</span>
        </div>
        <span className="rounded-full bg-slate-100 px-3 py-1 text-[10px] font-bold text-slate-500">VISTA DE DEMOSTRACIÓN</span>
      </div>

      <div className="p-5 sm:p-8">
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-xs font-bold uppercase tracking-[.18em] text-amber-600">Compra omnicanal</p>
            <h2 className="mt-2 text-2xl font-black tracking-tight sm:text-4xl">{heading}</h2>
            <p className="mt-2 max-w-xl text-sm text-slate-500">Una experiencia comercial sencilla, desde una sola plataforma.</p>
          </div>
          <div className="hidden rounded-2xl bg-amber-100 px-4 py-3 text-3xl sm:block">🛍️</div>
        </div>

        {scene.action === 'show_categories' && (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {CATEGORY_TILES.map((item, index) => (
              <div key={item} className={`rounded-2xl border border-slate-200 bg-white p-4 shadow-sm transition duration-500 ${pulse && index === 0 ? 'ring-4 ring-amber-300' : ''}`}>
                <div className="mb-4 grid h-14 place-items-center rounded-xl bg-amber-50 text-2xl">{['🥫', '📱', '🏠', '👕'][index]}</div>
                <p className="text-sm font-bold">{item}</p>
              </div>
            ))}
          </div>
        )}

        {(scene.action === 'show_products' || scene.action === 'show_offers') && (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            {PRODUCT_TILES.map((item, index) => (
              <div key={item.name} className={`rounded-2xl border border-slate-200 bg-white p-3 shadow-sm ${pulse && index === 1 ? 'ring-4 ring-amber-300' : ''}`}>
                <div className={`grid h-28 place-items-center rounded-xl text-4xl ${item.tone}`}>📦</div>
                <p className="mt-3 text-sm font-bold">{item.name}</p>
                <p className="mt-1 text-xs text-slate-500">{item.price}</p>
              </div>
            ))}
          </div>
        )}

        {scene.action === 'show_stores' && (
          <div className="grid gap-3 sm:grid-cols-2">
            {['Comercio local', 'Tienda participante'].map((name, index) => (
              <div key={name} className="flex items-center gap-4 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
                <div className="grid h-16 w-16 place-items-center rounded-xl bg-amber-100 text-3xl">{index ? '🏪' : '🛒'}</div>
                <div><p className="font-bold">{name}</p><p className="mt-1 text-xs text-slate-500">Perfil ilustrativo de tienda</p></div>
              </div>
            ))}
          </div>
        )}

        {scene.action === 'show_cart_preview' && (
          <div className="mx-auto max-w-lg rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3"><span className="font-bold">Resumen de selección</span><span className="text-xs text-slate-400">Ejemplo visual</span></div>
            <div className="flex items-center gap-3 py-4"><div className="grid h-12 w-12 place-items-center rounded-xl bg-amber-100">📦</div><div className="flex-1"><p className="text-sm font-bold">Artículo de muestra</p><p className="text-xs text-slate-500">Cantidad ilustrativa: 1</p></div><span className="text-xs font-semibold text-slate-500">Sin cobro</span></div>
            <div className="rounded-xl bg-slate-50 p-3 text-center text-xs font-bold text-slate-500">Demostración: no se crea ningún pedido ni pago.</div>
          </div>
        )}

        {scene.action === 'show_order_tracking_preview' && (
          <div className="mx-auto max-w-lg rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <p className="font-bold">Seguimiento ilustrativo</p>
            <div className="mt-5 grid grid-cols-3 gap-2 text-center text-xs">
              {['Recibido', 'En proceso', 'Entregado'].map((step, index) => <div key={step}><div className={`mx-auto mb-2 grid h-8 w-8 place-items-center rounded-full ${index === 0 ? 'bg-amber-400 text-slate-950' : 'bg-slate-100 text-slate-400'}`}>{index + 1}</div><span className="font-semibold text-slate-600">{step}</span></div>)}
            </div>
            <p className="mt-5 rounded-xl bg-slate-50 p-3 text-center text-xs text-slate-500">Estados ficticios para esta demostración.</p>
          </div>
        )}

        {(scene.action === 'show_home' || scene.action === 'overlay_text' || scene.action === 'highlight' || scene.action === 'wait') && (
          <div className="grid gap-3 sm:grid-cols-[1.2fr_.8fr]">
            <div className="flex min-h-40 flex-col justify-center rounded-2xl bg-slate-950 p-6 text-white">
              <span className="text-xs font-bold uppercase tracking-[.2em] text-amber-300">AlExpressVEN</span>
              <p className="mt-3 text-2xl font-black sm:text-3xl">Conecta. Explora. Compra.</p>
              <p className="mt-2 max-w-sm text-sm text-slate-300">El comercio local en una experiencia digital.</p>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="grid place-items-center rounded-2xl bg-amber-100 text-3xl">🏬</div>
              <div className="grid place-items-center rounded-2xl bg-sky-100 text-3xl">📦</div>
              <div className="grid place-items-center rounded-2xl bg-emerald-100 text-3xl">✨</div>
              <div className="grid place-items-center rounded-2xl bg-violet-100 text-3xl">📍</div>
            </div>
          </div>
        )}
      </div>

      {scene.emphasis !== 'none' && scene.action === 'highlight' && (
        <div className="pointer-events-none absolute inset-4 rounded-3xl border-4 border-amber-400 shadow-[0_0_0_999px_rgba(15,23,42,.08)]" />
      )}
      {(scene.title || scene.subtitle) && (
        <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-slate-950/95 via-slate-950/65 to-transparent px-6 pb-6 pt-16 text-white sm:px-10">
          {scene.title && <p className="text-2xl font-black sm:text-4xl">{scene.title}</p>}
          {scene.subtitle && <p className="mt-2 max-w-2xl text-sm text-white/85 sm:text-base">{scene.subtitle}</p>}
        </div>
      )}
    </div>
  );
}

export const TrailerDemoStage: React.FC<TrailerDemoStageProps> = ({ plan, onClose }) => {
  const [sceneIndex, setSceneIndex] = useState(0);
  const [playing, setPlaying] = useState(true);
  const [remainingMs, setRemainingMs] = useState(plan.scenes[0]?.durationMs ?? 1000);
  const [recording, setRecording] = useState(false);
  const [recordingError, setRecordingError] = useState('');
  const [recordedVideoUrl, setRecordedVideoUrl] = useState('');
  const recorderRef = useRef<MediaRecorder | null>(null);
  const captureStreamRef = useRef<MediaStream | null>(null);
  const recordingChunksRef = useRef<Blob[]>([]);
  const cancelledRecordingRef = useRef(false);
  const recordedUrlRef = useRef('');
  const scene = plan.scenes[sceneIndex];
  const totalMs = useMemo(() => plan.scenes.reduce((sum, item) => sum + item.durationMs, 0), [plan.scenes]);
  const elapsedMs = useMemo(() => plan.scenes.slice(0, sceneIndex).reduce((sum, item) => sum + item.durationMs, 0) + (scene ? scene.durationMs - remainingMs : 0), [plan.scenes, sceneIndex, scene, remainingMs]);
  const progress = totalMs > 0 ? Math.min(100, (elapsedMs / totalMs) * 100) : 0;

  useEffect(() => {
    return () => {
      cancelledRecordingRef.current = true;
      const recorder = recorderRef.current;
      if (recorder && recorder.state !== 'inactive') recorder.stop();
      captureStreamRef.current?.getTracks().forEach((track) => track.stop());
      captureStreamRef.current = null;
      if (recordedUrlRef.current) URL.revokeObjectURL(recordedUrlRef.current);
      recordedUrlRef.current = '';
    };
  }, []);

  useEffect(() => {
    setSceneIndex(0);
    setRemainingMs(plan.scenes[0]?.durationMs ?? 1000);
    setPlaying(true);
  }, [plan]);

  useEffect(() => {
    if (!playing || !scene) return;
    const tick = window.setInterval(() => {
      setRemainingMs((current) => Math.max(0, current - 100));
    }, 100);
    return () => window.clearInterval(tick);
  }, [playing, sceneIndex, scene]);

  useEffect(() => {
    if (!playing || !scene || remainingMs > 0) return;
    if (sceneIndex < plan.scenes.length - 1) {
      const nextIndex = sceneIndex + 1;
      setSceneIndex(nextIndex);
      setRemainingMs(plan.scenes[nextIndex].durationMs);
    } else {
      setPlaying(false);
    }
  }, [playing, remainingMs, scene, sceneIndex, plan.scenes]);

  const skip = () => {
    if (sceneIndex >= plan.scenes.length - 1) {
      setPlaying(false);
      return;
    }
    const nextIndex = sceneIndex + 1;
    setSceneIndex(nextIndex);
    setRemainingMs(plan.scenes[nextIndex].durationMs);
    setPlaying(true);
  };

  const releaseCapture = () => {
    captureStreamRef.current?.getTracks().forEach((track) => track.stop());
    captureStreamRef.current = null;
    recorderRef.current = null;
    setRecording(false);
  };

  const startRecording = async () => {
    setRecordingError('');
    if (!navigator.mediaDevices?.getDisplayMedia || typeof MediaRecorder === 'undefined') {
      setRecordingError('Este navegador no permite grabar la pantalla. Prueba con una versión reciente de Chrome o Edge.');
      return;
    }
    if (recording) return;
    setRecording(true);
    try {
      cancelledRecordingRef.current = false;
      recordingChunksRef.current = [];
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: { ideal: 30, max: 30 } },
        audio: false,
      });
      captureStreamRef.current = stream;
      const mimeType = [
        'video/webm;codecs=vp9',
        'video/webm;codecs=vp8',
        'video/webm',
      ].find((type) => MediaRecorder.isTypeSupported(type));
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      recorderRef.current = recorder;
      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) recordingChunksRef.current.push(event.data);
      };
      recorder.onerror = () => {
        cancelledRecordingRef.current = true;
        setRecordingError('La grabación tuvo un problema. Inténtalo de nuevo.');
        setPlaying(false);
        if (recorder.state !== 'inactive') recorder.stop();
        captureStreamRef.current?.getTracks().forEach((track) => track.stop());
      };
      recorder.onstop = () => {
        const tracks = captureStreamRef.current?.getTracks() ?? [];
        tracks.forEach((track) => track.stop());
        captureStreamRef.current = null;
        recorderRef.current = null;
        setRecording(false);
        if (!cancelledRecordingRef.current && recordingChunksRef.current.length > 0) {
          const blob = new Blob(recordingChunksRef.current, { type: recorder.mimeType || 'video/webm' });
          const url = URL.createObjectURL(blob);
          if (recordedUrlRef.current) URL.revokeObjectURL(recordedUrlRef.current);
          recordedUrlRef.current = url;
          setRecordedVideoUrl(url);
        }
      };
      stream.getVideoTracks()[0]?.addEventListener('ended', () => {
        if (recorder.state !== 'inactive') recorder.stop();
        setPlaying(false);
      }, { once: true });
      recorder.start(250);
      setSceneIndex(0);
      setRemainingMs(plan.scenes[0]?.durationMs ?? 1000);
      setPlaying(true);
    } catch (error) {
      const name = error instanceof Error ? error.name : '';
      setRecordingError(name === 'NotAllowedError'
        ? 'No se concedió permiso para compartir la pestaña o pantalla.'
        : 'No se pudo iniciar la grabación. Verifica los permisos del navegador.');
      releaseCapture();
    }
  };

  const stopRecording = () => {
    setPlaying(false);
    const recorder = recorderRef.current;
    if (recorder && recorder.state !== 'inactive') recorder.stop();
  };

  const cancelRecording = () => {
    cancelledRecordingRef.current = true;
    setPlaying(false);
    const recorder = recorderRef.current;
    if (recorder && recorder.state !== 'inactive') recorder.stop();
    else releaseCapture();
    recordingChunksRef.current = [];
    if (recordedUrlRef.current) URL.revokeObjectURL(recordedUrlRef.current);
    recordedUrlRef.current = '';
    setRecordedVideoUrl('');
    setRecordingError('');
  };

  useEffect(() => {
    if (!playing && remainingMs <= 0 && sceneIndex === plan.scenes.length - 1 && recording && recorderRef.current?.state === 'recording') {
      recorderRef.current.stop();
    }
  }, [playing, remainingMs, sceneIndex, plan.scenes.length, recording]);

  if (!scene) return null;

  return (
    <div className="fixed inset-0 z-[100] flex flex-col bg-slate-950/95 p-3 text-white backdrop-blur-sm sm:p-6" role="dialog" aria-modal="true" aria-label="Escenario de demostración del tráiler">
      <style>{'@keyframes trailerFade{from{opacity:0}to{opacity:1}}@keyframes trailerSlide{from{opacity:0;transform:translateX(3%)}to{opacity:1;transform:translateX(0)}}@keyframes trailerZoom{from{opacity:0;transform:scale(.96)}to{opacity:1;transform:scale(1)}}'}</style>
      <header className="mx-auto flex w-full max-w-6xl items-center justify-between gap-3 pb-4">
        <div className="min-w-0"><p className="truncate text-sm font-extrabold">{plan.title}</p><p className="text-xs text-slate-400">Escenario aislado · datos ficticios · sin operaciones reales</p></div>
        <button type="button" onClick={() => { if (recording) cancelRecording(); onClose(); }} className="rounded-xl border border-white/15 p-2 text-slate-300 transition hover:bg-white/10" aria-label="Cerrar escenario"><X className="h-5 w-5" /></button>
      </header>

      <main className="mx-auto flex min-h-0 w-full max-w-6xl flex-1 flex-col justify-center">
        <div className="mb-3 flex items-center justify-between text-xs text-slate-400"><span>ESCENA {sceneIndex + 1} / {plan.scenes.length}</span><span>{Math.ceil(remainingMs / 1000)} s</span></div>
        <div key={scene.id} className="overflow-hidden rounded-[28px] border border-white/10 bg-white p-1 shadow-2xl" style={{ aspectRatio: plan.aspectRatio, maxHeight: 'min(68vh, 760px)', animation: scene.transition === 'fade' ? 'trailerFade .55s ease both' : scene.transition === 'slide' ? 'trailerSlide .55s ease both' : scene.transition === 'zoom' ? 'trailerZoom .55s ease both' : 'none' }}>
          <SceneContent scene={scene} />
        </div>
        <div className="mt-4 h-1.5 overflow-hidden rounded-full bg-white/15"><div className="h-full rounded-full bg-amber-400 transition-[width] duration-100" style={{ width: `${progress}%` }} /></div>
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0"><p className="truncate text-sm font-bold">{scene.title || 'Demostración visual'}</p><p className="text-xs text-slate-400">{scene.transition} · {scene.emphasis}</p></div>
          <div className="flex flex-wrap items-center gap-2">
            {!recording && <button type="button" onClick={() => void startRecording()} className="flex items-center gap-2 rounded-xl bg-amber-400 px-3 py-2 text-sm font-bold text-slate-950 hover:bg-amber-300"><Video className="h-4 w-4" />Grabar tráiler</button>}
            {recording && <button type="button" onClick={stopRecording} className="flex items-center gap-2 rounded-xl bg-rose-500 px-3 py-2 text-sm font-bold text-white hover:bg-rose-400"><Square className="h-4 w-4" />Detener y guardar</button>}
            {recording && <button type="button" onClick={cancelRecording} className="rounded-xl bg-white/10 px-3 py-2 text-sm font-bold hover:bg-white/15">Cancelar</button>}
            <button type="button" disabled={recording} onClick={() => setPlaying((value) => !value)} className="flex items-center gap-2 rounded-xl bg-white/10 px-3 py-2 text-sm font-bold hover:bg-white/15 disabled:opacity-40">{playing ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}{playing ? 'Pausar' : 'Reanudar'}</button>
            <button type="button" disabled={recording} onClick={skip} className="flex items-center gap-2 rounded-xl bg-white/10 px-3 py-2 text-sm font-bold hover:bg-white/15 disabled:opacity-40"><SkipForward className="h-4 w-4" />Siguiente</button>
          </div>
        </div>
        <p className="mt-2 text-center text-[11px] text-slate-400">Al grabar, selecciona la pestaña de AlExpressVEN en el selector del navegador y permite compartirla. Se exporta en WebM.</p>
        {recordingError && <p role="alert" className="mt-3 flex items-center justify-center gap-2 text-xs font-semibold text-rose-300"><AlertCircle className="h-4 w-4" />{recordingError}</p>}
        {recordedVideoUrl && <div className="mt-4 flex flex-wrap items-center justify-center gap-3 rounded-xl border border-emerald-400/20 bg-emerald-400/10 p-3"><span className="text-xs font-semibold text-emerald-200">Grabación lista.</span><a href={recordedVideoUrl} download="alexpressve-trailer.webm" className="flex items-center gap-2 rounded-lg bg-emerald-400 px-3 py-2 text-xs font-extrabold text-slate-950"><Download className="h-4 w-4" />Descargar tráiler</a></div>}
        {!playing && sceneIndex === plan.scenes.length - 1 && !recording && <p className="mt-3 text-center text-xs font-semibold text-emerald-300">Demostración finalizada.</p>}
      </main>
    </div>
  );
};
