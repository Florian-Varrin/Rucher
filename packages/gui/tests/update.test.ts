import { createSSRApp } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { afterEach, beforeEach, expect, test, vi } from 'vite-plus/test';
import {
  encodeLine,
  ERROR_CODES,
  failure,
  memoryTransportPair,
  parseLine,
  PROTOCOL_VERSION,
} from '@rucher/protocol';
import { serveMock } from '../src/mock/server.ts';
import { createDrafts, type DraftStore, memoryStore } from '../src/chat/drafts.ts';
import { createUnsent, keepAsDrafts } from '../src/chat/unsent.ts';
import { CLI_RECHECK_MS, createDesk, type Desk } from '../src/desk/store.ts';
import { manualCommand, STATUS_POLL_MS, STUCK_SECONDS } from '../src/desk/update.ts';
import type { Platform, UpdateOutput } from '../src/platform/index.ts';
import VersionGate from '../src/shell/VersionGate.vue';

const BETA = '0.8.0-beta.2';

const lines = (...values: object[]) => values.map((value) => JSON.stringify(value) + '\n').join('');
const output = (text: string, running = false, errors = ''): UpdateOutput => ({
  running,
  output: text,
  errors,
});
const step = (name: string) => ({ type: 'step', step: name, state: 'start' });
const result = (status: string, more: object = {}) => ({
  type: 'result',
  status,
  app: '0.7.0',
  message: status,
  finish: [],
  restartApp: false,
  ...more,
});
const plan = (app: object = {}) => ({
  type: 'plan',
  channel: 'beta',
  cli: { installed: '0.7.0-beta.1', target: BETA, change: true },
  app: { installed: '0.7.0', target: BETA, change: true, downgrade: false, ...app },
  password: true,
});

interface Host {
  // The installed CLI: null once it speaks the app's protocol.
  old: boolean;
  checked: UpdateOutput;
  // What the running update says, then how it ends.
  record: UpdateOutput | null;
  refuses?: string;
}

function setup(host: Partial<Host> = {}, app = BETA) {
  const state: Host = {
    old: true,
    checked: output(lines(plan(), result('available'))),
    record: null,
    ...host,
  };
  const calls: string[] = [];
  const servers: ReturnType<typeof memoryTransportPair>[1][] = [];
  const platform: Platform = {
    id: 'tauri',
    connect() {
      calls.push('connect');
      if (state.refuses) return Promise.reject(new Error(state.refuses));
      const [client, server] = memoryTransportPair();
      if (!state.old) {
        servers.push(server);
        serveMock(server);
        return Promise.resolve(client);
      }
      server.onLine((line) => {
        const message = parseLine(line);
        if (message.kind !== 'request') return;
        server.send(
          encodeLine(
            failure(message.message.id, {
              code: ERROR_CODES.PROTOCOL_MISMATCH,
              message: 'mismatch',
              data: {
                server: PROTOCOL_VERSION - 1,
                client: PROTOCOL_VERSION,
                version: '0.7.0-beta.1',
                runners: 0,
                busy: 0,
              },
            }),
          ),
        );
      });
      return Promise.resolve(client);
    },
    startServer() {
      calls.push('startServer');
      return Promise.resolve();
    },
    version: () => Promise.resolve(app),
    cliVersion: () =>
      Promise.resolve({
        version: state.old ? '0.7.0-beta.1' : BETA,
        protocolVersion: state.old ? PROTOCOL_VERSION - 1 : PROTOCOL_VERSION,
      }),
    update: {
      check: () => {
        calls.push('check');
        return Promise.resolve(state.checked);
      },
      start: (yes) => {
        calls.push(yes ? 'start yes' : 'start');
        state.record = output('', true);
        return Promise.resolve();
      },
      status: () => Promise.resolve(state.record),
      cancel: () => {
        calls.push('cancel');
        return Promise.resolve();
      },
      release: () => {
        calls.push('release');
        if (state.record) state.record = { ...state.record, released: true };
        return Promise.resolve();
      },
      dismiss: () => {
        calls.push('dismiss');
        state.record = null;
        return Promise.resolve();
      },
      restartApp: () => {
        calls.push('restartApp');
        return Promise.resolve();
      },
    },
    notify: () => {},
  };
  const desk = createDesk(platform, { storage: undefined });
  desks.push(desk);
  const drop = () => servers.at(-1)!.close();
  return { desk, host: state, calls, platform, drop };
}

const desks: Desk[] = [];
const saveUnsent = () => Promise.resolve(true);
const html = (desk: Desk) => renderToString(createSSRApp(VersionGate, { desk, saveUnsent }));
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
const poll = () => tick(STATUS_POLL_MS);

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  for (const desk of desks.splice(0)) desk.stop();
  vi.useRealTimers();
});

async function started(host: Partial<Host> = {}, app = BETA) {
  const test = setup(host, app);
  await test.desk.start();
  await tick();
  return test;
}

test('the manual command follows the channel', () => {
  expect(manualCommand('0.7.0', '0.8.0')).toBe('npm i -g @rucher/cli@latest');
  expect(manualCommand('0.7.0-beta.1', '0.8.0')).toBe('npm i -g @rucher/cli@beta');
  expect(manualCommand('unknown', '0.8.0-beta.1')).toBe('npm i -g @rucher/cli@beta');
});

test('a browser keeps the command to run, for the stable channel on a stable version', async () => {
  const { platform } = setup({}, '0.8.0');
  const bare: Platform = { ...platform };
  for (const gesture of ['update', 'cliVersion', 'version'] as const) {
    Reflect.deleteProperty(bare, gesture);
  }
  const desk = createDesk(bare, { storage: undefined });
  desks.push(desk);
  desk.state.gate = { kind: 'cli', cli: '0.7.0', app: '0.8.0' };
  const page = await html(desk);
  expect(page).toContain('npm i -g @rucher/cli@latest');
  expect(page).toContain('reconnects by itself');
  expect(page).not.toContain('<button');
});

test('a successful update shows its steps, reconnects and can be dismissed', async () => {
  const { desk, host, calls } = await started();
  expect(await html(desk)).toContain('CLI 0.7.0-beta.1 → 0.8.0-beta.2');
  expect(await html(desk)).toContain('Your password will be asked');

  await desk.updates.start(false);
  host.record = output(lines(plan(), step('download'), step('password')), true);
  await poll();
  expect(await html(desk)).toContain('Waiting for your password');

  host.old = false;
  host.record = output(lines(result('updated', { message: 'Updated: CLI' })));
  await poll();
  await tick();
  expect(desk.state.connection).toBe('open');
  expect(await html(desk)).toContain('Updated: CLI');
  expect(await html(desk)).not.toContain('Restart the app');
  await desk.updates.dismiss();
  expect(desk.state.update).toBeNull();
  expect(calls).not.toContain('startServer');
});

test('a replaced app offers to restart, and not once it is the new one', async () => {
  const ended = output(lines(result('updated', { app: BETA, restartApp: true })));
  const old = await started({ record: ended }, '0.7.0');
  expect(await html(old.desk)).toContain('Restart the app');
  await old.desk.updates.restartApp(() => Promise.resolve(true));
  expect(old.calls).toContain('restartApp');

  const renewed = await started({ old: false, record: ended });
  expect(await html(renewed.desk)).toContain('data-testid="update-ended"');
  expect(await html(renewed.desk)).not.toContain('Restart the app');
});

test('a CLI without update gets the command to run by hand, and no button', async () => {
  const { desk } = await started({ checked: output('', false, 'Unknown command update') });
  const page = await html(desk);
  expect(page).toContain('npm i -g @rucher/cli@beta');
  expect(page).toContain('Unknown command update');
  expect(page).not.toContain('<button');
});

test('a channel with nothing newer gives the command too', async () => {
  const { desk } = await started({ checked: output(lines(plan(), result('up-to-date'))) });
  expect(await html(desk)).toContain('data-testid="update-manual"');
});

test('an older app is announced before anything is done', async () => {
  const { desk, calls } = await started({
    checked: output(
      lines(plan({ installed: '0.9.0', target: BETA, downgrade: true }), result('available')),
    ),
  });
  const page = await html(desk);
  expect(page).toContain('This installs an older app');
  expect(page).toContain(`Update with the older app ${BETA}`);
  expect(calls).not.toContain('start');
});

test('agents at work are counted and named before they are stopped', async () => {
  const { desk, host, calls } = await started();
  await desk.updates.start(false);
  host.record = output(
    lines(
      result('confirm', {
        message: 'stops:\n  api: main is working\n  web: main is working',
        working: [{ state: 'working' }, { state: 'working' }],
      }),
    ),
  );
  await poll();
  const page = await html(desk);
  expect(page).toContain('2 at work');
  expect(page).toContain('web: main is working');
  expect(calls).not.toContain('start yes');
  await desk.updates.start(true);
  expect(calls).toContain('start yes');
});

test('a cancelled password says nothing changed and offers to try again', async () => {
  const { desk, host } = await started();
  await desk.updates.start(false);
  host.record = output(lines(result('cancelled', { message: 'No password, nothing changed' })));
  await poll();
  expect(await html(desk)).toContain('No password, nothing changed');
  expect(await html(desk)).toContain('Try again');
});

test('a failure halfway gives the commands that finish it', async () => {
  const { desk, host } = await started();
  await desk.updates.start(false);
  host.record = output(
    lines(
      result('failed', {
        message: 'The update did not finish',
        finish: ['sudo dpkg --configure -a'],
      }),
    ),
  );
  await poll();
  const page = await html(desk);
  expect(page).toContain('To finish by hand');
  expect(page).toContain('sudo dpkg --configure -a');
});

test('a refusal from the check is said, with no update button', async () => {
  const { desk } = await started({
    checked: output(lines(result('failed', { message: 'Another update is running' }))),
  });
  const page = await html(desk);
  expect(page).toContain('Another update is running');
  expect(page).not.toContain('data-testid="update-start"');
});

test('a second click starts nothing more', async () => {
  const { desk, calls } = await started();
  await Promise.all([desk.updates.start(false), desk.updates.start(false)]);
  expect(calls.filter((call) => call === 'start')).toHaveLength(1);
});

test('an update still running when the app comes back is followed, with no server', async () => {
  const { desk, host, calls } = await started({ record: output(lines(step('app')), true) });
  expect(await html(desk)).toContain('Installing the app');
  await tick(30_000);
  expect(calls).not.toContain('connect');
  expect(calls).not.toContain('startServer');

  host.old = false;
  host.record = output(lines(result('updated')));
  await poll();
  await tick();
  expect(desk.state.connection).toBe('open');
});

test('an update that ended without a word is said to be unknown', async () => {
  const { desk } = await started({ record: output(lines(step('cli')), false, 'killed') });
  const page = await html(desk);
  expect(page).toContain('cannot know how the update ended');
  expect(page).toContain('killed');
});

test('an unanswered question is not asked again when the app comes back', async () => {
  const { desk, calls } = await started({ record: output(lines(result('confirm'))) });
  expect(calls).toContain('dismiss');
  expect(desk.state.update?.phase).toBe('offer');
});

test('a connection lost to the update holds until it ends', async () => {
  const { desk, host, calls, drop } = await started({ old: false });
  expect(desk.state.connection).toBe('open');
  host.record = output(lines(step('stop')), true);
  drop();
  await tick(30_000);
  expect(calls.filter((call) => call === 'connect')).toHaveLength(1);
  expect(desk.state.connection).toBe('reconnecting');
  expect(desk.state.error).toBeNull();
  expect(await html(desk)).toContain('Stopping the server');

  host.record = output(lines(result('updated')));
  await poll();
  await tick();
  expect(desk.state.connection).toBe('open');
});

test('an update run from a terminal is progress, not an error', async () => {
  const { desk, host } = await started({
    old: false,
    refuses: 'Rucher is being updated: the server starts again once it is done',
  });
  expect(desk.state.error).toBeNull();
  expect(await html(desk)).toContain('Rucher is being updated');
  delete host.refuses;
  await tick(CLI_RECHECK_MS);
  expect(desk.state.connection).toBe('open');
  expect(await html(desk)).not.toContain('Rucher is being updated');
});

test('an update can be cancelled until the install begins', async () => {
  const { desk, host, calls } = await started();
  await desk.updates.start(false);
  host.record = output(lines(step('download'), step('stop'), step('password')), true);
  await poll();
  expect(await html(desk)).toContain('data-testid="update-cancel"');
  await desk.updates.cancel();
  expect(calls).toContain('cancel');

  const accepted = { type: 'step', step: 'password', state: 'done' };
  const refused = { type: 'step', step: 'password', state: 'failed' };
  for (const said of [
    lines(step('password'), accepted),
    lines(step('cli')),
    lines(step('password'), refused, step('start')),
  ]) {
    host.record = output(said, true);
    await poll();
    expect(await html(desk)).not.toContain('data-testid="update-cancel"');
  }
});

test('an update cancelled during the download reads as cancelled', async () => {
  const { desk } = await started({
    record: { ...output(lines(step('download'))), cancelled: true },
  });
  const page = await html(desk);
  expect(page).toContain('Cancelled, nothing changed');
  expect(page).not.toContain('cannot know');
});

test('a silent update can be left aside, and the app connects', async () => {
  const running = output(lines(step('app')), true);
  const { desk, host, calls } = await started({
    old: false,
    record: { ...running, silent: STUCK_SECONDS - 1 },
  });
  expect(await html(desk)).not.toContain('Connect anyway');
  host.record = { ...running, silent: STUCK_SECONDS };
  await poll();
  expect(await html(desk)).toContain('Connect anyway');
  expect(calls).not.toContain('connect');

  await desk.updates.release();
  await tick();
  expect(desk.state.connection).toBe('open');
  await poll();
  expect(await html(desk)).toContain('no longer waits');
});

test('a channel with nothing newer gives the command of the app channel', async () => {
  const checked = output(lines(plan(), result('up-to-date')));
  // The installed CLI here is a beta.
  const stable = await started({ checked }, '0.8.0');
  expect(await html(stable.desk)).toContain('npm i -g @rucher/cli@latest');
  const beta = await started({ checked });
  beta.desk.state.gate = { kind: 'cli', cli: '0.7.0', app: BETA };
  expect(await html(beta.desk)).toContain('npm i -g @rucher/cli@beta');
});

test('a refused check still gives the command to run by hand', async () => {
  const { desk } = await started({
    checked: output(lines(result('failed', { message: 'npm is not on the PATH' }))),
  });
  expect(await html(desk)).toContain('npm i -g @rucher/cli@beta');
});

function diskStore(): DraftStore {
  const store = memoryStore();
  let id = 0;
  return {
    ...store,
    add: async (draft) => {
      await store.add(draft);
      return ++id;
    },
  };
}

test('a restart first saves every unsent message as a draft', async () => {
  const unsent = createUnsent();
  const drafts = createDrafts(diskStore());
  const image = { id: 'i', mediaType: 'image/png', data: 'AA==', bytes: 1 } as const;
  unsent.show('a');
  Object.assign(unsent.field, { text: 'half [Image #1]', images: [image] });
  unsent.show('b');
  unsent.field.text = 'shown';
  expect(await keepAsDrafts(unsent, drafts)).toBe(true);
  expect(drafts.stacks.a).toMatchObject([{ text: 'half [Image #1]', images: [image] }]);
  expect(drafts.stacks.b).toMatchObject([{ text: 'shown' }]);
  expect(unsent.written()).toEqual([]);
});

test('text that cannot be saved on disk keeps the app from restarting', async () => {
  const ended = output(lines(result('updated', { app: BETA, restartApp: true })));
  const { desk, calls } = await started({ record: ended }, '0.7.0');
  const unsent = createUnsent();
  unsent.show('a');
  unsent.field.text = 'half';
  // Held in memory only, as when the disk cannot be read.
  await desk.updates.restartApp(() => keepAsDrafts(unsent, createDrafts(memoryStore())));
  expect(calls).not.toContain('restartApp');
  expect(unsent.field.text).toBe('half');
  expect(await html(desk)).toContain('the app was not restarted');

  await desk.updates.restartApp(() => keepAsDrafts(unsent, createDrafts(diskStore())));
  expect(calls).toContain('restartApp');
});

test('a released update that keeps the server down says how to end it', async () => {
  const { desk, host } = await started({
    refuses: 'Rucher is being updated: the server starts again once it is done',
    record: { ...output(lines(step('cli')), true), released: true, pid: 4242 },
  });
  const page = await html(desk);
  expect(page).toContain('The server cannot start until the update ends');
  expect(page).toContain('kill -9 4242');
  expect(page).not.toContain('no longer waits');

  delete host.refuses;
  host.old = false;
  await tick(CLI_RECHECK_MS);
  expect(desk.state.connection).toBe('open');
  expect(await html(desk)).not.toContain('cannot start');
});
