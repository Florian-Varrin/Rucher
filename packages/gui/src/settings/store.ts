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
}

export interface Settings {
  readonly state: SettingsState;
  attach(client: Client): void;
  show(page?: string | null): Promise<void>;
  hide(): void;
  toggle(): Promise<void>;
  load(): Promise<void>;
  setPage(page: string | null): Promise<void>;
  setCategory(category: SettingCategory): void;
  setQuery(query: string): void;
  change(key: string, value: unknown): Promise<boolean>;
  reset(key: string): Promise<void>;
  undo(): Promise<void>;
  reveal(id: string): Promise<void>;
  hideKey(id: string): void;
  saveKey(id: string, value: string): Promise<boolean>;
  login(harness: string, action: 'login' | 'cancel'): Promise<void>;
  openFile(line?: number | null): Promise<void>;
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
  });
  let client: Client | undefined;
  let asked = 0;
  let pending = 0;
  let epoch = 0;
  const undos = new Map<string, { key: InterfaceKey; value: boolean }>();
  let undoSeq = 0;

  const params = () => (state.page ? { workspace: state.page } : {});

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
        layer: file.group,
      }));
    } catch {
      state.instructions = [];
    }
    pickFrame();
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
      if (!state.instructions.some((item) => item.id === state.selected)) {
        state.selected = state.instructions[0]?.id ?? null;
      }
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

  return {
    state,
    attach(next) {
      client = next;
      next.on('settings.changed', (event) => {
        if (!state.open) return;
        if ((event.workspace ?? null) !== state.page && event.workspace !== null) return;
        void load();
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
      state.error = null;
      epoch += 1;
      await load();
      const shown = categories();
      if (!shown.some((category) => category.id === state.category)) {
        state.category = shown[0]?.id ?? 'general';
      }
    },
    hide() {
      state.open = false;
      state.query = '';
      state.revealed = {};
    },
    async toggle() {
      if (state.open) {
        state.open = false;
        state.query = '';
        state.revealed = {};
      } else await this.show();
    },
    load,
    async setPage(page) {
      state.page = page;
      state.query = '';
      state.selected = null;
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
    setCategory(category) {
      state.category = category;
      state.query = '';
      state.selected = category === 'agents' ? 'default' : null;
      pickFrame();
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
      if (!openFile) {
        state.message = file.path;
        return;
      }
      try {
        await openFile(file.path, line ?? undefined);
        state.error = null;
      } catch (error) {
        state.error = (error as Error).message;
      }
    },
    rows,
    categories,
    broken,
    locked,
    frame: () => !state.query.trim() && EDITORS.includes(state.category),
  };
}
