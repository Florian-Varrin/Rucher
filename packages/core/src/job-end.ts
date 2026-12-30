import {
  type Agent,
  type CarnetEvent,
  deliverablesOf,
  deliverOf,
  isOpen,
  isVerify,
  verifyHolding,
  type JobStep,
  JOB_TARGET,
} from '@rucher/carnet';
import {
  type ApplyEntry,
  type JobDoneOffer,
  type JobDoneRefusal,
  RucherError,
} from '@rucher/protocol';
import {
  ACT_WORDS,
  JOB_MISSING,
  type JobMissingWords,
  jobCommitAsk,
  jobCommitUnsaid,
  jobDoneOfferText,
  jobNoStepsText,
  jobSkippedOpen,
  type JobReadyLine,
  jobSummaryText,
} from '@rucher/render';
import { reviewTargetDirectory, rm } from '@rucher/system';
import { createHash } from 'node:crypto';
import { commitRefused, setAskedCommit } from './applied-commit.ts';
import { waitingApply } from './apply-choices.ts';
import type { Carnet } from './carnet.ts';
import { gestureSetting, heardWords, heldGestures, PUSH_TOOL, withdrawHeld } from './gestures.ts';
import { jobLeader, leadDealtWith, ledJob } from './orchestrator.ts';
import { permissionFor } from './permissions.ts';
import { askedSince, heldForTokens } from './token-limits.ts';

// What the server knows of a job's end, all read from Carnet. Whether the work is worth calling
// done is for whoever declares it.

export const JOB_DONE_TOOL = 'job_done';

const SETTLED: ReadonlySet<string> = new Set(['applied', 'done', 'skipped']);

export const stepsUnderWay = (carnet: Carnet, job: number): boolean =>
  carnet.steps.list(job).some(({ status }) => !SETTLED.has(status));

export interface JobEndInput {
  job: number;
  summary: string;
  commit?: boolean | undefined;
  // The agents this call committed, and what their commit left behind.
  committed?: readonly string[] | undefined;
  kept?: readonly string[] | undefined;
}

export interface JobEnd {
  summary: string;
  // This call recorded it.
  first: boolean;
  // Closed by this call, with a process to stop.
  closed: number[];
}

interface Payload {
  job: number;
  // As its declarer wrote it.
  said: string;
  summary: string;
  lastAgent: number;
}

let agentsRead: Map<string, Agent[]> | undefined;

/** Reads each session's agents once for all of `read`, which writes nothing. */
export function readingAgentsOnce<T>(read: () => T): T {
  agentsRead = new Map();
  try {
    return read();
  } finally {
    agentsRead = undefined;
  }
}

function sessionAgents(carnet: Carnet, session: string): Agent[] {
  const all = agentsRead?.get(session) ?? carnet.agents.list(session, { includeClosed: true });
  agentsRead?.set(session, all);
  return all;
}

const agentsOf = (carnet: Carnet, session: string, job: number): Agent[] =>
  sessionAgents(carnet, session).filter(
    (agent) => agent.job === job && agent.role !== 'orchestrator',
  );

const statusOf = (agent: Agent) => agent.pendingStatus ?? agent.status;

const agentOf = (carnet: Carnet, entry: ApplyEntry) =>
  carnet.agents.byId(carnet.applies.agentId(entry.id)!)!;

/** The job's applies that are in the checkout and not committed. */
export function uncommittedApplies(carnet: Carnet, session: string, job: number): ApplyEntry[] {
  return carnet.applies.ofJob(session, job).filter(({ state }) => state === 'applied');
}

/** Whether what the job was approved to deliver goes as far as a commit. */
const planCommits = (agent: Agent) => {
  const level = deliverOf(agent)?.level;
  return level === 'commit' || level === 'pr';
};

// Whether a finding sent back has had no hand-in of its reviewer since.
const unchecked = (agent: Agent, deliveredAt: string | null) =>
  deliveredAt === null || deliveredAt >= (agent.doneAt ?? '');

const holdingOf = (carnet: Carnet, agent: Agent) =>
  verifyHolding(carnet.findings.ofAgent(agent.id), agent.doneAt);

const skippedSteps = (carnet: Carnet, job: number) =>
  carnet.steps.list(job).filter(({ status }) => status === 'skipped');

function verifyFailed(carnet: Carnet, agent: Agent): boolean {
  if (!isVerify(agent) || !holdingOf(carnet, agent).length) return false;
  return !skippedSteps(carnet, agent.job ?? 0).some((row) => row.agentId === agent.id);
}

// A verify skipped is named with what it leaves open.
function skippedName(carnet: Carnet, { step, agentId }: JobStep): string {
  const agent = agentId === null ? undefined : carnet.agents.byId(agentId);
  const open = agent && isVerify(agent) ? holdingOf(carnet, agent) : [];
  return open.length ? jobSkippedOpen(step.id, open) : step.id;
}

export type JobPoint = JobMissingWords & { agent?: string };

// What an open agent still keeps the job waiting for.
function agentMissing(carnet: Carnet, agent: Agent): JobMissingWords | undefined {
  const { name, session } = agent;
  const status = statusOf(agent);
  if (status === 'running') return JOB_MISSING.working(name);
  if (status === 'blocked') return JOB_MISSING.blocked(name);
  if (status === 'answer' || status === 'discussing') return JOB_MISSING.waits(name);
  const questions = carnet.questions.list(session, name, true).length;
  if (questions) return JOB_MISSING.questions(name, questions);
  const findings = carnet.findings.ofAgent(agent.id).filter(isOpen).length;
  if (findings) return JOB_MISSING.findings(name, findings);
  const unapplied =
    status === 'apply' ||
    (status === 'review' &&
      !!agent.isolatedSpace &&
      !carnet.applies
        .ofAgent(agent.id)
        .some(({ state }) => state === 'applied' || state === 'committed'));
  if (unapplied && !agent.nothingToApply && !waitingApply(carnet, agent.id)) {
    return JOB_MISSING.notApplied(name);
  }
  return undefined;
}

// Whether the agent took up its work after the last hand-in of its loop's target, now at rest.
function sawLastWork(carnet: Carnet, agent: Agent, target: number | null | undefined): boolean {
  const worker = target ? carnet.agents.byId(target) : undefined;
  const since = carnet.events.lastSetToWork(agent.id);
  if (!worker?.doneAt || !since) return false;
  const busy = ['running', 'blocked', 'answer', 'discussing'].includes(statusOf(worker));
  return !busy && worker.doneAt < since;
}

/** The reviewer of an approved loop that checked the last rework and has nothing left to say. */
export function endsLoop(carnet: Carnet, agent: Agent): boolean {
  const { job } = agent;
  if (job === null || statusOf(agent) !== 'review') return false;
  const rows = carnet.steps.list(job);
  const back = rows.find((row) => row.agentId === agent.id && row.step.loop)?.step.loop!.back;
  if (back === undefined) return false;
  return (
    sawLastWork(carnet, agent, rows.find((row) => row.step.id === back)?.agentId) &&
    !agentMissing(carnet, agent) &&
    !verifyFailed(carnet, agent) &&
    !carnet.findings
      .ofAgent(agent.id)
      .some((one) => one.decision === 'sent' && unchecked(agent, one.deliveredAt))
  );
}

/**
 * Handed in, with nothing left to apply, answer or run, and nothing on its way to it: closing it
 * decides nothing. In doubt, false. Whether a turn of it runs only its server knows.
 */
export function nothingLeft(carnet: Carnet, agent: Agent): boolean {
  return !owesWork(carnet, agent) && !waitedFor(carnet, agent) && !readByAnother(carnet, agent);
}

// Something it has still to do, or that is to be decided about its own work.
function owesWork(carnet: Carnet, agent: Agent): boolean {
  const status = statusOf(agent);
  if (status !== 'review' && !(status === 'apply' && agent.nothingToApply)) return true;
  if (agent.role === 'orchestrator' || agent.pendingStatus) return true;
  // A plan still waits for its approval.
  if (deliverablesOf(agent).includes('plan')) return true;
  if (agentMissing(carnet, agent) || verifyFailed(carnet, agent)) return true;
  if (waitingApply(carnet, agent.id)) return true;
  return carnet.findings
    .ofAgent(agent.id)
    .some((one) => one.decision === 'sent' && unchecked(agent, one.deliveredAt));
}

// Something on its way to it, or that would set it going again.
function waitedFor(carnet: Carnet, agent: Agent): boolean {
  const { id, session, blockedOn } = agent;
  if (agent.stopped || agent.deferred || agent.waitingForRoomSince) return true;
  if (heldForTokens(agent) || askedSince(carnet, agent)) return true;
  if (carnet.agents.roomEntries().some((entry) => entry.id === id)) return true;
  if (carnet.discussions.openOf(id).length) return true;
  const blocker = blockedOn ? carnet.agents.get(session, blockedOn) : undefined;
  if (blocker && blocker.status !== 'closed') return true;
  return heldGestures(carnet, session).some(
    (held) => held.act !== 'close' && held.agents.some((one) => one.id === id),
  );
}

// Another agent, or a step, still needs it open.
function readByAnother(carnet: Carnet, agent: Agent): boolean {
  const reading = carnet.agents
    .list(agent.session)
    .some((other) => other.target === agent.name && owesWork(carnet, other));
  if (reading) return true;
  const rows = agent.job === null ? [] : carnet.steps.list(agent.job);
  const own = rows.filter((row) => row.agentId === agent.id).map((row) => row.step.id);
  const names = (id: string | undefined) => id !== undefined && own.includes(id);
  return rows.some(({ step, agentId }) => {
    const follows = [step.target, step.continue, ...(step.deps ?? [])].some(names);
    if (follows && agentId === null) return true;
    if (!step.loop) return false;
    // A loop may still send work back to it, or it may still check that work.
    if (agentId === agent.id) return !endsLoop(carnet, agent);
    if (!names(step.loop.back)) return false;
    const checker = agentId === null ? undefined : carnet.agents.byId(agentId);
    return !checker || (checker.status !== 'closed' && !endsLoop(carnet, checker));
  });
}

function stepMissing(carnet: Carnet, session: string, job: number): JobPoint[] {
  const agents = new Map(agentsOf(carnet, session, job).map((agent) => [agent.id, agent]));
  return carnet.steps
    .views(session, job, sessionAgents(carnet, session))
    .flatMap(({ step, state }) => {
      if (SETTLED.has(state)) return [];
      if (state === 'blocked') {
        const row = carnet.steps.list(job).find((one) => one.step.id === step.id)!;
        const agent = row.agentId === null ? undefined : agents.get(row.agentId);
        // An open agent says it itself.
        return agent && agent.status !== 'closed' ? [] : [JOB_MISSING.blockedStep(step.id)];
      }
      return state === 'waiting' || state === 'ready' ? [JOB_MISSING.notStarted(step.id)] : [];
    });
}

function workMissing(carnet: Carnet, session: string, job: number): JobPoint[] {
  const agents = agentsOf(carnet, session, job);
  const own = agents.flatMap((agent) => {
    const open = agent.status === 'closed' ? undefined : agentMissing(carnet, agent);
    return [
      ...(open ? [open] : []),
      ...(verifyFailed(carnet, agent)
        ? [JOB_MISSING.verify(agent.name, holdingOf(carnet, agent))]
        : []),
    ].map((words) => ({ ...words, agent: agent.name }));
  });
  const applies = carnet.applies
    .ofJob(session, job)
    .filter((entry) => {
      const agent = carnet.agents.byId(carnet.applies.agentId(entry.id)!)!;
      return waitingApply(carnet, agent.id)?.id === entry.id && agent.status !== 'closed';
    })
    .map((entry) => ({ ...JOB_MISSING.apply(entry.agent, entry.state), agent: entry.agent }));
  return [...stepMissing(carnet, session, job), ...own, ...applies];
}

/** Whether its steps and agents have nothing left to do. A step may still be shown as at work. */
export const workFinished = (carnet: Carnet, session: string, job: number): boolean =>
  workMissing(carnet, session, job).length === 0;

/** One point per thing that keeps the job from being done; none when it can be declared. */
export function jobMissing(carnet: Carnet, session: string, job: number): JobPoint[] {
  const held = heldGestures(carnet, session)
    // A commit that is not pushed leaves the work done.
    .filter(
      (gesture) =>
        gesture.job === job && gesture.tool !== JOB_DONE_TOOL && gesture.tool !== PUSH_TOOL,
    )
    .map((gesture) =>
      JOB_MISSING.held(`${ACT_WORDS[gesture.act]} ${gesture.subjects.join(', ')}`.trim()),
    );
  return [...workMissing(carnet, session, job), ...held];
}

interface Uncommitted {
  agent: Agent;
  // Marked applied with no apply of the server: nothing it can commit.
  byHand: boolean;
}

/** The job's work that is in the checkout and not committed. */
function uncommittedWork(carnet: Carnet, session: string, job: number): Uncommitted[] {
  const applied = uncommittedApplies(carnet, session, job).map((entry) => ({
    agent: agentOf(carnet, entry),
    byHand: false,
  }));
  const byHand = agentsOf(carnet, session, job)
    .filter(
      (agent) =>
        agent.status !== 'closed' &&
        statusOf(agent) === 'test' &&
        !carnet.applies
          .ofAgent(agent.id)
          .some(({ state }) => state === 'applied' || state === 'committed'),
    )
    .map((agent) => ({ agent, byHand: true }));
  return [...applied, ...byHand];
}

const namesOf = (work: readonly Uncommitted[]) => [...new Set(work.map(({ agent }) => agent.name))];

/** The agents whose work is not committed, by whether the plan approved a commit. */
function uncommitted(carnet: Carnet, session: string, job: number) {
  const work = uncommittedWork(carnet, session, job);
  return {
    commits: namesOf(work.filter(({ agent }) => planCommits(agent))),
    applies: namesOf(work.filter(({ agent }) => !planCommits(agent))),
  };
}

/** Whether the job's end commits: as said, else as planned; undefined while neither tells. */
export function commitOf(
  carnet: Carnet,
  session: string,
  job: number,
  asked: boolean | undefined,
): boolean | undefined {
  if (asked !== undefined || jobEnded(carnet, session, job)) return asked;
  const { commits, applies } = uncommitted(carnet, session, job);
  const unasked =
    gestureSetting(carnet, 'commit').value === 'auto' ||
    !!permissionFor(carnet, session, job, 'commit');
  if (unasked) {
    return commits.length || applies.length ? true : undefined;
  }
  return commits.length && !applies.length ? true : undefined;
}

/** The refusal of an end that leaves it open whether applied work is committed. */
export function commitUnsaid(carnet: Carnet, session: string, job: number): string | undefined {
  const work = uncommitted(carnet, session, job);
  if (!work.commits.length && !work.applies.length) return undefined;
  return jobCommitUnsaid(job, work, heardWords(carnet.jobs.require(session, job)));
}

/** The question a client asks when `commit` has to be said. */
export function commitAsk(
  carnet: Carnet,
  session: string,
  job: number,
): JobDoneRefusal['ask'] | undefined {
  const work = uncommitted(carnet, session, job);
  return work.commits.length || work.applies.length ? jobCommitAsk(work) : undefined;
}

/**
 * A digest of what keeps the job from being done and of the work a commit would take, so that what a
 * client was told of either can be known to hold still.
 */
export function jobDoneStamp(carnet: Carnet, session: string, job: number): string {
  const holds = [
    [...jobMissing(carnet, session, job), ...commitMissing(carnet, session, job)].map(
      ({ text }) => text,
    ),
    namesOf(uncommittedWork(carnet, session, job)),
    commitContents(carnet, session, job),
    // A permission given since changes what an end would commit.
    commitOf(carnet, session, job, undefined) ?? null,
  ];
  return createHash('sha256').update(JSON.stringify(holds)).digest('hex').slice(0, 16);
}

/**
 * What a client offers to declare the job done; none for a job without steps, or done. `underWay`
 * says whether the end being made commits.
 */
export function jobDoneOffer(
  carnet: Carnet,
  session: string,
  job: number,
  underWay?: { commits: boolean },
): JobDoneOffer | undefined {
  if (carnet.steps.frozen(job).length === 0 || jobEnded(carnet, session, job)) return undefined;
  const planned = !underWay && commitOf(carnet, session, job, undefined) === true;
  const work = planned ? uncommitted(carnet, session, job) : undefined;
  // Applies are among them only when a permission to commit made them part of it.
  const names = work ? [...work.commits, ...work.applies] : [];
  return {
    ...jobDoneOfferText(names, underWay?.commits),
    stamp: jobDoneStamp(carnet, session, job),
    ...(underWay ? { underWay: true as const } : {}),
  };
}

/** The uncommitted work a commit cannot reach. */
export function commitMissing(carnet: Carnet, session: string, job: number): JobPoint[] {
  const missing = uncommittedWork(carnet, session, job).flatMap(({ agent, byHand }) => {
    const { name } = agent;
    if (byHand) return [{ ...JOB_MISSING.byHand(name), agent: name }];
    return agent.status === 'closed' ? [{ ...JOB_MISSING.dropped(name), agent: name }] : [];
  });
  return [...new Map(missing.map((point) => [point.text, point])).values()];
}

/** What refuses a job's end, a commit of it included when `commit`; none once it is recorded. */
export function jobEndBlocks(
  carnet: Carnet,
  session: string,
  job: number,
  commit: boolean | undefined,
): JobPoint[] {
  const over = jobEnded(carnet, session, job) && !(commit && commitDue(carnet, session, job));
  if (over) return [];
  return [
    ...jobMissing(carnet, session, job),
    ...(commit ? commitMissing(carnet, session, job) : []),
  ];
}

/** Whether a commit of the job's end still has something to do. */
export const commitDue = (carnet: Carnet, session: string, job: number) =>
  uncommittedWork(carnet, session, job).length > 0;

/** What a commit of the job would take, to tell whether that changed. */
export const commitContents = (
  carnet: Carnet,
  session: string,
  job: number,
): [number, string | null][] =>
  uncommittedApplies(carnet, session, job).map((entry) => [
    entry.id,
    agentOf(carnet, entry).doneAt,
  ]);

/** The job's end as declared, unless work was taken up again since. */
export function jobEnded(
  carnet: Carnet,
  session: string,
  job: number,
): { said: string; summary: string } | undefined {
  const event: CarnetEvent | undefined = carnet.events.lastJobEnd(session, job);
  if (!event) return undefined;
  const { said, summary, lastAgent } = event.payload as Payload;
  const again =
    stepsUnderWay(carnet, job) ||
    agentsOf(carnet, session, job).some(
      (agent) =>
        agent.id > lastAgent || (agent.status !== 'closed' && statusOf(agent) === 'running'),
    );
  return again
    ? undefined
    : { said, summary: carnet.jobs.require(session, job).summary ?? summary };
}

/** The summary as declared, with what the server knows of the work. */
function fullSummary(carnet: Carnet, session: string, said: string, input: JobEndInput): string {
  const { job, commit, kept = [] } = input;
  const work = uncommittedWork(carnet, session, job);
  const declined = commit === false ? work.filter(({ agent }) => planCommits(agent)) : [];
  const ids = new Set(declined.map(({ agent }) => agent.id));
  return jobSummaryText({
    summary: said,
    skipped: skippedSteps(carnet, job).map((row) => skippedName(carnet, row)),
    uncommitted: namesOf(work.filter(({ agent }) => !ids.has(agent.id))),
    declined: namesOf(declined),
    unpublished: agentsOf(carnet, session, job)
      .filter((agent) => deliverOf(agent)?.level === 'pr')
      .map(({ name }) => name),
    kept,
  });
}

/** A job a plan or `job_start` gave steps; another one ends with its agents. */
export function requireSteps(carnet: Carnet, session: string, job: number): JobStep[] {
  carnet.jobs.require(session, job);
  if (carnet.steps.frozen(job).length === 0) {
    throw new RucherError('INVALID_INPUT', jobNoStepsText(job));
  }
  return carnet.steps.list(job);
}

/**
 * Records the end of a job: its orchestrator and the agents whose report was all they had to give
 * are closed. A second call records nothing and answers the first.
 */
export function endJob(carnet: Carnet, session: string, input: JobEndInput): JobEnd {
  const { job, summary } = input;
  // Declined, no commit asked earlier is made later.
  if (input.commit === false) {
    for (const { id } of uncommittedApplies(carnet, session, job)) {
      setAskedCommit(carnet, id, undefined);
    }
  }
  const known = jobEnded(carnet, session, job);
  if (known) {
    let told = known.summary;
    // A commit made after the end makes what it said of the work false.
    if (input.committed?.length) {
      told = fullSummary(carnet, session, known.said, input);
      carnet.jobs.update(session, job, { summary: told });
    }
    return { summary: told, first: false, closed: [] };
  }
  requireSteps(carnet, session, job);
  const agents = agentsOf(carnet, session, job);
  const open = agents.filter((agent) => agent.status !== 'closed');
  const full = fullSummary(carnet, session, summary, input);
  const lead = jobLeader(carnet, session, job);
  const closed: number[] = [];
  // Applied work waits for the user's test and commit: it stays open.
  for (const agent of open) {
    if (statusOf(agent) === 'test') continue;
    carnet.agents.drop(session, agent.name, 'job done');
    closed.push(agent.id);
  }
  // Before the lead's lines are dropped, which the withdrawal adds to.
  for (const held of heldGestures(carnet, session)) {
    if (held.job === job && held.tool === JOB_DONE_TOOL && !held.started) {
      withdrawHeld(carnet, session, held);
    }
  }
  if (lead && lead.status !== 'closed') {
    // What it read is dealt with, and what it has not read is about a job that is over.
    leadDealtWith(carnet, lead);
    for (const item of carnet.mainContext.pending(session)) {
      if (ledJob(carnet, session, item) === job) carnet.mainContext.drop(session, item.id);
    }
    carnet.agents.drop(session, lead.name, 'job done');
    closed.push(lead.id);
  }
  const { title } = carnet.jobs.require(session, job);
  carnet.jobs.update(session, job, { summary: full });
  carnet.events.log(session, {
    type: 'job_done',
    note: full,
    payload: {
      job,
      said: summary,
      summary: full,
      lastAgent: Math.max(0, ...agents.map(({ id }) => id)),
    } satisfies Payload,
  });
  carnet.mainContext.enqueue(session, { kind: 'job.done', data: { job, title, summary: full } });
  return { summary: full, first: true, closed };
}

/** Removes the patches written for the reviews of the whole job, which no one reads any more. */
export function dropJobPatches(carnet: Carnet, session: string, job: number): void {
  const { workspace } = carnet;
  if (!workspace) return;
  for (const agent of agentsOf(carnet, session, job)) {
    if (agent.status !== 'closed' || agent.target !== JOB_TARGET) continue;
    rm(reviewTargetDirectory(workspace, agent.id), { recursive: true, force: true });
  }
}

/** Tells the orchestrator once that every step of its job is finished. */
export function noteJobReady(carnet: Carnet, session: string, job: number): void {
  const rows = carnet.steps.list(job);
  if (carnet.steps.frozen(job).length === 0 || !workFinished(carnet, session, job)) return;
  if (jobEnded(carnet, session, job)) return;
  // A rework hands in again: each finish is told once.
  const key = JSON.stringify(
    rows.map(({ step, agentId, round }) => [
      step.id,
      agentId,
      round,
      agentId === null ? null : carnet.agents.byId(agentId)?.doneAt,
    ]),
  );
  const told = carnet.mainContext
    .list(session, { kinds: ['job.ready'] })
    .find((item) => (item.data as JobReadyLine).job === job);
  if (told && (told.data as JobReadyLine).key === key) return;
  const commit = commitOf(carnet, session, job, undefined);
  const unsaid = commit === undefined ? commitUnsaid(carnet, session, job) : undefined;
  const missing = [
    ...[
      ...jobMissing(carnet, session, job),
      ...(commit ? commitMissing(carnet, session, job) : []),
    ].map(({ text }) => text),
    ...(unsaid ? [unsaid] : []),
  ];
  const refused = namesOf(
    uncommittedWork(carnet, session, job).filter(({ agent }) => commitRefused(carnet, agent.id)),
  );
  carnet.mainContext.enqueue(session, { kind: 'job.ready', data: { job, key, missing, refused } });
}
