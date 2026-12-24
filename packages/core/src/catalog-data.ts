import {
  KIND_DEFAULTS,
  type KindFields,
  type KindsListResultSchema,
  type KindsShowResultSchema,
  type PresetsListResultSchema,
  type WorkflowsListResultSchema,
  type WorkflowsShowResultSchema,
  WORKFLOW_STEP_DEFAULTS,
} from '@rucher/protocol';
import {
  type KindRegistry,
  kindSnapshot,
  type PresetRegistry,
  presetText,
  requireKind,
  requireWorkflow,
  type Resolved,
  type WorkflowRegistry,
  workflowSnapshot,
} from '@rucher/config';
import { readFile } from '@rucher/system';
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

function fileOf(own: {
  layer: string;
  extends?: string | undefined;
  value?: unknown;
  body: string;
}) {
  if (own.layer === 'built-in' || own.value === undefined) return null;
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

function rawOf(path: string | null | undefined): string | null {
  if (!path) return null;
  try {
    return readFile(path);
  } catch {
    return null;
  }
}

export function presetsListData(registry: PresetRegistry): z.infer<typeof PresetsListResultSchema> {
  const refused = new Set(registry.problems.map((problem) => problem.name));
  const problem = (found: PresetRegistry['problems'][number]) => ({
    ...(found.name ? { name: found.name } : {}),
    layer: found.layer,
    path: found.path ?? null,
    message: found.message,
  });
  return {
    presets: [...registry.top.keys()].sort().map((name) => {
      const resolved = registry.resolved.get(name);
      const definition = registry.top.get(name)!;
      return {
        name,
        layer: resolved?.layer ?? definition.layer,
        path: (resolved ? resolved.path : definition.path) ?? null,
        valid: !!resolved && !refused.has(name),
        kind: resolved?.value.kind ?? null,
        mode: resolved?.value.mode ?? null,
        run: typeof resolved?.value.run === 'object' ? resolved.value.run : null,
        text: resolved ? presetText(resolved) : '',
      };
    }),
    problems: registry.problems.map(problem),
    warnings: registry.warnings.map(problem),
  };
}

export function kindsListData(kinds: KindRegistry): z.infer<typeof KindsListResultSchema> {
  return {
    defaults: structuredClone(KIND_DEFAULTS),
    kinds: [...kinds.top.keys()].map((name) => {
      const resolved = kinds.resolved.get(name);
      const snapshot = resolved && kindSnapshot(resolved);
      return {
        ...definitionRow(kinds, name),
        abbr: snapshot?.abbr ?? null,
        mode: snapshot?.mode ?? null,
        access: snapshot?.access ?? null,
        target: snapshot?.target ?? null,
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

const KIND_SOURCE_KEYS = [...KIND_FIELDS, 'contract'] as const;

function emptySources(): Record<(typeof KIND_SOURCE_KEYS)[number], string | null> {
  return Object.fromEntries(KIND_SOURCE_KEYS.map((key) => [key, null])) as Record<
    (typeof KIND_SOURCE_KEYS)[number],
    string | null
  >;
}

/** The definition of the chain each field comes from; null when none sets it. */
export function kindSources(
  resolved: Resolved<KindFields>,
): Record<(typeof KIND_SOURCE_KEYS)[number], string | null> {
  const setBy = (key: keyof KindFields) =>
    resolved.chain.find((definition) => definition.value?.[key] !== undefined)?.name ?? null;
  return {
    ...(Object.fromEntries(KIND_FIELDS.map((key) => [key, setBy(key)])) as Record<
      (typeof KIND_FIELDS)[number],
      string | null
    >),
    contract: resolved.chain.find((definition) => definition.body)?.name ?? null,
  };
}

export function kindsShowData(
  kinds: KindRegistry,
  name: string,
): z.infer<typeof KindsShowResultSchema> {
  const resolved = kinds.resolved.get(name);
  if (!resolved) {
    const top = kinds.top.get(name);
    if (!top) requireKind(kinds, name);
    return {
      kind: null,
      path: top?.path ?? null,
      chain: top ? [{ name: top.name, layer: top.layer, path: top.path ?? null }] : [],
      sources: emptySources(),
      file: top ? fileOf(top) : null,
      raw: rawOf(top?.path),
      valid: false,
    };
  }
  const kind = requireKind(kinds, name);
  return {
    kind,
    path: resolved.path ?? null,
    chain: chainOf(resolved),
    sources: kindSources(resolved),
    file: fileOf(resolved.chain[0]!),
    raw: rawOf(resolved.path),
    valid: true,
  };
}

export function workflowsListData(
  workflows: WorkflowRegistry,
): z.infer<typeof WorkflowsListResultSchema> {
  return {
    defaults: structuredClone(WORKFLOW_STEP_DEFAULTS),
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
  const resolved = workflows.resolved.get(name);
  if (!resolved) {
    const top = workflows.top.get(name);
    if (!top) requireWorkflow(workflows, name);
    return {
      workflow: null,
      path: top?.path ?? null,
      chain: top ? [{ name: top.name, layer: top.layer, path: top.path ?? null }] : [],
      file: top ? fileOf(top) : null,
      raw: rawOf(top?.path),
      valid: false,
    };
  }
  const workflow = requireWorkflow(workflows, name);
  return {
    workflow,
    path: resolved.path ?? null,
    chain: chainOf(resolved),
    file: fileOf(resolved.chain[0]!),
    raw: rawOf(resolved.path),
    valid: true,
  };
}
