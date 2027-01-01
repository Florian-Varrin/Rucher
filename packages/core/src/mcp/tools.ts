import { isAbsolute } from 'node:path';
import {
  type DestinationInput,
  DestinationInputSchema,
  type DestinationView,
  type Effort,
  type LaunchBrief,
  LaunchBriefSchema,
  EFFORTS,
  QUESTION_TOOL,
  ChainStepSchema,
  LoadSchema,
  type Deliver,
  type DeliverLevel,
  type DeliverTarget,
  type LaunchProposalFields,
  type Mode,
  RucherError,
  PermissionActSchema,
  type RoomView,
  type SpecLaunch,
} from '@rucher/protocol';
import * as z from 'zod/v4';
import type { Carnet } from '../carnet.ts';
import { archiveSession } from '../actions/sessions.ts';
import { PROMOTE_KIND_REQUIRED, type AgentAction } from '@rucher/carnet';
import { HARNESSES } from '@rucher/config';
import { LOGGABLE_EVENT_TYPES } from '@rucher/carnet';
import { attachmentInput, deliverable, recommendedThen } from '@rucher/carnet';
import { DISCUSS, DISCUSSION_ITEMS } from '@rucher/carnet';
import { FINDING_DECISIONS, FINDING_SEVERITIES } from '@rucher/carnet';
import {
  createAgentText,
  decideResultTextOf,
  findingsText,
  nextAgent,
  openQuestionsText,
} from '../kinds.ts';
import {
  answerText,
  injectText,
  jobRefusedText,
  passUpText,
  PLAN_FIX_RULE,
  planStepsText,
  commandsRunningText,
  planUnreadMessage,
  promoteResultText,
  renderReportSummary,
  resumedText,
  specAcceptedText,
  sandboxRemovedSuffix,
  stillAppliedSuffix,
  permissionGiven,
  PAUSED_NOTE,
  pausedOnRequest,
} from '@rucher/render';
import { stillApplied } from '../actions/agents.ts';
import { JOB_TITLE_MAX, MAX_ALTERNATIVES } from '@rucher/carnet';
import { jobDestinationView } from '../destination-views.ts';
import { findJob } from '../jobs.ts';
import { referenceLine } from '@rucher/render';
import { givePermission } from '../permissions.ts';
import { heldForTokens } from '../token-limits.ts';
import { leadState, leadBriefText, passUpItems } from '../orchestrator.ts';
import { askedToStop, counted, on, said, type ToolWording } from './acts.ts';
import { renderBrief } from './brief.ts';
import { SPEC_PART_BYTES } from '../spec-parts.ts';
import { interfaceById } from '../harnesses/registry.ts';
import { formatEventLine, resumeContext, sessionLabel } from '../resume.ts';
import {
  type Agent,
  type AgentStatus,
  type Answerer,
  OPEN_AGENT_STATUSES,
  USER_ACTION_STATUSES,
} from '@rucher/carnet';
import { EMOJI } from '@rucher/render';
import {
  commandLines,
  renderAgentLine,
  renderAgentListLine,
  renderTableLine,
} from '@rucher/render';
import { turnFailure } from '../turn-failure.ts';
import { AGENT_STEPS } from '../steps.ts';
import { discussionLabel, resourcesLine, resourcesText, stepText } from '@rucher/render';
import {
  type AgentEffect,
  type AgentRuntime,
  type PendingAnswer,
  runsAgents,
} from '../agent-runtime.ts';
import { agentResources } from '../resources.ts';
import type { LaunchHost } from '../launch-suggest.ts';

export interface ToolOutput {
  text: string;
  // What the server carries out once the write is done, in a session whose agents it runs.
  effects?: readonly AgentEffect[] | undefined;
  // The answer, when it is only known once the server has acted.
  later?: Promise<string> | undefined;
  // The answer once the effects show another one.
  applied?: (() => string | undefined) | undefined;
  // The agents its action line names, when the arguments do not say.
  acted?: readonly string[] | undefined;
  // Told once the server has acted, when the outcome is only known then.
  notes?: Promise<readonly Outcome[]> | undefined;
  // Replaces the text once it settles; `answered` is called when the caller still waits for it.
  pending?: Promise<PendingAnswer> | undefined;
  // `pending` waits on a person: called if the caller stops waiting before it settles.
  abandoned?: (() => void) | undefined;
}

export type ToolAccess = 'read' | 'write';

export interface Outcome {
  agents: readonly string[];
  reason?: string | undefined;
  failed?: boolean | undefined;
}

// What a tool's call does to agents, told as a line of the caller's thread.
export interface ToolGesture {
  action: AgentAction;
  // The agents a refused call asked for; undefined when a refusal has no line.
  asked: (args: Record<string, unknown>) => readonly string[] | undefined;
  // Told from what each of its interrupts did, not from what was asked.
  perInterrupt?: true;
}

export const INTERACTIVE_ONLY: readonly Mode[] = ['interactive'];
export const SERVER_ONLY: readonly Mode[] = ['server'];

export function toolsFor(mode: Mode, { asks = false } = {}): ToolDefinition[] {
  return TOOLS.filter((tool) => (!tool.modes || tool.modes.includes(mode)) && (asks || !tool.asks));
}
export type ToolCaller = 'main' | 'agent' | 'any';

export interface ToolDefinition<Schema extends z.ZodObject = z.ZodObject> {
  name: string;
  // A read never writes: no session row, no touch, no status line refresh.
  access: ToolAccess;
  // Who may call it when the process is bound to an agent; main tools are refused there.
  caller: ToolCaller;
  // The modes that expose it; both when omitted. A tool that drives the harness's own subagents
  // is interactive only: the server does not run them.
  modes?: readonly Mode[];
  // A tool of a domain the generic base does not know (rule 9).
  domain?: 'code' | undefined;
  gesture?: ToolGesture;
  // Its answer shows the named agent's resources: its live runner is read first.
  readsResources?: true;
  // Only for a session whose harness asks the person through Rucher.
  asks?: true;
  act: ToolWording;
  description: string;
  schema: Schema;
  run: (
    carnet: Carnet,
    sessionId: string,
    args: z.infer<Schema>,
    currentId?: () => string | undefined,
    runtime?: AgentRuntime,
    // The agent making the call; absent for the main.
    caller?: number,
  ) => ToolOutput;
}

// The room, and the heavy commands of a session, or of one job of it.
const LISTED_MAX = 10;

function firstOf(list: readonly string[], separator: string): string {
  const rest = list.length - LISTED_MAX;
  return [...list.slice(0, LISTED_MAX), ...(rest > 0 ? [`+${rest} more`] : [])].join(separator);
}

function roomLines(
  carnet: Carnet,
  session: string,
  room: RoomView | undefined,
  job?: number | null,
): string[] {
  if (!room) return [];
  const commands = room.commands.filter(
    ({ session: of, agent }) =>
      of.id === session &&
      (job === undefined || (agent !== null && carnet.agents.byId(agent.id)?.job === job)),
  );
  return [`Room: ${room.text}`, ...commandLines(commands, carnet.now(), session)];
}

// The job an orchestrator calls for, or undefined for any other caller.
function ledBy(carnet: Carnet, caller: number | undefined): Agent | undefined {
  const agent = caller === undefined ? undefined : carnet.agents.byId(caller);
  return agent?.role === 'orchestrator' ? agent : undefined;
}

const words = z.string().min(1).optional().describe("Human's words");

function defineTool<Schema extends z.ZodObject>(
  definition: ToolDefinition<Schema>,
): ToolDefinition<Schema> {
  return definition;
}

/** What came of each agent asked to resume, one that waits for room included. */
export function resumeOutcomes(
  agents: readonly {
    agent: string;
    started: boolean;
    reason?: string | undefined;
    waiting?: boolean | undefined;
  }[],
): Outcome[] {
  return agents.map(({ agent, started, reason, waiting }) => ({
    agents: [agent],
    ...(started ? {} : { reason }),
    ...(started || waiting ? {} : { failed: true }),
  }));
}

// Marked as stopped, or cut by a stop and still not at work: a message puts it back to it.
function wasStopped(carnet: Carnet, agent: Agent, runtime: AgentRuntime | undefined): boolean {
  if (agent.stopped) return true;
  if (agent.status !== 'running' || (runtime?.inTurn?.(agent.id) ?? false)) return false;
  const last = carnet.agentLines
    .gestures(agent.session)
    .findLast((gesture) => gesture.agent === agent.name && !gesture.failed);
  return last?.action === 'stop';
}

const namedAgent = (args: Record<string, unknown>) =>
  typeof args.name === 'string' ? [args.name] : [];

const session = z.string().optional().describe('Other session: name or id prefix');

const agentName = z.string().min(1);

// Only when the human names how far the code goes, else the kind and the config decide. A level
// alone lands on main; own keeps the agent's branch.
const DELIVER_CHOICES = ['isolated', 'apply', 'commit', 'commit own', 'pr own'] as const;

const deliver = z.enum(DELIVER_CHOICES).optional();

function deliverInput(choice: (typeof DELIVER_CHOICES)[number] | undefined): Deliver | undefined {
  if (!choice) return undefined;
  const [level, target = 'main'] = choice.split(' ') as [DeliverLevel, DeliverTarget?];
  return { level, target };
}

// The brief beside the mission; flat strings keep the definitions small.
const briefFields = {
  why: z.string().optional(),
  done: z.string().optional(),
};
const budget = z.string().optional().describe("e.g. '600k, 2h'");

// A count is tokens and a duration is time, so `m` is minutes and `M` millions.
function budgetInput(words: string | undefined): LaunchBrief['budget'] {
  const read = words?.split(/[\s,]+/).filter(Boolean) ?? [];
  if (read.some((word) => !/^(\d+|\d+(\.\d+)?[kKM]|\d+[smhd])$/.test(word))) {
    throw new RucherError(
      'INVALID_INPUT',
      "budget: write tokens, a time or both, like '600k, 2h' (times are whole: 90m, not 1.5h)",
    );
  }
  const limits: { tokens?: string | number; timeout?: string } = {};
  for (const word of read) {
    const key = /[smhd]$/.test(word) ? 'timeout' : 'tokens';
    if (limits[key] !== undefined) {
      throw new RucherError('INVALID_INPUT', `budget: two values for ${key}`);
    }
    if (key === 'timeout') limits.timeout = word;
    else limits.tokens = /^\d+$/.test(word) ? Number(word) : word;
  }
  if (!read.length) return undefined;
  return LaunchBriefSchema.parse({ budget: limits }).budget;
}

// The fields agent_start and agent_create share.
const launchFields = {
  name: agentName.describe('Short, no path or kind word'),
  task: z.string().min(1).describe('One-line task given to fork'),
  kind: z.string().min(1).optional().describe('research, plan, implement, review, free…'),
  then: z.array(ChainStepSchema).optional().describe('With kind: fixed next steps'),
  target: z.string().optional().describe('Agent name or main[:<range>]'),
  job: z
    .union([z.number().int(), z.string().min(1)])
    .optional()
    .describe("Open job, new name, or followed agent's"),
  base_commit: z.string().optional().describe('Commit fork starts from'),
  cold: z.boolean().optional().describe("Default: kind's"),
  fork: z.boolean().optional(),
  model: z.string().min(1).optional().describe('Cold agents only'),
  harness: z.enum(HARNESSES).optional().describe('Cold agents only'),
  person: z.literal(true).optional().describe('Person named the run'),
  effort: z.enum(EFFORTS).optional(),
  load: LoadSchema.optional(),
  // Checked at launch: a full schema would not fit the tools' budget.
  spec: z.unknown().optional(),
  mission: z.string().optional().describe('Goal. Required if cold'),
  ...briefFields,
  budget,
  attachments: z
    .array(attachmentInput)
    .optional()
    .describe("lines: '10-40'; findings for this name"),
  deliver,
};

const launchSchema = z.object(launchFields);

function ownerRun(args: {
  harness?: z.infer<typeof launchSchema>['harness'];
  model?: string | undefined;
  person?: true | undefined;
}) {
  if (args.person) return { harness: args.harness, model: args.model };
  return {
    pick: { harness: args.harness, model: args.model },
    harness: undefined,
    model: undefined,
  };
}

function launchInput(args: z.infer<typeof launchSchema>) {
  return {
    name: args.name,
    task: args.task,
    kind: args.kind,
    then: args.then,
    target: args.target,
    job: args.job,
    baseCommit: args.base_commit,
    cold: args.cold,
    fork: args.fork,
    ...ownerRun(args),
    effort: args.effort,
    level: args.load,
    mission: args.mission,
    why: args.why,
    done: args.done,
    budget: budgetInput(args.budget),
    attachments: args.attachments,
    deliver: deliverInput(args.deliver),
    spec: args.spec as SpecLaunch | undefined,
  };
}

const agentStart = defineTool({
  name: 'agent_start',
  act: counted(on('registered', 'registering', 'an agent', 'registered {n} agents')),
  access: 'write',
  caller: 'main',
  modes: INTERACTIVE_ONLY,
  description:
    'Main only. Register an agent before launching it in a later message; returns the exact launch.',
  schema: launchSchema.extend({
    isolated: z
      .union([z.string().min(1), z.literal(false)])
      .optional()
      .describe('Isolated kinds: the worktree path, or false'),
    sandbox: z
      .string()
      .optional()
      .describe('Read-only kinds: writable folder under sandboxes/, removed at close'),
  }),
  run: (carnet, sessionId, args, _currentId, runtime) => ({
    text: createAgentText(
      carnet,
      sessionId,
      carnet.agents.create(sessionId, {
        ...launchInput(args),
        isolated: args.isolated,
        sandbox: args.sandbox,
        forkUnavailable: runtime?.forkUnavailable?.(sessionId),
      }),
    ),
  }),
});

const repo = z.string().min(1).optional().describe('When several repos');

const preset = z.string().min(1).optional().describe('Preset, instead of kind');

// Checked at the call: a full schema would not fit the tools' budget.
const destination = z.unknown().optional().describe('{name,from?,repos?[]}');

function destinationInput(value: unknown): DestinationInput | undefined {
  if (value === undefined || value === null) return undefined;
  const parsed = DestinationInputSchema.strict().safeParse(value);
  if (parsed.success) return parsed.data;
  throw new RucherError(
    'INVALID_INPUT',
    'destination is { name, from?, repos? }: name a branch, repos a list',
  );
}

function destinationLine(view: DestinationView | undefined): string {
  if (!view) return '';
  const place = view.place ? ` · ${view.place}` : '';
  return [`Destination: ${view.label}${place}`, ...(view.note ? [view.note] : [])].join('\n');
}

const agentCreate = defineTool({
  name: 'agent_create',
  gesture: { action: 'start', asked: namedAgent },
  act: counted(on('launched', 'launching', 'an agent', 'launched {n} agents')),
  access: 'write',
  caller: 'main',
  modes: SERVER_ONLY,
  description:
    "Main only: asked launch (triage route counts) or job's next step; else launch_propose. Fork starts after turn.",
  schema: launchSchema.extend({
    isolated: z.literal(false).optional().describe('Isolated kinds: false, no worktree'),
    repo,
    preset,
    sandbox: z.literal(true).optional().describe('Read-only: own writable folder'),
    destination,
  }),
  run: (carnet, sessionId, args, _currentId, runtime, caller) => {
    const result = carnet.agents.create(
      sessionId,
      {
        ...launchInput(args),
        isolated: args.isolated,
        repo: args.repo,
        sandbox: args.sandbox,
        preset: args.preset,
        destination: destinationInput(args.destination),
        forkUnavailable: runtime?.forkUnavailable?.(sessionId),
        models: runtime?.models?.(sessionId),
        ...(runtime?.efforts ? { efforts: (model) => runtime.efforts!(sessionId, model) } : {}),
      },
      ledBy(carnet, caller) !== undefined,
    );
    const asked = `${args.task}\n${args.mission ?? ''}`;
    let text = createAgentText(carnet, sessionId, result, asked);
    const { job } = result.agent;
    if (args.destination && job !== null) {
      text += `\n${destinationLine(jobDestinationView(carnet, sessionId, job))}`;
    }
    return { text, effects: result.effects };
  },
});

const proposalSchema = z.object({
  name: agentName.describe('Short, no path or kind word'),
  task: z.string().min(1).describe('One-line task label'),
  kind: z.string().min(1).optional().describe('Unless human chose'),
  preset,
  mode: z.enum(['fork', 'cold']).optional().describe("Default: preset's or kind's"),
  model: z.string().min(1).optional(),
  harness: z.enum(HARNESSES).optional(),
  person: z.literal(true).optional().describe('Person named the run'),
  effort: z.enum(EFFORTS).optional(),
  load: LoadSchema.optional(),
  repo,
  then: launchFields.then,
  target: launchFields.target,
  job: launchFields.job,
  mission: z.string().min(1).optional().describe('Goal. Required if cold'),
  ...briefFields,
  budget,
  attachments: launchFields.attachments,
  deliver,
  destination,
});

function proposalFields(args: z.infer<typeof proposalSchema>): LaunchProposalFields {
  return {
    name: args.name,
    task: args.task,
    kind: args.kind,
    preset: args.preset,
    then: args.then,
    target: args.target,
    job: args.job,
    mode: args.mode,
    model: args.model,
    harness: args.harness,
    person: args.person,
    effort: args.effort,
    level: args.load,
    repo: args.repo,
    mission: args.mission,
    why: args.why,
    done: args.done,
    budget: budgetInput(args.budget),
    attachments: args.attachments,
    deliver: deliverInput(args.deliver),
    destination: destinationInput(args.destination),
  };
}

function launchHost(sessionId: string, runtime: AgentRuntime | undefined): LaunchHost {
  const models = runtime?.models?.(sessionId);
  return {
    ...(models?.length ? { models } : {}),
    forkUnavailable: runtime?.forkUnavailable?.(sessionId) ?? null,
    ...(runtime?.efforts ? { efforts: (model) => runtime.efforts!(sessionId, model) } : {}),
  };
}

function proposalReadyText(id: number): string {
  return `Launch proposal ${id} is ready for the supervisor. Do not launch it.`;
}

const launchPrepare = defineTool({
  name: 'launch_prepare',
  act: counted(
    on('prepared the launch of', 'preparing the launch of', 'an agent', 'prepared {n} launches'),
  ),
  access: 'write',
  caller: 'main',
  modes: SERVER_ONLY,
  description:
    'For launch request, or revising a proposal. Supervisor decides. destination null drops.',
  schema: proposalSchema.extend({
    proposal: z.number().int().min(1).describe('Launch request number'),
  }),
  run: (carnet, sessionId, args, _currentId, runtime) => {
    const proposal = carnet.launchProposals.prepare(
      sessionId,
      args.proposal,
      {
        ...proposalFields(args),
        // Left out of a revision, it stays; null drops it.
        ...(args.destination === undefined
          ? {
              destination: carnet.launchProposals.require(sessionId, args.proposal).fields
                ?.destination,
            }
          : {}),
      },
      launchHost(sessionId, runtime),
    );
    return { text: proposalReadyText(proposal.id) };
  },
});

const launchPropose = defineTool({
  name: 'launch_propose',
  act: counted(on('proposed', 'proposing', 'a launch', 'proposed {n} launches')),
  access: 'write',
  caller: 'main',
  modes: SERVER_ONLY,
  description: "Unasked launch: your idea, report's Spawn, unclear. If asked: agent_create.",
  schema: proposalSchema.extend({
    kind: z.string().min(1).optional().describe('Required unless preset'),
  }),
  run: (carnet, sessionId, args, _currentId, runtime) => {
    const proposal = carnet.launchProposals.propose(
      sessionId,
      proposalFields(args),
      launchHost(sessionId, runtime),
    );
    return { text: proposalReadyText(proposal.id) };
  },
});

const agentModify = defineTool({
  name: 'agent_modify',
  gesture: { action: 'resume', asked: () => undefined },
  act: on('messaged', 'messaging', 'an agent', 'sent {n} messages to agents'),
  access: 'write',
  caller: 'main',
  modes: SERVER_ONLY,
  description: "Main only. Send agent a message or human's changes.",
  schema: z.object({
    name: agentName,
    text: z.string().min(1).describe('As agent should read it'),
  }),
  run: (carnet, sessionId, args, _currentId, runtime) => {
    const before = carnet.agents.get(sessionId, args.name);
    const resumes = !!before && wasStopped(carnet, before, runtime);
    const { agent, effects } = carnet.agents.modify(sessionId, args.name, args.text);
    return {
      text: `${EMOJI.running} ${agent.name} back to work with the changes`,
      applied: () => {
        const why = runtime?.waits?.(agent.id);
        return why && `${EMOJI.running} ${agent.name} waits to start with the changes: ${why}`;
      },
      effects,
      acted: resumes ? [agent.name] : [],
    };
  },
});

const planSave = defineTool({
  name: 'plan_save',
  act: counted(on('saved the plan of', 'saving the plan of', 'an agent', 'saved {n} plans')),
  access: 'write',
  caller: 'main',
  modes: SERVER_ONLY,
  description:
    "Main only, when asked. Save your edit of agent's whole plan; it gets changes on resume.",
  schema: z.object({
    name: agentName,
    content: z.string().min(1),
    base: z.number().int().min(0).describe('Version edited; 0 or old: current plan'),
  }),
  run: (carnet, sessionId, args, _currentId, runtime) => {
    try {
      const { version } = carnet.plans.edit(sessionId, args.name, {
        content: args.content,
        base: args.base,
        author: 'session',
        atWork: (agent) => runtime?.atWork?.(agent) ?? false,
      });
      const checked = carnet.plans.check(
        sessionId,
        args.content,
        launchHost(sessionId, runtime),
        args.name,
      );
      const saved = `${args.name}: plan saved as version ${version}`;
      const notes = planStepsText(checked);
      return { text: notes ? `${saved}\n${notes}` : saved };
    } catch (error) {
      if (!(error instanceof RucherError) || error.code !== 'PLAN_CHANGED') throw error;
      const content = String(error.data?.['content']);
      throw new RucherError(error.code, `${error.message}. Edit that one:\n\n${content}`);
    }
  },
});

const HAND_IN_STATUSES: ReadonlySet<string> = new Set(['review', 'apply', 'test']);

const agentUpdate = defineTool({
  name: 'agent_update',
  act: on('updated', 'updating', 'an agent', 'made {n} status updates'),
  access: 'write',
  caller: 'any',
  readsResources: true,
  description:
    'Set status and note. Forks: running at progress. Main: moves agent_step lacks, blocked_on.',
  schema: z.object({
    name: agentName,
    status: z
      .enum(OPEN_AGENT_STATUSES)
      .optional()
      .describe('Next action; running while fork works'),
    note: z.string().optional().describe('Under 60 chars, no paths or backticks'),
    report_path: z.string().optional().describe('New absolute path of moved report'),
    blocked_on: z
      .string()
      .nullable()
      .optional()
      .describe('Open agent waited on until it closes; null clears'),
    pass_up: z.string().min(1).optional().describe('Orchestrator: why'),
    pick: z.array(z.string()).optional(),
  }),
  run: (carnet, sessionId, args, _currentId, runtime, caller) => {
    if (args.pass_up !== undefined) {
      const lead = ledBy(carnet, caller);
      if (!lead) throw new RucherError('INVALID_INPUT', 'pass_up is for a job’s orchestrator');
      return { text: passUpText(args.name, passUpItems(carnet, lead, args.name, args.pass_up)) };
    }
    if (args.pick !== undefined) {
      const lead = ledBy(carnet, caller);
      if (!lead || !runtime?.pick) {
        throw new RucherError('INVALID_INPUT', 'pick is for a job’s orchestrator, when asked');
      }
      return { text: runtime.pick(lead.id, args.pick) };
    }
    if (args.status === undefined) throw new RucherError('INVALID_INPUT', 'Give a status');
    // Each reads as work handed in, which would end a job's step with its agent still at it.
    if (HAND_IN_STATUSES.has(args.status) && caller !== undefined) {
      if (carnet.agents.get(sessionId, args.name)?.id === caller) {
        throw new RucherError(
          'INVALID_INPUT',
          `Rucher sets ${args.status} itself: keep running and put what you do in the note`,
        );
      }
    }
    const agent = carnet.agents.update(sessionId, args.name, {
      status: args.status,
      note: args.note,
      reportPath: args.report_path,
      blockedOn: args.blocked_on,
    });
    const line = renderAgentLine(
      carnet.status.agent(agent),
      0,
      agent.blockedOn ? `→ ${agent.blockedOn}` : null,
    );
    // Running is the fork's own progress call.
    const resources =
      agent.status === 'running'
        ? resourcesLine(agentResources(carnet, agent, runtime?.resources?.(agent.id)))
        : undefined;
    return {
      text: resources ? `${line}\n${resources}` : line,
      ...(caller === agent.id && runsAgents(carnet, sessionId)
        ? {
            effects: [
              { type: 'blocked' as const, agent: agent.id, blocked: agent.status === 'blocked' },
            ],
          }
        : {}),
    };
  },
});

const questionInput = z.object({
  text: z.string().min(1),
  context: z.string().optional().describe('One short line'),
  recommendation: z.string().min(1),
  alternatives: z
    .array(z.string().min(1))
    .max(MAX_ALTERNATIVES)
    .optional()
    .describe('List more in text'),
});

const findingInput = z.object({
  severity: z.enum(FINDING_SEVERITIES),
  location: z.string().optional().describe('file:line'),
  text: z.string().min(1),
  fix: z.string().optional().describe('Proposed fix, short'),
  route: z.string().min(1).optional().describe("send back, in main, or new agent's kind"),
});

const DONE_WORDS: Partial<Record<AgentStatus, string>> = {
  blocked: 'blocked by its environment',
  answer: 'needs answers',
  review: 'ready for review',
  apply: 'ready to apply',
};

function doneOutcome(name: string, status: AgentStatus): string {
  if (status === 'closed') return `${name} closed`;
  return `${EMOJI[status]} ${name} ${DONE_WORDS[status] ?? status}`;
}

const agentDone = defineTool({
  name: 'agent_done',
  act: said('handed in', 'handing in'),
  access: 'write',
  caller: 'agent',
  description:
    'Forks: last tool action, then one line, no results. Copies report, adds questions, findings.',
  schema: z.object({
    name: agentName,
    report_path: z.string().min(1).describe('Markdown report, absolute path'),
    questions: z.array(questionInput).optional().describe('Choices for human'),
    findings: z.array(findingInput).optional(),
    has_questions: z.boolean().optional().describe('Only if report asks outside questions'),
    produced: z.array(deliverable).optional().describe('Declared kinds: what you hand in'),
    recommended_then: recommendedThen.optional(),
    blocked: z
      .object({
        on: z.literal('environment'),
        cause: z.string().min(1).describe('One line'),
        tried: z.string().min(1).describe('What you tried before stopping'),
      })
      .optional()
      .describe(
        'Your environment stops you (service down, missing dependency, tool failing): end here, do not work around it',
      ),
  }),
  run: (carnet, sessionId, args, _currentId, runtime) => {
    const { id } = carnet.agents.require(sessionId, args.name);
    const commands = runtime?.endsWithHandIn?.(sessionId, id) ?? [];
    if (commands.length > 0) return { text: commandsRunningText(commands) };
    const { agent, ignored, unread } = carnet.agents.finishWith(sessionId, args.name, {
      reportPath: args.report_path,
      questions: args.questions,
      findings: args.findings,
      hasQuestions: args.has_questions,
      produced: args.produced,
      recommendedThen: args.recommended_then,
      blocked: args.blocked,
    });
    if (unread) return { text: planUnreadMessage(unread.authors, unread.diff) };
    const outcome = doneOutcome(agent.name, agent.pendingStatus ?? agent.status);
    const checked = carnet.plans.checkHandIn(
      agent,
      args.report_path,
      launchHost(sessionId, runtime),
    );
    // Lines of a saved version are not those of the report, so there is nothing to fix there.
    const broken = checked?.problems !== undefined && checked.savedVersion === undefined;
    const text =
      agent.status === 'running' && !broken
        ? `${outcome} once you stop; reply now with one line that carries no results`
        : outcome;
    const notes = checked && planStepsText(checked);
    return {
      text: [text, ignored, notes, broken && PLAN_FIX_RULE].filter(Boolean).join('\n'),
    };
  },
});

const discussionPropose = defineTool({
  name: 'discussion_propose',
  act: said('proposed an outcome', 'proposing an outcome', 'proposed {n} outcomes'),
  access: 'write',
  caller: 'agent',
  modes: SERVER_ONLY,
  description:
    'Discussion thread: propose outcome to confirm. Question: answer; finding: decision (ignored needs reason).',
  schema: z.object({
    name: agentName,
    item: z.enum(DISCUSSION_ITEMS),
    n: z.number().int().min(1),
    answer: z.string().min(1).optional(),
    decision: z.enum(FINDING_DECISIONS).optional(),
    reason: z.string().min(1).optional(),
  }),
  run: (carnet, sessionId, args) => {
    const discussion = carnet.discussions.proposeOutcome(sessionId, args.name, {
      item: args.item,
      n: args.n,
      answer: args.answer,
      decision: args.decision,
      reason: args.reason,
    });
    return {
      text: `${discussionLabel(discussion)} proposal recorded: end your turn, the supervisor confirms it`,
    };
  },
});

const specAccept = defineTool({
  name: 'spec_accept',
  act: said('accepted a spec index', 'accepting a spec index'),
  access: 'write',
  caller: 'main',
  modes: INTERACTIVE_ONLY,
  description:
    'Main only, once the human accepts it: writes the index a spec-index agent handed in, attaches its folder and closes it.',
  schema: z.object({ name: agentName }),
  run: (carnet, sessionId, args) => ({
    text: specAcceptedText(carnet.specs.accept(sessionId, args.name)),
  }),
});

const agentDrop = defineTool({
  name: 'agent_drop',
  act: counted(on('closed', 'closing', 'an agent', 'closed {n} agents')),
  access: 'write',
  caller: 'main',
  description: 'Main only. Close committed or abandoned agent.',
  schema: z.object({
    name: agentName,
    reason: z.string().optional().describe('Why closed, for journal'),
  }),
  run: (carnet, sessionId, args) => {
    const current = carnet.agents.require(sessionId, args.name);
    if (current.status === 'closed') return { text: `${current.name} is already closed` };
    const agent = carnet.agents.drop(sessionId, args.name, args.reason);
    return {
      text: `${agent.name} closed${sandboxRemovedSuffix(agent.sandboxRemoved)}${stillAppliedSuffix(stillApplied(carnet, agent.id))}`,
      effects: runsAgents(carnet, sessionId) ? [{ type: 'close', agent: agent.id }] : [],
    };
  },
});

const agentList = defineTool({
  name: 'agent_list',
  act: said('listed the agents', 'listing the agents'),
  access: 'read',
  caller: 'any',
  description: 'Open agents: kind, status, next action, note, report.',
  schema: z.object({
    kind: z.string().min(1).optional().describe('Only this kind'),
    session,
  }),
  run: (carnet, sessionId, args, _currentId, runtime, caller) => {
    const [view] = carnet.status.view({ session: sessionId, kind: args.kind }).sessions;
    const lead = ledBy(carnet, caller);
    const room = runtime?.room?.();
    const lines = (view?.agents ?? [])
      .filter((agent) => !lead || carnet.agents.byId(agent.id)?.job === lead.job)
      .map((agent) =>
        renderAgentListLine(agent, turnFailure(carnet, carnet.agents.byId(agent.id)!)?.cause, room),
      );
    return {
      text: [
        ...(lines.length ? lines : ['no open agents']),
        ...roomLines(carnet, sessionId, room, lead?.job),
      ].join('\n'),
    };
  },
});

const agentQuestions = defineTool({
  name: 'agent_questions',
  act: counted(
    on('read the questions of', 'reading the questions of', 'an agent', 'read {n} question lists'),
  ),
  access: 'read',
  caller: 'main',
  description: "Agent's open questions, with recommendations.",
  schema: z.object({ name: agentName, session }),
  run: (carnet, sessionId, args) => ({
    text: openQuestionsText(carnet, sessionId, args.name),
  }),
});

const agentAnswer = defineTool({
  name: 'agent_answer',
  act: on('answered', 'answering', 'an agent', 'answered {n} times'),
  access: 'write',
  caller: 'main',
  description:
    "Main only. Record human's answers; last one moves agent on; discuss keeps one open.",
  schema: z.object({
    name: agentName,
    answers: z.array(z.object({ n: z.number().int().min(1), answer: z.string().min(1) })).min(1),
  }),
  run: (carnet, sessionId, args) => {
    const result = carnet.agents.answer(
      sessionId,
      args.name,
      args.answers,
      // Set by the gate. Where it judges nothing, the main only records what the human answers.
      (args as { by?: Answerer }).by ?? 'relayed',
    );
    return { text: answerText(result), effects: result.effects };
  },
});

const agentInject = defineTool({
  name: 'agent_inject',
  act: counted(
    on('took in the report of', 'taking in the report of', 'an agent', 'took in {n} reports'),
  ),
  access: 'write',
  caller: 'main',
  description: "When asked. Report section for you ('For the main', plan outline); agent stays.",
  schema: z.object({
    name: agentName,
    section: z.string().optional().describe('Another heading to extract'),
    full: z.boolean().optional().describe('Whole report, only when asked'),
    echo: z.boolean().optional().describe('false: confirm only, agent_report showed it'),
    session,
  }),
  run: (carnet, sessionId, args) => ({
    text: injectText(
      carnet.agents.inject(sessionId, args.name, { section: args.section, full: args.full }),
      args.echo,
    ),
  }),
});

const agentReport = defineTool({
  name: 'agent_report',
  act: counted(on('read the report of', 'reading the report of', 'an agent', 'read {n} reports')),
  access: 'read',
  caller: 'main',
  modes: INTERACTIVE_ONLY,
  description:
    "Main only, on /rucher:next: summary of an agent's report, then the steps of its next action. Show the summary as is, follow the steps.",
  schema: z.object({
    name: z.string().min(1).optional().describe('Name or its start; omit for the first waiting'),
    session,
  }),
  run: (carnet, sessionId, args, _currentId, runtime) => {
    const name = nextAgent(carnet, sessionId, args.name);
    if (!name) return { text: 'Nothing waiting on the user.' };
    // The models, so that a plan's steps are checked as the waiting item checks them.
    const host = {
      models: runtime?.models?.(sessionId),
      ...(runtime?.efforts
        ? { efforts: (model: string) => runtime.efforts!(sessionId, model) }
        : {}),
    };
    return { text: renderReportSummary(carnet.agents.summary(sessionId, name, host)) };
  },
});

// The steps it returns are worded for the session: in a server one, the server runs the agents.
const agentReportServer = defineTool({
  ...agentReport,
  modes: SERVER_ONLY,
  description: "Human asks agent's next action: report summary (show as is), steps.",
});

const promoteSchema = z.object({
  name: agentName,
  kind: z
    .string({ error: PROMOTE_KIND_REQUIRED })
    .min(1, { error: PROMOTE_KIND_REQUIRED })
    .describe('Kind its then names'),
  isolated: z.union([z.string().min(1), z.literal(false)]).optional(),
  base_commit: z.string().optional().describe('Worktree base commit'),
  cold: z.boolean().optional().describe('--cold: new agent takes over from report, old closes'),
  fork: z.boolean().optional(),
  mission: z.string().optional().describe('Required for new agent'),
  ...briefFields,
  new_name: agentName.optional().describe('Else old name numbered'),
  target: z.string().optional(),
  deliver,
});

const promoteServerSchema = promoteSchema.extend({
  isolated: z.literal(false).optional().describe('Isolated kinds: false, no worktree'),
  repo,
});

function promoteOutput(
  carnet: Carnet,
  sessionId: string,
  args: z.infer<typeof promoteSchema> & { repo?: string | undefined },
  _currentId?: unknown,
  runtime?: AgentRuntime,
): ToolOutput {
  const result = carnet.agents.promoteWith(sessionId, args.name, {
    kind: args.kind,
    isolated: args.isolated,
    baseCommit: args.base_commit,
    cold: args.cold,
    fork: args.fork,
    mission: args.mission,
    why: args.why,
    done: args.done,
    newName: args.new_name,
    target: args.target,
    deliver: deliverInput(args.deliver),
    repo: args.repo,
    forkUnavailable: runtime?.forkUnavailable?.(sessionId),
    models: runtime?.models?.(sessionId),
    ...(runtime?.efforts ? { efforts: (model) => runtime.efforts!(sessionId, model) } : {}),
  });
  return {
    text: promoteResultText({ ...result, server: runsAgents(carnet, sessionId) }),
    effects: result.effects,
    acted: [result.agent.name],
  };
}

const agentPromote = defineTool({
  name: 'agent_promote',
  act: counted(on('promoted', 'promoting', 'an agent', 'promoted {n} agents')),
  access: 'write',
  caller: 'main',
  modes: INTERACTIVE_ONLY,
  description:
    'Main only, when asked. Continue an agent as a kind its then promotes to: send the fork the returned message line. A cold agent, or cold, starts a new one from its report and closes the old: launch it. A review promoted to implement takes over the reviewed worktree.',
  schema: promoteSchema,
  run: promoteOutput,
});

const agentPromoteServer = defineTool({
  name: 'agent_promote',
  gesture: { action: 'promote', asked: namedAgent },
  act: counted(on('promoted', 'promoting', 'an agent', 'promoted {n} agents')),
  access: 'write',
  caller: 'main',
  modes: SERVER_ONLY,
  description:
    'Main only, when asked. Continue agent as kind in its then. Review to implement keeps worktree.',
  schema: promoteServerSchema,
  run: promoteOutput,
});

const reviewFindings = defineTool({
  name: 'review_findings',
  act: counted(
    on('read the findings of', 'reading the findings of', 'a review', 'read {n} findings lists'),
  ),
  access: 'read',
  caller: 'main',
  description: "Review's open findings with routes: to decide (deferred last), then to route.",
  schema: z.object({
    name: agentName,
    all: z.boolean().optional().describe('Also decided ones'),
    session,
  }),
  run: (carnet, sessionId, args) => ({
    text: findingsText(carnet, sessionId, args.name, args.all !== true),
  }),
});

const reviewDecide = defineTool({
  name: 'review_decide',
  act: on(
    'decided the findings of',
    'deciding the findings of',
    'a review',
    'decided findings {n} times',
  ),
  access: 'write',
  caller: 'main',
  description:
    'Main only. Decide findings. Pass 1: fix, deferred or ignored (reason). Pass 2: sent, fixed (in main), promoted (reviewer fixes), spawned (agent, kind), ignored. discuss keeps open. None open closes review; override to open reopens.',
  schema: z.object({
    name: agentName,
    decisions: z
      .array(
        z.object({
          n: z.number().int().min(1),
          decision: z.enum([...FINDING_DECISIONS, DISCUSS]),
          reason: z.string().optional(),
          agent: z.string().min(1).optional(),
          kind: z.string().min(1).optional(),
        }),
      )
      .min(1),
    override: z
      .boolean()
      .optional()
      .describe('Only to correct mistake: re-decide decided findings'),
  }),
  run: (carnet, sessionId, args, _currentId, runtime, caller) => {
    const result = carnet.findings.decideAndClose(
      sessionId,
      args.name,
      args.decisions,
      args.override === true,
      ledBy(carnet, caller)
        ? { maker: 'orchestrator' }
        : { maker: 'main', woken: runtime?.woken?.(sessionId) === true },
    );
    return { text: decideResultTextOf(carnet, result), effects: result.effects };
  },
});

const agentBrief = defineTool({
  name: 'agent_brief',
  act: counted(said('read the brief', 'reading the brief', 'read {n} briefs')),
  access: 'write',
  caller: 'agent',
  readsResources: true,
  description: 'Your brief (goal, contract, documents, attachments); read first if prompt says so.',
  schema: z.object({ name: agentName }),
  run: (carnet, sessionId, args, _currentId, runtime, caller) => {
    const lead = ledBy(carnet, caller);
    if (lead) return { text: leadBriefText(carnet, lead) };
    const brief = carnet.brief(sessionId, args.name);
    const agent = carnet.agents.get(sessionId, args.name);
    return {
      text: renderBrief(
        brief,
        agent && resourcesText(agentResources(carnet, agent, runtime?.resources?.(agent.id))),
      ),
    };
  },
});

const refList = defineTool({
  name: 'ref_list',
  act: said('listed the references', 'listing the references'),
  access: 'read',
  caller: 'any',
  description: 'Session or agent reference documents: title, path, size. Read by path.',
  schema: z.object({
    name: agentName.optional().describe('Agent: also own documents'),
  }),
  run: (carnet, sessionId, args) => {
    const references = carnet.references.list(sessionId, { agent: args.name });
    return {
      text: references.length ? references.map(referenceLine).join('\n') : 'No reference documents',
    };
  },
});

const specRead = defineTool({
  name: 'spec_read',
  act: said('read a spec', 'reading a spec', 'read {n} spec pieces'),
  // It notes what was read.
  access: 'write',
  caller: 'any',
  description: 'Read or search a spec.',
  schema: z.object({
    ref: z.string().min(1).optional().describe('id, or id#start of a section title'),
    search: z.string().optional(),
    agent: agentName.optional().describe('Your agent name'),
    folder: z.string().optional().describe('When several hold the id'),
    index: z.string().optional(),
    // The head of a long answer says how to ask for the next one.
    part: z.number().optional(),
  }),
  run: (carnet, sessionId, args) => {
    if (args.search) {
      const { hits, total, skipped, stale, rest } = carnet.specs.search(
        sessionId,
        args.search,
        args,
      );
      const notes = [
        ...stale.map(({ folder, note }) => `${folder}: ${note}`),
        ...(skipped.length
          ? [
              `Not searched: ${firstOf(
                skipped.map(({ folder, file, reason }) =>
                  file ? `${folder} ${file}: ${reason}` : `${folder}: ${reason}`,
                ),
                '; ',
              )}`,
            ]
          : []),
      ];
      if (!total) {
        return { text: [`No match for ${args.search}`, ...notes].join('\n') };
      }
      const shown = hits.length < total ? `, showing ${hits.length}` : '';
      const lines = hits.map((hit) => {
        const where = hit.place ? `${hit.place} · ` : '';
        return `- ${hit.ref} · ${where}${hit.file} line ${hit.line}: ${hit.text}`;
      });
      const more = rest.length
        ? `Not shown: ${firstOf(
            rest.map(({ id, count }) => `${id} (${count})`),
            ', ',
          )}. Narrow with \`ref\` or \`folder\`.`
        : '';
      return {
        text: [
          `${total} match${total === 1 ? '' : 'es'} for ${args.search}${shown}. Open a section with \`spec_read\`.`,
          ...lines,
          more,
          ...notes,
        ]
          .filter(Boolean)
          .join('\n'),
      };
    }
    if (!args.ref) throw new RucherError('INVALID_INPUT', 'spec_read needs ref or search');
    const piece = carnet.specs.part(sessionId, args.ref, { ...args, max: SPEC_PART_BYTES });
    const { entry, section, revision, lines, file, stale, text, part, parts } = piece;
    const next = part < parts ? `, then call again with \`part: ${part + 1}\`` : '';
    const head = [
      args.ref,
      revision !== null && `revision ${revision}`,
      entry.status,
      section === null ? file : `${file} lines ${lines!.from}-${lines!.to}`,
      parts > 1 && `part ${part} of ${parts}${next}`,
      piece.changed && 'changed since part 1: read it again from part 1',
    ];
    const note = stale ? `\n(${stale})` : '';
    return { text: `${head.filter(Boolean).join(' · ')}${note}\n\n${text}` };
  },
});

const queueReorder = defineTool({
  name: 'queue_reorder',
  act: said('reordered the queue', 'reordering the queue'),
  access: 'write',
  caller: 'main',
  description: 'Main only, when asked. Pin agents first in Waiting on user.',
  schema: z.object({
    names: z.array(agentName).min(1).describe('In handling order'),
  }),
  run: (carnet, sessionId, args) => {
    carnet.agents.reorderQueue(sessionId, args.names);
    const view = carnet.status.session(carnet.sessions.require(sessionId));
    const order = view.waiting.map((agent) => agent.name).join(', ');
    return {
      text: order ? `Waiting order: ${order}` : 'nothing waiting',
    };
  },
});

const tableSet = defineTool({
  name: 'table_set',
  act: said('set the Main line', 'setting the Main line'),
  access: 'write',
  caller: 'main',
  description: 'Set Main line: your work, next human action after turn.',
  schema: z.object({
    text: z.string().min(1).describe('Under 60 chars, no paths or backticks'),
    status: z.enum(USER_ACTION_STATUSES).optional().describe('Default discussing'),
  }),
  run: (carnet, sessionId, args) => {
    const item = carnet.table.set(sessionId, { text: args.text, status: args.status });
    return { text: renderTableLine(item) };
  },
});

const agentStep = defineTool({
  name: 'agent_step',
  act: on('updated', 'updating', 'an agent', 'recorded {n} agent steps'),
  access: 'write',
  caller: 'main',
  domain: 'code',
  description:
    "Fork's step: answered → apply or review (running if blocked), applying, applied → test, tested, committed (needs commit) → closed (apply for PR), pushed, pr (link) → closed, dropped (note: reason) → closed, sent_back (loop to previous agent; note: additions), later (queue end), later_after (waits for `after`, then first).",
  schema: z.object({
    name: agentName,
    step: z.enum(AGENT_STEPS),
    commit: z.string().optional(),
    link: z.string().optional(),
    note: z.string().optional().describe('Journal note'),
    next: z.enum(OPEN_AGENT_STATUSES).optional().describe('Override next status'),
    after: agentName.optional().describe('later_after: agent waited on'),
    words,
  }),
  run: (carnet, sessionId, args) => {
    const result = carnet.agents.step(sessionId, args);
    return { text: stepText(result), effects: result.effects };
  },
});

const agentApply = defineTool({
  name: 'agent_apply',
  act: said('applied agents', 'applying agents'),
  access: 'write',
  caller: 'main',
  modes: SERVER_ONLY,
  domain: 'code',
  description: 'Main only, when asked. Apply agents to main checkout, in order.',
  schema: z.object({ agents: z.array(agentName).min(1), unapply: z.boolean().optional(), words }),
  run: (_carnet, sessionId, args, _currentId, runtime) => {
    if (!runtime?.apply || !runtime.unapply) {
      throw new RucherError('APPLY_STATE', 'Nothing here applies agents');
    }
    const agents = [...new Set(args.agents)];
    const pending = args.unapply
      ? runtime.unapply(sessionId, agents)
      : runtime.apply(sessionId, agents);
    return { text: '', pending };
  },
});

const agentCommit = defineTool({
  name: 'agent_commit',
  act: said('committed an agent', 'committing an agent', 'committed {n} agents'),
  access: 'write',
  caller: 'main',
  modes: SERVER_ONLY,
  domain: 'code',
  description: "Commit agent's applied work, once checked.",
  schema: z.object({ name: agentName, words }),
  run: (carnet, sessionId, args, _currentId, runtime) => {
    if (!runtime?.commit) throw new RucherError('APPLY_STATE', 'Nothing here commits agents');
    const { permitted = false, bySetting } = args as { permitted?: boolean; bySetting?: boolean };
    // Kept beside a permission, they would outlive the user's cancel of it.
    const waits = { permitted, bySetting, words: permitted ? undefined : args.words };
    return { text: '', pending: runtime.commit(sessionId, args.name, waits) };
  },
});

const unblock = defineTool({
  name: 'unblock',
  act: said('settled a blocked item', 'settling a blocked item', 'settled {n} blocked items'),
  access: 'write',
  caller: 'main',
  modes: SERVER_ONLY,
  description: 'Settle blocked apply (name), step (job, step) or stopped job (job).',
  schema: z.object({
    name: agentName.optional(),
    job: z.number().int().optional(),
    step: z.string().optional(),
    choice: z.enum(['send-back', 'retry', 'apply-anyway', 'cancel', 'start', 'skip', 'resume']),
    feedback: z.string().optional(),
    words,
  }),
  run: (carnet, sessionId, args, _currentId, runtime) => {
    const { choice, name, step } = args;
    const needed = (what: string) => {
      throw new RucherError('INVALID_INPUT', `${choice} needs ${what}`);
    };
    if (choice !== 'start' && choice !== 'skip' && choice !== 'resume') {
      if (!runtime?.resolveApply) {
        throw new RucherError('APPLY_STATE', 'Nothing here applies agents');
      }
      if (name === undefined) return needed('name');
      const input = { agent: name, choice, feedback: args.feedback };
      return { text: '', pending: runtime.resolveApply(sessionId, input) };
    }
    if (args.job === undefined) return needed('job');
    const job = findJob(carnet, sessionId, args.job);
    if (choice === 'resume') {
      const hold = carnet.steps.holding(sessionId, job);
      if (!hold) throw new RucherError('INVALID_STATUS', `Job ${job} is not stopped`);
      if (hold.by !== 'orchestrator') {
        throw new RucherError(
          'INVALID_STATUS',
          `The user stopped job ${job}: only they let it go on`,
        );
      }
      carnet.steps.hold(sessionId, job, false);
      return { text: `Job ${job} goes on` };
    }
    if (step === undefined) return needed('step');
    if (choice === 'skip') carnet.steps.skip(sessionId, job, step);
    else carnet.steps.restart(sessionId, job, step);
    return {
      text: `Step ${step} of job ${job} ${choice === 'skip' ? 'is skipped' : 'starts again'}`,
    };
  },
});

const tableClear = defineTool({
  name: 'table_clear',
  act: said('cleared the Main line', 'clearing the Main line'),
  access: 'write',
  caller: 'main',
  description: 'Main only. Empty Main line.',
  schema: z.object({}),
  run: (carnet, sessionId) => {
    carnet.table.clear(sessionId);
    return { text: 'Main line cleared' };
  },
});

const logEvent = defineTool({
  name: 'log_event',
  act: said('wrote to the journal', 'writing to the journal', 'wrote {n} journal events'),
  access: 'write',
  caller: 'any',
  description: 'Journal event no agent tool logs.',
  schema: z.object({
    type: z.enum(LOGGABLE_EVENT_TYPES),
    agent: z.string().optional(),
    commit: z.string().optional(),
    link: z.string().optional().describe('Report path or URL'),
    note: z.string().optional(),
  }),
  run: (carnet, sessionId, args) => {
    const event = carnet.events.log(sessionId, {
      type: args.type,
      agent: args.agent,
      commit: args.commit,
      link: args.link,
      note: args.note,
    });
    const parts = ['logged', event.type, event.agent, event.commit].filter(Boolean);
    return { text: parts.join(' ') };
  },
});

const sessionName = z.string().trim().min(1).describe('Short session name');

const sessionNew = defineTool({
  name: 'session_new',
  act: on('named the session', 'naming the session', '', 'named the session {n} times'),
  access: 'write',
  caller: 'main',
  description: 'When human names session: makes it active, resumable by name.',
  schema: z.object({
    name: sessionName,
    purpose: z.string().optional().describe('One line: what session is for'),
  }),
  run: (carnet, sessionId, args) => {
    const named = carnet.sessions.name(sessionId, args.name, args.purpose);
    return {
      text: [
        `Session named ${named.name}.`,
        interfaceById(named.interface).launch?.renameInstruction(named.name ?? args.name),
      ]
        .filter(Boolean)
        .join(' '),
    };
  },
});

const sessionList = defineTool({
  name: 'session_list',
  act: said('listed the sessions', 'listing the sessions'),
  access: 'read',
  caller: 'any',
  description: 'Workspace sessions, latest first, with activity and age.',
  schema: z.object({
    include_temp: z.boolean().optional(),
    include_archived: z.boolean().optional(),
  }),
  run: (carnet, sessionId, args) => {
    const sessions = carnet.sessions.list({
      includeTemp: args.include_temp,
      includeArchived: args.include_archived,
    });
    const states = carnet.sessions.states(sessions);
    const lines = sessions.map((listed) => {
      const current = listed.id === sessionId ? ' (current)' : '';
      const state = states.get(listed.id);
      return `${sessionLabel(listed)} [${listed.kind}, ${state?.activity}, ${state?.age}]${current}`;
    });
    return { text: lines.length ? lines.join('\n') : 'no sessions' };
  },
});

const sessionDrop = defineTool({
  name: 'session_archive',
  act: counted(on('archived', 'archiving', 'a session', 'archived {n} sessions')),
  access: 'write',
  caller: 'main',
  description:
    'Main only, when asked. Archive idle session (or this one), close agents, clean shipped worktrees.',
  schema: z.object({
    name: z.string().trim().min(1).describe('Name, id or id prefix'),
  }),
  run: (carnet, sessionId, args) => {
    const target = carnet.sessions.find(args.name);
    const report: string[] = [];
    const archived = archiveSession(carnet, target.id, {
      own: target.id === sessionId,
      report: (line) => report.push(line),
    });
    return { text: [`Session ${sessionLabel(archived)} archived`, ...report].join('\n') };
  },
});

const sessionResumeInfo = defineTool({
  name: 'session_resume_info',
  act: said("read the session's state", "reading the session's state"),
  access: 'read',
  caller: 'main',
  description: 'Session state (default this one): status, last events, resume command.',
  schema: z.object({
    name: z.string().trim().min(1).optional().describe('Name, id or id prefix'),
  }),
  run: (carnet, sessionId, args, _currentId, runtime) => {
    const target = args.name ? carnet.sessions.find(args.name) : carnet.sessions.require(sessionId);
    const resume = `rucher resume ${target.name ?? target.id} --ws ${target.workspace}`;
    const room = roomLines(carnet, target.id, runtime?.room?.());
    return {
      text: [
        resumeContext(carnet, target),
        ...(room.length ? [room.join('\n')] : []),
        `Resume with: ${resume}`,
      ].join('\n\n'),
    };
  },
});

const logRead = defineTool({
  name: 'log_read',
  act: said('read the journal', 'reading the journal'),
  access: 'read',
  caller: 'any',
  description: 'Last journal events, oldest first.',
  schema: z.object({
    limit: z.number().int().min(1).max(200).optional().describe('Default 20'),
    session,
  }),
  run: (carnet, sessionId, args, _currentId, _runtime, caller) => {
    const lead = ledBy(carnet, caller);
    const limit = args.limit ?? 20;
    const events = lead
      ? carnet.events
          .read(sessionId, 1000)
          .filter(
            (one) => one.agentId !== null && carnet.agents.byId(one.agentId)?.job === lead.job,
          )
          .slice(-limit)
      : carnet.events.read(sessionId, limit);
    return {
      text: events.length ? events.map(formatEventLine).join('\n') : 'no events yet',
    };
  },
});

const passToSession = defineTool({
  name: 'pass_to_session',
  act: said('passed a message on', 'passing a message on', 'passed {n} messages on'),
  access: 'write',
  caller: 'agent',
  modes: SERVER_ONLY,
  description: 'Supervisor reply beyond your task: hand it to session, then go on or end turn.',
  schema: z.object({
    name: agentName,
    text: z.string().trim().min(1).describe('Your words: what session should know or do'),
  }),
  run: (carnet, sessionId, args) => {
    const { name } = carnet.agents.require(sessionId, args.name);
    const passed = {
      from: name,
      text: args.text,
      ...carnet.supervisor.passedOn(sessionId, name),
    };
    return {
      text: 'Passed on to the session',
      effects: [{ type: 'pass-on', session: sessionId, ...passed }],
    };
  },
});

const jobRef = z.union([z.number().int(), z.string().min(1)]).describe('Job number or name');

const jobStart = defineTool({
  name: 'job_start',
  act: said('started a job', 'starting a job', 'started {n} jobs'),
  access: 'write',
  caller: 'main',
  modes: SERVER_ONLY,
  description: 'Main only: steps human spelled out. Else plan agent.',
  schema: z.object({
    title: z.string().min(1).describe(`${JOB_TITLE_MAX} chars max`),
    steps: z
      .array(z.record(z.string(), z.unknown()))
      .min(1)
      .describe(
        'Plan steps: {id, title, kind|preset, brief: {goal, why, done}, deps? (if needed to start), target?, continue?, loop?: {back, rounds?}, run?}',
      ),
    words: z.string().min(1).describe('Their request, verbatim'),
    brief: z.string().optional(),
    destination,
  }),
  run: (carnet, sessionId, args, _currentId, runtime) => {
    const { text, result, effects } = carnet.jobs.start(sessionId, {
      brief: args.brief,
      title: args.title,
      steps: args.steps,
      handover: { words: args.words, source: 'message' },
      destination: destinationInput(args.destination),
      host: {
        models: runtime?.models?.(sessionId),
        forkUnavailable: runtime?.forkUnavailable?.(sessionId),
        ...(runtime?.efforts
          ? { efforts: (model) => runtime.efforts!(sessionId, model) as Effort[] }
          : {}),
      },
    });
    if ('problems' in result) {
      throw new RucherError('INVALID_INPUT', jobRefusedText(result.problems));
    }
    const line = args.destination
      ? `\n${destinationLine(jobDestinationView(carnet, sessionId, result.job))}`
      : '';
    return { text: text! + line, effects };
  },
});

const jobAllow = defineTool({
  name: 'job_allow',
  act: said('noted a permission', 'noting a permission', 'noted {n} permissions'),
  access: 'write',
  caller: 'main',
  modes: SERVER_ONLY,
  description: 'Main only. Keeps lasting ask.',
  schema: z.object({
    job: z.union([z.number().int(), z.string()]).optional(),
    acts: z.array(PermissionActSchema).min(1).describe('Only those named'),
    words: z.string().min(1).describe('Their exact sentence'),
  }),
  run: (carnet, sessionId, args) => {
    const job = args.job === undefined ? undefined : findJob(carnet, sessionId, args.job);
    return { text: permissionGiven(givePermission(carnet, sessionId, { ...args, job })) };
  },
});

const jobRename = defineTool({
  name: 'job_rename',
  act: said('renamed a job', 'renaming a job', 'renamed {n} jobs'),
  access: 'write',
  caller: 'main',
  modes: SERVER_ONLY,
  description: 'Main only, when asked. Rename job.',
  schema: z.object({
    job: jobRef,
    title: z.string().min(1).describe(`${JOB_TITLE_MAX} chars max`),
  }),
  run: (carnet, sessionId, args) => {
    const job = carnet.jobs.rename(sessionId, findJob(carnet, sessionId, args.job), args.title);
    return { text: `Job ${job.id} is now "${job.title}"` };
  },
});

const jobDestination = defineTool({
  name: 'job_destination',
  act: said('set a destination', 'setting a destination', 'set {n} destinations'),
  access: 'write',
  caller: 'main',
  modes: SERVER_ONLY,
  description: "Main only, asked. Job's branch; none: main folder.",
  schema: z.object({ job: jobRef, destination }),
  run: (carnet, sessionId, args) => {
    const job = findJob(carnet, sessionId, args.job);
    const result = carnet.jobs.setDestination(sessionId, job, destinationInput(args.destination));
    const open = result.changed
      ? carnet.agents.list(sessionId).filter((agent) => agent.job === job)
      : [];
    const where = result.view ? destinationLine(result.view) : 'Destination: none, the main folder';
    const lines = [
      `Job ${job} "${result.title}"`,
      where,
      ...result.kept,
      ...(open.length
        ? [`Tell ${open.map((agent) => agent.name).join(', ')}: started with the former one`]
        : []),
    ];
    return { text: lines.join('\n') };
  },
});

const jobDone = defineTool({
  name: 'job_done',
  act: said('declared a job done', 'declaring a job done', 'declared {n} jobs done'),
  access: 'write',
  caller: 'main',
  modes: SERVER_ONLY,
  description: 'Declare job done. Refused while something is missing.',
  schema: z.object({
    job: z.union([z.number().int(), z.string()]).optional(),
    summary: z.string().describe('What was done'),
    commit: z.boolean().optional().describe('Commit work first'),
    words,
  }),
  run: (carnet, sessionId, args, _currentId, runtime, caller) => {
    if (!runtime?.endJob) throw new RucherError('INVALID_STATUS', 'No server runs this job');
    if (args.job === undefined) throw new RucherError('INVALID_INPUT', 'Name the job');
    return {
      text: '',
      pending: runtime.endJob(sessionId, {
        job: findJob(carnet, sessionId, args.job),
        summary: args.summary,
        commit: args.commit,
        words: args.words,
        ...((args as { permitted?: boolean }).permitted ? { permitted: true } : {}),
        ...((args as { bySetting?: boolean }).bySetting ? { bySetting: true } : {}),
        ...(caller === undefined ? {} : { caller }),
      }),
    };
  },
});

const agentInterrupt = defineTool({
  name: 'agent_interrupt',
  gesture: { action: 'stop', asked: namedAgent, perInterrupt: true },
  act: askedToStop,
  access: 'write',
  caller: 'main',
  modes: SERVER_ONLY,
  description: 'Main only, when asked: pause agent, job or all. agent_resume starts them.',
  schema: z.object({ name: agentName.optional(), job: jobRef.optional() }),
  run: (carnet, sessionId, args, _currentId, runtime, caller) => {
    if (args.name !== undefined && args.job !== undefined) {
      throw new RucherError('INVALID_INPUT', 'Give an agent or a job, not both');
    }
    const job = args.job === undefined ? undefined : findJob(carnet, sessionId, args.job);
    const named = args.name === undefined ? undefined : carnet.agents.require(sessionId, args.name);
    const asked = named
      ? [named]
      : carnet.agents
          .list(sessionId)
          .filter((agent) => agent.id !== caller && (job === undefined || agent.job === job));
    const isLead = (agent: (typeof asked)[number]) => agent.role === 'orchestrator';
    // An orchestrator stops first and at rest too: the end of a turn cut here must not wake it.
    const leads = named ? [] : asked.filter((one) => isLead(one) && leadState(one) !== 'stopped');
    const members = asked.filter((agent) => !isLead(agent));
    const atTask = members.filter(
      (agent) =>
        agent.status === 'running' &&
        !agent.pendingStatus &&
        agent.stopped?.kind !== 'down' &&
        !pausedOnRequest(agent),
    );
    // Handed in, it may still answer a message: only that turn is cut.
    const answering = members.filter(
      (agent) => !atTask.includes(agent) && (runtime?.inTurn?.(agent.id) ?? false),
    );
    const running = [...leads, ...atTask, ...answering];
    // In no turn, yet a limit or the calm could set it going again.
    const resting = asked.filter(
      (agent) => !isLead(agent) && !running.includes(agent) && agent.status !== 'closed',
    );
    const paused = resting.filter(
      (agent) =>
        heldForTokens(agent) ||
        agent.stopped?.kind === 'paused' ||
        agent.note?.startsWith(PAUSED_NOTE),
    );
    const byLead = !!ledBy(carnet, caller);
    // A stop made on the user's word is theirs to lift.
    const own = byLead && !runtime?.heard?.(caller!);
    const names = (agents: typeof asked) => agents.map((agent) => agent.name).join(', ');
    // Stopping a job, or all of them, stops its steps from starting too.
    const stopped = named
      ? []
      : carnet.steps.planJobs(sessionId).filter((id) => job === undefined || id === job);
    for (const id of stopped) {
      carnet.steps.hold(sessionId, id, true, own ? 'orchestrator' : undefined);
    }
    const lines = [
      named
        ? atTask.length || isLead(named)
          ? `${named.name}: paused`
          : answering.length
            ? `${named.name}: its running turn is interrupted`
            : `${named.name} is not at work: nothing to pause`
        : leads.length || atTask.length
          ? `Paused: ${names([...leads, ...atTask])}`
          : `No agent ${job === undefined ? '' : `of job ${job} `}is at work`,
    ];
    if (!named && answering.length) lines.push(`Turn interrupted: ${names(answering)}`);
    if (stopped.length) {
      const who = own ? 'you or the supervisor let' : 'the supervisor lets';
      lines.push(`No step of job ${stopped.join(', ')} starts until ${who} it go on`);
    }
    if (paused.length) {
      lines.push(`Paused until started by hand: ${names(paused)}`);
    }
    return {
      text: lines.join('\n'),
      effects: (named ? [named] : [...running, ...resting]).map((agent) => ({
        type: 'interrupt',
        agent: agent.id,
        ...(byLead ? { untold: true } : {}),
      })),
    };
  },
});

const agentResume = defineTool({
  name: 'agent_resume',
  gesture: {
    action: 'resume',
    asked: (args) => (Array.isArray(args.names) ? (args.names as string[]) : []),
  },
  act: said('resumed agents', 'resuming agents', 'resumed agents {n} times'),
  access: 'write',
  caller: 'main',
  modes: SERVER_ONLY,
  description: 'Resume paused or down. Default: all',
  schema: z.object({ names: z.array(z.string()).optional() }),
  run: (_carnet, sessionId, args, _currentId, runtime) => {
    if (!runtime?.resume) {
      throw new RucherError('INVALID_STATUS', 'No server runs these agents');
    }
    const resumed = runtime.resume(sessionId, args.names?.length ? args.names : undefined);
    return {
      text: '',
      acted: [],
      later: resumed.then(resumedText),
      // `later` tells a refusal.
      notes: resumed.then(
        ({ agents }) => resumeOutcomes(agents),
        () => [],
      ),
    };
  },
});

const agentCompact = defineTool({
  name: 'agent_compact',
  act: counted(
    on('asked to compact', 'asking to compact', 'an agent', 'asked to compact {n} agents'),
  ),
  access: 'write',
  caller: 'main',
  modes: SERVER_ONLY,
  description: "Main only, when asked. Compact running agent's context.",
  schema: z.object({
    name: agentName,
    focus: z.string().min(1).optional().describe('What summary should keep'),
  }),
  run: (carnet, sessionId, args, _currentId, runtime) => {
    const agent = carnet.agents.require(sessionId, args.name);
    if (runtime?.resources && !runtime.resources(agent.id)) {
      throw new RucherError('INVALID_STATUS', `${agent.name} is not running: nothing to compact`);
    }
    return {
      text: `${agent.name}: compaction asked`,
      effects: [{ type: 'compact', agent: agent.id, focus: args.focus }],
    };
  },
});

const launchDismiss = defineTool({
  name: 'launch_dismiss',
  act: said('dismissed a proposal', 'dismissing a proposal', 'dismissed {n} proposals'),
  access: 'write',
  caller: 'main',
  modes: SERVER_ONLY,
  description: 'Main only, when asked. Dismiss launch request or proposal.',
  schema: z.object({ proposal: z.number().int().min(1) }),
  run: (carnet, sessionId, args) => {
    carnet.launchProposals.dismiss(sessionId, args.proposal);
    return { text: `Launch proposal ${args.proposal} dismissed` };
  },
});

const refAdd = defineTool({
  name: 'ref_add',
  act: said('added a reference', 'adding a reference', 'added {n} references'),
  access: 'write',
  caller: 'main',
  modes: SERVER_ONLY,
  description: "Add reference doc to session or agent's brief.",
  schema: z.object({
    path: z.string().min(1).describe('Absolute path'),
    name: agentName.optional().describe('Agent: its brief only'),
  }),
  run: (carnet, sessionId, args) => {
    if (!isAbsolute(args.path)) {
      throw new RucherError(
        'INVALID_INPUT',
        `A document is given by absolute path, not ${args.path}`,
      );
    }
    const reference = carnet.references.add(sessionId, args.path, { agent: args.name });
    return { text: referenceLine(reference) };
  },
});

const refRemove = defineTool({
  name: 'ref_remove',
  act: said('removed a reference', 'removing a reference', 'removed {n} references'),
  access: 'write',
  caller: 'main',
  modes: SERVER_ONLY,
  description: 'Main only, when asked. Remove reference document; file stays.',
  schema: z.object({ ref: z.string().min(1).describe('Number or absolute path') }),
  run: (carnet, sessionId, args) => {
    const reference = carnet.references.remove(sessionId, args.ref);
    return { text: `Removed ${referenceLine(reference)}` };
  },
});

const sessionFind = defineTool({
  name: 'session_find',
  act: said('searched the sessions', 'searching the sessions'),
  // It refreshes the search index first.
  access: 'write',
  caller: 'main',
  modes: SERVER_ONLY,
  description: "Text search in this workspace's sessions.",
  schema: z.object({
    question: z.string().min(1),
    limit: z.number().int().min(1).max(20).optional().describe('Sessions, default 5'),
  }),
  run: (carnet, _sessionId, args) => {
    carnet.search.refresh();
    const { sessions } = carnet.search.find(args.question, { limit: args.limit ?? 5 });
    const lines = sessions.map(({ session: found, hits }) =>
      [sessionLabel(found), ...hits.map((hit) => `  ${hit.title}: ${hit.snippet}`)].join('\n'),
    );
    return { text: lines.length ? lines.join('\n') : 'nothing found' };
  },
});

const questionAsk = defineTool({
  name: QUESTION_TOOL,
  act: said('asked a question', 'asking a question', 'asked {n} times'),
  access: 'write',
  caller: 'main',
  modes: SERVER_ONLY,
  asks: true,
  description: 'Ask human, wait. No options: free text.',
  schema: z.object({
    questions: z
      .array(
        z.object({
          question: z.string().min(1),
          header: z.string().optional().describe('Short'),
          options: z
            .array(z.object({ label: z.string().min(1), description: z.string().optional() }))
            .max(4)
            .optional(),
          multiSelect: z.boolean().optional(),
        }),
      )
      .min(1)
      .max(4),
  }),
  run: (_carnet, sessionId, args, _currentId, runtime) => {
    if (!runtime?.ask) {
      throw new RucherError('HARNESS_UNAVAILABLE', 'Nothing here can put a question to the human');
    }
    const questions = args.questions.map(
      ({ question, header = '', options = [], multiSelect = false }) => ({
        text: question,
        header,
        options,
        multiSelect,
      }),
    );
    const asked = runtime.ask(sessionId, { questions }, args);
    return { text: '', pending: asked.answer, abandoned: () => asked.dropped() };
  },
});

export const TOOLS: readonly ToolDefinition[] = [
  questionAsk,
  agentStart,
  agentCreate,
  launchPrepare,
  launchPropose,
  agentModify,
  planSave,
  agentUpdate,
  agentDone,
  discussionPropose,
  agentDrop,
  specAccept,
  agentStep,
  agentApply,
  unblock,
  agentCommit,
  agentList,
  agentQuestions,
  agentAnswer,
  agentInject,
  agentReport,
  agentReportServer,
  agentPromote,
  agentPromoteServer,
  reviewFindings,
  reviewDecide,
  agentBrief,
  refList,
  specRead,
  queueReorder,
  tableSet,
  tableClear,
  logEvent,
  logRead,
  sessionNew,
  sessionList,
  sessionDrop,
  sessionResumeInfo,
  passToSession,
  jobStart,
  jobAllow,
  jobRename,
  jobDestination,
  jobDone,
  agentInterrupt,
  agentResume,
  agentCompact,
  launchDismiss,
  refAdd,
  refRemove,
  sessionFind,
] as readonly ToolDefinition[];
