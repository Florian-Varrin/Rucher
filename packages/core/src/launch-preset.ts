import {
  type AgentMode,
  AgentModeSchema,
  DEFAULT_HARNESS,
  type Effort,
  type LaunchSources,
  type ModelInfo,
  modelNamed,
  type PresetSnapshot,
  PresetSnapshotSchema,
  RucherError,
  type RunPair,
} from '@rucher/protocol';
import {
  effectiveRun,
  kindBases,
  mergeRun,
  presetText,
  presetValues,
  type PresetValue,
  type ResolvedRun,
  resolveConfig,
  resolveRun,
  sourceLabel,
} from '@rucher/config';
import type { Carnet } from './carnet.ts';
import { configLevels, definitions } from './config.ts';

export interface LaunchPreset {
  name: string;
  path?: string | undefined;
  layer: string;
  kind: string;
  run?: RunPair | undefined;
  mode?: AgentMode | undefined;
  text: string;
  // Each value's definition, as the launch names it.
  source: (key: PresetValue) => string;
}

/** The preset a launch names, refused with its file and key when any definition of it is wrong. */
export function launchPreset(carnet: Carnet, name: string): LaunchPreset {
  const registry = definitions(carnet.env, carnet.workspace).presets();
  const problems = registry.problems.filter((problem) => problem.name === name);
  if (problems.length) {
    throw new RucherError(
      'INVALID_PRESET',
      problems
        .map(
          (problem) =>
            `Preset ${name} (${problem.path ?? `${problem.layer} layer`}): ${problem.message}`,
        )
        .join('\n'),
    );
  }
  const resolved = registry.resolved.get(name);
  if (!resolved) {
    throw new RucherError('INVALID_PRESET', `No preset named ${name}: see rucher presets list`);
  }
  const sources = new Map(presetValues(resolved).map((entry) => [entry.key, entry.source]));
  return {
    name,
    path: resolved.path,
    layer: resolved.layer,
    kind: resolved.value.kind!,
    run: resolved.value.run,
    mode: resolved.value.mode,
    text: presetText(resolved),
    source: (key) => `preset ${name} (${sources.get(key)?.layer ?? resolved.layer})`,
  };
}

export function presetSnapshot(preset: LaunchPreset, sources: LaunchSources): PresetSnapshot {
  const { source: _source, ...rest } = preset;
  return PresetSnapshotSchema.parse({ ...rest, sources });
}

/** Said at launch, then the step, then the preset, then the kind. */
export function presetMode(input: {
  preset: LaunchPreset;
  kind: string;
  kindMode: AgentMode;
  asked?: AgentMode | undefined;
  step?: string | undefined;
  // Why the session cannot fork now.
  noFork?: string | null | undefined;
}): string {
  const { preset, asked } = input;
  const step = AgentModeSchema.safeParse(input.step).data;
  const wanted = asked ?? step ?? preset.mode ?? input.kindMode;
  if (input.noFork && wanted === 'fork') return `no fork: ${input.noFork}`;
  if (asked) return 'launch';
  if (step) return 'step';
  return preset.mode ? preset.source('mode') : `kind ${input.kind}`;
}

function defined(pair: RunPair): RunPair {
  return Object.fromEntries(Object.entries(pair).filter(([, value]) => value !== undefined));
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

function pairText(harness: string, model: string | undefined): string {
  return model ? `${harness}/${model}` : harness;
}

export interface PresetRunInput {
  carnet: Carnet;
  preset: LaunchPreset;
  kind: string;
  mode: AgentMode;
  // Harness, model and effort said at this launch.
  said: RunPair;
  step?: RunPair | undefined;
  // The main's run, for a fork.
  parent: RunPair;
  models?: readonly ModelInfo[] | undefined;
}

export interface PresetRun {
  run: ResolvedRun;
  sources: Omit<LaunchSources, 'mode'>;
}

export function presetRun(input: PresetRunInput): PresetRun {
  const { carnet, preset, kind, mode, parent } = input;
  const said = defined(input.said);
  const step = defined(input.step ?? {});
  const under = mergeRun(preset.run, step);
  const merged = mergeRun(under, said);
  const bases = kindBases(carnet.kinds(), kind);
  // Where a value the launch did not say comes from, when the step or the preset sets it.
  const written = (field: keyof RunPair): string | undefined => {
    if (merged[field] === undefined) return undefined;
    if (said[field] !== undefined) return 'launch';
    if (step[field] !== undefined) return 'step';
    return preset.source(`run.${field}`);
  };

  if (mode === 'fork') {
    const main = parent.harness ?? DEFAULT_HARNESS;
    const otherHarness = !said.harness && !!under.harness && under.harness !== main;
    const otherModel =
      !said.model &&
      !!merged.model &&
      (!parent.model || !sameModel(input.models ?? [], merged.model, parent.model));
    if (otherHarness || otherModel) {
      const key = otherHarness ? 'run.harness' : 'run.model';
      const where = preset.path ?? `${preset.layer} layer`;
      const asks = `Preset ${preset.name} asks ${pairText(under.harness ?? main, under.model)} (${where}, ${key})`;
      const models = input.models ?? [];
      const alias =
        !otherHarness && merged.model && parent.model
          ? [merged.model, parent.model].find((name) => unresolved(models, name))
          : undefined;
      if (alias) {
        const other = alias === merged.model ? parent.model : merged.model;
        const why = models.length ? `does not say what ${alias} stands for` : 'was not read';
        throw new RucherError(
          'RUN_FIXED',
          `${asks}, but the account's model list ${why}, so ${alias} cannot be compared with ${other}: write the full id in the preset, or launch it with mode: cold`,
        );
      }
      throw new RucherError(
        'RUN_FIXED',
        `${asks}, but a fork keeps the session's ${pairText(main, parent.model)}: launch it with mode: cold`,
      );
    }
  }

  const config = mode === 'cold' ? configLevels(carnet.env, carnet.workspace) : undefined;
  let run: ResolvedRun;
  try {
    const override = mode === 'cold' ? merged : said;
    run = resolveRun({
      kind,
      bases,
      context: mode,
      override: { harness: override.harness, model: override.model },
      effort: said.effort,
      stepEffort: merged.effort,
      parent,
      interface: 'claude-code',
      config,
    });
  } catch (error) {
    const fromPreset = !said.harness && !step.harness && !!preset.run?.harness;
    if (!(error instanceof RucherError) || !fromPreset) throw error;
    throw new RucherError(
      error.code,
      `Preset ${preset.name} (${preset.path ?? `${preset.layer} layer`}, run.harness): ${error.message}`,
    );
  }

  // An entry that places the model may leave the harness to run.default.
  const inherited = (field: 'harness' | 'model') => {
    if (mode !== 'cold') return "the session's";
    const resolved = resolveConfig(config);
    const { key } = effectiveRun(resolved, kind, bases);
    const entry = resolved.values.get(key) as RunPair;
    const holds = field === 'model' || entry.harness ? key : 'run.default';
    return `${holds} (${sourceLabel(resolved.sources.get(holds)!)})`;
  };
  const effort: Effort | undefined = run.effort;
  const effortSource = effort ? (written('effort') ?? run.effortSource!) : null;
  return {
    run: { ...run, ...(effortSource ? { effortSource } : {}) },
    sources: {
      harness: written('harness') ?? inherited('harness'),
      model: run.model ? (written('model') ?? inherited('model')) : null,
      effort: effortSource,
    },
  };
}
