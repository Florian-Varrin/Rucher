import { type LaunchCardFields, type LaunchRequest, RucherError } from '@rucher/protocol';
import { checkAgentName, type LaunchCard } from '@rucher/carnet';
import { launchRequestText } from '@rucher/render';
import type { Carnet } from '../carnet.ts';
import { type LaunchHost, missionAttachments } from '../launch-suggest.ts';

export interface LaunchRequested {
  card: LaunchCard;
  // What the main is sent to prepare the card.
  text: string;
}

function problemsError(problems: readonly string[]): RucherError {
  return new RucherError('INVALID_INPUT', problems.join('\n'));
}

/** Stores the human's request and words it for the main. */
export function requestLaunchCard(
  carnet: Carnet,
  session: string,
  request: LaunchRequest,
): LaunchRequested {
  const row = carnet.sessions.require(session);
  const problems: string[] = [];
  let pick: { name: string; workflow: boolean } | undefined;
  if (request.kind) {
    const kinds = carnet.kinds();
    if (kinds.top.has(request.kind)) pick = { name: request.kind, workflow: false };
    else if (carnet.workflows(kinds).resolved.has(request.kind)) {
      pick = { name: request.kind, workflow: true };
    } else problems.push(`No kind or workflow named ${request.kind}`);
  }
  const attachments = missionAttachments(carnet, row, request.attachments ?? [], problems);
  if (problems.length > 0) throw problemsError(problems);
  const card = carnet.launchCards.add(session, request);
  return {
    card,
    text: launchRequestText({
      card: card.id,
      instruction: request.instruction,
      pick,
      attachments,
      attachmentInputs: request.attachments,
    }),
  };
}

/** Checks what the main prepared as the launch card would show it, then keeps it as ready. */
export function prepareCard(
  carnet: Carnet,
  session: string,
  id: number,
  given: LaunchCardFields,
  host: Pick<LaunchHost, 'forkUnavailable'> = { forkUnavailable: null },
): LaunchCard {
  const { request } = carnet.launchCards.require(session, id);
  const problems: string[] = [];
  // What the human chose is not the main's to change.
  if (request.kind && given.kind && given.kind !== request.kind) {
    problems.push(`The human chose ${request.kind}: keep it, not ${given.kind}`);
  }
  const fields: LaunchCardFields = {
    ...given,
    kind: request.kind ?? given.kind,
    attachments: given.attachments ?? request.attachments,
  };
  const suggestion = carnet.suggestLaunch(
    session,
    {
      kind: fields.kind,
      workflowRun: fields.workflowRun,
      mode: fields.mode,
      harness: fields.harness,
      model: fields.model,
      effort: fields.effort,
      repo: fields.repo,
      task: fields.task,
      attachments: fields.attachments,
    },
    { forkUnavailable: host.forkUnavailable },
  );
  problems.push(...suggestion.problems);
  if (suggestion.mode === 'cold' && !fields.mission?.trim()) {
    problems.push(`${fields.name} runs cold and does not see the conversation: pass a mission`);
  }
  try {
    checkAgentName(fields.name, carnet.kinds());
  } catch (error) {
    if (!(error instanceof RucherError)) throw error;
    problems.push(error.message);
  }
  if (carnet.agents.list(session).some((agent) => agent.name === fields.name)) {
    problems.push(`An open agent already has the name ${fields.name}`);
  }
  const heldByCard = carnet.launchCards
    .open(session)
    .some((other) => other.id !== id && other.card?.name === fields.name);
  if (heldByCard) problems.push(`Another launch card already has the name ${fields.name}`);
  if (problems.length > 0) {
    throw problemsError([...problems, 'Fix them and call launch_prepare again.']);
  }
  return carnet.launchCards.ready(session, id, fields);
}
