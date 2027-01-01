import {
  DEFAULT_HARNESS,
  type PresetFields,
  PresetFieldsSchema,
  PresetRunObjectSchema,
  type RunPair,
} from '@rucher/protocol';
import type * as z from 'zod/v4';
import { BUILT_IN_PRESETS } from './generated/presets.ts';
import { type KindRegistry, kindRoot } from './kind-registry.ts';
import {
  type Definition,
  type DefinitionOwner,
  definitionDirectories,
  type DraftFile,
  type Layered,
  type LayerProblem,
  loadLayered,
  type Resolved,
} from './layers.ts';
import { removedWorkflowSentence, WORKFLOWS_REMOVED } from './removed-workflows.ts';

export const PRESETS_DIRECTORY = 'presets';

export interface BuiltInPreset {
  name: string;
  fields: PresetFields;
  text: string;
}

/** The body of a preset's definition is its text, replaced whole by a child that has one. */
export type PresetRegistry = Layered<PresetFields> & {
  /** Of presets that resolve. */
  warnings: PresetWarning[];
};

export type PresetWarning = LayerProblem & {
  /** `command`: a command or skill file has the name. `text`: a built-in preset's text is replaced. */
  about: 'command' | 'text';
};

const TEXT_REPLACED =
  'replaces the built-in text and its final verify step: ask for a verify step in yours if you want one';

const TEXT_DROPPED = 'has none, so the built-in text and its final verify step are gone';

/** Slash command names, each with what holds it. */
export interface PresetCommandNames {
  /** No preset resolves under one of these. */
  shipped: ReadonlyMap<string, string>;
  /** A file anyone may add, so it only warns. */
  files: ReadonlyMap<string, string>;
}

function issueTexts(issues: readonly z.core.$ZodIssue[], prefix: string[] = []): string[] {
  return issues.flatMap((issue) => {
    const path = [...prefix, ...issue.path.map(String)];
    if (issue.code === 'unrecognized_keys') {
      return issue.keys.map((key) =>
        key === 'workflow'
          ? `workflow: ${WORKFLOWS_REMOVED}`
          : `unknown key ${[...path, key].join('.')}`,
      );
    }
    return [path.length ? `${path.join('.')}: ${issue.message}` : issue.message];
  });
}

function presetFields(meta: Record<string, unknown>): PresetFields {
  const { run, ...rest } = meta;
  const problems: string[] = [];
  if (run !== null && typeof run === 'object' && !Array.isArray(run)) {
    const object = PresetRunObjectSchema.safeParse(run);
    if (!object.success) problems.push(...issueTexts(object.error.issues, ['run']));
  } else if (run !== undefined && (typeof run !== 'string' || !run)) {
    problems.push('run: harness/model, or { harness, model, effort }');
  }
  const parsed = PresetFieldsSchema.safeParse(problems.length ? rest : meta);
  if (!parsed.success) problems.push(...issueTexts(parsed.error.issues));
  if (problems.length) throw new Error(problems.join('; '));
  return parsed.data!;
}

function presetFieldsPartial(meta: Record<string, unknown>): PresetFields {
  const fields: Record<string, unknown> = {};
  for (const [key, schema] of Object.entries(PresetFieldsSchema.shape)) {
    if (meta[key] === undefined) continue;
    const parsed = schema.safeParse(meta[key]);
    if (parsed.success) fields[key] = parsed.data;
  }
  return fields as PresetFields;
}

// Another harness has its own models and efforts, so none of the base's is kept.
export function mergeRun(base: RunPair | undefined, child: RunPair): RunPair {
  const moved = child.harness && child.harness !== (base?.harness ?? DEFAULT_HARNESS);
  return moved ? child : { ...base, ...child };
}

function presetProblems(fields: PresetFields, kinds: KindRegistry): string[] {
  const { kind, mode } = fields;
  if (!kind) return ['kind is required'];
  const resolved = kinds.resolved.get(kind);
  if (!resolved) {
    return [
      kinds.top.has(kind)
        ? `kind: ${kind} is invalid, see rucher kinds check`
        : kinds.removed?.().has(kind)
          ? `kind: ${removedWorkflowSentence(kind)}`
          : `kind: no kind named ${kind}`,
    ];
  }
  if (mode === 'cold' && !kindRoot(resolved)) {
    return [`mode: cold needs a built-in kind in the extends chain of ${kind}`];
  }
  return [];
}

/** Built-in, user then workspace presets. */
export function loadPresets(
  kinds: KindRegistry,
  userFolder: string,
  workspace?: DefinitionOwner | null,
  commands: PresetCommandNames = { shipped: new Map(), files: new Map() },
  draft?: DraftFile,
): PresetRegistry {
  const { shipped, files } = commands;
  const layered = loadLayered<PresetFields>({
    builtIns: BUILT_IN_PRESETS.map((preset) => ({
      name: preset.name,
      value: preset.fields,
      body: preset.text,
    })),
    directories: definitionDirectories(PRESETS_DIRECTORY, userFolder, workspace),
    parse: presetFields,
    parsePartial: presetFieldsPartial,
    merge: (base, child) => ({
      ...base,
      ...child,
      ...(child.run ? { run: mergeRun(base.run, child.run) } : {}),
    }),
    check: (fields) => presetProblems(fields, kinds),
    checkAll: (resolved) =>
      [...resolved.keys()]
        .filter((name) => shipped.has(name))
        .map((name) => ({ name, message: `name: /${name} is already ${shipped.get(name)}` })),
    fallback: true,
    draft,
    // What it checks against, kinds and commands, is not in its own folders.
    uncached: true,
  });
  const builtIns = new Map(BUILT_IN_PRESETS.map((preset) => [preset.name, preset.text.trim()]));
  const warnings = [...layered.resolved.values()].flatMap((resolved) => {
    const { name, layer, path } = resolved;
    const found: PresetWarning[] = [];
    if (files.has(name)) {
      const message = `name: /${name} is also ${files.get(name)}`;
      found.push({ about: 'command', name, layer, path, message });
    }
    const source = textSource(resolved);
    const builtIn = builtIns.get(name);
    if (builtIn !== undefined && source?.body.trim() !== builtIn) {
      const { layer, path } = source ?? resolved;
      const message = `text: ${source ? TEXT_REPLACED : TEXT_DROPPED}`;
      found.push({ about: 'text', name, layer, path, message });
    }
    return found;
  });
  return { ...layered, warnings };
}

function textSource(resolved: Resolved<PresetFields>): Definition<PresetFields> | undefined {
  return resolved.chain.find((definition) => definition.body);
}

export function presetText(resolved: Resolved<PresetFields>): string {
  return textSource(resolved)?.body ?? '';
}

export const PRESET_VALUES = [
  'kind',
  'run.harness',
  'run.model',
  'run.effort',
  'mode',
  'level',
  'text',
] as const;
export type PresetValue = (typeof PRESET_VALUES)[number];

function valueOf(fields: PresetFields | undefined, key: Exclude<PresetValue, 'text'>) {
  if (key === 'kind' || key === 'mode') return fields?.[key];
  if (key === 'level') return fields?.level?.toString();
  return fields?.run?.[key.slice('run.'.length) as keyof RunPair];
}

/** Each value a preset resolves to, with the definition of its chain that sets it. */
export function presetValues(
  resolved: Resolved<PresetFields>,
): { key: PresetValue; value: string; source: Definition<PresetFields> }[] {
  return PRESET_VALUES.flatMap((key) => {
    const value = key === 'text' ? presetText(resolved) : valueOf(resolved.value, key);
    const source = resolved.chain.find((definition) =>
      key === 'text' ? definition.body : valueOf(definition.value, key) !== undefined,
    );
    return value && source ? [{ key, value, source }] : [];
  });
}
