'use strict';

// This script simulates a Node process with a classic memory leak
// (an array that keeps growing and is never cleared) and runs
// leak-sentinel against it to prove Tier 1 detects it correctly.

const createSentinel = require('../src/index');

const sentinel = createSentinel({
  intervalMs: 500,          // sample twice a second for a fast demo
  heapUsedLimitBytes: 150 * 1024 * 1024,
  growthPerMinBytes: 1 * 1024 * 1024
});

sentinel.onAlert((alert) => {
  console.log(`[ALERT:${alert.type}] ${alert.message}`);
});

sentinel.start();

// THE LEAK: this array is pushed to forever and never cleared.
// This is the #1 real-world Node leak pattern (cache/log array with no eviction).
const leakyStore = [];
setInterval(() => {
  for (let i = 0; i < 5000; i++) {
    leakyStore.push({ id: i, data: 'x'.repeat(200), ts: Date.now() });
  }
}, 200);

// print a live trend report every 3 seconds
setInterval(() => {
  const analysis = sentinel.analyze();
  if (analysis.status === 'insufficient-data') {
    console.log(`(warming up, need ${analysis.samplesNeeded} more samples)`);
  } else {
    console.log(
      `[trend] status=${analysis.status} heapUsed=${(analysis.heapUsed.end / 1048576).toFixed(1)}MB ` +
      `growth=${(analysis.heapUsed.growthPerMinBytes / 1048576).toFixed(2)}MB/min`
    );
  }
}, 3000);

console.log('Leaky demo server running. Watching memory with leak-sentinel...\n');

// auto-exit after 30s so the demo doesn't run forever
setTimeout(() => {
  console.log('\nDemo complete.');
  process.exit(0);
}, 30000);
