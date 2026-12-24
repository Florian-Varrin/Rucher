import {
  type ConfigLevels,
  type KindRegistry,
  type Layered,
  loadGlobalConfig,
  loadKinds,
  loadPresets,
  loadProfiles,
  loadWorkflows,
  type PresetRegistry,
  profileLookup,
  resolveConfig,
  type ResolvedConfig,
  type Source,
  usableWorkspaceConfig,
  type WorkflowRegistry,
  type WorkspaceConfigOwner,
} from '@rucher/config';
import { rucherPaths } from '@rucher/system';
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
  return loadGlobalConfig(rucherPaths(env).config);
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

export function resolvedConfig(
  env: NodeJS.ProcessEnv,
  workspace?: WorkspaceConfigOwner | null,
  options?: ConfigLevelsOptions,
): ResolvedConfig {
  return resolveConfig(configLevels(env, workspace, options));
}

export interface Definitions {
  kinds(): KindRegistry;
  workflows(): WorkflowRegistry;
  profiles(): Layered<Source>;
  presets(): PresetRegistry;
}

export function definitions(
  env: NodeJS.ProcessEnv,
  workspace?: (WorkspaceConfigOwner & CommandDirectories) | null,
): Definitions {
  const folder = rucherPaths(env).config;
  let kinds: KindRegistry | undefined;
  let workflows: WorkflowRegistry | undefined;
  let profiles: Layered<Source> | undefined;
  let presets: PresetRegistry | undefined;
  const kindRegistry = () => (kinds ??= loadKinds(folder, workspace));
  return {
    kinds: kindRegistry,
    workflows: () => (workflows ??= loadWorkflows(kindRegistry(), folder, workspace)),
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
