import { removedWorkflowSentence } from '@rucher/config';
import { type LaunchProposalFields, type LaunchRequest, RucherError } from '@rucher/protocol';
import { checkAgentName, type LaunchProposal } from '@rucher/carnet';
import { launchRequestText } from '@rucher/render';
import type { Carnet } from '../carnet.ts';
import { type LaunchHost, missionAttachments } from '../launch-suggest.ts';
import { jobNumber, proposedJob } from '../jobs.ts';
import { runsAgents } from '../agent-runtime.ts';
import { allowedOfSession } from '../config.ts';

function requireLive(carnet: Carnet, session: string) {
  const row = carnet.sessions.require(session);
  if (row.archivedAt) {
    throw new RucherError('SESSION_ARCHIVED', `Session ${session} is archived`);
  }
  return row;
}

export interface LaunchRequested {
  proposal: LaunchProposal;
  // What the main is sent to prepare the proposal.
  text: string;
}

function problemsError(problems: readonly string[]): RucherError {
  return new RucherError('INVALID_INPUT', problems.join('\n'));
}

/** Stores the human's request and words it for the main. */
export function requestLaunchProposal(
  carnet: Carnet,
  session: string,
  request: LaunchRequest,
): LaunchRequested {
  const row = requireLive(carnet, session);
  const problems: string[] = [];
  const { kind } = request;
  if (kind) {
    const kinds = carnet.kinds();
    if (!kinds.top.has(kind)) {
      problems.push(
        kinds.removed?.().has(kind) ? removedWorkflowSentence(kind) : `No kind named ${kind}`,
      );
    }
  }
  const attachments = missionAttachments(carnet, row, request.attachments ?? [], problems);
  if (problems.length > 0) throw problemsError(problems);
  const proposal = carnet.launchProposals.add(session, request);
  return {
    proposal,
    text: launchRequestText({
      proposal: proposal.id,
      instruction: request.instruction,
      kind,
      attachments,
      attachmentInputs: request.attachments,
    }),
  };
}

// Every problem at once, so the main fixes them in one call.
function checkProposal(
  carnet: Carnet,
  session: string,
  fields: LaunchProposalFields,
  host: LaunchHost,
  { problems = [], tool, revised }: { problems?: string[]; tool: string; revised?: number },
): void {
  const suggestion = carnet.suggestLaunch(
    session,
    {
      kind: fields.kind,
      preset: fields.preset,
      then: fields.then,
      mode: fields.mode,
      harness: fields.harness,
      model: fields.model,
      effort: fields.effort,
      level: fields.level,
      repo: fields.repo,
      target: fields.target,
      task: fields.task,
      attachments: fields.attachments,
      ...(typeof fields.job === 'number' ? { job: fields.job } : {}),
    },
    host,
    !fields.person,
  );
  const found = [...problems, ...suggestion.problems];
  if (fields.destination && !runsAgents(carnet, session)) {
    found.push('A destination needs the agents of a server session: leave it out');
  }
  const named = [suggestion.sources?.model, suggestion.sources?.harness].find(
    (source) => source === 'step' || source?.startsWith('preset '),
  );
  if (
    !fields.person &&
    (fields.harness || fields.model) &&
    allowedOfSession(carnet.env, carnet.workspace).length &&
    named
  ) {
    found.push(
      named === 'step'
        ? 'The step names the run: leave harness and model out, or pass person: true'
        : 'The preset names the run: leave harness and model out, or pass person: true',
    );
  }
  const number = jobNumber(fields.job);
  if (number !== undefined && !carnet.jobs.list(session).some((job) => job.id === number)) {
    found.push(`No job ${number} in this session`);
  }
  if (suggestion.mode === 'cold' && !fields.mission?.trim()) {
    found.push(`${fields.name} runs cold and does not see the conversation: pass a mission`);
  }
  try {
    checkAgentName(fields.name, carnet.kinds());
  } catch (error) {
    if (!(error instanceof RucherError)) throw error;
    found.push(error.message);
  }
  if (carnet.agents.list(session).some((agent) => agent.name === fields.name)) {
    found.push(`An open agent already has the name ${fields.name}`);
  }
  const heldByProposal = carnet.launchProposals
    .open(session)
    .some((other) => other.id !== revised && other.fields?.name === fields.name);
  if (heldByProposal) found.push(`Another launch proposal already has the name ${fields.name}`);
  if (found.length > 0) throw problemsError([...found, `Fix them and call ${tool} again.`]);
}

// The job may be renamed or closed before the launch: its number still finds it.
function keepReady(
  carnet: Carnet,
  session: string,
  id: number,
  fields: LaunchProposalFields,
): LaunchProposal {
  const job = proposedJob(carnet, session, fields);
  return carnet.launchProposals.ready(session, id, { ...fields, job });
}

/** Keeps ready a launch that is the main's own idea, with no request from the human. */
export function proposeLaunch(
  carnet: Carnet,
  session: string,
  fields: LaunchProposalFields,
  host: LaunchHost = { forkUnavailable: null },
): LaunchProposal {
  requireLive(carnet, session);
  checkProposal(carnet, session, fields, host, { tool: 'launch_propose' });
  const instruction = fields.mission?.trim() || fields.task;
  const { id } = carnet.launchProposals.add(session, { instruction });
  return keepReady(carnet, session, id, fields);
}

/** Checks what the main prepared as the launch proposal would show it, then keeps it as ready. */
export function prepareProposal(
  carnet: Carnet,
  session: string,
  id: number,
  given: LaunchProposalFields,
  host: LaunchHost = { forkUnavailable: null },
): LaunchProposal {
  requireLive(carnet, session);
  const { request } = carnet.launchProposals.require(session, id);
  const problems: string[] = [];
  // What the human chose is not the main's to change.
  if (request.kind && given.kind && given.kind !== request.kind) {
    problems.push(`The human chose ${request.kind}: keep it, not ${given.kind}`);
  }
  if (request.target && given.target && given.target !== request.target) {
    problems.push(`The human chose ${request.target}: keep it, not ${given.target}`);
  }
  const fields: LaunchProposalFields = {
    ...given,
    kind: request.kind ?? given.kind,
    target: request.target ?? given.target,
    attachments:
      given.attachments && given.attachments.length > 0 ? given.attachments : request.attachments,
  };
  checkProposal(carnet, session, fields, host, { problems, tool: 'launch_prepare', revised: id });
  return keepReady(carnet, session, id, fields);
}
