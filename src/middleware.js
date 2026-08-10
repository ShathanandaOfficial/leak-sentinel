'use strict';

/**
 * Express-compatible middleware. Attaches sentinel to the app and exposes
 * a /__leak-sentinel/status JSON endpoint for quick inspection in dev.
 *
 * Usage:
 *   const sentinel = require('leak-sentinel');
 *   app.use(sentinel.middleware());
 */
function middleware(sentinelInstance, opts = {}) {
  const statusPath = opts.statusPath || '/__leak-sentinel/status';

  return function leakSentinelMiddleware(req, res, next) {
    if (req.path === statusPath) {
      const samples = sentinelInstance.sampler.getSamples();
      const analysis = sentinelInstance.tracker.analyze(samples);
      res.json({
        latest: sentinelInstance.sampler.latest(),
        analysis,
        sampleCount: samples.length
      });
      return;
    }
    next();
  };
}

module.exports = { middleware };
