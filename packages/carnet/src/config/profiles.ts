import { CarnetError } from '../errors.ts';
import { definitionDirectories, type Layered, loadLayered } from '../layers.ts';
import { usableWorkspaceConfig, type Workspace } from '../workspace/workspace.ts';
import { loadGlobalConfig } from './load.ts';
import { BUILT_IN_PROFILE_NOTES, BUILT_IN_PROFILES } from './defaults.ts';
import { branchProblems, overlay, type ProfileLookup, resolveConfig } from './resolve.ts';
import { parseConfig, type Source } from './schema.ts';

export const PROFILES_DIRECTORY = 'profiles';

// A profile writes its autonomy keys at the top: `gestures: { commit: human }`.
const AUTONOMY_KEYS = ['shadow', 'supervisor', 'gestures', 'budget', 'stopAfterEscalations'];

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
  env: NodeJS.ProcessEnv = process.env,
  workspace?: Pick<Workspace, 'definition'> | null,
): { layer: 'user' | 'workspace'; path: string }[] {
  return definitionDirectories(PROFILES_DIRECTORY, env, workspace);
}

export function loadProfiles(
  env: NodeJS.ProcessEnv = process.env,
  workspace?: Pick<Workspace, 'definition'> | null,
): Layered<Source> {
  return loadLayered<Source>({
    builtIns: Object.entries(BUILT_IN_PROFILES).map(([name, file]) => ({
      name,
      value: parseConfig(file, `profile ${name}`),
      body: BUILT_IN_PROFILE_NOTES[name] ?? '',
    })),
    directories: profileDirectories(env, workspace),
    parse: (meta) => profileValues(meta),
    merge: mergeSources,
    check: branchProblems,
  });
}

export function profileLookup(profiles: Layered<Source>): ProfileLookup {
  return (name) => {
    const resolved = profiles.resolved.get(name);
    if (resolved) return resolved.value;
    const problem = profiles.problems.find(
      (candidate) => candidate.name === name && candidate.path === profiles.top.get(name)?.path,
    );
    throw new CarnetError(
      'CONFIG_INVALID',
      problem
        ? `profile ${name} (${problem.path ?? problem.layer}): ${problem.message}`
        : `no profile named ${name}: see rucher profiles list`,
    );
  };
}

export function profileSource(
  name: string,
  workspace?: Pick<Workspace, 'definition'> | null,
  env: NodeJS.ProcessEnv = process.env,
): Source {
  return profileLookup(loadProfiles(env, workspace))(name);
}

/** One resolved setting from defaults, global and workspace config; undefined when a file is broken. */
export function lenientSetting(
  env: NodeJS.ProcessEnv,
  workspace: Workspace | null,
  key: string,
): unknown {
  try {
    return resolveConfig({
      global: loadGlobalConfig(env),
      workspace: usableWorkspaceConfig(workspace),
      profiles: profileLookup(loadProfiles(env, workspace)),
    }).values.get(key);
  } catch {
    return undefined;
  }
}
