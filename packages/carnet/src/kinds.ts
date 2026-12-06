import type { AnswerResult } from './actions/agents.ts';
import type { DecideResult, TriageInput } from './actions/findings.ts';
import type { CreateResult, PromoteResult } from './actions/launch.ts';
import type { InjectInput, InjectResult } from './actions/report.ts';
import type { RecommendedThen } from './agent-json.ts';
import type { Agent } from './agents.ts';
import type { Carnet } from './carnet.ts';
import { FOR_MAIN_SECTIONS, PLAN_SECTIONS, planAsAnswered } from './brief.ts';
import { lenientSetting } from './config/profiles.ts';
import { sourceLabel } from './config/resolve.ts';
import { CarnetError } from './errors.ts';
import { hostById } from './hosts/host.ts';
import { agentTag, kindDefOf } from './kind-registry.ts';
import { deliverablesOf } from './end-steps.ts';
import { applicableRoutes, nextSteps, runAfterClose } from './next-steps.ts';
import { runLabel, type RunStep, runStepOf } from './workflow-steps.ts';
import { type Discussion, underDiscussionText } from './discussions.ts';
import { type Finding, formatFinding, isOpen, recommendedRoute } from './findings.ts';
import type { AnswerInput, Question } from './questions.ts';
import { extractSection, firstLines, hasSection, planSteps, readReport } from './report.ts';
import { type Session, shortId } from './sessions.ts';
import { EMOJI } from './status/model.ts';
import { renderReportHeader } from './status/render.ts';
import type { AgentView } from './status/view.ts';
import { formatTokens } from './usage.ts';

const article = (kind: string) => (/^[aeiou]/.test(kind) ? `an ${kind}` : `a ${kind}`);

// Reaches a fork through its start hook, so the main never pastes contracts into launch prompts.
export function forkStartContext(
  agent: Pick<Agent, 'name' | 'kind' | 'kindDef'>,
): string | undefined {
  const contract = kindDefOf(agent).contract;
  if (!contract) return undefined;
  return `You are agent \`${agent.name}\`, ${article(agent.kind)} agent. Your contract:\n\n${contract}\n\n\`agent_brief\` with your name gives it again, with what the main attached.`;
}

/** The Agent call that launches a started agent, in the mode it started in. */
export function launchText(agent: Agent): string {
  const prompt = `prompt starting "You are agent \`${agent.name}\`."`;
  const report = `the report path <scratchpad>/${agent.name}.md`;
  if (agent.context === 'cold') {
    const model = agent.model ? `, model ${agent.model}` : '';
    return `Launch: Agent, subagent_type rucher:${kindDefOf(agent).root}, description ${agent.name}${model}, ${prompt}, then ${report}; it reads the rest with agent_brief`;
  }
  const given = [
    agent.baseCommit && `the base commit ${agent.baseCommit}`,
    agent.worktree && `the worktree ${agent.worktree}`,
    agent.sandbox && `the sandbox ${agent.sandbox}`,
  ].filter(Boolean);
  return `Launch: Agent, subagent_type fork, description ${agent.name}, ${prompt}, then the task, "Your contract and brief: \`agent_brief\` with your name.", ${[...given, report].join(', ')}`;
}

// Only a fork inherits the main's context, so its size is the reason to suggest cold.
function mainContextLine(carnet: Carnet, sessionId: string, cold: boolean): string {
  if (cold) return '';
  const session = carnet.sessions.get(sessionId);
  if (!session) return '';
  const launch = hostById(session.host).launch;
  const transcript = launch
    ?.transcriptFiles(session, carnet.env)
    .find((path) => path.endsWith('.jsonl'));
  const tokens = transcript ? launch?.lastContext?.(transcript) : undefined;
  if (!tokens) return '';
  // A fork must start even when a config file is broken, so the hint reads it leniently.
  const coldAbove = lenientSetting(carnet.env, carnet.workspace, 'context.coldAbove');
  const above = typeof coldAbove === 'number' && tokens > coldAbove;
  return `\nMain context: ${formatTokens(tokens)}${above ? `, above context.coldAbove (${formatTokens(coldAbove)}): suggest --cold to the human` : ''}`;
}

export function createText(carnet: Carnet, session: string, result: CreateResult): string {
  const { agent, cold, run, step } = result;
  const model = cold && run.model ? `\nModel: ${run.model} (${sourceLabel(run.source)})` : '';
  const workflowLine = step ? `\n${runLabel(step)}` : '';
  const briefLine =
    agent.mission || agent.attachments?.length
      ? `\nBrief: ${agent.attachments?.length ?? 0} attachments, the agent reads it with agent_brief`
      : '';
  const extra = `${workflowLine}${agent.sandbox ? `\nSandbox: ${agent.sandbox}` : ''}${briefLine}${model}\n${launchText(agent)}${mainContextLine(carnet, session, cold)}`;
  if (!carnet.workspace || !result.reportPath) {
    return `${EMOJI.running} ${agent.name} started outside any workspace\nNo report destination: the report stays where the fork writes it${extra}`;
  }
  return `${EMOJI.running} ${agent.name} started in workspace ${carnet.workspace.name}\nReport destination: ${result.reportPath}${extra}`;
}

// Given instead of a contract when the pairing is only a guess between sibling launches.
export const AGENT_BRIEF_HINT =
  'Your contract: call `agent_brief` with the agent name your prompt gives you.';

function requireAgent(carnet: Carnet, session: string, name: string): Agent {
  const agent = carnet.agents.get(session, name);
  if (!agent) throw new CarnetError('AGENT_NOT_FOUND', `No agent "${name}" in this session`);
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
    throw new CarnetError(
      'AGENT_NOT_FOUND',
      `No agent "${name}" in the open sessions of this workspace`,
    );
  }
  const labels = found.map((entry) => entry.session.name ?? shortId(entry.session.id));
  throw new CarnetError(
    'AGENT_AMBIGUOUS',
    `"${name}" is in several sessions: ${labels.join(', ')}; pass --session`,
  );
}

// The named agent (or the only one starting with it), else the first of Waiting on you, so the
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
    throw new CarnetError('AGENT_NOT_FOUND', `No agent "${prefix}" in this session`);
  }
  throw new CarnetError('AGENT_AMBIGUOUS', `"${prefix}" matches ${names.join(', ')}: which one?`);
}

function formatQuestion(question: Question, discussed: boolean): string {
  const lines = [
    `${question.n}/${question.total} ${question.text}${discussed ? ' · 💬 discussing' : ''}`,
  ];
  if (question.context) lines.push(`  context: ${question.context}`);
  lines.push(`  recommended: ${question.recommendation}`);
  if (question.alternatives.length) {
    lines.push(`  alternatives: ${question.alternatives.join(' | ')}`);
  }
  return lines.join('\n');
}

function discussedNumbers(carnet: Carnet, agent: Agent, item: Discussion['item']): number[] {
  return carnet.discussions
    .openOf(agent.id)
    .filter((discussion) => discussion.item === item)
    .map((discussion) => discussion.n);
}

export function openQuestionsText(carnet: Carnet, session: string, name: string): string {
  const agent = requireAgent(carnet, session, name);
  const open = carnet.questions.list(session, name, true);
  if (!open.length) return `${name}: no open questions`;
  const total = open[0]?.total ?? open.length;
  const discussed = discussedNumbers(carnet, agent, 'question');
  const lines = [
    `${name}: ${open.length} of ${total} open`,
    ...open.map((question) => formatQuestion(question, discussed.includes(question.n))),
  ];
  if (discussed.length) lines.push(`next: discuss ${discussed.join(', ')}`);
  return lines.join('\n');
}

export function answerText(result: AnswerResult): string {
  const { agent, answered, later, open, total, status, discussing } = result;
  const put = later ? ` · ${later} later` : '';
  const lines = discussing.map(underDiscussionText);
  if (answered || later || !discussing.length) {
    lines.unshift(
      open || !status
        ? `answered ${answered}${put} · ${open} of ${total} open`
        : `all ${total} answered · ${EMOJI[status]} ${agent.name} ${status}`,
    );
  }
  return lines.join('\n');
}

export function answerQuestionsText(
  carnet: Carnet,
  session: string,
  name: string,
  answers: readonly AnswerInput[],
): string {
  return answerText(carnet.agents.answer(session, name, answers));
}

export function injectText(result: InjectResult, echo?: boolean): string {
  const confirmation = `${result.agent.name} injected (${result.lineCount} lines)`;
  return echo === false ? confirmation : `${confirmation}\n${result.text}`;
}

export function injectReport(
  carnet: Carnet,
  session: string,
  name: string,
  input: InjectInput & { echo?: boolean | undefined },
): string {
  return injectText(carnet.agents.inject(session, name, input), input.echo);
}

function firstParagraph(text: string | undefined, max: number): string[] {
  return firstLines(text?.split(/\n\s*\n/)[0], max);
}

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

function block(title: string, lines: string[]): string[] {
  return lines.length > 0 ? [`${title}:`, ...lines] : [];
}

const SEVERITIES = ['blocking', 'to_fix', 'suggestion'] as const;

/** The facts of a report preview: excerpts of the sections each contract requires, and state. */
export interface ReportSummary {
  agent: AgentView;
  reportPath: string;
  step?: RunStep | undefined;
  report?: { forMain: string[]; gaps: string[] } | undefined;
  // Steps empty: the agent answered a question in Understanding, kept whole.
  plan?: { understanding: string[]; steps: string[]; first?: string | undefined } | undefined;
  questions?: { open: number; total: number } | undefined;
  findings?:
    | {
        verdict: string[];
        pending: Record<(typeof SEVERITIES)[number], number>;
        toRoute: number;
        deferred: number;
        notVerified: string[];
      }
    | undefined;
  worktree?:
    | { done: string[]; deviations: string[]; risks: string[]; commitMessage: string[] }
    | undefined;
  recommendedThen?: RecommendedThen | undefined;
  // The report's opening, when it holds none of the contract sections.
  excerpt?: string[] | undefined;
  next?: string | undefined;
}

export function summarizeReport(carnet: Carnet, session: string, name: string): ReportSummary {
  const agent = requireAgent(carnet, session, name);
  const report = readReport(agent.reportPath);
  if (report === undefined || !agent.reportPath) {
    throw new CarnetError('REPORT_MISSING', `${name} has no report yet`);
  }
  const section = (...names: string[]) => extractSection(report, names);
  const handed = deliverablesOf(agent);
  const summary: ReportSummary = {
    agent: carnet.status.agent(agent),
    reportPath: agent.reportPath,
    step: runStepOf(carnet, agent),
    recommendedThen: agent.recommendedThen ?? undefined,
    next: nextSteps(carnet, session, agent),
  };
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
  if (handed.includes('worktree')) {
    summary.worktree = {
      done: topLevelItems(section('done'), 8),
      deviations: firstLines(section('deviations'), 6),
      risks: firstLines(section('risks'), 6),
      commitMessage: firstLines(section('commit message')?.replace(/```\w*/g, ''), 1),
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

// A preview before the kind's action, so the main agent never reads a whole report into its context.
export function renderReportSummary(summary: ReportSummary): string {
  const lines = [renderReportHeader(summary.agent)];
  if (summary.step) lines.push(runLabel(summary.step));
  if (summary.report) {
    lines.push(
      ...block('For the main', summary.report.forMain),
      ...block('Gaps', summary.report.gaps),
    );
  }
  const { plan, findings, worktree } = summary;
  if (plan) {
    lines.push(
      ...block('Understanding', plan.understanding),
      ...(plan.steps.length > 0
        ? block(`Plan, ${plan.steps.length} steps`, plan.steps)
        : [`Plan: ${plan.first ?? 'none'}`]),
    );
  }
  if (summary.questions) lines.push(`Questions: ${summary.questions.open} open`);
  if (findings) {
    const bySeverity = SEVERITIES.filter((severity) => findings.pending[severity] > 0).map(
      (severity) => `${findings.pending[severity]} ${severity.replace('_', ' ')}`,
    );
    const routing = `${findings.toRoute > 0 ? ` · ${findings.toRoute} to route` : ''}${findings.deferred > 0 ? ` · ${findings.deferred} deferred` : ''}`;
    lines.push(
      ...block('Verdict', findings.verdict),
      `Findings: ${bySeverity.length > 0 ? bySeverity.join(', ') + routing : 'none pending'}`,
      ...block('Not verified', findings.notVerified),
    );
  }
  if (worktree) {
    lines.push(
      ...block('Done', worktree.done),
      ...block('Deviations', worktree.deviations),
      ...block('Risks', worktree.risks),
      ...block('Commit message', worktree.commitMessage),
    );
  }
  if (summary.recommendedThen) {
    lines.push(
      `Recommended next: ${summary.recommendedThen.then} (${summary.recommendedThen.reason})`,
    );
  }
  if (summary.excerpt) lines.push(...block('Report', summary.excerpt));
  lines.push(`report: ${summary.reportPath}`);
  if (summary.next) lines.push('', 'Next:', summary.next);
  return lines.join('\n');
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
  const report = readReport(agent.reportPath);
  if (report === undefined || !agent.reportPath) {
    throw new CarnetError('REPORT_MISSING', `${name} has no report yet`);
  }
  const plan = deliverablesOf(agent).includes('plan')
    ? planAsAnswered(`${name} ${agentTag(agent)}`, report, carnet.questions.list(session, name))
    : undefined;
  return { text: plan ?? report.trimEnd(), path: agent.reportPath };
}

export function promoteResultText(result: PromoteResult): string {
  const { agent, run } = result;
  const lines = [`${EMOJI.running} ${agent.name} promoted to ${agent.kind}`];
  if (run) {
    lines.push(
      run.left
        ? `workflow ${run.run.name} (run ${run.run.id}) left: ${agent.kind} is off its path`
        : `workflow ${run.run.name} (run ${run.run.id}): step ${run.run.stepIndex + 1}/${run.run.workflow.steps.length} ${agent.kind}`,
    );
  }
  if (result.kept) lines.push(`${result.from} kept: ${result.kept}`);
  if (agent.worktree) lines.push(`worktree: ${agent.worktree}`);
  if (agent.baseCommit) lines.push(`base: ${agent.baseCommit}`);
  if (agent.sandbox) lines.push(`sandbox kept: ${agent.sandbox}`);
  if (agent.sandboxRemoved) lines.push('sandbox removed');
  lines.push(
    result.cold
      ? `cold: launch the rucher ${kindDefOf(agent).root ?? agent.kind} agent; it reads its mission and the kept report with agent_brief`
      : `message: You are now ${article(agent.kind)} agent: read your contract with agent_brief.`,
  );
  return lines.join('\n');
}

export function findingsText(
  carnet: Carnet,
  session: string,
  name: string,
  openOnly: boolean,
): string {
  const agent = requireAgent(carnet, session, name);
  const all = carnet.findings.list(session, name);
  const open = carnet.findings.list(session, name, 'open');
  if (!(openOnly ? open : all).length) {
    return `${name}: ${all.length ? 'no pending findings' : 'no findings'}`;
  }
  const discussed = discussedNumbers(carnet, agent, 'finding');
  // Deferred in this round: asked again only once the round ends, unless under discussion.
  const putOff = open.filter(
    (finding) => finding.deferredThisRound && !discussed.includes(finding.n),
  );
  const toDecide = open.filter(
    (finding) => finding.decision !== 'fix' && !putOff.includes(finding),
  );
  const toRoute = open.filter((finding) => finding.decision === 'fix');
  const deferred = toDecide.filter((finding) => finding.decision === 'deferred').length;
  const target = agent.target ? ` · target ${agent.target}` : '';
  const later = [
    deferred > 0 ? `${deferred} deferred` : '',
    putOff.length > 0 ? `${putOff.length} deferred this round` : '',
  ].filter(Boolean);
  const laterText = later.length ? ` (${later.join(', ')})` : '';
  const header = `${name}: ${toDecide.length} to decide${laterText}, ${toRoute.length} to route of ${all.length}${target}`;
  const routes = applicableRoutes(carnet, session, agent);
  // A workflow keeps its own route; the reviewer's other one only shows.
  const inRun = runStepOf(carnet, agent)?.current === true;
  const line = (finding: Finding) => {
    const route = recommendedRoute(routes, inRun ? undefined : finding.route) ?? 'none';
    const signal =
      inRun && finding.route && finding.route !== route ? ` (reviewer: ${finding.route})` : '';
    const discussing = discussed.includes(finding.n) ? ' · 💬 discussing' : '';
    const after = isOpen(finding)
      ? `${finding.decision === 'deferred' ? ' · deferred' : ''}${discussing} · route: ${route}${signal}`
      : ` → ${decisionLabel(finding)}`;
    return `${formatFinding(finding)}${after}`;
  };
  const group = (title: string, items: Finding[]) =>
    items.length ? [`${title}:`, ...items.map(line)] : [];
  const lines = [
    header,
    ...group('To decide', toDecide),
    ...group('To route', toRoute),
    ...(openOnly
      ? []
      : group(
          'Decided',
          all.filter((finding) => !isOpen(finding)),
        )),
  ];
  if (discussed.length) lines.push(`next: discuss ${discussed.join(', ')}`);
  else if (toDecide.length + toRoute.length > 0) {
    lines.push(`next: ${toDecide.length > 0 ? 'decide' : 'route'}`);
  }
  return lines.join('\n');
}

function decisionLabel(finding: Finding): string {
  const spawn =
    finding.decision === 'spawned' && finding.spawnName
      ? ` ${[finding.spawnKind, 'agent', finding.spawnName].filter(Boolean).join(' ')}`
      : '';
  const reason = finding.reason ? ` (${finding.reason})` : '';
  return `${finding.decision}${spawn}${reason}`;
}

export function decideResultText(carnet: Carnet, result: DecideResult): string {
  const { agent, findings, toDecide, toRoute, sent } = result;
  const name = agent.name;
  const discussing = result.discussing.map(underDiscussionText);
  if (result.outcome === 'pending') {
    const decided = `decided ${result.decided} · ${toDecide} to decide, ${toRoute} to route of ${findings.length}`;
    return [...(result.decided ? [decided] : []), ...discussing].join('\n') || decided;
  }
  const lines: string[] = [];
  if (result.outcome === 'looping' && result.round) {
    lines.push(
      `${name}: round ${result.round.used} of ${result.round.rounds} sent back, stays open until ${agent.target} finishes`,
    );
  } else if (result.outcome === 'deferred') {
    lines.push(`${name}: ${result.deferred} deferred, stays open`);
  } else if (result.outcome === 'corrected') {
    lines.push(`${name}: corrected, already closed`);
  } else {
    lines.push(`${name} triaged: ${result.note}, closed`);
  }
  if (sent.length && agent.target) {
    lines.push(`send to ${agent.target}:`, ...sent.map(formatFinding));
  }
  // Deferred findings keep the reviewer open, and go to the next step's brief all the same.
  const after = result.step ? runAfterClose(carnet, agent, result.step) : undefined;
  if (after) lines.push(after);
  lines.push(...discussing);
  return lines.join('\n');
}

export function decideText(
  carnet: Carnet,
  session: string,
  name: string,
  decisions: readonly TriageInput[],
  override = false,
): string {
  return decideResultText(
    carnet,
    carnet.findings.decideAndClose(session, name, decisions, override),
  );
}
