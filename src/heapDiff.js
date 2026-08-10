'use strict';
const v8 = require('v8');

/**
 * Takes real V8 heap snapshots (the same format Chrome DevTools uses) and
 * buckets objects by constructor/type name, so we can answer "what KIND of
 * object grew" — not just "heap got bigger". This is heavier than sampling
 * (freezes the event loop briefly, ~100-500ms depending on heap size) so
 * it's meant to be called occasionally (on alert, or on-demand), not on
 * every sample tick.
 */
class HeapDiffer {
  /** Captures a snapshot and returns { countsByType: Map<name, count>, totalObjects, sizeByType: Map }. */
  static async captureSnapshot() {
    const raw = await HeapDiffer._readSnapshot();
    return HeapDiffer._bucketByType(raw);
  }

  static _readSnapshot() {
    return new Promise((resolve, reject) => {
      const stream = v8.getHeapSnapshot();
      let data = '';
      stream.on('data', (chunk) => { data += chunk; });
      stream.on('end', () => {
        try { resolve(JSON.parse(data)); }
        catch (err) { reject(err); }
      });
      stream.on('error', reject);
    });
  }

  static _bucketByType(snap) {
    const fields = snap.snapshot.meta.node_fields; // e.g. ['type','name','id','self_size','edge_count','trace_node_id','detachedness']
    const typeIdx = fields.indexOf('type');
    const nameIdx = fields.indexOf('name');
    const sizeIdx = fields.indexOf('self_size');
    const stride = fields.length;

    const nodeTypes = snap.snapshot.meta.node_types[0]; // array of type-name strings, indexed by the 'type' field value
    const strings = snap.strings;
    const nodes = snap.nodes;

    const countsByType = new Map();
    const sizeByType = new Map();
    let totalObjects = 0;
    let totalSize = 0;

    for (let i = 0; i < nodes.length; i += stride) {
      const typeCode = nodes[i + typeIdx];
      const typeName = nodeTypes[typeCode] || 'unknown';
      // "name" field is an index into the strings table (constructor/label name)
      const nameStrIdx = nodes[i + nameIdx];
      const label = strings[nameStrIdx] || typeName;
      const selfSize = nodes[i + sizeIdx];

      // key by "type:label" e.g. "object:Array", "closure:Timeout" — this is
      // what actually tells you WHAT is accumulating.
      const key = typeName === 'object' || typeName === 'closure' ? `${typeName}:${label}` : typeName;

      countsByType.set(key, (countsByType.get(key) || 0) + 1);
      sizeByType.set(key, (sizeByType.get(key) || 0) + selfSize);
      totalObjects++;
      totalSize += selfSize;
    }

    return { countsByType, sizeByType, totalObjects, totalSize, timestamp: Date.now() };
  }

  /** Diff two captured snapshots (from captureSnapshot()) and return top growers. */
  static diff(before, after, opts = {}) {
    const topN = opts.topN || 10;
    const minGrowth = opts.minGrowth || 5; // ignore noise below this count delta

    const deltas = [];
    const allKeys = new Set([...before.countsByType.keys(), ...after.countsByType.keys()]);

    for (const key of allKeys) {
      const beforeCount = before.countsByType.get(key) || 0;
      const afterCount = after.countsByType.get(key) || 0;
      const countDelta = afterCount - beforeCount;
      if (countDelta < minGrowth) continue;

      const beforeSize = before.sizeByType.get(key) || 0;
      const afterSize = after.sizeByType.get(key) || 0;

      deltas.push({
        type: key,
        countBefore: beforeCount,
        countAfter: afterCount,
        countDelta,
        sizeDeltaBytes: afterSize - beforeSize
      });
    }

    deltas.sort((a, b) => b.countDelta - a.countDelta);

    return {
      totalObjectsBefore: before.totalObjects,
      totalObjectsAfter: after.totalObjects,
      totalObjectGrowth: after.totalObjects - before.totalObjects,
      windowMs: after.timestamp - before.timestamp,
      topGrowers: deltas.slice(0, topN)
    };
  }
}

module.exports = { HeapDiffer };
