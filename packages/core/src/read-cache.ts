import type { Agent } from '@rucher/carnet';
import type { Carnet } from './carnet.ts';

const reads = new WeakMap<Carnet, { at: string; values: Map<string, unknown> }>();

/** Made once per synchronous read: no setting changes under it, and a write drops what was kept. */
export function oncePerRead<T>(carnet: Carnet, key: string, make: () => T): T {
  const at = carnet.revision();
  let kept = reads.get(carnet);
  if (kept?.at !== at) {
    if (!kept) queueMicrotask(() => reads.delete(carnet));
    reads.set(carnet, (kept = { at, values: new Map() }));
  }
  if (!kept.values.has(key)) kept.values.set(key, make());
  return kept.values.get(key) as T;
}

/** The session's agents, closed included. */
export function sessionAgents(carnet: Carnet, session: string): Agent[] {
  return oncePerRead(carnet, `agents:${session}`, () =>
    carnet.agents.list(session, { includeClosed: true }),
  );
}
