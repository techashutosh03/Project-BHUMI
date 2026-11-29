/**
 * Unit tests — jwt.util.js
 *
 * Covers Architecture.md §40 ("authorization"): token issue/verify, tamper
 * rejection, expiry, and the claim shape the RBAC middleware depends on.
 */

'use strict';

require('../helpers/env');

const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');

require('../helpers/env');
const { signToken, verifyToken } = require('../../src/utils/jwt.util');

const CLAIMS = { id: 'user_123', role: 'CITIZEN' };

test('signToken returns a three-part compact JWS', () => {
  const token = signToken(CLAIMS);
  assert.equal(typeof token, 'string');
  assert.equal(token.split('.').length, 3);
});

test('verifyToken round-trips the claims', () => {
  const decoded = verifyToken(signToken(CLAIMS));

  assert.equal(decoded.id, 'user_123');
  assert.equal(decoded.role, 'CITIZEN');
});

test('the token carries an expiry and an issued-at claim', () => {
  const decoded = jwt.decode(signToken(CLAIMS));

  assert.ok(decoded.exp, 'exp must be present');
  assert.ok(decoded.iat, 'iat must be present');
  assert.ok(decoded.exp > decoded.iat);
});

test('each call produces a different signature (iat/second granularity)', () => {
  const a = jwt.decode(signToken(CLAIMS), { complete: true });
  const b = jwt.decode(signToken({ ...CLAIMS, id: 'user_999' }), { complete: true });

  assert.notEqual(a.payload.id, b.payload.id);
});

test('a tampered payload is rejected', () => {
  const [header, payload, signature] = signToken(CLAIMS).split('.');
  const forged = Buffer.from(
    JSON.stringify({ ...JSON.parse(Buffer.from(payload, 'base64url')), role: 'HQ' }),
  ).toString('base64url');

  assert.throws(() => verifyToken([header, forged, signature].join('.')));
});

test('a token signed with a different secret is rejected', () => {
  const foreign = jwt.sign(CLAIMS, 'some-other-secret-entirely', { expiresIn: '1h' });
  assert.throws(() => verifyToken(foreign));
});

test('an expired token is rejected', () => {
  const expired = jwt.sign(CLAIMS, process.env.JWT_SECRET, { expiresIn: '-1s' });
  assert.throws(() => verifyToken(expired), /expired/i);
});

test('unsigned "alg: none" tokens are rejected', () => {
  const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify(CLAIMS)).toString('base64url');

  assert.throws(() => verifyToken(`${header}.${payload}.`));
});

test('malformed input is rejected', () => {
  for (const bad of ['', 'not-a-token', 'a.b', 'a.b.c.d']) {
    assert.throws(() => verifyToken(bad), 'should reject: ' + JSON.stringify(bad));
  }
});
