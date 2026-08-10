'use strict';

/**
 * Wraps Express request handling to measure heapUsed before/after each
 * request and attribute the delta to the route pattern. A single request's
 * delta is noisy (GC timing is nondeterministic), but averaged over many
 * requests to the same route, a genuinely leaking route shows a consistently
 * positive average delta while healthy routes hover near zero.
 */
class RouteAttribution {
  constructor(opts = {}) {
    this.minSamplesForConfidence = opts.minSamplesForConfidence || 20;
    this._stats = new Map(); // route -> { count, totalDeltaBytes, maxDeltaBytes }
  }

  middleware() {
    const self = this;
    return function routeAttributionMiddleware(req, res, next) {
      const heapBefore = process.memoryUsage().heapUsed;

      res.on('finish', () => {
        // route pattern if Express matched one (e.g. "/users/:id"), else raw path
        const route = (req.route && req.route.path) || req.path || 'unknown';
        const heapAfter = process.memoryUsage().heapUsed;
        const delta = heapAfter - heapBefore;

        const existing = self._stats.get(route) || { count: 0, totalDeltaBytes: 0, maxDeltaBytes: -Infinity };
        existing.count += 1;
        existing.totalDeltaBytes += delta;
        existing.maxDeltaBytes = Math.max(existing.maxDeltaBytes, delta);
        self._stats.set(route, existing);
      });

      next();
    };
  }

  /** Returns routes ranked by average heap delta per request — top of list = most suspicious. */
  analyze(opts = {}) {
    const topN = opts.topN || 10;
    const results = [];

    for (const [route, stats] of this._stats.entries()) {
      const avgDeltaBytes = stats.totalDeltaBytes / stats.count;
      results.push({
        route,
        requestCount: stats.count,
        avgDeltaBytes: Math.round(avgDeltaBytes),
        maxDeltaBytes: Math.round(stats.maxDeltaBytes),
        confidence: stats.count >= this.minSamplesForConfidence ? 'high' : 'low'
      });
    }

    results.sort((a, b) => b.avgDeltaBytes - a.avgDeltaBytes);
    return results.slice(0, topN);
  }
}

module.exports = { RouteAttribution };
