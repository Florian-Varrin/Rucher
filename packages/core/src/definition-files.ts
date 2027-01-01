import { randomUUID } from 'node:crypto';
import { basename, join } from 'node:path';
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
  loadGlobalConfig,
  loadKinds,
  loadPresets,
  parseFrontmatter,
  PRESETS_DIRECTORY,
  definitionDirectories,
  type PresetRegistry,
  presetText,
  requireKind,
  type Source,
  workspaceConfig,
  harnessIsOff,
  harnessOffText,
} from '@rucher/config';
import {
  type DefinitionLayer,
  type KindDraftDefinition,
  type OriginalChoiceSchema,
  RucherError,
} from '@rucher/protocol';
import { configLevels } from './config.ts';
import { kindSources, presetRow, presetSources } from './catalog-data.ts';
import { type CommandDirectories, takenCommandNames } from './preset-commands.ts';
import {
  exists,
  readFile,
  readdir,
  removeFile,
  rename,
  rm,
  rucherPaths,
  workspacesDirectory,
  writeFileAtomic,
} from '@rucher/system';
import type * as z from 'zod/v4';

export type EditableLayer = Exclude<DefinitionLayer, 'built-in'>;
export type OriginalChoice = z.infer<typeof OriginalChoiceSchema>;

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

export interface OriginalState {
  originalChanged: boolean;
  originalLayer?: DefinitionLayer;
  differences: { before: string; after: string } | null;
}

type Family = 'kinds' | 'presets';
type Owner = (DefinitionOwner & CommandDirectories) | null;

interface Loaded {
  all: Layered<unknown>['all'];
  top: Layered<unknown>['top'];
  merged: Layered<unknown>['merged'];
  problems: LayerProblem[];
}

function familyWord(family: Family): string {
  return family === 'kinds' ? 'kind' : 'preset';
}

function familyCode(family: Family): 'INVALID_KIND' | 'INVALID_PRESET' {
  return family === 'kinds' ? 'INVALID_KIND' : 'INVALID_PRESET';
}

function layerDirectory(
  env: NodeJS.ProcessEnv,
  workspace: Owner,
  layer: EditableLayer,
  family: Family,
): string {
  if (layer === 'workspace' && !workspace) {
    throw new RucherError('NO_WORKSPACE', 'The workspace layer needs a workspace');
  }
  const directories =
    family === 'kinds'
      ? kindDirectories(rucherPaths(env).config, workspace)
      : definitionDirectories(PRESETS_DIRECTORY, rucherPaths(env).config, workspace);
  return directories.find((directory) => directory.layer === layer)!.path;
}

function loadFamily(
  env: NodeJS.ProcessEnv,
  workspace: Owner,
  family: Family,
  draft?: DraftFile,
): Loaded {
  const folder = rucherPaths(env).config;
  if (family === 'kinds') return loadKinds(folder, workspace, draft);
  return loadPresets(
    loadKinds(folder, workspace),
    folder,
    workspace,
    takenCommandNames(env, workspace),
    draft,
  );
}

function registry(env: NodeJS.ProcessEnv, workspace: Owner, draft?: DraftFile): KindRegistry {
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

function problemsOf(found: Loaded): DefinitionProblem[] {
  return found.problems.map(problemRow);
}

function inheritedOf(
  found: Loaded,
  path: string,
): { body: string; layer?: DefinitionLayer; masks: boolean } {
  const own = found.all.find((definition) => definition.path === path);
  if (!own) return { body: '', masks: false };
  const merged = found.merged.get(own);
  const below = merged?.chain.slice(1) ?? [];
  const holder = below.find((definition) => definition.body);
  const masks = below.some((definition) => definition.name === own.name);
  return { body: holder?.body ?? '', ...(holder ? { layer: holder.layer } : {}), masks };
}

function writtenBody(body: string, inherited: string, masks: boolean): string {
  const text = body.trim();
  if (!text) return '';
  if (masks && text === inherited.trim()) return '';
  return body;
}

export function workspaceOriginalsFolder(
  env: NodeJS.ProcessEnv,
  family: Family,
  workspaceFolder: string,
): string {
  return join(rucherPaths(env).state, 'originals', family, 'workspace', workspaceFolder);
}

export function dropWorkspaceOriginals(env: NodeJS.ProcessEnv, workspaceFolder: string): void {
  for (const family of ['kinds', 'presets'] as const) {
    const folder = workspaceOriginalsFolder(env, family, workspaceFolder);
    if (exists(folder)) rm(folder, { recursive: true, force: true });
  }
}

function originalPath(
  env: NodeJS.ProcessEnv,
  workspace: Owner,
  family: Family,
  layer: EditableLayer,
  name: string,
): string {
  const root = join(rucherPaths(env).state, 'originals', family, layer);
  return layer === 'workspace'
    ? join(workspaceOriginalsFolder(env, family, basename(workspace!.definition)), `${name}.md`)
    : join(root, `${name}.md`);
}

interface UndoRecord {
  family: Family;
  workspace: string | null;
  files: { path: string; before: string | null; after: string | null }[];
  superseded: string | null;
}

const UNDO_LIMIT = 100;
const undos = new Map<string, UndoRecord>();
// The files as they were before the change being recorded; writes are synchronous.
let journal: Map<string, string | null> | null = null;

function content(path: string): string | null {
  return exists(path) ? readFile(path) : null;
}

function track(path: string): void {
  if (journal && !journal.has(path)) journal.set(path, content(path));
}

function write(path: string, text: string): void {
  track(path);
  writeFileAtomic(path, text);
}

function remove(path: string): void {
  track(path);
  removeFile(path);
}

function move(from: string, to: string): void {
  track(from);
  track(to);
  rename(from, to);
}

/**
 * Runs one change of definition files and keeps what undoes it; `undo` is null when no file
 * changed.
 */
export function undoable<T>(
  workspace: Owner,
  family: Family,
  change: () => T,
): { result: T; undo: string | null } {
  const before = new Map<string, string | null>();
  journal = before;
  let result: T;
  try {
    result = change();
  } finally {
    journal = null;
  }
  const files = [...before]
    .map(([path, text]) => ({ path, before: text, after: content(path) }))
    .filter((file) => file.before !== file.after);
  if (!files.length) return { result, undo: null };
  // A later change wins, even if it brings back the same content.
  for (const record of undos.values()) {
    const shared = record.files.find((old) => files.some((file) => file.path === old.path));
    record.superseded ??= shared?.path ?? null;
  }
  const token = randomUUID();
  undos.set(token, { family, workspace: workspace?.definition ?? null, files, superseded: null });
  if (undos.size > UNDO_LIMIT) undos.delete(undos.keys().next().value!);
  return { result, undo: token };
}

export function undoDefinitionChange(workspace: Owner, family: Family, token: string): void {
  const record = undos.get(token);
  if (!record || record.family !== family || record.workspace !== (workspace?.definition ?? null)) {
    throw new RucherError(familyCode(family), 'Nothing to undo');
  }
  const changed =
    record.superseded ?? record.files.find((file) => content(file.path) !== file.after)?.path;
  if (changed) {
    throw new RucherError(familyCode(family), `${changed} changed since: nothing was undone`);
  }
  for (const file of record.files) {
    if (file.before === null) removeFile(file.path);
    else writeFileAtomic(file.path, file.before);
  }
  undos.delete(token);
}

function takenPath(path: string, family: Family): never {
  throw new RucherError(familyCode(family), `${path} already holds a ${familyWord(family)}`);
}

const FRONTMATTER = /^---\r?\n(?:[\s\S]*?\r?\n)?---[ \t]*(?:\r?\n|$)/;

function rawWithoutBody(raw: string): string {
  const match = FRONTMATTER.exec(raw);
  if (!match) return raw;
  return match[0].endsWith('\n') ? match[0] : `${match[0]}\n`;
}

function readOriginal(path: string): string | null {
  if (!exists(path)) return null;
  try {
    return readFile(path);
  } catch {
    return null;
  }
}

function dropOriginal(path: string): void {
  if (exists(path)) remove(path);
}

function rememberOriginal(
  env: NodeJS.ProcessEnv,
  workspace: Owner,
  family: Family,
  layer: EditableLayer,
  name: string,
  inherited: string,
  body: string,
): void {
  const path = originalPath(env, workspace, family, layer, name);
  if (!body.trim()) {
    dropOriginal(path);
    return;
  }
  if (!readOriginal(path)) write(path, inherited);
}

export function originalState(
  env: NodeJS.ProcessEnv,
  workspace: Owner,
  family: Family,
  name: string,
): OriginalState {
  const found = loadFamily(env, workspace, family);
  const top = found.top.get(name);
  const none = { originalChanged: false, differences: null };
  if (!top || top.layer === 'built-in' || !top.path) return none;
  const { body: inherited, layer, masks } = inheritedOf(found, top.path);
  if (!masks || !top.body.trim()) return none;
  const stored = readOriginal(
    originalPath(env, workspace, family, top.layer as EditableLayer, name),
  );
  if (stored === null || stored === inherited) return none;
  return {
    originalChanged: true,
    ...(layer ? { originalLayer: layer } : {}),
    differences: { before: stored, after: inherited },
  };
}

function draftFile(
  env: NodeJS.ProcessEnv,
  workspace: Owner,
  draft: DefinitionDraft,
  family: Family,
  at?: string,
): DraftFile & { created: boolean; inherited: string; masks: boolean } {
  const current = loadFamily(env, workspace, family);
  const existing = current.all.find(
    (definition) => definition.layer === draft.layer && definition.name === draft.name,
  );
  const directory = layerDirectory(env, workspace, draft.layer, family);
  const path = at ?? existing?.path ?? join(directory, `${draft.name}.md`);
  const other = current.all.find(
    (definition) => definition.path === path && definition.name !== draft.name,
  );
  if (other && other.path !== at) {
    throw new RucherError(
      familyCode(family),
      `${path} already holds the ${familyWord(family)} ${other.name}`,
    );
  }
  if (!existing && !at && exists(path)) takenPath(path, family);
  const meta = {
    name: draft.name,
    ...(draft.extends === undefined ? {} : { extends: draft.extends }),
    ...draft.fields,
  };
  const preview = {
    path,
    source: formatFrontmatter(meta, draft.body),
    created: existing === undefined,
  };
  const found = loadFamily(env, workspace, family, preview);
  const { body: inherited, masks } = inheritedOf(found, path);
  const body = writtenBody(draft.body, inherited, masks);
  return {
    path,
    source: formatFrontmatter(meta, body),
    created: existing === undefined,
    inherited,
    masks,
  };
}

/**
 * Every problem of the layers; with a draft, the problems it would bring once written and the
 * definition it merges to, null when a layer above masks it or it cannot be read.
 */
export function checkDraft(
  env: NodeJS.ProcessEnv,
  workspace: Owner,
  draft?: DefinitionDraft,
): {
  problems: DefinitionProblem[];
  resolved: KindDraftDefinition | null;
  sources: Record<string, string | null> | null;
  preview: string;
} {
  if (!draft) {
    return {
      problems: problemsOf(registry(env, workspace)),
      resolved: null,
      sources: null,
      preview: '',
    };
  }
  const file = draftFile(env, workspace, draft, 'kinds');
  const found = registry(env, workspace, file);
  return {
    problems: newProblems(env, workspace, file, found, 'kinds'),
    ...mergedDraft(found, file, draft),
    preview: file.source,
  };
}

export function checkPresetDraft(
  env: NodeJS.ProcessEnv,
  workspace: Owner,
  draft?: DefinitionDraft,
): {
  problems: DefinitionProblem[];
  resolved: ReturnType<typeof presetRow> | null;
  sources: Record<string, string | null> | null;
  preview: string;
  warnings: string[];
} {
  if (!draft) {
    return {
      problems: problemsOf(loadFamily(env, workspace, 'presets')),
      resolved: null,
      sources: null,
      preview: '',
      warnings: presetWarnings(env, workspace),
    };
  }
  const file = draftFile(env, workspace, draft, 'presets');
  const found = loadFamily(env, workspace, 'presets', file) as PresetRegistry;
  const merged = mergedPreset(found, file, draft);
  return {
    problems: newProblems(env, workspace, file, found, 'presets'),
    ...merged,
    preview: file.source,
    warnings: presetWarnings(env, workspace, draft.name, found),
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

function mergedPreset(
  found: PresetRegistry,
  file: DraftFile,
  draft: DefinitionDraft,
): {
  resolved: ReturnType<typeof presetRow> | null;
  sources: Record<string, string | null> | null;
} {
  const none = { resolved: null, sources: null };
  const own = found.all.find((definition) => definition.path === file.path);
  if (!own || found.top.get(draft.name) !== own) return none;
  const merged = found.merged.get(own);
  if (!merged) return none;
  return { resolved: presetRow(found, draft.name, merged), sources: presetSources(merged) };
}

function draftProblems(
  env: NodeJS.ProcessEnv,
  workspace: Owner,
  file: DraftFile,
  family: Family,
): DefinitionProblem[] {
  return newProblems(env, workspace, file, loadFamily(env, workspace, family, file), family);
}

function newProblems(
  env: NodeJS.ProcessEnv,
  workspace: Owner,
  file: DraftFile,
  withDraft: Loaded,
  family: Family,
): DefinitionProblem[] {
  const key = (problem: DefinitionProblem) =>
    JSON.stringify([problem.layer, problem.path, problem.name, problem.message]);
  const known = new Set(problemsOf(loadFamily(env, workspace, family)).map(key));
  return problemsOf(withDraft).filter(
    (problem) => problem.path === file.path || !known.has(key(problem)),
  );
}

function problemText(problem: DefinitionProblem): string {
  return `${problem.path ?? `built-in ${problem.name}`}: ${problem.message}`;
}

function saveFamily(
  env: NodeJS.ProcessEnv,
  workspace: Owner,
  draft: DefinitionDraft,
  family: Family,
  raw?: string,
  at?: string,
): SavedDefinition {
  if (raw !== undefined) return saveRaw(env, workspace, draft, raw, family);
  const current = loadFamily(env, workspace, family);
  const existing = current.all.find(
    (definition) => definition.layer === draft.layer && definition.name === draft.name,
  );
  const problem = existing
    ? current.problems.find(
        (item) =>
          item.path === existing.path ||
          (item.name === existing.name && item.layer === existing.layer),
      )
    : undefined;
  if (existing && (existing.error || problem)) {
    throw new RucherError(
      familyCode(family),
      `${existing.path}: ${existing.error ?? problem?.message}; fix the file before saving from the form`,
    );
  }
  const file = draftFile(env, workspace, draft, family, at);
  const problems = draftProblems(env, workspace, file, family);
  if (problems.length) {
    throw new RucherError(
      familyCode(family),
      `${familyWord(family)} ${draft.name} not saved: ${problems.map(problemText).join('; ')}`,
    );
  }
  write(file.path, file.source);
  rememberOriginal(
    env,
    workspace,
    family,
    draft.layer,
    draft.name,
    file.inherited,
    parseFrontmatter(file.source).body,
  );
  return { name: draft.name, layer: draft.layer, path: file.path, created: file.created };
}

/** Writes the draft in its layer once it checks; refused with its problems otherwise. */
export function saveDefinition(
  env: NodeJS.ProcessEnv,
  workspace: Owner,
  draft: DefinitionDraft,
  raw?: string,
): SavedDefinition {
  return saveFamily(env, workspace, draft, 'kinds', raw);
}

export function savePreset(
  env: NodeJS.ProcessEnv,
  workspace: Owner,
  draft: DefinitionDraft,
  raw?: string,
): SavedDefinition {
  return saveFamily(env, workspace, draft, 'presets', raw);
}

function saveRaw(
  env: NodeJS.ProcessEnv,
  workspace: Owner,
  draft: DefinitionDraft,
  raw: string,
  family: Family,
): SavedDefinition {
  const current = loadFamily(env, workspace, family);
  const existing = current.all.find(
    (definition) => definition.layer === draft.layer && definition.name === draft.name,
  );
  const path =
    existing?.path ?? join(layerDirectory(env, workspace, draft.layer, family), `${draft.name}.md`);
  const other = current.all.find(
    (definition) => definition.path === path && definition.name !== draft.name,
  );
  if (other) {
    throw new RucherError(
      familyCode(family),
      `${path} already holds the ${familyWord(family)} ${other.name}`,
    );
  }
  if (!existing && exists(path)) takenPath(path, family);
  try {
    const declared = parseFrontmatter(raw).meta.name;
    if (typeof declared === 'string' && declared !== draft.name) {
      throw new RucherError(
        familyCode(family),
        `${familyWord(family)} ${draft.name} not saved: the file names ${declared}; use Rename to change the name`,
      );
    }
  } catch (error) {
    if (error instanceof RucherError) throw error;
  }
  const problems = draftProblems(env, workspace, { path, source: raw }, family);
  if (problems.length) {
    throw new RucherError(
      familyCode(family),
      `${familyWord(family)} ${draft.name} not saved: ${problems.map(problemText).join('; ')}`,
    );
  }
  const preview = loadFamily(env, workspace, family, { path, source: raw });
  const { body: inherited, masks } = inheritedOf(preview, path);
  const source =
    masks && parseFrontmatter(raw).body.trim() === inherited.trim() ? rawWithoutBody(raw) : raw;
  write(path, source);
  rememberOriginal(
    env,
    workspace,
    family,
    draft.layer,
    draft.name,
    inherited,
    parseFrontmatter(source).body,
  );
  return { name: draft.name, layer: draft.layer, path, created: existing === undefined };
}

function customizeFamily(
  env: NodeJS.ProcessEnv,
  workspace: Owner,
  options: { name: string; layer: EditableLayer; as?: string | undefined },
  family: Family,
): SavedDefinition {
  const { name, layer } = options;
  const as = options.as ?? name;
  const found = loadFamily(env, workspace, family);
  const taken = found.all.find(
    (definition) => definition.layer === layer && definition.name === as,
  );
  if (taken) {
    throw new RucherError(
      familyCode(family),
      `${familyWord(family)} ${as} is already in the ${layer} layer (${taken.path}): edit it`,
    );
  }
  if (as === name) {
    const below = found.all.some(
      (definition) =>
        definition.name === name && LAYERS.indexOf(definition.layer) < LAYERS.indexOf(layer),
    );
    if (!below) {
      throw new RucherError(
        familyCode(family),
        `No ${familyWord(family)} named ${name} below the ${layer} layer to customize`,
      );
    }
    return saveFamily(
      env,
      workspace,
      {
        layer,
        name,
        extends: name,
        fields: {},
        body: '',
      },
      family,
    );
  }
  if (family === 'kinds') {
    const kinds = found as KindRegistry;
    requireKind(kinds, name);
    const resolved = kinds.resolved.get(name)!;
    const root = kindRoot(resolved);
    return saveDefinition(env, workspace, {
      layer,
      name: as,
      ...(root ? { extends: root } : {}),
      fields: { ...resolved.value },
      body: kindSnapshot(resolved).contract,
    });
  }
  const presets = found as PresetRegistry;
  const resolved = presets.resolved.get(name);
  if (!resolved) {
    throw new RucherError('INVALID_PRESET', `No preset named ${name}`);
  }
  return savePreset(env, workspace, {
    layer,
    name: as,
    extends: name,
    fields: { ...resolved.value },
    body: presetText(resolved),
  });
}

/**
 * The version that masks a definition under its name and extends it, so only what changes is
 * redefined; with `as`, a copy under that name, every field set.
 */
export function customizeDefinition(
  env: NodeJS.ProcessEnv,
  workspace: Owner,
  options: { name: string; layer: EditableLayer; as?: string | undefined },
): SavedDefinition {
  return customizeFamily(env, workspace, options, 'kinds');
}

export function customizePreset(
  env: NodeJS.ProcessEnv,
  workspace: Owner,
  options: { name: string; layer: EditableLayer; as?: string | undefined },
): SavedDefinition {
  return customizeFamily(env, workspace, options, 'presets');
}

function deleteFamily(
  env: NodeJS.ProcessEnv,
  workspace: Owner,
  name: string,
  family: Family,
): DeletedDefinition {
  const found = loadFamily(env, workspace, family);
  const layers: EditableLayer[] = workspace ? ['workspace', 'user'] : ['user'];
  const definition = layers
    .map((layer) =>
      found.all.find((item) => item.layer === layer && item.name === name && item.path),
    )
    .find((item) => item !== undefined);
  if (!definition?.path) {
    throw new RucherError(
      familyCode(family),
      `No ${familyWord(family)} file named ${name} in the ${workspace ? 'workspace or user' : 'user'} layer`,
    );
  }
  remove(definition.path);
  dropOriginal(originalPath(env, workspace, family, definition.layer as EditableLayer, name));
  return { name, layer: definition.layer as EditableLayer, path: definition.path };
}

/** Removes the user or workspace file of that name; a built-in stays. */
export function deleteDefinition(
  env: NodeJS.ProcessEnv,
  workspace: Owner,
  name: string,
): DeletedDefinition {
  return deleteFamily(env, workspace, name, 'kinds');
}

export function deletePreset(
  env: NodeJS.ProcessEnv,
  workspace: Owner,
  name: string,
): DeletedDefinition {
  return deleteFamily(env, workspace, name, 'presets');
}

function holdsRunKey(source: Source, name: string): boolean {
  return source.has(`run.${name}`) || source.has(`run.kinds.${name}`);
}

function runKeyHolders(env: NodeJS.ProcessEnv, name: string): string[] {
  const holders: string[] = [];
  try {
    if (holdsRunKey(loadGlobalConfig(rucherPaths(env).config), name)) holders.push('config.json');
  } catch {
    // A broken global config is left to its own check.
  }
  const root = workspacesDirectory(env);
  if (!exists(root)) return holders;
  for (const folder of readdir(root)) {
    const file = join(root, folder, 'workspace.json');
    if (!exists(file)) continue;
    try {
      const source = workspaceConfig(JSON.parse(readFile(file)) as Record<string, unknown>, file);
      if (holdsRunKey(source, name)) holders.push(file);
    } catch {
      // A broken workspace config is left to its own check.
    }
  }
  return holders;
}

function scanDependents(
  directory: string,
  scanned: Family,
  family: Family,
  name: string,
  currentPath: string,
  dependents: string[],
): void {
  if (!exists(directory)) return;
  for (const file of readdir(directory).filter((entry) => entry.endsWith('.md'))) {
    const path = join(directory, file);
    if (path === currentPath) continue;
    try {
      const { meta } = parseFrontmatter(readFile(path));
      const declared = typeof meta.name === 'string' ? meta.name : file.slice(0, -3);
      if (scanned === family && meta.extends === name) {
        dependents.push(`${familyWord(scanned)} ${declared} (${path})`);
      }
      if (family === 'kinds' && scanned === 'presets' && meta.kind === name) {
        dependents.push(`preset ${declared} (${path})`);
      }
    } catch {
      // An unreadable file cannot name a dependent.
    }
  }
}

function workspaceFolders(env: NodeJS.ProcessEnv): string[] {
  const root = workspacesDirectory(env);
  if (!exists(root)) return [];
  return readdir(root).filter((folder) => exists(join(root, folder, 'workspace.json')));
}

function renameDependents(
  env: NodeJS.ProcessEnv,
  workspace: Owner,
  family: Family,
  name: string,
  currentPath: string,
  layer: EditableLayer,
): string[] {
  const dependents: string[] = [];
  const kinds = loadFamily(env, workspace, 'kinds');
  const presets = loadFamily(env, workspace, 'presets');
  if (family === 'kinds') {
    for (const definition of kinds.all) {
      if (definition.layer !== 'built-in' || definition.extends !== name) continue;
      dependents.push(`kind ${definition.name}`);
    }
  }
  for (const definition of presets.all) {
    if (definition.layer !== 'built-in') continue;
    if (family === 'presets' && definition.extends === name) {
      dependents.push(`preset ${definition.name}`);
    }
    if (family === 'kinds' && (definition.value as { kind?: string } | undefined)?.kind === name) {
      dependents.push(`preset ${definition.name}`);
    }
  }
  for (const scanned of ['kinds', 'presets'] as const) {
    scanDependents(
      layerDirectory(env, null, 'user', scanned),
      scanned,
      family,
      name,
      currentPath,
      dependents,
    );
    if (layer === 'workspace' && workspace) {
      scanDependents(
        layerDirectory(env, workspace, 'workspace', scanned),
        scanned,
        family,
        name,
        currentPath,
        dependents,
      );
    }
    if (layer === 'user') {
      for (const folder of workspaceFolders(env)) {
        scanDependents(
          join(workspacesDirectory(env), folder, scanned),
          scanned,
          family,
          name,
          currentPath,
          dependents,
        );
      }
    }
  }
  if (family === 'kinds') dependents.push(...runKeyHolders(env, name));
  return dependents;
}

function renameFamily(
  env: NodeJS.ProcessEnv,
  workspace: Owner,
  options: { name: string; to: string; layer: EditableLayer },
  family: Family,
): SavedDefinition {
  const { name, to, layer } = options;
  const found = loadFamily(env, workspace, family);
  const current = found.all.find(
    (definition) => definition.layer === layer && definition.name === name && definition.path,
  );
  if (!current?.path) {
    throw new RucherError(
      familyCode(family),
      `No ${familyWord(family)} named ${name} in the ${layer} layer`,
    );
  }
  if (name === to) {
    return { name, layer, path: current.path, created: false };
  }
  if (current.error) {
    throw new RucherError(
      familyCode(family),
      `${current.path}: ${current.error}; fix the file before renaming it`,
    );
  }
  const taken = found.all.find(
    (definition) => definition.layer === layer && definition.name === to,
  );
  if (taken) {
    throw new RucherError(
      familyCode(family),
      `${familyWord(family)} ${to} is already in the ${layer} layer (${taken.path})`,
    );
  }
  const directory = layerDirectory(env, workspace, layer, family);
  const target = join(directory, `${to}.md`);
  if (target !== current.path && exists(target)) takenPath(target, family);
  const dependents = renameDependents(env, workspace, family, name, current.path, layer);
  if (dependents.length) {
    throw new RucherError(
      familyCode(family),
      `Cannot rename ${familyWord(family)} ${name}: used by ${dependents.join(', ')}`,
    );
  }
  const parsed = parseFrontmatter(readFile(current.path));
  const extendsName =
    parsed.meta.extends === name ? name : (parsed.meta.extends as string | undefined);
  const { name: _name, extends: _extends, ...fields } = parsed.meta;
  const saved = saveFamily(
    env,
    workspace,
    {
      layer,
      name: to,
      ...(extendsName === undefined ? {} : { extends: extendsName }),
      fields,
      body: parsed.body,
    },
    family,
    undefined,
    current.path,
  );
  if (saved.path !== target) move(saved.path, target);
  const from = originalPath(env, workspace, family, layer, name);
  const stored = readOriginal(from);
  dropOriginal(from);
  if (stored !== null) write(originalPath(env, workspace, family, layer, to), stored);
  return { ...saved, path: target, created: false };
}

export function renameDefinition(
  env: NodeJS.ProcessEnv,
  workspace: Owner,
  options: { name: string; to: string; layer: EditableLayer },
): SavedDefinition {
  return renameFamily(env, workspace, options, 'kinds');
}

export function renamePreset(
  env: NodeJS.ProcessEnv,
  workspace: Owner,
  options: { name: string; to: string; layer: EditableLayer },
): SavedDefinition {
  return renameFamily(env, workspace, options, 'presets');
}

function chooseFamily(
  env: NodeJS.ProcessEnv,
  workspace: Owner,
  name: string,
  choice: OriginalChoice,
  family: Family,
): void {
  const found = loadFamily(env, workspace, family);
  const top = found.top.get(name);
  if (!top || top.layer === 'built-in' || !top.path) {
    throw new RucherError(familyCode(family), `No customized ${familyWord(family)} named ${name}`);
  }
  const layer = top.layer as EditableLayer;
  const { body: inherited, masks } = inheritedOf(found, top.path);
  if (!masks) {
    throw new RucherError(
      familyCode(family),
      `${familyWord(family)} ${name} does not customize a definition below`,
    );
  }
  const storedPath = originalPath(env, workspace, family, layer, name);
  if (choice === 'keep') {
    write(storedPath, inherited);
    return;
  }
  const parsed = parseFrontmatter(readFile(top.path));
  const { name: _name, extends: extendsName, ...fields } = parsed.meta;
  saveFamily(
    env,
    workspace,
    {
      layer,
      name,
      ...(typeof extendsName === 'string' ? { extends: extendsName } : {}),
      fields,
      body: '',
    },
    family,
  );
  dropOriginal(storedPath);
}

export function chooseOriginal(
  env: NodeJS.ProcessEnv,
  workspace: Owner,
  name: string,
  choice: OriginalChoice,
): void {
  chooseFamily(env, workspace, name, choice, 'kinds');
}

export function choosePresetOriginal(
  env: NodeJS.ProcessEnv,
  workspace: Owner,
  name: string,
  choice: OriginalChoice,
): void {
  chooseFamily(env, workspace, name, choice, 'presets');
}

function offWarning(env: NodeJS.ProcessEnv, harness: string): string[] {
  try {
    const config = configLevels(env);
    return harnessIsOff(config, harness) ? [harnessOffText(harness)] : [];
  } catch {
    // The banner of the broken config says it.
    return [];
  }
}

export function presetWarnings(
  env: NodeJS.ProcessEnv,
  workspace: Owner,
  name?: string,
  found: PresetRegistry = loadFamily(env, workspace, 'presets') as PresetRegistry,
): string[] {
  const kinds = loadKinds(rucherPaths(env).config, workspace);
  const names = name ? [name] : [...found.resolved.keys()];
  return names.flatMap((presetName) => {
    const resolved = found.resolved.get(presetName);
    if (!resolved) return [];
    const warnings = found.warnings
      .filter((warning) => warning.name === presetName)
      .map((warning) => warning.message);
    const mode = resolved.value.mode ?? kinds.resolved.get(resolved.value.kind ?? '')?.value.mode;
    const run = resolved.value.run;
    if (mode === 'fork' && run && (run.harness || run.model)) {
      warnings.push("A fork keeps the session's harness and model");
    }
    if (run?.harness) warnings.push(...offWarning(env, run.harness));
    return warnings;
  });
}
