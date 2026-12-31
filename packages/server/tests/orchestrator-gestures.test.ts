import { Client as McpClient, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { expect, test } from 'vite-plus/test';
import {
  step,
  plan,
  soon,
  boot,
  busy,
  type Booted,
  research,
  held,
  building,
  handInChange,
  applyItem,
  BUILD,
} from './orchestrator-fixture.ts';

test('gestures on one agent are told apart, and one that cannot run is not asked', async () => {
  const s = await boot();
  await s.led(BUILD);
  const space = await handInChange(s, 'alpha');
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
      cwd: space,
      encoding: 'utf8',
    }).trim();
  git('add', '-A');
  git('commit', '-q', '-m', 'alpha');
  const commit = git('rev-parse', 'HEAD');
  await s.call('agent_step', { name: 'alpha', step: 'committed', commit });
  await s.call('agent_step', { name: 'alpha', step: 'applied' });
  const rows = async () =>
    (await s.pending())
      .filter((item) => item.id.startsWith('gesture:'))
      .map(({ what, options }) => [what, options[0]!.label]);
  expect(await rows()).toEqual([
    ['commit alpha (committed)', 'Run: commit alpha (committed)'],
    ['apply alpha (applied)', 'Run: apply alpha (applied)'],
  ]);
  for (const [args, refusal] of [
    [{ name: 'ghost', step: 'applied' }, 'No agent'],
    [{ name: 'alpha', step: 'committed' }, 'needs the commit'],
    [{ name: 'alpha', step: 'committed', commit: 'abc1234' }, 'not known to be in'],
    [{ name: 'alpha', step: 'pushed' }, ''],
  ] as const) {
    expect(await s.call('agent_step', args)).toContain(refusal);
  }
  expect(await rows()).toHaveLength(2);
});

test('a gesture that can only fail is refused to its caller, and asked of nobody', async () => {
  const s = await boot();
  await s.led(
    plan(
      step('s1', 'alpha'),
      step('s2', 'bravo', ', target: s1, loop: { back: s1, rounds: 2 }').replace(
        'kind: research',
        'kind: review',
      ),
    ).replace('research', 'implement'),
  );
  await handInChange(s, 'alpha');
  await s.started('bravo');
  const applied = await s.call('agent_apply', { agents: ['alpha'] });
  expect(applied).toContain('held by bravo');
  const ended = await s.call('job_done', { summary: 'x', commit: true });
  expect(ended).toContain('is not done');
  expect(await held(s)).toBeUndefined();
});

const applyStates = (s: Booted) =>
  s.db((open) =>
    (open.prepare('SELECT state FROM applies ORDER BY id').all() as { state: string }[]).map(
      (row) => row.state,
    ),
  );

// A call of the orchestrator in a turn no message of the user opened or joined.
async function ownCall(s: Booted, name: string, args: Record<string, unknown>): Promise<string> {
  const { url, token } = s.runnersOf(s.lead().name).at(-1)!.opts.mcp;
  const mcp = new McpClient({ name: 'fake-agent', version: '0.0.0' });
  await mcp.connect(
    new StreamableHTTPClientTransport(new URL(url), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }),
  );
  const said = await mcp.callTool({ name, arguments: args });
  await mcp.close();
  return JSON.stringify(said.content);
}

const WORDS = 'apply and commit at the end';

async function building1(s: Booted) {
  const args = {
    title: 'Export CSV',
    words: WORDS,
    steps: [building('s1', 'alpha'), research('s2', 'bravo')],
  };
  await s.say(`call job_start ${JSON.stringify(args)}`);
  await expect.poll(() => s.leads().length, soon).toBe(1);
  await s.started(s.lead().name);
}

test('the orchestrator sends a conflicted apply back, and it applies after the hand-in', async () => {
  const s = await boot();
  await building1(s);
  await s.started('alpha');
  const repo = join(s.host.env.RUCHER_HOME!, 'repos', 'shop-api');
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
      cwd: repo,
      stdio: 'ignore',
    });
  writeFileSync(join(repo, 'alpha.txt'), 'mine\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'mine');
  const space = await handInChange(s, 'alpha');
  await s.call('agent_apply', { agents: ['alpha'], words: WORDS });
  // The server sends it back twice by itself.
  for (let round = 0; round < 2; round++) {
    await expect.poll(() => s.agent('alpha').status, soon).toBe('running');
    await s.handIn('alpha');
  }
  await expect
    .poll(() => applyItem(s, 'alpha'), soon)
    .toMatchObject({ who: expect.stringMatching(/owner|human/) });
  await expect.poll(() => applyStates(s), soon).toEqual(['blocked']);

  expect(await s.call('unblock', { name: 'alpha', choice: 'send-back' })).toContain('sent-back');
  await expect.poll(() => s.agent('alpha').status, soon).toBe('running');
  writeFileSync(join(space, 'alpha.txt'), 'mine\nx\n');
  await s.handIn('alpha');

  await expect.poll(() => applyStates(s), soon).toEqual(['applied']);
});

test('the orchestrator starts a blocked step again, and lifts only a stop of its own', async () => {
  const s = await boot();
  await s.led();
  await s.client().request('agent.close', { session: s.id, agent: 'alpha' });
  const item = async () => (await s.pending()).find((entry) => entry.id.startsWith('step:'));
  await expect.poll(item, soon).toBeDefined();
  expect(await s.call('unblock', { step: 's1', choice: 'start' })).toContain('starts again');
  await expect.poll(() => s.rows("name = 'alpha'").length, soon).toBe(2);

  const job = s.lead().job;
  await s.call('agent_interrupt', { job });
  expect(await s.call('unblock', { job, choice: 'resume' })).toContain('only they let it go on');
});

test('a closed agent’s apply is the user’s, whom the orchestrator cannot stand in for', async () => {
  const s = await boot();
  await building1(s);
  await handInChange(s, 'alpha');
  await s.call('agent_apply', { agents: ['alpha'], words: WORDS });
  await expect.poll(() => applyStates(s), soon).toEqual(['applied']);
  const both = { agents: ['alpha', 'bravo'], unapply: true, words: WORDS };
  s.host.harness.holdAgents = true;
  const turns = s.wakes().length;
  await s.client().request('agent.close', { session: s.id, agent: 'alpha' });
  await expect.poll(() => s.wakes().length, soon).toBeGreaterThan(turns);

  expect(await ownCall(s, 'agent_apply', both)).toContain('alpha is closed');

  expect(applyStates(s)).toEqual(['applied']);
  await s.client().request('apply.unapply', { session: s.id, agent: 'alpha' });
  expect(applyStates(s)).toEqual(['unapplied']);
});

test('a user’s turn that is cut leaves none of their say to the next one', async () => {
  const s = await boot();
  await building1(s);
  await handInChange(s, 'alpha');
  await s.call('agent_apply', { agents: ['alpha'], words: WORDS });
  await expect.poll(() => applyStates(s), soon).toEqual(['applied']);
  const both = { agents: ['alpha', 'bravo'], unapply: true, words: WORDS };
  const runner = await busy(s);
  s.host.harness.holdAgents = true;
  (runner as unknown as { output: { close(): void } }).output.close();
  const turns = s.wakes().length;
  await s.client().request('agent.close', { session: s.id, agent: 'alpha' });
  await expect.poll(() => s.wakes().length, soon).toBeGreaterThan(turns);

  expect(await ownCall(s, 'agent_apply', both)).toContain('alpha is closed');
});

test('taking several agents’ work back says what came of each', async () => {
  const s = await boot();
  await building1(s);
  await handInChange(s, 'alpha');
  await s.call('agent_apply', { agents: ['alpha'], words: WORDS });
  await expect.poll(() => applyStates(s), soon).toEqual(['applied']);
  await s.started('bravo');

  const said = await s.call('agent_apply', {
    agents: ['alpha', 'bravo'],
    unapply: true,
    words: WORDS,
  });

  expect(said).toContain('alpha: taken back');
  expect(said).toContain('bravo: not taken back');
  expect(applyStates(s)).toEqual(['unapplied']);
});
