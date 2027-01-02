import type { CommitInput, ResolveInput } from './apply-engine.ts';
import type { SupervisorWords } from './actions/reply.ts';
import {
  type ContextGaugeView,
  type Effort,
  type ModelInfo,
  type PermissionQuestion,
  type RoomView,
  RucherError,
} from '@rucher/protocol';
import {
  type Agent,
  type AgentContext,
  type AgentGesture,
  agentAccess,
  type EnqueueMainContextInput,
  type Session,
  kindWord,
} from '@rucher/carnet';
import { kindDefOf } from '@rucher/protocol';
import { SERVER_AGENT_RULES } from '@rucher/config';
import {
  coldLaunchMessage,
  coldSystemAppend,
  forkLaunchMessage,
  leadFirstMessage,
  ORCHESTRATOR_CONTRACT,
  promotedMessage,
  type ResumedInput,
  resourcesText,
} from '@rucher/render';
import { lstat, mkdir, realPathStrict, reportPath } from '@rucher/system';
import type { Carnet } from './carnet.ts';
import { WORKSPACE_PROVIDER } from './domains.ts';
import { leadBriefText } from './orchestrator.ts';
import { takeover } from './takeover.ts';
import { copyRefusal, refuseOutsideCopy } from './data-home.ts';
import { type Access, type CallContext, scratchRoots } from './guard.ts';
import { renderBrief } from './mcp/brief.ts';
import { agentNotes, writePlaces, promotedReport } from './notes.ts';
import { agentResources } from './resources.ts';
import { roundMessage } from './verify-rounds.ts';
import { assemblePrompt, workspaceRules } from './prompt/prompt.ts';
import type { Workspace } from './workspace/workspace.ts';
import { contextAppend, globalRulesText, workspaceContext } from './context-files.ts';
import { findHarnessDialect, HEAVY_COMMAND_RULE } from '@rucher/render';
import { withDomainRules } from './domains.ts';
import type { HeldPush } from './push.ts';

const SERVER_AGENT_RULE_TEXT = withDomainRules('serverAgent', SERVER_AGENT_RULES);

export interface PendingAnswer {
  text: string;
  // Called when the caller still waits for the answer.
  answered?: (() => void) | undefined;
}

export interface JobDoneRequest {
  job: number;
  summary: string;
  commit?: boolean | undefined;
  stamp?: string | undefined;
  // The commit rests on a permission of the job, which must still hold when it is made.
  permitted?: boolean | undefined;
  // It rests on `gestures.commit` being `auto`, which must still be when it is made.
  bySetting?: boolean | undefined;
  // The user's, when an agent quotes them.
  words?: string | undefined;
  // Who asked, when an agent did.
  caller?: number | undefined;
}

export interface PassOn {
  session: string;
  from: string;
  // In the agent's words.
  text: string;
  // What the supervisor sent it.
  replies: readonly SupervisorWords[];
  line: string;
}

/**
 * What a gesture asks of the process running a server session's agents. A launch starts the agent
 * as it was registered; a wake sends it a message, resuming its conversation when nothing runs it;
 * a restart does the same after stopping it, because where it runs changed.
 */
export type AgentEffect =
  | { type: 'launch'; agent: number }
  | { type: 'wake'; agent: number; message: string; compact?: string | undefined }
  | { type: 'restart'; agent: number; message: string; compact?: string | undefined }
  | { type: 'close'; agent: number }
  // Untold: whoever asked knows, so nothing says the agent stopped short.
  | { type: 'interrupt'; agent: number; untold?: boolean | undefined }
  | { type: 'compact'; agent: number; focus?: string | undefined }
  // An agent set its own status: its session hears of a block.
  | { type: 'blocked'; agent: number; blocked: boolean }
  // A verify nothing moves any more: the session that leads its job is to hear of it.
  | { type: 'held'; agent: number; line: number }
  // An agent hands its session a reply of the supervisor; `line` is the reply it was.
  | ({ type: 'pass-on' } & PassOn);

/** The port a server implements so core gestures move the agents it runs. */
export interface AgentRuntime {
  // Whether the session's turn under way is one that no message of the user opened.
  woken?: ((session: string) => boolean) | undefined;
  // Whether a message of the user opened or joined the turn an agent is in.
  heard?: ((agent: number) => boolean) | undefined;
  // What `agent_commit` answers.
  commit?:
    | ((
        session: string,
        agent: string,
        waits: NonNullable<CommitInput['waits']>,
      ) => Promise<PendingAnswer>)
    | undefined;
  // `closed` is the `closeMark` of when it was asked: nothing starts if it moved since.
  launch(agent: number, closed?: number): Promise<void>;
  wake(agent: number, message: string, compact?: string, closed?: number): Promise<void>;
  held(agent: number, line: number): Promise<void>;
  restart(agent: number, message: string, compact?: string, closed?: number): Promise<void>;
  closeMark?(agent: number): number | undefined;
  close(agent: number): Promise<void>;
  // Applies the agents' work in order and answers one line for each.
  apply?(session: string, agents: readonly string[]): Promise<PendingAnswer>;
  // Takes their applied work back out of the checkout.
  unapply?(session: string, agents: readonly string[]): Promise<PendingAnswer>;
  resolveApply?(session: string, input: ResolveInput): Promise<PendingAnswer>;
  endJob?(session: string, input: JobDoneRequest): Promise<PendingAnswer>;
  push?(session: string, held: HeldPush): Promise<PendingAnswer>;
  // Puts a question of the session's main to the person; `input` is the call's own.
  ask?(
    session: string,
    question: PermissionQuestion,
    input: unknown,
  ): { answer: Promise<PendingAnswer>; dropped(): void };
  interrupt(agent: number, options?: { untold?: boolean | undefined }): Promise<unknown>;
  // Stops several, in the order that starts none of them meanwhile.
  interruptEach?(
    agents: readonly number[],
    stop: (agent: number) => Promise<unknown>,
  ): Promise<void>;
  compact(agent: number, focus?: string): Promise<unknown>;
  passOn(passed: PassOn): Promise<void>;
  // The points of the machine and who holds them; undefined while none are followed.
  room?(): RoomView | undefined;
  // The heavy commands of the agent that still run and that its hand-in would end; each named once.
  endsWithHandIn?(session: string, agent: number): readonly string[];
  // An orchestrator's answer on who the machine takes first; throws when it is refused.
  pick?(lead: number, names: readonly string[]): string;
  blocked(agent: number, blocked: boolean): Promise<void>;
  // Recorded for the session's main, which reads it with its next turn.
  enqueueMain(session: string, input: EnqueueMainContextInput): void;
  // Starts the named agents again, or every one down, and says what became of each.
  resume?(session: string, names?: readonly string[]): Promise<ResumedInput>;
  // Why the session's main cannot be forked now; null when it can.
  forkUnavailable?(session: string): string | null;
  // The efforts a model takes, when the harness lists them.
  efforts?(session: string, model: string): readonly Effort[];
  // The models last read from the session's harness; empty before a read succeeds.
  models?(session: string): readonly ModelInfo[];
  // Whether a turn of the agent runs, or a message is on its way to one.
  // Records a gesture as a line of its thread; the returned function turns it into a failure.
  noted?: (session: string, note: ActionNote) => (reason: string) => void;
  atWork?(agent: number): boolean;
  // Why a message waits for the agent to be let start; absent when nothing holds it.
  waits?(agent: number): string | undefined;
  // Starts one paused on request, for a message of whoever may pause it.
  unpause?(agent: number, mark?: number): Promise<void>;
  // Moves with each stop asked of it: a message lifts no pause asked after it.
  pauseMark?(agent: number): number;
  // Whether a turn of the agent runs that an interrupt would stop.
  inTurn?(agent: number): boolean;
  // Whether a message it has not read opens another turn after this one.
  goesOn?(agent: number): boolean;
  // What its live runner used: undefined when nothing runs it.
  resources?(agent: number): AgentLiveResources | undefined;
  // Reads its live runner now, so resources reflect the turn in progress.
  refreshResources?(agent: number): Promise<void>;
}

export interface AgentLiveResources {
  // Input and output of the runner's turns.
  tokens?: number | undefined;
  context?: ContextGaugeView | undefined;
}

// A gesture on agents as whoever made it tells it.
export interface ActionNote extends AgentGesture {
  agents: readonly string[];
}

export async function applyEffects(
  runtime: AgentRuntime,
  effects: readonly AgentEffect[],
  // What came of each interrupt: whether a turn was cut, or why it could not be.
  interrupted?: (agent: number, outcome: boolean | Error) => void,
  // The effects are a message of someone who may pause the agents they reach.
  { unpauses = false }: { unpauses?: boolean } = {},
): Promise<void> {
  const failures: unknown[] = [];
  // Taken before any wait.
  const closed = new Map(
    effects.flatMap((effect) =>
      'agent' in effect ? [[effect.agent, runtime.closeMark?.(effect.agent)] as const] : [],
    ),
  );
  const marks = new Map(
    unpauses
      ? effects.flatMap((effect) =>
          'agent' in effect ? [[effect.agent, runtime.pauseMark?.(effect.agent)] as const] : [],
        )
      : [],
  );
  const stops = new Map(
    effects.flatMap((effect) => (effect.type === 'interrupt' ? [[effect.agent, effect]] : [])),
  );
  // One agent that fails to stop must not leave the next ones running.
  const stop = (agent: number) => {
    const stopped = runtime.interrupt(agent, { untold: stops.get(agent)!.untold });
    // Its own stop is not one to hold.
    if (marks.has(agent)) marks.set(agent, runtime.pauseMark?.(agent));
    return stopped.then(
      (cut) => interrupted?.(agent, cut !== false),
      (error: unknown) => {
        failures.push(error);
        interrupted?.(agent, error as Error);
      },
    );
  };
  // With nothing to stop, what is sent is kept before the first wait.
  if (stops.size > 0) {
    if (runtime.interruptEach) await runtime.interruptEach([...stops.keys()], stop);
    else for (const agent of stops.keys()) await stop(agent);
  }
  for (const effect of effects) {
    switch (effect.type) {
      case 'launch':
        await runtime.launch(effect.agent, closed.get(effect.agent));
        break;
      case 'wake':
        await runtime.wake(effect.agent, effect.message, effect.compact, closed.get(effect.agent));
        if (unpauses) await runtime.unpause?.(effect.agent, marks.get(effect.agent));
        break;
      case 'restart':
        await runtime.restart(
          effect.agent,
          effect.message,
          effect.compact,
          closed.get(effect.agent),
        );
        if (unpauses) await runtime.unpause?.(effect.agent, marks.get(effect.agent));
        break;
      case 'close':
        await runtime.close(effect.agent);
        break;
      case 'interrupt':
        break;
      case 'compact':
        await runtime.compact(effect.agent, effect.focus);
        break;
      case 'blocked':
        await runtime.blocked(effect.agent, effect.blocked);
        break;
      case 'held':
        await runtime.held(effect.agent, effect.line);
        break;
      case 'pass-on':
        await runtime.passOn(effect);
        break;
    }
  }
  if (failures.length > 0) throw failures[0];
}

/** A session whose agents the server runs: gestures there carry their effects out themselves. */
export function runsAgents(carnet: Carnet, session: string): boolean {
  return carnet.sessions.get(session)?.mode === 'server';
}

function requireWorkspace(carnet: Carnet): Workspace {
  if (!carnet.workspace) {
    throw new RucherError('NO_WORKSPACE', 'The server runs agents of a workspace only');
  }
  return carnet.workspace;
}

/** Where an agent may write, read from its row on each call so a promotion moves it at once. */
export interface AgentFence {
  access: Exclude<Access, 'main'>;
  cwd: string;
  roots: string[];
  reportPath: string;
}

export function agentFence(carnet: Carnet, agent: Agent): AgentFence {
  const workspace = requireWorkspace(carnet);
  const place = agent.isolatedSpace ?? agent.sandbox;
  return {
    access: agentAccess(agent),
    cwd: place ?? workspace.runDirectory,
    roots: agentRoots(workspace, agent),
    reportPath: reportPath(workspace, agent.name, agent.id),
  };
}

/** The agent's own places; without a workspace it has no report nor notes. */
export function agentRoots(workspace: Workspace | undefined, agent: Agent): string[] {
  const place = agent.isolatedSpace ?? agent.sandbox;
  const report = workspace && reportPath(workspace, agent.name, agent.id);
  const notes = workspace && agentNotes(workspace, agent);
  return [place, report, notes].filter((path) => path != null);
}

/** The guard's view of a call by an agent the server runs. */
export function agentCallContext(
  carnet: Carnet,
  agentId: number,
): { access: Access; context: CallContext } {
  const agent = carnet.agents.byId(agentId);
  if (!agent) throw new RucherError('AGENT_NOT_FOUND', `No agent ${agentId}`);
  const fence = agentFence(carnet, agent);
  const temporaryRoots = scratchRoots(carnet.env, agent.harness);
  return {
    access: fence.access,
    context: {
      label: `the ${kindWord(agent)} contract`,
      isolatedSpace: agent.isolatedSpace,
      ...writePlaces(carnet.workspace, agent, { temporaryRoots, server: true, env: carnet.env }),
      // Every root but the isolated space and sandbox is a file of the agent's own.
      scratchRoots: [
        ...fence.roots.filter((root) => root !== agent.isolatedSpace && root !== agent.sandbox),
        ...temporaryRoots,
      ],
      roots: fence.roots,
      env: carnet.env,
    },
  };
}

/** What its conversation has yet to read of a promotion. */
export function untoldPromotion(carnet: Carnet, agent: Agent): string | undefined {
  return carnet.agents.untold(agent.id) ? untoldMessage(carnet, agent) : undefined;
}

/** What an agent has yet to read: a round a verify sent it, else its promotion. */
export function untoldMessage(carnet: Carnet, agent: Agent): string {
  return roundMessage(carnet, agent) || promotionMessage(carnet, agent);
}

export function promotionMessage(carnet: Carnet, agent: Agent): string {
  return promotedMessage(kindWord(agent), promotedReport(requireWorkspace(carnet), agent));
}

/** What a harness adapter needs to run an agent of a server session. */
export interface AgentStart {
  agent: Agent;
  mode: AgentContext;
  cwd: string;
  dirs: string[];
  roots: string[];
  access: Exclude<Access, 'main'>;
  systemAppend: string;
  // A cold brief shows the resources the agent starts with.
  firstMessage(live?: AgentLiveResources): string;
  // To call once that message has gone to the agent.
  delivered?(): void;
  reportPath: string;
  // The throwaway folder made for this start, to remove once it is empty.
  temporary?: string | undefined;
  // A fork's parent: the main's conversation on the harness.
  forkOf?: string | undefined;
}

function agentRules(workspace: Workspace, env: NodeJS.ProcessEnv): string {
  const extra = workspaceRules(workspace);
  const global = globalRulesText(env);
  const base = `Rucher rules:\n${SERVER_AGENT_RULE_TEXT}\n${HEAVY_COMMAND_RULE}`;
  const withGlobal = global ? `${base}\n\n${global}` : base;
  return extra
    ? `${withGlobal}\n\nRules of the ${workspace.name} workspace:\n${extra}`
    : withGlobal;
}

function withRepoContext(
  append: string,
  workspace: Workspace,
  agent: Agent,
  env: NodeJS.ProcessEnv,
  // Where the job reads some repos, by their path: their instruction files are read there.
  delivered: readonly { repo: string; path: string }[],
): string {
  const dialect = findHarnessDialect(agent.harness);
  const at = new Map(delivered.map(({ repo, path }) => [repo, path]));
  const repos = workspace.repos.map((repo) => ({ ...repo, path: at.get(repo.path) ?? repo.path }));
  const context = workspaceContext(
    { ...workspace, repos },
    {
      nativeFiles: dialect?.nativeInstructionFiles ?? [],
      harness: dialect?.id,
      // The run directory's own file brings the workspace's instructions.
      workspaceText: false,
    },
  );
  const own = contextAppend(context, {
    workspace: dialect?.appendsRepoContext === true,
    repoFiles: true,
  });
  const global = agent.role === 'orchestrator' ? globalRulesText(env) : '';
  return [append, global, own].filter(Boolean).join('\n\n');
}

/** Where the server puts an agent's throwaway folder, and the folder that holds it. */
export function temporaryPlace(
  carnet: Carnet,
  agent: Agent,
): { root: string; path: string } | undefined {
  const temporaryRoots = scratchRoots(carnet.env, agent.harness);
  const { temporary } = writePlaces(carnet.workspace, agent, {
    temporaryRoots,
    server: true,
    env: carnet.env,
  });
  return temporary ? { root: temporaryRoots[0]!, path: temporary } : undefined;
}

// A harness may skip an added directory that is missing. A link standing there is not followed.
function temporaryFolder(carnet: Carnet, agent: Agent): string | undefined {
  if (agentAccess(agent) !== 'read-only') return undefined;
  const temporary = temporaryPlace(carnet, agent)?.path;
  if (!temporary) return undefined;
  try {
    mkdir(temporary, { recursive: true, mode: 0o700 });
    return lstat(temporary).isDirectory() ? temporary : undefined;
  } catch {
    return undefined;
  }
}

function contractText(agent: Agent): string | undefined {
  if (agent.role === 'orchestrator') return ORCHESTRATOR_CONTRACT;
  return kindDefOf(agent).contract || undefined;
}

// cold: a fork the server cannot make, such as from a main with no conversation yet. A cold start's
// brief is its first message, so preparing one records the brief as received.
export function prepareAgentStart(
  carnet: Carnet,
  agent: Agent,
  main: Session,
  options: { cold?: boolean } = {},
): AgentStart {
  const workspace = requireWorkspace(carnet);
  refuseOutsideCopy(copyRefusal(carnet, agent));
  const fence = agentFence(carnet, agent);
  const temporary = temporaryFolder(carnet, agent);
  // Both spellings where a parent is a link, as /tmp is on macOS.
  const own = temporary ? [...new Set([temporary, realPathStrict(temporary)])] : [];
  // Before the brief, which names these folders.
  const job = agent.job === null ? undefined : carnet.jobs.require(agent.session, agent.job);
  const delivered = job?.destination
    ? WORKSPACE_PROVIDER.aimFolders(carnet, agent.session, job.id, job.destination)
    : [];
  const repos = workspace.repos.map((repo) => repo.path);
  const dirs = [
    ...new Set([workspace.runDirectory, ...repos, ...delivered.map(({ path }) => path), ...own]),
  ].filter((dir) => dir !== fence.cwd);
  const mode: AgentContext = options.cold || agent.context === 'cold' ? 'cold' : 'fork';
  const launch = {
    name: agent.name,
    kind: kindWord(agent),
    task: agent.task,
    reportPath: fence.reportPath,
  };
  const base = {
    agent,
    mode,
    cwd: fence.cwd,
    dirs,
    roots: [...fence.roots, ...own],
    access: fence.access,
    reportPath: fence.reportPath,
    temporary,
  };
  if (agent.role === 'orchestrator') {
    const firstMessage = () =>
      leadFirstMessage(leadBriefText(carnet, agent), mode === 'cold') + takeover(carnet, agent);
    return mode === 'cold'
      ? {
          ...base,
          systemAppend: withRepoContext(
            coldSystemAppend({
              kind: kindWord(agent),
              contract: undefined,
              rules: HEAVY_COMMAND_RULE,
            }),
            workspace,
            agent,
            carnet.env,
            delivered,
          ),
          firstMessage,
        }
      : {
          ...base,
          systemAppend: assemblePrompt(workspace, main, carnet.env).text,
          firstMessage,
          forkOf: main.harnessRef ?? main.id,
        };
  }
  if (mode === 'cold') {
    const toSend = carnet.briefToSend(agent.session, agent.name);
    const brief = { ...toSend.brief, contract: undefined };
    return {
      ...base,
      delivered: toSend.delivered,
      systemAppend: withRepoContext(
        coldSystemAppend({
          kind: kindWord(agent),
          contract: contractText(agent),
          rules: agentRules(workspace, carnet.env),
        }),
        workspace,
        agent,
        carnet.env,
        delivered,
      ),
      firstMessage: (live) =>
        coldLaunchMessage(
          launch,
          renderBrief(brief, resourcesText(agentResources(carnet, agent, live))),
        ) + takeover(carnet, agent),
    };
  }
  return {
    ...base,
    systemAppend: assemblePrompt(workspace, main, carnet.env).text,
    firstMessage: () => forkLaunchMessage({ ...launch, rules: SERVER_AGENT_RULE_TEXT }),
    forkOf: main.harnessRef ?? main.id,
  };
}
