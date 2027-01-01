import { RucherError } from '@rucher/protocol';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  type DefinitionOwner,
  definitionDirectories,
  type Layered,
  loadLayered,
} from './layers.ts';
import { loadGlobalConfig, parseGlobalText, workspaceConfig } from './load.ts';
import { lastValidGlobalPath, lastValidWorkspacePath, readLastValid } from './last-valid.ts';
import { BUILT_IN_PROFILE_NOTES, BUILT_IN_PROFILES } from './defaults.ts';
import { deliverProblems, overlay, type ProfileLookup, resolveConfig } from './resolve.ts';
import {
  HARNESS_ELSEWHERE,
  MACHINE_ELSEWHERE,
  obsoleteKeys,
  obsoleteMessage,
  oldCompactAbove,
  oldCompactAboveMessage,
  parseConfig,
  type Source,
} from './schema.ts';
import { parseFrontmatter } from './frontmatter.ts';

export const PROFILES_DIRECTORY = 'profiles';

// A profile writes its autonomy keys at the top: `gestures: { commit: human }`.
const AUTONOMY_KEYS = [
  'shadow',
  'supervisor',
  'permissions',
  'gestures',
  'budget',
  'stopAfterEscalations',
];

export function profileValues(meta: Record<string, unknown>): Source {
  const { autonomy, ...rest } = meta;
  if (typeof autonomy === 'string') {
    throw new Error('autonomy: a profile cannot choose another profile, use extends');
  }
  const lifted: Record<string, unknown> = { ...(autonomy as Record<string, unknown> | undefined) };
  for (const key of AUTONOMY_KEYS) {
    if (!(key in rest)) continue;
    if (key in lifted) throw new Error(`${key} is set both at the top and under autonomy`);
    lifted[key] = rest[key];
    delete rest[key];
  }
  if ('profile' in lifted) {
    throw new Error('autonomy.profile: a profile cannot choose another profile, use extends');
  }
  if ('machine' in rest) throw new Error(MACHINE_ELSEWHERE);
  if ('harness' in rest) throw new Error(HARNESS_ELSEWHERE);
  const file = Object.keys(lifted).length ? { ...rest, autonomy: lifted } : rest;
  try {
    return parseConfig(file, 'profile');
  } catch (error) {
    throw new Error(
      error instanceof Error ? error.message.replace(/^profile: /, '') : String(error),
    );
  }
}

function mergeSources(base: Source, child: Source): Source {
  const merged = new Map(base);
  for (const [key, value] of child) merged.set(key, overlay(key, merged.get(key), value));
  return merged;
}

export function profileDirectories(
  userFolder: string,
  workspace?: DefinitionOwner | null,
): { layer: 'user' | 'workspace'; path: string }[] {
  return definitionDirectories(PROFILES_DIRECTORY, userFolder, workspace);
}

export function loadProfiles(
  userFolder: string,
  workspace?: DefinitionOwner | null,
): Layered<Source> {
  return loadLayered<Source>({
    builtIns: Object.entries(BUILT_IN_PROFILES).map(([name, file]) => ({
      name,
      value: parseConfig(file, `profile ${name}`),
      body: BUILT_IN_PROFILE_NOTES[name] ?? '',
    })),
    directories: profileDirectories(userFolder, workspace),
    parse: (meta) => profileValues(meta),
    merge: mergeSources,
    check: deliverProblems,
  });
}

/** The obsolete keys of the user and workspace profile files, with the file's path. */
export function obsoleteProfileWarnings(
  userFolder: string,
  workspace?: DefinitionOwner | null,
): string[] {
  return profileDirectories(userFolder, workspace).flatMap(({ path: directory }) => {
    if (!existsSync(directory)) return [];
    return readdirSync(directory)
      .filter((file) => file.endsWith('.md'))
      .flatMap((file) => {
        const path = join(directory, file);
        try {
          const { meta } = parseFrontmatter(readFileSync(path, 'utf8'));
          const keys = new Set([...obsoleteKeys(meta), ...obsoleteKeys({ autonomy: meta })]);
          const old = oldCompactAbove(meta);
          return [
            ...[...keys].map((key) => obsoleteMessage(path, key)),
            ...(old === undefined ? [] : [oldCompactAboveMessage(path, old)]),
          ];
        } catch {
          return [];
        }
      });
  });
}

export function profileLookup(profiles: Layered<Source>): ProfileLookup {
  return (name) => {
    const resolved = profiles.resolved.get(name);
    if (resolved) return resolved.value;
    const problem = profiles.problems.find(
      (candidate) => candidate.name === name && candidate.path === profiles.top.get(name)?.path,
    );
    throw new RucherError(
      'CONFIG_INVALID',
      problem
        ? `profile ${name} (${problem.path ?? problem.layer}): ${problem.message}`
        : `no profile named ${name}: see rucher profiles list`,
    );
  };
}

export function profileSource(
  name: string,
  workspace: DefinitionOwner | null | undefined,
  userFolder: string,
): Source {
  return profileLookup(loadProfiles(userFolder, workspace))(name);
}

/** One resolved setting from defaults, global and workspace config; last valid files stand in when one is broken. */
function resolveLenient(
  userFolder: string,
  workspace: WorkspaceConfigOwner | null,
  key: string,
  global: ReturnType<typeof loadGlobalConfig>,
  stateFolder?: string,
): unknown {
  return resolveConfig({
    global,
    workspace: lenientWorkspaceConfig(workspace, stateFolder),
    profiles: profileLookup(loadProfiles(userFolder, workspace)),
  }).values.get(key);
}

export function lenientSetting(
  userFolder: string,
  workspace: WorkspaceConfigOwner | null,
  key: string,
  stateFolder?: string,
): unknown {
  try {
    return resolveLenient(
      userFolder,
      workspace,
      key,
      loadGlobalConfig(userFolder, stateFolder),
      stateFolder,
    );
  } catch {
    if (!stateFolder) return undefined;
    const kept = readLastValid(lastValidGlobalPath(stateFolder));
    if (kept === undefined) return undefined;
    try {
      return resolveLenient(
        userFolder,
        workspace,
        key,
        parseGlobalText(kept, lastValidGlobalPath(stateFolder)),
        stateFolder,
      );
    } catch {
      return undefined;
    }
  }
}

function lenientWorkspaceConfig(
  workspace: WorkspaceConfigOwner | null,
  stateFolder?: string,
): Source | undefined {
  if (!workspace) return undefined;
  if (!workspace.configProblem || workspace.configHeld) return workspace.config;
  if (stateFolder && workspace.name) {
    const kept = readLastValid(lastValidWorkspacePath(stateFolder, workspace.name));
    if (kept !== undefined) {
      try {
        return workspaceConfig(JSON.parse(kept) as Record<string, unknown>, 'last valid');
      } catch {
        // Fall through: a broken copy is the same as none.
      }
    }
  }
  return undefined;
}

/** A workspace's definition folder and the config keys of its workspace.json. */
export interface WorkspaceConfigOwner extends DefinitionOwner {
  config: Source;
  /** Why the live file cannot be used as written. */
  configProblem?: string | undefined;
  /** The last valid file is in use while the live one is broken. */
  configHeld?: boolean | undefined;
  name?: string | undefined;
}

/** The workspace config where it decides something: an ignored invalid config is refused there. */
export function usableWorkspaceConfig(
  workspace: WorkspaceConfigOwner | null | undefined,
): Source | undefined {
  if (workspace?.configProblem && !workspace.configHeld) {
    throw new RucherError('CONFIG_INVALID', workspace.configProblem);
  }
  return workspace?.config;
}
