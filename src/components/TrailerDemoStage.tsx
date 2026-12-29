import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, Download, Pause, Play, SkipForward, Square, Video, X } from 'lucide-react';
import type { TrailerDirectorPlan, TrailerScene } from '../../server/trailerDirector';
import type { CategoryRecord, Product } from '../types';

interface TrailerDemoStageProps {
  plan: TrailerDirectorPlan;
  onClose: () => void;
}

interface TrailerCatalogSnapshot {
  products: Product[];
  categories: CategoryRecord[];
  stores: Array<{ id: string; storeName: string; logoUrl: string; description: string }>;
}

interface TrailerDemoStageProps {
  plan: TrailerDirectorPlan;
  catalog: TrailerCatalogSnapshot;
  onClose: () => void;
}

function moneyLabel(product: Product): string {
  const currency = product.currency === 'VES' ? 'VES' : 'USD';
  try {
    return new Intl.NumberFormat('es-VE', { style: 'currency', currency, maximumFractionDigits: 2 }).format(product.price);
  } catch {
    return `${product.price.toFixed(2)} ${currency}`;
  }
}

function SceneContent({ scene, catalog }: { scene: TrailerScene; catalog: TrailerCatalogSnapshot }) {
  const [pulse, setPulse] = useState(false);
  useEffect(() => {
    setPulse(false);
    const id = window.setTimeout(() => setPulse(true), 80);
    return () => window.clearTimeout(id);
  }, [scene.id]);

  const products = catalog.products.filter((product) => product.available && product.adminApproved === true && !product.moderatedBlocked);
  const featuredProducts = scene.action === 'show_offers'
    ? products.filter((product) => product.isOffer).slice(0, 3)
    : products.slice(0, 3);
  const heading =
    scene.action === 'show_categories' ? 'Explora por categorías'
      : scene.action === 'show_stores' ? 'Comercios de la plataforma'
        : scene.action === 'show_products' ? 'Productos reales del catálogo'
          : scene.action === 'show_offers' ? 'Ofertas disponibles'
            : scene.action === 'show_cart_preview' ? 'Tu selección, organizada'
              : scene.action === 'show_order_tracking_preview' ? 'Seguimiento de pedidos'
                : 'AlExpressVEN: comercio conectado';

  const ProductCards = () => (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
      {featuredProducts.map((product, index) => (
        <div key={product.id} className={`overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm transition duration-500 ${pulse && index === 0 ? 'ring-4 ring-amber-300' : ''}`}>
          <div className="grid h-32 place-items-center overflow-hidden bg-slate-100">
            {product.imageUrl ? <img src={product.imageUrl} alt={product.name} className="h-full w-full object-contain" /> : <span className="text-4xl">📦</span>}
          </div>
          <div className="p-3">
            <p className="line-clamp-2 text-sm font-extrabold">{product.name}</p>
            <p className="mt-1 text-[11px] text-slate-500">{product.storeName} · {product.category}</p>
            <p className="mt-2 text-sm font-black text-amber-700">{moneyLabel(product)}</p>
            {product.isOffer && <span className="mt-2 inline-flex rounded-full bg-rose-50 px-2 py-1 text-[10px] font-bold text-rose-700">Oferta</span>}
          </div>
        </div>
      ))}
      {featuredProducts.length === 0 && <div className="col-span-full rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center text-sm text-slate-500">No hay productos aprobados para mostrar en esta categoría.</div>}
    </div>
  );

  return (
    <div className="relative h-full min-h-[360px] overflow-hidden rounded-[26px] bg-slate-50 text-slate-900">
      <div className="flex items-center justify-between border-b border-slate-200 bg-white px-5 py-3">
        <div className="flex items-center gap-2">
          <div className="grid h-8 w-8 place-items-center rounded-xl bg-amber-400 font-black">A</div>
          <span className="font-extrabold tracking-tight">AlExpress<span className="text-amber-500">VE</span>N</span>
        </div>
        <span className="rounded-full bg-slate-100 px-3 py-1 text-[10px] font-bold text-slate-500">VISTA DE TRÁILER</span>
      </div>

      <div className="p-5 sm:p-8">
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-xs font-bold uppercase tracking-[.18em] text-amber-600">Marketplace omnicanal venezolano</p>
            <h2 className="mt-2 text-2xl font-black tracking-tight sm:text-4xl">{heading}</h2>
            <p className="mt-2 max-w-xl text-sm text-slate-500">Contenido basado en información pública y productos aprobados de la plataforma.</p>
          </div>
          <div className="hidden rounded-2xl bg-amber-100 px-4 py-3 text-3xl sm:block">🛍️</div>
        </div>

        {scene.action === 'show_categories' && (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {catalog.categories.slice(0, 8).map((item, index) => (
              <div key={item.id} className={`rounded-2xl border border-slate-200 bg-white p-4 shadow-sm transition duration-500 ${pulse && index === 0 ? 'ring-4 ring-amber-300' : ''}`}>
                <div className="mb-4 grid h-14 place-items-center rounded-xl bg-amber-50 text-2xl">{['🛒', '📱', '🏠', '👕', '🥫', '🎁', '💻', '✨'][index % 8]}</div>
                <p className="text-sm font-bold">{item.name}</p>
                <p className="mt-1 text-[10px] text-slate-500">{item.subcategories.slice(0, 2).join(' · ')}</p>
              </div>
            ))}
            {catalog.categories.length === 0 && <p className="col-span-full rounded-xl bg-white p-6 text-center text-sm text-slate-500">No hay categorías activas disponibles.</p>}
          </div>
        )}

        {(scene.action === 'show_products' || scene.action === 'show_offers') && <ProductCards />}

        {scene.action === 'show_stores' && (
          <div className="grid gap-3 sm:grid-cols-2">
            {catalog.stores.map((store) => (
              <div key={store.id} className="flex items-center gap-4 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
                <div className="grid h-16 w-16 shrink-0 place-items-center overflow-hidden rounded-xl bg-amber-100 text-3xl">
                  {store.logoUrl ? <img src={store.logoUrl} alt={store.storeName} className="h-full w-full object-cover" /> : '🏪'}
                </div>
                <div className="min-w-0"><p className="truncate font-bold">{store.storeName}</p><p className="mt-1 line-clamp-2 text-xs text-slate-500">{store.description || 'Comercio verificado en AlExpressVEN'}</p></div>
              </div>
            ))}
            {catalog.stores.length === 0 && <p className="col-span-full rounded-xl bg-white p-6 text-center text-sm text-slate-500">No hay comercios verificados disponibles para mostrar.</p>}
          </div>
        )}

        {scene.action === 'show_cart_preview' && (
          <div className="mx-auto max-w-lg rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3"><span className="font-bold">Resumen visual del carrito</span><span className="text-xs text-slate-400">Sin operación real</span></div>
            {products.slice(0, 2).map((product) => <div key={product.id} className="flex items-center gap-3 border-b border-slate-100 py-3"><div className="grid h-12 w-12 shrink-0 place-items-center overflow-hidden rounded-xl bg-amber-50">{product.imageUrl ? <img src={product.imageUrl} alt="" className="h-full w-full object-contain" /> : '📦'}</div><div className="min-w-0 flex-1"><p className="truncate text-sm font-bold">{product.name}</p><p className="text-xs text-slate-500">{product.storeName}</p></div><span className="text-xs font-bold">{moneyLabel(product)}</span></div>)}
            <div className="mt-3 rounded-xl bg-slate-50 p-3 text-center text-xs font-bold text-slate-500">Previsualización ilustrativa; no crea pedidos ni pagos.</div>
          </div>
        )}

        {scene.action === 'show_order_tracking_preview' && (
          <div className="mx-auto max-w-lg rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <p className="font-bold">Etapas de seguimiento</p>
            <div className="mt-5 grid grid-cols-3 gap-2 text-center text-xs">
              {['Pedido recibido', 'Preparación', 'Entrega'].map((step, index) => <div key={step}><div className={`mx-auto mb-2 grid h-8 w-8 place-items-center rounded-full ${index === 0 ? 'bg-amber-400 text-slate-950' : 'bg-slate-100 text-slate-400'}`}>{index + 1}</div><span className="font-semibold text-slate-600">{step}</span></div>)}
            </div>
            <p className="mt-5 rounded-xl bg-slate-50 p-3 text-center text-xs text-slate-500">Secuencia explicativa, no representa un pedido real.</p>
          </div>
        )}

        {(scene.action === 'show_home' || scene.action === 'overlay_text' || scene.action === 'highlight' || scene.action === 'wait') && (
          <div className="space-y-4">
            <div className="flex min-h-40 flex-col justify-center rounded-2xl bg-slate-950 p-6 text-white">
              <span className="text-xs font-bold uppercase tracking-[.2em] text-amber-300">AlExpressVEN</span>
              <p className="mt-3 text-2xl font-black sm:text-3xl">Conecta. Explora. Compra.</p>
              <p className="mt-2 max-w-sm text-sm text-slate-300">Descubre comercios y productos aprobados en una sola experiencia digital.</p>
            </div>
            <ProductCards />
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

export const TrailerDemoStage: React.FC<TrailerDemoStageProps> = ({ plan, catalog, onClose }) => {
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
          <SceneContent scene={scene} catalog={catalog} />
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
