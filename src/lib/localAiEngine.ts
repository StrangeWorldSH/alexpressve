import { calculateSubOrderFinancials } from './commission.ts';

export interface GroundedStructuredCatalog {
  exchangeRate: { rate: number; source: string } | null;
  payment: {
    pagoMovilBank: string;
    pagoMovilPhone: string;
    pagoMovilDoc: string;
    transferenciaBank: string;
    transferenciaAccount: string;
    transferenciaHolder: string;
  };
  categories: string[];
  stores: Array<{
    name: string;
    verified: boolean;
    deliveryEnabled: boolean;
    deliveryMode: string;
    rating: number;
    reviewsCount: number;
    address: string;
  }>;
  products: Array<{
    name: string;
    store: string;
    category: string;
    description: string;
    barcode: string;
    priceUsd: number;
    offerPriceUsd: number;
    isOffer: boolean;
    stock: number;
    vesPrice: number | null;
  }>;
  productStatusCounts: {
    approvedInStock: number;
    pendingApproval: number;
    outOfStock: number;
    totalRaw: number;
  };
  buyerProfile: { name: string; kycStatus: string } | null;
  merchantProfile: { storeName: string; verificationStatus: string; deliveryEnabled: boolean } | null;
  userOrders: Array<{ id: string; store: string; status: string; totalUsd: number }>;
  despensaSales: Array<{
    id: string;
    customer: string;
    paymentType: string;
    status: string;
    deliveryStatus: string;
    totalUsd: number;
  }>;
  tickets: Array<{ subject: string; status: string }>;
  refunds: Array<{ amountUsd: number; status: string }>;
  unreadNotifications: number;
  adminQueues: {
    accounts: number;
    rif: number;
    kyc: number;
    products: number;
    payments: number;
    openTickets: number;
    details: {
      accounts: string[];
      rif: string[];
      kyc: string[];
      products: string[];
      payments: string[];
      tickets: string[];
    };
  } | null;
  adminMetrics: {
    buyersCount: number;
    buyersKycVerified: number;
    ordersCount: number;
    ordersGmvUsd: number;
    ordersCommissionUsd: number;
    ordersStoreNetUsd: number;
    payoutReadyCount: number;
    payoutReadyUsd: number;
    refundsCount: number;
    refundsPendingCount: number;
    refundsPendingUsd: number;
    recentOrders: Array<{ id: string; store: string; buyer: string; status: string; totalUsd: number }>;
  } | null;
}

export interface GroundedStatsSummary {
  connected: boolean;
  databaseId: string;
  dbError?: string;
  storesCount: number;
  productsCount: number;
  categoriesCount: number;
  exchangeRateUsd: number | null;
  userOrdersCount: number;
  despensaCount: number;
  ticketsCount: number;
  adminQueueCount: number;
}

export interface LocalAiEngineInput {
  message: string;
  history?: Array<{ role?: string; text?: string }>;
  grounded: {
    summaryText: string;
    stats: GroundedStatsSummary;
    structured: GroundedStructuredCatalog;
  };
  isAdminUser: boolean;
  databaseId: string;
  parsedMediaItems?: Array<{
    kind: 'image' | 'video' | 'audio' | 'document';
    name: string;
    mimeType: string;
    data?: string;
    textContent?: string;
  }>;
  textDocsNotes?: string;
}

export function normalizeLocalAiText(input: string): string {
  return input
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s.$%]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function stemSpanishWord(token: string): string {
  if (token.length <= 4) return token;
  if (token.endsWith('es') && token.length > 5) return token.slice(0, -2);
  if (token.endsWith('s') && token.length > 4) return token.slice(0, -1);
  return token;
}

export function computeLocalAiOverlap(a: string, b: string): number {
  if (!a || !b) return 0;
  const tokA = new Set(
    normalizeLocalAiText(a)
      .split(/\s+/)
      .filter((t) => t.length >= 4)
  );
  const tokB = new Set(
    normalizeLocalAiText(b)
      .split(/\s+/)
      .filter((t) => t.length >= 4)
  );
  if (tokA.size === 0 || tokB.size === 0) return 0;
  let common = 0;
  for (const t of tokA) {
    if (tokB.has(t)) common += 1;
  }
  return common / Math.min(tokA.size, tokB.size);
}

function hasWordMatch(normText: string, pattern: string): boolean {
  return new RegExp(`(?:^|\\s)(?:${pattern})(?=\\s|$)`).test(normText);
}

export interface LocalAiEngineResult {
  reply: string;
  matchedIntent: boolean;
}

export function generateLocalAiReply(params: LocalAiEngineInput): string {
  return generateLocalAiResult(params).reply;
}

export function generateLocalAiResult(params: LocalAiEngineInput): LocalAiEngineResult {
  const {
    message,
    history = [],
    grounded,
    isAdminUser,
    databaseId,
    parsedMediaItems = [],
    textDocsNotes = '',
  } = params;

  if (!grounded.stats.connected && grounded.stats.storesCount === 0 && grounded.stats.productsCount === 0) {
    throw new Error('LOCAL_AI_DB_UNAVAILABLE');
  }

  const requiresCloudMedia = parsedMediaItems.some(
    (item) =>
      item.kind === 'audio' ||
      item.kind === 'image' ||
      item.kind === 'video' ||
      (item.kind === 'document' && !item.textContent)
  );
  if (requiresCloudMedia) {
    throw new Error('LOCAL_AI_MEDIA_NEEDS_CLOUD_AI');
  }

  const { structured, stats } = grounded;
  const rawClean = message.trim();
  const norm = normalizeLocalAiText(rawClean);
  const rate = structured.exchangeRate?.rate || stats.exchangeRateUsd || 0;
  const safeHistory = Array.isArray(history)
    ? history.filter((h) => typeof h?.text === 'string' && h.text.trim().length > 0)
    : [];
  const lastAssistantMsg =
    [...safeHistory].reverse().find((h) => h.role === 'assistant' || h.role === 'model')?.text || '';
  const lastUserMsg = [...safeHistory].reverse().find((h) => h.role === 'user')?.text || '';
  const prevContextNorm = normalizeLocalAiText(`${lastUserMsg} ${lastAssistantMsg}`);
  const turnVariant = safeHistory.length % 3;

  const formatProductLine = (p: GroundedStructuredCatalog['products'][number], detailed = false): string => {
    const eff = p.isOffer && p.offerPriceUsd > 0 ? p.offerPriceUsd : p.priceUsd;
    const discountPct =
      p.isOffer && p.priceUsd > 0 && p.offerPriceUsd > 0 && p.offerPriceUsd < p.priceUsd
        ? Math.round(((p.priceUsd - p.offerPriceUsd) / p.priceUsd) * 100)
        : 0;
    const bsTxt = p.vesPrice !== null ? ` (~Bs. ${p.vesPrice.toFixed(2)})` : '';
    const offerTag = p.isOffer
      ? ` [OFERTA${discountPct > 0 ? ` -${discountPct}%` : ''}, antes $${p.priceUsd.toFixed(2)}]`
      : '';
    const base = `• ${p.name} — ${p.store || 'Tienda'}: $${eff.toFixed(2)}${bsTxt}${offerTag} | Stock: ${p.stock} uds`;
    if (!detailed) return base;
    const extraParts = [
      p.category ? `Cat: ${p.category}` : '',
      p.barcode ? `Cód. barras: ${p.barcode}` : '',
      p.description ? p.description : '',
    ].filter(Boolean);
    return `${base}${extraParts.length > 0 ? `\n  ${extraParts.join(' · ')}` : ''}`;
  };

  const formatStoreLine = (s: GroundedStructuredCatalog['stores'][number], detailed = false): string => {
    const prodCount = structured.products.filter(
      (p) => normalizeLocalAiText(p.store) === normalizeLocalAiText(s.name)
    ).length;
    const ratingTxt = s.rating > 0 ? ` ★ ${s.rating.toFixed(1)} (${s.reviewsCount})` : '';
    const delivTxt = s.deliveryEnabled ? `Delivery (${s.deliveryMode || 'activo'})` : 'Solo observación/catálogo';
    const base = `• ${s.name} — ${s.verified ? 'Verificada' : 'Sin check'} · ${delivTxt}${ratingTxt} · ${prodCount} producto(s) activos`;
    if (!detailed || !s.address) return base;
    return `${base}\n  Dirección: ${s.address}`;
  };

  const buildAdminSnapshotBlock = (detailed = false): string => {
    const q = structured.adminQueues;
    const m = structured.adminMetrics;
    const parts: string[] = [];

    if (m) {
      parts.push(
        `Panorama del Marketplace (Firestore en vivo):\n` +
          `• Comercios visibles: ${structured.stores.length} (${structured.stores.filter((s) => s.verified).length} verificados, ${structured.stores.filter((s) => s.deliveryEnabled).length} con delivery)\n` +
          `• Catálogo aprobado con stock: ${structured.products.length} productos (${structured.products.filter((p) => p.isOffer).length} en oferta, ${structured.products.reduce((s, p) => s + p.stock, 0)} unidades)\n` +
          `• Compradores (muestra): ${m.buyersCount} (${m.buyersKycVerified} con KYC aprobado)\n` +
          `• Pedidos (muestra ${m.ordersCount}): GMV $${m.ordersGmvUsd.toFixed(2)}${rate > 0 ? ` (~Bs. ${(m.ordersGmvUsd * rate).toFixed(2)})` : ''} · Neto comercios 80%: $${m.ordersStoreNetUsd.toFixed(2)} · Comisión 20%: $${m.ordersCommissionUsd.toFixed(2)}\n` +
          `• Liquidaciones listas: ${m.payoutReadyCount} ($${m.payoutReadyUsd.toFixed(2)}) · Reembolsos pendientes: ${m.refundsPendingCount} ($${m.refundsPendingUsd.toFixed(2)})`
      );
    }

    if (q) {
      const totalPending = q.accounts + q.rif + q.kyc + q.products + q.payments + q.openTickets;
      const linesQ: string[] = [
        `Colas Pendientes (${totalPending} por revisar):`,
        `• Cuentas (4. Verificaciones): ${q.accounts}${detailed && q.details.accounts.length ? ` → ${q.details.accounts.join(', ')}` : ''}`,
        `• RIF/Cédula (4. Verificaciones): ${q.rif}${detailed && q.details.rif.length ? ` → ${q.details.rif.join(', ')}` : ''}`,
        `• KYC +18 (4. Verificaciones): ${q.kyc}${detailed && q.details.kyc.length ? ` → ${q.details.kyc.join(', ')}` : ''}`,
        `• Productos (5. Productos): ${q.products}${detailed && q.details.products.length ? ` → ${q.details.products.join(', ')}` : ''}`,
        `• Comprobantes (8. Pagos): ${q.payments}${detailed && q.details.payments.length ? ` → ${q.details.payments.join(', ')}` : ''}`,
        `• Tickets abiertos (12. Soporte): ${q.openTickets}${detailed && q.details.tickets.length ? ` → ${q.details.tickets.join(', ')}` : ''}`,
      ];
      parts.push(linesQ.join('\n'));
    }

    if (detailed && m && m.recentOrders.length > 0) {
      parts.push(
        `Últimos pedidos:\n` +
          m.recentOrders
            .slice(0, 6)
            .map((o) => `• #${o.id.slice(0, 8)} · ${o.store} → ${o.buyer} · ${o.status} · $${o.totalUsd.toFixed(2)}`)
            .join('\n')
      );
    }

    return parts.join('\n\n');
  };

  // Documentos adjuntos de texto plano/CSV tienen prioridad si existen
  const responses: string[] = [];
  if (textDocsNotes.trim()) {
    const docChunks = parsedMediaItems
      .filter((m) => m.textContent)
      .map((m) => {
        const preview = m.textContent!.replace(/\s+/g, ' ').trim().slice(0, 500);
        return `Archivo "${m.name}":\n${preview}${m.textContent!.length > 500 ? '...' : ''}`;
      });
    if (docChunks.length > 0) {
      responses.push(`Lectura local de documento(s) adjunto(s):\n${docChunks.join('\n\n')}`);
    }
  }

  // 1. Prueba rápida de estado / "¿funcionas?" / "¿estás ahí?"
  const isLivenessCheck =
    hasWordMatch(norm, 'funcionas|sirves|vivo|viva|conectado|conectada|operando|online|trabajas') ||
    /^(hola\s+)?(funciona|sirve|activo|activa|en\s+linea|estas\s+(ahi|vivo|viva|conectad[oa]|operando|funcionando)|sigues\s+(ahi|activo|funcionando)|todo\s+bien|me\s+(lees|escuchas|entiendes)|hola\s+estas)(\s|[!.?])*$/.test(
      norm
    );

  if (isLivenessCheck && responses.length === 0) {
    const q = structured.adminQueues;
    const pendingTotal = q
      ? q.accounts + q.rif + q.kyc + q.products + q.payments + q.openTickets
      : 0;
    const rateNote = rate > 0 ? ` y tasa BCV Bs. ${rate.toFixed(2)}/USD` : '';
    const adminExtra = isAdminUser
      ? pendingTotal > 0
        ? ` Hay ${pendingTotal} revisión(es) pendiente(s) en cola.`
        : ' Sin revisiones pendientes en cola.'
      : '';
    const variants = [
      `Sí, estoy funcionando en vivo conectado a Firestore (${structured.stores.length} tienda(s) activa(s), ${structured.products.length} producto(s) con stock${rateNote}), sin usar APIs externas.${adminExtra} ¿Qué necesitas consultar?`,
      `Sí, operando con normalidad sobre tu base de datos en tiempo real (${structured.stores.length} tienda(s), ${structured.products.length} producto(s)${rateNote}). Dime qué dato o cálculo quieres revisar.`,
      `Totalmente operativo en modo local y leyendo Firestore al instante.${adminExtra} Puedes preguntarme sobre tiendas, precios en Bs., pagos, Fiado o el estado de la plataforma.`,
    ];
    return { reply: variants[turnVariant], matchedIntent: true };
  }

  // 2. Saludo simple
  const isGreetingOnly =
    /^(hola+|buen[oa]s(\s+(dias|tardes|noches))?|saludos|hey|hi|alo|que\s+tal|como\s+estas|todo\s+cool|buen\s+dia)(\s|[!.?])*$/.test(
      norm
    );

  if (isGreetingOnly && responses.length === 0) {
    const rateTxt = rate > 0 ? `, tasa BCV Bs. ${rate.toFixed(2)}/USD` : '';
    if (isAdminUser) {
      const q = structured.adminQueues;
      const pendingTotal = q
        ? q.accounts + q.rif + q.kyc + q.products + q.payments + q.openTickets
        : 0;
      const greetings = [
        `¡Hola! Conectado en vivo a Firestore (${structured.stores.length} tienda(s) activa(s), ${structured.products.length} producto(s) aprobados${rateTxt}). ${pendingTotal > 0 ? `Tienes ${pendingTotal} revisión(es) pendiente(s).` : 'Sin pendientes críticos.'} ¿Qué revisamos hoy?`,
        `¡Buenas! Todo listo en Consola Admin sobre Firestore en vivo (${structured.stores.length} tienda(s)${rateTxt}). Pídeme un reporte, cálculo en Bs., detalle de colas o cualquier duda.`,
        `¡Hola! IA Local activa sin APIs externas (${structured.stores.length} tienda(s), ${structured.products.length} producto(s)${rateTxt}). Dime en qué te ayudo.`,
      ];
      return { reply: greetings[turnVariant], matchedIntent: true };
    }
    return {
      reply: `¡Hola! Estoy conectado en vivo a AlExpressVE (${structured.stores.length} tienda(s) activa(s), ${structured.products.length} producto(s) con stock${rateTxt}). ¿Qué producto, tienda o duda quieres consultar?`,
      matchedIntent: true,
    };
  }

  // 3. Crítica o reporte de bugs ("tiene muchos bugs", "son respuestas ya en el codigo", "repites")
  const isCritiqueFeedback =
    /(muchos\s+bugs?|tiene\s+bugs?|tienes\s+bugs?|con\s+bugs?|fallas?\s+mucho|respuestas?\s+(ya\s+)?en\s+el\s+codigo|respuestas?\s+fijas|son\s+respuestas|esta\s+hardcodead|bot\s+tonto|no\s+(me\s+)?entend|repites|repetitiv|mensajes?\s+cortos|hazlo\s+funcionar|que\s+funcione|por\s+que\s+(dices|respondes|repites|pones|sale))/.test(
      norm
    ) && !/(pago|transferencia|pedido|producto|fiado|kyc|rif)/.test(norm);

  if (isCritiqueFeedback && responses.length === 0) {
    const variants = [
      `Tienes razón en señalarlo: ahora respondo directo según lo que escribas y cruzo tus consultas en tiempo real contra Firestore (${structured.stores.length} tienda(s), ${structured.products.length} producto(s)${rate > 0 ? `, BCV Bs. ${rate.toFixed(2)}/USD` : ''}). Cuando hay claves activas de Groq, Gemini, OpenRouter, Mistral o Cerebras en el servidor, las consultas abiertas pasan automáticamente a esas IAs.`,
      `Entendido. Para funcionar gratis sin APIs externas, primero intento resolver tu duda directamente con los datos reales de Firestore (${databaseId}). Si hay API keys configuradas (Groq, Gemini, OpenRouter, Mistral o Cerebras), tus preguntas abiertas se escalan automáticamente a ellas.`,
      `Recibido, gracias por probarlo directo. Si necesitas respuestas generativas libres más allá de los datos de AlExpressVE, asegúrate de tener una clave activa (Groq o Gemini) en Consola Admin → API Keys o en las variables de entorno del servidor.`,
    ];
    return { reply: variants[turnVariant], matchedIntent: true };
  }

  // 4. Respuestas directas Sí/No a preguntas concretas del usuario
  const isQuestionForm =
    rawClean.includes('?') ||
    /^(puedes|puedo|tienes|tengo|hay|aceptan|acepta|ves|observas|miras|cobras|cuesta|gasta|usa|usas|recuerdas|modificas|borras|apruebas|es\s+verdad|se\s+puede)\b/.test(
      norm
    );

  if (isQuestionForm && responses.length === 0) {
    if (/(ver\s+(mi\s+)?pantalla|observ(as|ar)\s+(mi\s+)?pantalla|captur(as|ar)\s+pantalla|ves\s+por\s+la\s+camara|espi(as|ar))/.test(norm)) {
      return {
        reply: 'No. Ni yo ni la aplicación capturamos, grabamos ni observamos tu pantalla, cámara ni entorno en ningún momento.',
        matchedIntent: true,
      };
    }
    if (/\b(cashea|stripe|paypal|zelle|binance|cripto|contra\s+entrega|efectivo)\b/.test(norm) && !/(donde\s+pago|metodos?\s+de\s+pago)/.test(norm)) {
      const mentioned = norm.match(/\b(cashea|stripe|paypal|zelle|binance|cripto|contra\s+entrega|efectivo)\b/)?.[1] || 'ese método';
      return {
        reply: `No, AlExpressVE no opera con ${mentioned}. Los pagos oficiales son Pago Móvil, Transferencia bancaria a tasa BCV (con verificación administrativa) y la opción de Fiado en tiendas con delivery habilitado.`,
        matchedIntent: true,
      };
    }
    if (/(iniciar\s+sesion\s+con\s+google|entrar\s+con\s+google|login\s+con\s+google|reservar|apartar\s+productos)/.test(norm)) {
      return {
        reply: 'No. En AlExpressVE no existe acceso con Google ni apartados/reservas de productos; el ingreso es por correo/teléfono y contraseña (con verificación OTP) y los pedidos se concretan por compra directa o Fiado con delivery.',
        matchedIntent: true,
      };
    }
    if (/(puedes\s+(aprobar|rechazar|verificar|validar)|verificas\s+(cedula|rif|kyc|identidad|pagos|productos)|apruebas\s+productos)/.test(norm)) {
      return {
        reply: 'No. La verificación de identidad (+18), biometría KYC, RIF SENIAT, aprobación de productos y validación de pagos la realizan exclusivamente administradores humanos desde la Consola Admin.',
        matchedIntent: true,
      };
    }
    if (/(puedes\s+(borrar|eliminar|modificar|editar|cambiar|escribir)|modificas\s+(datos|la\s+base))/.test(norm)) {
      return {
        reply: 'No. Como asistente opero únicamente en modo lectura sobre Firestore: puedo consultar datos en vivo, pero nunca creo, modifico ni elimino registros por mi cuenta.',
        matchedIntent: true,
      };
    }
    if (/(cobras|cuesta\s+dinero|tengo\s+que\s+pagar|gasta(s)?\s+(saldo|tokens|dinero)|usa(s)?\s+api(\s+paga)?|necesita(s)?\s+api)/.test(norm) && !/api\s*key/.test(norm)) {
      return {
        reply: 'No. Como IA Local corro directamente en el servidor de tu aplicación consultando Firestore sin usar claves pagas ni consumir créditos de APIs externas.',
        matchedIntent: true,
      };
    }
    if (/(tienes\s+acceso\s+a\s+(la\s+)?base|ves\s+(la\s+)?base\s+de\s+datos|lees\s+firestore|conectad[oa]\s+a\s+(la\s+)?base)/.test(norm)) {
      return {
        reply: `Sí, leo en tiempo real tus colecciones autorizadas de Firestore (${structured.stores.length} tienda(s) activa(s), ${structured.products.length} producto(s) aprobados${rate > 0 ? `, tasa BCV Bs. ${rate.toFixed(2)}/USD` : ''}). En sesiones públicas jamás cargo métricas privadas de administración.`,
        matchedIntent: true,
      };
    }
    if (/(tienes\s+memoria|recuerdas\s+(lo\s+que\s+dije|la\s+conversacion)|guardas\s+(el\s+)?historial)/.test(norm)) {
      return {
        reply: `Sí, tomo en cuenta los últimos mensajes de esta conversación abierta (${safeHistory.length} turno(s) hasta ahora) para entender seguimientos como "dime más" o "en bolívares", sin enviar tus chats a servidores de terceros.`,
        matchedIntent: true,
      };
    }
  }

  // 5. Confidencialidad, privacidad y publicación pública
  const isConfidentialityIntent =
    /(confidencial|privad|privacidad|secreto|sensible|filtrar|filtra|exponer|expone|revelar|revela|divulgar|terceros|proteg|no\s+diras\s+nada|no\s+digas|callad|seguro\s+publicar|si\s+(te\s+|lo\s+|la\s+)?public|cuando\s+se\s+publique|quien\s+puede\s+ver|datos\s+personales|informacion\s+privada)/.test(
      norm
    ) ||
    (/(publicar|publico|publica|produccion|salir\s+en\s+vivo)/.test(norm) &&
      !/(producto|articulo|catalogo|tienda)/.test(norm));

  // 6. Habilidades / capacidades (estrictamente acotado: NO coincide con "funcionas" ni "como funciona el fiado")
  const isCapabilityAskIntent =
    /(habilidad|habilidades|capacidad|capacidades|cuales\s+son\s+tus\s+funciones|que\s+funciones\s+tienes|para\s+que\s+sirve(s)?|que\s+(sabes|puedes)\s+hacer|que\s+sabes|que\s+haces|en\s+que\s+(me\s+)?(puedes\s+)?ayud|como\s+me\s+(puedes\s+)?ayud|como\s+(funcionas|trabajas|operas)|cual\s+es\s+tu\s+(nombre|funcion|proposito|rol)|quien\s+(eres|te\s+creo)|que\s+eres)/.test(
      norm
    );

  // 7. Identidad / sesión del usuario
  const isUserIdentityIntent =
    /^(quien\s+soy|cual\s+es\s+mi\s+(cuenta|perfil|rol)|que\s+rol\s+tengo|mi\s+perfil|mi\s+sesion|estoy\s+conectado)(\s|[!.?])*$/.test(
      norm
    );

  const hasConcreteDomainAsk =
    /(tasa|bcv|dolar|bolivar|ves|\bbs\b|comision|80%|20%|fiado|despensa|pago\s*movil|transferencia|pedido|reembolso|ticket|kyc|rif|barcode|codigo\s+de\s+barra|cola|pendiente|reporte|metrica|venta|producto|tienda|catalogo|oferta|precio|stock|categoria|delivery|api\s*key)/.test(
      norm
    );

  const isAckOrPraiseIntent =
    !hasConcreteDomainAsk &&
    !isConfidentialityIntent &&
    !isCapabilityAskIntent &&
    !isUserIdentityIntent &&
    /(gracias|muchas\s+gracias|perfecto|excelente|genial|chevere|brutal|buen\s+trabajo|vamos\s+por\s+buen\s+camino|vas\s+bien|entendido|listo|de\s+acuerdo|me\s+parece|estupendo|super|^(ok|vale|bien|claro|si|sip|aja)(\s|[!.])*$)/.test(
      norm
    );

  const isFollowUpRequest =
    !isConfidentialityIntent &&
    !isAckOrPraiseIntent &&
    !isUserIdentityIntent &&
    (/(^(y\s+|pero\s+)?(dime\s+mas|mas\s+detalle|detalla|amplia|profundiza|explica(\s+mejor|\s+mas)?|cuales\s+son|lista(\s+completa|\s+todos)?|todos|muestra(\s+mas|\s+todos)?|sigue|continua|dame\s+ejemplos|otro|otra|por\s+que|como\s+funciona\s+eso|y\s+en\s+bolivares|en\s+bs|en\s+dolares)\b)/.test(
      norm
    ) ||
      (norm.split(/\s+/).length <= 3 && /^(mas|detalles|ejemplos|todos|siguiente|resumen|como|donde)\??$/.test(norm)));

  let skipAntiRepetitionSuffix = false;

  if (isConfidentialityIntent) {
    skipAntiRepetitionSuffix = true;
    const openings = [
      'Puedes publicar tranquilo: nunca revelaré claves, métricas internas ni datos confidenciales.',
      'Sí, garantizado: al publicar la app ningún visitante podrá ver ni extraer información confidencial desde la IA.',
      'Por supuesto: si me publicas, mantengo estrictamente aislados los datos privados y las claves del sistema.',
    ];
    const detail = isAdminUser
      ? 'Aquí en Consola Admin ves tus métricas porque iniciaste sesión en un dispositivo autorizado; cuando un comprador entra en la app pública, esas colecciones ni siquiera se cargan y firestore.rules bloquea API Keys, KYC, cédulas, RIFs y pagos de terceros.'
      : 'En sesiones públicas solo leo tiendas activas, productos aprobados, tasa BCV y cuentas oficiales de pago; las reglas de Firestore bloquean claves privadas, KYC y datos de otros usuarios.';
    responses.push(`${openings[turnVariant]} ${detail} Además, mientras esté activa la IA Local, tus consultas se procesan en tu servidor sin enviarse a APIs externas.`);
  }

  if (isAckOrPraiseIntent && responses.length === 0) {
    const praiseReplies = isAdminUser
      ? [
          `¡Perfecto! Sigo atento sobre Firestore en vivo (${structured.stores.length} tienda(s), ${structured.products.length} producto(s)${rate > 0 ? `, BCV Bs. ${rate.toFixed(2)}/USD` : ''}). ¿Qué consultamos ahora?`,
          '¡Excelente! Cuando quieras revisamos colas, conversiones a bolívares o el estado de las tiendas.',
          '¡Listo! Escríbeme cualquier consulta puntual cuando la necesites.',
        ]
      : [
          '¡Con gusto! Dime si quieres consultar algún producto, tienda o cálculo a tasa BCV.',
          '¡Perfecto! Aquí estoy para ayudarte con compras, pagos, Fiado o delivery.',
          '¡Genial! Escríbeme cuando necesites revisar algo más.',
        ];
    return { reply: praiseReplies[turnVariant], matchedIntent: true };
  }

  if (isUserIdentityIntent) {
    skipAntiRepetitionSuffix = true;
    if (isAdminUser) {
      responses.push(
        `Estás conectado como Administrador verificado en un dispositivo autorizado sobre la base ${databaseId}, con acceso completo a métricas, colas de revisión y pruebas de IA Local.`
      );
    } else if (structured.merchantProfile) {
      responses.push(
        `Tu sesión corresponde al comercio ${structured.merchantProfile.storeName} (verificación: ${structured.merchantProfile.verificationStatus}, delivery: ${structured.merchantProfile.deliveryEnabled ? 'activo' : 'desactivado'}).`
      );
    } else if (structured.buyerProfile) {
      responses.push(
        `Tu sesión corresponde al comprador ${structured.buyerProfile.name} (KYC: ${structured.buyerProfile.kycStatus}).`
      );
    } else {
      responses.push('Estás navegando como visitante en modo público, con acceso al catálogo aprobado, tiendas activas y tasa BCV.');
    }
  }

  if (isCapabilityAskIntent) {
    skipAntiRepetitionSuffix = true;
    const pCounts = structured.productStatusCounts;
    const prodTxt =
      pCounts.approvedInStock > 0
        ? `${pCounts.approvedInStock} producto(s) con stock`
        : `0 productos publicados${pCounts.pendingApproval > 0 ? ` (${pCounts.pendingApproval} por aprobar)` : ''}`;
    const adminPart = isAdminUser
      ? ' En tu Consola Admin también resumo colas pendientes (cuentas, RIF, KYC, productos, pagos, tickets), ventas globales, liquidaciones y reembolsos.'
      : '';
    responses.push(
      `Consulto Firestore en vivo sin APIs externas: ahora mismo leo ${structured.stores.length} tienda(s) activa(s), ${prodTxt}, categorías, cuentas de pago oficiales y tasa BCV${rate > 0 ? ` (Bs. ${rate.toFixed(2)}/USD)` : ''}.${adminPart} También calculo montos USD/Bs. con reparto 80%/20%, explico Fiado/Despensa, delivery y reglas de seguridad, y leo archivos de texto/CSV que adjuntes.`
    );
  }

  // Coincidencia directa con el nombre de alguna tienda real en Firestore
  const matchedStoresByName = structured.stores.filter((s) => {
    const cleanStore = normalizeLocalAiText(s.name);
    return cleanStore.length >= 3 && norm.includes(cleanStore);
  });
  if (matchedStoresByName.length > 0 && !isConfidentialityIntent && !isCapabilityAskIntent) {
    responses.push(
      `Información en Firestore para ${matchedStoresByName.map((s) => s.name).join(', ')}:\n` +
        matchedStoresByName.map((s) => formatStoreLine(s, true)).join('\n')
    );
  }

  // Seguimiento contextual inteligente sobre el turno previo
  if (isFollowUpRequest && prevContextNorm) {
    if (/(cola|pendiente|aprobar|revisar|kyc|rif|solicitud|reporte|balance|ventas|ingresos|gmv|comision)/.test(prevContextNorm) && isAdminUser) {
      responses.push(`Ampliación sobre la consulta anterior:\n\n${buildAdminSnapshotBlock(true)}`);
    } else if (/(producto|catalogo|harina|oferta|precio|stock|tienda|comercio|categoria)/.test(prevContextNorm)) {
      const extraProds = structured.products.slice(0, 18).map((p) => formatProductLine(p, true));
      const extraStores = structured.stores.slice(0, 12).map((s) => formatStoreLine(s, true));
      if (extraProds.length > 0) {
        responses.push(`Listado ampliado de productos (${structured.products.length}):\n${extraProds.join('\n')}`);
      }
      if (extraStores.length > 0) {
        responses.push(`Detalle de tiendas activas (${structured.stores.length}):\n${extraStores.join('\n')}`);
      }
    } else if (/(tasa|bcv|dolar|bolivar|ves|bs|comision|80%|20%|liquidacion)/.test(prevContextNorm) && rate > 0) {
      const tableRows = [1, 5, 10, 20, 50, 100].map((usd) => {
        const fin = calculateSubOrderFinancials(usd, 0, rate);
        return `• $${usd.toFixed(2)} = Bs. ${(usd * rate).toFixed(2)} → Tienda 80%: $${fin.storeNetProductsUsd.toFixed(2)} | Comisión 20%: $${fin.alExpressCommissionUsd.toFixed(2)}`;
      });
      responses.push(
        `Tabla de conversión y reparto 80%/20% (BCV Bs. ${rate.toFixed(2)}/USD):\n${tableRows.join('\n')}`
      );
    } else if (/(fiado|despensa|almacen|pago|pedido|reembolso|ticket)/.test(prevContextNorm)) {
      responses.push(
        `Detalle de Fiado y Despensa:\n` +
          `1. En línea solo se habilita si la tienda tiene delivery activo y el comprador confirma su solicitud.\n` +
          `2. El stock se descuenta al confirmar el fiado, incluso antes de verificar el pago.\n` +
          `3. El abono o cobro posterior se verifica en Almacén → Despensa/Fiados sin descontar stock dos veces.` +
          (structured.despensaSales.length > 0
            ? `\n\nMovimientos recientes (${structured.despensaSales.length}):\n` +
              structured.despensaSales
                .slice(0, 8)
                .map((d) => `• #${d.id.slice(0, 8)} (${d.customer}): ${d.paymentType} · ${d.status} · $${d.totalUsd.toFixed(2)}`)
                .join('\n')
            : '')
      );
    }
  }

  // Reporte ejecutivo / analítica Admin
  if (
    isAdminUser &&
    /(reporte|estadistica|metrica|balance|venta|ingreso|ganancia|gmv|auditoria|dashboard|como\s+va(\s+todo|\s+el\s+negocio)?|estado\s+general|resumen\s+(general|completo)|cuantos\s+(comprador|comercio|usuario|pedido|reembolso))/.test(
      norm
    )
  ) {
    responses.push(buildAdminSnapshotBlock(true));
  }

  // Colas pendientes Admin
  if (
    isAdminUser &&
    structured.adminQueues &&
    /(cola|pendiente|por\s+aprobar|por\s+revisar|kyc|rif|solicitud|moderaci|comprobante|por\s+validar)/.test(norm)
  ) {
    const q = structured.adminQueues;
    const totalQ = q.accounts + q.rif + q.kyc + q.products + q.payments + q.openTickets;
    responses.push(
      `Colas pendientes en Consola Admin (${totalQ} elemento(s)):\n` +
        `• Solicitudes de cuenta: ${q.accounts}${q.details.accounts.length ? ` (${q.details.accounts.join(', ')})` : ''}\n` +
        `• RIF/Cédula: ${q.rif}${q.details.rif.length ? ` (${q.details.rif.join(', ')})` : ''}\n` +
        `• KYC biométrico (+18): ${q.kyc}${q.details.kyc.length ? ` (${q.details.kyc.join(', ')})` : ''}\n` +
        `• Productos: ${q.products}${q.details.products.length ? ` (${q.details.products.join(', ')})` : ''}\n` +
        `• Pagos por verificar: ${q.payments}${q.details.payments.length ? ` (${q.details.payments.join(', ')})` : ''}\n` +
        `• Tickets abiertos: ${q.openTickets}${q.details.tickets.length ? ` (${q.details.tickets.join(', ')})` : ''}`
    );
  }

  // Calculadora de tasa BCV y divisas
  if (
    /(tasa|bcv|dolar|cambio|bolivar|ves|\bbs\b|cuanto\s+(es|son)\s+\$?\d+|convierte|convertir|tabla|\$\s*\d+)/.test(
      norm
    )
  ) {
    if (rate > 0) {
      const usdMatch = rawClean.match(/\$\s*(\d+(?:[.,]\d+)?)|(\d+(?:[.,]\d+)?)\s*(?:usd|d[oó]lares?)/i);
      const bsMatch = rawClean.match(/(\d+(?:[.,]\d+)?)\s*(?:bs\.?|bol[ií]vares?|ves)\b/i);
      const bareAmountMatch =
        !usdMatch && !bsMatch && /(cuanto\s+(es|son)|convierte|convertir|calcula)/.test(norm)
          ? rawClean.match(/\b(\d+(?:[.,]\d+)?)\b/)
          : null;

      let convBlock = '';
      if (usdMatch || bareAmountMatch) {
        const rawNum = usdMatch ? usdMatch[1] || usdMatch[2] : bareAmountMatch![1];
        const num = Number(rawNum.replace(',', '.'));
        if (num > 0) {
          const fin = calculateSubOrderFinancials(num, 0, rate);
          convBlock = `\n• $${num.toFixed(2)} USD = Bs. ${(num * rate).toFixed(2)} (Tienda 80%: $${fin.storeNetProductsUsd.toFixed(2)} | Comisión 20%: $${fin.alExpressCommissionUsd.toFixed(2)}).`;
        }
      } else if (bsMatch) {
        const num = Number(bsMatch[1].replace(',', '.'));
        if (num > 0) {
          convBlock = `\n• Bs. ${num.toFixed(2)} = $${(num / rate).toFixed(2)} USD a tasa BCV.`;
        }
      } else {
        convBlock = `\nReferencias rápidas: $5 = Bs. ${(5 * rate).toFixed(2)} | $10 = Bs. ${(10 * rate).toFixed(2)} | $20 = Bs. ${(20 * rate).toFixed(2)}.`;
      }
      responses.push(
        `Tasa BCV en vivo: Bs. ${rate.toFixed(2)} / USD (${structured.exchangeRate?.source || 'BCV'}).${convBlock}`
      );
    } else {
      responses.push('La tasa BCV está sincronizándose con Firestore. Puedes revisarla o fijarla manualmente en 16. Config y Auditoría.');
    }
  }

  // Reglas financieras 80/20 + liquidaciones
  if (
    /(comision|comisiones|80%|20%|reparto|porcentaje|liquidaci|disponible\s+para\s+transferencia|transferir\s+a\s+tienda|payout)/.test(
      norm
    )
  ) {
    const amountMatch = rawClean.match(/\$?\s*(\d+(?:[.,]\d+)?)/);
    const val = amountMatch ? Number(amountMatch[1].replace(',', '.')) : 10;
    const calcAmount = val > 0 && val <= 100_000 ? val : 10;
    const fin = calculateSubOrderFinancials(calcAmount, 0, rate > 0 ? rate : 1);
    const payoutNote =
      isAdminUser && structured.adminMetrics
        ? ` En plataforma hay ${structured.adminMetrics.payoutReadyCount} liquidación(es) lista(s) por $${structured.adminMetrics.payoutReadyUsd.toFixed(2)}.`
        : '';
    responses.push(
      `Reparto financiero sobre $${calcAmount.toFixed(2)} en productos: 80% tienda ($${fin.storeNetProductsUsd.toFixed(2)}${rate > 0 ? ` / Bs. ${(fin.storeNetProductsUsd * rate).toFixed(2)}` : ''}) y 20% AlExpressVE ($${fin.alExpressCommissionUsd.toFixed(2)}${rate > 0 ? ` / Bs. ${(fin.alExpressCommissionUsd * rate).toFixed(2)}` : ''}); el delivery tiene 0% de comisión.${payoutNote}`
    );
  }

  // Fiado y Despensa POS
  if (/(fiado|fiao|credito|despensa|almacen|pos)/.test(norm)) {
    let despensaLive = '';
    if (structured.despensaSales.length > 0) {
      const fiados = structured.despensaSales.filter((d) => d.paymentType === 'fiado' || /fiado/.test(d.status));
      const totalFiadoUsd = fiados.reduce((acc, f) => acc + f.totalUsd, 0);
      despensaLive =
        `\nMovimientos en Despensa (${structured.despensaSales.length}, ${fiados.length} fiado(s) por $${totalFiadoUsd.toFixed(2)}):\n` +
        structured.despensaSales
          .slice(0, 5)
          .map((d) => `• #${d.id.slice(0, 8)} (${d.customer}): ${d.paymentType} · ${d.status} · $${d.totalUsd.toFixed(2)}`)
          .join('\n');
    }
    responses.push(
      `Fiado y Despensa: el Fiado online solo aparece en comercios con delivery activo, exige confirmación del comprador y descuenta stock inmediatamente en Firestore; luego el comercio valida el pago en Almacén → Despensa/Fiados.${despensaLive}`
    );
  }

  // Cuentas oficiales y métodos de pago
  if (/(pago\s*movil|donde\s+pago|cuenta\s+oficial|transferencia|como\s+pag|metodo\s+de\s+pago|metodos\s+de\s+pago|checkout)/.test(norm)) {
    const pm = structured.payment;
    const linesPago: string[] = [];
    if (pm.pagoMovilBank || pm.pagoMovilPhone) {
      linesPago.push(
        `• Pago Móvil: ${pm.pagoMovilBank || 'Banco'} · ${pm.pagoMovilPhone || 'Ver checkout'}${pm.pagoMovilDoc ? ` · ${pm.pagoMovilDoc}` : ''}`
      );
    }
    if (pm.transferenciaBank || pm.transferenciaAccount) {
      linesPago.push(
        `• Transferencia: ${pm.transferenciaBank || 'Banco'} · ${pm.transferenciaAccount || 'Ver checkout'}${pm.transferenciaHolder ? ` · ${pm.transferenciaHolder}` : ''}`
      );
    }
    responses.push(
      `Cuentas receptoras oficiales:\n` +
        `${linesPago.length > 0 ? linesPago.join('\n') : '• Configuradas en métodos de pago para el checkout.'}\n` +
        `Los comprobantes se validan manualmente en Administración (8. Pagos).`
    );
  }

  // Pedidos, reembolsos, cancelaciones y tickets
  if (/(pedido|subpedido|estado\s+de\s+mis|compra|reembolso|ticket|cancelar|cancelacion|notificaci)/.test(norm)) {
    const parts: string[] = [];
    if (structured.userOrders.length > 0) {
      parts.push(
        `Tus subpedidos (${structured.userOrders.length}):\n` +
          structured.userOrders
            .slice(0, 6)
            .map((o) => `• #${o.id.slice(0, 8)} (${o.store}): ${o.status} · $${o.totalUsd.toFixed(2)}`)
            .join('\n')
      );
    } else if (isAdminUser && structured.adminMetrics && structured.adminMetrics.recentOrders.length > 0) {
      parts.push(
        `Últimos pedidos en plataforma (${structured.adminMetrics.ordersCount} muestreados):\n` +
          structured.adminMetrics.recentOrders
            .slice(0, 6)
            .map((o) => `• #${o.id.slice(0, 8)} (${o.store} → ${o.buyer}): ${o.status} · $${o.totalUsd.toFixed(2)}`)
            .join('\n')
      );
    }
    if (isAdminUser && structured.adminMetrics) {
      parts.push(
        `Reembolsos en BD: ${structured.adminMetrics.refundsCount} total(es), ${structured.adminMetrics.refundsPendingCount} pendiente(s) ($${structured.adminMetrics.refundsPendingUsd.toFixed(2)}).`
      );
    } else if (structured.refunds.length > 0) {
      parts.push(`Tus reembolsos: ${structured.refunds.map((r) => `$${r.amountUsd.toFixed(2)} (${r.status})`).join(', ')}.`);
    }
    if (structured.tickets.length > 0) {
      parts.push(`Tus tickets: ${structured.tickets.map((t) => `"${t.subject}" (${t.status})`).join(', ')}.`);
    }
    parts.push(
      'Cancelación: el comprador puede cancelar directo en "Pago pendiente", "Pago aprobado" o "Pedido recibido por la tienda"; después requiere solicitud al administrador.'
    );
    responses.push(parts.join('\n\n'));
  }

  // KYC, RIF, publicación de productos y código de barras
  if (
    /(kyc|identidad|cedula|rif|biometr|validar\s+producto|aprobar\s+producto|publicar\s+(un\s+)?producto|codigo\s+de\s+barra|barcode|camara|pantalla)/.test(
      norm
    )
  ) {
    responses.push(
      `Reglas de validación y publicación: todo producto nuevo exige escanear su código de barras con la cámara y pasa a revisión humana en Consola Admin (igual que cédulas +18, biometría KYC y RIF SENIAT). Ni la IA ni el navegador observan pantallas.`
    );
  }

  // Permisos multiplataforma
  if (/\b(permiso|permisos|apk|android|windows|exe|ubicacion|gps|capacitor|electron)\b/.test(norm)) {
    responses.push(
      `Permisos por plataforma: en Web y Windows (.exe) se solicitan directamente desde los diálogos nativos; en Android APK, si falta un permiso se abre Ajustes → Aplicaciones → AlExpressVE enfocado en ese permiso.`
    );
  }

  // Arquitectura de IA, API Keys y dispositivos admin
  if (/(api\s*key|api\s*keys|ia\s*local|\bgroq\b|\bgemini\b|\bopenrouter\b|\bmistral\b|\bcerebras\b|google\s*maps|\bdispositivos?\b)/.test(norm)) {
    responses.push(
      `IA y claves: IA Local consulta Firestore (${databaseId}) sin costo; si falla o adjuntas imagen/audio/video actúan en cascada Groq → Gemini AI → OpenRouter → Mistral → Cerebras usando las claves en configuracion_alexpress/plataforma/API Keys. Cada admin tiene un tope de 3 dispositivos autorizados.`
    );
  }

  // Delivery y carrito multitienda
  if (/(delivery|envio|zona|tarifa|carrito\s+multitienda)/.test(norm)) {
    const withDeliv = structured.stores.filter((s) => s.deliveryEnabled);
    responses.push(
      `Delivery multitienda: el carrito agrupa por comercio según su modalidad (gratis, tarifa fija, gratis sobre mínimo o por zonas). Ahora mismo ${withDeliv.length} de ${structured.stores.length} tienda(s) activa(s) tiene delivery habilitado${withDeliv.length ? ` (${withDeliv.map((s) => s.name).join(', ')})` : ''}.`
    );
  }

  // Cómo comprar paso a paso
  if (/(como\s+compr|como\s+hago\s+un\s+pedido|pasos?\s+para\s+compr|quiero\s+compr|como\s+funciona\s+(el\s+carrito|la\s+compra|alexpressve)|usar\s+la\s+app)/.test(norm)) {
    responses.push(
      `Cómo comprar en AlExpressVE:\n` +
        `1. Busca un producto (por texto, categoría o escáner de código de barras) o elige una tienda.\n` +
        `2. Agrégalo al carrito (puedes combinar varias tiendas si tienen delivery activo).\n` +
        `3. Elige Pago Móvil, Transferencia bancaria (tasa BCV) o Fiado (si el comercio tiene delivery) y confirma tu pedido.`
    );
  }

  // Registro, inicio de sesión, recuperación, cambio de contraseña o PIN
  if (/(registr|crear\s+cuenta|iniciar\s+sesion|entrar|login|contrasena|password|clave\s+de\s+acceso|\bpin\b|olvide|recuperar|otp|turnstile|captcha)/.test(norm) && !/api\s*key/.test(norm)) {
    responses.push(
      `Cuenta y seguridad: el registro es con correo/teléfono, contraseña (+18 en compradores) y verificación por código de 4 dígitos más captcha de seguridad. Una vez iniciada la sesión puedes cambiar tanto tu contraseña como tu PIN de 6 dígitos desde tu Perfil (comprador) o Configuración (comercio). Si olvidaste el PIN, usa la recuperación dual por correo/número.`
    );
  }

  // Modo invitado
  if (/\b(invitado|invitada|sin\s+cuenta|sin\s+registr|modo\s+demo|prueba|probar\s+sin)\b/.test(norm)) {
    responses.push(
      `Modo invitado: pulsa "Iniciar sesión como invitado" en la pantalla de entrada para explorar todas las tiendas reales, buscar productos, usar el escáner, mapas y filtros. En este modo las compras (Pago Móvil, Transferencia, Fiado y entrega), las reseñas, los favoritos, las rifas y el chat con tiendas se simulan localmente en tu dispositivo sin tocar la base de datos.`
    );
  }

  // Rifas de productos
  if (/\b(rifa|rifas|sorteo|sorteos|boleto|boletos|ganador)\b/.test(norm)) {
    responses.push(
      `Rifas en AlExpressVE: los comercios pueden crear rifas de productos con mínimo 50 números e imagen personalizada (incluso si aún no están verificados). Al cerrar, el vendedor elige el número ganador y la app envía notificación automática tanto a quien ganó como al resto de participantes.`
    );
  }

  // Strikes y suspensión de vendedores
  if (/\b(strike|strikes|sancion|suspendid[oa]|suspension|bloquear\s+ip|ip\s+bloqueada)\b/.test(norm)) {
    responses.push(
      `Strikes y seguridad: las cuentas de vendedor acumulan strikes visibles para los compradores. Al llegar a 3 strikes, la cuenta se suspende automáticamente y el comercio debe abrir un ticket con soporte humano. Si una IP fue bloqueada por administración, también puede solicitar revisión mediante ticket de asistencia.`
    );
  }

  // Precio del vendedor (costo paquete + ganancia + 20% comisión)
  if (/(precio\s+del\s+paquete|costo\s+del\s+paquete|margen\s+de\s+ganancia|porcentaje\s+de\s+ganancia|como\s+poner\s+precio|calcular\s+precio)/.test(norm)) {
    responses.push(
      `Cálculo de precio al publicar: primero ingresas el costo total del paquete del producto y el porcentaje de ganancia que deseas (por ejemplo 20%); la plataforma suma automáticamente ese margen más el 20% fijo de comisión de AlExpressVE para calcular el precio final.`
    );
  }

  // Ubicación, mapas, horarios y buscador difuso de tiendas
  if (/(ubicacion|mapa|google\s+maps|horario|horarios|abierto|cerrado|donde\s+queda|direccion)/.test(norm)) {
    responses.push(
      `Ubicación y horarios: cada tienda muestra un botón "Ver ubicación de la tienda" en Google Maps sin importar si tiene delivery o no, además de su estado Abierto/Cerrado según hora de Venezuela. En el apartado Tiendas hay un buscador que también sugiere nombres parecidos si te equivocas al escribir.`
    );
  }

  // Soporte humano / ayuda / contacto / reclamo
  if (/(soporte\s+humano|hablar\s+con\s+(un\s+)?(humano|admin|asesor|alguien)|necesito\s+ayuda|ayuda\s+urgente|contacto|contactar|reclamo|problema\s+con\s+mi|no\s+me\s+llego|estafa|denuncia)/.test(norm)) {
    responses.push(
      `Soporte humano: si necesitas atención directa de un administrador (por ejemplo reclamos, cuentas suspendidas, bloqueos de IP o pagos demorados), usa el botón "Hablar con soporte humano" o abre un ticket en este mismo Centro de Ayuda para que el equipo te responda.`
    );
  }

  // Búsqueda en catálogo / listado de tiendas / categorías (solo cuando el usuario busca o pregunta por catálogo)
  const stopWords = new Set([
    'que', 'cual', 'cuales', 'como', 'donde', 'cuando', 'cuanto', 'cuantos', 'cuantas', 'cuesta', 'vale', 'hay',
    'tiene', 'tienen', 'tienda', 'tiendas', 'comercio', 'comercios', 'producto', 'productos', 'disponible', 'disponibles',
    'ahora', 'hoy', 'para', 'con', 'sin', 'por', 'del', 'las', 'los', 'una', 'uno', 'unos', 'unas', 'sobre', 'esta',
    'estan', 'quiero', 'busco', 'buscar', 'necesito', 'hola', 'buenas', 'dias', 'tardes', 'noches', 'precio', 'precios',
    'oferta', 'ofertas', 'dime', 'muestra', 'ver', 'alexpressve', 'base', 'datos', 'firestore', 'y', 'o', 'de', 'la',
    'el', 'en', 'un', 'dame', 'lista', 'todos', 'todas', 'completa', 'completo', 'mas', 'detalle', 'detalles', 'favor',
    'puedes', 'puedo', 'decir', 'explica', 'explicame', 'acerca', 'info', 'informacion', 'cualquier', 'cosa',
    'si', 'no', 'te', 'me', 'se', 'lo', 'le', 'les', 'nos', 'su', 'sus', 'tu', 'tus', 'mi', 'mis', 'es', 'son', 'fue',
    'era', 'ser', 'estar', 'esto', 'eso', 'esa', 'ese', 'algo', 'nada', 'todo', 'muy', 'menos', 'pero', 'porque',
    'aunque', 'hacer', 'hace', 'haces', 'dices', 'diras', 'digo', 'hablar', 'hablas', 'sabes', 'quieres', 'tengo',
    'tienes', 'eres', 'soy', 'estoy', 'estas', 'habilidad', 'habilidades', 'capacidad', 'capacidades', 'funcion',
    'funciones', 'funcionas', 'sirves', 'sirve', 'memoria', 'nombre', 'rol', 'ayudas', 'ayudame', 'cuentame', 'presentate',
    'publico', 'publicar', 'publicas', 'confidencial', 'privado', 'secreto', 'seguro', 'pasa', 'creo', 'crees',
    'bueno', 'malo', 'solo', 'solamente', 'tambien', 'aqui', 'alla', 'asi', 'ya', 'aun', 'todavia', 'bien', 'mal',
    'mejora', 'mejor', 'repites', 'gracias', 'ok', 'vale', 'claro', 'listo', 'perfecto', 'genial', 'bugs', 'bug',
  ]);
  const rawTokens = norm
    .split(/\s+/)
    .filter((t) => t.length >= 2 && !stopWords.has(t));
  const wantsCatalogOverview =
    /\b(tienda|tiendas|comercio|comercios|producto|productos|catalogo|disponible|disponibles|oferta|ofertas|descuento|categoria|categorias|comprar|vende|venden|stock|inventario|articulo|articulos|busco|buscar|tienen)\b/.test(
      norm
    );
  const barcodeMatch = rawClean.match(/\b\d{6,14}\b/);
  const startsAsConversationalClause =
    /^(que|cual|cuales|quien|quienes|donde|cuando|como|porque|por\s+que|para\s+que|si|no|te|me|tienes|sabes|puedes|eres|soy|estoy|estas|son|dime|cuentame|explicame|ayudame|crees|piensas|opinas)\b/.test(
      norm
    );
  const looksLikeShortCatalogKeyword =
    !isConfidentialityIntent &&
    !isCapabilityAskIntent &&
    !isUserIdentityIntent &&
    !rawClean.includes('?') &&
    rawClean.split(/\s+/).length <= 3 &&
    rawTokens.length >= 1 &&
    !startsAsConversationalClause &&
    structured.products.length > 0;

  if (
    !isConfidentialityIntent &&
    !isCapabilityAskIntent &&
    !isUserIdentityIntent &&
    (barcodeMatch || rawTokens.length > 0 || wantsCatalogOverview)
  ) {
    let matchedProducts = structured.products;
    let matchMode: 'barcode' | 'offers' | 'search' | 'overview' = 'overview';

    if (barcodeMatch) {
      matchMode = 'barcode';
      const code = barcodeMatch[0];
      matchedProducts = structured.products.filter((p) => p.barcode.includes(code));
    } else if (/(oferta|descuento|promoci|barat)/.test(norm) && rawTokens.length <= 1) {
      matchMode = 'offers';
      const offers = structured.products.filter((p) => p.isOffer);
      if (offers.length > 0) matchedProducts = offers;
    } else if (rawTokens.length > 0) {
      matchMode = 'search';
      const stemmedTokens = rawTokens.map(stemSpanishWord);
      const scored = structured.products
        .map((p) => {
          const hay = normalizeLocalAiText(`${p.name} ${p.category} ${p.store} ${p.description} ${p.barcode}`);
          let score = 0;
          for (let idx = 0; idx < rawTokens.length; idx++) {
            const tok = rawTokens[idx];
            const stem = stemmedTokens[idx];
            if (hay.includes(tok)) {
              score += tok.length >= 4 ? 3 : 2;
            } else if (stem.length >= 3 && hay.includes(stem)) {
              score += 2;
            }
          }
          return { p, score };
        })
        .filter((item) => item.score > 0)
        .sort((a, b) => b.score - a.score);
      matchedProducts = scored.map((s) => s.p);
    }

    const isExplicitCatalogSearch =
      Boolean(barcodeMatch) ||
      matchedProducts.length > 0 ||
      (wantsCatalogOverview && rawTokens.length > 0 && rawTokens.length <= 5) ||
      looksLikeShortCatalogKeyword;

    if (
      matchedProducts.length > 0 &&
      (matchMode === 'search' || matchMode === 'barcode' || matchMode === 'offers' || wantsCatalogOverview)
    ) {
      const limitCount = /(todos|todas|lista\s+completa|completo)/.test(norm) ? 18 : 8;
      const topProds = matchedProducts.slice(0, limitCount).map((p) => formatProductLine(p, true));
      const avgPrice =
        matchedProducts.reduce((sum, p) => sum + (p.isOffer && p.offerPriceUsd > 0 ? p.offerPriceUsd : p.priceUsd), 0) /
        matchedProducts.length;
      const headerLabel =
        matchMode === 'offers'
          ? `Ofertas activas (${matchedProducts.length})`
          : matchMode === 'barcode'
            ? `Coincidencias por código de barras (${matchedProducts.length})`
            : matchMode === 'search'
              ? `Resultados para "${rawTokens.join(' ')}" (${matchedProducts.length})`
              : `Productos activos en Firestore (${matchedProducts.length}, promedio $${avgPrice.toFixed(2)})`;
      responses.push(`${headerLabel}:\n${topProds.join('\n')}`);
    } else if (
      (wantsCatalogOverview || Boolean(barcodeMatch) || (isExplicitCatalogSearch && matchMode === 'search')) &&
      responses.length === 0 &&
      (/\b(producto|productos|catalogo|oferta|ofertas|stock|inventario|articulo|articulos|comprar|precio|precios|busco|buscar|tienen)\b/.test(
        norm
      ) ||
        Boolean(barcodeMatch) ||
        looksLikeShortCatalogKeyword)
    ) {
      const pCounts = structured.productStatusCounts;
      const suggestions = structured.products.slice(0, 4).map((p) => formatProductLine(p, false));
      const catsText = structured.categories.length > 0 ? structured.categories.join(', ') : 'General';
      if (structured.products.length === 0) {
        const pendingHint =
          pCounts.pendingApproval > 0
            ? ` Hay ${pCounts.pendingApproval} producto(s) esperando aprobación humana en 5. Productos.`
            : pCounts.outOfStock > 0
              ? ` Hay ${pCounts.outOfStock} producto(s) sin stock.`
              : ' Los comercios aún no han publicado artículos aprobados con stock.';
        responses.push(
          `Actualmente hay 0 productos aprobados con stock en las ${structured.stores.length} tienda(s) activa(s).${pendingHint} Categorías: ${catsText}.`
        );
      } else if (isExplicitCatalogSearch && rawTokens.length > 0) {
        responses.push(
          `No encontré "${rawTokens.join(' ')}" entre los ${structured.products.length} productos activos. Categorías: ${catsText}.` +
            (suggestions.length > 0 ? `\n\nDisponibles ahora:\n${suggestions.join('\n')}` : '')
        );
      }
    }

    if (
      matchedStoresByName.length === 0 &&
      (/\b(tienda|tiendas|comercio|comercios|negocio|negocios)\b/.test(norm) ||
        /\b(productos|catalogo)\b/.test(norm))
    ) {
      if (structured.stores.length > 0) {
        const topStores = structured.stores.slice(0, 10).map((s) => formatStoreLine(s, true));
        responses.push(`Tiendas activas en Firestore (${structured.stores.length}):\n${topStores.join('\n')}`);
      } else {
        responses.push('Actualmente hay 0 tiendas activas visibles en Firestore.');
      }
    }

    if (/\b(categoria|categorias|rubro|rubros)\b/.test(norm)) {
      if (structured.categories.length > 0) {
        responses.push(`Categorías activas (${structured.categories.length}): ${structured.categories.join(', ')}.`);
      } else {
        responses.push('No hay categorías personalizadas creadas en 6. Categorías (se usa General por defecto).');
      }
    }
  }

  // Fallback conversacional natural para mensajes abiertos fuera de reglas específicas
  let matchedIntent = true;
  if (responses.length === 0) {
    matchedIntent = false;
    skipAntiRepetitionSuffix = true;
    const pCounts = structured.productStatusCounts;
    const extraCounts = [
      pCounts.pendingApproval > 0 ? `${pCounts.pendingApproval} por aprobar` : '',
      pCounts.outOfStock > 0 ? `${pCounts.outOfStock} sin stock` : '',
    ].filter(Boolean);
    const liveQuick = `${stats.storesCount} tienda(s), ${stats.productsCount} producto(s) aprobados${extraCounts.length ? ` (${extraCounts.join(', ')})` : ''}${rate > 0 ? `, BCV Bs. ${rate.toFixed(2)}/USD` : ''}`;
    const openReplies = isAdminUser
      ? [
          `No encontré una coincidencia exacta en Firestore para "${rawClean.slice(0, 60)}" (${liveQuick}). Puedes preguntarme por colas pendientes, métricas de ventas, tiendas, conversiones en Bs. o reglas de la app. Para conversación libre sin límite, activa una clave de respaldo (Groq o Gemini) en API Keys.`,
          `Ahora mismo no hay una IA generativa externa activa para responder de forma abierta a "${rawClean.slice(0, 60)}", así que consulto solo Firestore (${liveQuick}). Prueba preguntarme por un reporte, una tienda, un monto en dólares/bolívares o pendientes por aprobar.`,
          `Esa consulta queda fuera de las reglas locales (${liveQuick}). Si deseas respuestas conversacionales amplias, configura Groq o Gemini en Consola Admin → API Keys o en las variables del servidor.`,
        ]
      : [
          `No encontré una consulta directa en "${rawClean.slice(0, 60)}" (${liveQuick}). Puedo responderte ahora mismo sobre: tiendas activas, precios y conversión a tasa BCV, Pago Móvil/Transferencia, Fiado, cómo comprar, modo invitado, rifas, cambiar contraseña/PIN o estado de tus pedidos.`,
          `Ahora estoy usando el motor local conectado a Firestore (${liveQuick}), por eso no pude interpretar "${rawClean.slice(0, 60)}". Pregúntame algo puntual —por ejemplo "¿qué tiendas tienen delivery?", "¿cuánto es $10 en bolívares?" o "¿cómo compro?"— y te respondo al instante.`,
          `Dime qué necesitas revisar en AlExpressVE (${liveQuick}): buscar un producto, ver tiendas con delivery, calcular un monto a tasa BCV, dudas sobre Pago Móvil, Fiado, rifas o hablar con soporte humano.`,
        ];
    responses.push(openReplies[turnVariant]);
  }

  let finalReply = responses.join('\n\n');

  if (!skipAntiRepetitionSuffix && lastAssistantMsg && computeLocalAiOverlap(finalReply, lastAssistantMsg) >= 0.82) {
    if (isAdminUser && structured.adminQueues && /\b(cola|colas|pendiente|pendientes|revisar|aprobar)\b/.test(norm)) {
      const q = structured.adminQueues;
      const pendingItems = [
        ...q.details.accounts.map((x) => `Cuenta: ${x}`),
        ...q.details.rif.map((x) => `RIF: ${x}`),
        ...q.details.kyc.map((x) => `KYC: ${x}`),
        ...q.details.products.map((x) => `Producto: ${x}`),
        ...q.details.payments.map((x) => `Pago: ${x}`),
        ...q.details.tickets.map((x) => `Ticket: ${x}`),
      ];
      if (pendingItems.length > 0) {
        return {
          reply: `${finalReply}\n\nPendientes concretos:\n• ${pendingItems.slice(0, 8).join('\n• ')}`,
          matchedIntent,
        };
      }
    }
    const hints = [
      'Si buscas otro detalle en específico, indícame la tienda, el monto o el módulo que quieres revisar.',
      '¿Quieres revisar otro punto concreto de la plataforma o hacer algún cálculo en bolívares?',
      'Dime si deseas profundizar en algún módulo o listado específico.',
    ];
    finalReply = `${finalReply}\n\n${hints[turnVariant]}`;
  }

  return { reply: finalReply, matchedIntent };
}
