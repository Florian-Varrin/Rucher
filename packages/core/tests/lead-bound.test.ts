import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vite-plus/test';
import { createWorkspace, openWorkspaceCarnet, prepareServerNew } from '../src/index.ts';
import { bindLead, LEAD_RULES } from '../src/mcp/lead.ts';
import { toolsFor } from '../src/mcp/tools.ts';
import { startLeader } from '../src/orchestrator.ts';
import { tempDirectory } from './helpers.ts';

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
    cwd,
    stdio: 'ignore',
  });

// Two jobs: `alpha` and its review `check` in one, `apart` in the other.
function setup() {
  const root = tempDirectory('lead-bound-');
  const env: NodeJS.ProcessEnv = {
    RUCHER_HOME: join(root, 'rucher'),
    CLAUDE_CONFIG_DIR: join(root, 'claude'),
    CLAUDE_CODE_TMPDIR: join(root, 'claude-tmp'),
  };
  const repo = join(root, 'shop-0');
  mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'develop');
  writeFileSync(join(repo, 'README.md'), 'shop\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'first');
  const carnet = openWorkspaceCarnet(createWorkspace('shop', { env, repos: [repo] }), { env });
  const session = prepareServerNew(carnet, {
    kind: 'active',
    name: 'cart',
    harness: 'claude-code',
    env,
  }).session.id;
  const create = (name: string, job: string, more: object = {}) =>
    carnet.agents.create(session, {
      name,
      job,
      task: 't',
      kind: 'research',
      mission: 'Look.',
      ...more,
    });
  create('alpha', 'cart pages');
  create('apart', 'search index', { kind: 'implement' });
  const report = join(root, 'apart.md');
  writeFileSync(report, 'Done.\n');
  carnet.agents.finishWith(session, 'apart', { reportPath: report });
  const job = carnet.agents.require(session, 'alpha').job!;
  const other = carnet.agents.require(session, 'apart').job!;
  // A review of this job that acts on the other job's agent.
  create('check', 'cart pages', { kind: 'review', target: 'apart', mission: 'Review.' });
  const lead = startLeader(carnet, session, job);
  const call = (name: string, args: Record<string, unknown>) => {
    const tool = toolsFor('server').find((one) => one.name === name)!;
    bindLead(carnet, lead, tool, args);
    return args;
  };
  return { carnet, session, job, other, lead, call };
}

// The tools that are the session's, or an agent's, to call.
const REFUSED = [
  'job_destination',
  'job_start',
  'job_allow',
  'launch_prepare',
  'agent_done',
  'discussion_propose',
  'queue_reorder',
  'table_set',
  'table_clear',
  'session_new',
  'session_list',
  'session_archive',
  'session_resume_info',
  'pass_to_session',
  'launch_dismiss',
  'ref_remove',
  'session_find',
];

// Every parameter that acts on something, with a value from outside the job.
function outside(other: number): [tool: string, param: string, args: object][] {
  const launch = { task: 't', kind: 'research', mission: 'm' };
  const named = [
    'agent_report',
    'agent_questions',
    'agent_answer',
    'agent_inject',
    'agent_modify',
    'agent_promote',
    'agent_step',
    'agent_drop',
    'agent_compact',
    'review_findings',
    'review_decide',
    'plan_save',
    'agent_interrupt',
    'unblock',
    'ref_add',
    'ref_list',
    'agent_brief',
    'agent_update',
  ].map((tool): [string, string, object] => [tool, 'name', { name: 'apart', decisions: [] }]);
  return [
    ...named,
    ['agent_create', 'name', { ...launch, name: 'apart' }],
    ['agent_create', 'job', { ...launch, name: 'n', job: other }],
    ['agent_create', 'target', { ...launch, name: 'n', target: 'apart' }],
    [
      'agent_create',
      'attachments',
      { name: 'n', attachments: [{ type: 'for_main', agent: 'apart' }] },
    ],
    [
      'agent_create',
      'attachments',
      { name: 'n', attachments: [{ type: 'findings', review: 'apart', n: [1] }] },
    ],
    [
      'agent_create',
      'attachments',
      { name: 'n', attachments: [{ type: 'deliverable', agent: 'apart', section: 'report' }] },
    ],
    ['agent_create', 'isolated', { name: 'n', isolated: '/elsewhere' }],
    ['agent_create', 'sandbox', { name: 'n', sandbox: '/elsewhere' }],
    ['agent_create', 'spec', { name: 'n', spec: { folder: '/elsewhere' } }],
    ['launch_propose', 'name', { ...launch, name: 'apart' }],
    ['launch_propose', 'job', { ...launch, name: 'n', job: other }],
    ['launch_propose', 'target', { ...launch, name: 'n', target: 'apart' }],
    [
      'launch_propose',
      'attachments',
      { name: 'n', attachments: [{ type: 'for_main', agent: 'apart' }] },
    ],
    ['agent_promote', 'new_name', { name: 'alpha', new_name: 'apart' }],
    ['agent_create', 'destination', { ...launch, name: 'x', destination: { name: 'b' } }],
    ['launch_propose', 'destination', { ...launch, name: 'x', destination: { name: 'b' } }],
    ['agent_promote', 'target', { name: 'alpha', target: 'apart' }],
    ['agent_promote', 'isolated', { name: 'alpha', isolated: '/elsewhere' }],
    ['agent_step', 'after', { name: 'alpha', step: 'later_after', after: 'apart' }],
    [
      'review_decide',
      'decisions',
      { name: 'alpha', decisions: [{ n: 1, decision: 'fix', agent: 'apart' }] },
    ],
    ['agent_apply', 'agents', { agents: ['alpha', 'apart'] }],
    ['agent_commit', 'name', { name: 'apart' }],
    ['agent_resume', 'names', { names: ['apart'] }],
    ['agent_interrupt', 'job', { job: other }],
    ['unblock', 'job', { job: other, choice: 'resume' }],
    ['agent_update', 'blocked_on', { name: 'alpha', blocked_on: 'apart' }],
    ['log_event', 'agent', { type: 'note', agent: 'apart' }],
    ['spec_read', 'agent', { ref: 'r', agent: 'apart' }],
    ['job_rename', 'job', { job: other, title: 'x y' }],
    ['job_done', 'job', { job: other, summary: 'x' }],
  ];
}

// Text, choices and numbers: they name nothing the job bounds.
const FREE = new Set(
  `task kind from then base_commit cold fork model harness person effort load level mission why done budget
  deliver repo preset mode text content base status note pass_up reason step commit link next words
  session section full echo answers all override ref folder index type limit path title focus pick
  summary commit part choice feedback unapply search`.split(/\s+/),
);
// Acts on a report file: its own test below.
const APART = new Set(['report_path']);

describe('the bound of an orchestrator to its job', () => {
  test('every tool of a server session has a rule or is refused', () => {
    for (const tool of toolsFor('server')) {
      const rules = LEAD_RULES[tool.name];
      expect([tool.name, !!rules]).toEqual([tool.name, !REFUSED.includes(tool.name)]);
      if (!rules) continue;
      const without = Object.keys(tool.schema.shape).filter((key) => !(key in rules.params));
      // A report moves only by the agent that writes it.
      expect([tool.name, without]).toEqual([
        tool.name,
        tool.name === 'agent_update' ? ['report_path'] : [],
      ]);
    }
  });

  test('every parameter that acts on something is tried from outside', () => {
    const tried = new Set(outside(0).map(([tool, param]) => `${tool}.${param}`));
    const acting = Object.entries(LEAD_RULES).flatMap(([tool, { params }]) =>
      Object.keys(params)
        .filter((param) => !FREE.has(param) && !APART.has(param))
        .map((param) => `${tool}.${param}`),
    );
    expect(acting.filter((one) => !tried.has(one))).toEqual([]);
  });

  test('each is refused', () => {
    const { call, other } = setup();
    for (const [tool, param, args] of outside(other)) {
      expect(
        () => call(tool, structuredClone(args) as Record<string, unknown>),
        `${tool}.${param}`,
      ).toThrow(/leads job|never waits/);
    }
  });

  test('a tool or a parameter without a rule is refused', () => {
    const { call, job, lead } = setup();
    for (const tool of REFUSED) {
      expect(() => call(tool, {}), tool).toThrow(`leads job ${job} only`);
    }
    expect(() => call('agent_modify', { name: 'alpha', text: 'x', elsewhere: 1 })).toThrow(
      'agent_modify with elsewhere',
    );
    expect(() => call('agent_update', { name: lead.name, report_path: '/x' })).toThrow(
      'agent_update with report_path',
    );
  });

  test('the start of a name is resolved before it is checked', () => {
    const { call } = setup();
    expect(() => call('agent_report', { name: 'apa' })).toThrow('agent apart is not of it');
    expect(call('agent_report', { name: 'alp' })).toEqual({ name: 'alpha' });
  });

  test('a gesture on a review is bound by what it reviews', () => {
    const { call } = setup();
    const refused = /agent apart is not of it/;
    for (const decision of ['sent', 'promoted']) {
      expect(() =>
        call('review_decide', { name: 'check', decisions: [{ n: 1, decision }] }),
      ).toThrow(refused);
    }
    expect(() => call('agent_step', { name: 'check', step: 'sent_back' })).toThrow(refused);
    expect(() => call('agent_promote', { name: 'check', kind: 'implement' })).toThrow(refused);
    // What only acts on the review itself goes through.
    expect(() =>
      call('review_decide', { name: 'check', decisions: [{ n: 1, decision: 'ignored' }] }),
    ).not.toThrow();
    expect(() => call('agent_modify', { name: 'check', text: 'x' })).not.toThrow();
  });
});
