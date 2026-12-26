import { reactive } from 'vue';
import type { Client, SpecFolderView } from '@rucher/protocol';

export interface SpecEntryShown {
  folder: string;
  indexFile: string;
  entry: string;
  file: string;
  text: string;
  revision: string | null;
}

export interface SpecsState {
  workspace: string | null;
  folders: SpecFolderView[];
  shown: SpecEntryShown | null;
  loading: boolean;
  error: string | null;
}

export interface Specs {
  readonly state: SpecsState;
  attach(client: Client): void;
  load(workspace: string): Promise<void>;
  show(folder: SpecFolderView, entry: string): Promise<void>;
  back(): void;
}

// The spec folders of a workspace. The feed does not carry them: they are read each time asked.
export function createSpecs(): Specs {
  const state = reactive<SpecsState>({
    workspace: null,
    folders: [],
    shown: null,
    loading: false,
    error: null,
  });
  let client: Client | undefined;
  let asked = 0;

  return {
    state,
    attach(connected) {
      client = connected;
    },
    async load(workspace) {
      const ask = ++asked;
      if (state.workspace !== workspace) {
        state.workspace = workspace;
        state.folders = [];
      }
      state.shown = null;
      state.error = null;
      if (!client) return;
      state.loading = true;
      try {
        const { folders } = await client.request('spec.list', { workspace });
        if (ask === asked) state.folders = folders;
      } catch (error) {
        if (ask === asked) state.error = (error as Error).message;
      } finally {
        if (ask === asked) state.loading = false;
      }
    },
    async show(folder, entry) {
      const workspace = state.workspace;
      if (!client || !workspace) return;
      const ask = ++asked;
      const { path, indexFile } = folder;
      state.error = null;
      try {
        const read = await client.request('spec.read', {
          workspace,
          folder: path,
          index: indexFile,
          entry,
        });
        if (ask === asked) state.shown = { folder: path, indexFile, entry, ...read };
      } catch (error) {
        if (ask === asked) state.error = (error as Error).message;
      }
    },
    back() {
      state.shown = null;
    },
  };
}
