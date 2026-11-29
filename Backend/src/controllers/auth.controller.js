/**
 * Authentication controller (Backend_Roadmap.md Phase 1).
 *
 * Endpoints:
 *   POST /api/auth/signup           — public, CITIZEN only
 *   POST /api/auth/login            — public, all roles
 *   POST /api/auth/google           — public, CITIZEN ONLY (Rules.md §5.1)
 *   POST /api/auth/forgot-password  — public
 *   POST /api/auth/reset-password   — public
 *   GET  /api/auth/me               — protected, all roles
 *
 * Layer discipline: this file validates input, delegates to Prisma/utils, and
 * returns standardized JSON. No business logic leaks from services it doesn't own.
 */

'use strict';

const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { OAuth2Client } = require('google-auth-library');

const { prisma } = require('../config/db');
const { signToken } = require('../utils/jwt.util');
const { sendPasswordResetEmail } = require('../utils/email.util');

const BCRYPT_ROUNDS = 12;
const RESET_TOKEN_TTL_MS = 15 * 60 * 1000; // 15 minutes

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

/** Standardize a user object for API responses. Never returns the password. */
function publicUser(user) {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    phone: user.phone ?? null,
    googleId: user.googleId ?? null,
    isActive: user.isActive,
    createdAt: user.createdAt,
  };
}

function badRequest(res, message) {
  return res.status(400).json({ status: 'error', message });
}

/** SHA-256 of the reset token, so the raw token is never stored at rest. */
function hashResetToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

/** Generate a 6-digit numeric OTP. */
function generateOtp() {
  return String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
}

/** Basic email shape check — deliberately permissive. */
function looksLikeEmail(value) {
  return typeof value === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
}

// ---------------------------------------------------------------------------
// POST /api/auth/signup
// ---------------------------------------------------------------------------

/**
 * Registers a new CITIZEN.
 * Officials (REGISTRAR / HQ) can never self-register — Rules.md §5.2.
 * The role is hardcoded, never taken from the request body.
 */
async function signup(req, res, next) {
  try {
    const { name, email, password, phone } = req.body || {};

    if (!name || !String(name).trim()) return badRequest(res, 'Name is required.');
    if (!looksLikeEmail(email)) return badRequest(res, 'A valid email is required.');
    if (!password || String(password).length < 8) {
      return badRequest(res, 'Password must be at least 8 characters.');
    }

    const normalizedEmail = String(email).trim().toLowerCase();

    const existing = await prisma.user.findUnique({ where: { email: normalizedEmail } });
    if (existing) {
      return res.status(409).json({
        status: 'error',
        message: 'An account with this email already exists.',
      });
    }

    const hashed = await bcrypt.hash(String(password), BCRYPT_ROUNDS);

    const user = await prisma.user.create({
      data: {
        name: String(name).trim(),
        email: normalizedEmail,
        password: hashed,
        phone: phone ? String(phone).trim() : null,
        role: 'CITIZEN', // hardcoded — never from the body
      },
    });

    const token = signToken({ sub: user.id, role: user.role });

    return res.status(201).json({
      status: 'success',
      message: 'Account created.',
      data: { user: publicUser(user), token },
    });
  } catch (error) {
    return next(error);
  }
}

// ---------------------------------------------------------------------------
// POST /api/auth/login
// ---------------------------------------------------------------------------

/** Authenticates CITIZEN, REGISTRAR or HQ and returns a JWT + role. */
async function login(req, res, next) {
  try {
    const { email, password } = req.body || {};

    if (!looksLikeEmail(email)) return badRequest(res, 'A valid email is required.');
    if (!password) return badRequest(res, 'Password is required.');

    const user = await prisma.user.findUnique({
      where: { email: String(email).trim().toLowerCase() },
    });

    // Uniform error for "no such user" and "wrong password" — prevents account
    // enumeration.
    const invalid = () =>
      res.status(401).json({ status: 'error', message: 'Invalid email or password.' });

    if (!user) return invalid();

    // Google-only accounts have no local password.
    if (!user.password) {
      return res.status(401).json({
        status: 'error',
        message: 'This account uses Google Sign-In. Please continue with Google.',
      });
    }

    const matches = await bcrypt.compare(String(password), user.password);
    if (!matches) return invalid();

    if (user.isActive === false) {
      return res.status(403).json({
        status: 'error',
        message: 'Account is deactivated. Contact Headquarters.',
      });
    }

    const token = signToken({ sub: user.id, role: user.role });

    return res.status(200).json({
      status: 'success',
      data: { user: publicUser(user), token },
    });
  } catch (error) {
    return next(error);
  }
}

// ---------------------------------------------------------------------------
// POST /api/auth/google
// ---------------------------------------------------------------------------

/**
 * Citizen-only Google Sign-In (Rules.md §5.1).
 *
 * - Verifies the Google ID token with google-auth-library.
 * - Creates or logs in the user strictly as CITIZEN.
 * - Returns 403 if the email already belongs to a REGISTRAR or HQ account.
 */
async function googleCitizenLogin(req, res, next) {
  try {
    const { idToken } = req.body || {};
    if (!idToken) return badRequest(res, 'idToken is required.');

    const clientId = process.env.GOOGLE_CLIENT_ID;
    if (!clientId) {
      return res.status(503).json({
        status: 'error',
        message: 'Google Sign-In is not configured on this server.',
      });
    }

    const client = new OAuth2Client(clientId);

    let payload;
    try {
      const ticket = await client.verifyIdToken({
        idToken: String(idToken),
        audience: clientId,
      });
      payload = ticket.getPayload();
    } catch (err) {
      return res.status(401).json({
        status: 'error',
        message: 'Invalid Google token.',
      });
    }

    if (!payload || !payload.email) return badRequest(res, 'Google token missing email.');

    if (payload.email_verified === false) {
      return res.status(401).json({
        status: 'error',
        message: 'Google account email is not verified.',
      });
    }

    const email = payload.email.toLowerCase();
    let user = await prisma.user.findUnique({ where: { email } });

    if (user) {
      // Google Sign-In is strictly for citizens.
      if (user.role !== 'CITIZEN') {
        return res.status(403).json({
          status: 'error',
          message: 'Google Sign-In is available for Citizen accounts only. Officials must use email and password.',
        });
      }
      if (user.isActive === false) {
        return res.status(403).json({
          status: 'error',
          message: 'Account is deactivated. Contact Headquarters.',
        });
      }
      // Backfill googleId on first Google login for a pre-existing citizen.
      if (!user.googleId && payload.sub) {
        user = await prisma.user.update({
          where: { id: user.id },
          data: { googleId: payload.sub },
        });
      }
    } else {
      user = await prisma.user.create({
        data: {
          email,
          name: payload.name || email.split('@')[0],
          googleId: payload.sub,
          password: null, // no local password for Google accounts
          role: 'CITIZEN', // hardcoded
        },
      });
    }

    const token = signToken({ sub: user.id, role: user.role });

    return res.status(200).json({
      status: 'success',
      data: { user: publicUser(user), token },
    });
  } catch (error) {
    return next(error);
  }
}

// ---------------------------------------------------------------------------
// POST /api/auth/forgot-password
// ---------------------------------------------------------------------------

/**
 * Generates a 6-digit OTP, stores its SHA-256 hash + 15-minute expiry, and emails it.
 * Always returns the same response so the endpoint cannot be used to enumerate accounts.
 */
async function forgotPassword(req, res, next) {
  try {
    const { email } = req.body || {};
    if (!looksLikeEmail(email)) return badRequest(res, 'A valid email is required.');

    const normalizedEmail = String(email).trim().toLowerCase();
    const user = await prisma.user.findUnique({ where: { email: normalizedEmail } });

    const genericResponse = {
      status: 'success',
      message: 'If an account with that email exists, a reset code has been sent.',
    };

    if (user && user.isActive !== false) {
      const otp = generateOtp();

      await prisma.user.update({
        where: { id: user.id },
        data: {
          resetPasswordToken: hashResetToken(otp),
          resetPasswordExpiry: new Date(Date.now() + RESET_TOKEN_TTL_MS),
        },
      });

      await sendPasswordResetEmail(normalizedEmail, otp);
    }

    return res.status(200).json(genericResponse);
  } catch (error) {
    return next(error);
  }
}

// ---------------------------------------------------------------------------
// POST /api/auth/reset-password
// ---------------------------------------------------------------------------

/**
 * Verifies the OTP and its expiry, hashes the new password, and clears the reset fields.
 * Accepts either `{ email, code, newPassword }` (normal flow) or
 * `{ email, token, newPassword }` (token-based variant).
 */
async function resetPassword(req, res, next) {
  try {
    const { email, newPassword } = req.body || {};
    const code = req.body?.code ?? req.body?.token;

    if (!looksLikeEmail(email)) return badRequest(res, 'A valid email is required.');
    if (!code || !String(code).trim()) return badRequest(res, 'Reset code is required.');
    if (!newPassword || String(newPassword).length < 8) {
      return badRequest(res, 'New password must be at least 8 characters.');
    }

    const invalid = () =>
      res.status(400).json({
        status: 'error',
        message: 'Reset code is invalid or has expired.',
      });

    const user = await prisma.user.findUnique({
      where: { email: String(email).trim().toLowerCase() },
    });

    if (!user || !user.resetPasswordToken || !user.resetPasswordExpiry) return invalid();

    if (new Date(user.resetPasswordExpiry).getTime() < Date.now()) return invalid();

    // Constant-time comparison of SHA-256 digests.
    const provided = Buffer.from(hashResetToken(String(code).trim()), 'hex');
    const stored = Buffer.from(user.resetPasswordToken, 'hex');

    if (
      provided.length !== stored.length ||
      !crypto.timingSafeEqual(provided, stored)
    ) {
      return invalid();
    }

    const hashed = await bcrypt.hash(String(newPassword), BCRYPT_ROUNDS);

    await prisma.user.update({
      where: { id: user.id },
      data: {
        password: hashed,
        resetPasswordToken: null,
        resetPasswordExpiry: null,
      },
    });

    return res.status(200).json({
      status: 'success',
      message: 'Password updated. You can now sign in.',
    });
  } catch (error) {
    return next(error);
  }
}

// ---------------------------------------------------------------------------
// GET /api/auth/me
// ---------------------------------------------------------------------------

/** Returns the authenticated user's profile and role. */
async function getMe(req, res, next) {
  try {
    const user = await prisma.user.findUnique({ where: { id: req.user.id } });

    if (!user) {
      return res.status(404).json({ status: 'error', message: 'User not found.' });
    }

    return res.status(200).json({
      status: 'success',
      data: { user: publicUser(user) },
    });
  } catch (error) {
    return next(error);
  }
}

module.exports = {
  signup,
  login,
  googleCitizenLogin,
  forgotPassword,
  resetPassword,
  getMe,
};
