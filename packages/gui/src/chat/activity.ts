import type { ContextGaugeView, PendingPermission, RunnerInfo } from '@rucher/protocol';
import { activityKey, type DeskState } from '../desk/store.ts';
import { runningTool, type Thread } from './thread.ts';
import { toolActivity, toolTarget } from './tools.ts';

// The live line of a runner, from the last thing its thread shows: no token spent.
export function activityLine(
  thread: Thread | undefined,
  running: boolean,
  permission: PendingPermission | undefined,
): string | null {
  if (permission) return `⏸ waits for your permission: ${permissionLine(permission)}`;
  if (!running) return null;
  return `⏳ ${workLine(thread) ?? 'works'}`;
}

// The row closing the thread while its runner is at work.
export function workingRow(
  thread: Thread | undefined,
  running: boolean,
  permission: PendingPermission | undefined,
): { waiting: boolean; text: string } | null {
  if (permission) {
    return { waiting: true, text: `waiting for permission: ${permissionLine(permission)}` };
  }
  if (!running) return null;
  const line = workLine(thread);
  if (line === 'thinking') return { waiting: false, text: 'thinking…' };
  return { waiting: false, text: line ? `working… ${line}` : 'working…' };
}

function permissionLine(permission: PendingPermission): string {
  const target = toolTarget(permission.input);
  return `${permission.tool}${target ? ` ${target}` : ''}`;
}

function workLine(thread: Thread | undefined): string | null {
  if (!thread) return null;
  const tool = runningTool(thread);
  if (tool) return toolActivity(tool);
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

type ImageSnapshot = {
  runners: readonly RunnerInfo[];
  workspaces?: readonly {
    sessions: readonly {
      id: string;
      harness?: string | null | undefined;
      agents: readonly { name: string; harness?: string | null | undefined }[];
    }[];
  }[];
};

function harnessOf(snapshot: ImageSnapshot | null, session: string, agent: string | null) {
  const view = snapshot?.workspaces
    ?.flatMap((workspace) => workspace.sessions)
    .find((item) => item.id === session);
  if (!view) return null;
  if (agent === null) return view.harness ?? null;
  return view.agents.find((item) => item.name === agent)?.harness ?? null;
}

// A waiting agent has no runner row; use a live runner of the same harness.
export function imagesAccepted(
  state: { snapshot: ImageSnapshot | null },
  session: string,
  agent: string | null,
): boolean {
  const own = runnerOf(state, session, agent);
  if (own) return own.images === true;
  const harness = harnessOf(state.snapshot, session, agent);
  if (!harness) return false;
  return (state.snapshot?.runners ?? []).some(
    (runner) => runner.session === session && runner.harness === harness && runner.images === true,
  );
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
