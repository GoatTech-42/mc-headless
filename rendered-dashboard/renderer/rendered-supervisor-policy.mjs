const LOCAL = new Set(['known-local-crash', 'cgroup-oom', 'segmentation-fault']);
const SERVER = new Set(['kicked', 'disconnected', 'auth-required', 'rate-limited', 'server-rejected']);
const delays = Object.freeze([15_000, 60_000, 180_000]);

// Only a trusted local supervisor can supply disposition, classified before
// it reaches browser state. A generic exit code is not a local-crash proof.
export function nextRenderedAction({ desired = 'stopped', disposition, restartCount = 0,
  serverSignalSeen = false, legacyRunning = false, approvedResume = false } = {}) {
  if (desired !== 'active') return { action: 'leave-stopped', alert: false };
  if (serverSignalSeen || SERVER.has(disposition)) return { action: 'await-owner', alert: true, cause: 'server-or-session-stop' };
  if (legacyRunning) return { action: 'await-owner', alert: true, cause: 'another-client-active' };
  if (!LOCAL.has(disposition)) return { action: 'await-owner', alert: true, cause: 'unclassified-exit' };
  if (!approvedResume || !Number.isSafeInteger(restartCount) || restartCount < 0 || restartCount >= delays.length) {
    return { action: 'await-owner', alert: true, cause: 'restart-not-authorized-or-budget-used' };
  }
  return { action: 'retry-local-start', alert: false, delayMs: delays[restartCount], restoreHold: false };
}
