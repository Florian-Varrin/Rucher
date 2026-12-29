import type { JobEvent, StepStatus } from '@rucher/protocol';
import { blockedCauses, type JobEventText, jobEventText } from '@rucher/render';
import { applyTries } from './apply-tries.ts';
import type { Carnet } from './carnet.ts';
import { changesOf } from './job-context.ts';

// What moved in the jobs of a session, for the clients' threads: the session never reads it.

// A gesture this recent is the start of the step, told by its own line.
const SAME_GESTURE_MILLISECONDS = 60_000;

interface JobSnapshot {
  held: boolean;
  steps: Map<
    string,
    {
      status: StepStatus;
      round: number;
      rounds: number;
      reason?: string | undefined;
      agent?: string | undefined;
      // Someone's start or promotion of its agent has a line.
      announced: boolean;
      changes?: ReturnType<typeof changesOf>;
    }
  >;
  agents: Map<
    number,
    {
      name: string;
      status: string;
      findings: number;
      blocking: number;
      cause: string | null;
      step?: string | undefined;
      // Why its apply is blocked, and each time it went back.
      applyBlocked?: string | undefined;
      applySent?: string[] | undefined;
    }
  >;
}

export type JobsSnapshot = Map<number, JobSnapshot>;

/** `jobs` as they stand; `since` gives how far back a start line of each one counts. */
export function jobsSnapshot(
  carnet: Carnet,
  session: string,
  jobs: readonly number[],
  since: (job: number) => number,
): JobsSnapshot {
  if (jobs.length === 0) return new Map();
  const agents = carnet.agents.list(session, { includeClosed: true });
  const starts = carnet.agentLines
    .gestures(session)
    .filter(({ action, failed }) => (action === 'start' || action === 'promote') && !failed);
  return new Map(
    jobs.map((job) => {
      const from = since(job) - SAME_GESTURE_MILLISECONDS;
      const announced = new Set(
        starts.filter(({ at }) => Date.parse(at) >= from).map(({ agent }) => agent),
      );
      const runs = carnet.steps.list(job);
      const stepOf = (agent: number) =>
        (
          runs.findLast((run) => run.agentId === agent && run.status !== 'done') ??
          runs.findLast((run) => run.agentId === agent)
        )?.step.id;
      const snapshot: JobSnapshot = {
        held: carnet.steps.held(session, job),
        steps: new Map(
          runs.map((run) => {
            const { step, status, round, agentId } = run;
            const agent = agents.find(({ id }) => id === agentId)?.name;
            return [
              step.id,
              {
                status,
                round,
                rounds: step.loop?.rounds ?? 0,
                agent,
                announced: agent !== undefined && announced.has(agent),
                changes: changesOf(carnet, runs, run),
                ...(status === 'blocked'
                  ? { reason: carnet.steps.holdReason(session, job, step.id) }
                  : {}),
              },
            ];
          }),
        ),
        agents: new Map(
          agents
            .filter((agent) => agent.job === job && agent.role !== 'orchestrator')
            .map((agent) => {
              const findings = carnet.findings.list(session, agent.name, 'open');
              const apply = carnet.applies.ofAgent(agent.id).at(-1);
              const sent = apply ? applyTries(agent, apply.id).sent : [];
              return [
                agent.id,
                {
                  ...(apply?.blocked ? { applyBlocked: blockedCauses(apply.blocked) } : {}),
                  ...(sent.length ? { applySent: sent } : {}),
                  name: agent.name,
                  status: agent.status,
                  findings: findings.length,
                  blocking: findings.filter(({ severity }) => severity === 'blocking').length,
                  cause: agent.blockedCause,
                  step: stepOf(agent.id),
                },
              ];
            }),
        ),
      };
      return [job, snapshot];
    }),
  );
}

type Moved = JobEventText & { job: number };

function moves(job: number, before: JobSnapshot | undefined, after: JobSnapshot): Moved[] {
  const moved: Moved[] = [];
  // Before what its agent did.
  for (const [step, { status, agent, announced }] of after.steps) {
    if (!agent || agent === before?.steps.get(step)?.agent || announced) continue;
    if (status === 'running' || status === 'handed-in') {
      moved.push({ job, what: 'started', step, agent });
    }
  }
  for (const [id, agent] of after.agents) {
    const was = before?.agents.get(id)?.status ?? 'running';
    if (was !== 'running' || agent.status === 'running' || agent.status === 'closed') continue;
    moved.push({
      job,
      what: 'ended',
      agent: agent.name,
      step: agent.step,
      status: agent.status,
      findings: agent.findings,
      blocking: agent.blocking,
    });
  }
  for (const [id, agent] of before ? after.agents : []) {
    const was = before!.agents.get(id);
    const line = { job, agent: agent.name, step: agent.step };
    if ((agent.applySent?.length ?? 0) > (was?.applySent?.length ?? 0)) {
      moved.push({ ...line, what: 'apply-sent-back', reason: agent.applySent!.at(-1) });
    } else if (agent.applyBlocked && agent.applyBlocked !== was?.applyBlocked) {
      moved.push({ ...line, what: 'apply-blocked', reason: agent.applyBlocked });
    }
  }
  for (const [step, now] of after.steps) {
    const was = before?.steps.get(step);
    if (now.round > (was?.round ?? 0)) {
      moved.push({ job, what: 'sent-back', step, round: now.round, rounds: now.rounds });
    }
    // A job first looked at may have gone this far long ago.
    if (was && now.changes !== was.changes) {
      if (now.changes === 'committed') {
        moved.push({ job, what: 'committed', step, agent: now.agent });
      } else if (now.changes === 'applied' && was.changes !== 'committed') {
        moved.push({ job, what: 'applied', step, agent: now.agent });
      }
    }
    if (now.status === was?.status) continue;
    if (now.status === 'blocked') {
      moved.push({ job, what: 'blocked', step, reason: now.reason });
    } else if (now.status === 'skipped') moved.push({ job, what: 'skipped', step });
  }
  if (after.held !== (before?.held ?? false)) {
    moved.push({ job, what: after.held ? 'held' : 'resumed' });
  }
  return moved;
}

export function jobEvents(
  before: JobsSnapshot,
  after: JobsSnapshot,
): Omit<JobEvent, 'session' | 'id' | 'at'>[] {
  return [...after]
    .flatMap(([job, now]) => moves(job, before.get(job), now))
    .map((moved) => ({
      job: moved.job,
      ...(moved.step ? { step: moved.step } : {}),
      ...(moved.agent ? { agent: moved.agent } : {}),
      text: jobEventText(moved),
    }));
}

// `announced` depends on when the look is taken: it is not part of what was seen.
function stored(snapshot: JobSnapshot, last: number): string {
  const steps = [...snapshot.steps].map(([id, step]) => [id, { ...step, announced: false }]);
  return JSON.stringify({ held: snapshot.held, steps, agents: [...snapshot.agents], last });
}

function restored(text: string): JobSnapshot {
  const { held, steps, agents } = JSON.parse(text) as {
    held: boolean;
    steps: [string, JobSnapshot['steps'] extends Map<string, infer Step> ? Step : never][];
    agents: [number, JobSnapshot['agents'] extends Map<number, infer One> ? One : never][];
  };
  return { held, steps: new Map(steps), agents: new Map(agents) };
}

function look(carnet: Carnet, session: string, tell: boolean) {
  const seen = carnet.jobs.seen(session);
  const rows = new Map(carnet.jobs.list(session).map((job) => [job.id, job]));
  const jobs = carnet.jobs
    .stepped(session)
    .filter((id) =>
      tell ? !(rows.get(id)!.state === 'closed' && seen.get(id)?.ended) : !seen.has(id),
    );
  const now = carnet.now().getTime();
  const after = jobsSnapshot(carnet, session, jobs, (job) => {
    const at = seen.get(job)?.at;
    return at ? Date.parse(at) : now;
  });
  const lastMoves = after.size > 0 ? carnet.jobs.lastMoves(session) : new Map<number, number>();
  const events: ReturnType<typeof jobEvents> = [];
  const changed = new Set<number>();
  for (const [job, snapshot] of after) {
    const was = seen.get(job);
    const ended = rows.get(job)!.state === 'closed';
    const summary = rows.get(job)!.summary ?? '';
    const text = stored(snapshot, lastMoves.get(job) ?? 0);
    const kept = `${summary}\n${text}`;
    if (was?.snapshot === kept && was.ended === ended) continue;
    changed.add(job);
    if (tell) {
      const before = was && restored(was.snapshot.slice(was.snapshot.indexOf('\n') + 1));
      events.push(...jobEvents(new Map(before ? [[job, before]] : []), new Map([[job, snapshot]])));
    }
  }
  return { after, rows, events, changed };
}

/**
 * Takes note of every job with no look yet, telling nothing of it: what had happened before is not
 * told again.
 */
export function baselineJobMoves(carnet: Carnet, session: string): void {
  keep(carnet, session, look(carnet, session, false));
}

/**
 * Stores what moved since the last look, with that look, in one write: nothing is lost or told
 * twice whenever the process stops.
 */
export function recordJobMoves(carnet: Carnet, session: string) {
  const looked = look(carnet, session, true);
  return { events: keep(carnet, session, looked), changed: looked.changed };
}

function keep(carnet: Carnet, session: string, looked: ReturnType<typeof look>) {
  const { after, rows, events, changed } = looked;
  if (changed.size === 0) return [];
  return carnet.atomically(() => {
    const told = events.map((event) => ({ ...event, ...carnet.jobs.move(session, event) }));
    const lastMoves = carnet.jobs.lastMoves(session);
    for (const job of changed) {
      const { state, summary } = rows.get(job)!;
      carnet.jobs.keepSeen(session, {
        job,
        ended: state === 'closed',
        snapshot: `${summary ?? ''}\n${stored(after.get(job)!, lastMoves.get(job) ?? 0)}`,
      });
    }
    return told;
  });
}
