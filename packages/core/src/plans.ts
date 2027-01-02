import {
  type Agent,
  deliverablesOf,
  type PlanAuthor,
  type PlanJobStep,
  type PlanVersion,
} from '@rucher/carnet';
import {
  type JobStepView,
  type Level,
  LEVEL_WORDS,
  type MethodResult,
  RucherError,
  type Step,
  type StepProblem,
} from '@rucher/protocol';
import {
  LOAD_LABEL,
  loadChoiceLabel,
  loadExplanation,
  planLockedText,
  planClosedText,
  planEditedMessage,
  planRefusedMessage,
  plannedRunTag,
  runChoiceLabel,
  runFieldLabel,
  unreadableAmendmentText,
} from '@rucher/render';
import { runsAgents } from './agent-runtime.ts';
import { PLAN_SECTIONS, planContent } from './brief.ts';
import type { Carnet } from './carnet.ts';
import { planDiff } from './plan-diff.ts';
import { noRepoFor } from './no-repo.ts';
import {
  checkPlan,
  resolvePlan,
  runChoices,
  type RunField,
  stepHarness,
  stepLoad,
} from './plan-check.ts';
import { configuredLevels } from './levels.ts';
import { editStepLoad, editStepRun, loadsInWords } from './plan-step-edit.ts';
import type { PlanSteps } from './plan-steps.ts';
import { confirmPlan } from './scheduler.ts';
import { startLeader } from './orchestrator.ts';
import { extractSection, onlySections, readReport, replaceSections } from './report.ts';
import { readPlanSteps } from './plan-steps.ts';
import { liveAmendment, liveSteps, type StepLiveHost } from './plan-live.ts';
import { frozenStepRun, type StepRunHost } from './step-run.ts';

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
    return checkPlan(carnet, agent.session, sections, host, agent);
  }
  const checked = checkPlan(carnet, agent.session, latest.content, host, agent);
  return { ...checked, savedVersion: latest.n };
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
  // Work on a plan whose steps are in the job amends nothing: only its own approval does.
  if (carnet.steps.ofPlan(agent.id).length) return;
  const latest = carnet.plans.latest(agent.id);
  const content = latest?.content ?? reportPlan(agent);
  if (content === undefined) return;
  if (!latest?.frozenAt) {
    const held = agent.job === null ? undefined : carnet.jobs.require(agent.session, agent.job);
    const { problems } = checkPlan(
      carnet,
      agent.session,
      content,
      host,
      undefined,
      held?.destination,
    );
    if (problems) {
      throw new RucherError('INVALID_INPUT', planRefusedMessage(agent.name, problems));
    }
  }
  firstVersion(carnet, agent);
  carnet.plans.freeze(agent.id);
}

export interface PlanApproval {
  version: number;
  steps: number;
  // The loops of the steps, with the most rounds each may send back.
  loops: { step: string; back: string; rounds: number }[];
  warnings: StepProblem[];
  // The kinds of the launch's chain steps the plan's steps take the place of.
  replaced: string[];
  // The orchestrator this approval created.
  leader?: number | undefined;
}

/**
 * The supervisor's approval of a plan's steps: writes them to the plan's job, as they would run now.
 * A version already approved adds nothing.
 */
export function approveSteps(
  carnet: Carnet,
  session: string,
  name: string,
  version: number,
  host: StepRunHost,
): PlanApproval {
  const agent = carnet.agents.require(session, name);
  const latest = carnet.plans.latest(agent.id);
  const content = latest?.content ?? reportPlan(agent);
  if (content === undefined) throw noPlan(name);
  const current = latest?.n ?? 0;
  if (version !== current) {
    throw new RucherError(
      'PLAN_CHANGED',
      `The plan changed: it is now at version ${current}`,
      undefined,
      { version: current, content },
    );
  }
  const approved = (
    steps: readonly Step[],
    warnings: StepProblem[] = [],
    replaced: string[] = [],
  ): PlanApproval => ({
    replaced,
    version: carnet.plans.latest(agent.id)!.n,
    steps: steps.length,
    loops: steps.flatMap(({ id, loop }) =>
      loop ? [{ step: id, back: loop.back, rounds: loop.rounds! }] : [],
    ),
    warnings,
  });
  const held = carnet.steps.ofPlan(agent.id);
  if (latest?.frozenAt && held.length) return approved(held.map(({ step }) => step));
  const { result, steps } = resolvePlan(carnet, session, content, host, agent);
  if (result.problems) {
    throw new RucherError('INVALID_INPUT', planRefusedMessage(name, result.problems));
  }
  if (!steps.length)
    throw new RucherError('INVALID_INPUT', `The plan of ${name} has no steps block`);
  const noRepo = noRepoFor(carnet, steps);
  if (noRepo) throw new RucherError('ISOLATION_REQUIRED', noRepo);
  const { replaced } = carnet.steps.besidePlan(agent.job!, agent.id);
  carnet.steps.setPlan(session, agent.job!, agent.id, steps);
  firstVersion(carnet, agent);
  carnet.plans.freeze(agent.id);
  confirmPlan(carnet, session, agent.job!);
  // Once, when the job first gets several steps: one the human gave up is not made again.
  const hadLeader = () =>
    carnet.agents
      .list(session, { includeClosed: true })
      .some((one) => one.role === 'orchestrator' && one.job === agent.job);
  const leads = held.length <= 1 && steps.length > 1 && runsAgents(carnet, session) && !hadLeader();
  const leader = leads ? startLeader(carnet, session, agent.job!) : undefined;
  return {
    ...approved(
      carnet.steps.ofPlan(agent.id).map(({ step }) => step),
      result.warnings,
      replaced.map(({ step }) => step.kind!),
    ),
    ...(leader ? { leader: leader.id } : {}),
  };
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
  running?: () => StepLiveHost,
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
  const held = carnet.steps.ofPlan(agent.id);
  const refused = stepsLocked(carnet, agent);
  const editable = refused === undefined && runsAgents(carnet, session);
  return {
    ...(refused !== undefined ? { stepEdit: { refused } } : editable ? { stepEdit: {} } : {}),
    version: shown?.n ?? 0,
    author: shown?.author ?? 'agent',
    content,
    // Steps in the job leave the approved plan open to amendments.
    frozen: !!shown?.frozenAt && !held.length,
    versions: versions.map(({ n, author, createdAt }) => ({ n, author, at: createdAt })),
    ...shownSteps(),
  };

  function liveApproved() {
    const steps = approvedSteps(carnet, session, held);
    if (wanted !== undefined) return steps;
    return liveSteps(carnet, session, held[0]!.job, steps, running?.() ?? {});
  }

  // What was approved is read as stored, whatever the definitions and settings say now.
  function shownSteps() {
    const approved = versions.findLast((one) => one.frozenAt)?.n;
    if (shown && held.length && shown.n === approved) return { steps: liveApproved() };
    const checked = checkPlan(carnet, session, content!, host, agent);
    const views = checked.steps ?? checked.draft;
    if (!shown || !held.length || wanted !== undefined) return checked;
    if (!views) {
      const { undrawn: _, ...noted } = checked;
      return { ...noted, steps: liveApproved(), amendment: unreadableAmendmentText(shown.n) };
    }
    const written = readPlanSteps(content!)!.drafts.map(({ fields }) => fields as Step);
    const live = liveAmendment(carnet, session, held, shown.n, written, views, running?.() ?? {});
    return {
      ...checked,
      ...(checked.steps ? { steps: live.views } : { draft: live.views }),
      amendment: live.note,
    };
  }
}

// Why a step of this plan is not changed on its own; undefined when it can be.
function stepsLocked(carnet: Carnet, agent: Agent): string | undefined {
  const approved = carnet.plans.versions(agent.id).findLast((version) => version.frozenAt);
  if (approved) {
    const amendable = carnet.steps.ofPlan(agent.id).length > 0 && agent.status !== 'closed';
    return planLockedText(approved.n, amendable ? agent.name : undefined);
  }
  return agent.status === 'closed' ? planClosedText(agent.name) : undefined;
}

export function stepChoices(
  carnet: Carnet,
  session: string,
  name: string,
  step: string,
  host?: StepRunHost,
): MethodResult<'plan.stepChoices'> {
  const agent = carnet.agents.require(session, name);
  const content = carnet.plans.latest(agent.id)?.content ?? reportPlan(agent);
  if (content === undefined) throw noPlan(name);
  const fields = runChoices(carnet, session, content, step, host);
  if (!fields) throw new RucherError('INVALID_INPUT', `The plan of ${name} has no step ${step}`);
  return {
    fields: fields.map(({ field, value, choices }) => ({
      field,
      label: runFieldLabel(field),
      value,
      choices: choices.map((choice) => ({
        value: choice.value,
        label: runChoiceLabel(field, choice.value, choice.model?.label ?? choice.run),
        ...(choice.unavailable ? { unavailable: choice.unavailable } : {}),
      })),
    })),
    load: loadChoices(carnet, session, content, step, host),
  };
}

function loadChoices(
  carnet: Carnet,
  session: string,
  content: string,
  step: string,
  host?: StepRunHost,
) {
  const level = stepLoad(carnet, session, content, step, host);
  return {
    label: LOAD_LABEL,
    value: level ? LEVEL_WORDS[level] : null,
    choices: configuredLevels(carnet.env).map((one) => ({
      value: LEVEL_WORDS[one.level],
      label: loadChoiceLabel(one.level),
      explanation: loadExplanation(one),
    })),
  };
}

export interface PlanStepEdit {
  base: number;
  step: string;
  field: RunField | 'load';
  value: string | null;
  atWork: (agent: number) => boolean;
  host?: StepRunHost | undefined;
}

/** A step's load or one field of its run, written into the plan's text as a version by the supervisor. */
export function setPlanStep(
  carnet: Carnet,
  session: string,
  name: string,
  { base, step, field, value, atWork, host }: PlanStepEdit,
): { version: number; content: string } {
  // Another harness has its own models and efforts.
  const edited = (text: string): string => {
    if (field === 'load') return editStepLoad(text, step, value);
    const next = editStepRun(text, step, field, value);
    if (field !== 'harness') return next;
    const on = (plan: string) => stepHarness(carnet, session, plan, step, host);
    if (on(text) === on(next)) return next;
    return editStepRun(editStepRun(next, step, 'model', null), step, 'effort', null);
  };
  const agent = carnet.agents.require(session, name);
  const refused = stepsLocked(carnet, agent);
  if (refused !== undefined) {
    const approved = carnet.plans.versions(agent.id).some((version) => version.frozenAt);
    throw new RucherError(approved ? 'PLAN_FROZEN' : 'INVALID_STATUS', refused);
  }
  const versions = carnet.plans.versions(agent.id);
  const latest = versions.at(-1);
  const written = latest?.content ?? reportPlan(agent);
  if (written === undefined) throw noPlan(name);
  const current = latest?.n ?? 0;
  if (base !== current) {
    const read = versions.find((version) => version.n === base)?.content;
    let yours: string | undefined;
    try {
      yours = read === undefined ? undefined : loadsInWords(edited(read));
    } catch (error) {
      if (!(error instanceof RucherError)) throw error;
    }
    throw new RucherError(
      'PLAN_CHANGED',
      `The plan changed: it is now at version ${current}`,
      undefined,
      { version: current, content: written, ...(yours === undefined ? {} : { yours }) },
    );
  }
  const edit = { content: edited(written), base, author: 'supervisor' as const, atWork };
  return editPlan(carnet, session, name, edit);
}

function approvedSteps(
  carnet: Carnet,
  session: string,
  held: readonly PlanJobStep[],
): JobStepView[] {
  const frozen = new Map(held.map((one) => [one.step.id, one]));
  return carnet.steps.views(session, held[0]!.job).flatMap((view) => {
    const found = frozen.get(view.step.id);
    return found ? [frozenView(carnet, view, found)] : [];
  });
}

function frozenView(carnet: Carnet, view: JobStepView, held: PlanJobStep): JobStepView {
  const { step, kindDef } = held;
  const run = frozenStepRun(held);
  const context = step.continue === undefined ? run.mode : 'promote';
  return {
    ...view,
    ...(step.loop ? { rounds: step.loop.rounds! } : {}),
    abbr: kindDef.abbr,
    runTag: plannedRunTag({ ...run, context }),
    level: step.level!,
    load: loadShown(carnet, step.level!),
  };
}

function loadShown(carnet: Carnet, level: Level): JobStepView['load'] {
  const found = configuredLevels(carnet.env).find((one) => one.level === level)!;
  return { name: LOAD_LABEL, label: loadChoiceLabel(level), explanation: loadExplanation(found) };
}

/** Every step of a job, with where each stands. */
export function showJob(
  carnet: Carnet,
  session: string,
  id: number,
  host: StepLiveHost,
): MethodResult<'job.show'> {
  const job = carnet.jobs.require(session, id);
  const frozen = new Map(carnet.steps.frozen(job.id).map((one) => [one.step.id, one]));
  const views = carnet.steps.views(session, job.id).map((view) => {
    const held = frozen.get(view.step.id);
    return held ? frozenView(carnet, view, held) : view;
  });
  return { title: job.title, steps: liveSteps(carnet, session, job.id, views, host) };
}

export interface PlanEdit {
  content: string;
  // The version the content was edited from.
  base: number;
  author: Exclude<PlanAuthor, 'agent'>;
  // Whether a runner works for the agent now, as the process running it knows.
  atWork: (agent: number) => boolean;
}

/**
 * A version written by someone else than the plan's agent, over the one it was edited from, its
 * loads put in words unless the plan was approved.
 */
export function editPlan(
  carnet: Carnet,
  session: string,
  name: string,
  { content, base, author, atWork }: PlanEdit,
): { version: number; content: string } {
  if (!runsAgents(carnet, session)) {
    const { interface: owner } = carnet.sessions.require(session);
    throw new RucherError(
      'INTERFACE_MISMATCH',
      `The plan of ${name} cannot be edited: the session runs in the ${owner} interface, not the Rucher server, so the change would reach no agent`,
    );
  }
  const agent = carnet.agents.require(session, name);
  const latest = carnet.plans.latest(agent.id);
  if (latest?.frozenAt && !carnet.steps.ofPlan(agent.id).length) {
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
  const unchanged = { version: current.n, content: current.content };
  if (same(content, current)) return unchanged;
  const approved = carnet.plans.versions(agent.id).some((one) => one.frozenAt);
  const saved = approved ? content : loadsInWords(content);
  if (same(saved, current)) return unchanged;
  const { n } = carnet.plans.save(agent.id, author, saved, current.n);
  // Versions are outside the changes feed: rewriting the agent puts its update there.
  carnet.agents.setEffort(agent.id, agent.effort);
  return { version: n, content: saved };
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
