'use strict';

/**
 * Tracker consumes samples from the Sampler and computes memory growth trends.
 * A "leak" signature we care about: heapUsed climbing steadily across many
 * samples even after GC would be expected to reclaim memory — not a single spike.
 */
class Tracker {
  constructor(opts = {}) {
    // minimum samples before we trust a trend calculation (avoid noisy false positives)
    this.minSamplesForTrend = opts.minSamplesForTrend || 6;
    // Node startup itself allocates several MB (module loading, JIT warm-up)
    // in the first couple seconds — real growth, but not a leak. Excluding
    // it from trend classification is the only fix that works for both long
    // continuous monitoring AND short CI-style runs (where warm-up can be
    // most of the whole window).
    this.warmupMs = opts.warmupMs != null ? opts.warmupMs : 2000;
  }

  /**
   * Linear regression slope of heapUsed over time -> bytes/ms growth rate.
   * Simple, cheap, and good enough to detect sustained trends vs noise.
   */
  _slope(samples, key) {
    const n = samples.length;
    if (n < 2) return 0;

    const t0 = samples[0].timestamp;
    const xs = samples.map((s) => s.timestamp - t0); // normalize time to avoid huge numbers
    const ys = samples.map((s) => s[key]);

    const meanX = xs.reduce((a, b) => a + b, 0) / n;
    const meanY = ys.reduce((a, b) => a + b, 0) / n;

    let num = 0, den = 0;
    for (let i = 0; i < n; i++) {
      num += (xs[i] - meanX) * (ys[i] - meanY);
      den += (xs[i] - meanX) ** 2;
    }
    return den === 0 ? 0 : num / den; // bytes per ms
  }

  analyze(samples) {
    if (samples.length < this.minSamplesForTrend) {
      return { status: 'insufficient-data', samplesNeeded: this.minSamplesForTrend - samples.length };
    }

    // Exclude the warm-up window from trend CLASSIFICATION (slope/status),
    // while still showing the true overall start->end totals for context.
    const overallFirst = samples[0];
    const overallLast = samples[samples.length - 1];
    const cutoff = overallFirst.timestamp + this.warmupMs;
    let trendSamples = samples.filter((s) => s.timestamp >= cutoff);
    // if excluding warm-up leaves too little to analyze (very short run),
    // fall back to the full set rather than refusing to classify at all —
    // the duration/absolute-growth guards below still protect against noise.
    if (trendSamples.length < this.minSamplesForTrend) trendSamples = samples;

    const heapSlope = this._slope(trendSamples, 'heapUsed');       // bytes/ms
    const rssSlope = this._slope(trendSamples, 'rss');
    const externalSlope = this._slope(trendSamples, 'external');

    const heapGrowthPerMin = heapSlope * 60000;
    const rssGrowthPerMin = rssSlope * 60000;

    const trendFirst = trendSamples[0];
    const trendLast = trendSamples[trendSamples.length - 1];
    const trendDurationMs = trendLast.timestamp - trendFirst.timestamp;
    const trendAbsoluteHeapGrowth = trendLast.heapUsed - trendFirst.heapUsed;
    const durationMs = overallLast.timestamp - overallFirst.timestamp;

    // Guard against extrapolation noise, two ways:
    // 1) a short window with a tiny absolute change (e.g. 300KB on a mostly-
    //    empty heap) can produce a huge extrapolated MB/min figure — require
    //    real, accumulated growth (measured on the POST-warm-up window) before
    //    trusting the rate at all.
    // 2) even that real growth, extrapolated from a short window, can look
    //    like a huge rate — require a minimum real time window too.
    const MIN_ABSOLUTE_GROWTH_BYTES = 2 * 1024 * 1024; // 2MB actually accumulated
    const MIN_WINDOW_MS_FOR_TREND = 2000; // don't extrapolate rate from <2s of post-warmup data
    const LEAK_THRESHOLD_BYTES_PER_MIN = 1024 * 1024;

    let status = 'stable';
    if (trendAbsoluteHeapGrowth >= MIN_ABSOLUTE_GROWTH_BYTES && trendDurationMs >= MIN_WINDOW_MS_FOR_TREND) {
      if (heapGrowthPerMin > LEAK_THRESHOLD_BYTES_PER_MIN) status = 'suspicious-growth';
      if (heapGrowthPerMin > LEAK_THRESHOLD_BYTES_PER_MIN * 5) status = 'likely-leak';
    }

    return {
      status,
      durationMs,
      sampleCount: samples.length,
      heapUsed: {
        start: overallFirst.heapUsed,
        end: overallLast.heapUsed,
        growthPerMinBytes: Math.round(heapGrowthPerMin)
      },
      rss: {
        start: overallFirst.rss,
        end: overallLast.rss,
        growthPerMinBytes: Math.round(rssGrowthPerMin)
      },
      external: {
        growthPerMinBytes: Math.round(externalSlope * 60000)
      }
    };
  }
}

module.exports = { Tracker };
