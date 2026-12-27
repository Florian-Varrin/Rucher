import { RucherError } from '@rucher/protocol';
import type { AttachedTo, RunningSessionRow, Session } from '@rucher/carnet';
import { processAlive, processStart, runningServer, sameStart } from '@rucher/system';

export interface ProcessProbe {
  alive(pid: number): boolean;
  start(pid: number): string | null;
  // Whether the Rucher server holding the lock still runs.
  serverAlive(): boolean;
}

/** The processes of this machine; the server is the one of the Rucher home `env` names. */
export function localProcesses(env: NodeJS.ProcessEnv = process.env): ProcessProbe {
  return {
    alive: processAlive,
    start: (pid) => processStart(pid),
    serverAlive: () => runningServer(env) !== undefined,
  };
}

// A pid is recycled: only the same pid with the same start time is still the holder.
export function holderAlive(holder: AttachedTo, probe: ProcessProbe = localProcesses()): boolean {
  if (holder.kind === 'server') return probe.serverAlive();
  const start = probe.alive(holder.pid) ? probe.start(holder.pid) : null;
  return start !== null && sameStart(start, holder.pidStart);
}

/** The live holder of a session; a dead one reads as detached, and is left for the next write. */
export function liveHolder(session: Session, probe?: ProcessProbe): AttachedTo | null {
  return session.attachedTo && holderAlive(session.attachedTo, probe) ? session.attachedTo : null;
}

export function checkDetached(session: Session, probe?: ProcessProbe): void {
  const holder = liveHolder(session, probe);
  if (!holder) return;
  const label = session.name ?? session.id.slice(0, 8);
  const by = holder.kind === 'server' ? 'the Rucher server' : `process ${holder.pid}`;
  throw new RucherError(
    'ATTACHED',
    `Session ${label} is attached to ${by}`,
    `switch to that terminal, or branch a copy: rucher fork ${label}`,
  );
}

export function interactiveHolder(
  pid: number,
  at: string,
  probe: ProcessProbe = localProcesses(),
): AttachedTo {
  const pidStart = probe.start(pid);
  if (pidStart === null) {
    throw new RucherError('COMMAND_FAILED', `Process ${pid} ended before it could be attached`);
  }
  return { kind: 'interactive', pid, pidStart, at };
}

// A launcher's holder decides; a session only the hooks saw falls back on its harness pid.
export function sessionLive(
  row: Pick<RunningSessionRow, 'attachedTo' | 'harnessPid'>,
  isAlive: (pid: number) => boolean,
  probe?: ProcessProbe,
): boolean {
  if (row.attachedTo) return holderAlive(row.attachedTo, probe);
  return row.harnessPid !== null && isAlive(row.harnessPid);
}
