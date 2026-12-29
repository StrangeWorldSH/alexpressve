import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Camera,
  CheckCircle2,
  Loader2,
  ShieldCheck,
  Trash2,
  Upload,
  Video,
  X,
} from 'lucide-react';
import {
  mapFirebaseError,
  assessMerchantDeliveryProof,
  verifyMerchantDeliveryAuthorization,
  uploadDeliveryProofAsset,
  uploadDeliveryProofDataUrl,
} from '../lib/api';
import {
  captureLitVideoFrame,
  listVideoCameras,
  mapCameraErrorToSpanish,
  openCameraStream,
  waitForVideoFrameReady,
  type VideoCameraDevice,
} from '../lib/camera';
import type { DeliveryProofPayload } from '../types';

async function createDeliveryAiSample(
  file: File | null,
  capturedDataUrl: string | null,
  mediaType: 'image' | 'video',
): Promise<string> {
  const canvas = document.createElement('canvas');
  const drawToCanvas = (source: CanvasImageSource, width: number, height: number) => {
    const scale = Math.min(1, 900 / Math.max(width, height));
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('No se pudo preparar la muestra visual para el análisis.');
    context.drawImage(source, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.62);
    if (dataUrl.length > 500_000) throw new Error('La muestra visual es demasiado pesada. Toma una foto con menor resolución.');
    return dataUrl;
  };

  if (capturedDataUrl) {
    const image = new Image();
    image.src = capturedDataUrl;
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error('No se pudo leer la fotografía capturada.'));
    });
    return drawToCanvas(image, image.naturalWidth, image.naturalHeight);
  }
  if (!file) throw new Error('No se encontró la evidencia para analizar.');
  if (mediaType === 'image') {
    const bitmap = await createImageBitmap(file);
    try {
      return drawToCanvas(bitmap, bitmap.width, bitmap.height);
    } finally {
      bitmap.close();
    }
  }

  const objectUrl = URL.createObjectURL(file);
  const video = document.createElement('video');
  video.preload = 'auto';
  video.muted = true;
  video.playsInline = true;
  video.src = objectUrl;
  try {
    await new Promise<void>((resolve, reject) => {
      const timeout = window.setTimeout(() => reject(new Error('No se pudo cargar un fotograma del video.')), 10_000);
      video.onloadeddata = () => { window.clearTimeout(timeout); resolve(); };
      video.onerror = () => { window.clearTimeout(timeout); reject(new Error('No se pudo leer el video para el preanálisis.')); };
    });
    if (Number.isFinite(video.duration) && video.duration > 1) {
      await new Promise<void>((resolve) => {
        const target = Math.min(1, video.duration / 2);
        if (Math.abs(video.currentTime - target) < 0.05) return resolve();
        video.onseeked = () => resolve();
        video.currentTime = target;
      });
    }
    return drawToCanvas(video, video.videoWidth, video.videoHeight);
  } finally {
    video.pause();
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(objectUrl);
  }
}

interface DeliveryProofModalProps {
  open: boolean;
  merchantUid: string;
  subOrderId?: string;
  orderLabel: string;
  customerName: string;
  deliveryAddress: string;
  onClose: () => void;
  onConfirm: (proof: DeliveryProofPayload) => Promise<void>;
}

export const DeliveryProofModal: React.FC<DeliveryProofModalProps> = ({
  open,
  merchantUid,
  subOrderId,
  orderLabel,
  customerName,
  deliveryAddress,
  onClose,
  onConfirm,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const [cameraActive, setCameraActive] = useState(false);
  const [cameraOpening, setCameraOpening] = useState(false);
  const [cameras, setCameras] = useState<VideoCameraDevice[]>([]);
  const [selectedCameraId, setSelectedCameraId] = useState('');

  const [capturedPhotoDataUrl, setCapturedPhotoDataUrl] = useState<string | null>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [filePreviewUrl, setFilePreviewUrl] = useState<string | null>(null);
  const [fileMediaType, setFileMediaType] = useState<'image' | 'video'>('image');

  const [notes, setNotes] = useState('');
  const [confirmedTerms, setConfirmedTerms] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [authorizationCode, setAuthorizationCode] = useState('');
  const [verifyingAuthorization, setVerifyingAuthorization] = useState(false);
  const [verifiedRecipient, setVerifiedRecipient] = useState<{ recipientName: string; relationship: string } | null>(null);
  const [deliveryAiConsentAccepted, setDeliveryAiConsentAccepted] = useState(false);
  const [deliveryAiBusy, setDeliveryAiBusy] = useState(false);
  const [deliveryAiResult, setDeliveryAiResult] = useState<{ status: string; summary: string; flags: string[] } | null>(null);

  const stopCamera = () => {
    if (streamRef.current) {
      for (const t of streamRef.current.getTracks()) {
        t.stop();
      }
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraActive(false);
  };

  const clearSelection = () => {
    setCapturedPhotoDataUrl(null);
    setSelectedFile(null);
    if (filePreviewUrl) {
      URL.revokeObjectURL(filePreviewUrl);
      setFilePreviewUrl(null);
    }
  };

  useEffect(() => {
    if (!open) {
      stopCamera();
      clearSelection();
      setNotes('');
      setConfirmedTerms(false);
      setError(null);
      setSubmitting(false);
      setAuthorizationCode('');
      setVerifyingAuthorization(false);
      setVerifiedRecipient(null);
      setDeliveryAiConsentAccepted(false);
      setDeliveryAiBusy(false);
      setDeliveryAiResult(null);
      return;
    }
    void listVideoCameras().then((devs) => {
      setCameras(devs);
      if (devs.length > 0 && !selectedCameraId) {
        setSelectedCameraId(devs[0].deviceId);
      }
    });
    return () => {
      stopCamera();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    return () => {
      if (filePreviewUrl) {
        URL.revokeObjectURL(filePreviewUrl);
      }
    };
  }, [filePreviewUrl]);

  if (!open) return null;

  const handleVerifyAuthorization = async () => {
    if (!subOrderId) return;
    if (!/^\d{6}$/.test(authorizationCode.trim())) {
      setError('Ingresa el código de recepción de seis dígitos.');
      return;
    }
    setVerifyingAuthorization(true);
    setError(null);
    try {
      const result = await verifyMerchantDeliveryAuthorization(subOrderId, authorizationCode.trim());
      setVerifiedRecipient(result);
      setAuthorizationCode('');
    } catch (err) {
      setError(mapFirebaseError(err));
    } finally {
      setVerifyingAuthorization(false);
    }
  };

  const handleOpenCamera = async (deviceIdOverride?: string) => {
    setError(null);
    setCameraOpening(true);
    stopCamera();
    try {
      const stream = await openCameraStream(deviceIdOverride ?? (selectedCameraId || undefined));
      streamRef.current = stream;
      setCameraActive(true);
      await new Promise((r) => setTimeout(r, 80));
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await waitForVideoFrameReady(videoRef.current, 4000);
      }
      const devs = await listVideoCameras();
      if (devs.length > 0) setCameras(devs);
    } catch (err) {
      stopCamera();
      setError(mapCameraErrorToSpanish(err));
    } finally {
      setCameraOpening(false);
    }
  };

  const handleCapturePhoto = () => {
    setError(null);
    const res = captureLitVideoFrame(videoRef.current, 960);
    if (!res.ok || !res.dataUrl) {
      setError(
        res.tooDark
          ? 'La imagen está muy oscura. Ilumina el área de entrega e intenta capturar nuevamente.'
          : 'La cámara aún se está estabilizando. Espera un segundo e intenta de nuevo.'
      );
      return;
    }
    clearSelection();
    setCapturedPhotoDataUrl(res.dataUrl);
    stopCamera();
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setError(null);

    const mime = (file.type || '').toLowerCase();
    const isVideo =
      mime.startsWith('video/') || /\.(mp4|mov|webm|m4v|3gp|mkv|avi)$/i.test(file.name);
    const isImage =
      !isVideo &&
      (mime.startsWith('image/') || /\.(jpe?g|png|webp|gif|bmp|avif|jfif|heic|heif)$/i.test(file.name));

    if (!isImage && !isVideo) {
      setError('Solo puedes adjuntar una foto (JPG, PNG, WEBP) o un video (MP4, MOV, WEBM).');
      return;
    }

    const maxBytes = isVideo ? 20 * 1024 * 1024 : 16 * 1024 * 1024;
    if (file.size > maxBytes) {
      setError(
        isVideo
          ? 'El video supera los 20 MB permitidos. Graba un clip más corto o toma una foto.'
          : 'La foto supera los 16 MB permitidos.'
      );
      return;
    }

    stopCamera();
    clearSelection();
    setSelectedFile(file);
    setFileMediaType(isVideo ? 'video' : 'image');
    setFilePreviewUrl(URL.createObjectURL(file));
  };

  const hasEvidence = Boolean(capturedPhotoDataUrl || selectedFile);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (subOrderId && !verifiedRecipient) {
      setError('Primero debes verificar el código de autorización del comprador.');
      return;
    }
    if (!hasEvidence) {
      setError('Debes tomar una foto o adjuntar una imagen/video obligatorio de la entrega.');
      return;
    }
    if (!confirmedTerms) {
      setError('Confirma la declaración de entrega para enviar la evidencia a Administración.');
      return;
    }
    if (subOrderId && !deliveryAiConsentAccepted) {
      setError('Debes aceptar la revisión preliminar de calidad o no podrás enviar esta evidencia desde este flujo.');
      return;
    }

    setSubmitting(true);
    setError(null);
    setDeliveryAiResult(null);
    try {
      let aiPrecheck: Awaited<ReturnType<typeof assessMerchantDeliveryProof>> | undefined;
      if (subOrderId) {
        setDeliveryAiBusy(true);
        const sampleDataUrl = await createDeliveryAiSample(selectedFile, capturedPhotoDataUrl, fileMediaType);
        aiPrecheck = await assessMerchantDeliveryProof(
          subOrderId,
          sampleDataUrl,
          fileMediaType === 'video' ? 'video_frame' : 'image',
          deliveryAiConsentAccepted,
        );
        setDeliveryAiResult({ status: aiPrecheck.status, summary: aiPrecheck.summary, flags: aiPrecheck.flags });
        setDeliveryAiBusy(false);
      }
      const uploaded = capturedPhotoDataUrl
        ? await uploadDeliveryProofDataUrl(capturedPhotoDataUrl, merchantUid)
        : await uploadDeliveryProofAsset(selectedFile as File, merchantUid);

      await onConfirm({
        url: uploaded.url,
        mediaType: uploaded.mediaType,
        notes: notes.trim() || undefined,
        ...(verifiedRecipient ? {
          recipientName: verifiedRecipient.recipientName,
          recipientRelationship: verifiedRecipient.relationship,
          recipientAuthorizationVerified: true,
        } : {}),
        ...(aiPrecheck ? { aiPrecheck } : {}),
      });
      stopCamera();
      clearSelection();
      onClose();
    } catch (err) {
      setError(mapFirebaseError(err));
    } finally {
      setDeliveryAiBusy(false);
      setSubmitting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="delivery-proof-title"
      className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-4"
    >
      <form
        onSubmit={handleSubmit}

        className="w-full max-w-lg bg-white rounded-3xl border border-slate-200 shadow-2xl overflow-hidden flex flex-col max-h-[92vh]"
      >
        <header className="px-5 py-4 bg-slate-950 text-white flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-amber-400 text-slate-950 flex items-center justify-center shrink-0">
              <Camera className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h3 id="delivery-proof-title" className="font-display text-sm font-extrabold truncate">
                Confirmar entrega con evidencia obligatoria
              </h3>
              <p className="text-[11px] text-amber-300 truncate">{orderLabel}</p>
            </div>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={() => {
              stopCamera();
              onClose();
            }}
            aria-label="Cerrar confirmación de entrega"
            className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-300 hover:text-white cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </header>

        <div className="p-5 space-y-4 overflow-y-auto text-xs text-slate-700">
          {subOrderId && (verifiedRecipient ? (
            <div className="p-3 rounded-xl border border-emerald-200 bg-emerald-50 text-emerald-900 flex items-start gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
              <div><div className="font-extrabold">Código verificado</div><div>Recibe: {verifiedRecipient.recipientName} · {verifiedRecipient.relationship}. El código ya fue consumido y no puede reutilizarse.</div></div>
            </div>
          ) : (
            <div className="p-3 rounded-xl border border-sky-200 bg-sky-50 space-y-2">
              <div className="font-extrabold text-sky-950">Verificar autorización de recepción</div>
              <p className="text-sky-900">Solicita al comprador el código de seis dígitos generado desde «Mis pedidos». Debes verificarlo antes de completar la entrega.</p>
              <div className="flex gap-2">
                <input
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  pattern="[0-9]{6}"
                  value={authorizationCode}
                  onChange={(event) => setAuthorizationCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
                  placeholder="000000"
                  className="min-w-0 flex-1 rounded-lg border border-sky-200 bg-white px-3 py-2 font-mono text-lg tracking-[0.25em]"
                  disabled={verifyingAuthorization || submitting}
                />
                <button type="button" onClick={() => void handleVerifyAuthorization()} disabled={verifyingAuthorization || authorizationCode.length !== 6 || submitting} className="rounded-lg bg-sky-900 px-3 py-2 font-bold text-white disabled:opacity-50">
                  {verifyingAuthorization ? 'Verificando...' : 'Verificar código'}
                </button>
              </div>
            </div>
          ))}
          {subOrderId && (
            <div className="p-3 rounded-xl border border-violet-200 bg-violet-50 space-y-2">
              <label className="flex items-start gap-2 text-violet-950">
                <input
                  type="checkbox"
                  checked={deliveryAiConsentAccepted}
                  onChange={(event) => setDeliveryAiConsentAccepted(event.target.checked)}
                  disabled={submitting || deliveryAiBusy}
                  className="mt-0.5"
                />
                <span>
                  <span className="font-extrabold">Acepto la revisión preliminar de calidad.</span>
                  <span className="block text-[11px] leading-relaxed mt-1">El sistema revisará legibilidad, encuadre y anomalías visuales. No reconocerá rostros ni decidirá si la entrega ocurrió. La evidencia completa seguirá siendo revisada por Administración. En videos, solo se revisa un fotograma.</span>
                </span>
              </label>
              {deliveryAiResult && (
                <div className="rounded-lg bg-white border border-violet-200 p-2 text-[11px]">
                  <div className="font-bold">Revisión preliminar: {deliveryAiResult.status === 'clear' ? 'Sin anomalías técnicas claras' : deliveryAiResult.status === 'pending_human_review' ? 'Requiere revisión humana' : 'Inconcluso'}</div>
                  <p>{deliveryAiResult.summary}</p>
                  {deliveryAiResult.flags.length > 0 && <p className="mt-1 text-slate-600">Señales: {deliveryAiResult.flags.join(', ')}</p>}
                  <p className="mt-1 font-semibold">La revisión automática no aprueba la entrega ni libera fondos.</p>
                </div>
              )}
            </div>
          )}
          <div className="p-3.5 rounded-2xl bg-amber-50 border border-amber-200 space-y-1">
            <p className="font-extrabold text-amber-950 flex items-center gap-1.5">
              <ShieldCheck className="w-4 h-4 text-amber-700 shrink-0" />
              Paso final obligatorio para enviar a Administración
            </p>
            <p className="text-[11px] text-amber-900 leading-relaxed">
              De acuerdo con los Términos y Condiciones de AlExpressVE, toma una foto en el lugar o adjunta una imagen o video de la entrega (máx. 20 MB). Esta evidencia se enviará directamente a Administración para respaldar tu liquidación.
            </p>
          </div>

          <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-1 text-[11px]">
            <p>
              <strong className="text-slate-900">Comprador:</strong> {customerName}
            </p>
            <p>
              <strong className="text-slate-900">Dirección:</strong> {deliveryAddress || 'Entrega coordinada'}
            </p>
          </div>

          {/* Capture or upload controls */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <button
              type="button"
              disabled={cameraOpening || submitting}
              onClick={() => void handleOpenCamera()}
              className="px-4 py-2.5 rounded-xl bg-slate-950 hover:bg-slate-800 text-amber-300 font-bold inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
            >
              {cameraOpening ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Camera className="w-4 h-4" />
              )}
              {cameraActive ? 'Reiniciar cámara' : 'Tomar foto con cámara'}
            </button>

            <label className="px-4 py-2.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-900 font-bold inline-flex items-center justify-center gap-2 cursor-pointer">
              <Upload className="w-4 h-4 text-amber-600" />
              <span>Subir foto o video</span>
              <input
                type="file"
                accept="image/*,video/*"
                disabled={submitting}
                onChange={handleFileChange}
                className="sr-only"
              />
            </label>
          </div>

          {/* Live camera preview */}
          {cameraActive && (
            <div className="rounded-2xl border border-slate-300 bg-slate-950 p-3 space-y-2.5">
              {cameras.length > 1 && (
                <select
                  value={selectedCameraId}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    setSelectedCameraId(nextId);
                    void handleOpenCamera(nextId);
                  }}
                  className="w-full px-3 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-white text-[11px]"
                >
                  {cameras.map((cam) => (
                    <option key={cam.deviceId} value={cam.deviceId}>
                      {cam.label}
                    </option>
                  ))}
                </select>
              )}
              <video
                ref={videoRef}
                autoPlay
                playsInline
                muted
                className="w-full max-h-60 rounded-xl bg-black object-cover"
              />
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={stopCamera}
                  className="px-3 py-2 rounded-xl bg-slate-800 text-slate-200 font-bold cursor-pointer"
                >
                  Cancelar cámara
                </button>
                <button
                  type="button"
                  onClick={handleCapturePhoto}
                  className="px-4 py-2 rounded-xl bg-amber-400 hover:bg-amber-300 text-slate-950 font-extrabold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Camera className="w-4 h-4" />
                  Capturar foto ahora
                </button>
              </div>
            </div>
          )}

          {/* Evidence preview */}
          {(capturedPhotoDataUrl || filePreviewUrl) && (
            <div className="rounded-2xl border border-emerald-300 bg-emerald-50/60 p-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 font-extrabold text-emerald-900">
                  {filePreviewUrl && fileMediaType === 'video' ? (
                    <Video className="w-4 h-4 text-emerald-700" />
                  ) : (
                    <CheckCircle2 className="w-4 h-4 text-emerald-700" />
                  )}
                  {filePreviewUrl && fileMediaType === 'video'
                    ? `Video listo (${selectedFile?.name || 'evidencia'})`
                    : 'Foto de entrega lista'}
                </span>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={clearSelection}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white border border-slate-300 text-red-700 font-bold hover:bg-red-50 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" /> Quitar
                </button>
              </div>
              {capturedPhotoDataUrl ? (
                <img
                  src={capturedPhotoDataUrl}
                  alt="Vista previa de evidencia de entrega"
                  className="w-full max-h-64 object-contain rounded-xl bg-white border border-slate-200"
                />
              ) : filePreviewUrl && fileMediaType === 'video' ? (
                <video
                  src={filePreviewUrl}
                  controls
                  playsInline
                  className="w-full max-h-64 rounded-xl bg-black border border-slate-200"
                />
              ) : filePreviewUrl ? (
                <img
                  src={filePreviewUrl}
                  alt="Vista previa de evidencia de entrega"
                  className="w-full max-h-64 object-contain rounded-xl bg-white border border-slate-200"
                />
              ) : null}
            </div>
          )}

          <div>
            <label className="block text-xs font-bold text-slate-800 mb-1">
              Nota breve de entrega (opcional)
            </label>
            <input
              type="text"
              maxLength={350}
              disabled={submitting}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Ej. Entregado en mano al comprador en la entrada principal"
              className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs"
            />
          </div>

          <label className="flex items-start gap-2.5 p-3 rounded-xl bg-slate-50 border border-slate-200 cursor-pointer">
            <input
              type="checkbox"
              checked={confirmedTerms}
              disabled={submitting}
              onChange={(e) => setConfirmedTerms(e.target.checked)}
              className="mt-0.5 h-4 w-4 rounded border-slate-300 accent-amber-500 shrink-0"
            />
            <span className="text-[11px] leading-relaxed text-slate-700">
              Confirmo que realicé la entrega física del pedido y autorizo enviar esta imagen o video obligatorio a la Administración de AlExpressVE.
            </span>
          </label>

          {error && (
            <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-900 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}
        </div>

        <footer className="px-5 py-3.5 bg-slate-50 border-t border-slate-200 flex items-center justify-end gap-2 shrink-0">
          <button
            type="button"
            disabled={submitting}
            onClick={() => {
              stopCamera();
              onClose();
            }}
            className="px-4 py-2 rounded-xl bg-white border border-slate-300 text-slate-700 text-xs font-bold cursor-pointer disabled:opacity-50"
          >
            Cancelar
          </button>
          <button
            type="submit"
            disabled={submitting || deliveryAiBusy || !hasEvidence || !confirmedTerms || (Boolean(subOrderId) && (!verifiedRecipient || !deliveryAiConsentAccepted))}
            className="px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold inline-flex items-center gap-2 cursor-pointer disabled:opacity-45"
          >
            {submitting ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                Subiendo y enviando al Admin...
              </>
            ) : (
              <>
                <CheckCircle2 className="w-4 h-4" />
                Confirmar entrega y enviar al Admin
              </>
            )}
          </button>
        </footer>
      </form>
    </div>
  );
};
