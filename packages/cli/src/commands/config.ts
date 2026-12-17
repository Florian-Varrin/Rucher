import {
  effectiveRun,
  globalConfigPath,
  kindBases,
  loadGlobalConfig,
  loadKinds,
  loadProfiles,
  profileLookup,
  resolveConfig,
  type RunPair,
  type Source,
  sourceLabel,
} from '@rucher/config';
import { type Deliver, deliverText, RucherError } from '@rucher/protocol';
import { rucherPaths, workspacesDirectory } from '@rucher/system';
import { existsSync, readdirSync } from 'node:fs';
import { loadWorkspace, resolveWorkspace, type Workspace, workspaceExists } from '@rucher/core';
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
    if (error instanceof RucherError) {
      io.stderr(`error: ${error.message}\n`);
      return 1;
    }
    throw error;
  }
}

function pairText(pair: RunPair): string {
  return pair.model ? `${pair.harness}/${pair.model}` : `${pair.harness} (its default model)`;
}

function valueText(key: string, value: unknown): string {
  if (key === 'run.default' || key.startsWith('run.kinds.')) return pairText(value as RunPair);
  if (key === 'deliver' || key.startsWith('deliver.kinds.')) return deliverText(value as Deliver);
  return typeof value === 'string' ? value : JSON.stringify(value);
}

export function configPath(io: Io): number {
  io.stdout(`${globalConfigPath(rucherPaths(io.env).config)}\n`);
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
      global: loadGlobalConfig(rucherPaths(io.env).config),
      workspace: workspace?.config,
      profiles: profileLookup(loadProfiles(rucherPaths(io.env).config, workspace)),
    });
    const problems = workspace?.configProblem
      ? [workspace.configProblem, ...resolved.problems]
      : resolved.problems;
    const registry = loadKinds(rucherPaths(io.env).config, workspace);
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
      const unavailable =
        pair.harness === 'claude-code' ? '' : colors.yellow('  not in claude-code');
      lines.push(
        `  ${kind.padEnd(width)}  ${pairText(pair)}  ${colors.dim(`${key} · ${sourceLabel(source)}`)}${unavailable}`,
      );
    }
    lines.push(
      colors.dim(
        'Only run and deliver act in the claude-code interface; the other keys are stored for the Rucher server.',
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
    if (!(error instanceof RucherError)) throw error;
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
    .map((key) => /^(run|deliver)\.kinds\.(.+)$/.exec(key))
    .filter((match) => match !== null && !kinds.includes(match[2]!))
    .map(
      (match) =>
        `${origin}: ${match![1] === 'run' ? 'run' : 'deliver.kinds'}.${match![2]} names no known kind (${kinds.join(', ')})`,
    );
}

const kindNames = (env: NodeJS.ProcessEnv, workspace?: Workspace) => [
  ...loadKinds(rucherPaths(env).config, workspace).resolved.keys(),
];

export function configCheck(io: Io, options: { workspace?: string | undefined } = {}): number {
  const errors: string[] = [];
  const warnings: string[] = [];
  const globalPath = globalConfigPath(rucherPaths(io.env).config);
  const global = attempt(errors, () => loadGlobalConfig(rucherPaths(io.env).config));
  warnings.push(...unknownKinds(global, globalPath, kindNames(io.env)));
  const checked = [globalPath];
  const workspaces: Workspace[] = [];
  const reported = new Set<string>();
  const resolveFor = (label: string, workspace?: Workspace) => {
    const resolved = attempt(errors, () =>
      resolveConfig({
        global: global ?? new Map(),
        workspace: workspace?.config,
        profiles: profileLookup(loadProfiles(rucherPaths(io.env).config, workspace)),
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
