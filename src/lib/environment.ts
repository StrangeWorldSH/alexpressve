import type { AiMediaAttachment } from '../types';

export interface FloatingBoxRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface SafePositionResult {
  left: number;
  top: number;
  overlapScore: number;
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

function rectOverlapArea(
  a: { left: number; top: number; right: number; bottom: number },
  b: { left: number; top: number; right: number; bottom: number }
): number {
  const xOverlap = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
  if (xOverlap <= 0) return 0;
  const yOverlap = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
  return xOverlap * yOverlap;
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

export function findSafeFloatingPosition(params: {
  currentLeft: number;
  currentTop: number;
  btnWidth: number;
  btnHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  hasTopHeader: boolean;
  obstacles: Array<{ left: number; top: number; right: number; bottom: number; weight: number }>;
}): SafePositionResult {
  const {
    currentLeft,
    currentTop,
    btnWidth,
    btnHeight,
    viewportWidth,
    viewportHeight,
    hasTopHeader,
    obstacles,
  } = params;

  const margin = 10;
  const safeTop = hasTopHeader ? 70 : 12;
  const safeBottom = Math.max(safeTop + btnHeight + 8, viewportHeight - btnHeight - 14);
  const safeBottomAboveNav = Math.max(safeTop + btnHeight + 8, viewportHeight - btnHeight - 78);
  const rightX = Math.max(margin, viewportWidth - btnWidth - 14);
  const leftX = margin;
  const centerRightX = Math.max(margin, Math.round(viewportWidth * 0.68 - btnWidth / 2));
  const centerLeftX = Math.max(margin, Math.round(viewportWidth * 0.28 - btnWidth / 2));
  const midY1 = Math.round(viewportHeight * 0.28);
  const midY2 = Math.round(viewportHeight * 0.5);
  const midY3 = Math.round(viewportHeight * 0.72);

  const rawCandidates: Array<{ left: number; top: number; bias: number }> = [
    { left: rightX, top: safeTop, bias: 0 },
    { left: rightX, top: safeBottom, bias: 1 },
    { left: rightX, top: safeBottomAboveNav, bias: 2 },
    { left: leftX, top: safeBottom, bias: 3 },
    { left: leftX, top: safeBottomAboveNav, bias: 4 },
    { left: leftX, top: safeTop, bias: 5 },
    { left: rightX, top: midY1, bias: 6 },
    { left: rightX, top: midY2, bias: 7 },
    { left: rightX, top: midY3, bias: 8 },
    { left: leftX, top: midY1, bias: 9 },
    { left: leftX, top: midY2, bias: 10 },
    { left: leftX, top: midY3, bias: 11 },
    { left: centerRightX, top: safeBottom, bias: 12 },
    { left: centerLeftX, top: safeBottom, bias: 13 },
    { left: centerRightX, top: safeTop, bias: 14 },
    { left: centerLeftX, top: safeTop, bias: 15 },
  ];

  const scoreRect = (left: number, top: number): number => {
    const pad = 4;
    const cand = {
      left: left - pad,
      top: top - pad,
      right: left + btnWidth + pad,
      bottom: top + btnHeight + pad,
    };
    let score = 0;
    for (const obs of obstacles) {
      const area = rectOverlapArea(cand, obs);
      if (area > 0) {
        score += area * obs.weight;
      }
    }
    return score;
  };

  const clampedCurrent = clampButtonPosition(
    currentLeft,
    currentTop,
    btnWidth,
    btnHeight,
    viewportWidth,
    viewportHeight,
    margin
  );
  const currentScore = scoreRect(clampedCurrent.left, clampedCurrent.top);
  if (currentScore === 0) {
    return {
      left: clampedCurrent.left,
      top: clampedCurrent.top,
      overlapScore: 0,
    };
  }

  let best = {
    left: clampedCurrent.left,
    top: clampedCurrent.top,
    overlapScore: currentScore,
    bias: 999,
  };

  for (const cand of rawCandidates) {
    const pos = clampButtonPosition(
      cand.left,
      cand.top,
      btnWidth,
      btnHeight,
      viewportWidth,
      viewportHeight,
      margin
    );
    const sc = scoreRect(pos.left, pos.top);
    if (
      sc < best.overlapScore ||
      (sc === best.overlapScore && cand.bias < best.bias)
    ) {
      best = {
        left: pos.left,
        top: pos.top,
        overlapScore: sc,
        bias: cand.bias,
      };
    }
    if (sc === 0 && cand.bias <= 2) {
      break;
    }
  }

  return {
    left: best.left,
    top: best.top,
    overlapScore: best.overlapScore,
  };
}

export function collectViewportObstacles(): Array<{
  left: number;
  top: number;
  right: number;
  bottom: number;
  weight: number;
}> {
  if (typeof document === 'undefined' || typeof window === 'undefined') return [];
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const selectors =
    'button, a[href], input, select, textarea, [role="button"], [role="tab"], header, nav, [role="dialog"]';
  const nodes = Array.from(document.querySelectorAll(selectors));
  const obstacles: Array<{
    left: number;
    top: number;
    right: number;
    bottom: number;
    weight: number;
  }> = [];

  for (const el of nodes) {
    if (el.closest('[data-help-assistant-root="true"]')) continue;
    if (!isElementVisible(el)) continue;
    const rect = el.getBoundingClientRect();
    if (rect.right <= 0 || rect.bottom <= 0 || rect.left >= vw || rect.top >= vh) continue;
    // Ignore huge outer containers (like full-screen dialog backdrop); we care about the interactive controls inside
    const coversAlmostScreen = rect.width > vw * 0.85 && rect.height > vh * 0.7;
    if (coversAlmostScreen) continue;

    const tag = el.tagName.toLowerCase();
    const isHeaderOrNav = tag === 'header' || tag === 'nav';
    const weight = isHeaderOrNav ? 8 : 14;
    obstacles.push({
      left: rect.left,
      top: rect.top,
      right: rect.right,
      bottom: rect.bottom,
      weight,
    });
  }
  return obstacles;
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('No se pudo leer el archivo seleccionado.'));
    reader.readAsDataURL(file);
  });
}

async function resizeImageFileForAi(
  file: File,
  maxDim = 1440,
  maxLength = 750_000
): Promise<string> {
  if (file.size > 16 * 1024 * 1024) {
    throw new Error('La imagen no puede superar los 16 MB.');
  }

  let bitmap: ImageBitmap | null = null;
  let img: HTMLImageElement | null = null;
  let srcWidth = 0;
  let srcHeight = 0;

  if (typeof createImageBitmap === 'function') {
    try {
      bitmap = await createImageBitmap(file);
      srcWidth = bitmap.width;
      srcHeight = bitmap.height;
    } catch {
      bitmap = null;
    }
  }

  if (!bitmap) {
    const loadImageFromSource = (src: string): Promise<HTMLImageElement> =>
      new Promise((resolve, reject) => {
        const imageEl = new Image();
        imageEl.onload = () => resolve(imageEl);
        imageEl.onerror = () => reject(new Error('No se pudo decodificar la imagen seleccionada.'));
        imageEl.src = src;
      });

    let objectUrl: string | null = null;
    try {
      objectUrl = URL.createObjectURL(file);
      img = await loadImageFromSource(objectUrl);
    } catch {
      const rawDataUrl = await readFileAsDataUrl(file);
      img = await loadImageFromSource(rawDataUrl);
    } finally {
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    }
    srcWidth = img.width || 640;
    srcHeight = img.height || 480;
  }

  const drawSource = (ctx: CanvasRenderingContext2D, w: number, h: number) => {
    if (bitmap) ctx.drawImage(bitmap, 0, 0, w, h);
    else if (img) ctx.drawImage(img, 0, 0, w, h);
  };

  try {
    let targetMax = maxDim;
    const qualities = [0.86, 0.74, 0.6, 0.46];
    for (let pass = 0; pass < 3; pass++) {
      const scale = Math.min(1, targetMax / Math.max(srcWidth || 1, srcHeight || 1));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round((srcWidth || 640) * scale));
      canvas.height = Math.max(1, Math.round((srcHeight || 480) * scale));
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('No se pudo inicializar el procesador gráfico.');
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      drawSource(ctx, canvas.width, canvas.height);
      for (const q of qualities) {
        const dataUrl = canvas.toDataURL('image/jpeg', q);
        if (dataUrl.length <= maxLength) return dataUrl;
      }
      targetMax = Math.max(420, Math.round(targetMax * 0.72));
    }

    const finalCanvas = document.createElement('canvas');
    finalCanvas.width = 480;
    finalCanvas.height = Math.max(
      240,
      Math.round((480 * (srcHeight || 360)) / Math.max(1, srcWidth || 640))
    );
    const finalCtx = finalCanvas.getContext('2d');
    if (!finalCtx) throw new Error('No se pudo comprimir la foto.');
    finalCtx.fillStyle = '#FFFFFF';
    finalCtx.fillRect(0, 0, finalCanvas.width, finalCanvas.height);
    drawSource(finalCtx, finalCanvas.width, finalCanvas.height);
    return finalCanvas.toDataURL('image/jpeg', 0.48);
  } finally {
    if (bitmap && typeof bitmap.close === 'function') {
      bitmap.close();
    }
  }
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
    const dataUrl = await resizeImageFileForAi(file, 1440, 750_000);
    return {
      kind: 'image',
      name,
      mimeType: 'image/jpeg',
      dataUrl,
      previewUrl: dataUrl,
    };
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
    'Formato no soportado. Adjunta imagen (JPG/PNG/WEBP/AVIF), video (MP4/WEBM/MOV), audio (MP3/WAV/OGG/M4A) o documento (PDF/TXT/CSV).'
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
        visibleMediaUrls.length < 3 &&
        (src.startsWith('http://') ||
          src.startsWith('https://') ||
          src.startsWith('/') ||
          (src.startsWith('data:image/') && src.length < 180_000))
      ) {
        visibleMediaUrls.push(src);
      }
    } else if (mediaEl instanceof HTMLVideoElement) {
      mediaLabels.push(`VIDEO(${Math.round(rect.width)}x${Math.round(rect.height)})`);
    }
    if (mediaLabels.length >= 8) break;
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
