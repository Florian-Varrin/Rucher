import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { DEFINITION_LAYERS, DEFINITION_NAME, type DefinitionLayer } from '@rucher/protocol';
import { parseFrontmatter } from './frontmatter.ts';

/** Anything whose definition folder holds a workspace layer. */
export interface DefinitionOwner {
  definition: string;
}

export const LAYERS = DEFINITION_LAYERS;
export type Layer = DefinitionLayer;

export interface Definition<T> {
  name: string;
  layer: Layer;
  path?: string | undefined;
  extends?: string | undefined;
  /** Own values, before extends; undefined when the file is invalid. */
  value?: T | undefined;
  body: string;
  error?: string | undefined;
  /** On an invalid file, the fields that do parse; only for what `merged` shows. */
  partial?: T | undefined;
}

export interface Resolved<T> {
  name: string;
  layer: Layer;
  path?: string | undefined;
  body: string;
  value: T;
  /** The definition first, then each base it extends. */
  chain: Definition<T>[];
}

export interface LayerProblem {
  name?: string | undefined;
  layer: Layer;
  path?: string | undefined;
  message: string;
}

export interface Layered<T> {
  /** The definition each name resolves to: the one of the highest layer. */
  top: Map<string, Definition<T>>;
  resolved: Map<string, Resolved<T>>;
  problems: LayerProblem[];
  /** Every definition read, of every layer. */
  all: Definition<T>[];
  /** Each definition merged with its bases, whatever its checks said of it. */
  merged: Map<Definition<T>, Resolved<T>>;
}

/** A definition checked before it is written: read in place of the file at its path, or as a new one. */
export interface DraftFile {
  path: string;
  source: string;
}

export interface LayeredOptions<T> {
  builtIns: { name: string; extends?: string; value: T; body?: string }[];
  directories: { layer: Exclude<Layer, 'built-in'>; path: string }[];
  /** Frontmatter minus name and extends; throws with a message on invalid values. */
  parse: (meta: Record<string, unknown>, path: string) => T;
  /** The fields of the frontmatter that do parse, the others dropped; never throws. */
  parsePartial?: (meta: Record<string, unknown>) => T;
  merge: (base: T, child: T) => T;
  /** Problems of a resolved definition, which then stops resolving. */
  check?: (value: T, name: string, resolved: Resolved<T>) => string[];
  /** Problems between definitions, once every name is resolved; each named one stops resolving. */
  checkAll?: (resolved: ReadonlyMap<string, Resolved<T>>) => { name: string; message: string }[];
  /** A name whose definition is invalid resolves to the valid one of the layer below, if any. */
  fallback?: boolean;
  /** Other folders this load reads, included in the cache key. */
  reads?: readonly string[];
  draft?: DraftFile | undefined;
  /** Never cached, as a load with a draft: what it depends on is not all on disk. */
  uncached?: boolean | undefined;
}

const NAME = DEFINITION_NAME;

/** The user's and the workspace's folders of one kind of definition, under the user's config folder. */
export function definitionDirectories(
  directory: string,
  userFolder: string,
  workspace?: DefinitionOwner | null,
): { layer: 'user' | 'workspace'; path: string }[] {
  return [
    { layer: 'user', path: join(userFolder, directory) },
    ...(workspace
      ? [{ layer: 'workspace' as const, path: join(workspace.definition, directory) }]
      : []),
  ];
}

function fileDefinition<T>(
  layer: Layer,
  path: string,
  parse: LayeredOptions<T>['parse'],
  draft: DraftFile | undefined,
  parsePartial?: LayeredOptions<T>['parsePartial'],
): Definition<T> {
  const fallbackName = basename(path, '.md');
  // A parse error after the name is read still replaces that name, not the file name.
  let declaredName: string | undefined;
  let readable: Record<string, unknown> | undefined;
  let declaredBase: string | undefined;
  try {
    const text = draft?.path === path ? draft.source : readFileSync(path, 'utf8');
    const { meta, body } = parseFrontmatter(text);
    const { name = fallbackName, extends: base, ...rest } = meta;
    if (typeof name !== 'string' || !NAME.test(name)) {
      const namespace = typeof name === 'string' && name.includes(':');
      throw new Error(
        `name ${JSON.stringify(name)}: lowercase letters, digits and dashes` +
          (namespace ? ', ":" marks a namespace' : ''),
      );
    }
    declaredName = name;
    readable = rest;
    declaredBase = typeof base === 'string' && base ? base : undefined;
    if (base !== undefined && (typeof base !== 'string' || !base)) {
      throw new Error('extends: the name of another definition');
    }
    return { name, layer, path, extends: base, value: parse(rest, path), body: body.trim() };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      name: declaredName ?? fallbackName,
      layer,
      path,
      body: '',
      error: message,
      ...(readable && parsePartial
        ? { partial: parsePartial(readable), extends: declaredBase }
        : {}),
    };
  }
}

function readLayer<T>(
  layer: Layer,
  directory: string,
  parse: LayeredOptions<T>['parse'],
  problems: LayerProblem[],
  draft: DraftFile | undefined,
  parsePartial?: LayeredOptions<T>['parsePartial'],
): Map<string, Definition<T>> {
  const definitions = new Map<string, Definition<T>>();
  const files = definitionFiles(directory);
  if (draft && dirname(draft.path) === directory && !files.includes(basename(draft.path))) {
    files.push(basename(draft.path));
    files.sort();
  }
  for (const file of files) {
    const definition = fileDefinition(layer, join(directory, file), parse, draft, parsePartial);
    const twin = definitions.get(definition.name);
    if (twin) {
      problems.push({
        name: definition.name,
        layer,
        path: definition.path,
        message: `${definition.name} is already defined by ${twin.path}`,
      });
      continue;
    }
    definitions.set(definition.name, definition);
  }
  return definitions;
}

function definitionFiles(directory: string): string[] {
  if (!existsSync(directory)) return [];
  return readdirSync(directory)
    .filter((file) => file.endsWith('.md'))
    .sort();
}

function directoryStamp(directory: string): string {
  return definitionFiles(directory)
    .map((file) => {
      const stat = statSync(join(directory, file), { throwIfNoEntry: false });
      return stat ? `${file}:${stat.mtimeMs}:${stat.size}:${stat.ino}` : file;
    })
    .join('|');
}

const CACHE_SIZE = 64;
const cache = new Map<string, { stamp: string; layered: Layered<unknown> }>();

/**
 * Built-in, user then workspace definitions; a same name replaces the one below it.
 * Kept until a file of its folders, or of `reads`, changes.
 */
export function loadLayered<T>(options: LayeredOptions<T>): Layered<T> {
  if (options.draft || options.uncached) return readLayered(options);
  const reads = options.reads ?? [];
  const key = JSON.stringify([options.directories, reads]);
  const stamp = [...options.directories.map(({ path }) => path), ...reads]
    .map((path) => directoryStamp(path))
    .join('\n');
  const cached = cache.get(key);
  cache.delete(key);
  if (cached?.stamp === stamp) {
    cache.set(key, cached);
    return cached.layered as Layered<T>;
  }
  const layered = readLayered(options);
  cache.set(key, { stamp, layered });
  if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value!);
  return layered;
}

function readLayered<T>(options: LayeredOptions<T>): Layered<T> {
  const problems: LayerProblem[] = [];
  const builtIns = new Map<string, Definition<T>>(
    options.builtIns.map((definition) => [
      definition.name,
      { ...definition, layer: 'built-in', body: definition.body ?? '' },
    ]),
  );
  const layers = [
    builtIns,
    ...options.directories.map(({ layer, path }) =>
      readLayer(layer, path, options.parse, problems, options.draft, options.parsePartial),
    ),
  ];

  const layerIndex = new Map<Definition<T>, number>(
    layers.flatMap((layer, index) => [...layer.values()].map((definition) => [definition, index])),
  );

  // A base is looked up in the definition's own layer, then below; a definition never extends itself.
  // With fallback, an invalid base gives way to the next one below, a cycle never does.
  const baseOf = (
    definition: Definition<T>,
    index: number,
    visiting: Set<Definition<T>>,
  ): Definition<T> | undefined => {
    let first: Definition<T> | undefined;
    for (let layer = index; layer >= 0; layer--) {
      const found = layers[layer]!.get(definition.extends!);
      if (!found || found === definition) continue;
      if (!options.fallback) return found;
      first ??= found;
      const outcome = resolve(found, layer, visiting);
      if (typeof outcome !== 'string' || outcome.startsWith('extends cycle')) return found;
    }
    return first;
  };

  const done = new Map<Definition<T>, Resolved<T> | string>();
  const resolve = (
    definition: Definition<T>,
    index: number,
    visiting: Set<Definition<T>>,
  ): Resolved<T> | string => {
    const known = done.get(definition);
    if (known !== undefined) return known;
    const outcome = (() => {
      if (definition.error !== undefined) return definition.error;
      if (visiting.has(definition)) return `extends cycle through ${definition.name}`;
      const own = { ...definition, value: definition.value as T };
      if (definition.extends === undefined) {
        return { ...own, chain: [definition] } satisfies Resolved<T>;
      }
      visiting.add(definition);
      const base = baseOf(definition, index, visiting);
      if (!base) {
        visiting.delete(definition);
        return `extends ${definition.extends}, which is not defined`;
      }
      const resolvedBase = resolve(base, layerIndex.get(base)!, visiting);
      visiting.delete(definition);
      if (typeof resolvedBase === 'string') {
        return resolvedBase.startsWith('extends cycle')
          ? resolvedBase
          : `extends ${definition.extends}, which is invalid`;
      }
      return {
        ...own,
        value: options.merge(resolvedBase.value, own.value),
        chain: [definition, ...resolvedBase.chain],
      } satisfies Resolved<T>;
    })();
    const checked =
      typeof outcome === 'string'
        ? outcome
        : (options.check?.(outcome.value, outcome.name, outcome) ?? []).join('; ') || outcome;
    // A cycle is only known once the walk comes back to its start, so it is not cached midway.
    if (!visiting.size) done.set(definition, checked);
    return checked;
  };

  // The definition merged onto its bases as far as they read, whatever their checks said.
  const merged = new Map<Definition<T>, Resolved<T>>();
  const cyclic = new Set<Definition<T>>();
  const mergeLeniently = (
    definition: Definition<T>,
    index: number,
    visiting: Set<Definition<T>>,
  ): Resolved<T> | undefined => {
    const known = merged.get(definition);
    if (known) return known;
    const value = definition.value ?? definition.partial;
    if (value === undefined) return undefined;
    const own = { ...definition, value };
    let result: Resolved<T> = { ...own, chain: [definition] };
    if (visiting.has(definition)) {
      const path = [...visiting];
      for (const member of path.slice(path.indexOf(definition))) cyclic.add(member);
    } else if (definition.extends !== undefined) {
      visiting.add(definition);
      const base = baseOf(definition, index, visiting);
      const resolvedBase = base && mergeLeniently(base, layerIndex.get(base)!, visiting);
      visiting.delete(definition);
      if (resolvedBase && !cyclic.has(definition)) {
        result = {
          ...own,
          value: options.merge(resolvedBase.value, value),
          chain: [definition, ...resolvedBase.chain],
        };
      }
    }
    if (!visiting.size) merged.set(definition, result);
    return result;
  };
  layers.forEach((layer, index) => {
    for (const definition of layer.values()) mergeLeniently(definition, index, new Set());
  });

  const top = new Map<string, Definition<T>>();
  // Per name, its outcomes from the highest layer down.
  const outcomes = new Map<string, (Resolved<T> | string)[]>();
  layers.forEach((layer, index) => {
    for (const definition of layer.values()) {
      const outcome = resolve(definition, index, new Set());
      top.set(definition.name, definition);
      outcomes.set(definition.name, [outcome, ...(outcomes.get(definition.name) ?? [])]);
      if (typeof outcome === 'string') {
        problems.push({
          name: definition.name,
          layer: definition.layer,
          path: definition.path,
          message: outcome,
        });
      }
    }
  });
  const candidates = new Map<string, Resolved<T>[]>();
  for (const [name, list] of outcomes) {
    candidates.set(
      name,
      (options.fallback ? list : list.slice(0, 1)).filter(
        (outcome): outcome is Resolved<T> => typeof outcome !== 'string',
      ),
    );
  }
  const resolved = new Map<string, Resolved<T>>();
  for (const [name, valid] of candidates) if (valid[0]) resolved.set(name, valid[0]);
  for (;;) {
    const issues = options.checkAll?.(resolved) ?? [];
    if (issues.length === 0) break;
    for (const issue of issues) {
      const current = resolved.get(issue.name);
      if (!current) continue;
      problems.push({
        name: current.name,
        layer: current.layer,
        path: current.path,
        message: issue.message,
      });
      const valid = candidates.get(issue.name) ?? [];
      valid.shift();
      if (valid[0]) resolved.set(issue.name, valid[0]);
      else resolved.delete(issue.name);
    }
  }
  return { top, resolved, problems, all: layers.flatMap((layer) => [...layer.values()]), merged };
}
