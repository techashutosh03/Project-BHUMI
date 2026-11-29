/**
 * Payment controller (Backend_Roadmap.md Phase 5).
 *
 * A payment may only be created when the appointment is PAYMENT_PENDING, and a
 * successful payment advances the appointment to PAID — unlocking Phase 6.
 */

'use strict';

const { prisma } = require('../config/db');
const {
  calculateRoyalty,
  createPaymentOrder,
  verifyPayment,
  generatePaymentHash,
} = require('../services/payment.service');

function badRequest(res, message, status = 400) {
  return res.status(status).json({ status: 'error', message });
}

// ---------------------------------------------------------------------------
// POST /api/payments/create-order
// ---------------------------------------------------------------------------

async function createOrder(req, res, next) {
  try {
    const { appointmentId, propertyValueInr } = req.body || {};
    if (!appointmentId) return badRequest(res, 'appointmentId is required.');

    const appointment = await prisma.appointment.findUnique({
      where: { id: String(appointmentId) },
      include: { property: true, payment: true },
    });

    if (!appointment) return badRequest(res, 'Appointment not found.', 404);

    // Roadmap checklist: payment cannot be initiated unless PAYMENT_PENDING.
    if (appointment.status !== 'PAYMENT_PENDING') {
      return badRequest(
        res,
        `Payment requires status PAYMENT_PENDING, but the appointment is ${appointment.status}.`,
        409,
      );
    }

    if (appointment.payment) {
      return badRequest(res, 'A payment order already exists for this appointment.', 409);
    }

    // A citizen may only pay for their own appointment; registrar/HQ may also act.
    if (req.user.role === 'CITIZEN' && appointment.buyerId !== req.user.id) {
      return badRequest(res, 'You do not have access to this appointment.', 403);
    }

    const { royaltyAmountInr, breakdown } = calculateRoyalty(
      appointment.transferArea,
      appointment.property.totalArea,
      propertyValueInr,
    );

    const order = await createPaymentOrder({
      amountInr: royaltyAmountInr,
      appointmentId: appointment.id,
    });

    const payment = await prisma.payment.create({
      data: {
        appointmentId: appointment.id,
        payerId: req.user.id,
        royaltyAmountInr,
        gatewayOrderId: order.gatewayOrderId,
        status: 'INITIATED',
      },
    });

    return res.status(201).json({
      status: 'success',
      data: {
        payment,
        order: { gatewayOrderId: order.gatewayOrderId, mode: order.mode, amountInr: order.amountInr },
        breakdown,
      },
    });
  } catch (error) {
    return next(error);
  }
}

// ---------------------------------------------------------------------------
// POST /api/payments/verify
// ---------------------------------------------------------------------------

async function verify(req, res, next) {
  try {
    const { appointmentId, gatewayPaymentId, signature } = req.body || {};
    if (!appointmentId) return badRequest(res, 'appointmentId is required.');

    const appointment = await prisma.appointment.findUnique({
      where: { id: String(appointmentId) },
      include: { payment: true },
    });

    if (!appointment) return badRequest(res, 'Appointment not found.', 404);
    if (!appointment.payment) return badRequest(res, 'No payment order exists for this appointment.', 404);

    if (req.user.role === 'CITIZEN' && appointment.buyerId !== req.user.id) {
      return badRequest(res, 'You do not have access to this appointment.', 403);
    }

    if (appointment.payment.status === 'SUCCESS') {
      return badRequest(res, 'This payment has already been verified.', 409);
    }

    const result = await verifyPayment({
      gatewayOrderId: appointment.payment.gatewayOrderId,
      gatewayPaymentId,
      signature,
    });

    if (!result.verified) {
      await prisma.payment.update({
        where: { appointmentId: appointment.id },
        data: { status: 'FAILED' },
      });
      // PRD: payment failure must not advance the workflow.
      return res.status(402).json({
        status: 'error',
        message: `Payment verification failed. ${result.reason || ''}`.trim(),
      });
    }

    const paidAt = new Date();

    const paymentHash = generatePaymentHash({
      appointmentId: appointment.id,
      gatewayOrderId: appointment.payment.gatewayOrderId,
      gatewayPaymentId: result.gatewayPaymentId,
      amountInr: appointment.payment.royaltyAmountInr,
      paidAt: paidAt.toISOString(),
    });

    const [payment, updatedAppointment] = await prisma.$transaction([
      prisma.payment.update({
        where: { appointmentId: appointment.id },
        data: {
          status: 'SUCCESS',
          gatewayPaymentId: result.gatewayPaymentId,
          paymentHash,
          paidAt,
        },
      }),
      prisma.appointment.update({
        where: { id: appointment.id },
        data: { status: 'PAID' },
      }),
    ]);

    return res.status(200).json({
      status: 'success',
      data: { payment, appointment: updatedAppointment },
    });
  } catch (error) {
    return next(error);
  }
}

// ---------------------------------------------------------------------------
// GET /api/payments/:appointmentId
// ---------------------------------------------------------------------------

/** Returns the receipt, status and paymentHash. */
async function getPayment(req, res, next) {
  try {
    const { appointmentId } = req.params;

    const appointment = await prisma.appointment.findUnique({
      where: { id: appointmentId },
      select: { id: true, buyerId: true, status: true },
    });

    if (!appointment) return badRequest(res, 'Appointment not found.', 404);

    if (req.user.role === 'CITIZEN' && appointment.buyerId !== req.user.id) {
      return badRequest(res, 'You do not have access to this appointment.', 403);
    }

    const payment = await prisma.payment.findUnique({ where: { appointmentId } });
    if (!payment) return badRequest(res, 'No payment exists for this appointment.', 404);

    return res.status(200).json({
      status: 'success',
      data: { payment, appointmentStatus: appointment.status },
    });
  } catch (error) {
    return next(error);
  }
}

module.exports = { createOrder, verify, getPayment };
