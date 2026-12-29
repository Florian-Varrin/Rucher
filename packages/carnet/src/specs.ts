import { type Ctx, nowIso } from './context.ts';

export interface SpecFolderRow {
  id: number;
  path: string;
  indexFile: string;
  /** NULL for a folder of the whole session. */
  agentId: number | null;
  addedAt: string;
}

export interface SpecSectionState {
  title: string;
  description: string;
  /** Null when no heading of the file starts with the title. */
  hash: string | null;
}

export interface SpecEntryState {
  id: string;
  path: string;
  description: string;
  /** Null when the file is missing or refused. */
  hash: string | null;
  sections: SpecSectionState[];
}

/** An index and the hashes of its files as once read. */
export interface SpecSnapshot {
  revision: string | null;
  entries: SpecEntryState[];
  takenAt: string;
}

export interface SpecReadRow {
  folder: string;
  indexFile: string;
  entry: string;
  section: string | null;
  revision: string | null;
  hash: string;
  readAt: string;
  /** The hash its reader was last told the piece has, empty once told it is gone. */
  told?: string | undefined;
}

/** Per folder, a hash of each entry of the index its session was last given. */
export type SpecGiven = Record<string, Record<string, string>>;

interface FolderRow {
  id: number;
  path: string;
  index_file: string;
  agent_id: number | null;
  added_at: string;
}

interface SnapshotRow {
  revision: string | null;
  entries: string;
  taken_at: string;
}

interface ReadRow {
  folder: string;
  index_file: string;
  entry: string;
  section: string | null;
  revision: string | null;
  hash: string;
  read_at: string;
  told: string | null;
}

function toFolder(row: FolderRow): SpecFolderRow {
  return {
    id: Number(row.id),
    path: row.path,
    indexFile: row.index_file,
    agentId: row.agent_id === null ? null : Number(row.agent_id),
    addedAt: row.added_at,
  };
}

function toSnapshot(row: SnapshotRow): SpecSnapshot {
  return {
    revision: row.revision,
    entries: JSON.parse(row.entries) as SpecEntryState[],
    takenAt: row.taken_at,
  };
}

function toRead(row: ReadRow): SpecReadRow {
  return {
    folder: row.folder,
    indexFile: row.index_file,
    entry: row.entry,
    section: row.section,
    revision: row.revision,
    hash: row.hash,
    readAt: row.read_at,
    ...(row.told !== null && { told: row.told }),
  };
}

// The session's folders, then the agent's own.
export function listSpecFolders(
  ctx: Ctx,
  session: string,
  agentId: number | null = null,
): SpecFolderRow[] {
  const rows = ctx.db
    .prepare(
      `SELECT * FROM spec_folders WHERE session = ? AND (agent_id IS NULL OR agent_id = ?)
       ORDER BY agent_id IS NOT NULL, id`,
    )
    .all(session, agentId) as unknown as FolderRow[];
  return rows.map(toFolder);
}

/** Every folder of a session, its agents' own included. */
export function listAttachedSpecFolders(ctx: Ctx, session: string): SpecFolderRow[] {
  const rows = ctx.db
    .prepare('SELECT * FROM spec_folders WHERE session = ? ORDER BY agent_id IS NOT NULL, id')
    .all(session) as unknown as FolderRow[];
  return rows.map(toFolder);
}

// Adding a folder already there gives the same row back.
export function addSpecFolder(
  ctx: Ctx,
  session: string,
  folder: { path: string; indexFile: string; agentId: number | null },
): SpecFolderRow & { added: boolean } {
  const { path, indexFile, agentId } = folder;
  const { changes } = ctx.db
    .prepare(
      `INSERT OR IGNORE INTO spec_folders (session, agent_id, path, index_file, added_at)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .run(session, agentId, path, indexFile, nowIso(ctx));
  const row = ctx.db
    .prepare(
      `SELECT * FROM spec_folders
       WHERE session = ? AND agent_id IS ? AND path = ? AND index_file = ?`,
    )
    .get(session, agentId, path, indexFile) as unknown as FolderRow;
  return { ...toFolder(row), added: Number(changes) > 0 };
}

export function removeSpecFolder(ctx: Ctx, id: number): void {
  ctx.db.prepare('DELETE FROM spec_folders WHERE id = ?').run(id);
}

// A workspace's folders are kept in its definition file, which no trigger sees.
export function noteWorkspaceSpecs(ctx: Ctx, workspace: string): void {
  ctx.db
    .prepare(
      `INSERT INTO changes (at, workspace, entity, id, op) VALUES (?, ?, 'spec_folder', ?, 'update')`,
    )
    .run(nowIso(ctx), workspace, workspace);
}

/** Keeps the text of the last index of a folder that read as valid. */
export function recordSpecIndex(ctx: Ctx, folder: string, indexFile: string, text: string): void {
  ctx.db
    .prepare(
      `INSERT INTO spec_indexes (folder, index_file, content) VALUES (?, ?, ?)
       ON CONFLICT (folder, index_file) DO UPDATE SET content = excluded.content
         WHERE content IS NOT excluded.content`,
    )
    .run(folder, indexFile, text);
}

export function findSpecIndex(ctx: Ctx, folder: string, indexFile: string): string | undefined {
  const row = ctx.db
    .prepare('SELECT content FROM spec_indexes WHERE folder = ? AND index_file = ?')
    .get(folder, indexFile) as { content: string } | undefined;
  return row?.content;
}

/** Keeps a new state of a folder only when it differs from the last one kept. */
export function recordSpecSnapshot(
  ctx: Ctx,
  folder: string,
  indexFile: string,
  state: { revision: string | null; entries: SpecEntryState[] },
): void {
  const entries = JSON.stringify(state.entries);
  const last = ctx.db
    .prepare(
      `SELECT * FROM spec_snapshots WHERE folder = ? AND index_file = ? ORDER BY id DESC LIMIT 1`,
    )
    .get(folder, indexFile) as SnapshotRow | undefined;
  if (last && last.revision === state.revision && last.entries === entries) return;
  ctx.db
    .prepare(
      `INSERT INTO spec_snapshots (folder, index_file, revision, entries, taken_at)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .run(folder, indexFile, state.revision, entries, nowIso(ctx));
}

/**
 * The state a revision was first seen in, so an edit that kept the number still counts as a change
 * since it; the last state seen at a date; the one before the latest; or the first one.
 */
export function findSpecSnapshot(
  ctx: Ctx,
  folder: string,
  indexFile: string,
  since: { revision: string } | { at: string } | { previous: true } | { first: true },
): SpecSnapshot | undefined {
  const [condition, order, ...values] =
    'revision' in since
      ? ['revision = ?', 'ASC', since.revision]
      : 'at' in since
        ? ['taken_at <= ?', 'DESC', since.at]
        : ['TRUE', 'first' in since ? 'ASC' : 'DESC'];
  const rows = ctx.db
    .prepare(
      `SELECT * FROM spec_snapshots WHERE folder = ? AND index_file = ? AND ${condition}
       ORDER BY id ${order} LIMIT 2`,
    )
    .all(folder, indexFile, ...values) as unknown as SnapshotRow[];
  const row = 'previous' in since ? (rows[1] ?? rows[0]) : rows[0];
  return row && toSnapshot(row);
}

/** Every state kept of a folder, oldest first. */
export function listSpecSnapshots(ctx: Ctx, folder: string, indexFile: string): SpecSnapshot[] {
  const rows = ctx.db
    .prepare('SELECT * FROM spec_snapshots WHERE folder = ? AND index_file = ? ORDER BY id')
    .all(folder, indexFile) as unknown as SnapshotRow[];
  return rows.map(toSnapshot);
}

export function specRevisions(ctx: Ctx, folder: string, indexFile: string): string[] {
  const rows = ctx.db
    .prepare(
      `SELECT revision FROM spec_snapshots
       WHERE folder = ? AND index_file = ? AND revision IS NOT NULL
       GROUP BY revision ORDER BY MIN(id)`,
    )
    .all(folder, indexFile) as { revision: string }[];
  return rows.map((row) => row.revision);
}

// A reader keeps one row per piece: the last time it read it.
export function recordSpecRead(
  ctx: Ctx,
  session: string,
  agentId: number | null,
  read: Omit<SpecReadRow, 'readAt' | 'told'>,
): void {
  const { folder, indexFile, entry, section, revision, hash } = read;
  ctx.db
    .prepare(
      `DELETE FROM spec_reads WHERE session = ? AND agent_id IS ?
         AND folder = ? AND index_file = ? AND entry = ? AND section IS ?`,
    )
    .run(session, agentId, folder, indexFile, entry, section);
  ctx.db
    .prepare(
      `INSERT INTO spec_reads
         (session, agent_id, folder, index_file, entry, section, revision, hash, read_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(session, agentId, folder, indexFile, entry, section, revision, hash, nowIso(ctx));
}

export function listSpecReads(ctx: Ctx, session: string, agentId: number | null): SpecReadRow[] {
  const rows = ctx.db
    .prepare('SELECT * FROM spec_reads WHERE session = ? AND agent_id IS ? ORDER BY id')
    .all(session, agentId) as unknown as ReadRow[];
  return rows.map(toRead);
}

export function setSpecReadTold(
  ctx: Ctx,
  session: string,
  agentId: number | null,
  read: SpecReadRow,
  told: string | null,
  was: string | null,
): void {
  ctx.db
    .prepare(
      `UPDATE spec_reads SET told = ? WHERE session = ? AND agent_id IS ?
         AND folder = ? AND index_file = ? AND entry = ? AND section IS ? AND told IS ?`,
    )
    .run(told, session, agentId, read.folder, read.indexFile, read.entry, read.section, was);
}

export function findSpecGiven(ctx: Ctx, session: string): SpecGiven | undefined {
  const row = ctx.db.prepare('SELECT folders FROM spec_given WHERE session = ?').get(session) as
    | { folders: string }
    | undefined;
  return row && (JSON.parse(row.folders) as SpecGiven);
}

export function putSpecGiven(ctx: Ctx, session: string, given: SpecGiven): void {
  ctx.db
    .prepare(
      `INSERT INTO spec_given (session, folders) VALUES (?, ?)
       ON CONFLICT (session) DO UPDATE SET folders = excluded.folders`,
    )
    .run(session, JSON.stringify(given));
}

export function removeSpecGiven(ctx: Ctx, session: string): void {
  ctx.db.prepare('DELETE FROM spec_given WHERE session = ?').run(session);
}

export interface FolderSpecReadRow extends SpecReadRow {
  session: string;
  agentId: number | null;
}

/** What every reader read of a folder. */
export function listFolderSpecReads(
  ctx: Ctx,
  folder: string,
  indexFile: string,
): FolderSpecReadRow[] {
  const rows = ctx.db
    .prepare('SELECT * FROM spec_reads WHERE folder = ? AND index_file = ? ORDER BY id')
    .all(folder, indexFile) as unknown as (ReadRow & {
    session: string;
    agent_id: number | null;
  })[];
  return rows.map((row) => ({
    ...toRead(row),
    session: row.session,
    agentId: row.agent_id === null ? null : Number(row.agent_id),
  }));
}

// A session merged into another brings its folders, one the other already has kept once.
export function mergeSpecRows(ctx: Ctx, fromId: string, intoId: string): void {
  ctx.db
    .prepare('UPDATE OR IGNORE spec_folders SET session = ? WHERE session = ?')
    .run(intoId, fromId);
  ctx.db.prepare('DELETE FROM spec_folders WHERE session = ?').run(fromId);
  ctx.db.prepare('UPDATE spec_reads SET session = ? WHERE session = ?').run(intoId, fromId);
  // Of what both read, the latest read stays.
  ctx.db
    .prepare(
      `DELETE FROM spec_reads WHERE session = ? AND agent_id IS NULL AND EXISTS (
         SELECT 1 FROM spec_reads AS later
         WHERE later.session = spec_reads.session AND later.agent_id IS NULL
           AND later.folder = spec_reads.folder AND later.index_file = spec_reads.index_file
           AND later.entry = spec_reads.entry AND later.section IS spec_reads.section
           AND (later.read_at, later.id) > (spec_reads.read_at, spec_reads.id))`,
    )
    .run(intoId);
}
