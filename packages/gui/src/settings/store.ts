import { reactive } from 'vue';
import {
  type Client,
  isTimeout,
  type MethodResult,
  type SettingCategory,
  type SettingRow,
} from '@rucher/protocol';
import { createEarly, earlyValue, type EarlyState, LOST, unanswered } from '../desk/early.ts';
import {
  interfaceRows,
  interfaceValue,
  isInterfaceKey,
  setInterface,
  type Device,
  type InterfaceKey,
} from './interface.ts';

type Page = MethodResult<'settings.list'>;

// `pending`: shows a change the server has not confirmed.
export type ShownRow = SettingRow & { pending?: true };

type File = Page['file'];

export interface FrameItem {
  id: string;
  label: string;
  layer: string;
  group?: string;
}

type Instruction = MethodResult<'instructions.show'>;

interface HeldDraft {
  workspace: string | null;
  id: string;
  text: string;
  revision: string;
  draft: string;
  refusal: string | null;
}

interface InstructionUndo {
  workspace: string | null;
  id: string;
  text: string;
  revision: string;
  recreate?: boolean;
}

interface DefinitionUndo {
  workspace: string | null;
  category: SettingCategory;
  // Held drafts the undone change makes stale.
  names: string[];
  // The selection the change moved, and where it moved it.
  was: string | null;
  now: string | null;
}

export type KindShow = MethodResult<'kinds.show'>;
export type PresetShow = MethodResult<'presets.show'>;
export type KindDefaults = MethodResult<'kinds.list'>['defaults'];

export interface DefinitionDraft {
  fields: Record<string, unknown>;
  body: string;
  raw: string;
  extends: string | null;
  fileBody: string;
  dirtyBody: boolean;
  dirtyRaw: boolean;
  dirtyFields: boolean;
  // The name an undone rename gave back.
  name?: string;
  // Set while the definition is not there to save to: its values before the typed changes.
  parked?: DraftBase;
}

interface DraftBase {
  fields: Record<string, unknown>;
  extends: string | null;
}

export interface SettingsState {
  open: boolean;
  page: string | null;
  category: SettingCategory;
  query: string;
  list: Page | null;
  loading: boolean;
  error: string | null;
  message: string;
  undo: string | null;
  revealed: Record<string, string>;
  selected: string | null;
  kinds: FrameItem[];
  presets: FrameItem[];
  instructions: FrameItem[];
  instruction: Instruction | null;
  instructionPage: string | null;
  draft: string;
  disk: { text: string; revision: string } | null;
  defaults: KindDefaults | null;
  kind: KindShow | null;
  preset: PresetShow | null;
  preview: string;
  problems: string[];
  warnings: string[];
  showDiff: boolean;
  definitionDraft: DefinitionDraft | null;
  // What row changes show before the server confirms them, by `page|key`.
  early: EarlyState;
}

export interface Settings {
  readonly state: SettingsState;
  attach(client: Client): void;
  show(page?: string | null): Promise<void>;
  hide(): Promise<void>;
  toggle(): Promise<void>;
  load(): Promise<void>;
  setPage(page: string | null): Promise<void>;
  setCategory(category: SettingCategory): Promise<void>;
  setQuery(query: string): void;
  change(key: string, value: unknown): Promise<boolean>;
  reset(key: string): Promise<void>;
  // `offered` is the token the press saw, when a save may have replaced it since.
  undo(offered?: string | null): Promise<void>;
  reveal(id: string): Promise<void>;
  hideKey(id: string): void;
  saveKey(id: string, value: string): Promise<boolean>;
  login(harness: string, action: 'login' | 'cancel'): Promise<void>;
  openFile(line?: number | null): Promise<void>;
  setDraft(text: string): void;
  saveInstruction(): Promise<boolean>;
  keepMine(): Promise<void>;
  takeFile(): void;
  discardDraft(): Promise<void>;
  renameInstruction(name: string): Promise<void>;
  deleteInstruction(): Promise<void>;
  newRule(): Promise<void>;
  openInstruction(): Promise<void>;
  rows(): ShownRow[];
  // Why the last change of the row was refused.
  refusal(key: string): string | undefined;
  clearRefusal(key: string): void;
  categories(): Page['categories'];
  broken(): { file: File; line: number | null } | null;
  locked(): boolean;
  frame(): boolean;
  select(id: string): Promise<void>;
  customize(): Promise<void>;
  create(): Promise<void>;
  remove(): Promise<void>;
  saveKind(
    fields: Record<string, unknown>,
    body: string,
    extendsName?: string | null,
  ): Promise<void>;
  savePreset(
    fields: Record<string, unknown>,
    body: string,
    extendsName?: string | null,
  ): Promise<void>;
  saveRaw(raw: string): Promise<void>;
  original(choice: 'keep' | 'take'): Promise<void>;
  originalIsGlobal(): boolean;
  toggleDiff(): void;
  openDefinition(): Promise<void>;
  editable(): boolean;
  shownReady(): boolean;
  layer(): 'user' | 'workspace';
  setField(key: string, value: unknown): Promise<void>;
  resetField(key: string): Promise<void>;
  setBody(body: string): Promise<void>;
  resetBody(): Promise<void>;
  noteBody(body: string): void;
  noteRaw(raw: string): void;
  rename(to: string): Promise<void>;
}

const EDITORS: SettingCategory[] = ['agents', 'presets', 'instructions'];

export function createSettings(
  device: Device,
  openFile?: (path: string, line?: number) => Promise<void>,
): Settings {
  const state = reactive<SettingsState>({
    open: false,
    page: null,
    category: 'interface',
    query: '',
    list: null,
    loading: false,
    error: null,
    message: '',
    undo: null,
    revealed: {},
    selected: null,
    kinds: [],
    presets: [],
    instructions: [],
    instruction: null,
    instructionPage: null,
    draft: '',
    disk: null,
    defaults: null,
    kind: null,
    preset: null,
    preview: '',
    problems: [],
    warnings: [],
    showDiff: false,
    definitionDraft: null,
    early: {},
  });
  let client: Client | undefined;
  let asked = 0;
  let pending = 0;
  let epoch = 0;
  let shownAsk = 0;
  let refuseHold = 0;
  let showFailed = false;
  let shownPage: string | null | undefined;
  let queued: Promise<void> = Promise.resolve();
  const drafts = new Map<string, DefinitionDraft>();
  const instructionDrafts = new Map<string, HeldDraft>();
  const undos = new Map<string, { key: InterfaceKey; value: boolean }>();
  const instructionUndos = new Map<string, InstructionUndo>();
  const definitionUndos = new Map<string, DefinitionUndo>();
  let undoSeq = 0;
  let saveLock = Promise.resolve();
  const sending = new Set<Promise<unknown>>();
  const attached = new Set<() => void>();
  // The page being read again after a reply was lost.
  let rereading: Promise<void> | null = null;

  function reread(lost: Client, error: unknown): void {
    // A dropped connection is read on the next one; a timeout leaves this one.
    const dropped = !isTimeout(error) && client === lost;
    const back = dropped ? new Promise<void>((resolve) => attached.add(resolve)) : undefined;
    const done: Promise<void> = (back ? back.then(load) : load()).then(() => {
      if (rereading === done) rereading = null;
    });
    rereading = done;
  }

  // A confirmed row is put in the list by its request, so only a lost reply leaves some to read.
  const early = createEarly({
    state: state.early,
    online: () => true,
    read: () => {
      const over = (): void => {
        early.reading('state')();
        early.reading('sessions')();
      };
      if (rereading) void rereading.then(over);
      else over();
    },
  });
  const subject = (key: string): string => `${state.page ?? ''}|${key}`;

  function forgetRefusals(): void {
    for (const at of Object.keys(state.early)) early.clear(at);
  }

  const params = (workspace: string | null = state.page) => (workspace ? { workspace } : {});
  const instructionKey = (workspace: string | null, id: string) => `${workspace ?? ''}\n${id}`;

  function dirty(): boolean {
    return Boolean(state.instruction && state.draft !== state.instruction.text);
  }

  function rememberDraft(refusal?: string | null): void {
    const file = state.instruction;
    if (!file) return;
    const key = instructionKey(state.instructionPage, file.id);
    if (state.draft === file.text && !state.disk) instructionDrafts.delete(key);
    else {
      instructionDrafts.set(key, {
        workspace: state.instructionPage,
        id: file.id,
        text: file.text,
        revision: file.revision,
        draft: state.draft,
        refusal: refusal ?? instructionDrafts.get(key)?.refusal ?? null,
      });
    }
  }

  function heldRefusal(): string | null {
    for (const held of instructionDrafts.values()) {
      if (held.workspace === state.page && held.refusal) return held.refusal;
    }
    return null;
  }

  function apply(row: SettingRow): void {
    if (!state.list) return;
    const index = state.list.settings.findIndex((item) => item.key === row.key);
    if (index >= 0) state.list.settings[index] = row;
  }

  async function load(): Promise<void> {
    if (!client) return;
    const ask = ++asked;
    pending += 1;
    state.loading = true;
    try {
      const list = await client.request('settings.list', params());
      if (ask !== asked) return;
      state.list = list;
      if (refuseHold === 0) state.error = null;
      await loadFrames();
    } catch (error) {
      if (ask === asked) state.error = (error as Error).message;
    } finally {
      pending -= 1;
      if (pending === 0) state.loading = false;
    }
  }

  async function loadFrames(): Promise<void> {
    if (!client) return;
    const workspace = state.page ?? undefined;
    try {
      const kinds = await client.request('kinds.list', workspace ? { workspace } : {});
      state.defaults = kinds.defaults;
      state.kinds = kinds.kinds.map((kind) => ({
        id: kind.name,
        label: kind.name,
        layer: layerWord(kind.layer ?? 'built-in'),
        group: 'Types',
      }));
    } catch {
      state.kinds = [];
    }
    try {
      const presets = await client.request('presets.list', workspace ? { workspace } : {});
      state.presets = presets.presets.map((preset) => ({
        id: preset.name,
        label: `/${preset.name}`,
        layer: layerWord(preset.layer ?? 'built-in'),
        group: 'Presets',
      }));
    } catch {
      state.presets = [];
    }
    try {
      const files = await client.request('instructions.list', workspace ? { workspace } : {});
      state.instructions = files.files.map((file) => ({
        id: file.id,
        label: file.label,
        layer: file.note ?? '',
        group: file.group,
      }));
      pickFrame();
    } catch (error) {
      state.error = (error as Error).message;
    }
    if (state.category === 'instructions') await showInstruction();
    else {
      pickFrame();
      await loadShow();
    }
  }

  async function showInstruction(): Promise<void> {
    if (!client || !state.selected) {
      if (!dirty()) {
        state.instruction = null;
        state.instructionPage = null;
        state.draft = '';
        state.disk = null;
      }
      return;
    }
    const workspace = state.page;
    const id = state.selected;
    try {
      const shown = await client.request('instructions.show', {
        ...params(workspace),
        id,
      });
      if (state.selected !== shown.id || state.page !== workspace) return;
      const held = instructionDrafts.get(instructionKey(workspace, id));
      const same =
        state.instruction?.id === shown.id && state.instructionPage === workspace && dirty();
      if (same || held) {
        const base = same
          ? {
              text: state.instruction!.text,
              revision: state.instruction!.revision,
              draft: state.draft,
            }
          : held!;
        state.instruction = {
          ...shown,
          text: base.text,
          revision: base.revision,
        };
        state.instructionPage = workspace;
        state.draft = base.draft;
        state.disk =
          shown.revision !== base.revision || shown.text !== base.text
            ? { text: shown.text, revision: shown.revision }
            : null;
        rememberDraft();
        if (showFailed) state.error = heldRefusal();
        showFailed = false;
        return;
      }
      state.instruction = shown;
      state.instructionPage = workspace;
      state.draft = shown.text;
      state.disk = null;
      if (showFailed) state.error = heldRefusal();
      showFailed = false;
    } catch (error) {
      showFailed = true;
      state.error = (error as Error).message;
    }
  }

  function layerWord(layer: string): string {
    if (layer === 'built-in') return 'Built-in';
    if (layer === 'user') return 'Global';
    if (layer === 'workspace') return state.page ?? 'Workspace';
    return layer;
  }

  function layer(): 'user' | 'workspace' {
    return state.page ? 'workspace' : 'user';
  }

  function draftKey(
    page = state.page,
    category = state.category,
    name = state.selected,
  ): string | null {
    if (!name || name === 'default') return null;
    if (category !== 'agents' && category !== 'presets') return null;
    return `${page ?? ''}|${category}|${name}`;
  }

  function shownName(): string | null {
    if (state.category === 'agents') {
      return state.kind?.kind?.name ?? state.kind?.chain[0]?.name ?? null;
    }
    if (state.category === 'presets') {
      return state.preset?.preset?.name ?? state.preset?.chain[0]?.name ?? null;
    }
    return null;
  }

  function currentFile() {
    if (state.category === 'agents') return state.kind?.file ?? null;
    if (state.category === 'presets') return state.preset?.file ?? null;
    return null;
  }

  function inheritedText(): string {
    if (state.category === 'presets') return state.preset?.preset?.text ?? '';
    return state.kind?.kind?.contract ?? '';
  }

  function displayBody(): string {
    const file = currentFile();
    if (file?.body) return file.body;
    return inheritedText();
  }

  function shownMatches(): boolean {
    return Boolean(state.selected && shownName() === state.selected && shownPage === state.page);
  }

  function clearShown(): void {
    state.kind = null;
    state.preset = null;
    shownPage = undefined;
    state.definitionDraft = null;
    state.preview = '';
    state.problems = [];
    state.warnings = [];
  }

  function draftDirty(draft: DefinitionDraft): boolean {
    return draft.dirtyBody || draft.dirtyRaw || draft.dirtyFields;
  }

  function sameFields(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
    return JSON.stringify(a) === JSON.stringify(b);
  }

  function ensureDraft(): DefinitionDraft | null {
    const id = draftKey();
    if (!id) {
      state.definitionDraft = null;
      return null;
    }
    let draft = drafts.get(id);
    if (!draft) {
      if (!shownMatches()) {
        state.definitionDraft = null;
        return null;
      }
      const file = currentFile();
      const shown = state.category === 'presets' ? state.preset : state.kind;
      const fileBody = file?.body ?? '';
      draft = {
        fields: { ...file?.fields },
        body: fileBody || inheritedText(),
        raw: shown?.raw ?? '',
        extends: file?.extends ?? null,
        fileBody,
        dirtyBody: false,
        dirtyRaw: false,
        dirtyFields: false,
      };
      drafts.set(id, draft);
    }
    state.definitionDraft = draft;
    return draft;
  }

  function syncDraft(): void {
    const id = draftKey();
    if (!id) {
      state.definitionDraft = null;
      return;
    }
    if (!shownMatches()) {
      state.definitionDraft = drafts.get(id) ?? null;
      return;
    }
    const existing = drafts.get(id);
    if (existing && draftDirty(existing)) {
      if (existing.parked) {
        if (!editableNow()) {
          state.definitionDraft = null;
          return;
        }
        rebase(existing, existing.parked, currentShown()!);
        delete existing.parked;
      }
      state.definitionDraft = existing;
      return;
    }
    drafts.delete(id);
    ensureDraft();
  }

  function enqueue(work: () => Promise<void>): Promise<void> {
    const run = queued.then(work, work);
    queued = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  function currentShown(): KindShow | PresetShow | null {
    return state.category === 'presets' ? state.preset : state.kind;
  }

  function adopt(shown: KindShow | PresetShow): void {
    if (state.category === 'presets') state.preset = shown as PresetShow;
    else state.kind = shown as KindShow;
    shownPage = state.page;
    state.warnings = shown.warnings ?? [];
    state.preview = shown.raw ?? '';
    state.problems = [];
    syncDraft();
  }

  async function loadShow(): Promise<void> {
    if (!client) return;
    const ask = ++shownAsk;
    const selected = state.selected;
    const category = state.category;
    const page = state.page;
    const workspace = page ?? undefined;
    const params = {
      ...(workspace ? { workspace } : {}),
      name: selected ?? '',
    };
    try {
      if (category === 'agents' && selected && selected !== 'default') {
        const shown = await client.request('kinds.show', params);
        if (ask !== shownAsk || state.selected !== selected || state.category !== category) return;
        if (state.page !== page) return;
        adopt(shown);
      } else if (category === 'presets' && selected) {
        const shown = await client.request('presets.show', params);
        if (ask !== shownAsk || state.selected !== selected || state.category !== category) return;
        if (state.page !== page) return;
        adopt(shown);
      } else {
        state.problems = [];
        state.warnings = [];
        state.preview = '';
        state.definitionDraft = null;
      }
    } catch (error) {
      if (ask === shownAsk) state.error = (error as Error).message;
    }
  }

  function pickFrame(): void {
    if (state.category === 'agents') {
      if (!state.selected) state.selected = 'default';
      return;
    }
    if (state.category === 'presets') {
      if (!state.presets.some((item) => item.id === state.selected)) {
        state.selected = state.presets[0]?.id ?? null;
      }
      return;
    }
    if (state.category === 'instructions') {
      if (state.instructions.some((item) => item.id === state.selected)) return;
      if (state.selected && dirty() && state.instructionPage === state.page) return;
      state.selected = state.instructions[0]?.id ?? null;
    }
  }

  // The slider follows a share on its way.
  function roomShown(room: NonNullable<SettingRow['room']>, value: unknown) {
    const choice = room.choices.find((one) => `${one.percent}%` === value);
    if (!choice) return room;
    return { ...room, position: choice.percent, current: { ...choice, note: null } };
  }

  function shown(row: SettingRow): ShownRow {
    const value = earlyValue(state.early, subject(row.key));
    // A fixed or growing list shows its own cells, and is sent only what changed.
    if (value === undefined || row.control === 'records') return row;
    return {
      ...row,
      value,
      typed: typeof value === 'string' ? value : null,
      ...(row.room
        ? { room: { ...roomShown(row.room, value), custom: value !== row.inherited } }
        : {}),
      pending: true,
    };
  }

  function rows(): ShownRow[] {
    const server = (state.list?.settings ?? []).map(shown);
    if (state.page) return server.filter((row) => row.category !== 'interface');
    return [...interfaceRows(device), ...server.filter((row) => row.category !== 'interface')];
  }

  function categories(): Page['categories'] {
    const listed = state.list?.categories ?? [];
    return listed.filter((category) => (state.page ? category.workspace : category.global));
  }

  function broken(): { file: File; line: number | null } | null {
    const list = state.list;
    if (!list) return null;
    if (list.file.broken) return { file: list.file, line: list.file.broken.line };
    if (list.global?.broken) return { file: list.global, line: list.global.broken.line };
    return null;
  }

  function locked(): boolean {
    return broken() !== null || state.list?.writable === false;
  }

  async function refused(error: unknown, pageSent: string | null): Promise<void> {
    const reason = (error as Error).message;
    const token = ++epoch;
    if (state.page !== pageSent) {
      await load();
      return;
    }
    state.message = '';
    state.undo = null;
    state.error = reason;
    refuseHold += 1;
    try {
      await load();
      if (token === epoch && state.page === pageSent) state.error = reason;
    } finally {
      refuseHold -= 1;
    }
  }

  // `null` is a change that wrote nothing, so Undo stays; an older server sends no token.
  function offerUndo(
    token: string | null | undefined,
    pageSent: string | null,
    category: SettingCategory,
    name: string,
    moved: { was: string | null; now: string | null; names?: string[] } = { was: name, now: name },
  ): DefinitionUndo | null {
    if (token === null || state.page !== pageSent) return null;
    state.undo = token ?? null;
    if (!token) return null;
    const record = {
      workspace: pageSent,
      category,
      names: moved.names ?? [name],
      was: moved.was,
      now: moved.now,
    };
    definitionUndos.set(token, record);
    return record;
  }

  function replaced(token: string): boolean {
    if (state.undo === token) return false;
    if (state.undo) {
      state.message = 'Nothing undone: a newer change was saved first. Undo now takes it back.';
    }
    return true;
  }

  function refuseUnsaved(refusal: string, name: string): void {
    state.message = '';
    state.error = `${refusal}: ${name} has a change that is not saved. Fix or save it first.`;
  }

  function snapshot(draft: DefinitionDraft): DraftBase {
    return { fields: { ...draft.fields }, extends: draft.extends };
  }

  // What was typed since `before` goes on top of the file as it now is.
  function rebase(draft: DefinitionDraft, before: DraftBase, shown: KindShow | PresetShow): void {
    const fields: Record<string, unknown> = { ...shown.file?.fields };
    for (const key of Object.keys({ ...before.fields, ...draft.fields })) {
      if (JSON.stringify(draft.fields[key]) === JSON.stringify(before.fields[key])) continue;
      if (key in draft.fields) fields[key] = draft.fields[key];
      else delete fields[key];
    }
    draft.fields = fields;
    if (draft.extends === before.extends) draft.extends = shown.file?.extends ?? null;
    draft.fileBody = shown.file?.body ?? '';
    const inherited = 'preset' in shown ? shown.preset?.text : shown.kind?.contract;
    if (!draft.dirtyBody) draft.body = draft.fileBody || (inherited ?? '');
    if (!draft.dirtyRaw) draft.raw = shown.raw ?? '';
  }

  // Null when the definition is gone, or cannot be read.
  async function showOf(
    record: DefinitionUndo,
    name: string,
  ): Promise<KindShow | PresetShow | null> {
    const method = record.category === 'presets' ? 'presets.show' : 'kinds.show';
    try {
      return await client!.request(method, { ...params(record.workspace), name });
    } catch {
      return null;
    }
  }

  async function undoDefinition(token: string): Promise<void> {
    const record = definitionUndos.get(token);
    if (!client || !record || replaced(token) || locked()) return;
    const held = record.names.flatMap((name) => {
      const id = draftKey(record.workspace, record.category, name);
      return id ? [{ name, id }] : [];
    });
    const unsaved = held.find(({ id }) => {
      const draft = drafts.get(id);
      return draft && draftDirty(draft);
    });
    if (unsaved) {
      refuseUnsaved('Nothing undone', unsaved.name);
      return;
    }
    const before = new Map<string, DraftBase>();
    for (const { id } of held) {
      const draft = drafts.get(id);
      if (draft) before.set(id, snapshot(draft));
    }
    const method = record.category === 'presets' ? 'presets.undo' : 'kinds.undo';
    try {
      await client.request(method, { ...params(record.workspace), token });
    } catch (error) {
      await refused(error, record.workspace);
      return;
    }
    definitionUndos.delete(token);
    const { was, now } = record;
    const backTo = (name: string) =>
      name === now && was && record.names.includes(was) ? was : name;
    const shows = new Map<string, KindShow | PresetShow | null>();
    for (const name of new Set([...record.names.map(backTo), was])) {
      if (name && name !== 'default') shows.set(name, await showOf(record, name));
    }
    // No request from here to the restored page: a key typed in between would read the undone file.
    let parked = false;
    for (const { name, id } of held) {
      const draft = drafts.get(id);
      if (!draft) continue;
      const target = backTo(name);
      const targetId = draftKey(record.workspace, record.category, target)!;
      if (target !== name) {
        drafts.delete(id);
        draft.name = target;
        drafts.set(targetId, draft);
      }
      const shown = shows.get(target);
      const base = before.get(id) ?? snapshot(draft);
      if (shown && ownFile(shown, record.workspace)) {
        rebase(draft, base, shown);
        continue;
      }
      draft.parked = base;
      if (draftDirty(draft)) parked = true;
      else drafts.delete(targetId);
    }
    epoch += 1;
    if (state.undo === token) state.undo = null;
    state.message = parked
      ? `Undone. What you typed is kept for when you ${was === now ? 'customize it' : 'make it'} again.`
      : 'Undone.';
    state.error = null;
    if (state.page === record.workspace && state.category === record.category) {
      if (state.selected === now) state.selected = was;
      state.definitionDraft = null;
      state.showDiff = false;
      // An older answer still on its way must not replace the restored file.
      shownAsk += 1;
      const shown = state.selected ? shows.get(state.selected) : null;
      if (shown) adopt(shown);
    }
    await load();
  }

  function originalIsGlobal(): boolean {
    const shown = state.category === 'presets' ? state.preset : state.kind;
    return shown?.originalLayer === 'user';
  }

  // One row's changes go in order; the value shows at once, the rest once the server confirms.
  async function write(
    key: string,
    value: unknown,
    request: () => Promise<MethodResult<'settings.set'>>,
  ): Promise<boolean> {
    const pageSent = state.page;
    const at = subject(key);
    const used = client!;
    const held = () => {
      const row = state.list?.settings.find((item) => item.key === key);
      return { value: JSON.stringify(row?.value), typed: row?.typed };
    };
    const before = held();
    // Neither what was sent nor anything else new: it was not saved.
    const unsaved = (): boolean => {
      const now = held();
      if (state.page !== pageSent) return false;
      if (now.value === JSON.stringify(value) || (value !== null && now.typed === value)) {
        return false;
      }
      return now.value === before.value && now.typed === before.typed;
    };
    state.message = 'Saving…';
    const saving = early.sendOrSay(
      at,
      { type: 'value', value },
      async () => {
        try {
          const result = await request();
          if (state.page === pageSent) apply(result.setting);
          return result;
        } catch (error) {
          if (unanswered(error)) reread(used, error);
          throw error;
        }
      },
      unsaved,
      undefined,
      LOST.setting,
    );
    const settled = saving.catch(() => undefined);
    sending.add(settled);
    try {
      const sent = await saving;
      if (sent.lost) {
        if (state.page === pageSent) state.message = '';
        return true;
      }
      const { result } = sent;
      epoch += 1;
      state.undo = result.undo;
      state.message = result.message;
      state.error = result.setting.error;
      await load();
      return true;
    } catch (error) {
      await refused(error, pageSent);
      return false;
    } finally {
      sending.delete(settled);
    }
  }

  async function change(key: string, value: unknown): Promise<boolean> {
    if (locked() && !isInterfaceKey(key)) return false;
    if (isInterfaceKey(key)) {
      const previous = interfaceValue(device, key);
      const token = `device:${key}:${++undoSeq}`;
      undos.set(token, { key, value: previous });
      setInterface(device, key, value === true);
      state.undo = token;
      state.message = 'Saved on this device.';
      return true;
    }
    const current = client;
    if (!current) return false;
    const sent = { ...params(), key, value };
    return write(key, value, () => current.request('settings.set', sent));
  }

  async function reset(key: string): Promise<void> {
    if (isInterfaceKey(key)) {
      const row = interfaceRows(device).find((item) => item.key === key);
      await change(key, row?.default === true);
      return;
    }
    const current = client;
    if (!current || locked()) return;
    const sent = { ...params(), key };
    const inherited = state.list?.settings.find((row) => row.key === key)?.inherited;
    await write(key, inherited, () => current.request('settings.reset', sent));
  }

  async function undo(offered?: string | null): Promise<void> {
    const token = offered ?? state.undo;
    if (!token) return;
    if (definitionUndos.has(token)) {
      await flushDraft();
      await enqueue(() => undoDefinition(token));
      return;
    }
    // A save still on its way replaces the Undo once it lands.
    await Promise.all([queued, ...sending]);
    if (replaced(token)) return;
    const local = undos.get(token);
    if (local) {
      setInterface(device, local.key, local.value);
      undos.delete(token);
      state.undo = null;
      state.message = 'Undone.';
      return;
    }
    const instruction = instructionUndos.get(token);
    if (instruction && client) {
      try {
        await client.request('instructions.save', {
          ...params(instruction.workspace),
          id: instruction.id,
          text: instruction.text,
          revision: instruction.revision,
        });
        instructionUndos.delete(token);
        state.undo = null;
        state.message = 'Undone.';
        if (state.page === instruction.workspace) {
          if (state.category === 'instructions') state.selected = instruction.id;
          await loadFrames();
        }
      } catch (error) {
        state.error = (error as Error).message;
      }
      return;
    }
    if (!client) return;
    const pageSent = state.page;
    forgetRefusals();
    try {
      const result = await client.request('settings.undo', { ...params(), token });
      apply(result.setting);
      epoch += 1;
      state.undo = result.undo;
      state.message = result.message;
      state.error = result.setting.error;
      await load();
    } catch (error) {
      await refused(error, pageSent);
    }
  }

  async function openPath(path: string, line?: number): Promise<void> {
    if (!openFile) {
      state.message = path;
      return;
    }
    try {
      await openFile(path, line);
      state.error = null;
    } catch (error) {
      state.error = (error as Error).message;
    }
  }

  async function saveInstruction(): Promise<boolean> {
    let release!: () => void;
    const previous = saveLock;
    saveLock = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      return await writeInstruction();
    } finally {
      release();
    }
  }

  async function writeInstruction(): Promise<boolean> {
    const file = state.instruction;
    if (!client || !file || !file.editable || locked()) {
      if (dirty()) {
        state.error = locked()
          ? 'The settings file is broken, so the draft cannot be saved.'
          : 'The draft could not be saved.';
        rememberDraft(state.error);
      }
      return !dirty();
    }
    if (state.disk) return false;
    if (state.draft === file.text) return true;
    const sent = state.draft;
    const previous = file.text;
    const workspace = state.instructionPage;
    try {
      const saved = await client.request('instructions.save', {
        ...params(workspace),
        id: file.id,
        text: sent,
        revision: file.revision,
      });
      if (state.instruction?.id === file.id && state.instructionPage === workspace) {
        state.instruction = { ...file, ...saved, text: sent, revision: saved.revision };
        if (state.draft === sent) state.disk = null;
      }
      instructionDrafts.delete(instructionKey(workspace, file.id));
      epoch += 1;
      state.undo = `instruction:${file.id}:${++undoSeq}`;
      instructionUndos.set(state.undo, {
        workspace,
        id: file.id,
        text: previous,
        revision: saved.revision,
      });
      state.message = `Saved to ${saved.path}.`;
      state.error = null;
      if (state.page === workspace) await loadFrames();
      if (state.draft !== sent && state.instruction?.id === file.id) return writeInstruction();
      return true;
    } catch (error) {
      state.message = '';
      state.error = (error as Error).message;
      rememberDraft(state.error);
      await showInstruction();
      return false;
    }
  }

  async function leaveInstruction(): Promise<boolean> {
    if (state.category !== 'instructions') return true;
    rememberDraft();
    return saveInstruction();
  }

  async function flushDraft(): Promise<void> {
    const draft = state.definitionDraft;
    const category = state.category;
    const name = shownName();
    const page = state.page;
    if (!draft || !name || state.selected !== name || !editableNow()) return;
    const shown = category === 'presets' ? state.preset : state.kind;
    if (shown?.valid === false) {
      if (draft.dirtyRaw) await saveRawNow(draft.raw, name, category, page);
      return;
    }
    if (draft.dirtyBody || draft.dirtyFields) {
      await enqueue(() => saveFromDraft(name, category, page, draft));
    }
  }

  function editableNow(): boolean {
    if (locked() || !shownMatches()) return false;
    const shown = state.category === 'presets' ? state.preset : state.kind;
    if (!shown) return false;
    return ownFile(shown, state.page);
  }

  function ownFile(shown: KindShow | PresetShow, page: string | null): boolean {
    const top = shown.chain[0];
    return Boolean(top?.path) && top?.layer === (page ? 'workspace' : 'user');
  }

  return {
    state,
    attach(next) {
      client = next;
      for (const done of attached) done();
      attached.clear();
      next.on('settings.changed', (event) => {
        if (!state.open) return;
        if ((event.workspace ?? null) !== state.page && event.workspace !== null) return;
        void load();
      });
      next.on('instructions.changed', (event) => {
        if (!state.open) return;
        if ((event.workspace ?? null) !== state.page) return;
        void loadFrames();
      });
      next.on('harness.login', () => {
        if (state.open) void load();
      });
      next.on('harnesses.changed', () => {
        if (state.open) void load();
      });
    },
    async show(page) {
      state.open = true;
      if (page !== undefined && page !== state.page) {
        state.page = page;
        clearShown();
      } else if (page !== undefined) state.page = page;
      state.query = '';
      state.message = '';
      state.undo = null;
      forgetRefusals();
      state.error = heldRefusal();
      epoch += 1;
      await load();
      state.error = heldRefusal() ?? state.error;
      const shown = categories();
      if (!shown.some((category) => category.id === state.category)) {
        state.category = shown[0]?.id ?? 'general';
      }
    },
    async hide() {
      rememberDraft();
      await flushDraft();
      if (state.category === 'instructions') {
        const saved = await saveInstruction();
        if (!saved && dirty()) {
          if (!state.error) {
            state.error = locked()
              ? 'The settings file is broken, so the draft cannot be saved.'
              : 'The draft could not be saved.';
          }
          rememberDraft(state.error);
        }
      }
      state.open = false;
      state.query = '';
      state.revealed = {};
    },
    async toggle() {
      if (state.open) await this.hide();
      else await this.show();
    },
    load,
    async setPage(page) {
      if (!(await leaveInstruction())) return;
      rememberDraft();
      await flushDraft();
      state.page = page;
      state.query = '';
      state.selected = null;
      state.instruction = null;
      state.instructionPage = null;
      state.draft = '';
      state.disk = null;
      state.undo = null;
      state.message = '';
      state.error = null;
      forgetRefusals();
      clearShown();
      epoch += 1;
      await load();
      const shown = categories();
      if (!shown.some((category) => category.id === state.category)) {
        state.category = shown[0]?.id ?? 'general';
      }
    },
    async setCategory(category) {
      if (category === state.category) {
        state.query = '';
        return;
      }
      if (state.category === 'instructions' && !(await leaveInstruction())) return;
      await flushDraft();
      forgetRefusals();
      state.category = category;
      state.query = '';
      state.selected = category === 'agents' ? 'default' : null;
      state.showDiff = false;
      state.definitionDraft = null;
      pickFrame();
      if (category === 'instructions') await showInstruction();
      else void loadShow();
    },
    setQuery(query) {
      state.query = query;
    },
    change,
    reset,
    undo,
    refusal: (key) => state.early[subject(key)]?.refused,
    clearRefusal: (key) => early.clear(subject(key)),
    async reveal(id) {
      if (!client) return;
      try {
        const result = await client.request('keys.reveal', { id });
        if (result.value !== null) state.revealed[id] = result.value;
        state.error = null;
      } catch (error) {
        state.error = (error as Error).message;
      }
    },
    hideKey(id) {
      delete state.revealed[id];
    },
    async saveKey(id, value) {
      if (!client || locked()) return false;
      const pageSent = state.page;
      try {
        await client.request('keys.set', { id, value });
        delete state.revealed[id];
        epoch += 1;
        state.undo = null;
        state.message = value ? 'Saved to the keys file.' : 'Key removed.';
        state.error = null;
        await load();
        return true;
      } catch (error) {
        await refused(error, pageSent);
        return false;
      }
    },
    async login(harness, action) {
      if (!client) return;
      try {
        await client.request(action === 'cancel' ? 'harness.loginCancel' : 'harness.login', {
          harness: harness as 'grok-build',
        });
        state.error = null;
        await load();
      } catch (error) {
        state.error = (error as Error).message;
      }
    },
    async openFile(line) {
      const file = broken()?.file ?? state.list?.file;
      if (!file) return;
      await openPath(file.path, line ?? undefined);
    },
    setDraft(text) {
      state.draft = text;
      rememberDraft();
    },
    saveInstruction,
    async keepMine() {
      if (!state.instruction || !state.disk) return;
      state.instruction = { ...state.instruction, revision: state.disk.revision };
      state.disk = null;
      rememberDraft();
      await saveInstruction();
    },
    takeFile() {
      if (!state.disk || !state.instruction) return;
      state.instruction = {
        ...state.instruction,
        text: state.disk.text,
        revision: state.disk.revision,
      };
      state.draft = state.disk.text;
      state.disk = null;
      state.error = null;
      rememberDraft();
    },
    async discardDraft() {
      const file = state.instruction;
      if (!file) return;
      instructionDrafts.delete(instructionKey(state.instructionPage, file.id));
      state.error = null;
      state.disk = null;
      if (state.instructions.some((item) => item.id === file.id)) {
        state.selected = file.id;
        state.instruction = null;
        state.draft = '';
        await showInstruction();
        return;
      }
      state.instruction = null;
      state.instructionPage = null;
      state.draft = '';
      state.selected = null;
      pickFrame();
      await showInstruction();
    },
    async renameInstruction(name) {
      const file = state.instruction;
      if (!client || !file || state.page || locked()) return;
      const trimmed = name.trim().replace(/\.md$/i, '');
      if (!trimmed || trimmed === file.label) return;
      if (!(await saveInstruction())) return;
      try {
        const saved = await client.request('instructions.rename', {
          id: file.id,
          to: `rules/${trimmed}.md`,
        });
        state.undo = null;
        instructionDrafts.delete(instructionKey(null, file.id));
        state.selected = saved.id;
        state.message = `Renamed to ${saved.path}.`;
        state.error = null;
        await loadFrames();
      } catch (error) {
        state.error = (error as Error).message;
      }
    },
    async deleteInstruction() {
      const file = state.instruction;
      if (!client || !file || state.page || locked()) return;
      const text = state.draft;
      try {
        await client.request('instructions.delete', { id: file.id });
        const gone = await client.request('instructions.show', { id: file.id });
        instructionDrafts.delete(instructionKey(null, file.id));
        state.undo = `instruction:${file.id}:${++undoSeq}`;
        instructionUndos.set(state.undo, {
          workspace: null,
          id: file.id,
          text,
          revision: gone.revision,
          recreate: true,
        });
        state.selected = null;
        state.instruction = null;
        state.instructionPage = null;
        state.draft = '';
        state.disk = null;
        state.message = `${file.label} is deleted.`;
        state.error = null;
        await loadFrames();
      } catch (error) {
        state.error = (error as Error).message;
      }
    },
    async newRule() {
      if (!client || state.page || locked()) return;
      if (!(await leaveInstruction())) return;
      const taken = new Set(state.instructions.map((item) => item.id));
      let name = 'new-rule';
      let n = 2;
      while (taken.has(`rules/${name}.md`)) name = `new-rule-${n++}`;
      try {
        const saved = await client.request('instructions.save', {
          id: `rules/${name}.md`,
          text: '',
        });
        state.undo = null;
        state.selected = saved.id;
        state.message = `Saved to ${saved.path}.`;
        state.error = null;
        await loadFrames();
      } catch (error) {
        state.error = (error as Error).message;
      }
    },
    async openInstruction() {
      const path = state.instruction?.path;
      if (!path) return;
      await openPath(path);
    },
    rows,
    categories,
    broken,
    locked,
    frame: () => !state.query.trim() && EDITORS.includes(state.category),
    async select(id) {
      if (state.category === 'instructions') {
        if (id !== state.selected && !(await leaveInstruction())) return;
        state.selected = id;
        await showInstruction();
        return;
      }
      await flushDraft();
      state.selected = id;
      state.showDiff = false;
      const key = draftKey();
      state.definitionDraft = key ? (drafts.get(key) ?? null) : null;
      await loadShow();
    },
    async customize() {
      if (!client || locked() || !state.selected || state.selected === 'default') return;
      await flushDraft();
      const method = state.category === 'presets' ? 'presets.customize' : 'kinds.customize';
      const pageSent = state.page;
      const category = state.category;
      const name = state.selected;
      try {
        const saved = await client.request(method, { ...params(), name, layer: layer() });
        epoch += 1;
        offerUndo(saved.undo, pageSent, category, name);
        state.message = 'Your version is ready.';
        state.error = null;
        await load();
      } catch (error) {
        await refused(error, pageSent);
      }
    },
    async create() {
      if (!client || locked()) return;
      await flushDraft();
      const family = state.category === 'presets' ? 'presets' : 'kinds';
      const taken = new Set(
        (family === 'presets' ? state.presets : state.kinds).map((item) => item.id),
      );
      let name = family === 'presets' ? 'new-preset' : 'new-type';
      let n = 2;
      while (taken.has(name)) name = `${family === 'presets' ? 'new-preset' : 'new-type'}-${n++}`;
      const abbr = name
        .replace(/[^a-z0-9]/g, '')
        .slice(0, 4)
        .padEnd(2, 'x');
      const pageSent = state.page;
      const category = state.category;
      const was = state.selected;
      try {
        let saved;
        if (family === 'presets') {
          saved = await client.request('presets.save', {
            ...params(),
            layer: layer(),
            name,
            fields: { kind: 'implement' },
            body: '',
          });
        } else {
          saved = await client.request('kinds.save', {
            ...params(),
            layer: layer(),
            name,
            extends: 'review',
            fields: { abbr },
            body: '',
          });
        }
        state.selected = name;
        epoch += 1;
        offerUndo(saved.undo, pageSent, category, name, { was, now: name });
        state.message = 'Saved.';
        state.error = null;
        await load();
      } catch (error) {
        await refused(error, pageSent);
      }
    },
    async remove() {
      if (!client || locked() || !state.selected || state.selected === 'default') return;
      await flushDraft();
      const method = state.category === 'presets' ? 'presets.delete' : 'kinds.delete';
      const pageSent = state.page;
      const category = state.category;
      try {
        const name = state.selected;
        const removed = await client.request(method, { ...params(), name });
        const id = draftKey();
        if (id) drafts.delete(id);
        epoch += 1;
        state.message = 'Removed.';
        state.error = null;
        const undone = offerUndo(removed.undo, pageSent, category, name);
        await load();
        const listed = state.category === 'presets' ? state.presets : state.kinds;
        if (!listed.some((item) => item.id === name)) {
          state.selected = state.category === 'agents' ? 'default' : (listed[0]?.id ?? null);
        }
        if (undone) undone.now = state.selected;
        await loadShow();
      } catch (error) {
        await refused(error, pageSent);
      }
    },
    saveKind(fields, body, extendsName) {
      const draft = ensureDraft();
      if (draft) {
        draft.fields = { ...fields };
        draft.body = body;
        draft.dirtyFields = true;
        draft.dirtyBody = body !== displayBody();
        if (extendsName !== undefined) draft.extends = extendsName;
      }
      return enqueue(() => saveKindNow(fields, body, extendsName));
    },
    savePreset(fields, body, extendsName) {
      const draft = ensureDraft();
      if (draft) {
        draft.fields = { ...fields };
        draft.body = body;
        draft.dirtyFields = true;
        draft.dirtyBody = body !== displayBody();
        if (extendsName !== undefined) draft.extends = extendsName;
      }
      return enqueue(() => savePresetNow(fields, body, extendsName));
    },
    saveRaw(raw) {
      return enqueue(() => saveRawNow(raw));
    },
    async original(choice) {
      if (!client || locked() || !state.selected) return;
      await flushDraft();
      const method = state.category === 'presets' ? 'presets.original' : 'kinds.original';
      const pageSent = state.page;
      const category = state.category;
      const name = state.selected;
      const taken = originalIsGlobal() ? 'Back to the Global text.' : 'Back to the text of Rucher.';
      // Queued, so that a save typed meanwhile waits for the answer.
      await enqueue(async () => {
        const id = draftKey(pageSent, category, name);
        const held = id ? drafts.get(id) : undefined;
        if (choice === 'take' && held && draftDirty(held)) {
          refuseUnsaved('Nothing taken', name);
          return;
        }
        const before = held && snapshot(held);
        try {
          const shown = await client!.request(method, { ...params(pageSent), name, choice });
          const draft = id ? drafts.get(id) : undefined;
          if (choice === 'take' && id && draft) {
            rebase(draft, before ?? snapshot(draft), shown);
          }
          epoch += 1;
          offerUndo(shown.undo, pageSent, category, name);
          state.message = choice === 'keep' ? 'Your text is kept.' : taken;
          state.error = null;
          state.showDiff = false;
          await load();
        } catch (error) {
          await refused(error, pageSent);
        }
      });
    },
    originalIsGlobal,
    toggleDiff() {
      state.showDiff = !state.showDiff;
    },
    async openDefinition() {
      const path =
        (state.category === 'presets' ? state.preset?.path : state.kind?.path) ??
        state.list?.file.path;
      if (!path) return;
      await openPath(path);
    },
    editable: editableNow,
    shownReady: shownMatches,
    layer,
    async setField(key, value) {
      const draft = ensureDraft();
      if (!draft) return;
      if (value === undefined || value === '') delete draft.fields[key];
      else draft.fields[key] = value;
      draft.dirtyFields = true;
      await saveTyped(draft);
    },
    async resetField(key) {
      await this.setField(key, undefined);
    },
    async setBody(body) {
      await setBodyNow(body);
    },
    async resetBody() {
      await this.setBody('');
    },
    noteBody(body) {
      const draft = ensureDraft();
      if (!draft) return;
      draft.body = body;
      draft.dirtyBody = body !== displayBody();
    },
    noteRaw(raw) {
      const draft = ensureDraft();
      if (!draft) return;
      draft.raw = raw;
      const shown = state.category === 'presets' ? state.preset : state.kind;
      draft.dirtyRaw = raw !== (shown?.raw ?? '');
    },
    async rename(to) {
      if (!client || locked() || !state.selected || state.selected === 'default') return;
      await flushDraft();
      const method = state.category === 'presets' ? 'presets.rename' : 'kinds.rename';
      const pageSent = state.page;
      const from = state.selected;
      const category = state.category;
      try {
        const saved = await client.request(method, {
          ...params(),
          name: from,
          to,
          layer: layer(),
        });
        const id = draftKey(state.page, state.category, from);
        if (id) drafts.delete(id);
        state.selected = saved.name;
        epoch += 1;
        offerUndo(saved.undo, pageSent, category, saved.name, {
          was: from,
          now: saved.name,
          names: [from, saved.name],
        });
        state.message = 'Saved.';
        state.error = null;
        await load();
      } catch (error) {
        await refused(error, pageSent);
      }
    },
  };

  async function saveFromDraft(
    named: string | null,
    category: SettingCategory,
    page: string | null,
    draft: DefinitionDraft,
  ): Promise<void> {
    const name = draft.name ?? named;
    if (!name || draft.parked) return;
    if (category === 'presets')
      await savePresetNow(draft.fields, draft.body, draft.extends, name, page);
    else await saveKindNow(draft.fields, draft.body, draft.extends, name, page);
  }

  async function setBodyNow(body: string): Promise<void> {
    const draft = ensureDraft();
    if (!draft) return;
    draft.body = body;
    draft.dirtyBody = body !== displayBody();
    await saveTyped(draft);
  }

  // Bound to what was typed in: an Undo ahead in the queue can move the selection.
  function saveTyped(draft: DefinitionDraft): Promise<void> {
    const { selected, category, page } = state;
    return enqueue(() => saveFromDraft(selected, category, page, draft));
  }

  async function saveKindNow(
    fields: Record<string, unknown>,
    body: string,
    extendsName?: string | null,
    named?: string | null,
    pageSent = state.page,
  ): Promise<void> {
    const name = named ?? shownName();
    if (!client || locked() || !name || name === 'default') return;
    if (!named && state.selected !== name) return;
    const latest = named ? draftOf(pageSent, 'agents', name) : ensureDraft();
    const base = latest?.extends ?? extendsName;
    const sentBody = latest?.body ?? body;
    const sentFields = { ...(latest?.fields ?? fields) };
    const sentExtends = latest?.extends ?? extendsName ?? null;
    const draft = {
      layer: (pageSent ? 'workspace' : 'user') as 'user' | 'workspace',
      name,
      ...(typeof base === 'string' && base ? { extends: base } : {}),
      fields: sentFields,
      body: latest ? (latest.dirtyBody ? latest.body : latest.fileBody) : body,
    };
    try {
      const checked = await client.request('kinds.check', {
        ...(pageSent ? { workspace: pageSent } : {}),
        draft,
      });
      state.preview = checked.preview ?? '';
      state.problems = checked.problems.map((problem) => problem.message);
      if (checked.problems.length) {
        state.error = checked.problems[0]!.message;
        return;
      }
      const saved = await client.request('kinds.save', {
        ...draft,
        ...(pageSent ? { workspace: pageSent } : {}),
      });
      if (latest) {
        if (latest.body === sentBody) {
          latest.dirtyBody = false;
          latest.fileBody = draft.body;
        }
        if (sameFields(latest.fields, sentFields) && latest.extends === sentExtends) {
          latest.dirtyFields = false;
        }
      }
      epoch += 1;
      offerUndo(saved.undo, pageSent, 'agents', name);
      state.message = 'Saved.';
      state.error = null;
      await load();
    } catch (error) {
      await refused(error, pageSent);
    }
  }

  async function savePresetNow(
    fields: Record<string, unknown>,
    body: string,
    extendsName?: string | null,
    named?: string | null,
    pageSent = state.page,
  ): Promise<void> {
    const name = named ?? shownName();
    if (!client || locked() || !name) return;
    if (!named && state.selected !== name) return;
    const latest = named ? draftOf(pageSent, 'presets', name) : ensureDraft();
    const base = latest?.extends ?? extendsName;
    const sentBody = latest?.body ?? body;
    const sentFields = { ...(latest?.fields ?? fields) };
    const sentExtends = latest?.extends ?? extendsName ?? null;
    const draft = {
      layer: (pageSent ? 'workspace' : 'user') as 'user' | 'workspace',
      name,
      ...(typeof base === 'string' && base ? { extends: base } : {}),
      fields: sentFields,
      body: latest ? (latest.dirtyBody ? latest.body : latest.fileBody) : body,
    };
    try {
      const checked = await client.request('presets.check', {
        ...(pageSent ? { workspace: pageSent } : {}),
        draft,
      });
      state.preview = checked.preview ?? '';
      state.problems = checked.problems.map((problem) => problem.message);
      state.warnings = checked.warnings ?? [];
      if (checked.problems.length) {
        state.error = checked.problems[0]!.message;
        return;
      }
      const saved = await client.request('presets.save', {
        ...draft,
        ...(pageSent ? { workspace: pageSent } : {}),
      });
      if (latest) {
        if (latest.body === sentBody) {
          latest.dirtyBody = false;
          latest.fileBody = draft.body;
        }
        if (sameFields(latest.fields, sentFields) && latest.extends === sentExtends) {
          latest.dirtyFields = false;
        }
      }
      epoch += 1;
      offerUndo(saved.undo, pageSent, 'presets', name);
      state.message = 'Saved.';
      state.error = null;
      await load();
    } catch (error) {
      await refused(error, pageSent);
    }
  }

  function draftOf(
    page: string | null,
    category: SettingCategory,
    name: string,
  ): DefinitionDraft | null {
    const id = draftKey(page, category, name);
    return id ? (drafts.get(id) ?? null) : null;
  }

  async function saveRawNow(
    raw: string,
    named?: string | null,
    category = state.category,
    pageSent = state.page,
  ): Promise<void> {
    const name = named ?? shownName();
    if (!client || locked() || !name || name === 'default') return;
    if (!named && state.selected !== name) return;
    const method = category === 'presets' ? 'presets.save' : 'kinds.save';
    try {
      const saved = await client.request(method, {
        ...(pageSent ? { workspace: pageSent } : {}),
        layer: pageSent ? 'workspace' : 'user',
        name,
        fields: {},
        body: '',
        raw,
      });
      const draft = draftOf(pageSent, category, name);
      if (draft && draft.raw === raw) draft.dirtyRaw = false;
      epoch += 1;
      offerUndo(saved.undo, pageSent, category, name);
      state.message = 'Saved.';
      state.error = null;
      await load();
    } catch (error) {
      await refused(error, pageSent);
    }
  }
}
