import {
  type EditorCatalogue,
  type HarnessLive,
  settingsList,
  settingsReset,
  settingsSet,
  settingsUndo,
} from '@rucher/core';

export function settingsHandlers(
  env: NodeJS.ProcessEnv,
  changed: (workspace: string | null) => void,
  live: (params: { workspace?: string }) => Promise<HarnessLive | undefined>,
  catalogues: () => Partial<Record<string, EditorCatalogue>> = () => ({}),
) {
  return {
    'settings.list': async (params: { workspace?: string }) =>
      settingsList(env, { ...params, live: await live(params), catalogues: catalogues() }),
    'settings.set': (params: { workspace?: string; key: string; value: unknown }) => {
      const result = settingsSet(env, { ...params, catalogues: catalogues() });
      changed(params.workspace ?? null);
      return result;
    },
    'settings.reset': (params: { workspace?: string; key: string }) => {
      const result = settingsReset(env, { ...params, catalogues: catalogues() });
      changed(params.workspace ?? null);
      return result;
    },
    'settings.undo': (params: { workspace?: string; token: string }) => {
      const result = settingsUndo(env, { ...params, catalogues: catalogues() });
      changed(params.workspace ?? null);
      return result;
    },
  };
}
