import { expect, test } from 'vite-plus/test';
import {
  editMessage,
  enqueueMessage,
  listJobs,
  listReplyLines,
  addReplyLine,
  mergeSessions,
  openJob,
  migrate,
  moveMessage,
  queuedMessages,
  requeueFirst,
  getQueuedMessage,
  schemaVersion,
} from '../src/index.ts';
import { addSession, databaseAt, testContext } from './jobs-helpers.ts';

const image = { mediaType: 'image/png' as const, data: 'aGk=' };

test('v44 adds an empty queue beside the sessions already stored', () => {
  const db = databaseAt(43);
  addSession(db, 's1');
  migrate(db, 44);
  expect(schemaVersion(db)).toBe(44);
  expect(queuedMessages(testContext(db), 's1')).toEqual([]);
  expect(db.prepare('SELECT id FROM sessions').all()).toEqual([{ id: 's1' }]);
});

test('the queue keeps its order, and a message that left it never comes back', () => {
  const db = databaseAt();
  addSession(db, 's1');
  const ctx = testContext(db);
  for (const id of ['a', 'b', 'c']) {
    enqueueMessage(ctx, 's1', { id, kind: 'message', text: id, images: [image] });
  }
  const order = () => queuedMessages(ctx, 's1').map((message) => message.id);

  expect(moveMessage(ctx, 'b', 'forced')).toBe(true);
  expect(editMessage(ctx, 'b', 'late')).toBe(false);
  expect(editMessage(ctx, 'a', 'A')).toBe(true);
  expect(getQueuedMessage(ctx, 'a')).toMatchObject({ text: 'A', images: [image] });
  expect(editMessage(ctx, 'a', 'A', [])).toBe(true);
  expect(getQueuedMessage(ctx, 'a')?.images).toBeNull();

  expect(requeueFirst(ctx, 'b')).toBe(true);
  expect(order()).toEqual(['b', 'a', 'c']);
  expect(getQueuedMessage(ctx, 'b')).toMatchObject({ state: 'queued', images: [image] });

  expect(moveMessage(ctx, 'b', 'read')).toBe(true);
  expect(moveMessage(ctx, 'c', 'withdrawn')).toBe(true);
  expect(order()).toEqual(['a']);
  expect(getQueuedMessage(ctx, 'b')?.images).toBeNull();
  expect(getQueuedMessage(ctx, 'c')?.images).toBeNull();
  expect(moveMessage(ctx, 'b', 'queued')).toBe(false);
  expect(requeueFirst(ctx, 'b')).toBe(false);
});

test('a session merge moves the queue after the one there, the jobs and the replies', () => {
  const db = databaseAt();
  addSession(db, 's1');
  addSession(db, 's2');
  const ctx = testContext(db);
  for (const [session, id] of [
    ['s1', 'a'],
    ['s2', 'b'],
    ['s2', 'c'],
    ['s1', 'd'],
  ] as const) {
    enqueueMessage(ctx, session, { id, kind: 'message', text: id });
  }
  openJob(ctx, 's1', 'Cache the cart');
  addReplyLine(ctx, 's1', { to: { type: 'session', name: null }, text: 'x' });
  mergeSessions(ctx, 's1', 's2');
  expect(queuedMessages(ctx, 's2').map((message) => message.id)).toEqual(['b', 'c', 'a', 'd']);
  expect(listJobs(ctx, 's2')).toHaveLength(1);
  expect(listReplyLines(ctx, 's2')).toHaveLength(1);
});
