// ESM entry point. The implementation stays in CommonJS (src/index.js) —
// this file just re-exports it in ESM shape so `import` users get both
// a default export and proper named exports (import { Sentinel } from ...).
import createSentinel from './index.js';

export default createSentinel;
export const Sentinel = createSentinel.Sentinel;
export const Sampler = createSentinel.Sampler;
export const Tracker = createSentinel.Tracker;
export const AlertManager = createSentinel.AlertManager;
export const ListenerTracker = createSentinel.ListenerTracker;
export const TimerTracker = createSentinel.TimerTracker;
export const GcMonitor = createSentinel.GcMonitor;
export const HeapDiffer = createSentinel.HeapDiffer;
export const RouteAttribution = createSentinel.RouteAttribution;
export const computeLeakScore = createSentinel.computeLeakScore;
export const detectContainerMemoryLimitBytes = createSentinel.detectContainerMemoryLimitBytes;
export const LeakFingerprinter = createSentinel.LeakFingerprinter;
