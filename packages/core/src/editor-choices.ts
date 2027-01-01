import { EFFORTS, HARNESS_IDS, type ModelInfo, type RunChoices } from '@rucher/protocol';
import { resolvedConfig } from './config.ts';
import type { Workspace } from './workspace/workspace.ts';

const HARNESS_LABELS: Record<(typeof HARNESS_IDS)[number], string> = {
  'claude-code': 'Claude Code',
  'grok-build': 'Grok Build',
};

export interface EditorCatalogue {
  models?: readonly ModelInfo[] | undefined;
  efforts?: ((model: string) => readonly string[]) | undefined;
}

export function editorRunChoices(
  env: NodeJS.ProcessEnv,
  workspace: Workspace | null,
  catalogues: Partial<Record<string, EditorCatalogue>> = {},
  starts: boolean,
): RunChoices {
  const resolved = resolvedConfig(env, workspace, { strict: false });
  return {
    empty: {
      harness: starts ? 'Same as default' : 'Harness default',
      model: 'Default',
      effort: 'Default effort',
      start: starts ? 'From the type' : 'Default',
    },
    harnesses: HARNESS_IDS.map((id) => {
      const catalogue = catalogues[id];
      const models = catalogue?.models ?? [];
      return {
        id,
        label: HARNESS_LABELS[id],
        off: resolved.values.get(`harness.${id}.enabled`) === false,
        models: models.map((model) => ({
          id: model.id,
          label: model.label ?? model.id,
          ...(model.default ? { default: true } : {}),
          efforts: [
            ...(model.efforts ?? catalogue?.efforts?.(model.id) ?? EFFORTS),
          ] as RunChoices['harnesses'][number]['models'][number]['efforts'],
        })),
      };
    }),
    starts: starts
      ? [
          { value: 'fork', label: 'Fork' },
          { value: 'cold', label: 'Cold' },
        ]
      : null,
  };
}
