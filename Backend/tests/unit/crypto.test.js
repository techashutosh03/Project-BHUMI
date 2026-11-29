/**
 * Unit tests — crypto.util.js
 *
 * Covers Architecture.md §40 ("hashing service") and the D-004 invariant:
 * SHA-256 is never applied to a CID to hide it.
 *
 * encryptCID returns a single colon-delimited string: "iv:authTag:ciphertext".
 */

'use strict';

require('../helpers/env');

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

const { encryptCID, decryptCID, generateSHA256, ALGORITHM } = require('../../src/utils/crypto.util');

const parts = (sealed) => sealed.split(':');

test('ALGORITHM is AES-256-GCM', () => {
  assert.equal(ALGORITHM, 'aes-256-gcm');
});

test('encryptCID returns iv:authTag:ciphertext', () => {
  const sealed = encryptCID('QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG');
  const [iv, tag, data] = parts(sealed);

  assert.equal(parts(sealed).length, 3);
  assert.equal(iv.length, 24, 'IV is 12 bytes -> 24 hex chars');
  assert.equal(tag.length, 32, 'auth tag is 16 bytes -> 32 hex chars');
  assert.ok(data.length > 0);
});

test('encryptCID round-trips through decryptCID', () => {
  const cid = 'QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG';
  assert.equal(decryptCID(encryptCID(cid)), cid);
});

test('round-trip survives unicode and long payloads', () => {
  const payloads = ['क', 'भूमि-रिकॉर्ड-१२५/१', 'x'.repeat(5000), 'emoji-🏞️-cid'];
  for (const p of payloads) {
    assert.equal(decryptCID(encryptCID(p)), p);
  }
});

test('encryption is non-deterministic (fresh IV per call)', () => {
  const a = encryptCID('QmSameCidTwice');
  const b = encryptCID('QmSameCidTwice');

  assert.notEqual(parts(a)[0], parts(b)[0], 'IVs must differ');
  assert.notEqual(a, b);
  assert.equal(decryptCID(a), decryptCID(b));
});

test('tampering with the ciphertext fails the auth tag', () => {
  const [iv, tag, data] = parts(encryptCID('QmTamperMe'));

  const bytes = Buffer.from(data, 'hex');
  bytes[0] ^= 0xff;
  const tampered = [iv, tag, bytes.toString('hex')].join(':');

  assert.throws(() => decryptCID(tampered));
});

test('a mismatched auth tag is rejected', () => {
  const [iv, , data] = parts(encryptCID('QmAuthTag'));
  assert.throws(() => decryptCID([iv, '00'.repeat(16), data].join(':')));
});

test('malformed payloads are rejected with a clear message', () => {
  assert.throws(() => decryptCID('not-a-valid-payload'), /Malformed encrypted CID/);
  assert.throws(() => decryptCID('aa:bb'), /Malformed encrypted CID/);
  assert.throws(() => decryptCID(123), TypeError);
});

test('encryptCID rejects empty or non-string input', () => {
  assert.throws(() => encryptCID(''), TypeError);
  assert.throws(() => encryptCID(null), TypeError);
  assert.throws(() => encryptCID(Buffer.from('x')), TypeError);
});

test('generateSHA256 matches Node crypto for the same bytes', () => {
  const buffer = Buffer.from('sale-deed-bytes', 'utf8');
  const expected = crypto.createHash('sha256').update(buffer).digest('hex');

  assert.equal(generateSHA256(buffer), expected);
  assert.equal(generateSHA256(buffer).length, 64);
});

test('generateSHA256 is deterministic and byte-exact', () => {
  assert.equal(generateSHA256(Buffer.from('same')), generateSHA256(Buffer.from('same')));
  assert.notEqual(generateSHA256(Buffer.from('same')), generateSHA256(Buffer.from('samf')));
});

test('generateSHA256 returns lowercase hex', () => {
  assert.match(generateSHA256(Buffer.from('x')), /^[0-9a-f]{64}$/);
});

test('a one-byte change produces a totally different hash', () => {
  const a = generateSHA256(Buffer.from([0x00]));
  const b = generateSHA256(Buffer.from([0x01]));

  assert.notEqual(a, b);
  const differing = [...a].filter((ch, i) => ch !== b[i]).length;
  assert.ok(differing > 20, `expected avalanche, got ${differing} differing chars`);
});

test('generateSHA256 hashes raw bytes, not a re-encoded string', () => {
  // A Buffer and the utf8 string of those same bytes hash identically;
  // a latin1 reinterpretation does not.
  const bytes = Buffer.from([0xe2, 0x82, 0xac]); // € in utf8
  assert.equal(generateSHA256(bytes), generateSHA256(bytes.toString('utf8')));
  assert.notEqual(generateSHA256(bytes), generateSHA256(bytes.toString('latin1')));
});

test('generateSHA256 rejects null/undefined/objects', () => {
  assert.throws(() => generateSHA256(null), TypeError);
  assert.throws(() => generateSHA256(undefined), TypeError);
  assert.throws(() => generateSHA256({ bytes: 1 }), TypeError);
});

test('D-004: crypto.util exposes no CID-hashing helper', () => {
  const names = Object.keys(require('../../src/utils/crypto.util')).join(' ').toLowerCase();
  assert.ok(!names.includes('hashcid'));
  assert.ok(!names.includes('ciddigest'));
});
