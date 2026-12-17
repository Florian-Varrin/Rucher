// Writes tests/fixtures/v19.sql: a database at schema v19 (what 0.4.0 ships) holding the rows a
// real workspace has. Runs on the built package: pnpm run build first.
import { writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { migrate } from '@rucher/carnet';

const FIXTURE = fileURLToPath(new URL('../tests/fixtures/v19.sql', import.meta.url));

const SHOP = '0360889d-99c7-4c8f-8447-50ce30696e5a';
const SHOP_FORK = '7b1d2c3e-0000-4c8f-8447-50ce30696e5b';
const SHOP_TEMP = '9f8e7d6c-5b4a-4c8f-8447-50ce30696e5c';
const BLOG = 'c0ffee00-1111-4c8f-8447-50ce30696e5d';

// A workspace kind: 0.4.0 already kept its definition on the agent.
const SECURITY_KIND = {
  name: 'security',
  layer: 'workspace',
  root: 'research',
  abbr: 'se',
  mode: 'cold',
  access: ['read-only'],
  target: 'none',
  produces: ['report'],
  supervisor: ['read'],
  then: ['inject'],
  contract: 'Audit the change.',
};

const POPULATE = `
INSERT INTO sessions (id, workspace, name, purpose, kind, status, cwd, repo, host, host_pid,
  hooked_at, last_title, parent_id, prompt_version, created_at, last_active_at, ended_at, turn,
  turn_started_at, plugin_version, summary)
VALUES
  ('${SHOP}', 'shop', 'shop-cache', 'Cache the catalog', 'active', 'idle', '/run/shop', 'api',
   'claude-code', 4242, '2026-11-02T08:00:00.000Z', 'Cache the catalog', NULL, 'abc123',
   '2026-11-02T08:00:00.000Z', '2026-11-03T18:00:00.000Z', NULL, 'waiting',
   '2026-11-03T17:59:00.000Z', '0.4.0', 'Catalog cache with a TTL, review pending'),
  ('${SHOP_FORK}', 'shop', NULL, NULL, 'temp', 'archived', '/run/shop', 'api', 'claude-code',
   NULL, NULL, 'Side question', '${SHOP}', 'abc123', '2026-11-02T09:00:00.000Z',
   '2026-11-02T09:30:00.000Z', '2026-11-02T09:30:00.000Z', NULL, NULL, '0.4.0', NULL),
  ('${SHOP_TEMP}', 'shop', NULL, NULL, 'temp', 'running', '/run/shop', NULL, 'claude-code', 5151,
   NULL, NULL, NULL, NULL, '2026-11-04T10:00:00.000Z', '2026-11-04T10:05:00.000Z', NULL, 'working',
   '2026-11-04T10:05:00.000Z', '0.4.0', NULL),
  ('${BLOG}', 'blog', 'blog-rss', 'RSS feed', 'active', 'idle', '/run/blog', 'site', 'claude-code',
   NULL, NULL, 'RSS feed', NULL, 'def456', '2026-10-20T08:00:00.000Z', '2026-10-21T08:00:00.000Z',
   NULL, NULL, NULL, '0.3.0', NULL);

INSERT INTO session_repos (session, repo, injected_at) VALUES
  ('${SHOP}', 'api', '2026-11-02T08:00:00.000Z'),
  ('${SHOP}', 'web', '2026-11-02T08:10:00.000Z'),
  ('${BLOG}', 'site', '2026-10-20T08:00:00.000Z');

INSERT INTO active_days (workspace, day) VALUES
  ('shop', '2026-11-02'), ('shop', '2026-11-03'), ('shop', '2026-11-04'), ('blog', '2026-10-20');

INSERT INTO table_items (session, text, status, updated_at) VALUES
  ('${SHOP}', 'Waiting on cache-check findings', 'review', '2026-11-03T17:00:00.000Z');

INSERT INTO agents (id, session, name, task, status, note, report_path, base_commit, worktree,
  queue_order, started_at, updated_at, host_agent_id, pending_status, done_at, kind,
  promoted_from, target, blocked_on, sandbox, launch_requested_at, status_since, backend, model,
  backend_ref, kind_def, context, mission, attachments, produced, recommended_then)
VALUES
  (1, '${SHOP}', 'cache-why', 'Why is the catalog slow', 'closed', NULL, '/run/shop/cache-why.md',
   NULL, NULL, NULL, '2026-11-02T08:05:00.000Z', '2026-11-02T08:40:00.000Z', 'a11', NULL,
   '2026-11-02T08:35:00.000Z', 'research', NULL, NULL, NULL, NULL, NULL,
   '2026-11-02T08:40:00.000Z', NULL, NULL, NULL, NULL, 'fork', NULL, NULL, '["report"]', NULL),
  (2, '${SHOP}', 'cache', 'Plan the catalog cache', 'closed', NULL, '/run/shop/cache.md', NULL,
   NULL, NULL, '2026-11-02T08:45:00.000Z', '2026-11-02T10:00:00.000Z', 'a22', NULL,
   '2026-11-02T09:20:00.000Z', 'plan', NULL, NULL, NULL, NULL, NULL, '2026-11-02T10:00:00.000Z',
   NULL, NULL, NULL, NULL, 'fork', NULL, NULL, '["report","questions","plan"]',
   '{"then":"spawn implement","reason":"Plan answered"}'),
  (3, '${SHOP}', 'cache-impl', 'Implement the catalog cache', 'apply', 'ready to apply',
   '/run/shop/cache-impl.md', 'a50e754', '/run/shop/wt/cache-impl', 1,
   '2026-11-02T10:05:00.000Z', '2026-11-03T12:00:00.000Z', 'a33', NULL,
   '2026-11-03T11:50:00.000Z', 'implement', NULL, NULL, NULL, NULL, NULL,
   '2026-11-03T12:00:00.000Z', NULL, NULL, NULL, NULL, 'cold', 'Implement the plan of cache',
   '[{"type":"plan","agent":"cache"},{"type":"ref","id":2}]', '["worktree"]', NULL),
  (4, '${SHOP}', 'cache-impl-check', 'Review cache-impl', 'review', '3 findings',
   '/run/shop/cache-impl-check.md', NULL, NULL, 2, '2026-11-03T12:05:00.000Z',
   '2026-11-03T17:00:00.000Z', 'a44', NULL, '2026-11-03T16:55:00.000Z', 'review', NULL,
   'cache-impl', NULL, NULL, NULL, '2026-11-03T17:00:00.000Z', NULL, NULL, NULL, NULL, 'cold',
   'Review the diff of cache-impl', '[{"type":"diff","agent":"cache-impl"}]', '["findings"]',
   NULL),
  (5, '${SHOP}', 'ttl', 'Pick the TTL per route', 'answer', '2 questions', '/run/shop/ttl.md', NULL,
   NULL, 3, '2026-11-03T13:00:00.000Z', '2026-11-03T14:00:00.000Z', 'a55', NULL,
   '2026-11-03T13:55:00.000Z', 'plan', NULL, NULL, NULL, NULL, NULL, '2026-11-03T14:00:00.000Z',
   NULL, NULL, NULL, NULL, 'fork', NULL, NULL, '["report","questions"]', NULL),
  (6, '${SHOP}', 'purge', 'Purge on product update', 'running', 'reading the hooks', NULL,
   'a50e754', NULL, NULL, '2026-11-03T15:00:00.000Z', '2026-11-03T15:10:00.000Z', 'a66', NULL,
   NULL, 'implement', NULL, NULL, 'cache-impl', NULL, NULL, '2026-11-03T15:00:00.000Z', NULL,
   NULL, NULL, NULL, 'fork', NULL, NULL, NULL, NULL),
  (7, '${SHOP}', 'bench', 'Bench the cache in a sandbox', 'closed', 'dropped: superseded', NULL,
   NULL, NULL, NULL, '2026-11-02T11:00:00.000Z', '2026-11-02T11:30:00.000Z', NULL, NULL, NULL,
   'research', NULL, NULL, NULL, '/run/shop/sandbox/bench', NULL, '2026-11-02T11:30:00.000Z',
   'claude-code', 'sonnet', 'b77', NULL, 'cold', 'Run the bench', NULL, NULL, NULL),
  (8, '${SHOP}', 'headers', 'Cache headers', 'closed', NULL, '/run/shop/headers.md', NULL, NULL,
   NULL, '2026-11-02T12:00:00.000Z', '2026-11-02T13:00:00.000Z', 'a88', NULL,
   '2026-11-02T12:50:00.000Z', 'implement', 'research', NULL, NULL, NULL, NULL,
   '2026-11-02T13:00:00.000Z', NULL, NULL, NULL, NULL, 'fork', NULL, NULL, '["worktree"]', NULL),
  (9, '${SHOP}', 'audit', 'Security audit', 'test', 'run the e2e', '/run/shop/audit.md', NULL,
   NULL, 4, '2026-11-03T09:00:00.000Z', '2026-11-03T10:00:00.000Z', 'a99', NULL,
   '2026-11-03T09:50:00.000Z', 'security', NULL, NULL, NULL, NULL, NULL,
   '2026-11-03T10:00:00.000Z', NULL, NULL, NULL,
   '${JSON.stringify(SECURITY_KIND)}',
   'cold', 'Audit the cache', NULL, '["report"]', NULL),
  (10, '${SHOP_TEMP}', 'cache-why', 'Same name, other session', 'discussing', NULL, NULL, NULL,
   NULL, NULL, '2026-11-04T10:01:00.000Z', '2026-11-04T10:04:00.000Z', 'b10', 'review', NULL,
   'research', NULL, NULL, NULL, NULL, '2026-11-04T10:00:30.000Z', '2026-11-04T10:04:00.000Z',
   NULL, NULL, NULL, NULL, 'fork', NULL, NULL, NULL, NULL),
  (11, '${BLOG}', 'rss', 'RSS feed', 'closed', NULL, '/run/blog/rss.md', 'f00d', NULL, NULL,
   '2026-10-20T08:10:00.000Z', '2026-10-21T08:00:00.000Z', 'c11', NULL, '2026-10-20T09:00:00.000Z',
   'implement', NULL, NULL, NULL, NULL, NULL, '2026-10-21T08:00:00.000Z', NULL, NULL, NULL, NULL,
   NULL, NULL, NULL, NULL, NULL),
  (12, '${SHOP}', 'cache-why', 'Second look at the slowness', 'closed', NULL,
   '/run/shop/cache-why-2.md', NULL, NULL, NULL, '2026-11-03T08:00:00.000Z',
   '2026-11-03T08:30:00.000Z', 'a12', NULL, '2026-11-03T08:25:00.000Z', 'research', NULL, NULL,
   NULL, NULL, NULL, '2026-11-03T08:30:00.000Z', NULL, NULL, NULL, NULL, 'fork', NULL, NULL,
   '["report"]', NULL);

INSERT INTO agent_questions (agent_id, n, text, context, recommendation, alternatives, answer,
  answered_at) VALUES
  (2, 1, 'Where does the cache live?', 'Two candidates', 'Redis', '["In memory","Redis"]',
   'Redis', '2026-11-02T09:40:00.000Z'),
  (2, 2, 'Invalidate how?', NULL, 'On product update', '[]', 'On product update',
   '2026-11-02T09:41:00.000Z'),
  (5, 1, 'TTL for the catalog?', NULL, '5 min', '["1 min","5 min","1 h"]', NULL, NULL),
  (5, 2, 'TTL for prices?', 'Prices move hourly', '1 min', '[]', NULL, NULL);

INSERT INTO review_findings (agent_id, n, severity, location, text, fix, decision, reason,
  decided_at, route, spawn_name, spawn_kind, spawned_agent, delivered_at) VALUES
  (4, 1, 'blocking', 'src/cache.ts:42', 'No lock on refill', 'Single-flight the refill', 'fix',
   NULL, '2026-11-03T17:10:00.000Z', 'send back', NULL, NULL, NULL, NULL),
  (4, 2, 'to_fix', 'src/cache.ts:80', 'Key misses the locale', 'Add the locale', 'fix', NULL,
   '2026-11-03T17:11:00.000Z', 'new agent', 'purge', 'implement', 6,
   '2026-11-03T17:12:00.000Z'),
  (4, 3, 'suggestion', NULL, 'Rename ttlMs', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
   NULL);

INSERT INTO events (id, session, at, type, agent, agent_id, commit_sha, link, note, payload)
VALUES
  (1, '${SHOP}', '2026-11-02T08:00:00.000Z', 'session.started', NULL, NULL, NULL, NULL, NULL,
   NULL),
  (2, '${SHOP}', '2026-11-02T08:05:00.000Z', 'started', 'cache-why', 1, NULL, NULL, NULL, NULL),
  (3, '${SHOP}', '2026-11-02T08:35:00.000Z', 'finished', 'cache-why', 1, NULL,
   '/run/shop/cache-why.md', NULL, NULL),
  (4, '${SHOP}', '2026-11-02T09:40:00.000Z', 'answered', 'cache', 2, NULL, NULL, '2 answers',
   '{"answers":2}'),
  (5, '${SHOP}', '2026-11-02T13:00:00.000Z', 'committed', 'headers', 8, 'beef123', NULL, NULL,
   NULL),
  (6, '${SHOP}', '2026-11-02T11:30:00.000Z', 'dropped', 'bench', 7, NULL, NULL, 'superseded',
   NULL),
  (7, '${SHOP}', '2026-11-02T12:00:00.000Z', 'promoted', 'headers', 8, NULL, NULL,
   'research to implement', NULL),
  (8, '${SHOP}', '2026-11-03T17:10:00.000Z', 'triaged', 'cache-impl-check', 4, NULL, NULL, NULL,
   '{"fix":2,"later":1}'),
  (9, '${SHOP}', '2026-11-03T15:00:00.000Z', 'briefed', 'purge', 6, NULL, NULL, NULL, NULL),
  (10, '${SHOP_FORK}', '2026-11-02T09:00:00.000Z', 'session.forked', NULL, NULL, NULL, NULL,
   NULL, NULL),
  (11, '${BLOG}', '2026-10-21T08:00:00.000Z', 'applied', 'rss', 11, NULL, NULL, NULL, NULL),
  (12, '${SHOP}', '2026-11-03T18:00:00.000Z', 'session.ended', NULL, NULL, NULL, NULL, NULL,
   NULL);

INSERT INTO notes (id, kind, text, session, agent, similar_notes, created_at, dropped_at,
  dropped_reason, dropped_session, replaced_by, workspace, number) VALUES
  (1, 'learning', 'The catalog query scans products without the category index', '${SHOP}',
   'cache-why', NULL, '2026-11-02T08:36:00.000Z', NULL, NULL, NULL, NULL, 'shop', 1),
  (2, 'decision', 'Redis for the catalog cache, invalidated on product update', '${SHOP}', NULL,
   '[1]', '2026-11-02T09:45:00.000Z', NULL, NULL, NULL, NULL, 'shop', 2),
  (3, 'dead_end', 'An in-memory LRU: three pods disagree on the catalog', '${SHOP}', 'bench',
   NULL, '2026-11-02T11:20:00.000Z', NULL, NULL, NULL, NULL, 'shop', 3),
  (5, 'decision', 'TTL 5 min everywhere', '${SHOP}', NULL, NULL, '2026-11-02T09:50:00.000Z',
   '2026-11-03T14:05:00.000Z', 'TTL now per route', '${SHOP}', NULL, 'shop', 5),
  (4, 'decision', 'TTL per route, picked by ttl', '${SHOP}', 'ttl', NULL,
   '2026-11-03T14:05:00.000Z', NULL, NULL, NULL, NULL, 'shop', 4),
  (6, 'learning', 'The feed reader caches 304s for a day', '${BLOG}', 'rss', NULL,
   '2026-10-20T09:00:00.000Z', NULL, NULL, NULL, NULL, 'blog', 1),
  (7, 'learning', 'Session-less note kept by the workspace', NULL, NULL, NULL,
   '2026-10-01T09:00:00.000Z', NULL, NULL, NULL, NULL, 'shop', 6);
UPDATE notes SET replaced_by = 4 WHERE id = 5;

INSERT INTO note_repos (note, repo) VALUES (1, 'api'), (2, 'api'), (3, 'api'), (6, 'site');

INSERT INTO note_citations (id, note, session, agent, why, at) VALUES
  (1, 1, '${SHOP}', 'cache', 'Indexed the category before caching', '2026-11-02T09:00:00.000Z'),
  (2, 2, '${SHOP}', 'cache-impl', 'Used Redis', '2026-11-03T11:00:00.000Z'),
  (3, 6, '${BLOG}', NULL, 'Kept the 304 handling', '2026-10-21T08:00:00.000Z');

INSERT INTO reference_docs (id, session, scope, path, title, added_at, removed_at) VALUES
  (1, '${SHOP}', 'session', '/run/shop/docs/spec.md', 'Cache spec', '2026-11-02T08:01:00.000Z',
   NULL),
  (2, '${SHOP}', 'agent', '/run/shop/docs/redis.md', 'Redis notes', '2026-11-02T10:04:00.000Z',
   NULL),
  (3, '${SHOP}', 'session', '/run/shop/docs/old.md', NULL, '2026-11-02T08:02:00.000Z',
   '2026-11-02T08:30:00.000Z');

INSERT INTO search_sources (key, session, path, offset, size, mtime, indexed, partial) VALUES
  ('transcript:${SHOP}', '${SHOP}', '/claude/projects/shop/${SHOP}.jsonl', 18000, 18000,
   1762200000.5, 42, 0);
INSERT INTO search_docs (source, key, session, agent_id, title, body, at) VALUES
  ('transcript', '${SHOP}:1', '${SHOP}', NULL, 'Cache the catalog',
   'We could cache the catalog in Redis', '2026-11-02T08:03:00.000Z');
`;

const sqlValue = (value: unknown): string => {
  if (value === null) return 'NULL';
  if (typeof value === 'number' || typeof value === 'bigint') return String(value);
  if (typeof value === 'string') return `'${value.replaceAll("'", "''")}'`;
  throw new Error(`Unexpected value in the fixture: ${typeof value}`);
};

interface SchemaRow {
  type: string;
  name: string;
  sql: string | null;
}

// SQLite has no dump in node: schema, rows, the FTS index rebuilt from its content table, then
// the triggers, so replaying the rows does not fire them twice.
function dump(db: DatabaseSync): string {
  const schema = db
    .prepare('SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY rowid')
    .all() as unknown as SchemaRow[];
  const virtual = schema
    .filter((row) => row.sql!.startsWith('CREATE VIRTUAL TABLE'))
    .map((row) => row.name);
  const shadow = (name: string) => virtual.some((table) => name.startsWith(`${table}_`));
  const tables = schema.filter(
    (row) => row.type === 'table' && !shadow(row.name) && !virtual.includes(row.name),
  );
  const lines = [
    '-- Generated by packages/carnet/scripts/make-v19-fixture.ts. Do not edit.',
    'PRAGMA foreign_keys = OFF;',
    'BEGIN;',
  ];
  for (const row of schema) {
    if (row.type === 'trigger' || (row.type === 'table' && shadow(row.name))) continue;
    lines.push(`${row.sql!};`);
  }
  for (const table of tables) {
    for (const record of db.prepare(`SELECT * FROM "${table.name}" ORDER BY rowid`).all()) {
      const columns = Object.keys(record).map((column) => `"${column}"`);
      lines.push(
        `INSERT INTO "${table.name}" (${columns.join(', ')}) VALUES (${Object.values(record)
          .map(sqlValue)
          .join(', ')});`,
      );
    }
  }
  for (const table of virtual) lines.push(`INSERT INTO ${table} (${table}) VALUES ('rebuild');`);
  for (const row of schema) if (row.type === 'trigger') lines.push(`${row.sql!};`);
  const version = (db.prepare('PRAGMA user_version').get() as { user_version: number })
    .user_version;
  lines.push(`PRAGMA user_version = ${version};`, 'COMMIT;', '');
  return lines.join('\n');
}

const db = new DatabaseSync(':memory:');
db.exec('PRAGMA foreign_keys = ON');
migrate(db, 19);
db.exec(POPULATE);
if (db.prepare('PRAGMA foreign_key_check').all().length) {
  throw new Error('The fixture breaks foreign keys');
}
writeFileSync(FIXTURE, dump(db));
console.log(`wrote ${FIXTURE}`);
