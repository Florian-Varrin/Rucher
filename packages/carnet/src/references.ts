import { RucherError } from '@rucher/protocol';
import { type Ctx, nowIso } from './context.ts';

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

// Documents are read live: title and size come from the file as it is now.
function toReference(ctx: Ctx, row: ReferenceRow): Reference {
  const size = ctx.documents.size(row.path);
  const missing = size === undefined;
  return {
    id: Number(row.id),
    session: row.session,
    scope: row.scope,
    path: row.path,
    title: missing ? row.title : (ctx.documents.heading(row.path) ?? row.title),
    bytes: size ?? null,
    missing,
    addedAt: row.added_at,
    removedAt: row.removed_at,
  };
}

export interface AddReferenceInput {
  path: string;
  scope?: ReferenceScope | undefined;
  cwd?: string | undefined;
  runDirectory?: string | undefined;
}

// Adding a document already there gives the same row back.
export function addReference(ctx: Ctx, session: string, input: AddReferenceInput): Reference {
  const path = ctx.documents.documentPath(input.path, input.cwd, input.runDirectory);
  const scope = input.scope ?? 'session';
  const existing = ctx.db
    .prepare(
      `SELECT * FROM reference_docs
       WHERE session = ? AND scope = ? AND path = ? AND removed_at IS NULL ORDER BY id LIMIT 1`,
    )
    .get(session, scope, path) as ReferenceRow | undefined;
  if (existing) return toReference(ctx, existing);
  const result = ctx.db
    .prepare(
      'INSERT INTO reference_docs (session, scope, path, title, added_at) VALUES (?, ?, ?, ?, ?)',
    )
    .run(session, scope, path, ctx.documents.heading(path), nowIso(ctx));
  return requireReference(ctx, Number(result.lastInsertRowid));
}

export function getReference(ctx: Ctx, id: number): Reference | undefined {
  const row = ctx.db.prepare('SELECT * FROM reference_docs WHERE id = ?').get(id) as
    | ReferenceRow
    | undefined;
  return row && toReference(ctx, row);
}

export function requireReference(ctx: Ctx, id: number): Reference {
  const reference = getReference(ctx, id);
  if (!reference) throw new RucherError('REFERENCE_NOT_FOUND', `No reference ${id}`);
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
  const references = rows.map((row) => toReference(ctx, row));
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
  const paths = id === undefined ? ctx.documents.pathKeys(idOrPath, runDirectory) : [];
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
    throw new RucherError('REFERENCE_NOT_FOUND', `No reference ${idOrPath} in this session`);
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
