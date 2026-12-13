import { jsPDF } from 'jspdf';
import { formatLocalDateKey, round2 } from './commission';
import type {
  DespensaSaleRecord,
  ExchangeRateInfo,
  MerchantAccount,
  Product,
  SubOrder,
} from '../types';

export interface DespensaPdfPayload {
  merchant: MerchantAccount;
  exchangeRate: ExchangeRateInfo | null;
  sales: DespensaSaleRecord[];
  products: Product[];
  subOrders: SubOrder[];
}

function asciiSafe(value: string): string {
  return String(value || '')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/[^\x20-\x7E\xA0-\xFF]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function getEffectiveProductUsd(product: Product, rate: number): number {
  if (product.isOffer && product.offerPriceUsd && product.offerPriceUsd > 0) {
    return round2(product.offerPriceUsd);
  }
  if (product.priceUsd && product.priceUsd > 0) {
    return round2(product.priceUsd);
  }
  if (rate > 0 && product.priceVes && product.priceVes > 0) {
    return round2(product.priceVes / rate);
  }
  return round2(product.price || 0);
}

export function exportDespensaReportPdf(payload: DespensaPdfPayload): void {
  const { merchant, exchangeRate, sales, products, subOrders } = payload;
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 14;
  const contentWidth = pageWidth - margin * 2;
  const rate = exchangeRate?.rate && exchangeRate.rate > 0 ? exchangeRate.rate : 0;

  let y = 14;

  const ensureSpace = (neededMm: number) => {
    if (y + neededMm > pageHeight - 14) {
      doc.addPage();
      y = 14;
    }
  };

  const drawSectionHeading = (title: string, subtitle?: string) => {
    ensureSpace(16);
    doc.setFillColor(15, 23, 42);
    doc.rect(margin, y, 2.5, subtitle ? 9.5 : 6.5, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11.5);
    doc.setTextColor(15, 23, 42);
    doc.text(asciiSafe(title), margin + 5, y + 4.8);
    if (subtitle) {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8);
      doc.setTextColor(100, 116, 139);
      doc.text(asciiSafe(subtitle), margin + 5, y + 9);
      y += 12.5;
    } else {
      y += 9.5;
    }
  };

  // --- HEADER BANNER ---
  doc.setFillColor(15, 23, 42);
  doc.roundedRect(margin, y, contentWidth, 25, 2.5, 2.5, 'F');
  doc.setFillColor(245, 158, 11);
  doc.rect(margin, y, 3, 25, 'F');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(15);
  doc.setTextColor(255, 255, 255);
  doc.text('AlExpressVE - Reporte Integral de Despensa', margin + 7, y + 9);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(253, 230, 138);
  doc.text(
    asciiSafe(`${merchant.storeName} (${merchant.docType}: ${merchant.docNumber})`),
    margin + 7,
    y + 15
  );

  doc.setFontSize(8);
  doc.setTextColor(203, 213, 225);
  const generatedLabel = `Generado: ${new Date().toLocaleString('es-VE')} | Tasa BCV: ${
    rate > 0 ? `Bs. ${rate.toFixed(2)}/USD` : 'No disponible'
  }`;
  doc.text(asciiSafe(generatedLabel), margin + 7, y + 20.5);
  y += 30;

  // --- 1. STORE INFORMATION ---
  drawSectionHeading('1. Información de la Tienda', 'Datos comerciales, contacto y operación registrados');

  doc.setFillColor(248, 250, 252);
  doc.setDrawColor(226, 232, 240);
  doc.roundedRect(margin, y, contentWidth, 34, 2, 2, 'FD');

  doc.setFontSize(8.5);
  const col1X = margin + 4;
  const col2X = margin + contentWidth / 2 + 2;
  const infoLeft = [
    ['Tienda:', merchant.storeName],
    ['Responsable:', merchant.sellerName],
    ['Documento:', `${merchant.docType} ${merchant.docNumber} (${merchant.verified ? 'Verificada' : 'Pendiente'})`],
    ['Teléfono:', merchant.phone || 'N/D'],
    ['Correo:', merchant.email || 'N/D'],
  ];
  const infoRight = [
    ['Slug / Ficha:', `/${merchant.slug}`],
    ['Delivery:', merchant.deliveryEnabled ? `Activo (${merchant.deliveryConfig.mode})` : 'Deshabilitado'],
    ['Horario:', merchant.scheduleSummary || 'No definido'],
    ['Dirección:', merchant.address || 'Venezuela'],
    [
      'Coordenadas VE:',
      merchant.location ? `${merchant.location.lat.toFixed(5)}, ${merchant.location.lng.toFixed(5)}` : 'Sin pin',
    ],
  ];

  infoLeft.forEach(([label, val], idx) => {
    const rowY = y + 6 + idx * 5.6;
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(71, 85, 105);
    doc.text(label, col1X, rowY);
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(15, 23, 42);
    doc.text(asciiSafe(val).slice(0, 42), col1X + 24, rowY);
  });

  infoRight.forEach(([label, val], idx) => {
    const rowY = y + 6 + idx * 5.6;
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(71, 85, 105);
    doc.text(label, col2X, rowY);
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(15, 23, 42);
    doc.text(asciiSafe(val).slice(0, 42), col2X + 27, rowY);
  });

  y += 39;

  // --- 2. EXECUTIVE KPI SUMMARY ---
  const verifiedSales = sales.filter((s) => s.paymentVerified);
  const fiadoSales = sales.filter((s) => !s.paymentVerified && s.paymentType === 'fiado');
  const unverifiedStoreSales = sales.filter((s) => !s.paymentVerified && s.paymentType === 'pago_tienda');

  const verifiedTotalUsd = round2(verifiedSales.reduce((acc, s) => acc + s.totalUsd, 0));
  const fiadoTotalUsd = round2(fiadoSales.reduce((acc, s) => acc + s.totalUsd, 0));
  const pendingStoreTotalUsd = round2(unverifiedStoreSales.reduce((acc, s) => acc + s.totalUsd, 0));
  const verifiedUnits = verifiedSales.reduce((acc, s) => acc + s.totalItemsCount, 0);

  const inventoryValueUsd = round2(
    products.reduce((acc, p) => acc + getEffectiveProductUsd(p, rate) * Math.max(0, p.stock), 0)
  );
  const totalStockUnits = products.reduce((acc, p) => acc + Math.max(0, p.stock), 0);

  const validOnlineOrders = subOrders.filter(
    (s) => s.paymentStatus === 'approved' && s.status !== 'Cancelado' && s.status !== 'Rechazado por tienda'
  );
  const onlineNetUsd = round2(
    validOnlineOrders.reduce((acc, s) => acc + s.storeNetProductsUsd + s.deliveryCostUsd, 0)
  );

  drawSectionHeading('2. Resumen Financiero y Operativo', 'Consolidado de Despensa, inventario y ventas en línea');

  const kpis = [
    {
      label: 'Pagado en tienda (Verificado)',
      value: `$${verifiedTotalUsd.toFixed(2)}`,
      sub: `${verifiedSales.length} ventas | ${verifiedUnits} uds${rate > 0 ? ` | Bs. ${(verifiedTotalUsd * rate).toFixed(0)}` : ''}`,
      bg: [236, 253, 245] as [number, number, number],
      border: [167, 243, 208] as [number, number, number],
      text: [6, 95, 70] as [number, number, number],
    },
    {
      label: 'Fiados por cobrar',
      value: `$${fiadoTotalUsd.toFixed(2)}`,
      sub: `${fiadoSales.length} clientes pendientes${rate > 0 ? ` | Bs. ${(fiadoTotalUsd * rate).toFixed(0)}` : ''}`,
      bg: [255, 251, 235] as [number, number, number],
      border: [253, 230, 138] as [number, number, number],
      text: [146, 64, 14] as [number, number, number],
    },
    {
      label: 'Valor inventario actual',
      value: `$${inventoryValueUsd.toFixed(2)}`,
      sub: `${products.length} productos | ${totalStockUnits} uds en stock`,
      bg: [248, 250, 252] as [number, number, number],
      border: [203, 213, 225] as [number, number, number],
      text: [15, 23, 42] as [number, number, number],
    },
    {
      label: 'Pedidos online AlExpress (80%)',
      value: `$${onlineNetUsd.toFixed(2)}`,
      sub: `${validOnlineOrders.length} subpedidos válidos | Por verif. tienda: $${pendingStoreTotalUsd.toFixed(2)}`,
      bg: [240, 249, 255] as [number, number, number],
      border: [186, 230, 253] as [number, number, number],
      text: [12, 74, 110] as [number, number, number],
    },
  ];

  const cardW = (contentWidth - 4) / 2;
  kpis.forEach((k, idx) => {
    const col = idx % 2;
    const row = Math.floor(idx / 2);
    const cx = margin + col * (cardW + 4);
    const cy = y + row * 19;
    doc.setFillColor(...k.bg);
    doc.setDrawColor(...k.border);
    doc.roundedRect(cx, cy, cardW, 16.5, 2, 2, 'FD');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.5);
    doc.setTextColor(71, 85, 105);
    doc.text(asciiSafe(k.label), cx + 3.5, cy + 5);
    doc.setFontSize(12);
    doc.setTextColor(...k.text);
    doc.text(asciiSafe(k.value), cx + 3.5, cy + 10.5);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7);
    doc.setTextColor(71, 85, 105);
    doc.text(asciiSafe(k.sub), cx + 3.5, cy + 14.5);
  });
  y += 42;

  // --- 3. VECTOR CHARTS ---
  drawSectionHeading('3. Gráficas de Despensa y Catálogo', 'Tendencia diaria (7 días), top productos y distribución');

  // Chart 1: 7-Day Daily Sales (Verified vs Fiado/Pending)
  ensureSpace(56);
  const chartBoxH = 48;
  doc.setFillColor(255, 255, 255);
  doc.setDrawColor(226, 232, 240);
  doc.roundedRect(margin, y, contentWidth, chartBoxH, 2, 2, 'FD');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.setTextColor(15, 23, 42);
  doc.text('Gráfica A: Ventas diarias en Despensa - Últimos 7 días (USD)', margin + 4, y + 6);

  // Legend
  doc.setFillColor(5, 150, 105);
  doc.rect(pageWidth - margin - 62, y + 3.2, 3, 3, 'F');
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7);
  doc.setTextColor(51, 65, 85);
  doc.text('Verificado', pageWidth - margin - 57.5, y + 5.7);

  doc.setFillColor(217, 119, 6);
  doc.rect(pageWidth - margin - 34, y + 3.2, 3, 3, 'F');
  doc.text('Fiado / Pend.', pageWidth - margin - 29.5, y + 5.7);

  const dayBuckets: Array<{ key: string; label: string; verifiedUsd: number; pendingUsd: number }> = [];
  for (let offset = 6; offset >= 0; offset--) {
    const d = new Date();
    d.setDate(d.getDate() - offset);
    const key = formatLocalDateKey(d);
    const label = `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}`;
    dayBuckets.push({ key, label, verifiedUsd: 0, pendingUsd: 0 });
  }
  for (const s of sales) {
    const parsed = s.createdAt ? new Date(s.createdAt) : null;
    const dayKey = parsed && !Number.isNaN(parsed.getTime()) ? formatLocalDateKey(parsed) : (s.createdAt || '').slice(0, 10);
    const bucket = dayBuckets.find((b) => b.key === dayKey);
    if (!bucket) continue;
    if (s.paymentVerified) {
      bucket.verifiedUsd = round2(bucket.verifiedUsd + s.totalUsd);
    } else {
      bucket.pendingUsd = round2(bucket.pendingUsd + s.totalUsd);
    }
  }

  const maxDayTotal = Math.max(
    1,
    ...dayBuckets.map((b) => Math.max(b.verifiedUsd + b.pendingUsd, b.verifiedUsd, b.pendingUsd))
  );
  const plotLeft = margin + 12;
  const plotRight = pageWidth - margin - 6;
  const plotTop = y + 12;
  const plotBottom = y + 39;
  const plotH = plotBottom - plotTop;
  const slotW = (plotRight - plotLeft) / 7;

  doc.setDrawColor(226, 232, 240);
  doc.line(plotLeft, plotBottom, plotRight, plotBottom);
  doc.line(plotLeft, plotTop, plotLeft, plotBottom);

  doc.setFontSize(6.5);
  doc.setTextColor(100, 116, 139);
  doc.text(`$${maxDayTotal.toFixed(0)}`, margin + 2.5, plotTop + 2);
  doc.text('$0', margin + 5, plotBottom);

  dayBuckets.forEach((b, i) => {
    const bx = plotLeft + i * slotW + slotW * 0.22;
    const bw = Math.min(11, slotW * 0.56);
    const verH = (b.verifiedUsd / maxDayTotal) * plotH;
    const penH = (b.pendingUsd / maxDayTotal) * plotH;

    if (verH > 0.3) {
      doc.setFillColor(5, 150, 105);
      doc.rect(bx, plotBottom - verH, bw, verH, 'F');
    }
    if (penH > 0.3) {
      doc.setFillColor(217, 119, 6);
      doc.rect(bx, plotBottom - verH - penH, bw, penH, 'F');
    }
    const daySum = round2(b.verifiedUsd + b.pendingUsd);
    if (daySum > 0) {
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(6.2);
      doc.setTextColor(15, 23, 42);
      doc.text(`$${daySum.toFixed(0)}`, bx + bw / 2, Math.max(plotTop - 1, plotBottom - verH - penH - 1.2), {
        align: 'center',
      });
    }
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7);
    doc.setTextColor(71, 85, 105);
    doc.text(b.label, bx + bw / 2, plotBottom + 4.5, { align: 'center' });
  });

  y += chartBoxH + 5;

  // Chart 2: Top Products in Despensa (Horizontal Bar Chart) + Payment Mix Stacked Bar
  const productMap = new Map<string, { name: string; qty: number; usd: number }>();
  for (const s of sales) {
    for (const it of s.items) {
      const prev = productMap.get(it.productId) || { name: it.name, qty: 0, usd: 0 };
      prev.qty += it.quantity;
      prev.usd = round2(prev.usd + it.subtotalUsd);
      productMap.set(it.productId, prev);
    }
  }
  const topProducts = Array.from(productMap.values())
    .sort((a, b) => b.qty - a.qty || b.usd - a.usd)
    .slice(0, 5);

  const chart2H = Math.max(32, 18 + Math.max(1, topProducts.length) * 6.5);
  ensureSpace(chart2H + 22);

  doc.setFillColor(255, 255, 255);
  doc.setDrawColor(226, 232, 240);
  doc.roundedRect(margin, y, contentWidth, chart2H, 2, 2, 'FD');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.setTextColor(15, 23, 42);
  doc.text('Gráfica B: Productos con mayor rotación en Despensa', margin + 4, y + 6);

  if (topProducts.length === 0) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(100, 116, 139);
    doc.text('Sin movimientos registrados en Despensa aún.', margin + 4, y + 16);
  } else {
    const maxQty = Math.max(1, ...topProducts.map((p) => p.qty));
    const barStartX = margin + 58;
    const barMaxW = contentWidth - 92;
    topProducts.forEach((p, idx) => {
      const rowY = y + 12 + idx * 6.3;
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.5);
      doc.setTextColor(30, 41, 59);
      doc.text(asciiSafe(p.name).slice(0, 30), margin + 4, rowY + 3.2);

      doc.setFillColor(241, 245, 249);
      doc.roundedRect(barStartX, rowY, barMaxW, 4, 1, 1, 'F');

      const fillW = Math.max(2, (p.qty / maxQty) * barMaxW);
      doc.setFillColor(245, 158, 11);
      doc.roundedRect(barStartX, rowY, fillW, 4, 1, 1, 'F');

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.2);
      doc.setTextColor(15, 23, 42);
      doc.text(`${p.qty} uds ($${p.usd.toFixed(2)})`, barStartX + barMaxW + 3, rowY + 3.2);
    });
  }
  y += chart2H + 4;

  // Mix bar (Verified vs Fiado vs Unverified in-store)
  ensureSpace(20);
  const mixTotal = round2(verifiedTotalUsd + fiadoTotalUsd + pendingStoreTotalUsd);
  doc.setFillColor(255, 255, 255);
  doc.setDrawColor(226, 232, 240);
  doc.roundedRect(margin, y, contentWidth, 16, 2, 2, 'FD');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8);
  doc.setTextColor(15, 23, 42);
  doc.text('Gráfica C: Distribución de cartera en Despensa', margin + 4, y + 5.2);

  const mixBarX = margin + 4;
  const mixBarW = contentWidth - 8;
  const mixBarY = y + 7.2;
  doc.setFillColor(226, 232, 240);
  doc.rect(mixBarX, mixBarY, mixBarW, 3.6, 'F');
  if (mixTotal > 0) {
    const wVer = (verifiedTotalUsd / mixTotal) * mixBarW;
    const wFia = (fiadoTotalUsd / mixTotal) * mixBarW;
    const wPen = (pendingStoreTotalUsd / mixTotal) * mixBarW;
    let curX = mixBarX;
    if (wVer > 0) {
      doc.setFillColor(5, 150, 105);
      doc.rect(curX, mixBarY, wVer, 3.6, 'F');
      curX += wVer;
    }
    if (wFia > 0) {
      doc.setFillColor(217, 119, 6);
      doc.rect(curX, mixBarY, wFia, 3.6, 'F');
      curX += wFia;
    }
    if (wPen > 0) {
      doc.setFillColor(2, 132, 199);
      doc.rect(curX, mixBarY, wPen, 3.6, 'F');
    }
  }
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7);
  doc.setTextColor(71, 85, 105);
  const pct = (v: number) => (mixTotal > 0 ? `${Math.round((v / mixTotal) * 100)}%` : '0%');
  doc.text(
    `Verificado: $${verifiedTotalUsd.toFixed(2)} (${pct(verifiedTotalUsd)})  |  Fiado pendiente: $${fiadoTotalUsd.toFixed(2)} (${pct(fiadoTotalUsd)})  |  Por verificar: $${pendingStoreTotalUsd.toFixed(2)} (${pct(pendingStoreTotalUsd)})`,
    margin + 4,
    y + 14.2
  );
  y += 21;

  // --- 4. DESPENSA SALES & FIADOS LEDGER ---
  drawSectionHeading(
    `4. Registro de Ventas y Fiados en Despensa (${sales.length})`,
    'Detalle de clientes, teléfonos, productos, modalidad y estado de verificación'
  );

  const drawSalesHeader = () => {
    doc.setFillColor(15, 23, 42);
    doc.rect(margin, y, contentWidth, 6.5, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7);
    doc.setTextColor(255, 255, 255);
    doc.text('Fecha', margin + 2, y + 4.3);
    doc.text('Cliente / Teléfono', margin + 24, y + 4.3);
    doc.text('Productos', margin + 68, y + 4.3);
    doc.text('Modalidad / Estado', margin + 124, y + 4.3);
    doc.text('Total', pageWidth - margin - 2, y + 4.3, { align: 'right' });
    y += 7;
  };

  if (sales.length === 0) {
    ensureSpace(12);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(100, 116, 139);
    doc.text('Aún no hay ventas ni fiados registrados en Despensa.', margin, y + 5);
    y += 12;
  } else {
    ensureSpace(16);
    drawSalesHeader();
    sales.forEach((s, idx) => {
      const hasDelivery = Boolean(s.requiresDelivery && s.deliveryAddress);
      const rowH = hasDelivery ? 13 : 9.5;
      if (y + rowH + 2 > pageHeight - 14) {
        doc.addPage();
        y = 14;
        drawSalesHeader();
      }
      if (idx % 2 === 0) {
        doc.setFillColor(248, 250, 252);
        doc.rect(margin, y, contentWidth, rowH, 'F');
      }
      const dateStr = s.createdAt ? new Date(s.createdAt).toLocaleDateString('es-VE') : '-';
      const itemsText = s.items.map((it) => `${it.quantity}x ${it.name}`).join(', ');
      const modeLabel = s.paymentType === 'fiado' ? (s.origin === 'comprador_online' ? 'Fiado casa' : 'Fiado') : 'En tienda';
      const statusLabel = s.paymentVerified
        ? 'Verificado (-Stock)'
        : s.paymentType === 'fiado'
          ? s.stockDeducted
            ? 'Stock desc. (Pago pend.)'
            : 'Por confirmar'
          : 'Por verificar';
      const deliveryLabel =
        s.requiresDelivery
          ? s.deliveryStatus === 'entregado'
            ? ' | Entregado'
            : s.deliveryStatus === 'en_camino'
              ? ' | En camino'
              : ' | Por entregar'
          : '';

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7);
      doc.setTextColor(51, 65, 85);
      doc.text(asciiSafe(dateStr), margin + 2, y + 4.2);

      doc.setFont('helvetica', 'bold');
      doc.setTextColor(15, 23, 42);
      doc.text(asciiSafe(s.customerName).slice(0, 22), margin + 24, y + 4);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(6.5);
      doc.setTextColor(100, 116, 139);
      doc.text(
        asciiSafe(`${s.customerPhone}${s.customerCedula ? ` · ${s.customerCedula}` : ''}`).slice(0, 28),
        margin + 24,
        y + 7.8
      );
      if (hasDelivery) {
        doc.setFontSize(6);
        doc.text(asciiSafe(`Dir: ${s.deliveryAddress}`).slice(0, 56), margin + 24, y + 11.4);
      }

      doc.setFontSize(7);
      doc.setTextColor(30, 41, 59);
      doc.text(asciiSafe(itemsText).slice(0, 34), margin + 68, y + 4.2);
      doc.setFontSize(6.3);
      doc.setTextColor(100, 116, 139);
      doc.text(`${s.totalItemsCount} uds`, margin + 68, y + 7.8);

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(6.8);
      if (s.paymentVerified) {
        doc.setTextColor(5, 150, 105);
      } else {
        doc.setTextColor(180, 83, 9);
      }
      doc.text(asciiSafe(`${modeLabel} · ${statusLabel}${deliveryLabel}`), margin + 124, y + 5.2);

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.5);
      doc.setTextColor(15, 23, 42);
      doc.text(`$${s.totalUsd.toFixed(2)}`, pageWidth - margin - 2, y + 4, { align: 'right' });
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(6.2);
      doc.setTextColor(100, 116, 139);
      doc.text(
        s.totalVes > 0 ? `Bs. ${s.totalVes.toFixed(0)}` : rate > 0 ? `Bs. ${(s.totalUsd * rate).toFixed(0)}` : '-',
        pageWidth - margin - 2,
        y + 7.8,
        { align: 'right' }
      );
      y += rowH;
    });
    y += 5;
  }

  // --- 5. PUBLISHED PRODUCTS INVENTORY TABLE ---
  drawSectionHeading(
    `5. Catálogo e Inventario de Productos (${products.length})`,
    'Productos publicados actualmente en tu tienda con precios y existencias'
  );

  const drawProductsHeader = () => {
    doc.setFillColor(15, 23, 42);
    doc.rect(margin, y, contentWidth, 6.5, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7);
    doc.setTextColor(255, 255, 255);
    doc.text('Producto', margin + 2, y + 4.3);
    doc.text('Categoría', margin + 68, y + 4.3);
    doc.text('Precio USD / Bs.', margin + 108, y + 4.3);
    doc.text('Stock', margin + 146, y + 4.3);
    doc.text('Estado', pageWidth - margin - 2, y + 4.3, { align: 'right' });
    y += 7;
  };

  if (products.length === 0) {
    ensureSpace(12);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(100, 116, 139);
    doc.text('No hay productos publicados todavía en el catálogo.', margin, y + 5);
    y += 12;
  } else {
    ensureSpace(16);
    drawProductsHeader();
    products.forEach((p, idx) => {
      if (y + 8 > pageHeight - 14) {
        doc.addPage();
        y = 14;
        drawProductsHeader();
      }
      if (idx % 2 === 0) {
        doc.setFillColor(248, 250, 252);
        doc.rect(margin, y, contentWidth, 7.5, 'F');
      }
      const usd = getEffectiveProductUsd(p, rate);
      const ves = rate > 0 ? round2(usd * rate) : round2(p.priceVes || 0);
      const statusTxt = p.moderatedBlocked
        ? 'Bloqueado'
        : p.approvalStatus === 'pending_review'
          ? 'Pend. Admin'
          : p.approvalStatus === 'rejected'
            ? 'Rechazado'
            : p.stock <= 0
              ? 'Agotado'
              : p.available
                ? 'Activo'
                : 'Oculto';

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.2);
      doc.setTextColor(15, 23, 42);
      const nameWithCode = p.barcode ? `${p.name} [${p.barcode}]` : p.name;
      doc.text(asciiSafe(nameWithCode).slice(0, 38), margin + 2, y + 4.8);

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7);
      doc.setTextColor(71, 85, 105);
      doc.text(asciiSafe(p.category || 'General').slice(0, 22), margin + 68, y + 4.8);

      doc.text(
        `$${usd.toFixed(2)}${ves > 0 ? ` / Bs.${ves.toFixed(0)}` : ''}`,
        margin + 108,
        y + 4.8
      );

      doc.setFont('helvetica', 'bold');
      doc.setTextColor(p.stock <= 5 ? 180 : 15, p.stock <= 5 ? 83 : 23, p.stock <= 5 ? 9 : 42);
      doc.text(`${p.stock} uds`, margin + 146, y + 4.8);

      doc.setFont('helvetica', 'normal');
      doc.setTextColor(p.stock > 0 && p.available ? 5 : 100, p.stock > 0 && p.available ? 150 : 116, p.stock > 0 && p.available ? 105 : 139);
      doc.text(statusTxt, pageWidth - margin - 2, y + 4.8, { align: 'right' });

      y += 7.5;
    });
    y += 5;
  }

  // --- 6. ONLINE MARKETPLACE ORDERS SUMMARY ---
  if (subOrders.length > 0) {
    drawSectionHeading(
      `6. Resumen de Pedidos en Línea AlExpressVE (${subOrders.length})`,
      'Subpedidos recibidos por la plataforma (comisión 20% solo en productos)'
    );
    subOrders.slice(0, 20).forEach((so, idx) => {
      ensureSpace(8);
      if (idx % 2 === 0) {
        doc.setFillColor(248, 250, 252);
        doc.rect(margin, y, contentWidth, 6.8, 'F');
      }
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7);
      doc.setTextColor(15, 23, 42);
      const line = `#${so.id.slice(0, 8)} | ${so.buyerName} | ${so.status} | Neto tienda: $${round2(
        so.storeNetProductsUsd + so.deliveryCostUsd
      ).toFixed(2)}`;
      doc.text(asciiSafe(line).slice(0, 95), margin + 2, y + 4.5);
      y += 6.8;
    });
  }

  const totalPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPages; p++) {
    doc.setPage(p);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7);
    doc.setTextColor(148, 163, 184);
    doc.text(
      asciiSafe(`${merchant.storeName} · AlExpressVE Despensa · Página ${p} de ${totalPages}`),
      pageWidth / 2,
      pageHeight - 6,
      { align: 'center' }
    );
  }

  const stamp = formatLocalDateKey().replace(/-/g, '');
  doc.save(`despensa-${merchant.slug || 'tienda'}-${stamp}.pdf`);
}
