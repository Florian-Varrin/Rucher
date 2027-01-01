// @vitest-environment happy-dom
import type { Client, MethodResult } from '@rucher/protocol';
import settingsListGlobal from '@rucher/protocol/fixtures/settings.list.global.json' with { type: 'json' };
import { createApp, nextTick } from 'vue';
import { afterEach, expect, test } from 'vite-plus/test';
import { createTimes } from '../src/chat/times.ts';
import { createLayout } from '../src/layout/layout.ts';
import Settings from '../src/settings/Settings.vue';
import { createSettings } from '../src/settings/store.ts';
import { createVim } from '../src/ui/vim.ts';

type Page = MethodResult<'settings.list'>;
type File = MethodResult<'instructions.show'>;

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

function device() {
  const storage = memory();
  return {
    vim: createVim(storage),
    layout: createLayout(storage),
    times: createTimes(storage),
  };
}

function filesOf(workspace?: string): File[] {
  if (workspace === 'mill') {
    return [
      {
        id: 'AGENTS.md',
        path: '/tmp/mill/AGENTS.md',
        label: 'AGENTS.md',
        editable: true,
        group: 'This workspace',
        note: 'All repos',
        exists: true,
        text: '# mill\n',
        revision: 'm',
      },
    ];
  }
  if (workspace) {
    return [
      {
        id: 'AGENTS.md',
        path: '/tmp/shop/AGENTS.md',
        label: 'AGENTS.md',
        editable: true,
        group: 'This workspace',
        note: 'All repos',
        exists: true,
        text: '# shop\n',
        revision: 'a',
      },
      {
        id: 'repos/shop-api.md',
        path: '/tmp/shop/repos/shop-api.md',
        label: 'shop-api',
        editable: true,
        group: 'Your notes by repo',
        note: 'Nothing yet',
        exists: false,
        text: '',
        revision: 'b',
      },
      {
        id: 'repo:shop-api',
        path: '/tmp/shop-api/AGENTS.md',
        label: 'shop-api/AGENTS.md',
        editable: false,
        group: 'Found in the repos',
        note: 'Listed to every agent',
        exists: true,
        text: 'api rules\n',
        revision: 'c',
      },
    ];
  }
  return [
    {
      id: 'rules/plan.md',
      path: '/tmp/rules/plan.md',
      label: 'plan',
      editable: true,
      group: 'Rules for every agent',
      note: 'Global',
      exists: true,
      text: 'Plan first\n',
      revision: '1',
    },
    {
      id: 'rules/review.md',
      path: '/tmp/rules/review.md',
      label: 'review',
      editable: true,
      group: 'Rules for every agent',
      note: 'Global',
      exists: true,
      text: 'Review first\n',
      revision: '2',
    },
  ];
}

function fakeClient() {
  const texts = new Map<string, File>();
  const keyOf = (workspace: string | undefined, id: string) => `${workspace ?? ''}\n${id}`;
  for (const file of filesOf()) texts.set(keyOf(undefined, file.id), structuredClone(file));
  for (const file of filesOf('shop')) texts.set(keyOf('shop', file.id), structuredClone(file));
  for (const file of filesOf('mill')) texts.set(keyOf('mill', file.id), structuredClone(file));
  const saved: { workspace: string | undefined; id: string; text: string }[] = [];
  const listeners: ((event: { workspace: string | null }) => void)[] = [];
  let failList = false;
  let failShow = false;
  let hold: Promise<void> | undefined;
  const emit = (workspace: string | null) => {
    for (const listener of listeners) listener({ workspace });
  };
  const client = {
    saved,
    failList: (on: boolean) => {
      failList = on;
    },
    failShow: (on: boolean) => {
      failShow = on;
    },
    holdSave: (wait?: Promise<void>) => {
      hold = wait;
    },
    emit,
    handEdit(workspace: string | undefined, id: string, text: string) {
      const current = texts.get(keyOf(workspace, id)) ?? {
        ...filesOf()[0]!,
        id,
        label: id.replace(/^rules\//, '').replace(/\.md$/, ''),
        path: `/tmp/${id}`,
        text: '',
        revision: '0',
        exists: false,
      };
      texts.set(keyOf(workspace, id), {
        ...current,
        text,
        exists: true,
        revision: `${current.revision}+`,
      });
      emit(workspace ?? null);
    },
    remove(workspace: string | undefined, id: string) {
      texts.delete(keyOf(workspace, id));
      emit(workspace ?? null);
    },
    textOf(workspace: string | undefined, id: string) {
      return texts.get(keyOf(workspace, id))?.text;
    },
    isClosed: false,
    close() {},
    onClose() {},
    on(event: string, listener: (payload: { workspace: string | null }) => void) {
      if (event === 'instructions.changed') listeners.push(listener);
      return () => {};
    },
    async request(method: string, params: Record<string, unknown>) {
      if (method === 'settings.list') {
        return structuredClone(settingsListGlobal.response.result as Page);
      }
      if (method === 'kinds.list') return { defaults: {}, kinds: [] };
      if (method === 'presets.list') return { presets: [], problems: [], warnings: [] };
      const workspace = typeof params.workspace === 'string' ? params.workspace : undefined;
      if (method === 'instructions.list') {
        if (failList) throw new Error('list failed');
        return {
          files: [...texts.values()]
            .filter((file) => {
              const key = [...texts.entries()].find(([, held]) => held === file)?.[0] ?? '';
              return key.startsWith(`${workspace ?? ''}\n`);
            })
            .map((file) => {
              const { text: _text, revision: _revision, ...rest } = file;
              return rest;
            }),
        };
      }
      if (method === 'instructions.show') {
        if (failShow) throw new Error('show failed');
        const id = String(params.id);
        const file = texts.get(keyOf(workspace, id));
        if (file) return structuredClone(file);
        if (!workspace && id.startsWith('rules/')) {
          return {
            ...filesOf()[0]!,
            id,
            label: id.replace(/^rules\//, '').replace(/\.md$/, ''),
            path: `/tmp/${id}`,
            exists: false,
            text: '',
            revision: '0',
          };
        }
        throw new Error(`Unknown instruction file: ${id}`);
      }
      if (method === 'instructions.save') {
        if (hold) await hold;
        const id = String(params.id);
        const text = typeof params.text === 'string' ? params.text : '';
        const current = texts.get(keyOf(workspace, id)) ?? {
          ...filesOf()[0]!,
          id,
          label: id.replace(/^rules\//, '').replace(/\.md$/, ''),
          path: `/tmp/${id}`,
          text: '',
          revision: '0',
          exists: false,
        };
        if (!current.editable) throw new Error('Repo instruction files are listed, never written');
        if (typeof params.revision === 'string' && params.revision !== current.revision) {
          throw new Error('The file changed since it was read');
        }
        const next = { ...current, text, exists: true, revision: `${current.revision}s` };
        texts.set(keyOf(workspace, id), next);
        saved.push({ workspace, id, text });
        emit(workspace ?? null);
        return next;
      }
      if (method === 'instructions.rename') {
        const from = String(params.id);
        const to = String(params.to);
        const current = texts.get(keyOf(undefined, from));
        if (!current) throw new Error(`Unknown instruction file: ${from}`);
        texts.delete(keyOf(undefined, from));
        const next = {
          ...current,
          id: to,
          path: `/tmp/${to}`,
          label: to.replace(/^rules\//, '').replace(/\.md$/, ''),
        };
        texts.set(keyOf(undefined, to), next);
        emit(null);
        return next;
      }
      if (method === 'instructions.delete') {
        const id = String(params.id);
        const current = texts.get(keyOf(undefined, id));
        if (!current) throw new Error(`Unknown instruction file: ${id}`);
        texts.delete(keyOf(undefined, id));
        emit(null);
        return { ...current, exists: false };
      }
      throw new Error(`unexpected ${method}`);
    },
  };
  return client as unknown as Client & typeof client;
}

async function flush(): Promise<void> {
  await nextTick();
  await Promise.resolve();
  await nextTick();
}

async function openInstructions(page?: string) {
  const client = fakeClient();
  const settings = createSettings(device());
  settings.attach(client);
  await settings.show(page);
  await settings.setCategory('instructions');
  await flush();
  return { client, settings };
}

afterEach(() => {
  document.body.replaceChildren();
});

test('global rules can be edited and saved from the Instructions page', async () => {
  const { client, settings } = await openInstructions();
  expect(settings.state.instructions.map((item) => item.id)).toEqual([
    'rules/plan.md',
    'rules/review.md',
  ]);
  expect(settings.state.draft).toBe('Plan first\n');
  settings.setDraft('Plan twice\n');
  expect(await settings.saveInstruction()).toBe(true);
  expect(client.saved).toEqual([
    { workspace: undefined, id: 'rules/plan.md', text: 'Plan twice\n' },
  ]);
  expect(settings.state.message).toContain('Saved to');
});

test('a workspace page lists AGENTS.md, notes by repo, and repo files that stay read-only', async () => {
  const { settings } = await openInstructions('shop');
  expect(settings.state.instructions.map((item) => [item.group, item.label, item.layer])).toEqual([
    ['This workspace', 'AGENTS.md', 'All repos'],
    ['Your notes by repo', 'shop-api', 'Nothing yet'],
    ['Found in the repos', 'shop-api/AGENTS.md', 'Listed to every agent'],
  ]);
  await settings.select('repo:shop-api');
  expect(settings.state.instruction?.editable).toBe(false);
  expect(settings.state.draft).toBe('api rules\n');
  settings.setDraft('changed\n');
  expect(await settings.saveInstruction()).toBe(false);
  expect(settings.state.instruction?.text).toBe('api rules\n');
});

test('the Instructions window shows the editor and keeps a repo file read-only', async () => {
  const settings = createSettings(device());
  settings.attach(fakeClient());
  const host = document.createElement('div');
  document.body.append(host);
  const app = createApp(Settings, { settings, pages: ['shop'] });
  app.mount(host);
  await settings.show();
  await settings.setCategory('instructions');
  await flush();
  expect(host.querySelector('[data-testid="instructions-pane"]')).toBeTruthy();
  expect(host.querySelector('[data-testid="frame-add"]')).toBeTruthy();
  expect(host.textContent).toContain('Rules for every agent');
  expect(host.querySelector('[data-testid="instruction-text"]')).toBeTruthy();

  await settings.setPage('shop');
  await settings.setCategory('instructions');
  await flush();
  expect(host.textContent).toContain('This workspace');
  expect(host.textContent).toContain('Your notes by repo');
  expect(host.textContent).toContain('Found in the repos');
  await settings.select('repo:shop-api');
  await flush();
  expect(host.textContent).toContain('Belongs to the repo. Rucher never writes in it.');
  expect(host.textContent).toContain('Before you work in shop-api, read shop-api/AGENTS.md.');
  expect(host.querySelector('[data-testid="instruction-open"]')).toBeNull();
  expect(host.querySelector('[data-testid="instruction-name"]')).toBeNull();
  app.unmount();
});

test('a file changed by hand reloads without a restart', async () => {
  const { client, settings } = await openInstructions();
  client.handEdit(undefined, 'rules/plan.md', 'Edited by hand\n');
  await flush();
  expect(settings.state.draft).toBe('Edited by hand\n');
});

test('a dirty draft keeps its revision when the file changes on disk', async () => {
  const { client, settings } = await openInstructions();
  settings.setDraft('Mine\n');
  client.handEdit(undefined, 'rules/plan.md', 'Theirs\n');
  await flush();
  expect(settings.state.draft).toBe('Mine\n');
  expect(settings.state.instruction?.revision).toBe('1');
  expect(settings.state.disk?.text).toBe('Theirs\n');
  expect(await settings.saveInstruction()).toBe(false);
  expect(client.textOf(undefined, 'rules/plan.md')).toBe('Theirs\n');
  await settings.keepMine();
  expect(client.textOf(undefined, 'rules/plan.md')).toBe('Mine\n');
});

test('a refused save stays on the file and does not write another workspace', async () => {
  const { client, settings } = await openInstructions('shop');
  settings.setDraft('Shop draft\n');
  client.handEdit('shop', 'AGENTS.md', 'Shop by hand\n');
  await flush();
  expect(await settings.saveInstruction()).toBe(false);
  expect(client.textOf('shop', 'AGENTS.md')).toBe('Shop by hand\n');
  await settings.setPage('mill');
  expect(settings.state.page).toBe('shop');
  expect(settings.state.draft).toBe('Shop draft\n');
  expect(client.textOf('mill', 'AGENTS.md')).toBe('# mill\n');
  await settings.select('repos/shop-api.md');
  expect(settings.state.selected).toBe('AGENTS.md');
  await settings.setCategory('general');
  expect(settings.state.category).toBe('instructions');
});

test('a failed list or show keeps the dirty draft', async () => {
  const { client, settings } = await openInstructions();
  settings.setDraft('Still mine\n');
  client.failList(true);
  client.emit(null);
  await flush();
  expect(settings.state.draft).toBe('Still mine\n');
  expect(settings.state.selected).toBe('rules/plan.md');
  expect(settings.state.error).toBe('list failed');
  client.failList(false);
  client.failShow(true);
  client.emit(null);
  await flush();
  expect(settings.state.draft).toBe('Still mine\n');
  expect(settings.state.error).toBe('show failed');
  client.failShow(false);
  client.remove(undefined, 'rules/plan.md');
  await flush();
  expect(settings.state.draft).toBe('Still mine\n');
  expect(settings.state.selected).toBe('rules/plan.md');
});

test('text typed while a save is in flight is kept', async () => {
  const { client, settings } = await openInstructions();
  let release!: () => void;
  client.holdSave(
    new Promise<void>((resolve) => {
      release = resolve;
    }),
  );
  settings.setDraft('First\n');
  const saving = settings.saveInstruction();
  await flush();
  settings.setDraft('Second\n');
  client.holdSave();
  release();
  expect(await saving).toBe(true);
  expect(settings.state.draft).toBe('Second\n');
  expect(client.textOf(undefined, 'rules/plan.md')).toBe('Second\n');
});

test('overlapping saves wait and write the latest draft', async () => {
  const { client, settings } = await openInstructions();
  let release!: () => void;
  client.holdSave(
    new Promise<void>((resolve) => {
      release = resolve;
    }),
  );
  settings.setDraft('One\n');
  const first = settings.saveInstruction();
  await flush();
  settings.setDraft('Two\n');
  const second = settings.saveInstruction();
  client.holdSave();
  release();
  expect(await first).toBe(true);
  expect(await second).toBe(true);
  expect(client.saved.map((item) => item.text)).toEqual(['One\n', 'Two\n']);
  expect(settings.state.error).toBeNull();
});

test('delete is undoable with the typed draft, and rename clears undo', async () => {
  const { client, settings } = await openInstructions();
  settings.setDraft('Plan twice\n');
  expect(await settings.saveInstruction()).toBe(true);
  settings.setDraft('Unsaved\n');
  await settings.deleteInstruction();
  expect(client.textOf(undefined, 'rules/plan.md')).toBeUndefined();
  await settings.undo();
  expect(client.textOf(undefined, 'rules/plan.md')).toBe('Unsaved\n');
  expect(settings.state.draft).toBe('Unsaved\n');

  settings.setDraft('Renamed text\n');
  expect(await settings.saveInstruction()).toBe(true);
  expect(settings.state.undo).toBeTruthy();
  await settings.renameInstruction('plan-b');
  expect(client.textOf(undefined, 'rules/plan.md')).toBeUndefined();
  expect(settings.state.undo).toBeNull();
  await settings.undo();
  expect(client.textOf(undefined, 'rules/plan-b.md')).toBe('Renamed text\n');
  expect(client.textOf(undefined, 'rules/plan.md')).toBeUndefined();
});

test('undo leaves a later hand edit alone', async () => {
  const { client, settings } = await openInstructions();
  settings.setDraft('Plan twice\n');
  expect(await settings.saveInstruction()).toBe(true);
  client.handEdit(undefined, 'rules/plan.md', 'Edited by hand\n');
  await flush();
  await settings.undo();
  expect(client.textOf(undefined, 'rules/plan.md')).toBe('Edited by hand\n');
  expect(settings.state.error).toBe('The file changed since it was read');

  await settings.deleteInstruction();
  client.handEdit(undefined, 'rules/plan.md', 'Made again\n');
  await settings.undo();
  expect(client.textOf(undefined, 'rules/plan.md')).toBe('Made again\n');
  expect(settings.state.error).toBe('The file changed since it was read');
});

test('Settings closes when the draft cannot be saved, and Discard drops it', async () => {
  const { client, settings } = await openInstructions();
  settings.setDraft('Mine\n');
  client.handEdit(undefined, 'rules/plan.md', 'Theirs\n');
  await flush();
  expect(await settings.saveInstruction()).toBe(false);
  await settings.hide();
  expect(settings.state.open).toBe(false);
  await settings.show();
  await settings.setCategory('instructions');
  await flush();
  expect(settings.state.draft).toBe('Mine\n');
  expect(settings.state.error).toBeTruthy();
  await settings.discardDraft();
  expect(settings.state.draft).toBe('Theirs\n');
  await settings.setCategory('general');
  expect(settings.state.category).toBe('general');
});

test('clicking the selected instruction reads the file again', async () => {
  const { client, settings } = await openInstructions();
  const host = document.createElement('div');
  document.body.append(host);
  const app = createApp(Settings, { settings, pages: [] });
  app.mount(host);
  await flush();
  client.failShow(true);
  host.querySelector<HTMLElement>('[data-testid="frame-rules/plan.md"]')!.click();
  await flush();
  expect(settings.state.error).toBe('show failed');
  expect(settings.state.selected).toBe('rules/plan.md');
  client.failShow(false);
  host.querySelector<HTMLElement>('[data-testid="frame-rules/plan.md"]')!.click();
  await flush();
  expect(settings.state.instruction?.text).toBe('Plan first\n');
  expect(settings.state.draft).toBe('Plan first\n');
  expect(settings.state.error).toBeNull();
  app.unmount();
});

test('a successful re-read keeps a refused draft reason', async () => {
  const { client, settings } = await openInstructions();
  settings.setDraft('Mine\n');
  client.handEdit(undefined, 'rules/plan.md', 'Theirs\n');
  expect(await settings.saveInstruction()).toBe(false);
  const refusal = settings.state.error;
  expect(refusal).toBeTruthy();
  client.failShow(true);
  await settings.select('rules/plan.md');
  expect(settings.state.error).toBe('show failed');
  client.failShow(false);
  await settings.select('rules/plan.md');
  expect(settings.state.draft).toBe('Mine\n');
  expect(settings.state.error).toBe(refusal);
});

test('the reason a draft was refused goes with the draft, and stays on its page', async () => {
  const { client, settings } = await openInstructions();
  const refuse = async () => {
    settings.setDraft('Mine\n');
    client.handEdit(undefined, 'rules/plan.md', 'Theirs\n');
    expect(await settings.saveInstruction()).toBe(false);
    await settings.hide();
  };
  await refuse();
  await settings.show('shop');
  expect(settings.state.error).toBeNull();
  await settings.hide();
  await settings.show(null);
  expect(settings.state.error).toBeTruthy();
  await settings.setCategory('instructions');
  settings.takeFile();
  settings.setDraft('Again\n');
  settings.setDraft('Theirs\n');
  await settings.hide();
  await settings.show();
  expect(settings.state.error).toBeNull();
});
