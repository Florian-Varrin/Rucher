import { expect, test } from 'vite-plus/test';
import { doneBlockers, sessionCan, sessionHolder } from '../src/index.ts';

const base = {
  mode: 'server',
  attachedTo: null,
  status: 'idle',
  activity: 'idle',
  age: 'recent',
} as const;
const server = { kind: 'server' } as const;
const holder = { kind: 'interactive', pid: 1, pidStart: 'x', at: 'now' } as const;

test('a server session no process holds can resume, and a message reopens it', () => {
  expect(sessionCan(base, { compact: true })).toEqual({
    resume: true,
    takeOver: false,
    close: false,
    detach: false,
    archive: true,
    done: true,
    pin: true,
    unpin: false,
    hide: false,
    message: true,
    compact: false,
    rename: true,
  });
});

test('a pinned session offers Unpin, an archived one neither', () => {
  expect(sessionCan({ ...base, pinned: true }, { compact: false })).toMatchObject({
    pin: false,
    unpin: true,
    done: true,
  });
  expect(sessionCan({ ...base, age: 'archived' }, { compact: false })).toMatchObject({
    pin: false,
    unpin: false,
  });
});

test('the holder says where a session runs', () => {
  expect(sessionHolder({ attachedTo: server })).toBe('server');
  expect(sessionHolder({ attachedTo: holder })).toBe('terminal');
  expect(sessionHolder({ attachedTo: null })).toBe('none');
});

test('a session the server holds takes messages and closes; compact follows the harness', () => {
  const held = { ...base, attachedTo: server, status: 'running', activity: 'running' } as const;
  expect(sessionCan(held, { compact: true })).toMatchObject({
    resume: false,
    close: true,
    archive: false,
    message: true,
    compact: true,
    rename: true,
  });
  expect(sessionCan(held, { compact: false }).compact).toBe(false);
});

test('a detached terminal session can be taken over, a held one cannot', () => {
  const terminal = { ...base, mode: 'interactive' } as const;
  expect(sessionCan(terminal, { compact: true })).toMatchObject({
    takeOver: true,
    resume: false,
    message: false,
    rename: true,
  });
  const attached = sessionCan({ ...terminal, attachedTo: holder }, { compact: true });
  expect(attached).toMatchObject({ takeOver: false, rename: false, detach: true });
});

test('an archived session can do nothing', () => {
  const archived = { ...base, age: 'archived' } as const;
  expect(Object.values(sessionCan(archived, { compact: true }))).not.toContain(true);
  expect(
    Object.values(sessionCan({ ...archived, mode: 'interactive' }, { compact: true })),
  ).not.toContain(true);
});

test('a detached session archives even with an agent waiting in it, a held one only when idle', () => {
  const detachedWaiting = { ...base, activity: 'waiting' } as const;
  expect(sessionCan(detachedWaiting, { compact: false }).archive).toBe(true);
  const heldWaiting = {
    ...base,
    attachedTo: server,
    status: 'running',
    activity: 'waiting',
  } as const;
  expect(sessionCan(heldWaiting, { compact: false }).archive).toBe(false);
  expect(sessionCan({ ...heldWaiting, activity: 'idle' }, { compact: false }).archive).toBe(true);
});

type View = Parameters<typeof doneBlockers>[0];
let ids = 0;
const agent = (name: string, status: 'running' | 'answer' = 'running') =>
  ({ id: ++ids, name, status }) as View['agents'][number];
const view = (patch: Partial<View> = {}): View => ({
  mode: 'server',
  turn: null,
  waiting: [],
  agents: [],
  ...patch,
});
const blocked = (
  activity: 'running' | 'waiting',
  patch: Partial<View> = {},
  asked: { agent: string | null }[] = [],
  inTurn?: (id: number) => boolean,
) => {
  const blockers = doneBlockers(view(patch), asked, inTurn);
  const can = sessionCan({ ...base, activity }, { compact: false }, blockers);
  expect(can.done).toBe(false);
  return can.doneBlocked;
};

test('a recent session that is not idle says why it cannot be done', () => {
  expect(blocked('running')).toBe('the session is working');
  const one = agent('look');
  expect(blocked('running', { agents: [one] })).toBe('1 agent is working');
  const two = [one, agent('fix')];
  expect(blocked('running', { agents: two })).toBe('2 agents are working');
  const asks = agent('ask', 'answer');
  expect(blocked('waiting', { waiting: [asks], agents: [asks, one] })).toBe(
    '1 agent is waiting on you',
  );
  // A permission of a running agent, listed once even when the agent also waits.
  expect(
    blocked('waiting', { waiting: [asks], agents: two }, [{ agent: 'look' }, { agent: 'ask' }]),
  ).toBe('2 agents are waiting on you');
  expect(blocked('waiting', {}, [{ agent: null }])).toBe('the session is waiting on you');
});

test('a server session counts only the agents in a turn as working', () => {
  const [busy, held, other] = [agent('busy'), agent('held'), agent('other')];
  const inTurn = (id: number) => id === busy.id;
  expect(blocked('running', { agents: [busy, held] }, [], inTurn)).toBe('1 agent is working');
  // A fork deferred until the main's turn ends.
  expect(blocked('running', { turn: 'working', agents: [held] }, [], inTurn)).toBe(
    'the session is working',
  );
  expect(blocked('running', { agents: [held] }, [], inTurn)).toBe('1 agent has not finished');
  expect(blocked('running', { agents: [held, other] }, [], inTurn)).toBe(
    '2 agents have not finished',
  );
  expect(blocked('running', { mode: 'interactive', agents: [held] }, [], inTurn)).toBe(
    '1 agent is working',
  );
});

test.each(['server', 'interactive'] as const)(
  'a stopped agent is not said to work in a %s session',
  (mode) => {
    const gone = {
      ...agent('gone'),
      stopped: { cause: 'machine shut down', since: '2026-12-25T10:00:00.000Z' },
    };
    const inTurn = () => true;
    expect(blocked('running', { mode, agents: [gone, agent('look')] }, [], inTurn)).toBe(
      '1 agent is working',
    );
    expect(blocked('running', { mode, agents: [gone] }, [], inTurn)).toBe(
      '1 agent has not finished',
    );
  },
);

test('an idle, past or archived session has no reason', () => {
  for (const session of [
    base,
    { ...base, age: 'past' },
    { ...base, activity: 'running', age: 'archived' },
  ] as const) {
    expect(sessionCan(session, { compact: false })).not.toHaveProperty('doneBlocked');
  }
});
