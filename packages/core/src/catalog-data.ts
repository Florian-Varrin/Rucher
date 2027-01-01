import {
  KIND_DEFAULTS,
  type KindFields,
  type KindsListResultSchema,
  type KindsShowResultSchema,
  type PresetFields,
  type PresetRowSchema,
  type PresetsListResultSchema,
  type PresetsShowResultSchema,
  RucherError,
} from '@rucher/protocol';
import {
  type KindRegistry,
  kindSnapshot,
  type PresetRegistry,
  presetText,
  requireKind,
  type Resolved,
} from '@rucher/config';
import { readFile } from '@rucher/system';
import type * as z from 'zod/v4';

// The kinds a workspace resolves, as the protocol's reads return them.

type Registry = KindRegistry;

function definitionRow(registry: Registry, name: string) {
  const definition = registry.top.get(name)!;
  const resolved = registry.resolved.get(name);
  return {
    name,
    layer: resolved?.layer ?? definition.layer,
    extends: resolved ? (resolved.chain[0]?.extends ?? null) : (definition.extends ?? null),
    path: resolved ? (resolved.path ?? null) : (definition.path ?? null),
    valid: resolved !== undefined,
  };
}

function fileOf(own: {
  layer: string;
  extends?: string | undefined;
  value?: unknown;
  body: string;
}) {
  if (own.layer === 'built-in' || own.value === undefined) return null;
  return {
    extends: own.extends ?? null,
    fields: { ...(own.value as Record<string, unknown>) },
    body: own.body,
  };
}

function chainOf(resolved: Resolved<unknown>) {
  return resolved.chain.map((definition) => ({
    name: definition.name,
    layer: definition.layer,
    path: definition.path ?? null,
  }));
}

function rawOf(path: string | null | undefined): string | null {
  if (!path) return null;
  try {
    return readFile(path);
  } catch {
    return null;
  }
}

export function presetRow(
  registry: PresetRegistry,
  name: string,
  merged?: Resolved<PresetFields>,
): z.infer<typeof PresetRowSchema> {
  const refused = new Set(registry.problems.map((problem) => problem.name));
  const resolved = merged ?? registry.resolved.get(name);
  const definition = registry.top.get(name);
  return {
    name,
    layer: resolved?.layer ?? definition?.layer ?? 'user',
    path: (resolved ? resolved.path : definition?.path) ?? null,
    valid: !!registry.resolved.get(name) && !refused.has(name),
    kind: resolved?.value.kind ?? null,
    mode: resolved?.value.mode ?? null,
    run: typeof resolved?.value.run === 'object' ? resolved.value.run : null,
    level: resolved?.value.level ?? null,
    text: resolved ? presetText(resolved) : '',
  };
}

export function presetsListData(registry: PresetRegistry): z.infer<typeof PresetsListResultSchema> {
  const problem = (found: PresetRegistry['problems'][number]) => ({
    ...(found.name ? { name: found.name } : {}),
    layer: found.layer,
    path: found.path ?? null,
    message: found.message,
  });
  return {
    presets: [...registry.top.keys()].sort().map((name) => presetRow(registry, name)),
    problems: registry.problems.map(problem),
    warnings: registry.warnings.map(problem),
  };
}

export function kindsListData(kinds: KindRegistry): z.infer<typeof KindsListResultSchema> {
  return {
    defaults: structuredClone(KIND_DEFAULTS),
    kinds: [...kinds.top.keys()].map((name) => {
      const resolved = kinds.resolved.get(name);
      const snapshot = resolved && kindSnapshot(resolved);
      return {
        ...definitionRow(kinds, name),
        abbr: snapshot?.abbr ?? null,
        mode: snapshot?.mode ?? null,
        access: snapshot?.access ?? null,
        target: snapshot?.target ?? null,
        problems: kinds.problems.some((problem) => problem.name === name),
      };
    }),
  };
}

const KIND_FIELDS = [
  'abbr',
  'mode',
  'access',
  'target',
  'produces',
  'supervisor',
  'then',
] as const satisfies readonly (keyof KindFields)[];

const KIND_SOURCE_KEYS = [...KIND_FIELDS, 'contract'] as const;

function emptySources(): Record<(typeof KIND_SOURCE_KEYS)[number], string | null> {
  return Object.fromEntries(KIND_SOURCE_KEYS.map((key) => [key, null])) as Record<
    (typeof KIND_SOURCE_KEYS)[number],
    string | null
  >;
}

/** The definition of the chain each field comes from; null when none sets it. */
export function kindSources(
  resolved: Resolved<KindFields>,
): Record<(typeof KIND_SOURCE_KEYS)[number], string | null> {
  const setBy = (key: keyof KindFields) =>
    resolved.chain.find((definition) => definition.value?.[key] !== undefined)?.name ?? null;
  return {
    ...(Object.fromEntries(KIND_FIELDS.map((key) => [key, setBy(key)])) as Record<
      (typeof KIND_FIELDS)[number],
      string | null
    >),
    contract: resolved.chain.find((definition) => definition.body)?.name ?? null,
  };
}

export function kindsShowData(
  kinds: KindRegistry,
  name: string,
): z.infer<typeof KindsShowResultSchema> {
  const top = kinds.top.get(name);
  const resolved = kinds.resolved.get(name);
  if (!resolved || (top && (resolved.path ?? null) !== (top.path ?? null))) {
    if (!top) requireKind(kinds, name);
    return {
      kind: null,
      path: top?.path ?? null,
      chain: top ? [{ name: top.name, layer: top.layer, path: top.path ?? null }] : [],
      sources: emptySources(),
      file: top ? fileOf(top) : null,
      raw: rawOf(top?.path),
      valid: false,
    };
  }
  const kind = requireKind(kinds, name);
  return {
    kind,
    path: resolved.path ?? null,
    chain: chainOf(resolved),
    sources: kindSources(resolved),
    file: fileOf(resolved.chain[0]!),
    raw: rawOf(resolved.path),
    valid: true,
  };
}

const PRESET_SOURCE_KEYS = ['kind', 'run', 'mode', 'level', 'text'] as const;

function emptyPresetSources(): Record<(typeof PRESET_SOURCE_KEYS)[number], string | null> {
  return Object.fromEntries(PRESET_SOURCE_KEYS.map((key) => [key, null])) as Record<
    (typeof PRESET_SOURCE_KEYS)[number],
    string | null
  >;
}

export function presetSources(
  resolved: Resolved<PresetFields>,
): Record<(typeof PRESET_SOURCE_KEYS)[number], string | null> {
  const setBy = (key: 'kind' | 'mode' | 'level' | 'run') =>
    resolved.chain.find((definition) => definition.value?.[key] !== undefined)?.name ?? null;
  return {
    kind: setBy('kind'),
    run: setBy('run'),
    mode: setBy('mode'),
    level: setBy('level'),
    text: resolved.chain.find((definition) => definition.body)?.name ?? null,
  };
}

export function presetsShowData(
  registry: PresetRegistry,
  name: string,
): Omit<z.infer<typeof PresetsShowResultSchema>, 'choices' | 'warnings'> & {
  warnings?: string[];
} {
  const top = registry.top.get(name);
  const resolved = registry.resolved.get(name);
  if (!resolved || (top && (resolved.path ?? null) !== (top.path ?? null))) {
    if (!top) {
      throw new RucherError('INVALID_PRESET', `No preset named ${name}: see rucher presets list`);
    }
    return {
      preset: {
        ...presetRow(registry, name),
        layer: top.layer,
        path: top.path ?? null,
        valid: false,
        text: top.body,
      },
      path: top.path ?? null,
      chain: [{ name: top.name, layer: top.layer, path: top.path ?? null }],
      sources: emptyPresetSources(),
      file: fileOf(top),
      raw: rawOf(top.path),
      valid: false,
    };
  }
  return {
    preset: presetRow(registry, name),
    path: resolved.path ?? null,
    chain: chainOf(resolved),
    sources: presetSources(resolved),
    file: fileOf(resolved.chain[0]!),
    raw: rawOf(resolved.path),
    valid: true,
  };
}
