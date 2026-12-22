import type { Attachment } from '@rucher/carnet';
import { type LaunchProposalFields, RucherError } from '@rucher/protocol';
import type { Carnet } from '../carnet.ts';

type Findings = Extract<Attachment, { type: 'findings' }>;

// A proposal names its review, or gives its id.
function reviewOf(carnet: Carnet, session: string, review: string | number) {
  return typeof review === 'number'
    ? carnet.agents.byId(review)
    : carnet.agents.get(session, review);
}

// The findings a proposal attaches, review by review, each with the agent that took it.
function attachedFindings(carnet: Carnet, session: string, fields: LaunchProposalFields | null) {
  return (fields?.attachments ?? []).flatMap((attachment) => {
    if (attachment.type !== 'findings') return [];
    const review = reviewOf(carnet, session, attachment.review);
    if (!review) return [];
    const findings = carnet.findings
      .list(session, review.name)
      .filter((finding) => attachment.n.includes(finding.n));
    return [{ review, findings }];
  });
}

const numbered = (findings: readonly { n: number }[]) =>
  `${findings.length > 1 ? 'findings' : 'finding'} ${findings.map((finding) => finding.n).join(', ')}`;

/** Marks launched the open proposals left with no untaken finding by what an agent just took. */
export function consumeFixProposals(
  carnet: Carnet,
  session: string,
  taken: Findings,
  agentId: number,
): void {
  for (const proposal of carnet.launchProposals.open(session)) {
    const attached = attachedFindings(carnet, session, proposal.fields);
    const concerned = attached.some(
      ({ review, findings }) =>
        review.id === taken.review && findings.some((finding) => taken.n.includes(finding.n)),
    );
    const complete = attached.every(({ findings }) =>
      findings.every((finding) => finding.spawnedAgent !== null),
    );
    if (concerned && complete) carnet.launchProposals.consume(session, proposal.id, agentId);
  }
}

/** Refuses a proposal whose findings another agent already took. */
export function requireUntakenFindings(
  carnet: Carnet,
  session: string,
  id: number,
  fields: LaunchProposalFields,
): void {
  const taken: string[] = [];
  const left: string[] = [];
  let untaken = 0;
  for (const { review, findings } of attachedFindings(carnet, session, fields)) {
    const linked = findings.filter((finding) => finding.spawnedAgent !== null);
    const free = findings.filter((finding) => finding.spawnedAgent === null);
    if (linked.length > 0) {
      const agent = carnet.agents.byId(linked[0]!.spawnedAgent!)?.name;
      taken.push(
        `${numbered(linked)} of ${review.name} already ${linked.length > 1 ? 'have their' : 'has its'} agent, ${agent}`,
      );
    }
    if (free.length > 0) left.push(`${numbered(free)} of ${review.name}`);
    untaken += free.length;
  }
  if (taken.length === 0) return;
  const dismiss = `dismiss launch proposal ${id}`;
  const next =
    untaken === 0
      ? dismiss
      : `${left.join(' and ')} still ${untaken > 1 ? 'have' : 'has'} no agent: start one for ${untaken > 1 ? 'them' : 'it'}, then ${dismiss} if it is still open`;
  const message = `${taken.join('; ')}: ${next}`;
  throw new RucherError(
    'LAUNCH_PROPOSAL_NOT_READY',
    message.charAt(0).toUpperCase() + message.slice(1),
  );
}
