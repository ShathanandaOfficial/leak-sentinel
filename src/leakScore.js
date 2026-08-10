'use strict';

/**
 * Combines every signal we have (heap trend, listener growth, timer growth,
 * GC pressure) into one 0-100 score. The point: a single "how worried should
 * I be" number for dashboards/CI gates, while the individual analyses remain
 * available for someone who wants to dig into WHY.
 *
 * Weights reflect real-world reliability: sustained heap trend is the
 * strongest signal (least noisy), GC pressure is corroborating but noisy on
 * its own, listener/timer growth are strong but only fire for those specific
 * leak patterns (not all leaks are listeners/timers).
 */
function computeLeakScore({ heapAnalysis, listenerAnalysis, timerAnalysis, gcAnalysis } = {}) {
  let score = 0;
  const reasons = [];

  if (heapAnalysis && heapAnalysis.status !== 'insufficient-data') {
    // Heap trend is the dominant, least-noisy signal — the Tracker only
    // calls 'likely-leak' at 5x the growth threshold, sustained across the
    // whole sampling window. A confident heap-only leak should be able to
    // cross the 'likely-leak' verdict on its own, matching the confidence
    // Tier 1's own report already expresses for the same status.
    if (heapAnalysis.status === 'likely-leak') { score += 70; reasons.push('sustained heap growth trend'); }
    else if (heapAnalysis.status === 'suspicious-growth') { score += 30; reasons.push('heap trending upward'); }
  }

  if (listenerAnalysis && listenerAnalysis.status !== 'insufficient-data') {
    if (listenerAnalysis.status === 'likely-leak') { score += 25; reasons.push('event listener count growing unboundedly'); }
    else if (listenerAnalysis.status === 'suspicious-growth') { score += 10; reasons.push('event listener count rising'); }
    if (listenerAnalysis.warning) { score += 10; reasons.push(listenerAnalysis.warning); }
  }

  if (timerAnalysis && timerAnalysis.status !== 'insufficient-data') {
    if (timerAnalysis.status === 'likely-leak') { score += 20; reasons.push('active interval count growing unboundedly'); }
    else if (timerAnalysis.status === 'suspicious-growth') { score += 8; reasons.push('active interval count rising'); }
  }

  if (gcAnalysis && gcAnalysis.status !== 'insufficient-data') {
    if (gcAnalysis.status === 'high-pressure') { score += 15; reasons.push('GC running frequently with long pauses'); }
    else if (gcAnalysis.status === 'elevated') { score += 7; reasons.push('GC activity elevated'); }
  }

  score = Math.min(100, score);

  let verdict = 'healthy';
  if (score >= 70) verdict = 'likely-leak';
  else if (score >= 35) verdict = 'suspicious';
  else if (score >= 15) verdict = 'watch';

  return { score, verdict, reasons };
}

module.exports = { computeLeakScore };
