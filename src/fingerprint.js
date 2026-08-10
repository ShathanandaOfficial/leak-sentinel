'use strict';
const fs = require('fs');
const crypto = require('crypto');

/**
 * Two different leaks (different root cause) should both surface. The SAME
 * leak, still not fixed, restarting the process every deploy, should not
 * spam a fresh alert every time as if it were new. This computes a stable
 * fingerprint from the signal shape (which detectors fired + what the top
 * heap grower type is, NOT raw byte counts which are never identical run
 * to run) and persists seen fingerprints to disk so dedup survives restarts.
 */
class LeakFingerprinter {
  constructor(opts = {}) {
    this.storePath = opts.fingerprintFile || null; // if null, dedup is in-memory only for this process
    this._seen = new Map(); // fingerprint -> { firstSeen, count, summary }
    if (this.storePath) this._load();
  }

  _load() {
    try {
      const data = JSON.parse(fs.readFileSync(this.storePath, 'utf8'));
      this._seen = new Map(Object.entries(data));
    } catch { /* no existing store yet, start fresh */ }
  }

  _persist() {
    if (!this.storePath) return;
    try {
      fs.writeFileSync(this.storePath, JSON.stringify(Object.fromEntries(this._seen), null, 2));
    } catch { /* best-effort — dedup still works in-memory even if disk write fails */ }
  }

  /**
   * Build a fingerprint from the diagnosis shape: which signals are
   * abnormal + the top heap-grower type name (if a heap diff was captured).
   * Explicitly excludes byte counts/timestamps since those differ every run
   * even for the exact same underlying bug.
   */
  static fingerprintOf(diagnosis, heapDiff = null) {
    const parts = [];
    if (diagnosis.heapAnalysis?.status && diagnosis.heapAnalysis.status !== 'stable') {
      parts.push('heap:' + diagnosis.heapAnalysis.status);
    }
    if (diagnosis.listenerAnalysis?.status && diagnosis.listenerAnalysis.status !== 'stable') {
      parts.push('listener:' + diagnosis.listenerAnalysis.status);
    }
    if (diagnosis.timerAnalysis?.status && diagnosis.timerAnalysis.status !== 'stable') {
      parts.push('timer:' + diagnosis.timerAnalysis.status);
    }
    if (heapDiff?.topGrowers?.length) {
      parts.push('growers:' + heapDiff.topGrowers.slice(0, 3).map((g) => g.type).join(','));
    }
    const raw = parts.sort().join('|');
    return crypto.createHash('sha1').update(raw).digest('hex').slice(0, 12);
  }

  /**
   * Records a leak signature. Returns { isNew, occurrences, firstSeen }.
   * Callers should only alert loudly when isNew is true; otherwise this is
   * a known, already-flagged issue.
   */
  record(fingerprint, summary = {}) {
    const existing = this._seen.get(fingerprint);
    if (existing) {
      existing.count += 1;
      existing.lastSeen = Date.now();
      this._persist();
      return { isNew: false, occurrences: existing.count, firstSeen: existing.firstSeen };
    }
    this._seen.set(fingerprint, { firstSeen: Date.now(), lastSeen: Date.now(), count: 1, summary });
    this._persist();
    return { isNew: true, occurrences: 1, firstSeen: Date.now() };
  }

  knownFingerprints() {
    return Array.from(this._seen.entries()).map(([fp, data]) => ({ fingerprint: fp, ...data }));
  }
}

module.exports = { LeakFingerprinter };
