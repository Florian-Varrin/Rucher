// @vitest-environment happy-dom
import { createApp, h, nextTick } from 'vue';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CALM_MACHINE, fakeMachine } from '../dev/machine.ts';
import {
  encodeLine,
  ERROR_CODES,
  failure,
  memoryTransportPair,
  notification,
  type RoomView,
} from '@rucher/protocol';
import { mockSituations, type SituationName } from '../src/mock/room.ts';
import { serveMock } from '../src/mock/server.ts';
import { createDesk } from '../src/desk/store.ts';
import type { Platform } from '../src/platform/index.ts';
import type { Settings } from '../src/settings/store.ts';
import { type CommandHost, COMMANDS, dispatch, listed } from '../src/shell/commands.ts';
import { createHost, type HostContext } from '../src/shell/host.ts';
import { createMachine, USE_EVERY_MS } from '../src/shell/machine.ts';
import MachineGauge from '../src/shell/MachineGauge.vue';
import { host } from './command-host.ts';

// The text of each element apart, as it is laid out.
function words(node: Node): string {
  const parts = node.nodeType === 3 ? [node.textContent!] : [...node.childNodes].map(words);
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

const cleanups: (() => void)[] = [];
afterEach(() => {
  cleanups.splice(0).forEach((cleanup) => cleanup());
  vi.useRealTimers();
});

async function opened(situation: SituationName = 'calm', { refused = '' } = {}) {
  const sent: { method: string; params: Record<string, unknown> }[] = [];
  let emit!: (room: RoomView) => void;
  let drop!: () => void;
  const platform: Platform = {
    id: 'web',
    connect() {
      const [client, server] = memoryTransportPair();
      serveMock(server, undefined, 1, { room: situation });
      emit = (room) => server.send(encodeLine(notification('room.changed', { room })));
      drop = () => server.close();
      let deliver!: (line: string) => void;
      return Promise.resolve({
        ...client,
        onLine(listener: (line: string) => void) {
          deliver = listener;
          client.onLine(listener);
        },
        send(line: string) {
          const request = JSON.parse(line) as (typeof sent)[number] & { id: number };
          sent.push(request);
          if (request.method !== refused) return client.send(line);
          queueMicrotask(() =>
            deliver(
              encodeLine(
                failure(request.id, { code: ERROR_CODES.INTERNAL_ERROR, message: 'refused' }),
              ).trimEnd(),
            ),
          );
          return true;
        },
      });
    },
    startServer: () => Promise.resolve(),
    notify: () => {},
  };
  const machine = createMachine();
  const desk = createDesk(platform, { attach: (client) => machine.attach(client) });
  await desk.start();
  const pages: unknown[] = [];
  const settings = {
    show: (page: unknown) => Promise.resolve(void pages.push(page)),
    setCategory: (category: unknown) => Promise.resolve(void pages.push(category)),
  } as unknown as Settings;
  const root = document.body.appendChild(document.createElement('div'));
  const app = createApp({ render: () => h(MachineGauge, { desk, machine, settings }) });
  app.mount(root);
  await vi.waitFor(() => expect(desk.state.snapshot).toBeTruthy());
  await nextTick();
  cleanups.push(() => {
    app.unmount();
    root.remove();
    machine.hide();
    desk.stop();
  });
  const find = <E extends HTMLElement = HTMLElement>(id: string) =>
    root.querySelector<E>(`[data-testid="${id}"]`);
  const text = (id: string) => (find(id) ? words(find(id)!) : undefined);
  // The app previews what could resume on its own.
  const asked = (method: string) =>
    sent.filter((one) => one.method === method && !one.params.preview);
  const open = async () => {
    find('machine-gauge')!.click();
    await vi.waitFor(() => expect(find('machine-use')?.textContent).toContain('Processor'));
  };
  return { desk, machine, root, find, text, asked, open, emit, drop, pages };
}

const hatched = (gauge: Element) =>
  [...gauge.querySelectorAll<HTMLElement>('.cut')].reduce(
    (sum, part) => sum + Number(part.style.flexGrow),
    0,
  );

test.each([
  ['calm', 'Machine 30% reserved', 'normal', 0],
  ['almost-full', 'Machine 90% reserved', 'tight', 0],
  ['agent-waits', 'Machine 90% reserved', 'tight', 0],
  ['command-waits', 'Machine full', 'full', 0],
  ['heat', 'Machine full reduced, it got hot', 'full', 20],
  ['others', 'Machine 50% reserved reduced, other programs are busy', 'normal', 40],
  ['detail', 'Machine full', 'full', 0],
  ['full', 'Machine full', 'full', 0],
  ['kept-free', 'Machine 30% reserved', 'normal', 30],
] as const)('the gauge of a %s machine', async (situation, says, state, cut) => {
  const { find, text } = await opened(situation);
  expect(text('machine-gauge')).toBe(says);
  expect(find('machine-gauge')!.dataset.state).toBe(state);
  expect(find('machine-gauge')!.classList.contains('tight')).toBe(state !== 'normal');
  expect(hatched(find('machine-gauge')!)).toBe(cut);
});

test('the details tell the room, the real use, who reserves it and who waits', async () => {
  const { open, text, root } = await opened('detail');
  await open();
  expect(text('machine-room')).toBe('100% reserved, nothing free');
  expect(text('machine-use')).toMatch(/ \d+ of 16 threads/);
  expect(text('machine-use')).toMatch(/ \d+ of 32 GiB/);
  expect(text('machine-use')).toContain('other programs 9 GiB');
  const holders = [...root.querySelectorAll('[data-testid^="holder-"]')].map(words);
  expect(holders).toEqual([
    expect.stringMatching(/^redis-client heavy cache · uses 6\.2 threads · 7\.5 GiB 40%$/),
    expect.stringMatching(/^pnpm test heavy for search-routes · cache · uses 8\.4 threads/),
    expect.stringMatching(/^search-routes cache .*10%$/),
    expect.stringMatching(/^cache-review cache .*10%$/),
  ]);
  expect(text('machine-waiting')).toContain('redis-client and pnpm test are heavy');
});

test('the details say whose check a command is', async () => {
  const { room } = mockSituations().detail;
  const { open, text, emit } = await opened('detail');
  await open();
  const check = { check: 'apply', whose: 'apply check of search-routes' } as const;
  emit({ ...room, commands: room.commands.map((one) => ({ ...one, ...check })) });
  await vi.waitFor(() =>
    expect(text('machine-holders')).toContain('apply check of search-routes · cache · uses 8.4'),
  );
});

test('an agent and a command that wait start once confirmed', async () => {
  for (const [situation, id, method, params] of [
    ['agent-waits', 'room-index-warmup', 'agent.resume', { agents: ['index-warmup'], force: true }],
    ['command-waits', 'room-cache-21/b2', 'command.start', { key: 'cache-21/b2' }],
  ] as const) {
    const { open, find, asked } = await opened(situation);
    await open();
    find(`start-${id}`)!.click();
    await nextTick();
    expect(asked(method)).toEqual([]);
    find(`start-confirm-${id}`)!.click();
    await vi.waitFor(() => expect(asked(method)).toHaveLength(1));
    expect(asked(method)[0]!.params).toMatchObject(params);
    cleanups.splice(0).forEach((cleanup) => cleanup());
  }
});

test('the real use is asked only while the details are open, then every 5 seconds', async () => {
  vi.useFakeTimers();
  const { find, asked, machine } = await opened();
  await vi.advanceTimersByTimeAsync(3 * USE_EVERY_MS);
  expect(asked('machine.use')).toHaveLength(0);
  find('machine-gauge')!.click();
  await vi.advanceTimersByTimeAsync(0);
  expect(asked('machine.use')).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(2 * USE_EVERY_MS);
  expect(asked('machine.use')).toHaveLength(3);
  find('machine-close')!.click();
  await vi.advanceTimersByTimeAsync(3 * USE_EVERY_MS);
  expect(machine.state.open).toBe(false);
  expect(asked('machine.use')).toHaveLength(3);
});

test('closing gives the focus back to the gauge, whatever had it before', async () => {
  const { open, find, machine } = await opened();
  await open();
  expect(find<HTMLDialogElement>('machine-details')!.open).toBe(true);
  find<HTMLDialogElement>('machine-details')!.close();
  await vi.waitFor(() => expect(document.activeElement).toBe(find('machine-gauge')));
  expect(machine.state.open).toBe(false);
  // By the key, then closed by the key.
  machine.toggle();
  await vi.waitFor(() => expect(find<HTMLDialogElement>('machine-details')!.open).toBe(true));
  find('machine-close')!.focus();
  machine.toggle();
  await vi.waitFor(() => expect(document.activeElement).toBe(find('machine-gauge')));
});

test('the open details follow the room', async () => {
  const { open, text, emit, find } = await opened('calm');
  await open();
  emit(mockSituations().heat.room);
  await vi.waitFor(() => expect(text('machine-gauge')).toContain('reduced, it got hot'));
  expect(text('machine-reduced')).toContain('The machine got hot.');
  expect(text('machine-waiting')).toContain('index-warmup');
  const { gauge: _, shares: __, ...unread } = mockSituations().calm.room;
  emit(unread);
  await vi.waitFor(() => expect(find('machine-gauge')).toBeNull());
  expect(find('machine-details')).toBeNull();
});

test('there is no gauge without room, and it is dimmed while not connected', async () => {
  const { desk, find, drop } = await opened();
  drop();
  await vi.waitFor(() => expect(desk.state.connection).not.toBe('open'));
  await nextTick();
  expect(find('machine-gauge')!.classList.contains('away')).toBe(true);
  delete desk.state.snapshot!.room;
  await nextTick();
  expect(find('machine-gauge')).toBeNull();
});

test('the maximum is changed on the Machine page of Settings', async () => {
  const { open, find, pages, machine } = await opened();
  await open();
  find('machine-maximum')!.click();
  await vi.waitFor(() => expect(pages).toEqual([null, 'machine']));
  expect(machine.state.open).toBe(false);
});

test('the palette offers the room only where the server tells one', () => {
  const ids = (over: Partial<CommandHost>) => listed(COMMANDS, host(over)).map((one) => one.id);
  expect(ids({})).toContain('gui-room');
  expect(ids({ canShowRoom: false })).not.toContain('gui-room');
});

test('with the details open, their key closes them and the palette stays shut', () => {
  const machine = createMachine();
  const toggled: string[] = [];
  let settings = false;
  const { host: app } = createHost({
    desk: {
      state: { connection: 'open', jobDone: { open: null }, snapshot: { room: { gauge: {} } } },
    },
    modal: { state: { view: null } },
    chatView: () => null,
    specs: () => null,
    settings: { isOpen: () => settings },
    palette: { toggle: () => toggled.push('palette') },
    machine,
  } as unknown as HostContext);
  const press = (key: string, init: KeyboardEventInit) =>
    dispatch(
      COMMANDS,
      new KeyboardEvent('keydown', {
        key,
        code: `Key${key.toUpperCase()}`,
        cancelable: true,
        ...init,
      }),
      app,
      { typing: false, modal: machine.state.open },
    )?.id;
  expect(press('m', { altKey: true })).toBe('gui-room');
  expect(machine.state.open).toBe(true);
  expect(press('k', { ctrlKey: true })).toBeUndefined();
  expect(toggled).toEqual([]);
  settings = true;
  expect(press('m', { altKey: true })).toBeUndefined();
  expect(machine.state.open).toBe(true);
  settings = false;
  expect(press('m', { altKey: true })).toBe('gui-room');
  expect(machine.state.open).toBe(false);
  expect(press('k', { ctrlKey: true })).toBe('palette');
});

test('a real use that cannot be read is said', async () => {
  const { find, text } = await opened('calm', { refused: 'machine.use' });
  find('machine-gauge')!.click();
  await vi.waitFor(() => expect(text('machine-use')).toContain('Could not be read.'));
});

const folder = () => mkdtempSync(join(tmpdir(), 'rucher-machine-'));

test('the made-up machine forgets a command whose process is gone', async () => {
  const machine = fakeMachine(join(folder(), 'machine.json'));
  const child = spawn(process.execPath, ['-e', 'process.stdin.resume()'], {
    env: { ...process.env, RUCHER_COMMAND_MARK: 'shop-test' },
    stdio: ['pipe', 'ignore', 'ignore'],
  });
  cleanups.push(() => void child.kill());
  await new Promise((resolve) => child.once('spawn', resolve));
  // As the server gives it on Linux, where only the mark tells the process.
  machine.trackCommand({ session: 'shop' }, 'shop-test', 0);
  await machine.sample();
  expect(machine.commands().map(({ mark }) => mark)).toEqual(['shop-test']);
  expect(machine.reading()!.rucher!.cpu).toBe(CALM_MACHINE.command.threads);
  const ended = new Promise((resolve) => child.once('exit', resolve));
  child.stdin.end();
  await ended;
  await machine.sample();
  expect(machine.commands()).toEqual([]);
  expect(machine.reading()!.rucher!.cpu).toBe(0);
});

test('the made-up machine keeps a file that was prepared', () => {
  const file = join(folder(), 'machine.json');
  writeFileSync(file, '{ "temperature": 95 }');
  expect(fakeMachine(file).reading()!.sensors[0]!.temperature).toBe(95);
  expect(readFileSync(file, 'utf8')).toBe('{ "temperature": 95 }');
});
