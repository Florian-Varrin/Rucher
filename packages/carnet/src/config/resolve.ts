import { CarnetError } from '../errors.ts';
import { profileSource, RUCHER_DEFAULTS } from './defaults.ts';
import {
  type Backend,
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

export interface ConfigLevels {
  global?: Source | undefined;
  workspace?: Source | undefined;
  session?: Source | undefined;
}

const DEFAULTS = parseConfig(RUCHER_DEFAULTS, 'Rucher defaults');

function isPair(key: string): boolean {
  return key === 'run.default' || key.startsWith('run.kinds.');
}

function write(resolved: ResolvedConfig, source: Source, level: ConfigLevel, origin: string): void {
  for (const [key, value] of source) {
    const below = resolved.values.get(key) as RunPair | undefined;
    // A pair naming only a model keeps the backend below it, so a model never lands on another backend.
    const merged =
      isPair(key) && below && (value as RunPair).backend === undefined
        ? { ...below, ...(value as RunPair) }
        : value;
    resolved.values.set(key, merged);
    resolved.sources.set(key, { level, origin });
  }
}

function writeLevel(resolved: ResolvedConfig, source: Source, level: ConfigLevel): void {
  const profile = source.get('autonomy.profile');
  if (typeof profile === 'string')
    write(resolved, profileSource(profile), level, `profile ${profile}`);
  write(resolved, source, level, level === 'default' ? 'default' : 'key');
}

function crossChecks(values: Map<string, unknown>): string[] {
  const problems: string[] = [];
  const onBranch = values.get('apply.target') === 'branch';
  for (const gesture of ['commit', 'push']) {
    if (values.get(`autonomy.gestures.${gesture}`) === 'auto' && !onBranch) {
      problems.push(
        `autonomy.gestures.${gesture}: auto needs apply.target: branch, nothing commits or pushes the main branch`,
      );
    }
  }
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
  return problems;
}

/** Levels stack from Rucher defaults to the session; per key the last write wins */
export function resolveConfig(levels: ConfigLevels = {}): ResolvedConfig {
  const resolved: ResolvedConfig = { values: new Map(), sources: new Map(), problems: [] };
  writeLevel(resolved, DEFAULTS, 'default');
  for (const level of ['global', 'workspace', 'session'] as const) {
    const source = levels[level];
    if (source) writeLevel(resolved, source, level);
  }
  resolved.problems = crossChecks(resolved.values);
  return resolved;
}

export type RunContext = 'fork' | 'cold' | 'promote';

export interface ResolveRunInput {
  kind: string;
  context: RunContext;
  override?: RunPair | undefined;
  /** The main's pair for a fork, the agent's for a promotion; unknown fields stay undefined. */
  parent?: RunPair | undefined;
  host: string;
  config?: Omit<ConfigLevels, 'session'> | undefined;
}

export interface ResolvedRun {
  backend?: Backend | undefined;
  model?: string | undefined;
  source: KeySource | 'parent';
  key?: string | undefined;
}

const FIXED_BY: Record<'fork' | 'promote', string> = {
  fork: "A fork keeps the main's backend and model",
  promote: "A promotion keeps the agent's backend and model",
};

function pairText(pair: RunPair): string {
  return [pair.backend, pair.model].filter(Boolean).join('/');
}

export function effectiveRun(
  resolved: ResolvedConfig,
  kind: string,
): { pair: RunPair; key: string; source: KeySource } {
  const kindKey = `run.kinds.${kind}`;
  const key = resolved.values.has(kindKey) ? kindKey : 'run.default';
  const pair = { ...(resolved.values.get(key) as RunPair) };
  if (!pair.backend) pair.backend = (resolved.values.get('run.default') as RunPair).backend;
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
      throw new CarnetError(
        'RUN_FIXED',
        `${FIXED_BY[input.context]}: no backend or model for ${input.kind} here`,
      );
    }
    return { ...parent, source: 'parent' };
  }
  const session = Object.keys(override).length
    ? parseConfig({ run: { kinds: { [input.kind]: override } } }, 'launch')
    : undefined;
  const resolved = resolveConfig({ ...input.config, session });
  const { pair, key, source } = effectiveRun(resolved, input.kind);
  if (input.host === 'claude-code' && pair.backend !== 'claude') {
    throw new CarnetError(
      'BACKEND_UNAVAILABLE',
      `${source.level} ${key} asks ${pairText(pair)} for ${input.kind}: the claude-code host runs claude only; launch with --backend claude or change ${key}`,
    );
  }
  return { ...pair, source, key };
}

export function sourceLabel(source: KeySource | 'parent'): string {
  if (source === 'parent') return 'parent';
  return source.origin === 'default' || source.level === 'default'
    ? source.origin
    : `${source.level} · ${source.origin}`;
}
