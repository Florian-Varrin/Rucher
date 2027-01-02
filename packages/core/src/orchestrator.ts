import { type Agent, agentTarget, type MainContextItem, sanitizeNote } from '@rucher/carnet';
import { sessionAgents } from './read-cache.ts';
import { DEFAULT_HARNESS, type Handover, isEffort, RucherError } from '@rucher/protocol';
import {
  leadBrief,
  type LeadStep,
  leadWakeText,
  renderMainContext,
  VERIFY_HELD,
  OUT_OF_TOKENS,
  type Owner,
} from '@rucher/render';
import { reportPath } from '@rucher/system';
import { specMap } from './spec-map.ts';
import { servedHarness } from './harnesses/served.ts';
import type { Carnet } from './carnet.ts';
import { WORKSPACE_PROVIDER } from './domains.ts';
import { failedContext, waiterOf } from './main-context.ts';
import { commitBehind, handToSession } from './applied-commit.ts';
import { permissionFor } from './permissions.ts';
import { jobOwner, passUpRefusedCommits, passUpUndecided, sessionMayCommit } from './gestures.ts';
import { isListed, pendingItems } from './pending.ts';
import type { AgentEffect } from './agent-runtime.ts';
import { workspaceRules } from './prompt/prompt.ts';
import { allowedPickLine } from './config.ts';

export const LEAD_STOPPED = 'stopped by hand';
export const LEAD_CRASHED = 'it failed again right after its restart';

const SESSION_LINES: ReadonlySet<string> = new Set([
  'plan.approved',
  'job.answered',
  'job.launched',
  'job.step',
  'job.ended',
  'job.done',
]);

// What makes whoever leads take a turn; the other lines wait for that turn.
const WAKING = new Set([
  'agent.ended',
  'agent.failed',
  'agent.unresumed',
  'agent.closed',
  'agent.stopped',
  'step.blocked',
  'lead.answered',
  'gesture.answered',
  'job.ready',
  VERIFY_HELD,
]);

// The user's answers: the session reads them with its next turn.
const ANSWERS: ReadonlySet<string> = new Set(['gesture.answered', 'lead.answered']);

const blockedApply = ({ kind, data }: MainContextItem) =>
  kind === 'apply.moved' && (data as { state?: string } | null)?.state === 'blocked';

const wakesLead = (item: MainContextItem) => WAKING.has(item.kind) || blockedApply(item);

// A hand-in the server applies by itself: nothing to judge until it is done.
function serverHasIt(carnet: Carnet, { kind, agentId }: MainContextItem): boolean {
  const agent = kind === 'agent.ended' ? carnet.agents.byId(agentId ?? 0) : undefined;
  return !!agent && !isListed(carnet, agent);
}

/**
 * The states of an orchestrator. `moveLead` makes every move between them, but for the ones its
 * turns make (not started or at rest, to at work and back) and for giving its job back, which is
 * closing it.
 */
export type LeadState =
  | 'not_started'
  | 'at_rest'
  | 'at_work'
  // Its session is closed, or a server restart stopped it.
  | 'session_closed'
  | 'stopped'
  // Cut by a token limit.
  | 'held'
  | 'failed'
  | 'given_back';

export type LeadMove =
  // A person stops it.
  | { to: 'stop' }
  // It failed again right after its restart.
  | { to: 'fail' }
  // Its session closes or the server stops.
  | { to: 'close'; cause: string }
  // The server brings it back by itself.
  | { to: 'reopen' }
  // A person brings it back.
  | { to: 'resume' };

const UP: readonly LeadState[] = ['not_started', 'at_rest', 'at_work', 'session_closed'];

const FROM: Record<LeadMove['to'], readonly LeadState[]> = {
  stop: [...UP, 'held', 'failed'],
  fail: UP,
  close: UP,
  reopen: UP,
  resume: [...UP, 'stopped', 'held', 'failed'],
};

export function leadState(lead: Agent, atWork = false): LeadState {
  if (lead.status === 'closed') return 'given_back';
  const cause = lead.stopped?.cause;
  if (cause === LEAD_STOPPED) return 'stopped';
  if (cause === LEAD_CRASHED) return 'failed';
  if (cause?.startsWith(OUT_OF_TOKENS)) return 'held';
  if (lead.stopped) return 'session_closed';
  if (atWork) return 'at_work';
  return lead.harnessRef ? 'at_rest' : 'not_started';
}

/** A stop the server never lifts by itself. */
export function leadStays(agent: Agent): boolean {
  const state = leadState(agent);
  return state === 'stopped' || state === 'held' || state === 'failed';
}

/** False when its state does not allow the move. */
export function moveLead(
  carnet: Carnet,
  id: number,
  move: LeadMove,
  // Agents on their way back, which are not told as down.
  comingBack: (agent: number) => boolean = () => false,
): boolean {
  const lead = carnet.agents.byId(id);
  if (!lead || !FROM[move.to].includes(leadState(lead))) return false;
  if (move.to === 'reopen' || move.to === 'resume') {
    if (!lead.stopped) return true;
    carnet.agents.clearStop(id);
    tellDown(carnet, lead, comingBack);
    return true;
  }
  const cause = move.to === 'close' ? move.cause : move.to === 'stop' ? LEAD_STOPPED : LEAD_CRASHED;
  if (lead.stopped) carnet.agents.recause(id, cause);
  else carnet.agents.markStopped(id, { kind: 'down', cause });
  return true;
}

// Every way back says which agents of the job are down, unless it has read it already.
function tellDown(
  carnet: Carnet,
  lead: Agent,
  comingBack: (agent: number) => boolean = () => false,
): void {
  const { session } = lead;
  const lines = carnet.mainContext.list(session);
  for (const agent of carnet.agents.list(session)) {
    const { stopped } = agent;
    if (agent.job !== lead.job || agent.role === 'orchestrator' || stopped?.kind !== 'down') {
      continue;
    }
    if (comingBack(agent.id)) continue;
    const told = lines.some(
      (line) =>
        line.agentId === agent.id &&
        line.kind === 'agent.failed' &&
        line.createdAt >= stopped.since &&
        (line.deliveredAt === null || (line.via === 'lead' && line.deliveredAt >= lead.startedAt)),
    );
    if (!told) carnet.mainContext.enqueue(session, failedContext(agent, stopped.cause));
  }
}

export function jobLeader(carnet: Carnet, session: string, job: number): Agent | undefined {
  return carnet.agents
    .list(session)
    .find((agent) => agent.role === 'orchestrator' && agent.job === job);
}

/** The orchestrators that have their job in hand. */
export function sessionLeaders(carnet: Carnet, session: string): Agent[] {
  return sessionAgents(carnet, session).filter(
    (agent) =>
      agent.status !== 'closed' &&
      agent.role === 'orchestrator' &&
      agent.job !== null &&
      carnet.jobs.require(session, agent.job).owner === 'orchestrator',
  );
}

/**
 * Marks what waits on the human as passed up: an agent's items, or under the orchestrator's own
 * name what the job's steps wait for and, with no permission to apply, the applies left to it.
 */
export function passUpItems(carnet: Carnet, lead: Agent, name: string, why: string) {
  const { session } = lead;
  const own = sanitizeNote(name) === lead.name;
  const applies = own && !permissionFor(carnet, session, lead.job, 'apply');
  const items = pendingItems(carnet, session, []).filter((item) => {
    if (!own) return item.agent === sanitizeNote(name);
    if (item.job?.id !== lead.job) return false;
    return (
      item.agent === null || (applies && item.type === 'apply' && item.expected?.who === 'owner')
    );
  });
  let passed = 0;
  let toSession = 0;
  for (const item of items) {
    const work = Number(item.id.split(':')[1]);
    // Waiting for another's, it needs nobody.
    if (item.type === 'commit' && commitBehind(carnet, work).length) continue;
    if (sessionMayCommit(carnet, session, item)) {
      handToSession(carnet, work, { from: lead.name, why });
      toSession++;
    } else {
      carnet.passedUp.mark(session, item.id, { by: 'orchestrator', why });
      passed++;
    }
  }
  return { passed, toSession };
}

/** The orchestrator that says which of its job's agents the machine takes first. */
export function machineLead(carnet: Carnet, agent: Agent): Agent | undefined {
  if (agent.role === 'orchestrator' || agent.job === null) return undefined;
  return sessionLeaders(carnet, agent.session).find(
    (lead) => lead.job === agent.job && !leadStays(lead),
  );
}

/** Creates the orchestrator of a job and hands it the job. */
export function startLeader(
  carnet: Carnet,
  session: string,
  job: number,
  handover?: Handover,
  brief?: string,
): Agent {
  const row = carnet.sessions.require(session);
  // Closed ones keep theirs: two of a same name could not be told apart.
  const taken = new Set(
    carnet.agents.list(session, { includeClosed: true }).map((agent) => agent.name),
  );
  let name = `lead-${job}`;
  for (let n = 2; taken.has(name); n++) name = `lead-${job}-${n}`;
  const harness = row.harness ?? DEFAULT_HARNESS;
  const forks = servedHarness(harness)?.forks ?? true;
  const agent = carnet.jobs.startOrchestrator(session, {
    name,
    job,
    task: `Lead job ${job}`,
    context: forks ? 'fork' : 'cold',
    mission: forks ? undefined : brief,
    harness,
    model: row.model ?? undefined,
    effort: isEffort(row.effort) ? row.effort : undefined,
    level: 1,
  });
  carnet.jobs.handToOrchestrator(session, job, handover);
  tellDown(carnet, agent);
  return agent;
}

/** The job whose orchestrator a line is for; undefined for a line of the session. */
export function ledJob(carnet: Carnet, session: string, item: MainContextItem): number | undefined {
  // What the session follows its jobs by.
  if (SESSION_LINES.has(item.kind)) return undefined;
  let job: number | null | undefined;
  if (item.agentId === null) job = (item.data as { job?: number } | null)?.job;
  else {
    const agent = carnet.agents.byId(item.agentId);
    job = agent?.role === 'orchestrator' ? undefined : agent?.job;
  }
  if (job == null || carnet.jobs.require(session, job).owner !== 'orchestrator') return undefined;
  // What was queued before the job was first handed over stays the session's.
  const first = carnet.agents
    .list(session, { includeClosed: true })
    .find((agent) => agent.role === 'orchestrator' && agent.job === job);
  return first && item.createdAt >= first.startedAt ? job : undefined;
}

interface LeadQueue {
  // Not read yet.
  pending: MainContextItem[];
  // Read in a turn that never ended.
  unfinished: MainContextItem[];
}

function leadQueue(carnet: Carnet, session: string, job: number): LeadQueue {
  const own = (item: MainContextItem) => ledJob(carnet, session, item) === job;
  return {
    pending: carnet.mainContext.pending(session).filter(own),
    unfinished: carnet.mainContext
      .list(session, { delivered: true })
      .toReversed()
      .filter((item) => item.via === 'lead' && item.text === null && own(item)),
  };
}

export function leadBriefText(carnet: Carnet, agent: Agent): string {
  const { session } = agent;
  const job = carnet.jobs.require(session, agent.job!);
  const frozen = carnet.steps.frozen(job.id);
  if (!carnet.workspace)
    throw new RucherError('NO_WORKSPACE', 'The server runs agents of a workspace only');
  const views = new Map(carnet.steps.views(session, job.id).map((view) => [view.step.id, view]));
  const steps: LeadStep[] = frozen.map(({ step }) => ({
    id: step.id,
    title: step.title,
    kind: step.kind,
    state: views.get(step.id)!.state,
    goal: step.brief?.goal,
  }));
  const reports = [
    ...new Set(
      carnet.agents
        .list(session, { includeClosed: true })
        .filter((one) => one.job === job.id && carnet.steps.ofPlan(one.id).length > 0)
        .map((one) => one.reportPath ?? reportPath(carnet.workspace!, one.name, one.id)),
    ),
  ];
  const told = leadBrief({
    name: agent.name,
    job: job.id,
    title: job.title,
    steps,
    reports,
    words: job.handover?.words,
    brief: agent.mission ?? undefined,
    rules: workspaceRules(carnet.workspace) || undefined,
    specs: specMap(carnet, session, agent.name),
    allowed: allowedPickLine(carnet.env, carnet.workspace),
  });
  if (!job.destination) return told;
  return `${told}\n\n${WORKSPACE_PROVIDER.aimNote(carnet.workspace, job.destination, null)}`;
}

/**
 * The unread lines the session is to take a turn for. A line about an agent whose item is the
 * session's counts whatever its kind. `unread`: delivered lines it has not read yet.
 */
export function sessionOwed(
  carnet: Carnet,
  session: string,
  unread: ReadonlySet<number> = new Set(),
): MainContextItem[] {
  const lines = unread.size
    ? carnet.mainContext
        .list(session)
        .toReversed()
        .filter((item) => item.deliveredAt === null || unread.has(item.id))
    : carnet.mainContext.pending(session);
  // A gesture of the user wakes nobody.
  const own = lines.filter(
    (item) =>
      item.actor === null && !ANSWERS.has(item.kind) && ledJob(carnet, session, item) === undefined,
  );
  if (own.length === 0) return [];
  const items = pendingItems(carnet, session, []).filter((item) => item.expected?.who === 'owner');
  return own.filter((item) => {
    const agent = item.agentId === null ? undefined : carnet.agents.byId(item.agentId);
    const theirs = !!agent && items.some((one) => one.agent === agent.name);
    if (serverHasIt(carnet, item)) return false;
    // A blocked apply the server moves itself needs nobody.
    if (!wakesLead(item) || blockedApply(item)) return theirs;
    // A step of an approved plan is told with the next turn, unless the session is to judge it.
    if (item.kind === 'agent.ended' && agent && carnet.steps.planned(agent.id)) return theirs;
    return true;
  });
}

const HELD = 'session.held';
const RELEASED = 'session.released';

const COMPACTED = 'session.compacted';
const RESTATED = 'session.restated';

/** Whether a compaction left the conversation without the session's state. */
export function restateDue(carnet: Carnet, session: string): boolean {
  const [last] = carnet.mainContext.list(session, { kinds: [COMPACTED, RESTATED], limit: 1 });
  return last?.kind === COMPACTED;
}

export function setRestateDue(carnet: Carnet, session: string, due: boolean): void {
  if (restateDue(carnet, session) === due) return;
  const { id } = carnet.mainContext.enqueue(session, { kind: due ? COMPACTED : RESTATED });
  // A mark, never read by anyone.
  carnet.mainContext.deliver(session, 'tool', [id]);
}

/** Whether the session waits for the user, as after a Stop or a failed turn. */
export function sessionHeld(carnet: Carnet, session: string): boolean {
  const [last] = carnet.mainContext.list(session, { kinds: [HELD, RELEASED], limit: 1 });
  return last?.kind === HELD;
}

export function setSessionHeld(carnet: Carnet, session: string, held: boolean): void {
  if (sessionHeld(carnet, session) === held) return;
  const { id } = carnet.mainContext.enqueue(session, { kind: held ? HELD : RELEASED });
  // A mark, never read by anyone.
  carnet.mainContext.deliver(session, 'tool', [id]);
}

// A hand-in that waits on the human alone says nothing the orchestrator is to judge, nor does a
// blocked apply the server moves itself.
function waking(carnet: Carnet, session: string, pending: readonly MainContextItem[]): boolean {
  const woken = pending.filter((item) => wakesLead(item) && !serverHasIt(carnet, item));
  const judged = (item: MainContextItem) => item.kind === 'agent.ended' || blockedApply(item);
  if (woken.some((item) => !judged(item))) return true;
  if (woken.length === 0) return false;
  const items = pendingItems(carnet, session, []);
  return woken.some((line) => {
    const name = carnet.agents.byId(line.agentId ?? 0)?.name;
    const own = items.filter((item) => item.agent === name);
    if (own.length === 0) return !blockedApply(line);
    return own.some((item) => item.expected?.who === 'owner');
  });
}

export interface LeadWake {
  text: string;
  // The lines it tells for the first time.
  ids: number[];
  // Each line as it reads it, by item id.
  read: [number, string][];
}

/** What to wake it with now; undefined when nothing needs it. */
export function leadWake(carnet: Carnet, lead: Agent): LeadWake | undefined {
  const { pending, unfinished } = leadQueue(carnet, lead.session, lead.job!);
  if (unfinished.length === 0 && !waking(carnet, lead.session, pending)) return undefined;
  const waiter = waiterOf(carnet);
  const told = [...unfinished, ...pending];
  const { lines } = renderMainContext(told, Infinity, waiter);
  return {
    text: leadWakeText(lead.job!, lines, unfinished.length > 0),
    ids: pending.map((item) => item.id),
    read: told.map((item) => [item.id, renderMainContext([item], 1, waiter).lines[0]!]),
  };
}

/**
 * Passes up the applies an owner's turn leaves of what was reviewed there: by a reviewer it read
 * of, or one closed or decided since `since`. None under a permission to apply.
 */
export function passUpReviewed(
  carnet: Carnet,
  session: string,
  by: Owner,
  // By agent, when what was read of it was written.
  read: ReadonlyMap<string, string>,
  since: string | undefined,
  atWork?: (agent: number) => boolean,
): AgentEffect[] {
  const targets = new Map<string, string>();
  for (const reviewer of carnet.agents.list(session, { includeClosed: true })) {
    const name = reviewer.target ? agentTarget(reviewer.target) : undefined;
    if (!name) continue;
    const touched = [
      read.get(reviewer.name),
      reviewer.status === 'closed' ? reviewer.statusSince : undefined,
      carnet.findings.lastDecision(reviewer.id),
    ].filter((at, index) => !!at && (index === 0 || (since !== undefined && at >= since)));
    const at = touched.reduce<string>((last, one) => (one! > last ? one! : last), '');
    if (!at || at <= (targets.get(name) ?? '')) continue;
    if (jobOwner(carnet, session, reviewer.job) !== by) continue;
    if (permissionFor(carnet, session, reviewer.job, 'apply')) continue;
    targets.set(name, at);
  }
  if (!targets.size) return [];
  const applies = pendingItems(carnet, session, []).filter(
    (item) => item.type === 'apply' && targets.has(item.agent!),
  );
  return passUpUndecided(carnet, session, applies, targets, by, false, atWork);
}

/** A turn of it ended well: what it read is dealt with. Gives what it left for the server to do. */
export function leadDealtWith(
  carnet: Carnet,
  lead: Agent,
  read: ReadonlyMap<number, string> = new Map(),
  atWork?: (agent: number) => boolean,
  // From when a close or a decision counts.
  since?: string,
): AgentEffect[] {
  const { unfinished } = leadQueue(carnet, lead.session, lead.job!);
  const given = new Map<string, string>();
  for (const { agentId, createdAt, kind, data } of unfinished) {
    const step = kind === 'step.blocked' || kind === VERIFY_HELD;
    const keys = [
      carnet.agents.byId(agentId ?? 0)?.name,
      step ? `job ${(data as { job: number }).job}` : undefined,
    ];
    for (const key of keys) {
      if (key !== undefined && createdAt > (given.get(key) ?? '')) given.set(key, createdAt);
    }
  }
  const effects: AgentEffect[] = [];
  if (given.size) {
    const items = pendingItems(carnet, lead.session, []);
    effects.push(
      ...passUpUndecided(carnet, lead.session, items, given, 'orchestrator', false, atWork),
    );
  }
  // Listed again: a report closed just above held its target until then.
  effects.push(...passUpReviewed(carnet, lead.session, 'orchestrator', given, since, atWork));
  // It names every refused commit, and no later line names those of earlier steps.
  if (unfinished.some(({ kind }) => kind === 'job.ready')) {
    passUpRefusedCommits(carnet, lead, pendingItems(carnet, lead.session, []));
  }
  for (const item of unfinished) {
    const text = read.get(item.id) ?? renderMainContext([item]).lines[0]!;
    carnet.mainContext.setText(lead.session, item.id, text);
  }
  return effects;
}
