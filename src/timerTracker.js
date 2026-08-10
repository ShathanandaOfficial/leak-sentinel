'use strict';

/**
 * Detects the classic "forgotten setInterval" leak: a timer is created
 * (often per-request, per-connection, or per-job) and never cleared,
 * so both the timer AND whatever closure it captured stay alive forever.
 */
class TimerTracker {
  constructor(opts = {}) {
    this.growthThreshold = opts.timerGrowthThreshold || 10;
    this._activeIntervals = new Set();
    this._activeTimeouts = new Set();
    this._history = [];
    this._patched = false;
    this._orig = {};
  }

  patch() {
    if (this._patched) return this;
    const self = this;

    this._orig.setInterval = global.setInterval;
    this._orig.clearInterval = global.clearInterval;
    this._orig.setTimeout = global.setTimeout;
    this._orig.clearTimeout = global.clearTimeout;

    global.setInterval = function (...args) {
      const handle = self._orig.setInterval.apply(this, args);
      self._activeIntervals.add(handle);
      return handle;
    };
    global.clearInterval = function (handle) {
      self._activeIntervals.delete(handle);
      return self._orig.clearInterval.call(this, handle);
    };
    global.setTimeout = function (...args) {
      const handle = self._orig.setTimeout.apply(this, args);
      self._activeTimeouts.add(handle);
      // one-shot timers auto-remove themselves from tracking once fired
      if (handle && typeof handle.unref === 'function') {
        const cb = args[0];
        args[0] = function (...cbArgs) {
          self._activeTimeouts.delete(handle);
          return cb.apply(this, cbArgs);
        };
      }
      return handle;
    };
    global.clearTimeout = function (handle) {
      self._activeTimeouts.delete(handle);
      return self._orig.clearTimeout.call(this, handle);
    };

    this._patched = true;
    return this;
  }

  unpatch() {
    if (!this._patched) return this;
    global.setInterval = this._orig.setInterval;
    global.clearInterval = this._orig.clearInterval;
    global.setTimeout = this._orig.setTimeout;
    global.clearTimeout = this._orig.clearTimeout;
    this._patched = false;
    return this;
  }

  snapshot() {
    const sample = {
      timestamp: Date.now(),
      activeIntervals: this._activeIntervals.size,
      activeTimeouts: this._activeTimeouts.size
    };
    this._history.push(sample);
    if (this._history.length > 200) this._history.shift();
    return sample;
  }

  analyze() {
    if (this._history.length < 3) return { status: 'insufficient-data' };
    const first = this._history[0];
    const last = this._history[this._history.length - 1];
    // intervals are the dangerous ones — a growing timeout count is often just
    // normal request-scoped timeouts in flight, but growing INTERVAL count
    // almost always means something is never being cleared.
    const intervalGrowth = last.activeIntervals - first.activeIntervals;

    let status = 'stable';
    if (intervalGrowth > this.growthThreshold) status = 'suspicious-growth';
    if (intervalGrowth > this.growthThreshold * 3) status = 'likely-leak';

    return {
      status,
      activeIntervalsNow: last.activeIntervals,
      activeTimeoutsNow: last.activeTimeouts,
      intervalGrowth
    };
  }
}

module.exports = { TimerTracker };
