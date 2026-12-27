import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  calculateAgeYears,
  calculateStoreDeliveryFee,
  calculateSubOrderFinancials,
  canBuyerCancelDirectly,
  isAdult18Plus,
  isStoreDeliveryAvailable,
  isValidSubOrderTransition,
  normalizeBuyerIdentifier,
  normalizePhoneVEInput,
  normalizeSearchText,
  scoreProductSearchMatch,
} from '../src/lib/commission.ts';

test('calculateSubOrderFinancials applies strictly 20% commission on products and 0% on delivery', () => {
  const sample1 = calculateSubOrderFinancials(6, 2, 50);
  assert.equal(sample1.productsSubtotalUsd, 6);
  assert.equal(sample1.deliveryCostUsd, 2);
  assert.equal(sample1.alExpressCommissionUsd, 1.2);
  assert.equal(sample1.storeNetProductsUsd, 4.8);
  assert.equal(sample1.totalChargeUsd, 8);
  assert.equal(sample1.totalChargeVes, 400);

  const sample2 = calculateSubOrderFinancials(19.99, 3.5, 62.4);
  assert.equal(sample2.alExpressCommissionUsd, 4);
  assert.equal(sample2.storeNetProductsUsd, 15.99);
  assert.equal(sample2.totalChargeUsd, 23.49);

  const sample3 = calculateSubOrderFinancials(100, 0, 50);
  assert.equal(sample3.alExpressCommissionUsd, 20);
  assert.equal(sample3.storeNetProductsUsd, 80);
  assert.equal(sample3.totalChargeUsd, 100);
});

test('isAdult18Plus and calculateAgeYears strictly enforce >= 18 age check', () => {
  const refNow = new Date('2026-06-15T12:00:00Z');
  assert.equal(calculateAgeYears('2008-06-15', refNow), 18);
  assert.equal(isAdult18Plus('2008-06-15', refNow), true);

  assert.equal(calculateAgeYears('2008-06-16', refNow), 17);
  assert.equal(isAdult18Plus('2008-06-16', refNow), false);

  assert.equal(isAdult18Plus('2012-01-01', refNow), false);
  assert.equal(isAdult18Plus('invalid-date', refNow), false);
  assert.equal(isAdult18Plus('2030-01-01', refNow), false);
});

test('calculateStoreDeliveryFee handles disabled, free, flat, freeOver, zone text, distance, and out-of-coverage', () => {
  const disabledRes = calculateStoreDeliveryFee({
    deliveryEnabled: false,
    productsSubtotalUsd: 25,
  });
  assert.equal(disabledRes.available, false);
  assert.equal(disabledRes.feeUsd, 0);

  const freeRes = calculateStoreDeliveryFee({
    deliveryEnabled: true,
    deliveryConfig: { mode: 'free', flatFeeUsd: 0, zones: [] },
    productsSubtotalUsd: 10,
  });
  assert.equal(freeRes.available, true);
  assert.equal(freeRes.feeUsd, 0);

  const flatWithFreeOver = calculateStoreDeliveryFee({
    deliveryEnabled: true,
    deliveryConfig: { mode: 'flat', flatFeeUsd: 4, freeOverUsd: 30, zones: [] },
    productsSubtotalUsd: 35,
  });
  assert.equal(flatWithFreeOver.available, true);
  assert.equal(flatWithFreeOver.feeUsd, 0);

  const zoneTextRes = calculateStoreDeliveryFee({
    deliveryEnabled: true,
    deliveryConfig: {
      mode: 'zones',
      flatFeeUsd: 3,
      zones: [
        { id: 'z1', name: 'Chacao', cityOrState: 'Caracas', priceUsd: 2.5, maxDistanceKm: 5 },
        { id: 'z2', name: 'El Hatillo', cityOrState: 'Miranda', priceUsd: 5.5, maxDistanceKm: 18 },
      ],
    },
    buyerAddressText: 'Av. Francisco de Miranda, Chacao, Caracas',
    productsSubtotalUsd: 20,
  });
  assert.equal(zoneTextRes.available, true);
  assert.equal(zoneTextRes.feeUsd, 2.5);

  const outOfRangeRes = calculateStoreDeliveryFee({
    deliveryEnabled: true,
    deliveryConfig: {
      mode: 'zones',
      flatFeeUsd: 3,
      zones: [
        { id: 'z1', name: 'Centro', cityOrState: 'Valencia', priceUsd: 2, maxDistanceKm: 5 },
      ],
    },
    storeLocation: { lat: 10.162, lng: -68.007, country: 'VE', source: 'gps' },
    buyerLocation: { lat: 10.4806, lng: -66.9036, country: 'VE', source: 'gps' },
    buyerAddressText: 'Plaza Venezuela',
    productsSubtotalUsd: 20,
  });
  assert.equal(outOfRangeRes.available, false);
});

test('isValidSubOrderTransition and canBuyerCancelDirectly enforce seller/buyer/admin state guards', () => {
  assert.equal(canBuyerCancelDirectly('Pago pendiente'), true);
  assert.equal(canBuyerCancelDirectly('Pago aprobado'), true);
  assert.equal(canBuyerCancelDirectly('Pedido recibido por la tienda'), true);
  assert.equal(canBuyerCancelDirectly('Preparando pedido'), false);
  assert.equal(canBuyerCancelDirectly('En camino'), false);

  // Seller cannot approve payments or confirm legacy buyer receipt; Entregado is terminal for buyer/seller
  assert.equal(isValidSubOrderTransition('Pago en verificación', 'Pago aprobado', 'seller'), false);
  assert.equal(isValidSubOrderTransition('Entregado', 'Recepción confirmada', 'seller'), false);
  assert.equal(isValidSubOrderTransition('Pago aprobado', 'Pedido recibido por la tienda', 'seller'), true);
  assert.equal(isValidSubOrderTransition('Pedido recibido por la tienda', 'Preparando pedido', 'seller'), true);

  // Buyer does not need to confirm delivery receipt anymore
  assert.equal(isValidSubOrderTransition('En camino', 'Recepción confirmada', 'buyer'), false);
  assert.equal(isValidSubOrderTransition('Entregado', 'Recepción confirmada', 'buyer'), false);
});

test('Codebase hygiene: zero occurrences of forbidden features (Stripe, Cashea, COD, Reservations, GoogleAuthProvider)', () => {
  const roots = ['src', 'server.ts'];
  const forbiddenPatterns = [
    /reservas_alexpress/i,
    /createReservation/i,
    /GoogleAuthProvider/i,
    /signInWithPopup/i,
    /signInWithRedirect/i,
    /stripe\.com|@stripe\/|loadStripe/i,
    /cashea\.app|cashea_payment|method\s*[:=]\s*['"]cashea['"]/i,
    /pago_contra_entrega|cash_on_delivery|method\s*[:=]\s*['"]cod['"]/i,
  ];

  const files: string[] = [];
  const walk = (target: string) => {
    const stat = fs.statSync(target);
    if (stat.isDirectory()) {
      for (const entry of fs.readdirSync(target)) {
        walk(path.join(target, entry));
      }
    } else if (/\.(ts|tsx)$/.test(target)) {
      files.push(target);
    }
  };

  for (const r of roots) {
    if (fs.existsSync(r)) walk(r);
  }

  for (const file of files) {
    const content = fs.readFileSync(file, 'utf8');
    for (const pattern of forbiddenPatterns) {
      assert.equal(
        pattern.test(content),
        false,
        `Forbidden integration pattern ${pattern} found in ${file}`
      );
    }
  }
});

test('normalizeBuyerIdentifier & normalizePhoneVEInput classify emails and Venezuelan phones deterministically', () => {
  assert.deepEqual(normalizeBuyerIdentifier('  Usuario.VE@Correo.COM '), {
    kind: 'email',
    normalized: 'usuario.ve@correo.com',
  });
  assert.deepEqual(normalizeBuyerIdentifier('0412-123-4567'), {
    kind: 'phone',
    normalized: '+584121234567',
  });
  assert.deepEqual(normalizeBuyerIdentifier('+58 424 765 4321'), {
    kind: 'phone',
    normalized: '+584247654321',
  });
  assert.equal(normalizePhoneVEInput('12345'), null);
  assert.equal(normalizeBuyerIdentifier('texto-invalido'), null);
  assert.equal(normalizeBuyerIdentifier('sin-dominio@'), null);
});

test('PowerShell & Android APK build scripts use cross-platform commands and configure required permissions', () => {
  const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8')) as {
    scripts: Record<string, string>;
  };
  assert.equal(
    /NODE_ENV=|rm\s+-rf/.test(pkg.scripts.start + ' ' + pkg.scripts.clean),
    false,
    'package.json start/clean scripts must stay compatible with Windows PowerShell'
  );
  assert.ok(fs.existsSync('scripts/run-prod.mjs'));
  assert.ok(fs.existsSync('scripts/build-android-apk.ps1'));

  const psScript = fs.readFileSync('scripts/build-android-apk.ps1', 'utf8');
  for (const requiredToken of [
    'bunx cap sync android',
    'android.permission.CAMERA',
    'android.permission.ACCESS_FINE_LOCATION',
    'android.permission.INTERNET',
    'gradlew.bat',
  ]) {
    assert.equal(
      psScript.includes(requiredToken),
      true,
      `build-android-apk.ps1 missing ${requiredToken}`
    );
  }
});

test('Server payment vault unlock never ships hardcoded default keys in code', () => {
  const serverCode = fs.readFileSync('server.ts', 'utf8');
  assert.equal(serverCode.includes('24060208'), false);
  const paymentPanelCode = fs.readFileSync('src/components/PaymentSettingsPanel.tsx', 'utf8');
  assert.equal(paymentPanelCode.includes('24060208'), false);
});

test('isStoreDeliveryAvailable strictly disables purchasing when delivery is off or mode is disabled', () => {
  assert.equal(isStoreDeliveryAvailable(false, { mode: 'flat', flatFeeUsd: 3, zones: [] }), false);
  assert.equal(isStoreDeliveryAvailable(true, { mode: 'disabled', flatFeeUsd: 0, zones: [] }), false);
  assert.equal(isStoreDeliveryAvailable(undefined, null), false);
  assert.equal(isStoreDeliveryAvailable(true, { mode: 'free', flatFeeUsd: 0, zones: [] }), true);
  assert.equal(isStoreDeliveryAvailable(true, { mode: 'flat', flatFeeUsd: 2.5, zones: [] }), true);
});

test('Application is completely ad-free (zero AdSense/ads.txt/banner references)', () => {
  assert.equal(fs.existsSync('public/ads.txt'), false);
  assert.equal(fs.existsSync('src/components/AdSenseBanner.tsx'), false);

  const html = fs.readFileSync('index.html', 'utf8');
  assert.equal(/adsbygoogle|google-adsense-account|ca-pub-/i.test(html), false);

  const serverCode = fs.readFileSync('server.ts', 'utf8');
  assert.equal(/\/ads\.txt|adsbygoogle|ca-pub-/i.test(serverCode), false);
});

test('GitHub workflows forward required frontend/backend secrets and Dockerfile configures production server', () => {
  const pagesWf = fs.readFileSync('.github/workflows/deploy.yml', 'utf8');
  assert.equal(pagesWf.includes('VITE_API_BASE_URL'), true);
  assert.equal(pagesWf.includes('VITE_GOOGLE_MAPS_API_KEY'), true);
  assert.equal(pagesWf.includes('VITE_WEB_PUSH_VAPID_PUBLIC_KEY'), true);

  const backendWf = fs.readFileSync('.github/workflows/deploy-backend.yml', 'utf8');
  for (const secretName of [
    'GEMINI_API_KEY',
    'GROQ_API_KEYS',
    'OPENROUTER_API_KEY',
    'MISTRAL_API_KEY',
    'CEREBRAS_API_KEY',
    'GOOGLE_MAPS_API_KEY',
  ]) {
    assert.equal(backendWf.includes(secretName), true, `deploy-backend.yml missing ${secretName}`);
  }
  for (const removedSecret of [
    'NVIDIA_API_KEY',
    'SAMBANOVA_API_KEY',
    'CLOUDFLARE_ACCOUNT_ID',
    'CLOUDFLARE_API_KEY',
    'COHERE_API_KEY',
  ]) {
    assert.equal(backendWf.includes(removedSecret), false, `deploy-backend.yml still includes ${removedSecret}`);
  }
  assert.ok(fs.existsSync('Dockerfile'));
});

test('VenezuelaMapPicker gates Ubicarme on live permission + availability and renders Activar Ubicación dialog when off', () => {
  const mapPickerCode = fs.readFileSync('src/components/VenezuelaMapPicker.tsx', 'utf8');
  assert.equal(mapPickerCode.includes('{canUseUbicarme && ('), true);
  assert.equal(mapPickerCode.includes('Activar Ubicación'), true);
  assert.equal(mapPickerCode.includes('showActivateLocationModal'), true);
  assert.equal(mapPickerCode.includes('VenezuelaFallbackMinimap'), true);
  assert.equal(mapPickerCode.includes("internalUsageAttributionIds={['gmp_mcp_codeassist_v1_aistudio']}"), true);
  assert.equal(mapPickerCode.includes('mapId="DEMO_MAP_ID"'), true);
});

test('Static host client guards prevent 404/405 API errors and parse dolarvzla current.usd', () => {
  const apiCode = fs.readFileSync('src/lib/api.ts', 'utf8');
  assert.equal(apiCode.includes('API_HTTP_${resp.status}'), false);
  assert.equal(apiCode.includes('d.current?.usd'), true);
  assert.equal(apiCode.includes('askHelpAssistantClientFallback'), true);
  assert.equal(apiCode.includes('resolveRuntimeApiBaseUrl'), true);
  assert.equal(apiCode.includes('sanitizeApiBaseUrl'), true);
  assert.equal(apiCode.includes("url.startsWith('/api/') &&\n    !ENV_API_BASE_URL"), false);
  assert.ok(fs.existsSync('src/components/VenezuelaFallbackMinimap.tsx'));
});

test('Windows .exe Electron & Capacitor packaging scripts configure permissions and backend connectivity', () => {
  assert.ok(fs.existsSync('scripts/build-windows-exe.ps1'));
  const winPs = fs.readFileSync('scripts/build-windows-exe.ps1', 'utf8');
  assert.equal(winPs.includes('electron-builder'), true);
  assert.equal(winPs.includes('VITE_API_BASE_URL'), true);

  const mainCjs = fs.readFileSync('electron/main.cjs', 'utf8');
  assert.equal(mainCjs.includes('setPermissionRequestHandler'), true);
  assert.equal(mainCjs.includes("'geolocation'"), true);
  assert.equal(mainCjs.includes("'media'"), true);

  const serverCode = fs.readFileSync('server.ts', 'utf8');
  assert.equal(serverCode.includes("origin === 'null'"), true);
  assert.equal(serverCode.includes("origin.startsWith('file://')"), true);
});

test('normalizeSearchText and scoreProductSearchMatch rank accent-insensitive product matches accurately', () => {
  assert.equal(normalizeSearchText('  Harina P.A.N. Azúcar Móvil! '), 'harina p a n azucar movil');

  const phone = {
    name: 'Teléfono Samsung Galaxy A55',
    description: 'Incluye cargador rápido y estuche transparente',
    category: 'Tecnología',
    subcategory: 'Teléfonos',
    storeName: 'Tecno Caracas',
  };
  const caseOnly = {
    name: 'Estuche Silicona Universal',
    description: 'Compatible con teléfono Samsung Galaxy A55',
    category: 'Accesorios',
    subcategory: 'Forros',
    storeName: 'Mundo Móvil',
  };

  const phoneScore = scoreProductSearchMatch(phone, 'telefono samsung');
  const caseScore = scoreProductSearchMatch(caseOnly, 'telefono samsung');
  assert.ok(phoneScore > caseScore, 'Title match must outrank description-only match');
  assert.equal(scoreProductSearchMatch(phone, 'telefono xiaomi'), 0);
  assert.ok(scoreProductSearchMatch(phone, '') > 0);
});

test('Secrets template is removed, strict email OTP + recovery flows are wired, and admin guard prevents spontaneous error screen', () => {
  assert.equal(fs.existsSync('SECRETS_PLANTILLA.txt'), false);

  const authPortalCode = fs.readFileSync('src/components/AuthPortal.tsx', 'utf8');
  assert.equal(authPortalCode.includes('PasswordRecoveryPanel'), true);
  assert.equal(authPortalCode.includes("purpose: 'register'"), true);

  const buyerAuthCode = fs.readFileSync('src/components/BuyerAuthAndKyc.tsx', 'utf8');
  assert.equal(buyerAuthCode.includes('PasswordRecoveryPanel'), true);
  assert.equal(buyerAuthCode.includes("purpose: 'register'"), true);

  const recoveryCode = fs.readFileSync('src/components/PasswordRecoveryPanel.tsx', 'utf8');
  assert.equal(recoveryCode.includes("purpose: 'recovery'"), true);
  assert.equal(recoveryCode.includes('completePasswordResetWithOobCode'), true);

  const appCode = fs.readFileSync('src/App.tsx', 'utf8');
  assert.equal(appCode.includes('adminLoginAttempted'), true);
  assert.equal(appCode.includes('replaceState'), true);
});

test('Firestore catalog/category queries comply with firestore.rules list restrictions and match Harina P.A.N', () => {
  const harinaItem = {
    name: 'Harina P.A.N',
    description: 'Harina de maíz precocida blanca 1kg',
    category: 'Alimentos y Despensa',
    subcategory: 'Harinas',
    storeName: 'La Libertad',
  };
  assert.ok(scoreProductSearchMatch(harinaItem, 'Harina') > 0);
  assert.ok(scoreProductSearchMatch(harinaItem, 'harina pan') > 0);

  const apiCode = fs.readFileSync('src/lib/api.ts', 'utf8');
  assert.equal(apiCode.includes("where('vendedor_uid', 'in',"), true);
  assert.equal(apiCode.includes("where('activa', '==', true)"), true);
  assert.equal(apiCode.includes('await getDocs(collection(db, COLLECTIONS.PRODUCTS))'), false);
  assert.equal(apiCode.includes('await getDocs(collection(db, COLLECTIONS.CATEGORIES))'), false);

  const mapPickerCode = fs.readFileSync('src/components/VenezuelaMapPicker.tsx', 'utf8');
  assert.equal(mapPickerCode.includes('if (apiKey || isStaticNoBackendHost())'), false);
  assert.equal(mapPickerCode.includes("setMapMode('google')"), true);
});

test('AI vision endpoints prioritize Groq with automatic Gemini AI fallback on server', () => {
  const serverCode = fs.readFileSync('server.ts', 'utf8');
  assert.equal(serverCode.includes('getVisionProviderOrder'), true);
  assert.equal(serverCode.includes('GEMINI_API_KEY'), true);
  assert.equal(serverCode.includes('@google/genai'), true);
  assert.equal(serverCode.includes('gemini-4-hydrogen'), true);
  assert.equal(serverCode.includes('SIN OBSERVACIÓN DE PANTALLA'), true);
  assert.equal(serverCode.includes('loadImageBase64ForVision(rawImageInput)'), true);

  const helpCode = fs.readFileSync('src/components/HelpAssistant.tsx', 'utf8');
  assert.equal(helpCode.includes('attachingImage'), true);
  assert.equal(helpCode.includes('Vista previa'), true);
  assert.equal(helpCode.includes('s.aiProviders'), true);

  const apiCode = fs.readFileSync('src/lib/api.ts', 'utf8');
  assert.equal(apiCode.includes('e?.status === 503'), false);
});

test('Admin up-to-7 device limit is enforced in Firestore rules, server API, App gate, and AdminConsole', () => {
  const blueprint = JSON.parse(fs.readFileSync('firebase-blueprint.json', 'utf8')) as {
    entities: {
      AdminUser: { properties: Record<string, unknown> };
      AdminAuthorizedDevice: { properties: Record<string, unknown> };
    };
    firestore: Record<string, unknown>;
  };
  assert.ok(blueprint.entities.AdminUser.properties.dispositivos_autorizados);
  assert.ok(blueprint.entities.AdminAuthorizedDevice.properties.max_dispositivos);
  assert.ok(blueprint.entities.AdminAuthorizedDevice.properties.dispositivos_autorizados);
  assert.ok(blueprint.firestore['/administradores/{docId}']);

  const rulesCode = fs.readFileSync('firestore.rules', 'utf8');
  assert.equal(rulesCode.includes('isValidAdminDeviceEntry(entry)'), true);
  assert.equal(rulesCode.includes('data.max_dispositivos == 7'), true);
  assert.equal(rulesCode.includes('data.dispositivos_autorizados.size() <= 7'), true);
  assert.equal(rulesCode.includes('match /administradores/{docId}'), true);
  assert.equal(rulesCode.includes('isValidAdministradorDeviceDoc(incoming())'), true);
  assert.equal(rulesCode.includes('docId == request.auth.uid'), true);

  const firebaseCode = fs.readFileSync('src/lib/firebase.ts', 'utf8');
  assert.equal(firebaseCode.includes("ADMINISTRADORES: 'administradores'"), true);

  const serverCode = fs.readFileSync('server.ts', 'utf8');
  assert.equal(serverCode.includes('MAX_ADMIN_DEVICES = 7'), true);
  assert.equal(serverCode.includes('/api/admin/device-lock/verify'), true);
  assert.equal(serverCode.includes('/api/admin/device-lock/revoke'), true);
  assert.equal(serverCode.includes('ADMIN_DEVICE_LOCKED'), true);
  assert.equal(serverCode.includes('documents/administradores/'), true);

  const apiCode = fs.readFileSync('src/lib/api.ts', 'utf8');
  assert.equal(apiCode.includes('MAX_ADMIN_DEVICES = 7'), true);
  assert.equal(apiCode.includes('COLLECTIONS.ADMINISTRADORES'), true);
  assert.equal(apiCode.includes('subscribePrimaryAdminDeviceLock'), true);
  assert.equal(apiCode.includes('revokeAdminAuthorizedDevice'), true);

  const appCode = fs.readFileSync('src/App.tsx', 'utf8');
  assert.equal(appCode.includes('verifyOrBindAdminDevice'), true);
  assert.equal(appCode.includes("adminDeviceLock.status !== 'allowed'"), true);
  assert.equal(appCode.includes("limit_reached"), true);

  const adminCode = fs.readFileSync('src/components/AdminConsole.tsx', 'utf8');
  assert.equal(adminCode.includes('revokeAdminAuthorizedDevice'), true);
});

test('AI never verifies identities, RIF, or KYC and product moderation uses Gemini APIs with human fallback', () => {
  const serverCode = fs.readFileSync('server.ts', 'utf8');
  assert.equal(serverCode.includes("'human_admin_review'"), true);
  assert.equal(serverCode.includes("provider: 'human_admin_review'"), true);
  assert.equal(serverCode.includes('La IA nunca verifica identidades'), true);
  assert.equal(serverCode.includes('NO VERIFICACIÓN DE IDENTIDAD NI DATOS SENSIBLES'), true);
  assert.equal(serverCode.includes("app.post('/api/products/moderate'"), true);

  const apiCode = fs.readFileSync('src/lib/api.ts', 'utf8');
  assert.equal(apiCode.includes('submitMerchantVerificationToAdmin'), true);
  assert.equal(apiCode.includes('verifyMerchantIdentityWithAi'), false);
  assert.equal(apiCode.includes("'/api/merchant/verify-identity'"), false);
  assert.equal(apiCode.includes("'/api/products/moderate'"), true);

  const helpCode = fs.readFileSync('src/components/HelpAssistant.tsx', 'utf8');
  assert.equal(helpCode.includes("activeTab === 'inspect'"), false);
  assert.equal(helpCode.includes('moderateProductContent'), false);

  const identityPanel = fs.readFileSync('src/components/IdentityVerificationPanel.tsx', 'utf8');
  assert.equal(identityPanel.includes('submitMerchantVerificationToAdmin'), true);
  assert.equal(identityPanel.includes('Videollamada facial guiada por IA'), false);

  const buyerKyc = fs.readFileSync('src/components/BuyerAuthAndKyc.tsx', 'utf8');
  assert.equal(buyerKyc.includes('Videollamada guiada con IA'), false);
});

test('HelpAssistant supports user drag-and-drop and audio/video/doc media without screen environment capture', async () => {
  const { clampButtonPosition } = await import('../src/lib/environment.ts');
  const clamped = clampButtonPosition(1500, 900, 166, 36, 1200, 800, 10);
  assert.equal(clamped.left, 1024);
  assert.equal(clamped.top, 754);

  const envCode = fs.readFileSync('src/lib/environment.ts', 'utf8');
  assert.equal(envCode.includes('findSafeFloatingPosition'), false);
  assert.equal(envCode.includes('captureAppEnvironmentContext'), false);
  assert.equal(envCode.includes('No se admiten archivos de imagen en el asistente IA'), true);

  const serverCode = fs.readFileSync('server.ts', 'utf8');
  assert.equal(serverCode.includes('parseFlexibleMediaDataUrl'), true);
  assert.equal(serverCode.includes('environmentImageDataUrl'), false);
  assert.equal(serverCode.includes('ENTORNO EN VIVO ACTIVO'), false);
  assert.equal(serverCode.includes('transcribeAudioWithGroq'), true);

  const helpCode = fs.readFileSync('src/components/HelpAssistant.tsx', 'utf8');
  assert.equal(helpCode.includes('handleButtonPointerDown'), true);
  assert.equal(helpCode.includes('runAutoTeleportCheck'), false);
  assert.equal(helpCode.includes('captureAppEnvironmentContext'), false);
  assert.equal(helpCode.includes('Viendo entorno'), false);
  assert.equal(helpCode.includes("accept={aiDisconnected ? 'image/*,.pdf' : 'audio/*,video/*,.pdf,.txt,.csv'}"), true);
});

test('RIF verifications and account creations route to Admin Console with strict Firestore rules', () => {
  const firebaseCode = fs.readFileSync('src/lib/firebase.ts', 'utf8');
  assert.equal(firebaseCode.includes("ACCOUNT_REQUESTS: 'solicitudes_cuentas'"), true);
  assert.equal(firebaseCode.includes("MERCHANT_VERIFICATIONS: 'verificaciones_rif_comercios'"), true);

  const blueprint = JSON.parse(fs.readFileSync('firebase-blueprint.json', 'utf8')) as {
    entities: Record<string, unknown>;
    firestore: Record<string, unknown>;
  };
  assert.ok(blueprint.entities.AccountCreationRequest);
  assert.ok(blueprint.entities.MerchantVerificationRequest);
  assert.ok(blueprint.firestore['/solicitudes_cuentas/{requestId}']);
  assert.ok(blueprint.firestore['/verificaciones_rif_comercios/{verificationId}']);

  const rulesCode = fs.readFileSync('firestore.rules', 'utf8');
  assert.equal(rulesCode.includes('match /solicitudes_cuentas/{requestId}'), true);
  assert.equal(rulesCode.includes('match /verificaciones_rif_comercios/{verificationId}'), true);
  assert.equal(rulesCode.includes('isValidAccountRequest(incoming())'), true);
  assert.equal(rulesCode.includes('isValidMerchantVerification(incoming())'), true);
  assert.equal(rulesCode.includes("incoming().get('verificado', false) == existing().get('verificado', false)"), true);

  const apiCode = fs.readFileSync('src/lib/api.ts', 'utf8');
  assert.equal(apiCode.includes('COLLECTIONS.ACCOUNT_REQUESTS'), true);
  assert.equal(apiCode.includes('COLLECTIONS.MERCHANT_VERIFICATIONS'), true);
  assert.equal(apiCode.includes('subscribeAccountRequestsForAdmin'), true);
  assert.equal(apiCode.includes('subscribeMerchantVerificationsForAdmin'), true);
  assert.equal(apiCode.includes('adminReviewAccountRequest'), true);
  assert.equal(apiCode.includes('adminReviewMerchantVerification'), true);

  const adminCode = fs.readFileSync('src/components/AdminConsole.tsx', 'utf8');
  assert.equal(adminCode.includes('Solicitudes de creación de cuentas'), true);
  assert.equal(adminCode.includes('Verificaciones por RIF y de comercios'), true);
  assert.equal(adminCode.includes('adminReviewAccountRequest'), true);
  assert.equal(adminCode.includes('adminReviewMerchantVerification'), true);
});

test('Help AI connects directly to Firestore runQuery grounding and App splits bundles with boot timeout for GitHub Pages', () => {
  const serverCode = fs.readFileSync('server.ts', 'utf8');
  assert.equal(serverCode.includes('isAiVisionSafeImageMime'), true);
  assert.equal(serverCode.includes('callGroqChat'), true);
  assert.equal(serverCode.includes('runFirestoreQuery'), true);
  assert.equal(serverCode.includes(':runQuery'), true);
  assert.equal(serverCode.includes("fieldPath: 'target_uid'"), true);
  assert.equal(serverCode.includes("fieldPath: 'destino_uid'"), false);
  assert.equal(serverCode.includes('ai-studio-alexpressve-f7494794-9142-4f1d-b2fa-6e8143272702'), true);

  const rulesCode = fs.readFileSync('firestore.rules', 'utf8');
  assert.equal(rulesCode.includes('match /test/{docId}'), true);
  assert.equal(rulesCode.includes("allow get: if docId == 'connection';"), true);

  const apiCode = fs.readFileSync('src/lib/api.ts', 'utf8');
  assert.equal(apiCode.includes('buildTimeoutSignal'), true);
  assert.equal(apiCode.includes('withPromiseTimeout'), true);
  assert.equal(apiCode.includes('environmentImageDataUrl'), false);

  const appCode = fs.readFileSync('src/App.tsx', 'utf8');
  assert.equal(appCode.includes('bootFailsafeTimer'), true);
  assert.equal(appCode.includes('Suspense'), true);
  assert.equal(appCode.includes('lazy(() =>'), true);
});

test('Merchant Despensa supports + multi-product selection, paid vs fiado flow, payment verification stock deduction, charts, and PDF export', () => {
  const blueprint = JSON.parse(fs.readFileSync('firebase-blueprint.json', 'utf8')) as {
    entities: Record<string, unknown>;
    firestore: Record<string, unknown>;
  };
  assert.ok(blueprint.entities.DespensaSale);
  assert.ok(blueprint.firestore['/ventas_despensa/{saleId}']);

  const rulesCode = fs.readFileSync('firestore.rules', 'utf8');
  assert.equal(rulesCode.includes('match /ventas_despensa/{saleId}'), true);
  assert.equal(rulesCode.includes('isValidDespensaSale(incoming())'), true);
  assert.equal(rulesCode.includes('match /idempotencias_despensa/{idemId}'), true);

  const apiCode = fs.readFileSync('src/lib/api.ts', 'utf8');
  assert.equal(apiCode.includes('subscribeMerchantDespensaSales'), true);
  assert.equal(apiCode.includes('createDespensaSale'), true);
  assert.equal(apiCode.includes('verifyDespensaSalePayment'), true);
  assert.equal(apiCode.includes('/verify-payment'), true);
  const serverSecCode = fs.readFileSync('server/securityRoutes.ts', 'utf8');
  assert.equal(serverSecCode.includes('executeVerifyDespensaPaymentTransaction'), true);
  assert.equal(serverSecCode.includes('stock: u.nextStock'), true);

  const dashboardCode = fs.readFileSync('src/components/MerchantDashboard.tsx', 'utf8');
  assert.equal(dashboardCode.includes("id: 'despensa'"), true);
  assert.equal(dashboardCode.includes('DespensaPanel'), true);

  const despensaCode = fs.readFileSync('src/components/DespensaPanel.tsx', 'utf8');
  assert.equal(despensaCode.includes('Pagó en la tienda'), true);
  assert.equal(despensaCode.includes('Es fiado'), true);
  assert.equal(despensaCode.includes('exportDespensaReportPdf'), true);
  assert.ok(fs.existsSync('src/lib/despensaPdf.ts'));
});

test('Buyer cart Realizar shows Pago Móvil, Transferencia, and Fiado (disabled without delivery) sending buyer data to Seller Almacén Fiados', () => {
  const buyerCode = fs.readFileSync('src/components/BuyerMarketplace.tsx', 'utf8');
  assert.equal(buyerCode.includes('Realizar'), true);
  assert.equal(buyerCode.includes('Pago Móvil'), true);
  assert.equal(buyerCode.includes('Transferencia'), true);
  assert.equal(buyerCode.includes('Fiado'), true);
  assert.equal(buyerCode.includes('canUseFiado'), true);
  assert.equal(buyerCode.includes('disabled={!canUseFiado}'), true);
  assert.equal(buyerCode.includes('submitBuyerFiadoCheckout'), true);
  assert.equal(buyerCode.includes('subscribeBuyerDespensaFiados'), true);

  const apiCode = fs.readFileSync('src/lib/api.ts', 'utf8');
  assert.equal(apiCode.includes('export async function submitBuyerFiadoCheckout'), true);
  assert.equal(apiCode.includes('export async function updateDespensaDeliveryStatus'), true);
  assert.equal(apiCode.includes("'/api/orders/fiado/create'"), true);

  const securityRoutesCode = fs.readFileSync('server/securityRoutes.ts', 'utf8');
  assert.equal(securityRoutesCode.includes("origen: 'comprador_online'"), true);
  assert.equal(securityRoutesCode.includes("entrega_estado: 'pendiente_despacho'"), true);

  const despensaCode = fs.readFileSync('src/components/DespensaPanel.tsx', 'utf8');
  assert.equal(despensaCode.includes('updateDespensaDeliveryStatus'), true);
  assert.equal(despensaCode.includes('Fiados ('), true);
  assert.equal(despensaCode.includes('Salir a entregar'), true);
  assert.equal(despensaCode.includes('Marcar entregado en casa'), true);
  assert.equal(despensaCode.includes('s.deliveryAddress'), true);

  const rulesCode = fs.readFileSync('firestore.rules', 'utf8');
  assert.equal(rulesCode.includes('allow create: if false;'), true);
  assert.equal(rulesCode.includes("incoming().entrega_estado == 'en_camino'"), true);
  assert.equal(rulesCode.includes("incoming().entrega_estado == 'entregado'"), true);
});

test('APK permissions flow opens Ajustes -> Aplicaciones -> AlExpressVE on Habilitar and displays Permisos a activar', () => {
  const deviceCode = fs.readFileSync('src/lib/device.ts', 'utf8');
  assert.equal(deviceCode.includes('export async function openAppSettingsForPermissions'), true);
  assert.equal(deviceCode.includes('export async function checkAllAppPermissions'), true);
  assert.equal(deviceCode.includes('export function openAppPermissionsPrompt'), true);
  assert.equal(deviceCode.includes('export function subscribeCapacitorAppResume'), true);
  assert.equal(deviceCode.includes('AlExpressSettings'), true);

  const modalCode = fs.readFileSync('src/components/AppPermissionsModal.tsx', 'utf8');
  assert.equal(modalCode.includes('Permisos a activar en AlExpressVE'), true);
  assert.equal(modalCode.includes('Ajustes → Aplicaciones → AlExpressVE'), true);
  assert.equal(modalCode.includes('openAppSettingsForPermissions'), true);
  assert.equal(modalCode.includes('Habilitar'), true);

  const appCode = fs.readFileSync('src/App.tsx', 'utf8');
  assert.equal(appCode.includes('<AppPermissionsModal />'), true);

  const mapCode = fs.readFileSync('src/components/VenezuelaMapPicker.tsx', 'utf8');
  assert.equal(mapCode.includes('handleOpenSettingsEnablePermissions'), true);
  assert.equal(mapCode.includes('openAppPermissionsPrompt'), true);

  const notifCode = fs.readFileSync('src/components/NotificationsPanel.tsx', 'utf8');
  assert.equal(notifCode.includes('Habilitar'), true);
  assert.equal(notifCode.includes('openAppPermissionsPrompt'), true);

  const psScript = fs.readFileSync('scripts/build-android-apk.ps1', 'utf8');
  assert.equal(psScript.includes('AlExpressSettingsPlugin.java'), true);
  assert.equal(psScript.includes('Settings.ACTION_APPLICATION_DETAILS_SETTINGS'), true);
  assert.equal(psScript.includes('android.permission.POST_NOTIFICATIONS'), true);
  assert.equal(psScript.includes('android.permission.RECORD_AUDIO'), true);
  assert.equal(psScript.includes('registerPlugin(AlExpressSettingsPlugin.class)'), true);
});

test('Mandatory product barcode validation, camera scanner, and admin-only sensitive validations work cleanly', async () => {
  const { normalizeBarcodeValue, isValidProductBarcode, scoreProductSearchMatch } = await import(
    '../src/lib/commission.ts'
  );

  assert.equal(normalizeBarcodeValue(' 7591-0023-4412 '), '7591-0023-4412');
  assert.equal(normalizeBarcodeValue(' 7591 002 '), '7591002');
  assert.equal(isValidProductBarcode('7591002344123'), true);
  assert.equal(isValidProductBarcode('123'), false);
  assert.equal(isValidProductBarcode('7591@002'), false);

  const prodSample = {
    id: 'p1',
    merchantId: 'm1',
    storeName: 'Abasto El Sol',
    storeSlug: 'abasto-el-sol',
    name: 'Harina P.A.N. 1 kg',
    description: 'Harina de maíz blanco precocida',
    barcode: '7591001001234',
    category: 'Alimentos',
    subcategory: 'Harinas',
    price: 1.5,
    currency: 'USD' as const,
    priceUsd: 1.5,
    priceVes: 60,
    isOffer: false,
    offerPriceUsd: null,
    available: true,
    moderatedBlocked: false,
    approvalStatus: 'approved' as const,
    adminApproved: true,
    exchangeRate: 40,
    stock: 20,
    salesCount: 0,
    ratingAverage: 5,
    ratingCount: 1,
    imageUrl: '',
    imageSource: 'google_preset' as const,
    createdAt: '',
  };

  assert.ok(scoreProductSearchMatch(prodSample, '7591001001234') > 100);
  assert.equal(scoreProductSearchMatch(prodSample, '999999999'), 0);

  const studioCode = fs.readFileSync('src/components/ProductStudio.tsx', 'utf8');
  assert.equal(studioCode.includes('Html5QrcodeSupportedFormats'), true);
  assert.equal(studioCode.includes('lector-codigo-barras-producto'), true);
  assert.equal(studioCode.includes('Abrir cámara para escanear código de barras'), true);
  assert.equal(studioCode.includes('Validación automática con Gemini IA (respaldo humano):'), true);

  const adminCode = fs.readFileSync('src/components/AdminConsole.tsx', 'utf8');
  assert.equal(adminCode.includes('adminReviewProduct'), true);
  assert.equal(adminCode.includes('Aprobar producto'), true);
  assert.equal(adminCode.includes('pendingProductsCount'), true);

  const serverCode = fs.readFileSync('server.ts', 'utf8');
  assert.equal(serverCode.includes('requiresHumanReview: true'), true);
  assert.equal(serverCode.includes("mode: 'human_admin_review'"), true);
});

test('Fiado buyer confirmation and immediate atomic stock deduction/restoration contracts hold', () => {
  const buyerCode = fs.readFileSync('src/components/BuyerMarketplace.tsx', 'utf8');
  assert.equal(buyerCode.includes('pendingFiadoConfirm'), true);
  assert.equal(buyerCode.includes('Confirmar solicitud de fiado'), true);
  assert.equal(buyerCode.includes('confirmBuyerFiadoRequest'), true);
  assert.equal(buyerCode.includes('isStoreDeliveryAvailable(store?.deliveryEnabled, store?.deliveryConfig)'), true);

  const despensaCode = fs.readFileSync('src/components/DespensaPanel.tsx', 'utf8');
  assert.equal(despensaCode.includes('confirmFiadoNow'), true);
  assert.equal(despensaCode.includes('confirmSellerFiadoAndDeductStock'), true);
  assert.equal(despensaCode.includes('Confirmar fiado (-Stock)'), true);

  const apiCode = fs.readFileSync('src/lib/api.ts', 'utf8');
  assert.equal(apiCode.includes('export async function confirmBuyerFiadoRequest'), true);
  assert.equal(apiCode.includes('export async function confirmSellerFiadoAndDeductStock'), true);
  assert.equal(apiCode.includes('/verify-payment'), true);
  assert.equal(apiCode.includes("method: 'DELETE'"), true);
  const serverSecCode = fs.readFileSync('server/securityRoutes.ts', 'utf8');
  assert.equal(serverSecCode.includes('const alreadyDeducted = sd.stock_descontado === true;'), true);
  assert.equal(serverSecCode.includes('Este pago ya fue verificado previamente.'), true);
  assert.equal(serverSecCode.includes('const shouldRestore = sd.stock_descontado === true;'), true);

  const rulesCode = fs.readFileSync('firestore.rules', 'utf8');
  assert.equal(rulesCode.includes('incoming().pago_verificado == existing().pago_verificado'), true);
  assert.equal(rulesCode.includes('incoming().stock_descontado == existing().stock_descontado'), true);
  assert.equal(rulesCode.includes('incoming().estado == existing().estado'), true);
});

test('Favicons exist in public and electron directories and are wired in index.html and server.ts', () => {
  assert.equal(fs.existsSync('public/favicon.ico'), true);
  assert.equal(fs.existsSync('public/favicon-32x32.png'), true);
  assert.equal(fs.existsSync('public/favicon-192x192.png'), true);
  assert.equal(fs.existsSync('public/apple-touch-icon.png'), true);
  assert.equal(fs.existsSync('electron/icon.png'), true);

  const indexHtml = fs.readFileSync('index.html', 'utf8');
  assert.equal(indexHtml.includes('./favicon-32x32.png'), true);
  assert.equal(indexHtml.includes('./favicon.ico'), true);
  assert.equal(indexHtml.includes('./apple-touch-icon.png'), true);

  const serverCode = fs.readFileSync('server.ts', 'utf8');
  assert.equal(serverCode.includes("'/favicon.ico'"), true);
  assert.equal(serverCode.includes('favicon-32x32.png'), true);
});

test('Web and Windows EXE request permissions directly while Android APK opens Ajustes -> Aplicaciones -> AlExpressVE on focused permission', () => {
  const deviceCode = fs.readFileSync('src/lib/device.ts', 'utf8');
  assert.equal(deviceCode.includes('export function isElectronDesktopApp'), true);
  assert.equal(deviceCode.includes('export function getRuntimePlatformKind'), true);
  assert.equal(deviceCode.includes('requestSinglePermissionRuntime'), true);
  assert.equal(deviceCode.includes('openSystemPrivacySettings'), true);

  const modalCode = fs.readFileSync('src/components/AppPermissionsModal.tsx', 'utf8');
  assert.equal(modalCode.includes("platformKind === 'apk'"), true);
  assert.equal(modalCode.includes('Privacidad PC'), true);
  assert.equal(modalCode.includes('focusPermission'), true);

  const electronMain = fs.readFileSync('electron/main.cjs', 'utf8');
  assert.equal(electronMain.includes('alexpress:request-desktop-permission'), true);
  assert.equal(electronMain.includes('alexpress:open-system-privacy'), true);
  assert.equal(electronMain.includes('ms-settings:privacy-webcam'), true);

  const electronPreload = fs.readFileSync('electron/preload.cjs', 'utf8');
  assert.equal(electronPreload.includes('isElectron: true'), true);
  assert.equal(electronPreload.includes('openSystemPrivacySettings'), true);

  const psScript = fs.readFileSync('scripts/build-android-apk.ps1', 'utf8');
  assert.equal(psScript.includes('ACTION_APP_NOTIFICATION_SETTINGS'), true);
  assert.equal(psScript.includes('call.getString("permission", "")'), true);
});

test('Local AI runs without paid APIs on Firestore and cascades to Groq, Gemini, OpenRouter, Mistral, and Cerebras with removed providers purged', () => {
  const serverCode = fs.readFileSync('server.ts', 'utf8');
  const localEngineCode = fs.readFileSync('src/lib/localAiEngine.ts', 'utf8');
  assert.equal(serverCode.includes('dbConnected'), true);
  assert.equal(serverCode.includes('dbGrounded'), true);
  assert.equal(serverCode.includes('runLocalAiHelpQuery'), true);
  assert.equal(serverCode.includes('generateLocalAiReply'), true);
  assert.equal(serverCode.includes('runLocalAiProductSuggest'), true);
  assert.equal(serverCode.includes('getEffectiveLocalAiState'), true);
  assert.equal(serverCode.includes('computeLocalAiOverlap'), true);
  assert.equal(serverCode.includes('stemSpanishWord'), true);
  assert.equal(localEngineCode.includes('isFollowUpRequest'), true);
  assert.equal(serverCode.includes('adminMetrics'), true);
  assert.equal(serverCode.includes("'/api/admin/local-ai/test'"), true);
  assert.equal(serverCode.includes("'/api/admin/local-ai/establish'"), true);
  assert.equal(serverCode.includes('groqStatusCounts'), true);
  assert.equal(serverCode.includes('geminiStatusCounts'), true);
  assert.equal(serverCode.includes('callGeminiChat'), true);
  assert.equal(serverCode.includes('/AQ\\.[A-Za-z0-9._-]+/g'), true);
  assert.equal(serverCode.includes('/^[A-Za-z0-9._-]+$/.test(clean)'), true);
  assert.equal(serverCode.includes('callOpenAiCompatibleProviderChat'), true);
  assert.equal(serverCode.includes('probeAllAiProvidersStatus'), true);
  assert.equal(serverCode.includes('https://openrouter.ai/api/v1/chat/completions'), true);
  assert.equal(serverCode.includes('https://api.mistral.ai/v1/chat/completions'), true);
  assert.equal(serverCode.includes('https://api.cerebras.ai/v1/chat/completions'), true);

  // Purged providers must not appear in server.ts
  for (const removed of [
    'callCohereChat',
    'CLOUDFLARE_ACCOUNT_ID',
    'integrate.api.nvidia.com',
    'api.sambanova.ai',
    'api.cloudflare.com',
    'api.cohere.com',
  ]) {
    assert.equal(serverCode.includes(removed), false, `server.ts still contains ${removed}`);
  }

  const apiCode = fs.readFileSync('src/lib/api.ts', 'utf8');
  assert.equal(apiCode.includes('await persistenceReady;'), true);
  assert.equal(apiCode.includes('dbConnected?: boolean;'), true);
  assert.equal(apiCode.includes('geminiConfigured?: boolean;'), true);
  assert.equal(apiCode.includes('aiProviders?: Partial<Record<AiProviderId, AiProviderRuntimeSummary>>;'), true);
  assert.equal(apiCode.includes('localAi?: LocalAiStateSummary;'), true);
  assert.equal(apiCode.includes('export async function testLocalAiEngine'), true);
  assert.equal(apiCode.includes('export async function establishLocalAiPrimary'), true);

  const helpCode = fs.readFileSync('src/components/HelpAssistant.tsx', 'utf8');
  assert.equal(helpCode.includes('BD Firestore en vivo'), true);
  assert.equal(helpCode.includes('res.dbGrounded'), true);
  assert.equal(helpCode.includes('OpenRouter, Mistral o Cerebras'), true);
  for (const removedLabel of ['NVIDIA', 'SambaNova', 'Cloudflare', 'Cohere']) {
    assert.equal(helpCode.includes(removedLabel), false, `HelpAssistant.tsx still mentions ${removedLabel}`);
  }
});

test('Configuracion API Keys subcollection and Local AI config store ia_local + 5 fallback AI APIs under admin-only Firestore rules', () => {
  const blueprint = JSON.parse(fs.readFileSync('firebase-blueprint.json', 'utf8')) as {
    entities: {
      PlatformApiKeyEntry?: {
        properties?: {
          provider?: { enum?: string[] };
          account_id?: unknown;
          habilitada_principal?: unknown;
          probada_ok?: unknown;
        };
      };
    };
    firestore: Record<string, unknown>;
  };
  assert.ok(blueprint.entities.PlatformApiKeyEntry);
  assert.equal(blueprint.entities.PlatformApiKeyEntry.properties?.account_id, undefined);
  assert.ok(blueprint.entities.PlatformApiKeyEntry.properties?.habilitada_principal);
  assert.ok(blueprint.entities.PlatformApiKeyEntry.properties?.probada_ok);
  assert.deepEqual(blueprint.entities.PlatformApiKeyEntry.properties?.provider?.enum, [
    'database',
    'ia_local',
    'groq',
    'gemini',
    'openrouter',
    'mistral',
    'cerebras',
    'google_maps',
  ]);
  assert.ok(blueprint.firestore['/configuracion_alexpress/{configId}/API Keys/{apiKeyId}']);

  const rulesCode = fs.readFileSync('firestore.rules', 'utf8');
  assert.equal(rulesCode.includes("apiKeysCol == 'API Keys'"), true);
  assert.equal(rulesCode.includes('isValidLocalAiConfigDoc'), true);
  assert.equal(rulesCode.includes("configId == 'ia_local'"), true);
  assert.equal(rulesCode.includes('(!data.habilitada_principal || (data.activa && data.probada_ok))'), true);
  for (const id of [
    'database',
    'ia_local',
    'groq',
    'gemini',
    'openrouter',
    'mistral',
    'cerebras',
    'google_maps',
  ]) {
    assert.equal(rulesCode.includes(`'${id}'`), true, `firestore.rules missing ${id}`);
  }
  for (const removedId of ['nvidia', 'sambanova', 'cloudflare', 'cohere', 'account_id']) {
    assert.equal(rulesCode.includes(`'${removedId}'`), false, `firestore.rules still includes ${removedId}`);
  }
  assert.equal(rulesCode.includes('isValidPlatformApiKeyEntry(incoming(), apiKeyId)'), true);

  const apiCode = fs.readFileSync('src/lib/api.ts', 'utf8');
  assert.equal(apiCode.includes("CONFIG_API_KEYS_SUBCOLLECTION = 'API Keys'"), true);
  assert.equal(apiCode.includes("CONFIG_LOCAL_AI_DOC_ID = 'ia_local'"), true);
  assert.equal(apiCode.includes('export async function loadAdminConfigApiKeys'), true);
  assert.equal(apiCode.includes('export async function saveAdminConfigApiKeys'), true);
  assert.equal(apiCode.includes('export async function syncAdminApiKeysToBackend'), true);
  for (const id of ['openrouter', 'mistral', 'cerebras']) {
    assert.equal(apiCode.includes(`readKeyDoc('${id}')`), true, `api.ts missing readKeyDoc('${id}')`);
  }
  for (const removedId of ['nvidia', 'sambanova', 'cloudflare', 'cohere']) {
    assert.equal(apiCode.includes(`'${removedId}'`), false, `api.ts still references ${removedId}`);
  }

  const panelCode = fs.readFileSync('src/components/ApiKeysSettingsPanel.tsx', 'utf8');
  for (const label of [
    'IA Local AlExpressVE',
    'Probar IA Local',
    'Establecer cambios',
    'API de Base de Datos',
    'API de Groq',
    'API de Gemini AI',
    'API de OpenRouter',
    'API de Mistral AI',
    'API de Cerebras',
    'API de Google Maps',
  ]) {
    assert.equal(panelCode.includes(label), true, `ApiKeysSettingsPanel missing ${label}`);
  }
  assert.equal(panelCode.includes('{localAiTestResult?.ok && ('), true);
  for (const removedLabel of ['NVIDIA', 'SambaNova', 'Cloudflare', 'Cohere']) {
    assert.equal(panelCode.includes(removedLabel), false, `ApiKeysSettingsPanel still includes ${removedLabel}`);
  }

  const adminCode = fs.readFileSync('src/components/AdminConsole.tsx', 'utf8');
  assert.equal(adminCode.includes('<ApiKeysSettingsPanel'), true);
  assert.equal(adminCode.includes("id: 'ia_local', label: '14. IA Local'"), true);
  assert.equal(adminCode.includes('<LocalAiConsolePanel'), true);

  const localPanelCode = fs.readFileSync('src/components/LocalAiConsolePanel.tsx', 'utf8');
  assert.equal(localPanelCode.includes('id="local-ai-console-input"'), true);
  assert.equal(localPanelCode.includes('sendLocalAiConsoleMessage'), true);
  assert.equal(localPanelCode.includes('Probar IA Local'), true);
  assert.equal(localPanelCode.includes('{testResult?.ok && ('), true);
  assert.equal(localPanelCode.includes('Establecer cambios'), true);

  const serverCode = fs.readFileSync('server.ts', 'utf8');
  const localEngineCode = fs.readFileSync('src/lib/localAiEngine.ts', 'utf8');
  assert.equal(serverCode.includes('syncPlatformApiKeysFromFirestore'), true);
  assert.equal(serverCode.includes('EXTRA_PROVIDER_IDS.map((id) => fetchKeyDoc(id))'), true);
  assert.equal(serverCode.includes("'/api/admin/api-keys/sync'"), true);
  assert.equal(serverCode.includes("'/api/admin/api-keys/runtime-status'"), true);
  assert.equal(serverCode.includes("'/api/admin/local-ai/chat'"), true);
  assert.equal(localEngineCode.includes('isConfidentialityIntent'), true);
  assert.equal(localEngineCode.includes('isLivenessCheck'), true);
  assert.equal(localEngineCode.includes('isCapabilityAskIntent'), true);
  assert.equal(localEngineCode.includes('isUserIdentityIntent'), true);
  assert.equal(localEngineCode.includes('isAckOrPraiseIntent'), true);
  assert.equal(localEngineCode.includes('isExplicitCatalogSearch'), true);
  assert.equal(localEngineCode.includes('startsAsConversationalClause'), true);
  assert.equal(localEngineCode.includes('productStatusCounts'), true);
  assert.equal(localEngineCode.includes('Datos adicionales para no repetir el mismo resumen'), false);

  const envEx = fs.readFileSync('.env.example', 'utf8');
  for (const envVar of [
    'OPENROUTER_API_KEY',
    'MISTRAL_API_KEY',
    'CEREBRAS_API_KEY',
  ]) {
    assert.equal(envEx.includes(envVar), true, `.env.example missing ${envVar}`);
  }
  for (const removedEnv of [
    'NVIDIA_API_KEY',
    'SAMBANOVA_API_KEY',
    'CLOUDFLARE_ACCOUNT_ID',
    'CLOUDFLARE_API_KEY',
    'COHERE_API_KEY',
  ]) {
    assert.equal(envEx.includes(removedEnv), false, `.env.example still includes ${removedEnv}`);
  }
});

test('Local AI engine handles liveness, privacy, capabilities, direct yes/no, math, and catalog checks without false search failures', async () => {
  const { generateLocalAiReply } = await import('../src/lib/localAiEngine.ts');
  const grounded = {
    summaryText: '',
    stats: {
      connected: true,
      databaseId: 'ai-studio-alexpressve-f7494794-9142-4f1d-b2fa-6e8143272702',
      storesCount: 2,
      productsCount: 0,
      categoriesCount: 0,
      exchangeRateUsd: 938.4037,
      userOrdersCount: 0,
      despensaCount: 0,
      ticketsCount: 0,
      adminQueueCount: 0,
    },
    structured: {
      exchangeRate: { rate: 938.4037, source: 'BCV' },
      payment: {
        pagoMovilBank: 'Banco de Venezuela',
        pagoMovilPhone: '0412-0000000',
        pagoMovilDoc: 'J-12345678-9',
        transferenciaBank: '',
        transferenciaAccount: '',
        transferenciaHolder: '',
      },
      categories: [],
      stores: [
        { name: 'La Libertad', verified: true, deliveryEnabled: true, deliveryMode: 'flat', rating: 4.8, reviewsCount: 5, address: 'Centro' },
        { name: 'Mini Market Sol', verified: false, deliveryEnabled: false, deliveryMode: 'disabled', rating: 0, reviewsCount: 0, address: '' },
      ],
      products: [],
      productStatusCounts: { approvedInStock: 0, pendingApproval: 2, outOfStock: 0, totalRaw: 2 },
      buyerProfile: null,
      merchantProfile: null,
      userOrders: [],
      despensaSales: [],
      tickets: [],
      refunds: [],
      unreadNotifications: 0,
      adminQueues: {
        accounts: 0,
        rif: 0,
        kyc: 0,
        products: 2,
        payments: 0,
        openTickets: 0,
        details: { accounts: [], rif: [], kyc: [], products: ['Harina PAN', 'Arroz'], payments: [], tickets: [] },
      },
      adminMetrics: null,
    },
  };

  const ask = (message: string, isAdminUser = true) =>
    generateLocalAiReply({
      message,
      history: [],
      grounded,
      isAdminUser,
      databaseId: grounded.stats.databaseId,
    });

  // 1. "funcionas" debe responder estado operativo directo, NO "Estas son mis habilidades..."
  const livenessReply = ask('funcionas');
  assert.equal(/habilidades principales/i.test(livenessReply), false);
  assert.equal(/funcionando|operando|operativo/i.test(livenessReply), true);
  assert.equal(livenessReply.includes('No encontré'), false);

  // 2. "que habilidades tienes?" debe explicar capacidades reales, NO "0 productos aprobados en catálogo público"
  const capReply = ask('que habilidades tienes?');
  assert.equal(/Consulto Firestore en vivo/i.test(capReply), true);
  assert.equal(/no hay productos aprobados/i.test(capReply), false);

  // 3. "si te publico no diras nada confidencial"
  const privReply = ask('si te publico no diras nada confidencial');
  assert.equal(/confidencial|privad|aislados|claves/i.test(privReply), true);
  assert.equal(privReply.includes('No encontré'), false);
  assert.equal(privReply.includes('$40.00'), false);

  // 4. Pregunta directa Sí/No sobre pantalla y métodos prohibidos
  assert.equal(ask('puedes ver mi pantalla?').startsWith('No.'), true);
  assert.equal(ask('aceptan cashea?').startsWith('No,'), true);
  assert.equal(ask('tienes acceso a la base de datos?').startsWith('Sí,'), true);

  // 5. "como funciona el fiado?" NO debe activar livenessCheck
  const fiadoReply = ask('como funciona el fiado?');
  assert.equal(fiadoReply.includes('Fiado'), true);
  assert.equal(/estoy funcionando/i.test(fiadoReply), false);

  // 6. Pregunta por entidad real de tienda + calculadora BCV + estado de productos pendientes
  const storeReply = ask('La Libertad tiene delivery?');
  assert.equal(storeReply.includes('La Libertad'), true);
  const calcReply = ask('cuanto es $20 a bs?');
  assert.equal(calcReply.includes('Bs.'), true);
  const prodStatusReply = ask('que productos hay?');
  assert.equal(prodStatusReply.includes('2 producto(s) esperando aprobación'), true);
});

test('Merchant delivery & schedule rules, blueprint, atomic profile sync, and UI bug fixes remain intact', async () => {
  const rules = fs.readFileSync('firestore.rules', 'utf8');
  const blueprint = JSON.parse(fs.readFileSync('firebase-blueprint.json', 'utf8'));
  const apiCode = fs.readFileSync('src/lib/api.ts', 'utf8');
  const settingsCode = fs.readFileSync('src/components/SettingsView.tsx', 'utf8');
  const dashboardCode = fs.readFileSync('src/components/MerchantDashboard.tsx', 'utf8');

  const logisticsFields = [
    'delivery_habilitado',
    'delivery_modo',
    'delivery_tarifa_fija_usd',
    'delivery_gratis_desde_usd',
    'delivery_condiciones',
    'delivery_zonas',
    'horarios_resumen',
    'horarios_semana',
  ];

  for (const field of logisticsFields) {
    assert.equal(rules.includes(field), true, `firestore.rules missing ${field}`);
    assert.equal(
      Boolean(blueprint.entities?.Merchant?.properties?.[field]),
      true,
      `firebase-blueprint Merchant missing ${field}`
    );
    assert.equal(
      Boolean(blueprint.entities?.PublicStore?.properties?.[field]),
      true,
      `firebase-blueprint PublicStore missing ${field}`
    );
  }

  // Ensure tiendas_publicas owner update has an explicit affectedKeys guard
  const publicStoreRuleMatch = rules.match(
    /match \/tiendas_publicas\/\{slug\}[\s\S]*?allow update:[\s\S]*?;/
  );
  assert.ok(publicStoreRuleMatch, 'tiendas_publicas update rule must exist');
  assert.equal(
    publicStoreRuleMatch[0].includes('incoming().diff(existing()).affectedKeys().hasOnly(['),
    true,
    'tiendas_publicas owner update must restrict affectedKeys()'
  );
  assert.equal(
    publicStoreRuleMatch[0].includes("'horarios_semana'"),
    true,
    'tiendas_publicas owner update must allow horarios_semana'
  );

  // Atomic batch sync & error mapping in api.ts
  assert.equal(apiCode.includes('const batch = writeBatch(db);'), true);
  assert.equal(apiCode.includes('batch.update(merchantRef, updates);'), true);
  assert.equal(apiCode.includes('batch.update(pubRef, publicUpdates);'), true);
  assert.equal(apiCode.includes('throw new Error(mapFirebaseError(err));'), true);
  assert.equal(
    apiCode.includes("estado_aprobacion: 'pending_review'") &&
      apiCode.includes("cleanStock > 0 && !isBlockedOrRejected && nextApprovalStatus === 'approved' && nextAdminApproved"),
    true,
    'createProduct submits pending_review/disponible:false and updateProduct marks zero-stock/blocked/unapproved products unavailable'
  );
  const securityRoutesCode = fs.readFileSync('server/securityRoutes.ts', 'utf8');
  assert.equal(
    securityRoutesCode.includes("!Boolean(cached.data.bloqueado_admin) &&") &&
      securityRoutesCode.includes("cached.data.estado_aprobacion !== 'rejected'") &&
      securityRoutesCode.includes('...(shouldEnable ? { disponible: true } : { disponible: false })'),
    true,
    'backend stock restoration should only restore disponible when product is not blocked or rejected'
  );

  // SettingsView & MerchantDashboard fixes
  assert.equal(settingsCode.includes('export type SettingsTab ='), true);
  assert.equal(settingsCode.includes('initialTab?: SettingsTab;'), true);
  assert.equal(settingsCode.includes('Agrega al menos una zona de cobertura o selecciona otra modalidad de delivery.'), true);
  assert.equal(settingsCode.includes('[merchant.id, merchant.updatedAt]'), true);
  assert.equal(dashboardCode.includes("setSettingsTab('delivery_horarios');"), true);
  assert.equal(
    dashboardCode.includes("storeMsg.type === 'success'") && dashboardCode.includes('bg-red-50 border-red-200 text-red-900'),
    true
  );

  // Commission delivery label should not have empty trailing parentheses
  const { calculateStoreDeliveryFee } = await import('../src/lib/commission.ts');
  const fee = calculateStoreDeliveryFee({
    deliveryEnabled: true,
    deliveryConfig: {
      mode: 'zones',
      flatFeeUsd: 0,
      freeOverUsd: 0,
      zones: [{ id: 'z1', name: 'Centro', cityOrState: '', priceUsd: 3 }],
      conditions: '',
    },
    productsSubtotalUsd: 10,
    buyerAddressText: 'Centro',
  });
  assert.equal(fee.zoneLabel, 'Centro');
});

test('Local date formatting helpers avoid UTC day/time shifts', async () => {
  const { formatLocalDateKey, formatLocalDateTimeInput } = await import('../src/lib/commission.ts');
  const sample = new Date(2026, 4, 15, 22, 45);
  assert.equal(formatLocalDateKey(sample), '2026-05-15');
  assert.equal(formatLocalDateTimeInput(sample), '2026-05-15T22:45');
  assert.match(formatLocalDateKey(), /^\d{4}-\d{2}-\d{2}$/);
  assert.match(formatLocalDateTimeInput(), /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
});

test('Store-buyer messaging schema, rules, API helpers, and UI components are wired properly', () => {
  const rules = fs.readFileSync('firestore.rules', 'utf8');
  const blueprint = JSON.parse(fs.readFileSync('firebase-blueprint.json', 'utf8'));
  const apiCode = fs.readFileSync('src/lib/api.ts', 'utf8');
  const storefrontCode = fs.readFileSync('src/components/PublicStorefront.tsx', 'utf8');
  const buyerCode = fs.readFileSync('src/components/BuyerMarketplace.tsx', 'utf8');
  const merchantDashCode = fs.readFileSync('src/components/MerchantDashboard.tsx', 'utf8');
  const despensaCode = fs.readFileSync('src/components/DespensaPanel.tsx', 'utf8');

  // Blueprint entities and collections
  assert.equal(Boolean(blueprint.entities?.StoreChat), true, 'StoreChat entity missing from blueprint');
  assert.equal(Boolean(blueprint.entities?.StoreChatMessage), true, 'StoreChatMessage entity missing from blueprint');
  assert.equal(Boolean(blueprint.firestore?.['/mensajes_tiendas/{chatId}']), true);
  assert.equal(Boolean(blueprint.firestore?.['/mensajes_tiendas/{chatId}/mensajes/{msgId}']), true);

  // Security rules for mensajes_tiendas and subcollection mensajes (server-side moderation only)
  assert.equal(rules.includes('function isValidStoreChat('), true);
  assert.equal(rules.includes('function isStoreChatParticipantId('), true);
  assert.equal(rules.includes('match /mensajes_tiendas/{chatId}'), true);
  assert.equal(rules.includes('match /mensajes/{msgId}'), true);
  assert.equal(rules.includes('isStoreChatParticipantId(chatId, request.auth.uid)'), true);
  assert.equal(rules.includes('allow create: if false;'), true);
  assert.equal(rules.includes('allow create, update, delete: if false;'), true);
  assert.equal(rules.includes('match /mensajes_retenidos/{heldId}'), true);
  assert.equal(rules.includes('match /infracciones_chat/{infId}'), true);
  assert.equal(rules.includes('match /infracciones_chat_contadores/{cntId}'), true);
  assert.equal(rules.includes('match /sanciones_mensajeria/{uid}'), true);
  assert.equal(rules.includes('match /idempotencias_chat/{idemId}'), true);
  assert.equal(rules.includes('match /apelaciones_moderacion/{appealId}'), true);

  // API functions, structured permission diagnostics & transactional send
  const firebaseCode = fs.readFileSync('src/lib/firebase.ts', 'utf8');
  assert.equal(firebaseCode.includes('export function buildFirestoreError('), true);
  assert.equal(apiCode.includes('function forwardSnapshotError('), true);
  assert.equal(apiCode.includes('export function buildStoreChatId('), true);
  assert.equal(apiCode.includes('export async function sendStoreChatMessage('), true);
  assert.equal(apiCode.includes('export function subscribeBuyerStoreChats('), true);
  assert.equal(apiCode.includes('export function subscribeMerchantStoreChats('), true);
  assert.equal(apiCode.includes('export function subscribeStoreChatMessages('), true);
  assert.equal(apiCode.includes('export async function markStoreChatRead('), true);

  // UI entry points & bug fixes
  assert.equal(storefrontCode.includes('Abrir chat con la tienda'), true);
  assert.equal(buyerCode.includes('Abrir chat con la tienda'), true);
  assert.equal(buyerCode.includes('Mensajes con tiendas'), true);
  assert.equal(buyerCode.includes('<StoreChatModal'), true);
  assert.equal(buyerCode.includes('lastBuyerIdRef'), true);
  assert.equal(buyerCode.includes('totalActiveOrdersCount'), true);
  assert.equal(merchantDashCode.includes("id: 'mensajeria'"), true);
  assert.equal(merchantDashCode.includes("label: 'Mensajería'"), true);
  assert.equal(merchantDashCode.includes('<MerchantMessagingPanel'), true);
  assert.equal(despensaCode.includes('formatLocalDateKey('), true);
});

test('Fiado checkout rules, stock-only updates, and direct delivery completion without buyer receipt confirmation', () => {
  const rules = fs.readFileSync('firestore.rules', 'utf8');
  const blueprint = JSON.parse(fs.readFileSync('firebase-blueprint.json', 'utf8'));
  const apiCode = fs.readFileSync('src/lib/api.ts', 'utf8');
  const buyerCode = fs.readFileSync('src/components/BuyerMarketplace.tsx', 'utf8');
  const storefrontCode = fs.readFileSync('src/components/PublicStorefront.tsx', 'utf8');

  // Blueprint & rules allow optional slug_tienda on Despensa/Fiado sales; buyer online Fiado runs on backend Admin SDK
  assert.equal(Boolean(blueprint.entities?.DespensaSale?.properties?.slug_tienda), true);
  assert.equal(rules.includes("!('slug_tienda' in data) || isValidSlug(data.slug_tienda)"), true);
  assert.equal(rules.includes('match /ventas_despensa/{saleId}'), true);
  assert.equal(rules.includes('match /idempotencias_despensa/{idemId}'), true);

  // Phase 2: Buyers can ONLY submit ratings on productos_alexpress (stock & ventas_totales are backend Admin SDK exclusive)
  assert.equal(
    rules.includes("incoming().diff(existing()).affectedKeys().hasOnly(['calificacion_promedio', 'calificacion_total', 'updated_at'])"),
    true
  );
  assert.equal(
    rules.includes("incoming().get('ventas_totales', 0) == existing().get('ventas_totales', 0)"),
    true
  );

  // Buyer delivery receipt confirmation is removed; seller Entregado attaches mandatory proof
  // and cannot touch estado_liquidacion or archivado until Administración reviews and approves the evidence.
  assert.equal(apiCode.includes('export async function confirmBuyerDelivery'), false);
  assert.equal(buyerCode.includes('Confirmar recepción del pedido'), false);
  assert.equal(storefrontCode.includes('confirman la recepción'), false);
  assert.equal(
    apiCode.includes("updates.estado_liquidacion = 'Disponible para transferencia'"),
    false,
    'Seller fulfillment must not self-release payout status'
  );
  assert.equal(
    apiCode.includes('export async function adminMarkDeliveryProofReviewed') &&
      apiCode.includes('/api/admin/delivery-proofs/'),
    true
  );
  assert.equal(
    rules.includes("incoming().estado == 'Entregado'") &&
      rules.includes("'estado', 'evidencia_entrega_url', 'evidencia_entrega_tipo'"),
    true
  );

  // Fiado buyer pre-confirmation remains active and buyer direct cancellation does not run merchant stock restore
  assert.equal(apiCode.includes('export async function confirmBuyerFiadoRequest'), true);
  assert.equal(apiCode.includes('export async function submitBuyerFiadoCheckout'), true);
  const cancelFnMatch = apiCode.match(/export async function cancelSubOrderDirectly[\s\S]*?export async function requestPostPrepCancellation/);
  assert.ok(cancelFnMatch, 'cancelSubOrderDirectly block must exist');
  assert.equal(cancelFnMatch[0].includes('restoreSubOrderStock'), false);

  // Every custom helper function called in firestore.rules (code outside // comments) must be defined
  const codeWithoutComments = rules.replace(/\/\/.*$/gm, '');
  const definedFns = new Set([...codeWithoutComments.matchAll(/function\s+([a-zA-Z0-9_]+)\s*\(/g)].map((m) => m[1]));
  const ruleBuiltins = new Set([
    'return', 'if',
    'exists', 'existsAfter', 'get', 'getAfter', 'math', 'duration', 'timestamp', 'latlng', 'hashing',
    'request', 'resource', 'is', 'in', 'size', 'matches', 'hasAll', 'hasOnly', 'hasAny', 'keys',
    'values', 'affectedKeys', 'diff', 'split', 'trim', 'lower', 'upper', 'replace', 'join',
    'abs', 'ceil', 'floor', 'round', 'min', 'max', 'int', 'float', 'bool', 'string', 'list', 'map', 'path', 'debug', 'toMillis',
  ]);
  const invoked = [...codeWithoutComments.matchAll(/\b([a-zA-Z_][a-zA-Z0-9_]*)\s*\(/g)].map((m) => m[1]);
  const undefinedFns = [...new Set(invoked.filter((fn) => !definedFns.has(fn) && !ruleBuiltins.has(fn)))];
  assert.deepEqual(undefinedFns, [], `Undefined helper functions in firestore.rules: ${undefinedFns.join(', ')}`);

  // console.txt must stay an exact copy of firestore.rules for Firebase Console paste
  const consoleTxt = fs.readFileSync('console.txt', 'utf8');
  assert.equal(consoleTxt, rules, 'console.txt must stay synced byte-for-byte with firestore.rules');

  // All helper functions must be declared before collection match blocks, with no ternary operators
  const firstCollectionMatchIdx = codeWithoutComments.indexOf('match /admins_alexpress/');
  const lastFnIdx = codeWithoutComments.lastIndexOf('function ');
  assert.ok(firstCollectionMatchIdx > 0 && lastFnIdx < firstCollectionMatchIdx, 'All helper functions must be declared before collection match blocks');
  assert.equal(/\?[^?]*:/.test(codeWithoutComments), false, 'firestore.rules should avoid ternary operators for maximum compiler compatibility');
});

test('Mandatory delivery photo/video proof flow enforces buyer & seller terms, rules, modal capture, and Admin inbox', () => {
  const termsCode = fs.readFileSync('src/components/TermsModal.tsx', 'utf8');
  assert.equal(termsCode.includes('6. Evidencia Obligatoria de Entrega por Delivery (Foto o Video)'), true);
  assert.equal(termsCode.includes('Confirmar entrega'), true);
  assert.equal(termsCode.includes('Obligación del comprador'), true);

  const authPortalCode = fs.readFileSync('src/components/AuthPortal.tsx', 'utf8');
  assert.equal(authPortalCode.includes('audience="seller"'), true);

  const buyerAuthCode = fs.readFileSync('src/components/BuyerAuthAndKyc.tsx', 'utf8');
  assert.equal(buyerAuthCode.includes('audience="buyer"'), true);
  assert.equal(buyerAuthCode.includes('acceptedBuyerTerms'), true);

  const buyerCode = fs.readFileSync('src/components/BuyerMarketplace.tsx', 'utf8');
  assert.equal(buyerCode.includes('Condición de delivery:'), true);
  assert.equal(buyerCode.includes('Ver Términos del Comprador'), true);
  assert.equal(buyerCode.includes('audience="buyer"'), true);

  const modalCode = fs.readFileSync('src/components/DeliveryProofModal.tsx', 'utf8');
  assert.equal(modalCode.includes('uploadDeliveryProofDataUrl'), true);
  assert.equal(modalCode.includes('uploadDeliveryProofAsset'), true);
  assert.equal(modalCode.includes('accept="image/*,video/*"'), true);
  assert.equal(modalCode.includes('Confirmar entrega y enviar al Admin'), true);

  const merchantCode = fs.readFileSync('src/components/MerchantDashboard.tsx', 'utf8');
  assert.equal(merchantCode.includes('<DeliveryProofModal'), true);
  assert.equal(merchantCode.includes('setDeliveryProofTarget(so)'), true);
  assert.equal(merchantCode.includes('updateSubOrderFulfillment(deliveryProofTarget, \'Entregado\', undefined, proof)'), true);

  const despensaCode = fs.readFileSync('src/components/DespensaPanel.tsx', 'utf8');
  assert.equal(despensaCode.includes('<DeliveryProofModal'), true);
  assert.equal(despensaCode.includes('setDeliveryProofTarget(s)'), true);
  assert.equal(despensaCode.includes("updateDespensaDeliveryStatus(deliveryProofTarget, 'entregado', proof)"), true);

  const adminCode = fs.readFileSync('src/components/AdminConsole.tsx', 'utf8');
  assert.equal(adminCode.includes('subscribeDeliveryProofsForAdmin'), true);
  assert.equal(adminCode.includes('adminMarkDeliveryProofReviewed'), true);
  assert.equal(adminCode.includes('7b. Evidencias Entrega'), true);
  assert.equal(adminCode.includes("section === 'evidencias'"), true);

  const apiCode = fs.readFileSync('src/lib/api.ts', 'utf8');
  assert.equal(apiCode.includes('COLLECTIONS.DELIVERY_PROOFS'), true);
  assert.equal(apiCode.includes('export async function uploadDeliveryProofAsset'), true);
  assert.equal(apiCode.includes('export async function uploadDeliveryProofDataUrl'), true);
  assert.equal(apiCode.includes('export function subscribeDeliveryProofsForAdmin'), true);
  assert.equal(apiCode.includes('export async function adminMarkDeliveryProofReviewed'), true);

  const rulesCode = fs.readFileSync('firestore.rules', 'utf8');
  assert.equal(rulesCode.includes('function hasValidEmbeddedDeliveryProof(data)'), true);
  assert.equal(rulesCode.includes('function isValidDeliveryProof(data)'), true);
  assert.equal(rulesCode.includes('match /evidencias_entrega/{proofId}'), true);

  const storageCode = fs.readFileSync('storage.rules', 'utf8');
  assert.equal(storageCode.includes('match /entregas/{uid}/{fileName}'), true);

  const blueprint = JSON.parse(fs.readFileSync('firebase-blueprint.json', 'utf8'));
  assert.equal(Boolean(blueprint.entities?.DeliveryProof), true);
  assert.equal(Boolean(blueprint.firestore?.['/evidencias_entrega/{proofId}']), true);
});

test('APK/FreeWebToApk compatibility: google-services.json, sw.js, cryptoCompat, WebView Firestore/CORS, and local AI fallback', async () => {
  // 1. google-services.json matches Firebase project & Android package (optional in CI if excluded from public git)
  const hasGoogleServices = fs.existsSync('google-services.json');
  const isCiEnv = Boolean(process.env.CI || process.env.GITHUB_ACTIONS);
  assert.equal(hasGoogleServices || isCiEnv, true);
  if (hasGoogleServices) {
    const gs = JSON.parse(fs.readFileSync('google-services.json', 'utf8'));
    assert.equal(gs.project_info?.project_id, 'marketplaceomnicanal');
    assert.equal(gs.project_info?.project_number, '584833272263');
    assert.equal(gs.client?.[0]?.client_info?.android_client_info?.package_name, 'com.alexpressve.app');
    assert.equal(gs.client?.[0]?.api_key?.[0]?.current_key, 'AIzaSyAHQaVRr2aTnhCY4tRcLsfgbHAGC8XFQ98');
  } else {
    assert.equal(fs.existsSync('firebase-applet-config.json'), true);
    const fbCfg = JSON.parse(fs.readFileSync('firebase-applet-config.json', 'utf8'));
    assert.equal(fbCfg.projectId, 'marketplaceomnicanal');
  }

  // 2. Service Worker & cellular notification helpers
  assert.equal(fs.existsSync('public/sw.js'), true);
  const swCode = fs.readFileSync('public/sw.js', 'utf8');
  assert.equal(swCode.includes('showNotification') && swCode.includes('notificationclick'), true);

  const notifCode = fs.readFileSync('src/lib/notifications.ts', 'utf8');
  assert.equal(notifCode.includes('registerNotificationServiceWorker'), true);
  assert.equal(notifCode.includes('showNativeLocalNotificationIfAvailable'), true);
  assert.equal(notifCode.includes('subscribeInAppNotificationToast'), true);

  // 3. WebView pure-JS SHA-256 & v2 secret encryption fallback (even when crypto.subtle is missing)
  const { sha256Sync, bytesToHex, encryptSecretWithCompat, decryptSecretWithCompat, safeRandomUuid } =
    await import('../src/lib/cryptoCompat.ts');
  const abcHash = bytesToHex(sha256Sync(new TextEncoder().encode('abc')));
  assert.equal(abcHash, 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.match(safeRandomUuid(), /^[0-9a-f-]{36}$/i);

  const encV1OrV2 = await encryptSecretWithCompat('ClaveSegura123', 'AEV-TEST-SECRET-KEY');
  const decryptedOk = await decryptSecretWithCompat(
    encV1OrV2 as unknown as Record<string, unknown>,
    'ClaveSegura123'
  );
  assert.equal(decryptedOk, 'AEV-TEST-SECRET-KEY');

  // Explicitly test v2 round-trip and tamper/wrong-password rejection
  const origSubtle = globalThis.crypto?.subtle;
  const fakeSubtleDesc = origSubtle ? Object.getOwnPropertyDescriptor(Crypto.prototype, 'subtle') : undefined;
  let v2Record: Record<string, unknown> | null = null;
  if (origSubtle) {
    Object.defineProperty(globalThis.crypto, 'subtle', { configurable: true, get: () => undefined });
    try {
      v2Record = (await encryptSecretWithCompat('ClaveWebView99', 'AEV-WEBVIEW-KEY')) as unknown as Record<
        string,
        unknown
      >;
    } finally {
      if (fakeSubtleDesc) {
        Object.defineProperty(Crypto.prototype, 'subtle', fakeSubtleDesc);
      }
      delete (globalThis.crypto as { subtle?: unknown }).subtle;
    }
  } else {
    v2Record = (await encryptSecretWithCompat('ClaveWebView99', 'AEV-WEBVIEW-KEY')) as unknown as Record<
      string,
      unknown
    >;
  }
  assert.ok(v2Record && v2Record.secret_key_version === 2);
  assert.equal(await decryptSecretWithCompat(v2Record, 'ClaveWebView99'), 'AEV-WEBVIEW-KEY');
  assert.equal(await decryptSecretWithCompat(v2Record, 'OtraClaveMala'), null);

  // 4. WebView Firestore long polling & persistence cascade (never setting mutually exclusive flags together)
  const firebaseCode = fs.readFileSync('src/lib/firebase.ts', 'utf8');
  assert.equal(firebaseCode.includes('experimentalForceLongPolling: true'), true);
  assert.equal(firebaseCode.includes('experimentalAutoDetectLongPolling: true'), true);
  assert.equal(firebaseCode.includes('inMemoryPersistence'), true);

  // 5. Client-side Firestore AI fallback, APK CORS origins, and cloud APK workflow
  const apiCode = fs.readFileSync('src/lib/api.ts', 'utf8');
  assert.equal(apiCode.includes('askHelpAssistantClientFallback'), true);
  assert.equal(apiCode.includes('appassets.androidplatform.net'), true);
  assert.equal(apiCode.includes('ais-pre-myc6no4m3f2fdl7kgh2yne'), false);

  const serverCode = fs.readFileSync('server.ts', 'utf8');
  assert.equal(serverCode.includes('appassets\\.androidplatform\\.net'), true);
  assert.equal(serverCode.includes("origin.startsWith('content://')"), true);

  assert.equal(fs.existsSync('.github/workflows/build-apk.yml'), true);
  const psScript = fs.readFileSync('scripts/build-android-apk.ps1', 'utf8');
  assert.equal(psScript.includes('google-services.json'), true);
  assert.equal(psScript.includes('showLocalNotification'), true);
  assert.equal(psScript.includes('@capacitor/push-notifications'), true);
});

test('Mandatory 6-digit user security PIN: PBKDF2 hash/verify, owner-only Firestore rule, blueprint, and in-memory App gate', async () => {
  const {
    isValidSixDigitPin,
    generatePinSaltHex,
    hashUserPinCompat,
    verifyUserPinCompat,
  } = await import('../src/lib/cryptoCompat.ts');

  assert.equal(isValidSixDigitPin('123456'), true);
  assert.equal(isValidSixDigitPin('000429'), true);
  assert.equal(isValidSixDigitPin('12345'), false);
  assert.equal(isValidSixDigitPin('12345a'), false);
  assert.equal(isValidSixDigitPin(''), false);

  const salt = generatePinSaltHex();
  assert.match(salt, /^[0-9a-f]{32}$/);
  const uid = 'uid_buyer_test_01';
  const hash = hashUserPinCompat('482910', salt, uid);
  assert.match(hash, /^[0-9a-f]{64}$/);

  assert.equal(verifyUserPinCompat('482910', salt, uid, hash), true);
  assert.equal(verifyUserPinCompat('482911', salt, uid, hash), false);
  assert.equal(verifyUserPinCompat('482910', salt, 'other_uid', hash), false);
  assert.equal(verifyUserPinCompat('482910', generatePinSaltHex(), uid, hash), false);

  const rules = fs.readFileSync('firestore.rules', 'utf8');
  const consoleTxt = fs.readFileSync('console.txt', 'utf8');
  assert.equal(consoleTxt, rules);
  assert.equal(rules.includes('function isValidUserPinDoc(data, uid)'), true);
  assert.equal(rules.includes('match /seguridad_pin_usuarios/{uid}'), true);
  assert.equal(rules.includes('allow get: if isOwner(uid) && isValidId(uid);'), true);
  assert.equal(rules.includes('allow list: if false;'), true);

  const blueprint = JSON.parse(fs.readFileSync('firebase-blueprint.json', 'utf8'));
  assert.equal(Boolean(blueprint.entities?.UserSecurityPin), true);
  assert.equal(Boolean(blueprint.firestore?.['/seguridad_pin_usuarios/{uid}']), true);

  const apiCode = fs.readFileSync('src/lib/api.ts', 'utf8');
  assert.equal(apiCode.includes('export async function checkUserPinConfigured'), true);
  assert.equal(apiCode.includes('export async function createOrUpdateUserPin'), true);
  assert.equal(apiCode.includes('export async function verifyUserPin'), true);

  const gateCode = fs.readFileSync('src/components/PinSecurityGate.tsx', 'utf8');
  assert.equal(gateCode.includes('Crea tu PIN de 6 dígitos'), true);
  assert.equal(gateCode.includes('Confirma tu PIN de 6 dígitos'), true);
  assert.equal(gateCode.includes('Ingresa tu PIN de seguridad'), true);
  assert.equal(gateCode.includes('MAX_FAILED_ATTEMPTS = 5'), true);

  const appCode = fs.readFileSync('src/App.tsx', 'utf8');
  assert.equal(appCode.includes('<PinSecurityGate'), true);
  assert.equal(appCode.includes('shouldRequirePinGate'), true);
  assert.equal(appCode.includes('localStorage.setItem(\'pinUnlocked'), false);
  assert.equal(appCode.includes('sessionStorage.setItem(\'pinUnlocked'), false);
});

test('Cloudflare Turnstile CAPTCHA (0x4AAAAAAG2iseUbkhi2g8ma) is mandatory on all login and registration forms and omitted on PIN gate', () => {
  const indexHtml = fs.readFileSync('index.html', 'utf8');
  assert.equal(
    indexHtml.includes('https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'),
    true
  );

  const envExample = fs.readFileSync('.env.example', 'utf8');
  assert.equal(envExample.includes('TURNSTILE_SECRET='), true);

  const turnstileComp = fs.readFileSync('src/components/TurnstileCaptcha.tsx', 'utf8');
  assert.equal(turnstileComp.includes("export const TURNSTILE_SITE_KEY = '0x4AAAAAAG2iseUbkhi2g8ma';"), true);

  const serverCode = fs.readFileSync('server.ts', 'utf8');
  const turnstileServerCode = fs.readFileSync('server/turnstile.ts', 'utf8');
  assert.equal(serverCode.includes("app.post('/api/security/verify-turnstile'"), true);
  assert.equal(
    serverCode.includes('verifyTurnstileSiteverifyToken') &&
      turnstileServerCode.includes('https://challenges.cloudflare.com/turnstile/v0/siteverify'),
    true
  );

  const apiCode = fs.readFileSync('src/lib/api.ts', 'utf8');
  assert.equal(apiCode.includes('export async function verifyTurnstileCaptcha'), true);

  const buyerAuth = fs.readFileSync('src/components/BuyerAuthAndKyc.tsx', 'utf8');
  assert.equal(buyerAuth.includes('action="buyer_login"'), true);
  assert.equal(buyerAuth.includes('action="signup_buyer"'), true);
  assert.equal(buyerAuth.includes("verifyTurnstileCaptcha(loginCaptchaToken, 'buyer_login')"), true);
  assert.equal(buyerAuth.includes('turnstileToken: regCaptchaToken'), true);

  const merchantAuth = fs.readFileSync('src/components/AuthPortal.tsx', 'utf8');
  assert.equal(merchantAuth.includes('action="merchant_login"'), true);
  assert.equal(merchantAuth.includes('action="signup_merchant"'), true);
  assert.equal(merchantAuth.includes("verifyTurnstileCaptcha(loginCaptchaToken, 'merchant_login')"), true);
  assert.equal(merchantAuth.includes('turnstileToken: regCaptchaToken'), true);

  const appCode = fs.readFileSync('src/App.tsx', 'utf8');
  assert.equal(appCode.includes('action="admin_login"'), true);
  assert.equal(appCode.includes("verifyTurnstileCaptcha(adminCaptchaToken, 'admin_login')"), true);

  const pinGateCode = fs.readFileSync('src/components/PinSecurityGate.tsx', 'utf8');
  assert.equal(pinGateCode.includes('TurnstileCaptcha'), false);
});

test('Buyers see unconditional Ver ubicación de la tienda Google Maps button regardless of store delivery config', () => {
  const marketCode = fs.readFileSync('src/components/BuyerMarketplace.tsx', 'utf8');
  assert.equal(marketCode.includes('Ver ubicación de la tienda'), true);
  assert.equal(marketCode.includes('https://www.google.com/maps/search/?api=1&query='), true);

  const publicCode = fs.readFileSync('src/components/PublicStorefront.tsx', 'utf8');
  assert.equal(publicCode.includes('Ver ubicación de la tienda'), true);
  assert.equal(publicCode.includes('https://www.google.com/maps/search/?api=1&query='), true);
});

test('Forgot PIN recovery flow supports 4-digit dual Numero/Correo PBKDF2 codes, Admin PIN section, and automatic chat close', async () => {
  const {
    isValidFourDigitCode,
    generatePinSaltHex,
    hashPinRecoveryCodeCompat,
    verifyPinRecoveryCodeCompat,
  } = await import('../src/lib/cryptoCompat.ts');

  assert.equal(isValidFourDigitCode('4829'), true);
  assert.equal(isValidFourDigitCode('0007'), true);
  assert.equal(isValidFourDigitCode('482'), false);
  assert.equal(isValidFourDigitCode('48291'), false);
  assert.equal(isValidFourDigitCode('48a9'), false);

  const salt = generatePinSaltHex();
  const reqId = 'pin_req_test_01';
  const numHash = hashPinRecoveryCodeCompat('4829', salt, reqId, 'numero');
  const mailHash = hashPinRecoveryCodeCompat('9104', salt, reqId, 'correo');
  assert.match(numHash, /^[0-9a-f]{64}$/);
  assert.match(mailHash, /^[0-9a-f]{64}$/);

  assert.equal(verifyPinRecoveryCodeCompat('4829', salt, reqId, 'numero', numHash), true);
  assert.equal(verifyPinRecoveryCodeCompat('9104', salt, reqId, 'correo', mailHash), true);
  assert.equal(verifyPinRecoveryCodeCompat('9104', salt, reqId, 'numero', numHash), false);
  assert.equal(verifyPinRecoveryCodeCompat('4829', salt, reqId, 'correo', mailHash), false);
  assert.equal(verifyPinRecoveryCodeCompat('4829', salt, 'other_req', 'numero', numHash), false);

  const rules = fs.readFileSync('firestore.rules', 'utf8');
  const consoleTxt = fs.readFileSync('console.txt', 'utf8');
  assert.equal(consoleTxt, rules);
  assert.equal(rules.includes('function isValidPinRecoveryRequest(data)'), true);
  assert.equal(rules.includes('function isValidPinRecoveryMessage(data, requestId)'), true);
  assert.equal(rules.includes('match /seguridad_pin_recuperacion/{requestId}'), true);
  assert.equal(rules.includes("incoming().estado == 'verificado_cerrado'"), true);

  const blueprint = JSON.parse(fs.readFileSync('firebase-blueprint.json', 'utf8'));
  assert.equal(Boolean(blueprint.entities?.PinRecoveryRequest), true);
  assert.equal(Boolean(blueprint.entities?.PinRecoveryMessage), true);
  assert.equal(Boolean(blueprint.firestore?.['/seguridad_pin_recuperacion/{requestId}']), true);
  assert.equal(
    Boolean(blueprint.firestore?.['/seguridad_pin_recuperacion/{requestId}/mensajes/{msgId}']),
    true
  );

  const gateCode = fs.readFileSync('src/components/PinSecurityGate.tsx', 'utf8');
  assert.equal(gateCode.includes('Olvidé mi PIN'), true);

  const modalCode = fs.readFileSync('src/components/PinRecoveryChatModal.tsx', 'utf8');
  assert.equal(
    modalCode.includes(
      'Por favor se está enviando un correo a su número de WhatsApp y correo electrónico, por favor ponga los códigos a continuación aquí por separado:'
    ),
    true
  );
  assert.equal(modalCode.includes('Numero'), true);
  assert.equal(modalCode.includes('Correo'), true);
  assert.equal(modalCode.includes('verifyPinRecoveryCodesAndClose'), true);

  const adminCode = fs.readFileSync('src/components/AdminConsole.tsx', 'utf8');
  assert.equal(adminCode.includes("id: 'pin', label: '16. PIN'"), true);
  assert.equal(adminCode.includes('adminSetPinRecoveryCodes'), true);
  assert.equal(adminCode.includes("showHiddenPinCodes ? 'text' : 'password'"), true);
  assert.equal(adminCode.includes('id="admin-pin-numero"'), true);
  assert.equal(adminCode.includes('id="admin-pin-correo"'), true);

  const appCode = fs.readFileSync('src/App.tsx', 'utf8');
  assert.equal(appCode.includes('<PinRecoveryChatModal'), true);
  assert.equal(appCode.includes("status: 'needs_setup'"), true);
});

test('15-second offline detection reveals red sad-A OfflineOverlay and resets on reconnect', async () => {
  const {
    OFFLINE_OVERLAY_DELAY_MS,
    computeOfflineTransition,
    isOfflineThresholdReached,
  } = await import('../src/lib/networkStatus.ts');

  assert.equal(OFFLINE_OVERLAY_DELAY_MS, 15_000);
  assert.equal(isOfflineThresholdReached(null, 20_000), false);
  assert.equal(isOfflineThresholdReached(1_000, 15_999), false);
  assert.equal(isOfflineThresholdReached(1_000, 16_000), true);

  let state = { offlineSinceMs: null as number | null, showOfflineOverlay: false };
  // Drops offline at t=1000 -> starts timer, overlay stays hidden
  state = computeOfflineTransition(state, false, 1_000);
  assert.equal(state.offlineSinceMs, 1_000);
  assert.equal(state.showOfflineOverlay, false);

  // At t=15999 (14.999s) -> still hidden
  state = computeOfflineTransition(state, false, 15_999);
  assert.equal(state.showOfflineOverlay, false);

  // Reconnects before 15s -> resets completely
  const recoveredEarly = computeOfflineTransition(state, true, 12_000);
  assert.equal(recoveredEarly.offlineSinceMs, null);
  assert.equal(recoveredEarly.showOfflineOverlay, false);

  // Reaches full 15s offline at t=16000 -> shows overlay
  state = computeOfflineTransition(state, false, 16_000);
  assert.equal(state.showOfflineOverlay, true);

  // Regains internet later -> closes overlay immediately
  state = computeOfflineTransition(state, true, 25_000);
  assert.equal(state.offlineSinceMs, null);
  assert.equal(state.showOfflineOverlay, false);

  const overlayCode = fs.readFileSync('src/components/OfflineOverlay.tsx', 'utf8');
  assert.equal(overlayCode.includes('bg-[#D90036]'), true);
  assert.equal(overlayCode.includes('Por favor reconéctate a internet'), true);
  assert.equal(overlayCode.includes('M 76 190 Q 108 162 140 190'), true);
  assert.equal(overlayCode.includes('data-testid="offline-overlay"'), true);

  const appCode = fs.readFileSync('src/App.tsx', 'utf8');
  assert.equal(appCode.includes('useDelayedOfflineStatus'), false);
  assert.equal(appCode.includes('<OfflineOverlay'), false);
});

test('Mobile viewport prevents horizontal overflow white gutter and compact header fits 360px screens', () => {
  const html = fs.readFileSync('index.html', 'utf8');
  assert.equal(html.includes('minimum-scale=1.0'), true);
  assert.equal(html.includes('overflow-x-clip'), true);

  const css = fs.readFileSync('src/index.css', 'utf8');
  assert.equal(css.includes('overflow-x: clip'), true);

  const market = fs.readFileSync('src/components/BuyerMarketplace.tsx', 'utf8');
  assert.equal(market.includes('min-h-screen w-full max-w-full overflow-x-clip'), true);
  assert.equal(market.includes('flex items-center gap-2 sm:gap-2.5 min-w-0 flex-1'), true);
});

test('Pre-price package profit calculator adds seller margin plus fixed 20% store commission', async () => {
  const { STORE_COMMISSION_PERCENT, calculateSuggestedProductPrice } = await import(
    '../src/lib/commission.ts'
  );
  assert.equal(STORE_COMMISSION_PERCENT, 20);

  const res = calculateSuggestedProductPrice({
    packageCost: 100,
    packageUnits: 10,
    profitPercent: 20,
  });
  assert.equal(res.unitCost, 10);
  assert.equal(res.profitPercent, 20);
  assert.equal(res.storeCommissionPercent, 20);
  assert.equal(res.totalAddedPercent, 40);
  assert.equal(res.suggestedPrice, 14);

  const studio = fs.readFileSync('src/components/ProductStudio.tsx', 'utf8');
  assert.equal(studio.includes('id="prod-pkg-cost"'), true);
  assert.equal(studio.includes('id="prod-profit-pct"'), true);
  assert.equal(studio.includes('id="edit-pkg-cost"'), true);
  assert.equal(studio.includes('id="edit-profit-pct"'), true);
  assert.equal(studio.includes('calculateSuggestedProductPrice'), true);
});

test('Brand AlExpressLogoMark notifications, keyboard viewport shift, Gemini product review fallback, seller 3-strike tickets, and admin broadcast work together', () => {
  const notifPanel = fs.readFileSync('src/components/NotificationsPanel.tsx', 'utf8');
  assert.equal(notifPanel.includes('<AlExpressLogoMark'), true);

  const buyerMarket = fs.readFileSync('src/components/BuyerMarketplace.tsx', 'utf8');
  assert.equal(buyerMarket.includes('<AlExpressLogoMark'), true);
  assert.equal(buyerMarket.includes('Strikes: {'), true);

  const publicStore = fs.readFileSync('src/components/PublicStorefront.tsx', 'utf8');
  assert.equal(publicStore.includes('Strikes: {store.strikes ?? 0}/3'), true);

  const adminConsole = fs.readFileSync('src/components/AdminConsole.tsx', 'utf8');
  assert.equal(adminConsole.includes('adminAddMerchantStrike'), true);
  assert.equal(adminConsole.includes('adminResetMerchantStrikes'), true);
  assert.equal(adminConsole.includes('+1 Strike'), true);
  assert.equal(adminConsole.includes('<AlExpressLogoMark'), true);

  const merchantDash = fs.readFileSync('src/components/MerchantDashboard.tsx', 'utf8');
  assert.equal(merchantDash.includes('isSuspendedOrMaxStrikes'), true);
  assert.equal(merchantDash.includes('createSupportTicket'), true);
  assert.equal(merchantDash.includes('Enviar ticket a soporte humano'), true);
  assert.equal(merchantDash.includes('<AlExpressLogoMark'), true);

  const appCode = fs.readFileSync('src/App.tsx', 'utf8');
  assert.equal(appCode.includes('useKeyboardViewportAdapter'), true);
  assert.equal(appCode.includes('<AlExpressLogoMark'), true);

  const html = fs.readFileSync('index.html', 'utf8');
  assert.equal(html.includes('interactive-widget=resizes-content'), true);

  const css = fs.readFileSync('src/index.css', 'utf8');
  assert.equal(css.includes('html.aev-keyboard-open'), true);
  assert.equal(css.includes('--aev-keyboard-inset'), true);

  const keyboardAdapter = fs.readFileSync('src/lib/keyboardViewport.ts', 'utf8');
  assert.equal(keyboardAdapter.includes('window.visualViewport'), true);
  assert.equal(keyboardAdapter.includes('scrollFocusedFieldAfterKeyboardResize'), true);
  assert.equal(keyboardAdapter.includes('[120, 320, 560]'), true);
  assert.equal(keyboardAdapter.includes("behavior: 'auto'"), true);

  const apiCode = fs.readFileSync('src/lib/api.ts', 'utf8');
  assert.equal(apiCode.includes('ADMIN_BROADCAST'), true);
  assert.equal(apiCode.includes('notifyAdminsBroadcast'), true);
  assert.equal(apiCode.includes('adminAddMerchantStrike'), true);
  assert.equal(apiCode.includes('moderateProductContent'), true);

  const serverCode = fs.readFileSync('server.ts', 'utf8');
  const modEngineCode = fs.readFileSync('server/moderationEngine.ts', 'utf8');
  assert.equal(serverCode.includes('ai.interactions.create'), true);
  assert.equal(serverCode.includes('moderationCoordinator.moderateProduct'), true);
  assert.equal(modEngineCode.includes("decision: 'pending_review'"), true);

  const rules = fs.readFileSync('firestore.rules', 'utf8');
  assert.equal(rules.includes('strikes'), true);
  assert.equal(rules.includes('ADMIN_BROADCAST'), true);
});

test('Store fuzzy search, Venezuela open/closed schedule, bulk discount pricing, active strike expiration, raffles, global banner, and IP blocking work together', async () => {
  const {
    scoreStoreSearchMatch,
    isStoreOpenNow,
    calculateCartItemEffectivePricing,
    isStrikeEntryActive,
    countActiveMerchantStrikes,
  } = await import('../src/lib/commission.ts');

  // 1) Typo-tolerant store search
  const storeSample = {
    storeName: 'Bodegón La Esquina',
    slug: 'bodegon-la-esquina',
    address: 'Av. Bolívar, Valencia',
    description: 'Víveres y charcutería',
  };
  const exactRes = scoreStoreSearchMatch(storeSample, 'bodegon la esquina');
  assert.equal(exactRes.fuzzyMatch, false);
  assert.ok(exactRes.score >= 200);

  const typoRes = scoreStoreSearchMatch(storeSample, 'bodegn eskna');
  assert.equal(typoRes.fuzzyMatch, true);
  assert.ok(typoRes.score > 0);

  const noMatch = scoreStoreSearchMatch(storeSample, 'ferreteria zulia');
  assert.equal(noMatch.score, 0);

  // 2) Store schedule (UTC-4 Venezuela clock)
  const monday10amVe = new Date('2026-06-15T14:00:00Z'); // Monday 10:00 AM VET
  const monday11pmVe = new Date('2026-06-16T03:00:00Z'); // Monday 23:00 VET
  const sundayNoonVe = new Date('2026-06-14T16:00:00Z'); // Sunday 12:00 VET
  const schedule = [
    { day: 'Lun' as const, open: true, from: '08:00', to: '20:00' },
    { day: 'Dom' as const, open: false, from: '08:00', to: '14:00' },
  ];
  assert.equal(isStoreOpenNow(schedule, monday10amVe).isOpen, true);
  assert.equal(isStoreOpenNow(schedule, monday11pmVe).isOpen, false);
  assert.equal(isStoreOpenNow(schedule, sundayNoonVe).isOpen, false);

  const overnightSchedule = [{ day: 'Lun' as const, open: true, from: '20:00', to: '04:00' }];
  assert.equal(isStoreOpenNow(overnightSchedule, monday11pmVe).isOpen, true);

  // 3) Bulk quantity pricing
  const belowMin = calculateCartItemEffectivePricing({
    unitPriceUsd: 10,
    quantity: 4,
    bulkDiscountMinQty: 5,
    bulkDiscountPercent: 20,
  });
  assert.equal(belowMin.discountAppliedPercent, 0);
  assert.equal(belowMin.lineSubtotalUsd, 40);
  assert.equal(belowMin.savedUsd, 0);

  const qualified = calculateCartItemEffectivePricing({
    unitPriceUsd: 10,
    quantity: 5,
    bulkDiscountMinQty: 5,
    bulkDiscountPercent: 20,
  });
  assert.equal(qualified.discountAppliedPercent, 20);
  assert.equal(qualified.effectiveUnitPriceUsd, 8);
  assert.equal(qualified.lineSubtotalUsd, 40);
  assert.equal(qualified.savedUsd, 10);

  // 4) Strike history expiration & active count
  const refMs = Date.parse('2026-08-01T12:00:00Z');
  const history = [
    {
      strikeNumber: 1,
      reason: 'Demora',
      adminUid: 'a1',
      adminName: 'Admin',
      createdAt: '2026-05-01T12:00:00Z',
      expiresAt: '2026-07-01T12:00:00Z', // expired before Aug 1
    },
    {
      strikeNumber: 2,
      reason: 'Falta de stock',
      adminUid: 'a1',
      adminName: 'Admin',
      createdAt: '2026-07-15T12:00:00Z',
      expiresAt: '2026-09-15T12:00:00Z', // active
    },
    {
      strikeNumber: 3,
      reason: 'Limpiado',
      adminUid: 'a1',
      adminName: 'Admin',
      createdAt: '2026-07-20T12:00:00Z',
      expired: true,
      clearedByName: 'Admin',
      clearedAt: '2026-07-22T12:00:00Z',
    },
  ];
  assert.equal(isStrikeEntryActive(history[0], refMs), false);
  assert.equal(isStrikeEntryActive(history[1], refMs), true);
  assert.equal(isStrikeEntryActive(history[2], refMs), false);
  assert.equal(countActiveMerchantStrikes(history, 3, refMs), 1);

  // 5) Feature contracts across codebase (raffles removed)
  const rulesCode = fs.readFileSync('firestore.rules', 'utf8');
  for (const col of [
    'favoritos_compradores',
    'ips_bloqueadas',
    'alertas_antifraude',
  ]) {
    assert.equal(rulesCode.includes(col), true, `firestore.rules missing ${col}`);
  }
  assert.equal(rulesCode.includes('match /rifas_alexpress'), false);
  assert.equal(rulesCode.includes('match /participaciones'), false);
  assert.equal(rulesCode.includes('total_numeros >= 50'), false);

  const apiCode = fs.readFileSync('src/lib/api.ts', 'utf8');
  for (const fn of [
    'bulkUpdateMerchantProducts',
    'adminBlockIp',
    'adminUnblockIp',
    'adminSaveGlobalBanner',
    'reportPinFailure',
    'adminResolveAntifraudAlert',
  ]) {
    assert.equal(apiCode.includes(fn), true, `api.ts missing ${fn}`);
  }
  for (const removedFn of [
    'createMerchantRaffle',
    'participateInRaffle',
    'drawMerchantRaffleWinner',
  ]) {
    assert.equal(apiCode.includes(removedFn), false, `api.ts still has ${removedFn}`);
  }

  const adminCode = fs.readFileSync('src/components/AdminConsole.tsx', 'utf8');
  assert.equal(adminCode.includes('Bloquear IP'), true);
  assert.equal(adminCode.includes('Desbloquear IP'), true);
  assert.equal(adminCode.includes('adminCleanupExpiredMerchantStrikes'), true);
  assert.equal(adminCode.includes('adminSaveGlobalBanner'), true);

  const appCode = fs.readFileSync('src/App.tsx', 'utf8');
  assert.equal(appCode.includes('subscribeIpBlockStatus'), true);
  assert.equal(appCode.includes('subscribeGlobalBanner'), true);
  assert.equal(appCode.includes('Acceso restringido · IP bloqueada'), true);
});

test('Signed-in buyers and sellers can change both password and 6-digit security PIN cleanly', () => {
  const apiCode = fs.readFileSync('src/lib/api.ts', 'utf8');
  assert.equal(apiCode.includes('export async function changePassword'), true);
  assert.equal(apiCode.includes('if (merchantSnap?.exists())'), true);
  assert.equal(apiCode.includes('export async function changeUserSecurityPin'), true);
  assert.equal(apiCode.includes('const ok = await verifyUserPin(payload.currentPin);'), true);
  assert.equal(apiCode.includes('await createOrUpdateUserPin(payload.newPin);'), true);

  const secPanel = fs.readFileSync('src/components/AccountSecurityPanel.tsx', 'utf8');
  assert.equal(secPanel.includes('Cambiar contraseña'), true);
  assert.equal(secPanel.includes('Cambiar PIN de seguridad (6 dígitos)'), true);
  assert.equal(secPanel.includes('changePassword'), true);
  assert.equal(secPanel.includes('changeUserSecurityPin'), true);

  const buyerCode = fs.readFileSync('src/components/BuyerMarketplace.tsx', 'utf8');
  assert.equal(buyerCode.includes('<AccountSecurityPanel roleLabel="comprador"'), true);

  const settingsCode = fs.readFileSync('src/components/SettingsView.tsx', 'utf8');
  assert.equal(settingsCode.includes('<AccountSecurityPanel roleLabel="comercio"'), true);
});

test('Guest session ("Iniciar sesión como invitado") enables full marketplace search/stores with simulated purchases and reviews only', () => {
  const buyerAuthCode = fs.readFileSync('src/components/BuyerAuthAndKyc.tsx', 'utf8');
  assert.equal(buyerAuthCode.includes('onEnterAsGuest'), true);
  assert.equal(buyerAuthCode.includes('Iniciar sesión como invitado'), true);

  const appCode = fs.readFileSync('src/App.tsx', 'utf8');
  assert.equal(appCode.includes('guestBuyerActive'), true);
  assert.equal(appCode.includes('guestBuyerAccount'), true);
  assert.equal(appCode.includes('onEnterAsGuest={() => setGuestBuyerActive(true)}'), true);
  assert.equal(appCode.includes('onExitGuest={() => setGuestBuyerActive(false)}'), true);
  assert.equal(
    appCode.includes("userCtx?.buyer && userCtx.buyer.kycStatus === 'approved' ? userCtx.buyer : null"),
    true
  );

  const chatCode = fs.readFileSync('src/components/StoreChatModal.tsx', 'utf8');
  assert.equal(chatCode.includes('isGuest?: boolean'), true);
  assert.equal(chatCode.includes('if (isGuest)'), true);
  assert.equal(chatCode.includes('aev_guest_chat_'), true);

  const marketCode = fs.readFileSync('src/components/BuyerMarketplace.tsx', 'utf8');
  assert.equal(marketCode.includes('isGuest?: boolean'), true);
  assert.equal(marketCode.includes('onExitGuest?: () => void'), true);
  assert.equal(marketCode.includes('GUEST_ORDERS_KEY'), true);
  assert.equal(marketCode.includes('GUEST_REVIEWS_KEY'), true);
  assert.equal(marketCode.includes('handleSimulateOrderDelivery'), true);
  assert.equal(marketCode.includes('Simular entrega'), true);
  assert.equal(marketCode.includes('Publicar reseña simulada'), true);
  assert.equal(marketCode.includes('Simular Pago Móvil y compra'), true);
  assert.equal(marketCode.includes('Simular Transferencia y compra'), true);
  assert.equal(marketCode.includes('Simular Fiado (Modo invitado)'), true);
});

test('Local AI flags unmatched queries for cloud LLM escalation and covers core marketplace questions locally', async () => {
  const { generateLocalAiResult } = await import('../src/lib/localAiEngine.ts');
  const grounded = {
    summaryText: '',
    stats: {
      connected: true,
      databaseId: 'ai-studio-alexpressve-f7494794-9142-4f1d-b2fa-6e8143272702',
      storesCount: 2,
      productsCount: 0,
      categoriesCount: 1,
      exchangeRateUsd: 940.77,
      userOrdersCount: 0,
      despensaCount: 0,
      ticketsCount: 0,
      adminQueueCount: 0,
    },
    structured: {
      exchangeRate: { rate: 940.77, source: 'BCV' },
      payment: {
        pagoMovilBank: 'Banco de Venezuela',
        pagoMovilPhone: '0412-0000000',
        pagoMovilDoc: 'J-12345678-9',
        transferenciaBank: '',
        transferenciaAccount: '',
        transferenciaHolder: '',
      },
      categories: ['Alimentos'],
      stores: [
        { name: 'Bodega Central', verified: true, deliveryEnabled: true, deliveryMode: 'flat', rating: 4.5, reviewsCount: 3, address: 'Centro' },
        { name: 'Mini Sol', verified: false, deliveryEnabled: false, deliveryMode: 'disabled', rating: 0, reviewsCount: 0, address: '' },
      ],
      products: [],
      productStatusCounts: { approvedInStock: 0, pendingApproval: 0, outOfStock: 0, totalRaw: 0 },
      buyerProfile: null,
      merchantProfile: null,
      userOrders: [],
      despensaSales: [],
      tickets: [],
      refunds: [],
      unreadNotifications: 0,
      adminQueues: null,
      adminMetrics: null,
    },
  };

  const ask = (message: string) =>
    generateLocalAiResult({
      message,
      history: [],
      grounded,
      isAdminUser: false,
      databaseId: grounded.stats.databaseId,
    });

  // Core feature intents should match locally (raffles removed)
  assert.equal(ask('como compro en la app?').matchedIntent, true);
  assert.equal(ask('que hace el modo invitado?').matchedIntent, true);
  assert.equal(ask('como funcionan las rifas?').matchedIntent, false);
  assert.equal(ask('cuantos strikes suspenden al vendedor?').matchedIntent, true);
  assert.equal(ask('como cambio mi contraseña y PIN?').matchedIntent, true);
  assert.equal(ask('necesito soporte humano').matchedIntent, true);

  // Unmatched open-ended query should flag matchedIntent: false for server LLM escalation
  const openRes = ask('cuentame un chiste sobre arepas');
  assert.equal(openRes.matchedIntent, false);
  assert.equal(openRes.reply.includes('Como asistente conectado solo a Firestore'), false);

  const serverCode = fs.readFileSync('server.ts', 'utf8');
  assert.equal(serverCode.includes('runLocalAiHelpQueryResult'), true);
  assert.equal(serverCode.includes('localUnmatchedFallbackReply'), true);
  assert.equal(serverCode.includes("op: 'EQUAL'"), true);
});

test('RedTeam security hardening invariants across Firestore rules, Storage rules, backend API, client, and Electron', () => {
  const rules = fs.readFileSync('firestore.rules', 'utf8');
  const consoleTxt = fs.readFileSync('console.txt', 'utf8');
  const storageRules = fs.readFileSync('storage.rules', 'utf8');
  const firebaseJson = fs.readFileSync('firebase.json', 'utf8');
  const serverCode = fs.readFileSync('server.ts', 'utf8');
  const apiCode = fs.readFileSync('src/lib/api.ts', 'utf8');
  const firebaseTs = fs.readFileSync('src/lib/firebase.ts', 'utf8');
  const electronMain = fs.readFileSync('electron/main.cjs', 'utf8');
  const termsCode = fs.readFileSync('src/components/TermsModal.tsx', 'utf8');
  const helpCode = fs.readFileSync('src/components/HelpAssistant.tsx', 'utf8');

  // 1) console.txt byte-for-byte sync & firebase.json storage rules registration
  assert.equal(consoleTxt, rules);
  assert.equal(firebaseJson.includes('"storage"'), true);
  assert.equal(firebaseJson.includes('"rules": "storage.rules"'), true);

  // 2) Storage rules block SVG XSS and enforce valid filenames & immutability
  assert.equal(storageRules.includes('isValidFileName'), true);
  assert.equal(storageRules.includes('image/svg+xml'), false);
  assert.equal(storageRules.includes('allow update, delete: if false;'), true);

  // 3) No es_administrador legacy admin elevation anywhere in rules or server
  const isAdminBlock = rules.match(/function isAdmin\(\)[\s\S]*?\}/)?.[0] || '';
  assert.ok(isAdminBlock.length > 0);
  assert.equal(isAdminBlock.includes('comercios_alexpress'), false);
  assert.equal(isAdminBlock.includes('es_administrador'), false);
  assert.equal(
    rules.includes("(!('es_administrador' in data) || data.es_administrador == false)"),
    true
  );
  const serverAdminFn = serverCode.match(/async function verifyMerchantIsAdminFromToken[\s\S]*?function isPrivateIp/)?.[0] || '';
  assert.ok(serverAdminFn.length > 0);
  assert.equal(serverAdminFn.includes('es_administrador?.booleanValue === true'), false);

  // 4) Strict seller payout lock & Admin-gated release across rules, api, and copy
  assert.equal(rules.includes("'estado', 'evidencia_entrega_url', 'evidencia_entrega_tipo'"), true);
  assert.equal(rules.includes("existing().estado == 'En camino'"), true);
  assert.equal(rules.includes('allow create: if false;'), true);
  assert.equal(apiCode.includes("updates.estado_liquidacion = 'Disponible para transferencia'"), false);
  assert.equal(termsCode.includes('Administración</strong> revisa y aprueba la evidencia'), true);
  assert.equal(helpCode.includes('Administración revisa y aprueba la evidencia'), true);

  // 5) Privacy isolation: legacy raffle collections protected by default deny, Zero-PII IP blocklist, redacted error logs
  assert.equal(rules.includes('match /rifas_alexpress'), false);
  assert.equal(rules.includes('match /pagos_privados'), false);
  assert.equal(rules.includes('match /participaciones'), false);
  assert.equal(rules.includes('match /sorteo_compromisos'), false);
  assert.equal(apiCode.includes('RAFFLE_PRIVATE_PAYMENTS'), false);
  const ipBlockSection = rules.match(/match \/seguridad_ips_bloqueadas\/\{ipId\}[\s\S]*?match \/alertas_antifraude/)?.[0] || '';
  assert.equal(ipBlockSection.includes('target_uid'), false);
  assert.equal(ipBlockSection.includes('target_email'), false);
  assert.equal(ipBlockSection.includes('target_nombre'), false);
  assert.equal(firebaseTs.includes('photoUrl: provider.photoURL'), false);
  assert.equal(firebaseTs.includes('email: auth.currentUser?.email'), false);

  // 6) Server hardening: headers, trust proxy, CORS, Turnstile fail-closed, DNS-pinned SSRF, rawBody HMAC, rate limits
  assert.equal(serverCode.includes("app.disable('x-powered-by')"), true);
  assert.equal(serverCode.includes("app.set('trust proxy', 1)"), true);
  assert.equal(serverCode.includes("res.setHeader('X-Content-Type-Options', 'nosniff')"), true);
  assert.equal(serverCode.includes("res.setHeader('Content-Security-Policy', 'sandbox')"), true);
  assert.equal(serverCode.includes("origin && origin !== 'null'"), true);
  assert.equal(serverCode.includes("mode: 'dev_challenge_without_secret'"), false);
  assert.equal(serverCode.includes('verifyTurnstileSiteverifyToken'), true);
  assert.equal(serverCode.includes("process.env.NODE_ENV === 'production'"), true);
  assert.equal(serverCode.includes('async function safeFetchExternal('), true);
  assert.equal(serverCode.includes('async function resolveAndPinExternalUrl('), true);
  assert.equal(serverCode.includes('function pinnedHttpRequest('), true);
  assert.equal(serverCode.includes('rawBody'), true);
  assert.equal(serverCode.includes('Math.max(1, Math.min(4,'), true);
  assert.equal(serverCode.includes("checkSimpleRateLimit('turnstile'"), true);
  assert.equal(serverCode.includes("checkSimpleRateLimit('register-buyer'"), true);
  assert.equal(serverCode.includes("checkSimpleRateLimit('register-merchant'"), true);
  assert.equal(serverCode.includes("checkSimpleRateLimit('image-proxy'"), true);
  assert.equal(serverCode.includes("checkSimpleRateLimit('exchange-rate'"), true);
  assert.equal(serverCode.includes('authoritativeSubtotals'), true);
  assert.equal(serverCode.includes('calculateStoreDeliveryFee'), true);
  assert.equal(apiCode.includes('isStaticNoBackendHost() && e?.isBackendOffline'), false);

  // 7) Electron origin, canonical file:// & navigation locking
  assert.equal(electronMain.includes('function isAllowedRemoteUrl('), true);
  assert.equal(electronMain.includes('function isTrustedFileUrl('), true);
  assert.equal(electronMain.includes('PACKAGED_INDEX_PATH'), true);
  assert.equal(electronMain.includes('function isTrustedSenderUrl('), true);
  assert.equal(electronMain.includes("win.webContents.on('will-navigate'"), true);
  assert.equal(electronMain.includes('if (!isTrustedSenderUrl(senderUrl))'), true);

  // 8) Second-pass audit checks: no redirect SSRF in moderation fetch & no client es_administrador elevation
  assert.equal(serverCode.includes('const { resp: upstream } = await safeFetchExternal(externalUrl'), true);
  assert.equal(apiCode.includes('isAdmin: Boolean(data.es_administrador)'), false);
  assert.equal(apiCode.includes('let isAdmin = isBootstrap || Boolean(merchant?.isAdmin)'), false);
  const appCode = fs.readFileSync('src/App.tsx', 'utf8');
  assert.equal(appCode.includes('authenticatedMerchant.isAdmin'), false);
});

test('Phase 2 hardening: unified admin claims, raffles fully removed, backend-only order writes, and Storage MIME coherence', async () => {
  // 1) Unit test: isAdminClaimOrBootstrap strictly enforces UID-bound official super admins (no emailVerified needed) and emailVerified for regular admins
  const { isAdminClaimOrBootstrap } = await import('../server/firebaseAdmin.ts');
  const testEnv = { SUPER_ADMIN_UID_CARLOS: 'uid_carlos_dom_1' };
  assert.equal(isAdminClaimOrBootstrap({ admin: true }, testEnv), false);
  assert.equal(isAdminClaimOrBootstrap({ admin: true, emailVerified: false }, testEnv), false);
  assert.equal(isAdminClaimOrBootstrap({ admin: true, emailVerified: true }, testEnv), true);
  assert.equal(isAdminClaimOrBootstrap({ admin: false, email: 'user@example.com', emailVerified: true }, testEnv), false);
  assert.equal(isAdminClaimOrBootstrap({ admin: 'true', emailVerified: true }, testEnv), false);
  // Email alone without configured/matching UID MUST fail closed even when emailVerified=true
  assert.equal(isAdminClaimOrBootstrap({ email: 'carlosescalonash@gmail.com', emailVerified: true }, {}), false);
  assert.equal(isAdminClaimOrBootstrap({ uid: 'wrong_uid', email: 'carlosescalonash@gmail.com', emailVerified: true }, testEnv), false);
  // Exact permanent UID + exact email succeeds regardless of emailVerified
  assert.equal(isAdminClaimOrBootstrap({ uid: 'uid_carlos_dom_1', email: 'carlosescalonash@gmail.com', emailVerified: false }, testEnv), true);
  assert.equal(isAdminClaimOrBootstrap({ uid: 'uid_carlos_dom_1', email: 'CARLOSESCALONASH@GMAIL.COM', emailVerified: true }, testEnv), true);

  // 2) Static contract: Firestore & Storage share unified Custom Claim isAdmin()
  const rules = fs.readFileSync('firestore.rules', 'utf8');
  const storageRules = fs.readFileSync('storage.rules', 'utf8');
  const secRoutes = fs.readFileSync('server/securityRoutes.ts', 'utf8');
  const electronMain = fs.readFileSync('electron/main.cjs', 'utf8');

  assert.equal(rules.includes("request.auth.token.get('admin', false) == true"), true);
  assert.equal(rules.includes('match /idempotencias_checkout/{idemId}'), true);
  assert.equal(storageRules.includes("request.auth.token.get('admin', false) == true"), true);
  assert.equal(storageRules.includes('function isSafeRasterImage(fileName)'), true);
  assert.equal(storageRules.includes('function isSafeDocumentOrImage(fileName)'), true);
  assert.equal(storageRules.includes('function isSafeVideo(fileName)'), true);
  assert.equal(storageRules.includes('function isSafePlainText(fileName)'), true);

  // 3) Backend-only order/payment routes preserved; all raffle routes removed
  assert.equal(secRoutes.includes('/api/raffles'), false);
  assert.equal(secRoutes.includes('audit_logs'), true);
  assert.equal(secRoutes.includes("'/api/orders/create'"), true);
  assert.equal(secRoutes.includes("'/api/orders/fiado/create'"), true);
  assert.equal(secRoutes.includes("'/api/admin/orders/review-payment'"), true);

  // 5) Electron rejects remote hostname in file:// URLs
  assert.equal(electronMain.includes("parsed.protocol !== 'file:' || parsed.hostname"), true);

  // 6) Emulator suites & admin claims script exist
  assert.equal(fs.existsSync('scripts/sync-admin-claims.mjs'), true);
  assert.equal(fs.existsSync('tests/firebase-emulator/firestore.rules.test.ts'), true);
  assert.equal(fs.existsSync('tests/firebase-emulator/storage.rules.test.ts'), true);
});


