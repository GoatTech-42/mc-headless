export const DEFAULT_MEMORY_HEADROOM_MIB = 768;

export function admitSlot({ hostAvailableMiB, cgroupAvailableMiB, slotMemoryMaxMiB, headroomMiB = DEFAULT_MEMORY_HEADROOM_MIB }) {
  const hostNeedMiB = slotMemoryMaxMiB + headroomMiB;
  if (!Number.isFinite(hostAvailableMiB) || hostAvailableMiB < hostNeedMiB) {
    const free = Number.isFinite(hostAvailableMiB) ? Math.max(0, Math.round(hostAvailableMiB)) : 0;
    return { ok: false, reason: `Waiting for RAM: ${free} MiB host free, ${hostNeedMiB} MiB needed.` };
  }
  if (Number.isFinite(cgroupAvailableMiB) && cgroupAvailableMiB < slotMemoryMaxMiB) {
    return { ok: false, reason: `Waiting for fleet RAM: ${Math.max(0, Math.round(cgroupAvailableMiB))} MiB free, ${slotMemoryMaxMiB} MiB needed.` };
  }
  return { ok: true, reason: null };
}
