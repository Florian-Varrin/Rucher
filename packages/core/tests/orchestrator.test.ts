import { toolPayload } from './guard-helpers.ts';
import { writeFileSync } from 'node:fs';
import { expect, test } from 'vite-plus/test';
import { agentTag, HEAVY_COMMAND_RULE } from '@rucher/render';
import { agentCallContext, prepareAgentStart } from '../src/agent-runtime.ts';
import { checkToolCall } from '../src/guard.ts';
import { subagentVerdict } from '../src/hook/post-tool-use.ts';
import { forkStartContext, pendingList, reportDocument } from '../src/index.ts';
import { summarizeReport } from '../src/kinds.ts';
import { renderBrief } from '../src/mcp/brief.ts';
import { agentNotes } from '../src/notes.ts';
import { leadBriefText, startLeader } from '../src/orchestrator.ts';
import { resumeContext, resumeSummary } from '../src/resume.ts';
import { resumeRefusal } from '../src/resume-all.ts';
import { SESSION, withSession } from './helpers.ts';
import { globalConfigPath } from '@rucher/config';
import { rucherPaths } from '@rucher/system';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const writeReport = (path: string) => writeFileSync(path, '# conductor\n\n## Done\n\nDone.\n');

function led() {
  const made = withSession();
  const { carnet } = made;
  const { id: job } = carnet.jobs.open(SESSION, 'Cache');
  const agent = carnet.jobs.startOrchestrator(SESSION, {
    name: 'conductor',
    job,
    task: 'lead the cache job',
  });
  carnet.jobs.handToOrchestrator(SESSION, job, { words: 'go', source: 'message' });
  return { ...made, job, agent };
}

const session = (carnet: ReturnType<typeof led>['carnet']) => carnet.sessions.require(SESSION);

test('the status views show an agent without a kind as an orchestrator', () => {
  const { carnet, job } = led();
  const view = carnet.status.session(session(carnet));
  expect(view.agents[0]).toMatchObject({
    name: 'conductor',
    role: 'orchestrator',
    kind: 'orchestrator',
    abbr: 'orc',
    state: 'working',
  });
  expect(view.jobs[0]).toMatchObject({ id: job, owner: 'session', lead: 'orchestrator' });
  expect(carnet.status.render(session(carnet))).toContain('[orc] conductor');
  expect(agentTag(carnet.agents.require(SESSION, 'conductor'))).toBe('[orc]');
});

test('its brief, its start and resume hold no contract', () => {
  const { carnet, agent } = led();
  const brief = carnet.brief(SESSION, 'conductor');
  expect(brief).toMatchObject({ kind: 'orchestrator' });
  expect(brief.contract).toBeUndefined();
  expect(renderBrief(brief)).toContain('(orchestrator)');
  expect(forkStartContext(agent)).toBeUndefined();
  for (const cold of [false, true]) {
    const start = prepareAgentStart(carnet, agent, session(carnet), { cold });
    expect(start.access).toBe('read-only');
    if (cold) expect(start.systemAppend).toContain(HEAVY_COMMAND_RULE);
    expect(start.firstMessage()).toContain('conductor');
  }
  expect(resumeSummary(carnet, session(carnet))).toContain('1 running');
  expect(resumeContext(carnet, session(carnet))).toContain('conductor');
});

test('it reads as read-only for its notes and for what it writes', () => {
  const { carnet, agent, root } = led();
  const { access, context } = agentCallContext(carnet, agent.id);
  expect(access).toBe('read-only');
  expect(context.label).toBe('the orchestrator contract');
  expect(context.notes).toBe(agentNotes(carnet.workspace!, agent));
  expect(context.notes).toBeDefined();
  const write = (filePath: string) =>
    checkToolCall(access, { action: 'write-file', filePath }, context).allow;
  expect(write(context.notes!)).toBe(true);
  expect(write(`${root}/api/index.ts`)).toBe(false);
});

test('what it waits on lists, reports and exports without a kind', () => {
  const { carnet, root } = led();
  const report = `${root}/conductor.md`;
  writeReport(report);
  carnet.agents.finish(SESSION, 'conductor', { reportPath: report, hasQuestions: true });
  carnet.questions.add(SESSION, 'conductor', [{ text: 'Commit too?', recommendation: 'No' }]);
  const item = `question:${carnet.agents.require(SESSION, 'conductor').id}:1`;
  carnet.passedUp.mark(SESSION, item, { by: 'orchestrator', why: 'not said' });
  const list = pendingList(carnet, SESSION, []);
  expect(list.items[0]).toMatchObject({ id: item, passedUp: { by: 'orchestrator' } });
  expect(summarizeReport(carnet, SESSION, 'conductor').agent.role).toBe('orchestrator');
  expect(reportDocument(carnet, SESSION, 'conductor').text).toContain('Done.');
  expect(carnet.search.find('lead cache').sessions).toHaveLength(1);
});

test('stopped, it resumes like any agent, and it takes the least room', () => {
  const { carnet, agent } = led();
  carnet.db.exec("UPDATE sessions SET mode = 'server', interface = 'rucher'");
  carnet.agents.markStopped(agent.id, { kind: 'down', cause: 'server restarted' });
  expect(resumeRefusal(carnet, agent.id)).toBeUndefined();
  expect(carnet.status.session(session(carnet)).agents[0]).toMatchObject({
    state: 'down',
    level: 1,
  });
});

test('answered, it still lists, reports and can be dropped', () => {
  const { carnet, root } = led();
  const report = `${root}/conductor.md`;
  writeReport(report);
  carnet.agents.finish(SESSION, 'conductor', { reportPath: report, hasQuestions: true });
  carnet.questions.add(SESSION, 'conductor', [{ text: 'Commit too?', recommendation: 'No' }]);
  carnet.agents.answer(SESSION, 'conductor', [{ n: 1, answer: 'No' }]);
  expect(pendingList(carnet, SESSION, []).items).toHaveLength(1);
  expect(summarizeReport(carnet, SESSION, 'conductor').then ?? []).toEqual([]);
  carnet.agents.drop(SESSION, 'conductor');
  expect(carnet.status.session(session(carnet)).jobs).toEqual([]);
});

test('an orchestrator ending its turn is not told to hand in', () => {
  const { carnet, job } = led();
  carnet.agents.drop(SESSION, 'conductor');
  const lead = startLeader(carnet, SESSION, job);
  expect(lead.status).toBe('running');
  expect(carnet.agents.stopNudge(lead.id)).toBeUndefined();
});

test('the orchestrator that replaces another does not take its name', () => {
  const { carnet, job } = led();
  carnet.agents.drop(SESSION, 'conductor');
  const first = startLeader(carnet, SESSION, job);
  carnet.agents.drop(SESSION, first.name);
  expect(startLeader(carnet, SESSION, job).name).toBe(`${first.name}-2`);
});

test('the hook of a subagent bound to it closes writes', () => {
  const { carnet, root } = led();
  const write = subagentVerdict(
    carnet,
    toolPayload({
      session_id: SESSION,
      agent_id: 'sub-1',
      agent_type: 'fork',
      tool_name: 'Write',
      file_path: `${root}/api/index.ts`,
    }),
    [],
    ['conductor'],
  );
  expect(write).toMatchObject({ allow: false, rule: 'write-read-only' });
});

test('a second hand-in does not carry the mark of the first', () => {
  const { carnet, root } = led();
  const report = `${root}/conductor.md`;
  writeReport(report);
  const handIn = () =>
    carnet.agents.finish(SESSION, 'conductor', { reportPath: report, hasQuestions: false });
  const item = () => pendingList(carnet, SESSION, []).items[0]!;
  handIn();
  carnet.passedUp.mark(SESSION, item().id, { by: 'main', why: 'first reason' });
  expect(item().passedUp).toMatchObject({ why: 'first reason' });
  const { id } = item();
  carnet.agents.update(SESSION, 'conductor', { status: 'running' });
  handIn();
  expect(item().id).toBe(id);
  expect(item().passedUp).toBeUndefined();
});

test('it is never promoted, and keeps leading', () => {
  const { carnet, job } = led();
  expect(() => carnet.agents.promote(SESSION, 'conductor', { kind: 'implement' })).toThrow(
    'never promoted',
  );
  expect(carnet.jobs.require(SESSION, job).owner).toBe('orchestrator');
});

test('the orchestrator knows run.allowed and its pick is the launch reason', () => {
  const { carnet, job } = led();
  const path = globalConfigPath(rucherPaths(carnet.env).config);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify({ run: { allowed: ['claude-code/sonnet'] } }));
  expect(leadBriefText(carnet, carnet.agents.require(SESSION, 'conductor'))).toContain(
    'When nothing names a run, pick one of: claude-code/sonnet',
  );
  const created = carnet.agents.create(SESSION, {
    name: 'led-look',
    task: 't',
    kind: 'review',
    target: 'main',
    mission: 'Check it',
    job,
    pick: { model: 'sonnet' },
  });
  expect(created.sources.model).toBe('the orchestrator');
  expect(() =>
    carnet.agents.create(SESSION, {
      name: 'led-out',
      task: 't',
      kind: 'review',
      target: 'main',
      mission: 'Check it',
      job,
      pick: { model: 'opus' },
    }),
  ).toThrow(/not in run.allowed/);
});
