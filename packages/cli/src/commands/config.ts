import { type Deliver, deliverText, RucherError, type RunPair } from '@rucher/protocol';
import { rucherPaths, workspacesDirectory } from '@rucher/system';
import { existsSync, readdirSync } from 'node:fs';
import {
  definitions,
  effectiveRun,
  globalConfig,
  globalConfigPath,
  globalConfigProblem,
  kindBases,
  loadWorkspace,
  findOldWorkflows,
  obsoleteFileWarnings,
  oldWorkflowsWarning,
  workspaceFilePath,
  resolvedConfig,
  resolveWorkspace,
  type Source,
  sourceLabel,
  type Workspace,
  workspaceExists,
} from '@rucher/core';
import { paint } from '../color.ts';
import type { Io } from '../io.ts';
import { kindProblems } from './kinds.ts';
import { profileObsolete, profileProblems } from './profiles.ts';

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

function placeText({ harness, model }: RunPair): string {
  if (!harness) return model ? `${model} (harness from the level below)` : '';
  return model ? `${harness}/${model}` : `${harness} (its default model)`;
}

function pairText(pair: RunPair): string {
  return [placeText(pair), pair.effort && `effort ${pair.effort}`].filter(Boolean).join(' ');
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
    const resolved = resolvedConfig(io.env, workspace, { strict: false });
    const globalProblem = globalConfigProblem(io.env);
    const problems = [
      ...(globalProblem ? [globalProblem.message] : []),
      ...(workspace?.configProblem ? [workspace.configProblem] : []),
      ...resolved.problems,
    ];
    const registry = definitions(io.env, workspace).kinds();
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
            run: Object.fromEntries(
              runs.map(({ kind, pair, key, effort }) => [
                kind,
                { ...pair, ...(effort ? { effort: effort.value } : {}), key },
              ]),
            ),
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
    for (const { kind, pair, key, source, effort } of runs) {
      const unavailable =
        pair.harness === 'claude-code' ? '' : colors.yellow('  not in claude-code');
      const from =
        effort && effort.key !== key
          ? `, effort ${effort.key} · ${sourceLabel(effort.source)}`
          : '';
      lines.push(
        `  ${kind.padEnd(width)}  ${pairText({ ...pair, effort: effort?.value })}  ${colors.dim(`${key} · ${sourceLabel(source)}${from}`)}${unavailable}`,
      );
    }
    lines.push(
      colors.dim(
        'Only run and deliver act in the claude-code interface; the other keys are stored for the Rucher server.',
      ),
    );
    io.stdout(`${lines.join('\n')}\n`);
    if (globalProblem) {
      io.stderr(`warning: global config ignored: ${globalProblem.message}\n`);
    }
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
  ...definitions(env, workspace).kinds().resolved.keys(),
];

export function configCheck(io: Io, options: { workspace?: string | undefined } = {}): number {
  const errors: string[] = [];
  const warnings: string[] = [];
  const globalPath = globalConfigPath(rucherPaths(io.env).config);
  const globalProblem = globalConfigProblem(io.env);
  if (globalProblem) errors.push(globalProblem.message);
  const global = attempt(errors, () => globalConfig(io.env));
  warnings.push(...unknownKinds(global, globalPath, kindNames(io.env)));
  const checked = [globalPath];
  const workspaces: Workspace[] = [];
  const reported = new Set<string>();
  const resolveFor = (label: string, workspace?: Workspace) => {
    const resolved = attempt(errors, () =>
      resolvedConfig(io.env, workspace, { strict: false, global: global ?? new Map() }),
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
  checked.push('profiles', 'kinds');
  warnings.push(
    ...obsoleteFileWarnings([
      globalPath,
      ...workspaces.map((workspace) => workspaceFilePath(workspace.name, io.env)),
    ]),
    ...profileObsolete(io.env, workspaces),
  );
  const old = findOldWorkflows(io.env, workspaces);
  if (old.length) warnings.push(oldWorkflowsWarning(old));
  for (const warning of warnings) io.stderr(`warning: ${warning}\n`);
  for (const error of errors) io.stderr(`error: ${error}\n`);
  if (errors.length) return 1;
  io.stdout(`config ok: ${checked.join(', ')}\n`);
  return 0;
}
