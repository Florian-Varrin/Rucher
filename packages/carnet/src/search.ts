import { closeSync, fstatSync, openSync, readSync, statSync } from 'node:fs';
import type { Ctx } from './context.ts';
import { SEARCH_BACKFILL } from './db/search-schema.ts';
import { hostById } from './hosts/host.ts';
import { getSession, type Session } from './sessions.ts';

export const SEARCH_LIMITS = {
  // Read per session at each end of turn; the rest waits for the next one.
  turnBytes: 2 * 1024 * 1024,
  // Read in all by one `rucher find` catching up before it searches.
  refreshBytes: 16 * 1024 * 1024,
  sessionTranscriptCharacters: 4 * 1024 * 1024,
  reportBytes: 256 * 1024,
} as const;

export type SearchSource =
  | 'session'
  | 'agent'
  | 'note'
  | 'question'
  | 'finding'
  | 'event'
  | 'report'
  | 'transcript';

const SOURCE_WEIGHTS: Readonly<Record<SearchSource, number>> = {
  session: 3,
  agent: 2,
  note: 2,
  report: 2,
  question: 1.5,
  finding: 1.5,
  event: 1,
  transcript: 1,
};

const SOURCE_WEIGHT_SQL = `CASE d.source ${Object.entries(SOURCE_WEIGHTS)
  .map(([source, weight]) => `WHEN '${source}' THEN ${weight}`)
  .join(' ')} ELSE 1 END`;

export interface IndexOptions {
  env?: NodeJS.ProcessEnv | undefined;
  // The host's own path for the transcript, when its hook gives one.
  transcriptPath?: string | undefined;
  maxBytes?: number | undefined;
}

interface SourceRow {
  path: string;
  offset: number;
  size: number;
  mtime: number;
  indexed: number;
  partial: number;
}

export function transcriptsIndexed(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.RUCHER_SEARCH_TRANSCRIPTS !== '0';
}

function sourceRow(ctx: Ctx, key: string): SourceRow | undefined {
  return ctx.db
    .prepare('SELECT path, offset, size, mtime, indexed, partial FROM search_sources WHERE key = ?')
    .get(key) as SourceRow | undefined;
}

function saveSource(ctx: Ctx, key: string, session: string, row: SourceRow): void {
  ctx.db
    .prepare(
      `INSERT INTO search_sources (key, session, path, offset, size, mtime, indexed, partial)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (key) DO UPDATE SET session = excluded.session, path = excluded.path,
         offset = excluded.offset, size = excluded.size, mtime = excluded.mtime,
         indexed = excluded.indexed, partial = excluded.partial`,
    )
    .run(key, session, row.path, row.offset, row.size, row.mtime, row.indexed, row.partial);
}

interface Doc {
  source: SearchSource;
  key: string;
  session: string;
  agentId: number | null;
  title: string;
  body: string;
  at: string | null;
}

function saveDoc(ctx: Ctx, doc: Doc): void {
  ctx.db
    .prepare(
      `INSERT INTO search_docs (source, key, session, agent_id, title, body, at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (source, key) DO UPDATE SET session = excluded.session,
         agent_id = excluded.agent_id, title = excluded.title, body = excluded.body, at = excluded.at`,
    )
    .run(doc.source, doc.key, doc.session, doc.agentId, doc.title, doc.body, doc.at);
}

function transcriptFile(session: Session, options: IndexOptions): string | undefined {
  if (options.transcriptPath) return options.transcriptPath;
  const launch = hostById(session.host).launch;
  return launch
    ?.transcriptFiles(session, options.env)
    .find((path) => statSync(path, { throwIfNoEntry: false })?.isFile());
}

function forgetTranscriptRows(ctx: Ctx, sessionId: string): void {
  ctx.db
    .prepare("DELETE FROM search_docs WHERE source = 'transcript' AND session = ?")
    .run(sessionId);
  ctx.db.prepare('DELETE FROM search_sources WHERE key = ?').run(`transcript:${sessionId}`);
}

// Returns the bytes read, and whether some are left for a later call.
function indexTranscript(
  ctx: Ctx,
  session: Session,
  options: IndexOptions,
  maxBytes: number,
): { read: number; pending: boolean } {
  const idle = { read: 0, pending: false };
  const launch = hostById(session.host).launch;
  const path = launch?.readTranscript && transcriptFile(session, options);
  if (!launch?.readTranscript || !path) return idle;
  const size = statSync(path, { throwIfNoEntry: false })?.size;
  if (size === undefined) return idle;
  const key = `transcript:${session.id}`;
  let source = sourceRow(ctx, key);
  // A shorter file was rewritten, not appended to.
  if (source && size < source.offset) {
    forgetTranscriptRows(ctx, session.id);
    source = undefined;
  }
  const from = source?.offset ?? 0;
  if (from >= size) return idle;
  if (source?.partial) {
    saveSource(ctx, key, session.id, { ...source, path, offset: size, size });
    return idle;
  }
  const slice = launch.readTranscript(path, from, maxBytes);
  let indexed = source?.indexed ?? 0;
  let partial = source?.partial ?? 0;
  for (const chunk of slice.chunks) {
    if (indexed + chunk.text.length > SEARCH_LIMITS.sessionTranscriptCharacters) {
      partial = 1;
      continue;
    }
    indexed += chunk.text.length;
    saveDoc(ctx, {
      source: 'transcript',
      key: `${session.id}:${chunk.offset}`,
      session: session.id,
      agentId: null,
      title: '',
      body: chunk.text,
      at: chunk.at,
    });
  }
  saveSource(ctx, key, session.id, {
    path,
    offset: slice.nextOffset,
    size: slice.size,
    mtime: 0,
    indexed,
    partial,
  });
  return { read: slice.nextOffset - from, pending: slice.nextOffset < slice.size };
}

function readHead(path: string, bytes: number): string {
  const descriptor = openSync(path, 'r');
  try {
    const length = Math.min(bytes, fstatSync(descriptor).size);
    const buffer = Buffer.alloc(length);
    readSync(descriptor, buffer, 0, length, 0);
    return buffer.toString('utf8');
  } finally {
    closeSync(descriptor);
  }
}

function indexReports(ctx: Ctx, sessionId: string): void {
  const agents = ctx.db
    .prepare(
      'SELECT id, name, report_path FROM agents WHERE session = ? AND report_path IS NOT NULL',
    )
    .all(sessionId) as { id: number; name: string; report_path: string }[];
  for (const agent of agents) {
    const stat = statSync(agent.report_path, { throwIfNoEntry: false });
    if (!stat?.isFile()) {
      ctx.db
        .prepare("DELETE FROM search_docs WHERE source = 'report' AND key = ?")
        .run(String(agent.id));
      ctx.db.prepare('DELETE FROM search_sources WHERE key = ?').run(`report:${agent.id}`);
      continue;
    }
    const key = `report:${agent.id}`;
    const source = sourceRow(ctx, key);
    if (
      source &&
      source.path === agent.report_path &&
      source.size === stat.size &&
      source.mtime === stat.mtimeMs
    ) {
      continue;
    }
    saveDoc(ctx, {
      source: 'report',
      key: String(agent.id),
      session: sessionId,
      agentId: Number(agent.id),
      title: agent.name,
      body: readHead(agent.report_path, SEARCH_LIMITS.reportBytes),
      at: stat.mtime.toISOString(),
    });
    saveSource(ctx, key, sessionId, {
      path: agent.report_path,
      offset: stat.size,
      size: stat.size,
      mtime: stat.mtimeMs,
      indexed: 0,
      partial: 0,
    });
  }
}

function inTransaction<T>(ctx: Ctx, run: () => T): T {
  ctx.db.exec('BEGIN IMMEDIATE');
  try {
    const result = run();
    ctx.db.exec('COMMIT');
    return result;
  } catch (error) {
    ctx.db.exec('ROLLBACK');
    throw error;
  }
}

export interface IndexResult {
  read: number;
  pending: boolean;
}

// Carnet rows index themselves; this reads what lives in files: reports and the transcript.
export function indexSession(ctx: Ctx, sessionId: string, options: IndexOptions = {}): IndexResult {
  const session = getSession(ctx, sessionId);
  if (!session) return { read: 0, pending: false };
  return inTransaction(ctx, () => {
    indexReports(ctx, session.id);
    if (!transcriptsIndexed(options.env)) {
      forgetTranscriptRows(ctx, session.id);
      return { read: 0, pending: false };
    }
    return indexTranscript(ctx, session, options, options.maxBytes ?? SEARCH_LIMITS.turnBytes);
  });
}

export function forgetTranscript(ctx: Ctx, sessionId: string): void {
  forgetTranscriptRows(ctx, sessionId);
}

function scopeSessions(ctx: Ctx, all: boolean): string[] {
  const rows = (
    all
      ? ctx.db.prepare('SELECT id FROM sessions ORDER BY last_active_at DESC')
      : ctx.db.prepare('SELECT id FROM sessions WHERE workspace = ? ORDER BY last_active_at DESC')
  ).all(...(all ? [] : [ctx.workspace])) as { id: string }[];
  return rows.map((row) => row.id);
}

export interface RefreshOptions {
  all?: boolean | undefined;
  env?: NodeJS.ProcessEnv | undefined;
  maxBytes?: number | undefined;
}

// Catches up what no hook indexed, such as a turn interrupted before its Stop hook, within a budget.
export function refreshIndex(ctx: Ctx, options: RefreshOptions = {}): { pending: boolean } {
  let budget = options.maxBytes ?? SEARCH_LIMITS.refreshBytes;
  let pending = false;
  for (const id of scopeSessions(ctx, options.all ?? false)) {
    if (budget <= 0) {
      pending = true;
      break;
    }
    const result = indexSession(ctx, id, { env: options.env, maxBytes: budget });
    budget -= result.read;
    pending ||= result.pending;
  }
  return { pending };
}

export function reindex(
  ctx: Ctx,
  options: { all?: boolean | undefined; env?: NodeJS.ProcessEnv | undefined } = {},
): { sessions: number } {
  const ids = scopeSessions(ctx, options.all ?? false);
  inTransaction(ctx, () => {
    ctx.db.exec(SEARCH_BACKFILL);
    for (const id of ids) {
      ctx.db
        .prepare("DELETE FROM search_docs WHERE source IN ('transcript', 'report') AND session = ?")
        .run(id);
      ctx.db.prepare('DELETE FROM search_sources WHERE session = ?').run(id);
    }
  });
  for (const id of ids) {
    for (;;) {
      const result = indexSession(ctx, id, {
        env: options.env,
        maxBytes: SEARCH_LIMITS.refreshBytes,
      });
      if (!result.pending || result.read === 0) break;
    }
  }
  return { sessions: ids.length };
}

const STOP_WORDS = new Set(
  (
    'a an and are as at be by did do does for from had has have how i in is it its me my of on or ' +
    'that the this to was we were what when where which who why with session sessions talked ' +
    'about ai au aux avec ce ces dans de des du elle en est et il je la le les leur ma mes mon ' +
    'ne nous on ou par pas pour qu que qui quoi sa se ses son sur ta te tes ton tu un une vous ' +
    'parle parlait parlé parler où quand quel quelle laquelle lequel'
  ).split(' '),
);

// The question is never handed to MATCH as is: FTS5 syntax in it would throw.
export function searchQuery(question: string): string | null {
  const tokens = [
    ...new Set(
      (
        question
          .normalize('NFC')
          .toLowerCase()
          .match(/[\p{L}\p{N}]+/gu) ?? []
      ).filter((token) => token.length >= 2 && !STOP_WORDS.has(token)),
    ),
  ];
  if (tokens.length === 0) return null;
  return tokens.map((token) => `"${token}"${token.length >= 4 ? '*' : ''}`).join(' OR ');
}

export interface SearchHit {
  source: SearchSource;
  title: string;
  snippet: string;
  at: string | null;
  agentId: number | null;
  score: number;
}

export interface SessionMatch {
  session: Session;
  score: number;
  hits: SearchHit[];
  // Part of its transcript was past the size cap and is not searched.
  partial: boolean;
}

export interface NoteMatch {
  number: number;
  workspace: string;
  kind: string;
  snippet: string;
  score: number;
}

export interface SearchResults {
  sessions: SessionMatch[];
  notes: NoteMatch[];
}

export interface SearchOptions {
  all?: boolean | undefined;
  limit?: number | undefined;
  hitsPerSession?: number | undefined;
  // Rows kept after source weight and recency, before sessions are grouped.
  candidates?: number | undefined;
}

interface HitRow {
  source: SearchSource;
  session: string | null;
  agent_id: number | null;
  at: string | null;
  title: string;
  snippet: string;
  rank: number;
  note_number: number | null;
  note_workspace: string | null;
}

const CANDIDATES = 400;
const RECENCY_HALF_LIFE_DAYS = 14;
const DAY_MILLISECONDS = 24 * 60 * 60 * 1000;
const RECENCY_SQL = `CASE WHEN s.last_active_at IS NULL THEN 1.0
  ELSE 1.0 + 0.25 * pow(0.5, max(0.0, (julianday(?) - julianday(s.last_active_at)) / ${RECENCY_HALF_LIFE_DAYS}))
END`;

export const SNIPPET_OPEN = '«';
export const SNIPPET_CLOSE = '»';

export function searchSessions(
  ctx: Ctx,
  question: string,
  options: SearchOptions = {},
): SearchResults {
  const query = searchQuery(question);
  if (!query) return { sessions: [], notes: [] };
  const all = options.all ?? false;
  const candidates = options.candidates ?? CANDIDATES;
  const rows = ctx.db
    .prepare(
      `SELECT d.source, d.session, d.agent_id, d.at, d.title,
         snippet(search_index, -1, '${SNIPPET_OPEN}', '${SNIPPET_CLOSE}', '…', 14) AS snippet,
         bm25(search_index, 5.0, 1.0) AS rank,
         n.number AS note_number, n.workspace AS note_workspace
       FROM search_index
       JOIN search_docs d ON d.id = search_index.rowid
       LEFT JOIN sessions s ON s.id = d.session
       LEFT JOIN notes n ON d.source = 'note' AND n.id = CAST(d.key AS INTEGER)
       WHERE search_index MATCH ?
         AND (? OR COALESCE(s.workspace, n.workspace) = ?)
       ORDER BY (-bm25(search_index, 5.0, 1.0)) * (${SOURCE_WEIGHT_SQL}) * (${RECENCY_SQL}) DESC
       LIMIT ?`,
    )
    .all(
      query,
      all ? 1 : 0,
      ctx.workspace,
      ctx.now().toISOString(),
      candidates,
    ) as unknown as HitRow[];
  const bySession = new Map<string, SearchHit[]>();
  const notes: NoteMatch[] = [];
  for (const row of rows) {
    const score = -Number(row.rank) * (SOURCE_WEIGHTS[row.source] ?? 1);
    if (row.session === null) {
      if (row.note_number !== null && row.note_workspace !== null) {
        notes.push({
          number: Number(row.note_number),
          workspace: row.note_workspace,
          kind: row.title,
          snippet: row.snippet,
          score,
        });
      }
      continue;
    }
    const hits = bySession.get(row.session) ?? [];
    hits.push({
      source: row.source,
      title: row.title,
      snippet: row.snippet,
      at: row.at,
      agentId: row.agent_id === null ? null : Number(row.agent_id),
      score,
    });
    bySession.set(row.session, hits);
  }
  const now = ctx.now().getTime();
  const sessions: SessionMatch[] = [];
  for (const [id, hits] of bySession) {
    const session = getSession(ctx, id);
    if (!session) continue;
    hits.sort((left, right) => right.score - left.score);
    const ageDays = Math.max(0, now - Date.parse(session.lastActiveAt)) / DAY_MILLISECONDS;
    const recency = 1 + 0.25 * 0.5 ** (ageDays / RECENCY_HALF_LIFE_DAYS);
    const score = hits.slice(0, 3).reduce((total, hit) => total + hit.score, 0) * recency;
    sessions.push({
      session,
      score,
      hits: distinctSources(hits, options.hitsPerSession ?? 2),
      partial: false,
    });
  }
  sessions.sort((left, right) => right.score - left.score);
  const limited = sessions.slice(0, options.limit ?? 5);
  for (const match of limited) match.partial = transcriptPartial(ctx, match.session.id);
  notes.sort((left, right) => right.score - left.score);
  return { sessions: limited, notes: notes.slice(0, options.limit ?? 5) };
}

// The best hit of each source first, so two snippets show two different places.
function distinctSources(hits: SearchHit[], count: number): SearchHit[] {
  const seen = new Set<SearchSource>();
  const first = hits.filter((hit) => !seen.has(hit.source) && seen.add(hit.source));
  return [...first, ...hits.filter((hit) => !first.includes(hit))].slice(0, count);
}

function transcriptPartial(ctx: Ctx, sessionId: string): boolean {
  const row = ctx.db
    .prepare('SELECT partial FROM search_sources WHERE key = ?')
    .get(`transcript:${sessionId}`) as { partial: number } | undefined;
  return Boolean(row?.partial);
}
