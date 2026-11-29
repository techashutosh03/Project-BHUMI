/**
 * Payment service (Backend_Roadmap.md Phase 5).
 *
 * The Buyer pays government royalty / stamp duty in INR. The payment is a
 * BUSINESS event; it is not blockchain gas (Rules.md §8.1).
 *
 * Two modes, selected by PAYMENT_MODE:
 *   SIMULATED  — a deterministic local gateway for demos. No network calls.
 *   RAZORPAY   — live test-mode Razorpay order creation and signature verification.
 *
 * On success the SHA-256 `paymentHash` of the receipt payload is generated.
 * Per D-003 that hash is stored off-chain only and is never written into the
 * smart-contract struct.
 */

'use strict';

const crypto = require('crypto');
const env = require('../config/env');

/** Indian stamp duty + registration royalty, expressed as a percentage. */
const ROYALTY_PERCENT = 7.5;

/**
 * Compute the royalty payable for a transfer.
 *
 * @param {number} transferArea Area being transferred
 * @param {number} totalArea    Total area of the parent property
 * @param {number} [propertyValueInr] Optional declared value
 * @returns {{ royaltyAmountInr: number, breakdown: object }}
 */
function calculateRoyalty(transferArea, totalArea, propertyValueInr) {
  const transferred = Number(transferArea);
  const total = Number(totalArea);

  if (!Number.isFinite(transferred) || transferred <= 0) {
    throw new TypeError('transferArea must be a positive number.');
  }
  if (!Number.isFinite(total) || total <= 0) {
    throw new TypeError('totalArea must be a positive number.');
  }

  // If no declared value, derive a notional INR value from area alone so the
  // demo flow always produces a figure. (INR 100,000 per unit of area.)
  const share = transferred / total;
  const declaredValue = Number.isFinite(Number(propertyValueInr)) && Number(propertyValueInr) > 0
    ? Number(propertyValueInr)
    : total * 100000;

  const taxableValue = declaredValue * share;
  const royalty = Math.round(taxableValue * (ROYALTY_PERCENT / 100) * 100) / 100;

  return {
    royaltyAmountInr: royalty,
    breakdown: {
      transferArea: transferred,
      totalArea: total,
      share: Math.round(share * 1e6) / 1e6,
      declaredValueInr: Math.round(taxableValue * 100) / 100,
      royaltyPercent: ROYALTY_PERCENT,
    },
  };
}

/**
 * Create a payment order.
 * Returns a gateway order id only — no card data, no secrets.
 *
 * @param {{ amountInr: number, appointmentId: string }} params
 * @returns {Promise<{gatewayOrderId: string, amountInr: number, mode: string}>}
 */
async function createPaymentOrder({ amountInr, appointmentId }) {
  const amount = Number(amountInr);
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new TypeError('amountInr must be a positive number.');
  }

  if (env.paymentMode === 'RAZORPAY') {
    const keyId = process.env.RAZORPAY_KEY_ID;
    const keySecret = process.env.RAZORPAY_KEY_SECRET;

    if (!keyId || !keySecret) {
      const error = new Error('Razorpay keys are not configured.');
      error.statusCode = 503;
      throw error;
    }

    const auth = Buffer.from(`${keyId}:${keySecret}`).toString('base64');
    const response = await fetch('https://api.razorpay.com/v1/orders', {
      method: 'POST',
      headers: {
        Authorization: `Basic ${auth}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        amount: Math.round(amount * 100), // paise
        currency: 'INR',
        receipt: `appt_${appointmentId}`.slice(0, 40),
      }),
    });

    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      const error = new Error(`Razorpay order creation failed (${response.status}). ${detail.slice(0, 200)}`);
      error.statusCode = 502;
      throw error;
    }

    const order = await response.json();
    return { gatewayOrderId: order.id, amountInr: amount, mode: 'RAZORPAY' };
  }

  // SIMULATED — a locally generated, unique, human-readable order id.
  return {
    gatewayOrderId: `sim_order_${crypto.randomUUID()}`,
    amountInr: amount,
    mode: 'SIMULATED',
  };
}

/**
 * Verify a payment.
 *
 * @param {{ gatewayOrderId: string, gatewayPaymentId?: string, signature?: string }} params
 * @returns {Promise<{verified: boolean, gatewayPaymentId: string, reason?: string}>}
 */
async function verifyPayment({ gatewayOrderId, gatewayPaymentId, signature }) {
  if (!gatewayOrderId) throw new TypeError('gatewayOrderId is required.');

  if (env.paymentMode === 'RAZORPAY') {
    const keySecret = process.env.RAZORPAY_KEY_SECRET;
    if (!keySecret) {
      const error = new Error('Razorpay secret is not configured.');
      error.statusCode = 503;
      throw error;
    }
    if (!gatewayPaymentId || !signature) {
      return { verified: false, gatewayPaymentId: '', reason: 'Missing payment id or signature.' };
    }

    const expected = crypto
      .createHmac('sha256', keySecret)
      .update(`${gatewayOrderId}|${gatewayPaymentId}`)
      .digest('hex');

    const a = Buffer.from(expected, 'utf8');
    const b = Buffer.from(String(signature), 'utf8');
    const verified = a.length === b.length && crypto.timingSafeEqual(a, b);

    return {
      verified,
      gatewayPaymentId: String(gatewayPaymentId),
      reason: verified ? undefined : 'Signature mismatch.',
    };
  }

  // SIMULATED — always succeeds and mints a payment id.
  return {
    verified: true,
    gatewayPaymentId: gatewayPaymentId || `sim_pay_${crypto.randomUUID()}`,
  };
}

/**
 * Generate the SHA-256 `paymentHash` of a receipt payload.
 *
 * The payload is canonicalised (fixed key order) so the same receipt always
 * produces the same hash — required by Architecture.md §22.
 *
 * @param {object} receipt
 * @returns {string} 64-char hex digest
 */
function generatePaymentHash(receipt) {
  const canonical = JSON.stringify({
    appointmentId: receipt.appointmentId,
    gatewayOrderId: receipt.gatewayOrderId,
    gatewayPaymentId: receipt.gatewayPaymentId,
    amountInr: receipt.amountInr,
    paidAt: receipt.paidAt,
  });

  return crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
}

module.exports = {
  ROYALTY_PERCENT,
  calculateRoyalty,
  createPaymentOrder,
  verifyPayment,
  generatePaymentHash,
};
