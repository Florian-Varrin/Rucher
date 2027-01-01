import { RucherError } from '@rucher/protocol';
import { type Agent, agentTarget, JOB_TARGET, kindWord } from '@rucher/carnet';
import type { Carnet } from '../carnet.ts';
import { copyRefusal, refuseOutsideCopy } from '../data-home.ts';
import {
  gesturesOf,
  isVerify,
  mayProduce,
  promotionsOf,
  statusAfterAnswers,
  statusWhenDone,
  verifyHolding,
} from '@rucher/carnet';
import { DISCUSS, type Discussion, VERIFY_ROUNDS } from '@rucher/carnet';
import { type DecisionInput, type Finding, type FindingDecision, isOpen } from '@rucher/carnet';
import { type RunStep, runStepOf } from '../chain-steps.ts';
import { requireOpenAgent, step as stepAgent } from './agents.ts';
import { type AgentEffect, runsAgents } from '../agent-runtime.ts';
import { compactWhen } from '../notes.ts';
import { findingsSentMessage } from '@rucher/render';
import { syncDiscussionStatus } from './discussions.ts';
import { openRound } from '../loop.ts';
import { verifyDecisions, verifyStepOf, fixesIn } from '../verify-rounds.ts';
import type { Decider } from '../gestures.ts';

export type TriageInput = Omit<DecisionInput, 'decision'> & {
  decision: FindingDecision | typeof DISCUSS;
};

export type DecideOutcome =
  // Findings are still to decide or route.
  | 'pending'
  // A loop round went back to the target; the reviewer stays open, blocked on it.
  | 'looping'
  // The reviewer kept findings to fix itself: it stays open until it is promoted.
  | 'promoting'
  | 'deferred'
  // The reviewer was already closed: a correction.
  | 'corrected'
  | 'closed';

export interface DecideResult {
  agent: Agent;
  decided: number;
  // Opened by this call.
  discussing: Discussion[];
  findings: Finding[];
  toDecide: number;
  toRoute: number;
  deferred: number;
  // Delivered to the target by this call.
  sent: Finding[];
  outcome: DecideOutcome;
  round?: { used: number; rounds: number } | undefined;
  // The steps a verify's round goes back to.
  sentTo?: string | undefined;
  // Promoting: the kind it continues as, to fix the findings it kept.
  promoteTo?: string | undefined;
  // The closing note, when the reviewer closed.
  note?: string | undefined;
  // Triaged, and it stays open for its own changes to be applied.
  applies?: boolean | undefined;
  step?: RunStep | undefined;
  // A verify's findings that keep what follows it waiting.
  holding?: number[] | undefined;
  effects: AgentEffect[];
}

// The server does what the main would after a round: the target goes back to work with the
// findings it was sent.
function sendBack(
  carnet: Carnet,
  session: string,
  review: Agent,
  sent: readonly Finding[],
): AgentEffect[] {
  const named = agentTarget(review.target);
  const target = named ? carnet.agents.get(session, named) : undefined;
  if (!sent.length || !target || target.status === 'closed') return [];
  if (target.status !== 'running') {
    stepAgent(carnet, session, { name: target.name, step: 'answered', next: 'running' });
  }
  const compact = compactWhen(target, 'implement');
  return [
    {
      type: 'wake',
      agent: target.id,
      message: findingsSentMessage(review.name, sent),
      ...(compact ? { compact } : {}),
    },
  ];
}

function hasChangesLeft(carnet: Carnet, id: number): boolean {
  const agent = carnet.agents.byId(id)!;
  return isVerify(agent) && agent.status !== 'test' && gesturesOf(agent).includes('apply');
}

export function decideAndClose(
  carnet: Carnet,
  session: string,
  name: string,
  input: readonly TriageInput[],
  override = false,
  // The user, unless a tool call says otherwise.
  by: Decider = { maker: 'human' },
): DecideResult {
  const agent = requireOpenAgent(carnet, session, name);
  if (!mayProduce(agent, 'findings')) {
    throw new RucherError(
      'INVALID_KIND',
      `${name} is ${kindWord(agent)}, which hands in no findings`,
    );
  }
  let decisions = input.filter((item): item is DecisionInput => item.decision !== DISCUSS);
  const discussed = input.filter((item) => item.decision === DISCUSS).map((item) => item.n);
  if (
    decisions.some((item) => item.decision === 'sent') &&
    agent.target &&
    !agentTarget(agent.target)
  ) {
    const reviews = agent.target === JOB_TARGET ? 'the whole job' : 'main';
    const fix = promotionsOf(agent, carnet.kinds()).length
      ? 'promote, fix or ignore'
      : 'fix or ignore';
    throw new RucherError(
      'INVALID_TARGET',
      `${name} reviews ${reviews}: there is no agent to send findings to; ${fix} them`,
    );
  }
  if (
    decisions.some((item) => item.decision === 'promoted') &&
    promotionsOf(agent, carnet.kinds()).length === 0
  ) {
    throw new RucherError(
      'INVALID_DECISION',
      `${name} is ${kindWord(agent)}, which is never promoted: it cannot keep findings to fix`,
    );
  }
  const verify = verifyStepOf(carnet, agent);
  if (verify) decisions = verifyDecisions(carnet, agent, verify, decisions);
  else if (decisions.some((item) => item.decision === 'sent' && item.agent !== undefined)) {
    throw new RucherError('INVALID_DECISION', 'An agent goes with spawned only');
  }
  const sends =
    decisions.some((item) => item.decision === 'sent') ||
    carnet.findings
      .list(session, name)
      .some((finding) => finding.decision === 'sent' && finding.deliveredAt === null);
  const named = agentTarget(agent.target);
  const target = sends && named ? carnet.agents.get(session, named) : undefined;
  if (target && target.status !== 'closed') refuseOutsideCopy(copyRefusal(carnet, target));
  const findings = decisions.length
    ? carnet.findings.decide(session, name, decisions, override)
    : carnet.findings.list(session, name);
  checkDiscussable(findings, discussed, name);
  carnet.discussions.settle(
    agent.id,
    'finding',
    decisions.map((item) => ({
      n: item.n,
      outcome: [item.decision, item.agent, item.reason].filter(Boolean).join(' '),
    })),
  );
  syncDiscussionStatus(carnet, agent.id);
  if (agent.status === 'closed' && findings.some((finding) => isOpen(finding))) {
    carnet.agents.moveStatus(agent.id, statusWhenDone(agent, false), null);
    carnet.events.log(session, { type: 'reopened', agent: name, agentId: agent.id });
  }
  const count = (decision: Finding['decision']) =>
    findings.filter((finding) => finding.decision === decision).length;
  const discuss = (): Discussion[] => {
    if (!discussed.length) return [];
    carnet.discussions.open(agent.id, 'finding', discussed);
    syncDiscussionStatus(carnet, agent.id);
    return carnet.discussions
      .openOf(agent.id)
      .filter((discussion) => discussion.item === 'finding' && discussed.includes(discussion.n));
  };
  const base = {
    decided: decisions.length,
    findings,
    toDecide: count(null),
    toRoute: count('fix'),
    deferred: count('deferred'),
  };
  if (base.toDecide + base.toRoute > 0) {
    const discussing = discuss();
    return {
      ...base,
      discussing,
      agent: carnet.agents.byId(agent.id) ?? agent,
      sent: [],
      outcome: 'pending',
      effects: [],
    };
  }
  // The end of a round: what was sent goes to the target now, even while deferred findings keep
  // the review open.
  // A verify's own go out as one round, which the scheduler sends.
  const sent = verify ? [] : carnet.findings.deliverSent(session, name);
  const waiting = verify
    ? findings.filter((one) => one.decision === 'sent' && one.deliveredAt === null)
    : [];
  carnet.findings.endRound(session, name);
  const step = runStepOf(carnet, agent);
  // A loop round keeps the reviewer to resume once the target has fixed what it was sent.
  const sendsBack =
    step?.current && step.loop && step.loop.used < step.loop.rounds && sent.length > 0;
  let outcome: DecideOutcome;
  let note: string | undefined;
  let round: DecideResult['round'];
  let promoteTo: string | undefined;
  let applies = false;
  let sentTo: string | undefined;
  if (verify && waiting.length && base.deferred === 0 && agent.status !== 'closed') {
    round = { used: verify.round + 1, rounds: VERIFY_ROUNDS };
    outcome = 'looping';
    sentTo = [...new Set(waiting.map((one) => one.spawnName))].join(', ');
    if (hasChangesLeft(carnet, agent.id)) {
      carnet.agents.moveStatus(agent.id, statusAfterAnswers(carnet.agents.byId(agent.id)!), null);
    }
  } else if (sendsBack && step?.loop && agent.status !== 'closed') {
    round = openRound(carnet, session, agent, step);
    outcome = 'looping';
  } else if (count('promoted') > 0 && agent.status !== 'closed') {
    outcome = 'promoting';
    promoteTo = promotionsOf(agent, carnet.kinds())[0];
  } else if (base.deferred > 0) {
    outcome = 'deferred';
  } else if (agent.status === 'closed') {
    outcome = 'corrected';
  } else if (hasChangesLeft(carnet, agent.id)) {
    // Its own changes still wait: deciding its findings does not close it.
    outcome = 'deferred';
    applies = true;
    carnet.agents.moveStatus(agent.id, statusAfterAnswers(carnet.agents.byId(agent.id)!), null);
    carnet.events.log(session, { type: 'triaged', agent: name, agentId: agent.id });
  } else {
    const spawned = count('spawned');
    note = `${count('sent')} sent, ${count('fixed')} fixed, ${spawned > 0 ? `${spawned} spawned, ` : ''}${count('ignored')} ignored`;
    carnet.agents.close(session, name, {
      type: 'triaged',
      note,
      link: agent.reportPath ?? undefined,
    });
    outcome = 'closed';
  }
  const discussing = discuss();
  // Whoever decided, the server launches what waits for the fixes of the verify.
  const spawned = decisions.filter((item) => item.decision === 'spawned').map((item) => item.n);
  if (verify && spawned.length && !fixesIn(carnet, agent)) {
    carnet.events.log(session, {
      type: 'spawn_held',
      agent: name,
      agentId: agent.id,
      payload: { findings: spawned, by },
    });
  }
  const holding =
    verify && !sentTo ? verifyHolding(carnet.findings.list(session, name), agent.doneAt) : [];
  const effects: AgentEffect[] = runsAgents(carnet, session)
    ? [
        ...sendBack(carnet, session, agent, sent),
        ...(outcome === 'closed' ? [{ type: 'close' as const, agent: agent.id }] : []),
      ]
    : [];
  return {
    ...base,
    discussing,
    agent: carnet.agents.byId(agent.id) ?? agent,
    sent,
    outcome,
    round,
    promoteTo,
    note,
    ...(sentTo ? { sentTo } : {}),
    ...(applies ? { applies } : {}),
    ...(holding.length ? { holding } : {}),
    step:
      step?.current && !sendsBack && !promoteTo && !sentTo && !holding.length ? step : undefined,
    effects,
  };
}

function checkDiscussable(findings: readonly Finding[], numbers: readonly number[], name: string) {
  const missing = numbers.filter((n) => !findings.some((finding) => finding.n === n));
  if (missing.length) {
    throw new RucherError(
      'FINDING_NOT_FOUND',
      `No finding ${missing.join(', ')} for ${name}; review_findings lists them`,
    );
  }
  const settled = numbers.filter((n) => !isOpen(findings.find((finding) => finding.n === n)!));
  if (settled.length) {
    throw new RucherError(
      'FINDING_DECIDED',
      `Finding ${settled.join(', ')} of ${name} is already decided: nothing to discuss`,
    );
  }
}
