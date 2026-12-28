import { createHash } from 'node:crypto';
import { accessSync, closeSync, constants, openSync, readFileSync, writeSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { rm, runAsync, temporaryFolder } from '@rucher/system';
import { findOnPath } from './commands/desktop.ts';
import { CliError } from './session.ts';

export const PACKAGE = '@rucher/cli';
export const APP_PACKAGE = 'rucher-desktop';
const REPOSITORY = 'Florian-Varrin/Rucher';

const VERSION =
  /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})(?:-beta\.(0|[1-9]\d{0,5}))?$/;

export function isVersion(value: unknown): value is string {
  return typeof value === 'string' && VERSION.test(value);
}

export function compareVersions(left: string, right: string): number {
  const parts = (version: string) => {
    const [, major, minor, patch, beta] = VERSION.exec(version)!;
    return [major, minor, patch, beta ?? Infinity].map(Number);
  };
  const [a, b] = [parts(left), parts(right)];
  const at = a.findIndex((part, index) => part !== b[index]);
  return at === -1 ? 0 : Math.sign(a[at]! - b[at]!);
}

export function channelOf(version: string): 'beta' | 'latest' {
  return version.includes('-') ? 'beta' : 'latest';
}

export function program(env: NodeJS.ProcessEnv, name: string): string {
  const found = findOnPath(env, name);
  if (!found) throw new CliError(`${name} is not on the PATH`);
  return found;
}

export async function inEmptyFolder<T>(work: (folder: string) => Promise<T>): Promise<T> {
  const folder = temporaryFolder('rucher-update-');
  try {
    return await work(folder);
  } finally {
    rm(folder, { recursive: true, force: true });
  }
}

// Run from an empty folder: a project's .npmrc or package.json must not change what npm does.
async function npm(env: NodeJS.ProcessEnv, args: string[]): Promise<string> {
  const command = program(env, 'npm');
  const result = await inEmptyFolder((cwd) =>
    runAsync(command, args, { env, cwd, signal: AbortSignal.timeout(60_000) }),
  );
  if (result.status !== 0) {
    const reason = result.aborted
      ? 'no answer in 60 s'
      : result.stderr.toString().trim() || result.error?.message || `exit ${result.status}`;
    throw new CliError(`npm ${args.join(' ')} failed: ${reason}`);
  }
  return result.stdout.toString().trim();
}

export interface NpmFolders {
  prefix: string;
  cli: string;
  // The user can replace the installed CLI without a password.
  owned: boolean;
}

export async function npmFolders(env: NodeJS.ProcessEnv): Promise<NpmFolders> {
  const root = await npm(env, ['root', '-g']);
  const prefix = await npm(env, ['prefix', '-g']);
  const cli = join(root, PACKAGE);
  const owned = [root, dirname(cli), cli, join(prefix, 'bin')].every(writable);
  return { prefix, cli, owned };
}

function writable(path: string): boolean {
  try {
    accessSync(path, constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

export interface PublishedCli {
  version: string;
  appVersion: string | null;
}

export async function publishedCli(env: NodeJS.ProcessEnv, tag: string): Promise<PublishedCli> {
  const output = await npm(env, ['view', `${PACKAGE}@${tag}`, '--json']);
  let manifest: { version?: unknown; appVersion?: unknown } | undefined;
  try {
    const parsed: unknown = JSON.parse(output);
    // Some npm versions answer a list of one.
    manifest = (Array.isArray(parsed) ? parsed[0] : parsed) as typeof manifest;
  } catch {
    manifest = undefined;
  }
  const version = manifest?.version;
  const appVersion = manifest?.appVersion ?? null;
  if (!isVersion(version) || (appVersion !== null && !isVersion(appVersion))) {
    throw new CliError(`npm gave no usable version for ${PACKAGE}@${tag}`);
  }
  return { version, appVersion };
}

export interface InstalledPackage {
  version: string;
  bin: string;
}

export function installedCli(folder: string): InstalledPackage | null {
  try {
    const manifest = JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8')) as {
      version: string;
      bin: { rucher: string };
    };
    return { version: manifest.version, bin: join(folder, manifest.bin.rucher) };
  } catch {
    return null;
  }
}

export interface InstalledApp {
  version: string;
  // False when dpkg left it half installed.
  complete: boolean;
}

/** Null when the package is not installed; undefined on a machine without dpkg. */
export async function installedApp(
  env: NodeJS.ProcessEnv,
): Promise<InstalledApp | null | undefined> {
  const query = findOnPath(env, 'dpkg-query');
  if (!query || !findOnPath(env, 'apt-get')) return undefined;
  const result = await runAsync(query, ['-W', '-f=${Status}\\n${Version}', APP_PACKAGE], {
    env: { ...env, LC_ALL: 'C' },
  });
  if (result.status === 1) return null;
  if (result.status !== 0) {
    throw new CliError(`dpkg-query failed: ${result.stderr.toString().trim()}`);
  }
  const [status = '', version = ''] = result.stdout.toString().split('\n');
  if (/ (not-installed|config-files)$/.test(status)) return null;
  // Debian writes a beta with `~`.
  return { version: version.replace('~', '-'), complete: status.endsWith(' installed') };
}

export interface Sources {
  api: string;
  downloads: string;
}

export const GITHUB: Sources = {
  api: 'https://api.github.com',
  downloads: 'https://github.com',
};

// Sent with no token: nothing tells who asks.
async function get(url: string, timeout: number): Promise<Response> {
  const response = await fetch(url, {
    headers: { 'user-agent': 'rucher', accept: '*/*' },
    signal: AbortSignal.timeout(timeout),
  });
  if (response.ok) return response;
  const reset = Number(response.headers.get('x-ratelimit-reset'));
  if (
    (response.status === 403 || response.status === 429) &&
    response.headers.get('x-ratelimit-remaining') === '0'
  ) {
    const when = reset ? ` after ${new Date(reset * 1000).toLocaleTimeString()}` : ' later';
    throw new CliError(`GitHub's limit for requests without a token is reached: try again${when}`);
  }
  throw new CliError(`${url} answered ${response.status}`);
}

export interface Deb {
  path: string;
  sha256: string;
}

/** Downloads the app's .deb into `folder`, private, and checks it against GitHub's digest. */
export async function downloadApp(version: string, sources: Sources, folder: string): Promise<Deb> {
  const name = `${APP_PACKAGE}_${version}_amd64.deb`;
  const tag = `gui-v${version}`;
  try {
    const release = (await (
      await get(`${sources.api}/repos/${REPOSITORY}/releases/tags/${tag}`, 30_000)
    ).json()) as { assets?: { name?: string; digest?: string }[] };
    const digest = release.assets?.find((asset) => asset.name === name)?.digest;
    const expected = /^sha256:([0-9a-f]{64})$/.exec(digest ?? '')?.[1];
    if (!expected) throw new CliError(`Release ${tag} gives no SHA-256 for ${name}`);
    const response = await get(
      `${sources.downloads}/${REPOSITORY}/releases/download/${tag}/${name}`,
      15 * 60_000,
    );
    const path = join(folder, name);
    const hash = createHash('sha256');
    const file = openSync(path, 'wx', 0o600);
    try {
      for await (const chunk of response.body!) {
        hash.update(chunk);
        writeSync(file, chunk);
      }
    } finally {
      closeSync(file);
    }
    const actual = hash.digest('hex');
    if (actual !== expected) {
      throw new CliError(`Wrong checksum for ${name}: expected ${expected}, got ${actual}`);
    }
    return { path, sha256: expected };
  } catch (error) {
    if (error instanceof CliError) throw error;
    const cause = (error as Error).cause;
    const reason = cause instanceof Error ? cause.message : (error as Error).message;
    throw new CliError(`Cannot download ${name}: ${reason}`);
  }
}

export interface PrivilegedInstall {
  cli?: { npm: string; prefix: string; spec: string } | undefined;
  app?: { apt: string; deb: Deb; downgrade: boolean } | undefined;
}

// Constant: every value reaches it as an argument. The .deb is copied where only root writes and
// checked there, so the file installed is the file checked. Root looks nothing up in a folder the
// user may write, and the copy opens to others only once checked.
// apt-get gets no terminal: under sudo-rs, restoring its settings stops it for good, apt's lock held.
export const INSTALL_SCRIPT = `set -u
node_dir=$1 npm=$2 prefix=$3 spec=$4 apt=$5 deb=$6 sum=$7 downgrade=$8
PATH=/usr/sbin:/usr/bin:/sbin:/bin
export PATH
umask 077
trap 'exit 130' HUP INT TERM
echo rucher-step:check
copy=
if [ -n "$deb" ]; then
  dir=$(mktemp -d /tmp/rucher-install-XXXXXX) || exit 30
  trap 'rm -rf "$dir"' EXIT
  copy=$dir/\${deb##*/}
  cp -- "$deb" "$copy" && chmod 600 "$copy" || exit 30
  printf '%s  %s\\n' "$sum" "$copy" | sha256sum -c --status || exit 31
  chmod 755 "$dir" && chmod 644 "$copy" || exit 30
fi
umask 022
if [ -n "$spec" ]; then
  echo rucher-step:cli
  PATH="$node_dir:$PATH" "$npm" install -g --prefix "$prefix" "$spec" || exit 32
  echo rucher-step:cli-done
fi
if [ -n "$copy" ]; then
  echo rucher-step:app
  DEBIAN_FRONTEND=noninteractive "$apt" -o DPkg::Lock::Timeout=120 install -y --no-remove \${downgrade:+--allow-downgrades} "$copy" </dev/null || exit 33
  echo rucher-step:app-done
fi
`;

export function privilegedArgs({ cli, app }: PrivilegedInstall): string[] {
  return [
    '/bin/sh',
    '-c',
    INSTALL_SCRIPT,
    'rucher-update',
    dirname(process.execPath),
    cli?.npm ?? '',
    cli?.prefix ?? '',
    cli?.spec ?? '',
    app?.apt ?? '',
    app?.deb.path ?? '',
    app?.deb.sha256 ?? '',
    app?.downgrade ? 'yes' : '',
  ];
}
