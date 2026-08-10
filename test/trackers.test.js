'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const EventEmitter = require('events');
const { ListenerTracker } = require('../src/listenerTracker');
const { TimerTracker } = require('../src/timerTracker');

test('ListenerTracker detects growth and stays stable when flat', () => {
  const lt = new ListenerTracker({ listenerGrowthThreshold: 5 });
  lt.patch();
  try {
    const emitter = new EventEmitter();
    lt.snapshot();
    lt.snapshot();
    lt.snapshot();
    const flat = lt.analyze();
    assert.strictEqual(flat.status, 'stable');

    for (let i = 0; i < 20; i++) emitter.on('x', () => {});
    lt.snapshot();
    const grown = lt.analyze();
    assert.strictEqual(grown.status, 'likely-leak');
  } finally {
    lt.unpatch();
  }
});

test('TimerTracker flags growing intervals but not properly cleared ones', () => {
  const tt = new TimerTracker({ timerGrowthThreshold: 3 });
  tt.patch();
  try {
    tt.snapshot();
    const h = setInterval(() => {}, 100000);
    tt.snapshot();
    clearInterval(h);
    tt.snapshot();
    const result = tt.analyze();
    assert.strictEqual(result.status, 'stable');
    assert.strictEqual(result.activeIntervalsNow, 0);
  } finally {
    tt.unpatch();
  }
});
