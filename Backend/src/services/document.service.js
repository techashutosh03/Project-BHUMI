/**
 * Document service — orchestrates IPFS + AES-256-GCM + SHA-256 + Prisma
 * (Backend_Roadmap.md Phase 2).
 *
 * The one place the document pipeline is implemented. Order is fixed by
 * Rules.md §7.2 and must not be rearranged:
 *
 *   raw buffer
 *     -> SHA-256                    (docHash — of the EXACT bytes)
 *     -> IPFS upload                (CID)
 *     -> AES-256-GCM(CID)           (encryptedCid)
 *     -> INSERT Document            (encryptedCid + docHash)
 *
 * The buffer is hashed BEFORE any upload so the stored hash always refers to
 * the bytes the user submitted, not to a network artifact.
 */

'use strict';

const { prisma } = require('../config/db');
const { encryptCID, decryptCID, generateSHA256 } = require('../utils/crypto.util');
const { uploadBufferToIPFS, buildGatewayUrl } = require('./pinata.service');

const VALID_DOC_TYPES = new Set([
  'AADHAAR',
  'PAN',
  'KHASRA_DOC',
  'PROPERTY_IMAGE',
  'BUYER_IMAGE',
  'CHATUR_SEEMA',
  'WITNESS_DOC',
  'GENERATED_KHASRA',
]);

/**
 * Upload one file and persist its metadata.
 *
 * @param {object} params
 * @param {Buffer} params.buffer
 * @param {string} params.fileName
 * @param {string} params.mimeType
 * @param {string} params.docType       one of DocumentType
 * @param {string} params.uploadedById  FK to User
 * @param {string} [params.appointmentId]
 * @returns {Promise<object>} the created Document row (without encryptedCid)
 */
async function uploadAndSaveDocument({
  buffer,
  fileName,
  mimeType,
  docType,
  uploadedById,
  appointmentId = null,
}) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    const error = new Error('An empty file cannot be uploaded.');
    error.statusCode = 400;
    throw error;
  }

  if (!VALID_DOC_TYPES.has(docType)) {
    const error = new Error(`Invalid docType "${docType}".`);
    error.statusCode = 400;
    throw error;
  }

  if (!uploadedById) {
    const error = new Error('uploadedById is required.');
    error.statusCode = 400;
    throw error;
  }

  // 1. SHA-256 of the exact raw bytes — before any transformation.
  const docHash = generateSHA256(buffer);

  // 2. Push the raw bytes to IPFS and obtain the CID.
  const cid = await uploadBufferToIPFS(buffer, fileName, mimeType);

  // 3. Encrypt the CID before it can reach PostgreSQL.
  const encryptedCid = encryptCID(cid);

  // 4. Persist metadata only. The raw file never touches the database.
  const document = await prisma.document.create({
    data: {
      docType,
      fileName: String(fileName || 'document').slice(0, 200),
      mimeType: String(mimeType || 'application/octet-stream'),
      encryptedCid,
      docHash,
      uploadedById,
      appointmentId,
    },
  });

  return { ...document, encryptedCid: undefined };
}

/**
 * Decrypt a stored CID for an authorised viewer.
 *
 * Callers MUST have already enforced authorisation — this function performs no
 * access control of its own (Rules.md §7.3).
 *
 * @param {string} documentId
 * @returns {Promise<{document: object, cid: string, gatewayUrl: string}>}
 */
async function getDecryptedDocument(documentId) {
  const document = await prisma.document.findUnique({
    where: { id: documentId },
  });

  if (!document) {
    const error = new Error('Document not found.');
    error.statusCode = 404;
    throw error;
  }

  const cid = decryptCID(document.encryptedCid);

  return {
    document: {
      id: document.id,
      docType: document.docType,
      fileName: document.fileName,
      mimeType: document.mimeType,
      docHash: document.docHash,
      appointmentId: document.appointmentId,
      uploadedById: document.uploadedById,
      createdAt: document.createdAt,
    },
    cid,
    gatewayUrl: buildGatewayUrl(cid),
  };
}

/**
 * List documents for an appointment WITHOUT decrypting CIDs.
 * Safe for list views: exposes hashes and types, never content.
 *
 * @param {string} appointmentId
 */
async function listAppointmentDocuments(appointmentId) {
  const documents = await prisma.document.findMany({
    where: { appointmentId },
    select: {
      id: true,
      docType: true,
      fileName: true,
      mimeType: true,
      docHash: true,
      createdAt: true,
    },
    orderBy: { createdAt: 'asc' },
  });

  return documents;
}

/**
 * Re-compute a hash from freshly supplied bytes and compare it with the stored
 * `docHash`. This is the tamper-detection primitive (Architecture.md §35).
 *
 * @param {string} documentId
 * @param {Buffer} currentBuffer
 * @returns {Promise<{matches: boolean, storedHash: string, currentHash: string}>}
 */
async function verifyDocumentIntegrity(documentId, currentBuffer) {
  const document = await prisma.document.findUnique({
    where: { id: documentId },
    select: { docHash: true },
  });

  if (!document) {
    const error = new Error('Document not found.');
    error.statusCode = 404;
    throw error;
  }

  const currentHash = generateSHA256(currentBuffer);

  return {
    matches: currentHash === document.docHash,
    storedHash: document.docHash,
    currentHash,
  };
}

module.exports = {
  uploadAndSaveDocument,
  getDecryptedDocument,
  listAppointmentDocuments,
  verifyDocumentIntegrity,
  VALID_DOC_TYPES,
};
