import { describe, expect, test } from 'vite-plus/test';
import type { PendingItem } from '@rucher/protocol';
import { AGENT_STEPS } from '../src/actions/agents.ts';
import type { Carnet } from '../src/carnet.ts';
import {
  decideGesture,
  type GestureRequest,
  passUpUndecided,
  STEP_ACTS,
  STEPS_WITHOUT_GESTURE,
} from '../src/gestures.ts';

const DEFAULT = { value: 'human', chosen: false };
const CHOSEN = { value: 'human', chosen: true };
const AUTO = { value: 'auto', chosen: true };
const ACTS = [
  'answer',
  'triage',
  'send_back',
  'launch',
  'promote',
  'apply',
  'commit',
  'close',
  'amend',
] as const;

const request = (over: Partial<GestureRequest>): GestureRequest => ({
  act: 'answer',
  maker: 'orchestrator',
  job: 1,
  setting: DEFAULT,
  owner: 'orchestrator',
  ...over,
});
const result = (over: Partial<GestureRequest>) => decideGesture(request(over)).result;

describe('who decides a gesture', () => {
  test.each(ACTS)('the user always runs %s', (act) => {
    expect(result({ act, maker: 'human', setting: CHOSEN })).toBe('run');
  });

  test('the approval of a job covers an answer for its approved steps only', () => {
    const covered = { act: 'answer', approvedStep: true } as const;
    for (const by of [{ maker: 'orchestrator' }, { maker: 'main', woken: true }] as const) {
      expect(result({ ...covered, ...by })).toBe('run');
      expect(result({ ...covered, ...by, setting: CHOSEN })).toBe('human');
      expect(result({ act: 'answer', ...by })).toBe('human');
      expect(result({ act: 'answer', ...by, setting: CHOSEN })).toBe('human');
      expect(result({ act: 'answer', ...by, setting: AUTO })).toBe('run');
    }
    expect(result({ act: 'answer', maker: 'main' })).toBe('run');
    expect(result({ act: 'answer', judging: true })).toBe('human');
    expect(result({ act: 'answer', judging: true, setting: AUTO })).toBe('owner');
  });

  test.each(['answer', 'send_back', 'triage', 'promote', 'close', 'amend', 'apply'] as const)(
    '%s that touches a question of the user waits for them, but in a turn they started',
    (act) => {
      const kept = { act, kept: 'theirs', approvedStep: true, permitted: true, setting: AUTO };
      expect(result({ ...kept, woken: true })).toBe('human');
      expect(result({ ...kept, maker: 'main', woken: true })).toBe('human');
      expect(result({ ...kept, woken: false })).toBe('run');
      expect(result({ ...kept, maker: 'main' })).toBe('run');
      expect(result({ ...kept, maker: 'human' })).toBe('run');
    },
  );

  test('an answer the user says is recorded, unless they chose to answer in the app', () => {
    for (const maker of ['main', 'orchestrator'] as const) {
      expect(result({ act: 'answer', maker, woken: false })).toBe('run');
      expect(result({ act: 'answer', maker, woken: false, setting: CHOSEN })).toBe('human');
    }
  });

  test.each(['triage', 'send_back'] as const)(
    'the approval of a job covers %s by default, not against a chosen setting',
    (act) => {
      expect(result({ act })).toBe('run');
      expect(result({ act, maker: 'main' })).toBe('run');
      expect(result({ act, setting: CHOSEN })).toBe('human');
      expect(result({ act, setting: AUTO })).toBe('run');
      expect(result({ act, job: null })).toBe('human');
    },
  );

  test('closing a loop’s clean reviewer is covered by the approval, as a send back', () => {
    expect(result({ act: 'close', loopDone: true })).toBe('run');
    expect(result({ act: 'close', loopDone: true, setting: CHOSEN })).toBe('human');
    expect(result({ act: 'close', loopDone: true, job: null })).toBe('human');
    expect(result({ act: 'launch', loopDone: true })).toBe('human');
  });

  test('the session closes what leaves nothing to decide, unless a chosen setting keeps it', () => {
    const over = { act: 'close', maker: 'main', woken: true, nothingLeft: true } as const;
    for (const job of [1, null]) {
      expect(result({ ...over, job })).toBe('run');
      expect(result({ ...over, job, setting: CHOSEN })).toBe('human');
    }
    expect(result({ ...over, maker: 'orchestrator' })).toBe('human');
    expect(result({ ...over, act: 'launch' })).toBe('human');
  });

  test.each(['apply', 'commit'] as const)('%s needs words or an auto setting', (act) => {
    for (const by of [{ maker: 'orchestrator' }, { maker: 'main', woken: true }] as const) {
      expect(result({ act, ...by })).toBe('human');
      expect(result({ act, ...by, words: 'apply it' })).toBe('run');
      expect(result({ act, ...by, setting: AUTO })).toBe('run');
    }
    expect(result({ act, maker: 'main' })).toBe('run');
  });

  test.each(['launch', 'promote', 'close', 'amend'] as const)(
    '%s runs for a session asked to, and follows the setting for an orchestrator',
    (act) => {
      expect(result({ act, maker: 'main' })).toBe('run');
      expect(result({ act })).toBe('human');
      expect(result({ act, setting: AUTO })).toBe('run');
    },
  );

  test.each(['apply', 'commit'] as const)(
    'the words kept on a job leave %s to its owner',
    (act) => {
      expect(result({ judging: true, act, handover: true })).toBe('owner');
      expect(result({ judging: true, act, handover: true, maker: 'main' })).toBe('owner');
      expect(result({ judging: true, act })).toBe('human');
      expect(result({ act, handover: true })).toBe('human');
    },
  );

  test('a gesture nobody made yet is the owner’s only when it could run it', () => {
    expect(result({ judging: true, approvedStep: true })).toBe('owner');
    expect(result({ judging: true, act: 'apply' })).toBe('human');
    expect(result({ judging: true, act: 'triage', setting: CHOSEN })).toBe('human');
    expect(result({ judging: true, act: 'launch', maker: 'main' })).toBe('human');
  });
});

test('every step of an agent is a gesture, or is listed as none', () => {
  expect([...Object.keys(STEP_ACTS), ...STEPS_WITHOUT_GESTURE].sort()).toEqual(
    [...AGENT_STEPS].sort(),
  );
});

test('only what the turn was given is passed up, by when its agent handed in', () => {
  const marked: string[] = [];
  const carnet = {
    agents: {
      list: () => [
        { name: 'read', doneAt: '2026-01-01T10:00' },
        { name: 'back', doneAt: '2026-01-01T12:00' },
      ],
    },
    passedUp: { mark: (_session: string, id: string) => marked.push(id) },
  } as unknown as Carnet;
  const item = (agent: string) =>
    ({
      id: agent,
      agent,
      at: '2026-01-01T13:00',
      expected: { who: 'owner', why: '' },
    }) as PendingItem;
  const given = new Map([
    ['read', '2026-01-01T11:00'],
    ['back', '2026-01-01T11:00'],
  ]);
  passUpUndecided(carnet, 's', [item('read'), item('back'), item('other')], given, 'orchestrator');
  expect(marked).toEqual(['read']);
});

test('a failure after what the turn read is not left by it', () => {
  const marked: string[] = [];
  const carnet = {
    agents: { list: () => [] },
    passedUp: { mark: (_session: string, id: string) => marked.push(id) },
  } as unknown as Carnet;
  const item = (agent: string, at: string) =>
    ({ id: agent, agent, at, type: 'failed', expected: { who: 'owner', why: '' } }) as PendingItem;
  const given = new Map([
    ['read', '2026-01-01T11:00'],
    ['again', '2026-01-01T11:00'],
  ]);
  const items = [item('read', '2026-01-01T10:00'), item('again', '2026-01-01T12:00')];
  passUpUndecided(carnet, 's', items, given, 'orchestrator');
  expect(marked).toEqual(['read']);
});

test('a commit is not left by a turn while the job has steps to finish', () => {
  const marked: string[] = [];
  const carnet = {
    agents: { list: () => [{ name: 'done', doneAt: '2026-01-01T10:00' }] },
    steps: {
      list: (job: number) => [{ status: 'applied' }, { status: job === 1 ? 'todo' : 'done' }],
    },
    applies: { ofAgent: () => [] },
    permissions: { list: () => [] },
    passedUp: { mark: (_session: string, id: string) => marked.push(id) },
  } as unknown as Carnet;
  const item = (id: string, job: number) =>
    ({
      id,
      agent: 'done',
      type: 'commit',
      job: { id: job, title: '' },
      expected: { who: 'owner', why: '' },
    }) as PendingItem;
  const given = new Map([['done', '2026-01-01T11:00']]);
  passUpUndecided(carnet, 's', [item('under-way', 1), item('over', 2)], given, 'orchestrator');
  expect(marked).toEqual(['over']);
});
