/**
 * Multer memory-storage upload configuration (Backend_Roadmap.md Phase 2).
 *
 * Files are held in memory so the raw buffer can be:
 *   1. hashed with SHA-256 (must be the EXACT bytes), and
 *   2. streamed to IPFS,
 * without ever touching local disk. Nothing is written to the filesystem.
 *
 * Rules.md §7.1 — raw files never go to the database or the blockchain.
 */

'use strict';

const multer = require('multer');

const MAX_FILE_SIZE_BYTES = 5 * 1024 * 1024; // 5 MB — per the roadmap

const ALLOWED_MIME_TYPES = new Set([
  'application/pdf',
  'image/jpeg',
  'image/jpg',
  'image/png',
]);

function fileFilter(req, file, cb) {
  if (!ALLOWED_MIME_TYPES.has(file.mimetype)) {
    const error = new Error(
      `Unsupported file type "${file.mimetype}". Allowed: PDF, JPEG, PNG.`,
    );
    error.statusCode = 415;
    return cb(error);
  }
  return cb(null, true);
}

/**
 * Single-file uploader. Expects the form field to be named `document`.
 * Usage: router.post('/x', protect, uploadSingle, controller)
 */
const uploadSingle = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FILE_SIZE_BYTES, files: 1 },
  fileFilter,
}).single('document');

/**
 * Multi-file uploader for one appointment (Aadhaar, PAN, Khasra, images,
 * Chatur Seema, witness docs). Field name must be `documents`.
 */
const uploadMultiple = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FILE_SIZE_BYTES, files: 10 },
  fileFilter,
}).array('documents', 10);

/** Wrap multer so its errors become clean 400/413/415 JSON via the global handler. */
function handleMulter(handler) {
  return (req, res, next) => {
    handler(req, res, (error) => {
      if (!error) return next();

      if (error instanceof multer.MulterError) {
        const map = {
          LIMIT_FILE_SIZE: 'File exceeds the 5 MB limit.',
          LIMIT_FILE_COUNT: 'Too many files.',
          LIMIT_UNEXPECTED_FILE: 'Unexpected file field.',
        };
        error.statusCode = error.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
        error.message = map[error.code] || 'File upload rejected.';
      } else if (!error.statusCode) {
        // Errors thrown from `fileFilter` are plain Errors carrying statusCode.
        // Anything else bubbling out of multer is a client-side upload problem,
        // not a server fault — never let it surface as a 500.
        error.statusCode = 400;
      }

      return next(error);
    });
  };
}

module.exports = {
  uploadSingle: handleMulter(uploadSingle),
  uploadMultiple: handleMulter(uploadMultiple),
  MAX_FILE_SIZE_BYTES,
  ALLOWED_MIME_TYPES,
};
