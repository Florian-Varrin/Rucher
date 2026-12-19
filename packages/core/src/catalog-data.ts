import {
  type KindFields,
  type KindsListResultSchema,
  type KindsShowResultSchema,
  type WorkflowsListResultSchema,
  type WorkflowsShowResultSchema,
} from '@rucher/protocol';
import {
  type KindRegistry,
  kindSnapshot,
  requireKind,
  requireWorkflow,
  type Resolved,
  type WorkflowRegistry,
  workflowSnapshot,
} from '@rucher/config';
import type * as z from 'zod/v4';

// The kinds and workflows a workspace resolves, as the protocol's reads return them.

type Registry = KindRegistry | WorkflowRegistry;

function definitionRow(registry: Registry, name: string) {
  const definition = registry.top.get(name)!;
  const resolved = registry.resolved.get(name);
  return {
    name,
    layer: resolved?.layer ?? definition.layer,
    extends: resolved ? (resolved.chain[0]?.extends ?? null) : (definition.extends ?? null),
    path: resolved ? (resolved.path ?? null) : (definition.path ?? null),
    valid: resolved !== undefined,
  };
}

function fileOf(resolved: Resolved<unknown>) {
  const own = resolved.chain[0]!;
  if (own.layer === 'built-in') return null;
  return {
    extends: own.extends ?? null,
    fields: { ...(own.value as Record<string, unknown>) },
    body: own.body,
  };
}

function chainOf(resolved: Resolved<unknown>) {
  return resolved.chain.map((definition) => ({
    name: definition.name,
    layer: definition.layer,
    path: definition.path ?? null,
  }));
}

export function kindsListData(kinds: KindRegistry): z.infer<typeof KindsListResultSchema> {
  return {
    kinds: [...kinds.top.keys()].map((name) => {
      const resolved = kinds.resolved.get(name);
      const snapshot = resolved && kindSnapshot(resolved);
      return {
        ...definitionRow(kinds, name),
        abbr: snapshot?.abbr ?? null,
        mode: snapshot?.mode ?? null,
        access: snapshot?.access ?? null,
        problems: kinds.problems.some((problem) => problem.name === name),
      };
    }),
  };
}

const KIND_FIELDS = [
  'abbr',
  'mode',
  'access',
  'target',
  'produces',
  'supervisor',
  'then',
] as const satisfies readonly (keyof KindFields)[];

export function kindsShowData(
  kinds: KindRegistry,
  name: string,
): z.infer<typeof KindsShowResultSchema> {
  const kind = requireKind(kinds, name);
  const resolved = kinds.resolved.get(name)!;
  const setBy = (key: keyof KindFields) =>
    resolved.chain.find((definition) => definition.value?.[key] !== undefined)?.name ?? null;
  const sources = Object.fromEntries(KIND_FIELDS.map((key) => [key, setBy(key)])) as Record<
    (typeof KIND_FIELDS)[number],
    string | null
  >;
  return {
    kind,
    path: resolved.path ?? null,
    chain: chainOf(resolved),
    sources: {
      ...sources,
      contract: resolved.chain.find((definition) => definition.body)?.name ?? null,
    },
    file: fileOf(resolved),
  };
}

export function workflowsListData(
  workflows: WorkflowRegistry,
): z.infer<typeof WorkflowsListResultSchema> {
  return {
    workflows: [...workflows.top.keys()].map((name) => {
      const resolved = workflows.resolved.get(name);
      return {
        ...definitionRow(workflows, name),
        steps: resolved ? workflowSnapshot(resolved).steps.map((step) => step.kind) : null,
      };
    }),
  };
}

export function workflowsShowData(
  workflows: WorkflowRegistry,
  name: string,
): z.infer<typeof WorkflowsShowResultSchema> {
  const workflow = requireWorkflow(workflows, name);
  const resolved = workflows.resolved.get(name)!;
  return {
    workflow,
    path: resolved.path ?? null,
    chain: chainOf(resolved),
    file: fileOf(resolved),
  };
}
