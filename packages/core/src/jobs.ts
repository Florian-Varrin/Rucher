import {
  type Agent,
  type AgentOrigin,
  type AttachmentInput,
  type Job,
  JOB_TITLE_MAX,
  type LaunchProposal,
  type WorkflowRun,
} from '@rucher/carnet';
import { type LaunchProposalFields, RucherError } from '@rucher/protocol';
import type { JobRenamedLine } from '@rucher/render';
import type { Carnet } from './carnet.ts';

export interface JobSource {
  // An open job's number or name, or the name of a new one.
  job?: number | string | undefined;
  // The launched agent's, which titles a job given no short name.
  name: string;
  // The number was checked open when the launch was proposed: kept though it closed since.
  reopen?: boolean | undefined;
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
  const open = carnet.jobs.list(session, 'open');
  return (
    open.findLast((job) => sameName(job.title, text))?.id ??
    renamedFrom(carnet, session, text, open)
  );
}

// The main has not read the rename yet, so it still says the old name.
function renamedFrom(
  carnet: Carnet,
  session: string,
  text: string,
  open: readonly Job[],
): number | undefined {
  const line = carnet.mainContext
    .pending(session)
    .findLast(
      (item) => item.kind === 'job.renamed' && sameName((item.data as JobRenamedLine).from, text),
    );
  const job = line && (line.data as JobRenamedLine).job;
  return open.find((entry) => entry.id === job)?.id;
}

function proposalInherits(
  carnet: Carnet,
  session: string,
  fields: LaunchProposalFields,
): number | null | undefined {
  const run = fields.workflowRun === undefined ? undefined : carnet.runs.get(fields.workflowRun);
  return (
    run?.job ??
    followed(carnet, session, {
      name: fields.name,
      task: fields.task,
      target: fields.target,
      attachments: fields.attachments,
    }).find((agent) => agent?.job != null)?.job
  );
}

/** The number of the job a proposal names, else what it says: a name can change or close. */
export function proposedJob(
  carnet: Carnet,
  session: string,
  fields: LaunchProposalFields,
): number | string | undefined {
  if (!fields.job || jobNumber(fields.job) !== undefined) return fields.job;
  const inherited = proposalInherits(carnet, session, fields);
  return jobNamed(carnet, session, oneLine(String(fields.job)), inherited) ?? fields.job;
}

/** The open proposals whose text `job` would give this job at launch. */
export function proposalsNaming(carnet: Carnet, session: string, job: number): LaunchProposal[] {
  return carnet.launchProposals
    .open(session)
    .filter(
      ({ fields }) =>
        fields?.job &&
        jobNumber(fields.job) === undefined &&
        proposedJob(carnet, session, fields) === job,
    );
}

/** A job of the session by number or by the name of an open one. */
export function findJob(carnet: Carnet, session: string, job: number | string): number {
  const number = jobNumber(job);
  if (number !== undefined) return carnet.jobs.require(session, number).id;
  const found = jobNamed(carnet, session, oneLine(String(job)), undefined);
  if (found === undefined) {
    throw new RucherError('JOB_NOT_FOUND', `No open job named "${job}" in this session`);
  }
  return found;
}

/** The job a launched agent belongs to, opened when it starts a new objective. */
export function jobOf(carnet: Carnet, session: string, source: JobSource): number {
  const number = jobNumber(source.job);
  if (number !== undefined) {
    const job = carnet.jobs.require(session, number);
    if (job.state !== 'open') {
      if (!source.reopen) {
        throw new RucherError('JOB_NOT_FOUND', `No open job ${number} in this session`);
      }
      carnet.jobs.reopen(session, job.id);
    }
    return job.id;
  }
  const inherited =
    source.run?.job ?? followed(carnet, session, source).find((agent) => agent?.job != null)?.job;
  const text = oneLine(String(source.job ?? ''));
  const kept = (text ? jobNamed(carnet, session, text, inherited) : undefined) ?? inherited;
  if (kept != null) {
    const job = carnet.jobs.require(session, kept);
    if (job.state !== 'open') carnet.jobs.reopen(session, job.id);
    return job.id;
  }
  const title = text && text.length <= JOB_TITLE_MAX ? text : readableName(source.name);
  return carnet.jobs.open(session, title).id;
}
