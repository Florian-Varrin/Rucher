import { copyFileSync, existsSync } from 'node:fs';
import type { AnswerResult } from './actions/agents.ts';
import type { DecideResult } from './actions/findings.ts';
import { type Agent, agentMode, type PromoteAgentInput } from './agents.ts';
import type { Carnet } from './carnet.ts';
import { planAsAnswered } from './brief.ts';
import { CarnetError } from './errors.ts';
import type { KindDefinition } from '@rucher/protocol';
import { agentTag, kindDefOf } from './kind-registry.ts';
import { deliverablesOf } from './end-steps.ts';
import { applicableRoutes, nextSteps, runAfterClose } from './next-steps.ts';
import { runLabel, runStepOf } from './workflow-steps.ts';
import {
  type DecisionInput,
  type Finding,
  formatFinding,
  isOpen,
  recommendedRoute,
} from './findings.ts';
import type { AnswerInput, Question } from './questions.ts';
import { extractSection, hasSection, keptReportPath, planSteps, readReport } from './report.ts';
import { type Session, shortId } from './sessions.ts';
import { EMOJI } from './status/model.ts';
import { renderReportHeader } from './status/render.ts';
import { resolveRun } from './config/resolve.ts';
import type { Backend } from './config/schema.ts';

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

function formatQuestion(question: Question): string {
  const lines = [`${question.n}/${question.total} ${question.text}`];
  if (question.context) lines.push(`  context: ${question.context}`);
  lines.push(`  recommended: ${question.recommendation}`);
  if (question.alternatives.length) {
    lines.push(`  alternatives: ${question.alternatives.join(' | ')}`);
  }
  return lines.join('\n');
}

export function openQuestionsText(carnet: Carnet, session: string, name: string): string {
  requireAgent(carnet, session, name);
  const open = carnet.questions.list(session, name, true);
  if (!open.length) return `${name}: no open questions`;
  const total = open[0]?.total ?? open.length;
  return [`${name}: ${open.length} of ${total} open`, ...open.map(formatQuestion)].join('\n');
}

export function answerText(result: AnswerResult): string {
  const { agent, answered, later, open, total, status } = result;
  const put = later ? ` · ${later} later` : '';
  if (open || !status) return `answered ${answered}${put} · ${open} of ${total} open`;
  return `all ${total} answered · ${EMOJI[status]} ${agent.name} ${status}`;
}

export function answerQuestionsText(
  carnet: Carnet,
  session: string,
  name: string,
  answers: readonly AnswerInput[],
): string {
  return answerText(carnet.agents.answer(session, name, answers));
}

const FOR_MAIN = ['for the main', 'pour le main'];
const PLAN = ['plan'];

export interface InjectInput {
  full?: boolean | undefined;
  section?: string | undefined;
  echo?: boolean | undefined;
}

// A plan's agent, even once promoted from it, injects its plan's outline by default.
function holdsPlan(carnet: Carnet, agent: Agent): boolean {
  if (deliverablesOf(agent).includes('plan')) return true;
  const from = agent.promotedFrom ? carnet.kinds().resolved.get(agent.promotedFrom) : undefined;
  const produces = from?.value.produces;
  return Array.isArray(produces) && produces.includes('plan');
}

export function injectReport(
  carnet: Carnet,
  session: string,
  name: string,
  input: InjectInput,
): string {
  const agent = requireAgent(carnet, session, name);
  const report = readReport(agent.reportPath);
  if (report === undefined) {
    throw new CarnetError('REPORT_MISSING', `${name} has no report to inject yet`);
  }
  const names = input.section ? [input.section] : holdsPlan(carnet, agent) ? PLAN : FOR_MAIN;
  const planOutline = !input.full && !input.section && names === PLAN;
  const section = input.full ? report.trim() : extractSection(report, names);
  const text = planOutline && section !== undefined ? outline(section) : section;
  if (text === undefined) {
    throw new CarnetError(
      'SECTION_NOT_FOUND',
      `No "## ${names[0]}" section in ${name}'s report; pass section or full`,
    );
  }
  const lineCount = text.split('\n').length;
  const note = `${input.full ? 'full report' : planOutline ? 'plan outline' : names[0]}, ${lineCount} lines`;
  // Inject only feeds the main: closing is its own step.
  carnet.events.log(session, { type: 'injected', agent: name, agentId: agent.id, note });
  const confirmation = `${name} injected (${lineCount} lines)`;
  return input.echo === false ? confirmation : `${confirmation}\n${text}`;
}

const FILE_PATH = /`((?:[\w.@-]+\/)*[\w.@-]+\.(?:ts|tsx|js|mjs|json|md|yml|yaml|sh|sql))`/g;

// The main validates and applies from steps and files; the full plan stays with the agent that
// wrote it, or reaches a cold implementer through its brief.
function outline(plan: string): string {
  const steps = planSteps(plan);
  const files = [...new Set([...plan.matchAll(FILE_PATH)].map((match) => match[1]))];
  const lines = steps.length > 0 ? steps : firstLines(plan, 15);
  if (files.length > 0) lines.push(`Files: ${files.join(', ')}`);
  return lines.join('\n');
}

function firstLines(text: string | undefined, max: number): string[] {
  if (!text) return [];
  const lines = text.split('\n').filter((line) => line.trim() !== '');
  return lines.length > max ? [...lines.slice(0, max), '…'] : lines;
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

// A preview before the kind's action, built from the sections each contract requires, so the
// main agent never reads a whole report into its context.
export function reportSummary(carnet: Carnet, session: string, name: string): string {
  const agent = requireAgent(carnet, session, name);
  const report = readReport(agent.reportPath);
  if (report === undefined) {
    throw new CarnetError('REPORT_MISSING', `${name} has no report yet`);
  }
  const section = (...names: string[]) => extractSection(report, names);
  const lines = [renderReportHeader(carnet.status.agent(agent))];
  const step = runStepOf(carnet, agent);
  if (step) lines.push(runLabel(step));
  const handed = deliverablesOf(agent);
  if (handed.includes('report')) {
    lines.push(
      ...block('For the main', firstLines(section(...FOR_MAIN), 15)),
      ...block('Gaps', firstLines(section('gaps'), 3)),
    );
  }
  const asked = carnet.questions.list(session, name);
  const open = asked.filter((question) => question.answer === null).length;
  if (handed.includes('plan')) {
    const plan = section(...PLAN);
    const steps = planSteps(plan);
    // Without steps the agent answered a question in Understanding, so show the answer whole.
    const understanding = section('understanding');
    lines.push(
      ...block(
        'Understanding',
        steps.length > 0 ? firstParagraph(understanding, 5) : firstLines(understanding, 15),
      ),
      ...(steps.length > 0
        ? block(`Plan, ${steps.length} steps`, steps)
        : [`Plan: ${firstLines(plan, 1)[0] ?? 'none'}`]),
    );
  }
  if (asked.length > 0) lines.push(`Questions: ${open} open`);
  if (handed.includes('findings')) {
    const pending = carnet.findings.list(session, name, 'open');
    const bySeverity = ['blocking', 'to_fix', 'suggestion']
      .map((severity) => [severity, pending.filter((f) => f.severity === severity).length] as const)
      .filter(([, count]) => count > 0)
      .map(([severity, count]) => `${count} ${severity.replace('_', ' ')}`);
    const toRoute = pending.filter((finding) => finding.decision === 'fix').length;
    const deferred = pending.filter((finding) => finding.decision === 'deferred').length;
    const routing = `${toRoute > 0 ? ` · ${toRoute} to route` : ''}${deferred > 0 ? ` · ${deferred} deferred` : ''}`;
    lines.push(
      ...block('Verdict', firstLines(section('verdict'), 1)),
      `Findings: ${bySeverity.length > 0 ? bySeverity.join(', ') + routing : 'none pending'}`,
      ...block('Not verified', firstLines(section('not verified'), 3)),
    );
  }
  if (handed.includes('worktree')) {
    lines.push(
      ...block('Done', topLevelItems(section('done'), 8)),
      ...block('Deviations', firstLines(section('deviations'), 6)),
      ...block('Risks', firstLines(section('risks'), 6)),
      ...block('Commit message', firstLines(section('commit message')?.replace(/```\w*/g, ''), 1)),
    );
  }
  if (agent.recommendedThen) {
    lines.push(`Recommended next: ${agent.recommendedThen.then} (${agent.recommendedThen.reason})`);
  }
  const contractSections = [...FOR_MAIN, ...PLAN, 'understanding', 'done', 'verdict'];
  if (!hasSection(report, contractSections)) {
    lines.push(...block('Report', firstLines(report.replace(/^#[^\n]*\n/, ''), 10)));
  }
  lines.push(`report: ${agent.reportPath}`);
  const steps = nextSteps(carnet, session, agent);
  if (steps) lines.push('', 'Next:', steps);
  return lines.join('\n');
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

export function promoteText(
  carnet: Carnet,
  session: string,
  name: string,
  input: PromoteAgentInput,
): string {
  const current = requireAgent(carnet, session, name);
  const kindDef = input.kind ? carnet.kindDefinition(input.kind) : undefined;
  const cold = promotionIsCold(current, input, kindDef);
  if (cold && !input.mission?.trim() && !current.mission) {
    throw new CarnetError(
      'MISSION_REQUIRED',
      `${name} continues cold and will not see the conversation: pass a mission`,
    );
  }
  const step = runStepOf(carnet, current);
  const onPath = step?.current === true && step.transition === `promote ${input.kind}`;
  const nextStep = onPath ? step!.run.workflow.steps[step!.index + 1] : undefined;
  if (nextStep?.run && input.kind) {
    resolveRun({
      kind: input.kind,
      context: 'promote',
      override: nextStep.run,
      parent: {
        backend: (current.backend ?? undefined) as Backend | undefined,
        model: current.model ?? undefined,
      },
      host: carnet.sessions.require(session).host,
    });
  }
  const stepIndex = onPath ? step!.index + 1 : undefined;
  const agent = carnet.agents.promote(session, name, { ...input, kindDef, cold, stepIndex });
  const lines = [`${EMOJI.running} ${name} promoted to ${agent.kind}`];
  if (step?.current) {
    const run =
      stepIndex === undefined
        ? carnet.runs.setStatus(step.run.id, 'left')
        : carnet.runs.move(step.run.id, stepIndex, agent.id);
    lines.push(
      stepIndex === undefined
        ? `workflow ${run.name} (run ${run.id}) left: ${input.kind} is off its path`
        : `workflow ${run.name} (run ${run.id}): step ${stepIndex + 1}/${run.workflow.steps.length} ${agent.kind}`,
    );
  }
  const from = current.kind;
  if (current.reportPath) {
    if (existsSync(current.reportPath)) {
      const kept = keptReportPath(current.reportPath, from);
      copyFileSync(current.reportPath, kept);
      lines.push(`${from} kept: ${kept}`);
      if (cold) {
        carnet.agents.attach(
          agent.id,
          carnet.agents.resolveAttachments(session, [{ type: 'doc', path: kept }]),
        );
      }
    }
  }
  if (agent.worktree) lines.push(`worktree: ${agent.worktree}`);
  if (agent.baseCommit) lines.push(`base: ${agent.baseCommit}`);
  if (agent.sandbox) lines.push(`sandbox kept: ${agent.sandbox}`);
  if (agent.sandboxRemoved) lines.push('sandbox removed');
  lines.push(
    cold
      ? `cold: launch the rucher ${kindDefOf(agent).root ?? agent.kind} agent; it reads its mission and the kept report with agent_brief`
      : `message: You are now ${article(agent.kind)} agent: read your contract with agent_brief.`,
  );
  return lines.join('\n');
}

// A cold agent has no conversation to resume as a fork.
function promotionIsCold(
  current: Agent,
  input: PromoteAgentInput,
  kindDef: KindDefinition | undefined,
): boolean {
  if (current.context === 'cold') {
    if (input.fork) {
      throw new CarnetError(
        'INVALID_KIND',
        `${current.name} ran cold: it has no conversation to continue as a fork`,
      );
    }
    return true;
  }
  if (!kindDef) return false;
  return agentMode(kindDef, { cold: input.cold, fork: input.fork }) === 'cold';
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
  const toDecide = open.filter((finding) => finding.decision !== 'fix');
  const toRoute = open.filter((finding) => finding.decision === 'fix');
  const deferred = toDecide.filter((finding) => finding.decision === 'deferred').length;
  const target = agent.target ? ` · target ${agent.target}` : '';
  const later = deferred > 0 ? ` (${deferred} deferred)` : '';
  const header = `${name}: ${toDecide.length} to decide${later}, ${toRoute.length} to route of ${all.length}${target}`;
  const routes = applicableRoutes(carnet, session, agent);
  // A workflow keeps its own route; the reviewer's other one only shows.
  const inRun = runStepOf(carnet, agent)?.current === true;
  const line = (finding: Finding) => {
    const route = recommendedRoute(routes, inRun ? undefined : finding.route) ?? 'none';
    const signal =
      inRun && finding.route && finding.route !== route ? ` (reviewer: ${finding.route})` : '';
    const after = isOpen(finding)
      ? `${finding.decision === 'deferred' ? ' · deferred' : ''} · route: ${route}${signal}`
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
  if (toDecide.length + toRoute.length > 0) {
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
  if (result.outcome === 'pending') {
    return `decided ${result.decided} · ${toDecide} to decide, ${toRoute} to route of ${findings.length}`;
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
  return lines.join('\n');
}

export function decideText(
  carnet: Carnet,
  session: string,
  name: string,
  decisions: readonly DecisionInput[],
  override = false,
): string {
  return decideResultText(
    carnet,
    carnet.findings.decideAndClose(session, name, decisions, override),
  );
}
