import { type Deliver, parseThen } from '@rucher/protocol';
import {
  type Agent,
  type Discussion,
  gesturesOf,
  onlyCloses,
  outdatedByAnswers,
  recommendedStep,
  resumesWithAnswers,
} from '@rucher/carnet';
import { discussionLabel } from './items.ts';
import { WHOLE_PLAN_LABEL, wholePlanConfirm } from './next-options.ts';
import { NEXT_ACTIONS } from '@rucher/config';
import { type RunStep, runTitle, runThen } from './run-step.ts';

const ACTION_FILE: Readonly<Record<string, string>> = { 'resume source': 'resume-source' };

// A server session's main has the server run its agents: a part's server wording, when it has one,
// replaces the launch and SendMessage steps of the interactive one.
function part(action: string, name: string, server = false): string | undefined {
  const parts = NEXT_ACTIONS[ACTION_FILE[action] ?? action];
  return (server ? parts?.[`${name}_server`] : undefined) ?? parts?.[name];
}

export interface FillValues {
  kind?: string | undefined;
  target?: string | null | undefined;
  run?: number | undefined;
  agent?: string | undefined;
  round?: number | undefined;
  rounds?: number | undefined;
  worktree?: string | undefined;
  branch?: string | undefined;
  base?: string | undefined;
}

export function fill(text: string, values: FillValues): string {
  const kind = values.kind ?? '';
  return text
    .replaceAll('{{kind}}', kind)
    .replaceAll('{{Kind}}', kind.charAt(0).toUpperCase() + kind.slice(1))
    .replaceAll('{{target}}', values.target ?? 'its target')
    .replaceAll('{{run}}', String(values.run ?? ''))
    .replaceAll('{{agent}}', values.agent ?? '')
    .replaceAll('{{round}}', String(values.round ?? ''))
    .replaceAll('{{rounds}}', String(values.rounds ?? ''))
    .replaceAll('{{worktree}}', values.worktree ?? '')
    .replaceAll('{{branch}}', values.branch ?? '<its branch>')
    .replaceAll('{{base}}', values.base ?? '<the base branch>');
}

// A kind that works in a worktree by default gets one before it starts.
function worktreeHint(
  isolatedKinds: readonly string[],
  kind: string | undefined,
  server: boolean,
): string {
  return kind && isolatedKinds.includes(kind) ? (part('step', 'worktree', server) ?? '') : '';
}

function stepText(
  text: string,
  name: string,
  agent: Agent,
  server: boolean,
  values: FillValues = {},
): string | undefined {
  const step = parseThen(text);
  const found = step && part(step.primitive, name, server);
  return found && fill(found, { kind: step.kind, target: agent.target, ...values });
}

/** A job step's own wording of a then step, else its usual option. */
export function chainStepText(
  text: string,
  agent: Agent,
  run: number,
  isolatedKinds: readonly string[],
  server = false,
  extra: FillValues = {},
): string | undefined {
  const kind = parseThen(text)?.kind;
  const values = { run, worktree: worktreeHint(isolatedKinds, kind, server), ...extra };
  return (
    stepText(text, 'job', agent, server, values) ?? stepText(text, 'option', agent, server, values)
  );
}

const RECOMMENDED = ' (Recommended)';
const QUESTION_OPTIONS = 4;

function recommend(option: string): string {
  return option.replace(/:\*\*|,\*\*/, (end) => `${RECOMMENDED}${end}`);
}

function loopBackLine(
  agentName: string,
  round: number | undefined,
  rounds: number | undefined,
  server: boolean,
): string | undefined {
  const text = part('step', 'back', server);
  return text && fill(text, { agent: agentName, round, rounds });
}

/** The then step an agent's options lead with: its chain's step, else its recommendation. */
export function leadingThen(
  agent: Agent,
  applicable: readonly string[],
  step: RunStep | undefined,
): { chainStep?: string | undefined; recommended?: string | undefined } {
  const back = step?.backTo;
  const runStep = step?.current
    ? runThen(step).first?.find((text) => applicable.includes(text))
    : undefined;
  // A looping chain refuses a spawn into it until Back is taken.
  const chainStep =
    back && runStep && parseThen(runStep)?.primitive === 'spawn' ? undefined : runStep;
  const closes = onlyCloses(agent) ? 'none' : undefined;
  const recommended =
    back !== undefined ? undefined : (closes ?? chainStep ?? recommendedStep(agent, applicable));
  return { chainStep, recommended };
}

export function orderedThen(applicable: readonly string[], leading: string | undefined): string[] {
  return leading ? [leading, ...applicable.filter((text) => text !== leading)] : [...applicable];
}

// How a plan of several steps gets an agent each.
function approvalLine(agent: string, approval: Approval): string {
  if ('steps' in approval) {
    const text = part('plan', 'approve', true) ?? '';
    return recommend(text.replace('{{steps}}', String(approval.steps)));
  }
  const { message } = approval;
  const text = fill(part('plan', message ? 'split' : 'unsplit', true) ?? '', { agent });
  if (!message) return text;
  // A function, so that a `$` in the message is kept.
  return recommend(text.replace('{{message}}', () => message.replaceAll('\n', '\n  ')));
}

// Its steps left to approve, else the message that has them written; none for an agent gone for good.
export type Approval = { steps: number } | { message?: string | undefined };

/**
 * The options of an agent's then, its recommended step first, then every agent's own. In a
 * job's chain, the chain's step leads and the other then steps follow as alternatives.
 */
function optionsBlock(
  input: NextStepsInput,
  applicable: readonly string[],
  step: RunStep | undefined,
  // An option of the agent's own gesture, recommended ahead of its then steps. When the work is
  // outdated, the step it would have led with stays right below, `instead` ahead of that one.
  own?: { option: string; steps: string; outdated?: boolean; instead?: string | undefined },
): string[] {
  const { agent } = input;
  const server = input.server === true;
  const back = step?.backTo;
  const leading = leadingThen(agent, applicable, step);
  const { chainStep } = leading;
  const { approval } = input;
  // One agent is never what to recommend for several steps.
  const oneForAll = input.wholePlan && leading.recommended === 'promote implement';
  const recommended = own || approval || oneForAll ? undefined : leading.recommended;
  const demoted = own?.outdated && applicable.includes('apply') ? 'apply' : undefined;
  const ordered = orderedThen(applicable, recommended ?? chainStep ?? demoted);
  const lead: string[] = own ? [approval ? own.option : recommend(own.option)] : [];
  const options: string[] = [];
  const steps: string[] = own ? [own.steps] : [];
  if (back && step) {
    const loopStep = step.run.steps[step.index + 1];
    const rounds = step.loop?.rounds ?? (loopStep ? input.nextLoopRounds : undefined);
    const round = step.loop?.used ?? step.run.reviewRounds;
    const line = loopBackLine(back.name, round, rounds, server);
    if (line) lead.push(own || approval ? line : recommend(line));
  }
  // A round of a loop with no findings is counted by the send-back step, not by a plain resume.
  const loop = step?.current ? step.loop : undefined;
  const loopValues = loop && { agent: agent.name, round: loop.used + 1, rounds: loop.rounds };
  for (const text of ordered) {
    const sendsBack = loop?.findings === false && parseThen(text)?.primitive === 'resume source';
    let option =
      text === chainStep || sendsBack
        ? chainStepText(text, agent, step!.run.id, input.isolatedKinds, server, loopValues)
        : stepText(text, 'option', agent, server);
    if (!option) continue;
    if (input.wholePlan && text === 'promote implement') {
      option = option.replace('**Implement next', `**${WHOLE_PLAN_LABEL}`);
      if (input.blockSteps) {
        option += ` ${wholePlanConfirm(input.blockSteps)} Ask the human to confirm that first.`;
      }
    }
    if (text === recommended) lead.push(recommend(option));
    else options.push(option);
    const extra = stepText(text, 'steps', agent, server);
    if (extra) steps.push(extra);
  }
  if (approval) lead.unshift(approvalLine(agent.name, approval));
  if (own?.instead) options.splice(chainStep ? 1 : 0, 0, own.instead);
  const closeRecommended =
    recommended !== undefined && parseThen(recommended)?.primitive === 'none';
  const close = part('close', 'option', server);
  // One step can offer several options, like inject and inject and summarize.
  const [head, ...rest] = [...lead, ...options].flatMap((option) => option.split(/\n(?=- )/));
  // Back leads a resumed loop step, the chain's own step right after it. Behind an option of the
  // agent's own, what it displaced comes right after.
  const runHead = (back && (chainStep || own)) || own?.outdated ? rest.shift() : undefined;
  const first = [
    closeRecommended && close ? recommend(close) : '',
    head ?? '',
    runHead ?? '',
    closeRecommended ? '' : (close ?? ''),
    part('later', 'option', server) ?? '',
  ].filter(Boolean);
  if (rest.length && first.length >= QUESTION_OPTIONS) {
    rest.unshift(...first.splice(QUESTION_OPTIONS - 1));
  }
  const offChain = chainStep !== undefined && !back;
  const after = part('later', 'after', server) ?? '';
  rest.push(...(input.running ?? []).map((agent) => fill(after, { agent })));
  const modify = part('modify', 'option', server) ?? '';
  return [...optionPages(first, rest, offChain, server), modify, ...steps].filter(Boolean);
}

/**
 * AskUserQuestion holds four options: the rest goes behind More options, a page at a time. In a
 * job's chain, every option but the chain's step goes behind it, under the off-the-chain warning.
 */
function optionPages(
  first: string[],
  rest: string[],
  offChain: boolean,
  server: boolean,
): string[] {
  const more = part('more', 'option', server) ?? '';
  const pages: string[] = [];
  let page = first;
  let left = rest;
  let header: string | undefined;
  for (;;) {
    const room = offChain && !pages.length ? 0 : QUESTION_OPTIONS - page.length;
    const fits = left.length <= room;
    const take = fits ? left.length : Math.max(room - 1, 0);
    const shown = left.slice(0, take);
    left = left.slice(take);
    pages.push([header, ...page, ...shown, ...(fits ? [] : [more])].filter(Boolean).join('\n'));
    if (fits) return pages;
    header =
      pages.length === 1 && offChain
        ? part('step', 'alternatives', server)
        : part('more', 'page', server);
    page = [];
  }
}

/** What the next steps of a waiting agent depend on, gathered from Carnet. */
export interface NextStepsInput {
  agent: Agent;
  // It hands in a spec index, which is accepted rather than followed up.
  spec?: { notes: readonly string[] } | undefined;
  // Its plan has several steps.
  wholePlan?: boolean | undefined;
  // The number of steps of its plan's block.
  blockSteps?: number | undefined;
  // Set in a server session for a plan that several agents can take.
  approval?: Approval | undefined;
  step?: RunStep | undefined;
  // Its open discussions.
  discussions: readonly Discussion[];
  // A loop step's agent waits while the one it sent work back to is open.
  blockedOnOpen: boolean;
  // The open review, or the loop agent, of this agent: its gesture comes first.
  awaitingReview?: string | undefined;
  // The kind of that agent when it hands in no findings.
  awaitingKind?: string | undefined;
  openQuestions: number;
  // Findings to decide this round.
  toDecide: number;
  // Its then steps that apply now; once the loop's agent is closed, those of the resumed step.
  applicable: readonly string[];
  resumedApplicable?: readonly string[] | undefined;
  // The rounds of the loop step after this one.
  nextLoopRounds?: number | undefined;
  // It kept findings to fix once promoted to this kind.
  promoteTo?: string | undefined;
  isolatedKinds: readonly string[];
  // The other agents at work: a Later can wait on each.
  running?: readonly string[] | undefined;
  delivery?: Delivery | undefined;
  // In a job that delivers to a branch: its name, and the folder this agent's work goes into.
  destination?: { name: string; folder: string } | undefined;
  // The one the main asks with; absent when its harness has none to name.
  questionTool?: string | undefined;
  // The server runs the agents: no launch call and no SendMessage for the main to make.
  server?: boolean | undefined;
}

/** Where an isolated agent's deliver stands, for its apply gesture. */
export interface Delivery {
  deliver: Deliver;
  committed: boolean;
  pushed: boolean;
  worktree?: string | undefined;
  branch?: string | undefined;
  base?: string | undefined;
  // Why its branch must not be pushed.
  problem?: string | undefined;
}

function shellWord(value: string | undefined): string | undefined {
  return value === undefined ? undefined : `'${value.replaceAll("'", `'\\''`)}'`;
}

// The parts are shell commands: every value goes in as one quoted word.
function deliveryPart(name: string, agent: Agent, delivery: Delivery): string {
  return fill(part('deliver', name) ?? '', {
    agent: shellWord(agent.name),
    worktree: shellWord(delivery.worktree),
    branch: shellWord(delivery.branch),
    base: shellWord(delivery.base),
  });
}

function refusal(delivery: Delivery, what: string): string | undefined {
  return delivery.problem && `Do not ${what}: ${delivery.problem}. Tell the human.`;
}

function pullRequestPart(agent: Agent, delivery: Delivery): string {
  return (
    refusal(delivery, 'push') ?? deliveryPart(delivery.pushed ? 'pr' : 'push', agent, delivery)
  );
}

function triageParts(input: NextStepsInput): string[] {
  const server = input.server === true;
  const routes = input.applicable
    .map((text) => stepText(text, 'route', input.agent, server))
    .filter((text): text is string => Boolean(text));
  const parts =
    input.toDecide > 0 ? ['triage', 'decide', 'route', 'after'] : ['triage', 'route', 'after'];
  return parts.map((name) =>
    (part('triage', name, server) ?? '').replace('{{routes}}', routes.join('\n')),
  );
}

/** A reviewer that kept findings to fix itself waits for its promotion. */
export function promotingText(agent: Agent, kind: string, server = false): string {
  return fill(part('triage', 'promote', server) ?? '', {
    agent: agent.name,
    kind,
    target: agent.target,
  });
}

function commitsOnOwnBranch(delivery: Delivery): boolean {
  return delivery.deliver.target === 'own' && delivery.deliver.level !== 'isolated';
}

function askText(
  gesture: string,
  agent: Agent,
  { delivery, questionTool, server }: NextStepsInput,
): string {
  if (gesture === 'apply' && delivery && commitsOnOwnBranch(delivery)) {
    const refused = refusal(delivery, 'commit or push');
    return refused
      ? `${refused} Then ask${questionTool ? ` with \`${questionTool}\`` : ''}:`
      : deliveryPart('commit', agent, delivery);
  }
  if (gesture === 'apply' && delivery?.deliver.level === 'isolated') {
    return deliveryPart('keep', agent, delivery);
  }
  return part(gesture, 'ask', server) ?? '';
}

// The action files say the main repo, which such work never touches.
function inDestination(
  text: string | undefined,
  destination: NextStepsInput['destination'],
): string | undefined {
  if (!text || !destination) return text;
  const { name, folder } = destination;
  const told = `This job delivers to branch ${name}: apply, test and commit in ${folder}, never in the main repo.`;
  // A function, so that a `$` in the path is kept.
  return `${told}\n\n${text.replaceAll('the main repo', () => folder)}`;
}

// Only what fits the agent's state, so the main never loads every procedure to handle one agent.
export function nextStepsText(input: NextStepsInput): string | undefined {
  const text = inDestination(stepsText(input), input.destination);
  const { questionTool } = input;
  if (!questionTool) return text;
  // The action files name Claude Code's tool.
  return text?.replaceAll('`AskUserQuestion`', `\`${questionTool}\``);
}

function stepsText(input: NextStepsInput): string | undefined {
  const { agent, step } = input;
  const server = input.server === true;
  if (agent.status === 'closed' || agent.status === 'running') return undefined;
  if (agent.status === 'blocked') {
    return part('blocked', 'blocked', server)?.replaceAll(
      '{{cause}}',
      agent.blockedCause ?? 'no cause',
    );
  }
  if (input.awaitingReview) {
    const first = input.awaitingKind
      ? `its ${input.awaitingKind} ${input.awaitingReview}: handle that first`
      : `its review ${input.awaitingReview}: triage that first`;
    return `Waiting on ${first}, then this agent comes back with its own next steps. Nothing to do here until then.`;
  }
  if (input.spec) {
    const { notes } = input.spec;
    const loses = notes.length
      ? part('spec', 'loses', server)?.replaceAll('{{items}}', () => notes.join('\n'))
      : undefined;
    const ask = fill(part('spec', 'ask', server) ?? '', { agent: agent.name });
    return [loses, ask].filter(Boolean).join('\n\n');
  }
  const parts: string[] = [];
  const discussed = input.discussions.map(discussionLabel);
  if (discussed.length) {
    parts.push(
      (part('discuss', 'discuss', server) ?? '').replaceAll('{{items}}', discussed.join(', ')),
    );
  }
  if (step?.current && step.loop && agent.blockedOn) {
    if (input.blockedOnOpen) {
      const waiting = fill(part('step', 'waiting', server) ?? '', {
        agent: agent.blockedOn,
        round: step.loop.used,
        rounds: step.loop.rounds,
      });
      return [...parts, waiting].join('\n\n');
    }
    const resumed = { ...step, backTo: agent };
    parts.push(part('step', 'ask', server) ?? '');
    parts.push(...optionsBlock(input, input.resumedApplicable ?? [], resumed));
    const text = parts.filter(Boolean).join('\n\n');
    return text || undefined;
  }
  if (input.openQuestions > 0) parts.push(part('question', 'questions', server) ?? '');
  const gestures = gesturesOf(agent).filter((gesture) => gesture !== 'question');
  const delivery = gestures.includes('apply') ? input.delivery : undefined;
  const deliver = delivery?.deliver;
  if (delivery && deliver?.target === 'own' && delivery.committed) {
    parts.push(pullRequestPart(agent, delivery));
    return parts.filter(Boolean).join('\n\n');
  }
  const deliverOption =
    delivery && commitsOnOwnBranch(delivery) && !delivery.problem
      ? {
          option: part('deliver', 'option') ?? '',
          steps: deliveryPart('steps', agent, delivery),
        }
      : undefined;
  const resume = part('apply', 'resume', server) ?? '';
  const own = outdatedByAnswers(agent)
    ? {
        option: resume,
        steps: deliverOption?.steps ?? '',
        outdated: true,
        instead: deliverOption?.option,
      }
    : resumesWithAnswers(agent)
      ? { option: resume, steps: '' }
      : deliverOption;
  if (agent.nothingToApply) parts.push(part('apply', 'nothing', server) ?? '');
  let asked = false;
  for (const gesture of gestures.length ? gestures : (['read'] as const)) {
    if (gesture === 'triage') {
      parts.push(
        ...(input.promoteTo ? [promotingText(agent, input.promoteTo, server)] : triageParts(input)),
      );
    } else if (gesture === 'apply' && agent.status === 'test') {
      parts.push(part('apply', 'commit', server) ?? '');
    } else if (!asked) {
      // One question covers every other gesture: its options hold their then steps.
      asked = true;
      parts.push(askText(gesture, agent, input));
      parts.push(...optionsBlock(input, input.applicable, step, own));
      if (gesture === 'apply' && deliver?.level === 'commit' && deliver.target !== 'own') {
        parts.push(part('apply', 'now', server) ?? '');
      }
    }
  }
  const text = parts.filter(Boolean).join('\n\n');
  return text || undefined;
}

/** What a chain does once its current agent's triage ended: its next step, or its end. */
export function runAfterCloseText(
  run: RunStep['run'],
  transition: string | undefined,
  agent: Agent,
  isolatedKinds: readonly string[],
  server = false,
): string | undefined {
  if (run.status === 'done') return `${runTitle(run)} done`;
  if (run.status !== 'running' || !transition?.startsWith('spawn ')) return undefined;
  const option = chainStepText(transition, agent, run.id, isolatedKinds, server);
  const next = part('step', 'next', server) ?? '';
  return option && `${fill(next, { run: run.id })}\n${option}`;
}
