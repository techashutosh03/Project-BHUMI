/**
 * IPFS upload & retrieval via Pinata (Backend_Roadmap.md Phase 2).
 *
 * Service layer: talks to an external provider. No Express, no Prisma here.
 *
 * The CID returned by Pinata is the IPFS content address. It is handed straight
 * to `document.service.js`, which encrypts it before persistence — this module
 * never writes a CID to the database.
 */

'use strict';

const PINATA_API = 'https://api.pinata.cloud';

/** Pinata pins the file under a human-readable name. */
function sanitizeFileName(fileName) {
  return String(fileName || 'document')
    .replace(/[^\w.\-]+/g, '_')
    .slice(0, 120);
}

function requireCredentials() {
  const jwt = process.env.PINATA_JWT;
  if (!jwt) {
    const error = new Error(
      'PINATA_JWT is not configured. Set it in Backend/.env to enable IPFS uploads.',
    );
    error.statusCode = 503;
    throw error;
  }
  return jwt;
}

/**
 * Upload an in-memory buffer to IPFS.
 *
 * @param {Buffer} buffer   Raw file bytes (exactly as uploaded)
 * @param {string} fileName Original file name
 * @param {string} mimeType Original MIME type
 * @returns {Promise<string>} the IPFS CID
 */
async function uploadBufferToIPFS(buffer, fileName, mimeType) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new TypeError('uploadBufferToIPFS expects a non-empty Buffer.');
  }

  const jwt = requireCredentials();
  const safeName = sanitizeFileName(fileName);

  const form = new FormData();
  form.append('file', new Blob([buffer], { type: mimeType || 'application/octet-stream' }), safeName);
  form.append(
    'pinataMetadata',
    JSON.stringify({ name: safeName, keyvalues: { source: 'bhumi-backend' } }),
  );
  form.append('pinataOptions', JSON.stringify({ cidVersion: 1 }));

  const response = await fetch(`${PINATA_API}/pinning/pinFileToIPFS`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${jwt}` },
    body: form,
  });

  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    const error = new Error(
      `Pinata upload failed (${response.status}). ${detail.slice(0, 300)}`,
    );
    error.statusCode = 502;
    throw error;
  }

  const json = await response.json();
  if (!json.IpfsHash) {
    const error = new Error('Pinata response did not contain an IpfsHash.');
    error.statusCode = 502;
    throw error;
  }

  return json.IpfsHash;
}

/**
 * Build a gateway URL for viewing a CID.
 * Note: callers must decrypt the CID first — plaintext CIDs are never stored.
 *
 * @param {string} cid
 * @returns {string}
 */
function buildGatewayUrl(cid) {
  if (!cid) throw new TypeError('buildGatewayUrl expects a CID.');
  const gateway = (process.env.PINATA_GATEWAY || 'https://gateway.pinata.cloud').replace(/\/+$/, '');
  return `${gateway}/ipfs/${cid}`;
}

/**
 * Fetch metadata for a pinned file. Useful for integrity checks.
 *
 * @param {string} cid
 */
async function getPinnedFileInfo(cid) {
  const jwt = requireCredentials();
  const response = await fetch(
    `${PINATA_API}/data/pinList?hash=${encodeURIComponent(cid)}&status=pinned`,
    { headers: { Authorization: `Bearer ${jwt}` } },
  );

  if (!response.ok) {
    const error = new Error(`Pinata metadata request failed (${response.status}).`);
    error.statusCode = 502;
    throw error;
  }

  return response.json();
}

module.exports = {
  uploadBufferToIPFS,
  buildGatewayUrl,
  getPinnedFileInfo,
};
