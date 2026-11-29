/**
 * `protect` middleware — JWT verification (Backend_Roadmap.md Phase 1).
 *
 * Responsibilities:
 *   1. Extract a Bearer token from the Authorization header.
 *   2. Verify the signature and expiry.
 *   3. Load the user from PostgreSQL so a deleted/deactivated account cannot
 *      keep using an unexpired token.
 *   4. Attach `req.user` for downstream handlers.
 *
 * Rules.md §5.3 — authorization is always enforced server-side. The role in the
 * token is never trusted on its own; the authoritative role is re-read from DB.
 */

'use strict';

const { verifyToken } = require('../utils/jwt.util');
const { prisma } = require('../config/db');

async function protect(req, res, next) {
  try {
    const header = req.headers.authorization || '';

    if (!header.startsWith('Bearer ')) {
      return res.status(401).json({
        status: 'error',
        message: 'Not authorized — no token provided.',
      });
    }

    const token = header.slice('Bearer '.length).trim();
    if (!token) {
      return res.status(401).json({
        status: 'error',
        message: 'Not authorized — empty token.',
      });
    }

    let decoded;
    try {
      decoded = verifyToken(token);
    } catch (err) {
      const message =
        err.name === 'TokenExpiredError'
          ? 'Not authorized — token expired.'
          : 'Not authorized — invalid token.';
      return res.status(401).json({ status: 'error', message });
    }

    const user = await prisma.user.findUnique({
      where: { id: decoded.sub },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        isActive: true,
      },
    });

    if (!user) {
      return res.status(401).json({
        status: 'error',
        message: 'Not authorized — user no longer exists.',
      });
    }

    if (user.isActive === false) {
      return res.status(403).json({
        status: 'error',
        message: 'Account is deactivated. Contact Headquarters.',
      });
    }

    req.user = user;
    return next();
  } catch (error) {
    return next(error);
  }
}

module.exports = { protect };
