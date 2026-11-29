/**
 * Ownership projection service (Phase 6).
 *
 * Implements the synchronization half of DECISIONS.md D-002: once a blockchain
 * transaction is CONFIRMED, the PostgreSQL projection is updated separately and
 * idempotently. A failure here is recorded as SYNC_FAILED and can be retried —
 * the workflow is never falsely marked COMPLETED.
 */

'use strict';

const { prisma } = require('../config/db');
const { calculateSubdivisionAreas } = require('../utils/khasra.util');

/**
 * Apply a confirmed mutation to PostgreSQL.
 *
 * Full transfer     : existing Property.ownerId moves to the buyer.
 * Partial transfer  : a child Property is created for the buyer with the
 *                     transferred area; the parent's area is reduced in place.
 *                     The parent's generated Khasra number comes from
 *                     VerificationLog.generatedKhasraNumber.
 *
 * @param {string} appointmentId
 * @returns {Promise<{synced: boolean, propertyId?: string, reason?: string}>}
 */
async function syncOwnershipProjection(appointmentId) {
  const appointment = await prisma.appointment.findUnique({
    where: { id: appointmentId },
    include: { property: true, verificationLog: true },
  });

  if (!appointment) {
    return { synced: false, reason: 'Appointment not found.' };
  }

  if (!['PAID', 'COMPLETED'].includes(appointment.status)) {
    return {
      synced: false,
      reason: `Refusing to sync: appointment status is ${appointment.status}, expected PAID.`,
    };
  }

  try {
    if (!appointment.isPartialTransfer) {
      // --- Full transfer: move ownership of the existing property.
      await prisma.$transaction([
        prisma.property.update({
          where: { id: appointment.propertyId },
          data: { ownerId: appointment.buyerId },
        }),
        prisma.appointment.update({
          where: { id: appointment.id },
          data: { status: 'COMPLETED' },
        }),
        prisma.blockchainRecord.update({
          where: { appointmentId: appointment.id },
          data: { status: 'SYNCED', syncedAt: new Date() },
        }),
      ]);

      return { synced: true, propertyId: appointment.propertyId };
    }

    // --- Partial transfer: create the child property, shrink the parent.
    const childKhasra =
      appointment.verificationLog?.generatedKhasraNumber ??
      `${appointment.property.khasraNumber}/1`;

    const { remainingArea } = calculateSubdivisionAreas({
      totalArea: appointment.property.totalArea,
      transferArea: appointment.transferArea,
    });

    const result = await prisma.$transaction(async (tx) => {
      const child = await tx.property.create({
        data: {
          khasraNumber: childKhasra,
          parentKhasra: appointment.property.khasraNumber,
          ownerId: appointment.buyerId,
          totalArea: appointment.transferArea,
          areaUnit: appointment.property.areaUnit,
          district: appointment.property.district,
          tehsil: appointment.property.tehsil,
          village: appointment.property.village,
          chaturSeema: appointment.property.chaturSeema,
          isActive: true,
        },
      });

      await tx.property.update({
        where: { id: appointment.propertyId },
        data: { totalArea: remainingArea },
      });

      await tx.appointment.update({
        where: { id: appointment.id },
        data: { status: 'COMPLETED' },
      });

      await tx.blockchainRecord.update({
        where: { appointmentId: appointment.id },
        data: { status: 'SYNCED', syncedAt: new Date() },
      });

      return child;
    });

    return { synced: true, propertyId: result.id, childKhasra };
  } catch (error) {
    // Record the failure rather than pretending success (Architecture.md §19).
    try {
      await prisma.blockchainRecord.update({
        where: { appointmentId },
        data: { status: 'SYNC_FAILED', failureReason: error.message },
      });
    } catch (_) {
      /* ignore secondary failure */
    }
    return { synced: false, reason: error.message };
  }
}

module.exports = { syncOwnershipProjection };
