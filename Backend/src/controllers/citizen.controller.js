/**
 * Citizen portal controller (Backend_Roadmap.md Phase 3).
 *
 * Every handler here assumes `protect` + `authorizeRoles('CITIZEN')` already ran.
 * A citizen may only ever see and act on their own records.
 */

'use strict';

const { prisma } = require('../config/db');
const { uploadAndSaveDocument } = require('../services/document.service');

function badRequest(res, message, status = 400) {
  return res.status(status).json({ status: 'error', message });
}

function parseDate(value) {
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

// ---------------------------------------------------------------------------
// POST /api/citizen/appointments
// ---------------------------------------------------------------------------

/**
 * Books a registry appointment.
 * Validates that the property exists, is active, and that a partial transfer
 * does not exceed the parent property's total area.
 */
async function bookAppointment(req, res, next) {
  try {
    const {
      propertyId,
      sellerName,
      sellerAadhaarLast4,
      sellerPhone,
      appointmentDate,
      appointmentSlot,
      transferArea,
      isPartialTransfer,
      sellerId,
    } = req.body || {};

    if (!propertyId) return badRequest(res, 'propertyId is required.');
    if (!sellerName || !String(sellerName).trim()) return badRequest(res, 'sellerName is required.');
    if (!/^\d{4}$/.test(String(sellerAadhaarLast4 || ''))) {
      return badRequest(res, 'sellerAadhaarLast4 must be exactly 4 digits.');
    }
    if (!sellerPhone || !String(sellerPhone).trim()) return badRequest(res, 'sellerPhone is required.');
    if (!appointmentSlot || !String(appointmentSlot).trim()) {
      return badRequest(res, 'appointmentSlot is required.');
    }

    const when = parseDate(appointmentDate);
    if (!when) return badRequest(res, 'appointmentDate must be a valid date.');
    if (when.getTime() < Date.now()) {
      return badRequest(res, 'appointmentDate cannot be in the past.');
    }

    const area = Number(transferArea);
    if (!Number.isFinite(area) || area <= 0) {
      return badRequest(res, 'transferArea must be a positive number.');
    }

    const property = await prisma.property.findUnique({ where: { id: String(propertyId) } });
    if (!property) return badRequest(res, 'Property not found.', 404);
    if (!property.isActive) return badRequest(res, 'Property is not active.', 409);

    // Roadmap verification: partial transfer validation rejects area > totalArea.
    if (area > property.totalArea) {
      return badRequest(
        res,
        `transferArea (${area}) cannot exceed the property's totalArea (${property.totalArea}).`,
      );
    }

    const partial = Boolean(isPartialTransfer);

    if (partial && area >= property.totalArea) {
      return badRequest(
        res,
        'A partial transfer must be smaller than the total area. Set isPartialTransfer=false for a full transfer.',
      );
    }

    if (!partial && area !== property.totalArea) {
      return badRequest(
        res,
        `A full transfer must equal the total area (${property.totalArea}). Use isPartialTransfer=true for a smaller area.`,
      );
    }

    if (sellerId) {
      const seller = await prisma.user.findUnique({ where: { id: String(sellerId) } });
      if (!seller) return badRequest(res, 'sellerId does not refer to an existing user.');
    }

    const appointment = await prisma.appointment.create({
      data: {
        buyerId: req.user.id,
        sellerName: String(sellerName).trim(),
        sellerAadhaarLast4: String(sellerAadhaarLast4),
        sellerPhone: String(sellerPhone).trim(),
        sellerId: sellerId ? String(sellerId) : null,
        propertyId: property.id,
        appointmentDate: when,
        appointmentSlot: String(appointmentSlot).trim(),
        transferArea: area,
        isPartialTransfer: partial,
        status: 'PENDING',
      },
      include: { property: true },
    });

    return res.status(201).json({ status: 'success', data: { appointment } });
  } catch (error) {
    return next(error);
  }
}

// ---------------------------------------------------------------------------
// POST /api/citizen/appointments/:id/documents
// ---------------------------------------------------------------------------

/**
 * Uploads one or more documents to an appointment.
 * `docType` may be supplied per-file (repeated field) or once for all files
 * (defaults to KHASRA_DOC).
 */
async function uploadAppointmentDocuments(req, res, next) {
  try {
    const { id } = req.params;

    const appointment = await prisma.appointment.findUnique({ where: { id } });
    if (!appointment) return badRequest(res, 'Appointment not found.', 404);

    // A citizen may only upload to their own appointment.
    if (appointment.buyerId !== req.user.id) {
      return badRequest(res, 'You do not have access to this appointment.', 403);
    }

    if (appointment.status === 'REJECTED' || appointment.status === 'COMPLETED') {
      return badRequest(res, `Cannot upload documents to a ${appointment.status} appointment.`, 409);
    }

    const files = Array.isArray(req.files) ? req.files : [];
    if (files.length === 0) return badRequest(res, 'No files received. Use field name "documents".');

    // docType may arrive as an array aligned with files, or as a single value.
    const rawTypes = req.body?.docType;
    const typeList = Array.isArray(rawTypes) ? rawTypes : rawTypes ? [rawTypes] : [];

    const saved = [];
    for (let i = 0; i < files.length; i += 1) {
      const file = files[i];
      const docType = typeList[i] || typeList[0] || 'KHASRA_DOC';

      const document = await uploadAndSaveDocument({
        buffer: file.buffer,
        fileName: file.originalname,
        mimeType: file.mimetype,
        docType,
        uploadedById: req.user.id,
        appointmentId: appointment.id,
      });

      saved.push(document);
    }

    return res.status(201).json({
      status: 'success',
      message: `${saved.length} document(s) uploaded.`,
      data: { documents: saved },
    });
  } catch (error) {
    return next(error);
  }
}

// ---------------------------------------------------------------------------
// GET /api/citizen/appointments
// ---------------------------------------------------------------------------

async function listAppointments(req, res, next) {
  try {
    const appointments = await prisma.appointment.findMany({
      where: { buyerId: req.user.id },
      include: {
        property: { select: { id: true, khasraNumber: true, district: true, tehsil: true, village: true } },
        _count: { select: { documents: true } },
      },
      orderBy: { createdAt: 'desc' },
    });

    return res.status(200).json({ status: 'success', data: { appointments } });
  } catch (error) {
    return next(error);
  }
}

// ---------------------------------------------------------------------------
// GET /api/citizen/appointments/:id
// ---------------------------------------------------------------------------

/** Full status timeline + document metadata (CIDs stay encrypted). */
async function getAppointment(req, res, next) {
  try {
    const { id } = req.params;

    const appointment = await prisma.appointment.findUnique({
      where: { id },
      include: {
        property: true,
        documents: {
          select: {
            id: true,
            docType: true,
            fileName: true,
            mimeType: true,
            docHash: true,
            createdAt: true,
          },
        },
        verificationLog: { select: { verifiedAt: true, generatedKhasraNumber: true } },
        payment: { select: { id: true, status: true, royaltyAmountInr: true, paymentHash: true, paidAt: true } },
        blockchainRecord: {
          select: { txHash: true, blockNumber: true, status: true, anchoredAt: true },
        },
      },
    });

    if (!appointment) return badRequest(res, 'Appointment not found.', 404);
    if (appointment.buyerId !== req.user.id) {
      return badRequest(res, 'You do not have access to this appointment.', 403);
    }

    // Timeline derived from status transitions.
    const ORDER = [
      'PENDING',
      'OFFLINE_VERIFIED',
      'DOCS_VERIFIED',
      'TRANSFER_INITIATED',
      'KHASRA_GENERATED',
      'PAYMENT_PENDING',
      'PAID',
      'COMPLETED',
    ];
    const step = ORDER.indexOf(appointment.status);

    const timeline = ORDER.map((stage, index) => ({
      stage,
      done: step >= index,
      current: appointment.status === stage,
    }));

    return res.status(200).json({
      status: 'success',
      data: { appointment, timeline },
    });
  } catch (error) {
    return next(error);
  }
}

// ---------------------------------------------------------------------------
// GET /api/citizen/properties
// ---------------------------------------------------------------------------

async function listProperties(req, res, next) {
  try {
    const properties = await prisma.property.findMany({
      where: { ownerId: req.user.id, isActive: true },
      include: { _count: { select: { appointments: true } } },
      orderBy: { createdAt: 'desc' },
    });

    return res.status(200).json({ status: 'success', data: { properties } });
  } catch (error) {
    return next(error);
  }
}

module.exports = {
  bookAppointment,
  uploadAppointmentDocuments,
  listAppointments,
  getAppointment,
  listProperties,
};
