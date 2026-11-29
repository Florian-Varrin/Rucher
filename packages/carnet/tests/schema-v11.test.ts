import { DatabaseSync } from 'node:sqlite';
import { expect, test } from 'vite-plus/test';
import { MEMORY_DB, migrate, migrations, schemaVersion } from '../src/index.ts';

const AT = '2026-11-01T00:00:00.000Z';

function v10Database(): DatabaseSync {
  const db = new DatabaseSync(MEMORY_DB);
  db.exec('PRAGMA foreign_keys = ON');
  for (const migration of migrations.slice(0, 10)) db.exec(migration);
  db.exec('PRAGMA user_version = 10');
  const session = db.prepare(
    `INSERT INTO sessions (id, workspace, name, kind, status, cwd, created_at, last_active_at)
     VALUES (?, ?, ?, ?, 'idle', '/home', ?, ?)`,
  );
  session.run('shop-1', 'shop', 'auth', 'active', AT, AT);
  session.run('loose-1', null, null, 'temp', AT, AT);
  const agent = db.prepare(
    `INSERT INTO agents (session, name, task, status, report_path, worktree, started_at, updated_at)
     VALUES ('shop-1', ?, 't', ?, ?, ?, ?, ?)`,
  );
  agent.run('banner', 'apply', '/r/banner.md', null, AT, AT);
  agent.run('tested', 'commit', null, null, AT, AT);
  agent.run('built', 'closed', null, '/wt/built', AT, AT);
  agent.run('plan', 'answer', null, null, AT, AT);
  agent.run('old', 'closed', null, null, AT, AT);
  const event = db.prepare(
    'INSERT INTO events (session, at, type, agent, link) VALUES (?, ?, ?, ?, ?)',
  );
  event.run('shop-1', AT, 'started', 'banner', null);
  event.run('shop-1', AT, 'finished', 'banner', '/r/banner.md');
  event.run('loose-1', AT, 'session.started', null, null);
  db.prepare('INSERT INTO session_repos (session, repo, injected_at) VALUES (?, ?, ?)').run(
    'loose-1',
    'api',
    AT,
  );
  db.prepare(
    "INSERT INTO table_items (session, text, main_working, updated_at) VALUES ('shop-1', 'banner applying', 1, ?)",
  ).run(AT);
  return db;
}

function tableSql(db: DatabaseSync, name: string): string {
  return (db.prepare('SELECT sql FROM sqlite_schema WHERE name = ?').get(name) as { sql: string })
    .sql;
}

test('v11 keeps agents and events, adds kinds and questions, and deletes empty sessions without a workspace', () => {
  const db = v10Database();
  migrate(db);

  expect(schemaVersion(db)).toBe(migrations.length);
  expect(db.prepare('SELECT id, workspace FROM sessions').all()).toEqual([
    { id: 'shop-1', workspace: 'shop' },
  ]);
  expect(db.prepare("SELECT COUNT(*) AS n FROM events WHERE session = 'loose-1'").get()).toEqual({
    n: 0,
  });
  expect(db.prepare('SELECT COUNT(*) AS n FROM session_repos').get()).toEqual({ n: 0 });
  expect(
    db.prepare('SELECT name, kind, promoted_from, target FROM agents ORDER BY name').all(),
  ).toEqual([
    { name: 'banner', kind: 'implement', promoted_from: null, target: null },
    { name: 'built', kind: 'implement', promoted_from: null, target: null },
    { name: 'old', kind: 'analyze', promoted_from: null, target: null },
    { name: 'plan', kind: 'analyze', promoted_from: null, target: null },
    { name: 'tested', kind: 'implement', promoted_from: null, target: null },
  ]);
  expect(db.prepare('SELECT id, type, link FROM events ORDER BY id').all()).toEqual([
    { id: 1, type: 'started', link: null },
    { id: 2, type: 'finished', link: '/r/banner.md' },
  ]);
  expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);

  expect(tableSql(db, 'sessions')).toMatch(/workspace TEXT NOT NULL/);
  expect(db.prepare('SELECT turn, turn_started_at FROM sessions').get()).toEqual({
    turn: null,
    turn_started_at: null,
  });
  expect(() => db.prepare("UPDATE sessions SET turn = 'idle'").run()).toThrow(/CHECK/);
  expect(db.prepare('SELECT * FROM table_items').all()).toEqual([
    { session: 'shop-1', text: 'banner applying', status: null, updated_at: AT },
  ]);
  expect(db.prepare("SELECT name FROM sqlite_schema WHERE name = 'sessions_free_name'").get()).toBe(
    undefined,
  );
  expect(() =>
    db
      .prepare("INSERT INTO sessions (id, created_at, last_active_at) VALUES ('none', 'x', 'x')")
      .run(),
  ).toThrow(/NOT NULL/);

  for (const type of ['injected', 'promoted', 'triaged']) {
    db.prepare(
      "INSERT INTO events (session, at, type, agent) VALUES ('shop-1', ?, ?, 'banner')",
    ).run(AT, type);
  }
  expect(() => db.prepare("UPDATE agents SET kind = 'design' WHERE name = 'banner'").run()).toThrow(
    /CHECK/,
  );
});

test('v11 review findings follow their agent and check severity and decision', () => {
  const db = v10Database();
  migrate(db);
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(`INSERT INTO agents (session, name, kind, target, task, status, started_at, updated_at)
    VALUES ('shop-1', 'banner-rv', 'review', 'banner', 't', 'review', 'x', 'x')`);
  const finding = db.prepare(
    `INSERT INTO review_findings (session, agent, n, severity, location, text, fix, decision)
     VALUES ('shop-1', 'banner-rv', ?, ?, 'a.ts:3', 'Bug', 'Fix it', ?)`,
  );
  finding.run(1, 'blocking', null);
  finding.run(2, 'suggestion', 'ignored');
  expect(() => finding.run(3, 'minor', null)).toThrow(/CHECK/);
  expect(() => finding.run(4, 'to_fix', 'later')).toThrow(/CHECK/);
  db.exec("DELETE FROM agents WHERE name = 'banner-rv'");
  expect(db.prepare('SELECT COUNT(*) AS n FROM review_findings').get()).toEqual({ n: 0 });
});

test('v11 questions follow their agent', () => {
  const db = v10Database();
  migrate(db);
  db.exec('PRAGMA foreign_keys = ON');
  db.prepare(
    `INSERT INTO agent_questions (session, agent, n, text, recommendation, alternatives)
     VALUES ('shop-1', 'banner', 1, 'Where?', 'top', '["bottom"]')`,
  ).run();
  expect(() =>
    db
      .prepare(
        `INSERT INTO agent_questions (session, agent, n, text, recommendation)
         VALUES ('shop-1', 'ghost', 1, 'Where?', 'top')`,
      )
      .run(),
  ).toThrow(/FOREIGN KEY/);
  db.exec(`INSERT INTO sessions (id, workspace, created_at, last_active_at)
    VALUES ('shop-2', 'shop', 'x', 'x')`);
  db.exec("UPDATE agents SET session = 'shop-2' WHERE name = 'banner'");
  expect(db.prepare('SELECT session FROM agent_questions').get()).toEqual({ session: 'shop-2' });
  db.exec("DELETE FROM agents WHERE name = 'banner'");
  expect(db.prepare('SELECT COUNT(*) AS n FROM agent_questions').get()).toEqual({ n: 0 });
});

test('v11 stops on a session without a workspace that holds work, and leaves v10 intact', () => {
  const db = v10Database();
  db.exec(`INSERT INTO sessions (id, workspace, name, kind, status, created_at, last_active_at)
    VALUES ('loose-2', NULL, 'keep', 'active', 'idle', 'x', 'x')`);
  db.prepare(
    `INSERT INTO agents (session, name, task, status, started_at, updated_at)
     VALUES ('loose-2', 'work', 'work', 'review', 'x', 'x')`,
  ).run();

  expect(() => migrate(db)).toThrow(/keep.*UPDATE sessions SET workspace/s);
  expect(schemaVersion(db)).toBe(10);
  expect(db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE workspace IS NULL').get()).toEqual({
    n: 2,
  });

  db.exec("UPDATE sessions SET workspace = 'shop' WHERE id = 'loose-2'");
  migrate(db);
  expect(schemaVersion(db)).toBe(migrations.length);
  expect(db.prepare("SELECT kind FROM agents WHERE name = 'work'").get()).toEqual({
    kind: 'analyze',
  });
});
