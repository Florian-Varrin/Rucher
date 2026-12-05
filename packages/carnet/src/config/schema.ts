import * as z from 'zod/v4';
import { CarnetError } from '../errors.ts';

export const BACKENDS = ['claude', 'cursor'] as const;
export type Backend = (typeof BACKENDS)[number];

// Names only: endpoints and protocols arrive with the decider.
export const DECIDER_PROVIDERS = ['cloudflare', 'typesafe', 'openai', 'ollama'] as const;

export const GESTURES = [
  'permission',
  'read',
  'question',
  'launch',
  'plan',
  'triage',
  'apply',
  'commit',
  'push',
  'pr',
] as const;

export const DECISION_USAGES = [
  'permission',
  'launch',
  'routing',
  'question',
  'findings',
  'digest',
  'notify',
  'loop',
  'plans',
  'dream',
] as const;

export interface RunPair {
  backend?: Backend | undefined;
  model?: string | undefined;
}

function backendOf(value: string, context: z.core.$RefinementCtx<unknown>): Backend | undefined {
  if ((BACKENDS as readonly string[]).includes(value)) return value as Backend;
  context.addIssue({
    code: 'custom',
    message: `run uses a backend: ${BACKENDS.join(' or ')}, not ${value}`,
  });
  return undefined;
}

const pairSchema = z
  .union([
    z.string().min(1),
    z.strictObject({ backend: z.string().min(1).optional(), model: z.string().min(1).optional() }),
  ])
  .transform((value, context): RunPair => {
    if (typeof value === 'string') {
      const slash = value.indexOf('/');
      const backend = backendOf(slash === -1 ? value : value.slice(0, slash), context);
      return slash === -1 ? { backend } : { backend, model: value.slice(slash + 1) };
    }
    return {
      ...(value.backend === undefined ? {} : { backend: backendOf(value.backend, context) }),
      ...(value.model === undefined ? {} : { model: value.model }),
    };
  });

const COUNT_UNITS: Record<string, number> = { k: 1e3, m: 1e6 };
const DURATION_UNITS: Record<string, number> = { s: 1, m: 60, h: 3600, d: 86400 };

const count = z.union([
  z.number().int().nonnegative(),
  z
    .string()
    .regex(/^\d+(\.\d+)?[kKmM]$/, 'a number, or a count like 80k or 2M')
    .transform((value) =>
      Math.round(Number(value.slice(0, -1)) * (COUNT_UNITS[value.at(-1)!.toLowerCase()] ?? 1)),
    ),
]);

const duration = z.union([
  z.number().int().nonnegative(),
  z
    .string()
    .regex(/^\d+[smhd]$/, 'seconds, or a duration like 30m, 4h or 2d')
    .transform((value) => Number(value.slice(0, -1)) * (DURATION_UNITS[value.at(-1)!] ?? 1)),
]);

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
    supervisor: providerModel.optional(),
    gestures: z
      .strictObject(
        Object.fromEntries(
          GESTURES.map((name) => [
            name,
            (name === 'permission'
              ? z.union([gesture, z.record(z.string(), gesture)])
              : gesture
            ).optional(),
          ]),
        ),
      )
      .optional(),
    budget: z
      .strictObject({
        tokens: count.optional(),
        waves: z.number().int().positive().optional(),
        timeout: duration.optional(),
        reviewRounds: z.number().int().nonnegative().optional(),
      })
      .optional(),
    stopAfterEscalations: z.number().int().positive().optional(),
  }),
]);

const fallback = z.enum(['none', 'backend-small']);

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

export const configSchema = z.strictObject({
  run: z
    .object({ default: pairSchema.optional(), kinds: z.record(z.string(), pairSchema).optional() })
    .catchall(pairSchema)
    .optional(),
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
  context: z.strictObject({ coldAbove: count.optional() }).optional(),
  waves: z.strictObject({ launch: z.enum(['confirm', 'auto']).optional() }).optional(),
  apply: z
    .strictObject({ target: z.enum(['main', 'branch']).optional(), check: z.string().optional() })
    .optional(),
  providers: z.record(z.string().regex(/^[a-z0-9-]+$/), providerSchema).optional(),
});

type PairInput = z.input<typeof pairSchema>;

// The schema's catchall would make kinds clash with the kind shorthand index signature.
export type ConfigFile = Omit<z.input<typeof configSchema>, 'run'> & {
  run?:
    | ({ default?: PairInput; kinds?: Record<string, PairInput> } & Record<string, unknown>)
    | undefined;
};

/** One validated source, flattened to canonical dotted keys. */
export type Source = Map<string, unknown>;

function issueText(issue: z.core.$ZodIssue): string {
  if (issue.code === 'unrecognized_keys') {
    return issue.keys.map((key) => `unknown key ${[...issue.path, key].join('.')}`).join(', ');
  }
  const path = issue.path.join('.');
  return path ? `${path}: ${issue.message}` : issue.message;
}

export function parseConfig(value: unknown, origin: string): Source {
  const result = configSchema.safeParse(value);
  if (!result.success) {
    throw new CarnetError(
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
    (path.length === 3 && key.startsWith('run.kinds.')) ||
    (path.length === 2 && path[0] === 'run' && path[1] !== 'default' && path[1] !== 'kinds') ||
    key === 'autonomy.gestures.permission'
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

function flatten(file: z.output<typeof configSchema>): Source {
  const { run, autonomy, decider, decide, ...rest } = file;
  const source: Source = new Map();
  if (run) {
    const { default: fallbackPair, kinds, ...shorthand } = run;
    walk(fallbackPair, ['run', 'default'], source);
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
