import {
  allowedRuns,
  type ConfigLevels,
  type KindRegistry,
  type Layered,
  loadKinds,
  loadPresets,
  loadProfiles,
  type PresetRegistry,
  profileLookup,
  resolveConfig,
  type ResolvedConfig,
  type RunPair,
  type Source,
  usableWorkspaceConfig,
  type WorkspaceConfigOwner,
} from '@rucher/config';
import { rucherPaths } from '@rucher/system';
import { heldGlobalConfig } from './config-store.ts';
import { type CommandDirectories, takenCommandNames } from './preset-commands.ts';

export interface ConfigLevelsOptions {
  // False: a broken workspace config is used as read instead of throwing CONFIG_INVALID.
  strict?: boolean | undefined;
  // False: built-in profiles only.
  profiles?: boolean | undefined;
  // A global config already read, so a broken file does not throw here.
  global?: Source | undefined;
}

export function globalConfig(env: NodeJS.ProcessEnv): Source {
  return heldGlobalConfig(env);
}

export function configLevels(
  env: NodeJS.ProcessEnv,
  workspace?: WorkspaceConfigOwner | null,
  { strict = true, profiles = true, global }: ConfigLevelsOptions = {},
): Omit<ConfigLevels, 'session'> {
  return {
    global: global ?? globalConfig(env),
    workspace: strict ? usableWorkspaceConfig(workspace) : workspace?.config,
    profiles: profiles
      ? profileLookup(loadProfiles(rucherPaths(env).config, workspace))
      : undefined,
  };
}

/** The list a job owner picks from; empty when the config cannot be read. */
export function allowedOfSession(
  env: NodeJS.ProcessEnv,
  workspace?: WorkspaceConfigOwner | null,
): RunPair[] {
  try {
    return allowedRuns({
      kind: 'agent',
      context: 'cold',
      config: configLevels(env, workspace),
    });
  } catch {
    return [];
  }
}

/** The session and orchestrator line for `run.allowed`; none when the config cannot be read. */
export function allowedPickLine(
  env: NodeJS.ProcessEnv,
  workspace?: WorkspaceConfigOwner | null,
): string | undefined {
  const allowed = allowedOfSession(env, workspace);
  if (!allowed.length) return undefined;
  const list = allowed
    .map((pair) => [pair.harness, pair.model].filter(Boolean).join('/'))
    .join(', ');
  return `When nothing names a run, pick one of: ${list}`;
}

export function resolvedConfig(
  env: NodeJS.ProcessEnv,
  workspace?: WorkspaceConfigOwner | null,
  options?: ConfigLevelsOptions,
): ResolvedConfig {
  return resolveConfig(configLevels(env, workspace, options));
}

export interface Definitions {
  kinds(): KindRegistry;
  profiles(): Layered<Source>;
  presets(): PresetRegistry;
}

export function definitions(
  env: NodeJS.ProcessEnv,
  workspace?: (WorkspaceConfigOwner & CommandDirectories) | null,
): Definitions {
  const folder = rucherPaths(env).config;
  let kinds: KindRegistry | undefined;
  let profiles: Layered<Source> | undefined;
  let presets: PresetRegistry | undefined;
  const kindRegistry = () => (kinds ??= loadKinds(folder, workspace));
  return {
    kinds: kindRegistry,
    profiles: () => (profiles ??= loadProfiles(folder, workspace)),
    presets: () =>
      (presets ??= loadPresets(
        kindRegistry(),
        folder,
        workspace,
        takenCommandNames(env, workspace),
      )),
  };
}
