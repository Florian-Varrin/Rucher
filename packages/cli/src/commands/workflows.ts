import { stepTransition } from '@rucher/protocol';
import { definitions, type WorkflowRegistry, workflowSnapshot, type Workspace } from '@rucher/core';
import { paint } from '../color.ts';
import type { Io } from '../io.ts';
import { carnetErrors, checkDefinitions, currentWorkspace } from './profiles.ts';

export interface WorkflowsOptions {
  workspace?: string | undefined;
  json?: boolean | undefined;
}

function registry(env: NodeJS.ProcessEnv, workspace?: Workspace | null): WorkflowRegistry {
  return definitions(env, workspace).workflows();
}

export function workflowsList(io: Io, options: WorkflowsOptions = {}): number {
  return carnetErrors(io, () => {
    const colors = paint(io);
    const workflows = registry(io.env, currentWorkspace(io, options.workspace));
    const rows = [...workflows.top.values()].map((definition) => {
      const resolved = workflows.resolved.get(definition.name);
      return {
        name: definition.name,
        layer: resolved?.layer ?? definition.layer,
        extends: resolved ? (resolved.chain[0]?.extends ?? null) : (definition.extends ?? null),
        path: resolved ? (resolved.path ?? null) : (definition.path ?? null),
        steps: resolved?.value.steps?.map((step) => step.kind) ?? null,
        valid: resolved !== undefined,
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
      const steps = row.steps
        ? row.steps.join(' → ')
        : colors.yellow('invalid, see rucher workflows check');
      io.stdout(
        `${row.name.padEnd(width)}  ${colors.dim(row.layer.padEnd(layerWidth))}  ${steps}${base}\n`,
      );
    }
    return 0;
  });
}

export function workflowsShow(io: Io, name: string, options: WorkflowsOptions = {}): number {
  return carnetErrors(io, () => {
    const colors = paint(io);
    const workflows = registry(io.env, currentWorkspace(io, options.workspace));
    const resolved = workflows.resolved.get(name);
    if (!resolved) {
      const problem = workflows.problems.find((candidate) => candidate.name === name);
      io.stderr(
        problem
          ? `error: workflow ${name} (${problem.path ?? problem.layer}): ${problem.message}\n`
          : `error: no workflow named ${name}: see rucher workflows list\n`,
      );
      return 1;
    }
    const snapshot = workflowSnapshot(resolved);
    if (options.json) {
      io.stdout(`${JSON.stringify({ ...snapshot, path: resolved.path ?? null }, null, 2)}\n`);
      return 0;
    }
    const chain = resolved.chain
      .map((definition) => `${definition.name} (${definition.layer})`)
      .join(' → ');
    const lines = [colors.bold(`workflow ${name}`), colors.dim(`  ${chain}`)];
    if (resolved.path) lines.push(colors.dim(`  ${resolved.path}`));
    snapshot.steps.forEach((step, index) => {
      const via = step.via ? ` via ${step.via}` : '';
      const pair = step.run
        ? [
            [step.run.harness, step.run.model].filter(Boolean).join('/'),
            step.run.effort && `effort ${step.run.effort}`,
          ]
        : [];
      const run = step.run ? ` run ${pair.filter(Boolean).join(' ')}` : '';
      const loop = step.loop
        ? ` loop ${step.loop.back}${step.loop.rounds === undefined ? '' : ` × ${step.loop.rounds}`}${step.loop.exhausted ? `, exhausted ${step.loop.exhausted}` : ''}`
        : '';
      const then = stepTransition(snapshot.steps, index);
      lines.push(
        `  ${index + 1}. ${step.kind}${via}${run}${loop}${then ? colors.dim(` → ${then}`) : ''}`,
      );
    });
    if (snapshot.notes) lines.push('', snapshot.notes);
    io.stdout(`${lines.join('\n')}\n`);
    return 0;
  });
}

/** Problems of the user workflows and of each workspace's, every file reported once. */
export function workflowProblems(env: NodeJS.ProcessEnv, workspaces: Workspace[]): string[] {
  const seen = new Set<string>();
  const collect = (workflows: WorkflowRegistry) =>
    workflows.problems
      .map((problem) => `${problem.path ?? `built-in ${problem.name}`}: ${problem.message}`)
      .filter((text) => !seen.has(text) && seen.add(text));
  return [
    ...collect(registry(env, null)),
    ...workspaces.flatMap((workspace) => collect(registry(env, workspace))),
  ];
}

export function workflowsCheck(io: Io, options: WorkflowsOptions = {}): number {
  return checkDefinitions(io, options, 'workflows', workflowProblems);
}
