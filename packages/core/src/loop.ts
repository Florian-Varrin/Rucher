import { RucherError } from '@rucher/protocol';
import { type Agent, agentTarget, kindWord, mayProduce, type StepChain } from '@rucher/carnet';
import { loopAgainMessage, loopBackMessage } from '@rucher/render';
import type { Carnet } from './carnet.ts';
import { copyRefusal, refuseOutsideCopy } from './data-home.ts';
import { requireOpenAgent } from './actions/agents.ts';
import { stepAgent } from './steps.ts';
import { type AgentEffect, runsAgents } from './agent-runtime.ts';
import { FOR_MAIN_SECTIONS } from './brief.ts';
import { canSendBack } from './next-steps.ts';
import { extractSection, readReport } from './report.ts';
import { loopSpent, type RunStep, runStepOf } from './workflow-steps.ts';

export interface LoopRound {
  used: number;
  rounds: number;
}

/** A round of the loop goes out: the run loops and the agent waits on its target. */
export function openRound(
  carnet: Carnet,
  session: string,
  looper: Agent,
  step: RunStep,
): LoopRound {
  if (!step.loop) throw new RucherError('INVALID_WORKFLOW', `${looper.name} is on no loop step`);
  const round = { used: step.loop.used + 1, rounds: step.loop.rounds };
  if (step.run.chain) {
    const { id, step: looping } = step.run as StepChain;
    carnet.steps.sentBack(session, id, looping, round.used);
  } else carnet.runs.setStatus(step.run.id, 'looping', round.used);
  const status = (carnet.agents.byId(looper.id) ?? looper).status;
  carnet.agents.update(session, looper.name, { status, blockedOn: looper.target });
  return round;
}

export interface SentBack {
  agent: Agent;
  target: string;
  round: LoopRound;
  // What the target is sent: the deliverable of the agent that sends it back.
  message: string;
  effects: AgentEffect[];
}

function payloadOf(carnet: Carnet, session: string, looper: Agent) {
  const report = readReport(looper.reportPath);
  const plan = report && extractSection(report, ['plan']);
  const answers = carnet.questions
    .list(session, looper.name)
    .filter((question) => question.answer !== null)
    .map((question) => `${question.n}. ${question.text} ${question.answer}`);
  return {
    reportPath: looper.reportPath,
    forMain: (report && extractSection(report, FOR_MAIN_SECTIONS)) || undefined,
    plan: plan || undefined,
    answers,
  };
}

/**
 * One round of a loop with no findings to count it on: the supervisor sends the looper's
 * deliverable back to the agent before it, which goes back to work.
 */
export function sendBackRound(
  carnet: Carnet,
  session: string,
  name: string,
  text?: string,
): SentBack {
  const looper = requireOpenAgent(carnet, session, name);
  const step = runStepOf(carnet, looper);
  if (!step?.current || !step.loop) {
    throw new RucherError('INVALID_WORKFLOW', `${name} is not on a workflow loop step`);
  }
  if (mayProduce(looper, 'findings')) {
    throw new RucherError(
      'INVALID_WORKFLOW',
      `${name} hands in findings: a round is sent back by deciding them as sent`,
    );
  }
  if (looper.status === 'running' || looper.status === 'blocked' || step.run.status === 'looping') {
    throw new RucherError(
      'INVALID_STATUS',
      `${name} is ${looper.status === 'running' || looper.status === 'blocked' ? looper.status : 'waiting on its target'}: a round is sent back once it handed in`,
    );
  }
  if (loopSpent(step)) {
    throw new RucherError(
      'INVALID_WORKFLOW',
      `${name} has sent back its ${step.loop.rounds} rounds already`,
    );
  }
  const named = agentTarget(looper.target);
  const target = named ? carnet.agents.get(session, named) : undefined;
  if (!target || !canSendBack(carnet, session, looper.target)) {
    throw new RucherError(
      'INVALID_TARGET',
      `${looper.target ?? 'Its target'} can no longer take the work back`,
    );
  }
  refuseOutsideCopy(copyRefusal(carnet, target));
  const round = openRound(carnet, session, looper, step);
  const message = loopBackMessage({
    looper: name,
    kind: kindWord(looper),
    round: round.used,
    rounds: round.rounds,
    ...payloadOf(carnet, session, looper),
    text,
  });
  if (target.status !== 'running') {
    stepAgent(carnet, session, { name: target.name, step: 'answered', next: 'running' });
  }
  return {
    agent: carnet.agents.require(session, name),
    target: target.name,
    round,
    message,
    effects: runsAgents(carnet, session) ? [{ type: 'wake', agent: target.id, message }] : [],
  };
}

// A step chain is looping while its reviewer waits, which the gesture itself ends.
export function resumeRun(carnet: Carnet, step: RunStep): void {
  if (!step.run.chain) carnet.runs.setStatus(step.run.id, 'running');
}

/** What a looper is told once the agent it sent work back to handed in again. */
export function loopAgain(carnet: Carnet, looper: Agent, step: RunStep): string {
  return loopAgainMessage({
    kind: kindWord(looper),
    target: looper.target,
    round: step.run.reviewRounds,
    findings: mayProduce(looper, 'findings'),
    targetReport: looper.target
      ? carnet.agents.get(looper.session, looper.target)?.reportPath
      : undefined,
  });
}
