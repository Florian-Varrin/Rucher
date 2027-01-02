import { harnessDialect } from '../harness-dialects.ts';
import { baseCommitOf } from './provider-data.ts';
import {
  DEFAULT_DELIVER,
  deliverText,
  kindDefOf,
  type LaunchSources,
  type PermissionQuestion,
  type RunSources,
  type ReportSummaryData,
  RucherError,
  type DestinationInput,
  type DestinationView,
} from '@rucher/protocol';
import type { RunChoice } from '@rucher/config';
import {
  type Agent,
  type AgentStatus,
  type AgentView,
  deliverOf,
  type Discussion,
  type Finding,
  isOpen,
  type Question,
  recommendedRoute,
  outdatedByAnswers,
  kindWord,
} from '@rucher/carnet';
import { EMOJI } from '../status/symbols.ts';
import { formatFinding, underDiscussionText } from './items.ts';
import { formatTokens } from '../usage.ts';
import { formatClock, renderReportHeader } from '../status/render.ts';
import { type RunStep, runLabel } from './run-step.ts';
import { promotingText } from './next-steps.ts';
import { compactionsText } from './compaction.ts';

// Said once for every kind: a workaround would hand in a wrong result as a good one.
export const ENVIRONMENT_RULE =
  "If your environment keeps you from working (a service down, a missing dependency, a port taken, a key absent, a tool failing with no message), stop: end with `agent_done` and `blocked: { on: 'environment', cause, tried }` instead of working around it, such as by disabling a test or changing a config.";

export const RESOURCES_RULE =
  'When a Resources line shows you near a limit of time, tokens or rounds, wrap up with a clean deliverable (partial report, state, next steps) rather than be cut off. The context limit is not one of these: near it, bring your notes up to date if you keep some, then go on.';

export const ALREADY_RUN_TITLE = 'Already run on this code';

export const EARLIER_CHECKS_TITLE = 'Earlier checks of this job';

export interface RanCommand {
  command: string;
  folder: string | null;
  passed: boolean;
  agent: string | null;
  endedAt: string;
}

function localMinute(at: Date): string {
  const month = String(at.getMonth() + 1).padStart(2, '0');
  const day = String(at.getDate()).padStart(2, '0');
  return `${at.getFullYear()}-${month}-${day} ${formatClock(at)}`;
}

export function alreadyRunText(commands: readonly RanCommand[]): string {
  const lines = commands.map(({ command, folder, passed, agent, endedAt }) => {
    const where = folder === null ? '' : ` in \`${folder}\``;
    const result = passed ? 'passed' : 'failed';
    return `- \`${command}\`${where}: ${result} · ${agent ?? 'the session'} · ${localMinute(new Date(endedAt))}`;
  });
  return [
    'Heavy commands that ended on exactly the code your worktree started from:',
    ...lines,
  ].join('\n');
}

export function earlierChecksText(
  reports: readonly { agent: string; path: string }[],
  // What an earlier check of the same step found, since fixed.
  fixed?: { agent: string; findings: readonly string[] },
): string {
  const lines = reports.map(({ agent, path }) => `- report of ${agent}: ${path}`);
  if (fixed) {
    lines.push(
      '',
      `${fixed.agent} checked this step and these of its findings have been fixed since. Check only these points:`,
      ...fixed.findings,
    );
  }
  return lines.join('\n').trim();
}

export function loopRule(target: string | null): string {
  const before = target ? `\`${target}\`` : 'the agent before you';
  return `You are a step of a loop with ${before}: the supervisor may send your work back to it for rounds of rework, and you resume once it hands in again. When you want another round, recommend \`resume source\` at \`agent_done\` with the reason; when nothing is left to rework, do not.`;
}

export function notesRule(path: string): string {
  return `Keep working notes in \`${path}\`, with Write, not the shell. Add to them at each real finding or decision, not every turn: findings with file:line, decisions and why, rejected options and why, open questions, what is left to do. Keep them short: they are for you after a compaction, not a second report.`;
}

export interface WritePlaces {
  // Unknown to Rucher when it sits in the agent's scratchpad.
  report?: string | undefined;
  notes?: string | undefined;
  sandbox?: string | null | undefined;
  temporary?: string | undefined;
}

export function writePlacesText({ report, notes, sandbox, temporary }: WritePlaces): string {
  const places = [
    report ? `the report ${report}` : 'the report in your scratchpad',
    notes && `the notes ${notes}`,
    sandbox ? `the sandbox ${sandbox}` : temporary && `the temporary folder ${temporary}`,
  ].filter(Boolean);
  const last = places.pop();
  return places.length ? `${places.join(', ')} and ${last}` : last!;
}

export function readOnlyPathsText(name: string, paths: readonly string[]): string {
  return `${name} is read-only and will be refused a write to ${paths.join(', ')}: it writes only its report, notes and temporary folder. If it is meant to write there, ask for the content in its report instead.`;
}

export function writeRule(places: WritePlaces): string {
  // Only a server run has a report path, and there the server removes the folder.
  const end = places.report ? 'it is removed once you are closed' : 'delete it before you finish';
  const cleanup =
    !places.sandbox && places.temporary
      ? ` The temporary folder is yours, for throwaway files: create it if you need it, and ${end}.`
      : '';
  return `Write only to ${writePlacesText(places)}. Write the report and notes with Write or Edit, never the shell: their folders exist. Your contract's limits on Write and on shell commands that write do not apply inside these places.${cleanup}`;
}

export function contextWarningText(path: string): string {
  return `Your context is close to being compacted. Bring your notes in \`${path}\` up to date now, then go on: this is not a reason to cut the work short.`;
}

export function compactionText(agent: {
  name: string;
  path: string | undefined;
  written: boolean;
  keepsNotes: boolean;
  promoted: boolean;
  // Their map is in the brief.
  specs?: boolean;
}): string {
  const { name, path, written, keepsNotes, promoted, specs } = agent;
  const both = promoted || specs;
  const lost = 'Your context was just compacted, so details may be missing.';
  const recheck = 'recheck in the code any reference you can no longer vouch for.';
  const reread = (what: string) => `${lost} Before going on, reread ${what}, then ${recheck}`;
  const brief = `your brief with \`agent_brief\` (name \`${name}\`)`;
  const notes = path && `your notes in \`${path}\``;
  if (!keepsNotes) {
    return reread(notes && written ? `${brief}, ${notes} and your diff` : `${brief} and your diff`);
  }
  if (!notes) return reread(brief);
  if (written) return reread(both ? `${brief} and ${notes}` : notes);
  const first = both ? ` Before going on, reread ${brief}.` : '';
  return `${lost}${first} You have no notes: start \`${path}\` now with what you still know, and ${recheck}`;
}

/** A destination a launch proposal names, not taken yet. */
export function proposedDestinationView({ name, from, repos }: DestinationInput): DestinationView {
  const place = [from && `from ${from}`, repos && `in ${repos.join(', ')}`]
    .filter(Boolean)
    .join(' · ');
  return { label: name, ...(place ? { place } : {}) };
}

export function taskWithoutDestination(deliver: string, name: string): string {
  return `deliver ${deliver} for ${name}: target task delivers to the job's destination and this job has none; give the job a destination, or pass deliver with target main or own`;
}

const article = (kind: string) => (/^[aeiou]/.test(kind) ? `an ${kind}` : `a ${kind}`);

// Reaches a fork through its start hook, so the main never pastes contracts into launch prompts.
export function forkStartContext(
  agent: Pick<Agent, 'name' | 'kind' | 'kindDef'> & Partial<Pick<Agent, 'role'>>,
): string | undefined {
  if (agent.role === 'orchestrator') return undefined;
  const contract = kindDefOf(agent).contract;
  if (!contract) return undefined;
  return `You are agent \`${agent.name}\`, ${article(kindWord(agent))} agent. Your contract:\n\n${contract}\n\n${ENVIRONMENT_RULE}\n\n\`agent_brief\` with your name gives it again, with what the main attached.`;
}

/** The Agent call that launches a started agent, in the mode it started in. */
export function launchText(agent: Agent): string {
  const { launcher, displayName } = harnessDialect(agent.harness);
  if (!launcher) {
    throw new RucherError('UNKNOWN_HARNESS', `${displayName} agents are launched by the server`);
  }
  const { tool, typeParameter, forkType } = launcher;
  const prompt = `prompt starting "You are agent \`${agent.name}\`."`;
  const report = `the report path <scratchpad>/${agent.name}.md`;
  if (agent.context === 'cold') {
    const model = agent.model ? `, model ${agent.model}` : '';
    const effort = agent.effort ? `, effort ${agent.effort}` : '';
    return `Launch: ${tool}, ${typeParameter} ${launcher.coldType(kindDefOf(agent).root!)}, description ${agent.name}${model}${effort}, ${prompt}, then ${report}; it reads the rest with agent_brief`;
  }
  const given = [
    baseCommitOf(agent) && `the base commit ${baseCommitOf(agent)}`,
    agent.isolatedSpace && `the worktree ${agent.isolatedSpace}`,
    agent.sandbox && `the sandbox ${agent.sandbox}`,
  ].filter(Boolean);
  return `Launch: ${tool}, ${typeParameter} ${forkType}, description ${agent.name}, ${prompt}, then the task, "Your contract and brief: \`agent_brief\` with your name.", ${[...given, report].join(', ')}`;
}

export interface CreateTextInput {
  agent: Agent;
  job?: { id: number; title: string } | undefined;
  cold: boolean;
  run: Pick<RunChoice, 'harness' | 'model' | 'effort' | 'sources'>;
  sources: RunSources;
  ignoredEffort?: string | undefined;
  unappliedEffort?: Pick<EffortReport, 'effort' | 'source'> | undefined;
  step?: RunStep | undefined;
  preset?: { name: string; sources: LaunchSources } | undefined;
  reportPath?: string | undefined;
  workspace?: string | undefined;
  // A fork inherits the main's context, so its size is the reason to suggest cold.
  mainContext?: { tokens: number; coldAbove?: number | undefined } | undefined;
  // The server runs it: no launch call for the main to make.
  server?: boolean | undefined;
  // The place the server made for it to work in.
  worksIn?: string | undefined;
}

// A fork asked for during the main's turn needs that whole turn, so it starts once the turn ends.
function serverStartText(agent: Agent): string {
  return agent.context === 'cold'
    ? 'The server starts it cold, with its brief'
    : 'The server forks it when your turn ends';
}

function mainContextLine(context: CreateTextInput['mainContext']): string {
  if (!context) return '';
  const { tokens, coldAbove } = context;
  const above = coldAbove !== undefined && tokens > coldAbove;
  return `\nMain context: ${formatTokens(tokens)}${above ? `, above context.coldAbove (${formatTokens(coldAbove)}): suggest --cold to the human` : ''}`;
}

function deliverLine(agent: Agent): string {
  const deliver = deliverOf(agent);
  const usual =
    !deliver ||
    (deliver.level === DEFAULT_DELIVER.level && deliver.target === DEFAULT_DELIVER.target);
  return usual ? '' : `\nDeliver: ${deliverText(deliver)}`;
}

export interface EffortReport {
  effort: string;
  source: string;
  // The model that does not take it, so it was not passed.
  untakenBy?: string | undefined;
  // The interface has no way to set it on this agent.
  unapplied?: boolean | undefined;
}

function effortText({ effort, source, untakenBy, unapplied }: EffortReport): string {
  const said = `Effort: ${effort} (${source})`;
  if (unapplied) {
    return `${said} not applied: in the claude-code interface a fork runs at the session's`;
  }
  return untakenBy ? `${said} not passed, ${untakenBy} does not take it` : said;
}

// Only an effort that was not passed: the others are on the Run line.
function effortLine({ run, ignoredEffort, unappliedEffort }: CreateTextInput): string {
  if (unappliedEffort) return `\n${effortText({ ...unappliedEffort, unapplied: true })}`;
  if (!ignoredEffort) return '';
  const source = run.sources.effort!;
  return `\n${effortText({ effort: ignoredEffort, source, untakenBy: run.model })}`;
}

/** Why each value of a run, in the words every client shows. */
export function sourcesText(sources: Partial<Record<keyof LaunchSources, string | null>>): string {
  return (['mode', 'harness', 'model', 'effort'] as const)
    .flatMap((key) => (sources[key] ? [`${key}: ${sources[key]}`] : []))
    .join(' · ');
}

/** The line the journal adds to an agent's start. */
export function launchReason({ payload }: { payload?: unknown }): string {
  const sources = (payload as { sources?: Parameters<typeof sourcesText>[0] } | null)?.sources;
  return sources ? `From ${sourcesText(sources)}` : '';
}

function runLines(
  { harness, model, effort }: Agent,
  sources: Parameters<typeof sourcesText>[0],
): string {
  const run = [harness, model].filter(Boolean).join('/');
  return `Run: ${run}${effort ? `, effort ${effort}` : ''}\nFrom ${sourcesText(sources)}`;
}

export function createText(input: CreateTextInput): string {
  const { agent, cold, step } = input;
  const choice = `\n${runLines(agent, input.preset?.sources ?? input.sources)}`;
  const presetLine = input.preset ? `\nPreset ${input.preset.name}` : '';
  const chainLine = step ? `\n${runLabel(step)}` : '';
  const briefLine =
    agent.mission || agent.attachments?.length
      ? `\nBrief: ${agent.attachments?.length ?? 0} attachments, the agent reads it with agent_brief`
      : '';
  const start = input.server ? serverStartText(agent) : launchText(agent);
  const worksIn = input.worksIn ? `\nWorks in: ${input.worksIn}` : '';
  const jobLine = input.job ? `\nJob ${input.job.id}: ${input.job.title}` : '';
  const extra = `${presetLine}${chainLine}${deliverLine(agent)}${worksIn}${agent.sandbox ? `\nSandbox: ${agent.sandbox}` : ''}${briefLine}${choice}${effortLine(input)}\n${start}${cold ? '' : mainContextLine(input.mainContext)}`;
  if (!input.workspace || !input.reportPath) {
    return `${EMOJI.running} ${agent.name} started outside any workspace${jobLine}\nagent_done keeps the report where the agent writes it${extra}`;
  }
  return `${EMOJI.running} ${agent.name} started in workspace ${input.workspace}${jobLine}\nagent_done copies the report to ${input.reportPath}${extra}`;
}

// Given instead of a contract when the pairing is only a guess between sibling launches.
export const AGENT_BRIEF_HINT =
  'Your contract: call `agent_brief` with the agent name your prompt gives you.';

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

export function openQuestionsText(
  name: string,
  open: readonly Question[],
  discussed: readonly number[],
): string {
  if (!open.length) return `${name}: no open questions`;
  const total = open[0]?.total ?? open.length;
  const lines = [
    `${name}: ${open.length} of ${total} open`,
    ...open.map((question) => formatQuestion(question, discussed.includes(question.n))),
  ];
  if (discussed.length) lines.push(`next: discuss ${discussed.join(', ')}`);
  return lines.join('\n');
}

export interface AnswerTextInput {
  agent: Agent;
  answered: number;
  later: number;
  open: number;
  total: number;
  discussing: readonly Discussion[];
  status: 'apply' | 'review' | null;
}

export function answerText(result: AnswerTextInput): string {
  const { agent, answered, later, open, total, status, discussing } = result;
  const put = later ? ` · ${later} later` : '';
  const lines = discussing.map(underDiscussionText);
  if (answered || later || !discussing.length) {
    lines.unshift(
      open || !status
        ? `answered ${answered}${put} · ${open} of ${total} open`
        : agent.status === 'running'
          ? `all ${total} answered · ${EMOJI.running} ${agent.name} back to work`
          : `all ${total} answered · ${EMOJI[status]} ${agent.name} ${status}`,
    );
    if (!open && status && outdatedByAnswers(agent)) {
      lines.splice(1, 0, `resume ${agent.name} with the answers before applying it`);
    }
  }
  return lines.join('\n');
}

export function injectText(
  result: { agent: Agent; text: string; lineCount: number },
  echo?: boolean,
): string {
  const confirmation = `${result.agent.name} injected (${result.lineCount} lines)`;
  return echo === false ? confirmation : `${confirmation}\n${result.text}`;
}

export interface StepTextInput {
  agent: Agent;
  step: string;
  status: AgentStatus;
  sandboxRemoved: boolean;
  released?: string | undefined;
  commit?: string | undefined;
  link?: string | undefined;
  // Dropped with changes still applied.
  applied?: boolean | undefined;
  untriaged: readonly string[];
  // Put off until this agent has handed in or closed.
  laterAfter?: string | undefined;
  // A loop's round sent back: the agent before took it, with the message it was sent.
  sentBack?:
    | { target: string; round: { used: number; rounds: number }; message: string; server: boolean }
    | undefined;
}

export function sandboxRemovedSuffix(removed: boolean): string {
  return removed ? ', sandbox removed' : '';
}

export function stillAppliedSuffix(applied: boolean | undefined): string {
  return applied
    ? '\nIts changes are still applied in the checkout: the human takes them back with Unapply (apply.unapply).'
    : '';
}

export function stepText(result: StepTextInput): string {
  const { agent, step } = result;
  const removed = sandboxRemovedSuffix(result.sandboxRemoved);
  switch (step) {
    case 'applying': {
      const warning = result.untriaged.length
        ? `\nwarning: review ${result.untriaged.join(', ')} not triaged yet`
        : '';
      return `⚙️ ${agent.name} applying${warning}`;
    }
    case 'committed':
      return result.status === 'closed'
        ? `✅ ${agent.name} committed ${result.commit}, closed${removed}${result.released ? `, ${result.released}` : ''}`
        : `✅ ${agent.name} committed ${result.commit} · ${EMOJI[result.status]} next: push and open its PR`;
    case 'pr':
      return `✅ ${agent.name} PR ${result.link}, closed${removed}`;
    case 'dropped':
      return `${agent.name} dropped, closed${removed}${stillAppliedSuffix(result.applied)}`;
    case 'later':
      return `${agent.name} put off to the end of the queue`;
    case 'later_after':
      return `${agent.name} put off until ${result.laterAfter} hands in or closes`;
    case 'sent_back': {
      const { sentBack } = result;
      if (!sentBack) return `logged ${step}`;
      const { round, target } = sentBack;
      return [
        `${agent.name}: round ${round.used} of ${round.rounds} sent back, stays open until ${target} finishes`,
        sentBack.server ? `sent to ${target}` : `send to ${target}:\n${sentBack.message}`,
      ].join('\n');
    }
    default: {
      const { status } = result;
      if (status === 'closed') return `logged ${step} · ${agent.name} closed`;
      return `logged ${step} · ${EMOJI[status]} ${agent.name} ${status}`;
    }
  }
}

function block(title: string, lines: string[]): string[] {
  return lines.length > 0 ? [`${title}:`, ...lines] : [];
}

const SEVERITIES = ['blocking', 'to_fix', 'suggestion'] as const;

// The protocol's report summary, with the agent's status view and run step as Carnet gives them.
export type ReportSummary = Omit<ReportSummaryData, 'agent' | 'step'> & {
  agent: AgentView;
  step?: RunStep | undefined;
};

// A preview before the kind's action, so the main agent never reads a whole report into its context.
export function renderReportSummary(summary: ReportSummary): string {
  const lines = [renderReportHeader(summary.agent)];
  const compacted = compactionsText(summary.agent.compactions);
  if (compacted) lines.push(compacted);
  if (summary.step) lines.push(runLabel(summary.step));
  if (summary.blocked) lines.push(...block('Blocked', summary.blocked));
  if (summary.report) {
    lines.push(
      ...block('For the main', summary.report.forMain),
      ...block('Gaps', summary.report.gaps),
    );
  }
  const { plan, findings, changes } = summary;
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
  if (changes) {
    if (changes.nothingToApply) lines.push(changes.nothingToApply);
    lines.push(
      ...block('Done', changes.done),
      ...block('Deviations', changes.deviations),
      ...block('Risks', changes.risks),
      ...block('Commit message', changes.commitMessage),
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

export interface PromoteTextInput {
  agent: Agent & { sandboxRemoved?: boolean | undefined };
  from: string;
  cold: boolean;
  run?: { run: RunStep['run']; left: boolean } | undefined;
  kept?: string | undefined;
  handedOver?: string | undefined;
  // The agent a new one replaced, closed.
  replaced?: string | undefined;
  server?: boolean | undefined;
  effort?: EffortReport | undefined;
  sources: RunSources;
}

export function promoteResultText(result: PromoteTextInput): string {
  const { agent, run } = result;
  const lines = [
    result.replaced
      ? `${EMOJI.running} ${agent.name} started as ${agent.kind}, from ${result.from} ${result.replaced} (closed)`
      : `${EMOJI.running} ${agent.name} promoted to ${agent.kind}`,
  ];
  if (run) {
    const title = `job ${run.run.id}`;
    lines.push(
      run.left
        ? `${title} left: ${agent.kind} is off its path`
        : run.run.status === 'done'
          ? `${title} done: ${agent.name} fixes what its loop left`
          : `${title}: step ${run.run.stepIndex + 1}/${run.run.steps.length} ${agent.kind}`,
    );
  }
  if (result.kept) lines.push(`${result.from} kept: ${result.kept}`);
  if (agent.isolatedSpace) lines.push(`worktree: ${agent.isolatedSpace}`);
  if (result.handedOver) lines.push(`${result.handedOver} dropped: its worktree goes on here`);
  const deliver = deliverLine(agent).trim();
  if (deliver) lines.push(deliver);
  const base = baseCommitOf(agent);
  if (base) lines.push(`base: ${base}`);
  if (agent.sandbox) lines.push(`sandbox kept: ${agent.sandbox}`);
  if (agent.sandboxRemoved) lines.push('sandbox removed');
  lines.push(runLines(agent, result.sources));
  if (result.effort?.untakenBy || result.effort?.unapplied) lines.push(effortText(result.effort));
  if (result.server) {
    lines.push(
      result.replaced
        ? `The server starts it cold, with its mission and ${result.replaced}'s report`
        : `The server tells it it is now ${article(kindWord(agent))} agent`,
    );
    return lines.join('\n');
  }
  lines.push(
    result.replaced
      ? launchText(agent)
      : `message: You are now ${article(kindWord(agent))} agent: read your contract with agent_brief.`,
  );
  return lines.join('\n');
}

export interface FindingsTextInput {
  agent: Agent;
  all: readonly Finding[];
  open: readonly Finding[];
  // Numbers of the findings under discussion.
  discussed: readonly number[];
  // The routes a finding can take now, in its then's order.
  routes: readonly string[];
  // A chain keeps its own route; the reviewer's other one only shows.
  inRun: boolean;
}

export function findingsText(input: FindingsTextInput, openOnly: boolean): string {
  const { agent, all, open, discussed, routes, inRun } = input;
  const { name } = agent;
  if (!(openOnly ? open : all).length) {
    return `${name}: ${all.length ? 'no pending findings' : 'no findings'}`;
  }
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
  const group = (title: string, items: readonly Finding[]) =>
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

export interface DecideTextInput {
  agent: Agent;
  decided: number;
  discussing: readonly Discussion[];
  findings: readonly Finding[];
  toDecide: number;
  toRoute: number;
  deferred: number;
  sent: readonly Finding[];
  outcome: string;
  round?: { used: number; rounds: number } | undefined;
  promoteTo?: string | undefined;
  // The steps a verify's round goes back to.
  sentTo?: string | undefined;
  note?: string | undefined;
  applies?: boolean | undefined;
  // The server sent the findings itself.
  server?: boolean | undefined;
  holding?: readonly number[] | undefined;
}

// after: what the run does next, once the triage closed the reviewer.
export function decideResultText(result: DecideTextInput, after?: string): string {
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
      result.sentTo
        ? `${name}: round ${result.round.used} of ${result.round.rounds} goes back to ${result.sentTo} once its changes are applied, then it runs again`
        : `${name}: round ${result.round.used} of ${result.round.rounds} sent back, stays open until ${agent.target} finishes`,
    );
  } else if (result.outcome === 'promoting') {
    const kept = findings.filter((finding) => finding.decision === 'promoted');
    const kind = result.promoteTo ?? 'implement';
    const where = agent.target ? `, in ${agent.target}'s worktree` : '';
    lines.push(
      `${name}: keeps ${kept.map((finding) => finding.n).join(', ')} to fix itself${where}, stays open`,
      promotingText(agent, kind, result.server),
    );
  } else if (result.applies) {
    lines.push(`${name} triaged: its changes wait to be applied`);
  } else if (result.outcome === 'deferred') {
    lines.push(`${name}: ${result.deferred} deferred, stays open`);
  } else if (result.outcome === 'corrected') {
    lines.push(`${name}: corrected, already closed`);
  } else {
    lines.push(`${name} triaged: ${result.note}, closed`);
  }
  if (sent.length && agent.target) {
    lines.push(
      `${result.server ? 'sent' : 'send'} to ${agent.target}:`,
      ...sent.map(formatFinding),
    );
  }
  if (after) lines.push(after);
  if (result.holding?.length) {
    lines.push(`The Verify waits for finding ${result.holding.join(', ')}.`);
  }
  lines.push(...discussing);
  return lines.join('\n');
}

// The reason of a start the answer did not wait for.
export const STILL_STARTING = 'still starting';

export interface ResumedInput {
  agents: readonly {
    agent: string;
    started: boolean;
    reason?: string | undefined;
    waiting?: boolean | undefined;
    warning?: string | undefined;
  }[];
  leftOut?: readonly { reason: string; count: number }[] | undefined;
}

export function resumedText({ agents, leftOut = [] }: ResumedInput): string {
  const started = agents.filter((entry) => entry.started).map((entry) => entry.agent);
  const lines = [
    ...(started.length ? [`Resumed: ${started.join(', ')}`] : []),
    ...agents.flatMap(({ agent, started, reason, waiting, warning }) => {
      if (started) return warning ? [`${agent}: ${warning}`] : [];
      if (!waiting) return [`${agent} not resumed: ${reason}`];
      const then = reason === STILL_STARTING ? 'you are told if it fails' : 'starts by itself';
      return [`${agent}: ${reason}; ${then}`];
    }),
    ...leftOut.map(({ reason, count }) => `${count} left down: ${reason}`),
  ];
  return lines.length ? lines.join('\n') : 'No agent is down';
}

export const QUESTION_CANCELLED = 'The question was cancelled before an answer.';

export function questionSkippedText(reason?: string): string {
  return `The human skipped the question${reason ? `: ${reason}` : '.'}`;
}

// Sent as a message once the call that asked no longer waits.
export function lateQuestionText(question: PermissionQuestion, answer: string): string {
  const asked = question.questions.map(({ text }) => text).join('\n');
  return `Your call stopped waiting before the human answered what you asked:\n${asked}\n\n${answer}`;
}

export function questionAnswersText(
  { questions }: PermissionQuestion,
  answers: Record<string, string | string[]> = {},
): string {
  return questions
    .map((question, index) => {
      const answer = [answers[index] ?? 'not answered'].flat().join(', ');
      return `${question.text}\n→ ${answer}`;
    })
    .join('\n');
}
