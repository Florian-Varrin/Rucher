import {
  checkDraft,
  chooseOriginal,
  customizeDefinition,
  definitions,
  deleteDefinition,
  type DefinitionDraft,
  type EditableLayer,
  kindsShowData,
  loadWorkspace,
  originalState,
  renameDefinition,
  saveDefinition,
} from '@rucher/core';

type DraftParams = DefinitionDraft & { workspace?: string };

function shown(env: NodeJS.ProcessEnv, workspace: string | undefined, name: string) {
  const owner = workspace ? loadWorkspace(workspace, env) : null;
  return {
    ...kindsShowData(definitions(env, owner).kinds(), name),
    ...originalState(env, owner, 'kinds', name),
  };
}

// The kinds editor: every write goes to the user or the workspace layer.
export function definitionHandlers(env: NodeJS.ProcessEnv) {
  const owner = (workspace: string | undefined) =>
    workspace ? loadWorkspace(workspace, env) : null;
  return {
    'kinds.show': (params: { workspace?: string; name: string }) =>
      shown(env, params.workspace, params.name),
    'kinds.check': (params: { workspace?: string; draft?: DefinitionDraft }) =>
      checkDraft(env, owner(params.workspace), params.draft),
    'kinds.save': ({ workspace, raw, ...draft }: DraftParams & { raw?: string }) =>
      saveDefinition(env, owner(workspace), draft, raw),
    'kinds.customize': (params: {
      workspace?: string;
      name: string;
      layer: EditableLayer;
      as?: string;
    }) => customizeDefinition(env, owner(params.workspace), params),
    'kinds.delete': (params: { workspace?: string; name: string }) =>
      deleteDefinition(env, owner(params.workspace), params.name),
    'kinds.rename': (params: {
      workspace?: string;
      name: string;
      to: string;
      layer: EditableLayer;
    }) => renameDefinition(env, owner(params.workspace), params),
    'kinds.original': (params: { workspace?: string; name: string; choice: 'keep' | 'take' }) => {
      chooseOriginal(env, owner(params.workspace), params.name, params.choice);
      return shown(env, params.workspace, params.name);
    },
  };
}
