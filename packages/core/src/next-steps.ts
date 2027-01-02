import { questionToolOf } from '@rucher/render';
import { parseThen } from '@rucher/protocol';
import { isOpen, VERIFY_ROUNDS } from '@rucher/carnet';
import { sendBackRoutes, verifyStepOf } from './verify-rounds.ts';
import { type Agent, agentTarget, mayProduce, promotionsOf, kindWord } from '@rucher/carnet';
import type { Carnet } from './carnet.ts';
import { applicableThen, deliverablesOf, routeOf, type ThenContext } from '@rucher/carnet';
import {
  leadingThen,
  type NextStepsInput,
  nextStepsText,
  orderedThen,
  runAfterCloseText,
  runThen,
  splitMessage,
} from '@rucher/render';
import { delivery } from './code/deliver.ts';
import { WORKSPACE_PROVIDER } from './domains.ts';
import { hasInjectable } from './actions/report.ts';
import { allInterfaces } from './harnesses/registry.ts';
import { canSplit, planChoice } from './plan-choice.ts';
import { reportWithPlan } from './plans.ts';
import type { StepRunHost } from './step-run.ts';
import { readPlanSteps } from './plan-steps.ts';
import { extractSection, stepCount } from './report.ts';
import { heldBy, loopRounds, loopSpent, type RunStep, runStepOf } from './chain-steps.ts';
import { runsAgents } from './agent-runtime.ts';
import { isSpecAgent } from './spec-job.ts';

// Sent findings and resumed work reach a target that is still a fork waiting on the human.
export function canSendBack(carnet: Carnet, session: string, target: string | null): boolean {
  const named = agentTarget(target);
  if (!named) return false;
  const source = carnet.agents.get(session, named);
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
  report: string | undefined = reportWithPlan(carnet, agent),
): ThenContext {
  const plan = deliverablesOf(agent).includes('plan')
    ? extractSection(report ?? '', ['plan'])
    : undefined;
  const blockSteps = plan ? (readPlanSteps(plan)?.drafts.length ?? 0) : 0;
  return {
    kinds: carnet.kinds(),
    // A server lists the sessions of interfaces it does not ship too.
    primitives:
      allInterfaces().find((iface) => iface.id === carnet.sessions.require(session).interface)
        ?.thenPrimitives ?? [],
    canResumeSource: canSendBack(carnet, session, agent.target) && !loopSpent(step),
    planSteps: stepCount(plan),
    blockSteps,
    approvable: blockSteps > 0 && !carnet.plans.latest(agent.id)?.frozenAt,
    ...runThen(step),
  };
}

/** The routes a finding of this agent can take now, in its then's order. */
export function applicableRoutes(carnet: Carnet, session: string, agent: Agent): string[] {
  const own = applicableThen(agent, thenContext(carnet, session, agent)).flatMap(
    (text) => routeOf(text) ?? [],
  );
  const row = verifyStepOf(carnet, agent);
  const back = row && row.round < VERIFY_ROUNDS ? sendBackRoutes(carnet, row.job) : [];
  return [...back, ...own];
}

export function isWholePlan(kind: string | undefined, steps: number): boolean {
  return kind === 'implement' && steps >= 2;
}

function isolatedKinds(carnet: Carnet): string[] {
  return [...carnet.kinds().resolved]
    .filter(([, kind]) => [kind.value.access].flat()[0] === 'isolated')
    .map(([name]) => name);
}

// The kind a reviewer continues as, once its triage kept findings for it and nothing is left open.
export function keptToPromote(carnet: Carnet, session: string, agent: Agent): string | undefined {
  if (!mayProduce(agent, 'findings')) return undefined;
  const findings = carnet.findings.list(session, agent.name);
  if (!findings.some((finding) => finding.decision === 'promoted')) return undefined;
  if (findings.some((finding) => finding.decision === null || finding.decision === 'fix')) {
    return undefined;
  }
  return promotionsOf(agent, carnet.kinds())[0];
}

function isCleanReview(carnet: Carnet, session: string, agent: Agent): boolean {
  const delivered = deliverablesOf(agent);
  if (!delivered.includes('findings') || delivered.includes('changes')) return false;
  // Those of an earlier round stay listed; still out for rework, the review waits on their agent.
  const settled = carnet.findings
    .list(session, agent.name)
    .every((one) => !isOpen(one) && one.decision !== 'promoted');
  if (!settled || agent.blockedOn) return false;
  const verdict = extractSection(reportWithPlan(carnet, agent) ?? '', ['verdict']);
  return !/needs\s+rework/i.test(verdict ?? '');
}

function nextStepsInput(
  carnet: Carnet,
  session: string,
  agent: Agent,
): NextStepsInput & { held: boolean } {
  const step = runStepOf(carnet, agent);
  const loopStep = step && step.run.steps[step.index + 1];
  const blockedOnOpen =
    !!step?.current &&
    !!step.loop &&
    !!agent.blockedOn &&
    agentIsOpen(carnet, session, agent.blockedOn);
  const resumed =
    step?.current && step.loop && agent.blockedOn && !blockedOnOpen
      ? applicableThen(agent, thenContext(carnet, session, agent, { ...step, backTo: agent }))
      : undefined;
  const view = carnet.status.agent(agent);
  // A held target offers only its work in progress: no apply, no promotion, no new step.
  const held = heldBy(carnet, session, agent.name) !== undefined;
  const awaited = view.awaiting ? carnet.agents.get(session, view.awaiting) : undefined;
  const context = thenContext(carnet, session, agent, step);
  // Only what is offered: a finding's "in main" route comes from the same step and needs no section.
  const injectable =
    carnet.findings.list(session, agent.name, 'open').length > 0 ||
    hasInjectable(carnet, agent, reportWithPlan(carnet, agent));
  // A clean review has nothing to send back or fix: closing it leads.
  const clean = isCleanReview(carnet, session, agent);
  const offered = (steps: string[]) => {
    const isInject = (text: string) => parseThen(text)?.primitive === 'inject';
    const kept = injectable ? steps : steps.filter((text) => !isInject(text));
    if (clean && kept.includes('none')) return orderedThen(kept, 'none');
    // Nobody chose what Inject leaves first: it starts no new work by itself.
    const orphaned =
      !injectable &&
      steps[0] !== undefined &&
      isInject(steps[0]) &&
      !kept.includes(agent.recommendedThen?.then ?? '');
    return orphaned ? ['none', ...kept.filter((text) => text !== 'none')] : kept;
  };
  const delivered = held ? undefined : delivery(carnet, agent);
  const server = runsAgents(carnet, session);
  // The server applies such work itself.
  const aimed =
    !server && delivered?.deliver.target === 'task' && agent.job !== null
      ? carnet.jobs.require(session, agent.job).destination
      : null;
  return {
    held,
    agent,
    destination: aimed
      ? {
          name: WORKSPACE_PROVIDER.aimView(carnet.workspace, aimed).label,
          folder: WORKSPACE_PROVIDER.aimFolder(carnet, aimed, delivered!.worktree!),
        }
      : undefined,
    questionTool: questionToolOf(carnet.sessions.get(session)?.harness),
    step,
    wholePlan: isWholePlan('implement', context.planSteps),
    blockSteps: context.blockSteps,
    awaitingReview: view.awaiting ?? undefined,
    awaitingKind: awaited && !mayProduce(awaited, 'findings') ? kindWord(awaited) : undefined,
    discussions: carnet.discussions.openOf(agent.id),
    blockedOnOpen,
    openQuestions: carnet.questions.list(session, agent.name, true).length,
    toDecide: carnet.findings
      .list(session, agent.name, 'open')
      .filter((finding) => finding.decision !== 'fix' && !finding.deferredThisRound).length,
    applicable: held ? [] : offered(applicableThen(agent, context)),
    resumedApplicable: resumed && offered(resumed),
    nextLoopRounds: loopStep ? loopRounds(carnet, loopStep) : undefined,
    promoteTo: keptToPromote(carnet, session, agent),
    isolatedKinds: isolatedKinds(carnet),
    running: carnet.agents
      .list(session)
      .filter((other) => other.status === 'running' && other.name !== agent.name)
      .map((other) => other.name),
    delivery: delivered,
    server,
    spec: specInput(carnet, session, agent),
  };
}

// A server session shows the losses on the waiting item itself.
function specInput(carnet: Carnet, session: string, agent: Agent): NextStepsInput['spec'] {
  if (!isSpecAgent(agent)) return undefined;
  const asked = agent.status === 'review' && !runsAgents(carnet, session);
  return { notes: asked ? carnet.specs.pending(agent).notes : [] };
}

export function nextSteps(
  carnet: Carnet,
  session: string,
  agent: Agent,
  host?: StepRunHost,
): string | undefined {
  if (agent.status === 'closed' || agent.status === 'running') return undefined;
  const approval = planApproval(carnet, session, agent, host);
  return nextStepsText({ ...nextStepsInput(carnet, session, agent), approval });
}

/** What gives each step of a waiting plan its own agent, where a server can start them. */
export function planApproval(
  carnet: Carnet,
  session: string,
  agent: Agent,
  host?: StepRunHost,
): NextStepsInput['approval'] {
  if (!runsAgents(carnet, session) || !deliverablesOf(agent).includes('plan')) return undefined;
  if (['closed', 'running', 'blocked'].includes(agent.status)) return undefined;
  const { several, approvable, split } = planChoice(carnet, session, agent, host);
  if (!several) return undefined;
  if (approvable) return { steps: approvable.steps };
  return canSplit(agent) ? { message: splitMessage(split!.problems) } : {};
}

/** The then steps a waiting agent's options offer, the one they lead with first. */
export function nextThen(carnet: Carnet, session: string, agent: Agent): string[] {
  if (['closed', 'running', 'blocked'].includes(agent.status)) return [];
  const input = nextStepsInput(carnet, session, agent);
  if (input.awaitingReview || input.held) return [];
  const { step } = input;
  if (step?.current && step.loop && agent.blockedOn) {
    if (input.blockedOnOpen) return [];
    const applicable = input.resumedApplicable ?? [];
    const leading = leadingThen(agent, applicable, { ...step, backTo: agent });
    return orderedThen(applicable, leading.recommended ?? leading.chainStep);
  }
  const leading = leadingThen(agent, input.applicable, step);
  return orderedThen(input.applicable, leading.recommended ?? leading.chainStep);
}

export function runAfterClose(carnet: Carnet, agent: Agent, step: RunStep): string | undefined {
  const run = carnet.steps.placeOf(agent)?.run;
  return (
    run &&
    runAfterCloseText(
      run,
      step.transition,
      agent,
      isolatedKinds(carnet),
      runsAgents(carnet, agent.session),
    )
  );
}
