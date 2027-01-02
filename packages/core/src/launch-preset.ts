import {
  type AgentMode,
  AgentModeSchema,
  type Level,
  type LaunchSources,
  type PresetSnapshot,
  PresetSnapshotSchema,
  RucherError,
  type RunPair,
} from '@rucher/protocol';
import { presetText, presetValues, type PresetValue } from '@rucher/config';
import type { Carnet } from './carnet.ts';
import { definitions } from './config.ts';

export interface LaunchPreset {
  name: string;
  path?: string | undefined;
  layer: string;
  kind: string;
  run?: RunPair | undefined;
  mode?: AgentMode | undefined;
  level?: Level | undefined;
  text: string;
  warnings: string[];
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
    level: resolved.value.level,
    text: presetText(resolved),
    warnings: registry.warnings
      .filter((warning) => warning.name === name && warning.about === 'text')
      .map((warning) => `Preset ${name}, ${warning.message}`),
    source: (key) => `preset ${name} (${sources.get(key)?.layer ?? resolved.layer})`,
  };
}

export function presetSnapshot(preset: LaunchPreset, sources: LaunchSources): PresetSnapshot {
  const { source: _source, warnings: _warnings, ...rest } = preset;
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

/** The preset as the run resolution reads it. */
export function runPreset({ name, path, layer, run, source }: LaunchPreset) {
  return { name, where: path ?? `${layer} layer`, run, source };
}
