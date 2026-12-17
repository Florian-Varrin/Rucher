import { existsSync, readdirSync } from 'node:fs';
import {
  CarnetError,
  effectiveRun,
  kindBases,
  globalConfigPath,
  loadGlobalConfig,
  loadKinds,
  loadProfiles,
  loadWorkspace,
  profileLookup,
  resolveConfig,
  resolveWorkspace,
  type RunPair,
  type Source,
  sourceLabel,
  type Workspace,
  workspaceExists,
  workspacesDirectory,
} from '@rucher/carnet';
import { paint } from '../color.ts';
import type { Io } from '../io.ts';
import { kindProblems } from './kinds.ts';
import { workflowProblems } from './workflows.ts';
import { profileProblems } from './profiles.ts';

export interface ConfigShowOptions {
  workspace?: string | undefined;
  kind?: string | undefined;
  sources?: boolean | undefined;
  json?: boolean | undefined;
}

function carnetErrors(io: Io, run: () => number): number {
  try {
    return run();
  } catch (error) {
    if (error instanceof CarnetError) {
      io.stderr(`error: ${error.message}\n`);
      return 1;
    }
    throw error;
  }
}

function pairText(pair: RunPair): string {
  return pair.model ? `${pair.backend}/${pair.model}` : `${pair.backend} (its default model)`;
}

function valueText(key: string, value: unknown): string {
  if (key === 'run.default' || key.startsWith('run.kinds.')) return pairText(value as RunPair);
  return typeof value === 'string' ? value : JSON.stringify(value);
}

export function configPath(io: Io): number {
  io.stdout(`${globalConfigPath(io.env)}\n`);
  return 0;
}

export function configShow(io: Io, options: ConfigShowOptions = {}): number {
  return carnetErrors(io, () => {
    const colors = paint(io);
    const workspace = resolveWorkspace({
      cwd: io.cwd,
      env: io.env,
      workspace: options.workspace,
    }).workspace;
    const resolved = resolveConfig({
      global: loadGlobalConfig(io.env),
      workspace: workspace?.config,
      profiles: profileLookup(loadProfiles(io.env, workspace)),
    });
    const problems = workspace?.configProblem
      ? [workspace.configProblem, ...resolved.problems]
      : resolved.problems;
    const registry = loadKinds(io.env, workspace);
    const kinds = options.kind ? [options.kind] : [...registry.resolved.keys()];
    const runs = kinds.map((kind) => ({
      kind,
      ...effectiveRun(resolved, kind, kindBases(registry, kind)),
    }));
    if (options.json) {
      io.stdout(
        `${JSON.stringify(
          {
            workspace: workspace?.name ?? null,
            values: Object.fromEntries(resolved.values),
            sources: Object.fromEntries(resolved.sources),
            run: Object.fromEntries(runs.map(({ kind, pair, key }) => [kind, { ...pair, key }])),
            problems,
          },
          null,
          2,
        )}\n`,
      );
      return problems.length ? 1 : 0;
    }
    const lines = [
      colors.bold(workspace ? `config of workspace ${workspace.name}` : 'config, no workspace'),
    ];
    for (const key of [...resolved.values.keys()].sort()) {
      const source = options.sources
        ? `  ${colors.dim(sourceLabel(resolved.sources.get(key)!))}`
        : '';
      lines.push(`  ${key} = ${valueText(key, resolved.values.get(key))}${source}`);
    }
    lines.push(colors.bold('run, cold agents'));
    const width = Math.max(...kinds.map((kind) => kind.length));
    for (const { kind, pair, key, source } of runs) {
      const unavailable = pair.backend === 'claude' ? '' : colors.yellow('  not in claude-code');
      lines.push(
        `  ${kind.padEnd(width)}  ${pairText(pair)}  ${colors.dim(`${key} · ${sourceLabel(source)}`)}${unavailable}`,
      );
    }
    lines.push(
      colors.dim(
        'Only run acts in the claude-code host; the other keys are stored for the Rucher server.',
      ),
    );
    io.stdout(`${lines.join('\n')}\n`);
    if (workspace?.configProblem) {
      io.stderr(`warning: workspace config ignored: ${workspace.configProblem}\n`);
    }
    for (const problem of resolved.problems) io.stderr(`warning: ${problem}\n`);
    return 0;
  });
}

function workspaceNames(io: Io, only: string | undefined): string[] {
  if (only) return [only];
  const directory = workspacesDirectory(io.env);
  if (!existsSync(directory)) return [];
  return readdirSync(directory)
    .filter((name) => workspaceExists(name, io.env))
    .sort();
}

function attempt<T>(errors: string[], run: () => T): T | undefined {
  try {
    return run();
  } catch (error) {
    if (!(error instanceof CarnetError)) throw error;
    errors.push(error.message);
    return undefined;
  }
}

function unknownKinds(
  source: Source | undefined,
  origin: string,
  kinds: readonly string[],
): string[] {
  return [...(source?.keys() ?? [])]
    .filter((key) => key.startsWith('run.kinds.'))
    .map((key) => key.slice('run.kinds.'.length))
    .filter((kind) => !kinds.includes(kind))
    .map((kind) => `${origin}: run.${kind} names no known kind (${kinds.join(', ')})`);
}

const kindNames = (env: NodeJS.ProcessEnv, workspace?: Workspace) => [
  ...loadKinds(env, workspace).resolved.keys(),
];

export function configCheck(io: Io, options: { workspace?: string | undefined } = {}): number {
  const errors: string[] = [];
  const warnings: string[] = [];
  const globalPath = globalConfigPath(io.env);
  const global = attempt(errors, () => loadGlobalConfig(io.env));
  warnings.push(...unknownKinds(global, globalPath, kindNames(io.env)));
  const checked = [globalPath];
  const workspaces: Workspace[] = [];
  const reported = new Set<string>();
  const resolveFor = (label: string, workspace?: Workspace) => {
    const resolved = attempt(errors, () =>
      resolveConfig({
        global: global ?? new Map(),
        workspace: workspace?.config,
        profiles: profileLookup(loadProfiles(io.env, workspace)),
      }),
    );
    for (const problem of resolved?.problems ?? []) {
      if (reported.has(problem)) continue;
      reported.add(problem);
      errors.push(`${label}: ${problem}`);
    }
  };
  resolveFor(globalPath);
  for (const name of workspaceNames(io, options.workspace)) {
    const workspace = attempt(errors, () => loadWorkspace(name, io.env));
    checked.push(`workspace ${name}`);
    if (!workspace) continue;
    workspaces.push(workspace);
    if (workspace.configProblem) errors.push(workspace.configProblem);
    warnings.push(
      ...unknownKinds(workspace.config, `workspace ${name}`, kindNames(io.env, workspace)),
    );
    resolveFor(`workspace ${name}`, workspace);
  }
  errors.push(...profileProblems(io.env, workspaces));
  errors.push(...kindProblems(io.env, workspaces));
  errors.push(...workflowProblems(io.env, workspaces));
  checked.push('profiles', 'kinds', 'workflows');
  for (const warning of warnings) io.stderr(`warning: ${warning}\n`);
  for (const error of errors) io.stderr(`error: ${error}\n`);
  if (errors.length) return 1;
  io.stdout(`config ok: ${checked.join(', ')}\n`);
  return 0;
}
