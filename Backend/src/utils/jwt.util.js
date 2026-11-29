/**
 * JWT signing and verification helpers (Backend_Roadmap.md Phase 1).
 *
 * Pure, stateless functions only. No database access, no HTTP concerns.
 */

'use strict';

const jwt = require('jsonwebtoken');
const env = require('../config/env');

/**
 * Sign an access token.
 * The payload intentionally carries only identity + role. Never put KYC data,
 * documents or secrets in a JWT — the client can read it.
 *
 * @param {{ sub: string, role: string }} payload
 * @returns {string}
 */
function signToken(payload) {
  if (!env.jwtSecret) {
    throw new Error('JWT_SECRET is not configured. Set it in Backend/.env.');
  }
  return jwt.sign(payload, env.jwtSecret, {
    expiresIn: env.jwtExpiresIn,
  });
}

/**
 * Verify an access token.
 * Throws `JsonWebTokenError` / `TokenExpiredError` on failure.
 *
 * @param {string} token
 * @returns {{ sub: string, role: string, iat: number, exp: number }}
 */
function verifyToken(token) {
  if (!env.jwtSecret) {
    throw new Error('JWT_SECRET is not configured. Set it in Backend/.env.');
  }
  return jwt.verify(token, env.jwtSecret);
}

module.exports = { signToken, verifyToken };
