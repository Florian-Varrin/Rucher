import { type NextOptionData, type NextType, parseThen } from '@rucher/protocol';
import {
  type Agent,
  outdatedByAnswers,
  resumesWithAnswers,
  type ThenContext,
} from '@rucher/carnet';
import {
  optionLabel,
  type OptionLabelInput,
  runThen,
  WHOLE_PLAN_LABEL,
  wholePlanConfirm,
} from '@rucher/render';
import type { Carnet } from './carnet.ts';
import { isWholePlan, nextThen, thenContext } from './next-steps.ts';
import { waitingApply } from './apply-choices.ts';
import { heldBy, type RunStep, runStepOf } from './workflow-steps.ts';

function option(
  type: NextType,
  input: OptionLabelInput = {},
  extra: Partial<NextOptionData> = {},
): NextOptionData {
  return { type, label: optionLabel(type, input), recommended: false, ...extra };
}

function laterOptions(
  carnet: Carnet,
  session: string,
  agent: Agent,
  input: OptionLabelInput = {},
): NextOptionData[] {
  const running = carnet.agents
    .list(session)
    .filter((other) => other.status === 'running' && other.name !== agent.name);
  return [
    option('later', input),
    ...running.map((other) => option('later-after', { after: other.name }, { after: other.name })),
  ];
}

function thenOptions(
  agent: Agent,
  step: RunStep | undefined,
  text: string,
  { planSteps, blockSteps }: Pick<ThenContext, 'planSteps' | 'blockSteps'>,
): NextOptionData[] {
  const parsed = parseThen(text);
  switch (parsed?.primitive) {
    case 'inject':
      return [option('inject'), option('summarize')];
    case 'promote': {
      const wholePlan = isWholePlan(parsed.kind, planSteps);
      return [
        option(
          'promote',
          { kind: parsed.kind, wholePlan },
          {
            kind: parsed.kind!,
            ...(wholePlan && blockSteps ? { confirm: wholePlanConfirm(blockSteps) } : {}),
          },
        ),
      ];
    }
    case 'spawn': {
      // A step chain is named by the job, which the launch proposal carries.
      const run =
        step?.current && step.transition === text && !step.run.chain ? step.run.id : undefined;
      return [
        option(
          'spawn',
          { kind: parsed.kind },
          { kind: parsed.kind!, ...(run ? { workflowRun: run } : {}) },
        ),
      ];
    }
    case 'resume source': {
      const target = agent.target;
      if (!target) return [];
      // A loop with findings counts its rounds in the triage, not in a send-back.
      if (step?.current && step.loop?.findings) return [];
      const round = step?.current && step.loop ? step.loop : undefined;
      const input = { target, ...(round ? { round } : {}) };
      return [option('send-back', input, { target, ...(round ? { round } : {}) })];
    }
    case 'apply':
      return [option('apply')];
    case 'none':
      return [option('close')];
    default:
      return [];
  }
}

// The loop's own gesture on this agent: resume the looper that sent work to it, or itself once
// the agent it waited on is closed.
function backOption(carnet: Carnet, agent: Agent, step: RunStep | undefined) {
  const looper = step?.backTo;
  if (looper) {
    const round = runStepOf(carnet, looper)?.loop;
    return option(
      'back',
      { target: looper.name, ...(round ? { round } : {}) },
      { target: looper.name, ...(round ? { round } : {}) },
    );
  }
  if (step?.current && step.loop && agent.blockedOn) {
    const { used, rounds } = step.loop;
    return option('back', { target: agent.name, round: { used, rounds } }, { target: agent.name });
  }
  return undefined;
}

/** The questions answered since the agent last ended; none while one is still open. */
export function answeredSinceEnd(carnet: Carnet, session: string, agent: Agent) {
  const asked = carnet.questions.list(session, agent.name);
  if (asked.some((question) => question.answer === null)) return [];
  return asked.filter(
    (question) => !!agent.doneAt && !!question.answeredAt && question.answeredAt >= agent.doneAt,
  );
}

function recommendFirst(options: NextOptionData[]): NextOptionData[] {
  return options.map((item, index) => ({ ...item, recommended: index === 0 }));
}

/** What the supervisor can do next on an agent waiting on it, the recommended one first. */
export function nextOptions(carnet: Carnet, session: string, agent: Agent): NextOptionData[] {
  if (agent.status === 'closed' || agent.status === 'running') return [];
  const view = carnet.status.agent(agent);
  if (agent.status === 'blocked') {
    return recommendFirst([
      option('resume'),
      option('close'),
      ...laterOptions(carnet, session, agent),
    ]);
  }
  if (agent.status === 'test') {
    return recommendFirst([
      option('commit'),
      ...laterOptions(carnet, session, agent, { notYet: true }),
    ]);
  }
  const step = runStepOf(carnet, agent);
  const waitingOn = view.awaiting ?? undefined;
  const blockedOnOpen =
    !!step?.current &&
    !!step.loop &&
    !!agent.blockedOn &&
    carnet.agents.get(session, agent.blockedOn)?.status !== undefined &&
    carnet.agents.get(session, agent.blockedOn)?.status !== 'closed';
  const waiting = waitingOn ?? (blockedOnOpen ? (agent.blockedOn ?? undefined) : undefined);
  if (waiting) {
    return recommendFirst([option('close'), ...laterOptions(carnet, session, agent)]);
  }
  const back = backOption(carnet, agent, step);
  const lead: NextOptionData[] = back ? [back] : [];
  if (resumesWithAnswers(agent)) lead.unshift(option('resume', { answers: true }));
  if (carnet.questions.list(session, agent.name, true).length > 0) lead.push(option('answer'));
  else if ((view.detail.findings?.pending ?? 0) > 0) {
    return recommendFirst([...lead, option('triage'), ...laterOptions(carnet, session, agent)]);
  }
  const held = heldBy(carnet, session, agent.name) !== undefined;
  const context = thenContext(carnet, session, agent, step);
  const then = nextThen(carnet, session, agent);
  const steps = then.flatMap((text) => thenOptions(agent, step, text, context));
  if (agent.status === 'apply' && !held && !steps.some((item) => item.type === 'apply')) {
    steps.unshift(option('apply'));
  }
  // Apply stays right below the resume that goes first, or below the workflow's own step.
  const apply = steps.findIndex((item) => item.type === 'apply');
  if (apply > 0 && outdatedByAnswers(agent)) {
    const inRun = !!step?.current && !!runThen(step).first?.includes(then[0]!);
    steps.splice(inRun ? 1 : 0, 0, ...steps.splice(apply, 1));
  }
  // An apply under way, or waiting for its choice, leaves no other to start.
  const applying = agent.status === 'apply' && waitingApply(carnet, agent.id) !== undefined;
  const options = [...lead, ...steps.filter((item) => !applying || item.type !== 'apply')];
  if (!options.some((item) => item.type === 'close')) options.push(option('close'));
  const later = laterOptions(carnet, session, agent);
  // Waiting for its apply is not a reason to recommend closing it.
  const ordered = recommendFirst(applying ? [...later, ...options] : [...options, ...later]);
  return ordered.map((item) =>
    item.label === WHOLE_PLAN_LABEL ? { ...item, recommended: false } : item,
  );
}
