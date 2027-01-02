import {
  type AgentView,
  type LaunchProposalView,
  type Session,
  type SessionView,
  type StatusView,
  type SessionState,
} from '@rucher/carnet';
import type {
  DestinationView,
  LaunchProposalFields,
  JobView,
  Attachable,
  PendingEntry,
  PendingItem,
  SessionCan,
  SessionHolder,
  JobDoneOffer,
} from '@rucher/protocol';
import {
  agentAction,
  agentDoing,
  forceResumeQuestion,
  START_QUESTION,
  OUT_OF_TOKENS,
  pausedOnRequest,
  compactionsText,
  contextHint,
  doneBlockedText,
  formatDuration,
  formatTokens,
  type DoneBlockers,
  runLongTag,
  runTag,
  sessionTitle,
  taskLabel,
} from '@rucher/render';
import { LEAD_CRASHED } from '../orchestrator.ts';
import { proposalVersion } from '../proposal-version.ts';

export interface ViewCapabilities {
  // The harness can compact a conversation.
  compact: boolean;
  // Why a held session cannot leave for a terminal.
  detachBlocked?: string | undefined;
  // What differs for one session, as with its harness.
  ofSession?: (session: string) => { compact: boolean; detachBlocked?: string | undefined };
  // Known only to the process that runs the agents.
  inTurn?: (agent: number) => boolean;
  // What declaring a job done offers; absent where it cannot be.
  jobDone?: (session: string, job: number) => JobDoneOffer | undefined;
  // Read from the code, which the view's rows do not hold.
  destination?: (session: string, job: number) => DestinationView | undefined;
  // Of the job a launch proposal would join.
  destinationMark?: (session: string, fields: LaunchProposalFields) => string | undefined;
}

const doneOffer = (done: JobDoneOffer | undefined) => (done ? { done } : {});

export type EnrichedAgentView = AgentView & {
  actionText: string | null;
  runTag: string | null;
  runLabel: string | null;
  doing: string;
  contextTokens: number | null;
  compactionsText: string | null;
  contextHint: string | null;
  forceStart?: { question: string };
  pause?: true;
  resume?: true;
};

export type EnrichedProposalView = LaunchProposalView & {
  label: string;
  budgetText?: string;
  version?: string;
};

export type EnrichedSessionView = Omit<
  SessionView,
  'agents' | 'waiting' | 'blocked' | 'running' | 'proposals' | 'reported'
> & {
  proposals: EnrichedProposalView[];
  attachable: Attachable[];
  contextTokens: number | null;
  title: string;
  runTag: string | null;
  runLabel: string | null;
  can: SessionCan;
  holder: SessionHolder;
  pending: PendingItem[];
  aside: PendingItem[];
  entries: PendingEntry[];
  agents: EnrichedAgentView[];
  waiting: EnrichedAgentView[];
  blocked: EnrichedAgentView[];
  running: EnrichedAgentView[];
};

export type EnrichedStatusView = Omit<StatusView, 'sessions'> & { sessions: EnrichedSessionView[] };

type CanInput = Pick<Session, 'mode' | 'attachedTo' | 'status'> &
  Pick<SessionState, 'activity' | 'age'> & { pinned?: boolean | undefined };

export function sessionHolder(session: Pick<Session, 'attachedTo'>): SessionHolder {
  if (session.attachedTo === null) return 'none';
  return session.attachedTo.kind === 'server' ? 'server' : 'terminal';
}

// Only a server knows which agents of its sessions are in a turn; elsewhere a running one is at work.
export function doneBlockers(
  view: Pick<SessionView, 'waiting' | 'agents' | 'mode' | 'turn'>,
  asked: readonly { agent: string | null }[],
  inTurn?: (agent: number) => boolean,
): DoneBlockers {
  const waiting = new Set(view.waiting.map((agent) => agent.name));
  // An agent that asks for a permission still has status running.
  for (const { agent } of asked) if (agent) waiting.add(agent);
  const open = view.agents.filter(
    (agent) => agent.status === 'running' && !waiting.has(agent.name),
  );
  const served = view.mode === 'server' ? inTurn : undefined;
  const working = open.filter((agent) => !agent.stopped && (served?.(agent.id) ?? true)).length;
  return {
    waiting: waiting.size,
    working,
    unfinished: open.length - working,
    main: view.turn === 'working',
  };
}

export function sessionCan(
  session: CanInput,
  capabilities: ViewCapabilities,
  blockers: DoneBlockers = { waiting: 0, working: 0, unfinished: 0, main: false },
): SessionCan {
  const live = session.age !== 'archived';
  const served = session.mode === 'server';
  const held = session.attachedTo !== null;
  return {
    resume: served && !held && live,
    takeOver: !served && !held && live,
    close: served && session.attachedTo?.kind === 'server',
    detach: held && live && !capabilities.detachBlocked,
    ...(held && live && capabilities.detachBlocked
      ? { detachBlocked: capabilities.detachBlocked }
      : {}),
    // As the archive itself decides: a session nothing runs for archives whatever waits in it.
    archive: live && (session.activity === 'idle' || (!held && session.status !== 'running')),
    done: session.activity === 'idle' && session.age === 'recent',
    ...(session.activity !== 'idle' &&
      live && { doneBlocked: doneBlockedText(session.activity, blockers) }),
    pin: live && !session.pinned,
    unpin: live && session.pinned === true,
    // Only an idle session is ever past.
    hide: session.age === 'past',
    message: served && live,
    compact: served && held && live && capabilities.compact,
    // A terminal keeps its own title, and its main cannot be told: only once it has ended.
    rename: live && (served || (!held && session.status !== 'running')),
  };
}

export function sessionExtras(
  session: Session,
  state: Pick<SessionState, 'activity' | 'age'>,
  capabilities: ViewCapabilities,
  blockers?: DoneBlockers,
): {
  title: string;
  runTag: string | null;
  runLabel: string | null;
  can: SessionCan;
  holder: SessionHolder;
} {
  return {
    title: sessionTitle(session),
    runTag: runTag(session),
    runLabel: runLongTag(session),
    can: sessionCan(
      { ...session, ...state, pinned: session.pinnedAt !== null },
      capabilities,
      blockers,
    ),
    holder: sessionHolder(session),
  };
}

/**
 * What a session's agents hand on, to attach to a launch: a plan, a report, the For the main
 * section.
 */
export function attachableOf(reported: readonly { name: string; plan: boolean }[]): Attachable[] {
  return reported.flatMap(({ name, plan }) => [
    ...(plan
      ? [
          {
            label: `the plan of ${name}`,
            attachment: { type: 'deliverable' as const, agent: name, section: 'plan' as const },
          },
        ]
      : []),
    {
      label: `the report of ${name}`,
      attachment: { type: 'deliverable' as const, agent: name, section: 'report' as const },
    },
    { label: `the summary of ${name}`, attachment: { type: 'for_main' as const, agent: name } },
  ]);
}

export function enrichProposal(
  proposal: LaunchProposalView,
  versionOf: (fields: LaunchProposalFields) => string = proposalVersion,
): EnrichedProposalView {
  const { tokens, timeout } = proposal.fields?.budget ?? {};
  const budget = [
    tokens !== undefined && `${formatTokens(tokens)} tokens`,
    timeout !== undefined && formatDuration(timeout),
  ]
    .filter(Boolean)
    .join(' · ');
  return {
    ...proposal,
    label: taskLabel(proposal.request.instruction),
    ...(budget ? { budgetText: budget } : {}),
    ...(proposal.fields ? { version: versionOf(proposal.fields) } : {}),
  };
}

// The context each agent holds, known only to the process that runs it.
export type ContextTokens = (agent: number) => number | undefined;

// The context a session's main holds, known the same way.
export type SessionContextTokens = (session: string) => number | undefined;

// The effort seen running, which the row does not hold.
export interface ObservedEfforts {
  session(session: string): string | undefined;
  agent(agent: number): string | undefined;
}

// An agent that asks in its turn still has status running.
export function withAsk(
  agent: EnrichedAgentView,
  pending: readonly PendingItem[],
): EnrichedAgentView {
  const ask = pending.find(
    (item) =>
      item.agent === agent.name && (item.type === 'permission' || item.type === 'session-question'),
  );
  return ask?.what && agent.status !== 'closed' ? { ...agent, doing: ask.what } : agent;
}

function withForceStart(
  agent: EnrichedAgentView,
  waitReason: ((agent: number) => string | undefined) | undefined,
): EnrichedAgentView {
  if (!waitReason || agent.status === 'closed') return agent;
  const reason = waitReason(agent.id);
  // Held for a token limit, it may have handed in.
  if (reason?.startsWith(OUT_OF_TOKENS)) {
    return { ...agent, forceStart: { question: forceResumeQuestion(agent.name, reason) } };
  }
  if (agent.status !== 'running') return agent;
  if (agent.state === 'paused') {
    if (pausedOnRequest(agent)) return agent;
    const question = forceResumeQuestion(agent.name, agent.stopped!.cause);
    return { ...agent, forceStart: { question } };
  }
  if (!agent.waitingForRoom || agent.stopped) return agent;
  if (reason === undefined) return agent;
  return { ...agent, forceStart: { question: START_QUESTION } };
}

// An orchestrator is stopped and resumed as its job's leader.
function withPause(agent: EnrichedAgentView): EnrichedAgentView {
  if (agent.status !== 'running' || agent.role === 'orchestrator') return agent;
  if (pausedOnRequest(agent)) return { ...agent, resume: true };
  return agent.state === 'down' ? agent : { ...agent, pause: true };
}

export function enrichAgent(
  row: AgentView,
  contextTokens?: ContextTokens,
  efforts?: ObservedEfforts,
): EnrichedAgentView {
  const agent = { ...row, effort: efforts?.agent(row.id) ?? row.effort };
  return {
    ...agent,
    actionText: agentAction(agent),
    runTag: runTag(agent),
    runLabel: runLongTag(agent),
    doing: agentDoing(agent),
    contextTokens: contextTokens?.(agent.id) ?? null,
    compactionsText: compactionsText(agent.compactions),
    contextHint: contextHint(agent),
  };
}

const LEADER_STATES = {
  stopped: 'stopped',
  none: 'nobody leads',
  working: 'at work',
  resting: 'at rest',
};

function withLeader(
  job: JobView,
  agents: readonly {
    id: number;
    name: string;
    job?: number | null;
    role?: string;
    stopped?: { cause: string } | null;
  }[],
  inTurn: ((agent: number) => boolean) | undefined,
): JobView {
  if (job.lead !== 'orchestrator') return job;
  const lead = agents.find((agent) => agent.job === job.id && agent.role === 'orchestrator');
  if (!lead || lead.stopped?.cause === LEAD_CRASHED) {
    const name = lead ? { name: lead.name } : {};
    return { ...job, leader: { ...name, state: LEADER_STATES.none } };
  }
  const state = lead.stopped ? 'stopped' : inTurn?.(lead.id) ? 'working' : 'resting';
  const resume = state === 'stopped' ? { resume: true as const } : {};
  return { ...job, leader: { name: lead.name, state: LEADER_STATES[state], ...resume } };
}

// What a client shows as it is, so none rebuilds a line or a rule from the raw view.
export function enrichStatusView(
  view: StatusView,
  capabilities: ViewCapabilities,
  pendingOf?: (session: string) => {
    items: PendingItem[];
    entries: PendingEntry[];
    aside: PendingItem[];
  },
  contextTokens?: ContextTokens,
  efforts?: ObservedEfforts,
  sessionTokens?: SessionContextTokens,
  // Why an agent waits for room; absent while none may be forced to start.
  waitReason?: (agent: number) => string | undefined,
): EnrichedStatusView {
  return {
    ...view,
    sessions: view.sessions.map(({ reported, ...row }): EnrichedSessionView => {
      const session = { ...row, effort: efforts?.session(row.id) ?? row.effort };
      const list = pendingOf?.(session.id);
      const pending = list?.items;
      // Only the process that runs the agents can pause them.
      const served = !!capabilities.inTurn && session.mode === 'server';
      const byId = new Map(
        session.agents.map((agent) => {
          const enriched = withForceStart(
            withAsk(enrichAgent(agent, contextTokens, efforts), pending ?? []),
            waitReason,
          );
          return [agent.id, served ? withPause(enriched) : enriched];
        }),
      );
      const pick = (agents: readonly AgentView[]) => agents.map((agent) => byId.get(agent.id)!);
      const asked = pending?.filter(
        (item) => item.type === 'permission' || item.type === 'session-question',
      );
      const can = sessionCan(
        session,
        { ...capabilities, ...capabilities.ofSession?.(session.id) },
        doneBlockers(session, asked ?? [], capabilities.inTurn),
      );
      const { inTurn } = capabilities;
      const led = session.jobs.map((job) => {
        const destination = capabilities.destination?.(session.id, job.id);
        return {
          ...withLeader(job, session.agents, inTurn),
          ...(destination ? { destination } : {}),
        };
      });
      const jobs = inTurn
        ? led.map((job) => ({
            ...job,
            can: {
              rename: can.rename!,
              stop: session.agents.some(
                (agent) =>
                  agent.job === job.id && (inTurn(agent.id) || !!byId.get(agent.id)?.pause),
              ),
              ...doneOffer(capabilities.jobDone?.(session.id, job.id)),
            },
          }))
        : led;
      return {
        ...session,
        jobs,
        title: sessionTitle(session),
        runTag: runTag(session),
        runLabel: runLongTag(session),
        can,
        holder: sessionHolder(session),
        contextTokens: session.age === 'archived' ? null : (sessionTokens?.(session.id) ?? null),
        pending: pending ?? [],
        entries: list?.entries ?? [],
        aside: list?.aside ?? [],
        waitingCount: list?.entries.length ?? session.waitingCount,
        attachable: session.age === 'archived' ? [] : attachableOf(reported),
        proposals: session.proposals.map((proposal) =>
          enrichProposal(proposal, (fields) =>
            proposalVersion(fields, capabilities.destinationMark?.(session.id, fields)),
          ),
        ),
        agents: pick(session.agents),
        waiting: pick(session.waiting),
        blocked: pick(session.blocked),
        running: pick(session.running),
      };
    }),
  };
}
