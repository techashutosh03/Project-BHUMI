/**
 * Shared test bootstrap.
 *
 * Some units under test (auth middleware, controllers) transitively require
 * `src/config/db.js`, which constructs a PrismaClient. Without a reachable
 * database AND a generated client, that import throws.
 *
 * So this helper swaps `src/config/db.js` for an in-memory stand-in before any
 * module under test loads. Production code is untouched — the swap only ever
 * happens when a file inside `Backend/tests/**` is the entry point.
 *
 * When a real client is generated and a database is available, tests that need
 * genuine persistence can bypass this by requiring the module directly.
 */

'use strict';

const Module = require('module');
const path = require('path');

process.env.NODE_ENV = 'test';

// Deterministic secrets so tests never depend on the developer's Backend/.env.
process.env.JWT_SECRET = 'test-jwt-secret-not-for-production-use-only';
process.env.JWT_EXPIRES_IN = '1h';
process.env.CID_ENCRYPTION_KEY = 'a'.repeat(64);
process.env.DATABASE_URL = 'postgresql://test:test@localhost:5432/test';
process.env.PAYMENT_MODE = 'SIMULATED';
process.env.CORS_ORIGIN = 'http://localhost:5173';

const DB_PATH = path.resolve(__dirname, '../../src/config/db.js');

const state = { users: new Map() };

/**
 * A tiny in-memory Prisma double. Each model exposes the handful of delegates
 * the codebase actually calls; every one returns a rejected promise carrying a
 * recognisable marker so a test that accidentally hits the database fails
 * loudly instead of silently passing.
 */
function makeStubDb() {
  const notImplemented = (model, method) => () => {
    const err = new Error(
      `stub-db: ${model}.${method}() was called but no database is available in tests`,
    );
    err.code = 'STUB_DB_CALLED';
    err.statusCode = 503;
    return Promise.reject(err);
  };

  const models = [
    'property', 'appointment', 'document',
    'payment', 'blockchainRecord', 'verificationLog', 'auditLog',
  ];

  const prisma = {};

  // `user` is the one model with real behaviour: `protect` re-reads the user
  // from the database on every request, so tests need a working lookup.
  // Seed it with `stubDb.__state.users.set(id, { ...user })`.
  prisma.user = {
    findUnique: async ({ where }) => state.users.get(where.id) ?? null,
    findFirst: async ({ where }) => {
      for (const u of state.users.values()) {
        if (!where) return u;
        if (where.email && u.email === where.email) return u;
        if (where.id && u.id === where.id) return u;
      }
      return null;
    },
    findMany: async () => [...state.users.values()],
    create: async ({ data }) => {
      const user = { id: data.id || 'generated_' + state.users.size, ...data };
      state.users.set(user.id, user);
      return user;
    },
    update: async ({ where, data }) => {
      const existing = state.users.get(where.id);
      if (!existing) throw Object.assign(new Error('not found'), { code: 'P2025' });
      const updated = { ...existing, ...data };
      state.users.set(where.id, updated);
      return updated;
    },
    count: async () => state.users.size,
  };

  for (const model of models) {
    prisma[model] = {
      findUnique: notImplemented(model, 'findUnique'),
      findFirst: notImplemented(model, 'findFirst'),
      findMany: notImplemented(model, 'findMany'),
      create: notImplemented(model, 'create'),
      createMany: notImplemented(model, 'createMany'),
      update: notImplemented(model, 'update'),
      updateMany: notImplemented(model, 'updateMany'),
      delete: notImplemented(model, 'delete'),
      count: notImplemented(model, 'count'),
      upsert: notImplemented(model, 'upsert'),
      aggregate: notImplemented(model, 'aggregate'),
      groupBy: notImplemented(model, 'groupBy'),
    };
  }

  prisma.$transaction = (arg) =>
    typeof arg === 'function' ? arg(prisma) : Promise.all(arg);
  prisma.$connect = () => Promise.resolve();
  prisma.$disconnect = () => Promise.resolve();
  prisma.$queryRaw = notImplemented('$', 'queryRaw');
  prisma.$executeRaw = notImplemented('$', 'executeRaw');

  return prisma;
}

const stubDb = {
  __state: state,
  prisma: makeStubDb(),
  checkDatabaseConnection: async () => ({ connected: true, provider: 'stub' }),
};

const originalLoad = Module._load;
Module._load = function patchedLoad(request, parent, isMain) {
  let resolved = null;
  try {
    resolved = Module._resolveFilename(request, parent, isMain);
  } catch (err) {
    /* fall through to the real loader */
  }

  if (resolved === DB_PATH) return stubDb;

  return originalLoad.apply(this, arguments);
};

module.exports = { stubDb };
