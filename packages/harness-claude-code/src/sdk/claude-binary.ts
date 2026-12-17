import { accessSync, constants, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { delimiter, isAbsolute, join } from 'node:path';
import { RucherError } from '@rucher/protocol';
import { runCommand } from '@rucher/system';

// The SDK's MCP delivery refuses older Claude Code binaries at startup.
export const CLAUDE_CODE_FLOOR = '2.1.326';

export interface ClaudeCode {
  path: string;
  version: string;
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

// The SDK is tested against the Claude Code it bundles, so that version is the minimum.
export function minimumClaudeCode(): string {
  try {
    const require = createRequire(import.meta.url);
    const manifest = require.resolve('@anthropic-ai/claude-agent-sdk/manifest.json');
    const { version } = JSON.parse(readFileSync(manifest, 'utf8')) as { version?: string };
    if (version && compareVersions(version, CLAUDE_CODE_FLOOR) > 0) return version;
  } catch {
    // An SDK without a manifest leaves the floor.
  }
  return CLAUDE_CODE_FLOOR;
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

export function findClaudeCode(
  env: NodeJS.ProcessEnv,
  minimum = minimumClaudeCode(),
  read: VersionReader = readVersion,
): ClaudeCode {
  const path = onPath(env.RUCHER_CLAUDE_PATH || 'claude', env);
  const output = read(path);
  if (output === undefined) {
    throw new RucherError(
      'CLAUDE_CODE_MISSING',
      `Claude Code not found (${path})`,
      'install it, or set RUCHER_CLAUDE_PATH',
    );
  }
  const version = /\d+\.\d+\.\d+/.exec(output)?.[0];
  if (!version || compareVersions(version, minimum) < 0) {
    throw new RucherError(
      'CLAUDE_CODE_TOO_OLD',
      `Claude Code ${version ?? 'of unknown version'} at ${path} is too old: the Rucher server needs ${minimum} or newer`,
      'claude update',
    );
  }
  return { path, version };
}
