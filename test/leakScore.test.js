'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { computeLeakScore } = require('../src/leakScore');

test('scores 0 when all signals are healthy/insufficient', () => {
  const result = computeLeakScore({
    heapAnalysis: { status: 'stable' },
    listenerAnalysis: { status: 'stable' },
    timerAnalysis: { status: 'insufficient-data' },
    gcAnalysis: { status: 'normal' }
  });
  assert.strictEqual(result.score, 0);
  assert.strictEqual(result.verdict, 'healthy');
});

test('scores high when heap trend is a likely-leak', () => {
  const result = computeLeakScore({
    heapAnalysis: { status: 'likely-leak' },
    listenerAnalysis: { status: 'insufficient-data' },
    timerAnalysis: { status: 'insufficient-data' },
    gcAnalysis: { status: 'insufficient-data' }
  });
  assert.ok(result.score >= 35, 'single strong signal should push into suspicious+ territory');
});

test('combines multiple signals into a higher score than any single one', () => {
  const single = computeLeakScore({ heapAnalysis: { status: 'suspicious-growth' } });
  const combined = computeLeakScore({
    heapAnalysis: { status: 'suspicious-growth' },
    listenerAnalysis: { status: 'likely-leak' },
    timerAnalysis: { status: 'suspicious-growth' }
  });
  assert.ok(combined.score > single.score);
  assert.ok(combined.reasons.length >= 3);
});

test('never exceeds 100', () => {
  const result = computeLeakScore({
    heapAnalysis: { status: 'likely-leak' },
    listenerAnalysis: { status: 'likely-leak', warning: 'x' },
    timerAnalysis: { status: 'likely-leak' },
    gcAnalysis: { status: 'high-pressure' }
  });
  assert.ok(result.score <= 100);
});
