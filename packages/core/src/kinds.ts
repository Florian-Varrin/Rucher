import { rucherPaths } from '@rucher/system';
import type { EnrichedAgentView } from './status/view.ts';
import { type NextOptionData, RucherError } from '@rucher/protocol';
import type { AnswerInput, Agent, Discussion, Finding, Question, Session } from '@rucher/carnet';
import { agentAccess, deliverablesOf, shortId } from '@rucher/carnet';
import { agentTag } from '@rucher/render';
import { lenientSetting } from '@rucher/config';
import {
  answerText,
  createText,
  decideResultText,
  findingsText as findingsTextOf,
  type FindingsTextInput,
  injectText,
  NOTHING_TO_APPLY,
  openQuestionsText as openQuestionsTextOf,
  readOnlyPathsText,
  type ReportSummary,
  renderReportSummary,
} from '@rucher/render';
import type { DecideResult } from './actions/findings.ts';
import type { CreateResult } from './actions/launch.ts';
import type { InjectInput } from './actions/report.ts';
import type { Carnet } from './carnet.ts';
import { FOR_MAIN_SECTIONS, PLAN_SECTIONS, answeredPlan, planAsAnswered } from './brief.ts';
import { absolute, inside } from './guard.ts';
import { contextFiles } from './harnesses/registry.ts';
import {
  applicableRoutes,
  nextSteps,
  nextThen,
  planApproval,
  runAfterClose,
} from './next-steps.ts';
import { recommendedThenOf } from './plan-choice.ts';
import type { StepRunHost } from './step-run.ts';
import { nextOptions } from './next-options.ts';
import { runStepOf } from './chain-steps.ts';
import { runsAgents } from './agent-runtime.ts';
import { extractSection, firstLines, hasSection, planSteps } from './report.ts';
import { reportWithPlan } from './plans.ts';

// A fork must start even when a config file is broken, so the hint reads it leniently.
export function numberSetting(
  carnet: Pick<Carnet, 'env' | 'workspace'>,
  key: string,
): number | undefined {
  const paths = rucherPaths(carnet.env);
  const value = lenientSetting(paths.config, carnet.workspace, key, paths.state);
  return typeof value === 'number' ? value : undefined;
}

const DEFAULT_COMPACT_ABOVE = 200_000;
const HARNESS_SHARE = 80;
/** 80 % of compactAt: when an agent is asked to update its notes. */
export const COMPACT_AT_PERCENT = 80;

/** The harness's limit: the gauge's compactAt, else its window. */
export function compactLimit(gauge: {
  compactAt?: number | undefined;
  window?: number | undefined;
}): number | undefined {
  return gauge.compactAt ?? gauge.window;
}

/** The lower of `context.compactAbove` and 80 % of the harness's limit. */
export function softCompactThreshold(
  compactAbove: number | undefined,
  gauge: { compactAt?: number | undefined; window?: number | undefined },
): number {
  const setting = compactAbove ?? DEFAULT_COMPACT_ABOVE;
  const limit = compactLimit(gauge);
  if (limit === undefined) return setting;
  return Math.min(setting, (limit * HARNESS_SHARE) / 100);
}

export function pastSoftCompact(
  tokens: number,
  compactAbove: number | undefined,
  gauge: { compactAt?: number | undefined; window?: number | undefined },
): boolean {
  return tokens > softCompactThreshold(compactAbove, gauge);
}

/** Whether a context passed 80 % of compactAt. */
export function pastCompactAtShare(tokens: number, compactAt: number): boolean {
  return tokens > (compactAt * COMPACT_AT_PERCENT) / 100;
}

export function permissionModeSetting(carnet: Carnet): 'default' | 'auto' {
  const paths = rucherPaths(carnet.env);
  const value = lenientSetting(paths.config, carnet.workspace, 'autonomy.permissions', paths.state);
  return value === 'auto' ? 'auto' : 'default';
}

export function promptSuggestionsSetting(carnet: Pick<Carnet, 'env' | 'workspace'>): boolean {
  const paths = rucherPaths(carnet.env);
  return (
    lenientSetting(paths.config, carnet.workspace, 'sessions.promptSuggestions', paths.state) ===
    true
  );
}

export function coldAboveSetting(carnet: Pick<Carnet, 'env' | 'workspace'>): number | undefined {
  return numberSetting(carnet, 'context.coldAbove');
}

export function contextSettings(carnet: Pick<Carnet, 'env' | 'workspace'>): {
  coldAbove?: number | undefined;
  compactAbove?: number | undefined;
  compactAt?: number | undefined;
  harnessMemory: boolean;
} {
  const { config, state } = rucherPaths(carnet.env);
  return {
    coldAbove: coldAboveSetting(carnet),
    compactAbove: numberSetting(carnet, 'context.compactAbove'),
    compactAt: numberSetting(carnet, 'context.compactAt'),
    harnessMemory:
      lenientSetting(config, carnet.workspace, 'context.harnessMemory', state) === true,
  };
}

export function mainContext(
  carnet: Carnet,
  sessionId: string,
): { tokens: number; coldAbove?: number | undefined } | undefined {
  const session = carnet.sessions.get(sessionId);
  if (!session) return undefined;
  const files = contextFiles(session);
  const transcript = files
    ?.transcriptFiles({ ...session, id: session.harnessRef ?? session.id }, carnet.env)
    .find((path) => path.endsWith('.jsonl'));
  const tokens = transcript ? files?.lastContext?.(transcript) : undefined;
  if (!tokens) return undefined;
  return { tokens, coldAbove: coldAboveSetting(carnet) };
}

// Files a task names that its read-only agent will be refused to write: outside the workspace,
// where a path is more likely asked for than given to read.
function refusedPaths(carnet: Carnet, agent: Agent, asked: string): string[] {
  const workspace = carnet.workspace;
  if (!workspace || agent.sandbox || agentAccess(agent) !== 'read-only') return [];
  const own = [workspace.runDirectory, ...workspace.repos.map((repo) => repo.path)];
  const named = asked.match(/(?<![\w.:/~-])~?(\/[\w.@-]+)+\.\w+/g) ?? [];
  return [...new Set(named)].filter(
    (path) => !own.some((folder) => inside(absolute(path, '/'), folder)),
  );
}

export function createAgentText(
  carnet: Carnet,
  session: string,
  result: CreateResult,
  asked = '',
): string {
  const server = runsAgents(carnet, session);
  const refused = server ? refusedPaths(carnet, result.agent, asked) : [];
  const text = createText({
    ...result,
    job: result.agent.job === null ? undefined : carnet.jobs.require(session, result.agent.job),
    workspace: carnet.workspace?.name,
    mainContext: result.cold ? undefined : mainContext(carnet, session),
    server,
    worksIn: server ? (result.agent.isolatedSpace ?? undefined) : undefined,
  });
  return refused.length ? `${text}\n${readOnlyPathsText(result.agent.name, refused)}` : text;
}

function requireAgent(carnet: Carnet, session: string, name: string): Agent {
  const agent = carnet.agents.get(session, name);
  if (!agent) throw new RucherError('AGENT_NOT_FOUND', `No agent "${name}" in this session`);
  return agent;
}

// The human reads a report from another terminal, so the asking session isn't always the most
// recently active one: every open session is searched, and an open agent wins over a closed homonym.
export function locateAgent(carnet: Carnet, name: string): { session: Session; agent: Agent } {
  const found = carnet.sessions.list({ includeTemp: true }).flatMap((session) => {
    const agent = carnet.agents.get(session.id, name);
    return agent ? [{ session, agent }] : [];
  });
  const open = found.filter((entry) => entry.agent.status !== 'closed');
  const only = found.length === 1 ? found[0] : open.length === 1 ? open[0] : undefined;
  if (only) return only;
  if (found.length === 0) {
    throw new RucherError(
      'AGENT_NOT_FOUND',
      `No agent "${name}" in the open sessions of this workspace`,
    );
  }
  const labels = found.map((entry) => entry.session.name ?? shortId(entry.session.id));
  throw new RucherError(
    'AGENT_AMBIGUOUS',
    `"${name}" is in several sessions: ${labels.join(', ')}; pass --session`,
  );
}

// The named agent (or the only one starting with it), else the first of Waiting on the user, so the
// model never sorts the queue itself.
export function nextAgent(carnet: Carnet, session: string, prefix?: string): string | undefined {
  if (!prefix) {
    const row = carnet.sessions.get(session);
    return row && carnet.status.session(row).waiting[0]?.name;
  }
  if (carnet.agents.get(session, prefix)) return prefix;
  const matches = carnet.agents
    .list(session, { includeClosed: true })
    .filter((agent) => agent.name.startsWith(prefix))
    .map((agent) => agent.name);
  const names = [...new Set(matches)];
  if (names.length === 1) return names[0];
  if (names.length === 0) {
    throw new RucherError('AGENT_NOT_FOUND', `No agent "${prefix}" in this session`);
  }
  throw new RucherError('AGENT_AMBIGUOUS', `"${prefix}" matches ${names.join(', ')}: which one?`);
}

function discussedNumbers(carnet: Carnet, agent: Agent, item: Discussion['item']): number[] {
  return carnet.discussions
    .openOf(agent.id)
    .filter((discussion) => discussion.item === item)
    .map((discussion) => discussion.n);
}

export interface QuestionsView {
  agent: Agent;
  questions: Question[];
  // Numbers of the questions under discussion.
  discussing: number[];
}

// Without all, the open questions only.
export function questionsView(
  carnet: Carnet,
  session: string,
  name: string,
  all = false,
): QuestionsView {
  const agent = requireAgent(carnet, session, name);
  return {
    agent,
    questions: carnet.questions.list(session, name, !all),
    discussing: discussedNumbers(carnet, agent, 'question'),
  };
}

export function openQuestionsText(carnet: Carnet, session: string, name: string): string {
  const view = questionsView(carnet, session, name);
  return openQuestionsTextOf(name, view.questions, view.discussing);
}

export function answerQuestionsText(
  carnet: Carnet,
  session: string,
  name: string,
  answers: readonly AnswerInput[],
): string {
  return answerText(carnet.agents.answer(session, name, answers));
}

export function injectReport(
  carnet: Carnet,
  session: string,
  name: string,
  input: InjectInput & { echo?: boolean | undefined },
): string {
  return injectText(carnet.agents.inject(session, name, input), input.echo);
}

const firstParagraph = (text: string | undefined, max: number): string[] =>
  firstLines(text?.split(/\n\s*\n/)[0], max);

const TOP_LEVEL_ITEM = /^(-|\*|\d+\.)\s|^\*\*/;

function topLevelItems(text: string | undefined, max: number): string[] {
  return firstLines(
    text
      ?.split('\n')
      .filter((line) => TOP_LEVEL_ITEM.test(line))
      .join('\n'),
    max,
  );
}

export type EnrichedReportSummary = ReportSummary & {
  agent: EnrichedAgentView;
  options: NextOptionData[];
};

export function summarizeReport(
  carnet: Carnet,
  session: string,
  name: string,
  host?: StepRunHost,
): EnrichedReportSummary {
  const agent = requireAgent(carnet, session, name);
  const report = reportWithPlan(carnet, agent);
  if (report === undefined || !agent.reportPath) {
    throw new RucherError('REPORT_MISSING', `${name} has no report yet`);
  }
  const section = (...names: string[]) => extractSection(report, names);
  const handed = deliverablesOf(agent);
  const summary: EnrichedReportSummary = {
    agent: carnet.status.agent(agent),
    reportPath: agent.reportPath,
    step: runStepOf(carnet, agent),
    recommendedThen: recommendedThenOf(carnet, agent) ?? undefined,
    next: nextSteps(carnet, session, agent, host),
    options: nextOptions(carnet, session, agent),
  };
  // One agent is never what to recommend for several steps.
  if (planApproval(carnet, session, agent, host)) {
    summary.options = summary.options.map((option) => ({ ...option, recommended: false }));
  }
  const then = nextThen(carnet, session, agent);
  if (then.length > 0) summary.then = then;
  // Its deliverable was never made: what stopped it is all there is to read.
  if (agent.status === 'blocked') {
    summary.blocked = firstLines(section('blocked'), 6);
    return summary;
  }
  if (handed.includes('report')) {
    summary.report = {
      forMain: firstLines(section(...FOR_MAIN_SECTIONS), 15),
      gaps: firstLines(section('gaps'), 3),
    };
  }
  if (handed.includes('plan')) {
    const plan = section(...PLAN_SECTIONS);
    const steps = planSteps(plan);
    const understanding = section('understanding');
    summary.plan =
      steps.length > 0
        ? { understanding: firstParagraph(understanding, 5), steps }
        : { understanding: firstLines(understanding, 15), steps, first: firstLines(plan, 1)[0] };
  }
  const asked = carnet.questions.list(session, name);
  if (asked.length > 0) {
    const open = asked.filter((question) => question.answer === null).length;
    summary.questions = { open, total: asked.length };
  }
  if (handed.includes('findings')) {
    const pending = carnet.findings.list(session, name, 'open');
    const count = (keep: (finding: Finding) => boolean) => pending.filter(keep).length;
    summary.findings = {
      verdict: firstLines(section('verdict'), 1),
      pending: {
        blocking: count((finding) => finding.severity === 'blocking'),
        to_fix: count((finding) => finding.severity === 'to_fix'),
        suggestion: count((finding) => finding.severity === 'suggestion'),
      },
      toRoute: count((finding) => finding.decision === 'fix'),
      deferred: count((finding) => finding.decision === 'deferred'),
      notVerified: firstLines(section('not verified'), 3),
    };
  }
  if (handed.includes('changes')) {
    summary.changes = {
      done: topLevelItems(section('done'), 8),
      deviations: firstLines(section('deviations'), 6),
      risks: firstLines(section('risks'), 6),
      commitMessage: firstLines(section('commit message')?.replace(/```\w*/g, ''), 1),
      ...(agent.nothingToApply ? { nothingToApply: NOTHING_TO_APPLY } : {}),
    };
  }
  const contractSections = [
    ...FOR_MAIN_SECTIONS,
    ...PLAN_SECTIONS,
    'understanding',
    'done',
    'verdict',
  ];
  if (!hasSection(report, contractSections)) {
    summary.excerpt = firstLines(report.replace(/^#[^\n]*\n/, ''), 10);
  }
  return summary;
}

export function reportSummary(carnet: Carnet, session: string, name: string): string {
  return renderReportSummary(summarizeReport(carnet, session, name));
}

export interface ReportDocument {
  text: string;
  path: string;
}

// What the human reads in full before validating: the plan as written, each question beside its answer.
export function reportDocument(carnet: Carnet, session: string, name: string): ReportDocument {
  const agent = requireAgent(carnet, session, name);
  const report = reportWithPlan(carnet, agent);
  if (report === undefined || !agent.reportPath) {
    throw new RucherError('REPORT_MISSING', `${name} has no report yet`);
  }
  let plan: string | undefined;
  if (deliverablesOf(agent).includes('plan')) {
    const title = `${name} ${agentTag(agent)}`;
    const questions = carnet.questions.list(session, name);
    const version = carnet.plans.latest(agent.id);
    plan = version
      ? answeredPlan(title, version.content, questions)
      : planAsAnswered(title, report, questions);
  }
  return { text: plan ?? report.trimEnd(), path: agent.reportPath };
}

export function findingsView(carnet: Carnet, session: string, name: string): FindingsTextInput {
  const agent = requireAgent(carnet, session, name);
  return {
    agent,
    all: carnet.findings.list(session, name),
    open: carnet.findings.list(session, name, 'open'),
    discussed: discussedNumbers(carnet, agent, 'finding'),
    routes: applicableRoutes(carnet, session, agent),
    inRun: runStepOf(carnet, agent)?.current === true,
  };
}

export function findingsText(
  carnet: Carnet,
  session: string,
  name: string,
  openOnly: boolean,
): string {
  return findingsTextOf(findingsView(carnet, session, name), openOnly);
}

export function decideResultTextOf(carnet: Carnet, result: DecideResult): string {
  // Deferred findings keep the reviewer open, and go to the next step's brief all the same.
  const after = result.step ? runAfterClose(carnet, result.agent, result.step) : undefined;
  const server =
    result.effects.some((effect) => effect.type === 'wake') ||
    (result.outcome === 'promoting' && runsAgents(carnet, result.agent.session));
  return decideResultText({ ...result, server }, after);
}
