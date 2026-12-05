import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import packageJson from '../package.json' with { type: 'json' };

export const CLI_VERSION: string = packageJson.version;

export interface InstalledPlugin {
  version: string | null;
  endsTurns: boolean;
}

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return undefined;
  }
}

// Hooks run by hand or by another host have no plugin root: treat them as current.
export function installedPlugin(env: NodeJS.ProcessEnv): InstalledPlugin {
  const root = env.CLAUDE_PLUGIN_ROOT;
  if (!root) return { version: null, endsTurns: true };
  const manifest = readJson(join(root, '.claude-plugin', 'plugin.json')) as
    | { version?: unknown }
    | undefined;
  const hooks = readJson(join(root, 'hooks', 'hooks.json')) as
    | { hooks?: Record<string, unknown> }
    | undefined;
  return {
    version: typeof manifest?.version === 'string' ? manifest.version : null,
    endsTurns: Boolean(hooks?.hooks && 'Stop' in hooks.hooks),
  };
}

function parse(version: string): { core: number[]; pre: string | null } {
  const [core = '', ...pre] = version.split('-');
  return { core: core.split('.').map(Number), pre: pre.length > 0 ? pre.join('-') : null };
}

export function isOlderVersion(version: string, than: string): boolean {
  const a = parse(version);
  const b = parse(than);
  for (let index = 0; index < 3; index += 1) {
    const diff = (a.core[index] ?? 0) - (b.core[index] ?? 0);
    if (diff !== 0) return diff < 0;
  }
  if (a.pre === b.pre) return false;
  if (a.pre === null) return false;
  if (b.pre === null) return true;
  return a.pre.localeCompare(b.pre, undefined, { numeric: true }) < 0;
}

export function pluginLagNotice(version: string | null): string | null {
  if (!version || !isOlderVersion(version, CLI_VERSION)) return null;
  return `rucher plugin ${version} is behind the CLI ${CLI_VERSION}: update the plugin, then restart the session`;
}
