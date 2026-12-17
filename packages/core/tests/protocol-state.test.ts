import { ChangeSchema, StatusViewSchema } from '@rucher/protocol';
import { expect, test } from 'vite-plus/test';
import { makeCarnet, SESSION } from './helpers.ts';

test("Carnet's status view and changes match the protocol's schemas", () => {
  const { carnet, root } = makeCarnet();
  carnet.sessions.ensure(SESSION, root);
  carnet.agents.start(SESSION, { name: 'cache', task: 't', kind: 'research' });
  carnet.table.set(SESSION, { text: 'cache layer: schema' });
  const view = carnet.status.view({ all: true });
  expect(view.sessions[0]?.interface).toBe('claude-code');
  expect(StatusViewSchema.safeParse(view).error).toBeUndefined();
  const changes = carnet.changes.since(0);
  expect(changes.length).toBeGreaterThan(0);
  for (const change of changes) expect(ChangeSchema.safeParse(change).error).toBeUndefined();
});
