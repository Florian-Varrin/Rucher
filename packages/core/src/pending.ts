import {
  type Agent,
  deliverablesOf,
  DISCUSS,
  type Discussion,
  type SessionView,
  type TokenLimit,
} from '@rucher/carnet';
import { computedLimit, globalConfigPath, limitPercent } from '@rucher/config';
import { rucherPaths } from '@rucher/system';
import {
  type AnswerEffect,
  LATER,
  type NextOptionData,
  type NextType,
  type PendingEntry,
  type PendingItem,
  type PendingOption,
  type PendingPermission,
  type ApplyEntry,
  type LaunchProposalFields,
} from '@rucher/protocol';
import {
  type GestureAct,
  APPLY_LABELS,
  applyFeedbackHint,
  applyMessage,
  waitsText,
  leftLockText,
  approveLabel,
  blockedText,
  GESTURE_REASONS,
  triedLines,
  blockedTitle,
  WHOLE_PLAN_LABEL,
  ASK_LABELS,
  askTitle,
  commitMessage,
  COMMIT_TEXT,
  countsItems,
  entryWhat,
  findingNote,
  findingTitle,
  permissionTitle,
  PLAN_QUESTION,
  approveStepsLabel,
  SPLIT_LABEL,
  splitNote,
  splitUnavailableLabel,
  acceptStepLabel,
  closedSessionText,
  CLOSED_SESSION_TITLE,
  heldStepText,
  heldStepTitle,
  heldVerifyTitle,
  VERIFY_HELD,
  VERIFY_LABELS,
  JOB_MISSING,
  STEP_LABELS,
  HELD_LABELS,
  heldWhat,
  heldText,
  heldTitle,
  STOPPED_JOB_TITLE,
  FAILED_LABELS,
  failedText,
  failedTitle,
  noRepoPromoteText,
  notTakenUpTitle,
  stoppedJobText,
  waveText,
  waveTitle,
  planApprovedText,
  FREE_TEXT,
  grantsLine,
  handedTitle,
  type HandedType,
  NOTHING_TO_APPLY,
  PENDING_LABELS,
  PENDING_WHAT,
  PERMISSION_CAUSES,
  proposalTitle,
  proposedOutcome,
  routeLabel,
  SESSION_SPEAKER,
  taskLabel,
  LEAD_ITEM_TITLE,
  LEAD_LABELS,
  leadItemText,
  LIMIT_LABELS,
  RAISE_LABELS,
  raiseText,
  raiseTitle,
  noSubstituteLabel,
  substituteLabel,
  substituteText,
  limitText,
  limitTitle,
} from '@rucher/render';
import { promotionNeeds } from './actions/next.ts';
import { runsAgents } from './agent-runtime.ts';
import {
  aimedJobOfProposal,
  jobDestinationMark,
  jobDestinationView,
  proposedView,
} from './destination-views.ts';
import { acceptableStep, sessionSchedules } from './scheduler.ts';
import {
  applyChoices,
  applyWorkedOn,
  resolverOf,
  serverTakes,
  takeUpFailure,
  waitingApply,
} from './apply-choices.ts';
import { applyTries, serverMove } from './apply-tries.ts';
import { FOR_MAIN_SECTIONS, PLAN_SECTIONS } from './brief.ts';
import {
  expectedOf,
  type HeldGesture,
  heldGestures,
  isRunning,
  jobOwner,
  outdated,
  PUSH_TOOL,
} from './gestures.ts';
import { leadState, leadStays, sessionLeaders } from './orchestrator.ts';
import type { Carnet } from './carnet.ts';
import { findingRows } from './finding-routes.ts';
import { findingsView } from './kinds.ts';
import type { LaunchHost } from './launch-suggest.ts';
import { nextOptions } from './next-options.ts';
import { canSplit, type PlanChoice, planChoice, recommendedThenOf } from './plan-choice.ts';
import { questionOptions } from './question-options.ts';
import { reportWithPlan } from './plans.ts';
import { extractSection, firstLines } from './report.ts';
import { jobNumber } from './jobs.ts';
import { oncePerRead, sessionAgents } from './read-cache.ts';
import { heldVerifies } from './verify-rounds.ts';
import { turnFailure } from './turn-failure.ts';
import {
  harnessName,
  heldForTokens,
  stillHeld,
  substituteFor,
  askedSince,
  runName,
  LIMIT_RECOMMENDED,
  limitCause,
  limitType,
  nearHours,
} from './token-limits.ts';
import { lacksRepo, stuckStepText } from './no-repo.ts';
import { isSpecAgent } from './spec-job.ts';
import { overOffered } from './raise-limit.ts';

const EXCERPT_LINES = 8;

/** A permission a runner holds, known to the process that runs it only. */
export type AskedPermission = PendingPermission & { agent: string | null; at: string };

interface Entry {
  item: PendingItem;
  later: boolean;
  blocking?: boolean;
  deferred?: boolean;
}

export interface PendingList {
  items: PendingItem[];
  entries: PendingEntry[];
  // What agents that ask nothing still take.
  aside: PendingItem[];
}

interface Scope {
  carnet: Carnet;
  session: string;
  host: PendingHost;
  jobs: ReadonlyMap<number, { id: number; title: string }>;
  // Only who is to settle the items is asked: what the user would read of them is not made.
  judging?: boolean;
}

const LEAVES: AnswerEffect = { type: 'leaves' };
const STAYS: AnswerEffect = { type: 'stays' };
const works = (text: string): AnswerEffect => ({ type: 'works', text });
const APPLYING = works('Applying…');
const COMMITTING = works('Committing…');
const STARTING = works('Starting…');

// The others leave.
const NEXT_EFFECTS: Partial<Record<NextType, AnswerEffect>> = {
  apply: APPLYING,
  commit: COMMITTING,
  promote: STARTING,
  // It only prepares a launch proposal.
  spawn: STAYS,
  // Its role says later, yet it waits no more.
  'later-after': LEAVES,
};

// Of a held gesture agreed to; the others leave.
const HELD_EFFECTS: Partial<Record<GestureAct, AnswerEffect>> = {
  apply: APPLYING,
  commit: COMMITTING,
  push: works('Pushing…'),
  launch: STARTING,
  promote: STARTING,
};

const STAYING_ROLES: ReadonlySet<PendingOption['role']> = new Set(['later', 'discuss', 'edit']);

function option(
  id: string,
  label: string,
  extra: Partial<Omit<PendingOption, 'id' | 'label'>> = {},
): PendingOption {
  const effect = extra.role && STAYING_ROLES.has(extra.role) ? STAYS : LEAVES;
  return { id, label, recommended: false, role: 'act', turn: false, ask: [], effect, ...extra };
}

// A text in a thread or about a launch proposal settles nothing.
function withTextEffect(item: PendingItem): PendingItem {
  if (item.freeText === null) return item;
  const stays = item.thread !== undefined || item.type === 'proposal';
  return { ...item, freeTextEffect: stays ? STAYS : LEAVES };
}

const LATER_OPTION = option('later', PENDING_LABELS.later, { role: 'later' });
const DISCUSS_OPTION = option(DISCUSS, PENDING_LABELS.discuss, { role: 'discuss' });

function jobOf(scope: Scope, job: number | string | null | undefined) {
  const number = jobNumber(job);
  return number === undefined ? null : (scope.jobs.get(number) ?? null);
}

// What an Allow is decided on, so that every client says it.
function permissionNote({ reason, cause, sessionGrants }: AskedPermission): string | null {
  const lines = [
    reason,
    cause && PERMISSION_CAUSES[cause],
    sessionGrants?.length ? grantsLine(sessionGrants) : undefined,
  ];
  return lines.filter(Boolean).join('\n') || null;
}

function permissionItem(scope: Scope, asked: AskedPermission): PendingItem {
  const agent = asked.agent ? scope.carnet.agents.get(scope.session, asked.agent) : undefined;
  const who = asked.agent ?? SESSION_SPEAKER;
  const base = {
    id: `permission:${asked.id}`,
    author: asked.agent ? ('agent' as const) : ('session' as const),
    agent: asked.agent,
    job: jobOf(scope, agent?.job),
    note: asked.reason ?? null,
    at: asked.at,
  };
  if (asked.question) {
    const { questions } = asked.question;
    const single = questions.length === 1 ? questions[0]! : undefined;
    return {
      ...base,
      type: 'session-question',
      what: PENDING_WHAT['session-question'],
      title: askTitle(who),
      text: questions.map((question) => question.text).join('\n'),
      options: [
        ...(single?.options.map((item, index) => option(`label:${index}`, item.label)) ?? []),
        option('skip', PENDING_LABELS.skip, { role: 'close' }),
      ],
      freeText: single ? FREE_TEXT.own : null,
      question: asked.question,
      detail: null,
    };
  }
  return {
    ...base,
    type: 'permission',
    what: PENDING_WHAT.permission,
    title: permissionTitle(who),
    text: asked.line,
    note: permissionNote(asked),
    options: [
      option('allow', PENDING_LABELS.allow),
      ...(asked.sessionGrants?.length
        ? [option('allow-session', PENDING_LABELS.allowSession)]
        : []),
      option('deny', PENDING_LABELS.deny, { role: 'close' }),
    ],
    freeText: FREE_TEXT.deny,
    detail: { type: 'raw', text: JSON.stringify(asked.raw, null, 2) ?? '' },
  };
}

function threadOf(discussion: Discussion | undefined): PendingItem['thread'] {
  if (!discussion) return undefined;
  const { id, proposal } = discussion;
  return { id, proposal: proposal ? proposedOutcome(proposal) : null };
}

// Once the agent proposes an outcome, the thread is all that is left to settle.
function discussedOptions(discussion: Discussion, options: PendingOption[]): PendingOption[] {
  const { proposal } = discussion;
  if (proposal) {
    const turn = 'decision' in proposal && proposal.decision === 'fixed';
    const effect = 'decision' in proposal && proposal.decision === 'deferred' ? STAYS : LEAVES;
    return [
      option('accept', PENDING_LABELS.accept, { recommended: true, turn, effect }),
      LATER_OPTION,
    ];
  }
  return options.filter((item) => item.role !== 'discuss');
}

function questionEntries(scope: Scope, agent: Agent): Entry[] {
  const { carnet, session } = scope;
  const open = carnet.questions.list(session, agent.name, true);
  const discussions = carnet.discussions.openOf(agent.id);
  return open.map((question) => {
    const discussion = discussions.find(
      (item) => item.item === 'question' && item.n === question.n,
    );
    const options = [
      ...questionOptions(question).flatMap((item, index) =>
        item.answer === null || item.answer === LATER
          ? []
          : [option(`answer:${index}`, item.label, { recommended: item.recommended })],
      ),
      DISCUSS_OPTION,
      LATER_OPTION,
    ];
    const thread = threadOf(discussion);
    return {
      later: false,
      item: {
        id: `question:${agent.id}:${question.n}`,
        type: 'question',
        what: PENDING_WHAT.question,
        author: 'agent',
        agent: agent.name,
        job: jobOf(scope, agent.job),
        title: askTitle(agent.name),
        text: question.text,
        note: question.context,
        options: discussion ? discussedOptions(discussion, options) : options,
        freeText: discussion ? FREE_TEXT.thread(agent.name) : FREE_TEXT.answer(agent.name),
        ...(thread ? { thread } : {}),
        detail: agent.reportPath ? { type: 'report', agent: agent.name } : null,
        at: agent.statusSince,
      },
    };
  });
}

function findingEntries(scope: Scope, agent: Agent): Entry[] {
  const { carnet, session } = scope;
  const view = findingsView(carnet, session, agent.name);
  const discussions = carnet.discussions.openOf(agent.id);
  const target = agent.target ? carnet.agents.get(session, agent.target) : undefined;
  const origin = target && target.status !== 'closed' ? target.name : undefined;
  return findingRows(view.open, view.all, view)
    .sort((left, right) => left.n - right.n)
    .map((finding) => {
      const discussion = discussions.find(
        (item) => item.item === 'finding' && item.n === finding.n,
      );
      const options = [
        ...finding.routeOptions
          .filter((route) => route.decision !== 'ignored')
          .map((route) =>
            option(`route:${route.route}`, routeLabel(route.label ?? route.route), {
              recommended: route.route === finding.recommendedRoute,
              turn: route.decision === 'fixed',
            }),
          ),
        option('dismiss', PENDING_LABELS.dismiss, { role: 'close' }),
        DISCUSS_OPTION,
        LATER_OPTION,
      ];
      const thread = threadOf(discussion);
      return {
        later: finding.decision === 'deferred' && !discussion,
        blocking: finding.severity === 'blocking',
        deferred: finding.decision === 'deferred',
        item: {
          id: `finding:${agent.id}:${finding.n}`,
          type: 'finding',
          what: PENDING_WHAT.finding,
          author: 'agent',
          agent: agent.name,
          job: jobOf(scope, agent.job),
          title: findingTitle(agent.name, finding.n, finding.total),
          text: finding.text,
          note: findingNote(finding.location, finding.fix),
          options: discussion ? discussedOptions(discussion, options) : options,
          freeText: discussion
            ? FREE_TEXT.thread(agent.name)
            : FREE_TEXT.finding(origin ?? SESSION_SPEAKER.toLowerCase()),
          ...(thread ? { thread } : {}),
          detail: { type: 'triage', agent: agent.name },
          at: agent.statusSince,
        },
      };
    });
}

export const nextOptionId = ({ type, kind, after, target, destination }: NextOptionData): string =>
  ['next', type, kind ?? after ?? target, destination].filter(Boolean).join(':');

function promotionAsk(scope: Scope, agent: Agent, next: NextOptionData): PendingOption['ask'] {
  let needs: ReturnType<typeof promotionNeeds>;
  try {
    needs = promotionNeeds(scope.carnet, scope.session, agent, next, scope.host);
  } catch {
    // The reply says why it cannot start; the list still shows.
    return [];
  }
  return [
    ...(needs.repos
      ? [{ field: 'repo' as const, label: ASK_LABELS.repo, choices: needs.repos }]
      : []),
    ...(needs.mission ? [{ field: 'mission' as const, label: ASK_LABELS.mission }] : []),
  ];
}

// A promotion that has no repository to work in.
function lacksRepoFor(carnet: Carnet, next: NextOptionData): boolean {
  if (next.type !== 'promote') return false;
  return carnet.kinds().resolved.has(next.kind!)
    ? lacksRepo(carnet, carnet.kindDefinition(next.kind!))
    : false;
}

function nextPendingOption(
  scope: Scope,
  agent: Agent,
  next: NextOptionData,
  approve: { several: boolean } | undefined,
): PendingOption {
  const label =
    approve && next.type === 'promote' && next.label !== WHOLE_PLAN_LABEL
      ? approveLabel(approve.several ? next.kind : undefined)
      : next.label;
  const role =
    next.type === 'close'
      ? 'close'
      : next.type === 'later' || next.type === 'later-after'
        ? 'later'
        : 'act';
  const ask =
    next.type === 'promote' && !lacksRepoFor(scope.carnet, next)
      ? promotionAsk(scope, agent, next)
      : next.type === 'send-back' && !next.round
        ? [{ field: 'text' as const, label: ASK_LABELS.rework(next.target!) }]
        : [];
  const blocked = lacksRepoFor(scope.carnet, next);
  // Outside a loop round, only the target goes back to work.
  const effect = next.type === 'send-back' && !next.round ? STAYS : NEXT_EFFECTS[next.type];
  return option(nextOptionId(next), label, {
    ...(effect ? { effect } : {}),
    ...(blocked ? { unavailable: true } : {}),
    ...(next.confirm ? { confirm: next.confirm } : {}),
    recommended: next.recommended && !blocked,
    role,
    turn:
      next.type === 'summarize' ||
      ((next.type === 'apply' || next.type === 'commit') &&
        !serverTakes(scope.carnet, scope.session, agent, next.type)),
    ask,
  });
}

function excerpt(carnet: Carnet, agent: Agent, type: HandedType): string {
  if (type === 'commit') return COMMIT_TEXT;
  if (type === 'blocked') return agent.blockedCause ?? '';
  const report = reportWithPlan(carnet, agent);
  const names =
    type === 'plan'
      ? ['understanding', ...PLAN_SECTIONS]
      : type === 'apply'
        ? ['done']
        : FOR_MAIN_SECTIONS;
  const section = report === undefined ? undefined : extractSection(report, names);
  return plain(firstLines(section, EXCERPT_LINES)).join('\n') || (agent.task ?? '');
}

// Drops the Markdown marks, which fenced lines keep: there they are code.
function plain(lines: readonly string[]): string[] {
  let fence: string | undefined;
  return lines.flatMap((line) => {
    const mark = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      if (!mark?.startsWith(fence)) return [line];
      fence = undefined;
      return [];
    }
    fence = mark;
    return mark ? [] : [plainMarks(line.replace(/^#{1,6}\s+/, ''))];
  });
}

// A link or an image, its address holding at most one level of parentheses.
const LINK = /!?\[([^\]]*)\]\((?:[^()\s]|\([^()\s]*\))*\)/g;

function unmarked(text: string): string {
  return text
    .replace(LINK, '$1')
    .replace(/\*\*(?=\S)(.*?\S)\*\*/g, '$1')
    .replace(/(?<![\w.])__(?=\S)((?:(?!__).)*?\S)__(?![\w(]|\.\w)/g, '$1')
    .replace(/(^|[^\w*/])\*(?=[^\s*/.])([^*]*?[^\s*/])\*(?![\w*])/g, '$1$2');
}

// Code spans and escaped characters are kept as written, without what marks them.
function plainMarks(line: string): string {
  const kept: string[] = [];
  const hidden = line.replace(
    /(?<![\\`])(`+)(?!`)(.+?)(?<!`)\1(?!`)|\\([\\`*_[\]()#+.!|-])/g,
    (_, _ticks, code: string | undefined, escaped: string | undefined) =>
      `\0${kept.push(code?.trim() ?? escaped!) - 1}\0`,
  );
  // oxlint-disable-next-line no-control-regex
  return unmarked(hidden).replace(/\0(\d+)\0/g, (_, index: string) => kept[Number(index)]!);
}

function handedType(agent: Agent, options: readonly NextOptionData[]): HandedType {
  if (agent.status === 'blocked') return 'blocked';
  if (agent.status === 'test') return 'commit';
  if (options.some((item) => item.type === 'apply')) return 'apply';
  return deliverablesOf(agent).includes('plan') ? 'plan' : 'report';
}

// The gesture that gives each step its own agent: approving them, else having them written.
function planOption(
  agent: Agent,
  plan: PlanChoice,
  offered: readonly PendingOption[],
  destination: string | undefined,
): PendingOption | undefined {
  const approve = `${APPROVE_OPTION}${destination ? `${destination}:` : ''}${plan.version}`;
  if (plan.approvable?.noRepo) {
    return option(approve, approveStepsLabel(plan.approvable.steps), {
      unavailable: true,
      effect: STARTING,
    });
  }
  if (plan.approvable) {
    return option(approve, approveStepsLabel(plan.approvable.steps), {
      effect: STARTING,
      recommended: plan.several || !offered.some((entry) => entry.recommended),
    });
  }
  if (!plan.split) return undefined;
  return canSplit(agent)
    ? option(SPLIT_OPTION, SPLIT_LABEL, { recommended: true })
    : option(SPLIT_OPTION, splitUnavailableLabel(agent.name), { unavailable: true });
}

function handedItem(scope: Scope, agent: Agent, options: readonly NextOptionData[]): PendingItem {
  const holder = agent.status === 'apply' ? waitingApply(scope.carnet, agent.id)?.waitsFor : null;
  // An apply under way or queued: still changes to apply, with nothing to start.
  const queued = agent.status === 'apply' && waitingApply(scope.carnet, agent.id) !== undefined;
  const type = queued ? 'apply' : handedType(agent, options);
  const head = {
    id: `agent:${agent.id}`,
    type,
    what: PENDING_WHAT[type],
    author: 'agent' as const,
    agent: agent.name,
    job: jobOf(scope, agent.job),
    at: agent.statusSince,
  };
  if (scope.judging) {
    return { ...head, title: '', text: '', note: null, options: [], freeText: null, detail: null };
  }
  const destination =
    type === 'plan' && agent.job !== null
      ? jobDestinationView(scope.carnet, scope.session, agent.job)
      : undefined;
  const promotions = options.filter((item) => item.type === 'promote');
  const plan =
    type === 'plan' ? planChoice(scope.carnet, scope.session, agent, scope.host) : undefined;
  // With steps to approve on their own, a promotion does not stand for the approval.
  const approve =
    type === 'plan' && !plan?.approvable && !plan?.approved && !plan?.split
      ? { several: promotions.length > 1 }
      : undefined;
  const served = runsAgents(scope.carnet, scope.session);
  const accepts =
    served && !scope.host.closed ? acceptableStep(scope.carnet, scope.session, agent) : undefined;
  const offered = options
    .map((next) => nextPendingOption(scope, agent, next, approve))
    .map((entry) => (accepts || plan?.several ? { ...entry, recommended: false } : entry));
  if (accepts) {
    offered.unshift(
      option(STEP_OPTION.accept, acceptStepLabel(accepts.next), {
        recommended: !plan?.several,
        effect: STARTING,
      }),
    );
  }
  const mark =
    plan && agent.job !== null
      ? jobDestinationMark(scope.carnet, scope.session, agent.job)
      : undefined;
  const steps = plan && planOption(agent, plan, offered, mark);
  const spec =
    agent.status === 'review' && isSpecAgent(agent) ? scope.carnet.specs.pending(agent) : undefined;
  if (spec) {
    offered.unshift(
      option(SPEC_OPTION, PENDING_LABELS.accept, {
        recommended: !spec.blocked,
        ...(spec.blocked ? { unavailable: true } : {}),
      }),
    );
    for (const entry of offered.slice(1)) entry.recommended = false;
  }
  const text = excerpt(scope.carnet, agent, type);
  const left = scope.carnet.applies.leftLock(agent);
  const reason = left
    ? leftLockText(left.repo, left.operation)
    : holder
      ? waitsText(holder)
      : agent.nothingToApply
        ? NOTHING_TO_APPLY
        : (recommendedThenOf(scope.carnet, agent)?.reason ?? null);
  const stuck = promotions.find((next) => lacksRepoFor(scope.carnet, next));
  const noRepo =
    plan?.approvable?.noRepo ??
    (stuck && noRepoPromoteText(stuck.kind!, scope.carnet.workspace!.name));
  return {
    ...head,
    ...(destination ? { destination } : {}),
    title: handedTitle(agent.name, type, type !== 'blocked' && options[0]?.type === 'resume'),
    text: spec
      ? spec.text
      : type !== 'plan'
        ? text
        : plan?.approved
          ? planApprovedText(plan.approved)
          : PLAN_QUESTION,
    note:
      type === 'plan'
        ? [
            noRepo,
            text,
            plan?.approvable?.notes,
            served && plan?.split && splitNote(plan.split.problems),
            reason,
          ]
            .filter(Boolean)
            .join('\n\n') || null
        : [spec?.blocked, ...(spec?.notes ?? []), noRepo, reason].filter(Boolean).join('\n\n') ||
          null,
    options: steps ? [steps, ...offered] : offered,
    freeText: type === 'blocked' ? FREE_TEXT.resume(agent.name) : FREE_TEXT.changes(agent.name),
    detail: agent.reportPath
      ? { type: type === 'plan' ? 'plan' : 'report', agent: agent.name }
      : null,
    ...(plan ? { version: plan.version } : {}),
  };
}

export const APPLY_OPTION = 'apply:';
export const SPEC_OPTION = 'spec:accept';
// Followed by the version of the plan it approves.
export const APPROVE_OPTION = 'approve:';
export const SPLIT_OPTION = 'plan:split';

// Sent back and handed in since: nothing but the server has to move it.
function takingUp(carnet: Carnet, agent: Agent): boolean {
  if (agent.status !== 'apply' || agent.pendingStatus || carnet.serverGone) return false;
  const entry = waitingApply(carnet, agent.id);
  if (entry && serverMove(carnet, agent.session, agent, entry)) return true;
  if (entry?.state !== 'sent-back' || resolverOf(carnet, agent.session, agent)) return false;
  return applyWorkedOn(carnet, agent, entry);
}

// A blocked apply, or one sent back that nobody works on, in place of what the agent handed in.
function applyItem(scope: Scope, agent: Agent): PendingItem | undefined {
  const { carnet, session } = scope;
  if (agent.status !== 'apply' || agent.pendingStatus || !runsAgents(carnet, session)) return;
  const entry = waitingApply(carnet, agent.id);
  if (!entry || (entry.state === 'sent-back' && resolverOf(carnet, session, agent))) return;
  if (takingUp(carnet, agent)) return;
  return blockedApplyItem(scope, agent, entry);
}

function blockedApplyItem(scope: Scope, agent: Agent, entry: ApplyEntry): PendingItem | undefined {
  const { carnet } = scope;
  const choices = applyChoices(entry, agent.status === 'closed');
  if (!choices.length) return;
  const tries = applyTries(agent, entry.id);
  const files = [...new Set(entry.blocked?.flatMap((block) => block.files))];
  const failure = entry.state === 'sent-back' ? takeUpFailure(carnet, agent) : undefined;
  return {
    id: `agent:${agent.id}`,
    type: 'apply',
    what: PENDING_WHAT.apply,
    author: 'agent',
    agent: agent.name,
    job: jobOf(scope, agent.job),
    title: failure ? notTakenUpTitle(agent.name) : blockedTitle(agent.name, entry.blocked),
    text: failure ?? [blockedText(entry.blocked), ...triedLines(tries)].join('\n'),
    note: files.join('\n') || null,
    options: choices.map((choice, index) =>
      option(`${APPLY_OPTION}${choice}`, APPLY_LABELS[choice], {
        recommended: index === 0,
        role: choice === 'cancel' ? 'close' : 'act',
        turn: choice === 'send-back',
        ...(choice === 'retry' || choice === 'apply-anyway' ? { effect: APPLYING } : {}),
        // An open agent still has its changes to apply.
        ...(choice === 'cancel' && agent.status !== 'closed' ? { effect: STAYS } : {}),
      }),
    ),
    freeText: choices.includes('send-back') ? applyFeedbackHint(agent.name) : null,
    detail: agent.reportPath ? { type: 'report', agent: agent.name } : null,
    at: stuckSince(carnet, agent, entry),
  };
}

// Its owner's time runs from the block, which may come long after the hand-in.
function stuckSince(carnet: Carnet, agent: Agent, { id }: ApplyEntry): string {
  const moved = [...carnet.applies.blocked(), ...carnet.applies.sentBack()].find(
    (one) => one.id === id,
  );
  return moved && moved.at > agent.statusSince ? moved.at : agent.statusSince;
}

// Whether an agent that waits has an item: the server moves the others by itself.
export function isListed(carnet: Carnet, agent: Agent): boolean {
  // Its apply is queued again as soon as the server gets to it.
  return !takingUp(carnet, agent) && !carnet.applies.underWay(agent);
}

// Nobody is left to move the blocked apply of a closed agent once the server could not.
function closedApplyEntries(scope: Scope): Entry[] {
  const { carnet, session } = scope;
  if (!runsAgents(carnet, session)) return [];
  return carnet.applies.blocked().flatMap(({ id }) => {
    const entry = carnet.applies.get(id)!;
    if (entry.session !== session) return [];
    const agent = carnet.agents.byId(carnet.applies.agentId(id)!)!;
    if (agent.status !== 'closed' || applyTries(agent, id).stuck === undefined) return [];
    const item = blockedApplyItem(scope, agent, entry);
    return item ? [{ item, later: false }] : [];
  });
}

function openHeld(carnet: Carnet, session: string): HeldGesture[] {
  return heldGestures(carnet, session).filter((held) => !outdated(carnet, session, held));
}

// A held close or commit asks about what was handed in already: one decision, one item.
function asksAbout(held: HeldGesture): (item: PendingItem) => boolean {
  const named = new Set(held.agents.map(({ id }) => `agent:${id}`));
  if (held.tool === 'agent_drop') return (item) => item.type === 'report' && named.has(item.id);
  if (held.act !== 'commit') return () => false;
  // The end of a job names no agent.
  return (item) =>
    item.type === 'commit' && (named.size ? named.has(item.id) : item.job?.id === held.job);
}

function askedAbout(carnet: Carnet, session: string): ((item: PendingItem) => boolean) | undefined {
  if (!runsAgents(carnet, session)) return undefined;
  // One being made still answers for them.
  const asks = openHeld(carnet, session).map(asksAbout);
  return asks.length ? (item) => asks.some((about) => about(item)) : undefined;
}

/** What a refused gesture was asked about is the user's at once: nothing else calls them to it. */
export function passUpRefused(carnet: Carnet, session: string, held: HeldGesture): void {
  for (const item of pendingItems(carnet, session, []).filter(asksAbout(held))) {
    carnet.passedUp.mark(session, item.id, {
      by: held.by === 'orchestrator' ? 'orchestrator' : 'main',
      why: GESTURE_REASONS.refused,
    });
  }
}

// What waits with no gesture of an agent behind it.
function serverEntries(scope: Scope): Entry[] {
  return [
    ...heldEntries(scope),
    ...closedApplyEntries(scope),
    ...proposalEntries(scope),
    ...stepEntries(scope),
    ...failedEntries(scope),
    ...leadEntries(scope),
    ...limitEntries(scope),
    ...raiseEntries(scope),
  ];
}

export interface WaitingEntry {
  // The agent whose row stands for it; null when a title does.
  agent: string | null;
  title: string | null;
  later: boolean;
}

/**
 * Who and what the entries of the pending list are, without making what an agent's row already says.
 */
export function waitingEntries(carnet: Carnet, view: SessionView, closed: boolean): WaitingEntry[] {
  const session = view.id;
  const asked = askedAbout(carnet, session);
  // Else only an agent to apply may have no item: the others are not read again.
  const reread = asked || view.waiting.some(({ status }) => status === 'apply');
  const byName = new Map(
    reread ? carnet.agents.list(session).map((agent) => [agent.name, agent]) : [],
  );
  const askedAlready = (name: string) => {
    const items = carnet.unjudged(() => agentItems(carnet, byName.get(name)!));
    return items.length > 0 && items.every(asked!);
  };
  const rows = view.waiting.filter(
    ({ name, status }) =>
      (status !== 'apply' || isListed(carnet, byName.get(name)!)) && !(asked && askedAlready(name)),
  );
  const agents = rows.map(({ name, later }) => ({
    agent: name,
    title: null,
    later: later === 'plain',
  }));
  const shown = new Set<string | null>(rows.map(({ name }) => name));
  const others = besideEntries(carnet, session, closed).filter(
    ({ item }) => !shown.has(item.agent),
  );
  const titled = others
    .filter(({ item }) => item.expected?.who !== 'owner')
    .map(({ item, later }) => ({ agent: null, title: item.title, later }));
  const all = [...agents, ...titled];
  return [...all.filter((entry) => !entry.later), ...all.filter((entry) => entry.later)];
}

function agentEntries(scope: Scope, agent: Agent): Entry[] {
  if (!isListed(scope.carnet, agent)) return [];
  const options = nextOptions(scope.carnet, scope.session, agent);
  const later = agent.later === 'plain';
  const apply = applyItem(scope, agent);
  const entries = options.some((item) => item.type === 'answer')
    ? questionEntries(scope, agent)
    : options.some((item) => item.type === 'triage')
      ? findingEntries(scope, agent)
      : apply
        ? [{ item: apply, later: false }]
        : options.length > 0
          ? [{ item: handedItem(scope, agent, options), later: false }]
          : [];
  return later ? entries.map((entry) => ({ ...entry, later })) : entries;
}

// A job that delivers to a branch takes the launch there, whatever the proposal says.
function proposalDestination(
  { carnet, session }: Scope,
  fields: LaunchProposalFields,
): Pick<PendingItem, 'destination'> {
  const job = aimedJobOfProposal(carnet, session, fields);
  const destination =
    job === undefined
      ? fields.destination && proposedView(carnet, fields.destination)
      : jobDestinationView(carnet, session, job);
  return destination ? { destination } : {};
}

function proposalEntries(scope: Scope): Entry[] {
  return scope.carnet.launchProposals
    .open(scope.session)
    .filter((proposal) => proposal.status === 'ready' && proposal.fields)
    .map((proposal) => {
      const fields = proposal.fields!;
      return {
        later: proposal.laterAt !== null,
        item: {
          id: `proposal:${proposal.id}`,
          type: 'proposal',
          what: PENDING_WHAT.proposal,
          author: 'session',
          agent: null,
          job: jobOf(scope, fields.job),
          ...proposalDestination(scope, fields),
          title: proposalTitle(fields.name),
          text: taskLabel(fields.task),
          note: proposal.problem,
          options: [
            option('launch', PENDING_LABELS.launch, { recommended: true, effect: STARTING }),
            option('edit', PENDING_LABELS.edit, { role: 'edit' }),
            option('dismiss', PENDING_LABELS.dismiss, { role: 'close' }),
            LATER_OPTION,
          ],
          freeText: FREE_TEXT.proposal,
          detail: { type: 'raw', text: fields.mission ?? fields.task },
          at: proposal.createdAt,
        },
      };
    });
}

// In a session the server does not run, only what Carnet completes alone: the rest needs whoever
// runs it.
function recordOnly(item: PendingItem): PendingItem {
  const answers = item.type === 'question';
  // A routed finding would be recorded with nobody told: it stays for the session's own triage.
  const kept = item.options.filter((entry) =>
    answers ? entry.role !== 'discuss' : entry.role === 'close' || entry.role === 'later',
  );
  const { thread, ...rest } = item;
  return {
    ...rest,
    options: kept.map((entry) => ({ ...entry, turn: false, ask: [] })),
    freeText: answers && !thread ? item.freeText : null,
  };
}

// The session already has that gesture's text, so the item does not wait.
function actedOn(item: PendingItem, acting: readonly string[]): boolean {
  if (item.type === 'apply') return acting.includes(applyMessage(item.agent!));
  if (item.type === 'commit') return acting.includes(commitMessage(item.agent!));
  return false;
}

function entriesOf(items: readonly PendingItem[], found: readonly Entry[]): PendingEntry[] {
  const idsOf = (flag: 'blocking' | 'deferred') =>
    new Set(found.filter((entry) => entry[flag]).map((entry) => entry.item.id));
  const blocking = idsOf('blocking');
  const deferred = idsOf('deferred');
  const groups = new Map<string, PendingItem[]>();
  for (const item of items) {
    const key =
      countsItems(item.type) && item.agent ? item.id.slice(0, item.id.lastIndexOf(':')) : item.id;
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return [...groups].map(([id, group]) => {
    const { type, what } = group[0]!;
    const blockers = group.filter((item) => blocking.has(item.id)).length;
    return {
      id,
      items: group.map((item) => item.id),
      count: group.length,
      blocking: blockers,
      what:
        entryWhat(
          type,
          group.length,
          blockers,
          group.filter((item) => deferred.has(item.id)).length,
        ) ?? what,
    };
  });
}

// What an agent that asks nothing still takes; there is nothing to put off.
function asideItem(scope: Scope, name: string): PendingItem {
  const agent = scope.carnet.agents.require(scope.session, name);
  const item = handedItem(scope, agent, nextOptions(scope.carnet, scope.session, agent));
  return { ...item, options: item.options.filter((entry) => entry.role !== 'later') };
}

export const FAILED_OPTION = { resume: 'next:resume', close: 'next:close' } as const;

function failedEntry(scope: Scope, agent: Agent): Entry | undefined {
  // An orchestrator that fails is restarted, then said to be gone.
  if (agent.role === 'orchestrator') return undefined;
  const failure = turnFailure(scope.carnet, agent);
  if (!failure) return undefined;
  return {
    later: false,
    item: {
      id: `agent:${agent.id}`,
      type: 'failed',
      what: PENDING_WHAT.failed,
      author: 'server',
      agent: agent.name,
      job: jobOf(scope, agent.job),
      title: failedTitle(agent.name),
      text: failedText(failure.cause),
      note: null,
      options: [
        option(FAILED_OPTION.resume, FAILED_LABELS.resume, { recommended: true }),
        option(FAILED_OPTION.close, FAILED_LABELS.close, { role: 'close' }),
      ],
      freeText: FREE_TEXT.resume(agent.name),
      detail: null,
      at: failure.at,
    },
  };
}

function failedEntries(scope: Scope): Entry[] {
  const { carnet, session } = scope;
  if (!runsAgents(carnet, session)) return [];
  return sessionAgents(carnet, session).flatMap((agent) => failedEntry(scope, agent) ?? []);
}

/** Who is to settle each agent whose turn failed, by name. */
export function failedTurns(carnet: Carnet, session: string) {
  const jobs = new Map(carnet.jobs.list(session).map(({ id, title }) => [id, { id, title }]));
  const scope: Scope = { carnet, session, host: { forkUnavailable: null }, jobs };
  return new Map(
    failedEntries(scope).map(({ item }) => {
      const agent = carnet.agents.require(session, item.agent!);
      return [agent.name, carnet.failedExpected(agent) ?? ('user' as const)];
    }),
  );
}

/** The job's owner, when it is to settle an agent's failed turn. */
export function failedExpected(
  carnet: Carnet,
  agent: Agent,
): 'orchestrator' | 'session' | undefined {
  const { session } = agent;
  if (agent.job === null || !runsAgents(carnet, session)) return undefined;
  const jobs = new Map(carnet.jobs.list(session).map(({ id, title }) => [id, { id, title }]));
  const scope: Scope = { carnet, session, host: { forkUnavailable: null }, jobs };
  const item = failedEntry(scope, agent)?.item;
  if (!item) return undefined;
  judge(carnet, session, [item]);
  return item.expected?.who === 'owner' ? jobOwner(carnet, session, agent.job) : undefined;
}

export const STEP_OPTION = {
  start: 'step:start',
  skip: 'step:skip',
  accept: 'step:accept',
} as const;
export const CONFIRM_OPTION = 'wave:start';
export const RESUME_OPTION = 'job:resume';
export const VERIFY_OPTION = { fixed: 'verify:fixed', ignored: 'verify:ignored' } as const;

// What the steps of approved plans wait for.
function stepEntries(scope: Scope): Entry[] {
  const { carnet, session } = scope;
  if (!runsAgents(carnet, session)) return [];
  return sessionSchedules(carnet, session).flatMap((schedule) => {
    const { job, held, left, start, confirm, blocked } = schedule;
    const created = () => carnet.jobs.require(session, job).createdAt;
    const item = (
      id: string,
      title: string,
      text: string,
      options: PendingOption[],
      at = created(),
    ): Entry => ({
      later: false,
      item: {
        id,
        type: 'blocked',
        what: 'step',
        author: 'server',
        agent: null,
        job: jobOf(scope, job),
        title,
        text,
        note: null,
        options,
        freeText: null,
        detail: null,
        at,
      },
    });
    const since = (step: string) =>
      carnet.steps.list(job).find((row) => row.step.id === step)?.updatedAt;
    const heldSince = (agent: Agent) =>
      carnet.mainContext
        .list(session, { kinds: [VERIFY_HELD] })
        .findLast((line) => line.agentId === agent.id)?.createdAt ?? agent.statusSince;
    return [
      ...blocked.map(({ step, reason, holds }) => {
        const frozen = carnet.steps.frozen(job).find((one) => one.step.id === step)!;
        // Starting it again cannot work until the workspace changes.
        const stuck = stuckStepText(carnet, session, frozen);
        const why = stuck ?? reason;
        return item(
          `step:${job}:${step}`,
          heldStepTitle(step),
          heldStepText(why, holds),
          [
            ...(stuck
              ? []
              : [
                  option(STEP_OPTION.start, STEP_LABELS.start, {
                    recommended: true,
                    effect: STARTING,
                  }),
                ]),
            option(STEP_OPTION.skip, STEP_LABELS.skip, { role: 'close' }),
          ],
          since(step),
        );
      }),
      ...heldVerifies(carnet, session, job).map(({ step, agent, why, findings }) =>
        item(
          `verify:${job}:${step}`,
          heldVerifyTitle(agent.name),
          [...why, JOB_MISSING.verify(agent.name, findings).client].join(' '),
          [
            option(VERIFY_OPTION.fixed, VERIFY_LABELS.fixed),
            option(VERIFY_OPTION.ignored, VERIFY_LABELS.ignored, { role: 'close' }),
          ],
          heldSince(agent),
        ),
      ),
      ...(confirm
        ? [
            item(`wave:${job}:${confirm.wave}`, waveTitle(confirm.wave), waveText(confirm.steps), [
              option(CONFIRM_OPTION, STEP_LABELS.confirm, { recommended: true, effect: STARTING }),
            ]),
          ]
        : []),
      ...(scope.host.closed && start.length > 0
        ? [item(`closed:${job}`, CLOSED_SESSION_TITLE, closedSessionText(start), [])]
        : []),
      ...(held && left > 0
        ? [
            item(
              `job:${job}`,
              STOPPED_JOB_TITLE,
              stoppedJobText(left),
              [option(RESUME_OPTION, STEP_LABELS.resume, { recommended: true, effect: STARTING })],
              carnet.steps.holding(session, job)?.at,
            ),
          ]
        : []),
    ];
  });
}

export const HELD_OPTION = { run: 'gesture:run', refuse: 'gesture:refuse' } as const;

// The report a held close would put away, to be read before answering.
function closedReport(carnet: Carnet, held: HeldGesture): PendingItem['detail'] {
  if (held.tool !== 'agent_drop' || held.agents.length !== 1) return null;
  const agent = carnet.agents.byId(held.agents[0]!.id);
  return agent?.reportPath ? { type: 'report', agent: agent.name } : null;
}

// The gestures of an owner that wait for the user.
function heldEntries(scope: Scope): Entry[] {
  const { carnet, session } = scope;
  if (!runsAgents(carnet, session)) return [];
  const shown = openHeld(carnet, session).filter(({ id }) => !isRunning(session, id));
  return shown.map((held) => {
    const agents = held.agents.map(({ name }) => name);
    const steps =
      held.job === null
        ? []
        : carnet.steps
            .views(session, held.job)
            .filter((view) => view.agent !== null && agents.includes(view.agent))
            .map((view) => view.step.id);
    const what = heldWhat(held.act, held.subjects);
    const effect = held.args['unapply'] ? works('Taking back…') : HELD_EFFECTS[held.act];
    return {
      later: false,
      item: {
        id: `gesture:${held.id}`,
        type: 'blocked' as const,
        what,
        author: 'server' as const,
        agent: null,
        job: jobOf(scope, held.job),
        title: heldTitle(held.act, held.subjects),
        text:
          held.tool === PUSH_TOOL ? held.why : heldText({ ...held, agents: held.subjects, steps }),
        note: null,
        options: [
          option(HELD_OPTION.run, HELD_LABELS.run(what), {
            recommended: held.args['wary'] !== true,
            ...(effect ? { effect } : {}),
          }),
          option(HELD_OPTION.refuse, HELD_LABELS.refuse, { role: 'close' }),
        ],
        freeText: null,
        detail: closedReport(carnet, held),
        at: held.at,
      },
    };
  });
}

export const LEAD_OPTION = { replace: 'lead:new', session: 'lead:session' } as const;

// One a token limit holds still leads: its limit has its own question.
const stayedStopped = (lead: Agent) => leadStays(lead) && leadState(lead) !== 'held';

// A job whose orchestrator stays stopped.
function leadEntries(scope: Scope): Entry[] {
  const { carnet, session } = scope;
  if (!runsAgents(carnet, session)) return [];
  return sessionLeaders(carnet, session)
    .filter(stayedStopped)
    .map((lead) => ({
      later: false,
      item: {
        id: `lead:${lead.job}`,
        type: 'blocked' as const,
        what: 'orchestrator',
        author: 'server' as const,
        agent: null,
        job: jobOf(scope, lead.job!),
        title: LEAD_ITEM_TITLE,
        text: leadItemText(lead.name, lead.stopped!.cause),
        note: null,
        options: [
          option(LEAD_OPTION.replace, LEAD_LABELS.replace, {
            recommended: true,
            effect: STARTING,
          }),
          option(LEAD_OPTION.session, LEAD_LABELS.session, { role: 'close' }),
        ],
        freeText: null,
        detail: null,
        at: lead.stopped!.since,
      },
    }));
}

export const LIMIT_OPTION = {
  nothing: 'limit:nothing',
  wait: 'limit:wait',
  substitute: 'limit:substitute',
} as const;

function limitSubstitute(
  carnet: Carnet,
  limit: TokenLimit,
): { option: PendingOption; text: string } {
  const subjects = carnet.tokenLimits
    .holds()
    .filter((hold) => hold.limit === limit.id && stillHeld(carnet, hold))
    .map(({ subject }) => subject.split(':') as [string, string]);
  const replaced = new Map<string, string[]>();
  const waiting: string[] = [];
  const reasons: string[] = [];
  const agents = subjects.flatMap(([kind, id]) =>
    kind === 'agent' ? [carnet.agents.byId(Number(id))!] : [],
  );
  for (const agent of agents) {
    const found = askedSince(carnet, agent) ? substituteFor(carnet, limit, agent) : undefined;
    if (found && 'run' in found) {
      const name = runName(found.run);
      replaced.set(name, [...(replaced.get(name) ?? []), agent.name]);
    } else {
      waiting.push(agent.name);
      reasons.push(found?.reason ?? 'nothing was asked of a paused agent since it handed in');
    }
  }
  // Before any agent is held, the model the limit names stands for them.
  if (agents.length === 0) {
    const found = substituteFor(carnet, limit, {
      harness: limit.harness,
      model: limit.models[0],
    });
    if ('run' in found) replaced.set(runName(found.run), []);
    else reasons.push(found.reason);
  }
  const sessions = subjects.filter(([kind]) => kind === 'session').length;
  if (sessions > 0) waiting.unshift(sessions > 1 ? `${sessions} sessions` : 'the session');
  if (replaced.size === 0) {
    const label = noSubstituteLabel(reasons[0]!);
    return { option: option(LIMIT_OPTION.substitute, label, { unavailable: true }), text: '' };
  }
  return {
    option: option(LIMIT_OPTION.substitute, substituteLabel([...replaced.keys()])),
    text: substituteText(replaced, waiting, limit.until !== null),
  };
}

// Greyed out, Substitute comes last.
function limitOptions(
  substitute: PendingOption | undefined,
  offered: readonly ('wait' | 'nothing')[],
  recommended: string,
): PendingOption[] {
  const others = offered.map((choice) =>
    option(LIMIT_OPTION[choice], LIMIT_LABELS[choice], {
      role: choice === 'nothing' ? 'close' : 'act',
      recommended: recommended === choice,
    }),
  );
  if (!substitute) return others;
  const own = { ...substitute, recommended: recommended === 'substitute' };
  return substitute.unavailable ? [...others, own] : [own, ...others];
}

// One question per limit, shown in each session it stopped something in.
function limitEntries(scope: Scope): Entry[] {
  const { carnet, session } = scope;
  if (!runsAgents(carnet, session)) return [];
  // Lifted, it is asked about while something is still held for it.
  const holds = carnet.tokenLimits.holds();
  const asked = carnet.tokenLimits
    .list()
    .filter(
      (limit) =>
        limit.choice === null &&
        limit.sessions.includes(session) &&
        (!limit.lifted || holds.some((hold) => hold.limit === limit.id && stillHeld(carnet, hold))),
    );
  if (asked.length === 0) return [];
  const paused = sessionAgents(carnet, session)
    .filter(heldForTokens)
    .map(({ name }) => name);
  const now = carnet.now();
  return asked.map((limit) => {
    const type = limitType(limit.until, now, nearHours(carnet));
    const when = limit.lifted ? 'back' : type;
    // With no time, only tokens seen back can be waited for.
    const offered: readonly ('wait' | 'nothing')[] =
      limit.until !== null || limit.lifted ? ['wait', 'nothing'] : ['nothing'];
    const substitute = limit.lifted ? undefined : limitSubstitute(carnet, limit);
    const preferred = limit.lifted ? 'wait' : LIMIT_RECOMMENDED[type];
    // Without a substitute to offer, waiting stands in for it.
    const recommended =
      preferred === 'substitute' && substitute?.option.unavailable ? 'wait' : preferred;
    return {
      later: false,
      item: {
        id: `limit:${limit.id}`,
        type: 'blocked' as const,
        what: 'tokens',
        author: 'server' as const,
        agent: null,
        job: null,
        title: limitTitle(harnessName(limit.harness), limit.models),
        text: limitText(when, limitCause(limit, now), paused) + (substitute?.text ?? ''),
        note: null,
        // Closing, so a session no server runs keeps it.
        options: limitOptions(substitute?.option, offered, recommended),
        freeText: null,
        detail: null,
        at: limit.since,
      },
    };
  });
}

export const RAISE_OPTION = { accept: 'raise:accept', refuse: 'raise:refuse' } as const;

// One question for the machine, shown in each session that waited.
function raiseEntries({ carnet, session }: Scope): Entry[] {
  if (!runsAgents(carnet, session)) return [];
  const proposal = carnet.raiseProposals.last();
  if (proposal?.answer !== null || !proposal.sessions.includes(session)) return [];
  const computed = computedLimit(carnet.machineSize());
  if (overOffered(proposal, computed)) return [];
  const { id, at } = proposal;
  const from = limitPercent(proposal.from, computed);
  const to = limitPercent(proposal.to, computed);
  return [
    {
      later: false,
      item: {
        id: `raise:${id}`,
        type: 'blocked',
        what: 'room limit',
        author: 'server',
        agent: null,
        job: null,
        title: raiseTitle(from, to),
        text: raiseText(
          { ...proposal, from, to },
          globalConfigPath(rucherPaths(carnet.env).config),
        ),
        note: null,
        options: [
          option(RAISE_OPTION.accept, RAISE_LABELS.accept(to), { recommended: true }),
          option(RAISE_OPTION.refuse, RAISE_LABELS.refuse(from), { role: 'close' }),
        ],
        freeText: null,
        detail: null,
        at,
      },
    },
  ];
}

function besideEntries(carnet: Carnet, session: string, closed: boolean): Entry[] {
  return oncePerRead(carnet, `beside:${session}:${closed}:${carnet.serverGone}`, () => {
    const jobs = new Map(carnet.jobs.list(session).map(({ id, title }) => [id, { id, title }]));
    const host = { forkUnavailable: null, closed };
    // None of these reads who is to settle an agent.
    const entries = carnet.unjudged(() => serverEntries({ carnet, session, host, jobs }));
    if (entries.length > 0) {
      judge(
        carnet,
        session,
        entries.map(({ item }) => item),
      );
    }
    return entries;
  });
}

/** Whether the user is waited on in a session for something no agent row says. */
export function waitsBeside(carnet: Carnet, session: string): boolean {
  // Elsewhere only a launch proposal is listed, which is counted with the agents.
  if (!runsAgents(carnet, session)) return false;
  const closed =
    carnet.serverGone || carnet.sessions.require(session).attachedTo?.kind !== 'server';
  return besideEntries(carnet, session, closed).some(({ item }) => item.expected?.who !== 'owner');
}

// Marks what was passed up and, in a session the server runs, who is to settle each item.
function judgeFacts(carnet: Carnet, session: string) {
  const passed = carnet.passedUp.list(session);
  if (!runsAgents(carnet, session)) {
    return { passed, runs: false, closed: false, down: new Set<number>() };
  }
  const closed =
    carnet.serverGone || carnet.sessions.require(session).attachedTo?.kind !== 'server';
  const down = new Set(
    sessionLeaders(carnet, session)
      .filter(stayedStopped)
      .map((lead) => lead.job!),
  );
  return { passed, runs: true, closed, down };
}

function judge(carnet: Carnet, session: string, items: readonly PendingItem[]): void {
  const { passed, runs, closed, down } = oncePerRead(
    carnet,
    `judge:${session}:${carnet.serverGone}`,
    () => judgeFacts(carnet, session),
  );
  for (const item of items) {
    const mark = passed.get(item.id);
    if (mark) item.passedUp = mark;
  }
  if (!runs) return;
  for (const item of items) {
    item.expected = expectedOf(carnet, session, item, { closed, down });
  }
}

// Building an agent's items costs too much for every read of a view: they are kept until the
// database changes. Who is to settle them depends on the time too, so it is judged each time.
const built = new WeakMap<Carnet, { at: string; items: Map<number, PendingItem[]> }>();

function agentItems(carnet: Carnet, agent: Agent): PendingItem[] {
  const at = carnet.revision();
  let kept = built.get(carnet);
  if (kept?.at !== at) built.set(carnet, (kept = { at, items: new Map() }));
  let items = kept.items.get(agent.id);
  if (!items) {
    const { session } = agent;
    const jobs = new Map(carnet.jobs.list(session).map(({ id, title }) => [id, { id, title }]));
    const scope: Scope = {
      carnet,
      session,
      host: { forkUnavailable: null },
      jobs,
      judging: true,
    };
    items = agentEntries(scope, agent).map((entry) => entry.item);
    kept.items.set(agent.id, items);
  }
  return items.map((item) => ({ ...item }));
}

/** The job's owner when it is to settle everything an agent waits for. */
export function agentExpected(
  carnet: Carnet,
  agent: Agent,
): 'orchestrator' | 'session' | undefined {
  const { session } = agent;
  if (agent.job === null || !runsAgents(carnet, session)) return undefined;
  return oncePerRead(carnet, `expected:${agent.id}`, () => expectedNow(carnet, agent));
}

function expectedNow(carnet: Carnet, agent: Agent): 'orchestrator' | 'session' | undefined {
  const { session } = agent;
  const items = agentItems(carnet, agent);
  judge(carnet, session, items);
  return items.length > 0 && items.every((item) => item.expected?.who === 'owner')
    ? jobOwner(carnet, session, agent.job)
    : undefined;
}

export interface PendingHost extends LaunchHost {
  // Nothing runs the session now.
  closed?: boolean | undefined;
}

/** What waits on the supervisor in a session, as one ordered list. It writes nothing. */
export function pendingList(
  carnet: Carnet,
  session: string,
  permissions: readonly AskedPermission[],
  host: PendingHost = { forkUnavailable: null },
  acting: readonly string[] = [],
  // The session's view, when the caller already built it.
  view?: SessionView,
): PendingList {
  const row = carnet.sessions.require(session);
  const jobs = new Map(carnet.jobs.list(session).map(({ id, title }) => [id, { id, title }]));
  const scope: Scope = { carnet, session, host, jobs };
  const asked = [
    ...permissions.filter((item) => !item.question),
    ...permissions.filter((item) => item.question),
  ].map((item) => permissionItem(scope, item));
  const shown = view ?? carnet.status.session(row);
  const entries = [
    ...[...shown.waiting, ...shown.agents.filter((agent) => agent.expected)].flatMap((view) =>
      carnet.unjudged(() => agentEntries(scope, carnet.agents.require(session, view.name))),
    ),
    ...serverEntries(scope),
  ];
  const askedElsewhere = askedAbout(carnet, session);
  const items = [
    ...asked,
    ...entries.filter((entry) => !entry.later).map((entry) => entry.item),
    ...entries.filter((entry) => entry.later).map((entry) => entry.item),
  ].filter((item) => !actedOn(item, acting) && !askedElsewhere?.(item));
  judge(carnet, session, items);
  const listed = runsAgents(carnet, session) ? items : items.map(recordOnly);
  const aside = runsAgents(carnet, session)
    ? shown.agents
        .filter((agent) => agent.planApproved)
        .map(({ name }) => withTextEffect(asideItem(scope, name)))
    : [];
  const mine = listed.filter((item) => item.expected?.who !== 'owner');
  return { items: listed.map(withTextEffect), entries: entriesOf(mine, entries), aside };
}

/** Drops the marks of items the server makes itself once they are gone: their id comes back. */
export function dropGonePassedUp(carnet: Carnet, session: string): void {
  if (!runsAgents(carnet, session)) return;
  const made = /^(step|verify|wave|job|lead|gesture):/;
  const marked = [...carnet.passedUp.list(session).keys()].filter((id) => made.test(id));
  if (marked.length === 0) return;
  const waits = new Set(pendingItems(carnet, session, []).map((item) => item.id));
  for (const id of marked) {
    if (!waits.has(id)) carnet.passedUp.drop(session, id);
  }
}

export function pendingItems(...args: Parameters<typeof pendingList>): PendingItem[] {
  return pendingList(...args).items;
}
