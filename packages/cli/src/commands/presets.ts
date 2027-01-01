import {
  definitions,
  type LayerProblem,
  type PresetRegistry,
  presetText,
  presetValues,
  type Workspace,
} from '@rucher/core';
import { paint } from '../color.ts';
import type { Io } from '../io.ts';
import { carnetErrors, checkDefinitions, currentWorkspace } from './profiles.ts';

export interface PresetsOptions {
  workspace?: string | undefined;
  json?: boolean | undefined;
}

export function presetsList(io: Io, options: PresetsOptions = {}): number {
  return carnetErrors(io, () => {
    const colors = paint(io);
    const presets = definitions(io.env, currentWorkspace(io, options.workspace)).presets();
    const rows = [...presets.top.values()].map((definition) => {
      const resolved = presets.resolved.get(definition.name);
      const warned = (about: 'command' | 'text') =>
        presets.warnings.some(
          (warning) => warning.name === definition.name && warning.about === about,
        );
      return {
        name: definition.name,
        layer: resolved?.layer ?? definition.layer,
        extends: resolved ? (resolved.chain[0]?.extends ?? null) : (definition.extends ?? null),
        path: resolved ? (resolved.path ?? null) : (definition.path ?? null),
        kind: resolved?.value.kind ?? null,
        valid: resolved !== undefined,
        problems: presets.problems.some((problem) => problem.name === definition.name),
        shared: warned('command'),
        replaces: warned('text'),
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
        ? colors.yellow('  invalid, see rucher presets check')
        : row.problems
          ? colors.yellow('  a definition above is invalid, see rucher presets check')
          : [
              row.shared ? 'a command has this name too' : '',
              row.replaces ? 'replaces the built-in text' : '',
            ]
              .filter(Boolean)
              .map((said) => colors.yellow(`  ${said}, see rucher presets check`))
              .join('');
      io.stdout(
        `${row.name.padEnd(width)}  ${colors.dim(row.layer.padEnd(layerWidth))}  [${row.kind ?? '?'}]${base}${note}\n`,
      );
    }
    return 0;
  });
}

export function presetsShow(io: Io, name: string, options: PresetsOptions = {}): number {
  return carnetErrors(io, () => {
    const colors = paint(io);
    const workspace = currentWorkspace(io, options.workspace);
    const found = definitions(io.env, workspace);
    const presets = found.presets();
    const resolved = presets.resolved.get(name);
    const problems = presets.problems.filter((problem) => problem.name === name);
    if (!resolved) {
      const texts = problems.map(
        (problem) =>
          `error: preset ${name} (${problem.path ?? problem.layer}): ${problem.message}\n`,
      );
      io.stderr(texts.join('') || `error: no preset named ${name}: see rucher presets list\n`);
      return 1;
    }
    for (const problem of problems) {
      io.stderr(`warning: ${problem.path ?? problem.layer} is ignored: ${problem.message}\n`);
    }
    for (const warning of presets.warnings.filter((candidate) => candidate.name === name)) {
      io.stderr(`warning: ${warning.message}\n`);
    }
    const values = presetValues(resolved);
    const link = (definition: (typeof resolved.chain)[number]) => ({
      name: definition.name,
      layer: definition.layer,
      path: definition.path ?? null,
    });
    if (options.json) {
      io.stdout(
        `${JSON.stringify(
          {
            name,
            layer: resolved.layer,
            path: resolved.path ?? null,
            chain: resolved.chain.map(link),
            ...resolved.value,
            text: presetText(resolved),
            sources: Object.fromEntries(values.map(({ key, source }) => [key, link(source)])),
          },
          null,
          2,
        )}\n`,
      );
      return 0;
    }
    const label = (definition: (typeof resolved.chain)[number]) =>
      `${definition.name} (${definition.layer})`;
    const lines = [
      colors.bold(`preset ${name}`),
      colors.dim(`  ${resolved.chain.map(label).join(' → ')}`),
    ];
    if (resolved.path) lines.push(colors.dim(`  ${resolved.path}`));
    for (const { key, value, source } of values) {
      if (key !== 'text') lines.push(`  ${key} = ${value}  ${colors.dim(label(source))}`);
    }
    const kind = resolved.value.kind!;
    if (!resolved.value.mode) {
      const mode = found.kinds().resolved.get(kind)?.value.mode;
      lines.push(`  mode = ${mode}  ${colors.dim(`kind ${kind}`)}`);
    }
    const text = values.find(({ key }) => key === 'text');
    if (text) {
      lines.push('', `${colors.bold('text')}  ${colors.dim(label(text.source))}`, text.value);
    }
    io.stdout(`${lines.join('\n')}\n`);
    return 0;
  });
}

function registriesOf(env: NodeJS.ProcessEnv, workspaces: Workspace[]): PresetRegistry[] {
  return [
    definitions(env).presets(),
    ...workspaces.map((workspace) => definitions(env, workspace).presets()),
  ];
}

function texts(problems: LayerProblem[]): string[] {
  return [
    ...new Set(
      problems.map(
        (problem) => `${problem.path ?? `built-in ${problem.name}`}: ${problem.message}`,
      ),
    ),
  ];
}

/** Problems of the user presets and of each workspace's, every file reported once. */
export function presetProblems(env: NodeJS.ProcessEnv, workspaces: Workspace[]): string[] {
  return texts(registriesOf(env, workspaces).flatMap((presets) => presets.problems));
}

function presetWarnings(env: NodeJS.ProcessEnv, workspaces: Workspace[]): string[] {
  const registries = registriesOf(env, workspaces);
  const named = registries.some((presets) =>
    [...presets.resolved.values()].some((preset) => preset.value.run?.model),
  );
  return [
    ...texts(registries.flatMap((presets) => presets.warnings)),
    ...(named
      ? ["model names are not checked here: the account's model list is only read at launch"]
      : []),
  ];
}

export function presetsCheck(io: Io, options: PresetsOptions = {}): number {
  return checkDefinitions(io, options, 'presets', presetProblems, presetWarnings);
}
