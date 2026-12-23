import { expect, test } from 'vite-plus/test';
import { memoryTransportPair } from '@rucher/protocol';
import { serveMock } from '../src/mock/server.ts';
import type { Platform } from '../src/platform/index.ts';
import { createDesk } from '../src/desk/store.ts';
import { permissionAnswers } from '../src/desk/permission.ts';

test("the main's question is answered by index, multi-select as a list, free text first", () => {
  const asked = [
    { text: 'Store?', header: 'Store', options: [{ label: 'Redis' }], multiSelect: false },
    {
      text: 'Which caches?',
      header: 'Caches',
      options: [{ label: 'A' }, { label: 'B' }],
      multiSelect: true,
    },
  ];
  expect(permissionAnswers(asked, { 0: ['Redis'] }, {})).toBeNull();
  expect(permissionAnswers(asked, { 0: ['Redis'], 1: ['A', 'B'] }, {})).toEqual({
    0: 'Redis',
    1: ['A', 'B'],
  });
  expect(permissionAnswers(asked, { 0: ['Redis'] }, { 1: ' only sessions ' })).toEqual({
    0: 'Redis',
    1: 'only sessions',
  });
});

function mockPlatform(): Platform {
  return {
    id: 'web',
    connect() {
      const [client, server] = memoryTransportPair();
      serveMock(server, undefined, 1);
      return Promise.resolve(client);
    },
    startServer: () => Promise.resolve(),
    notify: () => {},
    editText: () => Promise.resolve(null),
  };
}

test('the mock plays the cards: questions answered, findings triaged, a permission per agent', async () => {
  const desk = createDesk(mockPlatform());
  await desk.start();
  const view = () => desk.state.snapshot!.workspaces[0]!.sessions[0]!;
  expect(
    desk.state.snapshot!.runners.map((runner) => [
      runner.agent,
      runner.permissions.map((item) => item.id),
    ]),
  ).toEqual([
    [null, ['perm-3', 'perm-ask']],
    ['redis-client', []],
    ['redis-impl', ['perm-impl']],
  ]);

  const session = view().id;
  const target = { session, agent: 'redis-plan' };
  const answered = await desk.request('questions.answer', {
    ...target,
    answers: [
      { n: 1, answer: 'ioredis' },
      { n: 2, answer: '300 seconds' },
    ],
  });
  expect(answered.status).toBe('review');

  const review = { session, agent: 'redis-review' };
  await desk.request('findings.decide', {
    ...review,
    decisions: [
      { n: 1, decision: 'fix' },
      { n: 2, decision: 'fix' },
    ],
  });
  const closed = await desk.request('findings.decide', {
    ...review,
    decisions: [
      { n: 1, decision: 'sent' },
      { n: 2, decision: 'fixed' },
    ],
  });
  expect([closed.outcome, closed.sent]).toEqual(['closed', [1]]);
  for (
    let attempt = 0;
    attempt < 100 && view().agents.some((a) => a.name === 'redis-review');
    attempt++
  ) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  expect(view().agents.map((item) => item.name)).not.toContain('redis-review');
});
