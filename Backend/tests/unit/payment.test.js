/**
 * Unit tests — payment.service.js
 *
 * Covers Architecture.md §40 ("payment service", "Failure Tests: payment
 * failure") and the royalty arithmetic the PRD defines.
 */

'use strict';

require('../helpers/env');

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  ROYALTY_PERCENT,
  calculateRoyalty,
  createPaymentOrder,
  verifyPayment,
  generatePaymentHash,
} = require('../../src/services/payment.service');

// --- Royalty percentage ------------------------------------------------------

test('royalty is 7.5%', () => {
  assert.equal(ROYALTY_PERCENT, 7.5);
});

// --- calculateRoyalty --------------------------------------------------------

test('2 of 20 Bigha at INR 20,00,000 declared -> INR 15,000', () => {
  const { royaltyAmountInr, breakdown } = calculateRoyalty(2, 20, 2000000);

  assert.equal(royaltyAmountInr, 15000);
  assert.equal(breakdown.share, 0.1);
  assert.equal(breakdown.declaredValueInr, 200000);
  assert.equal(breakdown.royaltyPercent, 7.5);
});

test('a full transfer charges the whole declared value', () => {
  const { royaltyAmountInr } = calculateRoyalty(20, 20, 2000000);
  assert.equal(royaltyAmountInr, 150000);
});

test('royalty is proportional to the transferred share', () => {
  const half = calculateRoyalty(10, 20, 2000000).royaltyAmountInr;
  const quarter = calculateRoyalty(5, 20, 2000000).royaltyAmountInr;

  assert.equal(half, 75000);
  assert.equal(quarter, 37500);
  assert.equal(half, quarter * 2);
});

test('without a declared value the notional INR 1,00,000/unit basis applies', () => {
  // 20 Bigha -> notional 20,00,000; transferring 2 -> 10% -> 7.5% = 15,000
  assert.equal(calculateRoyalty(2, 20).royaltyAmountInr, 15000);
});

test('royalty is rounded to paise, never left as floating dust', () => {
  const { royaltyAmountInr } = calculateRoyalty(1, 3, 1000);
  assert.equal(royaltyAmountInr, Math.round(royaltyAmountInr * 100) / 100);
  assert.match(String(royaltyAmountInr), /^\d+(\.\d{1,2})?$/);
});

test('invalid areas are rejected', () => {
  assert.throws(() => calculateRoyalty(0, 20, 1000), TypeError);
  assert.throws(() => calculateRoyalty(-1, 20, 1000), TypeError);
  assert.throws(() => calculateRoyalty(2, 0, 1000), TypeError);
  assert.throws(() => calculateRoyalty(NaN, 20, 1000), TypeError);
});

// --- createPaymentOrder (SIMULATED mode) ------------------------------------

test('SIMULATED createPaymentOrder mints a gateway order id', async () => {
  const order = await createPaymentOrder({ amountInr: 15000, appointmentId: 'appt_1' });

  assert.equal(typeof order.gatewayOrderId, 'string');
  assert.ok(order.gatewayOrderId.length > 0);
  assert.equal(order.amountInr, 15000);
  assert.equal(order.mode, 'SIMULATED');
});

test('createPaymentOrder rejects a non-positive or non-finite amount', async () => {
  for (const amount of [0, -5, NaN, Infinity, 'abc']) {
    await assert.rejects(
      () => createPaymentOrder({ amountInr: amount, appointmentId: 'appt_1' }),
      TypeError,
    );
  }
});

// --- verifyPayment (SIMULATED mode) -----------------------------------------

test('SIMULATED verifyPayment succeeds', async () => {
  const r = await verifyPayment({
    gatewayOrderId: 'order_1',
    gatewayPaymentId: 'pay_1',
    signature: 'sig',
  });

  assert.equal(r.verified, true);
  assert.equal(r.gatewayPaymentId, 'pay_1');
});

test('verifyPayment requires a gatewayOrderId', async () => {
  await assert.rejects(() => verifyPayment({}), TypeError);
});

// --- generatePaymentHash -----------------------------------------------------

const RECEIPT = {
  appointmentId: 'appt_123',
  gatewayOrderId: 'order_abc',
  gatewayPaymentId: 'pay_xyz',
  amountInr: 15000,
  paidAt: '2026-11-29T10:00:00.000Z',
};

test('paymentHash is a 64-character lowercase hex digest', () => {
  const hash = generatePaymentHash(RECEIPT);
  assert.equal(hash.length, 64);
  assert.match(hash, /^[0-9a-f]{64}$/);
});

test('paymentHash is deterministic for the same receipt', () => {
  assert.equal(generatePaymentHash(RECEIPT), generatePaymentHash({ ...RECEIPT }));
});

test('paymentHash is key-order independent (canonicalised payload)', () => {
  const reordered = {
    paidAt: RECEIPT.paidAt,
    amountInr: RECEIPT.amountInr,
    gatewayPaymentId: RECEIPT.gatewayPaymentId,
    gatewayOrderId: RECEIPT.gatewayOrderId,
    appointmentId: RECEIPT.appointmentId,
  };

  assert.equal(generatePaymentHash(RECEIPT), generatePaymentHash(reordered));
});

test('paymentHash is amount-sensitive', () => {
  const tampered = { ...RECEIPT, amountInr: 15001 };
  assert.notEqual(generatePaymentHash(RECEIPT), generatePaymentHash(tampered));
});

test('paymentHash is sensitive to every identity field', () => {
  const base = generatePaymentHash(RECEIPT);

  for (const field of ['appointmentId', 'gatewayOrderId', 'gatewayPaymentId', 'paidAt']) {
    const mutated = { ...RECEIPT, [field]: 'different-value' };
    assert.notEqual(generatePaymentHash(mutated), base, `must change when ${field} changes`);
  }
});
