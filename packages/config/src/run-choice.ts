import {
  DEFAULT_HARNESS,
  type Effort,
  HARNESS_IDS,
  type ModelInfo,
  modelNamed,
  RucherError,
  type RucherErrorCode,
  type RunPair,
  type RunSources,
} from '@rucher/protocol';
import type { PresetValue } from './preset-registry.ts';
import {
  type ConfigLevels,
  effectiveRun,
  type KeySource,
  resolveConfig,
  sourceLabel,
} from './resolve.ts';
import type { Harness } from './schema.ts';

export type RunContext = 'fork' | 'cold' | 'promote';

export interface ChooseRunInput {
  kind: string;
  /** The kinds it extends, nearest first: their run.kinds keys come before run.default. */
  bases?: readonly string[] | undefined;
  context: RunContext;
  /** Harness, model and effort said at this launch. */
  said?: RunPair | undefined;
  step?: RunPair | undefined;
  preset?:
    | {
        name: string;
        where: string;
        run?: RunPair | undefined;
        /** The definition that sets a value, in words. */
        source: (value: PresetValue) => string;
      }
    | undefined;
  /** The main's run for a fork, the agent's for a promotion; unknown fields stay undefined. */
  parent?: RunPair | undefined;
  interface: string;
  /** The session's harness, which a run no config places stays on. */
  home?: string | undefined;
  config?: Omit<ConfigLevels, 'session'> | undefined;
  /** What each harness offers; what is left out is not checked. */
  catalogue?: Catalogue | ((harness: string) => Catalogue) | undefined;
  /** The job owner's pick, used when nothing else names a run and `run.allowed` is set. */
  pick?: RunPair | undefined;
  /** Who owns the job; the session unless an orchestrator does. */
  owner?: 'session' | 'orchestrator' | undefined;
  /**
   * A promotion that starts a new agent: keep this run when `run.allowed` acts and nothing else
   * names one.
   */
  keep?: RunPair | undefined;
}

export interface Catalogue {
  models?: readonly ModelInfo[] | undefined;
  efforts?: ((model: string) => readonly string[]) | undefined;
  /** Why no agent can run on this harness. */
  unavailable?: string | undefined;
}

export type RunIssueType =
  // A fork or a promotion asked to run on something else.
  | 'fixed'
  | 'unavailable-harness'
  | 'unknown-model'
  | 'unread-models'
  | 'untaken-effort'
  // No kind or preset to choose for.
  | 'definition'
  // The config cannot be read.
  | 'config'
  // run.allowed is set and the owner picked nothing, or something outside the list.
  | 'allowed';

export interface RunIssue {
  type: RunIssueType;
  field: 'harness' | 'model' | 'effort' | 'kind' | 'preset' | 'config';
  /** Where the value at fault comes from, in words. */
  source: string;
  message: string;
  code: RucherErrorCode;
  /** The harness's own, when it cannot run for now. */
  reason?: string | undefined;
}

export interface RunChoice {
  harness?: Harness | undefined;
  model?: string | undefined;
  effort?: Effort | undefined;
  /** Why each value, in words; null for a value left to the harness. */
  sources: RunSources;
  /** The config entry that places a cold agent. */
  entry?: { key: string; source: KeySource } | undefined;
  issues: RunIssue[];
}

const FIXED_BY: Record<'fork' | 'promote', string> = {
  fork: "A fork keeps the session's harness and model",
  promote: "A promotion keeps the agent's harness and model",
};

function untakenEffortText(model: string, effort: string, takes: readonly string[]): string {
  const list = takes.length ? `only ${takes.join(', ')}` : 'no effort';
  return `${model} does not take effort ${effort}: it takes ${list}`;
}

function catalogueOf(input: ChooseRunInput, harness: string | undefined): Catalogue | undefined {
  const { catalogue } = input;
  return typeof catalogue === 'function' ? catalogue(harness ?? DEFAULT_HARNESS) : catalogue;
}

export function harnessOffText(harness: string): string {
  return `${harness} is off in Harnesses. Choose another one, or turn it on.`;
}

export function harnessIsOff(config: ChooseRunInput['config'], harness: string): boolean {
  if (!config) return false;
  try {
    return resolveConfig(config).values.get(`harness.${harness}.enabled`) === false;
  } catch {
    return false;
  }
}

function offIssue(input: ChooseRunInput, choice: RunChoice): RunIssue | undefined {
  const harness = choice.harness ?? DEFAULT_HARNESS;
  if (!harnessIsOff(input.config, harness)) return undefined;
  const reason = harnessOffText(harness);
  return {
    type: 'unavailable-harness',
    field: 'harness',
    source: choice.sources.harness ?? 'launch',
    message: `${harness} cannot run ${input.kind}: ${reason}`,
    code: 'HARNESS_UNAVAILABLE',
    reason,
  };
}

function defined(pair: RunPair | undefined): RunPair {
  return Object.fromEntries(
    Object.entries(pair ?? {}).filter(([, value]) => value !== undefined),
  ) as RunPair;
}

// An alias and the id it stands for name one model.
function sameModel(models: readonly ModelInfo[], left: string, right: string): boolean {
  const id = (name: string) =>
    (modelNamed(models, name)?.resolved ?? name).replace(/\[[^\]]*\]$/, '').replace(/-\d{8}$/, '');
  return id(left) === id(right);
}

// An id has a version in it; an alias only means what the model list says.
function unresolved(models: readonly ModelInfo[], name: string): boolean {
  return !/\d/.test(name) && !modelNamed(models, name)?.resolved;
}

function pairText(harness: string | undefined, model: string | undefined): string {
  return [harness, model].filter(Boolean).join('/');
}

function namesRun(pair: RunPair | undefined): boolean {
  return !!(pair?.harness || pair?.model);
}

function allowedOf(input: ChooseRunInput): RunPair[] {
  if (input.kind === 'session' || input.context !== 'cold' || !input.config) return [];
  const list = resolveConfig(input.config).values.get('run.allowed');
  return Array.isArray(list) ? (list as RunPair[]) : [];
}

function allowedText(allowed: readonly RunPair[]): string {
  return allowed.map((pair) => pairText(pair.harness, pair.model)).join(', ');
}

function ownerWord(owner: ChooseRunInput['owner']): string {
  return owner === 'orchestrator' ? 'the orchestrator' : 'the session';
}

function matchesAllowed(
  entry: RunPair,
  pick: RunPair,
  models: readonly ModelInfo[] | undefined,
): boolean {
  if (entry.harness && pick.harness && entry.harness !== pick.harness) return false;
  if (!entry.model) return !pick.harness || !entry.harness || entry.harness === pick.harness;
  if (!pick.model) return false;
  return models?.length ? sameModel(models, entry.model, pick.model) : entry.model === pick.model;
}

function allowedPick(
  input: ChooseRunInput,
  allowed: readonly RunPair[],
): { run: RunPair } | { issue: string } | undefined {
  const pick = defined(input.pick);
  if (!namesRun(pick)) return undefined;
  const models = catalogueOf(input, pick.harness)?.models;
  const found = allowed.filter((entry) => matchesAllowed(entry, pick, models));
  const list = allowedText(allowed);
  const named = pairText(pick.harness, pick.model);
  if (!found.length) return { issue: `${named} is not in run.allowed: ${list}` };
  const harnesses = new Set(found.map((entry) => entry.harness).filter(Boolean));
  if (!pick.harness && harnesses.size > 1) {
    return { issue: `${named} matches more than one harness in run.allowed: name the harness` };
  }
  const exact = found.find(
    (entry) =>
      (!pick.harness || !entry.harness || entry.harness === pick.harness) &&
      !!entry.model &&
      !!pick.model &&
      (models?.length ? sameModel(models, entry.model, pick.model) : entry.model === pick.model) &&
      entry.model === pick.model,
  );
  const entry = exact ?? found.find((one) => one.model) ?? found[0]!;
  return {
    run: {
      harness: pick.harness ?? entry.harness,
      model: pick.model ?? entry.model,
      ...(pick.effort ? { effort: pick.effort } : {}),
    },
  };
}

/** The list a job owner picks from when nothing else names a run; empty when the list does not act. */
export function allowedRuns(input: Pick<ChooseRunInput, 'kind' | 'context' | 'config'>): RunPair[] {
  return allowedOf(input as ChooseRunInput);
}

interface Value<Field extends keyof RunPair> {
  value: NonNullable<RunPair[Field]>;
  why: string;
}

type Values = { [Field in keyof RunPair]?: Value<Field> | undefined };

// Another harness has its own models and efforts, so it keeps neither from below.
function over(
  below: Values,
  run: RunPair | undefined,
  why: (field: keyof RunPair) => string,
  { main = DEFAULT_HARNESS, kept }: { main?: string; kept?: Values } = {},
): Values {
  const moved = run?.harness && run.harness !== (below.harness?.value ?? main);
  const values: Values = moved ? { ...kept } : { ...below };
  for (const [field, value] of Object.entries(defined(run))) {
    Object.assign(values, { [field]: { value, why: why(field as keyof RunPair) } });
  }
  return values;
}

// What the preset, the step and the launch name, each over the ones before it.
function named(input: ChooseRunInput, base: Values, main?: string, kept?: Values) {
  const rule = { ...(main ? { main } : {}), ...(kept ? { kept } : {}) };
  const { preset } = input;
  const source = (field: keyof RunPair) => preset!.source(`run.${field}`);
  const under = over(over(base, preset?.run, source, rule), input.step, () => 'step', rule);
  return { under, top: over(under, input.said, () => 'launch', rule) };
}

type Levels = ReturnType<typeof named>;

// "The step asks claude-code/opus", naming only what that level wrote.
function asks(input: ChooseRunInput, from: 'launch' | 'step' | 'preset'): string {
  const run = { launch: input.said, step: input.step, preset: input.preset?.run }[from]!;
  const asked = pairText(run.harness, run.model);
  if (from !== 'preset') return `The ${from} asks ${asked}`;
  const { name, where } = input.preset!;
  return `Preset ${name} (${where}, run.harness) asks ${asked}`;
}

function levelOf(input: ChooseRunInput, field: 'harness' | 'model'): 'launch' | 'step' | 'preset' {
  if (input.said?.[field] !== undefined) return 'launch';
  return input.step?.[field] !== undefined ? 'step' : 'preset';
}

function wayOut(from: 'launch' | 'step' | 'preset'): string {
  const launch = 'launch with --harness claude-code';
  return from === 'launch' ? launch : `${launch} or change the ${from}`;
}

// Why a fork or a promotion cannot run as asked.
function fixedIssue(input: ChooseRunInput, { under, top }: Levels): RunIssue | undefined {
  const context = input.context as 'fork' | 'promote';
  const parent = input.parent ?? {};
  const said = defined(input.said);
  const issue = (field: 'harness' | 'model', message: string): RunIssue => ({
    type: 'fixed',
    field,
    source: top[field]!.why,
    message,
    code: 'RUN_FIXED',
  });
  const changed = (['harness', 'model'] as const).find(
    (field) => said[field] !== undefined && said[field] !== parent[field],
  );
  if (changed) {
    return issue(changed, `${FIXED_BY[context]}: no harness or model for ${input.kind} here`);
  }
  const models = catalogueOf(input, parent.harness)?.models ?? [];
  const main = parent.harness ?? DEFAULT_HARNESS;
  const harness = under.harness?.value;
  const model = top.model?.value;
  const otherHarness = !said.harness && !!harness && harness !== main;
  const otherModel =
    !said.model && !!model && (!parent.model || !sameModel(models, model, parent.model));
  if (!otherHarness && !otherModel) return undefined;
  const field = otherHarness ? 'harness' : 'model';
  const asked = pairText(harness ?? main, under.model?.value);
  const { preset } = input;
  const fromStep = input.step?.[field] !== undefined || !preset;
  const asking = fromStep
    ? `The step asks ${asked}`
    : `Preset ${preset.name} asks ${asked} (${preset.where}, run.${field})`;
  const way =
    context === 'fork'
      ? 'launch it with mode: cold'
      : `change the ${fromStep ? 'step' : 'preset'}, or start a new agent`;
  const alias =
    !otherHarness && model && parent.model
      ? [model, parent.model].find((name) => unresolved(models, name))
      : undefined;
  if (alias) {
    const other = alias === model ? parent.model : model;
    const why = models.length ? `does not say what ${alias} stands for` : 'was not read';
    return issue(
      field,
      `${asking}, but the account's model list ${why}, so ${alias} cannot be compared with ${other}: write the full id in the ${fromStep ? 'step' : 'preset'}, or ${way}`,
    );
  }
  if (context === 'promote') {
    const lead = `${FIXED_BY.promote}: no harness or model for ${input.kind} here`;
    return issue(field, `${lead} (${asking.replace(/^The/, 'the')}): ${way}`);
  }
  return issue(
    field,
    `${asking}, but a fork keeps the session's ${pairText(main, parent.model)}: ${way}`,
  );
}

function unavailable(input: ChooseRunInput, source: string, asking: string, way: string): RunIssue {
  return {
    type: 'unavailable-harness',
    field: 'harness',
    source,
    message: `${asking} for ${input.kind}: the claude-code interface runs the claude-code harness only; ${way}`,
    code: 'HARNESS_UNAVAILABLE',
  };
}

const runsHere = (input: ChooseRunInput, harness: string | undefined) =>
  input.interface !== 'claude-code' || harness === 'claude-code';

function inheritedRun(input: ChooseRunInput): RunChoice {
  const parent = input.parent ?? {};
  const level = named(input, {}, parent.harness);
  const { top } = level;
  const kept = input.context === 'fork' ? "the session's" : "the agent's";
  const effort = top.effort?.value ?? parent.effort;
  const fixed = fixedIssue(input, level);
  const issues = fixed ? [fixed] : [];
  if (top.harness && !runsHere(input, top.harness.value)) {
    const from = levelOf(input, 'harness');
    issues.push(unavailable(input, top.harness.why, asks(input, from), wayOut(from)));
  }
  return {
    ...defined(parent),
    ...(effort ? { effort } : {}),
    sources: {
      harness: top.harness?.why ?? kept,
      model: parent.model ? (top.model?.why ?? kept) : null,
      effort: effort ? (top.effort?.why ?? kept) : null,
    },
    issues,
  };
}

function configuredRun(input: ChooseRunInput): RunChoice {
  const configured = resolveConfig(input.config);
  const { pair, key, source, effort } = effectiveRun(configured, input.kind, input.bases);
  const at = (name: string) => `${name} (${sourceLabel(configured.sources.get(name)!)})`;
  // An entry that places the model may leave the harness to run.default.
  const holds = (configured.values.get(key) as RunPair).harness ? key : 'run.default';
  const signed = effort && `${effort.key} (${sourceLabel(effort.source)})`;
  const unplaced = !pair.model && configured.sources.get(holds)?.level === 'default';
  const home =
    unplaced && input.home !== pair.harness ? (input.home as Harness | undefined) : undefined;
  const base: Values = {
    harness: home
      ? { value: home, why: "the session's" }
      : pair.harness && { value: pair.harness, why: at(holds) },
    model: pair.model ? { value: pair.model, why: at(key) } : undefined,
    effort: effort && { value: effort.value, why: signed! },
  };
  // run.effort is written for no harness, so another one keeps it.
  const general = configured.values.get('run.effort') as Effort | undefined;
  const kept: Values = general ? { effort: { value: general, why: at('run.effort') } } : {};
  const allowed = allowedOf(input);
  const unspoken = !namesRun(input.said) && !namesRun(input.step) && !namesRun(input.preset?.run);
  const picked = allowed.length && unspoken ? allowedPick(input, allowed) : undefined;
  const pick = picked && 'run' in picked ? picked.run : undefined;
  const keep =
    allowed.length && unspoken && !namesRun(input.pick) && namesRun(input.keep)
      ? defined(input.keep)
      : undefined;
  const owner = ownerWord(input.owner);
  const placed = pick
    ? over(base, pick, () => owner, { kept })
    : keep
      ? over(base, keep, () => "the agent's", { kept })
      : undefined;
  const { top } = named(input, placed ?? base, undefined, kept);
  const harness = top.harness?.value;
  const model = top.model?.value;
  const sources: RunSources = {
    harness: top.harness!.why,
    model: top.model?.why ?? null,
    effort: top.effort?.why ?? null,
  };
  const issues: RunIssue[] = [];
  if (allowed.length && unspoken && !keep) {
    const list = allowedText(allowed);
    if (!namesRun(input.pick)) {
      issues.push({
        type: 'allowed',
        field: 'model',
        source: owner,
        message: `Pick a run from run.allowed for ${input.kind}: ${list}`,
        code: 'INVALID_INPUT',
      });
    } else if (picked && 'issue' in picked) {
      issues.push({
        type: 'allowed',
        field: input.pick?.model ? 'model' : 'harness',
        source: owner,
        message: picked.issue,
        code: 'INVALID_INPUT',
      });
    }
  }
  if (!runsHere(input, harness)) {
    const from = levelOf(input, 'harness');
    const set = input.said?.harness ?? input.step?.harness ?? input.preset?.run?.harness;
    issues.push(
      set
        ? unavailable(input, sources.harness, asks(input, from), wayOut(from))
        : unavailable(
            input,
            sources.harness,
            `${source.level} ${key} asks ${pairText(pair.harness, pair.model)}`,
            `launch with --harness claude-code or change ${key}`,
          ),
    );
  }
  return {
    ...(harness ? { harness } : {}),
    ...(model ? { model } : {}),
    ...(top.effort ? { effort: top.effort.value } : {}),
    sources,
    entry: { key, source },
    issues,
  };
}

function catalogueIssues(input: ChooseRunInput, choice: RunChoice): RunIssue[] {
  const catalogue = catalogueOf(input, choice.harness);
  const { effort, sources } = choice;
  const reason = catalogue?.unavailable;
  if (reason) {
    const harness = choice.harness ?? DEFAULT_HARNESS;
    return [
      {
        type: 'unavailable-harness',
        field: 'harness',
        source: sources.harness ?? 'launch',
        message: `${harness} cannot run ${input.kind}: ${reason}`,
        code: 'HARNESS_UNAVAILABLE',
        reason,
      },
    ];
  }
  // A refused fork is still checked against the model it was asked for.
  const refused = choice.issues.some(({ type }) => type === 'fixed');
  const model = (refused && input.said?.model) || choice.model;
  if (!catalogue) return [];
  // A cold agent with no model named runs the account's default one.
  const runs =
    model ??
    (input.context === 'cold' ? catalogue.models?.find((one) => one.default)?.id : undefined);
  if (!runs) return [];
  const issues: RunIssue[] = [];
  const takes = effort ? catalogue.efforts?.(runs) : undefined;
  if (takes && !takes.includes(effort!)) {
    issues.push({
      type: 'untaken-effort',
      field: 'effort',
      source: sources.effort!,
      message: untakenEffortText(runs, effort!, takes),
      code: 'INVALID_INPUT',
    });
  }
  const { models } = catalogue;
  if (model && models && !modelNamed(models, model)) {
    issues.push({
      type: models.length ? 'unknown-model' : 'unread-models',
      field: 'model',
      source: sources.model ?? 'launch',
      message: models.length
        ? `${model} is not in the account's model list`
        : `The model list could not be read: ${model} and its effort are not checked`,
      code: 'INVALID_INPUT',
    });
  }
  return issues;
}

// A model said as `harness/model`, the way the config writes a run.
function pairApart(pair: RunPair | undefined, inherited: boolean): RunPair | undefined {
  const [prefix, ...rest] = pair?.model?.split('/') ?? [];
  const harness = HARNESS_IDS.find((id) => id === prefix);
  if (!pair || !harness || !rest.length || (pair.harness && pair.harness !== harness)) return pair;
  return { ...pair, ...(inherited ? {} : { harness }), model: rest.join('/') };
}

function saidApart(input: ChooseRunInput): ChooseRunInput {
  const prefix = input.said?.model?.split('/')[0];
  const harness = HARNESS_IDS.find((id) => id === prefix);
  const inherited =
    input.context !== 'cold' && harness === (input.parent?.harness ?? DEFAULT_HARNESS);
  return {
    ...input,
    said: pairApart(input.said, inherited),
    pick: pairApart(input.pick, false),
    keep: pairApart(input.keep, false),
  };
}

/**
 * Harness, model and effort, each with why: what was said, else the step, else the preset, else the
 * config, or the parent's for a fork and a promotion. A value that cannot run is an issue, not a
 * throw.
 */
export function chooseRun(asked: ChooseRunInput): RunChoice {
  const parsed = saidApart(asked);
  const allowed = allowedOf(parsed);
  // An empty list leaves the launch's harness and model as said.
  const input =
    !allowed.length && !namesRun(parsed.said) && namesRun(parsed.pick)
      ? { ...parsed, said: { ...parsed.said, ...defined(parsed.pick) } }
      : parsed;
  const choice = input.context === 'cold' ? configuredRun(input) : inheritedRun(input);
  const off = offIssue(input, choice);
  if (off) choice.issues.push(off);
  else choice.issues.push(...catalogueIssues(input, choice));
  return choice;
}

/**
 * Why `harness` cannot be picked, worded for one who has asked for nothing yet; undefined when it
 * can. Its own reason comes before a rule a change of mode would lift.
 */
export function harnessRefusal(input: ChooseRunInput, harness: string): string | undefined {
  if (harnessIsOff(input.config, harness)) return harnessOffText(harness);
  const own = catalogueOf(input, harness)?.unavailable;
  if (own) return own;
  if (!runsHere(input, harness)) return "this session's interface runs claude-code only";
  const kept = input.parent?.harness ?? DEFAULT_HARNESS;
  if (input.context === 'cold' || harness === kept) return undefined;
  return input.context === 'fork'
    ? `a fork keeps the session's ${kept}: set the mode to cold`
    : `a continued step keeps its agent's ${kept}`;
}

/** Throws what stops a launch; an effort or a model the account lacks does not. */
export function requireRun(choice: RunChoice): RunChoice {
  const issue = choice.issues.find(
    ({ type }) => type === 'fixed' || type === 'unavailable-harness' || type === 'allowed',
  );
  if (issue) throw new RucherError(issue.code, issue.message);
  return choice;
}
