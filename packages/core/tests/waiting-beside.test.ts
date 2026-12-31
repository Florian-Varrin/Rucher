import { expect, test } from 'vite-plus/test';
import {
  type Carnet,
  createWorkspace,
  openWorkspaceCarnet,
  pendingList,
  prepareServerNew,
  sessionCan,
} from '../src/index.ts';
import { moveLead } from '../src/orchestrator.ts';
import { noteTurnFailed } from '../src/turn-failure.ts';
import { resolvePlan } from '../src/plan-check.ts';
import { tempDirectory } from './helpers.ts';

const step = (id: string, title: string, deps: string[] = []) => ({
  id,
  title,
  kind: 'research',
  deps,
  brief: { goal: 'g', why: 'w', done: 'd' },
});

function served() {
  const root = tempDirectory('waiting-');
  const env: NodeJS.ProcessEnv = {
    RUCHER_HOME: `${root}/rucher`,
    CLAUDE_CONFIG_DIR: `${root}/claude`,
  };
  const carnet = openWorkspaceCarnet(createWorkspace('shop', { env, repos: [] }), { env });
  const { session } = prepareServerNew(carnet, {
    kind: 'active',
    name: 'cart',
    harness: 'claude-code',
    env,
  });
  const id = session.id;
  const attach = () => carnet.sessions.attach(id, { kind: 'server' });
  attach();
  return { carnet, id };
}

// A job whose two steps nobody said yes to.
function planned(carnet: Carnet, id: string): number {
  const block = `\`\`\`yaml\nsteps:\n  - ${JSON.stringify(step('s1', 'alpha'))}\n\`\`\`\n`;
  const job = carnet.jobs.open(id, 'Export').id;
  carnet.steps.setPlan(id, job, -job, resolvePlan(carnet, id, block).steps);
  return job;
}

const kinds: [string, string, (carnet: Carnet, id: string) => void][] = [
  [
    'a blocked step passed up',
    'step:',
    (carnet, id) => {
      const job = planned(carnet, id);
      carnet.steps.block(id, job, 's1', 'no repository');
      const [item] = pendingList(carnet, id, []).items;
      carnet.passedUp.mark(id, item!.id, { by: 'main', why: 'no repository to add' });
    },
  ],
  ['a wave to confirm', 'wave:', (carnet, id) => void planned(carnet, id)],
  [
    'a job stopped by hand',
    'job:',
    (carnet, id) => carnet.steps.hold(id, planned(carnet, id), true),
  ],
  [
    'a held gesture',
    'gesture:',
    (carnet, id) =>
      void carnet.events.log(id, {
        type: 'gesture_held',
        payload: {
          act: 'commit',
          tool: 'agent_commit',
          args: {},
          by: 'main',
          caller: null,
          job: null,
          agents: [],
          subjects: ['alpha'],
          why: 'not said',
          seen: [],
        },
      }),
  ],
  [
    'a failed turn',
    'agent:',
    (carnet, id) => {
      const agent = carnet.agents.start(id, { name: 'alpha', task: 't', kind: 'research' });
      noteTurnFailed(carnet, agent, 'boom');
    },
  ],
  [
    'a stopped orchestrator',
    'lead:',
    (carnet, id) => {
      const job = carnet.jobs.open(id, 'Export').id;
      const lead = carnet.jobs.startOrchestrator(id, { name: 'conductor', job, task: 'lead' });
      carnet.jobs.handToOrchestrator(id, job, { words: 'go', source: 'message' });
      moveLead(carnet, lead.id, { to: 'stop' });
    },
  ],
];

test.each(kinds)('%s alone makes the session wait, so not done', (_, prefix, make) => {
  const { carnet, id } = served();
  const state = () => carnet.sessions.states([carnet.sessions.require(id)]).get(id)!;
  expect(state()).toEqual({ activity: 'idle', age: 'recent' });

  make(carnet, id);

  const items = pendingList(carnet, id, []).items.map((item) => item.id);
  expect(items.filter((item) => item.startsWith(prefix))).toHaveLength(1);
  const session = carnet.sessions.require(id);
  expect(state()).toEqual({ activity: 'waiting', age: 'recent' });
  expect(carnet.status.session(session).activity).toBe('waiting');
  expect(sessionCan({ ...session, ...state() }, { compact: false })).toMatchObject({
    done: false,
    archive: false,
  });
  const notIdle = expect.objectContaining({ code: 'SESSION_NOT_IDLE' });
  expect(() => carnet.sessions.done(id)).toThrow(notIdle);
  expect(() => carnet.sessions.drop(id)).toThrow(notIdle);
});

test('a blocked step left to the session does not wait for the user', () => {
  const { carnet, id } = served();
  const job = planned(carnet, id);
  carnet.steps.block(id, job, 's1', 'no repository');

  expect(pendingList(carnet, id, []).items[0]!.expected?.who).toBe('owner');
  expect(carnet.sessions.states([carnet.sessions.require(id)]).get(id)!.activity).toBe('idle');
});

test('ready steps of a session that is not open wait for it', () => {
  const { carnet, id } = served();
  carnet.steps.confirm(id, planned(carnet, id), ['s1']);
  expect(carnet.sessions.states([carnet.sessions.require(id)]).get(id)!.activity).toBe('idle');

  carnet.sessions.detachServer(id);

  expect(pendingList(carnet, id, [], { forkUnavailable: null, closed: true }).items[0]!.id).toBe(
    'closed:1',
  );
  expect(carnet.sessions.states([carnet.sessions.require(id)]).get(id)!.activity).toBe('waiting');
});

test('the digest lists a failed turn under who settles it, and counts what an orchestrator does', () => {
  const { carnet, id } = served();
  const digest = () => carnet.status.digest(carnet.sessions.require(id))!;
  const start = (name: string, job?: number) =>
    carnet.agents.start(id, { name, task: 't', kind: 'research', ...(job ? { job } : {}) });
  const led = carnet.jobs.open(id, 'Import').id;
  carnet.jobs.startOrchestrator(id, { name: 'conductor', job: led, task: 'lead' });
  carnet.jobs.handToOrchestrator(id, led, { words: 'go', source: 'message' });
  const handed = start('handed', led);
  carnet.agents.update(id, handed.name, { status: 'review' });

  expect(digest()).toContain('1 waiting on their orchestrator');
  expect(digest()).not.toContain('handed');

  noteTurnFailed(carnet, start('loose'), 'boom');
  noteTurnFailed(carnet, start('owned', carnet.jobs.open(id, 'Export').id), 'boom');
  noteTurnFailed(carnet, start('under', led), 'boom');

  const [user, session] = digest().split('Waiting on the session\n');
  expect(user).toMatch(/Waiting on the user\n {2}.+ loose +turn failed · resume or close/);
  expect(session).toMatch(/^ {2}.+ owned +turn failed · resume or close\n/);
  expect(digest()).not.toContain('under');
  expect(digest()).toContain('2 waiting on their orchestrator');
  expect(digest()).toMatch(/\nAgents: 1 running, 2 waiting on their orchestrator$/);
});
