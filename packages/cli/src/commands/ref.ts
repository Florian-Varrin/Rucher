import { type Carnet, referenceLine } from '@rucher/carnet';
import { paint } from '../color.ts';
import type { Io } from '../io.ts';
import { resolveSession } from '../session.ts';

export interface RefOptions {
  session?: string | undefined;
  agent?: string | undefined;
  all?: boolean | undefined;
}

export function refAdd(
  carnet: Carnet,
  io: Io,
  paths: readonly string[],
  options: RefOptions,
): void {
  const session = resolveSession(carnet, options.session);
  for (const path of paths) {
    const reference = carnet.references.add(session.id, path, {
      agent: options.agent,
      cwd: io.cwd,
    });
    const scope = options.agent ? `agent ${options.agent}` : 'the session';
    io.stdout(`added to ${scope}: ${referenceLine(reference)}\n`);
  }
}

export function refList(carnet: Carnet, io: Io, options: RefOptions): void {
  const session = resolveSession(carnet, options.session);
  const references = carnet.references.list(session.id, {
    agent: options.agent,
    all: options.all,
  });
  if (!references.length) {
    io.stdout(`${paint(io).dim('no reference documents')}\n`);
    return;
  }
  io.stdout(`${references.map(referenceLine).join('\n')}\n`);
}

export function refRemove(carnet: Carnet, io: Io, idOrPath: string, options: RefOptions): void {
  const session = resolveSession(carnet, options.session);
  const reference = carnet.references.remove(session.id, idOrPath);
  io.stdout(`removed: ${referenceLine(reference)}\n`);
}
