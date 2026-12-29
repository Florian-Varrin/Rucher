// @vitest-environment happy-dom
import { createApp, h, nextTick, ref } from 'vue';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { createClient, handshake, memoryTransportPair } from '@rucher/protocol';
import { serveMock } from '../src/mock/server.ts';
import type { Platform } from '../src/platform/index.ts';
import type { SpecsAt } from '../src/shell/commands.ts';
import Specs from '../src/specs/Specs.vue';
import { createSpecs } from '../src/specs/store.ts';

const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()));

async function mounted(refused = new Set<string>()) {
  const [client, server] = memoryTransportPair();
  serveMock(server);
  const rpc = createClient(client);
  await handshake(rpc, { name: 'test' });
  const attached: string[] = [];
  const specs = createSpecs();
  specs.attach({
    ...rpc,
    request: ((method: string, params: { folder: string }) => {
      if (method !== 'spec.attach') return rpc.request(method as 'spec.list', params as never);
      if (refused.has(params.folder)) return Promise.reject(new Error('no index'));
      attached.push(params.folder);
      return Promise.resolve({ folder: params.folder });
    }) as typeof rpc.request,
  });
  let drop: (paths: string[]) => void = () => {};
  const platform = {
    id: 'tauri',
    onDrop: (listener: typeof drop) => {
      drop = listener;
      return () => {};
    },
  } as unknown as Platform;
  const view = ref<InstanceType<typeof Specs> | null>(null);
  const host = document.body.appendChild(document.createElement('div'));
  const app = createApp({
    render: () =>
      h(Specs, { ref: view, specs, workspace: 'shop', canLaunch: true, session: 's1', platform }),
  });
  app.mount(host);
  cleanups.push(() => {
    app.unmount();
    host.remove();
  });
  const testid = (name: string) => host.querySelector<HTMLElement>(`[data-testid="${name}"]`);
  const open = (at?: SpecsAt) =>
    (view.value as unknown as { open(at?: SpecsAt): Promise<void> }).open(at);
  return { specs, attached, open, testid, drop: (paths: string[]) => drop(paths) };
}

test('closed on an open entry, the window still opens on the control asked for', async () => {
  const { specs, open, testid } = await mounted();
  for (const [at, focused] of [
    [{ to: 'attach', path: '~/specs' }, 'specs-path'],
    [{ to: 'detach' }, 'specs-detach'],
    [{ to: 'move' }, 'specs-move'],
  ] as const) {
    await open();
    await vi.waitFor(() => expect(specs.state.folders.length).toBeGreaterThan(0));
    await specs.show(specs.state.folders[0]!, 'checkout');
    await nextTick();
    testid('specs-close')!.click();
    await open(at);
    expect((document.activeElement as HTMLElement).dataset.testid).toBe(focused);
    testid('specs-close')!.click();
  }
});

test('a refused folder of a drop keeps its reason after the next one is attached', async () => {
  const { specs, attached, open, drop } = await mounted(new Set(['/bad']));
  await open();
  drop(['/bad', '/good']);
  await vi.waitFor(() => expect(specs.state.error).toBe('/bad: no index'));
  expect(attached).toEqual(['/good']);
});
