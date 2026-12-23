import {
  DEFAULT_DELIVER,
  type Deliver,
  deliverProblem,
  deliverText,
  RucherError,
} from '@rucher/protocol';
import { builtInProfileSource, RUCHER_DEFAULTS } from './defaults.ts';
import {
  type Harness,
  DECIDER_PROVIDERS,
  parseConfig,
  type RunPair,
  type Source,
} from './schema.ts';

export const CONFIG_LEVELS = ['default', 'global', 'workspace', 'session'] as const;
export type ConfigLevel = (typeof CONFIG_LEVELS)[number];

export interface KeySource {
  level: ConfigLevel;
  /** `default`, `profile <name>` or `key` */
  origin: string;
}

export interface ResolvedConfig {
  values: Map<string, unknown>;
  sources: Map<string, KeySource>;
  problems: string[];
}

export type ProfileLookup = (name: string) => Source;

export interface ConfigLevels {
  global?: Source | undefined;
  workspace?: Source | undefined;
  session?: Source | undefined;
  /** Built-in profiles only when omitted. */
  profiles?: ProfileLookup | undefined;
}

const DEFAULTS = parseConfig(RUCHER_DEFAULTS, 'Rucher defaults');

function isPair(key: string): boolean {
  return key === 'run.default' || key.startsWith('run.kinds.');
}

/** The value a key takes when `value` is written over `below`. */
export function overlay(key: string, below: unknown, value: unknown): unknown {
  // A pair naming only a model keeps the harness below it, so a model never lands on another harness.
  return isPair(key) && below && (value as RunPair).harness === undefined
    ? { ...(below as RunPair), ...(value as RunPair) }
    : value;
}

function write(resolved: ResolvedConfig, source: Source, level: ConfigLevel, origin: string): void {
  for (const [key, value] of source) {
    resolved.values.set(key, overlay(key, resolved.values.get(key), value));
    resolved.sources.set(key, { level, origin });
  }
}

type Written = Pick<ResolvedConfig, 'values' | 'sources'>;

// A profile chosen at a level replaces the one below it whole: a key only the lower profile set
// goes back to the defaults, so bot's deliver never outlives a switch to auto.
function dropLowerProfile(resolved: ResolvedConfig, defaults: Written): void {
  for (const [key, source] of resolved.sources) {
    if (source.level === 'default' || !source.origin.startsWith('profile ')) continue;
    if (defaults.values.has(key)) {
      resolved.values.set(key, defaults.values.get(key));
      resolved.sources.set(key, defaults.sources.get(key)!);
    } else {
      resolved.values.delete(key);
      resolved.sources.delete(key);
    }
  }
}

function writeLevel(
  resolved: ResolvedConfig,
  source: Source,
  level: ConfigLevel,
  profiles: ProfileLookup,
  defaults?: Written,
): void {
  const profile = source.get('autonomy.profile');
  if (typeof profile === 'string') {
    const chosen = profiles(profile);
    if (defaults) dropLowerProfile(resolved, defaults);
    write(resolved, chosen, level, `profile ${profile}`);
  }
  write(resolved, source, level, level === 'default' ? 'default' : 'key');
}

/**
 * Every deliver value goes with its target, and nothing commits or pushes the main branch: checked
 * on resolved configs and on profiles.
 */
export function deliverProblems(values: Map<string, unknown>): string[] {
  const problems: string[] = [];
  for (const [key, value] of values) {
    if (key !== 'deliver' && !key.startsWith('deliver.kinds.')) continue;
    const problem = deliverProblem(value as Deliver);
    if (problem) problems.push(`${key}: ${problem}`);
  }
  const target = (values.get('deliver') as Deliver | undefined)?.target ?? DEFAULT_DELIVER.target;
  if (target === 'main') {
    for (const gesture of ['commit', 'push']) {
      if (values.get(`autonomy.gestures.${gesture}`) === 'auto') {
        problems.push(
          `autonomy.gestures.${gesture}: auto needs deliver target task or own, nothing commits or pushes the main branch`,
        );
      }
    }
  }
  return problems;
}

function crossChecks(values: Map<string, unknown>): string[] {
  const problems = deliverProblems(values);
  const decider = values.get('decide.model');
  if (typeof decider === 'string' && decider !== 'none') {
    const provider = decider.slice(0, decider.indexOf('/'));
    const known = (DECIDER_PROVIDERS as readonly string[]).includes(provider);
    if (!known && !values.has(`providers.${provider}.url`)) {
      problems.push(
        `decide.model: unknown provider ${provider}: declare it under providers with its url`,
      );
    }
  }
  for (const kind of ['named', 'tmp']) {
    const [past, dormant, archived] = ['past', 'dormant', 'archived'].map((name) =>
      values.get(`sessions.age.${kind}.${name}`),
    );
    if (
      typeof past === 'number' &&
      typeof dormant === 'number' &&
      typeof archived === 'number' &&
      !(past < dormant && dormant < archived)
    ) {
      problems.push(`sessions.age.${kind}: past < dormant < archived is required`);
    }
  }
  return problems;
}

/** Levels stack from Rucher defaults to the session; per key the last write wins */
export function resolveConfig(levels: ConfigLevels = {}): ResolvedConfig {
  const resolved: ResolvedConfig = { values: new Map(), sources: new Map(), problems: [] };
  const profiles = levels.profiles ?? builtInProfileSource;
  writeLevel(resolved, DEFAULTS, 'default', profiles);
  const defaults = { values: new Map(resolved.values), sources: new Map(resolved.sources) };
  for (const level of ['global', 'workspace', 'session'] as const) {
    const source = levels[level];
    if (source) writeLevel(resolved, source, level, profiles, defaults);
  }
  resolved.problems = crossChecks(resolved.values);
  return resolved;
}

export type RunContext = 'fork' | 'cold' | 'promote';

export interface ResolveRunInput {
  kind: string;
  /** The kinds it extends, nearest first: their run.kinds keys come before run.default. */
  bases?: readonly string[] | undefined;
  context: RunContext;
  override?: RunPair | undefined;
  /** The main's pair for a fork, the agent's for a promotion; unknown fields stay undefined. */
  parent?: RunPair | undefined;
  interface: string;
  config?: Omit<ConfigLevels, 'session'> | undefined;
}

export interface ResolvedRun {
  harness?: Harness | undefined;
  model?: string | undefined;
  source: KeySource | 'parent';
  key?: string | undefined;
}

const FIXED_BY: Record<'fork' | 'promote', string> = {
  fork: "A fork keeps the session's harness and model",
  promote: "A promotion keeps the agent's harness and model",
};

function pairText(pair: RunPair): string {
  return [pair.harness, pair.model].filter(Boolean).join('/');
}

export function effectiveRun(
  resolved: ResolvedConfig,
  kind: string,
  bases: readonly string[] = [],
): { pair: RunPair; key: string; source: KeySource } {
  const key =
    [kind, ...bases].map((name) => `run.kinds.${name}`).find((name) => resolved.values.has(name)) ??
    'run.default';
  const pair = { ...(resolved.values.get(key) as RunPair) };
  if (!pair.harness) pair.harness = (resolved.values.get('run.default') as RunPair).harness;
  return { pair, key, source: resolved.sources.get(key) as KeySource };
}

export function resolveRun(input: ResolveRunInput): ResolvedRun {
  const override = Object.fromEntries(
    Object.entries(input.override ?? {}).filter(([, value]) => value !== undefined),
  ) as RunPair;
  if (input.context !== 'cold') {
    const parent = input.parent ?? {};
    const changed = (Object.keys(override) as (keyof RunPair)[]).some(
      (field) => override[field] !== parent[field],
    );
    if (changed) {
      throw new RucherError(
        'RUN_FIXED',
        `${FIXED_BY[input.context]}: no harness or model for ${input.kind} here`,
      );
    }
    return { ...parent, source: 'parent' };
  }
  const session = Object.keys(override).length
    ? parseConfig({ run: { kinds: { [input.kind]: override } } }, 'launch')
    : undefined;
  const resolved = resolveConfig({ ...input.config, session });
  const { pair, key, source } = effectiveRun(resolved, input.kind, input.bases);
  if (input.interface === 'claude-code' && pair.harness !== 'claude-code') {
    throw new RucherError(
      'HARNESS_UNAVAILABLE',
      `${source.level} ${key} asks ${pairText(pair)} for ${input.kind}: the claude-code interface runs the claude-code harness only; launch with --harness claude-code or change ${key}`,
    );
  }
  return { ...pair, source, key };
}

export interface ResolveDeliverInput {
  kind: string;
  /** The kinds it extends, nearest first: their deliver.kinds keys come before deliver. */
  bases?: readonly string[] | undefined;
  kindDefault?: Deliver | undefined;
  launch?: Deliver | undefined;
  config?: Omit<ConfigLevels, 'session'> | undefined;
}

export interface ResolvedDeliver {
  value: Deliver;
  /** `kind`, `launch`, or the config key and its source. */
  source: 'kind' | 'launch' | { key: string; source: KeySource };
}

/** The kind's default, then the config (per kind first), then the launch: the last one set wins. */
export function resolveDeliver(input: ResolveDeliverInput): ResolvedDeliver {
  const resolved = input.config ? resolveConfig(input.config) : undefined;
  const key = resolved
    ? [input.kind, ...(input.bases ?? [])]
        .map((name) => `deliver.kinds.${name}`)
        .concat('deliver')
        .find((name) => resolved.values.has(name))
    : undefined;
  let result: ResolvedDeliver = {
    value: input.kindDefault ?? DEFAULT_DELIVER,
    source: 'kind',
  };
  if (resolved && key) {
    result = {
      value: resolved.values.get(key) as Deliver,
      source: { key, source: resolved.sources.get(key)! },
    };
  }
  if (input.launch) result = { value: input.launch, source: 'launch' };
  const problem = deliverProblem(result.value);
  if (problem) {
    const from =
      typeof result.source === 'string'
        ? result.source
        : `${sourceLabel(result.source.source)} ${result.source.key}`;
    throw new RucherError(
      'DELIVER_INVALID',
      `deliver ${deliverText(result.value)} (${from}) for ${input.kind}: ${problem}`,
    );
  }
  return result;
}

export function sourceLabel(source: KeySource | 'parent'): string {
  if (source === 'parent') return 'parent';
  return source.origin === 'default' || source.level === 'default'
    ? source.origin
    : `${source.level} · ${source.origin}`;
}
