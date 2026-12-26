import {
  DEFAULT_DELIVER,
  type Deliver,
  type Deliverable,
  DELIVERABLES,
  GESTURE_DELIVERABLE,
  type KindCatalog,
  type KindDefinition,
  kindDefOf,
  type KindFields,
  parseThen,
  RucherError,
  type SupervisorGesture,
  type ThenPrimitive,
} from '@rucher/protocol';
import { type Agent, agentAccess } from './agents.ts';
import type { AgentStatus } from './status/model.ts';

// Several deliverables are handled in this order: questions → plan → report → findings → changes.
const GESTURE_ORDER: readonly SupervisorGesture[] = ['question', 'plan', 'read', 'triage', 'apply'];

// The word Waiting on the user shows; its rank lives with the status view.
export const GESTURE_WORDS: Readonly<Record<SupervisorGesture, string>> = {
  question: 'validate',
  plan: 'validate',
  read: 'inject',
  triage: 'triage',
  apply: 'apply',
};

export type EndAgent = Pick<Agent, 'name' | 'kindDef' | 'produced'> &
  Partial<
    Pick<
      Agent,
      | 'role'
      | 'nothingToApply'
      | 'answered'
      | 'answerDiffers'
      | 'committed'
      | 'status'
      | 'openFindings'
    >
  >;
type DeliverAgent = Pick<Agent, 'name' | 'kindDef' | 'isolatedSpace'>;

/** How far the agent's changes go; snapshots older than deliver read as apply on main. */
export function deliverOf(agent: DeliverAgent): Deliver | undefined {
  if (agent.isolatedSpace === null) return undefined;
  return kindDefOf(agent).deliver ?? DEFAULT_DELIVER;
}

/** Its changes are never applied: kept as is, or delivered on its own branch. */
export function skipsApply(agent: DeliverAgent): boolean {
  const deliver = deliverOf(agent);
  return deliver !== undefined && (deliver.level === 'isolated' || deliver.target === 'own');
}

function deliverWord(agent: DeliverAgent, committed: boolean): string | undefined {
  const deliver = deliverOf(agent);
  if (deliver?.level === 'isolated') return 'keep';
  if (deliver?.target !== 'own') return undefined;
  return committed && deliver.level === 'pr' ? 'pr' : 'commit';
}

function isFixed(kindDef: KindDefinition): kindDef is KindDefinition & { produces: Deliverable[] } {
  return Array.isArray(kindDef.produces);
}

/** What the agent hands in: its kind's fixed list, else what it declared at agent_done. */
export function deliverablesOf(agent: EndAgent): readonly Deliverable[] {
  if (agent.role === 'orchestrator') return [];
  const kindDef = kindDefOf(agent);
  return isFixed(kindDef) ? kindDef.produces : (agent.produced ?? []);
}

/** The supervisor's gestures, from the kind or from the declared deliverable. */
export function gesturesOf(agent: EndAgent): readonly SupervisorGesture[] {
  if (agent.role === 'orchestrator') return [];
  const produced = deliverablesOf(agent);
  const gestures =
    kindDefOf(agent).supervisor ??
    GESTURE_ORDER.filter((gesture) => produced.includes(GESTURE_DELIVERABLE[gesture]));
  // A verification that found nothing to decide goes straight to its changes.
  const decided = isVerify(agent) && agent.openFindings === false;
  return gestures.filter(
    (gesture) =>
      !(gesture === 'apply' && agent.nothingToApply) && !(gesture === 'triage' && decided),
  );
}

export function isVerify(agent: EndAgent): boolean {
  return agent.role !== 'orchestrator' && kindDefOf(agent).root === 'verify';
}

/** The gesture the agent waits for once its questions are answered. */
export function mainGesture(agent: EndAgent): SupervisorGesture | undefined {
  return gesturesOf(agent).find((gesture) => gesture !== 'question');
}

/** Applying was all that was left to do with it, and there is nothing to apply. */
export function onlyCloses(agent: EndAgent): boolean {
  return agent.nothingToApply === true && mainGesture(agent) === undefined;
}

/** Its changes do not follow the answers: it changed, and one is not what was recommended. */
export function outdatedByAnswers(agent: EndAgent): boolean {
  if (agent.role === 'orchestrator') return false;
  const kindDef = kindDefOf(agent);
  return (
    agent.answered === true &&
    agent.answerDiffers === true &&
    agent.nothingToApply !== true &&
    agent.committed !== true &&
    agent.status !== 'running' &&
    agent.status !== 'test' &&
    (kindDef.root ?? kindDef.name) === 'implement' &&
    mainGesture(agent) === 'apply'
  );
}

/** Its answers go to it before anything else: it changed nothing yet, or not what they ask. */
export function resumesWithAnswers(agent: EndAgent): boolean {
  return (agent.nothingToApply === true && agent.answered === true) || outdatedByAnswers(agent);
}

/** Work kept isolated is read, not applied: the agent waits under review. */
export function statusAfterAnswers(
  agent: EndAgent & Pick<Agent, 'isolatedSpace'>,
): 'apply' | 'review' {
  if (mainGesture(agent) !== 'apply') return 'review';
  return deliverOf(agent)?.level === 'isolated' ? 'review' : 'apply';
}

export function statusWhenDone(
  agent: EndAgent & Pick<Agent, 'isolatedSpace'>,
  hasQuestions: boolean,
): AgentStatus {
  return hasQuestions ? 'answer' : statusAfterAnswers(agent);
}

/** `committed`: a committed event exists, so an agent delivering a PR waits for its push. */
export function actionWord(
  agent: EndAgent & Pick<Agent, 'status' | 'isolatedSpace'>,
  committed = false,
): string {
  const { status } = agent;
  if (status === 'blocked') return 'unblock';
  if (status === 'answer') return gesturesOf(agent).includes('question') ? 'validate' : 'answer';
  const gesture = mainGesture(agent);
  if ((status === 'apply' || status === 'review') && outdatedByAnswers(agent)) return 'resume';
  if (gesture === 'apply' && (status === 'apply' || status === 'review')) {
    const word = deliverWord(agent, committed);
    if (word) return word;
  }
  if (status === 'review' && resumesWithAnswers(agent)) return 'resume';
  if (status === 'review' && onlyCloses(agent)) return 'close';
  if (status === 'review' && gesture && gesture !== 'apply') return GESTURE_WORDS[gesture];
  return status === 'discussing' ? 'discuss' : status;
}

/** The word of the gesture the agent ends on, whatever its status. */
export function gestureWord(agent: EndAgent & Pick<Agent, 'isolatedSpace'>): string {
  if (resumesWithAnswers(agent)) return 'resume';
  if (onlyCloses(agent)) return 'close';
  const gesture = mainGesture(agent) ?? gesturesOf(agent)[0];
  if (gesture === 'apply') return deliverWord(agent, false) ?? GESTURE_WORDS.apply;
  return gesture ? GESTURE_WORDS[gesture] : 'read';
}

export function mayProduce(agent: EndAgent, deliverable: Deliverable): boolean {
  if (agent.role === 'orchestrator') return false;
  const { produces } = kindDefOf(agent);
  if (Array.isArray(produces)) return produces.includes(deliverable);
  return produces.declared === 'all' || produces.declared.includes(deliverable);
}

/**
 * What a declared kind keeps from agent_done: the list given (else its findings, else a report),
 * plus a questions list when one was handed in; each checked against the kind and the agent's access.
 * A fixed kind keeps nothing: its deliverable is its kind's.
 */
export function checkProduced(
  agent: EndAgent & Pick<Agent, 'isolatedSpace'>,
  produced: readonly Deliverable[] | undefined,
  items: { questions: boolean; findings: boolean },
): Deliverable[] | undefined {
  if (agent.role === 'orchestrator') {
    if (!produced?.length && !items.findings) return undefined;
    throw new RucherError(
      'INVALID_DELIVERABLE',
      `${agent.name} leads a job: it hands in no deliverable`,
    );
  }
  const kindDef = kindDefOf(agent);
  const fixed = isFixed(kindDef);
  const fallback = items.findings ? (['findings'] as const) : (['report'] as const);
  const given = fixed ? (produced ?? []) : produced?.length ? produced : fallback;
  const wanted = [
    ...new Set([
      ...given,
      ...(items.findings ? (['findings'] as const) : []),
      ...(items.questions ? (['questions'] as const) : []),
    ]),
  ];
  const refused = wanted.filter((deliverable) => !mayProduce(agent, deliverable));
  if (refused.length) {
    const allowed = isFixed(kindDef) ? kindDef.produces.join(', ') : 'its declared list';
    throw new RucherError(
      'INVALID_DELIVERABLE',
      `${agent.name} (${kindDef.name}) hands in ${allowed}, not ${refused.join(', ')}`,
    );
  }
  if (fixed) return undefined;
  if (wanted.includes('changes') && agentAccess(agent) !== 'isolated') {
    throw new RucherError(
      'INVALID_DELIVERABLE',
      `${agent.name} has no changes to hand in: it runs read-only`,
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
 * that takes the deliverable further is promoted to, a kind that works on a target is spawned on
 * changes, and findings go to any kind that starts on its own.
 */
function compatibleThen(
  self: string,
  produced: readonly Deliverable[],
  kinds: KindCatalog,
): string[] {
  if (produced.length === 0) return ['none'];
  const others = [...kinds.resolved.values()].filter(
    (kind) => kind.name !== self && fixedProduces(kind.value) !== undefined,
  );
  const ownRank = rank(produced);
  const then: string[] = [];
  // A plan is read at its validation, not injected.
  if (produced.includes('report') || produced.includes('findings')) then.push('inject');
  if (produced.includes('changes')) then.push('apply');
  for (const kind of others) {
    if (kind.value.target !== 'required' && rank(fixedProduces(kind.value)!) > ownRank) {
      then.push(`promote ${kind.name}`);
    }
  }
  for (const kind of others) {
    const onTarget = kind.value.target === 'required';
    if (onTarget ? produced.includes('changes') : produced.includes('findings')) {
      then.push(`spawn ${kind.name}`);
    }
  }
  then.push('none');
  return then;
}

/** The kind's then, or what fits the declared deliverable. */
export function thenOf(agent: EndAgent, kinds: KindCatalog): string[] {
  if (agent.role === 'orchestrator') return [];
  const kindDef = kindDefOf(agent);
  return kindDef.then ?? compatibleThen(kindDef.name, deliverablesOf(agent), kinds);
}

export interface ThenContext {
  kinds: KindCatalog;
  // The primitives the session's interface can run.
  primitives: readonly ThenPrimitive[];
  // A target that can still take sent work back.
  canResumeSource: boolean;
  planSteps: number;
  // The steps of its plan's block.
  blockSteps: number;
  // Its plan holds steps that are not approved yet.
  approvable: boolean;
  // A workflow run's steps, put first in this order, and the one its agent already took.
  first?: readonly string[] | undefined;
  drop?: string | undefined;
}

/** The then steps that still apply, in the kind's order; none first when it only closes. */
export function applicableThen(
  agent: EndAgent & Pick<Agent, 'isolatedSpace' | 'status'>,
  context: ThenContext,
): string[] {
  const first = context.first ?? [];
  const own = thenOf(agent, context.kinds).filter(
    (text) => text !== context.drop && !first.includes(text),
  );
  const steps = [...first, ...own];
  const ordered = onlyCloses(agent) ? ['none', ...steps.filter((text) => text !== 'none')] : steps;
  return ordered.filter((text) => {
    const step = parseThen(text);
    if (!step || !context.primitives.includes(step.primitive)) return false;
    switch (step.primitive) {
      case 'apply':
        return (
          agent.isolatedSpace !== null &&
          !agent.nothingToApply &&
          !skipsApply(agent) &&
          agent.status !== 'test' &&
          agent.status !== 'closed'
        );
      case 'resume source':
        return context.canResumeSource;
      case 'waves':
        return deliverablesOf(agent).includes('plan') && context.approvable;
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

// A finding's route, as review_decide records it: the per-item form of a then step. A promote
// route keeps the finding for the agent itself, fixed once it is promoted.
export const SEND_BACK = 'send back';
export const IN_MAIN = 'in main';

export function routeOf(text: string): string | undefined {
  const step = parseThen(text);
  if (step?.primitive === 'resume source') return SEND_BACK;
  if (step?.primitive === 'inject') return IN_MAIN;
  if (step?.primitive === 'spawn') return step.kind;
  if (step?.primitive === 'promote') return text;
  return undefined;
}

/** Every route the kind allows, before applicability. */
export function routesOf(agent: EndAgent, kinds: KindCatalog): string[] {
  return thenOf(agent, kinds).flatMap((text) => routeOf(text) ?? []);
}

export function spawnKindsOf(agent: EndAgent, kinds: KindCatalog): string[] {
  return thenOf(agent, kinds).flatMap((text) => {
    const step = parseThen(text);
    return step?.primitive === 'spawn' ? [step.kind!] : [];
  });
}
