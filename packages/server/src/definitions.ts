import {
  checkDefinitions,
  customizeDefinition,
  type DefinitionCategory,
  type DefinitionDraft,
  type EditableLayer,
  loadWorkspace,
  saveDefinition,
} from '@rucher/core';

type DraftParams = DefinitionDraft & { workspace?: string };

// The kinds and workflows editors: every write goes to the user or the workspace layer.
export function definitionHandlers(env: NodeJS.ProcessEnv) {
  const owner = (workspace: string | undefined) =>
    workspace ? loadWorkspace(workspace, env) : null;
  const handlers = (category: DefinitionCategory) => ({
    check: (params: { workspace?: string; draft?: DefinitionDraft }) => ({
      problems: checkDefinitions(env, owner(params.workspace), category, params.draft),
    }),
    save: ({ workspace, ...draft }: DraftParams) =>
      saveDefinition(env, owner(workspace), category, draft),
    customize: (params: { workspace?: string; name: string; layer: EditableLayer; as?: string }) =>
      customizeDefinition(env, owner(params.workspace), category, params),
  });
  const kinds = handlers('kinds');
  const workflows = handlers('workflows');
  return {
    'kinds.check': kinds.check,
    'kinds.save': kinds.save,
    'kinds.customize': kinds.customize,
    'workflows.check': workflows.check,
    'workflows.save': workflows.save,
    'workflows.customize': workflows.customize,
  };
}
