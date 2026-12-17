import { RucherError } from '@rucher/protocol';
import { type Carnet, type Session, withWorkspace } from '@rucher/core';

export class CliError extends Error {
  constructor(
    message: string,
    readonly hint?: string,
  ) {
    super(message);
    this.name = 'CliError';
  }
}

export { withWorkspace } from '@rucher/core';

export function findSession(carnet: Carnet, reference: string): Session {
  try {
    return carnet.sessions.find(reference);
  } catch (error) {
    if (!(error instanceof RucherError) || error.code !== 'SESSION_NOT_FOUND') throw error;
    const known = carnet.sessions
      .list()
      .map((session) => session.name)
      .filter(Boolean);
    throw new CliError(
      error.message,
      known.length
        ? `known sessions: ${known.join(', ')}`
        : `pass a session name, id or id prefix, see ${withWorkspace('rucher sessions --all', carnet.workspace?.name)}`,
    );
  }
}

export function resolveSession(carnet: Carnet, reference?: string): Session {
  if (reference) return findSession(carnet, reference);
  const session = carnet.sessions.default();
  if (!session)
    throw new CliError(
      'No session in this workspace yet',
      withWorkspace('start one with rucher new <name>', carnet.workspace?.name),
    );
  return session;
}
