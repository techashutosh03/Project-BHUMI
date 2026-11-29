/**
 * Email helper for Forgot Password OTP / reset links (Backend_Roadmap.md Phase 1).
 *
 * If SMTP is not configured, the token is logged to the terminal instead of
 * being sent — this is the documented development fallback so the flow remains
 * testable without an SMTP provider.
 *
 * Never log a reset token in production.
 */

'use strict';

const nodemailer = require('nodemailer');
const env = require('../config/env');

let transporter = null;

function hasSmtpConfig() {
  return Boolean(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS);
}

function getTransporter() {
  if (transporter) return transporter;
  if (!hasSmtpConfig()) return null;

  transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number.parseInt(process.env.SMTP_PORT || '587', 10),
    secure: Number.parseInt(process.env.SMTP_PORT || '587', 10) === 465,
    auth: {
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS,
    },
  });

  return transporter;
}

/**
 * Send a password-reset message.
 *
 * @param {string} to      Recipient email
 * @param {string} token   The plaintext reset token (must be hashed at rest)
 */
async function sendPasswordResetEmail(to, token) {
  const tx = getTransporter();

  const subject = 'B.H.U.M.I. — Password Reset Code';
  const text = [
    'Your B.H.U.M.I. password reset code is:',
    '',
    `    ${token}`,
    '',
    'This code expires in 15 minutes.',
    'If you did not request a password reset, ignore this email.',
  ].join('\n');

  if (!tx) {
    if (env.isProduction) {
      throw new Error('SMTP is not configured. Cannot send password reset email.');
    }
    // Development fallback (documented in the roadmap).
    // eslint-disable-next-line no-console
    console.log('\n─── [DEV] Password reset token ───────────────────────────');
    // eslint-disable-next-line no-console
    console.log(`  to    : ${to}`);
    // eslint-disable-next-line no-console
    console.log(`  token : ${token}`);
    // eslint-disable-next-line no-console
    console.log(`  note  : SMTP unset — logging instead of sending.`);
    // eslint-disable-next-line no-console
    console.log('──────────────────────────────────────────────────────────\n');
    return { delivered: false, channel: 'console' };
  }

  await tx.sendMail({
    from: process.env.SMTP_FROM || process.env.SMTP_USER,
    to,
    subject,
    text,
  });

  return { delivered: true, channel: 'smtp' };
}

module.exports = { sendPasswordResetEmail, hasSmtpConfig };
