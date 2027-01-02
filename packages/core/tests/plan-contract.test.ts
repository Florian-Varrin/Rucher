import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { BriefSchema, type ModelInfo, WRITTEN_STEP_SHAPE } from '@rucher/protocol';
import { BRIEF_WRITING_RULE, PLAN_FIX_RULE } from '@rucher/render';
import { rucherPaths } from '@rucher/system';
import { expect, test } from 'vite-plus/test';
import { createCarnetServer } from '../../mcp/src/index.ts';
import { assemblePrompt, type Carnet, createWorkspace, openWorkspaceCarnet } from '../src/index.ts';
import { renderBrief } from '../src/mcp/brief.ts';
import { checkPlan } from '../src/plan-check.ts';
import { planOutline, planSteps } from '../src/report.ts';
import { SESSION, tempDirectory, testHome, withSession } from './helpers.ts';

const MODELS: ModelInfo[] = [
  { id: 'opus', resolved: 'claude-opus-5-6' },
  { id: 'sonnet', resolved: 'claude-sonnet-5-6' },
];
const HOST = { models: MODELS, efforts: () => ['low', 'medium', 'high'] as const };

const contract = () => withSession().carnet.kindDefinition('plan').contract;

test("the contract's example passes the check", () => {
  const { carnet } = withSession();
  const { steps, problems, warnings } = checkPlan(carnet, SESSION, contract(), HOST);
  expect({ problems, warnings }).toEqual({});
  expect(steps).toHaveLength(2);
});

test('the contract names every field of a step and of its brief', () => {
  const text = contract();
  for (const field of [
    ...Object.keys(WRITTEN_STEP_SHAPE).filter((key) => key !== 'level'),
    ...Object.keys(BriefSchema.shape),
  ]) {
    expect(text).toContain(`\`${field}\``);
  }
});

function serverSession() {
  const made = withSession();
  made.carnet.sessions.setInterface(SESSION, 'rucher', 'claude-code');
  return made;
}

test("a plan agent reads the contract, how to write a brief and its preset's text", () => {
  const { carnet } = serverSession();
  const folder = join(rucherPaths(carnet.env).config, 'presets');
  mkdirSync(folder, { recursive: true });
  writeFileSync(
    join(folder, 'ship.md'),
    '---\nname: ship\nkind: plan\n---\nimplement: sonnet, effort medium.\n',
  );
  carnet.agents.create(SESSION, { name: 'with', preset: 'ship', mission: 'm' });
  carnet.agents.create(SESSION, { name: 'without', task: 't', kind: 'plan' });
  carnet.agents.create(SESSION, { name: 'other', task: 't', kind: 'research' });
  const brief = (name: string) => renderBrief(carnet.brief(SESSION, name));

  for (const name of ['with', 'without']) {
    expect(brief(name)).toContain('### The steps block');
    expect(brief(name)).toContain(`## Writing a brief\n\n${BRIEF_WRITING_RULE}`);
    expect(brief(name)).toContain('## Loads');
  }
  expect(brief('with')).toContain(
    '## Way of working (preset ship)\n\nimplement: sonnet, effort medium.',
  );
  expect(brief('without')).not.toContain('## Way of working (');
  expect(brief('other')).not.toContain('## Writing a brief');
});

test('the main is told how to write a brief, in both modes', () => {
  for (const { carnet } of [withSession(), serverSession()]) {
    const session = carnet.sessions.require(SESSION);
    expect(assemblePrompt(null, session, carnet.env).text).toContain(BRIEF_WRITING_RULE);
  }
});

async function connect(carnet: Carnet, root: string) {
  const server = createCarnetServer({
    carnet,
    env: { CLAUDE_CODE_SESSION_ID: SESSION },
    cwd: root,
    ppid: 1,
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: 'test', version: '0.0.0' });
  await client.connect(clientTransport);
  return async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name, arguments: args });
    expect(result.isError).toBeFalsy();
    return (result.content as { text: string }[])[0]!.text;
  };
}

test("the steps of the block are the plan's steps", async () => {
  const { carnet, root } = withSession();
  const example = /```yaml\n[\s\S]*?\n```/.exec(contract())![0];
  const titles = ['Cache client', 'Review of the cache client'];
  expect(planSteps(example)).toEqual(titles);
  expect(planOutline(example)).toBe(titles.join('\n'));

  const call = await connect(carnet, root);
  carnet.agents.create(SESSION, { name: 'ttl', task: 't', kind: 'plan' });
  const reportPath = join(root, 'ttl.md');
  writeFileSync(reportPath, `## Understanding\n\nu\n\n## Plan\n\n${example}\n`);
  await call('agent_done', { name: 'ttl', report_path: reportPath });
  expect(carnet.agents.summary(SESSION, 'ttl').plan?.steps).toEqual(titles);
  const report = await call('agent_report', { name: 'ttl' });
  expect(report).toContain('Plan, 2 steps:');
  expect(report).toContain('Implement the whole plan with one agent');
});

test('a plan without a readable block keeps its prose steps', () => {
  expect(planSteps('1. Write it\n2. Check it')).toEqual(['1. Write it', '2. Check it']);
});

test('agent_done sends a plan agent back to fix its steps block', async () => {
  const root = tempDirectory('plan-contract-');
  const env = testHome();
  // A workspace keeps its own copy of a report written elsewhere.
  const carnet = openWorkspaceCarnet(createWorkspace('shop', { env, repos: [] }), { env });
  carnet.sessions.upsertFromHook({ session_id: SESSION, cwd: root, source: 'startup' });
  const call = await connect(carnet, root);
  carnet.agents.create(SESSION, { name: 'ttl', task: 't', kind: 'plan' });
  const reportPath = join(root, 'ttl.md');
  const done = async (deps: string) => {
    writeFileSync(
      reportPath,
      `## Plan\n\n\`\`\`yaml\nsteps:\n  - { id: s1, title: t, kind: implement, deps: ${deps}, brief: { goal: g, why: w, done: d } }\n\`\`\`\n`,
    );
    return call('agent_done', {
      name: 'ttl',
      report_path: reportPath,
      questions: [{ text: 'Which cache?', recommendation: 'Redis' }],
    });
  };

  const refused = await done('[s9]');
  expect(refused).toContain('there is no step s9');
  expect(refused).toContain('line 5');
  expect(refused).toContain(PLAN_FIX_RULE);
  const fixed = await done('[]');
  expect(fixed).not.toContain(PLAN_FIX_RULE);
  expect(carnet.plans.latest(carnet.agents.get(SESSION, 'ttl')!.id)!.n).toBe(2);
  expect(carnet.plans.show(SESSION, 'ttl').problems).toBeUndefined();
  const kept = carnet.agents.get(SESSION, 'ttl')!.reportPath!;
  expect(kept).not.toBe(reportPath);
  expect(readFileSync(kept, 'utf8')).toContain('Which cache?');
  expect(carnet.questions.list(SESSION, 'ttl')).toHaveLength(1);
});
