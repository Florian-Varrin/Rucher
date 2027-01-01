import {
  inspectGlobalConfig,
  lastValidGlobalPath,
  lastValidWorkspacePath,
  loadGlobalConfig,
  loadProfiles,
  parseGlobalText,
  profileLookup,
  readLastValid,
  resolveConfig,
  type Source,
} from '@rucher/config';
import { globalConfigPath } from '@rucher/config';
import type { DefinitionOwner } from '@rucher/config';
import { chmod, exists, readFile, rucherPaths, writeFileAtomic } from '@rucher/system';

export function keepValidCopy(path: string, text: string): void {
  try {
    if (exists(path)) {
      try {
        if (readFile(path) === text) {
          chmod(path, 0o600);
          return;
        }
      } catch {
        // Rewrite a copy that cannot be read.
      }
    }
    writeFileAtomic(path, text);
    chmod(path, 0o600);
  } catch (error) {
    process.stderr.write(
      `rucher: last valid config not kept: ${error instanceof Error ? error.message : String(error)}\n`,
    );
  }
}

export function keepValidGlobal(env: NodeJS.ProcessEnv, text: string): void {
  keepValidCopy(lastValidGlobalPath(rucherPaths(env).state), text);
}

export function keepValidWorkspace(env: NodeJS.ProcessEnv, name: string, text: string): void {
  keepValidCopy(lastValidWorkspacePath(rucherPaths(env).state, name), text);
}

export function liveGlobalText(env: NodeJS.ProcessEnv): string | undefined {
  const path = globalConfigPath(rucherPaths(env).config);
  return exists(path) ? readFile(path) : undefined;
}

export function profileProblem(
  env: NodeJS.ProcessEnv,
  global: Source,
  workspace?: Source,
  owner?: DefinitionOwner | null,
): string | undefined {
  try {
    resolveConfig({
      global,
      workspace,
      profiles: profileLookup(loadProfiles(rucherPaths(env).config, owner ?? null)),
    });
    return undefined;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

export function globalConfigProblem(
  env: NodeJS.ProcessEnv,
): { message: string; line: number | null } | undefined {
  const live = inspectGlobalConfig(rucherPaths(env).config);
  if (live.problem) return { message: live.problem, line: live.line ?? null };
  const profile = profileProblem(env, live.source);
  return profile ? { message: profile, line: null } : undefined;
}

export function heldGlobalConfig(env: NodeJS.ProcessEnv): Source {
  const paths = rucherPaths(env);
  const live = inspectGlobalConfig(paths.config);
  if (!live.problem) {
    const profile = profileProblem(env, live.source);
    if (!profile) {
      if (live.text !== undefined) keepValidGlobal(env, live.text);
      return live.source;
    }
    const kept = readLastValid(lastValidGlobalPath(paths.state));
    if (kept !== undefined) {
      try {
        return parseGlobalText(kept, lastValidGlobalPath(paths.state));
      } catch {
        // The live source stands when the copy cannot be used.
      }
    }
    return live.source;
  }
  return loadGlobalConfig(paths.config, paths.state);
}

export function lastValidWorkspaceText(env: NodeJS.ProcessEnv, name: string): string | undefined {
  return readLastValid(lastValidWorkspacePath(rucherPaths(env).state, name));
}
