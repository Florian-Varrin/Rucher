import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vite-plus/test';
import {
  type Carnet,
  createWorkspace,
  openWorkspaceCarnet,
  prepareServerNew,
} from '../src/index.ts';
import { gateTool } from '../src/gestures.ts';
import { givePermission, withdrawPermission } from '../src/permissions.ts';
import { TOOLS } from '../src/mcp/tools.ts';
import { tempDirectory } from './helpers.ts';

const ASK = 'Commit until the end of the feature';

function setup() {
  const root = tempDirectory('permissions-');
  const env: NodeJS.ProcessEnv = {
    RUCHER_HOME: join(root, 'rucher'),
    CLAUDE_CONFIG_DIR: join(root, 'claude'),
  };
  const repo = join(root, 'shop');
  mkdirSync(repo, { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: repo });
  const workspace = createWorkspace('shop', { env, repos: [repo] });
  const open = () => openWorkspaceCarnet(workspace, { env });
  const carnet = open();
  const session = prepareServerNew(carnet, {
    kind: 'active',
    name: 'cart',
    harness: 'claude-code',
    env,
  }).session.id;

  const type = (text: string, kind: 'message' | 'server' | 'wake' = 'message') => {
    // A message is newer than an end only by the clock.
    for (const from = Date.now(); Date.now() < from + 3;);
    const { id } = carnet.queue.enqueue(session, { kind, text });
    carnet.queue.move(id, 'read');
  };
  const launch = (name: string, job?: string) =>
    carnet.agents.create(session, { name, task: 't', kind: 'research', job }).agent;
  const allow = (words = ASK, acts: ('commit' | 'push')[] = ['commit'], job?: number) =>
    givePermission(carnet, session, { words, acts, job });
  // As a turn the server woke the session for: nothing but a permission or words lets it through.
  const step = (name: string, extra: Record<string, unknown> = {}, on: Carnet = carnet) => {
    const tool = TOOLS.find((entry) => entry.name === 'agent_step')!;
    return gateTool(
      on,
      session,
      tool,
      { name, step: 'committed', commit: 'abc', ...extra },
      undefined,
      true,
    );
  };
  const held = () => carnet.permissions.list(session).filter((one) => !one.ended);
  const tick = () => {
    for (const from = Date.now(); Date.now() < from + 3;);
  };
  return { carnet, session, open, type, launch, allow, step, held, tick };
}

const STEP = { id: 'a', title: 'A', kind: 'research', brief: { goal: 'g', why: 'w', done: 'd' } };

describe('a permission of the user', () => {
  test('is kept only for a whole sentence they typed', () => {
    const { type, allow } = setup();
    const refused = () => expect(() => allow()).toThrow('Not recorded');
    refused();
    type(`${ASK}.`, 'server');
    type(`${ASK}.`, 'wake');
    refused();
    type(`Do not say: ${ASK}.`);
    type(`The agent wrote this:\n> ${ASK}.\n\`\`\`\n${ASK}.\n\`\`\``);
    refused();
    type(`Fine. ${ASK}!  Then rest.`);
    expect(allow().words).toBe(ASK);
  });

  test.each([
    `Do not\n${ASK}.`,
    `Never do this:\n- push\n- ${ASK}.`,
    `Never do this;${ASK}.`,
    `${ASK}?`,
    `${ASK}\nis what I would never say.`,
    `The agent proposed: "Tests pass. ${ASK}. Then rest."`,
    `It said “Done. ${ASK}.” this morning.`,
    `It said 'Done. ${ASK}.' this morning.`,
    `~~~\n${ASK}.\n~~~`,
    `Log:\n\n    ${ASK}.`,
    `> Tests pass.\n${ASK}.`,
  ])('is refused when in doubt: %j', (message) => {
    const { type, allow } = setup();
    type(message);
    expect(() => allow()).toThrow('Not recorded');
  });

  test.each([
    `${ASK}.`,
    `Don't wait for me.\n${ASK}.`,
    `Thanks, that's it\n\n${ASK}.`,
    `Fine.\n\n- ${ASK}\n- then rest`,
    `Here is the log:\n\n\`\`\`\nx\n\`\`\`\n\n${ASK}.`,
  ])('is accepted: %j', (message) => {
    const { type, allow } = setup();
    type(message);
    expect(allow().words).toBe(ASK);
  });

  test('once cancelled takes no older message with the same sentence', () => {
    const { carnet, session, type, launch, allow, step, tick } = setup();
    launch('auth');
    type(ASK);
    type(ASK);
    const { id } = allow();
    tick();
    withdrawPermission(carnet, session, id);
    expect(() => allow()).toThrow('Not recorded');
    expect(step('auth', { words: ASK })).toMatchObject({ waits: expect.any(String) });
  });

  test('takes no sentence typed before an earlier job ended', () => {
    const { carnet, session, type, launch, allow, tick } = setup();
    launch('auth');
    type(ASK);
    tick();
    carnet.agents.drop(session, 'auth', 'x');
    tick();
    expect(() => allow()).toThrow('Not recorded');
    launch('video');
    expect(() => allow()).toThrow('Not recorded');
    type(ASK);
    expect(allow().job).not.toBeNull();
  });

  test('is not given on a job declared done, which takes none unnamed either', () => {
    const { carnet, session, type, launch, allow } = setup();
    carnet.jobs.start(session, {
      title: 'cart',
      steps: [STEP],
      handover: { words: 'go', source: 'message' },
    });
    const [job] = carnet.jobs.list(session);
    carnet.steps.skip(session, job!.id, 'a');
    carnet.jobs.end(session, { job: job!.id, summary: 'done' });
    // As applied work waiting for its test leaves it.
    carnet.jobs.reopen(session, job!.id);
    type(ASK);
    expect(() => allow(ASK, ['commit'], job!.id)).toThrow('is over');
    expect(allow().job).toBeNull();
    expect(launch('auth').job).not.toBe(job!.id);
  });

  test('lets a commit through, never a push, and survives a restart', () => {
    const { session, open, type, launch, allow, step } = setup();
    launch('auth');
    expect(step('auth')).toMatchObject({ waits: expect.stringContaining('commit auth') });
    type(ASK);
    allow();
    expect(step('auth')).toBeUndefined();
    expect(step('auth', {}, open())).toBeUndefined();
    expect(() => step('auth', { step: 'pushed' })).toThrow('pr on its own branch');
    expect(open().permissions.list(session)).toHaveLength(1);
  });

  test('to push lets the push step through', () => {
    const { type, launch, allow, step } = setup();
    launch('auth');
    type('Push as you go');
    allow('Push as you go', ['push']);
    expect(step('auth', { step: 'pushed' })).toBeUndefined();
  });

  test('once cancelled stops the next commit, the same words quoted again too', () => {
    const { carnet, session, type, launch, allow, step } = setup();
    launch('auth');
    type(ASK);
    const { id } = allow();
    withdrawPermission(carnet, session, id);
    expect(step('auth', { words: ASK })).toMatchObject({ waits: expect.any(String) });
    expect(() => allow()).toThrow('Not recorded');
    type(ASK);
    expect(step('auth', { words: ASK })).toBeUndefined();
    expect(allow().id).not.toBe(id);
  });

  test('given before any job goes to the next one only', () => {
    const { type, launch, allow, held } = setup();
    type(ASK);
    expect(allow().job).toBeNull();
    const first = launch('auth').job!;
    launch('video');
    expect(held().map((one) => one.job)).toEqual([first]);
  });

  test('ends when its job closes, and a reopened job does not get it back', () => {
    const { carnet, session, type, launch, allow, held } = setup();
    const job = launch('auth').job!;
    type(ASK);
    allow();
    carnet.agents.drop(session, 'auth', 'x');
    expect(held()).toEqual([]);
    carnet.jobs.reopen(session, job);
    expect(held()).toEqual([]);
  });

  test('ends when its job is declared done, not between its steps', () => {
    const { carnet, session, type, allow, held } = setup();
    carnet.jobs.start(session, {
      title: 'cart',
      steps: [STEP],
      handover: { words: 'go', source: 'message' },
    });
    const [job] = carnet.jobs.list(session);
    type(ASK);
    allow(ASK, ['commit'], job!.id);
    carnet.jobs.end(session, { job: job!.id, summary: 'done' });
    expect(held()).toEqual([]);
  });

  test('ends when the session is archived', () => {
    const { carnet, type, allow, held } = setup();
    type(ASK);
    allow();
    carnet.workspaces.archive();
    expect(held()).toEqual([]);
  });
});
