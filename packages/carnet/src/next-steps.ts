import { parseThen } from '@rucher/protocol';
import { type Agent, mainTargetRange } from './agents.ts';
import type { Carnet } from './carnet.ts';
import {
  applicableThen,
  deliverablesOf,
  gesturesOf,
  recommendedStep,
  routeOf,
  type ThenContext,
} from './end-steps.ts';
import { discussionLabel } from './discussions.ts';
import { hostById } from './hosts/host.ts';
import { NEXT_ACTIONS } from './prompt/next-actions.ts';
import { extractSection, planSteps, readReport } from './report.ts';
import { loopRounds, loopSpent, type RunStep, runStepOf, runThen } from './workflow-steps.ts';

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
    host: hostById(carnet.sessions.require(session).host).thenPrimitives,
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

const ACTION_FILE: Readonly<Record<string, string>> = { 'resume source': 'resume-source' };

function part(action: string, name: string): string | undefined {
  return NEXT_ACTIONS[ACTION_FILE[action] ?? action]?.[name];
}

export interface FillValues {
  kind?: string | undefined;
  target?: string | null | undefined;
  run?: number | undefined;
  agent?: string | undefined;
  round?: number | undefined;
  rounds?: number | undefined;
  worktree?: string | undefined;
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
    .replaceAll('{{worktree}}', values.worktree ?? '');
}

// A kind that works in a worktree by default gets one before it starts.
function worktreeHint(carnet: Carnet, kind: string | undefined): string {
  const access = kind ? carnet.kinds().resolved.get(kind)?.value.access : undefined;
  return [access].flat()[0] === 'worktree' ? (part('workflow', 'worktree') ?? '') : '';
}

function stepText(
  text: string,
  name: string,
  agent: Agent,
  values: FillValues = {},
): string | undefined {
  const step = parseThen(text);
  const found = step && part(step.primitive, name);
  return found && fill(found, { kind: step.kind, target: agent.target, ...values });
}

/** The workflow's own wording of a then step, else its usual option. */
export function workflowStepText(
  carnet: Carnet,
  text: string,
  agent: Agent,
  run: number,
): string | undefined {
  const kind = parseThen(text)?.kind;
  const values = { run, worktree: worktreeHint(carnet, kind) };
  return stepText(text, 'workflow', agent, values) ?? stepText(text, 'option', agent, values);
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
): string | undefined {
  const text = part('workflow', 'back');
  return text && recommend(fill(text, { agent: agentName, round, rounds }));
}

/**
 * The options of an agent's then, its recommended step first, then every agent's own. In a
 * workflow run, the run's step leads and the other then steps follow as alternatives.
 */
function optionsBlock(
  carnet: Carnet,
  agent: Agent,
  applicable: readonly string[],
  step: RunStep | undefined,
): string[] {
  const back = step?.backTo;
  const runStep = step?.current
    ? runThen(step).first?.find((text) => applicable.includes(text))
    : undefined;
  // A looping run refuses a spawn into it until Back is taken.
  const workflowStep =
    back && runStep && parseThen(runStep)?.primitive === 'spawn' ? undefined : runStep;
  const recommended =
    back !== undefined ? undefined : (workflowStep ?? recommendedStep(agent, applicable));
  const leading = recommended ?? workflowStep;
  const ordered = leading
    ? [leading, ...applicable.filter((text) => text !== leading)]
    : [...applicable];
  const lead: string[] = [];
  const options: string[] = [];
  const steps: string[] = [];
  if (back && step) {
    const loopStep = step.run.workflow.steps[step.index + 1];
    const rounds = step.loop?.rounds ?? (loopStep ? loopRounds(carnet, loopStep) : undefined);
    const round = step.loop?.used ?? step.run.reviewRounds;
    const line = loopBackLine(back.name, round, rounds);
    if (line) lead.push(line);
  }
  for (const text of ordered) {
    const option =
      text === workflowStep
        ? workflowStepText(carnet, text, agent, step!.run.id)
        : stepText(text, 'option', agent);
    if (!option) continue;
    if (text === recommended) lead.push(recommend(option));
    else options.push(option);
    const extra = stepText(text, 'steps', agent);
    if (extra) steps.push(extra);
  }
  const closeRecommended =
    recommended !== undefined && parseThen(recommended)?.primitive === 'none';
  const close = part('close', 'option');
  // One step can offer several options, like inject and inject and summarize.
  const [head, ...rest] = [...lead, ...options].flatMap((option) => option.split(/\n(?=- )/));
  // Back leads a resumed loop step, the run's own step right after it.
  const runHead = back && workflowStep ? rest.shift() : undefined;
  const first = [
    head ?? '',
    runHead ?? '',
    ...(close ? [closeRecommended ? recommend(close) : close] : []),
    part('later', 'option') ?? '',
  ].filter(Boolean);
  if (rest.length && first.length >= QUESTION_OPTIONS) {
    rest.unshift(...first.splice(QUESTION_OPTIONS - 1));
  }
  const offWorkflow = workflowStep !== undefined && !back;
  const modify = part('modify', 'option') ?? '';
  return [...optionPages(first, rest, offWorkflow), modify, ...steps].filter(Boolean);
}

/**
 * AskUserQuestion holds four options: the rest goes behind More options, a page at a time. In a
 * workflow run, every option but the run's step goes behind it, under the off-the-run warning.
 */
function optionPages(first: string[], rest: string[], offWorkflow: boolean): string[] {
  const more = part('more', 'option') ?? '';
  const pages: string[] = [];
  let page = first;
  let left = rest;
  let header: string | undefined;
  for (;;) {
    const room = offWorkflow && !pages.length ? 0 : QUESTION_OPTIONS - page.length;
    const fits = left.length <= room;
    const take = fits ? left.length : Math.max(room - 1, 0);
    const shown = left.slice(0, take);
    left = left.slice(take);
    pages.push([header, ...page, ...shown, ...(fits ? [] : [more])].filter(Boolean).join('\n'));
    if (fits) return pages;
    header =
      pages.length === 1 && offWorkflow ? part('workflow', 'alternatives') : part('more', 'page');
    page = [];
  }
}

function triageParts(carnet: Carnet, session: string, agent: Agent): string[] {
  const toDecide = carnet.findings
    .list(session, agent.name, 'open')
    .filter((finding) => finding.decision !== 'fix' && !finding.deferredThisRound).length;
  const routes = applicableThen(agent, thenContext(carnet, session, agent))
    .map((text) => stepText(text, 'route', agent))
    .filter((text): text is string => Boolean(text));
  const parts =
    toDecide > 0 ? ['triage', 'decide', 'route', 'after'] : ['triage', 'route', 'after'];
  return parts.map((name) => (part('triage', name) ?? '').replace('{{routes}}', routes.join('\n')));
}

// Only what fits the agent's state, so the main never loads every procedure to handle one agent.
export function nextSteps(carnet: Carnet, session: string, agent: Agent): string | undefined {
  if (agent.status === 'closed' || agent.status === 'running') return undefined;
  const step = runStepOf(carnet, agent);
  const parts: string[] = [];
  const discussed = carnet.discussions.openOf(agent.id).map(discussionLabel);
  if (discussed.length) {
    parts.push((part('discuss', 'discuss') ?? '').replaceAll('{{items}}', discussed.join(', ')));
  }
  if (step?.current && step.loop && agent.blockedOn) {
    // Waiting is derived: once that agent is closed, this agent offers the way back.
    if (agentIsOpen(carnet, session, agent.blockedOn)) {
      const waiting = fill(part('workflow', 'waiting') ?? '', {
        agent: agent.blockedOn,
        round: step.loop.used,
        rounds: step.loop.rounds,
      });
      return [...parts, waiting].join('\n\n');
    }
    const resumed = { ...step, backTo: agent };
    parts.push(part('workflow', 'ask') ?? '');
    parts.push(
      ...optionsBlock(
        carnet,
        agent,
        applicableThen(agent, thenContext(carnet, session, agent, resumed)),
        resumed,
      ),
    );
    const text = parts.filter(Boolean).join('\n\n');
    return text || undefined;
  }
  if (carnet.questions.list(session, agent.name, true).length > 0) {
    parts.push(part('question', 'questions') ?? '');
  }
  const gestures = gesturesOf(agent).filter((gesture) => gesture !== 'question');
  let asked = false;
  for (const gesture of gestures.length ? gestures : (['read'] as const)) {
    if (gesture === 'triage') {
      parts.push(...triageParts(carnet, session, agent));
    } else if (gesture === 'apply' && agent.status === 'test') {
      parts.push(part('apply', 'commit') ?? '');
    } else if (!asked) {
      // One question covers every other gesture: its options hold their then steps.
      asked = true;
      parts.push(part(gesture, 'ask') ?? '');
      parts.push(
        ...optionsBlock(
          carnet,
          agent,
          applicableThen(agent, thenContext(carnet, session, agent, step)),
          step,
        ),
      );
    }
  }
  const text = parts.filter(Boolean).join('\n\n');
  return text || undefined;
}

/** What a run does once its current agent's triage ended: its next step, or its end. */
export function runAfterClose(carnet: Carnet, agent: Agent, step: RunStep): string | undefined {
  const run = carnet.runs.get(step.run.id);
  if (!run) return undefined;
  if (run.status === 'done') return `Workflow ${run.name} (run ${run.id}) done`;
  if (run.status !== 'running' || !step.transition?.startsWith('spawn ')) return undefined;
  const option = workflowStepText(carnet, step.transition, agent, run.id);
  return option && `${fill(part('workflow', 'next') ?? '', { run: run.id })}\n${option}`;
}
