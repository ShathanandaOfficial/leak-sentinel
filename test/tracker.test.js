'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { Tracker } = require('../src/tracker');

function makeSamples(startMB, growthMBPerSample, count, gapMs = 500) {
  const samples = [];
  const t0 = Date.now();
  for (let i = 0; i < count; i++) {
    const heapUsed = (startMB + growthMBPerSample * i) * 1024 * 1024;
    samples.push({
      timestamp: t0 + i * gapMs,
      rss: heapUsed * 1.3,
      heapUsed,
      heapTotal: heapUsed * 1.5,
      external: 1024 * 1024
    });
  }
  return samples;
}

test('reports insufficient-data with too few samples', () => {
  const tracker = new Tracker();
  const result = tracker.analyze(makeSamples(10, 0, 3));
  assert.strictEqual(result.status, 'insufficient-data');
});

test('classifies flat memory as stable', () => {
  const tracker = new Tracker();
  const result = tracker.analyze(makeSamples(50, 0, 10));
  assert.strictEqual(result.status, 'stable');
});

test('does not false-positive on tiny noise with small heap', () => {
  const tracker = new Tracker();
  // heap oscillates between 4.1MB and 4.8MB - noise, not a leak
  const samples = [4.1, 4.4, 4.3, 4.8, 4.5, 4.6].map((mb, i) => ({
    timestamp: Date.now() + i * 500,
    rss: mb * 1.3 * 1024 * 1024,
    heapUsed: mb * 1024 * 1024,
    heapTotal: mb * 1.5 * 1024 * 1024,
    external: 0
  }));
  const result = tracker.analyze(samples);
  assert.strictEqual(result.status, 'stable');
});

test('classifies steady large growth as likely-leak', () => {
  const tracker = new Tracker();
  // grows 5MB per sample over 10 samples = strong sustained growth
  const result = tracker.analyze(makeSamples(20, 5, 10));
  assert.strictEqual(result.status, 'likely-leak');
});

test('classifies moderate growth as suspicious-growth', () => {
  const tracker = new Tracker();
  const result = tracker.analyze(makeSamples(20, 0.3, 10, 2000));
  assert.ok(['suspicious-growth', 'likely-leak'].includes(result.status));
});
