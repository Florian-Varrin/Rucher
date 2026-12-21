import { RucherError } from '@rucher/protocol';
import { rucherPaths, workspacesDirectory } from '@rucher/system';
import { existsSync, readdirSync } from 'node:fs';
import {
  definitions,
  type Layered,
  loadWorkspace,
  obsoleteProfileWarnings,
  resolveWorkspace,
  type Source,
  type Workspace,
  workspaceExists,
} from '@rucher/core';
import { paint } from '../color.ts';
import type { Io } from '../io.ts';

export interface ProfilesOptions {
  workspace?: string | undefined;
  json?: boolean | undefined;
}

export function carnetErrors(io: Io, run: () => number): number {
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

export function currentWorkspace(io: Io, name: string | undefined): Workspace | undefined {
  return resolveWorkspace({ cwd: io.cwd, env: io.env, workspace: name }).workspace ?? undefined;
}

function firstLine(text: string): string {
  return (
    text
      .split('\n')
      .find((line) => line.trim())
      ?.trim() ?? ''
  );
}

function valueText(value: unknown): string {
  if (value && typeof value === 'object' && 'harness' in value) {
    const pair = value as { harness?: string; model?: string };
    return [pair.harness, pair.model].filter(Boolean).join('/');
  }
  return typeof value === 'string' ? value : JSON.stringify(value);
}

export function profilesList(io: Io, options: ProfilesOptions = {}): number {
  return carnetErrors(io, () => {
    const colors = paint(io);
    const workspace = currentWorkspace(io, options.workspace);
    const profiles = definitions(io.env, workspace).profiles();
    const rows = [...profiles.top.values()].map((definition) => ({
      name: definition.name,
      layer: definition.layer,
      extends: definition.extends ?? null,
      path: definition.path ?? null,
      valid: profiles.resolved.has(definition.name),
      notes: firstLine(definition.body),
    }));
    if (options.json) {
      io.stdout(`${JSON.stringify(rows, null, 2)}\n`);
      return 0;
    }
    const width = Math.max(...rows.map((row) => row.name.length));
    const layerWidth = Math.max(...rows.map((row) => row.layer.length));
    for (const row of rows) {
      const base = row.extends ? colors.dim(` extends ${row.extends}`) : '';
      const invalid = row.valid ? '' : colors.yellow('  invalid, see rucher profiles check');
      io.stdout(
        `${row.name.padEnd(width)}  ${colors.dim(row.layer.padEnd(layerWidth))}  ${row.notes}${base}${invalid}\n`,
      );
    }
    return 0;
  });
}

export function profilesShow(io: Io, name: string, options: ProfilesOptions = {}): number {
  return carnetErrors(io, () => {
    const colors = paint(io);
    const workspace = currentWorkspace(io, options.workspace);
    const profiles = definitions(io.env, workspace).profiles();
    const resolved = profiles.resolved.get(name);
    if (!resolved) {
      const problem = profiles.problems.find((candidate) => candidate.name === name);
      io.stderr(
        problem
          ? `error: profile ${name} (${problem.path ?? problem.layer}): ${problem.message}\n`
          : `error: no profile named ${name}: see rucher profiles list\n`,
      );
      return 1;
    }
    const setBy = (key: string) =>
      resolved.chain.find((definition) => definition.value?.has(key)) ?? resolved;
    const keys = [...resolved.value.keys()].sort();
    if (options.json) {
      io.stdout(
        `${JSON.stringify(
          {
            name,
            layer: resolved.layer,
            path: resolved.path ?? null,
            chain: resolved.chain.map((definition) => ({
              name: definition.name,
              layer: definition.layer,
              path: definition.path ?? null,
            })),
            values: Object.fromEntries(resolved.value),
            sources: Object.fromEntries(keys.map((key) => [key, setBy(key).name])),
            notes: resolved.body,
          },
          null,
          2,
        )}\n`,
      );
      return 0;
    }
    const chain = resolved.chain
      .map((definition) => `${definition.name} (${definition.layer})`)
      .join(' → ');
    const lines = [colors.bold(`profile ${name}`), colors.dim(`  ${chain}`)];
    if (resolved.path) lines.push(colors.dim(`  ${resolved.path}`));
    for (const key of keys) {
      const definition = setBy(key);
      const origin = definition === resolved.chain[0] ? '' : `  ${colors.dim(definition.name)}`;
      lines.push(`  ${key} = ${valueText(resolved.value.get(key))}${origin}`);
    }
    if (resolved.body) lines.push('', resolved.body);
    io.stdout(`${lines.join('\n')}\n`);
    return 0;
  });
}

export function workspaceNames(io: Io, only: string | undefined): string[] {
  if (only) return [only];
  const directory = workspacesDirectory(io.env);
  if (!existsSync(directory)) return [];
  return readdirSync(directory)
    .filter((name) => workspaceExists(name, io.env))
    .sort();
}

/** Problems of the user profiles and of each workspace's, every file reported once. */
export function profileProblems(env: NodeJS.ProcessEnv, workspaces: Workspace[]): string[] {
  const seen = new Set<string>();
  const collect = (profiles: Layered<Source>) =>
    profiles.problems
      .map((problem) => `${problem.path ?? `built-in ${problem.name}`}: ${problem.message}`)
      .filter((text) => !seen.has(text) && seen.add(text));
  return [
    ...collect(definitions(env).profiles()),
    ...workspaces.flatMap((workspace) => collect(definitions(env, workspace).profiles())),
  ];
}

/** The obsolete keys of the user profiles and of each workspace's. */
export function profileObsolete(env: NodeJS.ProcessEnv, workspaces: Workspace[]): string[] {
  const userFolder = rucherPaths(env).config;
  return [
    ...new Set([
      ...obsoleteProfileWarnings(userFolder),
      ...workspaces.flatMap((workspace) => obsoleteProfileWarnings(userFolder, workspace)),
    ]),
  ];
}

/** Loads every workspace (or the one given) and reports the problems found in them. */
export function checkDefinitions(
  io: Io,
  options: { workspace?: string | undefined },
  label: string,
  problems: (env: NodeJS.ProcessEnv, workspaces: Workspace[]) => string[],
  warnings: (env: NodeJS.ProcessEnv, workspaces: Workspace[]) => string[] = () => [],
): number {
  const errors: string[] = [];
  const workspaces: Workspace[] = [];
  for (const name of workspaceNames(io, options.workspace)) {
    try {
      workspaces.push(loadWorkspace(name, io.env));
    } catch (error) {
      if (!(error instanceof RucherError)) throw error;
      errors.push(error.message);
    }
  }
  errors.push(...problems(io.env, workspaces));
  for (const warning of warnings(io.env, workspaces)) io.stderr(`warning: ${warning}\n`);
  for (const error of errors) io.stderr(`error: ${error}\n`);
  if (errors.length) return 1;
  io.stdout(`${label} ok\n`);
  return 0;
}

export function profilesCheck(io: Io, options: ProfilesOptions = {}): number {
  return checkDefinitions(io, options, 'profiles', profileProblems, profileObsolete);
}
