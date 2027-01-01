import {
  checkDraft,
  customizeDefinition,
  deleteDefinition,
  type DefinitionDraft,
  type EditableLayer,
  loadWorkspace,
  saveDefinition,
} from '@rucher/core';
import { notYet } from './not-yet.ts';

type DraftParams = DefinitionDraft & { workspace?: string };

// The kinds editor: every write goes to the user or the workspace layer.
export function definitionHandlers(env: NodeJS.ProcessEnv) {
  const owner = (workspace: string | undefined) =>
    workspace ? loadWorkspace(workspace, env) : null;
  return {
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
    'kinds.rename': () => notYet('kinds.rename'),
    'kinds.original': () => notYet('kinds.original'),
  };
}
