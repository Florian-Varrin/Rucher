import { reactive } from 'vue';
import type { Client, SpecFolderView, SpecHolder, SpecLaunch } from '@rucher/protocol';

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
  /** What has the index written of the folder just refused. */
  create: SpecLaunch | null;
  /** The agent just launched on an index. */
  started: string | null;
}

export interface Specs {
  readonly state: SpecsState;
  attach(client: Client): void;
  load(workspace: string): Promise<void>;
  /** The workspace now in view: what another one is still being asked no longer shows. */
  turn(workspace: string | null): void;
  /** Reads the list again, leaving what is on screen. `now` shows it even while held. */
  refresh(now?: boolean): Promise<void>;
  /** While off, a change of the folders reads nothing. */
  follow(on: boolean): void;
  /** While held, a list read by `refresh` waits to be shown. */
  hold(on: boolean): void;
  /** An HTML entry goes to `openPage` when there is one, with the file the server names. */
  show(
    folder: SpecFolderView,
    entry: string,
    openPage?: (file: string) => Promise<void>,
  ): Promise<void>;
  back(): void;
  /** False when refused: `state.error` says why. */
  attachFolder(folder: string, holder: SpecHolder, workspace?: string): Promise<boolean>;
  move(folder: SpecFolderView, from: SpecHolder, to: SpecHolder): Promise<boolean>;
  detach(folder: SpecFolderView, holder: SpecHolder): Promise<boolean>;
  /** Starts the agent that writes the index; false when refused. */
  index(session: string, spec: SpecLaunch): Promise<boolean>;
}

// The spec folders of a workspace.
export function createSpecs(): Specs {
  const state = reactive<SpecsState>({
    workspace: null,
    folders: [],
    shown: null,
    loading: false,
    error: null,
    create: null,
    started: null,
  });
  let client: Client | undefined;
  let asked = 0;
  let listed = 0;
  let applied = 0;
  let held = false;
  let following = true;
  let loads = 0;
  let inView: string | null = null;
  let failed: string | null = null;
  let waiting: { list: number; folders: SpecFolderView[] } | undefined;

  // Not over what a later read gave.
  function take(list: number, folders: SpecFolderView[]): void {
    if (list < applied) return;
    applied = list;
    state.folders = folders;
    // A list read ends the failure to read it, not a refusal.
    if (state.error === failed) state.error = null;
    failed = null;
    const { shown } = state;
    const kept = (folder: SpecFolderView) =>
      folder.path === shown?.folder && folder.indexFile === shown.indexFile;
    if (shown && !folders.some(kept)) state.shown = null;
  }

  async function change(
    run: (client: Client, workspace: string) => Promise<unknown>,
    workspace = state.workspace,
  ) {
    if (!client || !workspace) return false;
    const here = () => inView === workspace;
    if (here()) {
      state.error = null;
      state.create = null;
      state.started = null;
    }
    try {
      await run(client, workspace);
    } catch (error) {
      if (here()) {
        state.error = (error as Error).message;
        state.create = (error as { data?: { spec?: SpecLaunch } }).data?.spec ?? null;
      }
      return false;
    }
    if (here()) await specs.load(workspace);
    return true;
  }

  const holding = ({ level, session, agent }: SpecHolder): SpecHolder => ({
    level,
    ...(session !== undefined && { session }),
    ...(agent !== undefined && { agent }),
  });

  const specs: Specs = {
    state,
    attachFolder: (folder, holder, into) =>
      change((rpc, workspace) => rpc.request('spec.attach', { workspace, folder, holder }), into),
    move: (folder, from, to) =>
      change((rpc, workspace) =>
        rpc.request('spec.move', {
          workspace,
          folder: folder.path,
          index: folder.indexFile,
          from: holding(from),
          to: holding(to),
        }),
      ),
    detach: (folder, holder) =>
      change((rpc, workspace) =>
        rpc.request('spec.detach', {
          workspace,
          folder: folder.path,
          index: folder.indexFile,
          holder: holding(holder),
        }),
      ),
    async index(session, spec) {
      let name = '';
      const workspace = state.workspace;
      // The folder as the server gave it: a reactive copy does not cross the transport.
      const launched = await change(async (rpc) => {
        ({
          agent: { name },
        } = await rpc.request('agent.create', { session, spec: { ...spec } }));
      });
      if (launched && inView === workspace) state.started = name;
      return launched;
    },
    attach(connected) {
      client = connected;
      connected.on('changes', ({ changes }) => {
        if (
          following &&
          changes.some(
            (change) => change.entity === 'spec_folder' && change.workspace === state.workspace,
          )
        ) {
          void specs.refresh();
        }
      });
    },
    async refresh(now = false) {
      const workspace = state.workspace;
      if (!client || !workspace) return;
      const list = ++listed;
      try {
        const { folders } = await client.request('spec.list', { workspace });
        if (now || !held) take(list, folders);
        else if (!waiting || waiting.list < list) waiting = { list, folders };
      } catch {
        // What was last read stays.
      }
    },
    follow(on) {
      following = on;
    },
    turn(workspace) {
      if (inView === workspace) return;
      inView = workspace;
      asked += 1;
      state.shown = null;
      state.error = null;
      state.create = null;
      state.started = null;
    },
    hold(on) {
      held = on;
      if (on || !waiting) return;
      take(waiting.list, waiting.folders);
      waiting = undefined;
    },
    async load(workspace) {
      specs.turn(workspace);
      const ask = ++asked;
      const list = ++listed;
      const mine = ++loads;
      if (state.workspace !== workspace) {
        state.workspace = workspace;
        state.folders = [];
        applied = list;
      }
      state.shown = null;
      state.error = null;
      state.create = null;
      state.started = null;
      if (!client) return;
      state.loading = true;
      try {
        const { folders } = await client.request('spec.list', { workspace });
        take(list, folders);
      } catch (error) {
        if (ask === asked) state.error = failed = (error as Error).message;
      } finally {
        if (mine === loads) state.loading = false;
      }
    },
    async show(folder, entry, openPage) {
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
        if (ask !== asked) return;
        if (openPage && /\.html?$/i.test(read.file)) await openPage(read.file);
        else state.shown = { folder: path, indexFile, entry, ...read };
      } catch (error) {
        // The shell refuses with a string.
        if (ask === asked) state.error = error instanceof Error ? error.message : String(error);
      }
    },
    back() {
      state.shown = null;
    },
  };
  return specs;
}
