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
      savePreset(env, ownerOf(env, workspace), draft, raw),
    'presets.customize': (params: {
      workspace?: string;
      name: string;
      layer: EditableLayer;
      as?: string;
    }) => customizePreset(env, ownerOf(env, params.workspace), params),
    'presets.delete': (params: { workspace?: string; name: string }) =>
      deletePreset(env, ownerOf(env, params.workspace), params.name),
    'presets.rename': (params: {
      workspace?: string;
      name: string;
      to: string;
      layer: EditableLayer;
    }) => renamePreset(env, ownerOf(env, params.workspace), params),
    'presets.original': (params: { workspace?: string; name: string; choice: 'keep' | 'take' }) => {
      choosePresetOriginal(env, ownerOf(env, params.workspace), params.name, params.choice);
      return shown(env, params.workspace, params.name, catalogues());
    },
  };
}
