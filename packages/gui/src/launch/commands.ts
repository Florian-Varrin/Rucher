import type { KindRow, WorkflowRow } from './launch.ts';

export interface LaunchAction {
  id: string;
  label: string;
  // The kind or workflow the first step opens with.
  pick: string;
}

// One palette entry per kind and per workflow: the first step with the pick preset.
export function launchActions(
  kinds: readonly Pick<KindRow, 'name'>[],
  workflows: readonly Pick<WorkflowRow, 'name'>[],
): LaunchAction[] {
  return [
    ...kinds.map((row) => ({
      id: `launch-kind-${row.name}`,
      label: `Launch ${row.name}`,
      pick: row.name,
    })),
    ...workflows.map((row) => ({
      id: `launch-workflow-${row.name}`,
      label: `Launch workflow ${row.name}`,
      pick: row.name,
    })),
  ];
}
