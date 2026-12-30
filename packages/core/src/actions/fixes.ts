import type { EnqueueMainContextInput, Finding } from '@rucher/carnet';
import { fixTask, inMainLabel, inMainMessage } from '@rucher/render';
import type { Carnet } from '../carnet.ts';
import { type AgentEffect, runsAgents } from '../agent-runtime.ts';
import type { LaunchHost } from '../launch-suggest.ts';
import { launchedContext } from '../main-context.ts';
import { fixesIn, launchWaits, verifyStepOf } from '../verify-rounds.ts';
import { settleFixProposals } from './fix-proposals.ts';
import type { DecideResult, TriageInput } from './findings.ts';

export interface FixOutcome {
  // The agents launched for the round's spawned findings, by name.
  launched: string[];
  // The launch proposals made for those that need the supervisor's choice.
  proposals: number[];
  // In a session the server does not run: the agents to ask the main to start, nothing told it.
  planned: Planned[];
  effects: AgentEffect[];
  contexts: EnqueueMainContextInput[];
  // What the main is asked, for the findings fixed in main.
  inMain?: string | undefined;
  inMainLabel?: string | undefined;
}

export const NO_FIXES: FixOutcome = {
  launched: [],
  proposals: [],
  planned: [],
  effects: [],
  contexts: [],
};

interface Planned {
  name: string;
  kind: string;
  n: number[];
}

// The new agents the round routed to and nobody launched yet, one per name and kind.
function plannedAgents(findings: readonly Finding[]): Planned[] {
  const planned = new Map<string, Planned>();
  for (const finding of findings) {
    if (finding.decision !== 'spawned' || finding.spawnedAgent !== null) continue;
    if (!finding.spawnName || !finding.spawnKind) continue;
    const key = `${finding.spawnName}\u0000${finding.spawnKind}`;
    const agent = planned.get(key) ?? { name: finding.spawnName, kind: finding.spawnKind, n: [] };
    agent.n.push(finding.n);
    planned.set(key, agent);
  }
  return [...planned.values()];
}

function launchOne(
  carnet: Carnet,
  session: string,
  review: string,
  agent: Planned,
  host: LaunchHost,
  // Why the user is to allow it.
  asks?: string,
): { launched: string; effects: AgentEffect[]; context: EnqueueMainContextInput } | number {
  const task = fixTask(review, agent.n);
  const attachments = [{ type: 'findings' as const, review, n: agent.n }];
  let suggestion: ReturnType<Carnet['suggestLaunch']> | undefined;
  let failure: string | undefined;
  try {
    suggestion = carnet.suggestLaunch(session, { kind: agent.kind, task, attachments }, host);
  } catch (error) {
    failure = (error as Error).message;
  }
  const cold = suggestion?.mode === 'cold';
  const mission = cold ? (suggestion?.mission ?? undefined) : undefined;
  const fields = {
    name: agent.name,
    task,
    kind: agent.kind,
    attachments,
    ...(suggestion ? { mode: suggestion.mode } : {}),
    ...(mission ? { mission } : {}),
  };
  const proposal = (): number => {
    const reason = failure ?? (suggestion?.problems.join('; ') || asks);
    const added = carnet.launchProposals.add(session, { instruction: task, kind: agent.kind });
    carnet.launchProposals.ready(session, added.id, fields, reason || undefined);
    return added.id;
  };
  if (!suggestion || suggestion.problems.length > 0 || asks) return proposal();
  try {
    const created = carnet.agents.create(session, {
      name: agent.name,
      task,
      kind: agent.kind,
      attachments,
      cold: cold || undefined,
      fork: !cold || undefined,
      mission,
      models: host.models,
      forkUnavailable: host.forkUnavailable,
    });
    return {
      launched: created.agent.name,
      effects: created.effects,
      context: launchedContext(created.agent, created.cold),
    };
  } catch (error) {
    failure = (error as Error).message;
    return proposal();
  }
}

/**
 * What a server does after a round of findings, in place of the main: it launches the agents the
 * round routed to, and asks the main for the findings fixed in main. In a session whose agents it
 * does not run, it only names the planned agents: the main is told nothing.
 */
export function launchFixes(
  carnet: Carnet,
  session: string,
  result: Pick<DecideResult, 'agent' | 'findings' | 'outcome'>,
  decisions: readonly TriageInput[],
  host: LaunchHost,
  asks: (findings: readonly number[]) => string | undefined = () => undefined,
): FixOutcome {
  const review = result.agent.name;
  const fixed = result.findings.filter((finding) =>
    decisions.some((item) => item.n === finding.n && item.decision === 'fixed'),
  );
  const runs = runsAgents(carnet, session);
  const inMain = runs && fixed.length ? inMainMessage(review, fixed) : undefined;
  const asked = inMain ? { inMain, inMainLabel: inMainLabel(review) } : {};
  if (result.outcome === 'pending') return { ...NO_FIXES, ...asked };
  const findings = carnet.findings.list(session, review);
  if (!runs) return { ...NO_FIXES, planned: plannedAgents(findings) };
  // A new agent starts from the checkout: it waits for the fixes of the verify to be there.
  if (verifyStepOf(carnet, result.agent) && !fixesIn(carnet, result.agent)) {
    return { ...NO_FIXES, ...asked };
  }
  const held = settleFixProposals(carnet, session, result.agent);
  const agents = plannedAgents(findings.filter((finding) => !held.has(finding.n))).filter(
    ({ name }) => !launchWaits(carnet, session, name),
  );
  const outcome: FixOutcome = {
    launched: [],
    proposals: [],
    planned: [],
    effects: [],
    contexts: [],
    ...asked,
  };
  for (const agent of agents) {
    const made = launchOne(carnet, session, review, agent, host, asks(agent.n));
    if (typeof made === 'number') outcome.proposals.push(made);
    else {
      outcome.launched.push(made.launched);
      outcome.effects.push(...made.effects);
      outcome.contexts.push(made.context);
    }
  }
  return outcome;
}
