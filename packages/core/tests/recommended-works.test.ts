import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import {
  type Carnet,
  createWorkspace,
  openWorkspaceCarnet,
  prepareServerNew,
} from '../src/index.ts';
import { nextOptions } from '../src/next-options.ts';
import { nextSteps } from '../src/next-steps.ts';
import { tempDirectory } from './helpers.ts';

const HOST = { forkUnavailable: null };
const ANSWER = '## For the main\n\nUse the cache.\n';
const PLAN = '## Understanding\n\nA cart.\n\n## Plan\n\n1. Add it.\n';
const DONE = '## Done\n\nAdded.\n';
const VERDICT = '## Verdict\n\nOK\n';
const FINDING = { severity: 'to_fix', text: 'A leak', route: 'in main' } as const;

interface Case {
  kind: string;
  report: string;
  target?: string;
  findings?: (typeof FINDING)[];
  changes?: boolean;
}

const CASES: [string, Case][] = [
  ['research', { kind: 'research', report: ANSWER }],
  ['research without its section', { kind: 'research', report: DONE }],
  ['plan', { kind: 'plan', report: PLAN }],
  ['implement', { kind: 'implement', report: DONE }],
  ['clean review of an agent', { kind: 'review', report: VERDICT, target: 'built' }],
  ['clean review of main', { kind: 'review', report: VERDICT, target: 'main' }],
  [
    'review with findings',
    { kind: 'review', report: VERDICT, target: 'built', findings: [FINDING] },
  ],
  ['verify with changes', { kind: 'verify', report: VERDICT, changes: true }],
  ['free', { kind: 'free', report: ANSWER }],
];

function serverSession(): { carnet: Carnet; session: string } {
  const root = tempDirectory('recommended-');
  const env: NodeJS.ProcessEnv = {
    RUCHER_HOME: join(root, 'rucher'),
    CLAUDE_CONFIG_DIR: join(root, 'claude'),
    CLAUDE_CODE_TMPDIR: join(root, 'claude-tmp'),
  };
  const repo = join(root, 'shop');
  mkdirSync(repo);
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
      cwd: repo,
      stdio: 'ignore',
    });
  git('init', '-q');
  git('commit', '-q', '--allow-empty', '-m', 'first');
  const carnet = openWorkspaceCarnet(createWorkspace('shop', { env, repos: [repo] }), { env });
  const start = prepareServerNew(carnet, {
    kind: 'active',
    name: 'cart',
    harness: 'claude-code',
    env,
  });
  return { carnet, session: start.session.id };
}

function handIn({ kind, report, target, findings, changes }: Case, extra = {}) {
  const { carnet, session } = serverSession();
  const folder = tempDirectory('reports-');
  const finish = (name: string, content: string, input = {}) => {
    const reportPath = join(folder, `${name}.md`);
    writeFileSync(reportPath, content);
    return carnet.agents.finishWith(session, name, { reportPath, ...input });
  };
  const change = (name: string) =>
    writeFileSync(join(carnet.agents.require(session, name).isolatedSpace!, 'a.txt'), 'a\n');
  carnet.agents.create(session, { name: 'built', task: 't', kind: 'implement' });
  change('built');
  finish('built', DONE);
  carnet.agents.create(session, {
    name: 'it',
    task: 't',
    kind,
    mission: 'Look.',
    ...(target ? { target } : {}),
  });
  if (changes) change('it');
  const { ignored } = finish('it', report, { ...(findings ? { findings } : {}), ...extra });
  const agent = () => carnet.agents.require(session, 'it');
  return { carnet, session, agent, ignored };
}

test.each(CASES)('what is recommended for a %s can be taken', (_, input) => {
  const { carnet, session, agent } = handIn(input);
  const [first] = nextOptions(carnet, session, agent());
  expect(first?.recommended).toBe(true);
  // The client asks for the words of a send-back with no round.
  const words = first!.type === 'send-back' && !first!.round ? 'Rework it.' : undefined;
  expect(() => carnet.agents.next(session, 'it', first!, words, HOST)).not.toThrow();
});

test.each(
  CASES.filter(([name]) => name.startsWith('clean') || name === 'research without its section'),
)('closing is recommended for a %s', (_, input) => {
  const { carnet, session, agent } = handIn(input);
  expect(nextOptions(carnet, session, agent())[0]?.type).toBe('close');
  // A findings gesture tells the main its routes, not options.
  if (input.kind === 'research') {
    expect(nextSteps(carnet, session, agent())).toContain('**Close (Recommended):**');
  }
});

test.each([true, false])(
  'closing is recommended once a second round is clean, in a loop: %s',
  (loop) => {
    const { carnet, session } = serverSession();
    const folder = tempDirectory('reports-');
    const finish = (name: string, content: string, input = {}) => {
      const reportPath = join(folder, `${name}.md`);
      writeFileSync(reportPath, content);
      carnet.agents.finishWith(session, name, { reportPath, ...input });
    };
    const leading = () =>
      nextOptions(carnet, session, carnet.agents.require(session, 'it'))[0]?.type;
    carnet.agents.create(session, {
      name: 'built',
      task: 't',
      kind: 'implement',
      cold: true,
      mission: 'Build.',
      ...(loop ? { then: [{ kind: 'review', via: 'spawn', loop: { rounds: 2 } }] } : {}),
    });
    writeFileSync(join(carnet.agents.require(session, 'built').isolatedSpace!, 'a.txt'), 'a\n');
    finish('built', DONE);
    carnet.agents.create(session, {
      name: 'it',
      task: 't',
      kind: 'review',
      cold: true,
      mission: 'Look.',
      target: 'built',
      ...(loop ? { job: 1 } : {}),
    });
    const recommendedThen = { then: 'resume source', reason: 'one rework round is needed' };
    finish('it', VERDICT, { findings: [{ ...FINDING, route: 'send back' }], recommendedThen });
    expect(carnet.agents.require(session, 'it').recommendedThen).toEqual(recommendedThen);
    carnet.findings.decideAndClose(session, 'it', [{ n: 1, decision: 'sent' }]);
    finish('built', DONE);
    carnet.agents.step(session, { name: 'it', step: 'answered', next: 'running' });
    finish('it', VERDICT);
    expect(carnet.agents.require(session, 'it').recommendedThen).toBeNull();
    expect(leading()).toBe('close');
  },
);

test('a verify with nothing left to decide closes as it hands in', () => {
  const { agent } = handIn({ kind: 'verify', report: VERDICT });
  expect(agent().status).toBe('closed');
});

test('a review that needs rework and recorded no finding still leads with Send back', () => {
  const report = '## Verdict\n\nNeeds rework\n';
  const { carnet, session, agent } = handIn({ kind: 'review', report, target: 'built' });
  expect(nextOptions(carnet, session, agent())[0]?.type).toBe('send-back');
});

test.each(CASES.filter(([name]) => /^(clean|research without)/.test(name)))(
  'recommending inject for a %s is ignored, saying why',
  (_, input) => {
    const recommendedThen = { then: 'inject', reason: 'short' };
    const { agent, ignored } = handIn(input, { recommendedThen });
    expect(ignored).toBe(
      'recommended inject ignored: the report has no "## For the main" section to inject',
    );
    expect(agent().recommendedThen).toBeNull();
  },
);

test.each(CASES)('Inject is offered for a %s only with something to inject', (_, input) => {
  const { carnet, session, agent } = handIn(input);
  const injectable = input.report === ANSWER || input.report === PLAN;
  const offered = nextOptions(carnet, session, agent()).map((item) => item.type);
  if (!injectable) {
    expect(offered).not.toContain('inject');
    expect(offered).not.toContain('summarize');
    expect(nextSteps(carnet, session, agent()) ?? '').not.toContain('agent_inject');
  } else if (input.kind === 'research') {
    expect(offered).toContain('inject');
  }
});
