import type { JobEvent, StepStatus } from '@rucher/protocol';
import { type JobEventText, jobEventText } from '@rucher/render';
import type { Carnet } from './carnet.ts';

// What moved in the jobs of a session, for the clients' threads: the session never reads it.

interface JobSnapshot {
  held: boolean;
  steps: Map<
    string,
    { status: StepStatus; round: number; rounds: number; reason?: string | undefined }
  >;
  agents: Map<
    number,
    { name: string; status: string; findings: number; blocking: number; cause: string | null }
  >;
}

export type JobsSnapshot = Map<number, JobSnapshot>;

/** The jobs still open, and those of the last look, so that their last moves are told. */
export function jobsSnapshot(carnet: Carnet, session: string, last?: JobsSnapshot): JobsSnapshot {
  const jobs = new Set([...carnet.steps.planJobs(session), ...(last?.keys() ?? [])]);
  if (jobs.size === 0) return new Map();
  const agents = carnet.agents.list(session, { includeClosed: true });
  return new Map(
    [...jobs].map((job) => [
      job,
      {
        held: carnet.steps.held(session, job),
        steps: new Map(
          carnet.steps.list(job).map(({ step, status, round }) => [
            step.id,
            {
              status,
              round,
              rounds: step.loop?.rounds ?? 0,
              ...(status === 'blocked'
                ? { reason: carnet.steps.holdReason(session, job, step.id) }
                : {}),
            },
          ]),
        ),
        agents: new Map(
          agents
            .filter((agent) => agent.job === job && agent.role !== 'orchestrator')
            .map((agent) => {
              const findings = carnet.findings.list(session, agent.name, 'open');
              return [
                agent.id,
                {
                  name: agent.name,
                  status: agent.status,
                  findings: findings.length,
                  blocking: findings.filter(({ severity }) => severity === 'blocking').length,
                  cause: agent.blockedCause,
                },
              ];
            }),
        ),
      },
    ]),
  );
}

type Moved = JobEventText & { job: number };

function moves(job: number, before: JobSnapshot | undefined, after: JobSnapshot): Moved[] {
  const moved: Moved[] = [];
  for (const [id, agent] of after.agents) {
    const was = before?.agents.get(id)?.status ?? 'running';
    if (was !== 'running' || agent.status === 'running' || agent.status === 'closed') continue;
    moved.push({
      job,
      what: 'ended',
      agent: agent.name,
      status: agent.status,
      findings: agent.findings,
      blocking: agent.blocking,
    });
  }
  for (const [step, now] of after.steps) {
    const was = before?.steps.get(step);
    if (now.round > (was?.round ?? 0)) {
      moved.push({ job, what: 'sent-back', step, round: now.round, rounds: now.rounds });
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
