/**
 * Unit tests — khasra.util.js
 *
 * Covers Architecture.md §40 ("validation", "application services"): the
 * Khasra subdivision sequence must be gap-safe, nest correctly, and ignore
 * unrelated children.
 */

'use strict';

require('../helpers/env');

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  normalizeKhasra,
  khasraSegments,
  isDirectChild,
  generateNextSubdivisionKhasra,
  calculateSubdivisionAreas,
  buildSubdivisionPlan,
} = require('../../src/utils/khasra.util');

// --- normalizeKhasra ---------------------------------------------------------

test('normalizeKhasra trims whitespace', () => {
  assert.equal(normalizeKhasra('  125/1  '), '125/1');
});

test('normalizeKhasra rejects empty input and nullish values', () => {
  assert.throws(() => normalizeKhasra(''), TypeError);
  assert.throws(() => normalizeKhasra('   '), TypeError);
  assert.throws(() => normalizeKhasra(null), TypeError);
  assert.throws(() => normalizeKhasra(undefined), TypeError);
});

test('normalizeKhasra coerces numeric input to a string', () => {
  // A bare number is a legitimate Khasra ("125"), so it is coerced, not rejected.
  assert.equal(normalizeKhasra(125), '125');
  assert.equal(normalizeKhasra(125.0), '125');
});

// --- khasraSegments ----------------------------------------------------------

test('khasraSegments splits on the slash', () => {
  assert.deepEqual(khasraSegments('125/1/2'), ['125', '1', '2']);
  assert.deepEqual(khasraSegments('125'), ['125']);
});

// --- isDirectChild -----------------------------------------------------------

test('isDirectChild accepts an immediate child only', () => {
  assert.equal(isDirectChild('125', '125/1'), true);
  assert.equal(isDirectChild('125', '125/1/1'), false, 'grandchild is not a direct child');
  assert.equal(isDirectChild('125', '126/1'), false);
  assert.equal(isDirectChild('125/1', '125/1/1'), true);
});

// --- generateNextSubdivisionKhasra -------------------------------------------

test('first subdivision of 125 is 125/1', () => {
  assert.equal(generateNextSubdivisionKhasra('125'), '125/1');
});

test('sequence increments from the highest existing child', () => {
  assert.equal(generateNextSubdivisionKhasra('125', ['125/1']), '125/2');
  assert.equal(generateNextSubdivisionKhasra('125', ['125/1', '125/2']), '125/3');
});

test('a retired number is NEVER reused (max + 1, not gap-filling)', () => {
  // /2 was previously issued and must not come back even though /3 exists.
  // Reissuing a retired Khasra would collide with a record already on-chain.
  assert.equal(generateNextSubdivisionKhasra('125', ['125/1', '125/3']), '125/4');
});

test('unrelated children do not affect the sequence', () => {
  assert.equal(
    generateNextSubdivisionKhasra('125', ['126/1', '1250/9', '125/1']),
    '125/2',
  );
});

test('nested parent produces a nested child', () => {
  assert.equal(generateNextSubdivisionKhasra('125/1'), '125/1/1');
  assert.equal(generateNextSubdivisionKhasra('125/1', ['125/1/1']), '125/1/2');
});

test('non-numeric suffix segments are ignored rather than crashing', () => {
  assert.equal(generateNextSubdivisionKhasra('125', ['125/abc', '125/1']), '125/2');
});

// --- calculateSubdivisionAreas ----------------------------------------------

test('area split: 20 Bigha, 2 transferred leaves 18', () => {
  assert.deepEqual(
    calculateSubdivisionAreas({ totalArea: 20, transferArea: 2 }),
    { transferArea: 2, remainingArea: 18 },
  );
});

test('full transfer leaves zero remaining', () => {
  assert.deepEqual(
    calculateSubdivisionAreas({ totalArea: 5, transferArea: 5 }),
    { transferArea: 5, remainingArea: 0 },
  );
});

test('fractional areas do not drift', () => {
  const r = calculateSubdivisionAreas({ totalArea: 3.3, transferArea: 1.1 });
  assert.equal(r.remainingArea, 2.2);
});

test('transferArea greater than totalArea is a RangeError', () => {
  assert.throws(() => calculateSubdivisionAreas({ totalArea: 2, transferArea: 3 }), RangeError);
});

test('non-positive or non-finite areas are TypeErrors', () => {
  for (const [t, a] of [[0, 1], [1, 0], [-1, 1], [NaN, 1], [1, Infinity]]) {
    assert.throws(() => calculateSubdivisionAreas({ totalArea: t, transferArea: a }), TypeError);
  }
});

// --- buildSubdivisionPlan ----------------------------------------------------

test('buildSubdivisionPlan returns the full plan for 2 of 20 Bigha', () => {
  assert.deepEqual(
    buildSubdivisionPlan({ parentKhasra: '125', totalArea: 20, transferArea: 2 }),
    { childKhasra: '125/1', transferArea: 2, remainingArea: 18 },
  );
});

test('buildSubdivisionPlan honours existing children', () => {
  const plan = buildSubdivisionPlan({
    parentKhasra: '125',
    totalArea: 20,
    transferArea: 2,
    existingChildKhasras: ['125/1'],
  });

  assert.equal(plan.childKhasra, '125/2');
  assert.equal(plan.remainingArea, 18);
});

test('buildSubdivisionPlan propagates area errors before generating a child id', () => {
  assert.throws(
    () => buildSubdivisionPlan({ parentKhasra: '125', totalArea: 2, transferArea: 9 }),
    RangeError,
  );
});
