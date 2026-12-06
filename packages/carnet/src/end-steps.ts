import {
  type Deliverable,
  DELIVERABLES,
  GESTURE_DELIVERABLE,
  type KindDefinition,
  type KindFields,
  parseThen,
  type SupervisorGesture,
  type ThenPrimitive,
} from '@rucher/protocol';
import { type Agent, agentAccess } from './agents.ts';
import { CarnetError } from './errors.ts';
import { kindDefOf, type KindRegistry } from './kind-registry.ts';
import type { AgentStatus } from './status/model.ts';

// Several deliverables are handled in this order: questions → plan → report → findings → worktree.
const GESTURE_ORDER: readonly SupervisorGesture[] = ['question', 'plan', 'read', 'triage', 'apply'];

// The word Waiting on you shows; its rank lives with the status view.
export const GESTURE_WORDS: Readonly<Record<SupervisorGesture, string>> = {
  question: 'validate',
  plan: 'validate',
  read: 'inject',
  triage: 'triage',
  apply: 'apply',
};

type EndAgent = Pick<Agent, 'name' | 'kindDef' | 'produced'>;

function isFixed(kindDef: KindDefinition): kindDef is KindDefinition & { produces: Deliverable[] } {
  return Array.isArray(kindDef.produces);
}

/** What the agent hands in: its kind's fixed list, else what it declared at agent_done. */
export function deliverablesOf(agent: EndAgent): readonly Deliverable[] {
  const kindDef = kindDefOf(agent);
  return isFixed(kindDef) ? kindDef.produces : (agent.produced ?? []);
}

/** The supervisor's gestures, from the kind or from the declared deliverable. */
export function gesturesOf(agent: EndAgent): readonly SupervisorGesture[] {
  const kindDef = kindDefOf(agent);
  if (kindDef.supervisor) return kindDef.supervisor;
  const produced = deliverablesOf(agent);
  return GESTURE_ORDER.filter((gesture) => produced.includes(GESTURE_DELIVERABLE[gesture]));
}

/** The gesture the agent waits for once its questions are answered. */
export function mainGesture(agent: EndAgent): SupervisorGesture | undefined {
  return gesturesOf(agent).find((gesture) => gesture !== 'question');
}

export function statusAfterAnswers(agent: EndAgent): 'apply' | 'review' {
  return mainGesture(agent) === 'apply' ? 'apply' : 'review';
}

export function statusWhenDone(agent: EndAgent, hasQuestions: boolean): AgentStatus {
  return hasQuestions ? 'answer' : statusAfterAnswers(agent);
}

export function actionWord(agent: EndAgent & Pick<Agent, 'status'>): string {
  const { status } = agent;
  if (status === 'answer') return gesturesOf(agent).includes('question') ? 'validate' : 'answer';
  const gesture = mainGesture(agent);
  if (status === 'review' && gesture && gesture !== 'apply') return GESTURE_WORDS[gesture];
  return status === 'discussing' ? 'discuss' : status;
}

/** The word of the gesture the agent ends on, whatever its status. */
export function gestureWord(agent: EndAgent): string {
  const gesture = mainGesture(agent) ?? gesturesOf(agent)[0];
  return gesture ? GESTURE_WORDS[gesture] : 'read';
}

export function mayProduce(agent: EndAgent, deliverable: Deliverable): boolean {
  const { produces } = kindDefOf(agent);
  if (Array.isArray(produces)) return produces.includes(deliverable);
  return produces.declared === 'all' || produces.declared.includes(deliverable);
}

/**
 * What a declared kind keeps from agent_done: the list given (else its findings, else a report),
 * plus its questions when it may declare them; each checked against the kind and the agent's access.
 * A fixed kind keeps nothing: its deliverable is its kind's.
 */
export function checkProduced(
  agent: EndAgent & Pick<Agent, 'worktree'>,
  produced: readonly Deliverable[] | undefined,
  items: { questions: boolean; findings: boolean },
): Deliverable[] | undefined {
  const kindDef = kindDefOf(agent);
  const fixed = isFixed(kindDef);
  const fallback = items.findings ? (['findings'] as const) : (['report'] as const);
  const given = fixed ? (produced ?? []) : produced?.length ? produced : fallback;
  const wanted = [
    ...new Set([
      ...given,
      ...(items.findings ? (['findings'] as const) : []),
      ...(items.questions && !fixed && mayProduce(agent, 'questions')
        ? (['questions'] as const)
        : []),
    ]),
  ];
  const refused = wanted.filter((deliverable) => !mayProduce(agent, deliverable));
  if (refused.length) {
    const allowed = isFixed(kindDef) ? kindDef.produces.join(', ') : 'its declared list';
    throw new CarnetError(
      'INVALID_DELIVERABLE',
      `${agent.name} (${kindDef.name}) hands in ${allowed}, not ${refused.join(', ')}`,
    );
  }
  if (fixed) return undefined;
  if (wanted.includes('worktree') && agentAccess(agent) !== 'worktree') {
    throw new CarnetError(
      'INVALID_DELIVERABLE',
      `${agent.name} has no worktree to hand in: it runs read-only`,
    );
  }
  return DELIVERABLES.filter((deliverable) => wanted.includes(deliverable));
}

function rank(deliverables: readonly Deliverable[]): number {
  return Math.max(-1, ...deliverables.map((deliverable) => DELIVERABLES.indexOf(deliverable)));
}

function fixedProduces(fields: KindFields): readonly Deliverable[] | undefined {
  return Array.isArray(fields.produces) ? fields.produces : undefined;
}

/**
 * The follow-ups of a kind with no then of its own: a report or findings is injected, each kind
 * that takes the deliverable further is promoted to, a kind that works on a target is spawned on a
 * worktree, and findings go to any kind that starts on its own.
 */
function compatibleThen(
  self: string,
  produced: readonly Deliverable[],
  kinds: KindRegistry,
): string[] {
  const others = [...kinds.resolved.values()].filter(
    (kind) => kind.name !== self && fixedProduces(kind.value) !== undefined,
  );
  const ownRank = rank(produced);
  const then: string[] = [];
  // A plan is read at its validation, not injected.
  if (produced.includes('report') || produced.includes('findings')) then.push('inject');
  if (produced.includes('worktree')) then.push('apply');
  for (const kind of others) {
    if (kind.value.target !== 'required' && rank(fixedProduces(kind.value)!) > ownRank) {
      then.push(`promote ${kind.name}`);
    }
  }
  for (const kind of others) {
    const onTarget = kind.value.target === 'required';
    if (onTarget ? produced.includes('worktree') : produced.includes('findings')) {
      then.push(`spawn ${kind.name}`);
    }
  }
  then.push('none');
  return then;
}

/** The kind's then, or what fits the declared deliverable. */
export function thenOf(agent: EndAgent, kinds: KindRegistry): string[] {
  const kindDef = kindDefOf(agent);
  return kindDef.then ?? compatibleThen(kindDef.name, deliverablesOf(agent), kinds);
}

export interface ThenContext {
  kinds: KindRegistry;
  // The primitives the session's host can run.
  host: readonly ThenPrimitive[];
  // A target that can still take sent work back.
  canResumeSource: boolean;
  planSteps: number;
  // A workflow run's steps, put first in this order, and the one its agent already took.
  first?: readonly string[] | undefined;
  drop?: string | undefined;
}

/** The then steps that still apply, in the kind's order. */
export function applicableThen(
  agent: EndAgent & Pick<Agent, 'worktree' | 'status'>,
  context: ThenContext,
): string[] {
  const first = context.first ?? [];
  const own = thenOf(agent, context.kinds).filter(
    (text) => text !== context.drop && !first.includes(text),
  );
  return [...first, ...own].filter((text) => {
    const step = parseThen(text);
    if (!step || !context.host.includes(step.primitive)) return false;
    switch (step.primitive) {
      case 'apply':
        return agent.worktree !== null && agent.status !== 'test' && agent.status !== 'closed';
      case 'resume source':
        return context.canResumeSource;
      case 'waves':
        return deliverablesOf(agent).includes('plan') && context.planSteps >= 2;
      case 'promote':
      case 'spawn':
        return context.kinds.resolved.has(step.kind!);
      default:
        return true;
    }
  });
}

/** The agent's recommendation when it still applies, else the first applicable step. */
export function recommendedStep(
  agent: Pick<Agent, 'recommendedThen'>,
  applicable: readonly string[],
): string | undefined {
  const wanted = agent.recommendedThen?.then;
  return wanted && applicable.includes(wanted) ? wanted : applicable[0];
}

// A finding's route, as review_decide records it: the per-item form of a then step.
export const SEND_BACK = 'send back';
export const IN_MAIN = 'in main';

export function routeOf(text: string): string | undefined {
  const step = parseThen(text);
  if (step?.primitive === 'resume source') return SEND_BACK;
  if (step?.primitive === 'inject') return IN_MAIN;
  if (step?.primitive === 'spawn') return step.kind;
  return undefined;
}

/** Every route the kind allows, before applicability. */
export function routesOf(agent: EndAgent, kinds: KindRegistry): string[] {
  return thenOf(agent, kinds).flatMap((text) => routeOf(text) ?? []);
}

export function spawnKindsOf(agent: EndAgent, kinds: KindRegistry): string[] {
  return thenOf(agent, kinds).flatMap((text) => {
    const step = parseThen(text);
    return step?.primitive === 'spawn' ? [step.kind!] : [];
  });
}
