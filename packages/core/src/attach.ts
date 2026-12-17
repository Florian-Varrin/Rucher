import { RucherError } from '@rucher/protocol';
import type { AttachedTo, RunningSessionRow, Session } from '@rucher/carnet';
import { processAlive, processStart } from '@rucher/system';

export interface ProcessProbe {
  alive(pid: number): boolean;
  start(pid: number): string | null;
}

export const LOCAL_PROCESSES: ProcessProbe = {
  alive: processAlive,
  start: (pid) => processStart(pid),
};

// A pid is recycled: only the same pid with the same start time is still the holder.
export function holderAlive(holder: AttachedTo, probe: ProcessProbe = LOCAL_PROCESSES): boolean {
  if (holder.kind === 'server') return true;
  return probe.alive(holder.pid) && probe.start(holder.pid) === holder.pidStart;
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
  probe: ProcessProbe = LOCAL_PROCESSES,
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
): boolean {
  if (row.attachedTo) return holderAlive(row.attachedTo);
  return row.harnessPid !== null && isAlive(row.harnessPid);
}
