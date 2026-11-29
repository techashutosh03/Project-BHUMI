/**
 * Khasra subdivision (Bataankan) logic (Backend_Roadmap.md Phase 4).
 *
 * Pure, stateless functions only — no Prisma, no Express, no I/O.
 * This makes the arithmetic independently testable, which matters because the
 * generated Khasra number is written on-chain in Phase 6 and cannot be undone.
 *
 * Rules encoded here:
 *   125          -> 125/1, 125/2, 125/3 ...
 *   125/1        -> 125/1/1, 125/1/2 ...   (nested subdivision)
 *   The next child is max(existing) + 1, never a reused number.
 */

'use strict';

/**
 * Normalise a Khasra number: trim, collapse whitespace, drop trailing slashes.
 * @param {string} khasra
 * @returns {string}
 */
function normalizeKhasra(khasra) {
  if (khasra === undefined || khasra === null || String(khasra).trim() === '') {
    throw new TypeError('Khasra number is required.');
  }
  return String(khasra).trim().replace(/\/+$/, '');
}

/**
 * Split a Khasra into its segments.
 * "125/2" -> ["125", "2"]
 * @param {string} khasra
 * @returns {string[]}
 */
function khasraSegments(khasra) {
  return normalizeKhasra(khasra).split('/');
}

/**
 * True when `candidate` is a direct child of `parent`.
 * "125/1" is a child of "125"; "125/1/1" is not a child of "125".
 *
 * @param {string} parentKhasra
 * @param {string} candidate
 * @returns {boolean}
 */
function isDirectChild(parentKhasra, candidate) {
  const parent = khasraSegments(parentKhasra);
  const child = khasraSegments(candidate);

  if (child.length !== parent.length + 1) return false;
  for (let i = 0; i < parent.length; i += 1) {
    if (parent[i] !== child[i]) return false;
  }
  return /^\d+$/.test(child[child.length - 1]);
}

/**
 * Generate the next available child Khasra number.
 *
 * @param {string} parentKhasra e.g. "125"
 * @param {string[]} [existingChildKhasras] e.g. ["125/1", "125/2"]
 * @returns {string} e.g. "125/3"
 */
function generateNextSubdivisionKhasra(parentKhasra, existingChildKhasras = []) {
  const parent = normalizeKhasra(parentKhasra);

  if (!Array.isArray(existingChildKhasras)) {
    throw new TypeError('existingChildKhasras must be an array.');
  }

  let highest = 0;
  for (const candidate of existingChildKhasras) {
    if (!isDirectChild(parent, candidate)) continue;
    const segments = khasraSegments(candidate);
    const index = Number.parseInt(segments[segments.length - 1], 10);
    if (Number.isFinite(index) && index > highest) highest = index;
  }

  return `${parent}/${highest + 1}`;
}

/**
 * Compute the areas produced by a partial transfer.
 *
 * @param {{ totalArea: number, transferArea: number }} params
 * @returns {{ transferArea: number, remainingArea: number }}
 */
function calculateSubdivisionAreas({ totalArea, transferArea }) {
  const total = Number(totalArea);
  const transferred = Number(transferArea);

  if (!Number.isFinite(total) || total <= 0) {
    throw new TypeError('totalArea must be a positive number.');
  }
  if (!Number.isFinite(transferred) || transferred <= 0) {
    throw new TypeError('transferArea must be a positive number.');
  }
  if (transferred > total) {
    throw new RangeError(
      `transferArea (${transferred}) cannot exceed totalArea (${total}).`,
    );
  }

  // Guard against floating-point drift in the remainder.
  const remaining = Math.round((total - transferred) * 1e6) / 1e6;

  return { transferArea: transferred, remainingArea: remaining };
}

/**
 * Full subdivision plan for a partial transfer.
 * Returns everything the registrar controller needs in one call.
 *
 * @param {object} params
 * @param {string} params.parentKhasra
 * @param {number} params.totalArea
 * @param {number} params.transferArea
 * @param {string[]} [params.existingChildKhasras]
 * @returns {{ childKhasra: string, transferArea: number, remainingArea: number }}
 */
function buildSubdivisionPlan({
  parentKhasra,
  totalArea,
  transferArea,
  existingChildKhasras = [],
}) {
  const childKhasra = generateNextSubdivisionKhasra(parentKhasra, existingChildKhasras);
  const { transferArea: moved, remainingArea } = calculateSubdivisionAreas({
    totalArea,
    transferArea,
  });

  return { childKhasra, transferArea: moved, remainingArea };
}

module.exports = {
  normalizeKhasra,
  khasraSegments,
  isDirectChild,
  generateNextSubdivisionKhasra,
  calculateSubdivisionAreas,
  buildSubdivisionPlan,
};
