import * as z from 'zod/v4';
import { CountSchema, DurationSchema } from './budget.ts';
import {
  AgentModeSchema,
  DEFINITION_NAME,
  DELIVER_TARGETS,
  DeliverInputSchema,
  DeliverLevelSchema,
  parseThen,
} from './kinds.ts';
import { LevelSchema, LEVELS, LOAD_ERROR, LOAD_TWICE, LoadSchema } from './level.ts';
import { PresetRunObjectSchema } from './preset.ts';
import { type RunPair, RunPairSchema } from './run.ts';

const text = z.string().trim().min(1, 'must not be empty');

const budgetShape = { tokens: CountSchema.optional(), timeout: DurationSchema.optional() };

const briefShape = {
  goal: text,
  why: text,
  // How one sees it is finished.
  done: text,
  budget: z.strictObject(budgetShape).optional(),
  refs: z.array(text).optional(),
};

/** What an agent reads at its start. */
export const BriefSchema = z.strictObject(briefShape);
export type TaskBrief = z.infer<typeof BriefSchema>;

// What a launch or a promotion adds to its mission, which is the goal. All optional.
export const launchBriefShape = {
  why: z.string().optional(),
  done: z.string().optional(),
  budget: z.object(budgetShape).optional(),
};
export const LaunchBriefSchema = z.object(launchBriefShape);
export type LaunchBrief = z.infer<typeof LaunchBriefSchema>;
export type LaunchBriefInput = z.input<typeof LaunchBriefSchema>;

// `job` and `main:<range>` are targets, so no step may be called so.
export const STEP_ID = /^(?!(job|main)$)[A-Za-z0-9][A-Za-z0-9_-]*$/;
/** Starts the ids of the steps a launch writes for its chain, which leaves the others to plans. */
export const CHAIN_STEP_PREFIX = 'then-';
export const chainStepId = (n: number): string => `${CHAIN_STEP_PREFIX}${n}`;

const stepId = z
  .string()
  .regex(STEP_ID, 'letters, digits, dashes and underscores; job and main are taken');
const definitionName = z.string().regex(DEFINITION_NAME, 'lowercase letters, digits and dashes');
const unique = <Item extends z.ZodType>(item: Item) =>
  z.array(item).refine((values) => new Set(values).size === values.length, 'a value is repeated');

export const StepTargetSchema = z
  .string()
  .refine(
    (value) => value === 'job' || /^main:\S+$/.test(value) || STEP_ID.test(value),
    'a step id, job, or main:<range>',
  );

// Picks the form by hand: a union would not name the key it refuses.
const StepRunSchema = z.unknown().transform((value, context): RunPair => {
  const parsed = (typeof value === 'string' ? RunPairSchema : PresetRunObjectSchema).safeParse(
    value,
  );
  if (parsed.success) return parsed.data;
  for (const issue of parsed.error.issues) {
    if (issue.code === 'unrecognized_keys') {
      for (const key of issue.keys) {
        context.addIssue({ code: 'custom', message: 'is not a field', path: [...issue.path, key] });
      }
    } else context.addIssue({ code: 'custom', message: issue.message, path: issue.path });
  }
  return z.NEVER;
});

const loopShape = {
  // The step the accepted items go back to.
  back: stepId,
  rounds: z.number().int().positive().optional(),
  // Taken only when the rounds are spent with items still open.
  exhausted: z
    .string()
    .refine((value) => parseThen(value)?.primitive === 'promote', 'promote <kind>')
    .optional(),
};

const stepShape = {
  id: stepId,
  title: text,
  kind: definitionName.optional(),
  preset: definitionName.optional(),
  run: StepRunSchema.optional(),
  mode: AgentModeSchema.optional(),
  level: LevelSchema.optional(),
  repos: unique(text).optional(),
  deps: unique(stepId).optional(),
  target: StepTargetSchema.optional(),
  // Done by the agent of that step, which keeps its context.
  continue: stepId.optional(),
  loop: z.strictObject(loopShape).optional(),
  deliver: DeliverInputSchema.optional(),
  brief: BriefSchema,
};

/** The keys a step is written with; `level` is the numbered form of `load`. */
export const WRITTEN_STEP_SHAPE = {
  ...stepShape,
  load: LoadSchema.optional(),
  level: z.literal(LEVELS, { error: LOAD_ERROR }).optional(),
};

function withLevel<Written extends { load?: unknown }>({ load, ...step }: Written) {
  return (load === undefined ? step : { ...step, level: load }) as Omit<Written, 'load'>;
}

const writtenStep = z.strictObject(WRITTEN_STEP_SHAPE).superRefine((step, context) => {
  const refuse = (path: string[], message: string) =>
    context.addIssue({ code: 'custom', path, message });
  if ((step.kind === undefined) === (step.preset === undefined)) {
    refuse(['kind'], 'give either kind or preset');
  }
  if (step.continue !== undefined && step.mode !== undefined) {
    refuse(['mode'], 'a continued step keeps its agent, so it takes no mode');
  }
  if (step.deps?.includes(step.id)) refuse(['deps'], 'a step cannot wait for itself');
  if (step.target === step.id) refuse(['target'], 'a step cannot target itself');
  if (step.continue === step.id) refuse(['continue'], 'a step cannot continue itself');
  if (step.loop?.back === step.id) refuse(['loop', 'back'], 'a step cannot loop with itself');
  if (step.load !== undefined && step.level !== undefined) {
    refuse(['level'], LOAD_TWICE);
  }
});

/** One step of a job, as a plan, the session or an orchestrator writes it. */
export const StepSchema = writtenStep.transform(withLevel);
export type Step = z.infer<typeof StepSchema>;

export const StepProblemSchema = z.object({
  // Its id, or `#<n>` without a readable one; null for the list itself.
  step: z.string().nullable(),
  field: z.string(),
  message: z.string(),
  // In the plan's text, from 1.
  line: z.number().int().positive().optional(),
  // What to write instead.
  fix: z.string().optional(),
});
export type StepProblem = z.infer<typeof StepProblemSchema>;

// A written step that cannot be drawn: without a readable id, or with that of another.
export const UndrawnStepSchema = z.object({
  title: z.string(),
  line: z.number().int().positive(),
  problems: z.array(StepProblemSchema),
  warnings: z.array(StepProblemSchema).optional(),
});
export type UndrawnStep = z.infer<typeof UndrawnStepSchema>;

function readFields(shape: z.ZodRawShape, value: unknown): Record<string, unknown> {
  const read: Record<string, unknown> = {};
  for (const [key, schema] of Object.entries(shape)) {
    const parsed = z.safeParse(schema, (value as Record<string, unknown> | null)?.[key]);
    if (parsed.success && parsed.data !== undefined) read[key] = parsed.data;
  }
  return read;
}

/** What is right of a refused step: `loop` and `run` field by field, `deps` item by item. */
export function readableStepFields(value: unknown): Partial<Step> {
  const read: Record<string, unknown> = withLevel(readFields(WRITTEN_STEP_SHAPE, value));
  if (read['loop'] === undefined) {
    const loop = readFields(loopShape, (value as { loop?: unknown } | null)?.loop);
    if (Object.keys(loop).length > 0) read['loop'] = loop;
  }
  const { run, deps } = (value ?? {}) as { run?: unknown; deps?: unknown };
  if (read['run'] === undefined && typeof run === 'object' && run !== null) {
    const fields = Object.entries(run).map(
      ([key, one]) => StepRunSchema.safeParse({ [key]: one }).data ?? {},
    );
    const right = Object.assign({}, ...fields) as RunPair;
    if (Object.keys(right).length > 0) read['run'] = right;
  }
  if (read['deps'] === undefined && Array.isArray(deps)) {
    const right = deps.filter((id): id is string => stepId.safeParse(id).success);
    if (right.length > 0) read['deps'] = [...new Set(right)];
  }
  return read as Partial<Step>;
}

/** Each step on its own, plus unique ids; how steps refer to each other is not checked. */
export function readSteps(values: readonly unknown[]): {
  steps: Step[];
  problems: StepProblem[];
} {
  const steps: Step[] = [];
  const problems: StepProblem[] = [];
  const seen = new Set<string>();
  for (const [index, value] of values.entries()) {
    const parsed = StepSchema.safeParse(value, {
      error: (issue) => (issue.input === undefined ? 'is required' : undefined),
    });
    const id = (value as { id?: unknown } | null)?.id;
    const step = typeof id === 'string' && id !== '' ? id : `#${index + 1}`;
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        const unknown = issue.code === 'unrecognized_keys' ? issue.keys : [undefined];
        for (const key of unknown) {
          const path = key === undefined ? issue.path : [...issue.path, key];
          problems.push({
            step,
            field: path.join('.') || 'step',
            message: key === undefined ? issue.message : 'is not a field',
          });
        }
      }
    } else if (seen.has(parsed.data.id)) {
      problems.push({ step, field: 'id', message: 'is used twice' });
    } else {
      seen.add(parsed.data.id);
      steps.push(parsed.data);
    }
  }
  return { steps, problems };
}

// What a job keeps of a step; what a client shows is derived from it.
export const STEP_STATUSES = [
  'pending',
  'running',
  'handed-in',
  'applied',
  // Finished, with nothing to apply.
  'done',
  'blocked',
  'skipped',
] as const;
export type StepStatus = (typeof STEP_STATUSES)[number];

export const STEP_STATES = [
  // On the steps in `waitsOn`.
  'waiting',
  'ready',
  'running',
  // Handed in, while the steps in `waitsOn` have not finished.
  'held',
  'handed-in',
  'blocked',
  'applied',
  'done',
  'skipped',
] as const;
export const StepStateSchema = z.enum(STEP_STATES);
export type StepState = z.infer<typeof StepStateSchema>;

// Who has the next move on a step; null while it waits on other steps, and once finished.
export const StepMoveSchema = z.enum(['agent', 'user', 'server']).nullable();
export type StepMove = z.infer<typeof StepMoveSchema>;

/** Where a step of a running job stands, as a client shows it. */
export const StepLiveSchema = z.object({
  text: z.string(),
  // done, skipped, working, yours, held or next; a client shows one it does not know as next.
  tone: z.string(),
  why: z.string().optional(),
  // Each answers that option of a pending item.
  choices: z
    .array(z.object({ item: z.string(), option: z.string(), label: z.string() }))
    .optional(),
});
export type StepLive = z.infer<typeof StepLiveSchema>;

export const JobStepViewSchema = z.object({
  // Not strict: a client reads a step with fields it does not know.
  step: z.object({
    ...stepShape,
    run: z.object(PresetRunObjectSchema.shape).optional(),
    loop: z.object(loopShape).optional(),
    deliver: z
      .union([
        DeliverLevelSchema,
        z.object({ level: DeliverLevelSchema, target: z.enum(DELIVER_TARGETS).optional() }),
      ])
      .optional(),
    brief: z.object({ ...briefShape, budget: z.object(budgetShape).optional() }),
  }),
  // What a step that targets no agent reads, in words.
  reads: z.string().optional(),
  // False for a loop with no agent to send back to.
  sendsBack: z.boolean().optional(),
  // From 1: the steps of one wave can run side by side.
  wave: z.number().int().positive(),
  // From 0: its place from left to right, after what it reads or waits for.
  column: z.number().int().nonnegative(),
  // From 0, halves included: its place from top to bottom.
  row: z.number().nonnegative().optional(),
  // The steps an arrow comes from, all in earlier columns; a loop's way back is not one.
  after: z.array(z.string()).optional(),
  state: StepStateSchema,
  waitsOn: z.array(z.string()),
  move: StepMoveSchema,
  agent: z.string().nullable(),
  // The loop's rounds already sent back, on the step that declares it.
  round: z.number().int().nonnegative(),
  // Those its loop may send back.
  rounds: z.number().int().nonnegative().optional(),
  // What it would run on: the kind's short tag, `harness·context·model·effort` and the load level.
  abbr: z.string().optional(),
  runTag: z.string().optional(),
  level: LevelSchema.optional(),
  // Only on approved steps: their load in words.
  load: z.object({ name: z.string(), label: z.string(), explanation: z.string() }).optional(),
  // Only on approved steps, as `plan.show` and `job.show` give them.
  live: StepLiveSchema.optional(),
  // How an amendment that waits differs from the approved plan.
  change: z.string().optional(),
});
export type JobStepView = z.infer<typeof JobStepViewSchema>;
