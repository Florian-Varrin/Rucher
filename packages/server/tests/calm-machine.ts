import type { createMachineMonitor, MachineMonitor } from '@rucher/system';

/** A monitor for which the computer is always at rest, whatever runs the tests. */
export const calmMachine = (monitor: MachineMonitor): MachineMonitor => ({
  ...monitor,
  reading: () => ({
    at: Date.now(),
    cpu: 0.1,
    processors: 8,
    memory: { total: 100, available: 80 },
    sensors: [],
  }),
  heldFor: () => 0,
  aboveFor: () => 0,
});

/** `@rucher/system` with calm machines only. */
export const calmSystem = <T extends { createMachineMonitor: typeof createMachineMonitor }>(
  system: T,
): T => ({
  ...system,
  createMachineMonitor: (options) => calmMachine(system.createMachineMonitor(options)),
});
