// @vitest-environment happy-dom
import { nextTick } from 'vue';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { createClient, handshake, memoryTransportPair } from '@rucher/protocol';
import { serveMock } from '../src/mock/server.ts';
import type { Platform } from '../src/platform/index.ts';
import { createSpecs } from '../src/specs/store.ts';
import { mountPanel } from './specs-panel.ts';

const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()));

async function mounted(refused = new Set<string>()) {
  const [client, server] = memoryTransportPair();
  serveMock(server);
  const rpc = createClient(client);
  await handshake(rpc, { name: 'test' });
  const attached: string[] = [];
  const listed: string[] = [];
  const mock = { empty: false, held: Promise.resolve() };
  const specs = createSpecs();
  specs.attach({
    ...rpc,
    request: ((method: string, params: { folder: string; workspace: string }) => {
      if (method === 'spec.list') listed.push(params.workspace);
      if (method === 'spec.list' && mock.empty) return Promise.resolve({ folders: [] });
      if (method !== 'spec.attach') return rpc.request(method as 'spec.list', params as never);
      if (refused.has(params.folder)) return Promise.reject(new Error('no index'));
      attached.push(`${params.workspace}:${params.folder}`);
      return mock.held.then(() => ({ folder: params.folder }));
    }) as typeof rpc.request,
  });
  let drop: (paths: string[], at: { x: number; y: number }) => void = () => {};
  const platform = {
    id: 'tauri',
    onDrop: (listener: typeof drop) => {
      drop = listener;
      return () => {};
    },
  } as unknown as Platform;
  const panel = mountPanel(specs, platform);
  cleanups.push(panel.unmount);
  const loaded = () => vi.waitFor(() => expect(specs.state.folders.length).toBeGreaterThan(0));
  await loaded();
  // Only the left half of the page is the panel.
  document.elementFromPoint = (x) => (x < 100 ? panel.testid('specs-list') : document.body);
  return {
    ...panel,
    served: mock,
    specs,
    attached,
    listed,
    loaded,
    drop: (p: string[], x = 1) => drop(p, { x, y: 1 }),
  };
}

test('each command shows the panel and focuses its control', async () => {
  const { layout, view, focused } = await mounted();
  for (const [at, control] of [
    [undefined, 'specs-refresh'],
    [{ to: 'attach', path: '~/specs' }, 'specs-path'],
    [{ to: 'detach' }, 'specs-detach'],
    [{ to: 'move' }, 'specs-move'],
  ] as const) {
    layout.hidden.left = true;
    layout.hidden.right = true;
    layout.specs.folded = true;
    await view.open(at);
    expect([layout.hidden.left, layout.hidden.right, layout.specs.folded]).toEqual([
      true,
      false,
      false,
    ]);
    expect(focused()).toBe(control);
  }
});

test('with no folder to detach, the focus goes to the path field', async () => {
  const { view, served, focused } = await mounted();
  served.empty = true;
  await view.open({ to: 'detach' });
  expect(focused()).toBe('specs-path');
});

test('a folded or hidden panel reads nothing until it shows again', async () => {
  const { layout, props, listed, click } = await mounted();
  await click('specs-toggle');
  listed.length = 0;
  window.dispatchEvent(new Event('focus'));
  props.workspace = 'blog';
  await nextTick();
  props.offline = true;
  await nextTick();
  props.offline = false;
  await nextTick();
  layout.hidden.right = true;
  layout.specs.folded = false;
  await nextTick();
  expect(listed).toEqual([]);
  layout.hidden.right = false;
  await nextTick();
  expect(listed).toEqual(['blog']);
});

test('folding keeps the focus on the header', async () => {
  const { testid, focused, click } = await mounted();
  await click('specs-add');
  expect(focused()).toBe('specs-path');
  await click('specs-toggle');
  expect(focused()).toBe('specs-toggle');
  expect(testid('specs-toggle').getAttribute('aria-expanded')).toBe('false');
});

test('closing the reading window goes back to the line', async () => {
  const { element, testid, focused, click } = await mounted();
  await click('specs-all');
  element.querySelector<HTMLElement>('[data-testid="specs-line"]')!.click();
  await nextTick();
  const line = element.querySelector<HTMLElement>('[data-testid="specs-changed"] button')!;
  line.focus();
  line.click();
  await vi.waitFor(() => expect(focused()).toBe('specs-back'));
  expect(testid('specs-window').hasAttribute('open')).toBe(true);
  await click('specs-back');
  await vi.waitFor(() => expect(document.activeElement).toBe(line));
});

test('only a drop over the panel attaches, keeping the reason of a refused one', async () => {
  const { specs, layout, attached, drop } = await mounted(new Set(['/bad']));
  drop(['/elsewhere'], 500);
  layout.specs.folded = true;
  drop(['/bad', '/good']);
  await vi.waitFor(() => expect(specs.state.error).toBe('/bad: no index'));
  expect(attached).toEqual(['shop:/good']);
  expect(layout.specs.folded).toBe(false);
});

test('a switch of workspace leaves the rest of a drop where it was dropped', async () => {
  const { specs, served, props, attached, listed, drop } = await mounted();
  let release = () => {};
  served.held = new Promise((resolve) => (release = resolve));
  drop(['/one', '/two']);
  await vi.waitFor(() => expect(attached).toEqual(['shop:/one']));
  props.workspace = 'blog';
  await vi.waitFor(() => expect(specs.state.workspace).toBe('blog'));
  listed.length = 0;
  release();
  await vi.waitFor(() => expect(attached).toEqual(['shop:/one', 'shop:/two']));
  expect([specs.state.workspace, listed]).toEqual(['blog', []]);
});

test('a refusal that comes after a switch leaves the form as it is', async () => {
  const { specs, served, props, testid, click } = await mounted();
  let refuse = () => {};
  served.held = new Promise((_, reject) => (refuse = () => reject(new Error('no index'))));
  await click('specs-add');
  const field = testid('specs-path') as HTMLInputElement;
  field.value = '/shop/specs';
  field.dispatchEvent(new Event('input'));
  testid('specs-attach').dispatchEvent(new Event('submit'));
  props.workspace = 'blog';
  await nextTick();
  refuse();
  await new Promise((resolve) => setTimeout(resolve));
  expect(specs.state.error).toBeNull();
  expect(field.value).toBe('');
  expect(testid('specs-attach').style.display).toBe('none');
});

test('a refusal shows outside what scrolls, and not on a folded panel', async () => {
  const { element, specs, testid, drop, click } = await mounted(new Set(['/bad']));
  expect(testid('specs-notices').style.display).toBe('none');
  drop(['/bad']);
  await vi.waitFor(() => expect(testid('specs-error')).not.toBeNull());
  expect(testid('specs-notices').contains(testid('specs-error'))).toBe(true);
  expect(element.querySelector('.body')!.contains(testid('specs-notices'))).toBe(false);
  expect(testid('specs-notices').style.display).toBe('');
  await click('specs-toggle');
  expect(specs.state.error).not.toBeNull();
  expect(testid('specs-notices').style.display).toBe('none');
});
