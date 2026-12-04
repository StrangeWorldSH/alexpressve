import type { AiMediaAttachment } from '../types';

export interface FloatingBoxRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

const SENSITIVE_INPUT_TYPES = new Set(['password', 'hidden']);

function isElementVisible(el: Element): boolean {
  if (!(el instanceof HTMLElement)) return false;
  const style = window.getComputedStyle(el);
  if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) {
    return false;
  }
  const rect = el.getBoundingClientRect();
  return rect.width > 1 && rect.height > 1;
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
      'No se admiten archivos de imagen en el asistente IA. Puedes adjuntar audios (MP3/WAV/OGG/M4A), videos o documentos (PDF/TXT/CSV).'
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

export interface CapturedEnvironmentSnapshot {
  summary: string;
  visualSnapshotDataUrl?: string;
  visibleMediaUrls: string[];
}

export function captureAppEnvironmentContext(params: {
  screen: string;
  userRole: string;
  includeVisualSnapshot?: boolean;
}): CapturedEnvironmentSnapshot {
  if (typeof document === 'undefined' || typeof window === 'undefined') {
    return {
      summary: `Módulo: ${params.screen} | Rol: ${params.userRole}`,
      visibleMediaUrls: [],
    };
  }

  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const routeInfo = `${window.location.pathname}${window.location.search}`;

  const headings: string[] = [];
  for (const h of Array.from(document.querySelectorAll('h1, h2, h3'))) {
    if (h.closest('[data-help-assistant-root="true"]')) continue;
    if (!isElementVisible(h)) continue;
    const rect = h.getBoundingClientRect();
    if (rect.bottom < 0 || rect.top > vh) continue;
    const txt = (h.textContent || '').replace(/\s+/g, ' ').trim();
    if (txt && !headings.includes(txt)) headings.push(txt.slice(0, 80));
    if (headings.length >= 8) break;
  }

  const activeDialogs: string[] = [];
  for (const dlg of Array.from(document.querySelectorAll('[role="dialog"]'))) {
    if (dlg.closest('[data-help-assistant-root="true"]')) continue;
    if (!isElementVisible(dlg)) continue;
    const txt = (dlg.textContent || '').replace(/\s+/g, ' ').trim();
    if (txt) activeDialogs.push(txt.slice(0, 260));
    if (activeDialogs.length >= 2) break;
  }

  const alerts: string[] = [];
  for (const el of Array.from(
    document.querySelectorAll('[role="alert"], .text-red-600, .text-red-700, .text-rose-700, .bg-red-50, .bg-rose-50, .bg-amber-50')
  )) {
    if (el.closest('[data-help-assistant-root="true"]')) continue;
    if (!isElementVisible(el)) continue;
    const rect = el.getBoundingClientRect();
    if (rect.bottom < 0 || rect.top > vh) continue;
    const txt = (el.textContent || '').replace(/\s+/g, ' ').trim();
    if (txt && txt.length >= 4 && !alerts.includes(txt)) alerts.push(txt.slice(0, 140));
    if (alerts.length >= 5) break;
  }

  const visibleButtons: string[] = [];
  for (const btn of Array.from(document.querySelectorAll('button, [role="tab"]'))) {
    if (btn.closest('[data-help-assistant-root="true"]')) continue;
    if (!isElementVisible(btn)) continue;
    const rect = btn.getBoundingClientRect();
    if (rect.bottom < 0 || rect.top > vh) continue;
    const label = (btn.getAttribute('aria-label') || btn.textContent || '').replace(/\s+/g, ' ').trim();
    if (label && label.length >= 2 && !visibleButtons.includes(label)) {
      visibleButtons.push(label.slice(0, 40));
    }
    if (visibleButtons.length >= 16) break;
  }

  const visibleInputs: string[] = [];
  for (const inp of Array.from(document.querySelectorAll('input, select, textarea'))) {
    if (inp.closest('[data-help-assistant-root="true"]')) continue;
    if (!isElementVisible(inp)) continue;
    const rect = inp.getBoundingClientRect();
    if (rect.bottom < 0 || rect.top > vh) continue;
    const type = (inp.getAttribute('type') || inp.tagName).toLowerCase();
    if (SENSITIVE_INPUT_TYPES.has(type)) {
      visibleInputs.push('[campo protegido]');
      continue;
    }
    const label =
      inp.getAttribute('placeholder') ||
      inp.getAttribute('aria-label') ||
      inp.getAttribute('name') ||
      type;
    const val = (inp as HTMLInputElement).value || '';
    const status = val.trim() ? 'con texto' : 'vacío';
    visibleInputs.push(`${label.slice(0, 35)} (${status})`);
    if (visibleInputs.length >= 10) break;
  }

  const visibleMediaUrls: string[] = [];
  const mediaLabels: string[] = [];
  const visibleImagesForCanvas: Array<{ el: HTMLImageElement; rect: DOMRect }> = [];

  for (const mediaEl of Array.from(document.querySelectorAll('img, video'))) {
    if (mediaEl.closest('[data-help-assistant-root="true"]')) continue;
    if (!isElementVisible(mediaEl)) continue;
    const rect = mediaEl.getBoundingClientRect();
    if (rect.bottom < 0 || rect.top > vh || rect.width < 36 || rect.height < 36) continue;
    if (mediaEl instanceof HTMLImageElement) {
      const alt = (mediaEl.alt || 'imagen').trim().slice(0, 45);
      const src = mediaEl.currentSrc || mediaEl.src || '';
      mediaLabels.push(`IMG(${alt})`);
      visibleImagesForCanvas.push({ el: mediaEl, rect });
      if (
        src &&
        visibleMediaUrls.length < 2 &&
        !/\.svg(\?|$)/i.test(src) &&
        !/favicon/i.test(src) &&
        !src.startsWith('data:image/svg+xml') &&
        !src.startsWith('/api/product-card-svg') &&
        (src.startsWith('http://') ||
          src.startsWith('https://') ||
          src.startsWith('/') ||
          (src.startsWith('data:image/') && !src.startsWith('data:image/svg') && src.length < 180_000))
      ) {
        visibleMediaUrls.push(src);
      }
    } else if (mediaEl instanceof HTMLVideoElement) {
      mediaLabels.push(`VIDEO(${Math.round(rect.width)}x${Math.round(rect.height)})`);
    }
    if (mediaLabels.length >= 8) break;
  }

  const visibleSnippets: string[] = [];
  for (const el of Array.from(document.querySelectorAll('main p, section p, article, [role="status"], table td'))) {
    if (el.closest('[data-help-assistant-root="true"]')) continue;
    if (!isElementVisible(el)) continue;
    const rect = el.getBoundingClientRect();
    if (rect.bottom < 0 || rect.top > vh) continue;
    const txt = (el.textContent || '').replace(/\s+/g, ' ').trim();
    if (txt && txt.length >= 8 && !visibleSnippets.some((s) => s.includes(txt.slice(0, 30)))) {
      visibleSnippets.push(txt.slice(0, 120));
    }
    if (visibleSnippets.length >= 5) break;
  }

  const summaryParts = [
    `Pantalla: ${params.screen} (${params.userRole})`,
    `Ruta: ${routeInfo || '/'}`,
    `Viewport: ${vw}x${vh}px (scrollY: ${Math.round(window.scrollY)}px)`,
    headings.length > 0 ? `Títulos visibles: ${headings.join(' | ')}` : '',
    activeDialogs.length > 0 ? `Modal abierto: ${activeDialogs.join(' | ')}` : '',
    alerts.length > 0 ? `Alertas/Mensajes visibles: ${alerts.join(' | ')}` : '',
    visibleButtons.length > 0 ? `Botones visibles: ${visibleButtons.join(', ')}` : '',
    visibleInputs.length > 0 ? `Campos en pantalla: ${visibleInputs.join(', ')}` : '',
    mediaLabels.length > 0 ? `Medios en pantalla: ${mediaLabels.join(', ')}` : '',
    visibleSnippets.length > 0 ? `Contenido visible: ${visibleSnippets.join(' | ')}` : '',
  ].filter(Boolean);

  let visualSnapshotDataUrl: string | undefined;
  if (params.includeVisualSnapshot !== false) {
    try {
      const cw = 640;
      const ch = Math.max(360, Math.min(720, Math.round((640 * vh) / Math.max(320, vw))));
      const sx = cw / Math.max(1, vw);
      const sy = ch / Math.max(1, vh);
      const canvas = document.createElement('canvas');
      canvas.width = cw;
      canvas.height = ch;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.fillStyle = '#F8FAFC';
        ctx.fillRect(0, 0, cw, ch);

        // Draw cards/headers/sections background layout
        for (const box of Array.from(document.querySelectorAll('header, nav, section, article, [role="dialog"]'))) {
          if (box.closest('[data-help-assistant-root="true"]')) continue;
          if (!isElementVisible(box)) continue;
          const r = box.getBoundingClientRect();
          if (r.bottom < 0 || r.top > vh || r.width < 30 || r.height < 18) continue;
          const tag = box.tagName.toLowerCase();
          ctx.fillStyle =
            tag === 'header'
              ? '#FBBF24'
              : box.getAttribute('role') === 'dialog'
                ? '#FFFFFF'
                : 'rgba(255,255,255,0.92)';
          ctx.strokeStyle = box.getAttribute('role') === 'dialog' ? '#0F172A' : '#CBD5E1';
          ctx.lineWidth = box.getAttribute('role') === 'dialog' ? 2 : 1;
          ctx.fillRect(r.left * sx, r.top * sy, r.width * sx, r.height * sy);
          ctx.strokeRect(r.left * sx, r.top * sy, r.width * sx, r.height * sy);
        }

        // Draw same-origin or CORS-safe visible images cleanly
        for (const item of visibleImagesForCanvas.slice(0, 12)) {
          try {
            const x = item.rect.left * sx;
            const y = item.rect.top * sy;
            const w = item.rect.width * sx;
            const h = item.rect.height * sy;
            const src = item.el.currentSrc || item.el.src || '';
            const isSameOriginOrData =
              src.startsWith('data:') ||
              src.startsWith('blob:') ||
              src.startsWith(window.location.origin) ||
              src.startsWith('/');
            if (isSameOriginOrData && item.el.complete && item.el.naturalWidth > 0) {
              ctx.drawImage(item.el, x, y, w, h);
            } else {
              ctx.fillStyle = '#E2E8F0';
              ctx.fillRect(x, y, w, h);
              ctx.fillStyle = '#475569';
              ctx.font = '10px sans-serif';
              ctx.fillText((item.el.alt || 'IMG').slice(0, 18), x + 4, y + 14);
            }
          } catch {
            // ignore tainted canvas image
          }
        }

        // Draw visible headings, alerts, and button labels
        ctx.font = 'bold 11px sans-serif';
        for (const h of Array.from(document.querySelectorAll('h1, h2, h3'))) {
          if (h.closest('[data-help-assistant-root="true"]')) continue;
          if (!isElementVisible(h)) continue;
          const r = h.getBoundingClientRect();
          if (r.bottom < 0 || r.top > vh) continue;
          const txt = (h.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 48);
          if (!txt) continue;
          ctx.fillStyle = '#0F172A';
          ctx.fillText(txt, Math.max(4, r.left * sx), Math.max(14, r.top * sy + 11));
        }

        ctx.font = '10px sans-serif';
        for (const btn of Array.from(document.querySelectorAll('button, [role="tab"]'))) {
          if (btn.closest('[data-help-assistant-root="true"]')) continue;
          if (!isElementVisible(btn)) continue;
          const r = btn.getBoundingClientRect();
          if (r.bottom < 0 || r.top > vh || r.width < 18) continue;
          const x = r.left * sx;
          const y = r.top * sy;
          const w = Math.max(16, r.width * sx);
          const h = Math.max(12, r.height * sy);
          ctx.fillStyle = '#FEF3C7';
          ctx.strokeStyle = '#D97706';
          ctx.lineWidth = 1;
          ctx.fillRect(x, y, w, h);
          ctx.strokeRect(x, y, w, h);
          const label = (btn.getAttribute('aria-label') || btn.textContent || '')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 20);
          if (label) {
            ctx.fillStyle = '#0F172A';
            ctx.fillText(label, x + 3, y + Math.min(h - 3, 11));
          }
        }

        visualSnapshotDataUrl = canvas.toDataURL('image/jpeg', 0.72);
      }
    } catch {
      visualSnapshotDataUrl = undefined;
    }
  }

  return {
    summary: summaryParts.join('\n'),
    visualSnapshotDataUrl,
    visibleMediaUrls,
  };
}
