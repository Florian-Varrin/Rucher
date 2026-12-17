import { THEN_PRIMITIVES } from '@rucher/protocol';
import type { Host } from './host.ts';

// The Rucher server runs its sessions through its own backend adapters: no hooks, no command line.
export const rucherServer: Host = {
  id: 'rucher',
  displayName: 'Rucher server',
  orchestration: 'server',
  thenPrimitives: THEN_PRIMITIVES,
  renderRunDirectory: () => ({ written: [], removed: [] }),
};
