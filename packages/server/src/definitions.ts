import {
  checkDraft,
  customizeDefinition,
  deleteDefinition,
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
    check: (params: { workspace?: string; draft?: DefinitionDraft }) =>
      checkDraft(env, owner(params.workspace), category, params.draft),
    save: ({ workspace, raw, ...draft }: DraftParams & { raw?: string }) =>
      saveDefinition(env, owner(workspace), category, draft, raw),
    customize: (params: { workspace?: string; name: string; layer: EditableLayer; as?: string }) =>
      customizeDefinition(env, owner(params.workspace), category, params),
    delete: (params: { workspace?: string; name: string }) =>
      deleteDefinition(env, owner(params.workspace), category, params.name),
  });
  const kinds = handlers('kinds');
  const workflows = handlers('workflows');
  return {
    'kinds.check': kinds.check,
    'kinds.save': kinds.save,
    'kinds.customize': kinds.customize,
    'kinds.delete': kinds.delete,
    'workflows.check': (params: { workspace?: string; draft?: DefinitionDraft }) => {
      const { sources: _sources, ...result } = workflows.check(params);
      return result;
    },
    'workflows.save': workflows.save,
    'workflows.customize': workflows.customize,
    'workflows.delete': workflows.delete,
  };
}
