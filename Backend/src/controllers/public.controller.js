/**
 * Public verification controller (Backend_Roadmap.md Phase 6).
 *
 * Compares the off-chain PostgreSQL record against the on-chain hash to detect
 * tampering.
 *
 * Rules.md §7.4 — minimum public exposure. This endpoint returns ONLY:
 *   verification status, Khasra metadata, and the on-chain hash match.
 * It never returns Aadhaar, PAN, phone numbers, emails, or KYC links.
 */

'use strict';

const { prisma } = require('../config/db');
const { verifyKhasraOnChain, toBytes32 } = require('../services/blockchain.service');

/**
 * GET /api/verify/:khasraNumber
 */
async function verifyKhasra(req, res, next) {
  try {
    const { khasraNumber } = req.params;

    if (!khasraNumber || !String(khasraNumber).trim()) {
      return res.status(400).json({ status: 'error', message: 'khasraNumber is required.' });
    }

    const khasra = String(khasraNumber).trim();

    const property = await prisma.property.findUnique({
      where: { khasraNumber: khasra },
      select: {
        khasraNumber: true,
        parentKhasra: true,
        district: true,
        tehsil: true,
        village: true,
        totalArea: true,
        areaUnit: true,
        isActive: true,
        createdAt: true,
      },
    });

    if (!property) {
      return res.status(404).json({
        status: 'error',
        message: 'No record found for this Khasra number.',
      });
    }

    // The anchored record for this Khasra (latest confirmed).
    const record = await prisma.blockchainRecord.findFirst({
      where: { khasraNumber: khasra },
      orderBy: { anchoredAt: 'desc' },
      select: {
        txHash: true,
        blockNumber: true,
        docHash: true,
        status: true,
        anchoredAt: true,
      },
    });

    if (!record) {
      // Known off-chain, but never anchored — legitimately possible.
      return res.status(200).json({
        status: 'success',
        data: {
          khasraNumber: khasra,
          property: {
            parentKhasra: property.parentKhasra,
            district: property.district,
            tehsil: property.tehsil,
            village: property.village,
            totalArea: property.totalArea,
            areaUnit: property.areaUnit,
            isActive: property.isActive,
          },
          anchored: false,
          verified: false,
          message: 'Record exists in the registry but has no blockchain anchor.',
        },
      });
    }

    // --- On-chain comparison
    let onChain = { onChain: false };
    let chainError = null;

    try {
      onChain = await verifyKhasraOnChain(khasra);
    } catch (err) {
      // Blockchain unreachable should not fail verification outright; report it.
      chainError = err.message;
    }

    let verified = false;
    let tampered = false;

    if (onChain.onChain && onChain.documentHash) {
      try {
        const chainHash = String(onChain.documentHash).toLowerCase();
        const localHash = toBytes32(record.docHash);
        verified = chainHash === localHash;
        tampered = !verified;
      } catch (_) {
        verified = false;
      }
    }

    return res.status(200).json({
      status: 'success',
      data: {
        khasraNumber: khasra,
        property: {
          parentKhasra: property.parentKhasra,
          district: property.district,
          tehsil: property.tehsil,
          village: property.village,
          totalArea: property.totalArea,
          areaUnit: property.areaUnit,
          isActive: property.isActive,
        },
        anchored: true,
        verified,
        tampered,
        onChainMatch: onChain.onChain ? verified : null,
        blockchain: {
          txHash: record.txHash,
          blockNumber: record.blockNumber,
          syncStatus: record.status,
          anchoredAt: record.anchoredAt,
        },
        chainError,
        message: verified
          ? 'Record verified against the blockchain.'
          : tampered
            ? 'HASH MISMATCH — the off-chain record does not match the blockchain. Flagged for investigation.'
            : 'Record anchored, but on-chain comparison was not possible.',
      },
    });
  } catch (error) {
    return next(error);
  }
}

module.exports = { verifyKhasra };
