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
  undoable,
  undoDefinitionChange,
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
  function undoableWrite<T extends object>(
    workspace: string | undefined,
    change: (owned: ReturnType<typeof owner>) => T,
  ) {
    const owned = owner(workspace);
    const { result, undo } = undoable(owned, 'kinds', () => change(owned));
    return { ...result, undo };
  }
  return {
    'kinds.show': (params: { workspace?: string; name: string }) =>
      shown(env, params.workspace, params.name),
    'kinds.check': (params: { workspace?: string; draft?: DefinitionDraft }) =>
      checkDraft(env, owner(params.workspace), params.draft),
    'kinds.save': ({ workspace, raw, ...draft }: DraftParams & { raw?: string }) =>
      undoableWrite(workspace, (owned) => saveDefinition(env, owned, draft, raw)),
    'kinds.customize': (params: {
      workspace?: string;
      name: string;
      layer: EditableLayer;
      as?: string;
    }) => undoableWrite(params.workspace, (owned) => customizeDefinition(env, owned, params)),
    'kinds.delete': (params: { workspace?: string; name: string }) =>
      undoableWrite(params.workspace, (owned) => deleteDefinition(env, owned, params.name)),
    'kinds.rename': (params: {
      workspace?: string;
      name: string;
      to: string;
      layer: EditableLayer;
    }) => undoableWrite(params.workspace, (owned) => renameDefinition(env, owned, params)),
    'kinds.original': (params: { workspace?: string; name: string; choice: 'keep' | 'take' }) => {
      const { undo } = undoable(owner(params.workspace), 'kinds', () =>
        chooseOriginal(env, owner(params.workspace), params.name, params.choice),
      );
      return { ...shown(env, params.workspace, params.name), undo };
    },
    'kinds.undo': (params: { workspace?: string; token: string }) => {
      undoDefinitionChange(owner(params.workspace), 'kinds', params.token);
      return { message: 'Undone.' };
    },
  };
}
