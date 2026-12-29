import type { AiMediaAttachment } from '../types';

export interface FloatingBoxRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export function clampButtonPosition(
  left: number,
  top: number,
  btnWidth: number,
  btnHeight: number,
  viewportWidth: number,
  viewportHeight: number,
  margin = 10
): { left: number; top: number } {
  const maxLeft = Math.max(margin, viewportWidth - btnWidth - margin);
  const maxTop = Math.max(margin, viewportHeight - btnHeight - margin);
  return {
    left: Math.round(Math.min(maxLeft, Math.max(margin, left))),
    top: Math.round(Math.min(maxTop, Math.max(margin, top))),
  };
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('No se pudo leer el archivo seleccionado.'));
    reader.readAsDataURL(file);
  });
}

async function extractVideoKeyframes(file: File): Promise<string[]> {
  if (typeof document === 'undefined' || typeof URL === 'undefined') return [];
  const objectUrl = URL.createObjectURL(file);
  const video = document.createElement('video');
  video.preload = 'metadata';
  video.muted = true;
  video.playsInline = true;
  video.src = objectUrl;

  try {
    await new Promise<void>((resolve, reject) => {
      const timer = window.setTimeout(() => reject(new Error('video_meta_timeout')), 4500);
      video.onloadeddata = () => {
        window.clearTimeout(timer);
        resolve();
      };
      video.onerror = () => {
        window.clearTimeout(timer);
        reject(new Error('video_load_err'));
      };
    });

    const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 1;
    const targetFractions = duration > 1.2 ? [0.1, 0.5, 0.85] : [0.1];
    const vw = video.videoWidth || 640;
    const vh = video.videoHeight || 360;
    const scale = Math.min(1, 720 / Math.max(vw, vh));
    const cw = Math.max(160, Math.round(vw * scale));
    const ch = Math.max(90, Math.round(vh * scale));
    const canvas = document.createElement('canvas');
    canvas.width = cw;
    canvas.height = ch;
    const ctx = canvas.getContext('2d');
    if (!ctx) return [];

    const frames: string[] = [];
    for (const frac of targetFractions) {
      try {
        await new Promise<void>((resolve) => {
          const seekTimer = window.setTimeout(() => resolve(), 1400);
          video.onseeked = () => {
            window.clearTimeout(seekTimer);
            resolve();
          };
          video.currentTime = Math.min(Math.max(0.05, duration * frac), Math.max(0.1, duration - 0.05));
        });
        ctx.fillStyle = '#0F172A';
        ctx.fillRect(0, 0, cw, ch);
        ctx.drawImage(video, 0, 0, cw, ch);
        const frameUrl = canvas.toDataURL('image/jpeg', 0.72);
        if (frameUrl.startsWith('data:image/jpeg')) {
          frames.push(frameUrl);
        }
      } catch {
        // skip frame
      }
    }
    return frames;
  } catch {
    return [];
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export async function processMediaFileForAi(file: File): Promise<AiMediaAttachment> {
  const mime = (file.type || '').toLowerCase();
  const name = file.name || 'archivo';

  const isImage =
    mime.startsWith('image/') ||
    /\.(jpe?g|png|webp|gif|bmp|avif|ico|jfif|heic|heif)$/i.test(name);
  const isVideo =
    mime.startsWith('video/') || /\.(mp4|webm|mov|m4v|3gp|mkv)$/i.test(name);
  const isAudio =
    mime.startsWith('audio/') || /\.(mp3|wav|ogg|m4a|aac|flac|opus)$/i.test(name);
  const isPdf = mime === 'application/pdf' || /\.pdf$/i.test(name);
  const isTextDoc =
    mime === 'text/plain' || mime === 'text/csv' || /\.(txt|csv|log|json)$/i.test(name);

  if (isImage) {
    throw new Error(
      'No se admiten archivos de imagen en el asistente virtual. Puedes adjuntar audios (MP3/WAV/OGG/M4A), videos o documentos (PDF/TXT/CSV).'
    );
  }

  if (isVideo) {
    if (file.size > 16 * 1024 * 1024) {
      throw new Error('El video es demasiado pesado (máximo 16 MB).');
    }
    const frames = await extractVideoKeyframes(file);
    let dataUrl = '';
    if (file.size <= 8.5 * 1024 * 1024) {
      dataUrl = await readFileAsDataUrl(file);
    } else if (frames.length > 0) {
      dataUrl = frames[0];
    } else {
      throw new Error('No se pudieron extraer fotogramas del video. Usa un clip menor a 8.5 MB.');
    }
    return {
      kind: 'video',
      name,
      mimeType: mime || 'video/mp4',
      dataUrl,
      previewUrl: frames[0] || undefined,
      fallbackFrames: frames,
    };
  }

  if (isAudio) {
    if (file.size > 9 * 1024 * 1024) {
      throw new Error('El audio no puede superar los 9 MB.');
    }
    const dataUrl = await readFileAsDataUrl(file);
    return {
      kind: 'audio',
      name,
      mimeType: mime || 'audio/mpeg',
      dataUrl,
    };
  }

  if (isPdf) {
    if (file.size > 9 * 1024 * 1024) {
      throw new Error('El documento PDF no puede superar los 9 MB.');
    }
    const dataUrl = await readFileAsDataUrl(file);
    return {
      kind: 'document',
      name,
      mimeType: 'application/pdf',
      dataUrl,
    };
  }

  if (isTextDoc) {
    if (file.size > 2 * 1024 * 1024) {
      throw new Error('El archivo de texto no puede superar los 2 MB.');
    }
    const rawText = (await file.text()).slice(0, 12_000);
    return {
      kind: 'document',
      name,
      mimeType: mime || 'text/plain',
      textContent: rawText,
    };
  }

  throw new Error(
    'Formato no soportado. Adjunta audio (MP3/WAV/OGG/M4A), video (MP4/WEBM/MOV) o documento (PDF/TXT/CSV).'
  );
}
