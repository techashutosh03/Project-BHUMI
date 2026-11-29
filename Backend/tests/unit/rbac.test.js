/**
 * Unit tests — authorization middleware
 *
 * Covers Architecture.md §40 ("authorization") and Rules.md §5:
 *   - the three exact roles are CITIZEN, REGISTRAR, HQ
 *   - a missing/invalid token never reaches a handler
 *   - `protect` re-reads the user from the database, so a deleted or
 *     deactivated account cannot keep using an unexpired token
 *   - a wrong-role token gets 403, not 500
 *
 * Express middleware is driven directly with stub req/res objects, so no
 * server and no database are required.
 */

'use strict';

const { stubDb } = require('../helpers/env');

const test = require('node:test');
const assert = require('node:assert/strict');

const { protect } = require('../../src/middlewares/auth.middleware');
const { authorizeRoles } = require('../../src/middlewares/role.middleware');
const { signToken } = require('../../src/utils/jwt.util');

/** Minimal Express response double. */
function mockRes() {
  return {
    statusCode: null,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
}

/**
 * Runs a middleware and resolves to { next, status, body }.
 * Resolves as soon as the middleware either calls next() or writes a response.
 */
function run(mw, req) {
  return new Promise((resolve) => {
    const res = mockRes();
    let settled = false;
    const settle = (payload) => {
      if (settled) return;
      settled = true;
      resolve({ res, ...payload });
    };

    const next = (error) => settle({ next: true, error, status: null, body: null });

    // Some middleware responds, then resolves. Settle on whichever happens.
    const origJson = res.json.bind(res);
    res.json = (payload) => {
      origJson(payload);
      settle({ next: false, error: null, status: res.statusCode, body: payload });
      return res;
    };

    Promise.resolve(mw(req, res, next)).catch((error) =>
      settle({ next: false, error, status: null, body: null }),
    );
  });
}

/** Seeds a user into the in-memory user table. */
function user(role, overrides = {}) {
  const u = {
    id: 'user_' + role,
    email: `${role.toLowerCase()}@bhoomi.test`,
    name: role + ' User',
    role,
    isActive: true,
    ...overrides,
  };
  stubDb.__state.users.set(u.id, u);
  return u;
}

const bearer = (token) => ({ headers: { authorization: `Bearer ${token}` } });

// --- protect: rejection paths ------------------------------------------------

test('protect rejects a request with no Authorization header', async () => {
  const { next, status } = await run(protect, { headers: {} });

  assert.equal(next, false);
  assert.equal(status, 401);
});

test('protect rejects malformed Authorization headers', async () => {
  for (const header of ['Basic abc', 'Bearer', 'Token xyz', 'bearer xyz']) {
    const { next, status } = await run(protect, { headers: { authorization: header } });
    assert.equal(next, false, 'should reject: ' + header);
    assert.equal(status, 401, 'should be 401: ' + header);
  }
});

test('protect rejects a garbage token', async () => {
  const { next, status } = await run(protect, bearer('not-a-real-token'));

  assert.equal(next, false);
  assert.equal(status, 401);
});

test('protect distinguishes an expired token in its message', async () => {
  const jwt = require('jsonwebtoken');
  const expired = jwt.sign({ sub: 'user_CITIZEN', role: 'CITIZEN' }, process.env.JWT_SECRET, {
    expiresIn: '-1s',
  });

  const { status, body } = await run(protect, bearer(expired));

  assert.equal(status, 401);
  assert.match(body.message, /expired/i);
});

test('protect rejects a token whose user no longer exists', async () => {
  const token = signToken({ sub: 'user_ghost', role: 'CITIZEN' });
  const { next, status } = await run(protect, bearer(token));

  assert.equal(next, false);
  assert.equal(status, 401);
});

test('protect rejects a deactivated account with 403', async () => {
  user('REGISTRAR', { id: 'user_disabled', isActive: false });
  const token = signToken({ sub: 'user_disabled', role: 'REGISTRAR' });

  const { next, status } = await run(protect, bearer(token));

  assert.equal(next, false);
  assert.equal(status, 403);
});

// --- protect: success path ---------------------------------------------------

test('protect accepts a valid token and attaches req.user from the DATABASE', async () => {
  user('CITIZEN');
  const req = bearer(signToken({ sub: 'user_CITIZEN', role: 'CITIZEN' }));

  const { next, error } = await run(protect, req);

  assert.equal(next, true);
  assert.equal(error, undefined);
  assert.equal(req.user.id, 'user_CITIZEN');
  assert.equal(req.user.role, 'CITIZEN');
});

test('protect never trusts the role inside the token', async () => {
  // The user is a CITIZEN in the database, but the (validly signed) token
  // claims HQ. The database must win.
  user('CITIZEN', { id: 'user_liar' });
  const forged = signToken({ sub: 'user_liar', role: 'HQ' });
  const req = bearer(forged);

  const { next } = await run(protect, req);

  assert.equal(next, true);
  assert.equal(req.user.role, 'CITIZEN', 'role must come from the database, not the token');
});

// --- authorizeRoles ----------------------------------------------------------

test('authorizeRoles allows a matching role', async () => {
  const { next } = await run(authorizeRoles('REGISTRAR'), { user: { id: 'u1', role: 'REGISTRAR' } });
  assert.equal(next, true);
});

test('authorizeRoles allows any role in the permitted list', async () => {
  const mw = authorizeRoles('CITIZEN', 'REGISTRAR');

  for (const role of ['CITIZEN', 'REGISTRAR']) {
    const { next } = await run(mw, { user: { id: 'u', role } });
    assert.equal(next, true, role + ' should be allowed');
  }
});

test('authorizeRoles blocks every cross-role combination with 403', async () => {
  const cases = [
    ['CITIZEN', 'REGISTRAR'],
    ['CITIZEN', 'HQ'],
    ['REGISTRAR', 'HQ'],
    ['REGISTRAR', 'CITIZEN'],
    ['HQ', 'CITIZEN'],
    ['HQ', 'REGISTRAR'],
  ];

  for (const [role, allowed] of cases) {
    const { next, status } = await run(authorizeRoles(allowed), { user: { id: 'u', role } });

    assert.equal(next, false, `${role} must not pass the ${allowed} gate`);
    assert.equal(status, 403, `${role} -> ${allowed} should be 403`);
  }
});

test('authorizeRoles refuses with 401 when req.user is absent', async () => {
  const { next, status } = await run(authorizeRoles('HQ'), {});

  assert.equal(next, false);
  assert.equal(status, 401, 'missing req.user means protect was skipped -> 401');
});

test('the role check is exact — no "admin" or casing escape hatch', async () => {
  for (const role of ['admin', 'hq', 'Hq', 'SUPERADMIN', 'ADMIN']) {
    const { next } = await run(authorizeRoles('HQ'), { user: { id: 'u', role } });
    assert.equal(next, false, role + ' must not pass the HQ gate');
  }
});

test('the three locked roles all pass a guard that permits them', async () => {
  const ROLES = ['CITIZEN', 'REGISTRAR', 'HQ'];
  assert.equal(ROLES.length, 3);

  for (const role of ROLES) {
    const { next } = await run(authorizeRoles(...ROLES), { user: { id: 'u', role } });
    assert.equal(next, true, role + ' should pass');
  }
});

test('an unknown role matches no guard', async () => {
  for (const role of ['SUPERADMIN', 'admin', 'OFFICER', '']) {
    const { next } = await run(authorizeRoles('CITIZEN', 'REGISTRAR', 'HQ'), {
      user: { id: 'u', role },
    });
    assert.equal(next, false, JSON.stringify(role) + ' must not match');
  }
});
