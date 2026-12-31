import { processMatches, processParent } from './process.ts';
import { createProcessTable, type ProcessRow } from './process-table.ts';
import { members, newTree, type ProcessRef } from './process-usage.ts';

const POLL_MS = 50;
const END_GRACE_MS = 3000;

// This process and those above it: whatever a tree holds, they are never signalled.
function spared(): Set<number> {
  const found = new Set([1]);
  for (let pid: number | null = process.pid; pid && !found.has(pid); pid = processParent(pid)) {
    found.add(pid);
  }
  return found;
}

/** Signals a process that is still the one it was; false when it was not signalled. */
export function signalProcess({ pid, start }: ProcessRef, signal: NodeJS.Signals): boolean {
  if (pid === process.pid || !processMatches(pid, start)) return false;
  try {
    process.kill(pid, signal);
    return true;
  } catch {
    return false;
  }
}

export function freezeProcesses(processes: readonly ProcessRef[]): ProcessRef[] {
  if (processes.length === 0) return [];
  const keep = spared();
  return processes.filter((ref) => !keep.has(ref.pid) && signalProcess(ref, 'SIGSTOP'));
}

export function thawProcesses(processes: readonly ProcessRef[]): void {
  for (const ref of processes) signalProcess(ref, 'SIGCONT');
}

/** Asks processes to end, then kills those still there after `graceMs`. */
export async function endProcesses(
  processes: readonly ProcessRef[],
  graceMs = END_GRACE_MS,
): Promise<void> {
  if (processes.length === 0) return;
  const keep = spared();
  let left = processes.filter((ref) => !keep.has(ref.pid));
  for (const ref of left) {
    signalProcess(ref, 'SIGTERM');
    // A stopped process does not act on the request.
    signalProcess(ref, 'SIGCONT');
  }
  const until = Date.now() + graceMs;
  while (left.length > 0 && Date.now() < until) {
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    left = left.filter(({ pid, start }) => processMatches(pid, start));
  }
  for (const ref of left) signalProcess(ref, 'SIGKILL');
}

/**
 * Ends whatever still carries `PROCESS_MARK=mark`, with all it started. Nothing where the machine
 * does not give a process's variables.
 */
export async function endMarked(mark: string): Promise<void> {
  const roots = { procRoot: '/proc', sysRoot: '/sys', platform: process.platform };
  const list = await createProcessTable(roots).read({ ps: false });
  const claims = (row: ProcessRow) => row.tags().mark === mark;
  await endProcesses(members(newTree(), list?.rows ?? [], { claims }));
}
