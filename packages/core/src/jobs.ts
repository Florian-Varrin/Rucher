import type { Agent, AgentOrigin, AttachmentInput, WorkflowRun } from '@rucher/carnet';
import type { Carnet } from './carnet.ts';

export interface JobSource {
  // An open job's number, or the objective of a new one.
  job?: number | string | undefined;
  task: string;
  run?: WorkflowRun | undefined;
  // The run's former agent, whose deliverable the next step takes.
  previous?: Agent | undefined;
  // The agent a cold promotion replaces.
  origin?: AgentOrigin | undefined;
  target?: string | undefined;
  attachments?: readonly AttachmentInput[] | undefined;
}

// The agents the launch follows, the closest tie first.
function followed(carnet: Carnet, session: string, source: JobSource): (Agent | undefined)[] {
  const named = (name: string | undefined) => (name ? carnet.agents.get(session, name) : undefined);
  const referenced = (agent: number | string) => {
    if (typeof agent === 'string') return named(agent);
    const found = carnet.agents.byId(agent);
    return found?.session === session ? found : undefined;
  };
  return [
    named(source.origin?.agent),
    named(source.target),
    ...(source.attachments ?? []).map((attachment) => {
      if (attachment.type === 'findings') return referenced(attachment.review);
      if (attachment.type === 'deliverable' || attachment.type === 'for_main') {
        return referenced(attachment.agent);
      }
      return undefined;
    }),
    source.previous,
  ];
}

/** The job a launched agent belongs to, opened when it starts a new objective. */
export function jobOf(carnet: Carnet, session: string, source: JobSource): number {
  if (typeof source.job === 'number') return carnet.jobs.require(session, source.job).id;
  const inherited =
    source.run?.job ?? followed(carnet, session, source).find((agent) => agent?.job != null)?.job;
  if (inherited != null) return inherited;
  const title = (source.job ?? source.task).replace(/\s+/g, ' ');
  return carnet.jobs.open(session, title).id;
}
