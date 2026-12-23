import type { Agent, AgentOrigin, AttachmentInput, WorkflowRun } from '@rucher/carnet';
import type { Carnet } from './carnet.ts';

const JOB_TITLE_MAX = 40;

export interface JobSource {
  // An open job's number or name, or the name of a new one.
  job?: number | string | undefined;
  // The launched agent's, which titles a job given no short name.
  name: string;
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

const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();

function readableName(name: string): string {
  const words = oneLine(name.replace(/[-_]+/g, ' '));
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : name;
}

// Digits in a text are a number too, never a name.
export function jobNumber(job: number | string | null | undefined): number | undefined {
  if (typeof job === 'number') return job;
  return /^\s*\d+\s*$/.test(job ?? '') ? Number(job) : undefined;
}

const sameName = (left: string, right: string) => left.toLowerCase() === right.toLowerCase();

// The inherited job when it bears the name, else the newest open one that does.
function jobNamed(
  carnet: Carnet,
  session: string,
  text: string,
  inherited: number | null | undefined,
): number | undefined {
  if (inherited != null && sameName(carnet.jobs.require(session, inherited).title, text)) {
    return inherited;
  }
  return carnet.jobs.list(session, 'open').findLast((job) => sameName(job.title, text))?.id;
}

/** The job a launched agent belongs to, opened when it starts a new objective. */
export function jobOf(carnet: Carnet, session: string, source: JobSource): number {
  const number = jobNumber(source.job);
  if (number !== undefined) return carnet.jobs.require(session, number).id;
  const inherited =
    source.run?.job ?? followed(carnet, session, source).find((agent) => agent?.job != null)?.job;
  const text = oneLine(String(source.job ?? ''));
  const named = text ? jobNamed(carnet, session, text, inherited) : undefined;
  if (named !== undefined) return named;
  if (inherited != null) return inherited;
  const title = text && text.length <= JOB_TITLE_MAX ? text : readableName(source.name);
  return carnet.jobs.open(session, title).id;
}
