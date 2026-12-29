import { beforeEach, expect, test, vi } from 'vite-plus/test';

const state = vi.hoisted(() => ({
  channel: undefined as { onmessage: (event: unknown) => void } | undefined,
  tauri: true,
}));
const invoke = vi.hoisted(() => vi.fn());
const notification = vi.hoisted(() => ({
  isPermissionGranted: vi.fn(),
  requestPermission: vi.fn(),
  sendNotification: vi.fn(),
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke,
  isTauri: () => state.tauri,
  Channel: class {
    onmessage: (event: unknown) => void = () => {};
    constructor() {
      state.channel = this;
    }
  },
}));
const events = vi.hoisted(() => ({
  handlers: new Map<string, (message: { payload: unknown }) => void>(),
  stops: [] as ReturnType<typeof vi.fn>[],
}));
vi.mock('@tauri-apps/api/event', () => ({
  listen: (name: string, handler: (message: { payload: unknown }) => void) => {
    events.handlers.set(name, handler);
    const stop = vi.fn();
    events.stops.push(stop);
    return Promise.resolve(stop);
  },
}));
vi.mock('@tauri-apps/plugin-notification', () => notification);
vi.mock('@tauri-apps/api/app', () => ({ getVersion: () => Promise.resolve('0.1.0-beta.1') }));

const { tauriPlatform } = await import('../src/platform/tauri.ts');
const { currentPlatform } = await import('../src/platform/index.ts');

beforeEach(() => {
  vi.clearAllMocks();
  state.tauri = true;
  invoke.mockImplementation((command: string) => {
    if (command === 'rucher_connect') return Promise.resolve(7);
    if (command === 'rucher_send') return Promise.resolve(true);
    return Promise.resolve(undefined);
  });
});

test('connect hands a channel to rucher_connect and resolves a transport', async () => {
  const transport = await tauriPlatform().connect();
  expect(invoke).toHaveBeenCalledWith('rucher_connect', { onEvent: state.channel });
  expect(typeof transport.send).toBe('function');
});

test('lines arriving before onLine are delivered after it', async () => {
  const transport = await tauriPlatform().connect();
  state.channel!.onmessage({ kind: 'line', line: 'a' });
  state.channel!.onmessage({ kind: 'line', line: 'b' });
  const lines: string[] = [];
  transport.onLine((line) => lines.push(line));
  state.channel!.onmessage({ kind: 'line', line: 'c' });
  expect(lines).toEqual(['a', 'b', 'c']);
});

test('send passes the id and the line without its trailing newline', async () => {
  const transport = await tauriPlatform().connect();
  expect(transport.send('hello\n')).toBe(true);
  await vi.waitFor(() =>
    expect(invoke).toHaveBeenCalledWith('rucher_send', { id: 7, line: 'hello' }),
  );
});

test('a close event with an error notifies listeners and stops sends', async () => {
  const transport = await tauriPlatform().connect();
  const errors: (Error | undefined)[] = [];
  transport.onClose((error) => errors.push(error));
  state.channel!.onmessage({ kind: 'close', error: 'boom' });
  expect(errors[0]).toBeInstanceOf(Error);
  expect(errors[0]!.message).toBe('boom');
  expect(transport.send('x')).toBe(false);
});

test('a close that arrives before onClose reaches the listener', async () => {
  const transport = await tauriPlatform().connect();
  state.channel!.onmessage({ kind: 'close', error: 'late' });
  const errors: (Error | undefined)[] = [];
  transport.onClose((error) => errors.push(error));
  expect(errors).toHaveLength(1);
  expect(errors[0]!.message).toBe('late');
});

test('sends reach invoke in call order even when the first is slow', async () => {
  const transport = await tauriPlatform().connect();
  const order: string[] = [];
  invoke.mockImplementation(async (command: string, args: { line?: string }) => {
    if (command !== 'rucher_send') return undefined;
    if (args.line === 'a') await new Promise((resolve) => setTimeout(resolve, 20));
    order.push(args.line!);
    return true;
  });
  transport.send('a');
  transport.send('b');
  await vi.waitFor(() => expect(order).toEqual(['a', 'b']));
});

test('a send answered false closes the transport once and drops the queue', async () => {
  const transport = await tauriPlatform().connect();
  const closes: (Error | undefined)[] = [];
  transport.onClose((error) => closes.push(error));
  invoke.mockImplementation((command: string) =>
    Promise.resolve(command === 'rucher_send' ? false : undefined),
  );
  transport.send('a');
  transport.send('b');
  await vi.waitFor(() => expect(closes).toHaveLength(1));
  const sends = invoke.mock.calls.filter(([command]) => command === 'rucher_send');
  expect(sends).toEqual([['rucher_send', { id: 7, line: 'a' }]]);
  expect(transport.send('c')).toBe(false);
  state.channel!.onmessage({ kind: 'close' });
  expect(closes).toEqual([undefined]);
});

test('a rejected send closes the transport with an Error', async () => {
  const transport = await tauriPlatform().connect();
  const closes: (Error | undefined)[] = [];
  transport.onClose((error) => closes.push(error));
  invoke.mockImplementation((command: string) =>
    command === 'rucher_send' ? Promise.reject('ipc down') : Promise.resolve(undefined),
  );
  transport.send('a');
  await vi.waitFor(() => expect(closes).toHaveLength(1));
  expect(closes[0]!.message).toBe('ipc down');
  expect(transport.send('b')).toBe(false);
});

test('close notifies listeners and stops sends', async () => {
  const transport = await tauriPlatform().connect();
  const closes: (Error | undefined)[] = [];
  transport.onClose((error) => closes.push(error));
  transport.close();
  expect(invoke).toHaveBeenCalledWith('rucher_close', { id: 7 });
  expect(closes).toEqual([undefined]);
  expect(transport.send('x')).toBe(false);
});

test('a rejected rucher_connect rejects connect', async () => {
  invoke.mockRejectedValueOnce('no server');
  await expect(tauriPlatform().connect()).rejects.toThrow('no server');
});

test('notify requests permission when not granted and sends once granted', async () => {
  notification.isPermissionGranted.mockResolvedValue(false);
  notification.requestPermission.mockResolvedValue('granted');
  tauriPlatform().notify({ title: 't', body: 'b' });
  await vi.waitFor(() =>
    expect(notification.sendNotification).toHaveBeenCalledWith({ title: 't', body: 'b' }),
  );
  expect(notification.requestPermission).toHaveBeenCalledOnce();
});

test('notify gives the target to the shell and skips the plugin when it shows it', async () => {
  invoke.mockImplementation((command: string) => Promise.resolve(command === 'notify'));
  tauriPlatform().notify({
    title: 't',
    body: 'b',
    target: { session: 's1', agent: 'review' },
  });
  await vi.waitFor(() =>
    expect(invoke).toHaveBeenCalledWith('notify', {
      title: 't',
      body: 'b',
      session: 's1',
      agent: 'review',
    }),
  );
  await Promise.resolve();
  expect(notification.sendNotification).not.toHaveBeenCalled();
});

test('onDrop hands the dropped paths and stops listening', async () => {
  const dropped: unknown[] = [];
  const stop = tauriPlatform().onDrop!((paths, at) => dropped.push([paths, at]));
  events.handlers.get('rucher://drop')!({
    payload: { paths: ['/a/b.md', '/a/c.png'], x: 3, y: 4 },
  });
  expect(dropped).toEqual([[['/a/b.md', '/a/c.png'], { x: 3, y: 4 }]]);
  stop();
  await vi.waitFor(() => expect(events.stops.at(-1)).toHaveBeenCalled());
});

test('onOpen gets the event and the argv kept at launch', async () => {
  invoke.mockImplementation((command: string) =>
    Promise.resolve(command === 'take_pending_open' ? { session: 's0', agent: null } : undefined),
  );
  const opened: unknown[] = [];
  tauriPlatform().onOpen!((target) => opened.push(target));
  await vi.waitFor(() => expect(opened).toEqual([{ session: 's0', agent: null }]));
  events.handlers.get('rucher://open')!({ payload: { session: 's1', agent: 'fix' } });
  events.handlers.get('rucher://open')!({ payload: { session: null, agent: 'x' } });
  expect(opened).toEqual([
    { session: 's0', agent: null },
    { session: 's1', agent: 'fix' },
  ]);
});

test('pickFiles and readImage go to the shell', async () => {
  invoke.mockImplementation((command: string) =>
    Promise.resolve(command === 'pick_files' ? ['/a.png'] : undefined),
  );
  const platform = tauriPlatform();
  expect(await platform.pickFiles!({ images: true })).toEqual(['/a.png']);
  expect(invoke).toHaveBeenCalledWith('pick_files', { images: true });
  await platform.readImage!('/a.png');
  expect(invoke).toHaveBeenCalledWith('read_image', { path: '/a.png' });
});

test('clipboardImage asks the shell', async () => {
  invoke.mockResolvedValueOnce(null);
  expect(await tauriPlatform().clipboardImage!()).toBeNull();
  expect(invoke).toHaveBeenCalledWith('clipboard_image');
});

test('currentPlatform picks tauri inside Tauri', () => {
  expect(currentPlatform().id).toBe('tauri');
});

test('the app and the CLI tell their versions', async () => {
  invoke.mockImplementation((command: string) =>
    command === 'rucher_cli_version'
      ? Promise.resolve('{"version":"0.7.0","protocolVersion":3}')
      : Promise.resolve(undefined),
  );
  const platform = tauriPlatform();
  expect(await platform.version!()).toBe('0.1.0-beta.1');
  expect(await platform.cliVersion!()).toEqual({ version: '0.7.0', protocolVersion: 3 });
});

test('clipboardText asks the shell', async () => {
  invoke.mockResolvedValue('copied');
  expect(await tauriPlatform().clipboardText!()).toBe('copied');
  expect(invoke).toHaveBeenCalledWith('clipboard_text');
});

test('the update goes to the shell with nothing but the agreement', async () => {
  const update = tauriPlatform().update!;
  await update.check();
  await update.start(true);
  await update.status();
  await update.cancel();
  await update.release();
  await update.dismiss();
  await update.restartApp();
  expect(invoke.mock.calls).toEqual([
    ['rucher_update_check'],
    ['rucher_update_start', { yes: true }],
    ['rucher_update_status'],
    ['rucher_update_cancel'],
    ['rucher_update_release'],
    ['rucher_update_dismiss'],
    ['rucher_restart_app'],
  ]);
});
