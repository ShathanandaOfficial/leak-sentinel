'use strict';
const EventEmitter = require('events');

/**
 * Detects the classic Node leak pattern: listeners added to an EventEmitter
 * (or subclass — req/res, streams, sockets, custom emitters) that are never
 * removed, growing unboundedly. Node already warns at 11 listeners on ONE
 * event via MaxListenersExceededWarning, but that's per-emitter-instance and
 * easy to miss in logs. This tracks growth trends across the whole process.
 */
class ListenerTracker {
  constructor(opts = {}) {
    this.growthThreshold = opts.listenerGrowthThreshold || 20; // flag if total listeners grow past this within window
    this._history = []; // [{ timestamp, total, byEvent: Map }]
    this._patched = false;
    this._originalAdd = null;
    this._originalRemove = null;
    this._liveEmitters = new Set(); // WeakSet would be better but we need iteration; using Set + cleanup
  }

  /**
   * Monkey-patches EventEmitter.prototype so every emitter created anywhere
   * in the process (Express req/res, streams, custom emitters, third-party
   * libs) gets tracked automatically. This is the only way to see leaks that
   * originate in dependencies, not just your own code.
   */
  patch() {
    if (this._patched) return this;
    const self = this;
    this._originalAdd = EventEmitter.prototype.addListener;

    EventEmitter.prototype.addListener = function (event, listener) {
      self._liveEmitters.add(new WeakRef(this));
      return self._originalAdd.call(this, event, listener);
    };
    EventEmitter.prototype.on = EventEmitter.prototype.addListener;

    this._patched = true;
    return this;
  }

  unpatch() {
    if (!this._patched) return this;
    EventEmitter.prototype.addListener = this._originalAdd;
    EventEmitter.prototype.on = this._originalAdd;
    this._patched = false;
    return this;
  }

  /** Snapshot current total listener count across all tracked live emitters. */
  snapshot() {
    let total = 0;
    let deadRefs = 0;
    const perEmitterCounts = [];

    for (const ref of this._liveEmitters) {
      const emitter = ref.deref();
      if (!emitter) { deadRefs++; continue; }
      const count = emitter.eventNames().reduce((sum, ev) => sum + emitter.listenerCount(ev), 0);
      if (count > 0) perEmitterCounts.push(count);
      total += count;
    }

    // periodic cleanup of GC'd emitter refs so the tracking set itself doesn't grow forever
    if (deadRefs > 100) {
      for (const ref of this._liveEmitters) {
        if (!ref.deref()) this._liveEmitters.delete(ref);
      }
    }

    const sample = {
      timestamp: Date.now(),
      totalListeners: total,
      trackedEmitters: perEmitterCounts.length,
      maxOnSingleEmitter: perEmitterCounts.length ? Math.max(...perEmitterCounts) : 0
    };
    this._history.push(sample);
    if (this._history.length > 200) this._history.shift();
    return sample;
  }

  /** Analyze history for sustained listener growth = likely leak. */
  analyze() {
    if (this._history.length < 3) {
      return { status: 'insufficient-data' };
    }
    const first = this._history[0];
    const last = this._history[this._history.length - 1];
    const growth = last.totalListeners - first.totalListeners;

    let status = 'stable';
    if (growth > this.growthThreshold) status = 'suspicious-growth';
    if (growth > this.growthThreshold * 3) status = 'likely-leak';

    return {
      status,
      totalListenersNow: last.totalListeners,
      growth,
      maxOnSingleEmitter: last.maxOnSingleEmitter,
      warning: last.maxOnSingleEmitter >= 11
        ? `one emitter has ${last.maxOnSingleEmitter} listeners on a single event — likely a missing removeListener/off call`
        : null
    };
  }
}

module.exports = { ListenerTracker };
