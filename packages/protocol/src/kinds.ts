import * as z from 'zod/v4';
import { type Gesture, GestureSchema } from './autonomy.ts';
import { LevelSchema } from './level.ts';
import { RunPairSchema } from './run.ts';
import { RucherError } from './rucher-error.ts';

export const DEFINITION_LAYERS = ['built-in', 'user', 'workspace'] as const;
export const DefinitionLayerSchema = z.enum(DEFINITION_LAYERS);
export type DefinitionLayer = z.infer<typeof DefinitionLayerSchema>;

export const DEFINITION_NAME = /^[a-z0-9][a-z0-9-]*$/;
const definitionName = z.string().regex(DEFINITION_NAME, 'lowercase letters, digits and dashes');

/** The word `isolated` and `changes` replaced: what to say to whoever still writes it. */
export function renamedWord(input: unknown, now: 'isolated' | 'changes'): string | undefined {
  return input === 'worktree' ? `"worktree" is now "${now}"` : undefined;
}

export const DELIVERABLES = ['report', 'questions', 'plan', 'findings', 'changes'] as const;
export const DeliverableSchema = z.enum(DELIVERABLES, {
  error: (issue) => renamedWord(issue.input, 'changes'),
});
export type Deliverable = z.infer<typeof DeliverableSchema>;

export const ACCESSES = ['read-only', 'isolated'] as const;
export const AccessSchema = z.enum(ACCESSES, {
  error: (issue) => renamedWord(issue.input, 'isolated'),
});
export type KindAccess = z.infer<typeof AccessSchema>;

export const AGENT_MODES = ['fork', 'cold'] as const;
export const AgentModeSchema = z.enum(AGENT_MODES);
export type AgentMode = z.infer<typeof AgentModeSchema>;

export const KIND_TARGETS = ['required', 'none'] as const;
export const KindTargetSchema = z.enum(KIND_TARGETS);

// The gestures a kind waits for; the other autonomy gestures belong to the session.
export const SUPERVISOR_GESTURES = [
  'read',
  'question',
  'plan',
  'apply',
  'triage',
] as const satisfies readonly Gesture[];
export const SupervisorGestureSchema = GestureSchema.extract(SUPERVISOR_GESTURES);
export type SupervisorGesture = z.infer<typeof SupervisorGestureSchema>;

// The deliverable each gesture needs.
export const GESTURE_DELIVERABLE: Readonly<Record<SupervisorGesture, Deliverable>> = {
  read: 'report',
  question: 'questions',
  plan: 'plan',
  apply: 'changes',
  triage: 'findings',
};

export const DELIVER_LEVELS = ['isolated', 'apply', 'commit', 'pr'] as const;
export type DeliverLevel = (typeof DELIVER_LEVELS)[number];
export const DELIVER_TARGETS = ['main', 'task', 'own'] as const;
export type DeliverTarget = (typeof DELIVER_TARGETS)[number];

/** How far an agent's changes go, and where they land. */
export interface Deliver {
  level: DeliverLevel;
  target: DeliverTarget;
  // On target own: the branch its work was cut from, the base of its PR.
  base?: string | undefined;
}

export const DeliverLevelSchema = z.enum(DELIVER_LEVELS, {
  error: (issue) => renamedWord(issue.input, 'isolated'),
});

export const ResolvedDeliverSchema = z.strictObject({
  level: DeliverLevelSchema,
  target: z.enum(DELIVER_TARGETS),
  base: z.string().optional(),
});

/** A level alone, or `{ level, target }`, as written. */
export const DeliverInputSchema = z.union(
  [
    DeliverLevelSchema,
    z.strictObject({ level: DeliverLevelSchema, target: z.enum(DELIVER_TARGETS).optional() }),
  ],
  {
    error: (issue) =>
      renamedWord((issue.input as { level?: unknown } | null)?.level ?? issue.input, 'isolated') ??
      'isolated, apply, commit or pr, alone or as { level, target: main, task or own }',
  },
);

/** The written form normalized; the target defaults to main. */
export const DeliverSchema = DeliverInputSchema.transform((value): Deliver =>
  typeof value === 'string'
    ? { level: value, target: 'main' }
    : { level: value.level, target: value.target ?? 'main' },
);
export type DeliverInput = z.input<typeof DeliverInputSchema>;

export const DEFAULT_DELIVER: Deliver = { level: 'apply', target: 'main' };

/** Why a level and a target do not go together; undefined when they do. */
export function deliverProblem(deliver: Deliver): string | undefined {
  if (deliver.level === 'pr' && deliver.target === 'main') {
    return 'level pr needs target task or own: nothing pushes the main branch';
  }
  if (deliver.level === 'apply' && deliver.target === 'own') {
    return 'level apply has no meaning on target own: its branch is never applied';
  }
  return undefined;
}

export function deliverText(deliver: Deliver): string {
  return `${deliver.level} on ${deliver.target}`;
}

export const THEN_PRIMITIVES = [
  'inject',
  'resume source',
  'apply',
  'promote',
  'spawn',
  'waves',
  'none',
] as const;
export type ThenPrimitive = (typeof THEN_PRIMITIVES)[number];

export interface ThenStep {
  primitive: ThenPrimitive;
  kind?: string;
  withAccepted?: boolean;
}

const THEN = /^(promote|spawn) ([a-z0-9][a-z0-9-]*)( with accepted)?$/;

/** `promote <kind>`, `spawn <kind> [with accepted]` or a bare primitive; undefined otherwise. */
export function parseThen(text: string): ThenStep | undefined {
  const match = THEN.exec(text);
  if (match) {
    const primitive = match[1] as 'promote' | 'spawn';
    if (primitive === 'promote' && match[3]) return undefined;
    return { primitive, kind: match[2]!, ...(match[3] ? { withAccepted: true } : {}) };
  }
  const bare = THEN_PRIMITIVES.find(
    (primitive) => primitive === text && primitive !== 'promote' && primitive !== 'spawn',
  );
  return bare ? { primitive: bare } : undefined;
}

export const ThenSchema = z.string().refine((text) => parseThen(text) !== undefined, {
  message:
    'one of inject, resume source, apply, promote <kind>, spawn <kind> [with accepted], waves, none',
});

function unique<T>(values: readonly T[]): boolean {
  return new Set(values).size === values.length;
}
const noRepeat = { message: 'a value is repeated' };

export const ProducesSchema = z.union([
  z.array(DeliverableSchema).min(1).refine(unique, noRepeat),
  z
    .object({
      declared: z.union([
        z.literal('all'),
        z.array(DeliverableSchema).min(1).refine(unique, noRepeat),
      ]),
    })
    .strict(),
]);
export type Produces = z.infer<typeof ProducesSchema>;

/** A kind's short tag, as a pattern body to embed. */
export const KIND_ABBR_PATTERN = '[a-z][a-z0-9]{1,3}';

/** A kind file's frontmatter without name and extends: every field may come from its base. */
export const KindFieldsSchema = z
  .object({
    abbr: z
      .string()
      .regex(new RegExp(`^${KIND_ABBR_PATTERN}$`), '2 to 4 lowercase letters or digits')
      .optional(),
    mode: AgentModeSchema.optional(),
    access: z
      .union([AccessSchema, z.array(AccessSchema).min(1).refine(unique, noRepeat)])
      .optional(),
    target: KindTargetSchema.optional(),
    produces: ProducesSchema.optional(),
    supervisor: z.array(SupervisorGestureSchema).refine(unique, noRepeat).optional(),
    then: z.array(ThenSchema).min(1).refine(unique, noRepeat).optional(),
    deliver: DeliverSchema.optional(),
    level: LevelSchema.optional(),
  })
  .strict();
export type KindFields = z.infer<typeof KindFieldsSchema>;

/** A resolved kind, as snapshotted on an agent. `supervisor` and `then` are absent when they follow a declared deliverable. */
export const KindDefinitionSchema = z.object({
  name: definitionName,
  layer: DefinitionLayerSchema,
  root: definitionName.optional(),
  abbr: z.string().min(1),
  mode: AgentModeSchema,
  access: z.array(AccessSchema).min(1),
  target: KindTargetSchema,
  produces: ProducesSchema,
  supervisor: z.array(SupervisorGestureSchema).optional(),
  then: z.array(ThenSchema).optional(),
  // Resolved at launch for an agent with an isolated space; absent otherwise.
  deliver: ResolvedDeliverSchema.optional(),
  level: LevelSchema.optional(),
  contract: z.string(),
});
export type KindDefinition = z.infer<typeof KindDefinitionSchema>;

/** A kind merged with its bases but not yet valid: the required fields it does not set are absent. */
export const KindDraftDefinitionSchema = KindDefinitionSchema.partial({
  abbr: true,
  mode: true,
  access: true,
  produces: true,
});
export type KindDraftDefinition = z.infer<typeof KindDraftDefinitionSchema>;

export const WORKFLOW_VIAS = ['promote', 'spawn'] as const;

// The value an editor starts a field from; only target and deliver are also what a definition
// resolves to.
export const KindDefaultsSchema = z.object({
  abbr: z.string(),
  mode: AgentModeSchema,
  access: z.array(AccessSchema),
  target: KindTargetSchema,
  produces: ProducesSchema,
  supervisor: z.array(SupervisorGestureSchema),
  then: z.array(z.string()),
  deliver: ResolvedDeliverSchema,
});

export const WorkflowDefaultsSchema = z.object({
  via: z.enum(WORKFLOW_VIAS),
  // What a step's loop starts as once the step has one.
  loop: z.object({ back: ThenSchema }),
});

/**
 * The value an editor starts a kind field from. Config requires most fields: only `target` and
 * `deliver` are resolved defaults.
 */
export const KIND_DEFAULTS: z.infer<typeof KindDefaultsSchema> = {
  abbr: '',
  mode: 'fork',
  access: ['read-only'],
  target: 'none',
  produces: ['report'],
  supervisor: [],
  then: [],
  deliver: DEFAULT_DELIVER,
};

/**
 * The value an editor starts a workflow step field from, and the loop a step starts with once it has
 * one; config requires `via` on every step after the first.
 */
export const WORKFLOW_STEP_DEFAULTS: z.infer<typeof WorkflowDefaultsSchema> = {
  via: 'spawn',
  loop: { back: 'resume source' },
};

export const WorkflowStepSchema = z
  .object({
    kind: definitionName,
    via: z.enum(WORKFLOW_VIAS).optional(),
    then: ThenSchema.optional(),
    run: RunPairSchema.optional(),
    mode: AgentModeSchema.optional(),
    loop: z
      .object({
        back: ThenSchema,
        rounds: z.number().int().positive().optional(),
        // Taken only when the rounds are spent with findings still open.
        exhausted: ThenSchema.optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
export type WorkflowStep = z.infer<typeof WorkflowStepSchema>;

/** One step after the first of an inline chain: a workflow fixed at launch. */
export const ChainStepSchema = z
  .object({
    kind: definitionName,
    via: z.enum(WORKFLOW_VIAS),
    mode: AgentModeSchema.optional(),
    run: RunPairSchema.optional(),
    // Loops with the step before, sending back by resume source.
    loop: z
      .object({ rounds: z.number().int().positive().optional(), exhausted: ThenSchema.optional() })
      .strict()
      .optional(),
  })
  .strict();
export type ChainStep = z.infer<typeof ChainStepSchema>;

/** A workflow file's frontmatter without name and extends. Steps are partial: `extends` merges them by index. */
export const WorkflowFieldsSchema = z
  .object({ steps: z.array(WorkflowStepSchema.partial()).min(1).optional() })
  .strict();
export type WorkflowFields = z.infer<typeof WorkflowFieldsSchema>;

/** A workflow merged with its bases but not yet valid: its steps are as far as they are set. */
export const WorkflowDraftDefinitionSchema = z.object({
  name: definitionName,
  layer: DefinitionLayerSchema,
  steps: z.array(WorkflowStepSchema.partial()),
  notes: z.string(),
});
export type WorkflowDraftDefinition = z.infer<typeof WorkflowDraftDefinitionSchema>;

export const WorkflowDefinitionSchema = z.object({
  name: definitionName,
  // inline: a chain fixed at launch, which no file defines.
  layer: z.union([DefinitionLayerSchema, z.literal('inline')]),
  steps: z.array(WorkflowStepSchema).min(1),
  notes: z.string(),
});
export type WorkflowDefinition = z.infer<typeof WorkflowDefinitionSchema>;

/** An agent's kind as snapshotted when it started or was last promoted. */
export function kindDefOf(agent: { name: string; kindDef: unknown }): KindDefinition {
  const parsed = KindDefinitionSchema.safeParse(agent.kindDef);
  if (parsed.success) return parsed.data;
  throw new RucherError('INVALID_KIND', `${agent.name} has no readable kind definition`);
}

/** The kinds known at a moment, as a resolved registry gives them. */
export interface KindCatalog {
  resolved: ReadonlyMap<string, { name: string; value: KindFields }>;
}

/** The then of a workflow step: its own, else the next step's arrival. */
export function stepTransition(steps: readonly WorkflowStep[], index: number): string | undefined {
  const step = steps[index];
  const next = steps[index + 1];
  if (step?.then) return step.then;
  return next ? `${next.via ?? 'spawn'} ${next.kind}` : undefined;
}
