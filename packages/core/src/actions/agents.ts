import { deliverText, LATER, parseThen, RucherError } from '@rucher/protocol';
import { resolve } from 'node:path';
import { type Agent, agentAccess, kindWord } from '@rucher/carnet';
import type { Deliverable, RecommendedThen } from '@rucher/carnet';
import type { Carnet, ClosedAgent } from '../carnet.ts';
import { copyRefusal, refuseOutsideCopy } from '../data-home.ts';
import { DISCUSS, type Discussion } from '@rucher/carnet';
import {
  applicableThen,
  checkProduced,
  deliverOf,
  gesturesOf,
  routesOf,
  skipsApply,
  statusAfterAnswers,
} from '@rucher/carnet';
import { type FindingInput } from '@rucher/carnet';
import { answerLine, answersMessage, renderFindings } from '@rucher/render';
import { answeredSinceEnd } from '../next-options.ts';
import { thenContext } from '../next-steps.ts';
import { hasInjectable } from './report.ts';
import { type Answerer, type AnswerInput, type QuestionInput } from '@rucher/carnet';
import { renderQuestions } from '@rucher/render';
import { copyFile, exists, mkdir, reportPath, reportsDirectory, writeFile } from '@rucher/system';
import { appendToReport, hasSection, readReport } from '../report.ts';
import { type AgentStatus, isUserActionStatus, OPEN_AGENT_STATUSES } from '@rucher/carnet';
import { tableIsAbout } from '@rucher/carnet';
import { requireNotHeld, runStepOf } from '../chain-steps.ts';
import { WORKSPACE_PROVIDER } from '../domains.ts';
import { syncDiscussionStatus } from './discussions.ts';
import { type AgentEffect, runsAgents } from '../agent-runtime.ts';
import { compactWhen } from '../notes.ts';
import { ENVIRONMENT_FIXED_MESSAGE, GO_ON_MESSAGE } from '@rucher/render';
import { loopAgain, sendBackRound } from '../loop.ts';
import { verifyRoutes } from '../verify-rounds.ts';
import { coveredEdit, handInPlan, refuseEdit, type PlanUpdate } from '../plans.ts';
import { noteTurnRecovered } from '../turn-failure.ts';
import { checkSpecHandIn, isSpecAgent, rebaseSpecJob, specJobOf } from '../spec-job.ts';

export type OpenAgentStatus = (typeof OPEN_AGENT_STATUSES)[number];

export function requireOpenAgent(carnet: Carnet, session: string, name: string): Agent {
  const agent = carnet.agents.get(session, name);
  if (!agent) throw new RucherError('AGENT_NOT_FOUND', `No agent "${name}" in this session`);
  return agent;
}

export interface FinishWithInput {
  reportPath: string;
  hasQuestions?: boolean | undefined;
  questions?: readonly QuestionInput[] | undefined;
  findings?: readonly FindingInput[] | undefined;
  produced?: readonly Deliverable[] | undefined;
  recommendedThen?: RecommendedThen | undefined;
  blocked?: BlockedInput | undefined;
}

// The agent's environment stops it: it ends here rather than work around it.
export interface BlockedInput {
  on: 'environment';
  cause: string;
  tried: string;
}

export interface FinishResult {
  agent: Agent;
  // Why the recommended next step was not kept, when it was not.
  ignored?: string | undefined;
  // Nothing was handed in: the changes to its plan the agent has not read.
  unread?: PlanUpdate | undefined;
}

// The fork writes in its scratchpad; the run directory keeps the copy.
function keepReport(carnet: Carnet, agent: Agent, reportFile: string): string {
  if (!carnet.workspace) return reportFile;
  const destination = reportPath(carnet.workspace, agent.name, agent.id);
  if (resolve(reportFile) === destination || !exists(reportFile)) return reportFile;
  mkdir(reportsDirectory(carnet.workspace), { recursive: true });
  copyFile(reportFile, destination);
  return destination;
}

function blockedSection(blocked: BlockedInput): string {
  return `## Blocked: ${blocked.on}\n\nCause: ${blocked.cause}\n\nTried: ${blocked.tried}`;
}

// A blocked end replaces the work, so it comes alone, with its cause on one line.
function checkBlocked(name: string, input: FinishWithInput & { blocked: BlockedInput }): void {
  const others = [
    input.questions?.length && 'questions',
    input.findings?.length && 'findings',
    input.produced?.length && 'produced',
    input.recommendedThen && 'recommended_then',
  ].filter(Boolean);
  if (others.length) {
    throw new RucherError(
      'INVALID_DELIVERABLE',
      `${name} ends blocked by its ${input.blocked.on}: it hands in no ${others.join(', ')} with it`,
    );
  }
  if (/\n/.test(input.blocked.cause.trim())) {
    throw new RucherError('INVALID_INPUT', `${name}: the cause of a blocked end is one line`);
  }
}

function finishBlocked(
  carnet: Carnet,
  session: string,
  agent: Agent,
  input: FinishWithInput & { blocked: BlockedInput },
): FinishResult {
  checkBlocked(agent.name, input);
  const blocked = { ...input.blocked, cause: input.blocked.cause.trim() };
  // A report is still the record of what was tried, even when the agent wrote none.
  if (!exists(input.reportPath)) writeFile(input.reportPath, `# ${agent.name}\n`);
  const kept = keepReport(carnet, agent, input.reportPath);
  carnet.discussions.settle(agent.id, null, null);
  const report = readReport(kept);
  const finished = carnet.agents.finish(session, agent.name, {
    reportPath: kept,
    hasQuestions: false,
    blockedCause: blocked.cause,
  });
  if (report !== undefined && !hasSection(report, ['blocked'])) {
    appendToReport(kept, blockedSection(blocked));
  }
  return { agent: finished };
}

function hasNothingToApply(agent: Agent): boolean {
  return (
    gesturesOf({ ...agent, nothingToApply: false }).includes('apply') &&
    deliverOf(agent)?.level !== 'isolated' &&
    WORKSPACE_PROVIDER.unchanged(agent)
  );
}

// Structured questions and findings are the only copy the fork writes; the report gets them from here.
export function finishWith(
  carnet: Carnet,
  session: string,
  name: string,
  input: FinishWithInput,
): FinishResult {
  const agent = requireOpenAgent(carnet, session, name);
  if (input.blocked)
    return finishBlocked(carnet, session, agent, { ...input, blocked: input.blocked });
  if (isSpecAgent(agent)) {
    checkSpecHandIn(specJobOf(carnet, agent), readReport(input.reportPath));
  }
  const produced = checkProduced(agent, input.produced, {
    questions: (input.questions?.length ?? 0) > 0,
    findings: (input.findings?.length ?? 0) > 0,
  });
  if (runsAgents(carnet, session)) {
    const unread = coveredEdit(carnet, {
      ...agent,
      produced: produced ?? agent.produced,
      reportPath: input.reportPath,
    });
    if (unread) {
      refuseEdit(
        carnet,
        { ...agent, produced: produced ?? agent.produced, reportPath: input.reportPath },
        unread,
      );
      return { agent, unread };
    }
  }
  const kept = keepReport(carnet, agent, input.reportPath);
  // A new hand-in replaces the items under discussion.
  carnet.discussions.settle(agent.id, null, null);
  const ended = { ...agent, produced: produced ?? agent.produced, reportPath: kept };
  const nothingToApply = hasNothingToApply(ended);
  const handedIn = { ...ended, nothingToApply, answered: false };
  const report = readReport(kept);
  const appendable = (section: string) => report !== undefined && !hasSection(report, [section]);
  const sections: string[] = [];
  if (input.questions?.length) {
    const open = carnet.questions
      .add(session, name, input.questions)
      .filter((question) => question.answer === null);
    if (appendable('questions')) sections.push(renderQuestions(open));
  }
  if (input.findings?.length) {
    const routes = [
      ...routesOf(handedIn, carnet.kinds()),
      ...verifyRoutes(carnet, handedIn, input.findings),
    ];
    const findings = carnet.findings.replace(session, name, input.findings, routes);
    if (appendable('findings')) sections.push(renderFindings(findings));
  }
  let ignored: string | undefined;
  let recommendedThen = input.recommendedThen;
  if (recommendedThen) {
    const applicable = applicableThen(
      handedIn,
      thenContext(carnet, session, handedIn, undefined, report),
    );
    const empty =
      parseThen(recommendedThen.then)?.primitive === 'inject' &&
      !hasInjectable(carnet, handedIn, report);
    const offered = empty
      ? applicable.filter((text) => text !== recommendedThen!.then)
      : applicable;
    if (!offered.includes(recommendedThen.then)) {
      const why = empty
        ? `the report has no "## For the main" section to inject`
        : `not a next step of ${name} (${offered.join(', ') || 'none'})`;
      ignored = `recommended ${recommendedThen.then} ignored: ${why}`;
      recommendedThen = undefined;
    }
  }
  const openQuestions = carnet.questions.list(session, name, true).length;
  const finished = carnet.agents.finish(session, name, {
    reportPath: kept,
    hasQuestions: openQuestions > 0 || input.hasQuestions === true,
    produced,
    recommendedThen,
    nothingToApply,
  });
  for (const section of sections) appendToReport(kept, section);
  handInPlan(carnet, finished);
  return { agent: finished, ignored };
}

export interface AnswerResult {
  agent: Agent;
  answered: number;
  later: number;
  open: number;
  total: number;
  // Opened by this call.
  discussing: Discussion[];
  // Set once every question is answered: the agent moved there.
  status: 'apply' | 'review' | null;
  effects: AgentEffect[];
}

const keywordOf = (item: AnswerInput) => item.answer.trim().toLowerCase();

export function answer(
  carnet: Carnet,
  session: string,
  name: string,
  answers: readonly AnswerInput[],
  by: Answerer,
): AnswerResult {
  const agent = requireOpenAgent(carnet, session, name);
  // Later leaves a question open: the next /rucher:next asks it again. Discuss leaves it open too,
  // under discussion until an answer or later settles it.
  const later = answers.filter((item) => keywordOf(item) === LATER);
  const discussed = answers.filter((item) => keywordOf(item) === DISCUSS);
  const given = answers.filter((item) => !later.includes(item) && !discussed.includes(item));
  const asked = carnet.questions.list(session, name);
  const unknown = [...later, ...discussed].filter(
    (item) => !asked.some((question) => question.n === item.n),
  );
  if (unknown.length) {
    throw new RucherError(
      'QUESTION_NOT_FOUND',
      `No question ${unknown.map((item) => item.n).join(', ')} for ${name}; agent_questions lists them`,
    );
  }
  const questions = given.length ? carnet.questions.answer(session, name, given, by) : asked;
  const answered = discussed.filter(
    (item) => questions.find((question) => question.n === item.n)?.answer !== null,
  );
  if (answered.length) {
    throw new RucherError(
      'QUESTION_ANSWERED',
      `Question ${answered.map((item) => item.n).join(', ')} of ${name} is already answered: nothing to discuss`,
    );
  }
  carnet.discussions.settle(
    agent.id,
    'question',
    [...given, ...later].map((item) => ({ n: item.n, outcome: item.answer.trim() })),
  );
  if (discussed.length) {
    carnet.discussions.open(
      agent.id,
      'question',
      discussed.map((item) => item.n),
    );
  }
  const open = questions.filter((question) => question.answer === null).length;
  let status: AnswerResult['status'] = null;
  let current = agent;
  const served = runsAgents(carnet, session);
  const atWork = served && agent.status === 'running';
  let effects: AgentEffect[] = [];
  if (!open && !atWork) {
    status = statusAfterAnswers(agent);
    carnet.events.log(session, { type: 'answered', agent: name });
    current = carnet.agents.update(session, name, { status, note: null });
  }
  current = syncDiscussionStatus(carnet, agent.id) ?? current;
  const discussing = carnet.discussions
    .openOf(agent.id)
    .filter(
      (discussion) =>
        discussion.item === 'question' && discussed.some((item) => item.n === discussion.n),
    );
  const sent = given.map((item) => ({ n: item.n, answer: item.answer.trim(), answeredBy: by }));
  if (atWork && sent.length) {
    effects = [{ type: 'wake', agent: agent.id, message: answersMessage(sent) }];
  } else if (served && status !== null && current.answerDiffers && !current.committed) {
    const back = answersMessage(answeredSinceEnd(carnet, session, current));
    ({ agent: current, effects } = modify(carnet, session, name, back));
  }
  const lines = [...sent].sort((first, second) => first.n - second.n).map(answerLine);
  if (lines.length) {
    const today = carnet.now().toISOString().slice(0, 10);
    appendToReport(agent.reportPath, `## Answers (${today})\n\n${lines.join('\n')}`);
  }
  return {
    agent: current,
    answered: given.length,
    later: later.length,
    open,
    total: questions.length,
    discussing,
    status,
    effects,
  };
}

export interface ModifyResult {
  agent: Agent;
  effects: AgentEffect[];
}

// The human's new instruction to an open agent: it goes back to work, the journal keeps the text.
export function modify(carnet: Carnet, session: string, name: string, text: string): ModifyResult {
  const agent = requireOpenAgent(carnet, session, name);
  if (agent.status === 'closed') {
    throw new RucherError('INVALID_STATUS', `${name} is closed: start a new agent instead`);
  }
  carnet.events.log(session, {
    type: 'answered',
    agent: name,
    note: text,
    ...(agent.status === 'running' ? {} : { payload: { resumed: true } }),
  });
  // Read before the write: the loop shows in what the agent waits on.
  const runStep = runStepOf(carnet, agent);
  const looping = runStep?.current === true && runStep.run.status === 'looping';
  const updated = carnet.agents.update(session, name, {
    status: 'running',
    note: null,
    blockedOn: null,
  });
  clearTableOf(carnet, session, name);
  noteTurnRecovered(carnet, agent.id);
  const words = isSpecAgent(agent) ? rebaseSpecJob(carnet, agent, text) : text;
  const message = looping ? `${loopAgain(carnet, agent, runStep)}\n\n${words}` : words;
  const compact = looping ? compactWhen(agent, 'review') : undefined;
  return {
    agent: updated,
    effects: runsAgents(carnet, session)
      ? [{ type: 'wake', agent: agent.id, message, ...(compact ? { compact } : {}) }]
      : [],
  };
}

export const AGENT_STEPS = [
  'answered',
  'applying',
  'applied',
  'tested',
  'committed',
  'pushed',
  'pr',
  'dropped',
  'sent_back',
  'later',
  'later_after',
] as const;
export type AgentStep = (typeof AGENT_STEPS)[number];

export interface StepAgentInput {
  name: string;
  step: AgentStep;
  commit?: string | undefined;
  link?: string | undefined;
  note?: string | undefined;
  next?: OpenAgentStatus | undefined;
  // The agent a later_after waits on.
  after?: string | undefined;
}

export interface StepResult {
  agent: Agent | ClosedAgent;
  step: AgentStep;
  status: AgentStatus;
  sandboxRemoved: boolean;
  // Committed: what taking back its workspace did.
  released?: string | undefined;
  commit?: string | undefined;
  link?: string | undefined;
  // Dropped with changes still applied.
  applied?: boolean | undefined;
  // Applying: reviews of the agent still open.
  untriaged: string[];
  // Later after an agent: the one it waits on.
  laterAfter?: string | undefined;
  // Sent back: the round, and what the agent before is sent.
  sentBack?:
    | {
        target: string;
        round: { used: number; rounds: number };
        message: string;
        server: boolean;
      }
    | undefined;
  effects: AgentEffect[];
}

const APPLY_STEPS: readonly AgentStep[] = [
  'applying',
  'applied',
  'tested',
  'committed',
  'pushed',
  'pr',
];

const DEFAULT_NEXT: Partial<Record<AgentStep, OpenAgentStatus>> = {
  applied: 'test',
  tested: 'test',
};

function clearTableOf(carnet: Carnet, session: string, name: string): void {
  if (tableIsAbout(carnet.table.get(session), name)) carnet.table.clear(session);
}

const PULL_REQUEST_BEFORE = { pushed: 'committed', pr: 'pushed' } as const;

function requirePullRequest(carnet: Carnet, agent: Agent, step: 'pushed' | 'pr'): void {
  const deliver = deliverOf(agent);
  if (deliver?.level !== 'pr' || deliver.target !== 'own') {
    throw new RucherError(
      'DELIVER_INVALID',
      `${agent.name} delivers ${deliver ? deliverText(deliver) : 'no changes'}: ${step} is a step of a pr on its own branch`,
    );
  }
  if (WORKSPACE_PROVIDER.unpublishable(agent)) {
    throw new RucherError(
      'DELIVER_INVALID',
      `${agent.name}'s branch holds your uncommitted work: ${step} would publish it`,
    );
  }
  const before = PULL_REQUEST_BEFORE[step];
  if (!carnet.events.hasAgentEvent(agent.id, before)) {
    throw new RucherError(
      'DELIVER_INVALID',
      `${agent.name} is not ${before} yet: ${step} comes after`,
    );
  }
}

// Where an interactive main would send the agent a message, the server wakes it with that text.
function stepEffects(
  agent: Agent,
  current: Agent | ClosedAgent,
  input: StepAgentInput,
  looping: string | undefined,
): AgentEffect[] {
  if (current.status === 'closed') return [{ type: 'close', agent: agent.id }];
  if (current.status !== 'running' || agent.status === 'running') return [];
  const message =
    agent.status === 'blocked'
      ? [ENVIRONMENT_FIXED_MESSAGE, input.note].filter(Boolean).join('\n\n')
      : (looping ?? input.note ?? GO_ON_MESSAGE);
  const compact = looping ? compactWhen(agent, 'review') : undefined;
  return [{ type: 'wake', agent: agent.id, message, ...(compact ? { compact } : {}) }];
}

export function stillApplied(carnet: Carnet, agentId: number): boolean {
  return carnet.applies.ofAgent(agentId).some((entry) => entry.state === 'applied');
}

/** Puts a waiting agent off: to the end of the queue, or until `after` has handed in or closed. */
export function laterAgent(carnet: Carnet, session: string, name: string, after?: string): Agent {
  const agent = requireOpenAgent(carnet, session, name);
  if (!isUserActionStatus(agent.status)) {
    throw new RucherError(
      'INVALID_STATUS',
      `${name} is not waiting on the user: only a waiting item is put off`,
    );
  }
  if (after === undefined) return carnet.agents.setLater(agent.id, 'plain');
  if (after === name) {
    throw new RucherError('INVALID_INPUT', `${name} cannot wait on itself`);
  }
  const awaited = requireOpenAgent(carnet, session, after);
  if (awaited.status !== 'running' && awaited.status !== 'blocked') {
    throw new RucherError(
      'INVALID_STATUS',
      `${after} is ${awaited.status}, not running or blocked: there is nothing to wait for`,
    );
  }
  return carnet.agents.setLater(agent.id, 'after', after);
}

/** What refuses a step whatever its agent does next. */
export function requireStep(carnet: Carnet, session: string, input: StepAgentInput): Agent {
  const { name, commit, link } = input;
  const agent = requireOpenAgent(carnet, session, name);
  if (APPLY_STEPS.includes(input.step)) {
    requireNotHeld(carnet, session, name, `${input.step}: it is applied once its loop ends`);
  }
  if (input.step === 'applying') {
    if (agentAccess(agent) !== 'isolated') {
      throw new RucherError(
        'INVALID_KIND',
        `${name} is ${kindWord(agent)}: only an agent working in an isolated space is applied`,
      );
    }
    if (skipsApply(agent)) {
      const deliver = deliverOf(agent)!;
      throw new RucherError(
        'DELIVER_INVALID',
        `${name} delivers ${deliverText(deliver)}: its changes are never applied in the main repo`,
      );
    }
  }
  if (input.step === 'committed' && !commit) {
    throw new RucherError('COMMIT_REQUIRED', 'The committed step needs the commit');
  }
  const unapplied =
    input.step === 'committed' && WORKSPACE_PROVIDER.unapplied(carnet, agent, commit);
  if (unapplied) {
    throw new RucherError(
      'INVALID_STATUS',
      `${name}'s work is not known to be in, so it stays open: ${unapplied}. Apply it with agent_apply, or name the commit that holds it unchanged; dropped gives it up`,
    );
  }
  if (input.step === 'pushed' || input.step === 'pr') {
    requirePullRequest(carnet, agent, input.step);
  }
  if (input.step === 'pr' && !link) {
    throw new RucherError('LINK_REQUIRED', 'The pr step needs the PR link');
  }
  return agent;
}

export function step(carnet: Carnet, session: string, input: StepAgentInput): StepResult {
  const { name, commit, link, note } = input;
  const agent = requireStep(carnet, session, input);
  const server = runsAgents(carnet, session);
  const result = (
    current: Agent | ClosedAgent,
    extra: Partial<StepResult> = {},
    looping?: string,
  ): StepResult => ({
    agent: current,
    step: input.step,
    status: current.status,
    sandboxRemoved: 'sandboxRemoved' in current ? current.sandboxRemoved : false,
    untriaged: [],
    effects: server ? stepEffects(agent, current, input, looping) : [],
    ...extra,
  });
  switch (input.step) {
    case 'sent_back': {
      const sent = sendBackRound(carnet, session, name, note);
      const { agent: looper, effects, ...round } = sent;
      return result(looper, { sentBack: { ...round, server }, effects });
    }
    case 'later':
    case 'later_after': {
      if (input.step === 'later_after' && !input.after) {
        throw new RucherError('INVALID_INPUT', 'The later_after step needs the agent to wait on');
      }
      const after = input.step === 'later_after' ? input.after : undefined;
      const updated = laterAgent(carnet, session, name, after);
      return result(updated, { laterAfter: after });
    }
    case 'applying': {
      carnet.table.set(session, { text: `${name} applying` });
      const updated = carnet.agents.update(session, name, {
        status: agent.status,
        note: note ?? null,
        blockedOn: null,
      });
      const untriaged = carnet.agents
        .list(session)
        .filter((other) => other.target === name)
        .map((review) => review.name);
      return result(updated, { untriaged });
    }
    case 'committed': {
      carnet.events.log(session, { type: 'committed', agent: name, commit, note });
      // Committed by hand: what the server applied leaves its stack.
      for (const entry of carnet.applies.ofAgent(agent.id)) {
        if (entry.state === 'applied') carnet.applies.move(entry.id, 'committed');
      }
      const deliver = deliverOf(agent);
      if (deliver?.level === 'pr' && deliver.target === 'own') {
        const updated = carnet.agents.update(session, name, {
          status: 'apply',
          note: `committed ${commit}`,
          blockedOn: null,
        });
        clearTableOf(carnet, session, name);
        return result(updated, { commit });
      }
      const closed = carnet.agents.drop(session, name, `committed ${commit}`);
      clearTableOf(carnet, session, name);
      return result(closed, {
        commit,
        released: WORKSPACE_PROVIDER.release(carnet, closed, commit),
      });
    }
    case 'pushed': {
      carnet.events.log(session, { type: 'pushed', agent: name, note });
      const updated = carnet.agents.update(session, name, {
        status: 'apply',
        note: note ?? 'pushed',
        blockedOn: null,
      });
      clearTableOf(carnet, session, name);
      return result(updated);
    }
    case 'pr': {
      carnet.events.log(session, { type: 'pr', agent: name, link, note });
      const closed = carnet.agents.drop(session, name, `pr ${link}`);
      clearTableOf(carnet, session, name);
      return result(closed, { link });
    }
    case 'dropped': {
      const closed = carnet.agents.drop(session, name, note);
      clearTableOf(carnet, session, name);
      return result(closed, { applied: stillApplied(carnet, agent.id) });
    }
    default: {
      const next =
        input.next ??
        (input.step === 'answered'
          ? agent.status === 'blocked'
            ? 'running'
            : statusAfterAnswers(agent)
          : (DEFAULT_NEXT[input.step] as OpenAgentStatus));
      if (next === 'running' && agent.status !== 'running') {
        refuseOutsideCopy(copyRefusal(carnet, agent));
      }
      carnet.events.log(session, {
        type: input.step,
        agent: name,
        note,
        ...(next === 'running' && agent.status !== 'running' ? { payload: { resumed: true } } : {}),
      });
      const runStep = runStepOf(carnet, agent);
      const out = runStep?.current === true && runStep.run.status === 'looping';
      // A step means the human is handling the agent, so it no longer waits on another one, but
      // for a looper left waiting: that is what says its round is out.
      const updated = carnet.agents.update(session, name, {
        status: next,
        note: note ?? null,
        ...(out && next !== 'running' ? {} : { blockedOn: null }),
      });
      const looping = out && next === 'running';
      const again = runStep && looping ? loopAgain(carnet, agent, runStep) : undefined;
      // Once applied, the agent waits on the human under test, so the Main line lets it show there.
      if (next === 'running' || input.step !== 'answered') clearTableOf(carnet, session, name);
      return result(updated, {}, again);
    }
  }
}
