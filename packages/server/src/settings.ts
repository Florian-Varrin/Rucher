import {
  type EditorCatalogue,
  type HarnessLive,
  type MachineLive,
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
  machine: () => MachineLive | undefined = () => undefined,
) {
  const current = () => {
    const reading = machine();
    return { catalogues: catalogues(), ...(reading ? { machine: reading } : {}) };
  };
  return {
    'settings.list': async (params: { workspace?: string }) => {
      const page = await live(params);
      return settingsList(env, { ...params, live: page, ...current() });
    },
    'settings.set': (params: { workspace?: string; key: string; value: unknown }) => {
      const result = settingsSet(env, { ...params, ...current() });
      changed(params.workspace ?? null);
      return result;
    },
    'settings.reset': (params: { workspace?: string; key: string }) => {
      const result = settingsReset(env, { ...params, ...current() });
      changed(params.workspace ?? null);
      return result;
    },
    'settings.undo': (params: { workspace?: string; token: string }) => {
      const result = settingsUndo(env, { ...params, ...current() });
      changed(params.workspace ?? null);
      return result;
    },
  };
}
