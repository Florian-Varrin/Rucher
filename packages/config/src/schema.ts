import {
  CountSchema,
  DELIVER_LEVELS,
  DELIVER_TARGETS,
  type Deliver,
  DeliverSchema,
  DurationSchema,
  EffortSchema,
  GESTURES,
  HARNESS_IDS,
  type HarnessId,
  INTERFACES,
  RucherError,
  type RunPair,
  RunPairSchema,
} from '@rucher/protocol';
import * as z from 'zod/v4';
import { renamedInConfig } from './renamed.ts';
import { hasWorkflowsKey } from './removed-workflows.ts';

export const HARNESSES = HARNESS_IDS;
export type Harness = HarnessId;
export type { RunPair };

// Names only: endpoints and protocols arrive with the decider.
export const DECIDER_PROVIDERS = ['cloudflare', 'typesafe', 'openai', 'ollama'] as const;

export { GESTURES };

export const DECISION_USAGES = [
  'launch',
  'routing',
  'question',
  'findings',
  'digest',
  'notify',
  'loop',
  'plans',
] as const;

const pairSchema = RunPairSchema;

const providerModel = z
  .string()
  .regex(/^[a-z0-9-]+\/.+$/, 'provider/model, e.g. cloudflare/clef-flash');

const gesture = z.enum(['auto', 'human']);
const probability = z.number().min(0).max(1);

const autonomySchema = z.union([
  z.string().min(1),
  z.strictObject({
    profile: z.string().min(1).optional(),
    shadow: z.boolean().optional(),
    permissions: z.enum(['default', 'auto']).optional(),
    supervisor: providerModel.optional(),
    gestures: z
      .strictObject(Object.fromEntries(GESTURES.map((name) => [name, gesture.optional()])))
      .optional(),
    budget: z
      .strictObject({
        tokens: CountSchema.optional(),
        waves: z.number().int().positive().optional(),
        timeout: DurationSchema.optional(),
        reviewRounds: z.number().int().nonnegative().optional(),
      })
      .optional(),
    stopAfterEscalations: z.number().int().positive().optional(),
  }),
]);

const fallback = z.enum(['none', 'harness-small']);

const decisionSchema = z.strictObject({
  mode: z.enum(['off', 'shadow', 'on']).optional(),
  above: probability.optional(),
  below: probability.optional(),
  minConfidence: probability.optional(),
  fallback: fallback.optional(),
});

const deciderValue = z.union([z.literal('none'), providerModel]);

const providerSchema = z.looseObject({
  token: z
    .string()
    .regex(/^env:[A-Za-z_][A-Za-z0-9_]*$/, 'keep secrets out of config files: use env:NAME')
    .optional(),
  url: z.string().min(1).optional(),
  account: z.string().min(1).optional(),
  local: z.boolean().optional(),
});

// Rucher's branches nest under it, so it is a valid ref path ending with a slash.
const branchPrefix = z.string().refine(
  (value) =>
    value.endsWith('/') &&
    value
      .slice(0, -1)
      .split('/')
      .every(
        (part) =>
          /^[A-Za-z0-9._-]+$/.test(part) &&
          !part.startsWith('.') &&
          !part.startsWith('-') &&
          !part.endsWith('.lock') &&
          !part.includes('..'),
      ),
  { error: 'a ref path ending with /, like rucher/' },
);

// A level alone stands for { level } on main; kinds holds per-kind values, like run.kinds.
const deliverSchema = z.union([
  z.enum(DELIVER_LEVELS),
  z
    .strictObject({
      level: z.enum(DELIVER_LEVELS).optional(),
      target: z.enum(DELIVER_TARGETS).optional(),
      kinds: z.record(z.string(), DeliverSchema).optional(),
    })
    .refine((value) => value.target === undefined || value.level !== undefined, {
      message: 'target needs a level',
      path: ['target'],
    }),
]);

const within = (min: number, max: number, unit: string) => {
  const error = `${unit}, from ${min} to ${max}`;
  return z.number({ error }).min(min, { error }).max(max, { error });
};
const availableMemory = z
  .number()
  .refine(
    (value) => value === 0 || (value >= 1 && value <= 50),
    'percent of the memory, from 1 to 50, or 0 for no limit',
  );
const limitShape = {
  margin: within(0, 30, '°C under the critical point').optional(),
  // The server keeps ten minutes of readings: a much longer time could never be reached.
  seconds: within(0, 300, 'seconds').int('whole seconds').optional(),
  availableMemory: availableMemory.optional(),
};
const description = z.string().trim().min(1).optional();

const sensorDegrees = within(20, 150, '°C').optional();
const sensorSchema = z.strictObject({ close: sensorDegrees, brake: sensorDegrees });

const MACHINE_POINTS = 'a positive whole number, or a percentage from "1%" to "125%"';

const machineSchema = z.strictObject({
  points: z
    .union(
      [
        z.number().int(MACHINE_POINTS).positive(MACHINE_POINTS),
        z.string().regex(/^([1-9]\d?|1[01]\d|12[0-5])%$/, MACHINE_POINTS),
      ],
      { error: MACHINE_POINTS },
    )
    .optional(),
  levels: z
    .strictObject({ '1': description, '2': description, '3': description, '4': description })
    .optional(),
  close: z
    .strictObject({
      ...limitShape,
      cpu: within(10, 100, 'percent of the processors').optional(),
    })
    .optional(),
  brake: z.strictObject(limitShape).optional(),
  ignoredSensors: z.array(z.string().trim().min(1)).optional(),
  sensors: z.record(z.string().trim().min(1), sensorSchema).optional(),
});

const ageThresholds = z.strictObject({
  past: z.number().int().positive().optional(),
  dormant: z.number().int().positive().optional(),
  archived: z.number().int().positive().optional(),
});
const ageSchema = z.strictObject({
  named: ageThresholds.optional(),
  tmp: ageThresholds.optional(),
});

const heavySchema = z.strictObject({
  // The exact command; `*` stands for anything.
  command: z.string().trim().min(1),
  points: z.number().int().positive().optional(),
});
export type HeavyEntry = z.output<typeof heavySchema>;

export const MACHINE_ELSEWHERE =
  'machine is a setting of this computer: set it in the global config';
export const HARNESS_ELSEWHERE = 'harness is a setting of the global config';

const harnessModel = z
  .string()
  .regex(new RegExp(`^(${HARNESS_IDS.join('|')})(/.+)?$`), 'harness or harness/model');

export const configSchema = z.strictObject({
  run: z
    .object({
      default: pairSchema.optional(),
      // The effort of an agent whose pair names none.
      effort: EffortSchema.optional(),
      // Models the job owner may pick when nothing else names a run.
      allowed: z.array(pairSchema).optional(),
      kinds: z.record(z.string(), pairSchema).optional(),
    })
    .catchall(pairSchema)
    .optional(),
  // The interface rucher new and tmp start a session in.
  interface: z.enum(INTERFACES).optional(),
  autonomy: autonomySchema.optional(),
  decider: deciderValue.optional(),
  decide: z
    .strictObject({
      model: deciderValue.optional(),
      fallback: fallback.optional(),
      decisions: z
        .strictObject(
          Object.fromEntries(DECISION_USAGES.map((usage) => [usage, decisionSchema.optional()])),
        )
        .optional(),
    })
    .optional(),
  context: z
    .strictObject({
      coldAbove: CountSchema.optional(),
      // Tokens: the soft threshold, capped at 80 % of the harness's limit.
      compactAbove: CountSchema.optional(),
      // Claude Code refuses an auto-compact window under 100k.
      compactAt: CountSchema.pipe(z.number().min(100_000)).optional(),
      // Off when Rucher launches the agent, unless this is true.
      harnessMemory: z.boolean().optional(),
    })
    .optional(),
  harness: z
    .partialRecord(
      z.enum(HARNESS_IDS),
      z.strictObject({
        enabled: z.boolean().optional(),
      }),
    )
    .optional(),
  systemOne: z
    .strictObject({
      light: z.union([z.literal('none'), z.literal('harness-small'), providerModel]).optional(),
      dictation: z.union([z.literal('none'), z.literal('whisper.cpp'), providerModel]).optional(),
    })
    .optional(),
  machine: machineSchema.optional(),
  tokens: z
    .strictObject({
      // A token limit that ends within this long is near.
      nearHours: z.number().positive().optional(),
      // What goes on in place of an agent whose model is out of tokens.
      equivalents: z.record(harnessModel, harnessModel).optional(),
    })
    .optional(),
  branches: z.strictObject({ prefix: branchPrefix.optional() }).optional(),
  waves: z.strictObject({ launch: z.enum(['confirm', 'auto']).optional() }).optional(),
  deliver: deliverSchema.optional(),
  apply: z.strictObject({ check: z.string().optional() }).optional(),
  heavy: z.array(heavySchema).optional(),
  providers: z.record(z.string().regex(/^[a-z0-9-]+$/), providerSchema).optional(),
  // 0 keeps the server up.
  server: z.strictObject({ idleMinutes: z.number().int().nonnegative().optional() }).optional(),
  sessions: z
    .strictObject({ promptSuggestions: z.boolean().optional(), age: ageSchema.optional() })
    .optional(),
});

type PairInput = z.input<typeof pairSchema>;

// The schema's catchall would make kinds clash with the kind shorthand index signature.
export type ConfigFile = Omit<z.input<typeof configSchema>, 'run'> & {
  run?:
    | ({
        default?: PairInput;
        effort?: z.input<typeof EffortSchema>;
        allowed?: PairInput[];
        kinds?: Record<string, PairInput>;
      } & Record<string, unknown>)
    | undefined;
};

/** One validated source, flattened to canonical dotted keys. */
export type Source = Map<string, unknown>;

const REPLACED_KEYS: Record<string, string> = {
  'apply.target': 'apply.target was replaced by deliver: { level, target }',
  'apply.commit': 'apply.commit was replaced by deliver: { level: commit }',
};

function issueText(issue: z.core.$ZodIssue): string {
  if (issue.code === 'unrecognized_keys') {
    return issue.keys
      .map((key) => {
        const path = [...issue.path, key].join('.');
        return REPLACED_KEYS[path] ?? `unknown key ${path}`;
      })
      .join(', ');
  }
  const path = issue.path.join('.');
  return path ? `${path}: ${issue.message}` : issue.message;
}

// Tool permissions belong to the harness: these keys are dropped on load, with a warning.
export const OBSOLETE_KEYS = ['autonomy.gestures.permission', 'decide.decisions.permission'];

function nested(value: unknown, path: readonly string[]): boolean {
  let at = value;
  for (const key of path) {
    if (at === null || typeof at !== 'object' || !(key in at)) return false;
    at = (at as Record<string, unknown>)[key];
  }
  return true;
}

export function obsoleteKeys(value: unknown): string[] {
  return OBSOLETE_KEYS.filter((key) => nested(value, key.split('.')));
}

export function obsoleteMessage(origin: string, key: string): string {
  return `${origin}: ${key} is obsolete: tool permissions belong to the harness (autonomy.permissions)`;
}

/** An old percent: compactAbove from 1 to 100 was a share of the harness threshold. */
export function oldCompactAbove(value: unknown): number | undefined {
  if (value === null || typeof value !== 'object' || !('context' in value)) return undefined;
  const context = (value as { context: unknown }).context;
  if (context === null || typeof context !== 'object' || !('compactAbove' in context)) {
    return undefined;
  }
  const above = (context as { compactAbove: unknown }).compactAbove;
  return typeof above === 'number' && Number.isInteger(above) && above >= 1 && above <= 100
    ? above
    : undefined;
}

export function oldCompactAboveMessage(origin: string, value: number): string {
  return `${origin}: context.compactAbove ${value} was a percent: ignored; it is now a number of tokens`;
}

function withoutObsolete(value: unknown): unknown {
  const found = [...obsoleteKeys(value), ...(hasWorkflowsKey(value) ? ['workflows'] : [])];
  const old = oldCompactAbove(value);
  if (!found.length && old === undefined) return value;
  const copy = structuredClone(value) as Record<string, unknown>;
  for (const key of found) {
    const path = key.split('.');
    let at = copy;
    for (const part of path.slice(0, -1)) at = at[part] as Record<string, unknown>;
    delete at[path.at(-1)!];
  }
  if (old !== undefined) {
    delete (copy.context as Record<string, unknown>).compactAbove;
  }
  return copy;
}

export function parseConfig(value: unknown, origin: string): Source {
  const renamed = renamedInConfig(value);
  if (renamed.length) throw new RucherError('CONFIG_INVALID', `${origin}: ${renamed.join('; ')}`);
  const result = configSchema.safeParse(withoutObsolete(value));
  if (!result.success) {
    throw new RucherError(
      'CONFIG_INVALID',
      `${origin}: ${result.error.issues.map(issueText).join('; ')}`,
    );
  }
  return flatten(result.data);
}

// A run pair and a permission table stay whole: last write wins on the whole value.
// run.<kind> is the same pair as run.kinds.<kind>.
export function isLeaf(path: readonly string[]): boolean {
  const key = path.join('.');
  return (
    key === 'run.default' ||
    key === 'run.allowed' ||
    // A sensor's name may hold dots, as a model's may.
    key === 'machine.sensors' ||
    key === 'tokens.equivalents' ||
    (path.length === 3 && key.startsWith('run.kinds.')) ||
    (path.length === 2 &&
      path[0] === 'run' &&
      !['default', 'effort', 'kinds', 'allowed'].includes(path[1]!)) ||
    (path.length === 3 && key.startsWith('deliver.kinds.'))
  );
}

function walk(value: unknown, path: string[], into: Source): void {
  if (value === undefined) return;
  if (value === null || typeof value !== 'object' || Array.isArray(value) || isLeaf(path)) {
    into.set(path.join('.'), value);
    return;
  }
  for (const [key, child] of Object.entries(value)) walk(child, [...path, key], into);
}

function flattenDeliver(deliver: z.output<typeof deliverSchema>, into: Source): void {
  if (typeof deliver === 'string') {
    into.set('deliver', { level: deliver, target: 'main' } satisfies Deliver);
    return;
  }
  if (deliver.level) {
    into.set('deliver', {
      level: deliver.level,
      target: deliver.target ?? 'main',
    } satisfies Deliver);
  }
  for (const [kind, value] of Object.entries(deliver.kinds ?? {})) {
    into.set(`deliver.kinds.${kind}`, value);
  }
}

function flatten(file: z.output<typeof configSchema>): Source {
  const { run, autonomy, decider, decide, deliver, ...rest } = file;
  const source: Source = new Map();
  if (deliver !== undefined) flattenDeliver(deliver, source);
  if (run) {
    const { default: fallbackPair, effort, allowed, kinds, ...shorthand } = run;
    walk(effort, ['run', 'effort'], source);
    walk(fallbackPair, ['run', 'default'], source);
    walk(allowed, ['run', 'allowed'], source);
    for (const [kind, pair] of Object.entries({ ...shorthand, ...kinds })) {
      walk(pair, ['run', 'kinds', kind], source);
    }
  }
  walk(typeof autonomy === 'string' ? { profile: autonomy } : autonomy, ['autonomy'], source);
  walk(decide, ['decide'], source);
  if (decider !== undefined) source.set('decide.model', decider);
  walk(rest, [], source);
  return source;
}
