import { accessSync, constants, existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { delimiter, dirname, isAbsolute, join } from 'node:path';
import { RucherError } from '@rucher/protocol';
import { runCommand } from '@rucher/system';

// The SDK's MCP delivery refuses older Claude Code binaries at startup.
export const CLAUDE_CODE_FLOOR = '2.1.326';

const SDK = '@anthropic-ai/claude-agent-sdk';

export type ClaudeCodeSource = 'env' | 'bundled' | 'path';

export interface ClaudeCode {
  path: string;
  version: string | null;
  source: ClaudeCodeSource;
  minimum: string;
  // Set when the binary is older than the minimum or its version is unreadable: the server still starts.
  warning: string | null;
}

function parts(version: string): number[] {
  return version.split('.').map((part) => Number.parseInt(part, 10) || 0);
}

export function compareVersions(a: string, b: string): number {
  const left = parts(a);
  const right = parts(b);
  for (let index = 0; index < Math.max(left.length, right.length); index++) {
    const delta = (left[index] ?? 0) - (right[index] ?? 0);
    if (delta !== 0) return Math.sign(delta);
  }
  return 0;
}

// The SDK exports no manifest.json, so it is found beside its entry.
function sdkEntry(): string {
  return createRequire(import.meta.url).resolve(SDK);
}

// The SDK is tested against the Claude Code it bundles, so that version is the minimum.
export function minimumClaudeCode(): string {
  try {
    const manifest = join(dirname(sdkEntry()), 'manifest.json');
    const { version } = JSON.parse(readFileSync(manifest, 'utf8')) as { version?: string };
    if (version && compareVersions(version, CLAUDE_CODE_FLOOR) > 0) return version;
  } catch {
    // An SDK without a manifest leaves the floor.
  }
  return CLAUDE_CODE_FLOOR;
}

function isMusl(): boolean {
  const report = process.report?.getReport() as { header?: { glibcVersionRuntime?: string } };
  return report?.header?.glibcVersionRuntime === undefined;
}

// The binary the SDK's platform package ships, searched in the SDK's own order.
export function bundledClaudeCode(): string | undefined {
  const { platform, arch } = process;
  const base = `${SDK}-${platform === 'android' ? 'linux' : platform}-${arch}`;
  const names =
    platform === 'android'
      ? [`${base}-android`]
      : platform === 'linux'
        ? isMusl()
          ? [`${base}-musl`, base]
          : [base, `${base}-musl`]
        : [base];
  const binary = platform === 'win32' ? 'claude.exe' : 'claude';
  let require: NodeJS.Require;
  try {
    require = createRequire(sdkEntry());
  } catch {
    return undefined;
  }
  for (const name of names) {
    try {
      const path = require.resolve(`${name}/${binary}`);
      if (existsSync(path)) return path;
    } catch {
      // Not installed for this platform.
    }
  }
  return undefined;
}

export type VersionReader = (path: string) => string | undefined;

const readVersion: VersionReader = (path) => {
  const result = runCommand(path, ['--version'], { timeout: 10_000 });
  return result.error || result.status !== 0 ? undefined : result.stdout;
};

// The SDK spawns the path it is given, so a bare command name is resolved here.
function onPath(command: string, env: NodeJS.ProcessEnv): string {
  if (isAbsolute(command)) return command;
  for (const directory of (env.PATH ?? '').split(delimiter).filter(Boolean)) {
    const candidate = join(directory, command);
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      // Not in this directory.
    }
  }
  return command;
}

const FIX: Record<ClaudeCodeSource, string> = {
  env: 'update the Claude Code at RUCHER_CLAUDE_PATH, or unset it to use the bundled one',
  bundled: 'npm i -g @rucher/cli@latest',
  path: 'npm i -g @rucher/cli to install the bundled Claude Code, or claude update',
};

export interface FindClaudeCodeOptions {
  minimum?: string;
  read?: VersionReader;
  bundled?: () => string | undefined;
}

// RUCHER_CLAUDE_PATH first, then the SDK's bundled binary, then `claude` on the PATH.
export function findClaudeCode(
  env: NodeJS.ProcessEnv,
  options: FindClaudeCodeOptions = {},
): ClaudeCode {
  const minimum = options.minimum ?? minimumClaudeCode();
  const read = options.read ?? readVersion;
  const bundled = env.RUCHER_CLAUDE_PATH ? undefined : (options.bundled ?? bundledClaudeCode)();
  const source: ClaudeCodeSource = env.RUCHER_CLAUDE_PATH ? 'env' : bundled ? 'bundled' : 'path';
  const path = bundled ?? onPath(env.RUCHER_CLAUDE_PATH || 'claude', env);
  const output = read(path);
  if (output === undefined) {
    throw new RucherError(
      'CLAUDE_CODE_MISSING',
      `Claude Code not found (${path})`,
      source === 'env' ? 'fix or unset RUCHER_CLAUDE_PATH' : 'npm i -g @rucher/cli',
    );
  }
  const version = /\d+\.\d+\.\d+/.exec(output)?.[0] ?? null;
  const found = version ? `Claude Code ${version}` : 'Claude Code of unknown version';
  const warning =
    version && compareVersions(version, minimum) >= 0
      ? null
      : `${found} at ${path} is older than ${minimum}, the version the Agent SDK expects: ${FIX[source]}`;
  return { path, version, source, minimum, warning };
}
