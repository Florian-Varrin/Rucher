import { RucherError } from '@rucher/protocol';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { expect, test, vi } from 'vite-plus/test';
import { type Carnet, transaction } from '../src/index.ts';
import { renderReportSummary } from '@rucher/render';
import { TOOLS } from '../src/index.ts';
import { SESSION, withSession } from './helpers.ts';

function boom(): never {
  throw new Error('boom');
}

function rows(carnet: Carnet, sql: string): unknown[] {
  return carnet.db.prepare(sql).all();
}

function finishedPlan(carnet: Carnet, root: string) {
  carnet.agents.start(SESSION, { name: 'cache', task: 't', kind: 'plan' });
  const report = join(root, 'cache.md');
  writeFileSync(report, '# c\n\n## Plan\n\n1. x\n');
  carnet.agents.finishWith(SESSION, 'cache', {
    reportPath: report,
    questions: [
      { text: 'Where?', recommendation: 'Redis' },
      { text: 'How long?', recommendation: '1 h' },
    ],
  });
  return carnet.agents.require(SESSION, 'cache').reportPath ?? report;
}

test('an answer that fails after its first write leaves no row, no change and no report line', () => {
  const { carnet, root } = withSession();
  const report = finishedPlan(carnet, root);
  const text = readFileSync(report, 'utf8');
  const seq = carnet.changes.lastSeq();
  vi.spyOn(carnet.events, 'log').mockImplementation(boom);

  expect(() =>
    carnet.agents.answer(SESSION, 'cache', [
      { n: 1, answer: 'Redis' },
      { n: 2, answer: '1 h' },
    ]),
  ).toThrowError('boom');
  expect(carnet.questions.list(SESSION, 'cache', true)).toHaveLength(2);
  expect(carnet.agents.require(SESSION, 'cache').status).toBe('answer');
  expect(carnet.changes.lastSeq()).toBe(seq);
  expect(readFileSync(report, 'utf8')).toBe(text);
  expect(carnet.db.isTransaction).toBe(false);
});

test('agent_done that fails at the finish keeps none of its questions', () => {
  const { carnet, root } = withSession();
  carnet.agents.start(SESSION, { name: 'cache', task: 't', kind: 'plan' });
  const report = join(root, 'cache.md');
  writeFileSync(report, '# c\n');
  vi.spyOn(carnet.agents, 'finish').mockImplementation(boom);

  expect(() =>
    carnet.agents.finishWith(SESSION, 'cache', {
      reportPath: report,
      questions: [{ text: 'Where?', recommendation: 'Redis' }],
    }),
  ).toThrowError('boom');
  expect(rows(carnet, 'SELECT * FROM agent_questions')).toEqual([]);
  expect(carnet.agents.require(SESSION, 'cache').status).toBe('running');
  expect(readFileSync(report, 'utf8')).toBe('# c\n');
});

test('a triage that fails at the close keeps the findings undecided', () => {
  const { carnet, root } = withSession();
  carnet.agents.start(SESSION, { name: 'auth', task: 't', kind: 'implement' });
  carnet.agents.finish(SESSION, 'auth', { reportPath: join(root, 'auth.md'), hasQuestions: false });
  carnet.agents.start(SESSION, { name: 'auth-check', task: 't', kind: 'review', target: 'auth' });
  const report = join(root, 'auth-check.md');
  writeFileSync(report, '# r\n');
  carnet.agents.finishWith(SESSION, 'auth-check', {
    reportPath: report,
    findings: [{ severity: 'suggestion', text: 'Rename' }],
  });
  vi.spyOn(carnet.agents, 'close').mockImplementation(boom);

  expect(() =>
    carnet.findings.decideAndClose(SESSION, 'auth-check', [
      { n: 1, decision: 'ignored', reason: 'style' },
    ]),
  ).toThrowError('boom');
  expect(carnet.findings.list(SESSION, 'auth-check', 'undecided')).toHaveLength(1);
  expect(carnet.agents.require(SESSION, 'auth-check').status).toBe('review');
});

test('an inner action caught by its caller undoes only its own writes', () => {
  const { carnet } = withSession();
  const inner = () => rows(carnet, "SELECT * FROM events WHERE note = 'inner'").length;
  let seen = 0;
  transaction(carnet.db, () => {
    carnet.table.set(SESSION, { text: 'outer' });
    try {
      transaction(carnet.db, () => {
        carnet.events.log(SESSION, { type: 'tested', note: 'inner' });
        seen = inner();
        boom();
      });
    } catch {
      // the outer action goes on
    }
  });
  expect(seen).toBe(1);
  expect(carnet.table.get(SESSION)?.text).toBe('outer');
  expect(inner()).toBe(0);
});

test('an action refuses a malformed input before any write', () => {
  const { carnet } = withSession();
  carnet.agents.start(SESSION, { name: 'cache', task: 't', kind: 'plan' });
  const seq = carnet.changes.lastSeq();
  const error = (() => {
    try {
      carnet.agents.answer(SESSION, 'cache', [{ n: 'one' as unknown as number, answer: 'x' }]);
    } catch (caught) {
      return caught;
    }
  })();
  expect(error).toBeInstanceOf(RucherError);
  expect((error as RucherError).code).toBe('INVALID_INPUT');
  expect(carnet.changes.lastSeq()).toBe(seq);
});

test('agent_answer and the answer action give the same rows', () => {
  const answers = [
    { n: 1, answer: 'Redis' },
    { n: 2, answer: 'later' },
  ];
  const tool = TOOLS.find((definition) => definition.name === 'agent_answer');
  const snapshot = (carnet: Carnet) => ({
    questions: rows(carnet, 'SELECT n, answer FROM agent_questions ORDER BY n'),
    agents: rows(carnet, 'SELECT name, status FROM agents'),
    events: rows(carnet, 'SELECT type, agent FROM events ORDER BY id'),
  });
  const byTool = withSession();
  finishedPlan(byTool.carnet, byTool.root);
  tool?.run(byTool.carnet, SESSION, { name: 'cache', answers });
  const byAction = withSession();
  finishedPlan(byAction.carnet, byAction.root);
  byAction.carnet.agents.answer(SESSION, 'cache', answers);
  expect(snapshot(byTool.carnet)).toEqual(snapshot(byAction.carnet));
  expect(snapshot(byTool.carnet).questions).toEqual([
    { n: 1, answer: 'Redis' },
    { n: 2, answer: null },
  ]);
});

test('a workflow start that fails after its run row keeps no run and no agent', () => {
  const { carnet } = withSession();
  const seq = carnet.changes.lastSeq();
  vi.spyOn(carnet.agents, 'start').mockImplementation(boom);

  expect(() =>
    carnet.agents.create(SESSION, { name: 'cart', task: 't', kind: 'feature' }),
  ).toThrowError('boom');
  expect(rows(carnet, 'SELECT * FROM workflow_runs')).toEqual([]);
  expect(rows(carnet, 'SELECT * FROM agents')).toEqual([]);
  expect(carnet.changes.lastSeq()).toBe(seq);
});

test('a promotion that fails at the kept report keeps the kind and the run step', () => {
  const { carnet, root } = withSession();
  const created = carnet.agents.create(SESSION, { name: 'cart', task: 't', kind: 'feature' });
  const report = join(root, 'cart.md');
  writeFileSync(report, '## Plan\n\n1. Add the table\n');
  carnet.agents.finishWith(SESSION, 'cart', { reportPath: report });
  const seq = carnet.changes.lastSeq();
  vi.spyOn(carnet.agents, 'resolveAttachments').mockImplementation(boom);

  expect(() =>
    carnet.agents.promoteWith(SESSION, 'cart', {
      kind: 'implement',
      isolated: '/wt/cart',
      cold: true,
      mission: 'm',
    }),
  ).toThrowError('boom');
  expect(carnet.agents.require(SESSION, 'cart').kind).toBe('plan');
  expect(carnet.runs.get(created.step!.run.id)).toMatchObject({ stepIndex: 0, status: 'running' });
  expect(carnet.changes.lastSeq()).toBe(seq);
});

test('a promotion on the workflow path moves the run in the same action', () => {
  const { carnet, root } = withSession();
  carnet.agents.create(SESSION, { name: 'cart', task: 't', kind: 'feature' });
  const report = join(root, 'cart.md');
  writeFileSync(report, '## Plan\n\n1. Add the table\n');
  carnet.agents.finishWith(SESSION, 'cart', { reportPath: report });

  const result = carnet.agents.promoteWith(SESSION, 'cart', {
    kind: 'implement',
    isolated: '/wt/cart',
  });
  expect(result).toMatchObject({ from: 'plan', cold: false, run: { left: false } });
  expect(result.run?.run).toMatchObject({ stepIndex: 1, agentId: result.agent.id });
  expect(result.kept).toBeDefined();
});

test('agent_start and agent_promote give the same rows as their actions', () => {
  const snapshot = (carnet: Carnet) => ({
    agents: rows(carnet, 'SELECT name, kind, status, workflow_run, step_index FROM agents'),
    runs: rows(carnet, 'SELECT name, step_index, status FROM workflow_runs'),
    events: rows(carnet, 'SELECT type, agent FROM events ORDER BY id'),
  });
  const tool = (name: string) => TOOLS.find((definition) => definition.name === name)!;
  const finish = (carnet: Carnet, root: string) => {
    const report = join(root, 'cart.md');
    writeFileSync(report, '## Plan\n\n1. Add the table\n');
    carnet.agents.finishWith(SESSION, 'cart', { reportPath: report });
  };
  const byTool = withSession();
  tool('agent_start').run(byTool.carnet, SESSION, { name: 'cart', task: 't', kind: 'feature' });
  finish(byTool.carnet, byTool.root);
  tool('agent_promote').run(byTool.carnet, SESSION, {
    name: 'cart',
    kind: 'implement',
    isolated: '/wt/cart',
  });
  const byAction = withSession();
  byAction.carnet.agents.create(SESSION, { name: 'cart', task: 't', kind: 'feature' });
  finish(byAction.carnet, byAction.root);
  byAction.carnet.agents.promoteWith(SESSION, 'cart', { kind: 'implement', isolated: '/wt/cart' });
  expect(snapshot(byTool.carnet)).toEqual(snapshot(byAction.carnet));
  expect(snapshot(byTool.carnet).runs).toEqual([
    { name: 'feature', step_index: 1, status: 'running' },
  ]);
});

test('inject and the first brief are actions; the report summary is plain data', () => {
  const { carnet, root } = withSession();
  carnet.agents.start(SESSION, { name: 'cache', task: 't', kind: 'research', mission: 'm' });
  expect(carnet.brief(SESSION, 'cache').received).toBe(true);
  expect(carnet.brief(SESSION, 'cache').received).toBe(false);
  const report = join(root, 'cache.md');
  writeFileSync(report, '# c\n\n## For the main\n\nRedis\n');
  carnet.agents.finishWith(SESSION, 'cache', { reportPath: report });

  const summary = carnet.agents.summary(SESSION, 'cache');
  expect(structuredClone(summary)).toEqual(summary);
  expect(summary.report?.forMain).toEqual(['Redis']);
  const tool = TOOLS.find((definition) => definition.name === 'agent_report');
  expect(tool?.run(carnet, SESSION, { name: 'cache' }).text).toBe(renderReportSummary(summary));

  vi.spyOn(carnet.events, 'log').mockImplementation(boom);
  expect(() => carnet.agents.inject(SESSION, 'cache')).toThrowError('boom');
  vi.restoreAllMocks();
  expect(carnet.agents.inject(SESSION, 'cache')).toMatchObject({
    text: 'Redis',
    part: 'for the main',
    lineCount: 1,
  });
  expect(rows(carnet, "SELECT type FROM events WHERE type IN ('briefed', 'injected')")).toEqual([
    { type: 'briefed' },
    { type: 'injected' },
  ]);
});

test('the report summary lists the then steps its options offer, the recommended one first', () => {
  const { carnet, root } = withSession();
  carnet.agents.start(SESSION, { name: 'cache', task: 't', kind: 'research', mission: 'm' });
  const report = join(root, 'cache.md');
  writeFileSync(report, '# c\n\n## For the main\n\nRedis\n');
  carnet.agents.finishWith(SESSION, 'cache', {
    reportPath: report,
    recommendedThen: { then: 'promote implement', reason: 'small enough' },
  });

  expect(carnet.agents.summary(SESSION, 'cache').then).toEqual([
    'promote implement',
    'inject',
    'promote plan',
  ]);
});

const SOURCE = join(import.meta.dirname, '..', 'src');
const CARNET_SOURCE = join(import.meta.dirname, '..', '..', 'carnet', 'src');
const CLI_SOURCE = join(import.meta.dirname, '..', '..', 'cli', 'src');

// The data-access modules: one function per statement, reached through the facade's actions.
const LOW_LEVEL = new Set([
  'applies.ts',
  'agent-lines.ts',
  'agents.ts',
  'changes.ts',
  'decisions.ts',
  'discussions.ts',
  'events.ts',
  'findings.ts',
  'job-steps.ts',
  'jobs.ts',
  'launch-proposals.ts',
  'main-context.ts',
  'merge.ts',
  'message-queue.ts',
  'move.ts',
  'notes.ts',
  'passed-up.ts',
  'plan-versions.ts',
  'purge.ts',
  'questions.ts',
  'references.ts',
  'reply-lines.ts',
  'search.ts',
  'sessions.ts',
  'specs.ts',
  'step-journal.ts',
  'step-records.ts',
  'step-runs.ts',
  'subagents.ts',
  'table.ts',
  'turn.ts',
  'workflow-runs.ts',
  'workspace-rows.ts',
]);

function sources(directory: string): string[] {
  return readdirSync(directory, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.ts'))
    .map((file) => join(directory, file));
}

const WRITE_SQL = /\.(?:prepare|exec)\(\s*[`'"][^`'"]*\b(?:INSERT|UPDATE|DELETE)\b/;

test('write SQL lives only in the data-access modules', () => {
  const offenders = [...sources(CARNET_SOURCE), ...sources(SOURCE), ...sources(CLI_SOURCE)].filter(
    (file) => {
      const name = relative(file.startsWith(CARNET_SOURCE) ? CARNET_SOURCE : SOURCE, file);
      if (LOW_LEVEL.has(name) || name.startsWith('db/')) return false;
      return WRITE_SQL.test(readFileSync(file, 'utf8'));
    },
  );
  expect(offenders.map((file) => relative(join(SOURCE, '..', '..'), file))).toEqual([]);
});

// A function writes on its own when its body holds write SQL or calls one that does; a call through
// the facade (a method) does not count.
function lowLevelWriters(): Set<string> {
  const bodies = new Map<string, string>();
  for (const file of [...sources(CARNET_SOURCE), ...sources(SOURCE)]) {
    if (file === join(SOURCE, 'carnet.ts')) continue;
    const text = readFileSync(file, 'utf8');
    for (const match of text.matchAll(/^export function (\w+)[\s\S]*?^}$/gm)) {
      bodies.set(match[1] ?? '', match[0]);
    }
  }
  const writers = new Set(
    [...bodies].filter(([, body]) => /\b(?:INSERT|UPDATE|DELETE)\b/.test(body)).map(([n]) => n),
  );
  for (let grown = true; grown;) {
    grown = false;
    for (const [name, body] of bodies) {
      if (writers.has(name)) continue;
      if ([...writers].some((writer) => new RegExp(`(?<![.\\w])${writer}\\(`).test(body))) {
        writers.add(name);
        grown = true;
      }
    }
  }
  return writers;
}

test('no MCP tool nor CLI command calls a low-level write function', () => {
  const writers = lowLevelWriters();
  for (const writer of ['updateAgent', 'moveSession', 'renameWorkspace', 'mergeWorkspaces']) {
    expect(writers).toContain(writer);
  }
  const adapters = [join(SOURCE, 'mcp', 'tools.ts'), ...sources(CLI_SOURCE)];
  const calls = adapters.flatMap((file) => {
    const text = readFileSync(file, 'utf8');
    return [...writers]
      .filter((writer) => new RegExp(`(?<![.\\w])${writer}\\(`).test(text))
      .map((writer) => `${relative(join(SOURCE, '..', '..'), file)}: ${writer}`);
  });
  expect(calls).toEqual([]);
});
