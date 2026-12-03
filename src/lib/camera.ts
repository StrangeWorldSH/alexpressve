import { requestNativeCameraPermissionIfAvailable } from './device';

export interface VideoCameraDevice {
  deviceId: string;
  label: string;
}

export interface CapturedFrameResult {
  ok: boolean;
  dataUrl?: string;
  tooDark?: boolean;
}

export async function listVideoCameras(): Promise<VideoCameraDevice[]> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) {
    return [];
  }
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const videos = devices.filter((d) => d.kind === 'videoinput');
    return videos.map((d, idx) => ({
      deviceId: d.deviceId,
      label: d.label?.trim() || `Cámara ${idx + 1}`,
    }));
  } catch {
    return [];
  }
}

export async function openCameraStream(preferredDeviceId?: string): Promise<MediaStream> {
  await requestNativeCameraPermissionIfAvailable();
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    throw new Error('CAMERA_API_UNAVAILABLE');
  }

  const candidates: MediaStreamConstraints[] = [];
  if (preferredDeviceId) {
    candidates.push(
      {
        video: {
          deviceId: { exact: preferredDeviceId },
          width: { ideal: 640 },
          height: { ideal: 480 },
        },
        audio: false,
      },
      { video: { deviceId: { ideal: preferredDeviceId } }, audio: false }
    );
  }
  candidates.push(
    { video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } }, audio: false },
    { video: { facingMode: 'user' }, audio: false },
    { video: true, audio: false }
  );

  let lastErr: unknown = null;
  for (const constraints of candidates) {
    try {
      return await navigator.mediaDevices.getUserMedia(constraints);
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('CAMERA_UNAVAILABLE');
}

function measureCanvasBrightness(canvas: HTMLCanvasElement): { avg: number; variance: number } {
  const ctx = canvas.getContext('2d');
  if (!ctx || canvas.width <= 0 || canvas.height <= 0) {
    return { avg: 0, variance: 0 };
  }
  try {
    const img = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let sum = 0;
    let min = 255;
    let max = 0;
    let count = 0;
    // Sample every 12th pixel (4 bytes/pixel * 12 = 48 stride) for fast luminance estimation
    for (let i = 0; i < img.length; i += 48) {
      const lum = 0.299 * img[i] + 0.587 * img[i + 1] + 0.114 * img[i + 2];
      sum += lum;
      if (lum < min) min = lum;
      if (lum > max) max = lum;
      count++;
    }
    if (count === 0) return { avg: 0, variance: 0 };
    return { avg: sum / count, variance: max - min };
  } catch {
    return { avg: 128, variance: 64 };
  }
}

export function captureLitVideoFrame(
  video: HTMLVideoElement | null,
  maxWidth = 540
): CapturedFrameResult {
  if (!video || video.readyState < 2 || video.videoWidth <= 0 || video.videoHeight <= 0) {
    return { ok: false };
  }
  const canvas = document.createElement('canvas');
  const scale = Math.min(1, maxWidth / video.videoWidth);
  canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
  canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) return { ok: false };

  ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
  const { avg, variance } = measureCanvasBrightness(canvas);
  if (avg < 7 && variance < 10) {
    return { ok: false, tooDark: true };
  }

  return {
    ok: true,
    dataUrl: canvas.toDataURL('image/jpeg', 0.78),
  };
}

export async function waitForVideoFrameReady(
  video: HTMLVideoElement,
  timeoutMs = 4500
): Promise<boolean> {
  const started = Date.now();
  const probeCanvas = document.createElement('canvas');
  probeCanvas.width = 48;
  probeCanvas.height = 36;
  const probeCtx = probeCanvas.getContext('2d');

  return new Promise<boolean>((resolve) => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      window.clearInterval(intervalId);
      resolve(ok);
    };

    const check = () => {
      if (video.paused) {
        void video.play().catch(() => undefined);
      }
      if (video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) {
        if (!probeCtx) {
          finish(true);
          return;
        }
        probeCtx.drawImage(video, 0, 0, probeCanvas.width, probeCanvas.height);
        const { avg, variance } = measureCanvasBrightness(probeCanvas);
        if (avg >= 7 || variance >= 10) {
          finish(true);
          return;
        }
        // If dimensions exist for > 2.2s even in dim lighting, allow proceed so capture checks explicitly
        if (Date.now() - started >= 2400) {
          finish(true);
          return;
        }
      }
      if (Date.now() - started >= timeoutMs) {
        finish(video.videoWidth > 0 && video.videoHeight > 0);
      }
    };

    const intervalId = window.setInterval(check, 100);
    check();
  });
}

export function mapCameraErrorToSpanish(err: unknown): string {
  const name = err instanceof DOMException ? err.name : '';
  const msg = err instanceof Error ? err.message.toLowerCase() : '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || msg.includes('permission') || msg.includes('denied')) {
    return 'Permiso de cámara denegado. Autoriza la cámara en tu navegador o en los permisos del sistema (Windows/Android) e inténtalo nuevamente.';
  }
  if (name === 'NotReadableError' || name === 'TrackStartError' || msg.includes('in use')) {
    return 'Tu cámara está siendo usada por otra aplicación (Zoom, Meet, WhatsApp, OBS) o no responde. Cierra otras apps y vuelve a intentar.';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return 'No se detectó ninguna cámara disponible en este dispositivo. Conecta una cámara o selecciona otra en el listado.';
  }
  if (msg.includes('camera_api_unavailable')) {
    return 'Este contexto no permite acceder a la cámara frontal. Usa Chrome, Edge o la app instalada.';
  }
  return 'No se pudo iniciar la cámara frontal. Verifica permisos o selecciona otra cámara disponible.';
}
