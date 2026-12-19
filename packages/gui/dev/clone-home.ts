import { cpSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

// Copies the user's Rucher config, Carnet and run directories into a RUCHER_HOME the 0.7.0 server
// can migrate without touching the real one. Worktrees stay behind: they weigh gigabytes.

const target = process.argv[2];
if (!target || process.env.RUCHER_HOME) {
  console.error('usage: node dev/clone-home.ts <empty target dir> (RUCHER_HOME unset)');
  process.exit(1);
}
const home = resolve(target);
if (existsSync(home) && readdirSync(home).length > 0) {
  console.error(`${home} is not empty`);
  process.exit(1);
}

const xdg = (value: string | undefined, fallback: string) =>
  value && isAbsolute(value) ? value : fallback;
const config = join(xdg(process.env.XDG_CONFIG_HOME, join(homedir(), '.config')), 'rucher');
const data = join(xdg(process.env.XDG_DATA_HOME, join(homedir(), '.local', 'share')), 'rucher');

mkdirSync(join(home, 'data'), { recursive: true });
cpSync(config, join(home, 'config'), { recursive: true });
const source = new DatabaseSync(join(data, 'carnet.db'), { readOnly: true });
source.exec(`VACUUM INTO '${join(home, 'data', 'carnet.db').replaceAll("'", "''")}'`);
source.close();
const runs = join(data, 'workspaces');
cpSync(runs, join(home, 'data', 'workspaces'), {
  recursive: true,
  filter: (path) => !(basename(path) === 'worktrees' && dirname(dirname(path)) === runs),
});
console.log(`RUCHER_HOME=${home}`);
