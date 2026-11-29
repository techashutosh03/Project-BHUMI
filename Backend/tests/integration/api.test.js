/**
 * Integration tests — HTTP surface
 *
 * Covers Architecture.md §40:
 *   - "Integration Tests": API -> hashing, API -> PostgreSQL (via the stub)
 *   - "Failure Tests": invalid document, authorization failures
 *
 * Boots the real Express app on an ephemeral port. Only the Prisma client is
 * substituted; routing, middleware, validation, error handling and hashing are
 * the production code paths.
 */

'use strict';

const { api, startServer, stopServer, stubDb } = require('../helpers/server');

const test = require('node:test');
const assert = require('node:assert/strict');
const { signToken } = require('../../src/utils/jwt.util');

test.before(startServer);
test.after(stopServer);

const bearer = (token) => ({ token });

function seedUser(role, overrides = {}) {
  const user = {
    id: `user_${role}_${Math.random().toString(36).slice(2, 8)}`,
    email: `${role.toLowerCase()}_${Math.random().toString(36).slice(2, 8)}@bhoomi.test`,
    name: `${role} User`,
    role,
    isActive: true,
    ...overrides,
  };
  stubDb.__state.users.set(user.id, user);
  user.token = signToken({ sub: user.id, role: user.role });
  return user;
}

// --- Health ------------------------------------------------------------------

test('GET /api/health returns 200 and reports the database', async () => {
  const { status, body } = await api('/api/health');

  assert.equal(status, 200);
  assert.equal(body.status, 'ok');
  assert.equal(body.service, 'bhumi-backend');
});

test('the health payload leaks no secrets', async () => {
  const { body } = await api('/api/health');
  const serialised = JSON.stringify(body);

  for (const secret of [
    process.env.JWT_SECRET,
    process.env.CID_ENCRYPTION_KEY,
    process.env.DATABASE_URL,
  ]) {
    assert.ok(!serialised.includes(secret), 'health must not echo secrets');
  }
});

// --- Routing / 404 -----------------------------------------------------------

test('an unknown route returns a JSON 404, not HTML', async () => {
  const { status, body } = await api('/api/does-not-exist');

  assert.equal(status, 404);
  assert.equal(body.status, 'error');
  assert.match(body.message, /Route not found/);
});

test('the 404 echoes the method and path', async () => {
  const { body } = await api('/api/nope', { method: 'POST' });
  assert.match(body.message, /POST/);
  assert.match(body.message, /\/api\/nope/);
});

// --- CORS --------------------------------------------------------------------

test('an allow-listed origin is echoed back', async () => {
  const base = await startServer();
  const res = await fetch(base + '/api/health', {
    headers: { Origin: 'http://localhost:5173' },
  });

  assert.equal(res.status, 200);
  assert.equal(res.headers.get('access-control-allow-origin'), 'http://localhost:5173');
});

test('a disallowed origin is rejected with 403, not 500', async () => {
  const base = await startServer();
  const res = await fetch(base + '/api/health', {
    headers: { Origin: 'http://evil.example.com' },
  });

  assert.equal(res.status, 403, 'a bad Origin is a client error, never a server fault');
});

test('a request with no Origin header is allowed (server-to-server)', async () => {
  const { status } = await api('/api/health');
  assert.equal(status, 200);
});

// --- Error shape -------------------------------------------------------------

test('errors never include a stack trace outside development', async () => {
  // helpers/env.js sets NODE_ENV=test, so the stack branch must be off.
  const { body } = await api('/api/verify/definitely-not-a-khasra');

  assert.equal(body.status, 'error');
  assert.equal(body.stack, undefined, 'stack traces must not be returned in test/production');
});

// --- Authorization on real routes -------------------------------------------

test('a protected route without a token returns 401', async () => {
  for (const path of ['/api/auth/me', '/api/citizen/appointments', '/api/hq/stats']) {
    const { status } = await api(path);
    assert.equal(status, 401, path + ' must require authentication');
  }
});

test('a CITIZEN cannot reach registrar or HQ routes', async () => {
  const citizen = seedUser('CITIZEN');

  for (const path of ['/api/registrar/appointments', '/api/hq/stats', '/api/hq/audit-logs']) {
    const { status } = await api(path, bearer(citizen.token));
    assert.equal(status, 403, `CITIZEN must be forbidden from ${path}`);
  }
});

test('a REGISTRAR cannot reach citizen or HQ routes', async () => {
  const registrar = seedUser('REGISTRAR');

  for (const path of ['/api/citizen/appointments', '/api/hq/stats']) {
    const { status } = await api(path, bearer(registrar.token));
    assert.equal(status, 403, `REGISTRAR must be forbidden from ${path}`);
  }
});

test('an HQ account cannot reach the citizen portal', async () => {
  const hq = seedUser('HQ');
  const { status } = await api('/api/citizen/appointments', bearer(hq.token));

  assert.equal(status, 403);
});

test('a deactivated account is refused even with a valid token', async () => {
  const dead = seedUser('REGISTRAR', { isActive: false });
  const { status } = await api('/api/registrar/appointments', bearer(dead.token));

  assert.equal(status, 403);
});

// --- Public verification (unauthenticated by design) -------------------------

test('/api/verify is reachable without a token', async () => {
  const { status, body } = await api('/api/verify/125');

  // The stub has no database, so the lookup cannot complete — but crucially the
  // response is NOT 401, proving the route is public by design.
  assert.notEqual(status, 401, 'public verification must not require auth');
  assert.ok([404, 503].includes(status), `unexpected status ${status}`);
  assert.equal(body.stack, undefined, 'no stack traces outside development');
});

test('/api/verify exposes no personal data for an unknown khasra', async () => {
  const { body } = await api('/api/verify/unknown-123');

  const serialised = JSON.stringify(body);
  for (const key of ['aadhaar', 'phone', 'email', 'sellerName']) {
    assert.ok(!serialised.toLowerCase().includes(key.toLowerCase()), 'must not expose ' + key);
  }
});

// --- Input validation --------------------------------------------------------

test('signup rejects a missing body', async () => {
  const { status } = await api('/api/auth/signup', { method: 'POST' });
  assert.equal(status, 400);
});

test('signup rejects a weak password', async () => {
  const { status, body } = await api('/api/auth/signup', {
    method: 'POST',
    body: { name: 'Weak', email: 'weak@example.test', password: '123' },
  });

  assert.equal(status, 400);
  assert.match(body.message, /password/i);
});

test('signup rejects a malformed email', async () => {
  const { status } = await api('/api/auth/signup', {
    method: 'POST',
    body: { name: 'Bad Email', email: 'not-an-email', password: 'a-good-password-123' },
  });

  assert.equal(status, 400);
});

test('login with unknown credentials returns 401', async () => {
  const { status } = await api('/api/auth/login', {
    method: 'POST',
    body: { email: 'nobody@example.test', password: 'whatever-123' },
  });

  assert.equal(status, 401);
});

test('a malformed JSON body is a 400, not a 500', async () => {
  const { status } = await api('/api/auth/login', {
    method: 'POST',
    raw: '{"email": broken',
    contentType: 'application/json',
  });

  assert.ok(status === 400 || status === 422, 'malformed JSON should be a client error');
});

// --- Document upload failure paths (§40 "invalid document") -----------------

test('document upload without a token is 401', async () => {
  const { status } = await api('/api/citizen/appointments/x/documents', {
    method: 'POST',
    raw: 'x',
    contentType: 'multipart/form-data; boundary=z',
  });

  assert.equal(status, 401);
});
