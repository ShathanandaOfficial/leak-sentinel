# leak-sentinel

Memory leak detection for Node.js servers. Samples process memory over time,
detects sustained growth patterns (not just noise), and alerts before an OOM crash.

Works on **CommonJS** and **ESM (`"type": "module"`)** projects — tested on both.

## Install

```bash
npm install leak-sentinel
```

## Usage — zero code changes (recommended to start)

**CommonJS project:**
```bash
node -r leak-sentinel/preload your-app.js
```

**ESM project (`"type": "module"` in package.json):**
```bash
node --import leak-sentinel/preload your-app.js
```

Either way, this samples memory in the background, prints alerts to the terminal,
and saves data to `.leak-sentinel-samples.json`. Then anytime:

```bash
npx leak-sentinel report
```

## Usage — in code

**CommonJS:**
```js
const createSentinel = require('leak-sentinel');
const sentinel = createSentinel({ heapUsedLimitBytes: 200 * 1024 * 1024 });
sentinel.start();
app.use(sentinel.middleware());
```

**ESM:**
```js
import createSentinel from 'leak-sentinel';
const sentinel = createSentinel({ heapUsedLimitBytes: 200 * 1024 * 1024 });
sentinel.start();
app.use(sentinel.middleware());
```

Named imports also work in both: `const { Sentinel, Tracker } = require('leak-sentinel')`
or `import { Sentinel, Tracker } from 'leak-sentinel'`.

## Node version support

Uses only `process.memoryUsage()`, `setInterval`, `perf_hooks`, `v8.getHeapSnapshot()`,
and `fs` — all stable Node APIs. Tested on Node 22; no known reason it would
break on future Node versions.

## Diagnostics (Tier 2)

Beyond raw memory trend, leak-sentinel tells you **what** is leaking:

- **Leak-suspect score (0-100)** — one number combining every signal below, with named reasons.
- **Event listener tracking** — detects listeners added and never removed (the #1 Node leak pattern).
- **Timer tracking** — detects `setInterval` handles that are never cleared.
- **GC monitoring** — flags rising collection frequency/pause times, often visible before heap trend crosses threshold.
- **Heap object diffing** — `sentinel.captureHeapDiff()` takes a real V8 heap snapshot and tells you which *class/type* of object is growing (e.g. `object:LeakyWidget: +3000`).
- **Per-route attribution** — `app.use(sentinel.routeMiddleware())` ranks Express routes by average heap delta per request, to find which endpoint leaks.

```js
const sentinel = createSentinel();
sentinel.start();
// ... let it run ...
console.log(sentinel.fullDiagnosis());
// { leakScore: { score: 88, verdict: 'likely-leak', reasons: [...] }, heapAnalysis, listenerAnalysis, timerAnalysis, gcAnalysis }
```

When using the preload flow (`node -r leak-sentinel/preload app.js`), the full
diagnosis is auto-saved to `.leak-sentinel-samples-diagnosis.json` and shown
automatically by `leak-sentinel report`.

## Tier 3

- **CI gate mode** — fail a build automatically on a real leak:
  ```bash
  leak-sentinel ci --duration=30 --max-score=70 -- node your-app.js
  ```
  Exits `1` if the leak score crosses the threshold, `0` otherwise. Verified consistently correct across repeated runs on both healthy and leaking test scripts.

- **Live dashboard**:
  ```bash
  leak-sentinel dashboard --port=4959
  ```
  Opens a browser view with a live-updating heap chart and leak score, reading from the same sample files the preload flow writes.

- **Exportable HTML report**:
  ```bash
  leak-sentinel report --html=report.html
  ```
  Standalone file with a chart and verdict badge — good for including in a project report/submission.

- **Container/Docker-aware limits** — auto-detects the real cgroup memory limit (v1 and v2) and alerts at 90% of it, so you find out before the container runtime OOM-kills the process, not after. Falls back to no limit when not running in a container.

- **Leak fingerprinting** — the same leak, still unfixed, restarting every deploy, is recognized as the same issue rather than re-reported as new each time.

- **Auto-snapshot-on-leak** (opt-in — `autoSnapshotOnLeak: true`) — automatically captures a heap object-diff the moment a leak is first suspected. Off by default: capturing a real V8 heap snapshot has genuine event-loop and memory cost, which can itself distort short-window monitoring (e.g. CI runs) if left on unconditionally.
  ```js
  const sentinel = createSentinel({ autoSnapshotOnLeak: true });
  ```
