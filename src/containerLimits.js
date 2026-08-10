'use strict';
const fs = require('fs');

/**
 * When running in Docker/Kubernetes, the process can be OOM-killed by the
 * container runtime long before Node's own --max-old-space-size is hit,
 * because the container's memory limit is separate and usually lower.
 * This reads the real cgroup limit so alerts can fire BEFORE the kernel
 * kills the process, not after.
 *
 * cgroup v1: /sys/fs/cgroup/memory/memory.limit_in_bytes
 * cgroup v2: /sys/fs/cgroup/memory.max (value "max" = no limit set)
 */
function detectContainerMemoryLimitBytes() {
  // cgroup v2 first (modern Docker/Kubernetes default since ~2022)
  try {
    const v2 = fs.readFileSync('/sys/fs/cgroup/memory.max', 'utf8').trim();
    if (v2 && v2 !== 'max') {
      const n = Number(v2);
      if (Number.isFinite(n) && n > 0) return { limitBytes: n, source: 'cgroup-v2' };
    }
  } catch { /* not v2 or not in a container */ }

  // cgroup v1 fallback
  try {
    const v1 = fs.readFileSync('/sys/fs/cgroup/memory/memory.limit_in_bytes', 'utf8').trim();
    const n = Number(v1);
    // v1 reports a huge near-int64-max sentinel value when no real limit is set —
    // treat anything above ~1PB as "unlimited", not a real constraint.
    const UNLIMITED_SENTINEL = 1024 ** 5; // 1 petabyte
    if (Number.isFinite(n) && n > 0 && n < UNLIMITED_SENTINEL) {
      return { limitBytes: n, source: 'cgroup-v1' };
    }
  } catch { /* not in a container at all, e.g. bare metal / local dev */ }

  return { limitBytes: null, source: 'none' };
}

module.exports = { detectContainerMemoryLimitBytes };
