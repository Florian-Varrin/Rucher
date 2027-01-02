// @vitest-environment happy-dom
import { nextTick } from 'vue';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { createClient, handshake, memoryTransportPair, type Client } from '@rucher/protocol';
import { serveMock } from '../src/mock/server.ts';
import { createSpecs } from '../src/specs/store.ts';
import { mountPanel } from './specs-panel.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
  vi.useRealTimers();
  cleanups.splice(0).forEach((cleanup) => cleanup());
});

const SHARED = '/home/dev/src/shop-api/specs';
const MINE = '/home/dev/src/cache';
const GONE = '/home/dev/src/old';
const HERE = { level: 'session', session: 'shop-cache' } as const;

async function mounted(setup?: (rpc: Client) => Promise<unknown>) {
  const [client, server] = memoryTransportPair();
  serveMock(server);
  const rpc = createClient(client);
  await handshake(rpc, { name: 'test' });
  await rpc.request('spec.attach', { workspace: 'shop', folder: MINE, holder: HERE });
  await rpc.request('spec.attach', { workspace: 'shop', folder: GONE, holder: HERE });
  await rpc.request('spec.detach', { workspace: 'shop', folder: GONE, holder: HERE });
  await setup?.(rpc);
  const called: string[] = [];
  const specs = createSpecs();
  specs.attach({
    ...rpc,
    request: ((method: string, params: never) => {
      called.push(method);
      return rpc.request(method as 'spec.list', params);
    }) as typeof rpc.request,
  });
  const panel = mountPanel(specs);
  cleanups.push(panel.unmount);
  const all = (testid: string) => [
    ...panel.element.querySelectorAll<HTMLElement>(`[data-testid="${testid}"]`),
  ];
  const names = () => all('specs-row').map((row) => row.querySelector('b')!.textContent!.trim());
  const row = (name: string) =>
    all('specs-row').find((item) => item.querySelector('b')!.textContent!.trim() === name)!;
  const within = (name: string, testid: string) =>
    row(name).querySelector<HTMLElement>(`[data-testid="${testid}"]`)!;
  const press = async (target: HTMLElement) => {
    target.focus();
    target.click();
    await nextTick();
  };
  const unfold = (name: string) => press(within(name, 'specs-line'));
  await vi.waitFor(() => expect(names()).toEqual(['cache']));
  return { ...panel, rpc, specs, called, all, names, row, within, press, unfold };
}

const focusedRow = () =>
  document.activeElement?.closest('[data-testid="specs-row"]')?.querySelector('b')?.textContent;

test('a session lists its specs, and See all every group, then goes back', async () => {
  const { testid, names, click, all } = await mounted();
  expect(testid('specs-also').textContent).toContain('+ 1 from workspace · 1 detached');
  expect(all('specs-detach')).toEqual([]);

  await click('specs-also');
  await nextTick();
  expect(names()).toEqual(['cache', 'specs', 'old']);
  expect([...document.querySelectorAll('h4')].map((item) => item.textContent)).toEqual([
    'This session',
    'Workspace',
    'Detached',
  ]);
  expect(testid('specs-all').getAttribute('aria-pressed')).toBe('true');
  expect(document.activeElement).toBe(testid('specs-all'));

  await click('specs-all');
  expect(names()).toEqual(['cache']);
});

test('outside a session the panel lists the workspace', async () => {
  const { props, names, testid, element } = await mounted();
  props.session = null;
  await vi.waitFor(() => expect(names()).toEqual(['specs']));
  expect(element.querySelector('[data-testid="specs-also"]')).toBeNull();
  expect(testid('specs-all')).not.toBeNull();
});

test('a folded panel says how many are attached, and lists nothing', async () => {
  const { testid, click, called, rpc } = await mounted();
  await click('specs-toggle');
  await vi.waitFor(() => expect(testid('specs-count').textContent!.trim()).toBe('1'));
  called.length = 0;
  await rpc.request('spec.attach', { workspace: 'shop', folder: '/more', holder: HERE });
  await vi.waitFor(() => expect(testid('specs-count').textContent!.trim()).toBe('2'));
  expect(called).toEqual(['spec.summary']);
});

test('an unfolded line shows its path, its buttons and what was read of it', async () => {
  const { click, unfold, row, within } = await mounted();
  await click('specs-all');
  await unfold('specs');
  const text = row('specs').textContent!;
  for (const part of [SHARED, 'revision 45', 'checkout#9.2', 'read rev 44', 'draft.md']) {
    expect(text).toContain(part);
  }
  expect(text).toContain('Move to this session');
  expect(text).not.toContain('Move to workspace');
  expect(within('specs', 'specs-regen')).not.toBeNull();

  await unfold('old');
  expect(within('old', 'specs-remove')).not.toBeNull();
  expect(within('old', 'specs-reattach')).not.toBeNull();
});

test('detach acts at once, and Undo puts the spec back with the focus on it', async () => {
  const { unfold, within, press, names, testid, focused, element } = await mounted();
  await unfold('cache');
  await press(within('cache', 'specs-detach'));
  await vi.waitFor(() => expect(focused()).toBe('specs-undo'));
  expect(names()).toEqual([]);
  expect(testid('specs-toast').textContent).toContain('cache detached');

  await press(testid('specs-undo'));
  await vi.waitFor(() => expect(focusedRow()).toBe('cache'));
  expect(names()).toEqual(['cache']);
  expect(element.querySelector('[data-testid="specs-toast"]')).toBeNull();
});

test('a move is undone', async () => {
  const { unfold, within, press, names, testid, focused } = await mounted();
  await unfold('cache');
  await press(within('cache', 'specs-move'));
  await vi.waitFor(() => expect(focused()).toBe('specs-undo'));
  expect(testid('specs-toast').textContent).toContain('cache moved to the workspace');
  expect(names()).toEqual([]);
  await press(testid('specs-undo'));
  await vi.waitFor(() => expect(names()).toEqual(['cache']));
});

test('agents at work are named, and the change waits for an answer', async () => {
  const { click, unfold, within, press, testid, focused, row, element } = await mounted();
  await click('specs-all');
  await unfold('specs');
  await press(within('specs', 'specs-detach'));
  await vi.waitFor(() => expect(focused()).toBe('specs-keep'));
  expect(testid('specs-confirm').textContent).toContain('cache.');
  expect(testid('specs-anyway').textContent!.trim()).toBe('Detach anyway');
  expect(element.querySelector('[data-testid="specs-error"]')).toBeNull();

  await press(testid('specs-keep'));
  expect(element.querySelector('[data-testid="specs-confirm"]')).toBeNull();
  expect(focused()).toBe('specs-detach');

  await press(within('specs', 'specs-move'));
  await vi.waitFor(() => expect(focused()).toBe('specs-keep'));
  await press(testid('specs-anyway'));
  await vi.waitFor(() => expect(testid('specs-toast').textContent).toContain('this session'));
  expect(row('specs')).toBeDefined();
});

test('Reattach and Remove from list, the latter undone', async () => {
  const { click, unfold, within, press, names, testid, focused } = await mounted();
  await click('specs-all');
  await unfold('old');
  await press(within('old', 'specs-remove'));
  await vi.waitFor(() => expect(focused()).toBe('specs-undo'));
  expect(names()).toEqual(['cache', 'specs']);
  await press(testid('specs-undo'));
  await vi.waitFor(() => expect(focusedRow()).toBe('old'));

  await press(within('old', 'specs-reattach'));
  await vi.waitFor(() => expect(focused()).toBe('specs-line'));
  expect(focusedRow()).toBe('old');
  expect(names()).toEqual(['cache', 'old', 'specs']);
  expect(document.querySelector('[data-testid="specs-toast"]')).toBeNull();
});

test('a clicked button is busy until the server answers, and asks once', async () => {
  const { unfold, within, press, called } = await mounted();
  await unfold('cache');
  const button = within('cache', 'specs-detach');
  await press(button);
  expect(button.getAttribute('aria-busy')).toBe('true');
  button.click();
  await vi.waitFor(() => expect(button.isConnected).toBe(false));
  expect(called.filter((method) => method === 'spec.detach')).toHaveLength(1);
});

test('Undo goes after a while, without losing the focus', async () => {
  const { unfold, within, press, focused, element } = await mounted();
  await unfold('cache');
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  await press(within('cache', 'specs-detach'));
  await vi.waitFor(() => expect(focused()).toBe('specs-undo'));
  await vi.advanceTimersByTimeAsync(8000);
  expect(element.querySelector('[data-testid="specs-toast"]')).toBeNull();
  expect(focused()).toBe('specs-add');
});

test('a missing folder is said on its line', async () => {
  const { row, specs } = await mounted();
  const line = specs.state.groups[0]!.lines[0]!;
  line.missing = true;
  await nextTick();
  expect(row('cache').textContent).toContain('Folder missing');
  expect(row('cache').textContent).not.toContain('entries');
});

test('attaching with the button leaves the focus in the form', async () => {
  const { all, element, focused, names, press } = await mounted();
  await press(all('specs-add')[0]!);
  const input = all('specs-path')[0] as HTMLInputElement;
  input.value = '/home/dev/src/cart';
  input.dispatchEvent(new Event('input'));
  await nextTick();
  const button = element.querySelector<HTMLButtonElement>('[data-testid="specs-attach"] .primary')!;
  await press(button);
  await vi.waitFor(() => expect(names()).toContain('cart'));
  await vi.waitFor(() => expect(focused()).toBe('specs-path'));
});

test('dismissing the attach form takes back what it was refused', async () => {
  const { all, press, specs, testid } = await mounted();
  for (const close of ['cancel', 'add']) {
    await press(all('specs-add')[0]!);
    specs.state.error = 'No index';
    specs.state.create = { folder: '/shop/specs', attach: 'workspace' };
    await nextTick();
    await press(
      close === 'add'
        ? testid('specs-add')
        : testid('specs-attach').querySelector<HTMLElement>('button:last-of-type')!,
    );
    expect(specs.state.error).toBeNull();
    expect(specs.state.create).toBeNull();
  }
});

test('dismissing a refused attach keeps why the list could not be read', async () => {
  const specs = createSpecs();
  specs.attach({
    on: () => () => {},
    request: (method: string) =>
      Promise.reject(new Error(method === 'spec.attach' ? 'No index' : 'unreadable')),
  } as unknown as Parameters<typeof specs.attach>[0]);
  await specs.load('shop');
  await specs.attachFolder('/x', { level: 'workspace' });
  expect(specs.state.error).toBe('No index');
  specs.dismiss();
  expect(specs.state.error).toBe('unreadable');

  specs.turn('blog');
  specs.dismiss();
  expect(specs.state.error).toBeNull();
});
