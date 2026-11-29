/**
 * Registrar portal controller (Backend_Roadmap.md Phase 4).
 *
 * Enforces the business state machine in strict order (Rules.md §9.3):
 *
 *   PENDING → OFFLINE_VERIFIED → DOCS_VERIFIED → TRANSFER_INITIATED
 *           → KHASRA_GENERATED → PAYMENT_PENDING → PAID → COMPLETED
 *
 * Any stage may go to REJECTED. A skipped stage is a hard 409.
 */

'use strict';

const { prisma } = require('../config/db');
const {
  getDecryptedDocument,
  listAppointmentDocuments,
} = require('../services/document.service');
const { buildSubdivisionPlan } = require('../utils/khasra.util');
const {
  anchorMutationOnChain,
  markPending,
  waitForConfirmation,
  recordConfirmation,
} = require('../services/blockchain.service');
const { syncOwnershipProjection } = require('../services/ownership.service');

function badRequest(res, message, status = 400) {
  return res.status(status).json({ status: 'error', message });
}

/** Throws a 409 unless the appointment is in `expected`. */
function assertStatus(appointment, expected) {
  const allowed = Array.isArray(expected) ? expected : [expected];
  if (!allowed.includes(appointment.status)) {
    const error = new Error(
      `Invalid transition: appointment is ${appointment.status}, expected ${allowed.join(' or ')}.`,
    );
    error.statusCode = 409;
    throw error;
  }
}

// ---------------------------------------------------------------------------
// GET /api/registrar/appointments
// ---------------------------------------------------------------------------

/** Queue of appointments awaiting registrar action. */
async function listQueue(req, res, next) {
  try {
    const statusFilter = req.query.status;
    const where = {};

    if (statusFilter) {
      where.status = String(statusFilter);
    } else {
      // Everything not yet finished.
      where.status = {
        notIn: ['COMPLETED', 'REJECTED'],
      };
    }

    const appointments = await prisma.appointment.findMany({
      where,
      include: {
        property: {
          select: { id: true, khasraNumber: true, district: true, tehsil: true, village: true, totalArea: true, areaUnit: true },
        },
        buyer: { select: { id: true, name: true, email: true, phone: true } },
        _count: { select: { documents: true } },
      },
      orderBy: [{ appointmentDate: 'asc' }, { createdAt: 'asc' }],
    });

    return res.status(200).json({ status: 'success', data: { appointments } });
  } catch (error) {
    return next(error);
  }
}

// ---------------------------------------------------------------------------
// GET /api/registrar/appointments/:id/documents
// ---------------------------------------------------------------------------

/**
 * Returns decrypted viewing URLs + stored hashes.
 * This is the ONLY place a citizen's CID is decrypted for viewing, and it is
 * gated by `authorizeRoles('REGISTRAR')` at the route layer (Rules.md §7.3).
 */
async function getAppointmentDocuments(req, res, next) {
  try {
    const { id } = req.params;

    const appointment = await prisma.appointment.findUnique({
      where: { id },
      select: { id: true, status: true, buyerId: true },
    });

    if (!appointment) return badRequest(res, 'Appointment not found.', 404);

    const list = await listAppointmentDocuments(appointment.id);

    const documents = [];
    for (const meta of list) {
      const decrypted = await getDecryptedDocument(meta.id);
      documents.push({
        ...decrypted.document,
        gatewayUrl: decrypted.gatewayUrl,
        cid: decrypted.cid,
      });
    }

    return res.status(200).json({
      status: 'success',
      data: { documents },
    });
  } catch (error) {
    return next(error);
  }
}

// ---------------------------------------------------------------------------
// PATCH /api/registrar/appointments/:id/verify-identity
// ---------------------------------------------------------------------------

/**
 * Steps 1–3: offline presence, e-KYC, and document verification.
 * Advances PENDING → OFFLINE_VERIFIED → DOCS_VERIFIED as each gate is met.
 */
async function verifyIdentity(req, res, next) {
  try {
    const { id } = req.params;
    const {
      offlinePresenceVerified,
      ekycVerified,
      docsVerified,
      remarks,
    } = req.body || {};

    const appointment = await prisma.appointment.findUnique({ where: { id } });
    if (!appointment) return badRequest(res, 'Appointment not found.', 404);

    assertStatus(appointment, ['PENDING', 'OFFLINE_VERIFIED', 'DOCS_VERIFIED']);

    const existing = await prisma.verificationLog.findUnique({
      where: { appointmentId: appointment.id },
    });

    const nextFlags = {
      offlinePresenceVerified: Boolean(offlinePresenceVerified) || existing?.offlinePresenceVerified || false,
      ekycVerified: Boolean(ekycVerified) || existing?.ekycVerified || false,
      docsVerified: Boolean(docsVerified) || existing?.docsVerified || false,
    };

    const log = existing
      ? await prisma.verificationLog.update({
          where: { appointmentId: appointment.id },
          data: {
            ...nextFlags,
            registrarId: req.user.id,
            remarks: remarks ?? existing.remarks,
          },
        })
      : await prisma.verificationLog.create({
          data: {
            appointmentId: appointment.id,
            registrarId: req.user.id,
            ...nextFlags,
            remarks: remarks ?? null,
          },
        });

    // Advance status according to the furthest gate reached, in order.
    let newStatus = appointment.status;
    if (log.offlinePresenceVerified) newStatus = 'OFFLINE_VERIFIED';
    if (log.ekycVerified && log.docsVerified) newStatus = 'DOCS_VERIFIED';

    // Never regress.
    const ORDER = ['PENDING', 'OFFLINE_VERIFIED', 'DOCS_VERIFIED'];
    if (ORDER.indexOf(newStatus) < ORDER.indexOf(appointment.status)) {
      newStatus = appointment.status;
    }

    const updated = await prisma.appointment.update({
      where: { id: appointment.id },
      data: { status: newStatus, registrarId: req.user.id },
      include: { verificationLog: true },
    });

    return res.status(200).json({
      status: 'success',
      data: { appointment: updated, verificationLog: log },
    });
  } catch (error) {
    return next(error);
  }
}

// ---------------------------------------------------------------------------
// POST /api/registrar/appointments/:id/initiate-transfer
// ---------------------------------------------------------------------------

/**
 * Step 4: capture live buyer photo (already uploaded via the document route or
 * passed as an encrypted CID), save seller/buyer/witness signature hashes, and
 * mark map + Chatur Seema verified.
 */
async function initiateTransfer(req, res, next) {
  try {
    const { id } = req.params;
    const {
      sellerSignatureHash,
      buyerSignatureHash,
      witnessSignatureHash,
      mapAndChaturSeemaVerified,
      liveBuyerPhotoCid,
    } = req.body || {};

    const appointment = await prisma.appointment.findUnique({ where: { id } });
    if (!appointment) return badRequest(res, 'Appointment not found.', 404);

    assertStatus(appointment, 'DOCS_VERIFIED');

    if (!mapAndChaturSeemaVerified) {
      return badRequest(res, 'mapAndChaturSeemaVerified must be true to initiate a transfer.');
    }

    const log = await prisma.verificationLog.update({
      where: { appointmentId: appointment.id },
      data: {
        sellerSignatureHash: sellerSignatureHash ?? null,
        buyerSignatureHash: buyerSignatureHash ?? null,
        witnessSignatureHash: witnessSignatureHash ?? null,
        mapAndChaturSeemaVerified: true,
        liveBuyerPhotoCid: liveBuyerPhotoCid ?? null,
        registrarId: req.user.id,
      },
    });

    const updated = await prisma.appointment.update({
      where: { id: appointment.id },
      data: { status: 'TRANSFER_INITIATED', registrarId: req.user.id },
    });

    return res.status(200).json({
      status: 'success',
      data: { appointment: updated, verificationLog: log },
    });
  } catch (error) {
    return next(error);
  }
}

// ---------------------------------------------------------------------------
// POST /api/registrar/appointments/:id/generate-khasra
// ---------------------------------------------------------------------------

/**
 * Step 5: generate the child Khasra for a partial transfer, otherwise keep the
 * existing Khasra. Sets status to PAYMENT_PENDING.
 *
 * Full transfer  -> no new Property row yet (ownership moves on finalization).
 * Partial transfer -> a new Property row is created for the buyer at finalize
 *                     time; here we only reserve the number and record it.
 */
async function generateKhasra(req, res, next) {
  try {
    const { id } = req.params;

    const appointment = await prisma.appointment.findUnique({
      where: { id },
      include: { property: true, verificationLog: true },
    });

    if (!appointment) return badRequest(res, 'Appointment not found.', 404);
    assertStatus(appointment, 'TRANSFER_INITIATED');

    let generatedKhasraNumber = appointment.property.khasraNumber;
    let plan = null;

    if (appointment.isPartialTransfer) {
      // Find existing direct children of this Khasra.
      const siblings = await prisma.property.findMany({
        where: { parentKhasra: appointment.property.khasraNumber },
        select: { khasraNumber: true },
      });

      plan = buildSubdivisionPlan({
        parentKhasra: appointment.property.khasraNumber,
        totalArea: appointment.property.totalArea,
        transferArea: appointment.transferArea,
        existingChildKhasras: siblings.map((s) => s.khasraNumber),
      });

      generatedKhasraNumber = plan.childKhasra;
    }

    const updated = await prisma.appointment.update({
      where: { id: appointment.id },
      data: { status: 'PAYMENT_PENDING' },
    });

    const log = await prisma.verificationLog.update({
      where: { appointmentId: appointment.id },
      data: { generatedKhasraNumber },
    });

    return res.status(200).json({
      status: 'success',
      data: {
        appointment: updated,
        verificationLog: log,
        subdivision: plan,
      },
    });
  } catch (error) {
    return next(error);
  }
}

// ---------------------------------------------------------------------------
// PATCH /api/registrar/appointments/:id/reject
// ---------------------------------------------------------------------------

/** Rejects an appointment. Remarks are mandatory. */
async function rejectAppointment(req, res, next) {
  try {
    const { id } = req.params;
    const { remarks } = req.body || {};

    if (!remarks || !String(remarks).trim()) {
      return badRequest(res, 'Remarks are mandatory when rejecting an appointment.');
    }

    const appointment = await prisma.appointment.findUnique({ where: { id } });
    if (!appointment) return badRequest(res, 'Appointment not found.', 404);

    if (['COMPLETED', 'REJECTED'].includes(appointment.status)) {
      return badRequest(res, `Appointment is already ${appointment.status}.`, 409);
    }

    const existing = await prisma.verificationLog.findUnique({
      where: { appointmentId: appointment.id },
    });

    if (existing) {
      await prisma.verificationLog.update({
        where: { appointmentId: appointment.id },
        data: { remarks: String(remarks).trim(), registrarId: req.user.id },
      });
    } else {
      await prisma.verificationLog.create({
        data: {
          appointmentId: appointment.id,
          registrarId: req.user.id,
          remarks: String(remarks).trim(),
        },
      });
    }

    const updated = await prisma.appointment.update({
      where: { id: appointment.id },
      data: { status: 'REJECTED', registrarId: req.user.id },
    });

    return res.status(200).json({ status: 'success', data: { appointment: updated } });
  } catch (error) {
    return next(error);
  }
}

// ---------------------------------------------------------------------------
// GET /api/registrar/appointments/:id/final-preview      (Phase 6)
// ---------------------------------------------------------------------------

/**
 * Aggregates buyer, seller, Khasra, verification log, documents and payment for
 * one last human check before the irreversible on-chain write.
 */
async function getFinalPreview(req, res, next) {
  try {
    const { id } = req.params;

    const appointment = await prisma.appointment.findUnique({
      where: { id },
      include: {
        property: true,
        buyer: { select: { id: true, name: true, email: true } },
        documents: {
          select: { id: true, docType: true, fileName: true, docHash: true, createdAt: true },
        },
        verificationLog: true,
        payment: true,
        blockchainRecord: true,
      },
    });

    if (!appointment) return badRequest(res, 'Appointment not found.', 404);

    if (appointment.status !== 'PAID') {
      return badRequest(
        res,
        `Final preview requires status PAID, but the appointment is ${appointment.status}.`,
        409,
      );
    }

    if (!appointment.payment || appointment.payment.status !== 'SUCCESS') {
      return badRequest(res, 'Payment is not successful. Cannot build final preview.', 409);
    }

    // The hash that will be anchored is the Khasra document's hash when present,
    // otherwise the first document's hash. Deterministic ordering.
    const primaryDoc = appointment.documents.find((d) => d.docType === 'GENERATED_KHASRA')
      || appointment.documents.find((d) => d.docType === 'KHASRA_DOC')
      || appointment.documents[0];

    if (!primaryDoc) {
      return badRequest(res, 'No documents attached. Cannot anchor an empty record.', 409);
    }

    return res.status(200).json({
      status: 'success',
      data: {
        preview: {
          appointmentId: appointment.id,
          buyer: appointment.buyer,
          seller: { name: appointment.sellerName, aadhaarLast4: appointment.sellerAadhaarLast4 },
          property: {
            khasraNumber: appointment.property.khasraNumber,
            district: appointment.property.district,
            tehsil: appointment.property.tehsil,
            village: appointment.property.village,
            totalArea: appointment.property.totalArea,
            areaUnit: appointment.property.areaUnit,
          },
          transfer: {
            transferArea: appointment.transferArea,
            isPartialTransfer: appointment.isPartialTransfer,
            generatedKhasraNumber: appointment.verificationLog?.generatedKhasraNumber ?? null,
          },
          verification: appointment.verificationLog,
          documents: appointment.documents,
          payment: {
            royaltyAmountInr: appointment.payment.royaltyAmountInr,
            paymentHash: appointment.payment.paymentHash,
            paidAt: appointment.payment.paidAt,
          },
          willAnchor: {
            khasraNumber: appointment.property.khasraNumber,
            docHash: primaryDoc.docHash,
            paymentHash: appointment.payment.paymentHash,
          },
          alreadyAnchored: Boolean(appointment.blockchainRecord),
        },
      },
    });
  } catch (error) {
    return next(error);
  }
}

// ---------------------------------------------------------------------------
// POST /api/registrar/appointments/:id/finalize          (Phase 6)
// ---------------------------------------------------------------------------

/**
 * Finalizes the registry: anchors the mutation on-chain via the Government
 * relayer wallet, waits for confirmation, then synchronizes PostgreSQL.
 *
 * D-002 flow — submission is NOT completion:
 *   1. anchor -> SUBMITTED
 *   2. mark PENDING
 *   3. tx.wait()
 *   4. CONFIRMED  (txHash + blockNumber persisted)
 *   5. syncOwnershipProjection -> SYNCED + appointment COMPLETED
 *   6. any failure -> FAILED / SYNC_FAILED, appointment left un-completed
 */
async function finalizeRegistryOnChain(req, res, next) {
  try {
    const { id } = req.params;

    const appointment = await prisma.appointment.findUnique({
      where: { id },
      include: {
        property: true,
        payment: true,
        documents: true,
        blockchainRecord: true,
        verificationLog: true,
      },
    });

    if (!appointment) return badRequest(res, 'Appointment not found.', 404);

    // Roadmap checklist: finalize rejects anything not PAID.
    if (appointment.status !== 'PAID') {
      return badRequest(
        res,
        `Finalize requires status PAID, but the appointment is ${appointment.status}.`,
        409,
      );
    }

    if (!appointment.payment || appointment.payment.status !== 'SUCCESS') {
      return badRequest(res, 'Payment is not successful. Cannot finalize.', 409);
    }

    if (appointment.blockchainRecord) {
      return badRequest(res, 'This appointment has already been anchored.', 409);
    }

    const primaryDoc = appointment.documents.find((d) => d.docType === 'GENERATED_KHASRA')
      || appointment.documents.find((d) => d.docType === 'KHASRA_DOC')
      || appointment.documents[0];

    if (!primaryDoc) return badRequest(res, 'No documents to anchor.', 409);

    const khasraNumber =
      appointment.verificationLog?.generatedKhasraNumber || appointment.property.khasraNumber;

    // 1. Submit.
    const submission = await anchorMutationOnChain({
      appointmentId: appointment.id,
      khasraNumber,
      docHash: primaryDoc.docHash,
      paymentHash: appointment.payment.paymentHash,
    });

    // 2. Pending.
    await markPending(appointment.id);

    // 3. Wait for on-chain confirmation.
    const outcome = await waitForConfirmation(submission.txHash);

    // 4. Persist confirmation or failure.
    const record = await recordConfirmation(appointment.id, outcome);

    if (!outcome.confirmed) {
      return res.status(502).json({
        status: 'error',
        message: `Blockchain transaction did not confirm: ${outcome.reason}`,
        data: { txHash: submission.txHash, status: record.status },
      });
    }

    // 5. Synchronize the projection.
    const sync = await syncOwnershipProjection(appointment.id);

    if (!sync.synced) {
      // Confirmed on-chain but not synced — recoverable state (Architecture §19).
      return res.status(500).json({
        status: 'error',
        message: `On-chain confirmation succeeded but database synchronization failed: ${sync.reason}`,
        data: {
          txHash: submission.txHash,
          blockNumber: record.blockNumber,
          status: 'SYNC_FAILED',
        },
      });
    }

    const finalRecord = await prisma.blockchainRecord.findUnique({
      where: { appointmentId: appointment.id },
    });

    return res.status(200).json({
      status: 'success',
      message: 'Registry finalized and ownership synchronized.',
      data: {
        txHash: submission.txHash,
        blockNumber: finalRecord?.blockNumber ?? null,
        gasUsed: finalRecord?.gasUsed ?? null,
        syncStatus: finalRecord?.status ?? 'SYNCED',
        propertyId: sync.propertyId,
      },
    });
  } catch (error) {
    return next(error);
  }
}

module.exports = {
  listQueue,
  getAppointmentDocuments,
  verifyIdentity,
  initiateTransfer,
  generateKhasra,
  rejectAppointment,
  getFinalPreview,
  finalizeRegistryOnChain,
};
