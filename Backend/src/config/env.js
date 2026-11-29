/**
 * Centralized environment variable loader and validator.
 *
 * Loads `.env` exactly once at process start, then exposes a frozen config
 * object. Missing REQUIRED variables fail fast at boot rather than at the
 * first request — a misconfigured server should never start.
 *
 * Secrets handled here are backend-only (Rules.md §8.2). Nothing in this file
 * may ever be surfaced to the client or prefixed with VITE_.
 */

'use strict';

const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../../.env') });

const isProduction = process.env.NODE_ENV === 'production';

/**
 * Required in every environment. Phase 1+ variables are intentionally NOT
 * required yet — this keeps Phase 0 bootable before those phases exist.
 */
const REQUIRED = ['DATABASE_URL'];

/**
 * Required only once the owning phase lands. Listed here so that the gap is
 * documented in code rather than discovered at runtime.
 *
 * Phase 1: JWT_SECRET
 * Phase 2: CID_ENCRYPTION_KEY (64 hex chars), PINATA_JWT, PINATA_GATEWAY
 * Phase 5: RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET when PAYMENT_MODE=RAZORPAY
 * Phase 6: GOVERNMENT_RPC, SMART_CONTRACT_ADDRESS, GOV_WALLET_PRIVATE_KEY
 */
const REQUIRED_BY_PHASE = {
  1: ['JWT_SECRET'],
  2: ['CID_ENCRYPTION_KEY', 'PINATA_JWT', 'PINATA_GATEWAY'],
};

function assertRequired() {
  const missing = REQUIRED.filter((key) => !process.env[key] || !process.env[key].trim());

  if (missing.length > 0) {
    throw new Error(
      `Missing required environment variable(s): ${missing.join(', ')}. ` +
        'Copy Backend/.env.example to Backend/.env and fill them in.',
    );
  }
}

/** Parse a comma-separated origin allow-list. */
function parseOrigins(raw) {
  if (!raw || !raw.trim()) return ['http://localhost:5173'];
  return raw
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
}

assertRequired();

const env = Object.freeze({
  nodeEnv: process.env.NODE_ENV || 'development',
  isProduction,
  // Only "development" gets the stack traces. `test` must behave like
  // production here, otherwise the error-handler contract cannot be asserted.
  isDevelopment: (process.env.NODE_ENV || 'development') === 'development',

  port: Number.parseInt(process.env.PORT || '5000', 10),

  corsOrigins: parseOrigins(process.env.CORS_ORIGIN),

  databaseUrl: process.env.DATABASE_URL,

  logLevel: process.env.LOG_LEVEL || 'info',

  // Phase 1 — declared, not yet required
  jwtSecret: process.env.JWT_SECRET,
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '7d',

  // Phase 2 — declared, not yet required
  cidEncryptionKey: process.env.CID_ENCRYPTION_KEY,
  pinataJwt: process.env.PINATA_JWT,
  pinataGateway: process.env.PINATA_GATEWAY,

  // Phase 5 — declared, not yet required
  paymentMode: process.env.PAYMENT_MODE || 'SIMULATED',

  // Phase 6 — declared, not yet required
  blockchainRpcUrl: process.env.BLOCKCHAIN_RPC_URL,
  smartContractAddress: process.env.SMART_CONTRACT_ADDRESS,
  govWalletPrivateKey: process.env.GOV_WALLET_PRIVATE_KEY,
});

module.exports = env;
