import {
  type Carnet,
  detachConfirmation,
  detachFacts,
  detachHolder,
  detachTerminal,
  localProcesses,
  type Session,
  terminalInterface,
} from '@rucher/core';
import type { Io } from '../io.ts';
import { CliError, findSession } from '../session.ts';
import { refreshStatusLine } from '../status-line.ts';
import { connectServer } from './server.ts';

export interface DetachOptions {
  yes?: boolean | undefined;
  // Absent where nobody can be asked.
  confirm?: ((question: string) => Promise<boolean>) | undefined;
}

async function agreed(question: string, { yes, confirm }: DetachOptions): Promise<boolean> {
  if (yes) return true;
  if (!confirm) throw new CliError(question, 'say yes in advance with --yes');
  return confirm(question);
}

// The server holds its own runners: only it can let them go.
async function detachFromServer(
  io: Io,
  session: Session,
  options: DetachOptions,
): Promise<boolean> {
  const client = await connectServer(io, false);
  try {
    const params = { session: session.id };
    const asked = await client.request('session.detach', { ...params, confirmed: options.yes });
    if (asked.confirm === undefined) return true;
    if (!(await agreed(asked.confirm, options))) return false;
    await client.request('session.detach', { ...params, confirmed: true });
    return true;
  } finally {
    client.close();
  }
}

export async function sessionDetach(
  carnet: Carnet,
  io: Io,
  reference: string,
  options: DetachOptions = {},
): Promise<void> {
  const session = findSession(carnet, reference);
  const holder = detachHolder(session, localProcesses(io.env));
  if (holder?.kind === 'server') {
    if (!(await detachFromServer(io, session, options))) return;
  } else if (holder) {
    const question = detachConfirmation(session, detachFacts(carnet, session));
    if (question && !(await agreed(question, options))) return;
    await detachTerminal(carnet, session, holder, { probe: localProcesses(io.env) });
  } else if (session.attachedTo?.kind === 'interactive') {
    carnet.sessions.freeDetached(session.id, session.attachedTo);
  } else {
    carnet.sessions.detachServer(session.id, {
      interface: terminalInterface(session),
      harness: session.harness,
    });
  }
  refreshStatusLine(carnet, session.id, io.env);
  const label = session.name ?? session.id.slice(0, 8);
  io.stdout(`detached ${label}: rucher resume ${label} reopens it here\n`);
}
