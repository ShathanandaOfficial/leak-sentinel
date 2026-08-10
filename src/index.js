'use strict';

const { Sampler } = require('./sampler');
const { Tracker } = require('./tracker');
const { AlertManager } = require('./alerts');
const { middleware } = require('./middleware');
const { ListenerTracker } = require('./listenerTracker');
const { TimerTracker } = require('./timerTracker');
const { GcMonitor } = require('./gcMonitor');
const { HeapDiffer } = require('./heapDiff');
const { computeLeakScore } = require('./leakScore');
const { RouteAttribution } = require('./routeAttribution');
const { detectContainerMemoryLimitBytes } = require('./containerLimits');
const { LeakFingerprinter } = require('./fingerprint');

/**
 * Sentinel is the public entry point. It wires the sampler (data collection),
 * tracker (trend analysis), and alert manager (thresholds) together, plus
 * the Tier 2 diagnostics (listeners, timers, GC, route attribution), and
 * exposes a small clean API for consumers.
 */
class Sentinel {
  constructor(opts = {}) {
    // Container-awareness: if no explicit RSS limit was given, auto-detect
    // the real cgroup memory limit and alert at 90% of it — well before the
    // container runtime OOM-kills the process, which is a hard kill with no
    // graceful shutdown chance.
    if (!opts.rssLimitBytes && opts.autoDetectContainer !== false) {
      const detected = detectContainerMemoryLimitBytes();
      if (detected.limitBytes) {
        opts = { ...opts, rssLimitBytes: Math.floor(detected.limitBytes * 0.9) };
        this.containerLimitSource = detected.source;
      }
    }

    this.sampler = new Sampler(opts);
    this.tracker = new Tracker(opts);
    this.alerts = new AlertManager(opts);
    this.saveFile = opts.saveFile || null;
    this.saveIntervalMs = opts.saveIntervalMs || 5000;
    this._saveTimer = null;

    // Tier 2 diagnostics — opt-in via opts.diagnostics (default true) since
    // listener/timer patching touches globals and some users may want pure
    // sampling only.
    this.diagnosticsEnabled = opts.diagnostics !== false;
    this.listenerTracker = new ListenerTracker(opts);
    this.timerTracker = new TimerTracker(opts);
    this.gcMonitor = new GcMonitor(opts);
    this.routeAttribution = new RouteAttribution(opts);
    this._heapBaseline = null; // set on first captureHeapDiff() call

    // Tier 3: dedup identical leaks across restarts, and (optionally)
    // auto-capture a heap diff the moment a leak is first suspected.
    // Default OFF: v8.getHeapSnapshot() is expensive enough on a large/fast-
    // growing heap (real event-loop time, real allocation) that running it
    // automatically can itself stall sampling and distort short-window
    // monitoring — exactly the scenario (CI runs, tight thresholds) where
    // accuracy matters most. Opt in explicitly when you want it.
    this.fingerprinter = new LeakFingerprinter({
      fingerprintFile: opts.fingerprintFile || (this.saveFile ? this.saveFile.replace(/\.json$/, '') + '-fingerprints.json' : null)
    });
    this.autoSnapshotOnLeak = opts.autoSnapshotOnLeak === true;
    this._autoSnapshotDir = opts.snapshotDir || null;
    this._autoSnapshotInFlight = false;
    // Windows of time when a heap snapshot was being captured. v8.getHeapSnapshot()
    // genuinely allocates tens of MB parsing the snapshot JSON, which — if not
    // excluded — gets picked up by the next few memory samples and makes our
    // OWN diagnostics look like a leak. Samples inside these windows (plus a
    // settle buffer for GC to reclaim the snapshot's temp allocations) are
    // excluded from trend analysis.
    this._heapSnapshotBusyWindows = [];

    // wire: every sample gets checked against instant thresholds, and also
    // triggers a Tier 2 diagnostics snapshot so their history lines up with
    // the memory samples in time.
    this.sampler.onSample((sample) => {
      this.alerts.checkSample(sample);
      if (this.diagnosticsEnabled) {
        this.listenerTracker.snapshot();
        this.timerTracker.snapshot();
      }
    });

    if (this.saveFile) {
      this._enablePersistence();
    }
  }

  _enablePersistence() {
    const fs = require('fs');
    const writeSnapshot = () => {
      try {
        fs.writeFileSync(this.saveFile, JSON.stringify(this.sampler.getSamples(), null, 2));
        if (this.diagnosticsEnabled) {
          // reuse the LAST computed diagnosis if fullDiagnosis() was already
          // called this tick (e.g. by the app itself), instead of recomputing
          // and double-recording the fingerprint. Only compute fresh if
          // nothing has called it recently.
          const now = Date.now();
          if (!this._lastDiagnosisAt || now - this._lastDiagnosisAt > this.saveIntervalMs / 2) {
            this.fullDiagnosis();
          }
          const diagFile = this.saveFile.replace(/\.json$/, '') + '-diagnosis.json';
          fs.writeFileSync(diagFile, JSON.stringify(this._lastDiagnosis, null, 2));
        }
      } catch (err) {
        console.error(`[leak-sentinel] failed to write ${this.saveFile}: ${err.message}`);
      }
    };
    this._saveTimer = setInterval(writeSnapshot, this.saveIntervalMs);
    this._saveTimer.unref();
    // also flush on graceful exit so a short-lived run still leaves a usable file
    process.on('exit', writeSnapshot);
    process.on('SIGINT', () => { writeSnapshot(); process.exit(0); });
  }

  start() {
    this.sampler.start();
    if (this.diagnosticsEnabled) {
      this.listenerTracker.patch();
      this.timerTracker.patch();
      this.gcMonitor.start();
      // Only warm the heap baseline if auto-snapshot is actually enabled —
      // otherwise this is pure overhead with no consumer.
      if (this.autoSnapshotOnLeak) {
        this.captureHeapDiff().catch(() => {});
      }
    }
    return this;
  }

  stop() {
    this.sampler.stop();
    if (this.diagnosticsEnabled) {
      this.listenerTracker.unpatch();
      this.timerTracker.unpatch();
      this.gcMonitor.stop();
    }
    return this;
  }

  /** Run trend analysis on current samples and check it against growth-rate alerts. */
  analyze() {
    const samples = this._excludeHeapSnapshotNoise(this.sampler.getSamples());
    const analysis = this.tracker.analyze(samples);
    this.alerts.checkTrend(analysis);
    return analysis;
  }

  /** Drop samples taken during (or shortly after) a heap snapshot capture — see constructor comment. */
  _excludeHeapSnapshotNoise(samples) {
    if (this._heapSnapshotBusyWindows.length === 0) return samples;
    return samples.filter((s) => !this._heapSnapshotBusyWindows.some((w) => s.timestamp >= w.start && s.timestamp <= w.end));
  }

  /**
   * Full Tier 2+3 diagnostic report: combines heap trend + listener + timer +
   * GC signals into one leak-suspect score with reasons, deduped against
   * previously-seen leak signatures so restarts don't spam "new" leaks.
   */
  fullDiagnosis() {
    const heapAnalysis = this.analyze();
    const listenerAnalysis = this.diagnosticsEnabled ? this.listenerTracker.analyze() : { status: 'insufficient-data' };
    const timerAnalysis = this.diagnosticsEnabled ? this.timerTracker.analyze() : { status: 'insufficient-data' };
    const gcAnalysis = this.diagnosticsEnabled ? this.gcMonitor.analyze() : { status: 'insufficient-data' };

    const leakScore = computeLeakScore({ heapAnalysis, listenerAnalysis, timerAnalysis, gcAnalysis });
    const diagnosis = { leakScore, heapAnalysis, listenerAnalysis, timerAnalysis, gcAnalysis };

    const fingerprint = LeakFingerprinter.fingerprintOf(diagnosis);
    const dedup = this.fingerprinter.record(fingerprint, { score: leakScore.score, verdict: leakScore.verdict });
    diagnosis.fingerprint = { id: fingerprint, ...dedup };

    this._lastDiagnosis = diagnosis;
    this._lastDiagnosisAt = Date.now();

    // Tier 3: the moment a leak is first suspected (not on every tick after),
    // automatically capture a heap object-type diff so nobody has to
    // manually reproduce it later. Fire-and-forget; never blocks the caller.
    if (
      this.autoSnapshotOnLeak &&
      leakScore.verdict === 'likely-leak' &&
      dedup.isNew &&
      !this._autoSnapshotInFlight
    ) {
      this._autoSnapshotInFlight = true;
      this.captureHeapDiff()
        .then((diff) => this._persistAutoSnapshot(fingerprint, diff))
        .catch((err) => console.error(`[leak-sentinel] auto-snapshot failed: ${err.message}`))
        .finally(() => { this._autoSnapshotInFlight = false; });
    }

    return diagnosis;
  }

  _persistAutoSnapshot(fingerprint, diff) {
    if (diff.status === 'baseline-captured') return; // first call ever, nothing to compare yet
    const fs = require('fs');
    const path = require('path');
    const dir = this._autoSnapshotDir || (this.saveFile ? path.dirname(this.saveFile) : process.cwd());
    const file = path.join(dir, `.leak-sentinel-snapshot-${fingerprint}.json`);
    try {
      fs.writeFileSync(file, JSON.stringify({ fingerprint, capturedAt: Date.now(), diff }, null, 2));
      console.error(`[leak-sentinel] auto-captured heap diff for new leak signature -> ${file}`);
    } catch (err) {
      console.error(`[leak-sentinel] failed to save auto-snapshot: ${err.message}`);
    }
  }

  /**
   * Captures a heap snapshot and diffs it against the previous call (or a
   * fresh baseline on first call). Heavier operation (100-500ms), call
   * on-demand rather than on every sample tick. Records a "busy window" so
   * the memory this operation itself allocates doesn't get misread as a
   * leak by the trend analyzer.
   */
  async captureHeapDiff(opts) {
    const windowStart = Date.now();
    const current = await HeapDiffer.captureSnapshot();
    // +1500ms settle buffer: GC needs a moment to reclaim the snapshot's
    // own temporary allocations (the parsed JSON, intermediate strings) —
    // without this, the very NEXT sample still shows the inflated heap.
    this._heapSnapshotBusyWindows.push({ start: windowStart, end: Date.now() + 1500 });
    if (this._heapSnapshotBusyWindows.length > 20) this._heapSnapshotBusyWindows.shift();

    if (!this._heapBaseline) {
      this._heapBaseline = current;
      return { status: 'baseline-captured', message: 'First snapshot captured as baseline. Call again later to see a diff.' };
    }
    const diff = HeapDiffer.diff(this._heapBaseline, current, opts);
    this._heapBaseline = current; // next call diffs against this one
    return diff;
  }

  onAlert(cb) {
    return this.alerts.onAlert(cb);
  }

  middleware(opts) {
    return middleware(this, opts);
  }

  /** Express middleware for per-route memory attribution (separate from the status middleware). */
  routeMiddleware() {
    return this.routeAttribution.middleware();
  }
}

/** Factory function — most users just want `sentinel(opts).start()`. */
function createSentinel(opts) {
  return new Sentinel(opts);
}

module.exports = createSentinel;
module.exports.Sentinel = Sentinel;
module.exports.Sampler = Sampler;
module.exports.Tracker = Tracker;
module.exports.AlertManager = AlertManager;
module.exports.ListenerTracker = ListenerTracker;
module.exports.TimerTracker = TimerTracker;
module.exports.GcMonitor = GcMonitor;
module.exports.HeapDiffer = HeapDiffer;
module.exports.RouteAttribution = RouteAttribution;
module.exports.computeLeakScore = computeLeakScore;
module.exports.detectContainerMemoryLimitBytes = detectContainerMemoryLimitBytes;
module.exports.LeakFingerprinter = LeakFingerprinter;
