/**
 * Cryptography utilities (Backend_Roadmap.md Phase 2).
 *
 * Two distinct primitives with two distinct jobs — never interchange them:
 *
 *   1. AES-256-GCM  — REVERSIBLE. Encrypts the IPFS CID before it touches
 *                     PostgreSQL, so an authorised Registrar can decrypt it later.
 *   2. SHA-256      — ONE-WAY. Produces `docHash`, the integrity fingerprint
 *                     anchored on-chain.
 *
 * Rules.md §7.2 (exact pipeline):
 *   upload buffer -> IPFS -> CID
 *   CID           -> AES-256-GCM -> encryptedCid  (stored)
 *   raw buffer    -> SHA-256      -> docHash      (stored + anchored)
 *
 * Rules.md §4 forbids "using SHA-256 to hide CIDs" and "using JWT to encrypt
 * CIDs" — this module obeys both.
 *
 * DECISION D-004: SHA-256 is applied to the file buffer ONLY. It is never
 * applied to the CID. Do not add a hashCID() helper.
 */

'use strict';

const crypto = require('crypto');
const env = require('../config/env');

const ALGORITHM = 'aes-256-gcm';
const IV_BYTES = 12; // 96-bit nonce — the GCM standard
const AUTH_TAG_BYTES = 16;
const HEX_64 = /^[0-9a-fA-F]{64}$/;

/**
 * Resolve the 32-byte AES key from `CID_ENCRYPTION_KEY` (64 hex chars).
 * Fails loudly rather than silently generating an ephemeral key — an ephemeral
 * key would make previously stored CIDs permanently undecryptable.
 */
function getKey() {
  const raw = env.cidEncryptionKey;

  if (!raw) {
    throw new Error(
      'CID_ENCRYPTION_KEY is not set. Generate one with:\n' +
        '  node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'hex\'))"',
    );
  }

  if (!HEX_64.test(raw)) {
    throw new Error(
      'CID_ENCRYPTION_KEY must be exactly 64 hexadecimal characters (32 bytes).',
    );
  }

  return Buffer.from(raw, 'hex');
}

/**
 * Encrypt a value (intended for IPFS CIDs).
 *
 * @param {string} plaintext
 * @returns {string} `iv:authTag:encryptedHex`
 */
function encryptCID(plaintext) {
  if (typeof plaintext !== 'string' || plaintext.length === 0) {
    throw new TypeError('encryptCID expects a non-empty string.');
  }

  const key = getKey();
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);

  const encrypted = Buffer.concat([
    cipher.update(plaintext, 'utf8'),
    cipher.final(),
  ]);

  const authTag = cipher.getAuthTag();

  return [
    iv.toString('hex'),
    authTag.toString('hex'),
    encrypted.toString('hex'),
  ].join(':');
}

/**
 * Decrypt a value produced by {@link encryptCID}.
 * Throws if the payload is malformed or the auth tag does not verify — an
 * authentication failure means the ciphertext was tampered with.
 *
 * @param {string} encryptedString `iv:authTag:encryptedHex`
 * @returns {string} the original plaintext
 */
function decryptCID(encryptedString) {
  if (typeof encryptedString !== 'string') {
    throw new TypeError('decryptCID expects a string.');
  }

  const parts = encryptedString.split(':');
  if (parts.length !== 3) {
    throw new Error('Malformed encrypted CID: expected "iv:authTag:ciphertext".');
  }

  const [ivHex, tagHex, dataHex] = parts;

  const iv = Buffer.from(ivHex, 'hex');
  const authTag = Buffer.from(tagHex, 'hex');
  const data = Buffer.from(dataHex, 'hex');

  if (iv.length !== IV_BYTES) throw new Error('Malformed encrypted CID: bad IV length.');
  if (authTag.length !== AUTH_TAG_BYTES) {
    throw new Error('Malformed encrypted CID: bad auth tag length.');
  }

  const decipher = crypto.createDecipheriv(ALGORITHM, getKey(), iv);
  decipher.setAuthTag(authTag);

  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
}

/**
 * SHA-256 digest of the EXACT bytes provided.
 *
 * Accepts a Buffer (raw uploaded file) or a string. Strings are hashed as UTF-8.
 * The bytes must never be transformed, re-encoded, or regenerated before
 * hashing (Rules.md §7.2, Architecture.md §20).
 *
 * @param {Buffer|string} bufferOrString
 * @returns {string} 64-character lowercase hex digest
 */
function generateSHA256(bufferOrString) {
  if (bufferOrString === undefined || bufferOrString === null) {
    throw new TypeError('generateSHA256 expects a Buffer or string.');
  }

  if (!Buffer.isBuffer(bufferOrString) && typeof bufferOrString !== 'string') {
    throw new TypeError('generateSHA256 expects a Buffer or string.');
  }

  return crypto.createHash('sha256').update(bufferOrString).digest('hex');
}

module.exports = {
  encryptCID,
  decryptCID,
  generateSHA256,
  ALGORITHM,
};
