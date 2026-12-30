import { rucherPaths } from '@rucher/system';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import packageJson from '../package.json' with { type: 'json' };

// Kept by Claude Code's process, whose MCP server is the CLI of the same launch.
export const launchVersionEnv = { RUCHER_VERSION: packageJson.version };

export const UPDATED_NOTICE =
  'Rucher was updated while this session was open. The session still runs the tools of the other version: they can fail, and its agents may not be able to hand in. Quit Claude Code, then reopen the session with `rucher resume`. The work of its agents is kept.';

// Creating the file fails when another hook of the session already did.
function firstTime(session: string, env: NodeJS.ProcessEnv): boolean {
  const folder = join(rucherPaths(env).state, 'update-notices');
  mkdirSync(folder, { recursive: true });
  try {
    writeFileSync(join(folder, `${session}-${packageJson.version}`), '', { flag: 'wx' });
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw error;
  }
}

/** Told once to a session that a launcher of another version started; an older one names none. */
export function takeUpdateNotice(env: NodeJS.ProcessEnv): string | undefined {
  const session = env.RUCHER_SESSION_ID;
  if (!session || env.RUCHER_VERSION === packageJson.version) return undefined;
  return firstTime(session, env) ? UPDATED_NOTICE : undefined;
}
