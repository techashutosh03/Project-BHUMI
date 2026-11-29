/**
 * HQ state dashboard controller (Backend_Roadmap.md Phase 7).
 *
 * Oversight only. HQ does NOT approve or reject transactions — that stays with
 * the operational Registrar. Phase 7 introduces no schema changes; it aggregates
 * the models established in Phases 1–6.
 */

'use strict';

const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { prisma } = require('../config/db');

const BCRYPT_ROUNDS = 12;

function badRequest(res, message, status = 400) {
  return res.status(status).json({ status: 'error', message });
}

// ---------------------------------------------------------------------------
// GET /api/hq/stats
// ---------------------------------------------------------------------------

async function getStats(req, res, next) {
  try {
    const [
      totalMutations,
      pendingAppointments,
      paidAppointments,
      rejectedAppointments,
      anchoredCount,
      syncedCount,
      syncFailures,
      royaltyAgg,
      propertyCount,
      citizenCount,
      registrarCount,
    ] = await Promise.all([
      prisma.appointment.count({ where: { status: 'COMPLETED' } }),
      prisma.appointment.count({ where: { status: { notIn: ['COMPLETED', 'REJECTED'] } } }),
      prisma.appointment.count({ where: { status: 'PAID' } }),
      prisma.appointment.count({ where: { status: 'REJECTED' } }),
      prisma.blockchainRecord.count(),
      prisma.blockchainRecord.count({ where: { status: 'SYNCED' } }),
      prisma.blockchainRecord.count({ where: { status: 'SYNC_FAILED' } }),
      prisma.payment.aggregate({
        where: { status: 'SUCCESS' },
        _sum: { royaltyAmountInr: true },
      }),
      prisma.property.count({ where: { isActive: true } }),
      prisma.user.count({ where: { role: 'CITIZEN' } }),
      prisma.user.count({ where: { role: 'REGISTRAR' } }),
    ]);

    return res.status(200).json({
      status: 'success',
      data: {
        appointments: {
          total: totalMutations + pendingAppointments + paidAppointments + rejectedAppointments,
          completedMutations: totalMutations,
          pending: pendingAppointments,
          awaitingBlockchain: paidAppointments,
          rejected: rejectedAppointments,
        },
        blockchain: {
          anchored: anchoredCount,
          synced: syncedCount,
          syncFailures,
        },
        revenue: {
          totalRoyaltyCollectedInr: royaltyAgg._sum.royaltyAmountInr || 0,
        },
        registry: {
          activeProperties: propertyCount,
          citizens: citizenCount,
          registrars: registrarCount,
        },
      },
    });
  } catch (error) {
    return next(error);
  }
}

// ---------------------------------------------------------------------------
// GET /api/hq/registrars
// ---------------------------------------------------------------------------

async function listRegistrars(req, res, next) {
  try {
    const registrars = await prisma.user.findMany({
      where: { role: 'REGISTRAR' },
      select: {
        id: true,
        name: true,
        email: true,
        phone: true,
        isActive: true,
        createdAt: true,
      },
      orderBy: { createdAt: 'asc' },
    });

    // Processed / rejected counts per registrar.
    const processed = await prisma.appointment.groupBy({
      by: ['registrarId', 'status'],
      where: { registrarId: { not: null } },
      _count: { _all: true },
    });

    const byRegistrar = new Map();
    for (const row of processed) {
      if (!row.registrarId) continue;
      if (!byRegistrar.has(row.registrarId)) {
        byRegistrar.set(row.registrarId, { processed: 0, completed: 0, rejected: 0 });
      }
      const bucket = byRegistrar.get(row.registrarId);
      bucket.processed += row._count._all;
      if (row.status === 'COMPLETED') bucket.completed += row._count._all;
      if (row.status === 'REJECTED') bucket.rejected += row._count._all;
    }

    const data = registrars.map((r) => ({
      ...r,
      ...(byRegistrar.get(r.id) || { processed: 0, completed: 0, rejected: 0 }),
    }));

    return res.status(200).json({ status: 'success', data: { registrars: data } });
  } catch (error) {
    return next(error);
  }
}

// ---------------------------------------------------------------------------
// POST /api/hq/registrars
// ---------------------------------------------------------------------------

/**
 * Creates a REGISTRAR account. Registrars cannot self-register or use Google
 * Sign-In (Rules.md §5.1/§5.2) — HQ is the only provisioning path.
 *
 * If no password is supplied, a strong temporary one is generated and returned
 * exactly once in the response. It is never emailed or logged.
 */
async function createRegistrar(req, res, next) {
  try {
    const { name, email, password, phone } = req.body || {};

    if (!name || !String(name).trim()) return badRequest(res, 'Name is required.');
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email))) {
      return badRequest(res, 'A valid email is required.');
    }

    const normalizedEmail = String(email).trim().toLowerCase();

    const existing = await prisma.user.findUnique({ where: { email: normalizedEmail } });
    if (existing) return badRequest(res, 'An account with this email already exists.', 409);

    const temporary = !password;
    const plaintext = temporary
      ? crypto.randomBytes(12).toString('base64url')
      : String(password);

    if (plaintext.length < 8) {
      return badRequest(res, 'Password must be at least 8 characters.');
    }

    const hashed = await bcrypt.hash(plaintext, BCRYPT_ROUNDS);

    const registrar = await prisma.user.create({
      data: {
        name: String(name).trim(),
        email: normalizedEmail,
        password: hashed,
        phone: phone ? String(phone).trim() : null,
        role: 'REGISTRAR', // hardcoded — never from the body
        isActive: true,
      },
      select: { id: true, name: true, email: true, phone: true, role: true, isActive: true, createdAt: true },
    });

    return res.status(201).json({
      status: 'success',
      message: temporary
        ? 'Registrar created. Share the temporary password securely — it is shown only once.'
        : 'Registrar created.',
      data: {
        registrar,
        ...(temporary ? { temporaryPassword: plaintext } : {}),
      },
    });
  } catch (error) {
    return next(error);
  }
}

// ---------------------------------------------------------------------------
// PATCH /api/hq/registrars/:id/status
// ---------------------------------------------------------------------------

async function setRegistrarStatus(req, res, next) {
  try {
    const { id } = req.params;
    const { isActive } = req.body || {};

    if (typeof isActive !== 'boolean') {
      return badRequest(res, 'isActive (boolean) is required.');
    }

    const registrar = await prisma.user.findUnique({ where: { id } });
    if (!registrar) return badRequest(res, 'Registrar not found.', 404);
    if (registrar.role !== 'REGISTRAR') {
      return badRequest(res, 'This user is not a REGISTRAR.', 409);
    }

    const updated = await prisma.user.update({
      where: { id },
      data: { isActive },
      select: { id: true, name: true, email: true, isActive: true },
    });

    return res.status(200).json({ status: 'success', data: { registrar: updated } });
  } catch (error) {
    return next(error);
  }
}

// ---------------------------------------------------------------------------
// GET /api/hq/audit-logs
// ---------------------------------------------------------------------------

/**
 * Paginated feed of VerificationLog and BlockchainRecord entries.
 * (Phase 7 adds no audit table — these two ARE the audit trail.)
 */
async function getAuditLogs(req, res, next) {
  try {
    const page = Math.max(Number.parseInt(req.query.page || '1', 10) || 1, 1);
    const limit = Math.min(Math.max(Number.parseInt(req.query.limit || '25', 10) || 25, 1), 100);
    const skip = (page - 1) * limit;

    const [verifications, verificationTotal, anchors, anchorTotal] = await Promise.all([
      prisma.verificationLog.findMany({
        include: {
          appointment: { select: { id: true, status: true, property: { select: { khasraNumber: true } } } },
          registrar: { select: { id: true, name: true, email: true } },
        },
        orderBy: { verifiedAt: 'desc' },
        skip,
        take: limit,
      }),
      prisma.verificationLog.count(),
      prisma.blockchainRecord.findMany({
        include: { appointment: { select: { id: true, status: true } } },
        orderBy: { anchoredAt: 'desc' },
        skip,
        take: limit,
      }),
      prisma.blockchainRecord.count(),
    ]);

    const events = [
      ...verifications.map((v) => ({
        type: 'VERIFICATION',
        at: v.verifiedAt,
        khasraNumber: v.appointment?.property?.khasraNumber ?? null,
        appointmentId: v.appointmentId,
        registrar: v.registrar,
        appointmentStatus: v.appointment?.status ?? null,
        detail: {
          offlinePresenceVerified: v.offlinePresenceVerified,
          ekycVerified: v.ekycVerified,
          docsVerified: v.docsVerified,
          mapAndChaturSeemaVerified: v.mapAndChaturSeemaVerified,
          generatedKhasraNumber: v.generatedKhasraNumber,
          remarks: v.remarks,
        },
      })),
      ...anchors.map((a) => ({
        type: 'BLOCKCHAIN_ANCHOR',
        at: a.anchoredAt,
        khasraNumber: a.khasraNumber,
        appointmentId: a.appointmentId,
        registrar: null,
        appointmentStatus: a.appointment?.status ?? null,
        detail: {
          txHash: a.txHash,
          blockNumber: a.blockNumber,
          syncStatus: a.status,
          gasUsed: a.gasUsed,
          failureReason: a.failureReason,
        },
      })),
    ].sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime());

    return res.status(200).json({
      status: 'success',
      data: {
        events: events.slice(0, limit),
        pagination: {
          page,
          limit,
          verificationTotal,
          anchorTotal,
          totalEvents: verificationTotal + anchorTotal,
        },
      },
    });
  } catch (error) {
    return next(error);
  }
}

// ---------------------------------------------------------------------------
// GET /api/hq/sync-failures   (reconciliation queue — D-002)
// ---------------------------------------------------------------------------

/** Surfaces confirmed-but-unsynced records so they can be repaired. */
async function getSyncFailures(req, res, next) {
  try {
    const records = await prisma.blockchainRecord.findMany({
      where: { status: { in: ['CONFIRMED', 'SYNC_FAILED'] } },
      include: { appointment: { select: { id: true, status: true } } },
      orderBy: { anchoredAt: 'asc' },
    });

    return res.status(200).json({ status: 'success', data: { records } });
  } catch (error) {
    return next(error);
  }
}

module.exports = {
  getStats,
  listRegistrars,
  createRegistrar,
  setRegistrarStatus,
  getAuditLogs,
  getSyncFailures,
};
