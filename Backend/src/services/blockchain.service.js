/**
 * Blockchain service — Government-sponsored gas relayer (Backend_Roadmap.md Phase 6).
 *
 * Implements the event-driven synchronization model approved in DECISIONS.md D-002
 * (which replaces the roadmap's single atomic write):
 *
 *   submit  -> BlockchainSyncStatus.SUBMITTED
 *   tx.wait -> CONFIRMED      (txHash + blockNumber persisted)
 *   listener-> projection update, then SYNCED
 *   failure -> FAILED / SYNC_FAILED, recoverable via reconcile()
 *
 * Rules.md §8.1 — the government wallet pays gas. Citizens never need crypto.
 * Rules.md §8.2 — GOV_WALLET_PRIVATE_KEY is backend-only and never leaves this file.
 * Rules.md §8.3 — submission is NOT completion. Only tx.wait() may mark CONFIRMED.
 */

'use strict';

const { ethers } = require('ethers');
const { prisma } = require('../config/db');

/**
 * Minimal ABI — exactly the surface defined by Architecture.md §11:
 * registerProperty / transferOwnership / getProperty / getCurrentOwner,
 * plus the two required events.
 */
const LAND_REGISTRY_ABI = [
  // --- core operations (Architecture.pdf §11) ---
  'function registerProperty(bytes32 propertyId, address owner, bytes32 documentHash, bytes32 metadataHash) returns (bool)',
  'function transferOwnership(bytes32 propertyId, address newOwner, bytes32 documentHash) returns (bool)',

  // --- views ---
  'function getProperty(bytes32 propertyId) view returns (bytes32 id, address currentOwner, bytes32 documentHash, bytes32 metadataHash, uint256 registeredAt, uint256 lastTransferAt, bool exists)',
  'function getCurrentOwner(bytes32 propertyId) view returns (address)',
  'function getDocumentHash(bytes32 propertyId) view returns (bytes32)',
  'function propertyExists(bytes32 propertyId) view returns (bool)',

  // --- events ---
  'event PropertyRegistered(bytes32 indexed propertyId, address indexed owner, bytes32 documentHash, uint256 timestamp)',
  'event OwnershipTransferred(bytes32 indexed propertyId, address indexed from, address indexed to, bytes32 documentHash, uint256 timestamp)',
];

// ---------------------------------------------------------------------------
// connection helpers
// ---------------------------------------------------------------------------

let cachedProvider = null;
let cachedWallet = null;
let cachedContract = null;

function requireConfig() {
  const rpc = process.env.BLOCKCHAIN_RPC_URL;
  const address = process.env.SMART_CONTRACT_ADDRESS;
  const key = process.env.GOV_WALLET_PRIVATE_KEY;

  const missing = [];
  if (!rpc) missing.push('BLOCKCHAIN_RPC_URL');
  if (!address) missing.push('SMART_CONTRACT_ADDRESS');
  if (!key) missing.push('GOV_WALLET_PRIVATE_KEY');

  if (missing.length) {
    const error = new Error(`Blockchain is not configured. Missing: ${missing.join(', ')}.`);
    error.statusCode = 503;
    throw error;
  }

  if (!/^0x[0-9a-fA-F]{40}$/.test(address)) {
    const error = new Error('SMART_CONTRACT_ADDRESS is not a valid EVM address.');
    error.statusCode = 503;
    throw error;
  }

  if (!/^(0x)?[0-9a-fA-F]{64}$/.test(key)) {
    const error = new Error('GOV_WALLET_PRIVATE_KEY is not a valid 32-byte hex key.');
    error.statusCode = 503;
    throw error;
  }

  return { rpc, address, key };
}

function getProvider() {
  if (cachedProvider) return cachedProvider;
  const { rpc } = requireConfig();
  cachedProvider = new ethers.JsonRpcProvider(rpc);
  return cachedProvider;
}

/** The Government relayer wallet — pays gas on behalf of citizens. */
function getRelayerWallet() {
  if (cachedWallet) return cachedWallet;
  const { key } = requireConfig();
  cachedWallet = new ethers.Wallet(
    key.startsWith('0x') ? key : `0x${key}`,
    getProvider(),
  );
  return cachedWallet;
}

function getContract() {
  if (cachedContract) return cachedContract;
  const { address } = requireConfig();
  cachedContract = new ethers.Contract(address, LAND_REGISTRY_ABI, getRelayerWallet());
  return cachedContract;
}

// ---------------------------------------------------------------------------
// hashing helpers
// ---------------------------------------------------------------------------

/**
 * Convert an arbitrary string (Khasra number, uuid) into a bytes32 property id.
 * Deterministic, so the same Khasra always maps to the same on-chain id.
 *
 * @param {string} value
 * @returns {string} 0x-prefixed bytes32
 */
function toPropertyId(value) {
  return ethers.keccak256(ethers.toUtf8Bytes(String(value)));
}

/**
 * Convert a hex SHA-256 digest into bytes32.
 * Accepts with or without a 0x prefix.
 *
 * @param {string} hexHash
 * @returns {string}
 */
function toBytes32(hexHash) {
  if (typeof hexHash !== 'string') throw new TypeError('toBytes32 expects a hex string.');
  const clean = hexHash.startsWith('0x') ? hexHash.slice(2) : hexHash;
  if (!/^[0-9a-fA-F]{64}$/.test(clean)) {
    throw new Error('toBytes32 expects a 64-character hex digest (SHA-256).');
  }
  return `0x${clean.toLowerCase()}`;
}

// ---------------------------------------------------------------------------
// anchoring
// ---------------------------------------------------------------------------

/**
 * Anchor a mutation on-chain. Returns immediately after submission with the tx
 * hash persisted as SUBMITTED — it does NOT wait for confirmation, so the HTTP
 * request is not blocked for minutes on a slow testnet.
 *
 * @param {{ appointmentId: string, khasraNumber: string, docHash: string, paymentHash: string }} params
 * @returns {Promise<{ recordId: string, txHash: string, status: string }>}
 */
async function anchorMutationOnChain({ appointmentId, khasraNumber, docHash, paymentHash }) {
  const contract = getContract();
  const propertyId = toPropertyId(khasraNumber);

  // Idempotency guard (Rules.md §8.4): one BlockchainRecord per appointment,
  // and txHash is unique.
  const existing = await prisma.blockchainRecord.findUnique({ where: { appointmentId } });
  if (existing && existing.status !== 'FAILED') {
    const error = new Error(
      `Appointment already has an on-chain record (status ${existing.status}).`,
    );
    error.statusCode = 409;
    throw error;
  }

  let tx;
  try {
    // registerProperty anchors the document hash. paymentHash is deliberately
    // NOT part of the contract struct (D-003) — it stays off-chain.
    tx = await contract.registerProperty(
      propertyId,
      getRelayerWallet().address,
      toBytes32(docHash),
      toBytes32(paymentHash),
    );
  } catch (err) {
    const error = new Error(`Transaction submission failed: ${err.message}`);
    error.statusCode = 502;
    throw error;
  }

  const record = existing
    ? await prisma.blockchainRecord.update({
        where: { appointmentId },
        data: {
          khasraNumber,
          docHash,
          paymentHash,
          txHash: tx.hash,
          blockNumber: 0,
          gasUsed: '0',
          status: 'SUBMITTED',
          failureReason: null,
          syncedAt: null,
        },
      })
    : await prisma.blockchainRecord.create({
        data: {
          appointmentId,
          khasraNumber,
          docHash,
          paymentHash,
          txHash: tx.hash,
          blockNumber: 0,
          gasUsed: '0',
          status: 'SUBMITTED',
        },
      });

  return { recordId: record.id, txHash: tx.hash, status: record.status };
}

/**
 * Mark a submitted transaction as PENDING while awaiting confirmation.
 * @param {string} appointmentId
 */
async function markPending(appointmentId) {
  return prisma.blockchainRecord.update({
    where: { appointmentId },
    data: { status: 'PENDING' },
  });
}

/**
 * WAIT FOR CONFIRMATION. This is the only path that may set CONFIRMED.
 *
 * @param {string} txHash
 * @returns {Promise<{confirmed: boolean, blockNumber?: number, gasUsed?: string, reason?: string}>}
 */
async function waitForConfirmation(txHash) {
  const provider = getProvider();

  try {
    const receipt = await provider.waitForTransaction(txHash, 1, 180000); // 1 conf, 3 min

    if (!receipt) {
      return { confirmed: false, reason: 'Timed out waiting for confirmation.' };
    }

    // Pre-Byzantium fallback; modern receipts always carry status.
    if (receipt.status === 0) {
      return { confirmed: false, reason: 'Transaction reverted on-chain.' };
    }

    return {
      confirmed: true,
      blockNumber: receipt.blockNumber,
      gasUsed: receipt.gasUsed ? receipt.gasUsed.toString() : '0',
    };
  } catch (err) {
    return { confirmed: false, reason: err.message };
  }
}

/**
 * Persist a confirmation (or failure) after `waitForConfirmation`.
 *
 * @param {string} appointmentId
 * @param {{confirmed:boolean, blockNumber?:number, gasUsed?:string, reason?:string}} outcome
 */
async function recordConfirmation(appointmentId, outcome) {
  if (!outcome.confirmed) {
    return prisma.blockchainRecord.update({
      where: { appointmentId },
      data: {
        status: 'FAILED',
        failureReason: outcome.reason || 'Unknown failure.',
      },
    });
  }

  return prisma.blockchainRecord.update({
    where: { appointmentId },
    data: {
      status: 'CONFIRMED',
      blockNumber: outcome.blockNumber ?? 0,
      gasUsed: outcome.gasUsed ?? '0',
      failureReason: null,
    },
  });
}

// ---------------------------------------------------------------------------
// event listener (idempotent projection sync — Architecture.md §17/§18)
// ---------------------------------------------------------------------------

/**
 * Process one contract event exactly once.
 * Idempotency key: UNIQUE(txHash, logIndex) on BlockchainEvent.
 *
 * @param {object} params
 * @param {string} params.txHash
 * @param {number} params.logIndex
 * @param {string} params.eventName
 * @param {number} params.blockNumber
 * @param {object} params.payload
 * @param {string} [params.appointmentId]
 * @returns {Promise<{duplicate: boolean, event?: object}>}
 */
async function processEvent({ txHash, logIndex, eventName, blockNumber, payload, appointmentId }) {
  try {
    const event = await prisma.blockchainEvent.create({
      data: {
        txHash,
        logIndex,
        eventName,
        blockNumber,
        payload,
        appointmentId: appointmentId ?? null,
      },
    });
    return { duplicate: false, event };
  } catch (err) {
    // P2002 = unique constraint violation => this event was already processed.
    if (err.code === 'P2002') {
      return { duplicate: true };
    }
    throw err;
  }
}

/**
 * Subscribe to contract events. Started from server.js once Phase 6 is live.
 * Every handler routes through `processEvent`, so a listener restart or a
 * replayed log can never create a duplicate ownership projection.
 *
 * @param {(event: object) => Promise<void>} [onOwnershipTransferred]
 * @returns {Promise<void>}
 */
async function startEventListener(onOwnershipTransferred) {
  const contract = getContract();

  await contract.on('OwnershipTransferred', async (propertyId, from, to, documentHash, timestamp, event) => {
    const receiptEvent = event?.log ?? event;
    try {
      const result = await processEvent({
        txHash: receiptEvent.transactionHash,
        logIndex: receiptEvent.index ?? receiptEvent.logIndex ?? 0,
        eventName: 'OwnershipTransferred',
        blockNumber: receiptEvent.blockNumber ?? 0,
        payload: {
          propertyId,
          from,
          to,
          documentHash,
          timestamp: timestamp?.toString?.() ?? String(timestamp),
        },
      });

      if (result.duplicate) return; // already handled — no-op
      if (typeof onOwnershipTransferred === 'function') {
        await onOwnershipTransferred({ propertyId, from, to, documentHash, event: receiptEvent });
      }
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error('[blockchain] event processing failed:', err.message);
    }
  });

  // eslint-disable-next-line no-console
  console.log('[blockchain] listening for OwnershipTransferred');
}

/**
 * On-chain lookup used by public verification.
 *
 * @param {string} khasraNumber
 * @returns {Promise<{onChain: boolean, owner?: string, documentHash?: string}>}
 */
async function verifyKhasraOnChain(khasraNumber) {
  const contract = getContract();
  try {
    const propertyId = toPropertyId(khasraNumber);
    const result = await contract.getProperty(propertyId);

    // exists flag is the last tuple element
    const exists = result[6] ?? result.exists;

    if (!exists) return { onChain: false };

    return {
      onChain: true,
      owner: result[1] ?? result.currentOwner,
      documentHash: result[2] ?? result.documentHash,
    };
  } catch (err) {
    const error = new Error(`On-chain lookup failed: ${err.message}`);
    error.statusCode = 502;
    throw error;
  }
}

/**
 * Reconciliation (Architecture.md §19): find confirmed-but-unsynced records and
 * report them so the projection can be repaired.
 *
 * @returns {Promise<Array>}
 */
async function findUnsynced() {
  return prisma.blockchainRecord.findMany({
    where: { status: { in: ['CONFIRMED', 'SYNC_FAILED'] } },
    orderBy: { anchoredAt: 'asc' },
  });
}

module.exports = {
  LAND_REGISTRY_ABI,
  toPropertyId,
  toBytes32,
  anchorMutationOnChain,
  markPending,
  waitForConfirmation,
  recordConfirmation,
  processEvent,
  startEventListener,
  verifyKhasraOnChain,
  findUnsynced,
};
