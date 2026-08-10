'use strict';
const createSentinel = require('../src/index');

const sentinel = createSentinel({ intervalMs: 500 });
sentinel.onAlert((a) => console.log(`[ALERT:${a.type}] ${a.message}`));
sentinel.start();

// simulate normal request handling: create and discard objects, no retained growth
setInterval(() => {
  const temp = new Array(2000).fill('x'.repeat(100));
  temp.length = 0; // discarded, eligible for GC
}, 100);

setInterval(() => {
  const analysis = sentinel.analyze();
  if (analysis.status !== 'insufficient-data') {
    console.log(`[trend] status=${analysis.status} heapUsed=${(analysis.heapUsed.end / 1048576).toFixed(1)}MB growth=${(analysis.heapUsed.growthPerMinBytes / 1048576).toFixed(2)}MB/min`);
  }
}, 3000);

setTimeout(() => { console.log('\nDemo complete.'); process.exit(0); }, 18000);
