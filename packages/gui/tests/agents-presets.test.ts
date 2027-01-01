// @vitest-environment happy-dom
import type { Client, MethodResult } from '@rucher/protocol';
import kindsShow from '@rucher/protocol/fixtures/kinds.show.json' with { type: 'json' };
import presetsShow from '@rucher/protocol/fixtures/presets.show.json' with { type: 'json' };
import settingsListGlobal from '@rucher/protocol/fixtures/settings.list.global.json' with { type: 'json' };
import { createApp, nextTick } from 'vue';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { LONG } from '../../system/tests/patience.ts';
import { createTimes } from '../src/chat/times.ts';
import { createLayout } from '../src/layout/layout.ts';
import Settings from '../src/settings/Settings.vue';
import { createSettings } from '../src/settings/store.ts';
import { createVim } from '../src/ui/vim.ts';

type Page = MethodResult<'settings.list'>;
type KindShow = MethodResult<'kinds.show'>;
type PresetShow = MethodResult<'presets.show'>;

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

async function flush(): Promise<void> {
  await nextTick();
  await Promise.resolve();
  await nextTick();
}

function fakeClient(): Client {
  const page = structuredClone(settingsListGlobal.response.result as Page);
  let kindCustom = false;
  let presetCustom = false;
  const kindBase = structuredClone(kindsShow.response.result as KindShow);
  const presetBase = structuredClone(presetsShow.response.result as PresetShow);
  return {
    isClosed: false,
    close() {},
    onClose() {},
    on() {
      return () => {};
    },
    async request(method: string, params: Record<string, unknown>) {
      if (method === 'settings.list') return structuredClone(page);
      if (method === 'kinds.list') {
        return {
          defaults: {},
          kinds: [
            {
              name: 'plan',
              layer: kindCustom ? 'user' : 'built-in',
              abbr: 'pl',
            },
          ],
        };
      }
      if (method === 'presets.list') {
        return {
          presets: [{ name: 'feature', layer: presetCustom ? 'user' : 'built-in' }],
          problems: [],
          warnings: [],
        };
      }
      if (method === 'instructions.list') return { files: [] };
      if (method === 'kinds.show') {
        if (!kindCustom) return structuredClone(kindBase);
        return {
          ...structuredClone(kindBase),
          path: '/home/dev/.config/rucher/kinds/plan.md',
          chain: [
            { name: 'plan', layer: 'user', path: '/home/dev/.config/rucher/kinds/plan.md' },
            { name: 'plan', layer: 'built-in', path: null },
          ],
          file: { extends: 'plan', fields: {}, body: '' },
          raw: '---\nname: plan\nextends: plan\n---\n',
        };
      }
      if (method === 'presets.show') {
        if (!presetCustom) return structuredClone(presetBase);
        return {
          ...structuredClone(presetBase),
          path: '/home/dev/.config/rucher/presets/feature.md',
          chain: [
            {
              name: 'feature',
              layer: 'user',
              path: '/home/dev/.config/rucher/presets/feature.md',
            },
            { name: 'feature', layer: 'built-in', path: null },
          ],
          file: { extends: 'feature', fields: {}, body: '' },
          raw: '---\nname: feature\nextends: feature\n---\n',
        };
      }
      if (method === 'kinds.customize') {
        kindCustom = true;
        return {
          name: 'plan',
          layer: 'user',
          path: '/home/dev/.config/rucher/kinds/plan.md',
          created: true,
        };
      }
      if (method === 'presets.customize') {
        presetCustom = true;
        return {
          name: 'feature',
          layer: 'user',
          path: '/home/dev/.config/rucher/presets/feature.md',
          created: true,
        };
      }
      if (method === 'kinds.delete') {
        kindCustom = false;
        return { name: 'plan', layer: 'user', path: '/home/dev/.config/rucher/kinds/plan.md' };
      }
      if (method === 'presets.delete') {
        presetCustom = false;
        return {
          name: 'feature',
          layer: 'user',
          path: '/home/dev/.config/rucher/presets/feature.md',
        };
      }
      if (method === 'kinds.check' || method === 'presets.check') {
        return { problems: [], resolved: null, sources: null, preview: '', warnings: [] };
      }
      if (method === 'kinds.save' || method === 'presets.save') {
        return {
          name: String(params.name),
          layer: 'user',
          path: '/tmp/x.md',
          created: false,
        };
      }
      throw new Error(`unexpected ${method}`);
    },
  } as unknown as Client;
}

afterEach(() => {
  document.body.replaceChildren();
});

test('Default lists run, effort and allowed, and a type can be customized then put back', async () => {
  const settings = createSettings(device());
  settings.attach(fakeClient());
  const host = document.createElement('div');
  document.body.append(host);
  createApp(Settings, { settings, pages: ['shop'] }).mount(host);
  await settings.show();
  await settings.setCategory('agents');
  await settings.load();
  await flush();
  expect(host.querySelector('[data-setting="run.default"]')).toBeTruthy();
  expect(host.querySelector('[data-setting="run.effort"]')).toBeTruthy();
  expect(host.querySelector('[data-setting="run.allowed"]')).toBeTruthy();

  host.querySelector<HTMLElement>('[data-testid="frame-plan"]')!.click();
  await vi.waitFor(() => {
    expect(host.querySelector('[data-testid="settings-customize"]')).toBeTruthy();
  }, LONG);
  const customize = host.querySelector<HTMLButtonElement>('[data-testid="settings-customize"]')!;
  expect(customize.tabIndex).toBe(0);
  customize.focus();
  customize.click();
  await vi.waitFor(() => {
    expect(host.querySelector('[data-testid="settings-preview"]')?.textContent).toContain(
      'extends: plan',
    );
    expect(host.querySelector<HTMLTextAreaElement>('[data-testid="settings-prompt"]')?.value).toBe(
      (kindsShow.response.result as KindShow).kind?.contract,
    );
  }, LONG);
  const back = host.querySelector<HTMLButtonElement>('[data-testid="settings-delete"]')!;
  expect(back.textContent).toContain('Go back to built-in');
  back.focus();
  back.click();
  await vi.waitFor(() => {
    expect(host.querySelector('[data-testid="settings-customize"]')).toBeTruthy();
  }, LONG);
});

test('the feature preset can be customized and put back from the keyboard', async () => {
  const settings = createSettings(device());
  settings.attach(fakeClient());
  const host = document.createElement('div');
  document.body.append(host);
  createApp(Settings, { settings, pages: ['shop'] }).mount(host);
  await settings.show();
  await settings.setCategory('presets');
  await settings.load();
  await flush();
  const customize = host.querySelector<HTMLButtonElement>('[data-testid="settings-customize"]')!;
  customize.focus();
  expect(document.activeElement).toBe(customize);
  customize.click();
  await vi.waitFor(() => {
    expect(host.querySelector('[data-testid="settings-preview"]')?.textContent).toContain(
      'extends: feature',
    );
    expect(host.querySelector<HTMLTextAreaElement>('[data-testid="settings-prompt"]')?.value).toBe(
      (presetsShow.response.result as PresetShow).preset?.text,
    );
  }, LONG);
  const back = host.querySelector<HTMLButtonElement>('[data-testid="settings-delete"]')!;
  back.focus();
  back.click();
  await vi.waitFor(() => {
    expect(host.querySelector('[data-testid="settings-customize"]')).toBeTruthy();
  }, LONG);
});

function ownKind(name: string, body: string, layer: 'user' | 'workspace' = 'user'): KindShow {
  const path = `/home/dev/.config/rucher/kinds/${name}.md`;
  return {
    kind: {
      name,
      layer,
      abbr: name.slice(0, 2),
      mode: 'fork',
      access: ['read-only'],
      target: 'none',
      produces: ['report'],
      supervisor: ['read'],
      then: ['inject'],
      contract: body,
    },
    path,
    chain: [{ name, layer, path }],
    sources: {
      abbr: name,
      mode: name,
      access: name,
      target: name,
      produces: name,
      supervisor: name,
      then: name,
      contract: name,
    },
    file: {
      extends: null,
      fields: {
        abbr: name.slice(0, 2),
        mode: 'fork',
        access: 'read-only',
        target: 'none',
        produces: ['report'],
        supervisor: ['read'],
        then: ['inject'],
      },
      body,
    },
    raw: `---\nname: ${name}\n---\n${body}\n`,
    valid: true,
  };
}

test(
  'a field and a prompt are saved, a refusal keeps the draft, a late show is dropped',
  { timeout: 15_000 },
  async () => {
    const saved: Record<string, unknown>[] = [];
    let refuse = false;
    let holdPlan: Promise<void> | undefined;
    let releasePlan: () => void = () => {};
    const page = structuredClone(settingsListGlobal.response.result as Page);
    const client = {
      isClosed: false,
      close() {},
      onClose() {},
      on() {
        return () => {};
      },
      async request(method: string, params: Record<string, unknown>) {
        if (method === 'settings.list') return structuredClone(page);
        if (method === 'kinds.list') {
          return {
            defaults: {},
            kinds: [
              { name: 'plan', layer: 'user', abbr: 'pl' },
              { name: 'audit', layer: 'user', abbr: 'au' },
            ],
          };
        }
        if (method === 'presets.list') {
          return { presets: [], problems: [], warnings: [] };
        }
        if (method === 'instructions.list') return { files: [] };
        if (method === 'kinds.show') {
          const name = String(params.name);
          if (name === 'plan' && holdPlan) await holdPlan;
          return ownKind(name, name === 'plan' ? 'Plan text.' : 'Audit text.');
        }
        if (method === 'kinds.check') {
          return { problems: [], resolved: null, sources: null, preview: 'preview', warnings: [] };
        }
        if (method === 'kinds.save') {
          if (refuse) throw new Error('kind plan not saved: produces is missing');
          saved.push(params);
          return { name: String(params.name), layer: 'user', path: '/tmp/x.md', created: false };
        }
        throw new Error(`unexpected ${method}`);
      },
    } as unknown as Client;
    const settings = createSettings(device());
    settings.attach(client);
    const host = document.createElement('div');
    document.body.append(host);
    createApp(Settings, { settings, pages: ['shop'] }).mount(host);
    await settings.show();
    await settings.setCategory('agents');
    await vi.waitFor(() => {
      expect(host.querySelector('[data-testid="frame-plan"]')).toBeTruthy();
    }, LONG);
    host.querySelector<HTMLElement>('[data-testid="frame-plan"]')!.click();
    await vi.waitFor(() => {
      expect(host.querySelector('[aria-label="Abbr"]')).toBeTruthy();
    }, LONG);
    const abbr = host.querySelector<HTMLInputElement>('[aria-label="Abbr"]')!;
    abbr.value = 'zz';
    abbr.dispatchEvent(new Event('change'));
    await vi.waitFor(() => {
      expect(saved.at(-1)).toMatchObject({ name: 'plan', fields: { abbr: 'zz' } });
    }, LONG);
    await vi.waitFor(() => expect(settings.state.loading).toBe(false), LONG);
    let prompt = host.querySelector<HTMLTextAreaElement>('[data-testid="settings-prompt"]')!;
    prompt.value = 'Changed prompt.';
    prompt.dispatchEvent(new Event('input'));
    prompt.dispatchEvent(new Event('change'));
    await vi.waitFor(() => {
      expect(saved.at(-1)).toMatchObject({ name: 'plan', body: 'Changed prompt.' });
    }, LONG);
    await vi.waitFor(() => expect(settings.state.loading).toBe(false), LONG);

    refuse = true;
    prompt = host.querySelector<HTMLTextAreaElement>('[data-testid="settings-prompt"]')!;
    prompt.value = 'Unsaved prompt.';
    prompt.dispatchEvent(new Event('input'));
    prompt.dispatchEvent(new Event('change'));
    await vi.waitFor(() => {
      expect(settings.state.error).toBe('kind plan not saved: produces is missing');
    }, LONG);
    expect(settings.state.definitionDraft?.body).toBe('Unsaved prompt.');
    await flush();
    expect(host.querySelector<HTMLTextAreaElement>('[data-testid="settings-prompt"]')!.value).toBe(
      'Unsaved prompt.',
    );

    refuse = false;
    await settings.select('plan');
    holdPlan = new Promise((resolve) => {
      releasePlan = resolve;
    });
    const late = settings.select('plan');
    await settings.select('audit');
    await vi.waitFor(() => {
      expect(settings.state.selected).toBe('audit');
      expect(settings.state.kind?.kind?.name).toBe('audit');
    }, LONG);
    releasePlan();
    holdPlan = undefined;
    await late;
    await flush();
    expect(settings.state.kind?.kind?.name).toBe('audit');
    const auditPrompt = host.querySelector<HTMLTextAreaElement>('[data-testid="settings-prompt"]')!;
    expect(auditPrompt.value).toBe('Audit text.');
  },
);

test(
  'a workspace page customizes a Global file and a rename keeps the new name selected',
  { timeout: 15_000 },
  async () => {
    let renamed = 'mine';
    let refuseRename = false;
    const page = structuredClone(settingsListGlobal.response.result as Page);
    const client = {
      isClosed: false,
      close() {},
      onClose() {},
      on() {
        return () => {};
      },
      async request(method: string, params: Record<string, unknown>) {
        if (method === 'settings.list') return structuredClone(page);
        if (method === 'kinds.list') {
          return { defaults: {}, kinds: [{ name: renamed, layer: 'user', abbr: 'mi' }] };
        }
        if (method === 'presets.list') {
          return { presets: [], problems: [], warnings: [] };
        }
        if (method === 'instructions.list') return { files: [] };
        if (method === 'kinds.show') {
          const own = ownKind(renamed, 'Mine.', 'user');
          own.chain.push({ name: 'review', layer: 'built-in', path: null });
          return own;
        }
        if (method === 'kinds.rename') {
          if (refuseRename) throw new Error('Cannot rename kind mine: used by preset notes');
          renamed = String(params.to);
          return { name: renamed, layer: 'user', path: `/tmp/${renamed}.md`, created: false };
        }
        throw new Error(`unexpected ${method}`);
      },
    } as unknown as Client;
    const settings = createSettings(device());
    settings.attach(client);
    const host = document.createElement('div');
    document.body.append(host);
    createApp(Settings, { settings, pages: ['shop'] }).mount(host);
    await settings.show();
    await settings.setCategory('agents');
    await settings.setPage('shop');
    await vi.waitFor(() => {
      expect(host.querySelector('[data-testid="frame-mine"]')).toBeTruthy();
    }, LONG);
    host.querySelector<HTMLElement>('[data-testid="frame-mine"]')!.click();
    await vi.waitFor(() => {
      expect(settings.state.selected).toBe('mine');
      expect(settings.state.kind?.chain[0]?.layer).toBe('user');
    }, LONG);
    await vi.waitFor(() => {
      expect(host.querySelector('[data-testid="settings-customize"]')).toBeTruthy();
    }, LONG);
    expect(host.textContent).toContain('Comes from Global, read-only on this page.');
    expect(host.querySelector('[data-testid="settings-keep"]')).toBeNull();

    await settings.setPage(null);
    await vi.waitFor(() => {
      expect(host.querySelector('[data-testid="frame-mine"]')).toBeTruthy();
    }, LONG);
    host.querySelector<HTMLElement>('[data-testid="frame-mine"]')!.click();
    await vi.waitFor(() => {
      expect(host.querySelector('[data-testid="settings-rename"]')).toBeTruthy();
    }, LONG);
    expect(host.querySelector('[data-testid="settings-delete"]')?.textContent).toContain('Delete');
    const rename = host.querySelector<HTMLInputElement>('[data-testid="settings-rename"]')!;
    refuseRename = true;
    rename.value = 'taken';
    rename.dispatchEvent(new Event('input'));
    rename.dispatchEvent(new Event('change'));
    await vi.waitFor(() => {
      expect(settings.state.error).toBe('Cannot rename kind mine: used by preset notes');
    }, LONG);
    expect(settings.state.selected).toBe('mine');
    refuseRename = false;
    rename.value = 'ours';
    rename.dispatchEvent(new Event('input'));
    rename.dispatchEvent(new Event('change'));
    await vi.waitFor(() => {
      expect(settings.state.selected).toBe('ours');
    }, LONG);
  },
);

function ownPreset(name: string, text: string): PresetShow {
  const path = `/home/dev/.config/rucher/presets/${name}.md`;
  return {
    preset: {
      name,
      layer: 'user',
      path,
      valid: true,
      kind: 'plan',
      mode: 'fork',
      run: null,
      level: null,
      text,
    },
    path,
    chain: [{ name, layer: 'user', path }],
    sources: { kind: name, run: null, mode: name, level: null, text: name },
    file: { extends: null, fields: { kind: 'plan', mode: 'fork' }, body: text },
    raw: `---\nname: ${name}\nkind: plan\n---\n${text}\n`,
    valid: true,
    warnings: [],
    choices: structuredClone((presetsShow.response.result as PresetShow).choices),
  };
}

test(
  'text typed during a save stays, a refused field keeps its text, a late definition does not seed the next draft',
  { timeout: 15_000 },
  async () => {
    const saved: Record<string, unknown>[] = [];
    let refuse = false;
    let holdSave: Promise<void> | undefined;
    let releaseSave: () => void = () => {};
    let saveStarted = 0;
    let holdAudit: Promise<void> | undefined;
    let releaseAudit: () => void = () => {};
    let plan = ownKind('plan', 'Plan text.');
    const page = structuredClone(settingsListGlobal.response.result as Page);
    const client = {
      isClosed: false,
      close() {},
      onClose() {},
      on() {
        return () => {};
      },
      async request(method: string, params: Record<string, unknown>) {
        if (method === 'settings.list') return structuredClone(page);
        if (method === 'kinds.list') {
          return {
            defaults: {},
            kinds: [
              { name: 'plan', layer: 'user', abbr: 'pl' },
              { name: 'audit', layer: 'user', abbr: 'au' },
            ],
          };
        }
        if (method === 'presets.list') {
          return { presets: [{ name: 'feature', layer: 'user' }], problems: [], warnings: [] };
        }
        if (method === 'instructions.list') return { files: [] };
        if (method === 'kinds.show') {
          const name = String(params.name);
          if (name === 'audit' && holdAudit) await holdAudit;
          return name === 'plan' ? structuredClone(plan) : ownKind('audit', 'Audit text.');
        }
        if (method === 'presets.show') return ownPreset('feature', 'Feature text.');
        if (method === 'kinds.check') {
          return { problems: [], resolved: null, sources: null, preview: 'preview', warnings: [] };
        }
        if (method === 'kinds.save') {
          saveStarted += 1;
          if (holdSave) await holdSave;
          if (refuse) throw new Error('kind plan not saved: abbr is missing');
          saved.push(params);
          if (params.name === 'plan') {
            plan = {
              ...plan,
              file: {
                ...plan.file!,
                fields: JSON.parse(
                  JSON.stringify({
                    ...plan.file!.fields,
                    ...(params.fields as Record<string, unknown>),
                  }),
                ) as Record<string, unknown>,
                body: String(params.body),
              },
              kind: { ...plan.kind!, contract: String(params.body) },
            };
          }
          return { name: String(params.name), layer: 'user', path: '/tmp/x.md', created: false };
        }
        throw new Error(`unexpected ${method}`);
      },
    } as unknown as Client;
    const settings = createSettings(device());
    settings.attach(client);
    const host = document.createElement('div');
    document.body.append(host);
    createApp(Settings, { settings, pages: ['shop'] }).mount(host);
    await settings.show();
    await settings.setCategory('agents');
    await vi.waitFor(() => {
      expect(host.querySelector('[data-testid="frame-plan"]')).toBeTruthy();
    }, LONG);
    host.querySelector<HTMLElement>('[data-testid="frame-plan"]')!.click();
    await vi.waitFor(() => {
      expect(host.querySelector('[data-testid="settings-prompt"]')).toBeTruthy();
    }, LONG);

    holdSave = new Promise((resolve) => {
      releaseSave = resolve;
    });
    let prompt = host.querySelector<HTMLTextAreaElement>('[data-testid="settings-prompt"]')!;
    prompt.value = 'ONE';
    prompt.dispatchEvent(new Event('input'));
    prompt.dispatchEvent(new Event('change'));
    await vi.waitFor(() => expect(saveStarted).toBe(1), LONG);
    prompt = host.querySelector<HTMLTextAreaElement>('[data-testid="settings-prompt"]')!;
    prompt.value = 'ONE TWO';
    prompt.dispatchEvent(new Event('input'));
    releaseSave();
    holdSave = undefined;
    await vi.waitFor(() => {
      expect(saved.at(-1)).toMatchObject({ name: 'plan', body: 'ONE' });
    }, LONG);
    await vi.waitFor(() => expect(settings.state.loading).toBe(false), LONG);
    await flush();
    expect(host.querySelector<HTMLTextAreaElement>('[data-testid="settings-prompt"]')!.value).toBe(
      'ONE TWO',
    );
    expect(settings.state.definitionDraft?.body).toBe('ONE TWO');
    expect(settings.state.definitionDraft?.dirtyBody).toBe(true);

    prompt = host.querySelector<HTMLTextAreaElement>('[data-testid="settings-prompt"]')!;
    prompt.value = 'ONE TWO';
    prompt.dispatchEvent(new Event('change'));
    await vi.waitFor(() => {
      expect(saved.at(-1)).toMatchObject({ name: 'plan', body: 'ONE TWO' });
    }, LONG);
    await vi.waitFor(() => expect(settings.state.loading).toBe(false), LONG);

    holdSave = new Promise((resolve) => {
      releaseSave = resolve;
    });
    const abbr = host.querySelector<HTMLInputElement>('[aria-label="Abbr"]')!;
    abbr.value = 'zz';
    abbr.dispatchEvent(new Event('change'));
    await vi.waitFor(() => expect(saveStarted).toBe(3), LONG);
    const start = host.querySelector<HTMLSelectElement>('[aria-label="Start"]')!;
    start.value = 'cold';
    start.dispatchEvent(new Event('change'));
    releaseSave();
    holdSave = undefined;
    await vi.waitFor(() => {
      expect(saved.at(-1)).toMatchObject({
        name: 'plan',
        fields: { abbr: 'zz', mode: 'cold' },
      });
    }, LONG);
    await vi.waitFor(() => expect(settings.state.loading).toBe(false), LONG);

    refuse = true;
    const abbrAgain = host.querySelector<HTMLInputElement>('[aria-label="Abbr"]')!;
    abbrAgain.value = 'yy';
    abbrAgain.dispatchEvent(new Event('change'));
    await vi.waitFor(() => {
      expect(settings.state.error).toBe('kind plan not saved: abbr is missing');
    }, LONG);
    await vi.waitFor(() => expect(settings.state.loading).toBe(false), LONG);
    await flush();
    expect(host.querySelector<HTMLInputElement>('[aria-label="Abbr"]')!.value).toBe('yy');
    expect(settings.state.definitionDraft?.fields.abbr).toBe('yy');
    refuse = false;

    holdAudit = new Promise((resolve) => {
      releaseAudit = resolve;
    });
    const pending = settings.select('audit');
    await vi.waitFor(() => expect(settings.state.selected).toBe('audit'), LONG);
    await flush();
    expect(host.querySelector('[data-testid="settings-editor"]')).toBeNull();
    settings.noteBody('typed too soon');
    await settings.setField('abbr', 'xx');
    releaseAudit();
    holdAudit = undefined;
    await pending;
    await vi.waitFor(() => {
      expect(settings.state.kind?.kind?.name).toBe('audit');
      expect(host.querySelector('[data-testid="settings-prompt"]')).toBeTruthy();
    }, LONG);
    expect(settings.state.definitionDraft?.body).toBe('Audit text.');
    expect(settings.state.definitionDraft?.fields.abbr).toBe('au');
    expect(settings.state.definitionDraft?.extends).toBeNull();
    const auditStart = host.querySelector<HTMLSelectElement>('[aria-label="Start"]')!;
    auditStart.value = 'cold';
    auditStart.dispatchEvent(new Event('change'));
    await vi.waitFor(() => {
      expect(saved.at(-1)).toMatchObject({
        name: 'audit',
        fields: { abbr: 'au', mode: 'cold' },
        body: 'Audit text.',
      });
      expect(saved.at(-1)).not.toHaveProperty('extends');
    }, LONG);

    await settings.setCategory('presets');
    await vi.waitFor(() => {
      expect(settings.state.preset?.preset?.name).toBe('feature');
    }, LONG);
    await settings.openDefinition();
    expect(settings.state.message).toBe('/home/dev/.config/rucher/presets/feature.md');
  },
);

function workspaceKind(workspace: string, abbr: string, body: string): KindShow {
  const shown = ownKind('plan', body, 'workspace');
  const path = `/home/dev/.config/rucher/workspaces/${workspace}/kinds/plan.md`;
  return {
    ...shown,
    path,
    chain: [{ name: 'plan', layer: 'workspace', path }],
    kind: { ...shown.kind!, abbr, layer: 'workspace' },
    file: { ...shown.file!, fields: { ...shown.file!.fields, abbr } },
  };
}

test(
  'the same type on two workspaces does not keep the previous page editable',
  { timeout: 15_000 },
  async () => {
    const saved: Record<string, unknown>[] = [];
    let holdBlog: Promise<void> | undefined;
    let releaseBlog: () => void = () => {};
    const page = structuredClone(settingsListGlobal.response.result as Page);
    const client = {
      isClosed: false,
      close() {},
      onClose() {},
      on() {
        return () => {};
      },
      async request(method: string, params: Record<string, unknown>) {
        if (method === 'settings.list') return structuredClone(page);
        if (method === 'kinds.list') {
          return { defaults: {}, kinds: [{ name: 'plan', layer: 'workspace', abbr: 'pl' }] };
        }
        if (method === 'presets.list') {
          return { presets: [], problems: [], warnings: [] };
        }
        if (method === 'instructions.list') return { files: [] };
        if (method === 'kinds.show') {
          const workspace = typeof params.workspace === 'string' ? params.workspace : '';
          if (workspace === 'blog' && holdBlog) await holdBlog;
          return workspace === 'blog'
            ? workspaceKind('blog', 'bl', 'Blog text.')
            : workspaceKind('shop', 'sh', 'Shop text.');
        }
        if (method === 'kinds.check') {
          return { problems: [], resolved: null, sources: null, preview: 'preview', warnings: [] };
        }
        if (method === 'kinds.save') {
          saved.push(params);
          return {
            name: String(params.name),
            layer: 'workspace',
            path: '/tmp/x.md',
            created: false,
          };
        }
        throw new Error(`unexpected ${method}`);
      },
    } as unknown as Client;
    const settings = createSettings(device());
    settings.attach(client);
    const host = document.createElement('div');
    document.body.append(host);
    createApp(Settings, { settings, pages: ['shop', 'blog'] }).mount(host);
    await settings.show();
    await settings.setCategory('agents');
    await settings.setPage('shop');
    await vi.waitFor(() => {
      expect(host.querySelector('[data-testid="frame-plan"]')).toBeTruthy();
    }, LONG);
    host.querySelector<HTMLElement>('[data-testid="frame-plan"]')!.click();
    await vi.waitFor(() => {
      expect(host.querySelector<HTMLInputElement>('[aria-label="Abbr"]')?.value).toBe('sh');
    }, LONG);

    holdBlog = new Promise((resolve) => {
      releaseBlog = resolve;
    });
    const moved = settings.setPage('blog');
    await vi.waitFor(() => expect(settings.state.page).toBe('blog'), LONG);
    await vi.waitFor(() => {
      expect(host.querySelector('[data-testid="frame-plan"]')).toBeTruthy();
    }, LONG);
    host.querySelector<HTMLElement>('[data-testid="frame-plan"]')!.click();
    await vi.waitFor(() => expect(settings.state.selected).toBe('plan'), LONG);
    await flush();
    expect(host.querySelector('[data-testid="settings-editor"]')).toBeNull();
    expect(settings.editable()).toBe(false);
    await settings.setField('abbr', 'xx');
    expect(saved).toEqual([]);
    releaseBlog();
    holdBlog = undefined;
    await moved;
    await vi.waitFor(() => {
      expect(host.querySelector<HTMLInputElement>('[aria-label="Abbr"]')?.value).toBe('bl');
    }, LONG);
    const abbr = host.querySelector<HTMLInputElement>('[aria-label="Abbr"]')!;
    abbr.value = 'bb';
    abbr.dispatchEvent(new Event('change'));
    await vi.waitFor(() => {
      expect(saved.at(-1)).toMatchObject({
        name: 'plan',
        workspace: 'blog',
        fields: { abbr: 'bb' },
        body: 'Blog text.',
      });
    }, LONG);
  },
);

test('a type page shows its run and deliver rows', async () => {
  const page = structuredClone(settingsListGlobal.response.result as Page);
  const run = structuredClone(page.settings.find((row) => row.key === 'run.review')!);
  run.key = 'run.plan';
  run.item = 'plan';
  run.label = 'Plan';
  const list = structuredClone(page.settings.find((row) => row.key === 'run.effort')!);
  page.settings.push(
    run,
    {
      ...list,
      key: 'deliver.kinds.plan.level',
      item: 'plan',
      label: 'How far the code goes',
      values: [
        { value: 'apply', label: 'apply' },
        { value: 'commit', label: 'commit' },
      ],
      value: 'apply',
      default: 'apply',
      inherited: 'apply',
    },
    {
      ...list,
      key: 'deliver.kinds.plan.target',
      item: 'plan',
      label: 'Where the code goes',
      values: [
        { value: 'main', label: 'main' },
        { value: 'own', label: 'own' },
      ],
      value: 'main',
      default: 'main',
      inherited: 'main',
    },
  );
  const base = fakeClient();
  const client = {
    ...base,
    async request(method: string, params: Record<string, unknown>) {
      if (method === 'settings.list') return structuredClone(page);
      return base.request(method as never, params as never);
    },
  } as unknown as Client;
  const settings = createSettings(device());
  settings.attach(client);
  const host = document.createElement('div');
  document.body.append(host);
  createApp(Settings, { settings, pages: ['shop'] }).mount(host);
  await settings.show();
  await settings.setCategory('agents');
  await settings.load();
  await flush();
  host.querySelector<HTMLElement>('[data-testid="frame-plan"]')!.click();
  await vi.waitFor(() => {
    expect(host.querySelector('[data-setting="run.plan"]')).toBeTruthy();
    expect(host.querySelector('[data-setting="deliver.kinds.plan.level"]')).toBeTruthy();
    expect(host.querySelector('[data-setting="deliver.kinds.plan.target"]')).toBeTruthy();
  }, LONG);
});

test('a run row shows an effort set without a model', async () => {
  const page = structuredClone(settingsListGlobal.response.result as Page);
  const run = page.settings.find((row) => row.key === 'run.default')!;
  run.value = { harness: 'claude-code', effort: 'high' };
  const base = fakeClient();
  const client = {
    ...base,
    async request(method: string, params: Record<string, unknown>) {
      if (method === 'settings.list') return structuredClone(page);
      return base.request(method as never, params as never);
    },
  } as unknown as Client;
  const settings = createSettings(device());
  settings.attach(client);
  const host = document.createElement('div');
  document.body.append(host);
  createApp(Settings, { settings, pages: ['shop'] }).mount(host);
  await settings.show();
  await settings.setCategory('agents');
  await settings.load();
  await flush();
  const effort = host.querySelector<HTMLSelectElement>(
    '[data-testid="run-run.default"] select[aria-label="Default effort"]',
  )!;
  expect([...effort.options].map((option) => option.value)).toContain('high');
  expect(effort.value).toBe('high');
});

test('a harness that is off is marked in run.allowed and cannot be added', async () => {
  const page = structuredClone(settingsListGlobal.response.result as Page);
  const allowed = page.settings.find((row) => row.key === 'run.allowed')!;
  allowed.value = [{ harness: 'grok-build', model: 'grok-4.7' }];
  const writes: unknown[] = [];
  const base = fakeClient();
  const client = {
    ...base,
    async request(method: string, params: Record<string, unknown>) {
      if (method === 'settings.list') return structuredClone(page);
      if (method === 'settings.set') {
        writes.push(params.value);
        allowed.value = params.value;
        return {
          setting: structuredClone(allowed),
          undo: 'run.allowed:1',
          message: 'Saved to config.json.',
        };
      }
      return base.request(method as never, params as never);
    },
  } as unknown as Client;
  const settings = createSettings(device());
  settings.attach(client);
  const host = document.createElement('div');
  document.body.append(host);
  createApp(Settings, { settings, pages: ['shop'] }).mount(host);
  await settings.show();
  await settings.setCategory('agents');
  await settings.load();
  await flush();
  const chips = [
    ...host.querySelectorAll<HTMLButtonElement>('[data-testid="chips-run.allowed"] button'),
  ];
  const off = chips.find((chip) => chip.textContent?.includes('(off)'))!;
  expect(off).toBeTruthy();
  expect(off.disabled).toBe(false);
  off.click();
  await vi.waitFor(() => expect(writes).toEqual([[]]), LONG);
  await settings.load();
  await flush();
  const again = [
    ...host.querySelectorAll<HTMLButtonElement>('[data-testid="chips-run.allowed"] button'),
  ].find((chip) => chip.textContent?.includes('(off)'))!;
  expect(again.disabled).toBe(true);
  again.click();
  await flush();
  expect(writes).toEqual([[]]);
});

function mixedClient() {
  const page = structuredClone(settingsListGlobal.response.result as Page);
  const kind = structuredClone(kindsShow.response.result as KindShow);
  kind.kind = { ...kind.kind!, layer: 'user' };
  kind.path = '/home/dev/.config/rucher/kinds/plan.md';
  kind.chain = [{ name: 'plan', layer: 'user', path: kind.path }];
  kind.file = { extends: null, fields: { abbr: 'pl' }, body: 'Plan text.' };
  kind.raw = '---\nname: plan\n---\nPlan text.\n';
  let instruction = 'Plan first\n';
  let revision = '1';
  const saved: { name: string; body: string }[] = [];
  const client = {
    saved,
    textOf: () => instruction,
    isClosed: false,
    close() {},
    onClose() {},
    on() {
      return () => {};
    },
    async request(method: string, params: Record<string, unknown>) {
      if (method === 'settings.list') return structuredClone(page);
      if (method === 'kinds.list') {
        return { defaults: {}, kinds: [{ name: 'plan', layer: 'user', abbr: 'pl' }] };
      }
      if (method === 'presets.list') return { presets: [], problems: [], warnings: [] };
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
          text: instruction,
          revision,
        };
      }
      if (method === 'instructions.save') {
        instruction = String(params.text);
        revision = `${revision}+`;
        return { path: '/tmp/rules/plan.md', revision };
      }
      if (method === 'kinds.show') return structuredClone(kind);
      if (method === 'kinds.check') {
        return { problems: [], resolved: null, sources: null, preview: '', warnings: [] };
      }
      if (method === 'kinds.save') {
        const body = typeof params.body === 'string' ? params.body : '';
        saved.push({ name: String(params.name), body });
        if (kind.file) kind.file = { ...kind.file, body };
        return {
          name: String(params.name),
          layer: 'user',
          path: kind.path,
          created: false,
        };
      }
      throw new Error(`unexpected ${method}`);
    },
  };
  return client as unknown as Client & typeof client;
}

test('saving a type drops the Undo of an instruction', async () => {
  const client = mixedClient();
  const settings = createSettings(device());
  settings.attach(client);
  await settings.show();
  await settings.setCategory('instructions');
  settings.setDraft('Plan twice\n');
  expect(await settings.saveInstruction()).toBe(true);
  expect(settings.state.undo).toBeTruthy();
  await settings.setCategory('agents');
  await settings.select('plan');
  await settings.setField('abbr', 'zz');
  expect(settings.state.message).toBe('Saved.');
  expect(settings.state.undo).toBeNull();
  await settings.undo();
  expect(client.textOf()).toBe('Plan twice\n');
});

test('undo of an instruction from Agents leaves the type and the typed prompt', async () => {
  const client = mixedClient();
  const settings = createSettings(device());
  settings.attach(client);
  const host = document.createElement('div');
  document.body.append(host);
  createApp(Settings, { settings, pages: ['shop'] }).mount(host);
  await settings.show();
  await settings.setCategory('instructions');
  settings.setDraft('Plan twice\n');
  expect(await settings.saveInstruction()).toBe(true);
  await settings.setCategory('agents');
  await settings.select('plan');
  await flush();
  const prompt = host.querySelector<HTMLTextAreaElement>('[data-testid="settings-prompt"]')!;
  prompt.value = 'Typed prompt.';
  prompt.dispatchEvent(new Event('input'));
  await settings.undo();
  await flush();
  expect(settings.state.selected).toBe('plan');
  expect(settings.state.category).toBe('agents');
  expect(host.querySelector<HTMLTextAreaElement>('[data-testid="settings-prompt"]')!.value).toBe(
    'Typed prompt.',
  );
  expect(client.textOf()).toBe('Plan first\n');
  await settings.hide();
  expect(client.saved.at(-1)).toMatchObject({ name: 'plan', body: 'Typed prompt.' });
});

function undoClient(calls: [string, Record<string, unknown>][]): Client {
  const base = fakeClient();
  const own = (name: string, layers: string[]) => ({
    ...structuredClone(presetsShow.response.result as PresetShow),
    path: `/tmp/${name}.md`,
    chain: layers.map((layer) => ({ name, layer, path: `/tmp/${layer}.md` })),
    file: { extends: name, fields: {}, body: 'Mine.' },
    originalChanged: true,
    originalLayer: 'user',
    differences: { before: 'Old.', after: 'New.' },
  });
  let token = 0;
  let presets = ['feature'];
  return {
    ...base,
    async request(method: string, params: Record<string, unknown>) {
      calls.push([method, params]);
      if (method === 'presets.list') {
        return {
          presets: presets.map((name) => ({ name, layer: 'workspace' })),
          problems: [],
          warnings: [],
        };
      }
      if (method === 'presets.show') {
        return own(String(params.name), ['workspace', 'user', 'built-in']);
      }
      if (method === 'presets.original') {
        return { ...own('feature', ['workspace', 'user']), undo: `t${++token}` };
      }
      if (method === 'presets.save') {
        if (!presets.includes(String(params.name))) presets.push(String(params.name));
        return { name: params.name, layer: 'workspace', path: '/tmp/x.md', undo: `t${++token}` };
      }
      if (method === 'presets.undo') {
        presets = ['feature'];
        return { message: 'Undone.' };
      }
      return base.request(method as 'settings.list', params as never);
    },
  } as unknown as Client;
}

test('a change of a preset offers Undo on its page, and names the Global original', async () => {
  const calls: [string, Record<string, unknown>][] = [];
  const settings = createSettings(device());
  settings.attach(undoClient(calls));
  const host = document.createElement('div');
  document.body.append(host);
  createApp(Settings, { settings, pages: ['shop'] }).mount(host);
  await settings.show();
  await settings.setPage('shop');
  await settings.setCategory('presets');
  await vi.waitFor(() => {
    expect(host.querySelector('[data-testid="settings-original"]')?.textContent).toContain(
      'The Global version changed since you customized it.',
    );
  }, LONG);
  const undo = () => host.querySelector<HTMLButtonElement>('[data-testid="settings-undo"]');

  await settings.original('take');
  await flush();
  expect(settings.state.message).toBe('Back to the Global text.');
  undo()!.click();
  await vi.waitFor(() => {
    expect(settings.state.message).toBe('Undone.');
  }, LONG);
  expect(calls).toContainEqual(['presets.undo', { workspace: 'shop', token: 't1' }]);
  expect(undo()).toBeNull();

  await settings.create();
  await flush();
  expect(settings.state.selected).toBe('new-preset');
  expect(undo()).toBeTruthy();
  await settings.undo();
  expect(settings.state.selected).toBe('feature');
  expect(settings.state.error).toBeNull();

  await settings.create();
  await settings.setPage(null);
  await flush();
  expect(undo()).toBeNull();
});

// A type whose saves answer a token each, and whose check refuses the abbreviation `!`.
async function undoKind(during: Record<string, () => void> = {}) {
  const calls: [string, Record<string, unknown>][] = [];
  const base = fakeClient();
  let token = 0;
  let file = { extends: 'plan', fields: {} as Record<string, unknown>, body: '' };
  const client = {
    ...base,
    async request(method: string, params: Record<string, unknown>) {
      calls.push([method, params]);
      during[method]?.();
      if (method === 'kinds.original') {
        file = { extends: 'plan', fields: file.fields, body: '' };
        return { ...(await client.request('kinds.show', { name: 'plan' })), undo: `t${++token}` };
      }
      if (method === 'kinds.list') {
        return { defaults: {}, kinds: [{ name: 'plan', layer: 'user', abbr: 'pl' }] };
      }
      if (method === 'kinds.show') {
        return {
          ...structuredClone(kindsShow.response.result as KindShow),
          path: '/tmp/plan.md',
          chain: [{ name: 'plan', layer: 'user', path: '/tmp/plan.md' }],
          file: structuredClone(file),
          raw: '',
        };
      }
      if (method === 'kinds.check') {
        const { fields } = params.draft as typeof file;
        return {
          problems: fields.abbr === '!' ? [{ message: 'abbr is refused' }] : [],
          resolved: null,
          sources: null,
          preview: '',
        };
      }
      if (method === 'kinds.save') {
        file = { extends: 'plan', fields: params.fields as {}, body: params.body as string };
        return { name: 'plan', layer: 'user', path: '/tmp/plan.md', undo: `t${++token}` };
      }
      if (method === 'kinds.undo') {
        file = { extends: 'plan', fields: {}, body: '' };
        return { message: 'Undone.' };
      }
      return base.request(method as 'settings.list', params as never);
    },
  } as unknown as Client;
  const settings = createSettings(device());
  settings.attach(client);
  const host = document.createElement('div');
  document.body.append(host);
  createApp(Settings, { settings, pages: ['shop'] }).mount(host);
  await settings.show();
  await settings.setCategory('agents');
  await settings.select('plan');
  await settings.load();
  await flush();
  const undone = () => calls.filter(([method]) => method === 'kinds.undo');
  return { settings, host, calls, undone, saved: () => file };
}

test('Undo keeps a prompt that is saved by the press itself', async () => {
  const { settings, undone, saved } = await undoKind();
  await settings.setField('abbr', 'ab');
  settings.noteBody('Typed.');
  await settings.undo();
  expect(undone()).toEqual([]);
  expect(saved().body).toBe('Typed.');
  expect(settings.state.undo).toBe('t2');
  expect(settings.state.message).toContain('Nothing undone');
});

test('a slow click on Undo does not undo the prompt saved on mouse down', async () => {
  const { settings, host, undone, saved } = await undoKind();
  await settings.setField('abbr', 'ab');
  await flush();
  const button = host.querySelector<HTMLButtonElement>('[data-testid="settings-undo"]')!;
  button.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
  await settings.setBody('Typed.');
  await flush();
  button.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  await vi.waitFor(() => {
    expect(settings.state.message).toContain('Nothing undone');
  }, LONG);
  expect(undone()).toEqual([]);
  expect(saved().body).toBe('Typed.');
  button.click();
  await vi.waitFor(() => {
    expect(undone()).toEqual([['kinds.undo', { token: 't2' }]]);
  }, LONG);
});

test('Undo is refused while a typed prompt could not be saved', async () => {
  const { settings, undone } = await undoKind();
  await settings.setField('mode', 'cold');
  await settings.setField('abbr', '!');
  settings.noteBody('Typed.');
  await settings.undo();
  expect(undone()).toEqual([]);
  expect(settings.state.definitionDraft?.body).toBe('Typed.');
  expect(settings.state.error).toContain('plan has a change that is not saved');
});

test('Take the new one is refused while a typed prompt could not be saved', async () => {
  const { settings, calls } = await undoKind();
  await settings.setField('abbr', '!');
  settings.noteBody('Typed.');
  await settings.original('take');
  expect(calls.filter(([method]) => method === 'kinds.original')).toEqual([]);
  expect(settings.state.definitionDraft?.body).toBe('Typed.');
  expect(settings.state.error).toContain('Nothing taken: plan has a change that is not saved');
});

test('a prompt typed while Take the new one is on its way is kept', async () => {
  const during: Record<string, () => void> = {};
  const { settings, saved } = await undoKind(during);
  await settings.setBody('Mine.');
  during['kinds.original'] = () => settings.noteBody('Typed.');
  await settings.original('take');
  expect(settings.state.definitionDraft?.body).toBe('Typed.');
  await settings.setField('abbr', 'ab');
  expect(saved().body).toBe('Typed.');
});

test('a double click on Undo does not undo the prompt the first one saved', async () => {
  const { settings, host, undone, saved } = await undoKind();
  await settings.setField('abbr', 'ab');
  await flush();
  const button = host.querySelector<HTMLButtonElement>('[data-testid="settings-undo"]')!;
  const press = (detail: number) => {
    button.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, detail }));
    button.dispatchEvent(new MouseEvent('click', { bubbles: true, detail }));
  };
  settings.noteBody('Typed.');
  press(1);
  await vi.waitFor(() => {
    expect(settings.state.message).toContain('Nothing undone');
  }, LONG);
  press(2);
  await flush();
  await settings.setBody('Typed.');
  expect(undone()).toEqual([]);
  expect(saved().body).toBe('Typed.');
});

test.each([
  'kinds.undo',
  'kinds.show',
  'settings.list',
  'kinds.list',
  'presets.list',
  'instructions.list',
])('typing during %s of an Undo does not bring the undone field back', async (method) => {
  const during: Record<string, () => void> = {};
  const { settings, saved } = await undoKind(during);
  await settings.setField('abbr', 'ab');
  let typed = 0;
  during['kinds.undo'] = () => {
    during[method] = () => {
      if (!typed++) settings.noteBody('Typed.');
    };
    if (method === 'kinds.undo') during[method]!();
  };
  await settings.undo();
  expect(typed).toBeGreaterThan(0);
  expect(settings.state.definitionDraft?.body).toBe('Typed.');
  await settings.setBody('Typed.');
  expect(saved()).toMatchObject({ body: 'Typed.' });
  expect(saved().fields).toEqual({});
});

// `plan` is built-in; the files are the types of the Global page. Each change keeps the files it replaced.
async function undoFiles(files: Record<string, { fields: object; body: string }>) {
  const base = fakeClient();
  const before: Record<string, { fields: object; body: string }>[] = [];
  let during: (() => void) | null = null;
  const change = (next: typeof files) => {
    before.push(files);
    files = next;
    return `t${before.length}`;
  };
  const client = {
    ...base,
    async request(method: string, params: Record<string, unknown>) {
      const name = String(params.name);
      if (method === 'kinds.list') {
        const names = new Set(['plan', ...Object.keys(files)]);
        return { defaults: {}, kinds: [...names].map((id) => ({ name: id, layer: 'user' })) };
      }
      if (method === 'kinds.show') {
        const file = files[name];
        if (!file && name !== 'plan') throw new Error(`No kind named ${name}`);
        const shown = structuredClone(kindsShow.response.result as KindShow);
        return {
          ...shown,
          kind: { ...shown.kind, name },
          chain: [
            ...(file ? [{ name, layer: 'user', path: `/tmp/${name}.md` }] : []),
            ...(name === 'plan' ? [{ name, layer: 'built-in', path: null }] : []),
          ],
          file: file ? { extends: 'plan', ...structuredClone(file) } : null,
          raw: '',
        };
      }
      if (method === 'kinds.check') {
        return { problems: [], resolved: null, sources: null, preview: '' };
      }
      if (method === 'kinds.save' || method === 'kinds.customize') {
        const file = {
          fields: (params.fields ?? {}) as object,
          body: (params.body ?? '') as string,
        };
        return { name, layer: 'user', path: '', undo: change({ ...files, [name]: file }) };
      }
      if (method === 'kinds.rename') {
        const { [name]: file, ...rest } = files;
        return { name: params.to, undo: change({ ...rest, [String(params.to)]: file! }) };
      }
      if (method === 'kinds.undo') {
        during?.();
        files = before.pop()!;
        return { message: 'Undone.' };
      }
      return base.request(method as 'settings.list', params as never);
    },
  } as unknown as Client;
  const settings = createSettings(device());
  settings.attach(client);
  await settings.show();
  await settings.setCategory('agents');
  return {
    settings,
    files: () => files,
    undoTyping: async (type: () => void) => {
      during = type;
      await settings.undo();
      during = null;
    },
  };
}

test('a prompt typed during the Undo of a rename goes to the old name', async () => {
  const { settings, files, undoTyping } = await undoFiles({ mine: { fields: {}, body: 'Old.' } });
  await settings.select('mine');
  await settings.rename('other');
  expect(settings.state.selected).toBe('other');
  let blur: Promise<void> | undefined;
  await undoTyping(() => {
    settings.noteBody('Typed.');
    blur = settings.setBody('Typed.');
  });
  expect(settings.state).toMatchObject({ selected: 'mine', error: null });
  expect(settings.state.definitionDraft?.body).toBe('Typed.');
  await blur;
  expect(files()).toEqual({ mine: { fields: {}, body: 'Typed.' } });
});

test('a prompt typed during the Undo of a New comes back with the next New', async () => {
  const { settings, files, undoTyping } = await undoFiles({});
  await settings.select('plan');
  await settings.create();
  let blur: Promise<void> | undefined;
  await undoTyping(() => {
    settings.noteBody('Typed.');
    blur = settings.setBody('Typed.');
  });
  expect(settings.state).toMatchObject({ selected: 'plan', error: null });
  expect(settings.state.message).toContain('What you typed is kept');
  await blur;
  expect(files()).toEqual({});

  await settings.create();
  expect(settings.state.definitionDraft?.body).toBe('Typed.');
  await settings.select('plan');
  expect(files()).toEqual({ 'new-type': { fields: { abbr: 'newt' }, body: 'Typed.' } });
});

test('a prompt typed during the Undo of Customize waits for the next Customize', async () => {
  const { settings, files, undoTyping } = await undoFiles({});
  await settings.select('plan');
  await settings.customize();
  let blur: Promise<void> | undefined;
  await undoTyping(() => {
    settings.noteBody('Typed.');
    blur = settings.setBody('Typed.');
  });
  await blur;
  expect(files()).toEqual({});
  expect(settings.state).toMatchObject({ error: null, definitionDraft: null });

  await settings.customize();
  expect(settings.state.definitionDraft).toMatchObject({ body: 'Typed.', extends: 'plan' });
});
