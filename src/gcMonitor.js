'use strict';
const { PerformanceObserver } = require('perf_hooks');

/**
 * Watches actual GC activity. A classic early leak symptom: GC starts running
 * MORE OFTEN and taking LONGER as it works harder to reclaim shrinking free
 * space, well before heapUsed visibly trends upward in samples. This catches
 * that earlier than the Tracker's slope-based detection can.
 */
class GcMonitor {
  constructor(opts = {}) {
    this._observer = null;
    this._events = []; // { kind, duration, timestamp }
    this.maxEvents = opts.maxGcEvents || 500;
  }

  start() {
    if (this._observer) return this;
    this._observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        this._events.push({
          kind: entry.detail?.kind ?? entry.kind ?? 'unknown',
          duration: entry.duration,
          timestamp: Date.now()
        });
        if (this._events.length > this.maxEvents) this._events.shift();
      }
    });
    this._observer.observe({ entryTypes: ['gc'] });
    return this;
  }

  stop() {
    if (this._observer) {
      this._observer.disconnect();
      this._observer = null;
    }
    return this;
  }

  /** Summarize GC activity over a recent window (default: all retained events). */
  analyze(windowMs = null) {
    let events = this._events;
    if (windowMs) {
      const cutoff = Date.now() - windowMs;
      events = events.filter((e) => e.timestamp >= cutoff);
    }
    if (events.length === 0) return { status: 'insufficient-data', gcCount: 0 };

    const durations = events.map((e) => e.duration);
    const totalPauseMs = durations.reduce((a, b) => a + b, 0);
    const avgPauseMs = totalPauseMs / durations.length;
    const maxPauseMs = Math.max(...durations);

    const durationMs = events[events.length - 1].timestamp - events[0].timestamp;
    // Guard against the same extrapolation-noise problem as Tracker: a
    // handful of GC events in a very short window produces a nonsensical
    // "per minute" rate when extrapolated. Require a minimum real window.
    const MIN_WINDOW_MS = 2000;
    const gcPerMin = durationMs >= MIN_WINDOW_MS ? (events.length / durationMs) * 60000 : null;

    let status = 'normal';
    if (gcPerMin !== null) {
      if (gcPerMin > 20 && avgPauseMs > 10) status = 'elevated';
      if (gcPerMin > 40 && avgPauseMs > 20) status = 'high-pressure';
    }

    return {
      status,
      gcCount: events.length,
      gcPerMin: gcPerMin !== null ? Math.round(gcPerMin * 10) / 10 : null,
      avgPauseMs: Math.round(avgPauseMs * 100) / 100,
      maxPauseMs: Math.round(maxPauseMs * 100) / 100,
      totalPauseMs: Math.round(totalPauseMs)
    };
  }
}

module.exports = { GcMonitor };
