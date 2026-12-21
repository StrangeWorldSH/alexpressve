import QRCode from 'qrcode';
import { resolveProductImageSrc } from './api';

export interface PosterProductItem {
  merchantId?: string;
  name: string;
  priceUsd?: number;
  imageUrl?: string;
  fotoUrl?: string;
  imagenUrl?: string;
}

export interface StorePosterInput {
  merchantId?: string;
  storeName: string;
  slug: string;
  description?: string;
  address?: string;
  scheduleSummary?: string;
  verified?: boolean;
  logoUrl?: string;
  products: PosterProductItem[];
  storeUrlOverride?: string;
}

const SLUG_REGEX = /^[a-z0-9][a-z0-9-]{1,78}[a-z0-9]$/;
const DEFAULT_PUBLIC_WEB_URL = 'https://strangeworldsh.github.io/alexpressve/';

/**
 * Builds the canonical shareable URL for a store (`?tienda=<slug>`).
 */
export function buildStorePublicUrl(slug: string, originOverride?: string): string {
  const cleanSlug = slug.trim().toLowerCase();
  if (originOverride) {
    const base = originOverride.replace(/#.*$/, '');
    const sep = base.includes('?') ? '&' : '?';
    return `${base}${sep}tienda=${encodeURIComponent(cleanSlug)}`;
  }
  if (typeof window === 'undefined') {
    return `${DEFAULT_PUBLIC_WEB_URL}?tienda=${encodeURIComponent(cleanSlug)}`;
  }
  const { protocol, hostname, origin, pathname } = window.location;
  const isPackaged =
    protocol === 'file:' ||
    protocol === 'capacitor:' ||
    protocol === 'ionic:' ||
    hostname === '' ||
    hostname === 'appassets.androidplatform.net';
  if (isPackaged) {
    const envBase = ((import.meta.env?.VITE_PUBLIC_WEB_URL as string | undefined) || '').trim();
    const base = (envBase || DEFAULT_PUBLIC_WEB_URL).replace(/\/+$/, '') + '/';
    return `${base}?tienda=${encodeURIComponent(cleanSlug)}`;
  }
  return `${origin}${pathname}?tienda=${encodeURIComponent(cleanSlug)}`;
}

/**
 * Safely extracts a valid AlExpressVE store slug from a scanned QR text/URL.
 * Returns null for product barcodes (e.g. EAN-13 digits) or unrelated URLs.
 */
export function extractStoreSlugFromQr(rawText: string): string | null {
  const trimmed = (rawText || '').trim();
  if (!trimmed || trimmed.length > 512) return null;

  const sanitize = (candidate: string | null | undefined): string | null => {
    if (!candidate) return null;
    const clean = candidate.trim().toLowerCase();
    // Ignore pure numeric codes (product barcodes like EAN/UPC)
    if (/^\d+$/.test(clean)) return null;
    if (SLUG_REGEX.test(clean)) return clean;
    return null;
  };

  // Explicit prefixed format
  const prefixedMatch = trimmed.match(/^alexpressve(?::\/\/tienda\/|:tienda:)([a-z0-9-]+)\/?$/i);
  if (prefixedMatch?.[1]) {
    return sanitize(prefixedMatch[1]);
  }

  // Full HTTP(S) URL
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      const qSlug = parsed.searchParams.get('tienda') || parsed.searchParams.get('store');
      if (qSlug) return sanitize(qSlug);
      if (parsed.hash) {
        const hashClean = parsed.hash.replace(/^#\/?/, '');
        const hashParams = new URLSearchParams(hashClean.includes('?') ? hashClean.split('?')[1] : hashClean);
        const hSlug = hashParams.get('tienda') || hashParams.get('store');
        if (hSlug) return sanitize(hSlug);
        const hashPathMatch = hashClean.match(/^tienda\/([a-z0-9-]+)\/?$/i);
        if (hashPathMatch?.[1]) return sanitize(hashPathMatch[1]);
      }
      const pathMatch = parsed.pathname.match(/\/tienda\/([a-z0-9-]+)\/?$/i);
      if (pathMatch?.[1]) return sanitize(pathMatch[1]);
      return null;
    } catch {
      return null;
    }
  }

  // Relative query or path
  const relQueryMatch = trimmed.match(/[?#&](?:tienda|store)=([a-z0-9-]+)/i);
  if (relQueryMatch?.[1]) {
    return sanitize(relQueryMatch[1]);
  }
  const relPathMatch = trimmed.match(/^\/?tienda\/([a-z0-9-]+)\/?$/i);
  if (relPathMatch?.[1]) {
    return sanitize(relPathMatch[1]);
  }

  return null;
}

function loadCanvasImage(src: string, timeoutMs = 6000): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    if (!src) {
      resolve(null);
      return;
    }
    const img = new Image();
    let settled = false;
    const finish = (result: HTMLImageElement | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      resolve(result);
    };
    const timer = window.setTimeout(() => finish(null), timeoutMs);
    if (!src.startsWith('data:')) {
      img.crossOrigin = 'anonymous';
    }
    img.onload = () => finish(img);
    img.onerror = () => finish(null);
    img.src = src;
  });
}

function isSafePosterImageUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  const lower = trimmed.toLowerCase();
  if (lower.startsWith('data:image/')) {
    return /^data:image\/(jpeg|jpg|png|webp|gif|avif);base64,/i.test(trimmed);
  }
  if (lower.startsWith('https://') || lower.startsWith('http://')) {
    return true;
  }
  if (trimmed.startsWith('./') || (trimmed.startsWith('/') && !trimmed.startsWith('//'))) {
    return true;
  }
  return false;
}

/**
 * Resolves the best safe image URL for a poster product, prioritizing
 * `fotoUrl`, then `imageUrl`, then legacy `imagenUrl`.
 */
export function resolvePosterProductImageUrl(item: PosterProductItem): string {
  const candidates = [item.fotoUrl, item.imageUrl, item.imagenUrl];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && isSafePosterImageUrl(candidate)) {
      return candidate.trim();
    }
  }
  return '';
}

/**
 * Selects up to `limit` (default 4) showcase products belonging ONLY to the target store,
 * prioritizing items with valid real product photos without mixing stores.
 */
export function selectPosterShowcaseProducts(
  products: PosterProductItem[],
  expectedMerchantId?: string,
  limit = 4
): PosterProductItem[] {
  const cleanMerchantId = (expectedMerchantId || '').trim();
  const safeLimit = Math.max(0, Math.min(4, Math.floor(limit)));
  const ownProducts = products.filter((item) => {
    if (!item || typeof item.name !== 'string' || !item.name.trim()) return false;
    if (cleanMerchantId && (!item.merchantId || item.merchantId.trim() !== cleanMerchantId)) {
      return false;
    }
    return true;
  });

  return ownProducts
    .map((item, idx) => ({ item, idx, hasImg: Boolean(resolvePosterProductImageUrl(item)) }))
    .sort((a, b) => Number(b.hasImg) - Number(a.hasImg) || a.idx - b.idx)
    .slice(0, safeLimit)
    .map((entry) => entry.item);
}

/**
 * Loads an image for Canvas rendering with CORS proxy fallback.
 * Returns null cleanly when an image fails so the poster renders a styled placeholder card.
 */
export async function loadImageWithCorsFallback(
  rawUrl?: string,
  loader: (src: string) => Promise<HTMLImageElement | null> = loadCanvasImage
): Promise<HTMLImageElement | null> {
  const clean = (rawUrl || '').trim();
  if (!clean || !isSafePosterImageUrl(clean)) return null;
  if (clean.startsWith('data:') || clean.startsWith('./') || clean.startsWith('/')) {
    return loader(clean);
  }
  const direct = await loader(clean);
  if (direct) return direct;
  const resolved = resolveProductImageSrc(clean);
  if (resolved && resolved !== clean) {
    const viaResolved = await loader(resolved);
    if (viaResolved) return viaResolved;
  }
  // Retry through backend SSRF-protected image proxy even for hosts normally bypassed (e.g., Cloudinary)
  if (/^https?:\/\//i.test(clean)) {
    const proxyPath = resolveProductImageSrc(`/api/image-proxy?url=${encodeURIComponent(clean)}`);
    if (proxyPath && proxyPath !== clean && proxyPath !== resolved) {
      return loader(proxyPath);
    }
  }
  return null;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function drawImageCover(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  x: number,
  y: number,
  w: number,
  h: number
) {
  const iw = img.naturalWidth || img.width;
  const ih = img.naturalHeight || img.height;
  if (!iw || !ih) return;
  const scale = Math.max(w / iw, h / ih);
  const sw = w / scale;
  const sh = h / scale;
  const sx = (iw - sw) / 2;
  const sy = (ih - sh) / 2;
  ctx.drawImage(img, sx, sy, sw, sh, x, y, w, h);
}

function wrapText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number
): string[] {
  const words = (text || '').trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const lines: string[] = [];
  let current = words[0];
  for (let i = 1; i < words.length; i++) {
    const test = `${current} ${words[i]}`;
    if (ctx.measureText(test).width <= maxWidth) {
      current = test;
    } else {
      lines.push(current);
      current = words[i];
      if (lines.length === maxLines - 1) break;
    }
  }
  if (lines.length < maxLines) {
    let tail = current;
    if (ctx.measureText(tail).width > maxWidth) {
      while (tail.length > 3 && ctx.measureText(`${tail}…`).width > maxWidth) {
        tail = tail.slice(0, -1);
      }
      tail = `${tail.trim()}…`;
    }
    lines.push(tail);
  }
  return lines;
}

/**
 * Generates a high-resolution (1080×1520) promotional PNG poster with store name,
 * up to 4 product photos, and a scannable QR code pointing to the store.
 */
export async function generateStorePromotionalPosterBlob(
  input: StorePosterInput
): Promise<{ blob: Blob; filename: string; storeUrl: string }> {
  const storeName = (input.storeName || 'Tienda AlExpressVE').trim();
  const slug = (input.slug || 'tienda').trim().toLowerCase();
  const storeUrl = input.storeUrlOverride || buildStorePublicUrl(slug);

  const width = 1080;
  const height = 1520;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('No se pudo inicializar el generador gráfico para el póster.');
  }

  // Pick up to 4 showcase products from THIS store only (prioritize products with real images)
  const showcase = selectPosterShowcaseProducts(input.products, input.merchantId, 4);

  // Load assets in parallel
  const [qrDataUrl, logoImg, ...productImgs] = await Promise.all([
    QRCode.toDataURL(storeUrl, {
      errorCorrectionLevel: 'M',
      margin: 2,
      width: 420,
      color: {
        dark: '#0F172A',
        light: '#FFFFFF',
      },
    }),
    loadImageWithCorsFallback(input.logoUrl),
    ...showcase.map((p) => loadImageWithCorsFallback(resolvePosterProductImageUrl(p))),
  ]);
  const qrImg = await loadCanvasImage(qrDataUrl);
  if (!qrImg) {
    throw new Error('No se pudo renderizar el código QR de la tienda.');
  }

  // Warm background canvas
  const bgGrad = ctx.createLinearGradient(0, 0, 0, height);
  bgGrad.addColorStop(0, '#FFFBEB');
  bgGrad.addColorStop(1, '#F8FAFC');
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, width, height);

  // Top dark editorial header band
  ctx.fillStyle = '#0F172A';
  ctx.fillRect(0, 0, width, 300);

  // Amber accent bar
  ctx.fillStyle = '#F59E0B';
  ctx.fillRect(0, 290, width, 10);

  // Subtle decorative glow in header
  const headerGlow = ctx.createRadialGradient(width - 140, 60, 20, width - 140, 60, 320);
  headerGlow.addColorStop(0, 'rgba(245, 158, 11, 0.28)');
  headerGlow.addColorStop(1, 'rgba(15, 23, 42, 0)');
  ctx.fillStyle = headerGlow;
  ctx.fillRect(0, 0, width, 290);

  // Brand top pill
  ctx.fillStyle = '#F59E0B';
  drawRoundedRect(ctx, 64, 42, 238, 40, 20);
  ctx.fill();
  ctx.fillStyle = '#0F172A';
  ctx.font = '800 18px system-ui, -apple-system, sans-serif';
  ctx.textBaseline = 'middle';
  ctx.fillText('ALEXPRESSVE · TIENDA', 86, 63);

  if (input.verified) {
    ctx.fillStyle = '#10B981';
    drawRoundedRect(ctx, width - 252, 42, 188, 40, 20);
    ctx.fill();
    ctx.fillStyle = '#FFFFFF';
    ctx.font = '800 17px system-ui, -apple-system, sans-serif';
    ctx.fillText('✓ VERIFICADA', width - 224, 63);
  }

  // Store logo box
  const logoX = 64;
  const logoY = 114;
  const logoSize = 136;
  ctx.save();
  drawRoundedRect(ctx, logoX, logoY, logoSize, logoSize, 28);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.clip();
  if (logoImg) {
    drawImageCover(ctx, logoImg, logoX, logoY, logoSize, logoSize);
  } else {
    ctx.fillStyle = '#FEF3C7';
    ctx.fillRect(logoX, logoY, logoSize, logoSize);
    ctx.fillStyle = '#92400E';
    ctx.font = '900 58px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(storeName.charAt(0).toUpperCase(), logoX + logoSize / 2, logoY + logoSize / 2 + 4);
    ctx.textAlign = 'left';
  }
  ctx.restore();
  drawRoundedRect(ctx, logoX, logoY, logoSize, logoSize, 28);
  ctx.lineWidth = 4;
  ctx.strokeStyle = '#F59E0B';
  ctx.stroke();

  // Store name & metadata
  const textX = 232;
  const textMaxW = width - textX - 64;
  ctx.fillStyle = '#FFFFFF';
  ctx.font = '900 52px system-ui, -apple-system, sans-serif';
  ctx.textBaseline = 'top';
  const nameLines = wrapText(ctx, storeName, textMaxW, 2);
  let curY = 122;
  for (const line of nameLines) {
    ctx.fillText(line, textX, curY);
    curY += 58;
  }

  ctx.fillStyle = '#CBD5E1';
  ctx.font = '600 22px system-ui, -apple-system, sans-serif';
  const metaLine = (input.address || input.scheduleSummary || input.description || 'Catálogo disponible en Venezuela').trim();
  const metaLines = wrapText(ctx, metaLine, textMaxW, 1);
  if (metaLines[0]) {
    ctx.fillText(metaLines[0], textX, Math.min(curY + 6, 236));
  }

  // Products section title
  ctx.fillStyle = '#0F172A';
  ctx.font = '900 32px system-ui, -apple-system, sans-serif';
  ctx.fillText('Productos destacados', 64, 344);
  ctx.fillStyle = '#64748B';
  ctx.font = '600 20px system-ui, -apple-system, sans-serif';
  ctx.fillText('Encuentra estos artículos y muchos más en nuestro catálogo', 64, 386);

  // 2x2 Product Grid (height ~590px)
  const gridX = 64;
  const gridY = 434;
  const gap = 28;
  const cardW = (width - 128 - gap) / 2;
  const cardH = 290;

  for (let i = 0; i < 4; i++) {
    const col = i % 2;
    const row = Math.floor(i / 2);
    const cx = gridX + col * (cardW + gap);
    const cy = gridY + row * (cardH + gap);
    const item = showcase[i];
    const img = productImgs[i];

    // Card shadow & base
    ctx.save();
    ctx.shadowColor = 'rgba(15, 23, 42, 0.08)';
    ctx.shadowBlur = 18;
    ctx.shadowOffsetY = 6;
    drawRoundedRect(ctx, cx, cy, cardW, cardH, 26);
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();
    ctx.restore();

    drawRoundedRect(ctx, cx, cy, cardW, cardH, 26);
    ctx.strokeStyle = '#E2E8F0';
    ctx.lineWidth = 2;
    ctx.stroke();

    if (item) {
      // Image area
      ctx.save();
      drawRoundedRect(ctx, cx + 10, cy + 10, cardW - 20, cardH - 76, 18);
      ctx.fillStyle = '#F1F5F9';
      ctx.fill();
      ctx.clip();
      if (img) {
        drawImageCover(ctx, img, cx + 10, cy + 10, cardW - 20, cardH - 76);
      } else {
        ctx.fillStyle = '#FEF3C7';
        ctx.fillRect(cx + 10, cy + 10, cardW - 20, cardH - 76);
        ctx.fillStyle = '#92400E';
        ctx.font = '800 54px system-ui, -apple-system, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(item.name.charAt(0).toUpperCase(), cx + cardW / 2, cy + (cardH - 56) / 2);
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
      }
      ctx.restore();

      // Price badge if available
      if (typeof item.priceUsd === 'number' && Number.isFinite(item.priceUsd) && item.priceUsd > 0) {
        const priceLabel = `$${item.priceUsd.toFixed(2)}`;
        ctx.font = '900 22px system-ui, -apple-system, sans-serif';
        const pillW = Math.max(92, ctx.measureText(priceLabel).width + 28);
        ctx.fillStyle = '#0F172A';
        drawRoundedRect(ctx, cx + cardW - pillW - 18, cy + 20, pillW, 40, 14);
        ctx.fill();
        ctx.fillStyle = '#FBBF24';
        ctx.textBaseline = 'middle';
        ctx.textAlign = 'center';
        ctx.fillText(priceLabel, cx + cardW - pillW / 2 - 18, cy + 41);
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
      }

      // Product name footer
      ctx.fillStyle = '#0F172A';
      ctx.font = '800 21px system-ui, -apple-system, sans-serif';
      const titleLines = wrapText(ctx, item.name, cardW - 36, 1);
      ctx.fillText(titleLines[0] || item.name, cx + 18, cy + cardH - 48);
    } else {
      ctx.fillStyle = '#F8FAFC';
      drawRoundedRect(ctx, cx + 10, cy + 10, cardW - 20, cardH - 20, 18);
      ctx.fill();
      ctx.fillStyle = '#94A3B8';
      ctx.font = '700 20px system-ui, -apple-system, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('Visita nuestro catálogo', cx + cardW / 2, cy + cardH / 2);
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
    }
  }

  // QR Callout Card
  const qrCardY = 1082;
  const qrCardH = 330;
  ctx.save();
  ctx.shadowColor = 'rgba(15, 23, 42, 0.12)';
  ctx.shadowBlur = 24;
  ctx.shadowOffsetY = 8;
  drawRoundedRect(ctx, 64, qrCardY, width - 128, qrCardH, 34);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.restore();
  drawRoundedRect(ctx, 64, qrCardY, width - 128, qrCardH, 34);
  ctx.strokeStyle = '#F59E0B';
  ctx.lineWidth = 4;
  ctx.stroke();

  // QR image box
  const qrSize = 266;
  const qrX = 96;
  const qrY = qrCardY + (qrCardH - qrSize) / 2;
  drawRoundedRect(ctx, qrX - 8, qrY - 8, qrSize + 16, qrSize + 16, 20);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.strokeStyle = '#E2E8F0';
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.drawImage(qrImg, qrX, qrY, qrSize, qrSize);

  // QR copy
  const copyX = qrX + qrSize + 44;
  const copyW = width - 96 - copyX;
  ctx.fillStyle = '#B45309';
  ctx.font = '900 20px system-ui, -apple-system, sans-serif';
  ctx.fillText('ESCANEA Y COMPRA FÁCIL', copyX, qrCardY + 52);

  ctx.fillStyle = '#0F172A';
  ctx.font = '900 38px system-ui, -apple-system, sans-serif';
  const ctaLines = wrapText(ctx, 'Abre esta tienda desde tu celular', copyW, 2);
  let ctaY = qrCardY + 90;
  for (const l of ctaLines) {
    ctx.fillText(l, copyX, ctaY);
    ctaY += 44;
  }

  ctx.fillStyle = '#475569';
  ctx.font = '600 21px system-ui, -apple-system, sans-serif';
  const descLines = wrapText(
    ctx,
    'Apunta con la cámara de tu teléfono o con el escáner QR en la sección de Compradores de AlExpressVE.',
    copyW,
    3
  );
  let descY = Math.max(ctaY + 12, qrCardY + 188);
  for (const l of descLines) {
    ctx.fillText(l, copyX, descY);
    descY += 28;
  }

  ctx.fillStyle = '#0F172A';
  ctx.font = '700 18px ui-monospace, SFMono-Regular, monospace';
  const slugLabel = wrapText(ctx, `tienda: ${slug}`, copyW, 1)[0] || slug;
  ctx.fillText(slugLabel, copyX, qrCardY + qrCardH - 42);

  // Footer
  ctx.fillStyle = '#64748B';
  ctx.font = '700 20px system-ui, -apple-system, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('AlExpressVE · Plataforma comercial verificada en Venezuela', width / 2, 1456);
  ctx.textAlign = 'left';

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((b) => {
      if (b) resolve(b);
      else reject(new Error('No se pudo exportar la imagen PNG del póster.'));
    }, 'image/png');
  });

  const safeSlug = slug.replace(/[^a-z0-9-]+/g, '-').slice(0, 60) || 'tienda';
  return {
    blob,
    filename: `poster-${safeSlug}.png`,
    storeUrl,
  };
}

export async function downloadStorePromotionalPoster(
  input: StorePosterInput
): Promise<{ filename: string; storeUrl: string }> {
  const { blob, filename, storeUrl } = await generateStorePromotionalPosterBlob(input);
  const objectUrl = URL.createObjectURL(blob);
  try {
    const a = document.createElement('a');
    a.href = objectUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1500);
  }
  return { filename, storeUrl };
}
