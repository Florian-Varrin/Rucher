import {
  addSpecFolder,
  clearDetachedSpec,
  type Ctx,
  type DetachedSpecPlace,
  type FolderSpecReadRow,
  findSpecGiven,
  findSpecIndex,
  findSpecSnapshot,
  getAgentById,
  getSession,
  listAgents,
  listAttachedSpecFolders,
  listDetachedSpecs,
  listFolderSpecReads,
  listJobs,
  listSpecFolders,
  listSpecReads,
  listSpecSnapshots,
  recordDetachedSpec,
  recordSpecIndex,
  recordSpecRead,
  putSpecGiven,
  recordSpecSnapshot,
  noteWorkspaceSpecs,
  removeSpecFolder,
  removeSpecGiven,
  requireAgent,
  setSpecReadTold,
  type SpecEntryState,
  type SpecFolderRow,
  type SpecGiven,
  type SpecReadRow,
  type SpecSnapshot,
  specRevisions,
  type Workspace,
} from '@rucher/carnet';
import {
  parseSpecIndex,
  SPEC_INDEX_FILE,
  type SpecDocument,
  specDocument,
  specIndexLines,
} from '@rucher/config';
import { RucherError, type SpecEntry, type SpecIndex, type SpecLaunch } from '@rucher/protocol';
import {
  expandHome,
  readdirEntries,
  readFile,
  realPath,
  realPathStrict,
  stat,
  strictlyInside,
} from '@rucher/system';
import { createHash } from 'node:crypto';
import { isAbsolute, join, resolve } from 'node:path';
import { underRunDirectory } from './documents.ts';
import { specIgnore } from './spec-ignore.ts';
import { textParts } from './spec-parts.ts';
import { loadWorkspace, writeWorkspaceSpecs } from './workspace/workspace.ts';

export type SpecLevel = 'workspace' | 'session' | 'agent';

export interface SpecFolder {
  level: SpecLevel;
  path: string;
  indexFile: string;
}

export type ReadSpecFolder = SpecFolder &
  (
    | {
        index: SpecIndex;
        /** Says that the index is the last valid one. */
        stale?: string | undefined;
        problem?: undefined;
      }
    | { index?: undefined; stale?: undefined; problem: string }
  );

export interface SpecPiece {
  folder: string;
  stale?: string | undefined;
  revision: string | null;
  entry: SpecEntry;
  /** The title asked for; null for the whole file. */
  section: string | null;
  /** The whole title of the section's heading. */
  heading: string | null;
  file: string;
  text: string;
  /** The lines of a section, counted from 1. */
  lines: { from: number; to: number } | null;
}

export interface SpecSectionChange {
  title: string;
  change: 'added' | 'removed' | 'modified';
}

export interface SpecEntryChange {
  id: string;
  path: string;
  change: 'added' | 'removed' | 'modified';
  sections: SpecSectionChange[];
  /** The file changed and its description did not. */
  descriptionMayBeStale: boolean;
  /** The listed file can no longer be read. */
  missing?: true | undefined;
}

export type SpecFolderChanges = SpecFolder &
  (
    | {
        since: { revision: string | null; at: string };
        revision: string | null;
        entries: SpecEntryChange[];
        stale?: string | undefined;
        problem?: undefined;
      }
    | { since?: undefined; revision?: undefined; entries?: undefined; problem: string }
  );

/** A piece read earlier that is no longer what it was. */
export interface StaleSpecRead {
  folder: string;
  ref: string;
  /** `unreadable`: its folder cannot be read, so whether it changed is not known. */
  change: 'modified' | 'removed' | 'unreadable';
  problem?: string | undefined;
  readRevision: string | null;
  revision: string | null;
  readAt: string;
}

export interface SpecOwner {
  ctx: Ctx;
  workspace: Workspace | null;
  env: NodeJS.ProcessEnv;
  session: string;
  agent?: string | undefined;
  /** Runs what writes Carnet in one transaction: files are read before it, not while it lasts. */
  write<T>(run: () => T): T;
}

const hashOf = (text: string) => createHash('sha256').update(text).digest('hex');

const reason = (error: unknown) => (error instanceof Error ? error.message : String(error));

function indexFileName(name: string): string {
  if (name === '.' || name === '..' || /[/\\]/.test(name) || !name) {
    throw new RucherError('INVALID_SPEC', `The index is a file name in the spec folder: ${name}`);
  }
  return name;
}

/** The real path of a file of the folder; links and `..` never lead out of it. */
function fileInside(folder: string, path: string): string {
  let root: string;
  let real: string;
  try {
    root = realPathStrict(folder);
    real = realPathStrict(join(folder, path));
  } catch {
    throw new RucherError('SPEC_NOT_FOUND', `No file ${path} in ${folder}`);
  }
  if (!strictlyInside(real, root)) {
    throw new RucherError('INVALID_SPEC', `${path} leads outside the spec folder ${folder}`);
  }
  if (!stat(real)?.isFile()) {
    throw new RucherError('INVALID_SPEC', `${path} is not a file in ${folder}`);
  }
  return real;
}

export function readInside(folder: string, path: string): string {
  return readFile(fileInside(folder, path));
}

function entryState(folder: string, entry: SpecEntry): SpecEntryState {
  let text: string | undefined;
  try {
    text = readInside(folder, entry.path);
  } catch {
    text = undefined;
  }
  const document = text === undefined ? undefined : specDocument(text);
  return {
    id: entry.id,
    path: entry.path,
    description: entry.description,
    hash: text === undefined ? null : hashOf(text),
    sections: entry.sections.map(({ title, description }) => {
      const section = document?.section(title);
      return { title, description, hash: section ? hashOf(section.text) : null };
    }),
  };
}

interface Indexed extends SpecFolder {
  /** Where the folder really is: what its files are read from. */
  real: string;
  /** What its snapshots and reads are kept under. */
  key: string;
  index: SpecIndex;
  revision: string | null;
  /** The text `index` was read from. */
  source: string;
  /** Why the index in the folder is refused, when `index` is the last valid one. */
  invalid?: string | undefined;
  stale?: string | undefined;
}

interface Loaded extends Indexed {
  entries: SpecEntryState[];
}

type Failed = SpecFolder & { problem: string };
type IndexAttempt = Indexed | Failed;
type Attempt = Loaded | Failed;

// The spelling `spec_folders` keeps, so a renamed run directory rewrites every row alike.
function spelled(owner: SpecOwner, absolute: string): string {
  const runDirectory = owner.workspace?.runDirectory;
  return runDirectory ? underRunDirectory(absolute, runDirectory) : realPath(absolute);
}

// The index alone: no file it lists is read.
function loadIndex(owner: SpecOwner, folder: SpecFolder): Indexed {
  if (!stat(folder.path)?.isDirectory()) {
    throw new RucherError('INVALID_SPEC', `No spec folder ${folder.path}`);
  }
  const real = realPathStrict(folder.path);
  let file: string;
  try {
    file = fileInside(real, folder.indexFile);
  } catch (error) {
    if (!(error instanceof RucherError) || error.code !== 'SPEC_NOT_FOUND') throw error;
    throw new RucherError('INVALID_SPEC', `No index ${folder.indexFile} in ${folder.path}`);
  }
  const key = spelled(owner, folder.path);
  const read = validIndex(owner, folder, key, readFile(file));
  return { ...folder, real, key, ...read, revision: read.index.revision ?? null };
}

/** The index of a text, else the last valid one of the folder. */
function validIndex(
  owner: SpecOwner,
  folder: SpecFolder,
  key: string,
  source: string,
): Pick<Indexed, 'index' | 'source' | 'invalid' | 'stale'> {
  const origin = join(folder.path, folder.indexFile);
  try {
    return { index: parseSpecIndex(source, origin), source };
  } catch (error) {
    if (!(error instanceof RucherError)) throw error;
    const last = findSpecIndex(owner.ctx, key, folder.indexFile);
    if (last === undefined) throw error;
    let index: SpecIndex;
    try {
      index = parseSpecIndex(last, origin);
    } catch {
      throw error;
    }
    const [, first] = error.message.split('\n');
    const stale = `${folder.indexFile} is invalid, this is the last valid one (${first})`;
    return { index, source: last, invalid: error.message, stale };
  }
}

function hashed(folder: Indexed): Loaded {
  const entries = folder.index.entries.map((entry) => entryState(folder.real, entry));
  return { ...folder, entries };
}

const loadFolder = (owner: SpecOwner, folder: SpecFolder) => hashed(loadIndex(owner, folder));

const listedEntries = ({ index }: Indexed) =>
  index.entries.map(({ id, path, description }) => ({ id, path, description }));

export function specFolderEntries(owner: SpecOwner, path: string, indexFile: string) {
  const loaded = tryIndex(owner, { level: 'session', path, indexFile });
  return 'problem' in loaded ? undefined : listedEntries(loaded);
}

function tryIndex(owner: SpecOwner, folder: SpecFolder): IndexAttempt {
  try {
    return loadIndex(owner, folder);
  } catch (error) {
    return { ...folder, problem: reason(error) };
  }
}

function tryLoad(owner: SpecOwner, folder: SpecFolder): Attempt {
  const indexed = tryIndex(owner, folder);
  return 'problem' in indexed ? indexed : hashed(indexed);
}

// Every read of an index keeps the hashes it saw, which later reads are compared with.
function keep(owner: SpecOwner, folders: readonly Attempt[]): void {
  for (const folder of folders) {
    if ('problem' in folder) continue;
    const { key, indexFile, revision, entries, source } = folder;
    recordSpecIndex(owner.ctx, key, indexFile, source);
    recordSpecSnapshot(owner.ctx, key, indexFile, { revision, entries });
  }
}

export function workspaceFolders(
  workspace: Workspace | null,
  env: NodeJS.ProcessEnv,
): SpecFolder[] {
  const written = workspace?.specs;
  if (written === undefined) return [];
  const refuse = () =>
    new RucherError(
      'CONFIG_INVALID',
      `${join(workspace!.definition, 'workspace.json')}: specs is a list of folders, each an absolute or ~ path, or { "path", "index" }`,
    );
  if (!Array.isArray(written)) throw refuse();
  return written.map((item: unknown) => {
    const value = typeof item === 'string' ? { path: item } : item;
    if (typeof value !== 'object' || value === null) throw refuse();
    const { path, index = SPEC_INDEX_FILE, ...rest } = value as Record<string, unknown>;
    if (typeof path !== 'string' || typeof index !== 'string' || Object.keys(rest).length) {
      throw refuse();
    }
    const expanded = expandHome(path, env);
    if (!isAbsolute(expanded)) throw refuse();
    return { level: 'workspace', path: resolve(expanded), indexFile: indexFileName(index) };
  });
}

function agentId(owner: SpecOwner): number | null {
  return owner.agent ? requireAgent(owner.ctx, owner.session, owner.agent).id : null;
}

const level = (row: SpecFolderRow): SpecLevel => (row.agentId === null ? 'session' : 'agent');

/** The folders a session or agent gets: the workspace's, the session's, then its own, each once. */
export function specFolders(owner: SpecOwner): SpecFolder[] {
  const attached = listSpecFolders(owner.ctx, owner.session, agentId(owner)).map((row) => ({
    level: level(row),
    path: row.path,
    indexFile: row.indexFile,
  }));
  return distinct([...workspaceFolders(owner.workspace, owner.env), ...attached]);
}

function distinct(folders: readonly SpecFolder[]): SpecFolder[] {
  const seen = new Set<string>();
  return folders.filter((folder) => {
    const real = stat(folder.path) ? realPathStrict(folder.path) : folder.path;
    const key = `${real}\n${folder.indexFile}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export interface SpecFolderInput {
  path: string;
  index?: string | undefined;
  cwd?: string | undefined;
}

function storedPath(owner: SpecOwner, input: SpecFolderInput): string {
  const absolute = resolve(input.cwd ?? process.cwd(), expandHome(input.path, owner.env));
  return spelled(owner, absolute);
}

/** The same for `~`, linked and real spellings of a folder. */
export const spellingKey = (folder: { path: string; indexFile: string }, env: NodeJS.ProcessEnv) =>
  holderKey({ path: resolve(expandHome(folder.path, env)), indexFile: folder.indexFile });

function clearDetachedSpellings(
  owner: SpecOwner,
  workspace: string,
  path: string,
  indexFile: string,
): void {
  const target = spellingKey({ path, indexFile }, owner.env);
  for (const row of listDetachedSpecs(owner.ctx, workspace)) {
    if (spellingKey(row, owner.env) === target) {
      clearDetachedSpec(owner.ctx, workspace, row.path, row.indexFile);
    }
  }
}

function openAgentId(owner: SpecOwner): number | null {
  if (!owner.agent) return null;
  const agent = requireAgent(owner.ctx, owner.session, owner.agent);
  if (agent.status === 'closed') {
    throw new RucherError('INVALID_SPEC', `${agent.name} is closed`);
  }
  return agent.id;
}

export type AttachedSpecFolder = SpecFolder & {
  /** False when the folder was already attached there. */
  added: boolean;
};

/** With an agent, the folder is that open agent's own. */
export function attachSpecFolder(owner: SpecOwner, input: SpecFolderInput): AttachedSpecFolder {
  openAgentId(owner);
  const folder: SpecFolder = {
    level: owner.agent ? 'agent' : 'session',
    path: storedPath(owner, input),
    indexFile: indexFileName(input.index ?? SPEC_INDEX_FILE),
  };
  const loaded = loadFolder(owner, folder);
  // Only a valid index is attached.
  if (loaded.invalid !== undefined) throw new RucherError('CONFIG_INVALID', loaded.invalid);
  const { added } = owner.write(() => {
    keep(owner, [loaded]);
    const row = addSpecFolder(owner.ctx, owner.session, {
      path: folder.path,
      indexFile: folder.indexFile,
      agentId: openAgentId(owner),
    });
    if (owner.workspace) {
      clearDetachedSpellings(owner, owner.workspace.name, folder.path, folder.indexFile);
    }
    return row;
  });
  return { ...folder, added };
}

/** What has the index written, for a folder that has none. */
export function missingIndexLaunch(
  input: SpecFolderInput & { attach: string },
  env: NodeJS.ProcessEnv,
): SpecLaunch | undefined {
  const folder = resolve(expandHome(input.path, env));
  const indexFile = indexFileName(input.index ?? SPEC_INDEX_FILE);
  if (!stat(folder)?.isDirectory() || stat(join(folder, indexFile))) return undefined;
  return { folder, ...otherIndex(indexFile), attach: input.attach };
}

const otherIndex = (indexFile: string) =>
  indexFile === SPEC_INDEX_FILE ? {} : { index: indexFile };

export function detachSpecFolder(
  owner: SpecOwner,
  input: SpecFolderInput,
  options: { record?: boolean | undefined } = {},
): string {
  const path = storedPath(owner, input);
  const ownRows = (id: number | null) =>
    listSpecFolders(owner.ctx, owner.session, id).filter((row) => row.agentId === id);
  const isAsked = (row: SpecFolderRow) =>
    (input.index === undefined || row.indexFile === input.index) &&
    spellingKey(row, owner.env) === spellingKey({ path, indexFile: row.indexFile }, owner.env);
  const id = agentId(owner);
  // A closed agent keeps its folders when an open one takes its name: the open one comes first.
  const namesakes = listAgents(owner.ctx, owner.session, { includeClosed: true })
    .filter((agent) => agent.name === owner.agent)
    .map((agent) => agent.id)
    .reverse();
  const rows =
    [id, ...namesakes]
      .map((holder) => ownRows(holder).filter(isAsked))
      .find((found) => found.length) ?? [];
  if (!rows.length) {
    const own = ownRows(id);
    throw new RucherError(
      'SPEC_NOT_FOUND',
      `No spec folder ${path} on ${owner.agent ?? 'this session'}: ${own.map((row) => row.path).join(', ') || 'none is attached'}`,
    );
  }
  const session = getSession(owner.ctx, owner.session);
  const workspace = owner.workspace?.name ?? session?.workspace;
  for (const row of rows) {
    if (workspace && options.record !== false) {
      clearDetachedSpellings(owner, workspace, row.path, row.indexFile);
      recordDetachedSpec(owner.ctx, {
        workspace,
        path: row.path,
        indexFile: row.indexFile,
        place: row.agentId === null ? 'session' : 'agent',
        sessionId: owner.session,
        sessionName: session?.name ?? null,
        agentName: owner.agent ?? null,
      });
    }
    removeSpecFolder(owner.ctx, row.id);
  }
  return rows.at(-1)!.path;
}

function sameWorkspaceFolder(owner: SpecOwner, input: SpecFolderInput) {
  return (folder: SpecFolder) =>
    (input.index === undefined || folder.indexFile === input.index) &&
    spellingKey(folder, owner.env) ===
      spellingKey({ path: input.path, indexFile: folder.indexFile }, owner.env);
}

function refuseHeldWorkspace(owner: SpecOwner): void {
  if (!owner.workspace) return;
  const loaded = loadWorkspace(owner.workspace.name, owner.env);
  if (loaded.configHeld) {
    throw new RucherError('CONFIG_INVALID', loaded.configProblem ?? 'workspace.json is broken');
  }
}

function writtenSpecs(owner: SpecOwner) {
  if (!owner.workspace) throw new RucherError('INVALID_SPEC', 'No workspace to attach to');
  const workspace = loadWorkspace(owner.workspace.name, owner.env);
  return {
    name: workspace.name,
    definition: workspace.definition,
    folders: workspaceFolders(workspace, owner.env),
    written: (workspace.specs ?? []) as unknown[],
  };
}

export function attachWorkspaceSpecFolder(
  owner: SpecOwner,
  input: SpecFolderInput,
): AttachedSpecFolder {
  refuseHeldWorkspace(owner);
  const { name, definition, folders, written } = writtenSpecs(owner);
  const absolute = resolve(expandHome(input.path, owner.env));
  const indexFile = indexFileName(input.index ?? SPEC_INDEX_FILE);
  const folder: SpecFolder = { level: 'workspace', path: absolute, indexFile };
  const loaded = loadFolder(owner, folder);
  if (loaded.invalid !== undefined) throw new RucherError('CONFIG_INVALID', loaded.invalid);
  owner.write(() => keep(owner, [loaded]));
  // `~` is kept as typed.
  const path = input.path.startsWith('~') ? input.path : absolute;
  const added = holdInWorkspace(owner, { name, definition, folders, written }, path, indexFile);
  return { ...folder, added };
}

// False when the workspace already had the folder.
function holdInWorkspace(
  owner: SpecOwner,
  { name, definition, folders, written }: ReturnType<typeof writtenSpecs>,
  path: string,
  indexFile: string,
): boolean {
  const added = !folders.some(sameWorkspaceFolder(owner, { path, index: indexFile }));
  const item = indexFile === SPEC_INDEX_FILE ? path : { path, index: indexFile };
  owner.write(() => {
    clearDetachedSpellings(owner, name, path, indexFile);
    if (!added) return;
    noteWorkspaceSpecs(owner.ctx, name);
    writeWorkspaceSpecs(definition, [...written, item]);
  });
  return added;
}

/**
 * Puts back what a detach took from this place, or nothing once its record is gone. The index is not
 * read: the folder may be gone or its index invalid by then.
 */
export function undetachSpecFolder(
  owner: SpecOwner,
  input: SpecFolderInput,
  place: DetachedSpecPlace,
): { folder: string } | undefined {
  const indexFile = indexFileName(input.index ?? SPEC_INDEX_FILE);
  const asked = spellingKey({ path: input.path, indexFile }, owner.env);
  const workspace = owner.workspace?.name;
  const row = (workspace ? listDetachedSpecs(owner.ctx, workspace) : []).find(
    (item) =>
      item.removedAt === null &&
      item.place === place &&
      (place === 'workspace' || item.sessionId === owner.session) &&
      (place !== 'agent' || item.agentName === owner.agent) &&
      spellingKey(item, owner.env) === asked,
  );
  if (!row) return undefined;
  if (place === 'workspace') {
    refuseHeldWorkspace(owner);
    holdInWorkspace(owner, writtenSpecs(owner), row.path, row.indexFile);
  } else {
    owner.write(() => {
      addSpecFolder(owner.ctx, owner.session, {
        path: row.path,
        indexFile: row.indexFile,
        agentId: agentId(owner),
      });
      clearDetachedSpellings(owner, row.workspace, row.path, row.indexFile);
    });
  }
  return { folder: row.path };
}

export function detachWorkspaceSpecFolder(
  owner: SpecOwner,
  input: SpecFolderInput,
  options: { record?: boolean | undefined } = {},
): string {
  refuseHeldWorkspace(owner);
  const { name, definition, folders, written } = writtenSpecs(owner);
  const same = sameWorkspaceFolder(owner, input);
  const kept = written.filter((_, at) => !same(folders[at]!));
  if (kept.length === written.length) {
    throw new RucherError('SPEC_NOT_FOUND', `No spec folder ${input.path} on the workspace`);
  }
  let stored = input.path;
  owner.write(() => {
    written.forEach((item, at) => {
      if (!same(folders[at]!)) return;
      const path = typeof item === 'string' ? item : (item as { path: string }).path;
      stored = path;
      if (options.record === false) return;
      clearDetachedSpellings(owner, name, path, folders[at]!.indexFile);
      recordDetachedSpec(owner.ctx, {
        workspace: name,
        path,
        indexFile: folders[at]!.indexFile,
        place: 'workspace',
      });
    });
    noteWorkspaceSpecs(owner.ctx, name);
    writeWorkspaceSpecs(definition, kept);
  });
  return stored;
}

/** Each folder with its index, or why it cannot be read. */
export function readSpecs(owner: SpecOwner): ReadSpecFolder[] {
  return openSpecs(owner).read();
}

function readFolder(loaded: Attempt): ReadSpecFolder {
  const { level: folderLevel, path, indexFile } = loaded;
  return 'problem' in loaded
    ? { level: folderLevel, path, indexFile, problem: loaded.problem }
    : { level: folderLevel, path, indexFile, index: loaded.index, stale: loaded.stale };
}

// The folders that could hold the piece were read, and it is in none.
class MissingPiece extends RucherError {
  constructor(message: string) {
    super('SPEC_NOT_FOUND', message);
  }
}

const oneLine = (text: string) => text.replace(/\s*\n\s*/g, '; ');

function unknownEntry(id: string, folders: readonly IndexAttempt[], nor = '') {
  const lines = folders.map((folder) =>
    'problem' in folder
      ? `${folder.path}: ${folder.problem}`
      : `${folder.path}: ${folder.index.entries.map((entry) => entry.id).join(', ') || 'no entry'}`,
  );
  const listed = lines.length ? `\n${lines.join('\n')}` : ': no spec folder is attached';
  // A folder that cannot be read, or whose index is invalid, may hold it: that goes on the first
  // line, the one a brief keeps.
  const broken = folders.flatMap((folder) => {
    if ('problem' in folder) return [`${folder.path} cannot be read (${oneLine(folder.problem)})`];
    return folder.stale ? [`in ${folder.path}, ${folder.stale}`] : [];
  });
  if (!broken.length) return new MissingPiece(`No spec entry ${id}${nor}${listed}`);
  return new RucherError(
    'SPEC_NOT_FOUND',
    `No spec entry ${id}${nor}; ${broken.join('; ')}${listed}`,
  );
}

const named = ({ path, indexFile }: SpecFolder) =>
  indexFile === SPEC_INDEX_FILE ? path : `${path} (index ${indexFile})`;

export interface SpecPieceOptions {
  folder?: string | undefined;
  /** The index file of the folder, when it is attached with several. */
  index?: string | undefined;
  cwd?: string | undefined;
}

function chosenFolders(owner: SpecOwner, options: SpecPieceOptions): SpecFolder[] {
  const attached = specFolders(owner);
  const { folder, index, cwd } = options;
  if (folder === undefined && index === undefined) return attached;
  const path = folder === undefined ? undefined : storedPath(owner, { path: folder, cwd });
  const chosen = attached.filter(
    (candidate) =>
      (path === undefined || spelled(owner, candidate.path) === path) &&
      (index === undefined || candidate.indexFile === index),
  );
  if (!chosen.length) {
    const asked = [folder, index && `index ${index}`].filter(Boolean).join(', ');
    throw new RucherError(
      'SPEC_NOT_FOUND',
      `No spec folder ${asked} is attached: ${attached.map(named).join(', ') || 'none is'}`,
    );
  }
  return chosen;
}

class AmbiguousEntry extends RucherError {
  readonly folders: string[];

  constructor(id: string, folders: string[]) {
    super('SPEC_NOT_FOUND', `Several spec folders hold ${id}, name one: ${folders.join(', ')}`);
    this.folders = folders;
  }
}

// A piece as it is now, among folders already read.
function findPiece(
  folders: readonly IndexAttempt[],
  ref: string,
  nor?: string,
): { piece: SpecPiece; folder: Indexed } {
  const at = ref.indexOf('#');
  const id = at < 0 ? ref : ref.slice(0, at);
  const title = at < 0 ? null : ref.slice(at + 1);
  const holding = folders.flatMap((folder) => {
    if ('problem' in folder) return [];
    const entry = folder.index.entries.find((candidate) => candidate.id === id);
    return entry ? [{ folder, entry }] : [];
  });
  if (holding.length > 1) {
    throw new AmbiguousEntry(
      id,
      holding.map(({ folder }) => named(folder)),
    );
  }
  if (!holding[0]) throw unknownEntry(id, folders, nor);
  const { folder, entry } = holding[0];
  const since = folder.stale ? ` · ${folder.stale}` : '';
  let file: string;
  try {
    file = fileInside(folder.real, entry.path);
  } catch (error) {
    if (!since || !(error instanceof RucherError)) throw error;
    throw new RucherError(error.code, `${error.message}${since}`);
  }
  const content = readFile(file);
  const document = title === null ? undefined : specDocument(content);
  const section = title ? document?.section(title) : undefined;
  if (document && !section) {
    const message = noSection(document, title!, entry, since);
    // Under an invalid index, whether the piece is gone is not known.
    if (since) throw new RucherError('SPEC_NOT_FOUND', message);
    throw new MissingPiece(message);
  }
  const piece: SpecPiece = {
    folder: folder.path,
    stale: folder.stale,
    revision: folder.revision,
    entry,
    section: title,
    heading: section ? section.heading : null,
    file,
    text: section ? section.text : content,
    lines: section ? { from: section.from, to: section.to } : null,
  };
  return { piece, folder };
}

// Keeps the states seen along with what was read of one of them.
function noteRead(
  owner: SpecOwner,
  folders: readonly Attempt[],
  folder: Indexed,
  piece: SpecPiece,
): void {
  owner.write(() => {
    keep(owner, folders);
    recordSpecRead(owner.ctx, owner.session, agentId(owner), {
      folder: folder.key,
      indexFile: folder.indexFile,
      entry: piece.entry.id,
      section: piece.section,
      revision: folder.revision,
      hash: hashOf(piece.text),
    });
  });
}

/**
 * One entry (`id`) or one section (`id#start of its title`), noted as read. `folder` picks one when
 * several hold the id.
 */
export function readSpecPiece(
  owner: SpecOwner,
  ref: string,
  options: SpecPieceOptions = {},
): SpecPiece {
  const folders = chosenFolders(owner, options).map((folder) => tryLoad(owner, folder));
  const { piece, folder } = findPiece(folders, ref);
  noteRead(owner, folders, folder, piece);
  return piece;
}

export interface SpecPiecePart extends SpecPiece {
  part: number;
  parts: number;
  /** The piece is no longer the one the first part was cut from. */
  changed: boolean;
}

/**
 * A piece in parts of `max` bytes at most, `text` being the one asked for. Only the first part notes
 * the read, so that a change between two parts still shows.
 */
export function readSpecPart(
  owner: SpecOwner,
  ref: string,
  options: SpecPieceOptions & { part?: number | undefined; max: number },
): SpecPiecePart {
  const folders = chosenFolders(owner, options).map((folder) => tryLoad(owner, folder));
  const { piece, folder } = findPiece(folders, ref);
  const parts = textParts(piece.text, options.max);
  const part = options.part ?? 1;
  const text = parts[part - 1];
  if (text === undefined) {
    throw new RucherError('INVALID_SPEC', `${ref} has ${parts.length} part(s), not ${part}`);
  }
  let changed = false;
  if (part === 1) noteRead(owner, folders, folder, piece);
  else {
    const first = listSpecReads(owner.ctx, owner.session, agentId(owner)).find(
      (read) =>
        read.folder === folder.key &&
        read.indexFile === folder.indexFile &&
        read.entry === piece.entry.id &&
        read.section === piece.section,
    );
    changed = first !== undefined && first.hash !== hashOf(piece.text);
  }
  return { ...piece, text, part, parts: parts.length, changed };
}

export const SPEC_SEARCH_MAX = 20;
const SPEC_SEARCH_LINE = 160;
const goesOn = /^[._-]?[\p{L}\p{N}]/u;
const SPACE = /[\s\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]/u;
const APOSTROPHE = /['\u2018\u2019\u201A\u201B\u2032\u00B4\u0060]/u;
const QUOTE = /["\u201C\u201D\u201E\u201F\u2033\u00AB\u00BB]/u;

export interface SpecSearchHit {
  folder: string;
  indexFile: string;
  ref: string;
  file: string;
  line: number;
  text: string;
  place?: string | undefined;
}

export interface SpecSearchSkip {
  folder: string;
  file?: string | undefined;
  reason: string;
}

export interface SpecSearchResult {
  hits: SpecSearchHit[];
  total: number;
  skipped: SpecSearchSkip[];
  stale: { folder: string; note: string }[];
  rest: { id: string; count: number }[];
}

function foldChar(ch: string): string {
  if (APOSTROPHE.test(ch)) return "'";
  if (QUOTE.test(ch)) return '"';
  return ch.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
}

function foldQuery(text: string): string {
  let out = '';
  let space = false;
  for (const ch of text) {
    if (SPACE.test(ch)) {
      space = out.length > 0;
      continue;
    }
    if (space) {
      out += ' ';
      space = false;
    }
    out += foldChar(ch);
  }
  return out;
}

function noSection(document: SpecDocument, title: string, entry: SpecEntry, since = ''): string {
  const titles = document.headings.map((heading) => `- ${heading.title}`);
  const has = titles.length ? `, which has:\n${titles.join('\n')}` : ', which has no heading';
  return `No section starting with "${title}" in ${entry.id} (${entry.path})${since}${has}`;
}

function foldParagraph(lines: readonly string[], from: number) {
  const display: string[] = [];
  const folded: string[] = [];
  const foldToDisplay: number[] = [];
  const foldToLine: number[] = [];
  let space = false;
  const flushSpace = (line: number) => {
    if (!space) return;
    const at = display.length;
    display.push(' ');
    folded.push(' ');
    foldToDisplay.push(at);
    foldToLine.push(line);
    space = false;
  };
  lines.forEach((line, at) => {
    const lineNo = from + at;
    for (const ch of line) {
      if (SPACE.test(ch)) {
        space = display.length > 0;
        continue;
      }
      flushSpace(lineNo);
      const displayAt = display.length;
      // One item per UTF-16 unit, as indexOf and slice count.
      display.push(...ch.split(''));
      for (const one of foldChar(ch).split('')) {
        folded.push(one);
        foldToDisplay.push(displayAt);
        foldToLine.push(lineNo);
      }
    }
    space = display.length > 0;
  });
  return { display: display.join(''), folded: folded.join(''), foldToDisplay, foldToLine };
}

function excerpt(
  display: string,
  foldToDisplay: readonly number[],
  at: number,
  length: number,
): string {
  if (display.length <= SPEC_SEARCH_LINE) return display;
  const start = foldToDisplay[at] ?? 0;
  const end = (foldToDisplay[Math.min(foldToDisplay.length - 1, at + length - 1)] ?? start) + 1;
  let from = Math.max(0, start - Math.floor((SPEC_SEARCH_LINE - (end - start)) / 2));
  let to = Math.min(display.length, from + SPEC_SEARCH_LINE);
  from = Math.max(0, to - SPEC_SEARCH_LINE);
  // No half of a pair left at a cut.
  const cut = display.slice(from, to).replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/g, '');
  return `${from > 0 ? '…' : ''}${cut}${to < display.length ? '…' : ''}`;
}

function paragraphs(lines: readonly string[]): { from: number; lines: string[] }[] {
  const out: { from: number; lines: string[] }[] = [];
  let start = -1;
  let buf: string[] = [];
  const flush = () => {
    if (buf.length) out.push({ from: start, lines: buf });
    buf = [];
    start = -1;
  };
  lines.forEach((line, at) => {
    if (!line.trim()) flush();
    else if (/^#{1,6}\s/.test(line)) {
      flush();
      start = at;
      buf.push(line);
      flush();
    } else {
      if (start < 0) start = at;
      buf.push(line);
    }
  });
  flush();
  return out;
}

function listedTitle(entry: SpecEntry, heading: string): string | undefined {
  return entry.sections.find(
    (section) =>
      heading.startsWith(section.title) &&
      (heading.length === section.title.length ||
        !goesOn.test(heading.slice(section.title.length))),
  )?.title;
}

function covers(document: SpecDocument, title: string, line: number): boolean {
  const section = document.section(title);
  return Boolean(section && line >= section.from && line <= section.to);
}

function hitRef(entry: SpecEntry, document: SpecDocument | undefined, at: number) {
  if (!document) return entry.id;
  const line = at + 1;
  const covering = document.headings
    .filter((one) => at >= one.start && at < one.end)
    .sort((a, b) => b.level - a.level || b.start - a.start);
  for (const heading of covering) {
    for (const title of [listedTitle(entry, heading.title), heading.title]) {
      if (title && covers(document, title, line)) return `${entry.id}#${title}`;
    }
  }
  return entry.id;
}

function spreadHits(hits: readonly SpecSearchHit[], max: number): SpecSearchHit[] {
  if (hits.length <= max) return [...hits];
  const byFile = new Map<string, SpecSearchHit[]>();
  for (const hit of hits) {
    const key = `${hit.folder}\n${hit.file}`;
    const list = byFile.get(key);
    if (list) list.push(hit);
    else byFile.set(key, [hit]);
  }
  const files = [...byFile.values()];
  const shown: SpecSearchHit[] = [];
  while (shown.length < max) {
    let took = false;
    for (const list of files) {
      const next = list.shift();
      if (!next) continue;
      shown.push(next);
      took = true;
      if (shown.length >= max) break;
    }
    if (!took) break;
  }
  return shown;
}

/**
 * Plain text search of the attached spec files. Case, accents, apostrophes and quotes are ignored.
 * A hit is not a read.
 */
export function searchSpecs(
  owner: SpecOwner,
  query: string,
  options: SpecPieceOptions & { ref?: string | undefined } = {},
): SpecSearchResult {
  const needle = foldQuery(query.trim());
  if (!needle) throw new RucherError('INVALID_SPEC', 'search: a word or a phrase');
  const folders = chosenFolders(owner, options).map((folder) => tryIndex(owner, folder));
  const only = options.ref;
  const title = only?.includes('#') ? only.slice(only.indexOf('#') + 1) : undefined;
  let missing: string | undefined;
  let sectioned = title === undefined;
  const foundHits: SpecSearchHit[] = [];
  const skipped: SpecSearchSkip[] = [];
  const stale: { folder: string; note: string }[] = [];
  const holders = new Map<string, number>();
  let found = !only;
  for (const folder of folders) {
    if ('problem' in folder) {
      skipped.push({ folder: folder.path, reason: folder.problem });
      continue;
    }
    if (folder.stale) stale.push({ folder: folder.path, note: folder.stale });
    for (const entry of folder.index.entries) {
      holders.set(entry.id, (holders.get(entry.id) ?? 0) + 1);
    }
  }
  for (const folder of folders) {
    if ('problem' in folder) continue;
    for (const entry of folder.index.entries) {
      if (only && entry.id !== only.split('#')[0]) continue;
      found = true;
      let content: string;
      try {
        content = readFile(fileInside(folder.real, entry.path));
      } catch (error) {
        skipped.push({ folder: folder.path, file: entry.path, reason: reason(error) });
        continue;
      }
      const document = specDocument(content);
      const lines = content.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/);
      const range = title === undefined ? undefined : document.section(title);
      if (title !== undefined && !range) {
        missing ??= noSection(document, title, entry, folder.stale ? ` · ${folder.stale}` : '');
        continue;
      }
      sectioned = true;
      for (const paragraph of paragraphs(lines)) {
        const folded = foldParagraph(paragraph.lines, paragraph.from);
        let from = 0;
        while (from <= folded.folded.length - needle.length) {
          const at = folded.folded.indexOf(needle, from);
          if (at < 0) break;
          const line = folded.foldToLine[at] ?? paragraph.from;
          from = at + 1;
          if (range && (line + 1 < range.from || line + 1 > range.to)) continue;
          foundHits.push({
            folder: folder.path,
            indexFile: folder.indexFile,
            ref: hitRef(entry, document, line),
            file: entry.path,
            line: line + 1,
            text: excerpt(folded.display, folded.foldToDisplay, at, needle.length),
            ...((holders.get(entry.id) ?? 0) > 1 ? { place: named(folder) } : {}),
          });
        }
      }
    }
  }
  if (!found) throw unknownEntry(only!.split('#')[0]!, folders);
  if (!sectioned && missing) throw new RucherError('SPEC_NOT_FOUND', missing);
  const hits = spreadHits(foundHits, SPEC_SEARCH_MAX);
  const shown = new Set(hits);
  const rest = new Map<string, number>();
  for (const hit of foundHits) {
    if (shown.has(hit)) continue;
    const id = hit.place ? `${hit.ref.split('#')[0]} (${hit.place})` : hit.ref.split('#')[0]!;
    rest.set(id, (rest.get(id) ?? 0) + 1);
  }
  return {
    hits,
    total: foundHits.length,
    skipped,
    stale,
    rest: [...rest].map(([id, count]) => ({ id, count })),
  };
}

const isPathOrLink = (ref: string) => /^([~/\\]|[a-z][\w+.-]*:[/\\])/i.test(ref) || isAbsolute(ref);

export type SpecRefLookup =
  | { piece: SpecPiece; note: () => void; problem?: undefined }
  | {
      piece?: undefined;
      note?: undefined;
      problem: string;
      /** The folders that all hold the entry, which a ref cannot choose between. */
      ambiguous?: string[] | undefined;
      /** The piece is in none of the folders, all read; unset when that cannot be told. */
      absent?: boolean | undefined;
      /** Set for a piece its reader was given: its revision then. */
      given?: { revision: string | null } | undefined;
    };

/**
 * The attached folders as one launch, brief or plan check sees them: each index is read once, and
 * the files are hashed once, only when a state has to be kept.
 */
export function openSpecs(owner: SpecOwner) {
  let listed: SpecFolder[] | undefined;
  let indexed: IndexAttempt[] | undefined;
  let loaded: Attempt[] | undefined;
  const list = () => (listed ??= specFolders(owner));
  const indexes = () => (indexed ??= loaded ?? list().map((folder) => tryIndex(owner, folder)));
  const states = () =>
    (loaded ??= indexes().map((folder) => ('problem' in folder ? folder : hashed(folder))));

  /** Whether an attached spec has the entry a reference names. */
  function holdsEntry(ref: string): boolean {
    if (isPathOrLink(ref)) return false;
    const [id] = ref.split('#');
    try {
      return indexes().some(
        (folder) => !('problem' in folder) && folder.index.entries.some((one) => one.id === id),
      );
    } catch {
      return false;
    }
  }

  /** The file a relative reference names in a repo of the workspace, once a spec is attached. */
  function repoFile(ref: string): string | undefined {
    if (isPathOrLink(ref) || !list().length) return undefined;
    const path = ref.replace(/:\d+(-\d+)?$/, '');
    for (const repo of owner.workspace?.repos ?? []) {
      const file = join(repo.path, path);
      if (!stat(file)) continue;
      if (strictlyInside(realPathStrict(file), realPathStrict(repo.path))) return file;
    }
    return undefined;
  }

  /**
   * Whether a brief's reference names a piece of a spec: once a folder is attached, anything that is
   * no path or link, unless it names a file of a repo and no entry.
   */
  function isRef(ref: string): boolean {
    if (isPathOrLink(ref)) return false;
    try {
      if (!list().length) return false;
      return holdsEntry(ref) || repoFile(ref) === undefined;
    } catch {
      return true;
    }
  }

  /** The piece a reference names, or why there is none; noted as read only by `note`. */
  function lookUp(ref: string): SpecRefLookup {
    const repos = owner.workspace?.repos.map((repo) => repo.name) ?? [];
    const nor = repos.length ? `, nor a file of that path in ${repos.join(', ')}` : '';
    try {
      const { piece, folder } = findPiece(indexes(), ref, nor);
      return { piece, note: () => noteRead(owner, states(), folder, piece) };
    } catch (error) {
      if (!(error instanceof AmbiguousEntry)) {
        return { problem: reason(error), absent: error instanceof MissingPiece };
      }
      const [id] = ref.split('#');
      return {
        problem: `Several spec folders hold ${id} (${error.folders.join(', ')}) and a ref cannot name one: give the file's absolute path, or rename the entry`,
        ambiguous: error.folders,
      };
    }
  }

  return {
    holdsEntry,
    repoFile,
    isRef,
    lookUp,
    /** Why a brief cannot name this piece; undefined too when the ref is a file or a link. */
    problem: (ref: string) => (isRef(ref) ? lookUp(ref).problem : undefined),
    /** Each folder with its index, or why it cannot be read; the states seen are kept. */
    read(): ReadSpecFolder[] {
      const folders = states();
      owner.write(() => keep(owner, folders));
      return folders.map(readFolder);
    },
    folders: list,
  };
}

export type OpenSpecs = ReturnType<typeof openSpecs>;

function sectionChanges(before: SpecEntryState, after: SpecEntryState): SpecSectionChange[] {
  const old = new Map(before.sections.map((section) => [section.title, section]));
  const now = new Set(after.sections.map((section) => section.title));
  return [
    ...after.sections.flatMap((section): SpecSectionChange[] => {
      const was = old.get(section.title);
      if (!was) return [{ title: section.title, change: 'added' }];
      if (was.hash === section.hash && was.description === section.description) return [];
      return [{ title: section.title, change: 'modified' }];
    }),
    ...before.sections
      .filter((section) => !now.has(section.title))
      .map((section) => ({ title: section.title, change: 'removed' as const })),
  ];
}

function entryChanges(
  before: readonly SpecEntryState[],
  after: readonly SpecEntryState[],
): SpecEntryChange[] {
  const old = new Map(before.map((entry) => [entry.id, entry]));
  const now = new Set(after.map((entry) => entry.id));
  const whole = ({ id, path }: SpecEntryState, change: 'added' | 'removed'): SpecEntryChange => ({
    id,
    path,
    change,
    sections: [],
    descriptionMayBeStale: false,
  });
  return [
    ...after.flatMap((entry): SpecEntryChange[] => {
      const was = old.get(entry.id);
      if (!was) return [whole(entry, 'added')];
      const sections = sectionChanges(was, entry);
      const content = was.hash !== entry.hash;
      const listed = was.path !== entry.path || was.description !== entry.description;
      if (!content && !listed && !sections.length) return [];
      return [
        {
          id: entry.id,
          path: entry.path,
          change: 'modified',
          sections,
          descriptionMayBeStale:
            content && entry.hash !== null && was.description === entry.description,
          ...(entry.hash === null && { missing: true as const }),
        },
      ];
    }),
    ...before.filter((entry) => !now.has(entry.id)).map((entry) => whole(entry, 'removed')),
  ];
}

export type SpecSince = { revision: string } | { at: string } | { previous: true };

// A date stands where a revision is asked; one from before the first state seen means that state.
function snapshotSince(owner: SpecOwner, folder: Loaded, since: SpecSince) {
  const found = findSpecSnapshot(owner.ctx, folder.key, folder.indexFile, since);
  if (found || !('revision' in since)) return found;
  const date = /^\d{4}-\d{2}-\d{2}(T|$)/.test(since.revision) ? new Date(since.revision) : null;
  if (!date || Number.isNaN(date.getTime())) return undefined;
  return (
    findSpecSnapshot(owner.ctx, folder.key, folder.indexFile, { at: date.toISOString() }) ??
    findSpecSnapshot(owner.ctx, folder.key, folder.indexFile, { first: true })
  );
}

/**
 * What changed in each folder since a revision of its index, since a date (ISO, UTC), or with the
 * last change seen.
 */
export function specChanges(owner: SpecOwner, since: SpecSince): SpecFolderChanges[] {
  const folders = specFolders(owner).map((folder) => tryLoad(owner, folder));
  owner.write(() => keep(owner, folders));
  return folders.map((loaded) => {
    const { level: folderLevel, path, indexFile } = loaded;
    const base = { level: folderLevel, path, indexFile };
    if ('problem' in loaded) return { ...base, problem: loaded.problem };
    const before = snapshotSince(owner, loaded, since);
    if (!before) {
      const seen = specRevisions(owner.ctx, loaded.key, indexFile).join(', ') || 'none';
      const asked =
        'revision' in since
          ? `at revision ${since.revision}`
          : 'at' in since
            ? `by ${since.at}`
            : '';
      return { ...base, problem: `Never read ${asked}; revisions seen: ${seen}` };
    }
    return {
      ...base,
      since: { revision: before.revision, at: before.takenAt },
      revision: loaded.revision,
      entries: entryChanges(before.entries, loaded.entries),
      stale: loaded.stale,
    };
  });
}

// The content the entry had when its description was written, against the one it has now.
function outdated(history: readonly SpecSnapshot[], entry: SpecEntryState): boolean {
  let described: string | null = null;
  for (let at = history.length - 1; at >= 0; at--) {
    const was = history[at]!.entries.find((candidate) => candidate.id === entry.id);
    if (!was || was.description !== entry.description) break;
    described = was.hash ?? described;
  }
  return entry.hash !== null && described !== null && described !== entry.hash;
}

/** The same for one folder, whoever holds it. */
export function outdatedSpecIds(
  owner: SpecOwner,
  folder: { path: string; indexFile: string },
): string[] {
  const loaded = tryLoad(owner, { level: 'session', ...folder });
  if ('problem' in loaded) return [];
  const history = listSpecSnapshots(owner.ctx, loaded.key, loaded.indexFile);
  return loaded.entries.filter((entry) => outdated(history, entry)).map((entry) => entry.id);
}

/** Per readable folder, the entries whose file changed since their description was written. */
export function staleSpecDescriptions(
  owner: SpecOwner,
): { folder: string; indexFile: string; ids: string[] }[] {
  const folders = specFolders(owner).map((folder) => tryLoad(owner, folder));
  owner.write(() => keep(owner, folders));
  return folders.flatMap((loaded) => {
    if ('problem' in loaded) return [];
    const { path, indexFile, key, entries } = loaded;
    const history = listSpecSnapshots(owner.ctx, key, indexFile);
    const ids = entries.filter((entry) => outdated(history, entry)).map((entry) => entry.id);
    return [{ folder: path, indexFile, ids }];
  });
}

interface FileState {
  hash: string;
  section(title: string): { hash: string; from: number } | undefined;
}

function fileState(content: string): FileState {
  let document: SpecDocument | undefined;
  const sections = new Map<string, { hash: string; from: number } | undefined>();
  return {
    hash: hashOf(content),
    section(title) {
      if (!sections.has(title)) {
        document ??= specDocument(content);
        const found = document.section(title);
        sections.set(title, found && { hash: hashOf(found.text), from: found.from });
      }
      return sections.get(title);
    },
  };
}

// Undefined when it cannot be taken: the file is then read, and refused or not.
function signature(file: string): string | undefined {
  const found = stat(file);
  return found && `${found.mtimeMs}:${found.ctimeMs}:${found.size}`;
}

const knownFiles = new Map<string, { signature: string; state: FileState }>();
const knownIndexes = new Map<
  string,
  { signature: string; last: string | undefined; indexed: IndexAttempt }
>();

// Read again only when its date or size moved.
function unmovedFile(folder: string, path: string): FileState {
  const file = join(folder, path);
  const now = signature(file);
  const known = knownFiles.get(file);
  if (known && known.signature === now) return known.state;
  const state = fileState(readInside(folder, path));
  if (now) knownFiles.set(file, { signature: now, state });
  return state;
}

function unmovedIndex(owner: SpecOwner, folder: SpecFolder): IndexAttempt {
  const now = signature(join(folder.path, folder.indexFile));
  const path = spelled(owner, folder.path);
  const key = `${path}\n${folder.indexFile}`;
  // A refused index also stands on the last valid one, which may move under the same signature.
  const lastValid = () => findSpecIndex(owner.ctx, path, folder.indexFile);
  const known = knownIndexes.get(key);
  if (known && known.signature === now) {
    const { indexed } = known;
    const valid = !('problem' in indexed) && indexed.invalid === undefined;
    if (valid || known.last === lastValid()) return { ...indexed, ...folder };
  }
  const indexed = tryIndex(owner, folder);
  if (now) knownIndexes.set(key, { signature: now, last: lastValid(), indexed });
  return indexed;
}

// Each file of a folder is taken once, however many of its sections were read.
function pieceReader(
  folder: Indexed,
  load: (folder: string, path: string) => FileState,
): (read: SpecReadRow) => { hash: string; from: number | null } | undefined {
  const files = new Map<string, FileState>();
  return (read) => {
    const entry = folder.index.entries.find((candidate) => candidate.id === read.entry);
    if (!entry) return undefined;
    let file = files.get(entry.path);
    if (!file) {
      try {
        file = load(folder.real, entry.path);
      } catch {
        return undefined;
      }
      files.set(entry.path, file);
    }
    return read.section === null ? { hash: file.hash, from: null } : file.section(read.section);
  };
}

const readState = (folder: string, path: string) => fileState(readInside(folder, path));

// The reads of one reader that no longer are what they were, oldest first. A later read, still
// current, of the whole entry or of the same section takes over an older one.
function outdatedReads<Read extends SpecReadRow>(
  pieceOf: ReturnType<typeof pieceReader>,
  reads: readonly Read[],
): { stale: { read: Read; hash: string | undefined }[]; same: Read[] } {
  const current: { entry: string; from: number | null }[] = [];
  const same: Read[] = [];
  const stale: { read: Read; hash: string | undefined }[] = [];
  for (const read of reads.toReversed()) {
    const piece = pieceOf(read);
    if (piece?.hash === read.hash) {
      current.push({ entry: read.entry, from: piece.from });
      same.push(read);
      continue;
    }
    const taken = current.some(
      (later) => later.entry === read.entry && (later.from === null || later.from === piece?.from),
    );
    if (!taken) stale.push({ read, hash: piece?.hash });
  }
  return { stale: stale.reverse(), same };
}

// Each read that is no longer what it was, with the hash its piece has now.
function compareReads(
  owner: SpecOwner,
  reads: readonly SpecReadRow[],
  folders: readonly IndexAttempt[],
  load: (folder: string, path: string) => FileState,
): {
  changes: { read: SpecReadRow; hash: string | undefined; stale: StaleSpecRead }[];
  same: Set<SpecReadRow>;
} {
  const known = new Map(
    folders.map((folder) => [
      `${spelled(owner, folder.path)}\n${folder.indexFile}`,
      'problem' in folder ? folder : { ...folder, pieceOf: pieceReader(folder, load) },
    ]),
  );
  const of = (read: SpecReadRow) => known.get(`${read.folder}\n${read.indexFile}`);
  const changed = new Map<SpecReadRow, string | undefined>();
  const same = new Set<SpecReadRow>();
  for (const folder of known.values()) {
    if ('problem' in folder) continue;
    const own = reads.filter((read) => of(read) === folder);
    const outdated = outdatedReads(folder.pieceOf, own);
    for (const { read, hash } of outdated.stale) changed.set(read, hash);
    for (const read of outdated.same) same.add(read);
  }
  const changes = reads.flatMap((read) => {
    const folder = of(read);
    const piece = {
      folder: folder?.path ?? read.folder,
      ref: read.section === null ? read.entry : `${read.entry}#${read.section}`,
      readRevision: read.revision,
      readAt: read.readAt,
    };
    const hash = changed.get(read);
    if (folder && 'problem' in folder) {
      const { problem } = folder;
      const stale: StaleSpecRead = { ...piece, change: 'unreadable', problem, revision: null };
      return [{ read, hash, stale }];
    }
    // A folder no longer attached leaves what was read of it removed.
    if (folder && !changed.has(read)) return [];
    const stale: StaleSpecRead = {
      ...piece,
      change: hash === undefined ? 'removed' : 'modified',
      revision: folder?.revision ?? null,
    };
    return [{ read, hash, stale }];
  });
  return { changes, same };
}

/** The pieces this reader read that have changed since, are gone, or cannot be checked. */
export function staleSpecReads(owner: SpecOwner): StaleSpecRead[] {
  const reads = listSpecReads(owner.ctx, owner.session, agentId(owner));
  if (!reads.length) return [];
  const folders = specFolders(owner).map((folder) => tryLoad(owner, folder));
  owner.write(() => keep(owner, folders));
  return compareReads(owner, reads, folders, readState).changes.map(({ stale }) => stale);
}

/** `back`: told as removed, it is again what was read. */
export type SpecReadChange = Omit<StaleSpecRead, 'change'> & {
  change: StaleSpecRead['change'] | 'back';
};

export interface SpecReadNews {
  changes: SpecReadChange[];
  /** Notes that the reader got them, so they are not told again. */
  told(): void;
  /** For a message that never reached its reader. */
  untold(): void;
}

/** The changes of what this reader read that it was not told yet. */
export function specReadNews(owner: SpecOwner): SpecReadNews | undefined {
  const id = agentId(owner);
  const reads = listSpecReads(owner.ctx, owner.session, id);
  if (!reads.length) return undefined;
  const folders = specFolders(owner).map((folder) => unmovedIndex(owner, folder));
  const { changes, same } = compareReads(owner, reads, folders, unmovedFile);
  const stale = new Set(changes.map(({ read }) => read));
  const mark = (read: SpecReadRow, told: string | null, was: string | null) =>
    setSpecReadTold(owner.ctx, owner.session, id, read, told, was);
  // Back to what was read: the same change would be news again.
  const reverted = reads.filter((read) => read.told && !stale.has(read));
  if (reverted.length) {
    owner.write(() => {
      for (const read of reverted) mark(read, null, read.told!);
    });
  }
  const news = [
    ...changes
      .filter(
        ({ read, hash, stale }) => stale.change !== 'unreadable' && read.told !== (hash ?? ''),
      )
      .map(({ read, hash, stale }) => ({ read, told: hash ?? '', change: stale })),
    ...reads
      .filter((read) => read.told === '' && same.has(read))
      .map((read) => ({ read, told: null, change: backRead(owner, folders, read) })),
  ];
  if (!news.length) return undefined;
  return {
    changes: news.map(({ change }) => change),
    told: () => {
      const states = folders.map((folder) => ('problem' in folder ? folder : hashed(folder)));
      owner.write(() => {
        keep(owner, states);
        for (const { read, told } of news) mark(read, told, read.told ?? null);
      });
    },
    untold: () => {
      owner.write(() => {
        for (const { read, told } of news) mark(read, read.told ?? null, told);
      });
    },
  };
}

function backRead(
  owner: SpecOwner,
  folders: readonly IndexAttempt[],
  read: SpecReadRow,
): SpecReadChange {
  const folder = folders.find(
    (one) => folderKey(owner, one) === `${read.folder}\n${read.indexFile}`,
  );
  return {
    folder: folder?.path ?? read.folder,
    ref: read.section === null ? read.entry : `${read.entry}#${read.section}`,
    change: 'back',
    readRevision: read.revision,
    revision: folder && !('problem' in folder) ? folder.revision : null,
    readAt: read.readAt,
  };
}

const entryHashes = (index: SpecIndex): Record<string, string> =>
  Object.fromEntries(index.entries.map((entry) => [entry.id, hashOf(JSON.stringify(entry))]));

const folderKey = (owner: SpecOwner, folder: SpecFolder) =>
  `${spelled(owner, folder.path)}\n${folder.indexFile}`;

// A folder that cannot be read keeps what was given of it.
function givenNow(
  owner: SpecOwner,
  folders: readonly IndexAttempt[],
  before: SpecGiven,
): SpecGiven {
  return Object.fromEntries(
    folders.flatMap((folder) => {
      const key = folderKey(owner, folder);
      const entries = 'problem' in folder ? before[key] : entryHashes(folder.index);
      return entries ? [[key, entries]] : [];
    }),
  );
}

/** Notes the indexes the session's map holds now. */
export function noteSpecMapGiven(owner: SpecOwner): void {
  const folders = specFolders(owner).map((folder) => unmovedIndex(owner, folder));
  const given = givenNow(owner, folders, {});
  owner.write(() => putSpecGiven(owner.ctx, owner.session, given));
}

/** For a conversation that is about to be given its map anew. */
export function forgetSpecMapGiven(owner: SpecOwner): void {
  owner.write(() => removeSpecGiven(owner.ctx, owner.session));
}

export interface SpecMapNews {
  /** Folders the session was given no map of. */
  added: ReadSpecFolder[];
  changed: {
    path: string;
    indexFile: string;
    revision: string | null;
    entries: SpecEntry[];
    removed: string[];
  }[];
  told(): void;
}

/** How the session's indexes differ from the map it was last given; all of them before a first map. */
export function specMapNews(owner: SpecOwner): SpecMapNews | undefined {
  const before = findSpecGiven(owner.ctx, owner.session) ?? {};
  const folders = specFolders(owner).map((folder) => unmovedIndex(owner, folder));
  const after = givenNow(owner, folders, before);
  if (JSON.stringify(after) === JSON.stringify(before)) return undefined;
  const added: ReadSpecFolder[] = [];
  const changed: SpecMapNews['changed'] = [];
  for (const folder of folders) {
    if ('problem' in folder) continue;
    const key = folderKey(owner, folder);
    const was = before[key];
    if (!was) {
      const { level: folderLevel, path, indexFile, index, stale } = folder;
      added.push({ level: folderLevel, path, indexFile, index, stale });
      continue;
    }
    const now = after[key]!;
    const entries = folder.index.entries.filter((entry) => was[entry.id] !== now[entry.id]);
    const removed = Object.keys(was).filter((id) => !(id in now));
    if (entries.length || removed.length) {
      const { path, indexFile, revision } = folder;
      changed.push({ path, indexFile, revision, entries, removed });
    }
  }
  return {
    added,
    changed,
    told: () => {
      const states = folders.map((folder) => ('problem' in folder ? folder : hashed(folder)));
      owner.write(() => {
        keep(owner, states);
        putSpecGiven(owner.ctx, owner.session, after);
      });
    },
  };
}

export interface SpecProblem {
  severity: 'error' | 'warning';
  /** The entry the problem is in; absent for what the index does not list. */
  id?: string | undefined;
  /** A file the index leaves out. */
  unlisted?: string | undefined;
  message: string;
}

export interface SpecCheck {
  folder: string;
  indexFile: string;
  /** Absent when the folder has no index. */
  index?: SpecIndex | undefined;
  problems: SpecProblem[];
}

// Every file the index should account for: dotfiles, `node_modules` and `ignored` paths apart.
function folderFiles(
  folder: string,
  ignored: ReturnType<typeof specIgnore>,
  unreadable: string[],
  under = '',
): string[] {
  let entries: ReturnType<typeof readdirEntries>;
  try {
    entries = readdirEntries(join(folder, under));
  } catch (error) {
    unreadable.push(`${under || '.'}: cannot be read: ${reason(error)}`);
    return [];
  }
  return entries.flatMap((entry) => {
    if (entry.name.startsWith('.') || entry.name === 'node_modules') return [];
    const path = under ? `${under}/${entry.name}` : entry.name;
    if (ignored(path, entry.isDirectory())) return [];
    if (entry.isDirectory()) return folderFiles(folder, ignored, unreadable, path);
    // A link to a folder is not walked, and is no file.
    return entry.isSymbolicLink() && stat(join(folder, path))?.isDirectory() ? [] : [path];
  });
}

/**
 * A folder's index against its files: missing files and headings are errors, files left out are
 * warnings. An invalid index throws.
 */
export function checkSpecFolder(input: SpecFolderInput, env: NodeJS.ProcessEnv): SpecCheck {
  const folder = resolve(input.cwd ?? process.cwd(), expandHome(input.path, env));
  const indexFile = indexFileName(input.index ?? SPEC_INDEX_FILE);
  if (!stat(folder)?.isDirectory()) {
    throw new RucherError('INVALID_SPEC', `No spec folder ${folder}`);
  }
  if (!stat(join(folder, indexFile))) return { folder, indexFile, problems: [] };
  return checkSpecText(folder, indexFile, readInside(folder, indexFile));
}

/** The same check for an index the folder does not hold yet. */
export function checkSpecText(
  folder: string,
  indexFile: string,
  text: string,
  origin = join(folder, indexFile),
): SpecCheck & { index: SpecIndex } {
  const index = parseSpecIndex(text, origin);
  const lines = specIndexLines(text);
  const problems: SpecProblem[] = [];
  index.entries.forEach((entry, at) => {
    const refuse = (line: number, message: string) =>
      problems.push({
        severity: 'error',
        id: entry.id,
        message: `line ${line}: entry ${at + 1} (${entry.path}): ${message}`,
      });
    let content: string;
    try {
      content = readInside(folder, entry.path);
    } catch (error) {
      refuse(lines[at]!.line, reason(error));
      return;
    }
    const document = specDocument(content);
    entry.sections.forEach(({ title }, section) => {
      if (!document.section(title)) {
        refuse(lines[at]!.sections[section]!, `no heading starts with "${title}"`);
      }
    });
  });
  const listed = new Set(index.entries.map((entry) => entry.path));
  const unreadable: string[] = [];
  const ignored = specIgnore(index.ignore ?? []);
  for (const path of folderFiles(folder, ignored, unreadable).sort()) {
    if (!listed.has(path) && path !== indexFile) {
      problems.push({ severity: 'warning', unlisted: path, message: `${path}: not in the index` });
    }
  }
  for (const message of unreadable) problems.push({ severity: 'warning', message });
  return { folder, indexFile, index, problems };
}

export interface SpecReader {
  session: string;
  agent: string | null;
  job: string | null;
  revision: string | null;
  readAt: string;
}

export interface SpecPanelChange {
  ref: string;
  entry: string;
  change: 'modified' | 'removed';
  readers: SpecReader[];
}

export interface SpecHolder {
  level: SpecLevel;
  session?: string | undefined;
  agent?: string | undefined;
  sessionName?: string | undefined;
}

export interface SpecPanelFolder extends SpecFolder {
  holders: SpecHolder[];
  problem?: string | undefined;
  revision: string | null;
  entries: { id: string; path: string; description: string }[];
  /** What a reader read and is no longer what it was. */
  changed: SpecPanelChange[];
  /** Entries whose file changed since their description was written. */
  outdated: string[];
  unlisted: string[];
  problems: string[];
  /** Asks an agent to redo the index; absent when nothing is to be redone. */
  regen?: SpecLaunch | undefined;
}

// The workspace's folders, then those of its sessions and their agents, each once.
function panelFolders(owner: SpecOwner, sessions: readonly string[]): SpecFolder[] {
  const attached = sessions.flatMap((session) =>
    listAttachedSpecFolders(owner.ctx, session).map((row) => ({
      level: level(row),
      path: row.path,
      indexFile: row.indexFile,
    })),
  );
  return distinct([...workspaceFolders(owner.workspace, owner.env), ...attached]);
}

// None for an agent whose job is over, or closed with no job.
function readerOf(ctx: Ctx, read: FolderSpecReadRow): SpecReader | undefined {
  const agent = read.agentId === null ? undefined : getAgentById(ctx, read.agentId);
  const job = agent?.job
    ? listJobs(ctx, read.session).find((item) => item.id === agent.job)
    : undefined;
  if (job?.state === 'closed' || (!job && agent?.status === 'closed')) return undefined;
  const session = getSession(ctx, read.session);
  return {
    session: session?.name ?? read.session,
    agent: agent?.name ?? null,
    job: job?.title ?? null,
    revision: read.revision,
    readAt: read.readAt,
  };
}

function panelChanges(
  owner: SpecOwner,
  folder: Loaded,
  sessions: ReadonlySet<string>,
): SpecPanelChange[] {
  const pieceOf = pieceReader(folder, readState);
  const readers = new Map<string, FolderSpecReadRow[]>();
  for (const read of listFolderSpecReads(owner.ctx, folder.key, folder.indexFile)) {
    if (!sessions.has(read.session)) continue;
    const key = `${read.session}\n${read.agentId}`;
    readers.set(key, [...(readers.get(key) ?? []), read]);
  }
  const changes = new Map<string, SpecPanelChange>();
  for (const reads of readers.values()) {
    for (const { read, hash } of outdatedReads(pieceOf, reads).stale) {
      const reader = readerOf(owner.ctx, read);
      if (!reader) continue;
      const ref = read.section === null ? read.entry : `${read.entry}#${read.section}`;
      const change: SpecPanelChange = changes.get(ref) ?? {
        ref,
        entry: read.entry,
        change: hash === undefined ? 'removed' : 'modified',
        readers: [],
      };
      change.readers.push(reader);
      changes.set(ref, change);
    }
  }
  return [...changes.values()];
}

export const holderKey = ({ path, indexFile }: { path: string; indexFile: string }) =>
  `${stat(path) ? realPathStrict(path) : path}\n${indexFile}`;

function holdersOf(owner: SpecOwner, sessions: readonly string[]): Map<string, SpecHolder[]> {
  const holders = new Map<string, SpecHolder[]>();
  const add = (folder: { path: string; indexFile: string }, holder: SpecHolder) => {
    const key = holderKey(folder);
    holders.set(key, [...(holders.get(key) ?? []), holder]);
  };
  for (const folder of workspaceFolders(owner.workspace, owner.env)) {
    add(folder, { level: 'workspace' });
  }
  for (const session of sessions) {
    const sessionName = getSession(owner.ctx, session)?.name ?? session;
    for (const row of listAttachedSpecFolders(owner.ctx, session)) {
      const agent = row.agentId === null ? undefined : getAgentById(owner.ctx, row.agentId)?.name;
      add(row, { level: level(row), session, sessionName, ...(agent && { agent }) });
    }
  }
  return holders;
}

function panelFolder(
  owner: SpecOwner,
  loaded: Attempt,
  sessions: ReadonlySet<string>,
  holders: ReadonlyMap<string, SpecHolder[]>,
): SpecPanelFolder {
  const { level: folderLevel, path, indexFile } = loaded;
  const held = holders.get(holderKey(loaded)) ?? [];
  const base = { level: folderLevel, path, indexFile, holders: held };
  if ('problem' in loaded) {
    const empty = { entries: [], changed: [], outdated: [], unlisted: [], problems: [] };
    return { ...base, ...empty, problem: loaded.problem, revision: null };
  }
  const history = listSpecSnapshots(owner.ctx, loaded.key, indexFile);
  const outdatedIds = loaded.entries
    .filter((entry) => outdated(history, entry))
    .map((entry) => entry.id);
  // Nothing is checked against an index its author has since rewritten.
  const checked: SpecProblem[] =
    loaded.invalid === undefined
      ? checkSpecFolder({ path: loaded.real, index: indexFile }, owner.env).problems
      : [{ severity: 'error', message: loaded.invalid }];
  const errors = checked.filter((problem) => problem.severity === 'error');
  const unlisted = checked.flatMap((problem) => problem.unlisted ?? []);
  const ids = [...new Set([...outdatedIds, ...errors.flatMap((problem) => problem.id ?? [])])];
  const wrong = errors.map((problem) => problem.message);
  // What could not be read is shown, but no rewrite of the index mends it.
  const problems = [
    ...(loaded.stale ? [loaded.stale] : []),
    ...checked
      .filter((problem) => problem.unlisted === undefined)
      .map((problem) => problem.message),
  ];
  return {
    ...base,
    revision: loaded.revision,
    entries: listedEntries(loaded),
    changed: panelChanges(owner, loaded, sessions),
    outdated: outdatedIds,
    unlisted,
    problems,
    ...((ids.length > 0 || wrong.length > 0 || unlisted.length > 0) && {
      regen: {
        folder: path,
        ...otherIndex(indexFile),
        // With problems, the launch reads them and the outdated entries from the folder.
        ...(!wrong.length && !unlisted.length && { entries: ids }),
      },
    }),
  };
}

/** The state of every spec folder of these sessions and of their workspace. */
export function specPanel(owner: SpecOwner, sessions: readonly string[]): SpecPanelFolder[] {
  const folders = panelFolders(owner, sessions).map((folder) => tryLoad(owner, folder));
  owner.write(() => keep(owner, folders));
  const readers = new Set(sessions);
  const holders = holdersOf(owner, sessions);
  return folders.map((folder) => {
    try {
      return panelFolder(owner, folder, readers, holders);
    } catch (error) {
      // One folder never takes the others' state with it.
      return panelFolder(owner, { ...folder, problem: reason(error) }, readers, holders);
    }
  });
}

function detachedReadable(
  owner: SpecOwner,
  asked: { folder: string; index: string },
): SpecFolder | undefined {
  const workspace = owner.workspace?.name;
  if (!workspace) return undefined;
  const key = spellingKey({ path: asked.folder, indexFile: asked.index }, owner.env);
  const row = listDetachedSpecs(owner.ctx, workspace).find(
    (candidate) => candidate.removedAt === null && spellingKey(candidate, owner.env) === key,
  );
  if (!row) return undefined;
  const path = resolve(expandHome(row.path, owner.env));
  if (!stat(path)?.isDirectory()) return undefined;
  return {
    level: row.place === 'workspace' ? 'workspace' : 'session',
    path,
    indexFile: row.indexFile,
  };
}

/** An entry as the user sees it, which notes no read. */
export function showSpecEntry(
  owner: SpecOwner,
  sessions: readonly string[],
  asked: { folder: string; index: string; entry: string },
): { file: string; text: string; revision: string | null } {
  const key = spellingKey({ path: asked.folder, indexFile: asked.index }, owner.env);
  const folder =
    panelFolders(owner, sessions).find((candidate) => spellingKey(candidate, owner.env) === key) ??
    detachedReadable(owner, asked);
  if (!folder)
    throw new RucherError('SPEC_NOT_FOUND', `No spec folder ${asked.folder} is attached`);
  const loaded = loadFolder(owner, folder);
  const entry = loaded.index.entries.find((candidate) => candidate.id === asked.entry);
  if (!entry) throw unknownEntry(asked.entry, [loaded]);
  const file = fileInside(loaded.real, entry.path);
  return { file, text: readFile(file), revision: loaded.revision };
}
