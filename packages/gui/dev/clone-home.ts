import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { connect } from 'node:net';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { runningServer } from '../../system/src/server-lock.ts';

// Copies the user's Rucher config, Carnet and run directories into a RUCHER_HOME a development
// server can migrate without touching the real one. Worktrees stay behind: they weigh gigabytes.
// --refresh replaces an earlier copy, once the new one is complete.

const args = process.argv.slice(2);
const refresh = args[0] === '--refresh';
const target = args[refresh ? 1 : 0];

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

if (!target || process.env.RUCHER_HOME) {
  fail('usage: node dev/clone-home.ts [--refresh] <target dir> (RUCHER_HOME unset)');
}
const home = resolve(target);

const xdg = (value: string | undefined, fallback: string) =>
  value && isAbsolute(value) ? value : fallback;
const config = join(xdg(process.env.XDG_CONFIG_HOME, join(homedir(), '.config')), 'rucher');
const data = join(xdg(process.env.XDG_DATA_HOME, join(homedir(), '.local', 'share')), 'rucher');

async function serverRuns(): Promise<boolean> {
  if (runningServer({ RUCHER_HOME: home })) return true;
  return new Promise((done) => {
    const socket = connect(join(home, 'run', 'server.sock'));
    socket.once('connect', () => {
      socket.destroy();
      done(true);
    });
    socket.once('error', () => done(false));
  });
}

const inUse = `A server is using ${home}: stop it, then refresh.`;

function confirm(question: string): Promise<boolean> {
  const lines = createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((done) => {
    lines.once('close', () => done(false));
    lines.question(`${question} [y/N] `, (answer) => {
      done(/^y(es)?$/i.test(answer.trim()));
      lines.close();
    });
  });
}

const under = (folder: string, path: string) => path === folder || path.startsWith(folder + sep);

interface CopyRules {
  // Folders left behind: no link may bring one back.
  worktrees: readonly string[];
  // With it, a linked folder outside them is left out: it can hold a whole repository.
  bounds?: readonly string[];
}

// Nothing written in the copy may reach what was copied: a link is followed, unless it stays in a
// tree being copied, where it becomes a link to the same place in the copy. Following those would
// copy each package of an installed workspace once per package linking to it.
function copyTree(
  source: string,
  target: string,
  rules: CopyRules,
  trees: ReadonlyMap<string, string> = new Map(),
): void {
  let real: string;
  try {
    real = realpathSync(source);
  } catch {
    console.error(`Left out, a link that leads nowhere: ${source}`);
    return;
  }
  const linked = lstatSync(source).isSymbolicLink();
  if (rules.worktrees.some((folder) => under(folder, real))) {
    if (linked) console.error(`Left out, a link into the worktrees: ${source}`);
    return;
  }
  const stat = statSync(real);
  if (linked) {
    for (const [from, to] of trees) {
      if (!under(from, real)) continue;
      symlinkSync(relative(dirname(target), join(to, relative(from, real))) || '.', target);
      return;
    }
    // The top of a tree is followed wherever it leads.
    const outside = rules.bounds && !rules.bounds.some((each) => under(each, real));
    if (trees.size > 0 && stat.isDirectory() && outside) {
      console.error(`Left out, a link to a folder outside the data: ${source}`);
      return;
    }
  }
  if (stat.isFile()) {
    if (basename(real) === 'keys.json') {
      console.error(`Left out, a keys file: ${source}`);
      return;
    }
    return copyFileSync(real, target);
  }
  if (!stat.isDirectory()) return;
  mkdirSync(target, { recursive: true });
  const within = linked || trees.size === 0 ? new Map([...trees, [real, target]]) : trees;
  for (const name of readdirSync(source)) {
    copyTree(join(source, name), join(target, name), rules, within);
  }
}

function copyInto(folder: string): void {
  mkdirSync(join(folder, 'data', 'workspaces'), { recursive: true });
  copyTree(config, join(folder, 'config'), { worktrees: [] });
  const source = new DatabaseSync(join(data, 'carnet.db'), { readOnly: true });
  source.exec(`VACUUM INTO '${join(folder, 'data', 'carnet.db').replaceAll("'", "''")}'`);
  source.close();
  const runs = join(data, 'workspaces');
  const names = readdirSync(runs);
  const worktrees = names
    .map((name) => join(runs, name, 'worktrees'))
    .filter((path) => existsSync(path))
    .map((path) => realpathSync(path));
  const bounds = [config, data].map((each) => realpathSync(each));
  for (const name of names) {
    copyTree(join(runs, name), join(folder, 'data', 'workspaces', name), { worktrees, bounds });
  }
  writeFileSync(join(folder, 'copy.json'), `${JSON.stringify({ copiedAt: new Date() })}\n`);
}

if (!refresh) {
  if (existsSync(home) && readdirSync(home).length > 0) {
    fail(`${home} is not empty: --refresh replaces an earlier copy`);
  }
  copyInto(home);
} else {
  const inside = (folder: string) => `${folder}/`.startsWith(`${home}/`);
  if (inside(config) || inside(data)) fail(`${home} holds the real data`);
  if (!existsSync(join(home, 'data', 'carnet.db'))) fail(`${home} is not a copy: no Carnet in it`);
  if (await serverRuns()) fail(inUse);
  const agreed = await confirm(
    `Replace ${home} with a new copy of the real data? Everything done in that copy is lost, its agents' worktrees included.`,
  );
  if (!agreed) fail('Nothing changed.');

  const next = mkdtempSync(`${home}.new-`);
  const old = `${next}.old`;
  try {
    copyInto(next);
    // One may have started while the copy was made.
    if (await serverRuns()) throw new Error(inUse);
    renameSync(home, old);
    try {
      renameSync(next, home);
    } catch (error) {
      renameSync(old, home);
      throw error;
    }
  } catch (error) {
    rmSync(next, { recursive: true, force: true });
    fail(`Not refreshed, ${home} is as it was: ${(error as Error).message}`);
  }
  try {
    rmSync(old, { recursive: true, force: true });
  } catch (error) {
    console.error(
      `The copy is refreshed. The old one could not be deleted, remove ${old}: ${(error as Error).message}`,
    );
  }
}
console.log(`RUCHER_HOME=${home}`);
