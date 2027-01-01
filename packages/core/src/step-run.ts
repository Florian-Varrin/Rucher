import {
  chooseRun,
  type ChooseRunInput,
  type Harness,
  harnessRefusal,
  kindBases,
  type RunChoice,
  type RunIssue,
} from '@rucher/config';
import {
  type AgentMode,
  defaultLevel,
  type Effort,
  type Level,
  type KindDefinition,
  type ModelInfo,
  RucherError,
  type RunPair,
  type Step,
} from '@rucher/protocol';
import type { FrozenStep } from '@rucher/carnet';
import type { Carnet } from './carnet.ts';
import { configLevels } from './config.ts';
import { harnessCatalogue } from './harnesses/served.ts';
import { type LaunchPreset, launchPreset, runPreset } from './launch-preset.ts';

export interface StepRunHost {
  models?: readonly ModelInfo[] | undefined;
  efforts?: ((model: string) => readonly Effort[]) | undefined;
  // Why the session cannot fork.
  forkUnavailable?: string | null | undefined;
}

export interface StepRun extends Partial<RunChoice> {
  kind?: string | undefined;
  mode?: AgentMode | undefined;
  level?: Level | undefined;
  issues: RunIssue[];
  // Why the step could not be given this harness.
  refusalOf?: (harness: string) => string | undefined;
}

// Reported as an issue, unless it is a fault of this code.
function failed(
  type: 'definition' | 'config',
  field: RunIssue['field'],
  source: string,
  error: unknown,
): RunIssue {
  if (!(error instanceof RucherError)) throw error;
  return { type, field, source, message: error.message, code: error.code };
}

/** What an approved step runs on: what was stored, no config, preset nor kind read again. */
export function frozenStepRun({ step }: FrozenStep): StepRun {
  return {
    kind: step.kind,
    level: step.level,
    mode: step.mode,
    harness: step.run?.harness as RunChoice['harness'],
    model: step.run?.model,
    effort: step.run?.effort as RunChoice['effort'],
    issues: [],
  };
}

/**
 * What a step would run on, launching nothing. `continued` is the run of the agent a `continue` step
 * takes over.
 */
export function chooseStepRun(
  carnet: Carnet,
  session: string,
  step: Step,
  host: StepRunHost = {},
  continued?: RunPair,
): StepRun {
  let field: 'preset' | 'kind' = 'preset';
  let preset: LaunchPreset | undefined;
  let kind: string;
  let kindDef: KindDefinition;
  try {
    preset = step.preset === undefined ? undefined : launchPreset(carnet, step.preset);
    field = 'kind';
    kind = step.kind ?? preset!.kind;
    kindDef = carnet.kindDefinition(kind);
  } catch (error) {
    const source = field === 'preset' || step.kind === undefined ? `preset ${step.preset}` : 'step';
    return { issues: [failed('definition', field, source, error)] };
  }
  const level = step.level ?? preset?.level ?? defaultLevel(kindDef.access, kindDef.level);
  try {
    // A step starts cold on its brief, when its kind has an agent for that.
    const wanted = step.mode ?? preset?.mode ?? (kindDef.root ? 'cold' : kindDef.mode);
    const mode = wanted === 'fork' && host.forkUnavailable ? 'cold' : wanted;
    const context = step.continue === undefined ? mode : 'promote';
    const main = carnet.sessions.require(session);
    const parent = continued ?? {
      harness: (main.harness ?? undefined) as Harness | undefined,
      model: main.model ?? undefined,
      effort: (main.effort ?? undefined) as Effort | undefined,
    };
    const input: ChooseRunInput = {
      kind,
      bases: kindBases(carnet.kinds(), kind),
      context,
      step: step.run,
      preset: preset && runPreset(preset),
      parent: context === 'cold' ? undefined : parent,
      interface: main.interface,
      config: configLevels(carnet.env, carnet.workspace, { strict: context === 'cold' }),
      home: main.harness ?? undefined,
      catalogue: harnessCatalogue(main, host),
      owner: 'session',
    };
    return {
      kind,
      level,
      ...(context === 'promote' ? {} : { mode }),
      ...chooseRun(input),
      refusalOf: (harness) => harnessRefusal(input, harness),
    };
  } catch (error) {
    return { kind, level, issues: [failed('config', 'config', 'config', error)] };
  }
}
