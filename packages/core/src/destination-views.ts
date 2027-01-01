import type {
  ApplyRepo,
  DestinationInput,
  DestinationView,
  LaunchProposalFields,
} from '@rucher/protocol';
import { proposedDestinationView } from '@rucher/render';
import type { Carnet } from './carnet.ts';
import { WORKSPACE_PROVIDER } from './domains.ts';
import { joinedJob } from './jobs.ts';
import { proposalVersion } from './proposal-version.ts';

export function jobDestinationView(
  carnet: Carnet,
  session: string,
  job: number,
): DestinationView | undefined {
  const { destination } = carnet.jobs.require(session, job);
  return destination ? WORKSPACE_PROVIDER.aimView(carnet.workspace, destination) : undefined;
}

export function proposedView(carnet: Carnet, input: DestinationInput): DestinationView {
  const note = carnet.workspace && WORKSPACE_PROVIDER.proposedAimNote(carnet.workspace, input);
  return { ...proposedDestinationView(input), ...(note ? { note } : {}) };
}

// What a gesture shown to the supervisor holds of where the job delivers.
export function jobDestinationMark(
  carnet: Carnet,
  session: string,
  job: number,
): string | undefined {
  const { destination } = carnet.jobs.require(session, job);
  return destination ? WORKSPACE_PROVIDER.aimMark(destination) : undefined;
}

/** The job of the session a launch proposal would join, when it has a destination. */
export function aimedJobOfProposal(
  carnet: Carnet,
  session: string,
  fields: LaunchProposalFields,
): number | undefined {
  const id = joinedJob(carnet, session, {
    job: fields.job,
    name: fields.name,
    task: fields.task,
    target: fields.target,
    attachments: fields.attachments,
  });
  return carnet.jobs.list(session).find((job) => job.id === id && job.destination)?.id;
}

export function proposalDestinationMark(
  carnet: Carnet,
  session: string,
  fields: LaunchProposalFields,
): string | undefined {
  const job = aimedJobOfProposal(carnet, session, fields);
  return job === undefined ? undefined : jobDestinationMark(carnet, session, job);
}

export function currentProposalVersion(
  carnet: Carnet,
  session: string,
  fields: LaunchProposalFields,
): string {
  return proposalVersion(fields, proposalDestinationMark(carnet, session, fields));
}

export function labelledRepo(carnet: Carnet, repo: ApplyRepo): ApplyRepo {
  const ids = [...repo.stack, ...repo.queue].map((entry) => entry.id);
  const label = WORKSPACE_PROVIDER.aimLabel(carnet, repo.repo, ids);
  return label ? { ...repo, label } : repo;
}
