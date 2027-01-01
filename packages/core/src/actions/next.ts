import { type AgentMode, type NextOptionData, RucherError } from '@rucher/protocol';
import { type Agent, agentAccess, type EnqueueMainContextInput } from '@rucher/carnet';
import {
  answersMessage,
  recheckMessage,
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
  laterContext,
  injectedContext,
  modifiedContext,
  promotedContext,
} from '../main-context.ts';
import { answeredSinceEnd, nextOptions } from '../next-options.ts';
import { runStepOf } from '../chain-steps.ts';
import { serverTakes } from '../apply-choices.ts';
import { promotionStartsNew, reviewedSpace } from './launch.ts';
import { requireOpenAgent } from './agents.ts';

// An option as a client hands it back, with what only the supervisor chose.
export type NextPick = Pick<NextOptionData, 'type'> &
  Partial<Pick<NextOptionData, 'kind' | 'target' | 'after' | 'destination'>> & {
    mode?: AgentMode | undefined;
    mission?: string | undefined;
    repo?: string | undefined;
  };

// What the server carries out on an agent, its message being the commit's.
export interface ServerGesture {
  gesture: 'apply' | 'commit';
  message?: string | undefined;
}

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
  server?: ServerGesture | undefined;
}

const outcome = (done: string, extra: Partial<NextOutcome> = {}): NextOutcome => ({
  done,
  effects: [],
  contexts: [],
  ...extra,
});

export const destinationMoved = (): RucherError =>
  new RucherError(
    'PLAN_CHANGED',
    'Where the job delivers changed since the plan was shown: check it, then approve again',
  );

function offered(options: readonly NextOptionData[], pick: NextPick): NextOptionData {
  const found = options.find(
    (item) =>
      item.type === pick.type &&
      item.kind === pick.kind &&
      item.after === pick.after &&
      (pick.target === undefined || item.target === pick.target),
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
    agentAccess(agent) === 'isolated' && carnet.kindDefinition(option.kind!).target !== 'none';
  const target = targeted ? { target: agent.name } : {};
  const step = runStepOf(carnet, agent);
  const next = step?.current && step.transition === `spawn ${option.kind}`;
  const job = next ? { job: step.run.id } : {};
  const suggestion = carnet.suggestLaunch(
    session,
    {
      kind: option.kind!,
      ...target,
      ...job,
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
  const source = suggestion.runSource;
  const named =
    !!source &&
    source !== 'unresolved' &&
    source !== "the session's" &&
    !source.startsWith('run.') &&
    !suggestion.problems.some((problem) => problem.includes('run.allowed'));
  const fields = {
    name,
    task: suggestion.label ?? taskLabel(task),
    kind: suggestion.kind,
    ...target,
    ...job,
    mode: suggestion.mode,
    ...(named
      ? {
          harness: suggestion.harness,
          ...(suggestion.model ? { model: suggestion.model } : {}),
        }
      : {}),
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

/** What a promotion still needs from the supervisor before it starts. */
export function promotionNeeds(
  carnet: Carnet,
  session: string,
  agent: Agent,
  pick: NextPick,
  host: LaunchHost,
): { repos: string[] | null; mission: boolean } {
  const kind = pick.kind!;
  const suggestion = carnet.suggestLaunch(session, { kind }, host);
  const pickRepo =
    suggestion.repos.length > 1 &&
    !pick.repo &&
    !agent.isolatedSpace &&
    !reviewedSpace(carnet, session, agent, carnet.kindDefinition(kind), { kind });
  const startsNew = () =>
    promotionStartsNew(carnet, session, agent, { kind }, carnet.kindDefinition(kind));
  // A cold agent that continues needs no fork of the main, and keeps its mission.
  const cold = pick.mode
    ? pick.mode === 'cold'
    : agent.context === 'cold'
      ? startsNew()
      : suggestion.forkUnavailable !== null || startsNew();
  return {
    repos: pickRepo ? suggestion.repos : null,
    mission: cold && !pick.mission?.trim() && !agent.mission,
  };
}

function promoteOutcome(
  carnet: Carnet,
  session: string,
  agent: Agent,
  pick: NextPick,
  host: LaunchHost,
): NextOutcome {
  const kind = pick.kind!;
  const needs = promotionNeeds(carnet, session, agent, pick, host);
  if (needs.repos || needs.mission) {
    return outcome(
      needs.repos
        ? `Pick the repo ${agent.name} continues in.`
        : `${agent.name} goes cold: say what it does.`,
      { open: 'promote' },
    );
  }
  const result = carnet.agents.promoteWith(session, agent.name, {
    kind,
    efforts: host.efforts,
    models: host.models,
    forkUnavailable: host.forkUnavailable,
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

function resumeOutcome(
  carnet: Carnet,
  session: string,
  agent: Agent,
  added: string | undefined,
): NextOutcome {
  if (agent.status === 'blocked') {
    const resumed = carnet.agents.step(session, {
      name: agent.name,
      step: 'answered',
      note: added,
    });
    return outcome(`${agent.name} resumes.`, {
      effects: resumed.effects,
      contexts: added ? [modifiedContext(agent, added)] : [],
    });
  }
  const answers = answersMessage(answeredSinceEnd(carnet, session, agent));
  const text = [answers, added].filter(Boolean).join('\n\n');
  const result = carnet.agents.modify(session, agent.name, text);
  return outcome(`${agent.name} resumes.`, {
    effects: result.effects,
    contexts: [modifiedContext(result.agent, text)],
  });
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

function backOutcome(
  carnet: Carnet,
  session: string,
  looper: string,
  text: string | undefined,
): NextOutcome {
  const done = `${looper} checks it again.`;
  if (!text) {
    const resumed = carnet.agents.step(session, {
      name: looper,
      step: 'answered',
      next: 'running',
    });
    return outcome(done, { effects: resumed.effects });
  }
  const result = carnet.agents.modify(session, looper, text);
  return outcome(done, {
    effects: result.effects,
    contexts: [modifiedContext(result.agent, text)],
  });
}

/** Carries out one of the options offered on an agent waiting on the user. */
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
  if (option.type === 'promote' && option.destination !== pick.destination) {
    throw destinationMoved();
  }
  switch (option.type) {
    case 'answer':
      return outcome(`${name} has questions for you.`, { open: 'questions' });
    case 'triage':
      return outcome(`${name} has findings for you to triage.`, { open: 'triage' });
    case 'later':
    case 'later-after': {
      const put = carnet.agents.later(session, name, option.after);
      return outcome(
        option.after ? `${name} waits until ${option.after} hands in.` : `${name} put off.`,
        { contexts: [laterContext(put)] },
      );
    }
    case 'close':
      return closeOutcome(
        carnet,
        session,
        agent,
        agent.status === 'blocked' ? (agent.blockedCause ?? undefined) : undefined,
      );
    case 'resume':
      return resumeOutcome(carnet, session, agent, text?.trim() || undefined);
    case 'back':
      return backOutcome(
        carnet,
        session,
        option.target!,
        // Itself with no blocker: it is told what to check.
        text?.trim() ||
          (option.target === agent.name && !agent.blockedOn && agent.target
            ? recheckMessage(agent.target)
            : undefined),
      );
    case 'inject':
    case 'summarize':
      return injectOutcome(carnet, session, agent, option.type === 'summarize');
    case 'apply':
      if (serverTakes(carnet, session, agent, 'apply')) {
        return outcome(`${name}: queued to be applied.`, { server: { gesture: 'apply' } });
      }
      return outcome(`${name}: the session applies it.`, {
        toMain: applyMessage(name),
        toMainLabel: applyLabel(name),
      });
    case 'commit':
      if (serverTakes(carnet, session, agent, 'commit')) {
        return outcome(`${name}: committed.`, {
          server: { gesture: 'commit', message: text?.trim() || undefined },
        });
      }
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
