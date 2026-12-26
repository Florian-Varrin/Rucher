import { expect, test } from 'vite-plus/test';
import {
  addAgentLines,
  addLaunchRequest,
  addReplyLine,
  deliverMainContext,
  enqueueMainContext,
  linkContext,
  listAgentLines,
  listMainContext,
  listReplyLines,
  migrate,
  purgeReplyLines,
  putOffLaunchProposal,
  restoreMainContext,
  schemaVersion,
  setMainContextText,
  updateReplyLine,
} from '../src/index.ts';
import { addAgent, addSession, AT, databaseAt, testContext } from './jobs-helpers.ts';

test('v45 keeps the lines, context rows and proposals already stored', () => {
  const db = databaseAt(44);
  addSession(db, 's1');
  db.prepare(
    "INSERT INTO agent_lines (id, session, agent, at, text) VALUES ('l1', 's1', 'cart', ?, 'x')",
  ).run(AT);
  db.prepare(
    `INSERT INTO main_context (session, kind, data, created_at) VALUES ('s1', 'agent.closed', '{}', ?)`,
  ).run(AT);
  db.prepare(
    `INSERT INTO launch_proposals (session, status, request, created_at, updated_at)
     VALUES ('s1', 'requested', '{}', ?, ?)`,
  ).run(AT, AT);

  migrate(db, 45);

  expect(schemaVersion(db)).toBe(45);
  const ctx = testContext(db);
  expect(db.prepare('SELECT id, text, job FROM agent_lines').all()).toEqual([
    { id: 'l1', text: 'x', job: null },
  ]);
  expect(listMainContext(ctx, 's1')).toMatchObject([{ line: null, text: null }]);
  expect(db.prepare('SELECT later_at FROM launch_proposals').all()).toEqual([{ later_at: null }]);
  expect(listReplyLines(ctx, 's1')).toEqual([]);
});

test('every kept reply line is listed when no limit is given', () => {
  const db = databaseAt();
  addSession(db, 's1');
  const ctx = testContext(db);
  for (let n = 0; n < 201; n++) {
    addReplyLine(ctx, 's1', { to: { type: 'session', name: null }, text: `r${n}` });
  }
  expect(listReplyLines(ctx, 's1')).toHaveLength(201);
  expect(listReplyLines(ctx, 's1', 200)).toHaveLength(200);
});

test('a reply line is updated in place and kept seven days', () => {
  const db = databaseAt();
  addSession(db, 's1');
  const clock = { at: AT };
  const ctx = testContext(db, clock);
  const agentId = addAgent(db, 's1', 'cart');
  const line = addReplyLine(ctx, 's1', {
    item: 'question:1:1',
    agentId,
    to: { type: 'agent', name: 'cart' },
    text: 'ioredis → cart',
  });
  expect(line).toMatchObject({ state: 'sent', sent: null, job: null });
  expect(updateReplyLine(ctx, line.id, { state: 'done' })).toMatchObject({
    id: line.id,
    text: 'ioredis → cart',
    state: 'done',
  });
  expect(updateReplyLine(ctx, 'gone', { state: 'done' })).toBeUndefined();

  clock.at = '2026-12-28T00:00:00.000Z';
  expect(purgeReplyLines(ctx)).toBe(0);
  clock.at = '2026-12-30T00:00:00.000Z';
  expect(purgeReplyLines(ctx)).toBe(1);
});

test('a pending row joins the newest line of its agent, and keeps what was read', () => {
  const db = databaseAt();
  addSession(db, 's1');
  const ctx = testContext(db);
  const agentId = addAgent(db, 's1', 'cart');
  const ids = () => listAgentLines(ctx, 's1').map((line) => line.id);
  const row = enqueueMainContext(ctx, 's1', { kind: 'agent.closed', agentId });
  const linked = enqueueMainContext(ctx, 's1', { kind: 'agent.closed', agentId, line: 'r1' });
  enqueueMainContext(ctx, 's1', { kind: 'agent.closed' });
  expect(linkContext(ctx, 's1', ids(), AT)).toBe(0);
  const [, newest] = addAgentLines(ctx, 's1', AT, [
    { agent: 'cart', text: 'started' },
    { agent: 'cart', text: 'handed in', job: 3 },
    { agent: 'login', text: 'started' },
  ]);
  expect(newest?.job).toBe(3);
  // Lines told from later changes than the row are not about it.
  expect(linkContext(ctx, 's1', ids(), '2027-01-01T00:00:00.000Z')).toBe(0);
  expect(linkContext(ctx, 's1', ids(), AT)).toBe(1);

  deliverMainContext(ctx, 's1', 'message');
  setMainContextText(ctx, 's1', row.id, 'cart was closed');
  const lines = () =>
    listMainContext(ctx, 's1')
      .reverse()
      .map((item) => [item.line, item.text]);
  expect(lines()).toEqual([
    [newest?.id, 'cart was closed'],
    ['r1', null],
    [null, null],
  ]);
  restoreMainContext(ctx, 's1', [row.id, linked.id]);
  expect(lines()[0]).toEqual([newest?.id, null]);
});

test('a proposal is put off', () => {
  const db = databaseAt();
  addSession(db, 's1');
  const ctx = testContext(db);
  const { id } = addLaunchRequest(ctx, 's1', { instruction: 'Cache the cart' });
  expect(putOffLaunchProposal(ctx, 's1', id).laterAt).toBe(AT);
});

test('a reused name never takes the lines of the other agent', () => {
  const db = databaseAt();
  addSession(db, 's1');
  const ctx = testContext(db);
  const started = (id: number, at: string) =>
    db.prepare('UPDATE agents SET started_at = ? WHERE id = ?').run(at, id);
  const first = addAgent(db, 's1', 'cart', { status: 'closed' });
  started(first, '2026-12-22T10:00:00.000Z');
  const [old] = addAgentLines(ctx, 's1', '2026-12-22T10:05:00.000Z', [
    { agent: 'cart', text: 'closed' },
  ]);
  const second = addAgent(db, 's1', 'cart');
  started(second, '2026-12-22T11:00:00.000Z');
  enqueueMainContext(ctx, 's1', { kind: 'agent.closed', agentId: second });
  expect(linkContext(ctx, 's1', [old!.id], AT)).toBe(0);

  const [fresh] = addAgentLines(ctx, 's1', '2026-12-22T11:00:00.000Z', [
    { agent: 'cart', text: 'started' },
  ]);
  enqueueMainContext(ctx, 's1', { kind: 'agent.closed', agentId: first });
  expect(linkContext(ctx, 's1', [old!.id, fresh!.id], AT)).toBe(2);
  expect(listMainContext(ctx, 's1').map((item) => item.line)).toEqual([old?.id, fresh?.id]);
});
