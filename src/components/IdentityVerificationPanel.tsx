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
import { normalizeImageFileToDataUrl, submitMerchantVerificationToAdmin } from '../lib/api';
import {
  captureLitVideoFrame,
  listVideoCameras,
  mapCameraErrorToSpanish,
  openCameraStream,
  waitForVideoFrameReady,
  type VideoCameraDevice,
} from '../lib/camera';
import { openAppPermissionsPrompt } from '../lib/device';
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
  const [documentAiConsent, setDocumentAiConsent] = useState(false);
  const [verifyError, setVerifyError] = useState<string | null>(null);
  const [submittedNotice, setSubmittedNotice] = useState<string | null>(null);
  const [aiResult, setAiResult] = useState<IdentityVerificationResult | null>(null);
  const [cameras, setCameras] = useState<VideoCameraDevice[]>([]);
  const [selectedCameraId, setSelectedCameraId] = useState('');
  const [warmingUpCamera, setWarmingUpCamera] = useState(false);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timersRef = useRef<number[]>([]);
  const videoUrlRef = useRef<string | null>(null);
  const framesAccRef = useRef<string[]>([]);
  const darkFramesCountRef = useRef(0);
  const callRunIdRef = useRef(0);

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
    void listVideoCameras().then(setCameras);
  }, []);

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
    const res = captureLitVideoFrame(videoRef.current, 540);
    if (res.ok && res.dataUrl) {
      framesAccRef.current.push(res.dataUrl);
      return;
    }
    if (res.tooDark) {
      darkFramesCountRef.current += 1;
    }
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
    setWarmingUpCamera(false);
    if (captured.length < 2) {
      setFaceFrames([]);
      setCallState('idle');
      if (darkFramesCountRef.current > 0) {
        setCameraError(
          'Tu cámara devolvió una imagen completamente oscura o cubierta. Destapa el lente, mejora la iluminación o selecciona otra cámara.'
        );
      } else {
        setCameraError(
          'La cámara frontal no capturó cuadros válidos en este dispositivo. Verifica los permisos o cambia de cámara e inténtalo de nuevo.'
        );
      }
      return;
    }
    setFaceFrames(captured);
    setCallState('done');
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
    const runId = ++callRunIdRef.current;
    setRecordedVideoUrl(null);
    setFaceFrames([]);
    framesAccRef.current = [];
    darkFramesCountRef.current = 0;
    chunksRef.current = [];
    clearAllTimers();
    stopCameraTracks();

    setCallState('requesting');
    setWarmingUpCamera(true);
    try {
      const stream = await openCameraStream(selectedCameraId || undefined);
      if (runId !== callRunIdRef.current) {
        stream.getTracks().forEach((tr) => tr.stop());
        return;
      }
      streamRef.current = stream;
      void listVideoCameras().then(setCameras);
      setCallState('recording');
      setActiveStepIdx(0);
      setCountdownSec(8);

      // Espera a que el elemento <video> monte y emita cuadros reales antes de iniciar los retos
      await new Promise((r) => window.setTimeout(r, 60));
      if (runId !== callRunIdRef.current) return;
      if (videoRef.current) {
        await waitForVideoFrameReady(videoRef.current, 4000);
      }
      if (runId !== callRunIdRef.current || !streamRef.current) return;
      setWarmingUpCamera(false);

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
      timersRef.current.push(window.setTimeout(() => captureFrameFromVideo(), 1600));
      timersRef.current.push(window.setTimeout(() => setActiveStepIdx(1), 2500));
      timersRef.current.push(window.setTimeout(() => captureFrameFromVideo(), 4300));
      timersRef.current.push(window.setTimeout(() => setActiveStepIdx(2), 5100));
      timersRef.current.push(window.setTimeout(() => captureFrameFromVideo(), 6900));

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
      setWarmingUpCamera(false);
      setCallState('idle');
      setCameraError(mapCameraErrorToSpanish(err));
    }
  };

  const handleManualStop = () => {
    callRunIdRef.current += 1;
    clearAllTimers();
    setWarmingUpCamera(false);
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
    setSubmittedNotice(null);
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
      const { result, merchant: updatedMerchant, submittedToAdmin } = await submitMerchantVerificationToAdmin({
        merchant,
        cedulaImage: cedulaDataUrl,
        rifImage: rifDataUrl || undefined,
        faceFrames,
        instructions,
        videoDurationSec,
        documentAiConsentAccepted: documentAiConsent,
      });

      setAiResult(result);
      if (updatedMerchant) {
        onMerchantUpdated(updatedMerchant);
      }
      if (submittedToAdmin) {
        setSubmittedNotice(
          `Tu verificación (${merchant.docType}: ${merchant.docNumber}) fue enviada a la Consola de Administración. Se activará la insignia verificada apenas un administrador la apruebe.`
        );
      }
    } catch (err) {
      setVerifyError(
        err instanceof Error
          ? err.message
          : 'No se pudo enviar la verificación en este momento. Por favor, inténtalo más tarde.'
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
              Verifica tu cuenta y RIF en la Consola de Administración
            </h2>
            <p className="text-sm text-slate-700 mt-0.5">
              Todas las cuentas nuevas inician sin verificar. Completa estos documentos y la videollamada guiada para enviar tu expediente de RIF/Cédula a revisión administrativa.
            </p>
          </div>
        </div>
        <span className="text-xs font-mono font-bold text-amber-800 whitespace-nowrap">
          {merchant.docType} · {merchant.docNumber}
        </span>
      </section>

      {merchant.verificationStatus === 'pending_review' && (
        <div className="rounded-2xl bg-sky-50 border border-sky-200 p-4 flex items-start gap-3 text-xs text-sky-950">
          <ShieldCheck className="w-5 h-5 text-sky-700 shrink-0 mt-0.5" />
          <div>
            <p className="font-bold text-sm">Verificación enviada a la Consola de Administración</p>
            <p className="mt-0.5">
              {merchant.verificationSummary ||
                'Tus recaudos de RIF / Cédula y biometría están en cola de revisión administrativa.'}
            </p>
          </div>
        </div>
      )}

      {merchant.verificationStatus === 'rejected' && (
        <div className="rounded-2xl bg-red-50 border border-red-200 p-4 flex items-start gap-3 text-xs text-red-950">
          <AlertCircle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
          <div>
            <p className="font-bold text-sm">Verificación anterior rechazada por Administración</p>
            <p className="mt-0.5">
              {merchant.verificationRejectionReason ||
                merchant.verificationSummary ||
                'Corrige las fotografías solicitadas y vuelve a enviar tu verificación.'}
            </p>
          </div>
        </div>
      )}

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

      {/* Paso 2: Videollamada guiada para revisión administrativa */}
      <section className="bg-white border border-slate-200 rounded-2xl p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-100">
          <div className="flex items-center gap-2.5">
            <Video className="w-5 h-5 text-rose-600 shrink-0" />
            <div>
              <h3 className="font-display text-base font-bold text-slate-950">
                2. Videollamada facial de verificación
              </h3>
              <p className="text-xs text-slate-500">
                Sigue las 3 instrucciones frente a tu cámara (~8 segundos). Un administrador humano revisará tu video y documentos.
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
          <div className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-xs text-red-900 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-start gap-2">
              <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
              <span>{cameraError}</span>
            </div>
            <button
              type="button"
              onClick={() =>
                openAppPermissionsPrompt({
                  focusPermission: 'camera',
                  title: 'Habilitar Cámara en AlExpressVE',
                })
              }
              className="px-3 py-1.5 rounded-lg bg-amber-400 hover:bg-amber-300 text-slate-950 text-xs font-extrabold cursor-pointer shrink-0"
            >
              Habilitar
            </button>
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
            {cameras.length > 1 && (
              <div className="max-w-xs mx-auto text-left">
                <label
                  htmlFor="merchant-camera-select"
                  className="block text-[11px] font-semibold text-slate-300 mb-1"
                >
                  Seleccionar cámara
                </label>
                <select
                  id="merchant-camera-select"
                  value={selectedCameraId}
                  onChange={(e) => setSelectedCameraId(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 text-xs text-white focus:outline-none focus:ring-2 focus:ring-rose-500"
                >
                  <option value="">Cámara frontal automática</option>
                  {cameras.map((cam) => (
                    <option key={cam.deviceId} value={cam.deviceId}>
                      {cam.label}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <button
              type="button"
              onClick={startGuidedVideoCall}
              className="inline-flex items-center gap-2 px-5 py-3 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-sm font-bold cursor-pointer"
            >
              <Video className="w-4 h-4" />
              Iniciar videollamada de verificación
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
                {warmingUpCamera ? 'AJUSTANDO CÁMARA...' : `EN VIVO · ${countdownSec}s`}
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

        {submittedNotice && (
          <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 text-sm text-emerald-950 flex items-start gap-2.5">
            <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
            <span>{submittedNotice}</span>
          </div>
        )}

        {aiResult && !submittedNotice && !aiResult.verified && (
          <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 text-sm text-amber-950 space-y-2">
            <div className="flex items-start gap-2 font-bold">
              <AlertCircle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
              <span>Estado de envío a Administración</span>
            </div>
            <p className="text-xs text-amber-900 pl-6">{aiResult.reason}</p>
            {aiResult.checklist && (
              <div className="pl-6 flex flex-wrap gap-3 text-xs font-semibold">
                <span className={aiResult.checklist.cedulaMatch ? 'text-emerald-700' : 'text-red-700'}>
                  Cédula: {aiResult.checklist.cedulaMatch ? 'Cargada' : 'Faltante'}
                </span>
                <span>·</span>
                <span className={aiResult.checklist.rifMatch ? 'text-emerald-700' : 'text-red-700'}>
                  RIF: {aiResult.checklist.rifMatch ? 'Cargado' : 'Faltante'}
                </span>
                <span>·</span>
                <span className={aiResult.checklist.livenessMatch ? 'text-emerald-700' : 'text-red-700'}>
                  Videollamada facial: {aiResult.checklist.livenessMatch ? 'Completada' : 'Pendiente'}
                </span>
              </div>
            )}
          </div>
        )}

        <label className="flex items-start gap-2.5 p-3 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-700 cursor-pointer">
          <input
            type="checkbox"
            checked={documentAiConsent}
            onChange={(e) => setDocumentAiConsent(e.target.checked)}
            className="mt-0.5 w-4 h-4 accent-amber-500 shrink-0"
          />
          <span>
            Autorizo que las imágenes de mi Cédula y RIF sean analizadas por Gemini para revisar legibilidad y coherencia de los datos. Entiendo que es una evaluación preliminar, que no consulta ni certifica el SENIAT, que no realiza reconocimiento facial y que cualquier alerta o incertidumbre pasa a revisión humana. Si no acepto, mi expediente seguirá por revisión manual.
          </span>
        </label>
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <p className="text-xs text-slate-600 max-w-xl">
            Tu Cédula, RIF y video se enviarán a Administración. Gemini solo realizará una revisión documental preliminar si autorizas su uso.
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
                Enviando a Consola Admin...
              </>
            ) : (
              <>
                <ShieldCheck className="w-4 h-4" />
                Enviar verificación a Consola Admin
              </>
            )}
          </button>
        </div>
      </section>
    </div>
  );
};
