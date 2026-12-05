import { closeSync, existsSync, openSync, readSync, realpathSync, statSync } from 'node:fs';
import { extname, isAbsolute, join, relative, resolve } from 'node:path';
import { type Ctx, nowIso } from './context.ts';
import { CarnetError } from './errors.ts';

export const REFERENCE_SCOPES = ['session', 'agent'] as const;
export type ReferenceScope = (typeof REFERENCE_SCOPES)[number];

export interface Reference {
  id: number;
  session: string;
  scope: ReferenceScope;
  path: string;
  title: string | null;
  bytes: number | null;
  missing: boolean;
  addedAt: string;
  removedAt: string | null;
}

interface ReferenceRow {
  id: number;
  session: string;
  scope: ReferenceScope;
  path: string;
  title: string | null;
  added_at: string;
  removed_at: string | null;
}

// The heading sits near the top; documents can be large and are read at every session start.
const HEADING_BYTES = 8192;

function firstHeading(path: string): string | null {
  try {
    const fd = openSync(path, 'r');
    try {
      const buffer = Buffer.alloc(HEADING_BYTES);
      const read = readSync(fd, buffer, 0, HEADING_BYTES, 0);
      const heading = /^#\s+(.+)$/m.exec(buffer.subarray(0, read).toString('utf8'));
      return heading?.[1]?.trim() || null;
    } finally {
      closeSync(fd);
    }
  } catch {
    return null;
  }
}

// Documents are read live: title and size come from the file as it is now.
function toReference(row: ReferenceRow): Reference {
  const stats = statSync(row.path, { throwIfNoEntry: false });
  const missing = !stats;
  return {
    id: Number(row.id),
    session: row.session,
    scope: row.scope,
    path: row.path,
    title: missing ? row.title : (firstHeading(row.path) ?? row.title),
    bytes: stats ? stats.size : null,
    missing,
    addedAt: row.added_at,
    removedAt: row.removed_at,
  };
}

export function documentPath(path: string, cwd = process.cwd(), runDirectory?: string): string {
  const absolute = resolve(cwd, path);
  if (!existsSync(absolute) || !statSync(absolute).isFile()) {
    throw new CarnetError('INVALID_REFERENCE', `No file ${absolute}`);
  }
  if (extname(absolute).toLowerCase() !== '.md') {
    throw new CarnetError('INVALID_REFERENCE', `A reference is a markdown file, not ${absolute}`);
  }
  // One spelling per file, so adding it again finds its row. Under the run directory it is that
  // directory's spelling, the string a rename or merge rewrites.
  return runDirectory ? underRunDirectory(absolute, runDirectory) : realpathSync(absolute);
}

function pathKeys(idOrPath: string, runDirectory?: string): string[] {
  const absolute = resolve(idOrPath);
  const keys = [absolute];
  try {
    const real = realpathSync(absolute);
    if (real !== absolute) keys.push(real);
    if (runDirectory) keys.push(underRunDirectory(absolute, runDirectory));
  } catch {
    // The file is gone: the stored spelling is still one of the keys above.
  }
  return [...new Set(keys)];
}

function underRunDirectory(absolute: string, runDirectory: string): string {
  try {
    const real = realpathSync(absolute);
    const rest = relative(realpathSync(runDirectory), real);
    if (rest.startsWith('..') || isAbsolute(rest)) return real;
    return rest === '' ? runDirectory : join(runDirectory, rest);
  } catch {
    return absolute;
  }
}

export interface AddReferenceInput {
  path: string;
  scope?: ReferenceScope | undefined;
  cwd?: string | undefined;
  runDirectory?: string | undefined;
}

// Adding a document already there gives the same row back.
export function addReference(ctx: Ctx, session: string, input: AddReferenceInput): Reference {
  const path = documentPath(input.path, input.cwd, input.runDirectory);
  const scope = input.scope ?? 'session';
  const existing = ctx.db
    .prepare(
      `SELECT * FROM reference_docs
       WHERE session = ? AND scope = ? AND path = ? AND removed_at IS NULL ORDER BY id LIMIT 1`,
    )
    .get(session, scope, path) as ReferenceRow | undefined;
  if (existing) return toReference(existing);
  const result = ctx.db
    .prepare(
      'INSERT INTO reference_docs (session, scope, path, title, added_at) VALUES (?, ?, ?, ?, ?)',
    )
    .run(session, scope, path, firstHeading(path), nowIso(ctx));
  return requireReference(ctx, Number(result.lastInsertRowid));
}

export function getReference(ctx: Ctx, id: number): Reference | undefined {
  const row = ctx.db.prepare('SELECT * FROM reference_docs WHERE id = ?').get(id) as
    | ReferenceRow
    | undefined;
  return row && toReference(row);
}

export function requireReference(ctx: Ctx, id: number): Reference {
  const reference = getReference(ctx, id);
  if (!reference) throw new CarnetError('REFERENCE_NOT_FOUND', `No reference ${id}`);
  return reference;
}

export interface ListReferencesOptions {
  ids?: readonly number[] | undefined;
  all?: boolean | undefined;
}

// The session's documents, then the given ones (an agent's ref attachments) not already listed.
export function listReferences(
  ctx: Ctx,
  session: string,
  options: ListReferencesOptions = {},
): Reference[] {
  const removed = options.all ? '' : ' AND removed_at IS NULL';
  const rows = ctx.db
    .prepare(
      `SELECT * FROM reference_docs WHERE session = ? AND scope = 'session'${removed} ORDER BY id`,
    )
    .all(session) as unknown as ReferenceRow[];
  const references = rows.map(toReference);
  for (const id of options.ids ?? []) {
    if (references.some((reference) => reference.id === id)) continue;
    const reference = getReference(ctx, id);
    if (reference && reference.session === session) references.push(reference);
  }
  return references;
}

export function removeReference(
  ctx: Ctx,
  session: string,
  idOrPath: string,
  runDirectory?: string,
): Reference {
  const id = /^\d+$/.test(idOrPath) ? Number(idOrPath) : undefined;
  const paths = id === undefined ? pathKeys(idOrPath, runDirectory) : [];
  const row = (
    id === undefined
      ? ctx.db
          .prepare(
            `SELECT * FROM reference_docs WHERE session = ? AND path IN (${paths.map(() => '?').join(', ')})
             AND removed_at IS NULL
             ORDER BY scope = 'agent', id LIMIT 1`,
          )
          .get(session, ...paths)
      : ctx.db
          .prepare(
            'SELECT * FROM reference_docs WHERE session = ? AND id = ? AND removed_at IS NULL',
          )
          .get(session, id)
  ) as ReferenceRow | undefined;
  if (!row) {
    throw new CarnetError('REFERENCE_NOT_FOUND', `No reference ${idOrPath} in this session`);
  }
  ctx.db.prepare('UPDATE reference_docs SET removed_at = ? WHERE id = ?').run(nowIso(ctx), row.id);
  return requireReference(ctx, Number(row.id));
}

// A session merged into another brings its documents; a session document the other already has is
// kept once. Agent documents all move: their agents' attachments point to them.
export function mergeReferences(ctx: Ctx, fromId: string, intoId: string, at: string): void {
  ctx.db
    .prepare(
      `UPDATE reference_docs SET removed_at = ?
       WHERE session = ? AND scope = 'session' AND removed_at IS NULL AND EXISTS (
         SELECT 1 FROM reference_docs AS other
         WHERE other.session = ? AND other.scope = 'session'
           AND other.path = reference_docs.path AND other.removed_at IS NULL)`,
    )
    .run(at, fromId, intoId);
  ctx.db.prepare('UPDATE reference_docs SET session = ? WHERE session = ?').run(intoId, fromId);
}

export function formatBytes(bytes: number | null): string {
  if (bytes === null) return 'missing';
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(bytes < 10240 ? 1 : 0)} kB`;
}

export function referenceLine(reference: Reference): string {
  const title = reference.title ? `${reference.title} · ` : '';
  const state = reference.removedAt ? ' (removed)' : reference.missing ? ' (missing)' : '';
  return `#${reference.id} ${title}${reference.path} · ${formatBytes(reference.bytes)}${state}`;
}
