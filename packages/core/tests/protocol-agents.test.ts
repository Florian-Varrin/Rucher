import {
  AgentListResultSchema,
  AgentReportResultSchema,
  AnswerResultSchema,
  DecideResultSchema,
  FindingsListResultSchema,
  QuestionsListResultSchema,
} from '@rucher/protocol';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import * as z from 'zod/v4';
import {
  agentReportData,
  answerResultData,
  type Carnet,
  decideResultData,
  findingsData,
  questionsData,
} from '../src/index.ts';
import { SESSION, withSession } from './helpers.ts';

function parses(schema: z.ZodType, value: unknown): void {
  const parsed = schema.safeParse(value);
  expect(parsed.error ? z.prettifyError(parsed.error) : undefined).toBeUndefined();
}

function finish(carnet: Carnet, root: string, name: string, body: string, extra = {}): void {
  const path = join(root, `${name}-${Math.random().toString(36).slice(2)}.md`);
  writeFileSync(path, body);
  carnet.agents.finishWith(SESSION, name, { reportPath: path, ...extra });
}

test("the agent, questions and findings results match the protocol's schemas", () => {
  const { carnet, root } = withSession();
  carnet.agents.start(SESSION, { name: 'cache', task: 't', kind: 'plan' });
  finish(carnet, root, 'cache', '# c\n\n## Plan\n\n1. x\n', {
    questions: [
      { text: 'Where?', recommendation: 'Redis', alternatives: ['Memcached'] },
      { text: 'How long?', context: 'reads are hot', recommendation: '1 h' },
    ],
  });
  parses(AgentReportResultSchema, { summary: agentReportData(carnet, SESSION) });
  parses(QuestionsListResultSchema, questionsData(carnet, SESSION, 'cache'));
  const answered = answerResultData(
    carnet,
    carnet.agents.answer(SESSION, 'cache', [
      { n: 1, answer: 'Redis' },
      { n: 2, answer: 'discuss' },
    ]),
  );
  parses(AnswerResultSchema, answered);
  expect(answered).toMatchObject({ answered: 1, discussing: [2] });
  expect(questionsData(carnet, SESSION, 'cache', true)).toMatchObject({
    questions: [{ n: 1, answer: 'Redis' }, { n: 2 }],
    discussing: [2],
  });

  const { agent: cart } = carnet.agents.create(SESSION, {
    name: 'cart',
    task: 't',
    kind: 'plan',
    then: [
      { kind: 'implement', via: 'promote' },
      { kind: 'review', via: 'spawn', loop: {} },
    ],
    baseCommit: 'abc',
  });
  finish(carnet, root, 'cart', '## Plan\n\n1. Add the table\n');
  carnet.agents.promoteWith(SESSION, 'cart', { kind: 'implement', isolated: '/wt/cart' });
  finish(carnet, root, 'cart', '## Done\n\n- cart\n');
  carnet.agents.create(SESSION, {
    name: 'cart-check',
    task: 't',
    kind: 'review',
    job: cart.job!,
    mission: 'm',
  });
  finish(carnet, root, 'cart-check', '## Verdict\n\nOK with remarks\n', {
    findings: [
      { severity: 'blocking', text: 'no index', location: 'db.ts:3', route: 'in main' },
      { severity: 'suggestion', text: 'rename' },
    ],
  });

  const report = agentReportData(carnet, SESSION, 'cart-check');
  parses(AgentReportResultSchema, { summary: report });
  expect(report?.step).toMatchObject({ run: { id: cart.job }, index: 2, current: true });
  const findings = findingsData(carnet, SESSION, 'cart-check');
  parses(FindingsListResultSchema, findings);
  expect(findings).toMatchObject({ inRun: true, routes: expect.arrayContaining(['send back']) });
  const decided = decideResultData(
    carnet,
    carnet.findings.decideAndClose(SESSION, 'cart-check', [
      { n: 1, decision: 'fix' },
      { n: 2, decision: 'discuss' },
    ]),
  );
  parses(DecideResultSchema, decided);
  expect(decided).toMatchObject({ outcome: 'pending', discussing: [2], sent: [] });
  parses(AgentListResultSchema, {
    agents: carnet.agents.list(SESSION).map((agent) => carnet.status.agent(agent)),
  });
});

test("a plan's summary carries its whole text for a client, nested blocks kept", () => {
  const { carnet, root } = withSession();
  carnet.agents.start(SESSION, { name: 'docs', task: 't', kind: 'plan' });
  const plan = '1. Write it:\n\n   ```markdown\n   Requires Go.\n   ```\n\n2. Check it';
  finish(carnet, root, 'docs', `## Understanding\n\nA file.\n\n## Plan\n\n${plan}\n`);
  const report = agentReportData(carnet, SESSION, 'docs');
  parses(AgentReportResultSchema, { summary: report });
  expect(report?.plan?.steps).toEqual(['1. Write it:', '2. Check it']);
  expect(report?.plan?.document).toContain(plan);
  expect(report?.plan?.document).toContain('## Understanding\n\nA file.');
});
