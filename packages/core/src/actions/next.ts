import { type AgentMode, type NextOptionData, RucherError } from '@rucher/protocol';
import { type Agent, agentAccess, type EnqueueMainContextInput } from '@rucher/carnet';
import {
  applyLabel,
  applyMessage,
  commitLabel,
  commitMessage,
  injectedLine,
  INJECTED_NOTE,
  summarizeLabel,
  summarizeMessage,
} from '@rucher/render';
import { taskLabel } from '@rucher/render';
import type { Carnet } from '../carnet.ts';
import type { AgentEffect } from '../agent-runtime.ts';
import { runsAgents } from '../agent-runtime.ts';
import { type LaunchHost, suggestAgentName } from '../launch-suggest.ts';
import {
  closedContext,
  injectedContext,
  modifiedContext,
  promotedContext,
} from '../main-context.ts';
import { nextOptions } from '../next-options.ts';
import { promotionIsCold, reviewedWorktree } from './launch.ts';
import { requireOpenAgent } from './agents.ts';

// An option as a client hands it back, with what only the supervisor chose.
export type NextPick = Pick<NextOptionData, 'type'> &
  Partial<Pick<NextOptionData, 'kind' | 'workflowRun' | 'target' | 'after'>> & {
    mode?: AgentMode | undefined;
    mission?: string | undefined;
    repo?: string | undefined;
  };

export interface NextOutcome {
  done: string;
  // The supervisor goes on in a view; nothing was changed.
  open?: 'questions' | 'triage' | 'proposal' | 'promote' | undefined;
  proposal?: number | undefined;
  effects: AgentEffect[];
  // What the main reads with its next turn.
  contexts: EnqueueMainContextInput[];
  // A message for the main to act on, and the line that stands for it.
  toMain?: string | undefined;
  toMainLabel?: string | undefined;
}

const outcome = (done: string, extra: Partial<NextOutcome> = {}): NextOutcome => ({
  done,
  effects: [],
  contexts: [],
  ...extra,
});

function offered(options: readonly NextOptionData[], pick: NextPick): NextOptionData {
  const found = options.find(
    (item) =>
      item.type === pick.type &&
      item.kind === pick.kind &&
      item.after === pick.after &&
      (pick.target === undefined || item.target === pick.target) &&
      (pick.workflowRun === undefined || item.workflowRun === pick.workflowRun),
  );
  if (!found) {
    throw new RucherError(
      'INVALID_INPUT',
      `${pick.type} is not one of the options offered now`,
      'agent.report lists them',
    );
  }
  return found;
}

function spawnProposal(
  carnet: Carnet,
  session: string,
  agent: Agent,
  option: NextOptionData,
  host: LaunchHost,
): NextOutcome {
  const task = `${option.kind![0]!.toUpperCase()}${option.kind!.slice(1)} the work of ${agent.name}`;
  const targeted =
    agentAccess(agent) === 'worktree' && carnet.kindDefinition(option.kind!).target !== 'none';
  const target = targeted ? { target: agent.name } : {};
  const suggestion = carnet.suggestLaunch(
    session,
    {
      kind: option.kind!,
      ...(option.workflowRun ? { workflowRun: option.workflowRun } : {}),
      ...target,
      task,
    },
    host,
  );
  const taken = new Set(carnet.agents.list(session).map((other) => other.name));
  const name =
    suggestion.name ?? suggestAgentName(task, carnet.kinds(), taken) ?? `${agent.name}-next`;
  const proposal = carnet.launchProposals.add(session, {
    instruction: taskLabel(task),
    kind: suggestion.kind,
  });
  const cold = suggestion.mode === 'cold';
  const fields = {
    name,
    task: suggestion.label ?? taskLabel(task),
    kind: suggestion.kind,
    ...(option.workflowRun ? { workflowRun: option.workflowRun } : {}),
    ...target,
    mode: suggestion.mode,
    harness: suggestion.harness,
    ...(suggestion.model ? { model: suggestion.model } : {}),
    ...(suggestion.effort ? { effort: suggestion.effort } : {}),
    ...(cold && suggestion.mission ? { mission: suggestion.mission } : {}),
  };
  carnet.launchProposals.ready(
    session,
    proposal.id,
    fields,
    suggestion.problems.join('; ') || undefined,
  );
  return outcome(`${option.label}: its launch proposal is ready.`, {
    open: 'proposal',
    proposal: proposal.id,
  });
}

function promoteOutcome(
  carnet: Carnet,
  session: string,
  agent: Agent,
  pick: NextPick,
  host: LaunchHost,
): NextOutcome {
  const kind = pick.kind!;
  const suggestion = carnet.suggestLaunch(session, { kind }, host);
  const pickRepo =
    suggestion.repos.length > 1 &&
    !pick.repo &&
    !agent.worktree &&
    !reviewedWorktree(carnet, session, agent, carnet.kindDefinition(kind), { kind });
  const cold = pick.mode
    ? pick.mode === 'cold'
    : suggestion.forkUnavailable !== null ||
      promotionIsCold(agent, { kind }, carnet.kindDefinition(kind));
  const needsMission = cold && !pick.mission?.trim() && !agent.mission;
  if (pickRepo || needsMission) {
    return outcome(
      pickRepo
        ? `Pick the repo ${agent.name} continues in.`
        : `${agent.name} goes cold: say what it does.`,
      { open: 'promote' },
    );
  }
  const result = carnet.agents.promoteWith(session, agent.name, {
    kind,
    ...(pick.mode === 'cold' ? { cold: true } : {}),
    ...(pick.mode === 'fork' ? { fork: true } : {}),
    ...(pick.mission?.trim() ? { mission: pick.mission.trim() } : {}),
    ...(pick.repo ? { repo: pick.repo } : {}),
  });
  return outcome(
    result.replaced
      ? `${result.agent.name} starts as ${kind} (cold), ${result.replaced} closes.`
      : `${agent.name} continues as ${kind} (${result.cold ? 'cold' : 'fork'}).`,
    {
      effects: result.effects,
      contexts: [promotedContext(result.agent, result.cold, result.replaced)],
    },
  );
}

function closeOutcome(carnet: Carnet, session: string, agent: Agent, reason?: string): NextOutcome {
  const closed = carnet.agents.drop(session, agent.name, reason);
  return outcome(`${agent.name} closed${closed.sandboxRemoved ? ', its sandbox removed' : ''}.`, {
    effects: runsAgents(carnet, session) ? [{ type: 'close', agent: closed.id }] : [],
    contexts: [closedContext(closed, reason)],
  });
}

function injectOutcome(
  carnet: Carnet,
  session: string,
  agent: Agent,
  summarize: boolean,
): NextOutcome {
  const injected = carnet.agents.inject(session, agent.name);
  const closed = carnet.agents.drop(session, agent.name, INJECTED_NOTE);
  return outcome(injectedLine(agent.name, injected.lineCount), {
    effects: runsAgents(carnet, session) ? [{ type: 'close', agent: closed.id }] : [],
    contexts: [injectedContext(injected), closedContext(closed, INJECTED_NOTE)],
    ...(summarize
      ? {
          toMain: summarizeMessage(agent.name, injected.part),
          toMainLabel: summarizeLabel(agent.name),
        }
      : {}),
  });
}

function sendBackOutcome(
  carnet: Carnet,
  session: string,
  agent: Agent,
  option: NextOptionData,
  text: string | undefined,
): NextOutcome {
  const target = option.target!;
  if (option.round) {
    const sent = carnet.agents.step(session, { name: agent.name, step: 'sent_back', note: text });
    const round = sent.sentBack?.round ?? option.round;
    return outcome(`${target} reworks it, round ${round.used} of ${round.rounds}.`, {
      effects: sent.effects,
      contexts: [
        modifiedContext(carnet.agents.require(session, target), sent.sentBack?.message ?? ''),
      ],
    });
  }
  if (!text?.trim()) {
    throw new RucherError('INVALID_INPUT', `Say what ${target} should rework`);
  }
  const result = carnet.agents.modify(session, target, text.trim());
  return outcome(`${target} reworks it.`, {
    effects: result.effects,
    contexts: [modifiedContext(result.agent, text.trim())],
  });
}

/** Carries out one of the options offered on an agent waiting on the supervisor. */
export function nextAction(
  carnet: Carnet,
  session: string,
  name: string,
  pick: NextPick,
  text: string | undefined,
  host: LaunchHost,
): NextOutcome {
  const agent = requireOpenAgent(carnet, session, name);
  const option = offered(nextOptions(carnet, session, agent), pick);
  switch (option.type) {
    case 'answer':
      return outcome(`${name} has questions for you.`, { open: 'questions' });
    case 'triage':
      return outcome(`${name} has findings for you to triage.`, { open: 'triage' });
    case 'later':
    case 'later-after': {
      carnet.agents.later(session, name, option.after);
      return outcome(
        option.after ? `${name} waits until ${option.after} hands in.` : `${name} put off.`,
      );
    }
    case 'close':
      return closeOutcome(
        carnet,
        session,
        agent,
        agent.status === 'blocked' ? (agent.blockedCause ?? undefined) : undefined,
      );
    case 'resume': {
      const resumed = carnet.agents.step(session, { name, step: 'answered' });
      return outcome(`${name} resumes.`, { effects: resumed.effects });
    }
    case 'back': {
      const looper = option.target!;
      const resumed = carnet.agents.step(session, {
        name: looper,
        step: 'answered',
        next: 'running',
      });
      return outcome(`${looper} checks it again.`, { effects: resumed.effects });
    }
    case 'inject':
    case 'summarize':
      return injectOutcome(carnet, session, agent, option.type === 'summarize');
    case 'apply':
      return outcome(`${name}: the session applies it.`, {
        toMain: applyMessage(name),
        toMainLabel: applyLabel(name),
      });
    case 'commit':
      return outcome(`${name}: the session commits it.`, {
        toMain: commitMessage(name),
        toMainLabel: commitLabel(name),
      });
    case 'promote':
      return promoteOutcome(carnet, session, agent, pick, host);
    case 'spawn':
      return spawnProposal(carnet, session, agent, option, host);
    case 'send-back':
      return sendBackOutcome(carnet, session, agent, option, text);
  }
}
