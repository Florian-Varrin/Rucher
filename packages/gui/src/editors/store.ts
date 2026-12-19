import { reactive } from 'vue';
import type { Client, MethodResult } from '@rucher/protocol';
import type { PupitreState } from '../pupitre/store.ts';
import { type Category, type Draft, draftParams, type EditableLayer, newDraft } from './draft.ts';

export type KindRow = MethodResult<'kinds.list'>['kinds'][number];
export type WorkflowRow = MethodResult<'workflows.list'>['workflows'][number];
export type Row = KindRow | WorkflowRow;
export type Shown = MethodResult<'kinds.show'> | MethodResult<'workflows.show'>;
export type Problem = MethodResult<'kinds.check'>['problems'][number];

export interface EditorsState {
  open: boolean;
  category: Category;
  // null: the built-in and user layers only.
  workspace: string | null;
  rows: Row[];
  // The kinds the workspace resolves, for a workflow's steps and an extends.
  kindNames: string[];
  selected: string | null;
  shown: Shown | null;
  // null when the selected definition is a built-in, shown read-only.
  draft: Draft | null;
  // null until checked; emptied by any change to the draft.
  problems: Problem[] | null;
  busy: boolean;
  notice: string | null;
  error: string | null;
}

export interface Editors {
  readonly state: EditorsState;
  attach(client: Client): void;
  show(workspace: string | null): Promise<void>;
  hide(): void;
  setCategory(category: Category): Promise<void>;
  setWorkspace(workspace: string | null): Promise<void>;
  select(name: string): Promise<void>;
  create(layer: EditableLayer): void;
  customize(layer: EditableLayer, as?: string): Promise<void>;
  changed(): void;
  check(): Promise<boolean>;
  save(): Promise<void>;
}

export function createEditors(): Editors {
  const state = reactive<EditorsState>({
    open: false,
    category: 'kinds',
    workspace: null,
    rows: [],
    kindNames: [],
    selected: null,
    shown: null,
    draft: null,
    problems: null,
    busy: false,
    notice: null,
    error: null,
  });
  let client: Client | undefined;

  const scope = () => (state.workspace ? { workspace: state.workspace } : {});

  async function guarded(work: () => Promise<void>): Promise<void> {
    state.busy = true;
    state.error = null;
    try {
      await work();
    } catch (error) {
      state.error = (error as Error).message;
    } finally {
      state.busy = false;
    }
  }

  async function list(): Promise<void> {
    const kinds = (await client!.request('kinds.list', scope())).kinds;
    state.kindNames = kinds.filter((row) => row.valid).map((row) => row.name);
    state.rows =
      state.category === 'kinds'
        ? kinds
        : (await client!.request('workflows.list', scope())).workflows;
  }

  function clearSelection(): void {
    state.selected = null;
    state.shown = null;
    state.draft = null;
    state.problems = null;
    state.notice = null;
  }

  async function open(name: string): Promise<void> {
    clearSelection();
    state.selected = name;
    const row = state.rows.find((item) => item.name === name);
    if (row && !row.valid) {
      // An invalid file cannot be read back: its problems, and a blank draft that replaces it.
      const { problems } = await client!.request(`${state.category}.check`, scope());
      state.problems = problems.filter(
        (problem) => problem.path === row.path || problem.name === name,
      );
      if (row.layer !== 'built-in') {
        state.draft = { ...newDraft(state.category, row.layer), name, isNew: false };
      }
      return;
    }
    const shown =
      state.category === 'kinds'
        ? await client!.request('kinds.show', { ...scope(), name })
        : await client!.request('workflows.show', { ...scope(), name });
    state.shown = shown;
    const layer = shown.chain[0]!.layer;
    state.draft =
      shown.file && layer !== 'built-in'
        ? newDraft(state.category, layer, { name, ...shown.file })
        : null;
  }

  async function reload(name: string | null): Promise<void> {
    await list();
    if (name && state.rows.some((row) => row.name === name)) await open(name);
    else clearSelection();
  }

  async function check(): Promise<Problem[]> {
    const draft = state.draft!;
    const { problems } =
      draft.category === 'kinds'
        ? await client!.request('kinds.check', { ...scope(), draft: draftParams(draft) })
        : await client!.request('workflows.check', { ...scope(), draft: draftParams(draft) });
    state.problems = problems;
    return problems;
  }

  return {
    state,
    attach(connected) {
      client = connected;
    },
    async show(workspace) {
      state.open = true;
      state.workspace = workspace;
      await guarded(() => reload(state.selected));
    },
    hide() {
      state.open = false;
    },
    async setCategory(category) {
      if (category === state.category) return;
      state.category = category;
      clearSelection();
      await guarded(list);
    },
    async setWorkspace(workspace) {
      state.workspace = workspace;
      await guarded(() => reload(state.selected));
    },
    async select(name) {
      await guarded(() => open(name));
    },
    create(layer) {
      clearSelection();
      state.error = null;
      state.draft = newDraft(state.category, state.workspace ? layer : 'user');
    },
    async customize(layer, as) {
      await guarded(async () => {
        const name = state.selected!;
        const params = { ...scope(), name, layer, ...(as ? { as } : {}) };
        const saved =
          state.category === 'kinds'
            ? await client!.request('kinds.customize', params)
            : await client!.request('workflows.customize', params);
        await reload(saved.name);
        state.notice = `Wrote ${saved.path}`;
      });
    },
    changed() {
      state.problems = null;
      state.notice = null;
    },
    async check() {
      let clean = false;
      await guarded(async () => {
        clean = (await check()).length === 0;
      });
      return clean;
    },
    // Checked first, so a refused draft shows its problems in the form, not as an error.
    async save() {
      await guarded(async () => {
        if ((await check()).length > 0) return;
        const params = { ...scope(), ...draftParams(state.draft!) };
        const saved =
          state.category === 'kinds'
            ? await client!.request('kinds.save', params)
            : await client!.request('workflows.save', params);
        await reload(saved.name);
        state.notice = `${saved.created ? 'Created' : 'Saved'} ${saved.path}`;
      });
    },
  };
}

/** The workspace of the selected session, which the editors open on. */
export function editorsWorkspace(state: PupitreState): string | null {
  const session = state.selected?.session;
  const view = state.snapshot?.workspaces.find((workspace) =>
    workspace.sessions.some((item) => item.id === session),
  );
  return view?.workspace ?? state.snapshot?.workspaces[0]?.workspace ?? null;
}
