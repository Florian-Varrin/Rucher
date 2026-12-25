import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import packageJson from '../package.json' with { type: 'json' };
import type { UpdateDeps } from '../src/commands/update.ts';
import { findOnPath } from '../src/commands/desktop.ts';
import { makeIo, tempDirectory } from './helpers.ts';

export const INSTALLED = packageJson.version;
export const NAMED_APP = packageJson.appVersion;
const [major] = INSTALLED.split('.');
export const NEXT = `${Number(major) + 1}.0.0${INSTALLED.includes('-') ? '-beta.0' : ''}`;
export const NEXT_APP = '9.0.0';
export const DEB = 'a package';

export const PROGRAMS = ['npm', 'sudo', 'pkexec', 'apt-get', 'dpkg-query'];

export interface Behaviour {
  // What the registry calls the newest version of the channel.
  published: { version: string; appVersion?: string };
  // Null: the package is not installed.
  app: string | null;
  password?: 'refused';
  npmInstall?: 'fails';
  // `interrupted` leaves the package half configured.
  apt?: 'fails' | 'interrupted';
  // Swaps the downloaded file once the password is given.
  tamper?: boolean;
}

// Each fake program is this file under another name: it acts on the folder it sits in.
function fake(program: string): string {
  return `#!${process.execPath}
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const root = path.dirname(__dirname);
const args = process.argv.slice(2);
const read = (name) => JSON.parse(fs.readFileSync(path.join(root, name), 'utf8'));
const behaviour = read('behaviour.json');
const log = (line) => fs.appendFileSync(path.join(root, 'calls.log'), line + '\\n');
const prefix = path.join(root, 'prefix');
const modules = path.join(prefix, 'lib', 'node_modules');
const cli = path.join(modules, '@rucher', 'cli');
const locked = [modules, path.join(modules, '@rucher'), cli, path.join(prefix, 'bin')];
const loud = (why) => { log('REAL PROGRAM WOULD RUN: ' + why); process.stderr.write(why); process.exit(99); };
const name = ${JSON.stringify(program)};
if (name === 'npm') {
  if (args[0] === 'root') console.log(modules);
  else if (args[0] === 'prefix') console.log(prefix);
  else if (args[0] === 'view') { log('npm view ' + args[1]); console.log(JSON.stringify([behaviour.published])); }
  else if (args[0] === 'install') {
    const lock = path.join(process.env.RUCHER_HOME || '', 'run', 'server.lock');
    const held = fs.existsSync(lock) && JSON.parse(fs.readFileSync(lock, 'utf8')).updating;
    log('npm ' + args.join(' ') + (process.env.FAKE_ROOT ? ' as root' : '') + (held ? ' locked' : ''));
    if (args[3] !== prefix) loud('npm prefix ' + args[3]);
    if (behaviour.npmInstall === 'fails') { console.error('npm error network'); process.exit(1); }
    const manifest = read('prefix/lib/node_modules/@rucher/cli/package.json');
    manifest.version = args[4].slice('@rucher/cli@'.length);
    fs.writeFileSync(path.join(cli, 'package.json'), JSON.stringify(manifest));
    console.log('added 1 package');
  }
} else if (name === 'sudo' || name === 'pkexec') {
  log(name);
  if (args[0] !== '/bin/sh' || args[1] !== '-c') loud(args.join(' '));
  for (const program of [args[5], args[8]]) {
    if (program && path.dirname(program) !== __dirname) loud(program);
  }
  if (behaviour.password === 'refused') { console.error('no password'); process.exit(name === 'pkexec' ? 126 : 1); }
  if (behaviour.tamper) fs.writeFileSync(args[9], 'something else');
  const modes = locked.map((folder) => fs.statSync(folder).mode);
  locked.forEach((folder) => fs.chmodSync(folder, 0o755));
  const result = spawnSync(args[0], args.slice(1), {
    stdio: 'inherit',
    env: { ...process.env, PATH: __dirname + ':/usr/bin:/bin', FAKE_ROOT: '1' },
  });
  locked.forEach((folder, index) => fs.chmodSync(folder, modes[index]));
  process.exit(result.status ?? 1);
} else if (name === 'apt-get') {
  if (!process.env.FAKE_ROOT) loud('apt-get without root');
  const deb = args.at(-1);
  log('apt-get ' + args.slice(0, -1).join(' ') + ' ' + path.basename(deb));
  if (behaviour.apt) {
    if (behaviour.apt === 'interrupted') fs.writeFileSync(path.join(root, 'half'), '');
    console.error('E: broken'); process.exit(100);
  }
  if (fs.readFileSync(deb, 'utf8') !== ${JSON.stringify(DEB)}) loud('installed another file');
  const version = path.basename(deb).split('_')[1].replace('-', '~');
  fs.writeFileSync(path.join(root, 'app'), version);
} else if (name === 'dpkg-query') {
  const file = path.join(root, 'app');
  if (!fs.existsSync(file)) process.exit(1);
  const state = fs.existsSync(path.join(root, 'half')) ? 'half-configured' : 'installed';
  process.stdout.write('install ok ' + state + '\\n' + fs.readFileSync(file, 'utf8'));
}
`;
}

export interface Downloads {
  url: string;
  requests: { url: string; headers: Record<string, unknown> }[];
  fault?: 'checksum' | 'cut' | 'limit' | undefined;
  server: Server;
}

export async function downloadServer(): Promise<Downloads> {
  const state: Downloads = { url: '', requests: [], server: createServer() };
  state.server.on('request', (request, response) => {
    state.requests.push({ url: request.url!, headers: request.headers });
    const release = /\/releases\/tags\/gui-v(.+)$/.exec(request.url!);
    if (release) {
      if (state.fault === 'limit') {
        response.writeHead(403, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1' });
        return void response.end();
      }
      const digest = createHash('sha256').update(DEB).digest('hex');
      const name = `rucher-desktop_${release[1]}_amd64.deb`;
      return void response.end(JSON.stringify({ assets: [{ name, digest: `sha256:${digest}` }] }));
    }
    if (state.fault === 'cut') {
      response.writeHead(200, { 'content-length': 1000 });
      return void response.write('a pa', () => response.destroy());
    }
    response.end(state.fault === 'checksum' ? 'something else' : DEB);
  });
  await new Promise<void>((resolve) => state.server.listen(0, '127.0.0.1', resolve));
  state.url = `http://127.0.0.1:${(state.server.address() as AddressInfo).port}`;
  return state;
}

export interface Machine {
  root: string;
  env: NodeJS.ProcessEnv;
  io: ReturnType<typeof makeIo>;
  deps: UpdateDeps;
  downloads: Downloads;
  asked: string[];
  answer: boolean;
  set(behaviour: Partial<Behaviour>): void;
  cli(): string;
  app(): string | null;
  calls(): string[];
  // Where the server started by the update finds itself once the update is over.
  serverCwd: string;
  signals: EventEmitter;
  // Gives back the write access a root-owned machine took away.
  unlock: () => void;
}

export async function machine(options: { rootNpm?: boolean } = {}): Promise<Machine> {
  const root = realpathSync(tempDirectory('machine-'));
  const bin = join(root, 'bin');
  const modules = join(root, 'prefix', 'lib', 'node_modules');
  const cli = join(modules, '@rucher', 'cli');
  mkdirSync(bin);
  mkdirSync(join(root, 'prefix', 'bin'), { recursive: true });
  mkdirSync(join(cli, 'dist'), { recursive: true });
  for (const program of PROGRAMS) {
    writeFileSync(join(bin, program), fake(program), { mode: 0o755 });
  }
  writeFileSync(
    join(cli, 'package.json'),
    JSON.stringify({ version: INSTALLED, bin: { rucher: 'dist/cli.mjs' } }),
  );
  writeFileSync(
    join(cli, 'dist', 'cli.mjs'),
    `import { spawn } from 'node:child_process';
import { appendFileSync } from 'node:fs';
appendFileSync(${JSON.stringify(join(root, 'calls.log'))}, 'rucher ' + process.argv.slice(2).join(' ') + '\\n');
// Like the server: it stays behind, in the folder it was started from.
const stays = \`setTimeout(() => {
  let cwd;
  try { cwd = process.cwd(); } catch (error) { cwd = error.code; }
  require('node:fs').writeFileSync(process.argv[1], cwd);
}, 300)\`;
spawn(process.execPath, ['-e', stays, ${JSON.stringify(join(root, 'server-cwd'))}], { detached: true, stdio: 'ignore' }).unref();
`,
  );
  let behaviour: Behaviour = {
    published: { version: NEXT, appVersion: NEXT_APP },
    app: NAMED_APP,
  };
  const write = () => {
    writeFileSync(join(root, 'behaviour.json'), JSON.stringify(behaviour));
    if (behaviour.app) writeFileSync(join(root, 'app'), behaviour.app);
    else rmSync(join(root, 'app'), { force: true });
  };
  write();
  const global = [modules, join(modules, '@rucher'), cli, join(root, 'prefix', 'bin')];
  const chmod = (mode: number) => global.forEach((folder) => chmodSync(folder, mode));
  if (options.rootNpm) chmod(0o555);
  const io = makeIo();
  // Nothing but the fakes can be found by name.
  io.env.PATH = bin;
  for (const program of PROGRAMS) {
    if (findOnPath(io.env, program) !== join(bin, program)) {
      throw new Error(`The real ${program} would be reached`);
    }
  }
  const downloads = await downloadServer();
  const asked: string[] = [];
  const signals = new EventEmitter();
  const state: Machine = {
    root,
    env: io.env,
    io,
    downloads,
    asked,
    answer: true,
    serverCwd: join(root, 'server-cwd'),
    signals,
    deps: {
      apt: join(bin, 'apt-get'),
      signals,
      stopWaitMs: () => 5000,
      platform: 'linux',
      arch: 'x64',
      uid: 1000,
      packageRoot: cli,
      sources: { api: downloads.url, downloads: downloads.url },
      confirm: (question) => {
        asked.push(question);
        return Promise.resolve(state.answer);
      },
    },
    unlock: () => chmod(0o755),
    set(next) {
      behaviour = { ...behaviour, ...next };
      write();
    },
    cli: () =>
      (JSON.parse(readFileSync(join(cli, 'package.json'), 'utf8')) as { version: string }).version,
    app: () =>
      existsSync(join(root, 'app'))
        ? readFileSync(join(root, 'app'), 'utf8').replace('~', '-')
        : null,
    calls: () =>
      existsSync(join(root, 'calls.log'))
        ? readFileSync(join(root, 'calls.log'), 'utf8').trim().split('\n')
        : [],
  };
  return state;
}
