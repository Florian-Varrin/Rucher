import {
  parseThen,
  RucherError,
  type WorkflowDefinition,
  WorkflowDefinitionSchema,
  type WorkflowFields,
  WorkflowFieldsSchema,
  WorkflowStepSchema,
  type WorkflowStep,
  type WorkflowDraftDefinition,
} from '@rucher/protocol';
import { parseFrontmatter } from './frontmatter.ts';
import { kindDirectories, type KindRegistry } from './kind-registry.ts';
import {
  type DefinitionOwner,
  definitionDirectories,
  type DraftFile,
  type Layered,
  loadLayered,
  type Resolved,
} from './layers.ts';
import { BUILT_IN_WORKFLOWS } from './generated/workflows.ts';

export const WORKFLOWS_DIRECTORY = 'workflows';

export interface BuiltInWorkflow {
  name: string;
  /** The whole file, frontmatter included. */
  source: string;
}

export type WorkflowRegistry = Layered<WorkflowFields>;

function workflowFields(meta: Record<string, unknown>): WorkflowFields {
  const parsed = WorkflowFieldsSchema.safeParse(meta);
  if (parsed.success) return parsed.data;
  throw new Error(
    parsed.error.issues
      .map((issue) => (issue.path.length ? `${issue.path.join('.')}: ` : '') + issue.message)
      .join('; '),
  );
}

// A step keeps the fields that parse, so the steps after it keep their place.
function workflowFieldsPartial(meta: Record<string, unknown>): WorkflowFields {
  if (!Array.isArray(meta.steps)) return {};
  const steps = meta.steps.map((step: unknown) => {
    const fields: Record<string, unknown> = {};
    if (step === null || typeof step !== 'object') return fields;
    for (const [key, schema] of Object.entries(WorkflowStepSchema.shape)) {
      const value = (step as Record<string, unknown>)[key];
      if (value === undefined) continue;
      const parsed = schema.safeParse(value);
      if (parsed.success) fields[key] = parsed.data;
    }
    return fields;
  });
  return steps.length ? { steps } : {};
}

function builtIns(): { name: string; value: WorkflowFields; body: string }[] {
  return BUILT_IN_WORKFLOWS.map((workflow) => {
    const { meta, body } = parseFrontmatter(workflow.source);
    const { name: _name, ...rest } = meta;
    return { name: workflow.name, value: workflowFields(rest), body: body.trim() };
  });
}

function samePair(left: WorkflowStep['run'], right: WorkflowStep['run']): boolean {
  return (
    (left?.harness ?? null) === (right?.harness ?? null) &&
    (left?.model ?? null) === (right?.model ?? null)
  );
}

type StepFields = NonNullable<WorkflowFields['steps']>[number];

// A step that changes the kind replaces the one below whole: its via, then, run and loop belong to that kind.
function mergeSteps(
  base: readonly StepFields[] | undefined,
  child: readonly StepFields[] | undefined,
): StepFields[] | undefined {
  if (!base || !child) return child ? [...child] : base && [...base];
  const merged = base.map((step, index) => {
    const own = child[index];
    if (!own) return step;
    return own.kind === undefined || own.kind === step.kind ? { ...step, ...own } : own;
  });
  return [...merged, ...child.slice(base.length)];
}

function stepProblems(steps: readonly WorkflowStep[], kinds: KindRegistry): string[] {
  const problems: string[] = [];
  // The step whose agent a promotion continues: its run is the agent's.
  let origin = 0;
  steps.forEach((step, index) => {
    const label = `step ${index + 1} (${step.kind})`;
    const kind = kinds.resolved.get(step.kind);
    if (!kind) {
      problems.push(`${label}: no valid kind named ${step.kind}`);
      return;
    }
    const kindThen = kind.value.then;
    const previous = index > 0 ? steps[index - 1] : undefined;
    if (!previous) {
      if (step.via) problems.push(`${label}: the first step starts the run, it takes no via`);
      if (step.loop) problems.push(`${label}: the first step has no step before it to loop with`);
    } else if (!step.via) {
      problems.push(`${label}: via promote or via spawn`);
    } else if (step.via === 'promote') {
      const before = kinds.resolved.get(previous.kind)?.value.then;
      if (before && !before.includes(`promote ${step.kind}`)) {
        problems.push(
          `${label}: via promote needs promote ${step.kind} in ${previous.kind}'s then`,
        );
      }
      if (step.run && !samePair(step.run, steps[origin]?.run)) {
        problems.push(`${label}: via promote keeps the agent's harness and model, so no other run`);
      }
      if (step.mode === 'fork') {
        problems.push(`${label}: mode fork needs via spawn, since a promotion keeps its agent`);
      }
    } else {
      origin = index;
    }
    if (step.then) {
      if (kindThen && !kindThen.includes(step.then)) {
        problems.push(`${label}: then ${step.then} is not in ${step.kind}'s then`);
      }
      const next = steps[index + 1];
      const parsed = parseThen(step.then);
      if (next && (parsed?.primitive !== next.via || parsed?.kind !== next.kind)) {
        problems.push(`${label}: then ${step.then} leads elsewhere than the next step`);
      }
    }
    if (step.loop) {
      if (kindThen && !kindThen.includes(step.loop.back)) {
        problems.push(`${label}: loop back ${step.loop.back} is not in ${step.kind}'s then`);
      }
      if (step.via !== 'spawn') {
        problems.push(`${label}: loop needs via spawn, a new agent looping with the one before`);
      }
      const produces = kind.value.produces;
      if (
        parseThen(step.loop.back)?.primitive !== 'resume source' ||
        !Array.isArray(produces) ||
        !produces.includes('findings')
      ) {
        problems.push(
          `${label}: loop back resume source on a kind that hands in findings: each round sends findings back`,
        );
      }
      const exhausted = step.loop.exhausted;
      if (exhausted && kindThen && !kindThen.includes(exhausted)) {
        problems.push(`${label}: loop exhausted ${exhausted} is not in ${step.kind}'s then`);
      }
      if (exhausted && parseThen(exhausted)?.primitive === 'resume source') {
        problems.push(`${label}: loop exhausted resume source would send back past the rounds`);
      }
    }
  });
  return problems;
}

/**
 * Built-in, user then workspace workflows, checked against the kinds they chain.
 * `draftKinds`: the kinds were loaded with a draft, so this load is not cached either.
 */
export function loadWorkflows(
  kinds: KindRegistry,
  userFolder: string,
  workspace?: DefinitionOwner | null,
  { draft, draftKinds = false }: { draft?: DraftFile | undefined; draftKinds?: boolean } = {},
): WorkflowRegistry {
  return loadLayered<WorkflowFields>({
    builtIns: builtIns(),
    directories: definitionDirectories(WORKFLOWS_DIRECTORY, userFolder, workspace),
    parse: (meta) => workflowFields(meta),
    parsePartial: workflowFieldsPartial,
    merge: (base, child) => {
      const steps = mergeSteps(base.steps, child.steps);
      return steps ? { steps } : {};
    },
    reads: kindDirectories(userFolder, workspace).map(({ path }) => path),
    draft,
    uncached: draftKinds,
    check: (fields, name) => {
      if (!fields.steps) return ['steps is required'];
      const clash = kinds.top.has(name) ? [`a kind is named ${name} too`] : [];
      const kindless = fields.steps.flatMap((step, index) =>
        step.kind === undefined ? [`step ${index + 1}: kind is required`] : [],
      );
      if (kindless.length) return [...clash, ...kindless];
      return [...clash, ...stepProblems(fields.steps as WorkflowStep[], kinds)];
    },
  });
}

export function workflowSnapshot(resolved: Resolved<WorkflowFields>): WorkflowDefinition {
  return WorkflowDefinitionSchema.parse({
    name: resolved.name,
    layer: resolved.layer,
    steps: resolved.value.steps,
    notes: resolved.chain.find((definition) => definition.body)?.body ?? '',
  });
}

/** What a definition holds once merged with its bases, its steps as far as they are set. */
export function workflowMerged(resolved: Resolved<WorkflowFields>): WorkflowDraftDefinition {
  return {
    name: resolved.name,
    layer: resolved.layer,
    steps: resolved.value.steps ?? [],
    notes: resolved.chain.find((definition) => definition.body)?.body ?? '',
  };
}

export function findWorkflow(
  workflows: WorkflowRegistry,
  name: string,
): WorkflowDefinition | undefined {
  const resolved = workflows.resolved.get(name);
  if (resolved) return workflowSnapshot(resolved);
  const problem = workflows.problems.find((candidate) => candidate.name === name);
  if (problem) {
    throw new RucherError(
      'INVALID_WORKFLOW',
      `workflow ${name} (${problem.path ?? problem.layer}): ${problem.message}`,
    );
  }
  return undefined;
}

export function requireWorkflow(workflows: WorkflowRegistry, name: string): WorkflowDefinition {
  const found = findWorkflow(workflows, name);
  if (found) return found;
  throw new RucherError(
    'INVALID_WORKFLOW',
    `No workflow named ${name}: ${[...workflows.resolved.keys()].join(', ')}`,
  );
}
