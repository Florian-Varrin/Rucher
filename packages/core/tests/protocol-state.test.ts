import { ChangeSchema, StatusViewSchema } from '@rucher/protocol';
import { expect, test } from 'vite-plus/test';
import { enrichStatusView } from '../src/index.ts';
import { makeCarnet, SESSION } from './helpers.ts';

test("Carnet's status view and changes match the protocol's schemas", () => {
  const { carnet, root } = makeCarnet();
  carnet.sessions.ensure(SESSION, root);
  carnet.agents.start(SESSION, { name: 'cache', task: 't', kind: 'research' });
  carnet.table.set(SESSION, { text: 'cache layer: schema' });
  const view = carnet.status.view({ all: true });
  expect(view.sessions[0]?.interface).toBe('claude-code');
  const enriched = enrichStatusView(view, { compact: false });
  expect(view.sessions[0]?.waitingCount).toBe(0);
  expect(StatusViewSchema.safeParse(enriched).error).toBeUndefined();
  expect(enriched.sessions[0]).toMatchObject({ mode: 'interactive', title: expect.any(String) });
  expect(enriched.sessions[0]).toHaveProperty('runTag');
  expect(enriched.sessions[0]).toMatchObject({ attachable: [], proposals: [] });
  expect(
    enrichStatusView(
      {
        ...view,
        sessions: [
          {
            ...view.sessions[0]!,
            harness: 'claude-code',
            model: 'claude-opus-4-5-20251101',
            effort: 'high',
          },
        ],
      },
      { compact: false },
    ).sessions[0]?.runTag,
  ).toBe('cc·opus-4-5·high');
  const changes = carnet.changes.since(0);
  expect(changes.length).toBeGreaterThan(0);
  for (const change of changes) expect(ChangeSchema.safeParse(change).error).toBeUndefined();
});
