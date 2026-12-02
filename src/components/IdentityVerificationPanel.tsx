import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Camera,
  CheckCircle2,
  FileCheck2,
  IdCard,
  Loader2,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Square,
  Upload,
  Video,
} from 'lucide-react';
import { normalizeImageFileToDataUrl, verifyMerchantIdentityWithAi } from '../lib/api';
import type { IdentityVerificationResult, MerchantAccount } from '../types';

interface IdentityVerificationPanelProps {
  merchant: MerchantAccount;
  onMerchantUpdated: (merchant: MerchantAccount) => void;
}

const CHALLENGE_POOL = [
  'Gira lentamente tu rostro hacia la derecha por 2 segundos',
  'Gira lentamente tu rostro hacia la izquierda por 2 segundos',
  'Sonríe mirando directo a la cámara',
  'Inclina suavemente la cabeza hacia arriba y vuelve al centro',
  'Levanta una mano cerca del hombro mientras miras la cámara',
];

function pickRandomInstructions(): string[] {
  const pool = [...CHALLENGE_POOL];
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return ['Mira directamente de frente a la cámara con buena iluminación', pool[0], pool[1]];
}

export const IdentityVerificationPanel: React.FC<IdentityVerificationPanelProps> = ({
  merchant,
  onMerchantUpdated,
}) => {
  const requiresRifImage = merchant.docType === 'RIF';

  const [cedulaDataUrl, setCedulaDataUrl] = useState('');
  const [rifDataUrl, setRifDataUrl] = useState('');
  const [docError, setDocError] = useState<string | null>(null);

  const [instructions, setInstructions] = useState<string[]>(() => pickRandomInstructions());
  const [callState, setCallState] = useState<'idle' | 'requesting' | 'recording' | 'done'>('idle');
  const [activeStepIdx, setActiveStepIdx] = useState(0);
  const [countdownSec, setCountdownSec] = useState(0);
  const [cameraError, setCameraError] = useState<string | null>(null);

  const [faceFrames, setFaceFrames] = useState<string[]>([]);
  const [recordedVideoUrl, setRecordedVideoUrl] = useState<string | null>(null);
  const [videoDurationSec, setVideoDurationSec] = useState(0);

  const [verifying, setVerifying] = useState(false);
  const [verifyError, setVerifyError] = useState<string | null>(null);
  const [aiResult, setAiResult] = useState<IdentityVerificationResult | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timersRef = useRef<number[]>([]);
  const videoUrlRef = useRef<string | null>(null);
  const framesAccRef = useRef<string[]>([]);

  const clearAllTimers = () => {
    timersRef.current.forEach((t) => window.clearTimeout(t));
    timersRef.current = [];
  };

  const stopCameraTracks = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  };

  useEffect(() => {
    if (callState === 'recording' && videoRef.current && streamRef.current) {
      videoRef.current.srcObject = streamRef.current;
      videoRef.current.play().catch(() => undefined);
    }
  }, [callState]);

  useEffect(() => {
    return () => {
      clearAllTimers();
      if (recorderRef.current && recorderRef.current.state !== 'inactive') {
        try {
          recorderRef.current.stop();
        } catch {
          // ignore
        }
      }
      stopCameraTracks();
      if (videoUrlRef.current) {
        URL.revokeObjectURL(videoUrlRef.current);
      }
    };
  }, []);

  const handleUploadCedula = async (e: React.ChangeEvent<HTMLInputElement>) => {
    setDocError(null);
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const compressed = await normalizeImageFileToDataUrl(file, 980, 160000);
      setCedulaDataUrl(compressed);
    } catch (err) {
      setDocError(err instanceof Error ? err.message : 'Error al procesar la foto de Cédula.');
    } finally {
      e.target.value = '';
    }
  };

  const handleUploadRif = async (e: React.ChangeEvent<HTMLInputElement>) => {
    setDocError(null);
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const compressed = await normalizeImageFileToDataUrl(file, 980, 160000);
      setRifDataUrl(compressed);
    } catch (err) {
      setDocError(err instanceof Error ? err.message : 'Error al procesar la foto de RIF.');
    } finally {
      e.target.value = '';
    }
  };

  const captureFrameFromVideo = () => {
    const video = videoRef.current;
    if (!video || video.videoWidth === 0 || video.videoHeight === 0) return;
    const canvas = document.createElement('canvas');
    const maxW = 540;
    const scale = Math.min(1, maxW / video.videoWidth);
    canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
    canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.72);
    framesAccRef.current.push(dataUrl);
  };

  const finishVideoCall = (startedAt: number) => {
    clearAllTimers();
    if (framesAccRef.current.length < 2) {
      captureFrameFromVideo();
    }
    const elapsed = Math.max(3, (Date.now() - startedAt) / 1000);
    setVideoDurationSec(elapsed);

    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      try {
        recorderRef.current.stop();
      } catch {
        // ignore
      }
    }
    const captured = [...framesAccRef.current];
    stopCameraTracks();
    if (captured.length < 2) {
      setFaceFrames([]);
      setCallState('idle');
      setCameraError(
        'La cámara frontal no capturó cuadros válidos en este dispositivo. Verifica los permisos de cámara e inténtalo de nuevo.'
      );
      return;
    }
    setFaceFrames(captured);
    setCallState('done');
  };

  const openFrontCameraWithFallback = async (): Promise<MediaStream> => {
    const candidates: MediaStreamConstraints[] = [
      { video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } }, audio: false },
      { video: { facingMode: 'user' }, audio: false },
      { video: true, audio: false },
    ];
    let lastErr: unknown = null;
    for (const c of candidates) {
      try {
        return await navigator.mediaDevices.getUserMedia(c);
      } catch (err) {
        lastErr = err;
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error('CAMERA_UNAVAILABLE');
  };

  const startGuidedVideoCall = async () => {
    setCameraError(null);
    setVerifyError(null);
    setAiResult(null);

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setCameraError(
        'Tu navegador no permite acceso a la cámara en este contexto. Usa Chrome, Safari o Edge con cámara habilitada.'
      );
      return;
    }

    if (videoUrlRef.current) {
      URL.revokeObjectURL(videoUrlRef.current);
      videoUrlRef.current = null;
    }
    setRecordedVideoUrl(null);
    setFaceFrames([]);
    framesAccRef.current = [];
    chunksRef.current = [];
    clearAllTimers();
    stopCameraTracks();

    setCallState('requesting');
    try {
      const stream = await openFrontCameraWithFallback();
      streamRef.current = stream;
      setCallState('recording');
      setActiveStepIdx(0);
      setCountdownSec(8);

      if (typeof MediaRecorder !== 'undefined') {
        try {
          const recorder = new MediaRecorder(stream);
          recorderRef.current = recorder;
          recorder.ondataavailable = (ev) => {
            if (ev.data && ev.data.size > 0) {
              chunksRef.current.push(ev.data);
            }
          };
          recorder.onstop = () => {
            if (chunksRef.current.length > 0) {
              const blob = new Blob(chunksRef.current, { type: recorder.mimeType || 'video/webm' });
              const objUrl = URL.createObjectURL(blob);
              videoUrlRef.current = objUrl;
              setRecordedVideoUrl(objUrl);
            }
          };
          recorder.start(400);
        } catch {
          // Continue with canvas keyframes even if MediaRecorder codec fails on a device
        }
      }

      const startedAt = Date.now();
      // Step 0 frame capture at 1.8s
      timersRef.current.push(
        window.setTimeout(() => {
          captureFrameFromVideo();
        }, 1800)
      );
      // Step 1 at 2.6s, capture at 4.4s
      timersRef.current.push(
        window.setTimeout(() => {
          setActiveStepIdx(1);
        }, 2600)
      );
      timersRef.current.push(
        window.setTimeout(() => {
          captureFrameFromVideo();
        }, 4400)
      );
      // Step 2 at 5.2s, capture at 7.0s
      timersRef.current.push(
        window.setTimeout(() => {
          setActiveStepIdx(2);
        }, 5200)
      );
      timersRef.current.push(
        window.setTimeout(() => {
          captureFrameFromVideo();
        }, 7000)
      );

      for (let s = 1; s <= 7; s++) {
        timersRef.current.push(
          window.setTimeout(() => {
            setCountdownSec(Math.max(0, 8 - s));
          }, s * 1000)
        );
      }

      timersRef.current.push(
        window.setTimeout(() => {
          finishVideoCall(startedAt);
        }, 7800)
      );
    } catch (err) {
      stopCameraTracks();
      setCallState('idle');
      const msg = err instanceof Error ? err.message : '';
      if (msg.toLowerCase().includes('permission') || msg.toLowerCase().includes('denied') || msg.toLowerCase().includes('notallowed')) {
        setCameraError(
          'Permiso de cámara denegado. Permite el uso de la cámara frontal en tu navegador para completar la videollamada de verificación.'
        );
      } else {
        setCameraError(
          'No se pudo iniciar la cámara frontal. Verifica que no esté ocupada por otra aplicación e inténtalo de nuevo.'
        );
      }
    }
  };

  const handleManualStop = () => {
    clearAllTimers();
    if (framesAccRef.current.length < 2) {
      captureFrameFromVideo();
    }
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      try {
        recorderRef.current.stop();
      } catch {
        // ignore
      }
    }
    stopCameraTracks();
    setFaceFrames([...framesAccRef.current]);
    setVideoDurationSec((prev) => Math.max(prev, 3));
    setCallState(framesAccRef.current.length >= 2 ? 'done' : 'idle');
    if (framesAccRef.current.length < 2) {
      setCameraError('La videollamada fue detenida muy pronto. Completa las 3 instrucciones seguidas (~8 s).');
    }
  };

  const handleSubmitVerification = async () => {
    setVerifyError(null);
    setAiResult(null);

    if (!cedulaDataUrl) {
      setVerifyError('Debes subir una foto clara de tu Cédula de Identidad.');
      return;
    }
    if (requiresRifImage && !rifDataUrl) {
      setVerifyError('Debes subir la foto de tu comprobante RIF vigente del SENIAT.');
      return;
    }
    if (faceFrames.length < 2) {
      setVerifyError('Completa primero la videollamada facial guiada siguiendo las 3 instrucciones.');
      return;
    }

    setVerifying(true);
    try {
      const { result, merchant: updatedMerchant } = await verifyMerchantIdentityWithAi({
        merchant,
        cedulaImage: cedulaDataUrl,
        rifImage: rifDataUrl || undefined,
        faceFrames,
        instructions,
        videoDurationSec,
      });

      setAiResult(result);
      if (result.verified && updatedMerchant) {
        onMerchantUpdated(updatedMerchant);
      }
    } catch (err) {
      setVerifyError(
        err instanceof Error
          ? err.message
          : 'Las IAs de verificación no están disponibles en este momento. Por favor, inténtalo más tarde.'
      );
    } finally {
      setVerifying(false);
    }
  };

  return (
    <div className="space-y-6">
      <section className="rounded-2xl bg-amber-50 border border-amber-200 p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-start gap-3">
          <ShieldAlert className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
          <div>
            <h2 className="font-display text-lg font-bold text-slate-950">
              Verifica tu cuenta con la IA de AlExpressVE
            </h2>
            <p className="text-sm text-slate-700 mt-0.5">
              Todas las cuentas nuevas inician sin verificar. Completa estos documentos y la videollamada guiada para activar tu insignia de comercio verificado ante los clientes; una vez aprobada, este apartado desaparecerá.
            </p>
          </div>
        </div>
        <span className="text-xs font-mono font-bold text-amber-800 whitespace-nowrap">
          {merchant.docType} · {merchant.docNumber}
        </span>
      </section>

      {/* Paso 1: Documentos */}
      <section className="bg-white border border-slate-200 rounded-2xl p-6 space-y-5">
        <div className="flex items-center gap-2.5 pb-3 border-b border-slate-100">
          <IdCard className="w-5 h-5 text-rose-600 shrink-0" />
          <div>
            <h3 className="font-display text-base font-bold text-slate-950">
              1. Fotografías de Cédula {requiresRifImage ? 'y RIF' : '(y RIF opcional)'}
            </h3>
            <p className="text-xs text-slate-500">
              Asegúrate de que el texto, fotografía y datos sean completamente legibles y sin reflejos.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="p-4 rounded-xl border border-slate-200 bg-slate-50 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="kyc-cedula" className="text-sm font-bold text-slate-900">
                Foto de Cédula de Identidad *
              </label>
              {cedulaDataUrl && (
                <span className="text-xs font-semibold text-emerald-700 inline-flex items-center gap-1">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  Lista
                </span>
              )}
            </div>
            <label
              htmlFor="kyc-cedula"
              className="flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-100 text-xs font-bold text-slate-800 cursor-pointer"
            >
              <Upload className="w-4 h-4 text-rose-600" />
              {cedulaDataUrl ? 'Cambiar foto de Cédula' : 'Subir foto de Cédula'}
            </label>
            <input
              id="kyc-cedula"
              type="file"
              accept="image/*"
              onChange={handleUploadCedula}
              className="sr-only"
            />
            {cedulaDataUrl && (
              <img
                src={cedulaDataUrl}
                alt="Vista previa de Cédula"
                className="w-full h-40 object-contain rounded-lg border border-slate-200 bg-white"
              />
            )}
          </div>

          <div className="p-4 rounded-xl border border-slate-200 bg-slate-50 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="kyc-rif" className="text-sm font-bold text-slate-900">
                Foto del Comprobante RIF {requiresRifImage ? '*' : '(opcional)'}
              </label>
              {rifDataUrl && (
                <span className="text-xs font-semibold text-emerald-700 inline-flex items-center gap-1">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  Listo
                </span>
              )}
            </div>
            <label
              htmlFor="kyc-rif"
              className="flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-100 text-xs font-bold text-slate-800 cursor-pointer"
            >
              <FileCheck2 className="w-4 h-4 text-rose-600" />
              {rifDataUrl ? 'Cambiar foto de RIF' : 'Subir foto de RIF'}
            </label>
            <input
              id="kyc-rif"
              type="file"
              accept="image/*"
              onChange={handleUploadRif}
              className="sr-only"
            />
            {rifDataUrl ? (
              <img
                src={rifDataUrl}
                alt="Vista previa de RIF"
                className="w-full h-40 object-contain rounded-lg border border-slate-200 bg-white"
              />
            ) : (
              <p className="text-xs text-slate-500">
                {requiresRifImage
                  ? 'Obligatorio para validar que el RIF coincide con tu comprobante SENIAT.'
                  : 'Si aún no tienes RIF, puedes verificar solo con tu Cédula y actualizarlo luego en Configuración.'}
              </p>
            )}
          </div>
        </div>

        {docError && (
          <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-900 flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />
            <span>{docError}</span>
          </div>
        )}
      </section>

      {/* Paso 2: Videollamada guiada con IA */}
      <section className="bg-white border border-slate-200 rounded-2xl p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-100">
          <div className="flex items-center gap-2.5">
            <Video className="w-5 h-5 text-rose-600 shrink-0" />
            <div>
              <h3 className="font-display text-base font-bold text-slate-950">
                2. Videollamada facial guiada por IA
              </h3>
              <p className="text-xs text-slate-500">
                Sigue las 3 instrucciones frente a tu cámara (~8 segundos). La IA analizará tu video en vivo.
              </p>
            </div>
          </div>

          {callState === 'idle' && (
            <button
              type="button"
              onClick={() => setInstructions(pickRandomInstructions())}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-xs font-semibold text-slate-700 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Nuevas instrucciones
            </button>
          )}
        </div>

        <ol className="grid grid-cols-1 md:grid-cols-3 gap-3">
          {instructions.map((ins, idx) => {
            const isCurrent = callState === 'recording' && activeStepIdx === idx;
            const isDone =
              callState === 'done' || (callState === 'recording' && activeStepIdx > idx);
            return (
              <li
                key={idx}
                className={`p-3.5 rounded-xl border text-xs transition-colors ${
                  isCurrent
                    ? 'bg-rose-50 border-rose-500 text-rose-950 font-bold'
                    : isDone
                      ? 'bg-emerald-50 border-emerald-300 text-emerald-900 font-semibold'
                      : 'bg-slate-50 border-slate-200 text-slate-700'
                }`}
              >
                <span className="block font-mono text-[11px] opacity-75 mb-1">
                  Instrucción #{idx + 1}
                </span>
                <span>{ins}</span>
              </li>
            );
          })}
        </ol>

        {cameraError && (
          <div className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-xs text-red-900 flex items-start gap-2">
            <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
            <span>{cameraError}</span>
          </div>
        )}

        {callState === 'idle' && (
          <div className="rounded-2xl border border-slate-200 bg-slate-950 text-white p-8 text-center space-y-4">
            <Camera className="w-10 h-10 text-rose-400 mx-auto" />
            <div className="max-w-md mx-auto space-y-1">
              <p className="font-display font-bold text-base">
                Listo para iniciar la videollamada de verificación
              </p>
              <p className="text-xs text-slate-300">
                Ubícate en un lugar iluminado, sin lentes oscuros ni tapabocas, y sigue cada instrucción en pantalla.
              </p>
            </div>
            <button
              type="button"
              onClick={startGuidedVideoCall}
              className="inline-flex items-center gap-2 px-5 py-3 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-sm font-bold cursor-pointer"
            >
              <Video className="w-4 h-4" />
              Iniciar videollamada con IA
            </button>
          </div>
        )}

        {callState === 'requesting' && (
          <div className="rounded-2xl border border-slate-200 bg-slate-950 text-white p-10 text-center space-y-3">
            <Loader2 className="w-8 h-8 animate-spin text-rose-400 mx-auto" />
            <p className="text-sm font-semibold">Conectando cámara frontal para videollamada...</p>
          </div>
        )}

        {callState === 'recording' && (
          <div className="rounded-2xl overflow-hidden border border-slate-800 bg-slate-950 text-white space-y-4 p-4">
            <div className="relative aspect-video max-h-[360px] mx-auto rounded-xl overflow-hidden bg-black">
              <video
                ref={videoRef}
                autoPlay
                playsInline
                muted
                className="w-full h-full object-cover scale-x-[-1]"
              />
              <div className="absolute top-3 left-3 px-2.5 py-1 rounded-lg bg-rose-600 text-white text-xs font-bold flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-white animate-pulse" />
                EN VIVO · {countdownSec}s
              </div>
              <div className="absolute bottom-3 inset-x-3 p-3 rounded-xl bg-slate-950/85 border border-slate-700 text-center">
                <p className="text-[11px] font-mono text-amber-300">
                  PASO {activeStepIdx + 1} DE 3
                </p>
                <p className="text-sm sm:text-base font-bold text-white mt-0.5">
                  {instructions[activeStepIdx]}
                </p>
              </div>
            </div>
            <div className="flex justify-center">
              <button
                type="button"
                onClick={handleManualStop}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-bold text-white cursor-pointer"
              >
                <Square className="w-3.5 h-3.5" />
                Detener cámara
              </button>
            </div>
          </div>
        )}

        {callState === 'done' && (
          <div className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-center">
              {recordedVideoUrl && (
                <div className="rounded-xl overflow-hidden border border-slate-200 bg-black">
                  <video
                    src={recordedVideoUrl}
                    controls
                    playsInline
                    className="w-full max-h-60 object-contain"
                  />
                </div>
              )}
              <div className="space-y-2">
                <p className="text-xs font-bold text-emerald-700 flex items-center gap-1.5">
                  <CheckCircle2 className="w-4 h-4" />
                  Videollamada grabada ({faceFrames.length} cuadros faciales capturados)
                </p>
                <div className="grid grid-cols-3 gap-2">
                  {faceFrames.map((frame, i) => (
                    <img
                      key={i}
                      src={frame}
                      alt={`Captura facial ${i + 1}`}
                      className="aspect-square w-full object-cover rounded-lg border border-slate-200"
                    />
                  ))}
                </div>
                <button
                  type="button"
                  onClick={startGuidedVideoCall}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-slate-100 hover:bg-slate-200 text-xs font-bold text-slate-800 cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  Grabar videollamada nuevamente
                </button>
              </div>
            </div>
          </div>
        )}
      </section>

      {/* Paso 3: Enviar verificación */}
      <section className="bg-white border border-slate-200 rounded-2xl p-6 space-y-4">
        {verifyError && (
          <div
            role="alert"
            className="p-4 rounded-xl bg-red-50 border border-red-200 text-sm text-red-900 flex items-start gap-2.5"
          >
            <AlertCircle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
            <span>{verifyError}</span>
          </div>
        )}

        {aiResult && !aiResult.verified && (
          <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 text-sm text-amber-950 space-y-2">
            <div className="flex items-start gap-2 font-bold">
              <AlertCircle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
              <span>La IA no pudo aprobar esta verificación todavía</span>
            </div>
            <p className="text-xs text-amber-900 pl-6">{aiResult.reason}</p>
            {aiResult.checklist && (
              <div className="pl-6 flex flex-wrap gap-3 text-xs font-semibold">
                <span className={aiResult.checklist.cedulaMatch ? 'text-emerald-700' : 'text-red-700'}>
                  Cédula: {aiResult.checklist.cedulaMatch ? 'Aprobada' : 'Repetir foto'}
                </span>
                <span>·</span>
                <span className={aiResult.checklist.rifMatch ? 'text-emerald-700' : 'text-red-700'}>
                  RIF: {aiResult.checklist.rifMatch ? 'Aprobado' : 'Repetir foto'}
                </span>
                <span>·</span>
                <span className={aiResult.checklist.livenessMatch ? 'text-emerald-700' : 'text-red-700'}>
                  Videollamada facial: {aiResult.checklist.livenessMatch ? 'Aprobada' : 'Repetir videollamada'}
                </span>
              </div>
            )}
          </div>
        )}

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <p className="text-xs text-slate-600 max-w-xl">
            Si las IAs están saturadas o sin servicio temporalmente, el sistema rechazará el intento y deberás volver a intentarlo más tarde (la verificación nunca se omite).
          </p>
          <button
            type="button"
            disabled={verifying || !cedulaDataUrl || (requiresRifImage && !rifDataUrl) || faceFrames.length < 2}
            onClick={handleSubmitVerification}
            className="inline-flex items-center justify-center gap-2 px-6 py-3 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-sm font-bold rounded-xl cursor-pointer whitespace-nowrap"
          >
            {verifying ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                Verificando con IA...
              </>
            ) : (
              <>
                <ShieldCheck className="w-4 h-4" />
                Enviar y verificar cuenta
              </>
            )}
          </button>
        </div>
      </section>
    </div>
  );
};
