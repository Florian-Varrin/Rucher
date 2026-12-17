import { type KindRegistry, kindSnapshot, loadKinds } from '@rucher/config';
import { rucherPaths } from '@rucher/system';
import { type Workspace } from '@rucher/core';
import type { KindFields } from '@rucher/protocol';
import { paint } from '../color.ts';
import type { Io } from '../io.ts';
import { carnetErrors, checkDefinitions, currentWorkspace } from './profiles.ts';

export interface KindsOptions {
  workspace?: string | undefined;
  json?: boolean | undefined;
}

function valueText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return `[${value.join(', ')}]`;
  return JSON.stringify(value).replaceAll('"', '').replaceAll(':', ': ');
}

export function kindsList(io: Io, options: KindsOptions = {}): number {
  return carnetErrors(io, () => {
    const colors = paint(io);
    const kinds = loadKinds(rucherPaths(io.env).config, currentWorkspace(io, options.workspace));
    const rows = [...kinds.top.values()].map((definition) => {
      const resolved = kinds.resolved.get(definition.name);
      return {
        name: definition.name,
        layer: resolved?.layer ?? definition.layer,
        extends: resolved ? (resolved.chain[0]?.extends ?? null) : (definition.extends ?? null),
        path: resolved ? (resolved.path ?? null) : (definition.path ?? null),
        abbr: resolved?.value.abbr ?? null,
        valid: resolved !== undefined,
        problems: kinds.problems.some((problem) => problem.name === definition.name),
      };
    });
    if (options.json) {
      io.stdout(`${JSON.stringify(rows, null, 2)}\n`);
      return 0;
    }
    const width = Math.max(...rows.map((row) => row.name.length));
    const layerWidth = Math.max(...rows.map((row) => row.layer.length));
    for (const row of rows) {
      const base = row.extends ? colors.dim(` extends ${row.extends}`) : '';
      const note = !row.valid
        ? colors.yellow('  invalid, see rucher kinds check')
        : row.problems
          ? colors.yellow('  a definition above is invalid, see rucher kinds check')
          : '';
      io.stdout(
        `${row.name.padEnd(width)}  ${colors.dim(row.layer.padEnd(layerWidth))}  [${row.abbr ?? '?'}]${base}${note}\n`,
      );
    }
    return 0;
  });
}

const FIELDS: readonly (keyof KindFields)[] = [
  'abbr',
  'mode',
  'access',
  'target',
  'produces',
  'supervisor',
  'then',
];

export function kindsShow(io: Io, name: string, options: KindsOptions = {}): number {
  return carnetErrors(io, () => {
    const colors = paint(io);
    const kinds = loadKinds(rucherPaths(io.env).config, currentWorkspace(io, options.workspace));
    const resolved = kinds.resolved.get(name);
    if (!resolved) {
      const problem = kinds.problems.find((candidate) => candidate.name === name);
      io.stderr(
        problem
          ? `error: kind ${name} (${problem.path ?? problem.layer}): ${problem.message}\n`
          : `error: no kind named ${name}: see rucher kinds list\n`,
      );
      return 1;
    }
    const snapshot = kindSnapshot(resolved);
    const setBy = (key: keyof KindFields) =>
      resolved.chain.find((definition) => definition.value?.[key] !== undefined);
    const contractBy = resolved.chain.find((definition) => definition.body);
    if (options.json) {
      io.stdout(
        `${JSON.stringify(
          {
            ...snapshot,
            path: resolved.path ?? null,
            chain: resolved.chain.map((definition) => ({
              name: definition.name,
              layer: definition.layer,
              path: definition.path ?? null,
            })),
            sources: Object.fromEntries(
              [...FIELDS, 'contract' as const].map((key) => [
                key,
                (key === 'contract' ? contractBy : setBy(key))?.name ?? null,
              ]),
            ),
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
    const lines = [colors.bold(`kind ${name}`), colors.dim(`  ${chain}`)];
    if (resolved.path) lines.push(colors.dim(`  ${resolved.path}`));
    const origin = (definition: (typeof resolved.chain)[number] | undefined) =>
      definition && definition !== resolved.chain[0] ? `  ${colors.dim(definition.name)}` : '';
    for (const key of FIELDS) {
      const value = key === 'access' || key === 'target' ? snapshot[key] : resolved.value[key];
      if (value === undefined) continue;
      lines.push(`  ${key} = ${valueText(value)}${origin(setBy(key))}`);
    }
    if (snapshot.root) lines.push(`  root = ${snapshot.root}`);
    lines.push('', `${colors.bold('contract')}${origin(contractBy)}`, snapshot.contract);
    io.stdout(`${lines.join('\n')}\n`);
    return 0;
  });
}

/** Problems of the user kinds and of each workspace's, every file reported once. */
export function kindProblems(env: NodeJS.ProcessEnv, workspaces: Workspace[]): string[] {
  const seen = new Set<string>();
  const collect = (kinds: KindRegistry) =>
    kinds.problems
      .map((problem) => `${problem.path ?? `built-in ${problem.name}`}: ${problem.message}`)
      .filter((text) => !seen.has(text) && seen.add(text));
  return [
    ...collect(loadKinds(rucherPaths(env).config)),
    ...workspaces.flatMap((workspace) => collect(loadKinds(rucherPaths(env).config, workspace))),
  ];
}

export function kindsCheck(io: Io, options: KindsOptions = {}): number {
  return checkDefinitions(io, options, 'kinds', kindProblems);
}
