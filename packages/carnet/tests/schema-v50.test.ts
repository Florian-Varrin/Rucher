import { expect, test } from 'vite-plus/test';
import { listSpecFolders, migrate, addSpecFolder, schemaVersion } from '../src/index.ts';
import { addAgent, addSession, databaseAt, testContext } from './jobs-helpers.ts';

test('v50 adds the spec tables and leaves the rows there are', () => {
  const db = databaseAt(48);
  addSession(db, 's1');
  const agent = addAgent(db, 's1', 'cart');

  migrate(db, 50);

  expect(schemaVersion(db)).toBe(50);
  expect(db.prepare('SELECT id, name FROM agents').all()).toEqual([{ id: agent, name: 'cart' }]);
  const ctx = testContext(db);
  addSpecFolder(ctx, 's1', { path: '/shop/specs', indexFile: 'rucher-index.yaml', agentId: agent });
  expect(listSpecFolders(ctx, 's1', agent)).toHaveLength(1);
  db.prepare('DELETE FROM agents WHERE id = ?').run(agent);
  expect(listSpecFolders(ctx, 's1', agent)).toEqual([]);
});
