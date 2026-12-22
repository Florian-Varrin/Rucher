import { reactive } from 'vue';
import { type Client, DEFINITION_NAME, type MethodResult } from '@rucher/protocol';
import type { DeskState } from '../desk/store.ts';
import { type Category, type Draft, draftParams, type EditableLayer, newDraft } from './draft.ts';

const RESOLVE_DELAY_MS = 200;

export type KindRow = MethodResult<'kinds.list'>['kinds'][number];
export type WorkflowRow = MethodResult<'workflows.list'>['workflows'][number];
export type Row = KindRow | WorkflowRow;
export type Shown = MethodResult<'kinds.show'> | MethodResult<'workflows.show'>;
export type Problem = MethodResult<'kinds.check'>['problems'][number];
export type KindDefaults = MethodResult<'kinds.list'>['defaults'];
export type WorkflowDefaults = MethodResult<'workflows.list'>['defaults'];
export type KindSources = NonNullable<MethodResult<'kinds.check'>['sources']>;
export type Resolved =
  | MethodResult<'kinds.check'>['resolved']
  | MethodResult<'workflows.check'>['resolved'];

export interface EditorsState {
  open: boolean;
  category: Category;
  // null: the built-in and user layers only.
  workspace: string | null;
  rows: Row[];
  // The kinds the workspace resolves, for a workflow's steps and an extends.
  kindNames: string[];
  // The supervisor gestures of the kinds a workflow's steps use, as text, by kind.
  gestures: Record<string, string>;
  selected: string | null;
  shown: Shown | null;
  // null when the selected definition is a built-in, shown read-only.
  draft: Draft | null;
  // The file as written, when it cannot be parsed into a form.
  raw: string | null;
  // The values a field starts from, as the lists give them.
  defaults: { kinds: KindDefaults | null; workflows: WorkflowDefaults | null };
  // The draft merged onto its bases, as the server resolves it; null without a draft.
  resolved: Resolved;
  // The definition of the draft's chain each kind field comes from.
  sources: KindSources | null;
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
  remove(): Promise<void>;
}

export function createEditors(): Editors {
  const state = reactive<EditorsState>({
    open: false,
    category: 'kinds',
    workspace: null,
    rows: [],
    kindNames: [],
    gestures: {},
    selected: null,
    shown: null,
    draft: null,
    raw: null,
    defaults: { kinds: null, workflows: null },
    resolved: null,
    sources: null,
    problems: null,
    busy: false,
    notice: null,
    error: null,
  });
  let client: Client | undefined;
  let poll: ReturnType<typeof setInterval> | undefined;
  let gestureAsk = 0;
  let resolveAsk = 0;
  let resolveTimer: ReturnType<typeof setTimeout> | undefined;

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
    const listed = await client!.request('kinds.list', scope());
    state.defaults.kinds = listed.defaults;
    state.kindNames = listed.kinds.filter((row) => row.valid).map((row) => row.name);
    if (state.category === 'kinds') {
      state.rows = listed.kinds;
    } else {
      const workflows = await client!.request('workflows.list', scope());
      state.defaults.workflows = workflows.defaults;
      state.rows = workflows.workflows;
    }
  }

  async function loadGestures(): Promise<void> {
    if (state.category !== 'workflows') return;
    const ask = ++gestureAsk;
    const workspace = state.workspace;
    const known = new Set(state.kindNames);
    const steps = [
      ...(state.shown && 'workflow' in state.shown ? (state.shown.workflow?.steps ?? []) : []),
      ...(state.draft?.workflow.steps ?? []),
    ];
    const missing = [...new Set(steps.flatMap((step) => step.kind ?? []))].filter(
      (name) => known.has(name) && state.gestures[name] === undefined,
    );
    await Promise.all(
      missing.map(async (name) => {
        try {
          const shown = await client!.request('kinds.show', { ...scope(), name });
          if (ask !== gestureAsk || state.workspace !== workspace) return;
          state.gestures[name] = shown.kind?.supervisor?.join(' → ') ?? '';
        } catch {
          // A kind still being typed is not cached: a later create can fill it.
        }
      }),
    );
  }

  // The name only has to be valid for the server to merge the draft onto its bases.
  async function resolve(): Promise<void> {
    const draft = state.draft;
    const ask = ++resolveAsk;
    if (!draft) {
      state.resolved = null;
      state.sources = null;
      return;
    }
    const params = draftParams(draft);
    const named = { ...params, name: DEFINITION_NAME.test(params.name) ? params.name : 'draft' };
    try {
      if (draft.category === 'kinds') {
        const { resolved, sources } = await client!.request('kinds.check', {
          ...scope(),
          draft: named,
        });
        if (ask !== resolveAsk) return;
        state.resolved = resolved;
        state.sources = sources;
      } else {
        const { resolved } = await client!.request('workflows.check', {
          ...scope(),
          draft: named,
        });
        if (ask !== resolveAsk) return;
        state.resolved = resolved;
        state.sources = null;
      }
    } catch {
      if (ask !== resolveAsk) return;
      state.resolved = null;
      state.sources = null;
    }
  }

  function clearSelection(): void {
    clearTimeout(resolveTimer);
    resolveAsk++;
    state.resolved = null;
    state.sources = null;
    state.selected = null;
    state.shown = null;
    state.draft = null;
    state.raw = null;
    state.problems = null;
    state.notice = null;
  }

  async function open(name: string): Promise<void> {
    clearSelection();
    state.selected = name;
    const shown =
      state.category === 'kinds'
        ? await client!.request('kinds.show', { ...scope(), name })
        : await client!.request('workflows.show', { ...scope(), name });
    state.shown = shown;
    const layer = shown.chain[0]?.layer;
    if (shown.valid === false) {
      const { problems } = await client!.request(`${state.category}.check`, scope());
      state.problems = problems.filter(
        (problem) => problem.path === shown.path || problem.name === name,
      );
    }
    if (shown.file && layer && layer !== 'built-in') {
      state.draft = newDraft(state.category, layer, { name, ...shown.file });
      await resolve();
    } else if (shown.valid === false && shown.raw != null && layer && layer !== 'built-in') {
      state.raw = shown.raw;
    }
    await loadGestures();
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
      if (state.workspace !== workspace) {
        gestureAsk++;
        state.gestures = {};
      }
      state.workspace = workspace;
      await guarded(() => reload(state.selected));
      if (typeof window !== 'undefined') {
        clearInterval(poll);
        poll = setInterval(() => {
          if (!state.open || state.busy) return;
          void guarded(async () => {
            await list();
            if (state.draft || state.raw != null) return;
            if (state.selected && state.rows.some((row) => row.name === state.selected)) {
              await open(state.selected);
            }
          });
        }, 2000);
        (poll as unknown as { unref?: () => void }).unref?.();
      }
    },
    hide() {
      state.open = false;
      clearInterval(poll);
    },
    async setCategory(category) {
      if (category === state.category) return;
      state.category = category;
      gestureAsk++;
      state.gestures = {};
      clearSelection();
      await guarded(list);
    },
    async setWorkspace(workspace) {
      state.workspace = workspace;
      gestureAsk++;
      state.gestures = {};
      await guarded(() => reload(state.selected));
    },
    async select(name) {
      await guarded(() => open(name));
    },
    create(layer) {
      clearSelection();
      state.error = null;
      state.draft = newDraft(state.category, state.workspace ? layer : 'user');
      void resolve();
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
      void loadGestures();
      clearTimeout(resolveTimer);
      resolveTimer = setTimeout(() => void resolve(), RESOLVE_DELAY_MS);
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
        if (state.raw != null && !state.draft) {
          const shown = state.shown!;
          const layer = shown.chain[0]!.layer as EditableLayer;
          const params = {
            ...scope(),
            layer,
            name: state.selected!,
            fields: {},
            body: '',
            raw: state.raw,
          };
          const saved =
            state.category === 'kinds'
              ? await client!.request('kinds.save', params)
              : await client!.request('workflows.save', params);
          await reload(saved.name);
          state.notice = `Saved ${saved.path}`;
          return;
        }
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
    async remove() {
      await guarded(async () => {
        const name = state.selected!;
        if (typeof confirm === 'function' && !confirm(`Delete ${name}?`)) return;
        const deleted =
          state.category === 'kinds'
            ? await client!.request('kinds.delete', { ...scope(), name })
            : await client!.request('workflows.delete', { ...scope(), name });
        await reload(null);
        state.notice = `Deleted ${deleted.path}`;
      });
    },
  };
}

/** The workspace of the selected session, which the editors open on. */
export function editorsWorkspace(state: DeskState): string | null {
  const session = state.selected?.session;
  const view = state.snapshot?.workspaces.find((workspace) =>
    workspace.sessions.some((item) => item.id === session),
  );
  return view?.workspace ?? state.snapshot?.workspaces[0]?.workspace ?? null;
}
