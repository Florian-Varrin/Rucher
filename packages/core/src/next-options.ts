import { type NextOptionData, type NextType, parseThen } from '@rucher/protocol';
import {
  type Agent,
  deliverablesOf,
  isOpen,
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
import { jobDestinationMark } from './destination-views.ts';
import { isWholePlan, keptToPromote, nextThen, thenContext } from './next-steps.ts';
import { waitingApply } from './apply-choices.ts';
import { heldBy, type RunStep, runStepOf } from './chain-steps.ts';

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
    case 'spawn':
      // A job's step is named by the job, which the launch proposal carries.
      return [option('spawn', { kind: parsed.kind }, { kind: parsed.kind! })];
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

const sameOption = (one: NextOptionData, other: NextOptionData) =>
  one.type === other.type && one.after === other.after;

// With every finding settled, sending back has nothing new to say.
function settledOrder(
  carnet: Carnet,
  session: string,
  agent: Agent,
  options: NextOptionData[],
): NextOptionData[] {
  const sendBack = options.find((item) => item.type === 'send-back');
  if (!sendBack) return options;
  const findings = carnet.findings.list(session, agent.name);
  if (!findings.length || findings.some(isOpen)) return options;
  const kept = findings.some((finding) => finding.decision === 'promoted');
  const kind = kept ? keptToPromote(carnet, session, agent) : undefined;
  if (kept && !kind) return options;
  // It fixes them itself: neither closed nor checking again before that.
  const next = kind
    ? option('promote', { kind }, { kind })
    : settledNext(carnet, session, agent, findings, options);
  const rest = options.filter((item) => !sameOption(item, next) && item !== sendBack);
  return recommendFirst([next, ...rest, sendBack]);
}

function settledNext(
  carnet: Carnet,
  session: string,
  agent: Agent,
  findings: ReturnType<Carnet['findings']['list']>,
  options: NextOptionData[],
): NextOptionData {
  const close = options.find((item) => item.type === 'close')!;
  const sent = findings.filter((finding) => finding.decision === 'sent');
  const target = carnet.agents.get(session, agent.target!);
  if (!sent.length) return close;
  if (target?.status === 'running' || target?.status === 'blocked') {
    return option('later-after', { after: target.name }, { after: target.name });
  }
  const { doneAt } = agent;
  const since = doneAt ? carnet.findings.decidedAfter(agent.id, doneAt) : undefined;
  const checked =
    !!since &&
    !sent.some((finding) => since.has(finding.n)) &&
    !(target?.doneAt && target.doneAt > doneAt!);
  return checked ? close : option('back', { again: true }, { target: agent.name });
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
  // Apply stays right below the resume that goes first, or below the chain's own step.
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
  const destination =
    deliverablesOf(agent).includes('plan') && agent.job !== null
      ? jobDestinationMark(carnet, session, agent.job)
      : undefined;
  return settledOrder(carnet, session, agent, ordered).map((item) => ({
    ...item,
    ...(item.label === WHOLE_PLAN_LABEL ? { recommended: false } : {}),
    ...(item.type === 'promote' && destination ? { destination } : {}),
  }));
}
