import { rucherPaths } from '@rucher/system';
import {
  type ChainLink,
  type ChainStep,
  parseThen,
  RucherError,
  type Step,
  stepTransition,
} from '@rucher/protocol';
import type { Agent, Attachment } from '@rucher/carnet';
import {
  agentTarget,
  chainName,
  deliverablesOf,
  isOpen,
  isOpenChain,
  mayProduce,
} from '@rucher/carnet';
import { lenientSetting, removedWorkflowSentence } from '@rucher/config';
import type { Carnet } from './carnet.ts';
import { type JobSource, joinedJob } from './jobs.ts';
import type { RunStep } from '@rucher/render';

export type { RunStep } from '@rucher/render';

export const DEFAULT_REVIEW_ROUNDS = 3;

export function loopRounds(
  carnet: Carnet,
  step: { loop?: { rounds?: number | undefined } | undefined },
): number {
  if (step.loop?.rounds !== undefined) return step.loop.rounds;
  const paths = rucherPaths(carnet.env);
  const value = lenientSetting(
    paths.config,
    carnet.workspace,
    'autonomy.budget.reviewRounds',
    paths.state,
  );
  return typeof value === 'number' ? value : DEFAULT_REVIEW_ROUNDS;
}

export function runStepOf(carnet: Carnet, agent: Agent): RunStep | undefined {
  const place = carnet.steps.placeOf(agent);
  if (!place) return undefined;
  const { run, index } = place;
  const step = run.steps[index];
  if (!step) return undefined;
  const transition = stepTransition(run.steps, index);
  if (isOpenChain(run) && run.agentId === agent.id && run.stepIndex === index) {
    const loop = step.loop && {
      back: step.loop.back,
      // Spent at once when no agent can be sent back to.
      rounds: agent.target && !agentTarget(agent.target) ? 0 : loopRounds(carnet, step),
      used: run.reviewRounds,
      exhausted: step.loop.exhausted,
      findings: mayProduce(agent, 'findings'),
      recommended: agent.recommendedThen?.then === step.loop.back,
    };
    return { run, index, step, current: true, transition, loop };
  }
  const reviewer =
    run.status === 'looping' && run.stepIndex === index + 1 && run.agentId !== null
      ? carnet.agents.byId(run.agentId)
      : undefined;
  return {
    run,
    index,
    step,
    current: false,
    taken: run.stepIndex > index && transition?.startsWith('spawn ') ? transition : undefined,
    backTo: reviewer?.target === agent.name && reviewer.status !== 'closed' ? reviewer : undefined,
  };
}

export function loopSpent(step: RunStep | undefined): boolean {
  return !!step?.current && !!step.loop && step.loop.used >= step.loop.rounds;
}

/** The agent whose loop holds this one, from the first round to the end of the loop. */
export function heldBy(carnet: Carnet, session: string, name: string): Agent | undefined {
  return carnet.status.held(session).get(name);
}

/** Refuses what takes a held agent out of its loop. */
export function requireNotHeld(carnet: Carnet, session: string, name: string, what: string): void {
  const looper = heldBy(carnet, session, name);
  if (!looper) return requireNotWaitingOnTarget(carnet, session, name, what);
  const step = runStepOf(carnet, looper);
  const round = step?.loop ? `, round ${step.loop.used} of ${step.loop.rounds}` : '';
  throw new RucherError(
    'TARGET_HELD',
    `${name} is held by ${looper.name}: ${loopingText(step)}${round}, so ${what} is refused`,
    `Take the loop's Back, or close ${looper.name} to end the loop`,
  );
}

const loopingText = (step: RunStep | undefined) => `job ${step?.run.id} loops`;

// The other side of a loop: the reviewer, while its target reworks.
function requireNotWaitingOnTarget(
  carnet: Carnet,
  session: string,
  name: string,
  what: string,
): void {
  const agent = carnet.agents.get(session, name);
  if (!agent?.target || agent.status === 'closed') return;
  const step = runStepOf(carnet, agent);
  if (!step?.current || !step.loop) return;
  const target = carnet.agents.get(session, agent.target);
  if (!target || target.status === 'closed') return;
  // A message resumes the reviewer before the rework is in: the round still holds it.
  if (step.run.status !== 'looping' && !step.run.reworking) return;
  throw new RucherError(
    'TARGET_HELD',
    `${name} is held by ${target.name}: ${loopingText(step)}, round ${step.loop.used} of ${step.loop.rounds}, so ${what} is refused`,
    `Take the loop's Back once ${target.name} handed in, or close ${name} to end the loop`,
  );
}

export interface ChainStart {
  name: string;
  links: ChainLink[];
  index: number;
  // The agent whose step comes before.
  previous?: Agent | undefined;
  // The steps a `then` writes, or the one of its job the launch takes.
  chain: { steps: (ids: readonly string[]) => Step[] } | { job: number; id: string };
}

// A step's effort may differ; only a harness or a model of its own would move the agent.
function movesRun(step: ChainLink['run'], origin: ChainLink['run']): boolean {
  return (['harness', 'model'] as const).some(
    (field) => step?.[field] !== undefined && step[field] !== origin?.[field],
  );
}

function linkProblems(carnet: Carnet, links: readonly ChainLink[]): string[] {
  const kinds = carnet.kinds();
  const problems: string[] = [];
  // The step whose agent a promotion continues.
  let origin = 0;
  links.forEach((link, index) => {
    const label = `step ${index + 1} (${link.kind})`;
    const kind = kinds.resolved.get(link.kind);
    if (!kind) {
      problems.push(`${label}: no valid kind named ${link.kind}`);
      return;
    }
    const kindThen = kind.value.then;
    const previous = index > 0 ? links[index - 1] : undefined;
    if (link.via === 'promote') {
      const before = previous && kinds.resolved.get(previous.kind)?.value.then;
      if (before && !before.includes(`promote ${link.kind}`)) {
        problems.push(
          `${label}: via promote needs promote ${link.kind} in ${previous.kind}'s then`,
        );
      }
      if (movesRun(link.run, links[origin]?.run)) {
        problems.push(`${label}: via promote keeps the agent's harness and model, so no other run`);
      }
      if (link.mode === 'fork') {
        problems.push(`${label}: mode fork needs via spawn, since a promotion keeps its agent`);
      }
    } else {
      origin = index;
    }
    if (!link.loop) return;
    const { back, exhausted } = link.loop;
    if (kindThen && !kindThen.includes(back)) {
      problems.push(`${label}: loop back ${back} is not in ${link.kind}'s then`);
    }
    if (link.via !== 'spawn') {
      problems.push(`${label}: loop needs via spawn, a new agent looping with the one before`);
    }
    if (exhausted && kindThen && !kindThen.includes(exhausted)) {
      problems.push(`${label}: loop exhausted ${exhausted} is not in ${link.kind}'s then`);
    }
    if (exhausted && parseThen(exhausted)?.primitive === 'resume source') {
      problems.push(`${label}: loop exhausted resume source would send back past the rounds`);
    }
  });
  return problems;
}

function linksOf(kind: string, then: readonly ChainStep[]): ChainLink[] {
  return [
    { kind },
    ...then.map(({ loop, ...step }): ChainLink => {
      return loop ? { ...step, loop: { back: 'resume source', ...loop } } : step;
    }),
  ];
}

/** The chain a launch's `then` fixes: `kind`, then its steps; the problems when it is not one. */
export function chainLinks(
  carnet: Carnet,
  input: { kind?: string | undefined; then: readonly ChainStep[] },
): { links?: ChainLink[]; problems: string[] } {
  const kinds = carnet.kinds();
  if (!input.kind) return { problems: ['then needs the kind the chain starts with'] };
  if (!kinds.top.has(input.kind)) {
    return {
      problems: [
        kinds.removed?.().has(input.kind)
          ? removedWorkflowSentence(input.kind)
          : `then goes with a kind, not ${input.kind}`,
      ],
    };
  }
  const links = linksOf(input.kind, input.then);
  const problems = linkProblems(carnet, links);
  return problems.length ? { problems } : { links, problems };
}

const CHAIN_DEPTH = 2;

/** A chain as one line: its first kind, then each step, a looping one marked. */
export function chainLabel(kind: string, then: readonly ChainStep[]): string {
  return [kind, ...then.map((step) => step.kind + (step.loop ? ' (loop)' : ''))].join(' → ');
}

/**
 * The chains a kind's then offers, each valid as `then`: its follow-up steps, alone or one
 * more.
 */
export function suggestedChains(
  carnet: Carnet,
  kind: string,
): { label: string; then: ChainStep[] }[] {
  const kinds = carnet.kinds();
  const found: { label: string; then: ChainStep[] }[] = [];
  const extend = (chain: ChainStep[], last: string): void => {
    for (const text of kinds.resolved.get(last)?.value.then ?? []) {
      const parsed = parseThen(text);
      if (!parsed?.kind || (parsed.primitive !== 'spawn' && parsed.primitive !== 'promote')) {
        continue;
      }
      const step: ChainStep = { kind: parsed.kind, via: parsed.primitive };
      const options = [step, ...(parsed.primitive === 'spawn' ? [{ ...step, loop: {} }] : [])];
      for (const option of options) {
        const then = [...chain, option];
        if (linkProblems(carnet, linksOf(kind, then)).length) continue;
        found.push({ label: chainLabel(kind, then), then });
      }
      if (chain.length + 1 < CHAIN_DEPTH) extend([...chain, step], parsed.kind);
    }
  };
  extend([], kind);
  return found;
}

// What a launch's `then` keeps in its job.
function chainSteps(
  carnet: Carnet,
  links: readonly ChainLink[],
  task: string,
  mission: string | undefined,
): (ids: readonly string[]) => Step[] {
  return (ids) =>
    links.map(({ kind, via, mode, run, loop }, index): Step => {
      const before = ids[index - 1];
      let after: Partial<Step> = {};
      if (before !== undefined) {
        const targeted = !!loop || carnet.kindDefinition(kind).target !== 'none';
        if (via === 'promote') after = { continue: before };
        else after = targeted ? { target: before } : { deps: [before] };
      }
      return {
        id: ids[index]!,
        title: index === 0 ? task : kind,
        kind,
        ...after,
        ...(mode ? { mode } : {}),
        ...(run ? { run } : {}),
        ...(loop && before !== undefined
          ? {
              loop: {
                back: before,
                ...(loop.rounds === undefined ? {} : { rounds: loop.rounds }),
                ...(loop.exhausted === undefined ? {} : { exhausted: loop.exhausted }),
              },
            }
          : {}),
        brief: { goal: task, why: mission?.trim() || task, done: 'Its work is handed in' },
      };
    });
}

// The step of a job a launch of its kind takes, when nothing else says what it does.
function pendingStart(
  carnet: Carnet,
  session: string,
  input: { [Key in keyof JobSource]?: JobSource[Key] | undefined } & { kind?: string | undefined },
): ChainStart | undefined {
  // An agent for findings is extra work, not a step.
  if (!input.kind || input.attachments?.some(({ type }) => type === 'findings')) return undefined;
  const { job: said, target, attachments, origin } = input;
  const job = joinedJob(carnet, session, {
    job: said,
    target,
    attachments,
    origin,
    name: '',
    task: '',
  });
  if (job === undefined) return undefined;
  const pending = carnet.steps.pending(session, job, input.kind, input.target);
  if (!pending) return undefined;
  if (pending.loopingAgent !== undefined) {
    if (said === undefined) return undefined;
    throw new RucherError(
      'INVALID_STEP',
      `Job ${job} loops: ${pending.loopingAgent} is resumed first`,
    );
  }
  return {
    name: pending.place.run.name,
    links: pending.place.run.steps,
    index: pending.place.index,
    previous: pending.previousId === undefined ? undefined : carnet.agents.byId(pending.previousId),
    chain: { job: pending.job, id: pending.id },
  };
}

/** What a launch writes or takes of its job's steps; nothing for an agent of its own. */
export function planChainStart(
  carnet: Carnet,
  session: string,
  input: {
    kind?: string | undefined;
    then?: readonly ChainStep[] | undefined;
    task?: string | undefined;
    mission?: string | undefined;
  } & Partial<Pick<JobSource, 'job' | 'target' | 'attachments' | 'origin'>>,
): ChainStart | undefined {
  if (input.then?.length) {
    const { links, problems } = chainLinks(carnet, { ...input, then: input.then });
    if (!links) throw new RucherError('INVALID_STEP', problems.join('; '));
    const task = input.task?.trim() || input.kind!;
    const steps = chainSteps(carnet, links, task, input.mission);
    const name = chainName(links.map((link) => link.kind));
    return { name, links, index: 0, chain: { steps } };
  }
  return pendingStart(carnet, session, input);
}

/** What a spawned step starts from: the deliverable of the step before, still open. */
export function handedOn(carnet: Carnet, previous: Agent): Attachment[] {
  const attachments: Attachment[] = [];
  const handed = deliverablesOf(previous);
  if (handed.includes('report')) attachments.push({ type: 'for_main', agent: previous.id });
  if (handed.includes('plan')) {
    attachments.push({ type: 'deliverable', agent: previous.id, section: 'plan' });
  }
  if (handed.includes('findings')) {
    const open = carnet.findings
      .list(previous.session, previous.name)
      .filter(isOpen)
      .map((finding) => finding.n);
    if (open.length) attachments.push({ type: 'findings', review: previous.id, n: open });
  }
  return attachments;
}
