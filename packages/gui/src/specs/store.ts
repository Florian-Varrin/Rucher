import { reactive } from 'vue';
import type {
  Client,
  MethodResult,
  SpecFolderView,
  SpecGroup,
  SpecGroupLine,
  SpecHolder,
  SpecLaunch,
  SpecPlace,
} from '@rucher/protocol';

export type SpecSummary = MethodResult<'spec.summary'>;

/** The agents at work a refused change would take the spec from, or whether it was done. */
export type SpecOutcome = boolean | { agents: string[] };

/** A done detach gives the folder as it was stored. */
export type SpecDetached = SpecOutcome | { folder: string };

/** What of the panel is on screen, so what a change of the folders reads again. */
export type SpecsShown = 'list' | 'count' | 'none';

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
  /** The session in view, null outside one. */
  session: string | null;
  folders: SpecFolderView[];
  groups: SpecGroup[];
  summary: SpecSummary | null;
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
  follow(shown: SpecsShown): void;
  /** The session now in view: what was listed for another one no longer shows. */
  seat(session: string | null): void;
  /** Reads the counts alone, which opens no spec file. */
  count(workspace: string): Promise<void>;
  /** While held, a list read by `refresh` waits to be shown. */
  hold(on: boolean): void;
  /** An HTML entry goes to `openPage` when there is one, with the file the server names. */
  show(
    folder: Pick<SpecFolderView, 'path' | 'indexFile'>,
    entry: string,
    openPage?: (file: string) => Promise<void>,
  ): Promise<void>;
  back(): void;
  /** False when refused: `state.error` says why. */
  attachFolder(folder: string, holder: SpecHolder, workspace?: string): Promise<boolean>;
  /** Takes back what was said of a refusal. */
  dismiss(): void;
  /** From where the line is. */
  move(line: SpecGroupLine, to: SpecHolder, confirm?: boolean): Promise<SpecOutcome>;
  detach(line: SpecGroupLine, confirm?: boolean): Promise<SpecDetached>;
  /** Puts a detached line back exactly where it was. */
  restoreAttachment(line: SpecGroupLine): Promise<boolean>;
  /** Where the folder went; null when refused. */
  reattach(line: SpecGroupLine): Promise<SpecPlace | null>;
  /** Takes a detached folder off the list. */
  forget(line: SpecGroupLine): Promise<boolean>;
  restore(line: SpecGroupLine): Promise<boolean>;
  /** Starts the agent that writes the index; false when refused. */
  index(session: string, spec: SpecLaunch): Promise<boolean>;
}

// The spec folders of a workspace.
export function createSpecs(): Specs {
  const state = reactive<SpecsState>({
    workspace: null,
    session: null,
    folders: [],
    groups: [],
    summary: null,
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
  let following: SpecsShown = 'list';
  let counted = 0;
  let loads = 0;
  let shownDetached = false;
  let inView: string | null = null;
  let failed: string | null = null;
  type Listed = MethodResult<'spec.list'>;
  let waiting: { list: number; result: Listed } | undefined;

  // Not over what a later read gave.
  function take(list: number, { folders, groups = [] }: Listed): void {
    if (list < applied) return;
    applied = list;
    state.folders = folders;
    state.groups = groups;
    // A list read ends the failure to read it, not a refusal.
    if (state.error === failed) state.error = null;
    failed = null;
    const { shown } = state;
    const kept = (folder: SpecFolderView) =>
      folder.path === shown?.folder && folder.indexFile === shown.indexFile;
    const detached = () =>
      shownDetached &&
      groups.some((group) =>
        group.lines.some(
          (line) => line.folder === shown?.folder && line.indexFile === shown.indexFile,
        ),
      );
    if (shown && !folders.some(kept) && !detached()) state.shown = null;
  }

  function enter(workspace: string): void {
    if (state.workspace === workspace) return;
    state.workspace = workspace;
    state.folders = [];
    state.groups = [];
    state.summary = null;
    applied = listed;
  }

  const asking = (workspace: string) => ({
    workspace,
    ...(state.session && { session: state.session }),
  });

  // What is still loading was asked for another place.
  function abandon(): void {
    loads += 1;
    state.loading = false;
  }

  async function recount(): Promise<void> {
    const { workspace } = state;
    if (!client || !workspace) return;
    const ask = ++counted;
    try {
      const summary = await client.request('spec.summary', asking(workspace));
      if (ask === counted && state.workspace === workspace) state.summary = summary;
    } catch {
      // What was last counted stays.
    }
  }

  async function change(
    run: (client: Client, workspace: string) => Promise<unknown>,
    workspace = state.workspace,
  ): Promise<SpecOutcome> {
    if (!client || !workspace) return false;
    const { session } = state;
    const here = () => inView === workspace && state.session === session;
    if (here()) {
      state.error = null;
      state.create = null;
      state.started = null;
    }
    try {
      await run(client, workspace);
    } catch (error) {
      const data = (error as { data?: { code?: string; agents?: string[]; spec?: SpecLaunch } })
        .data;
      if (data?.code === 'SPEC_IN_USE') return { agents: data.agents ?? [] };
      if (here()) {
        state.error = (error as Error).message;
        state.create = data?.spec ?? null;
      }
      return false;
    }
    if (here()) await specs.load(workspace);
    // A load would empty what the session now in view was refused.
    else if (inView === workspace) await specs.refresh(true);
    return true;
  }

  const holding = ({ level, session, agent }: SpecHolder): SpecHolder => ({
    level,
    ...(session !== undefined && { session }),
    ...(agent !== undefined && { agent }),
  });

  const at = (line: SpecGroupLine) => ({ folder: line.folder, index: line.indexFile });

  const done = async (outcome: Promise<SpecOutcome>) => (await outcome) === true;

  const specs: Specs = {
    state,
    attachFolder: (folder, holder, into) =>
      done(
        change((rpc, workspace) => rpc.request('spec.attach', { workspace, folder, holder }), into),
      ),
    dismiss() {
      // A list that could not be read stays said.
      state.error = failed;
      state.create = null;
    },
    move: (line, to, confirm) =>
      change((rpc, workspace) =>
        rpc.request('spec.move', {
          workspace,
          ...at(line),
          from: holding(line.place),
          to: holding(to),
          ...(confirm && { confirm }),
        }),
      ),
    async detach(line, confirm) {
      let folder = line.folder;
      const outcome = await change(async (rpc, workspace) => {
        ({ folder } = await rpc.request('spec.detach', {
          workspace,
          ...at(line),
          holder: holding(line.place),
          ...(confirm && { confirm }),
        }));
      });
      return outcome === true ? { folder } : outcome;
    },
    restoreAttachment: (line) =>
      done(
        change((rpc, workspace) =>
          rpc.request('spec.undetach', { workspace, ...at(line), holder: holding(line.place) }),
        ),
      ),
    async reattach(line) {
      let place: SpecPlace | null = null;
      await change(async (rpc, workspace) => {
        const { session } = state;
        ({ place } = await rpc.request('spec.reattach', {
          workspace,
          ...at(line),
          ...(session && { session }),
        }));
      });
      return place;
    },
    forget: (line) =>
      done(change((rpc, workspace) => rpc.request('spec.forget', { workspace, ...at(line) }))),
    restore: (line) =>
      done(change((rpc, workspace) => rpc.request('spec.restore', { workspace, ...at(line) }))),
    async index(session, spec) {
      let name = '';
      const { workspace, session: seated } = state;
      // The folder as the server gave it: a reactive copy does not cross the transport.
      const launched = await change(async (rpc) => {
        ({
          agent: { name },
        } = await rpc.request('agent.create', { session, spec: { ...spec } }));
      });
      if (launched === true && inView === workspace && state.session === seated) {
        state.started = name;
      }
      return launched === true;
    },
    attach(connected) {
      client = connected;
      connected.on('changes', ({ changes }) => {
        const moved = changes.some(
          (change) => change.entity === 'spec_folder' && change.workspace === state.workspace,
        );
        if (!moved) return;
        if (following === 'list') void specs.refresh();
        else if (following === 'count') void recount();
      });
    },
    async refresh(now = false) {
      const workspace = state.workspace;
      if (!client || !workspace) return;
      const list = ++listed;
      void recount();
      try {
        const result = await client.request('spec.list', asking(workspace));
        if (now || !held) take(list, result);
        else if (!waiting || waiting.list < list) waiting = { list, result };
      } catch {
        // What was last read stays.
      }
    },
    follow(shown) {
      following = shown;
    },
    seat(session) {
      if (state.session === session) return;
      state.session = session;
      abandon();
      asked += 1;
      counted += 1;
      applied = ++listed;
      waiting = undefined;
      state.groups = [];
      state.summary = null;
      state.shown = null;
      state.error = failed = null;
      state.create = null;
      state.started = null;
    },
    async count(workspace) {
      specs.turn(workspace);
      enter(workspace);
      await recount();
    },
    turn(workspace) {
      if (inView === workspace) return;
      inView = workspace;
      abandon();
      asked += 1;
      state.shown = null;
      state.error = failed = null;
      state.create = null;
      state.started = null;
    },
    hold(on) {
      held = on;
      if (on || !waiting) return;
      take(waiting.list, waiting.result);
      waiting = undefined;
    },
    async load(workspace) {
      specs.turn(workspace);
      const ask = ++asked;
      const list = ++listed;
      const mine = ++loads;
      enter(workspace);
      state.shown = null;
      state.error = failed = null;
      state.create = null;
      state.started = null;
      if (!client) return;
      state.loading = true;
      void recount();
      try {
        take(list, await client.request('spec.list', asking(workspace)));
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
      const detached = !state.folders.some(
        (item) => item.path === path && item.indexFile === indexFile,
      );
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
        else {
          shownDetached = detached;
          state.shown = { folder: path, indexFile, entry, ...read };
        }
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
