import { join } from 'node:path';
import {
  type DefinitionOwner,
  type DraftFile,
  formatFrontmatter,
  kindDirectories,
  kindRoot,
  type KindRegistry,
  kindMerged,
  kindSnapshot,
  type Layered,
  type LayerProblem,
  LAYERS,
  loadKinds,
  requireKind,
} from '@rucher/config';
import { type DefinitionLayer, type KindDraftDefinition, RucherError } from '@rucher/protocol';
import { kindSources } from './catalog-data.ts';
import { removeFile, rucherPaths, writeFileAtomic } from '@rucher/system';

export type EditableLayer = Exclude<DefinitionLayer, 'built-in'>;

export interface DefinitionDraft {
  layer: EditableLayer;
  name: string;
  extends?: string | undefined;
  fields: Record<string, unknown>;
  body: string;
}

export interface DefinitionProblem {
  name: string | null;
  layer: DefinitionLayer;
  path: string | null;
  message: string;
}

export interface SavedDefinition {
  name: string;
  layer: EditableLayer;
  path: string;
  created: boolean;
}

export interface DeletedDefinition {
  name: string;
  layer: EditableLayer;
  path: string;
}

function layerDirectory(
  env: NodeJS.ProcessEnv,
  workspace: DefinitionOwner | null,
  layer: EditableLayer,
): string {
  if (layer === 'workspace' && !workspace) {
    throw new RucherError('NO_WORKSPACE', 'The workspace layer needs a workspace');
  }
  const directories = kindDirectories(rucherPaths(env).config, workspace);
  return directories.find((directory) => directory.layer === layer)!.path;
}

function registry(
  env: NodeJS.ProcessEnv,
  workspace: DefinitionOwner | null,
  draft?: DraftFile,
): KindRegistry {
  return loadKinds(rucherPaths(env).config, workspace, draft);
}

function problemRow(problem: LayerProblem): DefinitionProblem {
  return {
    name: problem.name ?? null,
    layer: problem.layer,
    path: problem.path ?? null,
    message: problem.message,
  };
}

function problemsOf(found: KindRegistry): DefinitionProblem[] {
  return found.problems.map(problemRow);
}

function draftFile(
  env: NodeJS.ProcessEnv,
  workspace: DefinitionOwner | null,
  draft: DefinitionDraft,
): DraftFile & { created: boolean } {
  const current: Layered<unknown> = registry(env, workspace);
  const existing = current.all.find(
    (definition) => definition.layer === draft.layer && definition.name === draft.name,
  );
  const directory = layerDirectory(env, workspace, draft.layer);
  const path = existing?.path ?? join(directory, `${draft.name}.md`);
  const other = current.all.find(
    (definition) => definition.path === path && definition.name !== draft.name,
  );
  if (other) {
    throw new RucherError('INVALID_KIND', `${path} already holds the kind ${other.name}`);
  }
  const meta = {
    name: draft.name,
    ...(draft.extends === undefined ? {} : { extends: draft.extends }),
    ...draft.fields,
  };
  return { path, source: formatFrontmatter(meta, draft.body), created: existing === undefined };
}

/**
 * Every problem of the layers; with a draft, the problems it would bring once written and the
 * definition it merges to, null when a layer above masks it or it cannot be read.
 */
export function checkDraft(
  env: NodeJS.ProcessEnv,
  workspace: DefinitionOwner | null,
  draft?: DefinitionDraft,
): {
  problems: DefinitionProblem[];
  resolved: KindDraftDefinition | null;
  sources: Record<string, string | null> | null;
} {
  if (!draft) {
    return {
      problems: problemsOf(registry(env, workspace)),
      resolved: null,
      sources: null,
    };
  }
  const file = draftFile(env, workspace, draft);
  const found = registry(env, workspace, file);
  return {
    problems: newProblems(env, workspace, file, found),
    ...mergedDraft(found, file, draft),
  };
}

function mergedDraft(
  found: KindRegistry,
  file: DraftFile,
  draft: DefinitionDraft,
): {
  resolved: KindDraftDefinition | null;
  sources: Record<string, string | null> | null;
} {
  const none = { resolved: null, sources: null };
  const own = found.all.find((definition) => definition.path === file.path);
  if (!own || found.top.get(draft.name) !== own) return none;
  const merged = found.merged.get(own);
  if (!merged) return none;
  return { resolved: kindMerged(merged), sources: kindSources(merged) };
}

function draftProblems(
  env: NodeJS.ProcessEnv,
  workspace: DefinitionOwner | null,
  file: DraftFile,
): DefinitionProblem[] {
  return newProblems(env, workspace, file, registry(env, workspace, file));
}

function newProblems(
  env: NodeJS.ProcessEnv,
  workspace: DefinitionOwner | null,
  file: DraftFile,
  withDraft: KindRegistry,
): DefinitionProblem[] {
  const key = (problem: DefinitionProblem) =>
    JSON.stringify([problem.layer, problem.path, problem.name, problem.message]);
  const known = new Set(problemsOf(registry(env, workspace)).map(key));
  return problemsOf(withDraft).filter(
    (problem) => problem.path === file.path || !known.has(key(problem)),
  );
}

function problemText(problem: DefinitionProblem): string {
  return `${problem.path ?? `built-in ${problem.name}`}: ${problem.message}`;
}

/** Writes the draft in its layer once it checks; refused with its problems otherwise. */
export function saveDefinition(
  env: NodeJS.ProcessEnv,
  workspace: DefinitionOwner | null,
  draft: DefinitionDraft,
  raw?: string,
): SavedDefinition {
  if (raw !== undefined) return saveRaw(env, workspace, draft, raw);
  const file = draftFile(env, workspace, draft);
  const problems = draftProblems(env, workspace, file);
  if (problems.length) {
    throw new RucherError(
      'INVALID_KIND',
      `kind ${draft.name} not saved: ${problems.map(problemText).join('; ')}`,
    );
  }
  writeFileAtomic(file.path, file.source);
  return { name: draft.name, layer: draft.layer, path: file.path, created: file.created };
}

function saveRaw(
  env: NodeJS.ProcessEnv,
  workspace: DefinitionOwner | null,
  draft: DefinitionDraft,
  raw: string,
): SavedDefinition {
  const current: Layered<unknown> = registry(env, workspace);
  const existing = current.all.find(
    (definition) => definition.layer === draft.layer && definition.name === draft.name,
  );
  const path =
    existing?.path ?? join(layerDirectory(env, workspace, draft.layer), `${draft.name}.md`);
  const problems = draftProblems(env, workspace, { path, source: raw });
  if (problems.length) {
    throw new RucherError(
      'INVALID_KIND',
      `kind ${draft.name} not saved: ${problems.map(problemText).join('; ')}`,
    );
  }
  writeFileAtomic(path, raw);
  return { name: draft.name, layer: draft.layer, path, created: existing === undefined };
}

/**
 * The version that masks a definition under its name and extends it, so only what changes is
 * redefined; with `as`, a copy under that name, every field set.
 */
export function customizeDefinition(
  env: NodeJS.ProcessEnv,
  workspace: DefinitionOwner | null,
  options: { name: string; layer: EditableLayer; as?: string | undefined },
): SavedDefinition {
  const { name, layer } = options;
  const as = options.as ?? name;
  const found = registry(env, workspace);
  const taken = found.all.find(
    (definition) => definition.layer === layer && definition.name === as,
  );
  if (taken) {
    throw new RucherError(
      'INVALID_KIND',
      `kind ${as} is already in the ${layer} layer (${taken.path}): edit it`,
    );
  }
  if (as === name) {
    const below = found.all.some(
      (definition) =>
        definition.name === name && LAYERS.indexOf(definition.layer) < LAYERS.indexOf(layer),
    );
    if (!below) {
      throw new RucherError(
        'INVALID_KIND',
        `No kind named ${name} below the ${layer} layer to customize`,
      );
    }
    return saveDefinition(env, workspace, {
      layer,
      name,
      extends: name,
      fields: {},
      body: '',
    });
  }
  requireKind(found, name);
  const resolved = found.resolved.get(name)!;
  // A cold agent runs its kind through the built-in at the end of the chain, so the copy keeps it.
  const root = kindRoot(resolved);
  return saveDefinition(env, workspace, {
    layer,
    name: as,
    ...(root ? { extends: root } : {}),
    fields: { ...resolved.value },
    body: kindSnapshot(resolved).contract,
  });
}

/** Removes the user or workspace file of that name; a built-in stays. */
export function deleteDefinition(
  env: NodeJS.ProcessEnv,
  workspace: DefinitionOwner | null,
  name: string,
): DeletedDefinition {
  const found = registry(env, workspace);
  const layers: EditableLayer[] = workspace ? ['workspace', 'user'] : ['user'];
  const definition = layers
    .map((layer) =>
      found.all.find((item) => item.layer === layer && item.name === name && item.path),
    )
    .find((item) => item !== undefined);
  if (!definition?.path) {
    throw new RucherError(
      'INVALID_KIND',
      `No kind file named ${name} in the ${workspace ? 'workspace or user' : 'user'} layer`,
    );
  }
  removeFile(definition.path);
  return { name, layer: definition.layer as EditableLayer, path: definition.path };
}
