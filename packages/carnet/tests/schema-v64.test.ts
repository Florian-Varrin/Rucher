import { expect, test } from 'vite-plus/test';
import { listTokenLimits, migrate, putTokenLimit, schemaVersion } from '../src/index.ts';
import { addSession, databaseAt, testContext } from './jobs-helpers.ts';

test('v64 keeps a v63 database and records token limits, one per harness and models', () => {
  const db = databaseAt(63);
  addSession(db, 's1');
  const ctx = testContext(db);
  const session = () => ({ ...db.prepare('SELECT * FROM sessions').get() });
  const before = session();

  migrate(db, 64);

  expect(schemaVersion(db)).toBe(64);
  expect(session()).toEqual(before);
  expect(listTokenLimits(ctx)).toEqual([]);
  const input = { harness: 'claude-code', models: [], until: null };
  putTokenLimit(ctx, input, undefined);
  putTokenLimit(ctx, { ...input, until: '2027-03-02T12:00:00.000Z' }, undefined);
  putTokenLimit(ctx, { ...input, models: ['opus'] }, undefined);
  expect(listTokenLimits(ctx).map(({ models, until }) => [models, until])).toEqual([
    [[], '2027-03-02T12:00:00.000Z'],
    [['opus'], null],
  ]);
});
