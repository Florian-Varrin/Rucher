import { THEN_PRIMITIVES } from '@rucher/protocol';
import type { Interface } from './registry.ts';

// The Rucher server runs its sessions through its own harness adapters: no hooks, no command line.
export const rucherServer: Interface = {
  id: 'rucher',
  displayName: 'Rucher server',
  mode: 'server',
  thenPrimitives: THEN_PRIMITIVES,
  renderRunDirectory: () => ({ written: [], removed: [] }),
};
