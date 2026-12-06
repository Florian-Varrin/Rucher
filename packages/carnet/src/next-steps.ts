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
import { hostById } from './hosts/host.ts';
import { NEXT_ACTIONS } from './prompt/next-actions.ts';
import { extractSection, planSteps, readReport } from './report.ts';

// Sent findings and resumed work reach a target that is still a fork waiting on the human.
export function canSendBack(carnet: Carnet, session: string, target: string | null): boolean {
  if (!target || mainTargetRange(target) !== undefined) return false;
  const source = carnet.agents.get(session, target);
  return !!source && source.status !== 'test' && source.status !== 'closed';
}

export function thenContext(carnet: Carnet, session: string, agent: Agent): ThenContext {
  const plan = deliverablesOf(agent).includes('plan')
    ? extractSection(readReport(agent.reportPath) ?? '', ['plan'])
    : undefined;
  return {
    kinds: carnet.kinds(),
    host: hostById(carnet.sessions.require(session).host).thenPrimitives,
    canResumeSource: canSendBack(carnet, session, agent.target),
    planSteps: planSteps(plan).length,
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

function fill(text: string, values: { kind?: string | undefined; target?: string | null }): string {
  const kind = values.kind ?? '';
  return text
    .replaceAll('{{kind}}', kind)
    .replaceAll('{{Kind}}', kind.charAt(0).toUpperCase() + kind.slice(1))
    .replaceAll('{{target}}', values.target ?? 'its target');
}

function stepText(text: string, name: string, agent: Agent): string | undefined {
  const step = parseThen(text);
  const found = step && part(step.primitive, name);
  return found && fill(found, { kind: step.kind, target: agent.target });
}

const RECOMMENDED = ' (Recommended)';

function recommend(option: string): string {
  return option.replace(/:\*\*|,\*\*/, (end) => `${RECOMMENDED}${end}`);
}

/** The options of an agent's then, its recommended step first, then every agent's own. */
function optionsBlock(agent: Agent, applicable: readonly string[]): string[] {
  const recommended = recommendedStep(agent, applicable);
  const ordered = recommended
    ? [recommended, ...applicable.filter((text) => text !== recommended)]
    : [...applicable];
  const options: string[] = [];
  const steps: string[] = [];
  for (const text of ordered) {
    const option = stepText(text, 'option', agent);
    if (!option) continue;
    options.push(text === recommended ? recommend(option) : option);
    const extra = stepText(text, 'steps', agent);
    if (extra) steps.push(extra);
  }
  const closeRecommended =
    recommended !== undefined && parseThen(recommended)?.primitive === 'none';
  for (const universal of ['modify', 'close', 'later']) {
    const option = part(universal, 'option');
    if (!option) continue;
    options.push(universal === 'close' && closeRecommended ? recommend(option) : option);
  }
  return [options.join('\n'), ...steps];
}

function triageParts(carnet: Carnet, session: string, agent: Agent): string[] {
  const toDecide = carnet.findings
    .list(session, agent.name, 'open')
    .filter((finding) => finding.decision !== 'fix').length;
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
  const parts: string[] = [];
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
        ...optionsBlock(agent, applicableThen(agent, thenContext(carnet, session, agent))),
      );
    }
  }
  const text = parts.filter(Boolean).join('\n\n');
  return text || undefined;
}
