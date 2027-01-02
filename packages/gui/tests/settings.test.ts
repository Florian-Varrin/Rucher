// @vitest-environment happy-dom
import { type Client, ERROR_CODES, type MethodResult, ProtocolError } from '@rucher/protocol';
import settingsListGlobal from '@rucher/protocol/fixtures/settings.list.global.json' with { type: 'json' };
import { createApp, effectScope, nextTick, reactive } from 'vue';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { LONG } from '../../system/tests/patience.ts';
import { createTimes } from '../src/chat/times.ts';
import { createLayout } from '../src/layout/layout.ts';
import Settings from '../src/settings/Settings.vue';
import { isTextField, settingsKey } from '../src/settings/keys.ts';
import { matches, visibleRows } from '../src/settings/search.ts';
import { useRoom } from '../src/settings/room.ts';
import { createSettings } from '../src/settings/store.ts';
import { createVim } from '../src/ui/vim.ts';
import { choose, openSelect } from './select-helpers.ts';

type Page = MethodResult<'settings.list'>;

function memory(): Storage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => [...values.keys()][index] ?? null,
    removeItem: (key) => void values.delete(key),
    setItem: (key, value) => void values.set(key, value),
  };
}

function pageOf(broken = false): Page {
  const page = structuredClone(settingsListGlobal.response.result as Page);
  if (broken) {
    page.file.broken = { message: 'missing comma after "sonnet"', line: 14 };
    page.writable = false;
  }
  return page;
}

function fakeClient(page: Page, wait?: Promise<void>): Client {
  let current = structuredClone(page);
  const undos = new Map<string, Page['settings'][number]>();
  const listeners: ((event: { workspace: string | null }) => void)[] = [];
  let seq = 0;
  const changed = () => {
    for (const listener of listeners) listener({ workspace: null });
  };
  return {
    isClosed: false,
    close() {},
    onClose() {},
    on(event: string, listener: (payload: { workspace: string | null }) => void) {
      if (event === 'settings.changed') listeners.push(listener);
      return () => {};
    },
    async request(method: string, params: Record<string, unknown>) {
      if (method === 'settings.list') {
        if (wait) await wait;
        return structuredClone(current);
      }
      if (method === 'kinds.list') {
        return { defaults: {}, kinds: [{ name: 'review', layer: 'built-in' }] };
      }
      if (method === 'presets.list') {
        return { presets: [{ name: 'feature', layer: 'built-in' }], problems: [], warnings: [] };
      }
      if (method === 'instructions.list') {
        return {
          files: [
            {
              id: 'rules/plan.md',
              path: '/tmp/rules/plan.md',
              label: 'plan',
              editable: true,
              group: 'Rules for every agent',
              note: 'Global',
              exists: true,
            },
          ],
        };
      }
      if (method === 'instructions.show') {
        return {
          id: 'rules/plan.md',
          path: '/tmp/rules/plan.md',
          label: 'plan',
          editable: true,
          group: 'Rules for every agent',
          note: 'Global',
          exists: true,
          text: 'Plan first\n',
          revision: '1',
        };
      }
      if (method === 'kinds.show') {
        return {
          kind: null,
          path: null,
          chain: [{ name: String(params.name), layer: 'built-in', path: null }],
          sources: {},
          file: null,
          raw: null,
          valid: true,
        };
      }
      if (method === 'presets.show') {
        return {
          preset: null,
          path: null,
          chain: [{ name: String(params.name), layer: 'built-in', path: null }],
          sources: {},
          file: null,
          raw: null,
          valid: true,
          warnings: [],
          choices: {
            empty: {
              harness: 'Default',
              model: 'Default',
              effort: 'Default',
              start: 'From the type',
            },
            harnesses: [],
            starts: [],
          },
        };
      }
      if (method === 'settings.set') {
        const key = (params as { key: string }).key;
        const row = current.settings.find((item) => item.key === key)!;
        const token = `t${++seq}`;
        undos.set(token, structuredClone(row));
        row.value = (params as { value: unknown }).value;
        if (typeof row.value === 'string') row.typed = row.value;
        row.changed = true;
        row.reset = 'Back to default';
        row.sourceText = 'Set here.';
        changed();
        return { setting: structuredClone(row), undo: token, message: 'Saved to config.json.' };
      }
      if (method === 'settings.reset') {
        const key = (params as { key: string }).key;
        const row = current.settings.find((item) => item.key === key)!;
        const token = `t${++seq}`;
        undos.set(token, structuredClone(row));
        row.value = structuredClone(row.inherited);
        row.changed = false;
        row.reset = null;
        row.sourceText = 'Default.';
        changed();
        return { setting: structuredClone(row), undo: token, message: 'Back to default.' };
      }
      if (method === 'settings.undo') {
        const token = (params as { token: string }).token;
        const previous = undos.get(token)!;
        const index = current.settings.findIndex((row) => row.key === previous.key);
        current.settings[index] = structuredClone(previous);
        undos.delete(token);
        changed();
        return { setting: structuredClone(previous), undo: null, message: 'Undone.' };
      }
      if (method === 'keys.reveal') {
        return { id: 'typesafe', set: true, value: 'example-key-not-real', variable: null };
      }
      if (method === 'keys.set') {
        const id = String(params.id);
        const value = typeof params.value === 'string' ? params.value : '';
        const row = current.settings.find(
          (item) =>
            item.control === 'key' &&
            item.value &&
            typeof item.value === 'object' &&
            (item.value as { id?: string }).id === id,
        );
        if (row) row.value = { ...(row.value as object), set: value !== '' };
        changed();
        return { id, set: value !== '' };
      }
      throw new Error(`unexpected ${method}`);
    },
  } as unknown as Client;
}

function refusing(base: Client): Client {
  return {
    ...base,
    async request(method: string, params: Record<string, unknown>) {
      if (method === 'settings.set' || method === 'keys.set') {
        throw new Error('The server refused.');
      }
      return base.request(method as never, params as never);
    },
  } as unknown as Client;
}

function refusingIncomplete(base: Client): Client {
  return {
    ...base,
    async request(method: string, params: Record<string, unknown>) {
      if (method === 'settings.set' && params.key === 'heavy') {
        const rows = params.value as { command?: unknown; points?: unknown }[];
        const blank = (value: unknown) => value == null || value === '';
        if (rows.some((row) => blank(row.command))) {
          throw new Error('Each heavy command needs a command.');
        }
      }
      return base.request(method as never, params as never);
    },
  } as unknown as Client;
}

function device() {
  const storage = memory();
  return {
    vim: createVim(storage),
    layout: createLayout(storage),
    times: createTimes(storage),
  };
}

const idle = {
  query: '',
  inSearch: false,
  inCategories: true,
  inSettings: false,
  inField: false,
  inText: false,
};

const press = (key: string, over: Partial<KeyboardEvent> = {}) =>
  ({
    key,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    ...over,
  }) as KeyboardEvent;

async function flush(): Promise<void> {
  await nextTick();
  await Promise.resolve();
  await nextTick();
}

afterEach(() => {
  document.body.replaceChildren();
});

test('Esc clears the search before it closes, and Ctrl+F asks for the search', () => {
  expect(settingsKey(press('Escape'), idle)).toEqual({ type: 'close' });
  expect(settingsKey(press('Escape'), { ...idle, query: 'vim' })).toEqual({ type: 'clear-search' });
  expect(settingsKey(press('f', { ctrlKey: true }), idle)).toEqual({ type: 'search' });
  expect(settingsKey(press('ArrowDown'), idle)).toEqual({ type: 'category', delta: 1 });
  expect(settingsKey(press('ArrowRight'), idle)).toEqual({ type: 'enter-settings' });
  expect(settingsKey(press('Tab'), idle)).toBeNull();
  expect(
    settingsKey(press('ArrowLeft'), { ...idle, inCategories: false, inSettings: true }),
  ).toEqual({ type: 'leave-settings' });
});

test('a text field keeps h, arrows and Ctrl+Z', () => {
  const field = { ...idle, inCategories: false, inSettings: true, inField: true, inText: true };
  expect(settingsKey(press('h'), field)).toBeNull();
  expect(settingsKey(press('ArrowLeft'), field)).toBeNull();
  expect(settingsKey(press('z', { ctrlKey: true }), field)).toBeNull();
  expect(settingsKey(press('z', { ctrlKey: true }), { ...idle, inText: false })).toEqual({
    type: 'undo',
  });
});

test('search matches a row by its label, and a category keeps its own rows', () => {
  const rows = pageOf().settings;
  expect(matches(rows[0]!, 'check')).toBe(true);
  expect(visibleRows(rows, 'general', '').every((row) => row.category === 'general')).toBe(true);
  expect(visibleRows(rows, 'general', 'memory').map((row) => row.key)).toEqual([
    'context.harnessMemory',
    'machine.close.availableMemory',
    'machine.brake.availableMemory',
  ]);
});

test('a change can be undone, and a broken file locks the page', async () => {
  const settings = createSettings(device());
  settings.attach(fakeClient(pageOf()));
  await settings.show();
  await settings.change('apply.check', 'pnpm test');
  expect(settings.rows().find((row) => row.key === 'apply.check')?.value).toBe('pnpm test');
  expect(settings.state.undo).toBeTruthy();
  expect(settings.state.loading).toBe(false);
  await settings.undo();
  expect(settings.rows().find((row) => row.key === 'apply.check')?.value).toBe('pnpm typecheck');
  expect(settings.state.message).toBe('Undone.');

  const broken = createSettings(device());
  broken.attach(fakeClient(pageOf(true)));
  await broken.show();
  expect(broken.broken()?.line).toBe(14);
  expect(broken.locked()).toBe(true);
  await broken.change('apply.check', 'nope');
  expect(broken.rows().find((row) => row.key === 'apply.check')?.value).toBe('pnpm typecheck');
});

test('changing page drops Undo, and choosing a category clears the search', async () => {
  const settings = createSettings(device());
  settings.attach(fakeClient(pageOf()));
  await settings.show();
  await settings.change('apply.check', 'pnpm test');
  await settings.setPage('shop');
  expect(settings.state.undo).toBeNull();
  settings.setQuery('memory');
  await settings.setCategory('machine');
  expect(settings.state.query).toBe('');
  expect(settings.state.category).toBe('machine');
});

test('the Interface switch stays in step with the vim store', async () => {
  const local = device();
  const settings = createSettings(local);
  settings.attach(fakeClient(pageOf()));
  await settings.show();
  expect(local.vim.on).toBe(false);
  await settings.change('gui.vim', true);
  expect(local.vim.on).toBe(true);
  local.vim.toggle();
  expect(settings.rows().find((row) => row.key === 'gui.vim')?.value).toBe(false);
});

test('the window lists Interface, searches, undoes and shows the broken banner', async () => {
  const settings = createSettings(device());
  settings.attach(fakeClient(pageOf()));
  const host = document.createElement('div');
  document.body.append(host);
  const app = createApp(Settings, { settings, pages: ['shop'] });
  app.mount(host);
  await nextTick();
  await settings.show();
  await flush();
  expect(host.querySelector('[data-testid="settings"]')).toBeTruthy();
  expect(host.querySelector('[data-testid="setting-gui.vim"]')).toBeTruthy();
  expect(host.querySelector('[data-testid="settings-cat-interface"]')).toBeTruthy();

  await settings.setCategory('general');
  await nextTick();
  expect(host.querySelector('[data-testid="setting-apply.check"]')).toBeTruthy();
  await settings.change('apply.check', 'pnpm test');
  await flush();
  expect(host.querySelector('[data-testid="settings-undo"]')).toBeTruthy();
  expect(host.textContent).not.toContain('Loading…');
  host.querySelector<HTMLButtonElement>('[data-testid="settings-undo"]')!.click();
  await flush();
  expect(settings.rows().find((row) => row.key === 'apply.check')?.value).toBe('pnpm typecheck');

  settings.setQuery('memory');
  await nextTick();
  expect(host.querySelector('[data-testid="setting-context.harnessMemory"]')).toBeTruthy();
  expect(host.querySelector('[data-testid="setting-apply.check"]')).toBeNull();
  await settings.setCategory('machine');
  await nextTick();
  expect(settings.state.query).toBe('');
  settings.setQuery('memory');
  await nextTick();

  const dialog = host.querySelector('dialog')!;
  dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await nextTick();
  expect(settings.state.open).toBe(true);
  dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await nextTick();
  expect(settings.state.open).toBe(false);
  app.unmount();

  const broken = createSettings(device());
  broken.attach(fakeClient(pageOf(true)));
  await broken.show();
  const host2 = document.createElement('div');
  document.body.append(host2);
  const app2 = createApp(Settings, { settings: broken, pages: [] });
  app2.mount(host2);
  await flush();
  const banner = host2.querySelector('[data-testid="settings-banner"]');
  expect(banner?.textContent).toContain('line 14');
  expect(banner?.textContent).toContain('missing comma');
  app2.unmount();
});

test('focus lands on the category, stays in a field, and comes back after Undo', async () => {
  let release: () => void = () => {};
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  const settings = createSettings(device());
  settings.attach(fakeClient(pageOf(), wait));
  const opener = document.createElement('button');
  opener.textContent = 'composer';
  document.body.append(opener);
  opener.focus();
  const host = document.createElement('div');
  document.body.append(host);
  const app = createApp(Settings, { settings, pages: ['shop'] });
  app.mount(host);
  await nextTick();
  const opening = settings.show();
  await nextTick();
  expect(host.querySelector('[data-testid="settings-cat-interface"]')).toBeNull();
  release();
  await opening;
  await flush();
  expect(document.activeElement?.getAttribute('data-testid')).toBe('settings-cat-interface');

  await settings.setCategory('general');
  await flush();
  host.querySelector<HTMLElement>('[data-testid="settings-cat-general"]')!.focus();
  const field = host.querySelector<HTMLInputElement>('[data-testid="text-apply.check"]')!;
  field.focus();
  const typed = new KeyboardEvent('keydown', { key: 'h', bubbles: true, cancelable: true });
  field.dispatchEvent(typed);
  expect(typed.defaultPrevented).toBe(false);
  expect(document.activeElement).toBe(field);

  await settings.change('apply.check', 'pnpm test');
  await flush();
  const undo = host.querySelector<HTMLButtonElement>('[data-testid="settings-undo"]')!;
  undo.focus();
  undo.click();
  await flush();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await flush();
  expect(document.activeElement).not.toBe(document.body);
  expect(host.querySelector('dialog')?.contains(document.activeElement)).toBe(true);

  await settings.hide();
  await flush();
  expect(document.activeElement).toBe(opener);
  app.unmount();
});

test('the arrows move the focus with the category', async () => {
  const settings = createSettings(device());
  settings.attach(fakeClient(pageOf()));
  const host = document.createElement('div');
  document.body.append(host);
  const app = createApp(Settings, { settings, pages: ['shop'] });
  app.mount(host);
  await settings.show();
  await flush();
  const focused = () => document.activeElement?.getAttribute('data-cat');
  const first = focused();
  const down = new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true });
  document.activeElement!.dispatchEvent(down);
  await vi.waitFor(() => expect(settings.state.category).not.toBe(first), LONG);
  await flush();
  expect(focused()).toBe(settings.state.category);
  app.unmount();
});

test('Tab is left alone on an empty or broken page, and a lost opener asks to return', async () => {
  const settings = createSettings(device());
  settings.attach(fakeClient(pageOf()));
  await settings.show();
  const host = document.createElement('div');
  document.body.append(host);
  let returned = 0;
  const app = createApp(Settings, {
    settings,
    pages: [],
    onReturned: () => {
      returned += 1;
    },
  });
  app.mount(host);
  await flush();
  await settings.setCategory('autonomy');
  await flush();
  const cat = host.querySelector<HTMLElement>('[data-testid="settings-cat-autonomy"]')!;
  cat.focus();
  const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
  cat.dispatchEvent(tab);
  expect(tab.defaultPrevented).toBe(false);
  app.unmount();

  const broken = createSettings(device());
  broken.attach(fakeClient(pageOf(true)));
  const opener = document.createElement('button');
  document.body.append(opener);
  opener.focus();
  const host2 = document.createElement('div');
  document.body.append(host2);
  const app2 = createApp(Settings, {
    settings: broken,
    pages: [],
    onReturned: () => {
      returned += 1;
    },
  });
  app2.mount(host2);
  await broken.show();
  await flush();
  const brokenCat = host2.querySelector<HTMLElement>('[data-testid="settings-cat-interface"]')!;
  brokenCat.focus();
  const tab2 = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
  brokenCat.dispatchEvent(tab2);
  expect(tab2.defaultPrevented).toBe(false);
  brokenCat.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }),
  );
  await flush();
  expect(document.activeElement?.getAttribute('data-testid')).toBe('settings-open-broken');
  opener.remove();
  await broken.hide();
  await flush();
  expect(returned).toBe(1);
  app2.unmount();
});

test('an empty key field does not remove the key, and a typed draft survives a reload', async () => {
  const settings = createSettings(device());
  settings.attach(fakeClient(pageOf()));
  await settings.show();
  await settings.setCategory('systemOne');
  const host = document.createElement('div');
  document.body.append(host);
  const app = createApp(Settings, { settings, pages: [] });
  app.mount(host);
  await flush();
  const key = host.querySelector<HTMLInputElement>('[data-testid="key-providers.typesafe"] input')!;
  key.focus();
  key.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
  );
  await flush();
  expect(settings.state.message).not.toBe('Key removed.');

  await settings.setCategory('general');
  await flush();
  const field = host.querySelector<HTMLInputElement>('[data-testid="text-apply.check"]')!;
  field.value = 'pnpm typing';
  field.dispatchEvent(new Event('input'));
  await settings.load();
  await flush();
  expect(host.querySelector<HTMLInputElement>('[data-testid="text-apply.check"]')!.value).toBe(
    'pnpm typing',
  );
  app.unmount();
});

test('Enter then Tab saves a text once, so Undo brings back the value before it', async () => {
  const base = fakeClient(pageOf());
  const saved: unknown[] = [];
  const settings = createSettings(device());
  settings.attach({
    ...base,
    async request(method: string, params: Record<string, unknown>) {
      if (method === 'settings.set') saved.push(params.value);
      return base.request(method as 'settings.set', params as never);
    },
  } as unknown as Client);
  await settings.show();
  await settings.setCategory('general');
  const host = document.createElement('div');
  document.body.append(host);
  const app = createApp(Settings, { settings, pages: [] });
  app.mount(host);
  await flush();
  const field = () => host.querySelector<HTMLInputElement>('[data-testid="text-apply.check"]')!;
  const before = field().value;
  field().value = 'pnpm once';
  field().dispatchEvent(new Event('input'));
  field().dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
  );
  field().dispatchEvent(new Event('change'));
  await vi.waitFor(() => expect(settings.state.undo).toBeTruthy(), LONG);
  expect(saved).toEqual(['pnpm once']);

  await settings.undo();
  await flush();
  expect(field().value).toBe(before);

  field().value = 'pnpm once';
  field().dispatchEvent(new Event('input'));
  field().dispatchEvent(new Event('change'));
  await flush();
  expect(saved).toEqual(['pnpm once', 'pnpm once']);
  app.unmount();
});

test('saving or removing a key drops the previous Undo', async () => {
  const settings = createSettings(device());
  settings.attach(fakeClient(pageOf()));
  await settings.show();
  await settings.change('apply.check', 'pnpm test');
  expect(settings.state.undo).toBeTruthy();
  await settings.saveKey('typesafe', '');
  expect(settings.state.message).toBe('Key removed.');
  expect(settings.state.undo).toBeNull();
});

test('a refused edit drops Saved and Undo, and a broken file shows its banner', async () => {
  let broken = false;
  const base = fakeClient(pageOf());
  const client = {
    ...base,
    async request(method: string, params: Record<string, unknown>) {
      if (broken && method === 'settings.list') {
        const page = (await base.request(method as never, params as never)) as Page;
        page.file.broken = { message: 'missing comma after "sonnet"', line: 14 };
        page.writable = false;
        return page;
      }
      if (broken && method === 'settings.set') throw new Error('The file is broken.');
      return base.request(method as never, params as never);
    },
  } as unknown as Client;
  const settings = createSettings(device());
  settings.attach(client);
  await settings.show();
  await settings.setCategory('general');
  const host = document.createElement('div');
  document.body.append(host);
  const app = createApp(Settings, { settings, pages: [] });
  app.mount(host);
  await flush();

  await settings.change('apply.check', 'pnpm test');
  await flush();
  expect(settings.state.message).toBe('Saved to config.json.');
  expect(host.querySelector('[data-testid="settings-undo"]')).toBeTruthy();

  broken = true;
  const field = host.querySelector<HTMLInputElement>('[data-testid="text-apply.check"]')!;
  field.value = 'pnpm lint';
  field.dispatchEvent(new Event('input'));
  field.dispatchEvent(new Event('change'));
  await vi.waitFor(() => {
    expect(settings.state.loading).toBe(false);
    expect(settings.state.error).toBe('The file is broken.');
  }, LONG);
  await flush();
  expect(settings.state.error).toBe('The file is broken.');
  expect(settings.state.message).toBe('');
  expect(settings.state.undo).toBeNull();
  expect(host.querySelector('[data-testid="settings-status"]')?.textContent).not.toContain('Saved');
  expect(host.querySelector('[data-testid="settings-undo"]')).toBeNull();
  expect(host.querySelector('[data-testid="settings-banner"]')?.textContent).toContain('line 14');
  expect(host.querySelector<HTMLInputElement>('[data-testid="text-apply.check"]')!.value).toBe(
    'pnpm lint',
  );
  expect(host.querySelector('[data-testid="setting-refused"]')?.textContent).toBe(
    'The file is broken.',
  );

  broken = false;
  await settings.load();
  await flush();
  expect(settings.state.error).toBeNull();
  expect(settings.locked()).toBe(false);
  expect(host.querySelector('[data-testid="settings-banner"]')).toBeNull();
  app.unmount();
});

test('a refusal stays on its page, and a later typing is not overwritten', async () => {
  let holdSet: Promise<void> | undefined;
  let releaseSet: () => void = () => {};
  let holdList: Promise<void> | undefined;
  let releaseList: () => void = () => {};
  const base = fakeClient(pageOf());
  const client = {
    ...base,
    async request(method: string, params: Record<string, unknown>) {
      if (method === 'settings.set') {
        if (holdSet) await holdSet;
        throw new Error('The server refused.');
      }
      if (method === 'settings.list' && holdList && !params.workspace) await holdList;
      return base.request(method as never, params as never);
    },
  } as unknown as Client;
  const settings = createSettings(device());
  settings.attach(client);
  await settings.show();
  await settings.setCategory('general');
  const host = document.createElement('div');
  document.body.append(host);
  const app = createApp(Settings, { settings, pages: ['shop'] });
  app.mount(host);
  await flush();

  holdSet = new Promise((resolve) => {
    releaseSet = resolve;
  });
  const field = host.querySelector<HTMLInputElement>('[data-testid="text-apply.check"]')!;
  field.value = 'pnpm lint';
  field.dispatchEvent(new Event('input'));
  field.dispatchEvent(new Event('change'));
  field.value = 'pnpm lint --watch';
  field.dispatchEvent(new Event('input'));
  releaseSet();
  holdSet = undefined;
  await vi.waitFor(() => {
    expect(settings.state.loading).toBe(false);
    expect(settings.state.error).toBe('The server refused.');
  }, LONG);
  await flush();
  expect(host.querySelector<HTMLInputElement>('[data-testid="text-apply.check"]')!.value).toBe(
    'pnpm lint --watch',
  );

  holdList = new Promise((resolve) => {
    releaseList = resolve;
  });
  const again = settings.change('apply.check', 'nope');
  await vi.waitFor(() => expect(settings.state.loading).toBe(true), LONG);
  expect(settings.state.error).toBe('The server refused.');
  const moved = settings.setPage('shop');
  releaseList();
  holdList = undefined;
  await Promise.all([again, moved]);
  expect(settings.state.page).toBe('shop');
  expect(settings.state.error).toBeNull();
  app.unmount();
});

test('a refusal keeps the page of the edit that was sent', async () => {
  let holdSet: Promise<void> | undefined;
  let releaseSet: () => void = () => {};
  const base = fakeClient(pageOf());
  const client = {
    ...base,
    async request(method: string, params: Record<string, unknown>) {
      if (method === 'settings.set') {
        if (holdSet) await holdSet;
        throw new Error('The server refused.');
      }
      return base.request(method as never, params as never);
    },
  } as unknown as Client;
  const settings = createSettings(device());
  settings.attach(client);
  await settings.show();
  await settings.setCategory('general');
  holdSet = new Promise((resolve) => {
    releaseSet = resolve;
  });
  const pending = settings.change('apply.check', 'nope');
  await settings.setPage('shop');
  releaseSet();
  holdSet = undefined;
  await pending;
  expect(settings.state.page).toBe('shop');
  expect(settings.state.error).toBeNull();
});

test('a value shows at once, Saved and Undo once confirmed, a refused one stays', async () => {
  let release: () => void = () => {};
  let refuse = false;
  let held = Promise.resolve();
  const base = fakeClient(pageOf());
  const client = {
    ...base,
    async request(method: string, params: Record<string, unknown>) {
      if (method === 'settings.set') {
        await held;
        if (refuse) throw new Error('The server refused.');
      }
      return base.request(method as never, params as never);
    },
  } as unknown as Client;
  const settings = createSettings(device());
  settings.attach(client);
  await settings.show();
  await settings.setCategory('general');
  const host = document.createElement('div');
  document.body.append(host);
  const app = createApp(Settings, { settings, pages: [] });
  app.mount(host);
  await flush();
  const field = () => host.querySelector<HTMLInputElement>('[data-testid="text-apply.check"]')!;
  const row = () => settings.rows().find((item) => item.key === 'apply.check')!;
  const type = (value: string) => {
    field().value = value;
    field().dispatchEvent(new Event('input'));
    field().dispatchEvent(new Event('change'));
  };
  const status = () => host.querySelector('[data-testid="settings-status"]')!.textContent;

  held = new Promise<void>((resolve) => (release = resolve));
  type('pnpm lint');
  await flush();
  expect(row().value).toBe('pnpm lint');
  expect(status()).toContain('Saving…');
  expect(host.querySelector('[data-testid="settings-undo"]')).toBeNull();
  release();
  await vi.waitFor(() => expect(status()).toContain('Saved to config.json.'), LONG);
  expect(host.querySelector('[data-testid="settings-undo"]')).toBeTruthy();

  refuse = true;
  held = new Promise<void>((resolve) => (release = resolve));
  type('nope');
  await flush();
  expect(row().value).toBe('nope');
  expect(status()).not.toContain('Saved');
  release();
  await vi.waitFor(() => expect(settings.state.error).toBe('The server refused.'), LONG);
  await vi.waitFor(() => expect(settings.state.loading).toBe(false), LONG);
  await flush();
  expect(row().value).toBe('pnpm lint');
  expect(field().value).toBe('nope');
  expect(host.querySelector('[data-testid="setting-refused"]')?.textContent).toBe(
    'The server refused.',
  );
  app.unmount();
});

test('a successful login clears a failed sign-in', async () => {
  let fail = true;
  const base = fakeClient(pageOf());
  const client = {
    ...base,
    async request(method: string, params: Record<string, unknown>) {
      if (method === 'harness.login') {
        if (fail) throw new Error('Sign-in failed.');
        return {};
      }
      return base.request(method as never, params as never);
    },
  } as unknown as Client;
  const settings = createSettings(device());
  settings.attach(client);
  await settings.show();
  await settings.login('grok-build', 'login');
  expect(settings.state.error).toBe('Sign-in failed.');
  fail = false;
  await settings.login('grok-build', 'login');
  expect(settings.state.error).toBeNull();
});

test('a refused write keeps the key draft and puts a list back', async () => {
  const settings = createSettings(device());
  settings.attach(refusing(fakeClient(pageOf())));
  await settings.show();
  await settings.setCategory('systemOne');
  const host = document.createElement('div');
  document.body.append(host);
  const app = createApp(Settings, { settings, pages: [] });
  app.mount(host);
  await flush();

  const key = host.querySelector<HTMLInputElement>('[data-testid="key-providers.typesafe"] input')!;
  key.value = 'typed-key';
  key.dispatchEvent(new Event('input'));
  key.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
  );
  await vi.waitFor(() => {
    expect(settings.state.loading).toBe(false);
    expect(settings.state.error).toBe('The server refused.');
  }, LONG);
  await flush();
  expect(
    host.querySelector<HTMLInputElement>('[data-testid="key-providers.typesafe"] input')!.value,
  ).toBe('typed-key');
  expect(settings.state.error).toBe('The server refused.');

  const list = host.querySelector<HTMLElement>('[data-testid="list-systemOne.light"]')!;
  const shown = list.dataset.value;
  settings.state.error = null;
  await choose(list, '1');
  await vi.waitFor(() => expect(settings.state.error).toBe('The server refused.'), LONG);
  await flush();
  expect(list.dataset.value).toBe(shown);
  expect(settings.rows().find((row) => row.key === 'systemOne.light')?.value).toBe('none');
  app.unmount();
});

test('focus stays in the dialog after Remove, the last record, and Check again', async () => {
  const settings = createSettings(device());
  settings.attach(fakeClient(pageOf()));
  await settings.show();
  const host = document.createElement('div');
  document.body.append(host);
  const app = createApp(Settings, { settings, pages: [] });
  app.mount(host);
  await flush();

  await settings.setCategory('systemOne');
  await flush();
  const remove = host.querySelector<HTMLButtonElement>('[data-testid="key-remove"]')!;
  remove.focus();
  remove.click();
  await flush();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await flush();
  expect(host.querySelector('[data-testid="key-remove"]')).toBeNull();
  expect(host.querySelector('dialog')?.contains(document.activeElement)).toBe(true);
  expect(document.activeElement).not.toBe(document.body);

  await settings.setCategory('general');
  await flush();
  const last = host.querySelector<HTMLButtonElement>(
    '[data-testid="records-heavy"] tbody button.ghost',
  )!;
  last.focus();
  last.click();
  await flush();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await flush();
  expect(host.querySelector('[data-testid="records-heavy"] tbody button.ghost')).toBeNull();
  expect(host.querySelector('dialog')?.contains(document.activeElement)).toBe(true);
  app.unmount();

  let broken = true;
  const base = fakeClient(pageOf());
  const healing = {
    ...base,
    async request(method: string, params: Record<string, unknown>) {
      if (method === 'settings.list') return pageOf(broken);
      return base.request(method as never, params as never);
    },
  } as unknown as Client;
  const locked = createSettings(device());
  locked.attach(healing);
  const host2 = document.createElement('div');
  document.body.append(host2);
  const app2 = createApp(Settings, { settings: locked, pages: [] });
  app2.mount(host2);
  await locked.show();
  await flush();
  const check = host2.querySelector<HTMLButtonElement>('[data-testid="settings-check"]')!;
  check.focus();
  broken = false;
  check.click();
  await flush();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await flush();
  expect(host2.querySelector('[data-testid="settings-banner"]')).toBeNull();
  expect(host2.querySelector('dialog')?.contains(document.activeElement)).toBe(true);
  expect(document.activeElement).not.toBe(document.body);
  app2.unmount();
});

test('a heavy row added is saved once it has its command, then takes a load', async () => {
  const settings = createSettings(device());
  settings.attach(refusingIncomplete(fakeClient(pageOf())));
  await settings.show();
  await settings.setCategory('general');
  const host = document.createElement('div');
  document.body.append(host);
  const app = createApp(Settings, { settings, pages: [] });
  app.mount(host);
  await flush();
  const rows = () => host.querySelectorAll('[data-testid="records-heavy"] tbody tr');
  const saved = () => settings.rows().find((row) => row.key === 'heavy')?.value;
  const load = () => rows()[1]!.querySelector<HTMLElement>('[aria-label="Load"]')!;

  host.querySelector<HTMLButtonElement>('[data-testid="records-heavy"] > button.ghost')!.click();
  await flush();
  expect(saved()).toEqual([{ command: 'pnpm test', points: 4 }]);
  expect((await openSelect(load())).map((option) => option.textContent?.trim())).toEqual([
    'light',
    'medium',
    'heavy',
    'very heavy',
    'heavy, by default',
  ]);

  const command = rows()[1]!.querySelector<HTMLInputElement>('input')!;
  command.value = 'pnpm lint';
  command.dispatchEvent(new Event('input'));
  command.dispatchEvent(new Event('change'));
  await flush();
  expect(saved()).toEqual([
    { command: 'pnpm test', points: 4 },
    { command: 'pnpm lint', points: '' },
  ]);
  await choose(load(), '2');
  await flush();
  expect(saved()).toEqual([
    { command: 'pnpm test', points: 4 },
    { command: 'pnpm lint', points: 2 },
  ]);
  expect(settings.state.error).toBeNull();
  app.unmount();
});

test('a refused records text write keeps the typed cells', async () => {
  const settings = createSettings(device());
  settings.attach(refusing(fakeClient(pageOf())));
  await settings.show();
  await settings.setCategory('general');
  const host = document.createElement('div');
  document.body.append(host);
  const app = createApp(Settings, { settings, pages: [] });
  app.mount(host);
  await flush();
  const command = host.querySelector<HTMLInputElement>(
    '[data-testid="records-heavy"] tbody input',
  )!;
  command.value = 'pnpm lint';
  command.dispatchEvent(new Event('input'));
  command.dispatchEvent(new Event('change'));
  await vi.waitFor(() => {
    expect(settings.state.loading).toBe(false);
    expect(settings.state.error).toBe('The server refused.');
  }, LONG);
  await flush();
  expect(
    host.querySelector<HTMLInputElement>('[data-testid="records-heavy"] tbody input')!.value,
  ).toBe('pnpm lint');
  expect(settings.state.error).toBe('The server refused.');
  app.unmount();
});

test('an unfinished record does not hold back the saved ones', async () => {
  const settings = createSettings(device());
  settings.attach(fakeClient(pageOf()));
  await settings.show();
  await settings.setCategory('general');
  const host = document.createElement('div');
  document.body.append(host);
  const app = createApp(Settings, { settings, pages: [] });
  app.mount(host);
  await flush();
  const table = () => host.querySelector('[data-testid="records-heavy"]')!;
  const inputs = () => [...table().querySelectorAll<HTMLInputElement>('tbody input')];
  const saved = () => settings.rows().find((row) => row.key === 'heavy')?.value;

  table().querySelector<HTMLButtonElement>(':scope > button')!.click();
  await flush();
  await choose(table().querySelector<HTMLElement>('[aria-label="Load"]')!, '1');
  await flush();
  expect(saved()).toEqual([{ command: 'pnpm test', points: 1 }]);

  table().querySelector<HTMLButtonElement>('tbody button.ghost')!.click();
  await flush();
  expect(saved()).toEqual([]);
  expect(inputs().map((input) => input.value)).toEqual(['']);
  app.unmount();
});

test('a refused removal puts the saved record back beside the unfinished one', async () => {
  const settings = createSettings(device());
  settings.attach(refusing(fakeClient(pageOf())));
  await settings.show();
  await settings.setCategory('general');
  const host = document.createElement('div');
  document.body.append(host);
  const app = createApp(Settings, { settings, pages: [] });
  app.mount(host);
  await flush();
  const table = host.querySelector('[data-testid="records-heavy"]')!;
  table.querySelector<HTMLButtonElement>(':scope > button')!.click();
  await flush();
  table.querySelector<HTMLButtonElement>('tbody button.ghost')!.click();
  await vi.waitFor(() => {
    expect(settings.state.loading).toBe(false);
    expect(settings.state.error).toBe('The server refused.');
  }, LONG);
  await flush();
  expect(settings.state.error).toBe('The server refused.');
  const values = [...table.querySelectorAll<HTMLInputElement>('tbody input')];
  expect(values.map((input) => input.value)).toEqual(['pnpm test', '']);
  expect(table.querySelector('[aria-label="Load"]')!.textContent).toContain('heavy');
  app.unmount();
});

test('a fixed list sends its read-only cells and the edited ones only', async () => {
  const settings = createSettings(device());
  const client = fakeClient(pageOf());
  const sent: unknown[] = [];
  settings.attach({
    ...client,
    request(method: string, params: Record<string, unknown>) {
      if (method === 'settings.set') sent.push(params.value);
      return client.request(method as never, params as never);
    },
  } as unknown as Client);
  await settings.show();
  await settings.setCategory('machine');
  const host = document.createElement('div');
  document.body.append(host);
  const app = createApp(Settings, { settings, pages: [] });
  app.mount(host);
  await flush();

  host
    .querySelector<HTMLButtonElement>('[data-testid="records-machine.sensors"] [role="switch"]')!
    .click();
  await flush();
  expect(sent).toEqual([[{ sensor: 'board', id: 'thermal_zone0', reading: '62', ignored: true }]]);
  app.unmount();
});

async function closeCell(client: Client) {
  const settings = createSettings(device());
  settings.attach(client);
  await settings.show();
  await settings.setCategory('machine');
  const host = document.createElement('div');
  document.body.append(host);
  const app = createApp(Settings, { settings, pages: [] });
  app.mount(host);
  await flush();
  const input = () =>
    host.querySelector<HTMLInputElement>(
      '[data-testid="records-machine.sensors"] input[aria-label="Close"]',
    )!;
  const type = async (value: string) => {
    input().value = value;
    input().dispatchEvent(new Event('input'));
    input().dispatchEvent(new Event('change'));
    await vi.waitFor(() => expect(settings.state.loading).toBe(false), LONG);
    await flush();
  };
  return { app, input, type };
}

test('a refused sensor limit gives way to the one in force', async () => {
  const cell = await closeCell(refusing(fakeClient(pageOf())));
  await cell.type('88');
  await vi.waitFor(() => expect(cell.input().value).toBe('82'), LONG);
  cell.app.unmount();
});

test('a cleared sensor limit that saves to the same value shows it again', async () => {
  const client = fakeClient(pageOf());
  const declared = pageOf().settings.find((row) => row.key === 'machine.sensors')!;
  const cell = await closeCell({
    ...client,
    async request(method: string, params: Record<string, unknown>) {
      if (method === 'settings.set') return { setting: declared, undo: null, message: 'Saved.' };
      return client.request(method as never, params as never);
    },
  } as unknown as Client);
  await cell.type('');
  await vi.waitFor(() => expect(cell.input().value).toBe('82'), LONG);
  cell.app.unmount();
});

/** Two sensors, and writes that stay under way until answered. */
async function twoSensors() {
  const page = pageOf();
  const row = page.settings.find((item) => item.key === 'machine.sensors')!;
  const [first] = row.value as Record<string, unknown>[];
  row.value = [first, { ...first, sensor: 'chip', id: 'z1' }];
  const client = fakeClient(page);
  const sent: Record<string, unknown>[][] = [];
  const answers: ((refused?: boolean) => void)[] = [];
  const settings = createSettings(device());
  settings.attach({
    ...client,
    async request(method: string, params: Record<string, unknown>) {
      if (method !== 'settings.set') return client.request(method as never, params as never);
      const cells = params.value as Record<string, unknown>[];
      sent.push(cells);
      const refused = await new Promise<boolean | undefined>((resolve) => answers.push(resolve));
      if (refused) throw new Error('The server refused.');
      row.value = (row.value as Record<string, unknown>[]).map((saved, index) => ({
        ...saved,
        ...cells[index],
      }));
      await client.request('settings.set', { key: row.key, value: row.value });
      return { setting: structuredClone(row), undo: null, message: 'Saved.' };
    },
  } as unknown as Client);
  await settings.show();
  await settings.setCategory('machine');
  const host = document.createElement('div');
  document.body.append(host);
  const app = createApp(Settings, { settings, pages: [] });
  app.mount(host);
  await flush();
  const table = () => host.querySelector('[data-testid="records-machine.sensors"]')!;
  const close = (index: number) =>
    table().querySelectorAll<HTMLInputElement>('input[aria-label="Close"]')[index]!;
  const ignore = () => table().querySelector<HTMLButtonElement>('[role="switch"]')!;
  const type = async (index: number, value: string) => {
    close(index).value = value;
    close(index).dispatchEvent(new Event('input'));
    close(index).dispatchEvent(new Event('change'));
    await flush();
  };
  const answer = async (count: number, refused = false) => {
    await vi.waitFor(() => expect(answers.length).toBe(count), LONG);
    answers[count - 1]!(refused);
  };
  const loading = () => settings.state.loading;
  const leave = async () => {
    await settings.setCategory('general');
    await flush();
  };
  return { app, sent, close, ignore, type, answer, loading, leave };
}

test('an edit made while a sensor limit is refused is saved without the refused one', async () => {
  const page = await twoSensors();
  await page.type(0, '88');
  await page.type(1, '70');
  expect(page.sent.length).toBe(1);
  await page.answer(1, true);
  await page.answer(2);
  await vi.waitFor(() => expect(page.close(1).value).toBe('70'), LONG);
  expect(page.close(0).value).toBe('82');
  expect(page.sent[1]!.map((cells) => cells.close)).toEqual([undefined, '70']);
  page.app.unmount();
});

test('a sensor cell put back to its old value during a save is saved again', async () => {
  const page = await twoSensors();
  page.ignore().click();
  await flush();
  page.ignore().click();
  await flush();
  expect(page.sent.length).toBe(1);
  await page.answer(1);
  await page.answer(2);
  await vi.waitFor(() => expect(page.ignore().textContent!.trim()).toBe('Off'), LONG);
  expect(page.sent.map((cells) => cells[0]!.ignored)).toEqual([true, false]);
  page.app.unmount();
});

test('a half-typed sensor limit is not sent with the edits that wait', async () => {
  const page = await twoSensors();
  await page.type(0, '80');
  page.ignore().click();
  await flush();
  page.close(1).value = '7';
  page.close(1).dispatchEvent(new Event('input'));
  await page.answer(1);
  await page.answer(2);
  await vi.waitFor(() => expect(page.loading()).toBe(false), LONG);
  await flush();
  expect(page.sent[1]).toEqual([
    expect.objectContaining({ ignored: true }),
    expect.not.objectContaining({ close: expect.anything() }),
  ]);
  expect(page.ignore().textContent!.trim()).toBe('On');
  expect(page.close(1).value).toBe('7');
  await page.type(1, '70');
  await page.answer(3);
  await vi.waitFor(() => expect(page.loading()).toBe(false), LONG);
  await flush();
  expect(page.sent[2]!.map((cells) => cells.close)).toEqual([undefined, '70']);
  page.app.unmount();
});

test('a refused sensor limit does not take the other waiting edits with it', async () => {
  const page = await twoSensors();
  page.ignore().click();
  await flush();
  await page.type(0, '99');
  await page.type(1, '70');
  await page.answer(1);
  await page.answer(2, true);
  await page.answer(3);
  await vi.waitFor(() => expect(page.close(0).value).toBe('82'), LONG);
  await flush();
  expect(page.close(1).value).toBe('70');
  expect(page.sent.map((rows) => rows.map((cells) => cells.close))).toEqual([
    [undefined, undefined],
    ['99', undefined],
    [undefined, '70'],
  ]);
  page.app.unmount();
});

test('a sensor cell put back during a save is saved even after leaving the category', async () => {
  const page = await twoSensors();
  page.ignore().click();
  await flush();
  page.ignore().click();
  await flush();
  await page.leave();
  await page.answer(1);
  await page.answer(2);
  expect(page.sent.map((cells) => cells[0]!.ignored)).toEqual([true, false]);
  page.app.unmount();
});

test('Escape on an open list closes the list and leaves Settings open', async () => {
  const settings = createSettings(device());
  settings.attach(fakeClient(pageOf()));
  await settings.show();
  await settings.setCategory('systemOne');
  const host = document.createElement('div');
  document.body.append(host);
  const app = createApp(Settings, { settings, pages: [] });
  app.mount(host);
  await flush();

  const list = host.querySelector<HTMLElement>('[data-testid="list-systemOne.light"]')!;
  await openSelect(list);
  const escape = () => {
    list.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    );
    return flush();
  };
  await escape();
  expect(list.getAttribute('aria-expanded')).toBe('false');
  expect(settings.state.open).toBe(true);
  expect(document.activeElement).toBe(list);
  await escape();
  expect(settings.state.open).toBe(false);
  app.unmount();
});

function roomPage(): Page {
  const page = pageOf();
  const row = page.settings.find((item) => item.key === 'machine.points')!;
  row.value = '75%';
  row.room = {
    ...row.room!,
    custom: true,
    current: { percent: 75, text: 'About the file.', note: 'Set in your config file.' },
    position: 80,
  };
  return page;
}

test('the room slider says each share while it moves and writes it on release', async () => {
  const writes: unknown[] = [];
  const base = fakeClient(roomPage());
  const settings = createSettings(device());
  settings.attach({
    ...base,
    async request(method: string, params: Record<string, unknown>) {
      if (method === 'settings.set' || method === 'settings.reset') writes.push(params.value);
      return base.request(method as never, params as never);
    },
  } as unknown as Client);
  await settings.show();
  await settings.setCategory('machine');
  const host = document.createElement('div');
  document.body.append(host);
  const app = createApp(Settings, { settings, pages: [] });
  app.mount(host);
  await flush();
  const find = <T extends HTMLElement>(id: string) =>
    host.querySelector<T>(`[data-testid="${id}"]`)!;
  const slider = find<HTMLInputElement>('room-slider');
  const told = () => find('room-told').textContent;

  expect(find('room-percent').textContent).toBe('75%');
  expect(told()).toContain('Set in your config file.');
  slider.value = '50';
  slider.dispatchEvent(new Event('input'));
  await flush();
  expect(find('room-percent').textContent).toBe('50%');
  expect(told()).toContain('Up to about 8 threads');
  expect(told()).not.toContain('config file');
  expect(writes).toEqual([]);

  slider.dispatchEvent(new Event('change'));
  await flush();
  expect(writes).toEqual(['50%']);

  find<HTMLButtonElement>('room-automatic').click();
  await flush();
  expect(writes).toEqual(['50%', undefined]);
  app.unmount();
});

test('a refused room write puts the slider back', async () => {
  const settings = createSettings(device());
  settings.attach(refusing(fakeClient(roomPage())));
  await settings.show();
  await settings.setCategory('machine');
  const host = document.createElement('div');
  document.body.append(host);
  const app = createApp(Settings, { settings, pages: [] });
  app.mount(host);
  await flush();
  const slider = host.querySelector<HTMLInputElement>('[data-testid="room-slider"]')!;

  slider.value = '30';
  slider.dispatchEvent(new Event('input'));
  slider.dispatchEvent(new Event('change'));
  await vi.waitFor(() => expect(settings.state.error).toBe('The server refused.'), LONG);
  await flush();
  expect(slider.value).toBe('80');
  expect(host.querySelector('[data-testid="room-percent"]')!.textContent).toBe('75%');
  app.unmount();
});

function roomOf(percent: number, position: number) {
  const row = roomPage().settings.find((item) => item.key === 'machine.points')!;
  row.value = `${percent}%`;
  row.room = { ...row.room!, current: { percent, text: 'Now.', note: null }, position };
  const props = reactive({ row, settings: { change: vi.fn(async () => true) } });
  const scope = effectScope();
  const room = scope.run(() => useRoom(props as never))!;
  return { props, room, scope };
}

test('a slider dragged back to its start hides no later value', async () => {
  const { props, room, scope } = roomOf(80, 80);
  room.drag(50);
  expect(room.shown.value).toMatchObject({ percent: 50, position: 50 });
  // No change event follows.
  room.drag(80);
  props.row.value = '100%';
  props.row.room = {
    ...props.row.room!,
    current: { percent: 100, text: 'All.', note: null },
    position: 100,
  };
  expect(room.shown.value).toMatchObject({ percent: 100, position: 100 });

  room.drag(50);
  props.row.value = '70%';
  props.row.room = {
    ...props.row.room,
    current: { percent: 70, text: 'Less.', note: null },
    position: 70,
  };
  await nextTick();
  expect(room.shown.value).toMatchObject({ percent: 70, position: 70 });
  scope.stop();
});

test('a key pushed against the end brings a value past it back to that end', () => {
  const { props, room, scope } = roomOf(182, 100);
  room.push('ArrowLeft');
  room.push('Tab');
  expect(props.settings.change).not.toHaveBeenCalled();
  room.push('End');
  expect(props.settings.change).toHaveBeenCalledWith('machine.points', '100%');
  scope.stop();

  const at = roomOf(100, 100);
  at.room.push('End');
  expect(at.props.settings.change).not.toHaveBeenCalled();
  at.scope.stop();
});

test('Ctrl+Z undoes from the slider', () => {
  const slider = document.createElement('input');
  slider.type = 'range';
  expect(isTextField(slider)).toBe(false);
});

// The Settings window on a client whose writes are refused with `refusal`.
async function applyCheck(refusal: () => Error, change: (page: Page) => void = () => {}) {
  const page = pageOf();
  change(page);
  const base = fakeClient(page);
  const file = { value: null as string | null };
  const settings = createSettings(device());
  settings.attach({
    ...base,
    async request(method: string, params: Record<string, unknown>) {
      if (method === 'settings.set' || method === 'settings.reset') throw refusal();
      const answer = await base.request(method as never, params as never);
      if (method === 'settings.list' && file.value !== null) {
        const row = (answer as Page).settings.find((item) => item.key === 'apply.check')!;
        row.value = row.typed = file.value;
      }
      return answer;
    },
  } as unknown as Client);
  await settings.show();
  await settings.setCategory('general');
  const host = document.createElement('div');
  document.body.append(host);
  const app = createApp(Settings, { settings, pages: [] });
  app.mount(host);
  await flush();
  const field = () => host.querySelector<HTMLInputElement>('[data-testid="text-apply.check"]')!;
  const type = (value: string) => {
    field().value = value;
    field().dispatchEvent(new Event('input'));
    field().dispatchEvent(new Event('change'));
  };
  const refused = () =>
    vi.waitFor(() => {
      expect(settings.state.loading).toBe(false);
      expect(host.querySelector('[data-testid="setting-refused"]')).not.toBeNull();
    }, LONG);
  return { app, host, settings, file, field, type, refused };
}

test('a refused reset puts the value in force back in its field', async () => {
  const window = await applyCheck(
    () => new Error('The server refused.'),
    (page) => {
      const row = page.settings.find((item) => item.key === 'apply.check')!;
      Object.assign(row, { value: 'mine', typed: 'mine', inherited: '', reset: 'Back' });
    },
  );
  window.host.querySelector<HTMLButtonElement>('[data-testid="reset-apply.check"]')!.click();
  await window.refused();
  await flush();
  expect(window.field().value).toBe('mine');
  window.app.unmount();
});

test('a value typed as the connection drops stays in its field', async () => {
  const window = await applyCheck(() => new ProtocolError(ERROR_CODES.SERVER_UNAVAILABLE, 'gone'));
  window.type('typed');
  await flush();
  window.settings.attach(fakeClient(pageOf()));
  await window.refused();
  await flush();
  expect(window.field().value).toBe('typed');
  window.app.unmount();
});

test('a refused text stays over what the file now says', async () => {
  const window = await applyCheck(() => new Error('bad'));
  window.type('nope');
  await window.refused();
  window.file.value = 'byhand';
  await window.settings.load();
  await flush();
  expect(window.settings.rows().find((item) => item.key === 'apply.check')!.value).toBe('byhand');
  expect(window.field().value).toBe('nope');
  window.app.unmount();
});

test('Custom shows the custom share while it is on its way', async () => {
  const page = roomPage();
  const row = page.settings.find((item) => item.key === 'machine.points')!;
  Object.assign(row, { value: row.inherited });
  row.room = { ...row.room!, custom: false };
  const base = fakeClient(page);
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  const settings = createSettings(device());
  settings.attach({
    ...base,
    async request(method: string, params: Record<string, unknown>) {
      if (method === 'settings.set') await held;
      return base.request(method as never, params as never);
    },
  } as unknown as Client);
  await settings.show();
  const sent = settings.change('machine.points', '100%');
  const full = row.room.choices.find((choice) => choice.percent === 100)!;
  expect(settings.rows().find((item) => item.key === 'machine.points')!.room).toMatchObject({
    custom: true,
    position: 100,
    current: { percent: 100, text: full.text, note: null },
  });
  release();
  await sent;
});
