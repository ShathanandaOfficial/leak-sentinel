'use strict';

/**
 * AlertManager fires callbacks when memory crosses configured thresholds.
 * Debounced so a single noisy sample doesn't spam alerts.
 */
class AlertManager {
  /**
   * @param {object} opts
   * @param {number} opts.heapUsedLimitBytes - absolute heap limit
   * @param {number} opts.rssLimitBytes - absolute RSS limit
   * @param {number} opts.growthPerMinBytes - trend-based limit (from Tracker output)
   * @param {number} opts.cooldownMs - minimum time between repeated alerts of the same type
   */
  constructor(opts = {}) {
    this.heapUsedLimitBytes = opts.heapUsedLimitBytes || null;
    this.rssLimitBytes = opts.rssLimitBytes || null;
    this.growthPerMinBytes = opts.growthPerMinBytes || null;
    this.cooldownMs = opts.cooldownMs || 60000;

    this._handlers = [];
    this._lastFired = {}; // type -> timestamp, for cooldown
  }

  onAlert(cb) {
    this._handlers.push(cb);
    return () => { this._handlers = this._handlers.filter((f) => f !== cb); };
  }

  _fire(alert) {
    const now = Date.now();
    const last = this._lastFired[alert.type] || 0;
    if (now - last < this.cooldownMs) return; // still cooling down, skip
    this._lastFired[alert.type] = now;
    for (const h of this._handlers) h(alert);
  }

  /** Call this with each new sample. */
  checkSample(sample) {
    if (this.heapUsedLimitBytes && sample.heapUsed > this.heapUsedLimitBytes) {
      this._fire({
        type: 'heap-threshold',
        message: `heapUsed (${(sample.heapUsed / 1048576).toFixed(1)}MB) exceeded limit (${(this.heapUsedLimitBytes / 1048576).toFixed(1)}MB)`,
        sample
      });
    }
    if (this.rssLimitBytes && sample.rss > this.rssLimitBytes) {
      this._fire({
        type: 'rss-threshold',
        message: `RSS (${(sample.rss / 1048576).toFixed(1)}MB) exceeded limit (${(this.rssLimitBytes / 1048576).toFixed(1)}MB)`,
        sample
      });
    }
  }

  /** Call this with each Tracker.analyze() result. */
  checkTrend(analysis) {
    if (analysis.status === 'insufficient-data') return;
    if (this.growthPerMinBytes && analysis.heapUsed.growthPerMinBytes > this.growthPerMinBytes) {
      this._fire({
        type: 'growth-rate',
        message: `heap growing at ${(analysis.heapUsed.growthPerMinBytes / 1048576).toFixed(2)}MB/min (status: ${analysis.status})`,
        analysis
      });
    } else if (analysis.status === 'likely-leak') {
      this._fire({
        type: 'likely-leak',
        message: `sustained heap growth pattern detected (${(analysis.heapUsed.growthPerMinBytes / 1048576).toFixed(2)}MB/min)`,
        analysis
      });
    }
  }
}

module.exports = { AlertManager };
