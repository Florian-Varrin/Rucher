import { type Agent, mainTargetRange } from '@rucher/carnet';
import type { Carnet } from './carnet.ts';
import {
  applicableThen,
  deliverablesOf,
  deliverOf,
  routeOf,
  type ThenContext,
} from '@rucher/carnet';
import {
  type Delivery,
  leadingThen,
  type NextStepsInput,
  nextStepsText,
  orderedThen,
  runAfterCloseText,
  runThen,
} from '@rucher/render';
import { currentBranch, mainBranch } from './git-branches.ts';
import { branchPrefix } from './worktree-name.ts';
import { interfaceById } from './harnesses/registry.ts';
import { extractSection, planSteps, readReport } from './report.ts';
import { loopRounds, loopSpent, type RunStep, runStepOf } from './workflow-steps.ts';
import { runsAgents } from './agent-runtime.ts';

// Sent findings and resumed work reach a target that is still a fork waiting on the human.
export function canSendBack(carnet: Carnet, session: string, target: string | null): boolean {
  if (!target || mainTargetRange(target) !== undefined) return false;
  const source = carnet.agents.get(session, target);
  return !!source && source.status !== 'test' && source.status !== 'closed';
}

function agentIsOpen(carnet: Carnet, session: string, name: string): boolean {
  const found = carnet.agents.get(session, name);
  return found !== undefined && found.status !== 'closed';
}

export function thenContext(
  carnet: Carnet,
  session: string,
  agent: Agent,
  step: RunStep | undefined = runStepOf(carnet, agent),
): ThenContext {
  const plan = deliverablesOf(agent).includes('plan')
    ? extractSection(readReport(agent.reportPath) ?? '', ['plan'])
    : undefined;
  return {
    kinds: carnet.kinds(),
    primitives: interfaceById(carnet.sessions.require(session).interface).thenPrimitives,
    canResumeSource: canSendBack(carnet, session, agent.target) && !loopSpent(step),
    planSteps: planSteps(plan).length,
    ...runThen(step),
  };
}

/** The routes a finding of this agent can take now, in its then's order. */
export function applicableRoutes(carnet: Carnet, session: string, agent: Agent): string[] {
  return applicableThen(agent, thenContext(carnet, session, agent)).flatMap(
    (text) => routeOf(text) ?? [],
  );
}

function worktreeKinds(carnet: Carnet): string[] {
  return [...carnet.kinds().resolved]
    .filter(([, kind]) => [kind.value.access].flat()[0] === 'worktree')
    .map(([name]) => name);
}

/** Where the agent's deliver stands; on its own branch, read from git. */
export function delivery(carnet: Carnet, agent: Agent): Delivery | undefined {
  const deliver = deliverOf(agent);
  if (!deliver || !agent.worktree) return undefined;
  const result: Delivery = {
    deliver,
    committed: carnet.events.hasAgentEvent(agent.id, 'committed'),
    pushed: carnet.events.hasAgentEvent(agent.id, 'pushed'),
    worktree: agent.worktree,
  };
  if (deliver.target !== 'own') return result;
  const branch = currentBranch(agent.worktree);
  // The branch the worktree was cut from, recorded at launch, else the main checkout's today.
  const base = deliver.base ?? mainBranch(agent.worktree);
  const prefix = branchPrefix(carnet.env, carnet.workspace);
  let problem: string | undefined;
  if (!branch) problem = `no branch could be read in ${agent.worktree}`;
  else if (!branch.startsWith(prefix)) {
    problem = `its branch ${branch} is outside ${prefix}, where Rucher keeps its branches`;
  } else if (!base) problem = 'the main checkout is on no branch, so the PR has no base';
  else if (branch === base) problem = `its branch ${branch} is the main checkout's`;
  return { ...result, branch, base, problem };
}

function nextStepsInput(carnet: Carnet, session: string, agent: Agent): NextStepsInput {
  const step = runStepOf(carnet, agent);
  const loopStep = step && step.run.workflow.steps[step.index + 1];
  const blockedOnOpen =
    !!step?.current &&
    !!step.loop &&
    !!agent.blockedOn &&
    agentIsOpen(carnet, session, agent.blockedOn);
  const resumed =
    step?.current && step.loop && agent.blockedOn && !blockedOnOpen
      ? applicableThen(agent, thenContext(carnet, session, agent, { ...step, backTo: agent }))
      : undefined;
  return {
    agent,
    step,
    discussions: carnet.discussions.openOf(agent.id),
    blockedOnOpen,
    openQuestions: carnet.questions.list(session, agent.name, true).length,
    toDecide: carnet.findings
      .list(session, agent.name, 'open')
      .filter((finding) => finding.decision !== 'fix' && !finding.deferredThisRound).length,
    applicable: applicableThen(agent, thenContext(carnet, session, agent, step)),
    resumedApplicable: resumed,
    nextLoopRounds: loopStep ? loopRounds(carnet, loopStep) : undefined,
    worktreeKinds: worktreeKinds(carnet),
    delivery: delivery(carnet, agent),
    server: runsAgents(carnet, session),
  };
}

export function nextSteps(carnet: Carnet, session: string, agent: Agent): string | undefined {
  if (agent.status === 'closed' || agent.status === 'running') return undefined;
  return nextStepsText(nextStepsInput(carnet, session, agent));
}

/** The then steps a waiting agent's options offer, the one they lead with first. */
export function nextThen(carnet: Carnet, session: string, agent: Agent): string[] {
  if (['closed', 'running', 'blocked'].includes(agent.status)) return [];
  const input = nextStepsInput(carnet, session, agent);
  const { step } = input;
  if (step?.current && step.loop && agent.blockedOn) {
    if (input.blockedOnOpen) return [];
    const applicable = input.resumedApplicable ?? [];
    const leading = leadingThen(agent, applicable, { ...step, backTo: agent });
    return orderedThen(applicable, leading.recommended ?? leading.workflowStep);
  }
  const leading = leadingThen(agent, input.applicable, step);
  return orderedThen(input.applicable, leading.recommended ?? leading.workflowStep);
}

export function runAfterClose(carnet: Carnet, agent: Agent, step: RunStep): string | undefined {
  const run = carnet.runs.get(step.run.id);
  return (
    run &&
    runAfterCloseText(
      run,
      step.transition,
      agent,
      worktreeKinds(carnet),
      runsAgents(carnet, agent.session),
    )
  );
}
