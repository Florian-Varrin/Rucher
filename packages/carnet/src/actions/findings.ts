import { type Agent, mainTargetRange } from '../agents.ts';
import type { Carnet } from '../carnet.ts';
import { CarnetError } from '../errors.ts';
import { mayProduce, statusWhenDone } from '../end-steps.ts';
import { type DecisionInput, type Finding, isOpen } from '../findings.ts';
import { type RunStep, runStepOf } from '../workflow-steps.ts';
import { requireOpenAgent } from './agents.ts';

export type DecideOutcome =
  // Findings are still to decide or route.
  | 'pending'
  // A loop round went back to the target; the reviewer stays open, blocked on it.
  | 'looping'
  | 'deferred'
  // The reviewer was already closed: a correction.
  | 'corrected'
  | 'closed';

export interface DecideResult {
  agent: Agent;
  decided: number;
  findings: Finding[];
  toDecide: number;
  toRoute: number;
  deferred: number;
  // Delivered to the target by this call.
  sent: Finding[];
  outcome: DecideOutcome;
  round?: { used: number; rounds: number } | undefined;
  // The closing note, when the reviewer closed.
  note?: string | undefined;
  step?: RunStep | undefined;
}

export function decideAndClose(
  carnet: Carnet,
  session: string,
  name: string,
  decisions: readonly DecisionInput[],
  override = false,
): DecideResult {
  const agent = requireOpenAgent(carnet, session, name);
  if (!mayProduce(agent, 'findings')) {
    throw new CarnetError('INVALID_KIND', `${name} is ${agent.kind}, which hands in no findings`);
  }
  if (
    decisions.some((item) => item.decision === 'sent') &&
    agent.target &&
    mainTargetRange(agent.target) !== undefined
  ) {
    throw new CarnetError(
      'INVALID_TARGET',
      `${name} reviews main: there is no agent to send findings to; fix or ignore them`,
    );
  }
  const findings = carnet.findings.decide(session, name, decisions, override);
  if (agent.status === 'closed' && findings.some((finding) => isOpen(finding))) {
    carnet.agents.moveStatus(agent.id, statusWhenDone(agent, false), null);
    carnet.events.log(session, { type: 'reopened', agent: name, agentId: agent.id });
  }
  const count = (decision: Finding['decision']) =>
    findings.filter((finding) => finding.decision === decision).length;
  const base = {
    decided: decisions.length,
    findings,
    toDecide: count(null),
    toRoute: count('fix'),
    deferred: count('deferred'),
  };
  if (base.toDecide + base.toRoute > 0) {
    return { ...base, agent: carnet.agents.byId(agent.id) ?? agent, sent: [], outcome: 'pending' };
  }
  // The end of a round: what was sent goes to the target now, even while deferred findings keep
  // the review open.
  const sent = carnet.findings.deliverSent(session, name);
  const step = runStepOf(carnet, agent);
  // A loop round keeps the reviewer to resume once the target has fixed what it was sent.
  const sendsBack =
    step?.current && step.loop && step.loop.used < step.loop.rounds && sent.length > 0;
  let outcome: DecideOutcome;
  let note: string | undefined;
  let round: DecideResult['round'];
  if (sendsBack && step?.loop && agent.status !== 'closed') {
    round = { used: step.loop.used + 1, rounds: step.loop.rounds };
    carnet.runs.setStatus(step.run.id, 'looping', round.used);
    carnet.agents.update(session, name, { status: agent.status, blockedOn: agent.target });
    outcome = 'looping';
  } else if (base.deferred > 0) {
    outcome = 'deferred';
  } else if (agent.status === 'closed') {
    outcome = 'corrected';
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
  return {
    ...base,
    agent: carnet.agents.byId(agent.id) ?? agent,
    sent,
    outcome,
    round,
    note,
    step: step?.current && !sendsBack ? step : undefined,
  };
}
