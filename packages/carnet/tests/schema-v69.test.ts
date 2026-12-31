import { expect, test } from 'vite-plus/test';
import { answerQuestions, listQuestions, migrate, schemaVersion } from '../src/index.ts';
import { databaseAt, testContext } from './jobs-helpers.ts';

test('v69 keeps the questions of a v68 database, its answers naming nobody', () => {
  const db = databaseAt(68);
  const ctx = testContext(db);
  db.exec(`
INSERT INTO sessions (id, name, status, created_at, last_active_at, mode, interface, workspace)
  VALUES ('s1', 'cart', 'idle', 'now', 'now', 'server', 'rucher', 'shop');
INSERT INTO agents (id, session, name, task, kind, kind_def, status, started_at, updated_at)
  VALUES (1, 's1', 'cache', 't', 'plan', '{}', 'answer', 'now', 'now');
INSERT INTO agent_questions (agent_id, n, text, recommendation, answer, answered_at)
  VALUES (1, 1, 'Where?', 'Redis', 'memory', 'then'), (1, 2, 'TTL?', '5 min', NULL, NULL);
`);

  migrate(db, 69);

  expect(schemaVersion(db)).toBe(69);
  expect(listQuestions(ctx, 's1', 'cache')).toMatchObject([
    { n: 1, answer: 'memory', answeredAt: 'then', answeredBy: null },
    { n: 2, answer: null, answeredAt: null, answeredBy: null },
  ]);
  answerQuestions(ctx, 's1', 'cache', [{ n: 2, answer: '1 min' }], 'orchestrator');
  expect(listQuestions(ctx, 's1', 'cache')).toMatchObject([
    { n: 1, answeredBy: null },
    { n: 2, answer: '1 min', answeredBy: 'orchestrator' },
  ]);
});
