import { existsSync, lstatSync, realpathSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import {
  type Client,
  ERROR_CODES,
  PROTOCOL_VERSION,
  ProtocolError,
  protocolMismatch,
} from '@rucher/protocol';
import {
  copyFile,
  mkdir,
  processParent,
  runAsync,
  runningServer,
  runStreaming,
  rucherPaths,
  takeServerLock,
  rm,
  temporaryFolder,
} from '@rucher/system';
import packageJson from '../../package.json' with { type: 'json' };
import type { Io } from '../io.ts';
import { CliError } from '../session.ts';
import {
  channelOf,
  compareVersions,
  type Deb,
  downloadApp,
  GITHUB,
  installedApp,
  inEmptyFolder,
  installedCli,
  isVersion,
  type NpmFolders,
  npmFolders,
  PACKAGE,
  privilegedArgs,
  program,
  publishedCli,
  type Sources,
} from '../update-machine.ts';
import { connectServer, stopSpeaking } from './server.ts';

export interface UpdateDeps {
  platform: NodeJS.Platform;
  arch: string;
  uid: number;
  // The folder of the CLI that runs this command.
  packageRoot: string;
  sources: Sources;
  // Null when there is no terminal to ask in.
  confirm: ((question: string) => Promise<boolean>) | null;
  // The apt-get run as root: never one found on the user's PATH.
  apt: string;
  signals: Pick<NodeJS.EventEmitter, 'on' | 'off'>;
  // How long a server closing that many sessions is waited for.
  stopWaitMs(sessions: number): number;
}

export interface UpdateOptions {
  check: boolean;
  json: boolean;
  yes: boolean;
}

function ownPackageRoot(): string {
  let folder = dirname(fileURLToPath(import.meta.url));
  while (!existsSync(join(folder, 'package.json')) && dirname(folder) !== folder) {
    folder = dirname(folder);
  }
  return folder;
}

async function askTerminal(question: string): Promise<boolean> {
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  const closed = new Promise<string>((resolve) => terminal.once('close', () => resolve('')));
  try {
    const answer = await Promise.race([terminal.question(`${question} [y/N] `), closed]);
    return /^y(es)?$/i.test(answer.trim());
  } finally {
    terminal.close();
  }
}

export function updateDeps(): UpdateDeps {
  return {
    platform: process.platform,
    arch: process.arch,
    uid: process.getuid?.() ?? -1,
    packageRoot: ownPackageRoot(),
    sources: GITHUB,
    confirm: process.stdin.isTTY && process.stdout.isTTY ? askTerminal : null,
    apt: '/usr/bin/apt-get',
    signals: process,
    // The server closes one session after the other, each runner within 10 s.
    stopWaitMs: (sessions) => 30_000 + 20_000 * sessions,
  };
}

interface Working {
  session: string | null;
  name: string | null;
  agent: string | null;
  state: 'working' | 'waiting' | 'unknown';
}

interface Plan {
  channel: 'beta' | 'latest';
  cli: { installed: string; target: string; change: boolean; note?: string };
  app: {
    installed: string | null;
    target: string | null;
    change: boolean;
    downgrade: boolean;
    note?: string;
  };
  // Open sessions a server restart closes, and those among them that are in the middle of something.
  sessions: number;
  working: Working[];
  password: boolean;
}

type Status =
  | 'up-to-date'
  | 'available'
  | 'updated'
  // Agents are working and `--yes` was not given.
  | 'confirm'
  | 'declined'
  // The password was not given, or the command was interrupted before installing.
  | 'cancelled'
  | 'failed';

interface Result {
  status: Status;
  cli: string | null;
  app: string | null;
  server: 'running' | 'stopped';
  message: string;
  // Commands that finish by hand what failed.
  finish: string[];
  restartApp: boolean;
  // With `confirm`: what is at work now.
  working?: Working[];
}

type Step = 'download' | 'stop' | 'password' | 'cli' | 'app' | 'start';

const STEPS: Record<Step, string> = {
  download: 'Downloading the app',
  stop: 'Stopping the server',
  password: 'Installing as administrator (your password may be asked)',
  cli: 'Installing the CLI',
  app: 'Installing the app',
  start: 'Starting the server',
};

function reporter(io: Io, json: boolean) {
  const line = (value: object) => io.stdout(`${JSON.stringify(value)}\n`);
  return {
    plan(plan: Plan): void {
      if (json) return line({ type: 'plan', ...plan });
      const { cli, app } = plan;
      const lines = [
        `CLI: ${cli.change ? `${cli.installed} -> ${cli.target}` : `${cli.installed}, nothing newer`} (${plan.channel})`,
        app.change
          ? `App: ${app.installed} -> ${app.target}${app.downgrade ? ' (older, to match the CLI)' : ''}`
          : `App: ${app.installed ?? 'not installed'}${app.note ? '' : ', unchanged'}`,
        ...[cli.note, app.note].filter(Boolean),
      ];
      io.stdout(`${lines.join('\n')}\n`);
    },
    step(step: Step, state: 'start' | 'done' | 'failed'): void {
      if (json) return line({ type: 'step', step, state });
      if (state === 'start') io.stdout(`${STEPS[step]}...\n`);
    },
    result(result: Result): number {
      if (json) line({ type: 'result', ...result });
      else {
        const text = [
          result.message,
          ...(result.finish.length > 0 ? ['To finish by hand:'] : []),
          ...result.finish.map((command) => `  ${command}`),
        ].join('\n');
        if (result.status === 'failed') io.stderr(`${text}\n`);
        else io.stdout(`${text}\n`);
      }
      if (result.status === 'failed') return 1;
      return ['confirm', 'declined', 'cancelled'].includes(result.status) ? 2 : 0;
    },
  };
}

type Reporter = ReturnType<typeof reporter>;

function checkInstall(deps: UpdateDeps, folders: NpmFolders): void {
  const linked = existsSync(folders.cli) && lstatSync(folders.cli).isSymbolicLink();
  const same =
    existsSync(folders.cli) && realpathSync(folders.cli) === realpathSync(deps.packageRoot);
  if (linked || !same) {
    throw new CliError(
      `This rucher (${deps.packageRoot}) is not the one \`npm install -g\` put in ${folders.cli}: update it the way it was installed`,
    );
  }
}

// The server, not an update holding its lock.
function liveServer(io: Io) {
  const lock = runningServer(io.env);
  return lock?.updating ? undefined : lock;
}

function checkNoUpdate(io: Io): void {
  if (runningServer(io.env)?.updating) throw new CliError('Another update is running');
}

function checkOutsideServer(io: Io): void {
  const server = runningServer(io.env);
  for (let id = processParent(process.pid); server && id && id > 1; id = processParent(id)) {
    if (id === server.pid) {
      throw new CliError(
        'This runs inside a session of the Rucher server, which the update restarts: run it from a terminal of your own',
      );
    }
  }
}

async function makePlan(io: Io, deps: UpdateDeps, folders: NpmFolders): Promise<Plan> {
  const installed: string = packageJson.version;
  if (!isVersion(installed))
    throw new CliError(`Unexpected installed version ${packageJson.version}`);
  const channel = channelOf(installed);
  const published = await publishedCli(io.env, channel);
  const newer = compareVersions(published.version, installed);
  const target = newer > 0 ? published.version : installed;
  const appTarget = newer > 0 ? published.appVersion : packageJson.appVersion;
  const cli: Plan['cli'] = { installed, target, change: newer > 0 };
  if (newer < 0) {
    cli.note = `The newest ${channel} version, ${published.version}, is older than yours: the CLI stays`;
  }

  const supported = deps.platform === 'linux' && deps.arch === 'x64';
  const found = supported ? await installedApp(io.env) : undefined;
  const app: Plan['app'] = {
    installed: found?.version ?? null,
    target: null,
    change: false,
    downgrade: false,
  };
  if (found === undefined) {
    app.note = 'The app is built for Linux amd64 with apt: only the CLI is handled here';
  } else if (found && !appTarget) {
    app.note = `CLI ${target} names no app version: the app stays`;
  } else if (found) {
    if (!isVersion(appTarget) || !isVersion(found.version)) {
      app.note = `The installed app, ${found.version}, is not a released version: it stays`;
    } else {
      app.target = appTarget;
      app.change = found.version !== appTarget || !found.complete;
      app.downgrade = compareVersions(appTarget, found.version) < 0;
    }
  }
  const password = deps.uid !== 0 && (app.change || (cli.change && !folders.owned));
  return { channel, cli, app, sessions: 0, working: [], password };
}

// What a restart of the server would interrupt.
async function lookAtServer(io: Io): Promise<Pick<Plan, 'sessions' | 'working'>> {
  if (!runningServer(io.env)) return { sessions: 0, working: [] };
  let client: Client | undefined;
  try {
    client = await connectServer(io, false);
    const { runners } = await client.request('state.snapshot', {});
    const { sessions } = await client.request('session.list', {});
    const names = new Map(sessions.map((session) => [session.id, session.name]));
    const working = runners
      .filter((runner) => runner.activity !== 'idle' || runner.permissions.length > 0)
      .map((runner): Working => ({
        session: runner.session,
        name: names.get(runner.session) ?? runner.session.slice(0, 8),
        agent: runner.agent ?? null,
        state:
          runner.permissions.length > 0 || runner.activity === 'waiting' ? 'waiting' : 'working',
      }));
    return { sessions: new Set(runners.map((runner) => runner.session)).size, working };
  } catch (error) {
    // One that is just starting runs nothing yet.
    if (error instanceof ProtocolError && error.code === ERROR_CODES.SERVER_UNAVAILABLE) {
      return { sessions: 0, working: [] };
    }
    // A server of another protocol cannot be asked what it runs: it counts as busy.
    if (!protocolMismatch(error)) throw error;
    return { sessions: 0, working: [{ session: null, name: null, agent: null, state: 'unknown' }] };
  } finally {
    client?.close();
  }
}

function describeWorking(working: Working): string {
  if (working.state === 'unknown') return '  an older server, whose agents cannot be listed';
  const who = working.agent ? `agent ${working.agent}` : 'main';
  const what = working.state === 'waiting' ? 'waits for your answer' : 'is working';
  return `  ${working.name}: ${who} ${what}`;
}

// Their MCP server is still the old one.
function restartSessions({ cli }: Plan): string[] {
  return cli.change ? ['Restart the Claude Code sessions still open'] : [];
}

class StillStopping extends CliError {}

const HOLD_WAIT_MS = 10_000;

async function stopServer(io: Io, deps: UpdateDeps, pid: number): Promise<void> {
  let stopped;
  try {
    stopped = await stopSpeaking(io, PROTOCOL_VERSION, true);
  } catch (error) {
    const mismatch = protocolMismatch(error);
    if (!mismatch) throw error;
    stopped = await stopSpeaking(io, mismatch.server, true);
  }
  const deadline = Date.now() + deps.stopWaitMs(stopped.runners);
  while (runningServer(io.env)?.pid === pid) {
    if (Date.now() > deadline) {
      throw new StillStopping(
        'The server is still stopping and closing its sessions: nothing was installed. Start it again once it is down',
      );
    }
    await sleep(50);
  }
}

// A server that is just starting holds the lock before it listens.
function notListening(error: unknown): boolean {
  return ['ENOENT', 'ECONNREFUSED'].includes((error as NodeJS.ErrnoException).code ?? '');
}

// Stops the server and keeps any other from starting until the release.
async function holdServer(io: Io, deps: UpdateDeps, report: Reporter): Promise<() => void> {
  const deadline = Date.now() + HOLD_WAIT_MS;
  let stopping = false;
  for (;;) {
    checkNoUpdate(io);
    const server = runningServer(io.env);
    if (server) {
      if (!stopping) report.step('stop', 'start');
      stopping = true;
      try {
        await stopServer(io, deps, server.pid);
      } catch (error) {
        if (!notListening(error) || Date.now() > deadline) {
          report.step('stop', 'failed');
          throw error;
        }
        await sleep(100);
        continue;
      }
    }
    const lock = takeServerLock(io.env, { updating: true });
    if ('release' in lock) {
      if (stopping) report.step('stop', 'done');
      return lock.release;
    }
    // An open app may have started it again in between.
    if (Date.now() > deadline) {
      throw new CliError('The server keeps being started again: close the app and retry');
    }
    await sleep(100);
  }
}

// The CLI just installed starts its own server: this process still holds the old files.
async function startServer(io: Io, folders: NpmFolders): Promise<boolean> {
  const cli = installedCli(folders.cli);
  if (!cli || !existsSync(cli.bin)) return false;
  // The server keeps this folder as its own: it must last.
  const cwd = rucherPaths(io.env).state;
  mkdir(cwd, { recursive: true });
  const result = await runAsync(process.execPath, [cli.bin, 'server', 'start', '--json'], {
    env: io.env,
    cwd,
    signal: AbortSignal.timeout(60_000),
  });
  return result.status === 0;
}

// untouched: the privileged command stopped before installing anything.
type Outcome = 'done' | 'cancelled' | 'interrupted' | 'untouched' | 'failed';

interface Install {
  plan: Plan;
  folders: NpmFolders;
  deb: Deb | undefined;
  json: boolean;
  interrupted: () => boolean;
}

async function install(
  io: Io,
  deps: UpdateDeps,
  report: Reporter,
  { plan, folders, deb, json, interrupted }: Install,
): Promise<{ outcome: Outcome; error?: string | undefined }> {
  const spec = `${PACKAGE}@${plan.cli.target}`;
  const byRoot = plan.cli.change && !folders.owned;
  const ownNpm = plan.cli.change && folders.owned;
  let step: Step | undefined;
  let installing = false;
  let tail = '';
  const forward = (text: string) => {
    tail = (tail + text).slice(-2000);
    if (!json) io.stderr(text);
  };
  const output = (line: string) => {
    const marker = /^rucher-step:(check|cli|app)(-done)?$/.exec(line);
    if (!marker) return forward(`${line}\n`);
    const [, name, done] = marker;
    if (name === 'check') return report.step('password', 'done');
    step = done ? undefined : (name as Step);
    installing = true;
    report.step(name as Step, done ? 'done' : 'start');
  };
  const failed = (status: number | null, error: Error | undefined) => {
    if (step) report.step(step, 'failed');
    const reason = tail.trim().split('\n').slice(-5).join('\n');
    return {
      outcome: installing ? ('failed' as const) : ('untouched' as const),
      error:
        status === 31
          ? 'The downloaded file changed before the install'
          : reason || error?.message || `exit ${status}`,
    };
  };
  const run = (command: string, args: string[], onStdout = output) =>
    inEmptyFolder((cwd) =>
      runStreaming(command, args, {
        env: io.env,
        cwd,
        input: json ? 'ignore' : 'inherit',
        onStdout,
        onStderr: forward,
      }),
    );

  // The command that needs the password comes first: refusing it leaves everything as it was.
  if (byRoot || plan.app.change) {
    if (interrupted()) return { outcome: 'interrupted' };
    const args = privilegedArgs({
      cli: byRoot ? { npm: program(io.env, 'npm'), prefix: folders.prefix, spec } : undefined,
      app: deb && { apt: deps.apt, deb, downgrade: plan.app.downgrade },
    });
    let started = false;
    const watch = (line: string) => {
      started ||= line === 'rucher-step:check';
      output(line);
    };
    report.step('password', 'start');
    const [command, ...rest] = deps.uid === 0 ? args : [program(io.env, elevator(json)), ...args];
    const result = await run(command!, rest, watch);
    if (result.status !== 0) {
      if (started) return failed(result.status, result.error);
      report.step('password', 'failed');
      return { outcome: 'cancelled', error: tail.trim() || result.error?.message };
    }
  }
  if (ownNpm) {
    if (interrupted()) {
      // The app may be installed by now.
      return plan.app.change
        ? { outcome: 'failed', error: 'Interrupted' }
        : { outcome: 'interrupted' };
    }
    step = 'cli';
    installing = true;
    report.step('cli', 'start');
    const result = await run(program(io.env, 'npm'), [
      'install',
      '-g',
      '--prefix',
      folders.prefix,
      spec,
    ]);
    if (result.status !== 0) return failed(result.status, result.error);
    report.step('cli', 'done');
  }
  return { outcome: 'done' };
}

function elevator(json: boolean): 'pkexec' | 'sudo' {
  return json ? 'pkexec' : 'sudo';
}

function quoted(value: string): string {
  return /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replaceAll("'", `'\\''`)}'`;
}

// Out of the temporary folder, which a restart of the machine empties.
function keep(io: Io, deb: Deb): string {
  try {
    const folder = join(rucherPaths(io.env).state, 'update');
    mkdir(folder, { recursive: true });
    const kept = join(folder, basename(deb.path));
    copyFile(deb.path, kept);
    return kept;
  } catch {
    return deb.path;
  }
}

// What is still missing once an install failed, and how to finish it.
async function remaining(
  io: Io,
  plan: Plan,
  folders: NpmFolders,
  deb: Deb | undefined,
): Promise<{ cli: string | null; app: string | null; finish: string[]; done: string[] }> {
  const cli = installedCli(folders.cli)?.version ?? null;
  const found = plan.app.change ? await installedApp(io.env).catch(() => undefined) : undefined;
  const app = plan.app.change ? (found?.version ?? null) : plan.app.installed;
  const finish: string[] = [];
  const done: string[] = [];
  if (plan.cli.change) {
    if (cli === plan.cli.target) done.push(`CLI ${cli} is installed`);
    else {
      done.push(cli ? `the CLI is still ${cli}` : 'the CLI is no longer installed properly');
      const sudo = folders.owned ? '' : 'sudo ';
      finish.push(
        `${sudo}npm install -g --prefix ${quoted(folders.prefix)} ${PACKAGE}@${plan.cli.target}`,
      );
    }
  }
  if (plan.app.change && deb) {
    if (found?.version === plan.app.target && found.complete) done.push(`app ${app} is installed`);
    else {
      done.push(`the app is not updated (${app ?? 'not installed'})`);
      const kept = keep(io, deb);
      // apt refuses to run after an interrupted dpkg.
      if (found && !found.complete) finish.push('sudo dpkg --configure -a');
      const downgrade = plan.app.downgrade ? '--allow-downgrades ' : '';
      finish.push(
        `echo ${quoted(`${deb.sha256}  ${kept}`)} | sha256sum -c && sudo apt-get install ${downgrade}${quoted(kept)}`,
      );
    }
  }
  return { cli, app, finish, done };
}

export async function update(
  io: Io,
  options: UpdateOptions,
  deps: UpdateDeps = updateDeps(),
): Promise<number> {
  const report = reporter(io, options.json);
  let plan: Plan | undefined;
  const result = (status: Status, message: string, more: Partial<Result> = {}) =>
    report.result({
      status,
      cli: plan?.cli.installed ?? packageJson.version,
      app: plan?.app.installed ?? null,
      server: liveServer(io) ? 'running' : 'stopped',
      message,
      finish: [],
      restartApp: false,
      ...more,
    });
  let deb: Deb | undefined;
  let folders: NpmFolders;
  let downloads: string | undefined;
  const clean = () => {
    if (downloads) rm(downloads, { recursive: true, force: true });
  };
  // Stops at `apply`: before it, nothing has changed.
  const prepare = async (): Promise<number | null> => {
    if (deps.platform === 'win32') {
      throw new CliError(`Not supported on Windows: run \`npm install -g ${PACKAGE}\``);
    }
    if (deps.uid === 0 && io.env.SUDO_USER) {
      throw new CliError('Run it without sudo: it asks for the password itself');
    }
    folders = await npmFolders(io.env);
    checkInstall(deps, folders);
    checkNoUpdate(io);
    if (!options.check) checkOutsideServer(io);
    plan = await makePlan(io, deps, folders);
    if (plan.cli.change) Object.assign(plan, await lookAtServer(io));
    report.plan(plan);
    if (!plan.cli.change && !plan.app.change) return result('up-to-date', 'Nothing to update');
    if (options.check) {
      if (!options.json && plan.working.length > 0) {
        io.stdout(`At work now:\n${plan.working.map(describeWorking).join('\n')}\n`);
      }
      return result('available', 'Run `rucher update` to install it');
    }
    // Before anything is stopped.
    if (plan.password) program(io.env, elevator(options.json));

    if (plan.app.change) {
      report.step('download', 'start');
      downloads = temporaryFolder('rucher-update-');
      deb = await downloadApp(plan.app.target!, deps.sources, downloads);
      report.step('download', 'done');
    }

    if (plan.cli.change) {
      // Asked again for whatever started while the question was open.
      const named = new Set<string>();
      const key = (working: Working) => `${working.session} ${working.agent}`;
      for (;;) {
        Object.assign(plan, await lookAtServer(io));
        const { working } = plan;
        if (options.yes || working.every((item) => named.has(key(item)))) break;
        const list = working.map(describeWorking).join('\n');
        const why = `The update restarts the server, which stops what is at work:\n${list}`;
        if (options.json) return result('confirm', why, { working });
        if (!deps.confirm) {
          return result('declined', `${why}\nNothing changed: --yes updates anyway`);
        }
        io.stdout(`${why}\n`);
        if (!(await deps.confirm('Update now?'))) return result('declined', 'Nothing changed');
        for (const item of working) named.add(key(item));
      }
    }
    return null;
  };
  try {
    let code: number | null;
    try {
      code = await prepare();
    } catch (error) {
      return result('failed', `${(error as Error).message}\nNothing changed`);
    }
    return (
      code ??
      (await apply(io, options, deps, report, { plan: plan!, folders: folders!, deb }, result))
    );
  } finally {
    clean();
  }
}

async function apply(
  io: Io,
  options: UpdateOptions,
  deps: UpdateDeps,
  report: Reporter,
  { plan, folders, deb }: Pick<Install, 'plan' | 'folders' | 'deb'>,
  result: (status: Status, message: string, more?: Partial<Result>) => number,
): Promise<number> {
  const wasRunning = runningServer(io.env) !== undefined;
  const closed = plan.sessions;
  // Ctrl+C or a closed terminal also reaches the installer: this process stays to start the server,
  // and begins no further install.
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
  let interrupted = false;
  const note = () => {
    interrupted = true;
  };
  const ignore = () => {};
  for (const signal of signals) deps.signals.on(signal, note);
  // Whoever reads the output may go away.
  for (const stream of [process.stdout, process.stderr]) stream.on('error', ignore);
  try {
    const restart = async () => {
      if (!plan.cli.change || !wasRunning || runningServer(io.env)) return true;
      report.step('start', 'start');
      const started = await startServer(io, folders);
      report.step('start', started ? 'done' : 'failed');
      return started;
    };
    let release: (() => void) | undefined;
    if (plan.cli.change) {
      try {
        release = await holdServer(io, deps, report);
      } catch (error) {
        if (error instanceof StillStopping) {
          return result('failed', error.message, {
            server: 'stopped',
            finish: ['rucher server start'],
          });
        }
        await restart();
        return result('failed', `${(error as Error).message}\nNothing changed`);
      }
    }
    let outcome: Awaited<ReturnType<typeof install>>;
    try {
      outcome = await install(io, deps, report, {
        plan,
        folders,
        deb,
        json: options.json,
        interrupted: () => interrupted,
      });
    } catch (error) {
      outcome = { outcome: 'failed', error: (error as Error).message };
    } finally {
      release?.();
    }
    const started = await restart();
    const serverNote = [
      ...(started ? [] : ['The server did not start again']),
      ...(wasRunning && closed > 0
        ? [`${closed} open session(s) were closed: \`rucher resume\` reopens them`]
        : []),
    ];
    const serverFinish = started ? [] : ['rucher server start'];

    if (outcome.outcome === 'cancelled' || outcome.outcome === 'interrupted') {
      const why = interrupted ? 'Interrupted' : 'No password';
      const message = [
        `${why}, nothing changed${outcome.error ? `: ${outcome.error}` : ''}`,
        ...serverNote,
      ].join('\n');
      return result('cancelled', message, { finish: serverFinish });
    }
    if (outcome.outcome === 'untouched') {
      const message = [`${outcome.error}`, 'Nothing changed', ...serverNote].join('\n');
      return result('failed', message, { finish: serverFinish });
    }
    const left = await remaining(io, plan, folders, deb);
    if (outcome.outcome === 'done' && left.finish.length === 0 && started) {
      const restartApp = plan.app.change;
      const message = [
        `Updated: ${left.done.join(', ')}`,
        ...(restartApp ? ['Close and reopen the app if it is open'] : []),
        ...restartSessions(plan),
        ...serverNote,
      ].join('\n');
      return result('updated', message, { cli: left.cli, app: left.app, restartApp });
    }
    const message = [
      `The update did not finish${outcome.error ? `: ${outcome.error}` : ''}`,
      `Now: ${left.done.join(', ')}`,
      ...(left.cli === plan.cli.installed ? [] : restartSessions(plan)),
      ...serverNote,
    ].join('\n');
    return result('failed', message, {
      cli: left.cli,
      app: left.app,
      finish: [...left.finish, ...serverFinish],
    });
  } finally {
    for (const signal of signals) deps.signals.off(signal, note);
    for (const stream of [process.stdout, process.stderr]) stream.off('error', ignore);
  }
}
