import { findHarnessDialect, harnessDialect } from '@rucher/render';
import { setTimeout as sleep } from 'node:timers/promises';
import type { AttachedTo, Session } from '@rucher/carnet';
import { type InterfaceId, RucherError } from '@rucher/protocol';
import { holderAlive, liveHolder, localProcesses, type ProcessProbe } from './attach.ts';
import type { Carnet } from './carnet.ts';
import { interfacesOfHarness } from './harnesses/registry.ts';

export const DETACH_WAIT_MS = 10_000;
const POLL_MS = 100;

type TerminalHolder = Extract<AttachedTo, { kind: 'interactive' }>;

/** What a detach would cut, and the messages it leaves unsent. */
export interface DetachFacts {
  turn: boolean;
  agents: string[];
  // In the session's queue: kept, but a terminal does not send them.
  waiting: string[];
  // To agents that have not read them: sent once Rucher holds the session again.
  unread: { agent: string; text: string }[];
}

function label(session: Session): string {
  return session.name ?? session.id.slice(0, 8);
}

export function detachRefused(session: Session, why: string, hint?: string): RucherError {
  return new RucherError('DETACH_REFUSED', `Session ${label(session)} ${why}`, hint);
}

export function detachStuck(session: Session, why: string): RucherError {
  return detachRefused(session, `stays attached: ${why}`, 'quit it where it runs, then try again');
}

/**
 * The process to let a session go from; null when its recorded holder is already gone. Refuses a
 * session nothing holds, and one a harness opened on its own.
 */
export function detachHolder(
  session: Session,
  probe: ProcessProbe = localProcesses(),
): AttachedTo | null {
  const { attachedTo, harnessPid, status } = session;
  const holder = attachedTo && liveHolder(session, probe);
  if (holder) return holder;
  const harnessRuns = status === 'running' && harnessPid !== null && probe.alive(harnessPid);
  if (attachedTo) {
    // Its wrapper is gone, not the harness.
    if (attachedTo.kind === 'interactive' && harnessRuns && harnessPid !== attachedTo.pid) {
      throw detachStuck(session, `process ${harnessPid} still runs`);
    }
    return null;
  }
  if (harnessRuns) {
    throw detachRefused(
      session,
      'was not opened by Rucher, so Rucher cannot detach it',
      'quit it in its terminal',
    );
  }
  throw detachRefused(session, 'is not attached to any process');
}

export function detachFacts(carnet: Carnet, session: Session): DetachFacts {
  const turn = carnet.turn.get(session.id);
  return {
    turn: turn === 'working' || turn === 'waiting',
    agents: carnet.agents
      .list(session.id)
      .filter((agent) => agent.status === 'running' && !agent.stopped)
      .map((agent) => agent.name),
    waiting:
      session.attachedTo?.kind === 'server'
        ? carnet.queue
            .list(session.id)
            .filter((row) => row.kind === 'message')
            .map((row) => row.text)
        : [],
    unread: [],
  };
}

const QUOTED = 60;

function quoted(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim();
  return `“${line.length > QUOTED ? `${line.slice(0, QUOTED - 1)}…` : line}”`;
}

function messages(count: number): string {
  return count > 1 ? `${count} messages` : '1 message';
}

/** What to confirm before a detach; undefined when it cuts and leaves nothing. */
export function detachConfirmation(
  session: Session,
  { turn, agents, waiting, unread }: DetachFacts,
): string | undefined {
  const named = `${agents.length > 1 ? 'agents' : 'agent'} ${agents.join(', ')}`;
  const cut = [
    turn ? 'the running turn' : undefined,
    agents.length ? `the ${named}` : undefined,
  ].filter(Boolean);
  const told = [
    cut.length ? `Detaching ${label(session)} interrupts ${cut.join(' and ')}.` : undefined,
    agents.length ? 'Stopped agents keep their work.' : undefined,
    waiting.length
      ? `${messages(waiting.length)} waiting in the queue of ${label(session)} will not be sent in a terminal, only once Rucher holds it again: ${waiting.map(quoted).join(', ')}.`
      : undefined,
    unread.length
      ? `Not yet read, sent once Rucher holds ${label(session)} again: ${unread.map(({ agent, text }) => `${quoted(text)} to ${agent}`).join(', ')}.`
      : undefined,
  ].filter(Boolean);
  return told.length ? told.join(' ') : undefined;
}

/** The interface that resumes a detached session in a terminal, on the same conversation. */
export function terminalInterface(session: Session): InterfaceId {
  if (session.mode === 'interactive') return session.interface as InterfaceId;
  const found = session.harness
    ? interfacesOfHarness(session.harness).find((iface) => iface.launch)
    : undefined;
  const otherConversation = session.harnessRef !== null && session.harnessRef !== session.id;
  if (!found || otherConversation) {
    const runs =
      found || !session.harness
        ? ''
        : `runs on ${findHarnessDialect(session.harness)?.displayName ?? session.harness} and `;
    throw detachRefused(
      session,
      `${runs}cannot be resumed in a terminal, so it stays in the server`,
    );
  }
  return found.id as InterfaceId;
}

export function leftInTerminal(session: Session) {
  return { interface: terminalInterface(session), harness: session.harness };
}

export interface DetachTerminalOptions {
  probe?: ProcessProbe | undefined;
  kill?: ((pid: number) => void) | undefined;
  waitMs?: number | undefined;
  platform?: NodeJS.Platform | undefined;
}

// SIGTERM ends a Windows process outright, so there it is never sent.
export async function detachTerminal(
  carnet: Carnet,
  session: Session,
  holder: TerminalHolder,
  {
    probe = localProcesses(carnet.env),
    kill = (pid) => process.kill(pid, 'SIGTERM'),
    waitMs = DETACH_WAIT_MS,
    platform = process.platform,
  }: DetachTerminalOptions = {},
): Promise<void> {
  if (platform === 'win32') {
    throw detachRefused(
      session,
      'cannot be closed cleanly on Windows',
      `quit ${harnessDialect(session.harness).displayName} in its terminal`,
    );
  }
  // Checked right before the signal: the pid alone may belong to another process by now.
  if (holderAlive(holder, probe)) {
    try {
      kill(holder.pid);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') {
        throw detachStuck(session, `process ${holder.pid} could not be asked to end`);
      }
    }
  }
  // A wrapper ends without the harness it started, which has no start time to be signalled by.
  const child = session.harnessPid !== holder.pid ? session.harnessPid : null;
  const running = () =>
    holderAlive(holder, probe) ? holder.pid : child !== null && probe.alive(child) ? child : null;
  const deadline = Date.now() + waitMs;
  for (let pid = running(); pid !== null; pid = running()) {
    if (Date.now() >= deadline) {
      const seconds = Math.round(waitMs / 1000);
      throw detachStuck(session, `process ${pid} did not end within ${seconds} s`);
    }
    await sleep(POLL_MS);
  }
  const taken = carnet.sessions.freeDetached(session.id, holder);
  if (taken) {
    const by = taken.kind === 'server' ? 'the Rucher server' : `process ${taken.pid}`;
    throw detachRefused(session, `is now held by ${by}`, 'detach it again to free it from there');
  }
}
