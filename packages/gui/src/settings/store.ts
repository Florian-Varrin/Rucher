import { reactive } from 'vue';
import type { Client, MethodResult, SettingCategory, SettingRow } from '@rucher/protocol';
import {
  interfaceRows,
  interfaceValue,
  isInterfaceKey,
  setInterface,
  type Device,
  type InterfaceKey,
} from './interface.ts';

type Page = MethodResult<'settings.list'>;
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
}

interface InstructionUndo {
  workspace: string | null;
  id: string;
  text: string;
  revision: string;
  recreate?: boolean;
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
  undo(): Promise<void>;
  reveal(id: string): Promise<void>;
  hideKey(id: string): void;
  saveKey(id: string, value: string): Promise<boolean>;
  login(harness: string, action: 'login' | 'cancel'): Promise<void>;
  openFile(line?: number | null): Promise<void>;
  select(id: string): Promise<void>;
  setDraft(text: string): void;
  saveInstruction(): Promise<boolean>;
  keepMine(): Promise<void>;
  takeFile(): void;
  discardDraft(): Promise<void>;
  renameInstruction(name: string): Promise<void>;
  deleteInstruction(): Promise<void>;
  newRule(): Promise<void>;
  openInstruction(): Promise<void>;
  rows(): SettingRow[];
  categories(): Page['categories'];
  broken(): { file: File; line: number | null } | null;
  locked(): boolean;
  frame(): boolean;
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
  });
  let client: Client | undefined;
  let asked = 0;
  let pending = 0;
  let epoch = 0;
  const undos = new Map<string, { key: InterfaceKey; value: boolean }>();
  const instructionUndos = new Map<string, InstructionUndo>();
  const drafts = new Map<string, HeldDraft>();
  let undoSeq = 0;
  let saveLock = Promise.resolve();
  let heldReason: string | null = null;

  const params = (workspace: string | null = state.page) => (workspace ? { workspace } : {});
  const draftKey = (workspace: string | null, id: string) => `${workspace ?? ''}\n${id}`;

  function apply(row: SettingRow): void {
    if (!state.list) return;
    const index = state.list.settings.findIndex((item) => item.key === row.key);
    if (index >= 0) state.list.settings[index] = row;
  }

  function dirty(): boolean {
    return Boolean(state.instruction && state.draft !== state.instruction.text);
  }

  function rememberDraft(): void {
    const file = state.instruction;
    if (!file) return;
    const key = draftKey(state.instructionPage, file.id);
    if (state.draft === file.text && !state.disk) drafts.delete(key);
    else {
      drafts.set(key, {
        workspace: state.instructionPage,
        id: file.id,
        text: file.text,
        revision: file.revision,
        draft: state.draft,
      });
    }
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
      state.error = null;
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
      state.kinds = kinds.kinds.map((kind) => ({
        id: kind.name,
        label: kind.name,
        layer: kind.layer ?? 'built-in',
      }));
    } catch {
      state.kinds = [];
    }
    try {
      const presets = await client.request('presets.list', workspace ? { workspace } : {});
      state.presets = presets.presets.map((preset) => ({
        id: preset.name,
        label: preset.name,
        layer: preset.layer ?? 'built-in',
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
      const held = drafts.get(draftKey(workspace, id));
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
        return;
      }
      state.instruction = shown;
      state.instructionPage = workspace;
      state.draft = shown.text;
      state.disk = null;
    } catch (error) {
      state.error = (error as Error).message;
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

  function rows(): SettingRow[] {
    const server = state.list?.settings ?? [];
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

  async function refused(error: unknown): Promise<void> {
    const reason = (error as Error).message;
    const page = state.page;
    const token = ++epoch;
    state.message = '';
    state.undo = null;
    state.error = reason;
    await load();
    if (token === epoch && state.page === page) state.error = reason;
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
    if (!client) return false;
    try {
      const result = await client.request('settings.set', { ...params(), key, value });
      apply(result.setting);
      epoch += 1;
      state.undo = result.undo;
      state.message = result.message;
      state.error = result.setting.error;
      await load();
      return true;
    } catch (error) {
      await refused(error);
      return false;
    }
  }

  async function reset(key: string): Promise<void> {
    if (isInterfaceKey(key)) {
      const row = interfaceRows(device).find((item) => item.key === key);
      await change(key, row?.default === true);
      return;
    }
    if (!client || locked()) return;
    try {
      const result = await client.request('settings.reset', { ...params(), key });
      apply(result.setting);
      epoch += 1;
      state.undo = result.undo;
      state.message = result.message;
      state.error = result.setting.error;
      await load();
    } catch (error) {
      await refused(error);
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

  async function undo(): Promise<void> {
    const token = state.undo;
    if (!token) return;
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
          state.selected = instruction.id;
          await loadFrames();
        }
      } catch (error) {
        state.error = (error as Error).message;
      }
      return;
    }
    if (!client) return;
    try {
      const result = await client.request('settings.undo', { ...params(), token });
      apply(result.setting);
      epoch += 1;
      state.undo = result.undo;
      state.message = result.message;
      state.error = result.setting.error;
      await load();
    } catch (error) {
      await refused(error);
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
        heldReason = state.error;
        rememberDraft();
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
      drafts.delete(draftKey(workspace, file.id));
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
      heldReason = null;
      if (state.page === workspace) await loadFrames();
      if (state.draft !== sent && state.instruction?.id === file.id) return writeInstruction();
      return true;
    } catch (error) {
      state.message = '';
      state.error = (error as Error).message;
      heldReason = state.error;
      rememberDraft();
      await showInstruction();
      return false;
    }
  }

  async function leaveInstruction(): Promise<boolean> {
    if (state.category !== 'instructions') return true;
    rememberDraft();
    return saveInstruction();
  }

  return {
    state,
    attach(next) {
      client = next;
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
    },
    async show(page) {
      state.open = true;
      if (page !== undefined) state.page = page;
      state.query = '';
      state.message = '';
      state.undo = null;
      state.error = heldReason;
      epoch += 1;
      await load();
      if (heldReason) state.error = heldReason;
      const shown = categories();
      if (!shown.some((category) => category.id === state.category)) {
        state.category = shown[0]?.id ?? 'general';
      }
    },
    async hide() {
      rememberDraft();
      if (state.category === 'instructions') {
        const saved = await saveInstruction();
        if (!saved && dirty()) {
          if (!state.error) {
            state.error = locked()
              ? 'The settings file is broken, so the draft cannot be saved.'
              : 'The draft could not be saved.';
          }
          heldReason = state.error;
          rememberDraft();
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
      state.category = category;
      state.query = '';
      state.selected = category === 'agents' ? 'default' : null;
      pickFrame();
      if (category === 'instructions') await showInstruction();
    },
    setQuery(query) {
      state.query = query;
    },
    change,
    reset,
    undo,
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
        await refused(error);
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
    async select(id) {
      if (state.category === 'instructions' && id !== state.selected) {
        if (!(await leaveInstruction())) return;
      }
      state.selected = id;
      if (state.category === 'instructions') await showInstruction();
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
      heldReason = null;
      state.error = null;
      rememberDraft();
    },
    async discardDraft() {
      const file = state.instruction;
      if (!file) return;
      drafts.delete(draftKey(state.instructionPage, file.id));
      heldReason = null;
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
        if (state.undo) {
          const held = instructionUndos.get(state.undo);
          if (held?.id === file.id) held.id = saved.id;
        }
        drafts.delete(draftKey(null, file.id));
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
        drafts.delete(draftKey(null, file.id));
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
  };
}
