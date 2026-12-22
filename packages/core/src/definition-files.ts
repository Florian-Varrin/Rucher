import { join } from 'node:path';
import {
  type DefinitionOwner,
  definitionDirectories,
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
  loadWorkflows,
  requireKind,
  requireWorkflow,
  type WorkflowRegistry,
  WORKFLOWS_DIRECTORY,
  workflowMerged,
  workflowSnapshot,
} from '@rucher/config';
import {
  type DefinitionLayer,
  type KindDraftDefinition,
  RucherError,
  type WorkflowDraftDefinition,
} from '@rucher/protocol';
import { kindSources } from './catalog-data.ts';
import { removeFile, rucherPaths, writeFileAtomic } from '@rucher/system';

export type DefinitionCategory = 'kinds' | 'workflows';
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

const NOUN = { kinds: 'kind', workflows: 'workflow' } as const;
const CODE = { kinds: 'INVALID_KIND', workflows: 'INVALID_WORKFLOW' } as const;

function layerDirectory(
  env: NodeJS.ProcessEnv,
  workspace: DefinitionOwner | null,
  category: DefinitionCategory,
  layer: EditableLayer,
): string {
  if (layer === 'workspace' && !workspace) {
    throw new RucherError('NO_WORKSPACE', 'The workspace layer needs a workspace');
  }
  const folder = rucherPaths(env).config;
  const directories =
    category === 'kinds'
      ? kindDirectories(folder, workspace)
      : definitionDirectories(WORKFLOWS_DIRECTORY, folder, workspace);
  return directories.find((directory) => directory.layer === layer)!.path;
}

interface Registries {
  kinds: KindRegistry;
  workflows: WorkflowRegistry;
}

function registries(
  env: NodeJS.ProcessEnv,
  workspace: DefinitionOwner | null,
  category: DefinitionCategory,
  draft?: DraftFile,
): Registries {
  const folder = rucherPaths(env).config;
  const kinds = loadKinds(folder, workspace, category === 'kinds' ? draft : undefined);
  const workflows = loadWorkflows(
    kinds,
    folder,
    workspace,
    category === 'workflows' ? { draft } : { draftKinds: draft !== undefined },
  );
  return { kinds, workflows };
}

function problemRow(problem: LayerProblem): DefinitionProblem {
  return {
    name: problem.name ?? null,
    layer: problem.layer,
    path: problem.path ?? null,
    message: problem.message,
  };
}

// A kind can break the workflows that chain it, so a kind draft is checked against both.
function problemsOf(
  found: Registries,
  category: DefinitionCategory,
  withWorkflows: boolean,
): DefinitionProblem[] {
  const own = (found[category] as Layered<unknown>).problems;
  const all = category === 'kinds' && withWorkflows ? [...own, ...found.workflows.problems] : own;
  return all.map(problemRow);
}

function draftFile(
  env: NodeJS.ProcessEnv,
  workspace: DefinitionOwner | null,
  category: DefinitionCategory,
  draft: DefinitionDraft,
): DraftFile & { created: boolean } {
  const current: Layered<unknown> = registries(env, workspace, category)[category];
  const existing = current.all.find(
    (definition) => definition.layer === draft.layer && definition.name === draft.name,
  );
  const directory = layerDirectory(env, workspace, category, draft.layer);
  const path = existing?.path ?? join(directory, `${draft.name}.md`);
  const other = current.all.find(
    (definition) => definition.path === path && definition.name !== draft.name,
  );
  if (other) {
    throw new RucherError(
      CODE[category],
      `${path} already holds the ${NOUN[category]} ${other.name}`,
    );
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
  category: DefinitionCategory,
  draft?: DefinitionDraft,
): {
  problems: DefinitionProblem[];
  resolved: KindDraftDefinition | WorkflowDraftDefinition | null;
  sources: Record<string, string | null> | null;
} {
  if (!draft) {
    return {
      problems: problemsOf(registries(env, workspace, category), category, false),
      resolved: null,
      sources: null,
    };
  }
  const file = draftFile(env, workspace, category, draft);
  const found = registries(env, workspace, category, file);
  return {
    problems: newProblems(env, workspace, category, file, found),
    ...mergedDraft(found, category, file, draft),
  };
}

function mergedDraft(
  found: Registries,
  category: DefinitionCategory,
  file: DraftFile,
  draft: DefinitionDraft,
): {
  resolved: KindDraftDefinition | WorkflowDraftDefinition | null;
  sources: Record<string, string | null> | null;
} {
  const none = { resolved: null, sources: null };
  const registry = found[category] as Layered<never>;
  const own = registry.all.find((definition) => definition.path === file.path);
  if (!own || registry.top.get(draft.name) !== own) return none;
  const merged = registry.merged.get(own);
  if (!merged) return none;
  return category === 'kinds'
    ? { resolved: kindMerged(merged as never), sources: kindSources(merged as never) }
    : { resolved: workflowMerged(merged as never), sources: null };
}

function draftProblems(
  env: NodeJS.ProcessEnv,
  workspace: DefinitionOwner | null,
  category: DefinitionCategory,
  file: DraftFile,
): DefinitionProblem[] {
  return newProblems(env, workspace, category, file, registries(env, workspace, category, file));
}

function newProblems(
  env: NodeJS.ProcessEnv,
  workspace: DefinitionOwner | null,
  category: DefinitionCategory,
  file: DraftFile,
  withDraft: Registries,
): DefinitionProblem[] {
  const key = (problem: DefinitionProblem) =>
    JSON.stringify([problem.layer, problem.path, problem.name, problem.message]);
  const known = new Set(problemsOf(registries(env, workspace, category), category, true).map(key));
  return problemsOf(withDraft, category, true).filter(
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
  category: DefinitionCategory,
  draft: DefinitionDraft,
  raw?: string,
): SavedDefinition {
  if (raw !== undefined) return saveRaw(env, workspace, category, draft, raw);
  const file = draftFile(env, workspace, category, draft);
  const problems = draftProblems(env, workspace, category, file);
  if (problems.length) {
    throw new RucherError(
      CODE[category],
      `${NOUN[category]} ${draft.name} not saved: ${problems.map(problemText).join('; ')}`,
    );
  }
  writeFileAtomic(file.path, file.source);
  return { name: draft.name, layer: draft.layer, path: file.path, created: file.created };
}

function saveRaw(
  env: NodeJS.ProcessEnv,
  workspace: DefinitionOwner | null,
  category: DefinitionCategory,
  draft: DefinitionDraft,
  raw: string,
): SavedDefinition {
  const current: Layered<unknown> = registries(env, workspace, category)[category];
  const existing = current.all.find(
    (definition) => definition.layer === draft.layer && definition.name === draft.name,
  );
  const path =
    existing?.path ??
    join(layerDirectory(env, workspace, category, draft.layer), `${draft.name}.md`);
  const problems = draftProblems(env, workspace, category, { path, source: raw });
  if (problems.length) {
    throw new RucherError(
      CODE[category],
      `${NOUN[category]} ${draft.name} not saved: ${problems.map(problemText).join('; ')}`,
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
  category: DefinitionCategory,
  options: { name: string; layer: EditableLayer; as?: string | undefined },
): SavedDefinition {
  const { name, layer } = options;
  const as = options.as ?? name;
  const found = registries(env, workspace, category);
  const registry: Layered<unknown> = found[category];
  const taken = registry.all.find(
    (definition) => definition.layer === layer && definition.name === as,
  );
  if (taken) {
    throw new RucherError(
      CODE[category],
      `${NOUN[category]} ${as} is already in the ${layer} layer (${taken.path}): edit it`,
    );
  }
  if (as === name) {
    const below = registry.all.some(
      (definition) =>
        definition.name === name && LAYERS.indexOf(definition.layer) < LAYERS.indexOf(layer),
    );
    if (!below) {
      throw new RucherError(
        CODE[category],
        `No ${NOUN[category]} named ${name} below the ${layer} layer to customize`,
      );
    }
    return saveDefinition(env, workspace, category, {
      layer,
      name,
      extends: name,
      fields: {},
      body: '',
    });
  }
  if (category === 'workflows') {
    requireWorkflow(found.workflows, name);
    const resolved = found.workflows.resolved.get(name)!;
    return saveDefinition(env, workspace, category, {
      layer,
      name: as,
      fields: { ...resolved.value },
      body: workflowSnapshot(resolved).notes,
    });
  }
  requireKind(found.kinds, name);
  const resolved = found.kinds.resolved.get(name)!;
  // A cold agent runs its kind through the built-in at the end of the chain, so the copy keeps it.
  const root = kindRoot(resolved);
  return saveDefinition(env, workspace, category, {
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
  category: DefinitionCategory,
  name: string,
): DeletedDefinition {
  const found = registries(env, workspace, category);
  const registry: Layered<unknown> = found[category];
  const layers: EditableLayer[] = workspace ? ['workspace', 'user'] : ['user'];
  const definition = layers
    .map((layer) =>
      registry.all.find((item) => item.layer === layer && item.name === name && item.path),
    )
    .find((item) => item !== undefined);
  if (!definition?.path) {
    throw new RucherError(
      CODE[category],
      `No ${NOUN[category]} file named ${name} in the ${workspace ? 'workspace or user' : 'user'} layer`,
    );
  }
  removeFile(definition.path);
  return { name, layer: definition.layer as EditableLayer, path: definition.path };
}
