import {
  addSpecFolder,
  type Ctx,
  findSpecSnapshot,
  listSpecFolders,
  listSpecReads,
  listSpecSnapshots,
  recordSpecRead,
  recordSpecSnapshot,
  removeSpecFolder,
  requireAgent,
  type SpecEntryState,
  type SpecFolderRow,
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
import { RucherError, type SpecEntry, type SpecIndex } from '@rucher/protocol';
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

export type SpecLevel = 'workspace' | 'session' | 'agent';

export interface SpecFolder {
  level: SpecLevel;
  path: string;
  indexFile: string;
}

export type ReadSpecFolder = SpecFolder &
  ({ index: SpecIndex; problem?: undefined } | { index?: undefined; problem: string });

export interface SpecPiece {
  folder: string;
  revision: string | null;
  entry: SpecEntry;
  /** The title asked for; null for the whole file. */
  section: string | null;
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

function readInside(folder: string, path: string): string {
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

interface Loaded extends SpecFolder {
  /** Where the folder really is: what its files are read from. */
  real: string;
  /** What its snapshots and reads are kept under. */
  key: string;
  index: SpecIndex;
  revision: string | null;
  entries: SpecEntryState[];
}

type Attempt = Loaded | (SpecFolder & { problem: string });

// The spelling `spec_folders` keeps, so a renamed run directory rewrites every row alike.
function spelled(owner: SpecOwner, absolute: string): string {
  const runDirectory = owner.workspace?.runDirectory;
  return runDirectory ? underRunDirectory(absolute, runDirectory) : realPath(absolute);
}

function loadFolder(owner: SpecOwner, folder: SpecFolder): Loaded {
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
  const index = parseSpecIndex(readFile(file), join(folder.path, folder.indexFile));
  const revision = index.revision ?? null;
  const entries = index.entries.map((entry) => entryState(real, entry));
  return { ...folder, real, key: spelled(owner, folder.path), index, revision, entries };
}

function tryLoad(owner: SpecOwner, folder: SpecFolder): Attempt {
  try {
    return loadFolder(owner, folder);
  } catch (error) {
    return { ...folder, problem: reason(error) };
  }
}

// Every read of an index keeps the hashes it saw, which later reads are compared with.
function keep(owner: SpecOwner, folders: readonly Attempt[]): void {
  for (const folder of folders) {
    if ('problem' in folder) continue;
    const { key, indexFile, revision, entries } = folder;
    recordSpecSnapshot(owner.ctx, key, indexFile, { revision, entries });
  }
}

function workspaceFolders(workspace: Workspace | null, env: NodeJS.ProcessEnv): SpecFolder[] {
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
  const seen = new Set<string>();
  return [...workspaceFolders(owner.workspace, owner.env), ...attached].filter((folder) => {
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

function openAgentId(owner: SpecOwner): number | null {
  if (!owner.agent) return null;
  const agent = requireAgent(owner.ctx, owner.session, owner.agent);
  if (agent.status === 'closed') {
    throw new RucherError('INVALID_SPEC', `${agent.name} is closed`);
  }
  return agent.id;
}

/** With an agent, the folder is that open agent's own. */
export function attachSpecFolder(owner: SpecOwner, input: SpecFolderInput): SpecFolder {
  openAgentId(owner);
  const folder: SpecFolder = {
    level: owner.agent ? 'agent' : 'session',
    path: storedPath(owner, input),
    indexFile: indexFileName(input.index ?? SPEC_INDEX_FILE),
  };
  const loaded = loadFolder(owner, folder);
  owner.write(() => {
    keep(owner, [loaded]);
    addSpecFolder(owner.ctx, owner.session, {
      path: folder.path,
      indexFile: folder.indexFile,
      agentId: openAgentId(owner),
    });
  });
  return folder;
}

export function detachSpecFolder(owner: SpecOwner, input: SpecFolderInput): void {
  const id = agentId(owner);
  const path = storedPath(owner, input);
  const rows = listSpecFolders(owner.ctx, owner.session, id).filter(
    (row) =>
      row.agentId === id &&
      row.path === path &&
      (input.index === undefined || row.indexFile === input.index),
  );
  if (!rows.length) {
    const own = listSpecFolders(owner.ctx, owner.session, id).filter((row) => row.agentId === id);
    throw new RucherError(
      'SPEC_NOT_FOUND',
      `No spec folder ${path} on ${owner.agent ?? 'this session'}: ${own.map((row) => row.path).join(', ') || 'none is attached'}`,
    );
  }
  for (const row of rows) removeSpecFolder(owner.ctx, row.id);
}

/** Each folder with its index, or why it cannot be read. */
export function readSpecs(owner: SpecOwner): ReadSpecFolder[] {
  const folders = specFolders(owner).map((folder) => tryLoad(owner, folder));
  owner.write(() => keep(owner, folders));
  return folders.map((loaded) => {
    const { level: folderLevel, path, indexFile } = loaded;
    return 'problem' in loaded
      ? { level: folderLevel, path, indexFile, problem: loaded.problem }
      : { level: folderLevel, path, indexFile, index: loaded.index };
  });
}

function unknownEntry(id: string, folders: readonly Attempt[]) {
  const lines = folders.map((folder) =>
    'problem' in folder
      ? `${folder.path}: ${folder.problem}`
      : `${folder.path}: ${folder.index.entries.map((entry) => entry.id).join(', ') || 'no entry'}`,
  );
  const listed = lines.length ? `\n${lines.join('\n')}` : ': no spec folder is attached';
  return new RucherError('SPEC_NOT_FOUND', `No spec entry ${id}${listed}`);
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

/**
 * One entry (`id`) or one section (`id#start of its title`), noted as read. `folder` picks one when
 * several hold the id.
 */
export function readSpecPiece(
  owner: SpecOwner,
  ref: string,
  options: SpecPieceOptions = {},
): SpecPiece {
  const at = ref.indexOf('#');
  const id = at < 0 ? ref : ref.slice(0, at);
  const title = at < 0 ? null : ref.slice(at + 1);
  const folders = chosenFolders(owner, options).map((folder) => tryLoad(owner, folder));
  const holding = folders.flatMap((folder) => {
    if ('problem' in folder) return [];
    const entry = folder.index.entries.find((candidate) => candidate.id === id);
    return entry ? [{ folder, entry }] : [];
  });
  if (holding.length > 1) {
    const choices = holding.map(({ folder }) => named(folder)).join(', ');
    throw new RucherError(
      'SPEC_NOT_FOUND',
      `Several spec folders hold ${id}, name one: ${choices}`,
    );
  }
  if (!holding[0]) throw unknownEntry(id, folders);
  const { folder, entry } = holding[0];
  const file = fileInside(folder.real, entry.path);
  const content = readFile(file);
  const document = title === null ? undefined : specDocument(content);
  const section = title ? document?.section(title) : undefined;
  if (document && !section) {
    const titles = document.headings.map((heading) => `- ${heading.title}`);
    throw new RucherError(
      'SPEC_NOT_FOUND',
      `No section starting with "${title}" in ${id} (${entry.path})${titles.length ? `, which has:\n${titles.join('\n')}` : ', which has no heading'}`,
    );
  }
  const text = section ? section.text : content;
  owner.write(() => {
    keep(owner, folders);
    recordSpecRead(owner.ctx, owner.session, agentId(owner), {
      folder: folder.key,
      indexFile: folder.indexFile,
      entry: id,
      section: title,
      revision: folder.revision,
      hash: hashOf(text),
    });
  });
  return {
    folder: folder.path,
    revision: folder.revision,
    entry,
    section: title,
    file,
    text,
    lines: section ? { from: section.from, to: section.to } : null,
  };
}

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

// Each file of a folder is parsed once, however many of its sections were read.
function hashReader(folder: Loaded): (read: SpecReadRow) => string | undefined {
  const files = new Map<string, { content: string; document: SpecDocument }>();
  return (read) => {
    const entry = folder.index.entries.find((candidate) => candidate.id === read.entry);
    if (!entry) return undefined;
    let file = files.get(entry.path);
    if (!file) {
      try {
        const content = readInside(folder.real, entry.path);
        file = { content, document: specDocument(content) };
      } catch {
        return undefined;
      }
      files.set(entry.path, file);
    }
    if (read.section === null) return hashOf(file.content);
    const section = file.document.section(read.section);
    return section && hashOf(section.text);
  };
}

/** The pieces this reader read that have changed since, are gone, or cannot be checked. */
export function staleSpecReads(owner: SpecOwner): StaleSpecRead[] {
  const reads = listSpecReads(owner.ctx, owner.session, agentId(owner));
  if (!reads.length) return [];
  const folders = specFolders(owner).map((folder) => tryLoad(owner, folder));
  owner.write(() => keep(owner, folders));
  const known = new Map(
    folders.map((folder) => [
      `${spelled(owner, folder.path)}\n${folder.indexFile}`,
      'problem' in folder ? folder : { ...folder, hashOf: hashReader(folder) },
    ]),
  );
  return reads.flatMap((read): StaleSpecRead[] => {
    const folder = known.get(`${read.folder}\n${read.indexFile}`);
    const piece = {
      folder: folder?.path ?? read.folder,
      ref: read.section === null ? read.entry : `${read.entry}#${read.section}`,
      readRevision: read.revision,
      readAt: read.readAt,
    };
    if (folder && 'problem' in folder) {
      return [{ ...piece, change: 'unreadable', problem: folder.problem, revision: null }];
    }
    const hash = folder?.hashOf(read);
    if (hash === read.hash) return [];
    const change = hash === undefined ? 'removed' : 'modified';
    return [{ ...piece, change, revision: folder?.revision ?? null }];
  });
}

export interface SpecProblem {
  severity: 'error' | 'warning';
  /** The entry the problem is in; absent for a file the index does not list. */
  id?: string | undefined;
  message: string;
}

export interface SpecCheck {
  folder: string;
  indexFile: string;
  /** Absent when the folder has no index. */
  index?: SpecIndex | undefined;
  problems: SpecProblem[];
}

function markdownFiles(folder: string, under = ''): string[] {
  return readdirEntries(join(folder, under)).flatMap((entry) => {
    if (entry.name.startsWith('.') || entry.name === 'node_modules') return [];
    const path = under ? `${under}/${entry.name}` : entry.name;
    if (entry.isDirectory()) return markdownFiles(folder, path);
    return entry.name.endsWith('.md') ? [path] : [];
  });
}

/**
 * A folder's index against its files: missing files and headings are errors, markdown files left out
 * are warnings. An invalid index throws.
 */
export function checkSpecFolder(input: SpecFolderInput, env: NodeJS.ProcessEnv): SpecCheck {
  const folder = resolve(input.cwd ?? process.cwd(), expandHome(input.path, env));
  const indexFile = indexFileName(input.index ?? SPEC_INDEX_FILE);
  if (!stat(folder)?.isDirectory()) {
    throw new RucherError('INVALID_SPEC', `No spec folder ${folder}`);
  }
  if (!stat(join(folder, indexFile))) return { folder, indexFile, problems: [] };
  const text = readInside(folder, indexFile);
  const index = parseSpecIndex(text, join(folder, indexFile));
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
  for (const path of markdownFiles(folder).sort()) {
    if (!listed.has(path)) {
      problems.push({ severity: 'warning', message: `${path}: not in the index` });
    }
  }
  return { folder, indexFile, index, problems };
}
