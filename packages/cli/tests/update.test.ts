import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { open } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { createWorkspace } from '@rucher/core';
import { startServer, type RunningServer } from '@rucher/server';
import {
  processStart,
  runAsync,
  runningServer,
  rucherPaths,
  serverLockPath,
  takeServerLock,
} from '@rucher/system';
import { afterEach, expect, test } from 'vite-plus/test';
import { connectServer, serverStart } from '../src/commands/server.ts';
import { update, type UpdateOptions } from '../src/commands/update.ts';
import { compareVersions, INSTALL_SCRIPT, isVersion } from '../src/update-machine.ts';
import { fakeHarness } from '../../server/tests/fake-harness.ts';
import { tempDirectory } from './helpers.ts';
import { INSTALLED, type Machine, machine, NAMED_APP, NEXT, NEXT_APP } from './update-machine.ts';

const machines: Machine[] = [];
const servers: RunningServer[] = [];

afterEach(async () => {
  for (const server of servers.splice(0)) await server.stop();
  for (const { downloads, unlock } of machines.splice(0)) {
    unlock();
    downloads.server.closeAllConnections();
    downloads.server.close();
  }
});

async function setUp(options?: { rootNpm?: boolean }): Promise<Machine> {
  const made = await machine(options);
  machines.push(made);
  return made;
}

async function run(on: Machine, options: Partial<UpdateOptions> = {}): Promise<number> {
  const code = await update(on.io, { check: false, json: false, yes: false, ...options }, on.deps);
  expect(on.calls().filter((call) => call.startsWith('REAL PROGRAM'))).toEqual([]);
  return code;
}

const said = (on: Machine) => on.io.output.join('') + on.io.errors.join('');
const events = (on: Machine) =>
  on.io.output
    .join('')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as Record<string, unknown>);

// What ran that changes something.
const changes = (on: Machine) => on.calls().filter((call) => !call.startsWith('npm view'));

async function boot(on: Machine, message?: string, harness = fakeHarness()) {
  const repo = join(tempDirectory('repo-'), 'shop-api');
  mkdirSync(repo, { recursive: true });
  createWorkspace('shop', { repos: [repo], env: on.env });
  const server = await startServer({
    env: on.env,
    version: '0.0.0-test',
    harness: () => harness,
    history: () => Promise.resolve({ messages: [], start: 0, total: 0 }),
    pollMs: 20,
    idleMinutes: 0,
    closeTimeoutMs: 1500,
  });
  servers.push(server);
  if (message) await work(on, 'checkout', message);
  return server;
}

// A session left waiting for an answer.
async function work(on: Machine, name: string, message: string) {
  const client = await connectServer(on.io, false);
  const { session } = await client.request('session.create', {
    workspace: 'shop',
    name,
    kind: 'active',
  });
  await client.request('chat.send', {
    session: session.id,
    target: { to: 'main' },
    text: message,
  });
  await expect
    .poll(async () => {
      const { runners } = await client.request('state.snapshot', {});
      return runners.find((runner) => runner.session === session.id)?.permissions.length;
    })
    .toBe(1);
  client.close();
}

// Calls `then` when the output first holds `text`.
function when(on: Machine, text: string, then: () => void) {
  const write = on.io.stdout;
  let seen = false;
  on.io.stdout = (chunk) => {
    write(chunk);
    if (!seen && chunk.includes(text)) {
      seen = true;
      then();
    }
  };
}

test('versions are compared as releases, and nothing else passes for one', () => {
  expect(compareVersions('0.8.0', '0.8.0-beta.1')).toBe(1);
  expect(compareVersions('0.8.0-beta.2', '0.8.0-beta.10')).toBe(-1);
  expect(compareVersions('0.10.0', '0.9.9')).toBe(1);
  expect(compareVersions('1.0.0', '1.0.0')).toBe(0);
  for (const bad of ['1.0', '1.0.0; rm -rf /', '1.0.0\n', '../1.0.0', '1.0.0-rc.1']) {
    expect(isVersion(bad)).toBe(false);
  }
});

test('up to date: nothing is downloaded, asked or run', async () => {
  const on = await setUp();
  on.set({ published: { version: INSTALLED, appVersion: NAMED_APP } });
  expect(await run(on)).toBe(0);
  expect(said(on)).toContain('Nothing to update');
  expect(changes(on)).toEqual([]);
  expect(on.downloads.requests).toEqual([]);
});

test('the CLI and the app, with one password and no personal detail sent', async () => {
  const on = await setUp({ rootNpm: true });
  const before = readdirSync(tmpdir()).filter((name) => name.startsWith('rucher-update-'));
  expect(await run(on)).toBe(0);
  expect([on.cli(), on.app()]).toEqual([NEXT, NEXT_APP]);
  expect(on.calls()).toEqual([
    `npm view @rucher/cli@${INSTALLED.includes('-') ? 'beta' : 'latest'}`,
    'sudo',
    `npm install -g --prefix ${join(on.root, 'prefix')} @rucher/cli@${NEXT} as root locked`,
    `apt-get -o DPkg::Lock::Timeout=120 install -y --no-remove rucher-desktop_${NEXT_APP}_amd64.deb`,
  ]);
  expect(said(on)).toContain('Close and reopen the app');
  expect(on.downloads.requests.map((request) => request.headers['user-agent'])).toEqual([
    'rucher',
    'rucher',
  ]);
  expect(on.downloads.requests.some((request) => 'authorization' in request.headers)).toBe(false);
  expect(readdirSync(tmpdir()).filter((name) => name.startsWith('rucher-update-'))).toEqual(before);
});

test("the user's own npm folder: the password is for the app alone", async () => {
  const on = await setUp();
  expect(await run(on)).toBe(0);
  expect(on.calls().slice(1)).toEqual([
    'sudo',
    expect.stringContaining('apt-get'),
    `npm install -g --prefix ${join(on.root, 'prefix')} @rucher/cli@${NEXT} locked`,
  ]);
});

test('no app: only the CLI, without a password when the folder is the user’s', async () => {
  const on = await setUp();
  on.set({ app: null });
  expect(await run(on)).toBe(0);
  expect([on.cli(), on.app()]).toEqual([NEXT, null]);
  expect(on.calls()).not.toContain('sudo');
  expect(on.downloads.requests).toEqual([]);
});

test('not Linux amd64: only the CLI, the app is not looked at', async () => {
  const on = await setUp();
  on.deps.arch = 'arm64';
  expect(await run(on)).toBe(0);
  expect([on.cli(), on.app()]).toEqual([NEXT, NAMED_APP]);
  expect(said(on)).toContain('only the CLI');
});

test('CLI already newest, app behind: the app follows, the server keeps running', async () => {
  const on = await setUp({ rootNpm: true });
  on.set({ published: { version: INSTALLED, appVersion: NAMED_APP }, app: '0.0.1' });
  await boot(on);
  const pid = runningServer(on.env)?.pid;
  expect(await run(on)).toBe(0);
  expect(on.app()).toBe(NAMED_APP);
  expect(changes(on)).toEqual(['sudo', expect.stringContaining('apt-get')]);
  expect(runningServer(on.env)?.pid).toBe(pid);
});

test('an app newer than the CLI names goes back to it', async () => {
  const on = await setUp();
  on.set({ published: { version: '0.0.1', appVersion: '0.0.1' }, app: '99.0.0' });
  expect(await run(on)).toBe(0);
  expect(on.app()).toBe(NAMED_APP);
  expect(on.cli()).toBe(INSTALLED);
  expect(said(on)).toContain('older than yours');
  expect(on.calls().at(-1)).toContain('--allow-downgrades');
});

test.each(['checksum', 'cut', 'limit'] as const)(
  'a download fault (%s) changes nothing and the server keeps running',
  async (fault) => {
    const on = await setUp({ rootNpm: true });
    on.downloads.fault = fault;
    await boot(on);
    const pid = runningServer(on.env)?.pid;
    expect(await run(on, { yes: true })).toBe(1);
    expect(said(on)).toContain('Nothing changed');
    expect(said(on)).toMatch(
      { checksum: /Wrong checksum/, cut: /Cannot download/, limit: /without a token/ }[fault],
    );
    expect(changes(on)).toEqual([]);
    expect(runningServer(on.env)?.pid).toBe(pid);
  },
);

test('a file swapped during the password is not installed', async () => {
  const on = await setUp({ rootNpm: true });
  on.set({ tamper: true });
  expect(await run(on)).toBe(1);
  expect([on.cli(), on.app()]).toEqual([INSTALLED, NAMED_APP]);
  expect(said(on)).toContain('changed before the install\nNothing changed');
  expect(said(on)).not.toContain('by hand');
});

test('agents at work are named, and a no changes nothing', async () => {
  const on = await setUp({ rootNpm: true });
  await boot(on, 'ask rm -rf build');
  const pid = runningServer(on.env)?.pid;
  on.answer = false;
  expect(await run(on)).toBe(2);
  expect(said(on)).toContain('checkout: main waits for your answer');
  expect(on.asked).toEqual(['Update now?']);
  expect(changes(on)).toEqual([]);
  expect(runningServer(on.env)?.pid).toBe(pid);
});

test('with no terminal and no --yes, agents at work stop the update', async () => {
  const on = await setUp();
  await boot(on, 'ask rm -rf build');
  on.deps.confirm = null;
  expect(await run(on)).toBe(2);
  expect(said(on)).toContain('--yes');
  expect(changes(on)).toEqual([]);
});

test('a new CLI asks to restart the sessions still open', async () => {
  const on = await setUp({ rootNpm: true });
  expect(await run(on, { yes: true })).toBe(0);
  expect(said(on)).toContain('Restart the Claude Code sessions still open');
});

test('a yes stops the server, installs, and starts the new CLI’s server', async () => {
  const on = await setUp({ rootNpm: true });
  await boot(on, 'ask rm -rf build');
  expect(await run(on)).toBe(0);
  expect(on.calls().at(-1)).toBe('rucher server start --json');
  expect(runningServer(on.env)).toBeUndefined();
  expect(said(on)).toContain('1 open session(s) were closed');
});

test('a refused password changes nothing and the server starts again', async () => {
  const on = await setUp({ rootNpm: true });
  on.set({ password: 'refused' });
  await boot(on);
  expect(await run(on)).toBe(2);
  expect([on.cli(), on.app()]).toEqual([INSTALLED, NAMED_APP]);
  expect(said(on)).toContain('No password, nothing changed');
  expect(on.calls().at(-1)).toBe('rucher server start --json');
});

test('the app fails after the CLI: says both, keeps the file, gives the command', async () => {
  const on = await setUp({ rootNpm: true });
  on.set({ apt: 'fails' });
  await boot(on);
  expect(await run(on, { json: true })).toBe(1);
  const result = events(on).at(-1) as { finish: string[]; message: string; cli: string };
  expect(result).toMatchObject({ type: 'result', status: 'failed', cli: NEXT, app: NAMED_APP });
  expect(result.message).toContain(`CLI ${NEXT} is installed, the app is not updated`);
  expect(result.finish).toHaveLength(1);
  const kept = /sudo apt-get install (\S+)$/.exec(result.finish[0]!)![1]!;
  expect(basename(kept)).toBe(`rucher-desktop_${NEXT_APP}_amd64.deb`);
  expect(statSync(kept).isFile()).toBe(true);
  expect(on.calls().at(-1)).toBe('rucher server start --json');
});

test('npm fails: the command to run by hand, and the server starts again', async () => {
  const on = await setUp({ rootNpm: true });
  on.set({ npmInstall: 'fails' });
  await boot(on);
  expect(await run(on)).toBe(1);
  expect(said(on)).toContain(
    `sudo npm install -g --prefix ${join(on.root, 'prefix')} @rucher/cli@${NEXT}`,
  );
  expect(said(on)).toContain('npm error network');
  expect([on.cli(), on.app()]).toEqual([INSTALLED, NAMED_APP]);
  expect(on.calls().some((call) => call.startsWith('apt-get'))).toBe(false);
  expect(on.calls().at(-1)).toBe('rucher server start --json');
});

test('a server that was not running stays stopped', async () => {
  const on = await setUp();
  expect(await run(on)).toBe(0);
  expect(on.calls().filter((call) => call.startsWith('rucher'))).toEqual([]);
});

test('--check says what would change and touches nothing', async () => {
  const on = await setUp({ rootNpm: true });
  await boot(on, 'ask rm -rf build');
  expect(await run(on, { check: true, json: true })).toBe(0);
  const [plan, result] = events(on);
  expect(plan).toMatchObject({
    type: 'plan',
    cli: { installed: INSTALLED, target: NEXT, change: true },
    app: { installed: NAMED_APP, target: NEXT_APP, change: true },
    working: [{ name: 'checkout', agent: null, state: 'waiting' }],
    password: true,
  });
  expect(result).toMatchObject({ status: 'available', server: 'running' });
  expect(changes(on)).toEqual([]);
  expect(on.downloads.requests).toEqual([]);
});

test('--json asks by a window, reports each step, and never prompts', async () => {
  const on = await setUp({ rootNpm: true });
  await boot(on, 'ask rm -rf build');
  expect(await run(on, { json: true })).toBe(2);
  expect(events(on).at(-1)).toMatchObject({ status: 'confirm' });
  expect(changes(on)).toEqual([]);
  on.io.output.length = 0;
  expect(await run(on, { json: true, yes: true })).toBe(0);
  expect(on.asked).toEqual([]);
  expect(on.calls()).toContain('pkexec');
  expect(events(on).flatMap((event) => (event.state === 'start' ? [event.step] : []))).toEqual([
    'download',
    'stop',
    'password',
    'cli',
    'app',
    'start',
  ]);
  expect(events(on).at(-1)).toMatchObject({ status: 'updated', restartApp: true });
});

test('no server starts while an update holds the lock', async () => {
  const on = await setUp();
  const lock = takeServerLock(on.env, { updating: true });
  try {
    await expect(serverStart(on.io, false)).rejects.toThrow('being updated');
    expect(await run(on)).toBe(1);
    expect(said(on)).toContain('Another update is running');
    expect(changes(on)).toEqual([]);
  } finally {
    if ('release' in lock) lock.release();
  }
});

test('refused from inside a server session, under sudo, or from another install', async () => {
  const on = await setUp();
  const path = serverLockPath(on.env);
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, JSON.stringify({ pid: process.ppid, pidStart: processStart(process.ppid) }));
  expect(await run(on)).toBe(1);
  expect(said(on)).toContain('inside a session');
  writeFileSync(path, readFileSync(path, 'utf8').replace(/\d+/, '0'));

  on.deps.uid = 0;
  on.env.SUDO_USER = 'someone';
  expect(await run(on)).toBe(1);
  expect(said(on)).toContain('without sudo');
  delete on.env.SUDO_USER;
  on.deps.uid = 1000;

  on.deps.packageRoot = tempDirectory('checkout-');
  expect(await run(on)).toBe(1);
  expect(said(on)).toContain('update it the way it was installed');
  expect(changes(on)).toEqual([]);
});

test.each([false, true])(
  'the restarted server lives in a folder that lasts (password refused: %s)',
  async (refused) => {
    const on = await setUp({ rootNpm: true });
    if (refused) on.set({ password: 'refused' });
    await boot(on);
    await run(on);
    await expect
      .poll(() => existsSync(on.serverCwd) && readFileSync(on.serverCwd, 'utf8'))
      .toBe(realpathSync(rucherPaths(on.env).state));
  },
);

function installScript(nodeDir: string, deb: string) {
  const args = [nodeDir, '', '', '', '', deb, '0'.repeat(64), ''];
  return runAsync('/bin/sh', ['-c', INSTALL_SCRIPT, 'rucher-update', ...args]);
}

test('root looks no program up beside node', async () => {
  const planted = tempDirectory('planted-');
  for (const name of ['mktemp', 'cp', 'chmod', 'sha256sum', 'rm']) {
    writeFileSync(join(planted, name), `#!/bin/sh\n: > '${planted}/ran'\n`, { mode: 0o755 });
  }
  const deb = join(planted, 'app.deb');
  writeFileSync(deb, 'a package');
  expect((await installScript(planted, deb)).status).toBe(31);
  expect(existsSync(join(planted, 'ran'))).toBe(false);
});

test('the copy made as root is closed to others until it is checked', async () => {
  const name = `${basename(tempDirectory('swap-'))}.deb`;
  const deb = join(tempDirectory('fifo-'), name);
  // A pipe holds the copy open while it is looked at.
  expect((await runAsync('mkfifo', [deb])).status).toBe(0);
  const done = installScript('/nowhere', deb);
  const copy = () =>
    readdirSync('/tmp')
      .filter((entry) => entry.startsWith('rucher-install-'))
      .map((entry) => join('/tmp', entry))
      .find((folder) => existsSync(join(folder, name)));
  const writer = await open(deb, 'w');
  // Closing lets the copy end, also when a check fails.
  try {
    await writer.write('something ');
    await expect.poll(copy).toBeTruthy();
    const folder = copy()!;
    expect(statSync(folder).mode & 0o777).toBe(0o700);
    expect(statSync(join(folder, name)).mode & 0o777).toBe(0o600);
  } finally {
    await writer.close();
  }
  expect((await done).status).toBe(31);
});

test('apt-get reads nothing from the terminal', async () => {
  const folder = tempDirectory('apt-');
  const apt = join(folder, 'apt-get');
  const input = '[ /dev/stdin -ef /dev/null ] && echo null || echo other';
  writeFileSync(apt, `#!/bin/sh\n(${input}) > '${folder}/stdin'\n`, { mode: 0o755 });
  const deb = join(folder, 'app.deb');
  writeFileSync(deb, 'a package');
  const sum = createHash('sha256').update('a package').digest('hex');
  const args = ['/nowhere', '', '', '', apt, deb, sum, ''];
  // Its own stdin is a pipe.
  const { status } = await runAsync('/bin/sh', ['-c', INSTALL_SCRIPT, 'rucher-update', ...args]);
  expect(status).toBe(0);
  expect(readFileSync(join(folder, 'stdin'), 'utf8')).toBe('null\n');
});

test('apt-get on the PATH is never the one run as root', async () => {
  const on = await setUp();
  const planted = tempDirectory('planted-');
  writeFileSync(join(planted, 'apt-get'), '#!/bin/sh\nexit 99\n', { mode: 0o755 });
  on.env.PATH = `${planted}:${on.env.PATH}`;
  expect(await run(on)).toBe(0);
  expect(on.app()).toBe(NEXT_APP);
});

test('a server slow to stop is said to be stopping, not left as unchanged', async () => {
  const on = await setUp({ rootNpm: true });
  const harness = fakeHarness();
  await boot(on, 'ask rm -rf build', harness);
  harness.runners[0]!.closeGate = new Promise(() => {});
  on.deps.stopWaitMs = () => 100;
  expect(await run(on, { json: true, yes: true })).toBe(1);
  const result = events(on).at(-1)!;
  expect(result).toMatchObject({ status: 'failed', finish: ['rucher server start'] });
  expect(result.message).toContain('still stopping');
  expect(result.message).not.toContain('Nothing changed');
  expect(changes(on)).toEqual([]);
});

test.each([
  ['the user’s own npm folder', false],
  ['a password to ask', true],
])('interrupted while the server stops, with %s: nothing is installed', async (_, rootNpm) => {
  const on = await setUp({ rootNpm });
  on.set({ app: null });
  await boot(on);
  when(on, 'Stopping the server', () => on.signals.emit('SIGINT'));
  expect(await run(on)).toBe(2);
  expect(said(on)).toContain('Interrupted, nothing changed');
  expect(changes(on)).toEqual(['rucher server start --json']);
  expect(on.cli()).toBe(INSTALLED);
});

test('what started while the question was open is asked about too', async () => {
  const on = await setUp({ rootNpm: true });
  await boot(on, 'ask rm -rf build');
  on.deps.confirm = async () => {
    on.asked.push('asked');
    if (on.asked.length > 1) return false;
    await work(on, 'payment', 'ask rm -rf dist');
    return true;
  };
  expect(await run(on)).toBe(2);
  expect(on.asked).toHaveLength(2);
  expect(said(on)).toContain('payment: main waits for your answer');
  expect(changes(on)).toEqual([]);
});

test('during another update, --check says so and counts no server', async () => {
  const on = await setUp();
  const lock = takeServerLock(on.env, { updating: true });
  try {
    expect(await run(on, { check: true, json: true })).toBe(1);
    expect(events(on).at(-1)).toMatchObject({ status: 'failed', server: 'stopped' });
    expect(said(on)).toContain('Another update is running');
  } finally {
    if ('release' in lock) lock.release();
  }
});

test('a confirm result lists what is at work', async () => {
  const on = await setUp();
  await boot(on, 'ask rm -rf build');
  expect(await run(on, { json: true })).toBe(2);
  expect(events(on).at(-1)).toMatchObject({
    status: 'confirm',
    working: [{ name: 'checkout', state: 'waiting' }],
  });
});

test('a server that is just starting is waited for', async () => {
  const on = await setUp();
  on.set({ app: null });
  const starting = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)']);
  const path = serverLockPath(on.env);
  mkdirSync(join(path, '..'), { recursive: true });
  // It holds the lock and has no socket yet.
  when(on, 'CLI:', () => {
    writeFileSync(
      path,
      JSON.stringify({ pid: starting.pid, pidStart: processStart(starting.pid!) }),
    );
    setTimeout(() => rmSync(path), 500);
  });
  try {
    expect(await run(on)).toBe(0);
    expect(on.cli()).toBe(NEXT);
  } finally {
    starting.kill();
  }
});

test('after an interrupted dpkg, the command to run first is given', async () => {
  const on = await setUp();
  on.set({ apt: 'interrupted' });
  expect(await run(on, { json: true })).toBe(1);
  const { finish } = events(on).at(-1) as { finish: string[] };
  const configure = finish.indexOf('sudo dpkg --configure -a');
  expect(configure).toBeGreaterThanOrEqual(0);
  expect(finish[configure + 1]).toContain('apt-get install');
});
