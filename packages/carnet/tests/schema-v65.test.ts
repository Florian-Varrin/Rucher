import { expect, test } from 'vite-plus/test';
import {
  chooseTokenLimit,
  closeTokenHolds,
  holdForTokens,
  listTokenHolds,
  listTokenLimits,
  migrate,
  putTokenLimit,
  reopenTokenHolds,
  schemaVersion,
} from '../src/index.ts';
import { databaseAt, testContext } from './jobs-helpers.ts';

test('v65 keeps the limits of a v64 database and records what each one holds', () => {
  const db = databaseAt(64);
  const ctx = testContext(db);
  const input = { harness: 'claude-code', models: [], until: null };
  const limit = putTokenLimit(ctx, input, undefined);

  migrate(db, 65);

  expect(schemaVersion(db)).toBe(65);
  expect(listTokenLimits(ctx)).toEqual([limit]);
  holdForTokens(ctx, { subject: 'agent:1', session: 's1', limit: limit.id });
  holdForTokens(ctx, { subject: 'session:s1', session: 's1', limit: limit.id });
  chooseTokenLimit(ctx, limit.id, 'nothing');
  const opus = putTokenLimit(ctx, { ...input, models: ['opus'] }, undefined);
  holdForTokens(ctx, { subject: 'agent:1', session: 's1', limit: opus.id });
  holdForTokens(ctx, { subject: 'agent:2', session: 's1', limit: opus.id });
  chooseTokenLimit(ctx, opus.id, 'wait');
  // Another limit of the same kind takes over only what was not left with Do nothing.
  const next = putTokenLimit(ctx, { ...input, models: ['opus'] }, undefined);
  expect(next.id).not.toBe(opus.id);
  expect(listTokenHolds(ctx)).toEqual([
    { subject: 'agent:1', session: 's1', limit: limit.id, choice: 'nothing', closed: false },
    { subject: 'session:s1', session: 's1', limit: limit.id, choice: 'nothing', closed: false },
    { subject: 'agent:2', session: 's1', limit: next.id, choice: null, closed: false },
  ]);

  closeTokenHolds(ctx, 's1');
  expect(listTokenHolds(ctx).map(({ subject, closed }) => [subject, closed])).toEqual([
    ['agent:1', true],
    ['agent:2', true],
  ]);
  reopenTokenHolds(ctx, 's1');
  expect(listTokenHolds(ctx).map(({ closed }) => closed)).toEqual([false, false]);
});
