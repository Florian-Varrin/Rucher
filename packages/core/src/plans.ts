import { type Agent, deliverablesOf, type PlanAuthor, type PlanVersion } from '@rucher/carnet';
import { type MethodResult, RucherError } from '@rucher/protocol';
import { planEditedMessage, planRefusedMessage } from '@rucher/render';
import { runsAgents } from './agent-runtime.ts';
import { PLAN_SECTIONS, planContent } from './brief.ts';
import type { Carnet } from './carnet.ts';
import { planDiff } from './plan-diff.ts';
import { checkPlan } from './plan-check.ts';
import type { PlanSteps } from './plan-steps.ts';
import { extractSection, onlySections, readReport, replaceSections } from './report.ts';
import type { StepRunHost } from './step-run.ts';

const reportPlan = (agent: Agent) => {
  if (!deliverablesOf(agent).includes('plan')) return undefined;
  const report = readReport(agent.reportPath);
  return report === undefined ? undefined : planContent(report);
};

const same = (content: string, version: PlanVersion | undefined) =>
  version !== undefined && content.trimEnd() === version.content.trimEnd();

const ownOf = (versions: readonly PlanVersion[]) =>
  versions.findLast((version) => version.author === 'agent');

// Whether a hand-in would add a version.
function changed(content: string, versions: readonly PlanVersion[]): boolean {
  return !same(content, ownOf(versions)) && !same(content, versions.at(-1));
}

/**
 * Keeps what an agent hands in as a version. One it did not change since its last never covers an
 * edit made on it.
 */
export function handInPlan(carnet: Carnet, agent: Agent): void {
  const content = reportPlan(agent);
  if (content === undefined) return;
  const versions = carnet.plans.versions(agent.id);
  if (!changed(content, versions)) return;
  carnet.plans.save(agent.id, 'agent', content, versions.at(-1)?.n ?? 0);
}

/**
 * The check of the steps just handed in, by the lines of the report its agent edits; by those of the
 * saved plan, named, when the report no longer holds it.
 */
export function checkHandIn(
  carnet: Carnet,
  agent: Agent,
  reportPath: string,
  host: StepRunHost,
): (PlanSteps & { savedVersion?: number }) | undefined {
  if (!deliverablesOf(agent).includes('plan')) return undefined;
  const latest = carnet.plans.latest(agent.id);
  if (!latest) return undefined;
  const report = readReport(reportPath);
  const written = report === undefined ? undefined : planContent(report);
  if (written !== undefined && same(written, latest)) {
    const sections = onlySections(report!, [['understanding'], PLAN_SECTIONS]);
    return checkPlan(carnet, agent.session, sections, host);
  }
  return { ...checkPlan(carnet, agent.session, latest.content, host), savedVersion: latest.n };
}

/** The edit a hand-in would cover without its agent having read it. */
export function coveredEdit(carnet: Carnet, agent: Agent): PlanUpdate | undefined {
  const versions = carnet.plans.versions(agent.id);
  const content = reportPlan(agent);
  if (content === undefined || !changed(content, versions)) return undefined;
  const unread = planUpdate(carnet, agent);
  if (!unread) return undefined;
  const refused = carnet.events.planRefused(agent.id);
  if (refused?.version === unread.version && content.trimEnd() !== refused.content.trimEnd()) {
    return undefined;
  }
  return unread;
}

/** Keeps the plan a hand-in refused, so the same report is refused again. */
export function refuseEdit(carnet: Carnet, agent: Agent, unread: PlanUpdate): void {
  const content = reportPlan(agent);
  if (content === undefined) return;
  const refused = carnet.events.planRefused(agent.id);
  if (refused?.version === unread.version && refused.content.trimEnd() === content.trimEnd())
    return;
  carnet.events.log(agent.session, {
    type: 'plan_refused',
    agent: agent.name,
    agentId: agent.id,
    payload: { version: unread.version, content },
  });
}

// A plan handed in before versions were kept gets its first one from its report.
function firstVersion(carnet: Carnet, agent: Agent): PlanVersion | undefined {
  const latest = carnet.plans.latest(agent.id);
  if (latest) return latest;
  const content = reportPlan(agent);
  return content === undefined ? undefined : carnet.plans.save(agent.id, 'agent', content, 0);
}

/** Freezes a plan, refused while its steps have an error; one already approved stays so. */
export function approvePlan(carnet: Carnet, agent: Agent, host: StepRunHost): void {
  const latest = carnet.plans.latest(agent.id);
  const content = latest?.content ?? reportPlan(agent);
  if (content === undefined) return;
  if (!latest?.frozenAt) {
    const { problems } = checkPlan(carnet, agent.session, content, host);
    if (problems) {
      throw new RucherError('INVALID_INPUT', planRefusedMessage(agent.name, problems));
    }
  }
  firstVersion(carnet, agent);
  carnet.plans.freeze(agent.id);
}

/** An agent's report with its plan read from the latest version, which may have been edited. */
export function reportWithPlan(carnet: Carnet, agent: Agent): string | undefined {
  const report = readReport(agent.reportPath);
  if (report === undefined) return undefined;
  const versions = carnet.plans.versions(agent.id);
  const latest = versions.at(-1);
  if (!latest) return report;
  // A promoted agent's next report holds no plan to replace.
  const written = planContent(report);
  const holds =
    deliverablesOf(agent).includes('plan') ||
    (written !== undefined && same(written, ownOf(versions)));
  if (!holds) return report;
  const content =
    extractSection(latest.content, PLAN_SECTIONS) === undefined
      ? `## Plan\n\n${latest.content}`
      : latest.content;
  return replaceSections(report, [['understanding'], PLAN_SECTIONS], content);
}

function noPlan(name: string): RucherError {
  return new RucherError('REPORT_MISSING', `${name} has no plan yet`);
}

export function showPlan(
  carnet: Carnet,
  session: string,
  name: string,
  wanted?: number,
  host?: StepRunHost,
): MethodResult<'plan.show'> {
  const agent = carnet.agents.require(session, name);
  const versions = carnet.plans.versions(agent.id);
  const shown =
    wanted === undefined ? versions.at(-1) : versions.find((version) => version.n === wanted);
  if (wanted !== undefined && !shown) {
    throw new RucherError('INVALID_INPUT', `${name} has no version ${wanted} of its plan`);
  }
  const content = shown?.content ?? reportPlan(agent);
  if (content === undefined) throw noPlan(name);
  return {
    version: shown?.n ?? 0,
    author: shown?.author ?? 'agent',
    content,
    frozen: !!shown?.frozenAt,
    versions: versions.map(({ n, author, createdAt }) => ({ n, author, at: createdAt })),
    ...checkPlan(carnet, session, content, host),
  };
}

export interface PlanEdit {
  content: string;
  // The version the content was edited from.
  base: number;
  author: Exclude<PlanAuthor, 'agent'>;
  // Whether a runner works for the agent now, as the process running it knows.
  atWork: (agent: number) => boolean;
}

/** A version written by someone else than the plan's agent, over the one it was edited from. */
export function editPlan(
  carnet: Carnet,
  session: string,
  name: string,
  { content, base, author, atWork }: PlanEdit,
): { version: number } {
  if (!runsAgents(carnet, session)) {
    const { interface: owner } = carnet.sessions.require(session);
    throw new RucherError(
      'INTERFACE_MISMATCH',
      `The plan of ${name} cannot be edited: the session runs in the ${owner} interface, not the Rucher server, so the change would reach no agent`,
    );
  }
  const agent = carnet.agents.require(session, name);
  const latest = carnet.plans.latest(agent.id);
  if (latest?.frozenAt) {
    throw new RucherError('PLAN_FROZEN', `The plan is approved at version ${latest.n}`);
  }
  if (agent.status === 'closed') {
    throw new RucherError('INVALID_STATUS', `${name} is closed: its plan is no longer edited`);
  }
  // Nothing tells the turn in progress about the edit.
  if (atWork(agent.id)) {
    throw new RucherError('INVALID_STATUS', `${name} is at work: save once it hands in`);
  }
  const written = latest?.content ?? reportPlan(agent);
  if (written === undefined) throw noPlan(name);
  const version = latest?.n ?? 0;
  if (base !== version) {
    throw new RucherError(
      'PLAN_CHANGED',
      `The plan changed: it is now at version ${version}`,
      undefined,
      { version, content: written },
    );
  }
  if (!content.trim()) throw new RucherError('INVALID_INPUT', 'A plan cannot be saved empty');
  const current = firstVersion(carnet, agent)!;
  if (same(content, current)) return { version: current.n };
  const { n } = carnet.plans.save(agent.id, author, content, current.n);
  // Versions are outside the changes feed: rewriting the agent puts its update there.
  carnet.agents.setEffort(agent.id, agent.effort);
  return { version: n };
}

export interface PlanUpdate {
  version: number;
  // Who edited it since the agent last read it.
  authors: PlanAuthor[];
  diff: string;
  // What goes ahead of the agent's next message.
  text: string;
}

/** What an agent going on has not read of its plan: the changes since its own last version. */
export function planUpdate(carnet: Carnet, agent: Agent): PlanUpdate | undefined {
  const versions = carnet.plans.versions(agent.id);
  const latest = versions.at(-1);
  if (!latest) return undefined;
  const own = ownOf(versions)?.n ?? 0;
  const read = Math.max(own, carnet.events.planSent(agent.id));
  const before = versions.find((version) => version.n === read);
  if (!before || latest.n <= read) return undefined;
  const diff = planDiff(before.content, latest.content);
  if (!diff) return undefined;
  const authors = versions.filter((version) => version.n > read).map((version) => version.author);
  return { version: latest.n, authors, diff, text: planEditedMessage(authors, diff) };
}
