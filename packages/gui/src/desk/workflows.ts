import { reactive, watch } from 'vue';
import type { Desk } from './store.ts';

// Call from a component's setup: the watch ends with it.
// The workflow step ("run 2/5") of each agent of the selected session, from `agent.report`.
export function workflowsOf(desk: Pick<Desk, 'state' | 'request'>): Record<string, string> {
  const labels = reactive<Record<string, string>>({});
  let ask = 0;
  const agentsOf = (session: string | undefined) =>
    desk.state.snapshot?.workspaces
      .flatMap((workspace) => workspace.sessions)
      .find((item) => item.id === session)?.agents ?? [];

  watch(
    () =>
      [
        desk.state.selected?.session ?? '',
        agentsOf(desk.state.selected?.session)
          .map((agent) => `${agent.name}:${agent.status}`)
          .join(','),
      ] as const,
    async ([session]) => {
      const token = ++ask;
      if (!session) {
        for (const key of Object.keys(labels)) delete labels[key];
        return;
      }
      const entries = await Promise.all(
        agentsOf(session).map(async (agent) => {
          try {
            const { summary } = await desk.request('agent.report', {
              session,
              agent: agent.name,
            });
            const step = summary?.step;
            return [
              agent.name,
              step ? `${step.run.name} ${step.index + 1}/${step.run.steps.length}` : '',
            ] as const;
          } catch {
            return [agent.name, ''] as const;
          }
        }),
      );
      if (token !== ask || desk.state.selected?.session !== session) return;
      for (const key of Object.keys(labels)) delete labels[key];
      for (const [name, label] of entries) labels[name] = label;
    },
    { immediate: true },
  );
  return labels;
}
