import type { ContextGaugeView, PendingPermission, RunnerInfo } from '@rucher/protocol';
import { activityKey, type PupitreState } from '../pupitre/store.ts';
import { runningTool, type Thread } from './thread.ts';
import { toolActivity, toolTarget } from './tools.ts';

// The live line of a runner, from the last thing its thread shows: no token spent.
export function activityLine(
  thread: Thread | undefined,
  running: boolean,
  permission: PendingPermission | undefined,
): string | null {
  if (permission) {
    const target = toolTarget(permission.input);
    return `⏸ waits for your permission: ${permission.tool}${target ? ` ${target}` : ''}`;
  }
  if (!running) return null;
  const tool = thread && runningTool(thread);
  if (tool) return `⏳ ${toolActivity(tool)}`;
  const last = thread?.items.at(-1);
  if (last?.kind === 'message' && last.role === 'assistant') {
    return last.streaming ? '⏳ writes' : '⏳ thinks';
  }
  return '⏳ works';
}

export function runnerOf(
  state: Pick<PupitreState, 'snapshot'>,
  session: string,
  agent: string | null,
): RunnerInfo | undefined {
  return state.snapshot?.runners.find(
    (runner) => runner.session === session && (runner.agent ?? null) === agent,
  );
}

// agent.status says it first; the snapshot covers the runners working before this client came.
export function agentWorks(
  state: Pick<PupitreState, 'snapshot' | 'activities'>,
  session: string,
  agent: string,
): boolean {
  const activity =
    state.activities[activityKey(session, agent)] ?? runnerOf(state, session, agent)?.activity;
  return activity === 'working' || activity === 'waiting';
}

export function contextOf(
  state: Pick<PupitreState, 'snapshot' | 'contexts'>,
  session: string,
  agent: string | null,
): ContextGaugeView | undefined {
  return state.contexts[activityKey(session, agent)] ?? runnerOf(state, session, agent)?.context;
}
