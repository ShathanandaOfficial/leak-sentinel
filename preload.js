'use strict';

// Usage: node -r leak-sentinel/preload your-app.js
// Attaches a sentinel with sensible defaults and auto-saves samples to
// .leak-sentinel-samples.json in the current directory, so `leak-sentinel report`
// has something to read afterward. No code changes needed in your app.

const path = require('path');
const createSentinel = require('./src/index');

const saveFile = process.env.LEAK_SENTINEL_FILE || path.join(process.cwd(), '.leak-sentinel-samples.json');
const intervalMs = Number(process.env.LEAK_SENTINEL_INTERVAL_MS) || 1000;

const sentinel = createSentinel({
  intervalMs,
  saveFile,
  saveIntervalMs: 2000,
  heapUsedLimitBytes: Number(process.env.LEAK_SENTINEL_HEAP_LIMIT_MB || 0) * 1024 * 1024 || null,
  growthPerMinBytes: 1 * 1024 * 1024
});

sentinel.onAlert((alert) => {
  console.error(`\x1b[33m[leak-sentinel:${alert.type}]\x1b[0m ${alert.message}`);
});

sentinel.start();
console.error(`[leak-sentinel] attached — sampling every ${intervalMs}ms, saving to ${saveFile}`);
