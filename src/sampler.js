'use strict';

/**
 * Sampler takes periodic snapshots of process memory usage.
 * This is the foundation everything else (trends, alerts, scoring) builds on.
 */
class Sampler {
  /**
   * @param {object} opts
   * @param {number} opts.intervalMs - how often to sample (default 5000ms)
   * @param {number} opts.maxSamples - ring buffer size, avoids unbounded memory growth of the tool itself
   */
  constructor(opts = {}) {
    this.intervalMs = opts.intervalMs || 5000;
    this.maxSamples = opts.maxSamples || 720; // 1 hour at 5s interval by default
    this.samples = [];
    this._timer = null;
    this._listeners = { sample: [] };
  }

  _takeSample() {
    const mem = process.memoryUsage();
    const sample = {
      timestamp: Date.now(),
      rss: mem.rss,
      heapUsed: mem.heapUsed,
      heapTotal: mem.heapTotal,
      external: mem.external,
      arrayBuffers: mem.arrayBuffers || 0
    };

    this.samples.push(sample);
    if (this.samples.length > this.maxSamples) {
      this.samples.shift(); // ring buffer: drop oldest
    }

    for (const cb of this._listeners.sample) cb(sample);
    return sample;
  }

  /** Subscribe to each new sample as it's taken. Returns an unsubscribe function. */
  onSample(cb) {
    this._listeners.sample.push(cb);
    return () => {
      this._listeners.sample = this._listeners.sample.filter((f) => f !== cb);
    };
  }

  start() {
    if (this._timer) return this; // already running
    this._takeSample(); // immediate first sample so consumers don't wait a full interval
    this._timer = setInterval(() => this._takeSample(), this.intervalMs);
    this._timer.unref(); // don't keep the process alive just for sampling
    return this;
  }

  stop() {
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
    return this;
  }

  getSamples() {
    return this.samples.slice();
  }

  latest() {
    return this.samples[this.samples.length - 1] || null;
  }
}

module.exports = { Sampler };
