import {
  checkPresetDraft,
  choosePresetOriginal,
  customizePreset,
  definitions,
  deletePreset,
  type DefinitionDraft,
  type EditableLayer,
  type EditorCatalogue,
  editorRunChoices,
  loadWorkspace,
  originalState,
  presetWarnings,
  presetsShowData,
  renamePreset,
  savePreset,
  undoable,
  undoDefinitionChange,
} from '@rucher/core';
import type { Workspace } from '@rucher/core';

type DraftParams = DefinitionDraft & { workspace?: string };

function ownerOf(env: NodeJS.ProcessEnv, workspace: string | undefined): Workspace | null {
  return workspace ? loadWorkspace(workspace, env) : null;
}

function shown(
  env: NodeJS.ProcessEnv,
  workspace: string | undefined,
  name: string,
  catalogues: Partial<Record<string, EditorCatalogue>>,
) {
  const owner = ownerOf(env, workspace);
  return {
    ...presetsShowData(definitions(env, owner).presets(), name),
    ...originalState(env, owner, 'presets', name),
    warnings: presetWarnings(env, owner, name),
    choices: editorRunChoices(env, owner, catalogues, true),
  };
}

export function presetHandlers(
  env: NodeJS.ProcessEnv,
  catalogues: () => Partial<Record<string, EditorCatalogue>>,
) {
  function undoableWrite<T extends object>(
    workspace: string | undefined,
    change: (owned: ReturnType<typeof ownerOf>) => T,
  ) {
    const owned = ownerOf(env, workspace);
    const { result, undo } = undoable(owned, 'presets', () => change(owned));
    return { ...result, undo };
  }
  return {
    'presets.show': (params: { workspace?: string; name: string }) =>
      shown(env, params.workspace, params.name, catalogues()),
    'presets.check': (params: { workspace?: string; draft?: DefinitionDraft }) => {
      const owner = ownerOf(env, params.workspace);
      return {
        ...checkPresetDraft(env, owner, params.draft),
        choices: editorRunChoices(env, owner, catalogues(), true),
      };
    },
    'presets.save': ({ workspace, raw, ...draft }: DraftParams & { raw?: string }) =>
      undoableWrite(workspace, (owned) => savePreset(env, owned, draft, raw)),
    'presets.customize': (params: {
      workspace?: string;
      name: string;
      layer: EditableLayer;
      as?: string;
    }) => undoableWrite(params.workspace, (owned) => customizePreset(env, owned, params)),
    'presets.delete': (params: { workspace?: string; name: string }) =>
      undoableWrite(params.workspace, (owned) => deletePreset(env, owned, params.name)),
    'presets.rename': (params: {
      workspace?: string;
      name: string;
      to: string;
      layer: EditableLayer;
    }) => undoableWrite(params.workspace, (owned) => renamePreset(env, owned, params)),
    'presets.original': (params: { workspace?: string; name: string; choice: 'keep' | 'take' }) => {
      const { undo } = undoable(ownerOf(env, params.workspace), 'presets', () =>
        choosePresetOriginal(env, ownerOf(env, params.workspace), params.name, params.choice),
      );
      return { ...shown(env, params.workspace, params.name, catalogues()), undo };
    },
    'presets.undo': (params: { workspace?: string; token: string }) => {
      undoDefinitionChange(ownerOf(env, params.workspace), 'presets', params.token);
      return { message: 'Undone.' };
    },
  };
}
