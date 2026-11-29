/**
 * Express application setup.
 *
 * PHASE TOUCHPOINT (Backend_Roadmap.md §2.3):
 *   This is the ONLY shared file modified when a new phase is added, together
 *   with `prisma/schema.prisma` and `.env.example`. Each phase appends exactly
 *   one route mount below and nothing else. Previous controllers and routes are
 *   never refactored.
 *
 * Layer discipline: Route → Controller → Service → Prisma/Utils.
 * This file wires transport concerns only; it contains no business logic.
 */

'use strict';

const express = require('express');
const cors = require('cors');

const env = require('./config/env');
const { notFound, errorHandler } = require('./middlewares/error.middleware');

const app = express();

// --- Core middleware ---------------------------------------------------------
app.disable('x-powered-by');

app.use(
  cors({
    origin(origin, callback) {
      // Same-origin / server-to-server requests have no Origin header.
      if (!origin) return callback(null, true);
      if (env.corsOrigins.includes(origin)) return callback(null, true);

      // A rejected origin is a client mistake, not a server fault. Tagging the
      // error with 403 keeps it out of the 500 path (and out of the stack-trace
      // branch) while still surfacing a clear message.
      const err = new Error(`Origin not allowed by CORS: ${origin}`);
      err.statusCode = 403;
      return callback(err);
    },
    credentials: true,
  }),
);

app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true, limit: '1mb' }));

// --- Health ------------------------------------------------------------------
const { checkDatabaseConnection } = require('./config/db');

/**
 * GET /api/health — JSON DB health check (Phase 0 verified endpoint).
 */
app.get('/api/health', async (req, res) => {
  const db = await checkDatabaseConnection();
  res.status(db.connected ? 200 : 503).json({
    status: db.connected ? 'ok' : 'degraded',
    service: 'bhumi-backend',
    environment: env.nodeEnv,
    database: db,
    uptimeSeconds: Math.round(process.uptime()),
    timestamp: new Date().toISOString(),
  });
});

// --- API route mounts (one per phase) ----------------------------------------
// Phase 1 — Authentication, RBAC, Google Sign-In, Forgot Password
app.use('/api/auth', require('./routes/auth.routes'));

// Phase 3 — Citizen portal: properties, appointments, document upload
app.use('/api/citizen', require('./routes/citizen.routes'));

// Phase 4/6 — Registrar portal: verification, khasra, final preview, finalize
app.use('/api/registrar', require('./routes/registrar.routes'));

// Phase 5 — Royalty payments
app.use('/api/payments', require('./routes/payment.routes'));

// Phase 6 — Public verification (unauthenticated by design)
app.use('/api/verify', require('./routes/public.routes'));

// Phase 7 — HQ state dashboard
app.use('/api/hq', require('./routes/hq.routes'));

// --- Terminal middleware -----------------------------------------------------
app.use(notFound);
app.use(errorHandler);

module.exports = app;
