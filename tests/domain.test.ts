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
  isValidSubOrderTransition,
  normalizeBuyerIdentifier,
  normalizePhoneVEInput,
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

  // Seller cannot approve payments or confirm buyer delivery
  assert.equal(isValidSubOrderTransition('Pago en verificación', 'Pago aprobado', 'seller'), false);
  assert.equal(isValidSubOrderTransition('Entregado', 'Recepción confirmada', 'seller'), false);
  assert.equal(isValidSubOrderTransition('Pago aprobado', 'Pedido recibido por la tienda', 'seller'), true);
  assert.equal(isValidSubOrderTransition('Pedido recibido por la tienda', 'Preparando pedido', 'seller'), true);

  // Buyer can confirm delivery only after Entregado
  assert.equal(isValidSubOrderTransition('En camino', 'Recepción confirmada', 'buyer'), false);
  assert.equal(isValidSubOrderTransition('Entregado', 'Recepción confirmada', 'buyer'), true);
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

test('Firestore security regression: buyers cannot edit product inventory and refunds must match a cancelled sub-order', () => {
  const rules = fs.readFileSync('firestore.rules', 'utf8');
  const productStart = rules.indexOf('match /productos_alexpress/{productId}');
  const refundStart = rules.indexOf('match /reembolsos_alexpress/{refundId}');
  assert.notEqual(productStart, -1, 'Product security rules must exist');
  assert.notEqual(refundStart, -1, 'Refund security rules must exist');

  const productBlock = rules.slice(productStart, rules.indexOf('    // 5. Master Purchases', productStart));
  assert.equal(productBlock.includes('compradores_alexpress'), false, 'Buyers must not write product stock or sales aggregates');

  const refundBlock = rules.slice(refundStart, rules.indexOf('    // 9. Verified Reviews', refundStart));
  assert.match(refundBlock, /incoming\(\)\.subpedido_id is string/);
  assert.match(refundBlock, /subpedidos_alexpress/);
  assert.match(refundBlock, /estado == 'Cancelado'/);
  assert.match(refundBlock, /estado == 'Rechazado por tienda'/);

  const chatStart = rules.indexOf('match /soporte_chats/{chatId}');
  const ticketStart = rules.indexOf('match /tickets_soporte/{ticketId}');
  assert.notEqual(chatStart, -1, 'Support chat rules must exist');
  assert.notEqual(ticketStart, -1, 'Support ticket rules must exist');
  const chatBlock = rules.slice(chatStart, ticketStart);
  assert.match(chatBlock, /affectedKeys\(\)\.hasOnly/);
  assert.match(chatBlock, /soporte_chats\/\$\(chatId\)/);
  assert.match(chatBlock, /incoming\(\)\.owner_uid/);
  const ticketBlock = rules.slice(ticketStart, rules.indexOf('    // 15. AI Questions Log', ticketStart));
  assert.match(ticketBlock, /tickets_soporte\/\$\(ticketId\)/);
  assert.match(ticketBlock, /incoming\(\)\.owner_uid/);
});

test('Firebase deployment config includes the Storage rules file', () => {
  const config = JSON.parse(fs.readFileSync('firebase.json', 'utf8')) as {
    storage?: { rules?: string };
  };
  assert.equal(config.storage?.rules, 'storage.rules');
  assert.equal(fs.existsSync(config.storage?.rules || ''), true);
});
