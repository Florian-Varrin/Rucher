import { WORKFLOWS_REMOVED } from '@rucher/protocol';
import { OUT_OF_TOKENS } from './agents/machine.ts';
import type { MainContextItem } from '@rucher/carnet';
import {
  type JobDoneLine,
  jobDoneText,
  type JobEndedLine,
  type JobReadyLine,
  type VerifyHeldLine,
  VERIFY_HELD,
  jobReadyText,
  jobEndedText,
  jobLaunchedText,
  type JobLaunchedLine,
  jobLeadText,
  type JobStepLine,
  jobStepText,
} from './agents/job.ts';
import { stuckSensorText } from './agents/machine.ts';

// The short lines the server passes to its main (spec §9.5): one entry per event kind, so a new
// event is a new entry here, not a new mechanism.

export const MAIN_CONTEXT_LIMIT = 10;
const TASK_LIMIT = 80;
const TEXT_LIMIT = 80;

export interface LaunchedLine {
  name: string;
  kind: string;
  mode: string;
  task: string | null;
  preset?: string | undefined;
}

export interface EndedLine {
  name: string;
  status: string;
  produced: string[];
  questions?: number | undefined;
  findings?: number | undefined;
  blocking?: number | undefined;
  recommendedThen?: string | undefined;
  blockedCause?: string | undefined;
}

export interface FailedLine {
  name: string;
  cause: string;
  // Whoever leads it is to set it going again.
  turn?: boolean;
}

export interface DownLine {
  name: string;
  cause: string;
}

export interface ResumedLine {
  name: string;
}

export interface UnresumedLine {
  name: string;
  reason: string;
}

export interface WaitingLine {
  name: string;
  reason: string;
}

export interface GestureLine {
  job?: number | undefined;
  text: string;
}

interface AnsweredUpLine {
  name?: string | undefined;
  job: number;
  title: string;
}

export interface PlanApprovedLine {
  name: string;
  steps: number;
  job?: number | undefined;
  title?: string | undefined;
  lead?: string | undefined;
}

export interface PausedLine {
  name: string;
  reason: string;
  resumes: boolean;
  // It was stopped before the pause: nothing sets it back to work.
  halted?: boolean;
}

export interface ReplacedLine {
  name: string;
  by: string;
  model: string;
}

export interface SensorLine {
  sensor: string;
  config: string;
  // In place of the advice to ignore the sensor.
  advice?: string;
}

export interface AppliedLine {
  name: string;
  state: 'applied' | 'blocked' | 'committed' | 'unapplied' | 'cancelled' | 'sent-back' | 'queued';
  // What stopped a blocked one.
  causes?: string | undefined;
}

export interface PlanEditedLine {
  name: string;
  version: number;
}

export interface InjectedLine {
  name: string;
  part: string;
  text: string;
}

export interface DiscussionLine {
  name: string;
  item: string;
  n: number;
  total: number;
}

export interface JobRenamedLine {
  job: number;
  from: string;
  title: string;
}

export interface MessagedLine {
  name: string;
  text: string;
}

export interface PutOffLine {
  name: string;
}

export interface ProposalLine {
  proposal: number;
  // The agent it would have launched, once prepared.
  agent?: string | undefined;
}

export interface AnsweredLine {
  answers?: { n: number; answer: string }[] | undefined;
  name: string;
  answered: number;
  later: number;
  open: number;
  // Where the agent moved once every question was answered.
  status: string | null;
}

// Told to the session of a job its orchestrator leads.
export interface JobAnsweredLine extends AnsweredLine {
  job: number;
}

export interface PromotedLine {
  name: string;
  kind: string;
  mode: string;
  // The agent a new one replaced.
  replaced?: string;
}

export interface ModifiedLine {
  name: string;
  text: string;
}

export interface ClosedLine {
  name: string;
  reason?: string | undefined;
}

export interface TriagedLine {
  name: string;
  decided: number;
  toDecide: number;
  toRoute: number;
  deferred: number;
  outcome: string;
  applies?: boolean | undefined;
  note?: string | undefined;
  sent: number;
  target?: string | null | undefined;
  round?: { used: number; rounds: number } | undefined;
}

const short = (text: string, limit: number) =>
  text.length > limit ? `${text.slice(0, limit - 1)}…` : text;

const by = (actor: string | null) => (actor ? ` by the human (${actor})` : '');

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

function ended(data: EndedLine): string {
  if (data.status === 'blocked')
    return `blocked${data.blockedCause ? `: ${data.blockedCause}` : ''}`;
  const closed = data.status === 'closed';
  const parts = [closed ? 'ended, nothing to triage or apply, closed' : `ended · ${data.status}`];
  if (data.produced.length > 0) parts.push(data.produced.join(', '));
  if (data.questions) parts.push(plural(data.questions, 'question'));
  if (data.findings) {
    parts.push(
      `${plural(data.findings, 'finding')}${data.blocking ? `, ${data.blocking} blocking` : ''}`,
    );
  }
  if (data.recommendedThen) parts.push(`recommends ${data.recommendedThen}`);
  return parts.join(' · ');
}

function answered(data: AnsweredLine, actor: string | null): Fragment {
  const parts = [
    `${plural(data.answered, 'question')} answered${by(actor)}`,
    ...(data.answers ?? []).map(({ n, answer }) => `${n}. ${short(answer, TEXT_LIMIT)}`),
  ];
  if (data.later) parts.push(`${data.later} put off`);
  if (data.open) return { line: [...parts, `${data.open} still open`].join(' · '), waits: true };
  if (data.status) parts.push(`next: ${data.status}`);
  return { line: parts.join(' · '), waits: false };
}

function jobAnswered({ job, ...data }: JobAnsweredLine, actor: string | null): Fragment {
  const { line, ...rest } = answered({ ...data, status: null }, actor);
  return { ...rest, line: `${line} · told to the orchestrator of job ${job}` };
}

const APPLIED = {
  applied: 'applied, to test',
  committed: 'committed',
  unapplied: 'apply taken back',
  cancelled: 'apply cancelled',
  'sent-back': 'apply sent back to it',
  queued: 'apply queued again',
} as const;

function applied(data: AppliedLine, actor: string | null): Fragment {
  if (data.state === 'blocked') {
    return { line: `apply blocked${data.causes ? `: ${data.causes}` : ''}`, waits: true };
  }
  return { line: `${APPLIED[data.state]}${by(actor)}`, waits: false };
}

function triaged(data: TriagedLine, actor: string | null): Fragment {
  if (data.outcome === 'pending') {
    return {
      line: `${plural(data.decided, 'finding')} decided${by(actor)} · ${data.toDecide} to decide, ${data.toRoute} to route`,
      waits: true,
    };
  }
  const parts = [`triaged${by(actor)}`];
  if (data.outcome === 'looping' && data.round) {
    parts.push(`round ${data.round.used} of ${data.round.rounds} sent back, stays open`);
  } else if (data.outcome === 'promoting') parts.push('kept to fix once promoted, stays open');
  else if (data.applies) parts.push('its changes wait to be applied');
  else if (data.outcome === 'deferred') parts.push(`${data.deferred} deferred, stays open`);
  else if (data.outcome === 'corrected') parts.push('corrected, already closed');
  else parts.push(data.note ? `${short(data.note, TASK_LIMIT)}, closed` : 'closed');
  if (data.sent && data.target)
    parts.push(`${plural(data.sent, 'finding')} sent to ${data.target}`);
  return { line: parts.join(' · '), waits: false };
}

// The part after `agent <name>`, and a text that follows the line, such as an injected report.
// waits is the agent's state the event leaves: a later event that sets it settles an earlier one.
interface Fragment {
  line: string;
  body?: string;
  waits?: boolean;
}

export interface SpecNewsLine {
  text: string;
}

export interface StepLine {
  step: string;
  job?: number | undefined;
  reason?: string | undefined;
  holds?: string[] | undefined;
}

export type RemovedWorkflowsLine =
  | { text: string }
  | {
      runs: {
        id: number;
        name: string;
        agents: string[];
        next: string[];
        // Reviewers that sent all their findings, each with its target.
        recheck?: [string, string][];
      }[];
    };

function leftRuns(runs: Extract<RemovedWorkflowsLine, { runs: unknown }>['runs']): string {
  const lines = runs.map(({ id, name, agents, next, recheck = [] }) => {
    const open = agents.length
      ? `${agents.join(', ')} ${agents.length > 1 ? 'stay' : 'stays'} open`
      : 'no agent is left open';
    const rest = next.length ? `not started: ${next.join(', then ')}` : 'nothing left to start';
    const sent = recheck.map(
      ([reviewer, target]) =>
        `; ${reviewer} sent all its findings to ${target}: once ${target} has handed in, message it to check again, or close it to free ${target}`,
    );
    return `- ${name} (run ${id}): ${open}; ${rest}${sent.join('')}`;
  });
  return `${WORKFLOWS_REMOVED}. These were under way, and nothing starts their next steps any more. Tell the user:\n${lines.join('\n')}`;
}

const REGISTRY: Record<string, (data: never, actor: string | null) => Fragment> = {
  'workflows.removed': (data: RemovedWorkflowsLine) => ({
    line: 'text' in data ? data.text : leftRuns(data.runs),
  }),
  'spec.news': (data: SpecNewsLine) => ({ line: data.text }),
  'agent.stopped': () => ({ line: 'was stopped before it handed in', waits: true }),
  'gesture.answered': (data: GestureLine) => ({ line: data.text }),
  'lead.answered': (data: AnsweredUpLine) => ({
    line: `the human answered what was passed up: ${short(data.title, TASK_LIMIT)}`,
  }),
  'step.started': (data: StepLine) => ({ line: `step ${data.step} started` }),
  'step.blocked': (data: StepLine) => ({
    line: `step ${data.step} blocked: ${short(data.reason ?? '', TASK_LIMIT)}${data.holds?.length ? ` · holds ${data.holds.join(', ')}` : ''}`,
    waits: true,
  }),
  'step.skipped': (data: StepLine) => ({ line: `step ${data.step} skipped by hand` }),
  'agent.launched': (data: LaunchedLine, actor) => ({
    line: `launched${by(actor)} · ${data.kind} · ${data.mode}${data.preset ? ` · preset ${data.preset}` : ''}${data.task ? ` · task: ${short(data.task, TASK_LIMIT)}` : ''}`,
  }),
  'agent.ended': (data: EndedLine) => ({ line: ended(data), waits: data.status !== 'closed' }),
  'agent.failed': (data: FailedLine) => ({
    line: `failed: ${short(data.cause, TASK_LIMIT)}${data.turn ? ' · nothing retries it: send it on with agent_modify, close it with agent_drop, or pass it up' : ''}`,
    waits: true,
  }),
  'agent.down': (data: DownLine) => ({ line: `down: ${short(data.cause, TASK_LIMIT)}` }),
  'agent.resumed': (_data: ResumedLine, actor) => ({ line: `resumed${by(actor)}` }),
  'agent.unresumed': (data: UnresumedLine) => ({
    line: `not resumed: ${short(data.reason, TASK_LIMIT)}`,
  }),
  'agent.waiting': (data: WaitingLine) => ({
    line: `waits for room on this computer and starts by itself: ${data.reason}`,
  }),
  'agent.paused': (data: PausedLine) => ({
    line: data.reason.startsWith(OUT_OF_TOKENS)
      ? `paused, ${data.reason}: it waits to be resumed`
      : data.resumes
        ? `paused, ${data.reason}: it goes on by itself once the computer has stayed calm`
        : `stopped for the computer, ${data.reason}: what it left running was ended`,
  }),
  'agent.replaced': (data: ReplacedLine) => ({
    line: `closed, out of tokens: ${data.by} goes on in its place, on ${data.model}`,
  }),
  'machine.sensor': (data: SensorLine) => ({
    line: data.advice ?? stuckSensorText(data.sensor, data.config),
  }),
  'agent.injected': (data: InjectedLine, actor) => ({
    line: `report injected${by(actor)} (${data.part}), below`,
    body: data.text.trim(),
  }),
  'discussion.opened': (data: DiscussionLine) => ({
    line: `${data.item} ${data.n}/${data.total} is being discussed by the supervisor with ${data.name} in its thread; wait for the decision or answer`,
  }),
  'agent.promoted': (data: PromotedLine, actor) => ({
    line: `promoted${by(actor)} · ${data.kind} · ${data.mode}${data.replaced ? ` · replaces ${data.replaced}` : ''}`,
  }),
  'agent.modified': (data: ModifiedLine, actor) => ({
    line: `modified${by(actor)}${data.text ? ` · ${short(data.text, TASK_LIMIT)}` : ''}`,
  }),
  'job.renamed': (data: JobRenamedLine, actor) => ({
    line: `job ${data.job} "${data.from}" renamed "${data.title}"${by(actor)}`,
  }),
  'agent.messaged': (data: MessagedLine, actor) => ({
    line: `messaged${by(actor)} · ${short(data.text, TEXT_LIMIT)}`,
    waits: false,
  }),
  'apply.moved': applied,
  'plan.approved': (data: PlanApprovedLine, actor) => ({
    line: `plan approved${by(actor)} · ${data.steps} steps in ${
      data.job === undefined
        ? 'the job'
        : `job ${data.job} "${data.title}" · ${jobLeadText(data.lead)}`
    }`,
  }),
  'job.launched': (data: JobLaunchedLine, actor) => ({
    line: `${jobLaunchedText(data)}${by(actor)}`,
  }),
  'job.step': (data: JobStepLine) => ({ line: jobStepText(data) }),
  'job.ended': (data: JobEndedLine) => ({ line: jobEndedText(data) }),
  'job.ready': (data: JobReadyLine) => ({ line: jobReadyText(data) }),
  [VERIFY_HELD]: (data: VerifyHeldLine) => ({ line: data.text }),
  'job.done': (data: JobDoneLine) => ({ line: jobDoneText(data) }),
  'plan.edited': (data: PlanEditedLine, actor) => ({
    line: `plan edited${by(actor)} · version ${data.version}`,
  }),
  'agent.later': (_data: PutOffLine, actor) => ({ line: `put off${by(actor)}` }),
  'launch.dismissed': (data: ProposalLine, actor) => ({
    line: `${proposal(data)} dismissed${by(actor)}`,
  }),
  'launch.later': (data: ProposalLine, actor) => ({
    line: `${proposal(data)} put off${by(actor)}`,
  }),
  'questions.answered': answered,
  'job.answered': jobAnswered,
  'agent.closed': (data: ClosedLine, actor) => ({
    line: `closed${by(actor)}${data.reason ? `: ${short(data.reason, TASK_LIMIT)}` : ''}`,
    waits: false,
  }),
  'findings.triaged': triaged,
};

const proposal = (data: ProposalLine) =>
  `launch proposal ${data.proposal}${data.agent ? ` (${data.agent})` : ''}`;

// Who a line says it waits on: `you` is the model that reads it.
// `answer`: on an answer only the human gives.
export type Waiter = 'human' | 'answer' | 'you' | 'orchestrator';

const WAITS: Record<Waiter, string> = {
  human: ' · waits on the human',
  answer:
    ' · waits on the human, whose question it is: record only an answer they give in this conversation',
  you: ' · waits on you',
  orchestrator: ' · waits on the orchestrator',
};

/** Told once, such as a job's result: never dropped for room. */
export const isNeverDropped = (kind: string): boolean =>
  kind === 'job.step' ||
  kind === 'job.ended' ||
  kind === 'job.done' ||
  kind === 'workflows.removed' ||
  kind === 'spec.news';

// Only the last state an event set is told: what an agent waited for is stale once settled.
function lineOf(fragments: readonly Fragment[], waits: string): string {
  const last = fragments.findLastIndex((part) => part.waits !== undefined);
  return fragments
    .map((part, index) => (part.waits && index === last ? `${part.line}${waits}` : part.line))
    .join('; then ');
}

function fragment(item: MainContextItem): Fragment {
  const render = REGISTRY[item.kind] as
    | ((data: unknown, actor: string | null) => Fragment)
    | undefined;
  return render ? render(item.data, item.actor) : { line: item.kind };
}

function nameOf(item: MainContextItem): string | undefined {
  const data = item.data as { name?: unknown } | null;
  return typeof data?.name === 'string' ? data.name : undefined;
}

export interface MainContextText {
  lines: string[];
  // The block the main reads, marked as information.
  text: string;
  // The line each item is told in, by item id; none for those past the limit.
  items: Map<number, string>;
}

export const rucherContextBlock = (lines: readonly string[]) =>
  `<rucher-context>\n${lines.join('\n')}\n</rucher-context>`;

/** One line per agent, its events merged in order; past the limit, a count of the rest. */
export function renderMainContext(
  items: readonly MainContextItem[],
  limit = MAIN_CONTEXT_LIMIT,
  waiter: (item: MainContextItem) => Waiter = () => 'human',
): MainContextText {
  const groups: { name: string | undefined; items: MainContextItem[] }[] = [];
  const byAgent = new Map<number, (typeof groups)[number]>();
  for (const item of items) {
    const known = item.agentId === null ? undefined : byAgent.get(item.agentId);
    if (known) {
      known.items.push(item);
      continue;
    }
    const group = { name: nameOf(item), items: [item] };
    groups.push(group);
    if (item.agentId !== null) byAgent.set(item.agentId, group);
  }
  const shown = groups.slice(0, limit);
  const lines = shown.map((group) => {
    const fragments = group.items.map(fragment);
    const line = lineOf(fragments, WAITS[waiter(group.items[0]!)]);
    const bodies = fragments.flatMap((part) => (part.body ? [part.body] : []));
    return [group.name ? `agent ${group.name} ${line}` : line, ...bodies].join('\n');
  });
  const told = new Map(
    shown.flatMap((group, index) => group.items.map((item) => [item.id, lines[index]!])),
  );
  // Those past the limit are not counted: the next delivery tells them.
  const rest = groups
    .slice(limit)
    .flatMap((group) => group.items)
    .filter((item) => !isNeverDropped(item.kind)).length;
  if (rest > 0) lines.push(`+${plural(rest, 'event')}: agent_list for the rest`);
  return { lines, items: told, text: rucherContextBlock(lines) };
}
