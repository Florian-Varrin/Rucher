import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { parseFrontmatter } from './frontmatter.ts';

export const LAYERS = ['built-in', 'user', 'workspace'] as const;
export type Layer = (typeof LAYERS)[number];

export interface Definition<T> {
  name: string;
  layer: Layer;
  path?: string | undefined;
  extends?: string | undefined;
  /** Own values, before extends; undefined when the file is invalid. */
  value?: T | undefined;
  body: string;
  error?: string | undefined;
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
}

export interface LayeredOptions<T> {
  builtIns: { name: string; extends?: string; value: T; body?: string }[];
  directories: { layer: Exclude<Layer, 'built-in'>; path: string }[];
  /** Frontmatter minus name and extends; throws with a message on invalid values. */
  parse: (meta: Record<string, unknown>, path: string) => T;
  merge: (base: T, child: T) => T;
  /** Problems of a resolved definition, which then stops resolving. */
  check?: (value: T, name: string) => string[];
}

const NAME = /^[a-z0-9][a-z0-9-]*$/;

function fileDefinition<T>(
  layer: Layer,
  path: string,
  parse: LayeredOptions<T>['parse'],
): Definition<T> {
  const fallbackName = basename(path, '.md');
  // A parse error after the name is read still replaces that name, not the file name.
  let declaredName: string | undefined;
  try {
    const { meta, body } = parseFrontmatter(readFileSync(path, 'utf8'));
    const { name = fallbackName, extends: base, ...rest } = meta;
    if (typeof name !== 'string' || !NAME.test(name)) {
      throw new Error(`name ${JSON.stringify(name)}: lowercase letters, digits and dashes`);
    }
    declaredName = name;
    if (base !== undefined && (typeof base !== 'string' || !base)) {
      throw new Error('extends: the name of another definition');
    }
    return { name, layer, path, extends: base, value: parse(rest, path), body: body.trim() };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { name: declaredName ?? fallbackName, layer, path, body: '', error: message };
  }
}

function readLayer<T>(
  layer: Layer,
  directory: string,
  parse: LayeredOptions<T>['parse'],
  problems: LayerProblem[],
): Map<string, Definition<T>> {
  const definitions = new Map<string, Definition<T>>();
  if (!existsSync(directory)) return definitions;
  const files = readdirSync(directory)
    .filter((file) => file.endsWith('.md'))
    .sort();
  for (const file of files) {
    const definition = fileDefinition(layer, join(directory, file), parse);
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

/** Built-in, user then workspace definitions; a same name replaces the one below it. */
export function loadLayered<T>(options: LayeredOptions<T>): Layered<T> {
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
      readLayer(layer, path, options.parse, problems),
    ),
  ];

  const layerIndex = new Map<Definition<T>, number>(
    layers.flatMap((layer, index) => [...layer.values()].map((definition) => [definition, index])),
  );

  // A base is looked up in the definition's own layer, then below; a definition never extends itself.
  const baseOf = (definition: Definition<T>, index: number): Definition<T> | undefined => {
    for (let layer = index; layer >= 0; layer--) {
      const found = layers[layer]!.get(definition.extends!);
      if (found && found !== definition) return found;
    }
    return undefined;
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
      const base = baseOf(definition, index);
      if (!base) return `extends ${definition.extends}, which is not defined`;
      visiting.add(definition);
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
        : (options.check?.(outcome.value, outcome.name) ?? []).join('; ') || outcome;
    // A cycle is only known once the walk comes back to its start, so it is not cached midway.
    if (!visiting.size) done.set(definition, checked);
    return checked;
  };

  const top = new Map<string, Definition<T>>();
  const resolved = new Map<string, Resolved<T>>();
  layers.forEach((layer, index) => {
    for (const definition of layer.values()) {
      const outcome = resolve(definition, index, new Set());
      top.set(definition.name, definition);
      if (typeof outcome === 'string') {
        resolved.delete(definition.name);
        problems.push({
          name: definition.name,
          layer: definition.layer,
          path: definition.path,
          message: outcome,
        });
      } else resolved.set(definition.name, outcome);
    }
  });
  return { top, resolved, problems };
}
