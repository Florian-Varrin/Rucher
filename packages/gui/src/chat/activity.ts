import { plainLine, visible } from './tools.ts';
import type {
  ContextGaugeView,
  HarnessCapabilities,
  HarnessInfo,
  PendingPermission,
  RunnerInfo,
} from '@rucher/protocol';
import { activityKey, type DeskState } from '../desk/store.ts';
import type { TreeSession } from '../tree/tree.ts';
import { runningTool, type Thread } from './thread.ts';

export const COMPACTING = 'compacting…';

// The live line of a runner, from the last thing its thread shows: no token spent.
export function activityLine(
  thread: Thread | undefined,
  running: boolean,
  permission: PendingPermission | undefined,
  compacting = false,
): string | null {
  if (permission) return `⏸ waits for your permission: ${permissionLine(permission)}`;
  if (compacting) return `⏳ ${COMPACTING}`;
  if (!running) return null;
  return `⏳ ${workLine(thread) ?? 'works'}`;
}

// The row closing the thread while its runner is at work.
export function workingRow(
  running: boolean,
  permission: PendingPermission | undefined,
  compacting = false,
): { waiting: boolean; text: string } | null {
  if (permission) {
    const asked = permission.question?.questions[0]?.text;
    const text = asked
      ? `Waiting for your answer: ${visible(asked)}`
      : `Waiting for permission: ${permissionLine(permission)}`;
    return { waiting: true, text };
  }
  if (compacting) return { waiting: false, text: 'Compacting…' };
  return running ? { waiting: false, text: 'Working…' } : null;
}

function permissionLine(permission: PendingPermission): string {
  return plainLine(permission.line);
}

function workLine(thread: Thread | undefined): string | null {
  if (!thread) return null;
  const tool = runningTool(thread);
  if (tool) return plainLine(tool.line);
  const last = thread.items.at(-1);
  return last?.kind === 'message' && last.role === 'assistant' && last.streaming
    ? 'writes'
    : 'thinking';
}

export function runnerOf(
  state: { snapshot: { runners: readonly RunnerInfo[] } | null },
  session: string,
  agent: string | null,
): RunnerInfo | undefined {
  return state.snapshot?.runners.find(
    (runner) => runner.session === session && (runner.agent ?? null) === agent,
  );
}

type CapabilitySnapshot = {
  runners: readonly RunnerInfo[];
  harnesses?: readonly HarnessInfo[];
  workspaces?: readonly {
    sessions: readonly {
      id: string;
      harness?: string | null | undefined;
      agents: readonly { name: string; harness?: string | null | undefined }[];
    }[];
  }[];
};

function harnessOf(snapshot: CapabilitySnapshot | null, session: string, agent: string | null) {
  const view = snapshot?.workspaces
    ?.flatMap((workspace) => workspace.sessions)
    .find((item) => item.id === session);
  if (!view) return null;
  if (agent === null) return view.harness ?? null;
  return view.agents.find((item) => item.name === agent)?.harness ?? null;
}

export function harnessIdOf(
  state: { snapshot: CapabilitySnapshot | null },
  session: string,
  agent: string | null,
): string | null {
  return runnerOf(state, session, agent)?.harness ?? harnessOf(state.snapshot, session, agent);
}

// What the harness a runner works on declares, whether or not it runs now; a waiting agent has
// no runner row.
export function capabilitiesOf(
  state: { snapshot: CapabilitySnapshot | null },
  session: string,
  agent: string | null,
): HarnessCapabilities | undefined {
  const harness = harnessIdOf(state, session, agent);
  return state.snapshot?.harnesses?.find((item) => item.id === harness)?.capabilities;
}

// agent.status says it first; the snapshot covers the runners working before this client came.
export function agentWorks(
  state: Pick<DeskState, 'snapshot' | 'activities'>,
  session: string,
  agent: string,
): boolean {
  const activity =
    state.activities[activityKey(session, agent)] ?? runnerOf(state, session, agent)?.activity;
  return activity === 'working' || activity === 'waiting';
}

export function targetRuns(
  state: Pick<DeskState, 'snapshot' | 'activities'>,
  session: string,
  agent: string | null,
): boolean {
  if (agent !== null) return agentWorks(state, session, agent);
  const runner = runnerOf(state, session, null);
  return runner !== undefined && runner.activity !== 'idle';
}

export function contextOf(
  state: Pick<DeskState, 'snapshot' | 'contexts'>,
  session: string,
  agent: string | null,
): ContextGaugeView | undefined {
  return state.contexts[activityKey(session, agent)] ?? runnerOf(state, session, agent)?.context;
}

// The events say it first; the snapshot covers a compaction begun before this client came.
export function isCompacting(
  state: Pick<DeskState, 'snapshot' | 'compactions'>,
  session: string,
  agent: string | null,
): boolean {
  return (
    state.compactions[activityKey(session, agent)] ??
    runnerOf(state, session, agent)?.compacting === true
  );
}

// What a process that ended had stored, a turn or an agent's status, stays as it was.
function ended(session: Pick<TreeSession, 'view'> | undefined): boolean {
  const view = session?.view;
  return !!view && view.status !== 'running' && view.holder === 'none';
}

// Whether a turn is on as the status view tells it: a terminal's session has no runner to ask.
export function turnRuns(
  session: Pick<TreeSession, 'view' | 'activity'> | undefined,
  agent: string | null,
): boolean {
  if (!session || ended(session)) return false;
  if (agent !== null) {
    return session.view?.agents.find((item) => item.name === agent)?.status === 'running';
  }
  if (!session.view) return session.activity !== 'idle';
  return session.view.turn === 'working' || session.view.turn === 'waiting';
}

// Whether a started call can still be running. A live one was received as it started.
export function canRun(
  call: { live?: boolean | undefined },
  thread: { served: boolean; running: boolean },
  session: Pick<TreeSession, 'view' | 'activity'> | undefined,
  agent: string | null,
): boolean {
  if (thread.served) return !!call.live || thread.running;
  // A terminal's process can end with no event of its turn: nothing received live outlasts it.
  return !ended(session) && (!!call.live || turnRuns(session, agent));
}
