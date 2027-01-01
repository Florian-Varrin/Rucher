import { setTimeout as sleep } from 'node:timers/promises';
import { RucherError } from '@rucher/protocol';
import type {
  ApplyBlock,
  ApplyCause,
  ApplyChoice,
  ApplyEntry,
  ApplyFlag,
  ApplyRepo,
} from '@rucher/protocol';
import { type Agent, JOB_TARGET, kindWord, type ProviderData } from '@rucher/carnet';
import { type AgentEffect, runsAgents } from './agent-runtime.ts';
import { exists, processMatches, runAsync } from '@rucher/system';
import {
  blockedCauses,
  commitRefusedLines,
  NOT_TAKEN_UP,
  notCommitableText,
  permissionWithdrawn,
  settingWithdrawn,
  resolveMission,
  resolvingNote,
  sentBackMessage,
} from '@rucher/render';
import { modify } from './actions/agents.ts';
import { create } from './actions/launch.ts';
import {
  askedCommit,
  commitable,
  commitBlockers,
  dueCommits,
  setAskedCommit,
  type AskedCommit,
} from './applied-commit.ts';
import { permissionFor } from './permissions.ts';
import { listWorkspaces } from './workspace/workspace.ts';
import {
  offeredChoices,
  applyWorkedOn,
  applyHeld,
  appliesToMain,
  requireApplicable,
  resolverName,
  resolverOf,
  waitingApply,
  filesLeftOut,
  madeOnTopOf,
} from './apply-choices.ts';
import {
  applyTries,
  atWork,
  keepTries,
  REFUSED_RETRIES,
  serverMove,
  STUCK_RETRIES,
  unstick,
} from './apply-tries.ts';
import {
  type ApplyProvider,
  ApplyRefusal,
  ApplyUntouched,
  type PreparedRepo,
  type RunningProcess,
} from './apply-provider.ts';
import type { Carnet } from './carnet.ts';
import { runStepOf } from './chain-steps.ts';
import { commitsBySetting, showOwedPush } from './gestures.ts';
import { resolvedConfig } from './config.ts';
import { applyProvider, WORKSPACE_PROVIDER } from './domains.ts';
import {
  type HeldPush,
  type MadeCommit,
  type Owed,
  owePushes,
  type Push,
  pushAgreed,
  pushMade,
} from './push.ts';
import { pullRequestText, readReport } from './report.ts';
import { copyRefusal, outsideCopy, refuseOutsideCopy } from './data-home.ts';
import type { CarnetStore } from './store.ts';

export interface ApplyEngineOptions {
  // Holds `apply.check` until the machine has room for it.
  room?: <T>(
    entry: ApplyEntry,
    command: string,
    signal: AbortSignal,
    run: () => Promise<T>,
    waits?: (reason: string | undefined) => void,
    // Set when it checks what a commit takes, not the entry alone.
    before?: 'commit',
  ) => Promise<T>;
  // What git and `apply.check` run with.
  env: NodeJS.ProcessEnv;
  log?: ((line: string) => void) | undefined;
  changed?: ((session: string, repo: ApplyRepo) => void) | undefined;
  blocked?:
    | ((session: string, agent: string, id: number, blocked: ApplyBlock[]) => void)
    | undefined;
  // An apply reached the repo, waits for a choice, or was given up.
  settled?: ((entry: ApplyEntry) => void) | undefined;
  // Whether the agent's conversation can take its work up again.
  resumable?: ((agent: Agent) => boolean) | undefined;
}

export interface ResolveInput {
  agent: string;
  choice: ApplyChoice;
  // Goes to the agent with send-back.
  feedback?: string | undefined;
  id?: number | undefined;
}

export interface ResolveResult {
  entry: ApplyEntry;
  effects: AgentEffect[];
}

// How an apply the supervisor forces is written.
interface Anyway {
  afterCheck: boolean;
}

// `busy`: another write holds a repo. `waiting`: it is a commit that has its check to run.
type Refused = { done: false; busy?: true; waiting?: Waiting; blocked?: ApplyBlock[] };
export interface Waiting {
  // Why there is no room yet; absent once the check runs.
  reason?: string | undefined;
}
export type RevertResult = { done: true } | Refused;
export type UnapplyResult = { done: true; entry: ApplyEntry } | Refused;
export type CommitResult =
  | {
      done: true;
      entries: ApplyEntry[];
      // What was not taken back of the agents' spaces, and why.
      kept: string[];
      // What the closed agents call for.
      effects: AgentEffect[];
      // Read by the push that follows, and not answered.
      owed?: Owed[] | undefined;
    }
  // `retry`: applied work of others may be why. `behind`: it is, and the commit waits for theirs.
  | (Refused & { retry?: true | undefined; behind?: string[] | undefined });

export interface CommitInput {
  // Their entries of the stack; every entry of the session without it.
  agents?: readonly string[] | undefined;
  // Exactly these entries of the stack, in place of `agents`.
  ids?: readonly number[] | undefined;
  // Their entries of the stack that this entry's agent has, in place of `agents`.
  id?: number | undefined;
  // One commit with it; without, one per entry with its report's message.
  message?: string | undefined;
  // The user committed already: the entries leave the stack, nothing is committed.
  byHand?: boolean | undefined;
  // Only passes `apply.check` on the stack: nothing is committed.
  checkOnly?: boolean | undefined;
  // Called once nothing but the commits is left to do; it throws to have none made.
  beforeCommit?: (() => void) | undefined;
  // With `ids`: refused over others' applied work, it waits for theirs and is made then.
  waits?: Pick<AskedCommit, 'permitted' | 'bySetting' | 'words'> | undefined;
}

// A waiting commit the server made, or could not and will not try again by itself.
export interface Retried {
  session: string;
  ids: number[];
  result?: Extract<CommitResult, { done: true }> | undefined;
  refused?: string | undefined;
}

// A commit whose check has yet to pass, and what it was asked to commit.
interface Unchecked {
  command: string;
  stacks: { repo: string; entries: ApplyEntry[] }[];
  ids: number[];
}

interface CommitWait extends Waiting {
  repos: string[];
  ids: number[];
  giveUp: AbortController;
  ended: Promise<void>;
}

// What a commit's lock keeps: `made` once every commit is there.
interface CommitMark {
  phase: 'committing' | 'made';
  ids: number[];
  tag?: string | undefined;
  head?: string | undefined;
  // The `git commit` last started in the repo, which may outlive this process.
  running?: RunningProcess | undefined;
}

const POLL_MS = 500;

const ATTEMPTS = 3;
const CHECK_LINES = 40;

// Applies of one agent that follow each other make one commit.
function perAgent<T extends { id: number }>(stacked: T[], agentOf: (id: number) => number): T[][] {
  const groups: T[][] = [];
  for (const entry of stacked) {
    const last = groups.at(-1);
    if (last && agentOf(last[0]!.id) === agentOf(entry.id)) last.push(entry);
    else groups.push([entry]);
  }
  return groups;
}

// The check before a commit takes minutes, in which what was asked may no longer hold.
function requireStillAsked(
  carnet: Carnet,
  ids: readonly number[],
  { permitted, bySetting }: NonNullable<CommitInput['waits']>,
): void {
  for (const id of ids) {
    const agent = carnet.agents.byId(carnet.applies.agentId(id)!)!;
    if (!commitable(agent)) throw new RucherError('APPLY_STATE', notCommitableText(agent.name));
    if (permitted && !permissionFor(carnet, agent.session, agent.job, 'commit')) {
      throw new RucherError('APPLY_STATE', permissionWithdrawn);
    }
    if (bySetting && !commitsBySetting(carnet)) {
      throw new RucherError('APPLY_STATE', settingWithdrawn);
    }
  }
}

interface Part extends PreparedRepo {
  repo: string;
}

// `check` holds the repo until the choice: the changes are still in it.
type Phase = 'writing' | 'check';

interface Failure {
  blocked: ApplyBlock[];
  // The repos still holding what the write could not take back.
  left: string[];
  // The target changed under the write, which was taken back: it can start again.
  again?: boolean;
}

const block = (
  repo: string,
  cause: ApplyCause,
  lines: string[],
  files: string[] = [],
): ApplyBlock => ({ repo, cause, files, lines });

// Still at work, with a review loop after it that nothing holds it for yet.
function reviewToCome(carnet: Carnet, agent: Agent): boolean {
  const status = agent.pendingStatus ?? agent.status;
  if (!['running', 'blocked', 'answer', 'discussing'].includes(status)) return false;
  const at = runStepOf(carnet, agent);
  return !!at?.current && !!at.run.steps[at.index + 1]?.loop;
}

// A check that passed, on a checkout in that state.
interface Green {
  command: string;
  state: string;
}

const messageLines = (error: unknown) =>
  error instanceof ApplyRefusal ? error.lines : [(error as Error).message];

const refusal = (repo: string, error: unknown) =>
  block(repo, 'target', messageLines(error), error instanceof ApplyRefusal ? error.files : []);

const leftLines = (repo: string, left: string[]) => [
  `These files of ${repo} could not be put back, or changed since: check them`,
  ...left,
];

const tagOf = (id: number) => `${id}-${Math.random().toString(36).slice(2, 8)}`;

function requireQueueable(carnet: Carnet, session: string, name: string): Agent {
  const agent = carnet.agents.require(session, name);
  if (!appliesToMain(agent)) {
    throw new RucherError('APPLY_STATE', `${name} has nothing that goes into the main checkout`);
  }
  refuseOutsideCopy(copyRefusal(carnet, agent));
  requireApplicable(carnet, session, agent);
  return agent;
}

/** Why each agent that cannot be queued is refused, as far as Carnet tells. */
export function applyRefusals(
  carnet: Carnet,
  session: string,
  names: readonly string[],
): Map<string, string> {
  const refused = new Map<string, string>();
  for (const name of names) {
    try {
      const agent = requireQueueable(carnet, session, name);
      const waiting = waitingApply(carnet, agent.id);
      if (waiting) refused.set(name, `its apply is already ${waiting.state}`);
      else if (reviewToCome(carnet, agent)) {
        refused.set(name, 'its review comes first: apply it once it has handed in');
      } else if (agent.status === 'test') {
        refused.set(name, 'it is applied already: test it, then commit');
      }
    } catch (error) {
      if (!(error instanceof RucherError)) throw error;
      refused.set(name, error.message);
    }
  }
  return refused;
}

/**
 * Applies one agent's work to its target, all of it or nothing. No database transaction is open
 * while the provider or the check runs.
 */
export class ApplyEngine {
  private readonly provider: ApplyProvider;
  private readonly stopping = new AbortController();
  private readonly running = new Set<Promise<unknown>>();
  private readonly reverting = new Set<number>();
  private committing: Promise<unknown> | undefined;
  private retrying = false;
  private sweeping = false;
  private pushing: Promise<unknown> = Promise.resolve();
  private readonly waits = new Set<CommitWait>();
  // Applies whose choice is being carried out.
  private readonly resolving = new Set<number>();
  private advancing: Promise<AgentEffect[]> = Promise.resolve([]);

  constructor(
    private readonly store: CarnetStore,
    private readonly options: ApplyEngineOptions,
  ) {
    this.provider = applyProvider(options.env);
  }

  /** Queues the agents as one ordered list. */
  async enqueue(session: string, names: readonly string[]): Promise<ApplyEntry[]> {
    const carnet = this.store.forSession(session);
    const agents = [];
    for (const name of names) agents.push(await this.queueable(carnet, session, name));
    const entries = carnet.applies.enqueue(agents);
    for (const entry of entries) this.tell(carnet, entry);
    return entries;
  }

  /** Why each agent that cannot be queued is refused, the state of its repos included. */
  async refusals(session: string, names: readonly string[]): Promise<Map<string, string>> {
    const carnet = this.store.forSession(session);
    const refused = applyRefusals(carnet, session, names);
    for (const name of names) {
      if (refused.has(name)) continue;
      try {
        await this.queueable(carnet, session, name);
      } catch (error) {
        if (!(error instanceof RucherError)) throw error;
        refused.set(name, error.message);
      }
    }
    return refused;
  }

  private async queueable(carnet: Carnet, session: string, name: string) {
    const agent = requireQueueable(carnet, session, name);
    const repos = await this.reposOf(carnet, agent);
    refuseOutsideCopy(this.outside(carnet, agent, repos));
    return { agentId: agent.id, repos };
  }

  /** The next apply that can go, or nothing to do. */
  async runNext(): Promise<ApplyEntry | undefined> {
    const next = this.carnet().applies.next();
    return next && this.run(next.id);
  }

  /** Undefined when it cannot go now, and stays queued. */
  run(id: number): Promise<ApplyEntry | undefined> {
    return this.track(async () => {
      const entry = this.carnet().applies.get(id);
      if (this.stopping.signal.aborted || entry?.state !== 'queued') return undefined;
      const carnet = this.store.forSession(entry.session);
      if (!this.handedIn(carnet, id)) return undefined;
      return this.go(carnet, entry);
    });
  }

  /** Undefined when its repos are taken. */
  private async go(
    carnet: Carnet,
    entry: ApplyEntry,
    anyway?: Anyway,
  ): Promise<ApplyEntry | undefined> {
    const { id } = entry;
    const repos = entry.repos.map(({ repo }) => repo);
    const before = this.kept(carnet, id);
    if (!carnet.applies.lock({ repos, operation: 'apply', applyId: id })) return undefined;
    this.tell(carnet, entry);
    try {
      // What an earlier attempt kept for a choice.
      await this.discard(before);
      await this.attempt(carnet, entry, anyway);
    } catch (error) {
      this.fail(carnet, entry, error);
    }
    const done = carnet.applies.get(id)!;
    this.tell(carnet, done);
    if (done.state === 'blocked') {
      unstick(carnet, carnet.applies.agentId(done.id)!, done.id);
      carnet.passedUp.drop(done.session, `agent:${carnet.applies.agentId(done.id)}`);
      this.options.blocked?.(done.session, done.agent, done.id, done.blocked!);
    }
    if (done.state === 'applied' || done.state === 'blocked') this.options.settled?.(done);
    return done;
  }

  /**
   * Carries out the supervisor's choice on a blocked apply, or on one sent back that nobody works
   * on. A refusal leaves it where it is.
   */
  resolve(session: string, input: ResolveInput): Promise<ResolveResult> {
    return this.track(async () => {
      const carnet = this.store.forSession(session);
      const { entry, agent } = this.chosen(carnet, session, input);
      if (this.resolving.has(entry.id)) {
        throw new RucherError(
          'APPLY_STATE',
          `A choice on the apply of ${agent.name} is already being carried out`,
        );
      }
      const offered = offeredChoices(carnet, agent, entry);
      if (!offered.includes(input.choice)) {
        const instead = offered.length
          ? `it takes ${offered.join(', ')}`
          : applyWorkedOn(carnet, agent, entry)
            ? `${agent.name} works on it`
            : `it is ${entry.state}`;
        throw new RucherError(
          'APPLY_STATE',
          `The apply of ${agent.name} does not take ${input.choice}: ${instead}`,
        );
      }
      refuseOutsideCopy(
        this.refusedFor(
          carnet,
          entry.id,
          entry.repos.map(({ repo }) => repo),
        ),
      );
      this.resolving.add(entry.id);
      try {
        const effects = await this.carryOut(carnet, entry, agent, input);
        // A new block already started over.
        if (carnet.applies.get(entry.id)!.state !== 'blocked') unstick(carnet, agent.id, entry.id);
        return { entry: carnet.applies.get(entry.id)!, effects };
      } finally {
        this.resolving.delete(entry.id);
        this.tell(carnet, carnet.applies.get(entry.id)!);
      }
    });
  }

  private chosen(
    carnet: Carnet,
    session: string,
    { agent: name, id }: ResolveInput,
  ): { entry: ApplyEntry; agent: Agent } {
    const none = () => new RucherError('APPLY_STATE', `No apply of ${name} waits for a choice`);
    let entry: ApplyEntry | undefined;
    if (id !== undefined) entry = carnet.applies.get(id);
    else {
      const agent = carnet.agents.require(session, name);
      entry = carnet.applies.ofAgent(agent.id).at(-1);
    }
    if (!entry || entry.session !== session || entry.agent !== name) throw none();
    return { entry, agent: carnet.agents.byId(carnet.applies.agentId(entry.id)!)! };
  }

  private async carryOut(
    carnet: Carnet,
    entry: ApplyEntry,
    agent: Agent,
    { choice, feedback }: ResolveInput,
  ): Promise<AgentEffect[]> {
    const { id, session } = entry;
    switch (choice) {
      case 'retry':
        requireApplicable(carnet, session, agent);
        await this.again(id);
        return [];
      case 'cancel': {
        await this.takeOut(id);
        carnet.applies.move(id, 'cancelled');
        await this.release(id);
        return this.dismiss(carnet, session, agent, 'its apply was cancelled');
      }
      case 'apply-anyway':
        await this.applyAnyway(carnet, entry, agent);
        return [];
      case 'send-back': {
        const blocked = entry.blocked;
        if (blocked) {
          await this.takeOut(id);
          await this.handBack(id);
        }
        this.keepReason(carnet, id, blocked, feedback);
        carnet.passedUp.drop(session, `agent:${agent.id}`);
        if (blocked) {
          this.countSendBack(carnet, agent.id, id, blocked);
          keepTries(carnet, agent.id, id, { since: undefined });
          carnet.applies.move(id, 'sent-back');
        } else {
          keepTries(carnet, agent.id, id, { since: new Date().toISOString() });
        }
        return this.deliver(carnet, session, agent, id, this.sentBackWords(carnet, id));
      }
    }
  }

  private countSendBack(
    carnet: Carnet,
    agentId: number,
    id: number,
    blocked: readonly ApplyBlock[],
  ): void {
    const { sent } = applyTries(carnet.agents.byId(agentId)!, id);
    keepTries(carnet, agentId, id, { sent: [...sent, blockedCauses(blocked)] });
  }

  // Why it is sent back stays with it, for whoever has to be told again.
  private keepReason(
    carnet: Carnet,
    id: number,
    blocked: readonly ApplyBlock[] | undefined,
    feedback: string | undefined,
  ): void {
    for (const { repo, data } of this.kept(carnet, id)) {
      const why = blocked?.filter((one) => one.repo === repo) ?? data.why;
      carnet.applies.record(id, repo, {
        providerData: { ...data, why, feedback: feedback ?? data.feedback },
      });
    }
  }

  private sentBackWords(carnet: Carnet, id: number, merged = true): string {
    const kept = this.kept(carnet, id);
    const blocked = kept.flatMap(({ data }) => (data.why ?? []) as ApplyBlock[]);
    const feedback = kept.map(({ data }) => data.feedback as string | undefined).find(Boolean);
    const sides = kept.flatMap(({ repo, data }) => this.provider.sides(data, repo));
    return sentBackMessage(blocked.length ? blocked : undefined, feedback, sides, merged);
  }

  // What a failed check left in the repos, out again before the choice takes effect.
  private async takeOut(id: number): Promise<void> {
    const result = await this.revertAlone(id, false);
    if (result.done) return;
    const why = result.blocked?.flatMap(({ lines }) => lines) ?? ['another write holds a repo'];
    throw new RucherError(
      'APPLY_STATE',
      `Its changes cannot be taken back, so the apply stays blocked:\n${why.join('\n')}`,
    );
  }

  private async applyAnyway(carnet: Carnet, entry: ApplyEntry, agent: Agent): Promise<void> {
    const { id, session } = entry;
    requireApplicable(carnet, session, agent);
    const afterCheck = entry.blocked!.every(({ cause }) => cause === 'check');
    const kept = this.kept(carnet, id);
    if (afterCheck && (await this.stillThere(kept))) {
      carnet.applies.move(id, 'applied', { flags: ['check-failed'] });
      await this.settleApplied(carnet, entry);
      this.options.settled?.(carnet.applies.get(id)!);
      return;
    }
    if (!this.handedIn(carnet, id)) {
      throw new RucherError(
        'APPLY_STATE',
        `${agent.name} has not handed its work in: nothing to apply`,
      );
    }
    if (afterCheck) await this.takeOut(id);
    if (!(await this.go(carnet, entry, { afterCheck }))) {
      throw new RucherError('APPLY_STATE', 'Another write holds a repo: choose again');
    }
  }

  // Whether the repos still hold all that was written there.
  private async stillThere(kept: readonly { repo: string; data: ProviderData }[]) {
    const written = kept.filter(({ data }) => data.written);
    if (!written.length || written.some(({ data }) => data.partial)) return false;
    for (const { repo, data } of written) {
      if (await this.provider.lost(repo, data)) return false;
      if ((await this.provider.missing(repo, data)).length) return false;
    }
    return true;
  }

  // Sends the work to whoever can take it up: the agent, else a new one in its space.
  private async deliver(
    carnet: Carnet,
    session: string,
    agent: Agent,
    id: number,
    message: string,
  ): Promise<AgentEffect[]> {
    const resolver = resolverOf(carnet, session, agent);
    if (resolver) return this.owe(carnet, id, modify(carnet, session, resolver.name, message));
    if (this.options.resumable?.(agent) ?? !!agent.harnessRef) {
      return this.owe(carnet, id, modify(carnet, session, agent.name, message));
    }
    return this.startResolver(carnet, session, agent, id, message);
  }

  // Kept with the apply until carried out: a server that stops in between would lose them.
  private owe(carnet: Carnet, id: number, { effects }: { effects: AgentEffect[] }): AgentEffect[] {
    this.keepOwed(carnet, id, effects);
    return effects;
  }

  private keepOwed(carnet: Carnet, id: number, owed: AgentEffect[] | undefined): void {
    const [first] = this.kept(carnet, id);
    if (first) {
      carnet.applies.record(id, first.repo, { providerData: { ...first.data, owed } });
    }
  }

  private owedBy(carnet: Carnet, id: number): AgentEffect[] {
    return this.kept(carnet, id).flatMap(({ data }) => (data.owed ?? []) as AgentEffect[]);
  }

  /** What the applies sent back still call for: a server that stopped never carried it out. */
  owed(): AgentEffect[] {
    return this.carnet()
      .applies.sentBack()
      .flatMap(({ id }) => this.owedBy(this.carnetOf(id), id))
      .filter((effect) => {
        const agent = 'agent' in effect ? this.carnet().agents.byId(effect.agent) : undefined;
        if (!agent || agent.status === 'closed') return false;
        // A runner records its conversation before the first message: with one, it was launched.
        return effect.type !== 'launch' || !agent.harnessRef;
      });
  }

  /** Forgets the effects carried out. */
  delivered(effects: readonly AgentEffect[]): void {
    if (!effects.length) return;
    const done = new Set(effects.map((effect) => JSON.stringify(effect)));
    for (const { id } of this.carnet().applies.sentBack()) {
      const carnet = this.carnetOf(id);
      const owed = this.owedBy(carnet, id);
      const left = owed.filter((effect) => !done.has(JSON.stringify(effect)));
      if (left.length < owed.length) this.keepOwed(carnet, id, left.length ? left : undefined);
    }
  }

  private startResolver(
    carnet: Carnet,
    session: string,
    agent: Agent,
    id: number,
    message: string,
  ): AgentEffect[] {
    const name = resolverName(agent.name);
    const created = create(carnet, session, {
      name,
      kind: kindWord(agent),
      cold: true,
      isolated: agent.isolatedSpace!,
      mission: resolveMission({
        agent: agent.name,
        task: agent.task,
        report: agent.reportPath,
        message,
      }),
    });
    carnet.agents.setProviderData(created.agent.id, {
      ...carnet.agents.byId(agent.id)!.providerData,
      resolves: id,
    });
    carnet.agents.update(session, agent.name, {
      status: 'apply',
      note: resolvingNote(name),
      blockedOn: name,
    });
    return this.owe(carnet, id, created);
  }

  // Closes the agent that resolved, or was to resolve, another's apply.
  private dismiss(carnet: Carnet, session: string, agent: Agent, why: string): AgentEffect[] {
    const resolver = resolverOf(carnet, session, agent);
    if (!resolver) return [];
    carnet.agents.drop(session, resolver.name, why);
    if (agent.status === 'apply') {
      carnet.agents.update(session, agent.name, { status: 'apply', note: null, blockedOn: null });
    }
    return [{ type: 'close', agent: resolver.id }];
  }

  /**
   * Takes up what was sent back and is handed in again, then runs every queued apply that can go.
   * Gives what the agents it touched call for.
   */
  advance(): Promise<AgentEffect[]> {
    const next = this.advancing.then(() =>
      this.track(async () => {
        const effects: AgentEffect[] = [];
        if (this.stopping.signal.aborted) return effects;
        effects.push(...(await this.settleBlocked()));
        for (const { id, at } of this.carnet().applies.sentBack()) {
          if (this.stopping.signal.aborted) return effects;
          if (this.resolving.has(id)) continue;
          try {
            effects.push(...(await this.takeUp(id, at)));
          } catch (error) {
            const { message } = error as Error;
            this.options.log?.(`apply ${id} not taken up: ${message}`);
            this.notTakenUp(id, `${NOT_TAKEN_UP}${message}`);
          }
        }
        effects.push(...this.dismissLeft());
        const tried = new Set<number>();
        for (;;) {
          const queued = this.carnet().applies.next(tried);
          if (!queued || this.stopping.signal.aborted) return effects;
          tried.add(queued.id);
          await this.run(queued.id);
        }
      }),
    );
    this.advancing = next.catch(() => []);
    return next;
  }

  // What needs no one: an agent back at work, a failed check or a conflict the server can move.
  private async settleBlocked(): Promise<AgentEffect[]> {
    const effects: AgentEffect[] = [];
    for (const { id, at } of this.carnet().applies.blocked()) {
      if (this.stopping.signal.aborted) break;
      if (this.resolving.has(id)) continue;
      const carnet = this.carnetOf(id);
      const entry = carnet.applies.get(id)!;
      const agent = carnet.agents.byId(carnet.applies.agentId(id)!)!;
      const { session } = entry;
      const targets = entry.repos.map(({ repo }) => repo);
      if (this.refusedFor(carnet, id, targets)) continue;
      // Another write holds a repo: its end calls again.
      if (carnet.applies.locks().some(({ repo }) => targets.includes(repo))) continue;
      const handedSince =
        ['apply', 'test', 'review'].includes(agent.status) &&
        !agent.pendingStatus &&
        agent.doneAt !== null &&
        agent.doneAt > at;
      const { stuck, retry } = applyTries(agent, id);
      if (retry) keepTries(carnet, agent.id, id, { retry: false });
      try {
        if (agent.status !== 'closed' && (atWork(agent) || handedSince)) {
          if (stuck !== undefined && !retry) continue;
          effects.push(...(await this.wentBack(carnet, entry, agent, at)));
          unstick(carnet, agent.id, id);
          const sent = carnet.applies.get(id)!.state === 'sent-back';
          if (sent && handedSince) effects.push(...(await this.takeUp(id, at)));
          continue;
        }
        const move = serverMove(carnet, session, agent, entry, retry);
        if (move === 'send-back') {
          await this.requireUncommitted(carnet, id);
          const sent = await this.resolve(session, {
            agent: agent.name,
            id,
            choice: 'send-back',
          });
          effects.push(...sent.effects);
          this.options.settled?.(sent.entry);
        } else if (move === 'take-out') {
          effects.push(...(await this.takeBackClosed(carnet, entry, agent)));
          unstick(carnet, agent.id, id);
        } else if (move === 'check') {
          await this.checkAgain(carnet, entry, agent);
        }
      } catch (error) {
        const { message } = error as Error;
        this.options.log?.(`apply ${id} left blocked: ${message}`);
        keepTries(carnet, agent.id, id, { stuck: message });
        this.tell(carnet, carnet.applies.get(id)!);
      }
    }
    return effects;
  }

  // Whatever set its agent to work again took the apply back to it.
  private async wentBack(
    carnet: Carnet,
    entry: ApplyEntry,
    agent: Agent,
    blockedAt: string,
  ): Promise<AgentEffect[]> {
    const { id, session } = entry;
    const blocked = entry.blocked!;
    // A refusal is not the agent's to fix: it waits in the queue for its next hand-in.
    if (blocked.some(({ cause }) => cause === 'target')) {
      await this.again(id);
      return [];
    }
    // One that already handed in again is only tried again.
    const tell = agent.status === 'running' && !agent.pendingStatus && runsAgents(carnet, session);
    let merged = false;
    this.resolving.add(id);
    try {
      await this.requireUncommitted(carnet, id);
      await this.takeOut(id);
      if (tell) {
        try {
          await this.handBack(id);
          merged = true;
        } catch (error) {
          this.options.log?.(`apply ${id} not merged: ${(error as Error).message}`);
        }
      }
      this.keepReason(carnet, id, blocked, undefined);
      carnet.passedUp.drop(session, `agent:${agent.id}`);
      this.countSendBack(carnet, agent.id, id, blocked);
      keepTries(carnet, agent.id, id, { since: blockedAt });
      carnet.applies.move(id, 'sent-back');
    } finally {
      this.resolving.delete(id);
    }
    const sent = carnet.applies.get(id)!;
    this.tell(carnet, sent);
    this.options.settled?.(sent);
    if (!tell) return [];
    const message = this.sentBackWords(carnet, id, merged);
    return this.owe(carnet, id, { effects: [{ type: 'wake', agent: agent.id, message }] });
  }

  // What the failed check of a closed agent left is taken back: nobody is left to fix it.
  private async takeBackClosed(
    carnet: Carnet,
    entry: ApplyEntry,
    agent: Agent,
  ): Promise<AgentEffect[]> {
    const { id, session } = entry;
    await this.requireUncommitted(carnet, id);
    await this.takeOut(id);
    carnet.applies.move(id, 'cancelled');
    await this.release(id);
    const effects = this.dismiss(carnet, session, agent, 'its apply was cancelled');
    const done = carnet.applies.get(id)!;
    this.tell(carnet, done);
    this.options.settled?.(done);
    return effects;
  }

  // What the server takes back by itself must not be in the history: the next commit would undo it.
  private async requireUncommitted(carnet: Carnet, id: number): Promise<void> {
    for (const { repo, data } of this.kept(carnet, id)) {
      if (!data.written || (await this.provider.lost(repo, data))) continue;
      const files = await this.provider.committed(repo, data);
      if (files.length) {
        throw new RucherError(
          'APPLY_STATE',
          `The history of ${repo} already holds some of its change (${files.join(', ')}): nothing was taken back, as that would undo it in your checkout`,
        );
      }
    }
  }

  // Runs the check a stop of the server cut, on what is still written there.
  private async checkAgain(carnet: Carnet, entry: ApplyEntry, agent: Agent): Promise<void> {
    const { id, session } = entry;
    const repos = entry.repos.map(({ repo }) => repo);
    const check = resolvedConfig(this.options.env, carnet.workspace).values.get('apply.check') as
      | string
      | undefined;
    const kept = this.kept(carnet, id);
    if (!(await this.stillThere(kept))) {
      throw new RucherError('APPLY_STATE', 'What it wrote changed since: check it yourself');
    }
    if (!carnet.applies.lock({ repos, operation: 'apply', applyId: id })) return;
    keepTries(carnet, agent.id, id, { checks: (applyTries(agent, id).checks ?? 0) + 1 });
    this.tell(carnet, entry);
    const parts = kept.map(({ repo, data }) => ({
      repo,
      files: entry.repos.find((one) => one.repo === repo)?.files ?? [],
      data: { ...data, cut: false },
      empty: !data.written,
    })) as Part[];
    try {
      await this.finish(carnet, entry, parts, check, undefined);
    } catch (error) {
      this.fail(carnet, entry, error);
    }
    const done = carnet.applies.get(id)!;
    this.tell(carnet, done);
    if (done.state === 'blocked') {
      carnet.passedUp.drop(session, `agent:${agent.id}`);
      this.options.blocked?.(session, done.agent, id, done.blocked!);
    }
    unstick(carnet, agent.id, id);
    this.options.settled?.(done);
  }

  private markCut(carnet: Carnet, id: number, repos: readonly string[]): void {
    for (const repo of repos) {
      const data = carnet.applies.providerData(id, repo);
      if (data) carnet.applies.record(id, repo, { providerData: { ...data, cut: true } });
    }
  }

  /** What only time may have fixed: repos left locked, and applies their repo refused. */
  sweep(): Promise<void> {
    return this.track(async () => {
      if (this.sweeping || this.stopping.signal.aborted) return;
      this.sweeping = true;
      try {
        await this.recoverLeft();
        await this.retryRefused();
        this.retryStuck();
      } finally {
        this.sweeping = false;
      }
    });
  }

  // Only marks them: the next pass makes the move, and the item stays meanwhile.
  private retryStuck(): void {
    for (const { id } of this.carnet().applies.blocked()) {
      const carnet = this.carnetOf(id);
      const agentId = carnet.applies.agentId(id)!;
      const { stuck, stuckRetries = 0 } = applyTries(carnet.agents.byId(agentId)!, id);
      if (stuck === undefined || stuckRetries >= STUCK_RETRIES) continue;
      keepTries(carnet, agentId, id, { retry: true, stuckRetries: stuckRetries + 1 });
    }
  }

  private async recoverLeft(): Promise<void> {
    this.carnet().applies.releaseDead();
    if (
      !this.carnet()
        .applies.locks()
        .some((lock) => lock.left)
    )
      return;
    await this.alone(() => this.recoverCommits(false, undefined, true));
    await this.recoverWrites(true);
  }

  private async retryRefused(): Promise<void> {
    for (const { id } of this.carnet().applies.blocked()) {
      if (this.stopping.signal.aborted) return;
      if (this.resolving.has(id)) continue;
      const carnet = this.carnetOf(id);
      const entry = carnet.applies.get(id)!;
      const agent = this.handedIn(carnet, id);
      if (!agent || entry.blocked!.some(({ cause }) => cause !== 'target')) continue;
      const retries = applyTries(agent, id).retries ?? 0;
      if (retries >= REFUSED_RETRIES) continue;
      this.resolving.add(id);
      try {
        if (!(await this.accepts(carnet, entry, agent))) continue;
        keepTries(carnet, agent.id, id, { retries: retries + 1 });
        await this.again(id);
      } catch (error) {
        this.options.log?.(`apply ${id} not tried again: ${(error as Error).message}`);
      } finally {
        this.resolving.delete(id);
      }
    }
  }

  // Whether an attempt would get past the repos now, with nothing written.
  private async accepts(carnet: Carnet, entry: ApplyEntry, agent: Agent): Promise<boolean> {
    const repos = entry.repos.map(({ repo }) => repo);
    const parts: Part[] = [];
    const tag = tagOf(entry.id);
    try {
      refuseOutsideCopy(this.outside(carnet, agent, repos));
      if ((await this.provider.repos(carnet, agent, repos)).join('\0') !== repos.join('\0')) {
        return false;
      }
      for (const repo of repos) {
        parts.push({ repo, ...(await this.provider.prepare(carnet, agent, repo, tag)) });
      }
      for (const { repo, data } of parts) {
        if (await this.provider.moved(repo, data)) return false;
      }
      return true;
    } catch {
      return false;
    } finally {
      await this.discard(parts);
    }
  }

  // Nothing moves it any more: it shows, with why.
  private notTakenUp(id: number, why: string): void {
    const carnet = this.carnetOf(id);
    const { session } = carnet.applies.get(id)!;
    const item = `agent:${carnet.applies.agentId(id)}`;
    // Written once: a write calls for the next try.
    if (carnet.passedUp.list(session).get(item)?.why === why) return;
    carnet.passedUp.mark(session, item, { by: 'main', why });
  }

  // Closes the resolvers a stopped server left open.
  private dismissLeft(): AgentEffect[] {
    return this.carnet()
      .applies.resolvers()
      .flatMap(({ session, applyId }) => {
        const carnet = this.store.forSession(session);
        const entry = carnet.applies.get(applyId);
        if (!entry || entry.state === 'sent-back' || this.resolving.has(applyId)) return [];
        const agent = carnet.agents.byId(carnet.applies.agentId(applyId)!)!;
        return this.dismiss(carnet, session, agent, 'its apply no longer waits for it');
      });
  }

  private async takeUp(id: number, sentAt: string): Promise<AgentEffect[]> {
    const carnet = this.carnetOf(id);
    const { session } = carnet.applies.get(id)!;
    const agent = carnet.agents.byId(carnet.applies.agentId(id)!)!;
    if (agent.status === 'closed') return [];
    const handedSince = ({ status, pendingStatus, doneAt }: Agent) =>
      (status === 'apply' || status === 'test') &&
      !pendingStatus &&
      doneAt !== null &&
      doneAt >= sentAt;
    const resolver = resolverOf(carnet, session, agent);
    const worker = resolver ?? agent;
    // Its agent took it back: what it handed in since it blocked counts.
    sentAt = applyTries(agent, id).since ?? sentAt;
    // It gave up its change: nothing will come, and the next ones must not wait for it.
    if (
      worker.status === 'review' &&
      !worker.pendingStatus &&
      worker.nothingToApply &&
      worker.doneAt !== null &&
      worker.doneAt >= sentAt
    ) {
      carnet.applies.move(id, 'cancelled');
      await this.release(id);
      this.tell(carnet, carnet.applies.get(id)!);
      this.options.settled?.(carnet.applies.get(id)!);
      return this.dismiss(carnet, session, agent, 'nothing is left to apply');
    }
    if (resolver) {
      if (!handedSince(resolver)) return [];
      // Its report goes with it.
      const said = this.provider.keepSaid(agent, resolver.reportPath);
      carnet.agents.setProviderData(agent.id, said);
      const queued = await this.again(id, () => handedSince(carnet.agents.byId(resolver.id)!));
      if (queued.state === 'sent-back') return [];
      return this.dismiss(carnet, session, agent, 'its resolution is taken up');
    }
    if (handedSince(agent)) {
      await this.again(id, () => handedSince(carnet.agents.byId(agent.id)!));
    } else if (
      agent.status === 'running' &&
      [agent.note, agent.stopped?.cause].some((text) => text?.startsWith('did not resume'))
    ) {
      return this.startResolver(carnet, session, agent, id, this.sentBackWords(carnet, id));
    }
    return [];
  }

  /**
   * Takes what an apply wrote back out of the repos, keeping what changed since. A revert left half
   * way keeps the repos locked, and the next one finishes it.
   */
  revert(id: number): Promise<RevertResult> {
    return this.track(() => this.revertAlone(id, false));
  }

  /**
   * Takes the agent's entries off the stack, only that one with `id`: their changes leave the
   * repos, the other entries' stay. All of it or nothing.
   */
  unapply(session: string, agent: string, id?: number, agentId?: number): Promise<UnapplyResult> {
    return this.track(async () => {
      const carnet = this.store.forSession(session);
      const named = this.stackOf(carnet, session)
        .flatMap(({ entries }) => entries)
        .filter((entry) => entry.agent === agent)
        // A name is used again once its agent is closed.
        .filter((entry) => agentId === undefined || carnet.applies.agentId(entry.id) === agentId);
      const found = named.filter((entry) => id === undefined || entry.id === id);
      const owner = (entry: ApplyEntry) => carnet.applies.agentId(entry.id);
      // What a later apply wrote does not bring the earlier one's work again.
      const later = (one: ApplyEntry) =>
        named.some((entry) => entry.id > one.id && owner(entry) === owner(one));
      if (found[0] && id !== undefined && later(found[0])) {
        throw new RucherError(
          'APPLY_STATE',
          `A later apply of ${agent} is still applied: take back that one first, or all of its work`,
        );
      }
      const [target, ...older] = [...new Set(found.map((entry) => entry.id))].sort((a, b) => b - a);
      if (target === undefined) {
        throw new RucherError('APPLY_STATE', `${agent} has no such apply to take back`);
      }
      const result = await this.revertAlone(target, true, older);
      if (!result.done) return result;
      const entry = carnet.applies.get(target)!;
      for (const taken of [target, ...older]) this.tell(carnet, carnet.applies.get(taken)!);
      return { done: true, entry };
    });
  }

  /**
   * Commits entries of the stack, built from what their applies wrote: what else is in the checkout
   * stays as it is. The user's hooks run; one that refuses leaves the stack and the history as
   * they were.
   */
  commit(session: string, input: CommitInput = {}): Promise<CommitResult> {
    return this.track(async () => {
      const here = this.waitsOn(session);
      if (input.byHand) {
        // It runs no check, so none under way may hold it up.
        for (const wait of here) wait.giveUp.abort();
        await Promise.all(here.map((wait) => wait.ended));
        while (this.committing) await this.committing;
      } else if (here.length) {
        return { done: false, busy: true, waiting: { reason: here[0]!.reason } };
      }
      const result = await this.alone(() => this.commitStack(session, input));
      const settled =
        'command' in result ? await this.commitOnceRoom(session, input, result) : result;
      return this.pushed(session, this.waited(session, input, settled));
    });
  }

  // Keeps, or forgets, what a refused commit waits for.
  private waited(session: string, input: CommitInput, result: CommitResult): CommitResult {
    const { ids, waits } = input;
    if (result.done || !ids || !waits || result.busy || result.waiting) return result;
    if (this.stopping.signal.aborted) return result;
    const carnet = this.store.forSession(session);
    const blockers = result.retry ? commitBlockers(carnet, ids) : [];
    const behind = blockers.length ? blockers : undefined;
    for (const id of ids) {
      // Waiting again, a later refusal is handed over anew.
      const handed = behind ? undefined : askedCommit(carnet, id)?.handed;
      setAskedCommit(carnet, id, { ...waits, behind, handed });
      this.tell(carnet, carnet.applies.get(id)!);
    }
    if (!behind) return result;
    for (const id of ids) carnet.passedUp.drop(session, `agent:${carnet.applies.agentId(id)}`);
    const names = behind.map((id) => carnet.agents.byId(carnet.applies.agentId(id)!)!.name);
    return { ...result, behind: [...new Set(names)] };
  }

  /** Makes the waiting commits whose wait is over, one at a time. */
  async retryAsked(): Promise<Retried[]> {
    if (this.retrying) return [];
    this.retrying = true;
    const made: Retried[] = [];
    const tried = new Set<string>();
    try {
      for (;;) {
        const due = listWorkspaces(this.options.env)
          .flatMap(({ name }) => dueCommits(this.store.workspace(name)))
          .find(({ ids }) => !tried.has(ids.join()));
        if (!due || this.stopping.signal.aborted) return made;
        const { session, ids, permitted, bySetting, words } = due;
        tried.add(ids.join());
        try {
          const waits = { permitted, bySetting, words };
          const result = await this.commit(session, { ids, waits });
          if (result.done) made.push({ session, ids, result });
          else if (!result.busy && !result.waiting && !result.behind) {
            const refused = (result.blocked ?? []).flatMap(({ lines }) => lines).join('\n');
            if (!this.stopping.signal.aborted) made.push({ session, ids, refused });
          }
        } catch (error) {
          const carnet = this.store.forSession(session);
          // Taken up again or given up since it was found due: nothing to tell.
          const agents = ids.map((id) => carnet.agents.byId(carnet.applies.agentId(id)!)!);
          if (!agents.every(commitable)) continue;
          // Turned off meanwhile: the work waits for the user, with nothing to fix.
          if (bySetting && !commitsBySetting(carnet)) continue;
          for (const id of ids) {
            const asked = askedCommit(carnet, id);
            if (asked) setAskedCommit(carnet, id, { ...asked, behind: undefined });
          }
          made.push({ session, ids, refused: (error as Error).message });
        }
      }
    } finally {
      this.retrying = false;
    }
  }

  /** The push the user was asked about, once they said yes. */
  pushAsked(session: string, held: HeldPush): Promise<string> {
    return this.track(() =>
      this.inTurn(() => pushAgreed(this.store.forSession(session), session, held, this.push)),
    );
  }

  private readonly push: Push = (repo, ask, cancel) => {
    const stop = this.stopping.signal;
    return this.provider.push(repo, ask, cancel ? AbortSignal.any([stop, cancel]) : stop);
  };

  // One after the other: a push must find the earlier one done.
  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    const done = this.pushing.then(work);
    this.pushing = done.catch(() => undefined);
    return done;
  }

  private async pushed(session: string, result: CommitResult): Promise<CommitResult> {
    if (!result.done || !result.owed) return result;
    const { owed, ...rest } = result;
    const carnet = this.store.forSession(session);
    const stopping = () => this.stopping.signal.aborted;
    try {
      const lines = await this.inTurn(() => pushMade(carnet, session, owed, this.push, stopping));
      return { ...rest, kept: [...rest.kept, ...lines] };
    } catch (error) {
      // The commits are there: a push that breaks must not say otherwise.
      this.options.log?.(`push: ${(error as Error).message}`);
      for (const { id } of owed) if (id !== undefined) showOwedPush(session, id);
      return { ...rest, kept: [...rest.kept, `not pushed: ${(error as Error).message}`] };
    }
  }

  /** The commit holding this entry until its check has run, if one is. */
  waitingOn(id: number): Waiting | undefined {
    return [...this.waits].find((wait) => wait.ids.includes(id));
  }

  private waitsOn(session: string): CommitWait[] {
    if (!this.waits.size) return [];
    const repos = this.stackOf(this.store.forSession(session), session).map(({ repo }) => repo);
    return [...this.waits].filter((wait) => wait.repos.some((repo) => repos.includes(repo)));
  }

  // One commit at a time.
  private async alone<T>(work: () => Promise<T>): Promise<T | { done: false; busy: true }> {
    if (this.committing) return { done: false, busy: true };
    const done = work().finally(() => (this.committing = undefined));
    this.committing = done.catch(() => undefined);
    return done;
  }

  // Nothing is held while there is no room: the stack is read again once there is.
  private async commitOnceRoom(
    session: string,
    input: CommitInput,
    { command, stacks, ids }: Unchecked,
  ): Promise<CommitResult> {
    const carnet = this.store.forSession(session);
    const repos = stacks.map(({ repo }) => repo);
    const giveUp = new AbortController();
    const signal = AbortSignal.any([this.stopping.signal, giveUp.signal]);
    let end!: () => void;
    const ended = new Promise<void>((resolve) => (end = resolve));
    const wait: CommitWait = { repos, ids, giveUp, ended };
    const tell = () => {
      for (const id of ids) this.tell(carnet, carnet.applies.get(id)!);
    };
    const givenUp = (): CommitResult => {
      const why = this.stopping.signal.aborted
        ? 'The server stopped before the stack was committed'
        : 'Given up for a commit by hand: commit again if its work is still applied';
      return { done: false, blocked: repos.map((repo) => block(repo, 'check', [why])) };
    };
    const run = async (): Promise<CommitResult> => {
      if (signal.aborted) return givenUp();
      wait.reason = undefined;
      tell();
      if (!carnet.applies.lock({ repos, operation: 'commit' })) return { done: false, busy: true };
      let red: ApplyBlock[];
      try {
        red = await this.redBeforeCommit(carnet, command, stacks, signal);
      } finally {
        carnet.applies.release(repos);
      }
      if (signal.aborted) return givenUp();
      if (red.length) return { done: false, blocked: red };
      while (this.committing) await this.committing;
      const result = await this.alone(() => this.commitStack(session, input, ids));
      // With the entries it was given, it asks for no other check.
      return result as CommitResult;
    };

    this.waits.add(wait);
    try {
      tell();
      const room = this.options.room;
      if (!room) return await run();
      const waits = (reason: string | undefined) => {
        wait.reason = reason;
        tell();
      };
      return await room(stacks[0]!.entries[0]!, command, signal, run, waits, 'commit');
    } finally {
      this.waits.delete(wait);
      end();
      tell();
    }
  }

  private async revertAlone(
    id: number,
    unapply: boolean,
    older: readonly number[] = [],
  ): Promise<RevertResult> {
    if (this.reverting.has(id)) return { done: false, busy: true };
    this.reverting.add(id);
    try {
      return await this.revertOne(id, unapply, older);
    } finally {
      this.reverting.delete(id);
    }
  }

  // `older`: entries an unapply takes back with `id`, newest first.
  private async revertOne(
    id: number,
    unapply: boolean,
    older: readonly number[],
  ): Promise<RevertResult> {
    const carnet = this.carnetOf(id);
    const kept = [id, ...older].flatMap((each) => this.kept(carnet, each));
    const holders = [...new Set(kept.map(({ repo }) => repo))];
    const own = new Set(this.kept(carnet, id).map(({ repo }) => repo));
    const refused = this.refusedFor(carnet, id, holders);
    if (refused) {
      return { done: false, blocked: holders.map((repo) => block(repo, 'target', [refused])) };
    }
    // Nothing is left to take back in a folder that is gone.
    const gone = new Set<ProviderData>();
    for (const { repo, data } of kept) {
      if (data.written && (await this.provider.lost(repo, data))) gone.add(data);
    }
    const written = holders.flatMap((repo) => {
      const steps = kept.flatMap((one) =>
        one.repo === repo && one.data.written && !gone.has(one.data) ? [one.data] : [],
      );
      return steps.length ? [{ repo, data: steps[0]!, steps }] : [];
    });
    if (!written.length) {
      if (unapply) {
        carnet.applies.unapplied(id, [], older);
        await this.discardTaken(carnet, [id, ...older]);
      }
      if (gone.size) this.noteGone(carnet, id);
      return { done: true };
    }
    const repos = written.map(({ repo }) => repo);
    const stuck = carnet.applies
      .locks()
      .filter((lock) => lock.applyId === id && lock.operation === 'unapply');
    const cut = stuck.flatMap(({ repo, writingAt, providerData }) =>
      writingAt === null ? [] : [{ repo, data: providerData!, files: [] }],
    );
    if (stuck.length) {
      const { left, broken } = await this.restore(cut);
      if (broken) return { done: false, blocked: left };
    } else if (!carnet.applies.lock({ repos, operation: 'unapply', applyId: id })) {
      return { done: false, busy: true };
    }
    const tag = tagOf(id);
    const parts: Part[] = [];
    // A repo left half way stays locked, with what was kept for it.
    let held = stuck.length > 0;
    try {
      const blocked: ApplyBlock[] = [];
      for (const { repo, steps } of written) {
        try {
          const part = await this.provider.prepareRevert(repo, steps, `${tag}-undo`);
          parts.push({ repo, ...part });
          const conflict = part.conflict;
          if (conflict) blocked.push(block(repo, 'conflict', conflict.lines, conflict.files));
        } catch (error) {
          blocked.push(refusal(repo, error));
        }
      }
      if (!blocked.length) {
        for (const { repo, data } of parts) {
          if (await this.provider.moved(repo, data)) {
            blocked.push(block(repo, 'target', [`${repo} changed meanwhile: try again`]));
          }
        }
      }
      if (blocked.length) return { done: false, blocked };
      const failure = await this.write(carnet, parts);
      if (failure) {
        held ||= failure.left.length > 0;
        return { done: false, blocked: failure.blocked };
      }
      const settled = written
        .filter(({ repo }) => own.has(repo))
        .map(({ repo, data }) => ({
          repo,
          providerData: { ...data, written: false },
          revert: parts.find((part) => part.repo === repo)!.data,
        }));
      if (unapply) {
        carnet.applies.unapplied(id, settled, older);
        await this.discardTaken(carnet, [id, ...older]);
      } else carnet.applies.settleRevert(id, settled);
      held = false;
      return { done: true };
    } finally {
      if (held) carnet.applies.leave(repos);
      else {
        carnet.applies.release(repos);
        await this.discard([...parts, ...cut]);
      }
      const entry = carnet.applies.get(id);
      if (entry) this.tell(carnet, entry);
    }
  }

  private noteGone(carnet: Carnet, id: number): void {
    const agent = carnet.agents.byId(carnet.applies.agentId(id)!)!;
    if (agent.status === 'closed') return;
    carnet.agents.update(agent.session, agent.name, {
      status: agent.status,
      note: 'its folder is missing: nothing to take back',
    });
  }

  // Takes back unfinished writes, one repo's failure leaving the others to be done.
  private async restore(writes: readonly { repo: string; data: ProviderData; files: string[] }[]) {
    const left: ApplyBlock[] = [];
    const rebuilt = new Map<string, string[]>();
    let broken = false;
    for (const { repo, data, files } of writes) {
      try {
        const restored = await this.provider.restore(repo, data);
        if (restored.rebuilt.length) {
          const lines = [
            `Put back in ${repo}, as they were missing or cut short:`,
            ...restored.rebuilt,
          ];
          rebuilt.set(repo, lines);
          this.options.log?.(lines.join(' '));
        }
        if (restored.left.length) {
          left.push(block(repo, 'check', leftLines(repo, restored.left), restored.left));
        }
      } catch (error) {
        broken = true;
        const lines = [...leftLines(repo, files), ...messageLines(error)];
        left.push(block(repo, 'check', lines, files));
      }
    }
    return { left, rebuilt, broken };
  }

  // What a failed or cut apply left in these repos can then be reverted.
  private recordLeft(carnet: Carnet, id: number, repos: readonly string[]): void {
    for (const repo of repos) {
      const data = carnet.applies.providerData(id, repo);
      if (data) {
        carnet.applies.record(id, repo, {
          providerData: { ...data, written: true, partial: true },
        });
      }
    }
  }

  /**
   * Queues again an apply sent back to its agent, or refused by its repo: the next attempt starts
   * from a new snapshot.
   */
  again(id: number, stillHandedIn?: () => boolean): Promise<ApplyEntry> {
    return this.track(async () => {
      const carnet = this.carnetOf(id);
      const entry = carnet.applies.get(id)!;
      const agentId = carnet.applies.agentId(id)!;
      const targets = entry.repos.map(({ repo }) => repo);
      refuseOutsideCopy(this.refusedFor(carnet, id, targets));
      const repos =
        entry.state === 'sent-back' || targets.some((repo) => !exists(repo))
          ? await this.reposOf(carnet, carnet.agents.byId(agentId)!)
          : undefined;
      // A send back may have set it to work again meanwhile.
      if (stillHandedIn && !stillHandedIn()) return entry;
      const kept = this.kept(carnet, id);
      const queued = carnet.applies.move(id, 'queued', { repos });
      carnet.passedUp.drop(entry.session, `agent:${agentId}`);
      await this.discard(kept);
      this.tell(carnet, queued);
      return queued;
    });
  }

  /**
   * Puts the result of an apply in its agent's space, which starts from the snapshot then. A space
   * that changed since has it worked out again first; nothing is written unless all can be.
   */
  handBack(id: number): Promise<void> {
    return this.track(async () => {
      const carnet = this.carnetOf(id);
      const agentId = carnet.applies.agentId(id)!;
      const agent = () => carnet.agents.byId(agentId)!;
      const targets = this.kept(carnet, id).map(({ repo }) => repo);
      refuseOutsideCopy(this.refusedFor(carnet, id, targets));
      try {
        let stale = false;
        for (const { repo, data } of this.kept(carnet, id)) {
          stale = (await this.provider.handable(agent(), repo, data)) === 'stale' || stale;
        }
        if (stale) await this.prepareAgain(carnet, id);
        for (const { repo, data } of this.kept(carnet, id)) {
          carnet.agents.setProviderData(agentId, await this.provider.handBack(agent(), repo, data));
        }
      } catch (error) {
        if (!(error instanceof ApplyRefusal)) throw error;
        throw new RucherError('APPLY_STATE', error.message);
      }
    });
  }

  private async prepareAgain(carnet: Carnet, id: number): Promise<void> {
    const agent = carnet.agents.byId(carnet.applies.agentId(id)!)!;
    if (agent.status !== 'apply' || agent.pendingStatus) {
      throw new ApplyRefusal([
        `The worktree of ${agent.name} changed and it has not handed it in: send back once it has`,
      ]);
    }
    const before = this.kept(carnet, id);
    const tag = tagOf(id);
    const parts: Part[] = [];
    for (const { repo } of before) {
      parts.push({ repo, ...(await this.provider.prepare(carnet, agent, repo, tag)) });
    }
    this.record(carnet, id, parts);
    await this.discard(before);
  }

  /** Drops what an apply keeps in its repos, once nothing will be done with it again. */
  release(id: number): Promise<void> {
    return this.track(async () => {
      const carnet = this.carnetOf(id);
      const kept = this.kept(carnet, id);
      const targets = kept.map(({ repo }) => repo);
      // What is kept in a repo outside a copy belongs to the real data.
      if (!this.refusedFor(carnet, id, targets)) await this.discard(kept);
    });
  }

  // Each repo's applied entries of the session, oldest first.
  private stackOf(carnet: Carnet, session: string): { repo: string; entries: ApplyEntry[] }[] {
    return carnet.applies.status().flatMap(({ repo, stack }) => {
      const entries = stack.filter((entry) => entry.session === session);
      return entries.length ? [{ repo, entries }] : [];
    });
  }

  // `checked`: the entries the check just passed for; without it, an unchecked stack is given back.
  private async commitStack(
    session: string,
    input: CommitInput,
    checked?: readonly number[],
  ): Promise<CommitResult | Unchecked> {
    const carnet = this.store.forSession(session);
    // A commit whose end could not be done is finished first.
    await this.recoverCommits(true);
    const wanted = input.agents && new Set(input.agents);
    const owner = input.id === undefined ? undefined : carnet.applies.agentId(input.id);
    if (input.id !== undefined && (wanted || owner === undefined)) {
      const why = wanted ? 'Name either agents or an apply' : `There is no apply ${input.id}`;
      throw new RucherError('APPLY_STATE', why);
    }
    const stack = this.stackOf(carnet, session);
    // A name is reused once its agent is gone: it means the latest one with work here.
    const latest = new Map<string, number>();
    for (const { id, agent } of stack.flatMap(({ entries }) => entries)) {
      latest.set(agent, Math.max(carnet.applies.agentId(id)!, latest.get(agent) ?? 0));
    }
    const listed = input.ids && new Set(input.ids);
    // A dropped agent's work is committed only when named.
    const taken = (entry: ApplyEntry) => {
      if (listed) return listed.has(entry.id);
      if (owner !== undefined) return carnet.applies.agentId(entry.id) === owner;
      if (wanted) {
        return (
          wanted.has(entry.agent) && latest.get(entry.agent) === carnet.applies.agentId(entry.id)
        );
      }
      const agent = carnet.agents.byId(carnet.applies.agentId(entry.id)!)!;
      return input.byHand === true || agent.status !== 'closed';
    };
    const stacks = stack
      .map(({ repo, entries }) => ({ repo, entries: entries.filter(taken) }))
      .filter(({ entries }) => entries.length);
    const chosen = new Map<number, ApplyEntry>();
    for (const { entries } of stacks) for (const entry of entries) chosen.set(entry.id, entry);
    const names = new Set([...chosen.values()].map((entry) => entry.agent));
    for (const name of wanted ?? []) {
      if (!names.has(name)) {
        throw new RucherError('APPLY_STATE', `${name} has no applied changes to commit`);
      }
    }
    if (!chosen.size) {
      const named = owner === undefined ? undefined : carnet.agents.byId(owner)!.name;
      const why = named
        ? `${named} has no applied changes to commit`
        : 'Nothing is applied and uncommitted';
      throw new RucherError('APPLY_STATE', why);
    }
    const ids = [...chosen.keys()].sort((a, b) => a - b);
    const repos = stacks.map(({ repo }) => repo);
    if (checked && checked.join() !== ids.join()) {
      const line = 'The stack changed while the commit waited: nothing was committed, commit again';
      return { done: false, blocked: repos.map((repo) => block(repo, 'target', [line])) };
    }
    for (const id of ids) refuseOutsideCopy(this.refusedFor(carnet, id, repos));
    // Read before locking: with a broken config, the check would not be known.
    const check =
      input.byHand || checked
        ? undefined
        : (resolvedConfig(this.options.env, carnet.workspace).values.get('apply.check') as
            | string
            | undefined);
    const messages = new Map<number, string>();
    if (!input.byHand && !input.checkOnly && input.message === undefined) {
      for (const id of ids) messages.set(id, this.messageOf(carnet, id, chosen.get(id)!.agent));
    }
    if (!carnet.applies.lock({ repos, operation: 'commit' })) return { done: false, busy: true };

    // Once marked, only what follows the commits frees the locks.
    let marked = false;
    try {
      if (input.checkOnly) {
        if (check && !(await this.passed(carnet, check, stacks))) {
          return { command: check, stacks, ids };
        }
        return { done: true, entries: [], kept: [], effects: [] };
      }
      if (input.byHand) {
        const refused: ApplyBlock[] = [];
        for (const { repo, entries } of stacks) {
          const steps = entries.map(({ id }) => carnet.applies.providerData(id, repo)!);
          await this.provider
            .requireFolder(repo, steps)
            .catch((error: unknown) => refused.push(refusal(repo, error)));
        }
        if (refused.length) return { done: false, blocked: refused };
        for (const repo of repos) this.markCommit(carnet, repo, {}, ids, 'made');
        marked = true;
        const none = new Map(repos.map((repo) => [repo, {}]));
        return await this.settleCommit(ids, none, new Map());
      }
      const work = stacks.map(({ repo, entries }) => {
        const stacked = entries.map(({ id }) => ({
          id,
          data: carnet.applies.providerData(id, repo)!,
        }));
        const commits =
          input.message === undefined
            ? perAgent(stacked, (id) => carnet.applies.agentId(id)!).map((own) => ({
                ids: own.map(({ id }) => id),
                step: own.map(({ data }) => data),
                message: messages.get(own.at(-1)!.id)!,
              }))
            : [
                {
                  ids: stacked.map(({ id }) => id),
                  step: stacked.map(({ data }) => data),
                  message: input.message,
                },
              ];
        return { repo, commits };
      });
      const conflicted = [...chosen.values()]
        .filter((entry) => entry.flags?.includes('conflicts'))
        .map((entry) => entry.agent);
      if (conflicted.length) {
        const line = `${conflicted.join(', ')} was applied with conflict markers: commit by hand`;
        return { done: false, blocked: repos.map((repo) => block(repo, 'target', [line])) };
      }
      const plans = new Map<string, ProviderData>();
      const blocked: ApplyBlock[] = [];
      // Where something is left to commit, for the check to prove.
      const left = new Set<string>();
      for (const { repo, commits } of work) {
        try {
          const steps = commits.map(({ step }) => step);
          const { data, conflict, empty } = await this.provider.planCommit(repo, steps);
          plans.set(repo, data);
          if (!empty) left.add(repo);
          if (conflict) blocked.push(block(repo, 'conflict', conflict.lines, conflict.files));
        } catch (error) {
          blocked.push(refusal(repo, error));
        }
      }
      if (blocked.length) {
        const retry = blocked.every(({ cause }) => cause === 'conflict');
        return { done: false, blocked, ...(retry ? { retry } : {}) };
      }
      if (check) {
        const due = stacks.filter(({ repo }) => left.has(repo));
        if (!(await this.passed(carnet, check, due))) return { command: check, stacks, ids };
      }

      input.beforeCommit?.();
      if (input.waits) requireStillAsked(carnet, ids, input.waits);
      for (const repo of repos) this.markCommit(carnet, repo, plans.get(repo)!, ids);
      marked = true;
      const made = new Map<number, string>();
      const added: (MadeCommit & { ids: number[] })[] = [];
      for (const { repo, commits } of work) {
        try {
          for (const { step, message, ids: of } of commits) {
            // A commit under way is left to end; no other starts.
            if (this.stopping.signal.aborted) {
              throw new ApplyRefusal(['The server stopped before the stack was committed']);
            }
            const plan = plans.get(repo)!;
            const at = await this.provider.head(repo);
            const hash = await this.provider.commit(repo, plan, step, message, (running) =>
              this.markCommit(carnet, repo, { ...plan, running }, ids),
            );
            for (const id of of) made.set(id, hash);
            // Already there, committed by hand: not a commit of these.
            if (hash === at) continue;
            added.push({
              repo,
              ref: plan.ref as string,
              hashes: await this.provider.between(repo, at, hash),
              jobs: of.map((id) => carnet.agents.byId(carnet.applies.agentId(id)!)!.job),
              ids: of,
            });
          }
        } catch (error) {
          const { undone, left } = await this.undo([...plans]);
          // A repo that cannot be put back stays locked, for the next start.
          if (undone) marked = false;
          const failed = refusal(repo, error);
          failed.lines = [...failed.lines, ...left];
          const retry = !this.stopping.signal.aborted;
          return { done: false, blocked: [failed], ...(retry ? { retry } : {}) };
        }
      }
      for (const repo of repos) this.markCommit(carnet, repo, plans.get(repo)!, ids, 'made');
      return await this.settleCommit(ids, plans, made, added);
    } finally {
      if (!marked) carnet.applies.release(repos);
      // Those still held have nothing left running.
      carnet.applies.leave(repos);
      for (const id of chosen.keys()) this.tell(carnet, carnet.applies.get(id)!);
    }
  }

  private markCommit(
    carnet: Carnet,
    repo: string,
    plan: ProviderData,
    ids: number[],
    phase: CommitMark['phase'] = 'committing',
  ): void {
    carnet.applies.markWriting(repo, { ...plan, phase, ids });
  }

  // `undone` once no repo is left to put back; `left` says what stays, commits and stashes.
  private async undo(plans: readonly (readonly [string, ProviderData])[]) {
    let undone = true;
    const left: string[] = [];
    for (const [repo, plan] of plans) {
      try {
        left.push(...(await this.provider.uncommit(repo, plan)));
        // A commit that could not be taken back is still to be staged.
        await this.provider.syncIndex(repo, plan);
      } catch (error) {
        undone = false;
        this.options.log?.(`commit not undone in ${repo}: ${(error as Error).message}`);
      }
    }
    return { undone, left };
  }

  // Every commit is there: all that follows can be done again.
  private async settleCommit(
    ids: readonly number[],
    plans: ReadonlyMap<string, ProviderData>,
    commits: ReadonlyMap<number, string>,
    // What each commit added, where this process made it.
    added?: readonly (MadeCommit & { ids: number[] })[],
  ): Promise<CommitResult> {
    const carnet = this.carnetOf(ids[0]!);
    // Before anything that releases the repos: cut after it, the push is still asked.
    const kept: string[] = [];
    const owed = await this.owedPushes(carnet, ids, plans, added, kept);
    const effects: AgentEffect[] = [];
    let synced = true;
    for (const [repo, plan] of plans) {
      if (!('tag' in plan)) continue;
      try {
        await this.provider.syncIndex(repo, plan);
      } catch (error) {
        synced = false;
        kept.push(`${repo} still shows the commit as staged changes: ${(error as Error).message}`);
      }
    }
    // By agent, whose work its destination does not hold: it stays applied, with its worktree.
    const lacking = await this.lacking(carnet, ids, added);
    for (const id of ids) {
      const agentId = carnet.applies.agentId(id)!;
      if (lacking.has(agentId)) {
        const asked = askedCommit(carnet, id);
        if (asked) setAskedCommit(carnet, id, { ...asked, behind: undefined });
        const { name } = carnet.agents.byId(agentId)!;
        const said = `${name}: kept applied, ${lacking.get(agentId)}`;
        if (!kept.includes(said)) kept.push(said);
      } else if (carnet.applies.get(id)!.state === 'applied') carnet.applies.move(id, 'committed');
    }
    const entries = ids.map((id) => carnet.applies.get(id)!);
    const latest = new Map(entries.map((entry) => [carnet.applies.agentId(entry.id)!, entry]));
    for (const [agentId, last] of latest) {
      if (lacking.has(agentId)) continue;
      try {
        const hash = commits.get(last.id) ?? (await this.provider.head(last.repos[0]!.repo));
        const said = await this.close(carnet, agentId, last, hash.slice(0, 8), effects);
        if (said) kept.push(`${last.agent}: ${said}`);
      } catch (error) {
        kept.push(`${last.agent}: kept open, ${(error as Error).message}`);
      }
    }
    // An agent still open keeps what was applied: its next apply starts from there.
    for (const agentId of latest.keys()) {
      const { job, status, session: owner } = carnet.agents.byId(agentId)!;
      // A review of the job still to come reads these commits.
      if (status !== 'closed' || (job !== null && carnet.steps.jobReviewAhead(owner, job)))
        continue;
      for (const { id, state } of carnet.applies.ofAgent(agentId)) {
        if (state === 'committed' || state === 'unapplied') {
          await this.discard(this.kept(carnet, id));
        }
      }
    }
    // Locks that stay have the next commit or start finish the job.
    if (synced) carnet.applies.release([...plans.keys()]);
    else carnet.applies.leave([...plans.keys()]);
    return { done: true, entries, kept, effects, ...(owed.length ? { owed } : {}) };
  }

  private async owedPushes(
    carnet: Carnet,
    ids: readonly number[],
    plans: ReadonlyMap<string, ProviderData>,
    added: readonly MadeCommit[] | undefined,
    // Told to the user with the commit.
    kept: string[],
  ): Promise<Owed[]> {
    const entries = ids.map((id) => carnet.applies.get(id)!);
    // Settled before: its push was owed then.
    if (!entries.some(({ state }) => state === 'applied')) return [];
    try {
      const made = added ?? (await this.madeUnder(carnet, ids, plans));
      return await owePushes(
        carnet,
        entries[0]!.session,
        made,
        (repo, ref) => this.provider.followed(repo, ref),
        added !== undefined,
      );
    } catch (error) {
      const said = `not pushed: ${(error as Error).message}`;
      this.options.log?.(said);
      kept.push(said);
      return [];
    }
  }

  // Of a commit another process made: all its entries' jobs answer for each of its commits.
  private async madeUnder(
    carnet: Carnet,
    ids: readonly number[],
    plans: ReadonlyMap<string, ProviderData>,
  ): Promise<MadeCommit[]> {
    const jobs = ids.map((id) => carnet.agents.byId(carnet.applies.agentId(id)!)!.job);
    const made: MadeCommit[] = [];
    for (const [repo, plan] of plans) {
      if (!('tag' in plan)) continue;
      const hashes = await this.provider.made(repo, plan);
      if (hashes.length) made.push({ repo, ref: plan.ref as string, hashes, jobs });
    }
    return made;
  }

  private async lacking(
    carnet: Carnet,
    ids: readonly number[],
    added: readonly { repo: string; ids: number[] }[] = [],
  ): Promise<Map<number, string>> {
    const found = new Map<number, string>();
    const repos = ids.flatMap((id) => carnet.applies.get(id)!.repos.map(({ repo }) => repo));
    for (const repo of new Set(repos)) {
      const stack = carnet.applies.repo(repo).stack.filter(({ id }) => ids.includes(id));
      const steps = stack.map(({ id }) => carnet.applies.providerData(id, repo)!);
      const said = await this.provider.lacking(repo, steps);
      const fresh = new Set(added.filter((one) => one.repo === repo).flatMap((one) => one.ids));
      for (const [at, why] of said.entries()) {
        // Just committed from its change: what a hook did to it there is the repo's choice.
        if (why && !fresh.has(stack[at]!.id))
          found.set(carnet.applies.agentId(stack[at]!.id)!, why);
      }
    }
    return found;
  }

  // Closes an agent whose work is all committed, and takes back its spaces.
  private async close(
    carnet: Carnet,
    agentId: number,
    last: ApplyEntry,
    commit: string,
    effects: AgentEffect[],
  ): Promise<string | undefined> {
    const waiting = ['applied', 'queued', 'applying', 'blocked', 'sent-back'];
    if (carnet.applies.ofAgent(agentId).some((entry) => waiting.includes(entry.state))) {
      return 'kept, as more of its work waits';
    }
    const agent = carnet.agents.byId(agentId)!;
    const open = agent.status !== 'closed';
    const lost = filesLeftOut(carnet, agentId);
    if (lost.length) {
      return `kept, as work taken back is in neither the commit nor the checkout: ${lost.join(', ')}`;
    }
    if (open && (agent.status !== 'test' || agent.pendingStatus)) {
      return `kept, as it is ${agent.pendingStatus ?? agent.status}`;
    }
    for (const { data } of this.kept(carnet, last.id)) {
      if (!(await this.provider.holdsOnly(data))) {
        return 'kept, as its worktree holds more than what was committed';
      }
    }
    if (!open) return WORKSPACE_PROVIDER.release(carnet, agent);
    const step = carnet.agents.step(last.session, {
      name: agent.name,
      step: 'committed',
      commit,
    });
    effects.push(...step.effects);
    return step.released?.startsWith('worktree kept') ? step.released : undefined;
  }

  private messageOf(carnet: Carnet, id: number, name: string): string {
    const agent = carnet.agents.byId(carnet.applies.agentId(id)!)!;
    const title = pullRequestText(readReport(agent.reportPath) ?? '').title;
    if (title) return title;
    throw new RucherError('APPLY_STATE', `${name}'s report has no commit message: give one`);
  }

  // Finishes a commit whose commits are all there, else takes them back.
  private async recoverCommits(madeOnly = false, only?: string, leftOnly = false): Promise<void> {
    const carnet = this.carnet();
    const locks = carnet.applies
      .locks()
      .filter((lock) => lock.operation === 'commit' && (!leftOnly || lock.left));
    const byCommit = new Map<string, typeof locks>();
    for (const lock of locks) {
      const mark = lock.providerData as CommitMark | null;
      // Two commits never share an entry.
      const key = mark ? mark.ids.join() : `unmarked ${lock.repo}`;
      byCommit.set(key, [...(byCommit.get(key) ?? []), lock]);
    }
    for (const [key, group] of byCommit) {
      if (only !== undefined && key !== only) continue;
      const marks = group.flatMap(({ repo, providerData }) =>
        providerData ? [{ repo, mark: providerData as unknown as CommitMark }] : [],
      );
      const made = marks.some(({ mark }) => mark.phase === 'made');
      if (madeOnly && !made) continue;
      const repos = group.map(({ repo }) => repo);
      let refused = repos.map((repo) => outsideCopy(carnet, 'the checkout', repo)).find(Boolean);
      for (const id of marks[0]?.mark.ids ?? []) refused ??= this.refusedFor(carnet, id, repos);
      if (refused) {
        this.options.log?.(`commit not recovered: ${refused}`);
        carnet.applies.leave(repos);
        continue;
      }
      const running = marks.flatMap(({ mark }) =>
        !made && mark.running && processMatches(mark.running.processId, mark.running.start)
          ? [mark.running]
          : [],
      );
      // Taken back now, a commit still under way would land afterwards.
      if (running.length) {
        this.recoverOnceEnded(key, running, marks[0]!.mark.ids);
        continue;
      }
      try {
        const plans = marks.map(({ repo, mark }) => [repo, { ...mark }] as const);
        if (made) {
          const result = await this.settleCommit(marks[0]!.mark.ids, new Map(plans), new Map());
          if (result.done && result.kept.length) this.options.log?.(result.kept.join(', '));
        } else {
          const { undone, left } = await this.undo(plans);
          if (left.length) this.options.log?.(left.join(', '));
          if (!undone) {
            carnet.applies.leave(group.map(({ repo }) => repo));
            continue;
          }
        }
        // Repos locked and not yet marked have nothing to finish or undo.
        const marked = new Set(made ? marks.map(({ repo }) => repo) : []);
        carnet.applies.release(group.map(({ repo }) => repo).filter((repo) => !marked.has(repo)));
      } catch (error) {
        this.options.log?.(`commit not recovered: ${(error as Error).message}`);
        carnet.applies.leave(group.map(({ repo }) => repo));
      }
    }
  }

  private recoverOnceEnded(key: string, running: RunningProcess[], ids: number[]): void {
    const pids = running.map(({ processId }) => processId).join(', ');
    this.options.log?.(
      `commit still running (process ${pids}): its repos stay locked until it ends`,
    );
    const alive = () => running.some((one) => processMatches(one.processId, one.start));
    void this.track(async () => {
      const signal = this.stopping.signal;
      while (alive()) {
        // Stopped: the next start takes over.
        if (signal.aborted) return;
        await sleep(POLL_MS, undefined, { signal }).catch(() => undefined);
      }
      await this.recoverCommits(false, key);
      for (const id of ids) this.tell(this.carnetOf(id), this.carnet().applies.get(id)!);
    }).catch((error: Error) => this.options.log?.(`commit not recovered: ${error.message}`));
  }

  /** At start: takes back what a dead process was writing, then frees its locks. */
  async recover(): Promise<void> {
    this.carnet().applies.releaseDead();
    await this.recoverCommits();
    await this.recoverWrites(false);
  }

  private async recoverWrites(leftOnly: boolean): Promise<void> {
    const carnet = this.carnet();
    const byApply = new Map<number | null, ReturnType<Carnet['applies']['locks']>>();
    for (const lock of carnet.applies.locks()) {
      if (leftOnly && !lock.left) continue;
      byApply.set(lock.applyId, [...(byApply.get(lock.applyId) ?? []), lock]);
    }
    for (const [id, locks] of byApply) {
      try {
        if (id === null || locks[0]!.operation === 'commit' || this.reverting.has(id)) continue;
        const targets = locks.map(({ repo }) => repo);
        const refused = this.refusedFor(this.carnetOf(id), id, targets);
        if (refused) {
          this.options.log?.(`apply ${id} not recovered: ${refused}`);
          this.carnetOf(id).applies.leave(targets);
          continue;
        }
        this.reverting.add(id);
        try {
          await this.recoverOne(id, locks);
        } finally {
          this.reverting.delete(id);
        }
      } catch (error) {
        this.options.log?.(`apply ${id} not recovered: ${(error as Error).message}`);
        this.carnet().applies.leave(locks.map(({ repo }) => repo));
      }
    }
  }

  /**
   * Drops the commits a review of the whole job kept alive, once none has yet to be written: those
   * of closed agents, never of an apply still in the stack.
   */
  dropReviewRefs(session: string, job: number): Promise<void> {
    return this.track(async () => {
      const carnet = this.store.forSession(session);
      if (carnet.steps.jobReviewAhead(session, job)) return;
      for (const { id, state, repos } of carnet.applies.ofJob(session, job)) {
        if (state !== 'committed' && state !== 'unapplied') continue;
        if (carnet.agents.byId(carnet.applies.agentId(id)!)!.status !== 'closed') continue;
        const targets = repos.map(({ repo }) => repo);
        if (this.refusedFor(carnet, id, targets)) continue;
        await this.discard(this.kept(carnet, id));
      }
    });
  }

  /** The same for every job that was to be reviewed whole, where a server stopped before it could. */
  async sweepReviewRefs(): Promise<void> {
    for (const { session, job } of this.carnet().applies.settledJobs()) {
      if (this.stopping.signal.aborted) return;
      try {
        const steps = this.store.forSession(session).steps.frozen(job);
        if (!steps.some(({ step }) => step.target === JOB_TARGET)) continue;
        await this.dropReviewRefs(session, job);
      } catch (error) {
        this.options.log?.(`apply refs of job ${job} kept: ${(error as Error).message}`);
      }
    }
  }

  /** Stops the checks and waits for the writes under way. */
  async stop(): Promise<void> {
    this.stopping.abort();
    await Promise.allSettled(this.running);
  }

  private track<T>(work: () => Promise<T>): Promise<T> {
    const done = work();
    this.running.add(done);
    void done.catch(() => undefined).finally(() => this.running.delete(done));
    return done;
  }

  // Why a copy must not apply this: the agent, or a checkout it writes to.
  private outside(carnet: Carnet, agent: Agent, repos: readonly string[]): string | undefined {
    let refusal = copyRefusal(carnet, agent);
    for (const repo of repos) refusal ??= outsideCopy(carnet, 'the checkout', repo);
    return refusal;
  }

  private refusedFor(carnet: Carnet, id: number, repos: readonly string[]): string | undefined {
    const agentId = carnet.applies.agentId(id);
    const agent = agentId === undefined ? undefined : carnet.agents.byId(agentId);
    return agent && this.outside(carnet, agent, repos);
  }

  // The applies table is read across workspaces.
  private carnet(): Carnet {
    return this.store.workspace(null);
  }

  private carnetOf(id: number): Carnet {
    const entry = this.carnet().applies.get(id);
    if (!entry) throw new RucherError('APPLY_STATE', `No apply ${id}`);
    return this.store.forSession(entry.session);
  }

  private kept(carnet: Carnet, id: number): { repo: string; data: ProviderData }[] {
    return (carnet.applies.get(id)?.repos ?? []).flatMap(({ repo }) => {
      const data = carnet.applies.providerData(id, repo);
      return data ? [{ repo, data }] : [];
    });
  }

  // What the agent's work was made on top of is kept: its next apply may have to bring it again.
  private async discardTaken(carnet: Carnet, ids: readonly number[]): Promise<void> {
    const agent = carnet.agents.byId(carnet.applies.agentId(ids[0]!)!)!;
    const under = agent.status === 'closed' ? new Set<number>() : madeOnTopOf(carnet, agent);
    for (const id of ids) if (!under.has(id)) await this.discard(this.kept(carnet, id));
  }

  private async discard(parts: readonly { repo: string; data: ProviderData }[]): Promise<void> {
    for (const { repo, data } of parts) {
      await this.provider
        .discard(repo, data)
        .catch((error: Error) =>
          this.options.log?.(`apply refs kept in ${repo}: ${error.message}`),
        );
    }
  }

  private async reposOf(carnet: Carnet, agent: Agent): Promise<string[]> {
    try {
      return await this.provider.repos(carnet, agent);
    } catch (error) {
      if (error instanceof ApplyRefusal) throw new RucherError('APPLY_STATE', error.message);
      throw error;
    }
  }

  private tell(carnet: Carnet, entry: ApplyEntry): void {
    for (const { repo } of entry.repos) {
      this.options.changed?.(entry.session, carnet.applies.repo(repo));
    }
  }

  // The agent of the apply, while it has its work handed in and is not put back to it.
  private handedIn(carnet: Carnet, id: number): Agent | undefined {
    const agentId = carnet.applies.agentId(id);
    const agent = agentId === undefined ? undefined : carnet.agents.byId(agentId);
    if (agent?.status !== 'apply' || agent.pendingStatus) return undefined;
    return applyHeld(carnet, carnet.applies.get(id)!.session, agent) ? undefined : agent;
  }

  // Nothing is written when this is called, or a lock still says what is.
  private fail(carnet: Carnet, entry: ApplyEntry, error: unknown): void {
    this.options.log?.(`apply ${entry.id}: ${(error as Error).message}`);
    const writing = carnet.applies
      .locks()
      .filter((lock) => lock.applyId === entry.id && lock.writingAt !== null);
    carnet.applies.leave(writing.map((lock) => lock.repo));
    if (writing.length || carnet.applies.get(entry.id)?.state !== 'applying') return;
    carnet.applies.move(entry.id, 'blocked', {
      blocked: entry.repos.map(({ repo }) => refusal(repo, error)),
    });
  }

  private async attempt(carnet: Carnet, entry: ApplyEntry, anyway?: Anyway): Promise<void> {
    const { id } = entry;
    const repos = entry.repos.map(({ repo }) => repo);
    const refuse = (blocked: ApplyBlock[]) => carnet.applies.move(id, 'blocked', { blocked });
    const requeue = () => carnet.applies.move(id, 'queued');

    for (let attempt = 1; ; attempt += 1) {
      const agent = this.handedIn(carnet, id);
      if (!agent || this.stopping.signal.aborted) return void requeue();
      // Read before writing: with a broken config, the check would not be known.
      const check = resolvedConfig(this.options.env, carnet.workspace).values.get('apply.check') as
        | string
        | undefined;
      refuseOutsideCopy(this.outside(carnet, agent, repos));
      const found = await this.provider.repos(carnet, agent, repos);
      if (found.join('\0') !== repos.join('\0')) {
        throw new ApplyRefusal(['Its worktrees are not those it was queued with: apply it again']);
      }

      const tag = tagOf(id);
      const parts: Part[] = [];
      const blocked: ApplyBlock[] = [];
      for (const repo of repos) {
        try {
          const part = await this.provider.prepare(carnet, agent, repo, tag, !!anyway);
          parts.push({ repo, ...part });
          const conflict = part.conflict;
          if (conflict && !anyway) {
            blocked.push(block(repo, 'conflict', conflict.lines, conflict.files));
          }
        } catch (error) {
          blocked.push(refusal(repo, error));
        }
      }
      this.record(carnet, id, parts);
      if (blocked.length) {
        // A conflict is kept for the choice; a refusal leaves nothing to come back to.
        if (blocked.every(({ cause }) => cause === 'target')) await this.discard(parts);
        return void refuse(blocked);
      }

      let failure: Failure | undefined;
      let moved = false;
      for (const { repo, data } of parts) moved ||= await this.provider.moved(repo, data);
      if (!moved) {
        if (!this.handedIn(carnet, id) || this.stopping.signal.aborted) {
          await this.discard(parts);
          return void requeue();
        }
        failure = await this.write(carnet, parts);
        if (!failure) return await this.finish(carnet, entry, parts, check, anyway);
      }
      if (failure) this.recordLeft(carnet, id, failure.left);
      if (failure && !failure.again) {
        if (failure.blocked.every(({ cause }) => cause === 'target')) await this.discard(parts);
        return void refuse(failure.blocked);
      }
      await this.discard(parts);
      if (attempt === ATTEMPTS) {
        throw new ApplyRefusal([`The target kept changing: tried ${ATTEMPTS} times`]);
      }
      // New locks, without the writing mark of what was taken back.
      requeue();
      if (!carnet.applies.lock({ repos, operation: 'apply', applyId: id })) return;
    }
  }

  private record(carnet: Carnet, id: number, parts: readonly Part[]): void {
    for (const { repo, files, unwritten, data } of parts) {
      carnet.applies.record(id, repo, { files, unwritten, providerData: data });
    }
  }

  private mark(carnet: Carnet, { repo, data }: Part, phase: Phase): void {
    const { before, after, refs, folder } = data as Record<string, string>;
    carnet.applies.markWriting(repo, { before, after, refs, folder, phase });
  }

  // Writes every part, or takes back what was written.
  private async write(carnet: Carnet, parts: readonly Part[]): Promise<Failure | undefined> {
    const writing = parts.filter((part) => !part.empty);
    for (const part of writing) this.mark(carnet, part, 'writing');
    const done: Part[] = [];
    for (const part of writing) {
      let wrote = false;
      try {
        await this.provider.write(part.repo, part.data);
        wrote = true;
        const differing = await this.provider.differing(part.repo, part.data);
        if (differing.length) {
          throw new ApplyRefusal(
            [`${part.repo} does not hold what was written`, ...differing],
            differing,
          );
        }
        done.push(part);
      } catch (error) {
        return this.takeBack(part, done, wrote, error);
      }
    }
    return undefined;
  }

  // `wrote`: the write of `failed` went through, so what differs from it may hold some of it.
  private async takeBack(
    failed: Part,
    done: Part[],
    wrote: boolean,
    error: unknown,
  ): Promise<Failure> {
    const left: ApplyBlock[] = [];
    const untouched = error instanceof ApplyUntouched;
    for (const part of untouched ? done : [failed, ...done]) {
      try {
        const restored = await this.provider.restore(part.repo, part.data);
        // With nothing of the failed write found, it never started: what differs is not its.
        if (part === failed && !wrote && !restored.reverted) continue;
        if (restored.left.length) {
          left.push(block(part.repo, 'check', leftLines(part.repo, restored.left), restored.left));
        }
      } catch (broken) {
        const lines = [...leftLines(part.repo, part.files), ...messageLines(broken)];
        left.push(block(part.repo, 'check', lines, part.files));
      }
    }
    // Any `target` cause would let the apply be tried again over what was left.
    if (left.length) {
      const blocked = left.map((one) => ({
        ...one,
        lines: [...messageLines(error), ...one.lines],
      }));
      return { blocked, left: left.map(({ repo }) => repo) };
    }
    if (wrote) {
      const { files } = refusal(failed.repo, error);
      return { blocked: [block(failed.repo, 'check', messageLines(error), files)], left: [] };
    }
    const again = await this.provider.moved(failed.repo, failed.data).catch(() => false);
    return { blocked: [refusal(failed.repo, error)], left: [], again };
  }

  private async finish(
    carnet: Carnet,
    entry: ApplyEntry,
    parts: readonly Part[],
    check: string | undefined,
    anyway: Anyway | undefined,
  ): Promise<void> {
    const { id } = entry;
    const written = parts.filter((part) => !part.empty);
    for (const { repo, data } of written) {
      carnet.applies.record(id, repo, { providerData: { ...data, written: true } });
    }
    const flags: ApplyFlag[] = [];
    if (anyway && parts.some((part) => part.conflict)) flags.push('conflicts');
    if (anyway?.afterCheck) flags.push('check-failed');
    // Chosen over a failed check, or no check passes on conflict markers.
    if (check && !flags.length) {
      for (const part of written) this.mark(carnet, part, 'check');
      const failed: ApplyBlock[] = [];
      for (const { repo, files } of written) {
        const { lines, state } = await this.checkWithRoom(entry, check, repo);
        if (lines) failed.push(block(repo, 'check', lines, files));
        else if (state) this.keepGreen(carnet, repo, id, { command: check, state });
      }
      if (failed.length) {
        if (this.stopping.signal.aborted) {
          this.markCut(
            carnet,
            id,
            written.map(({ repo }) => repo),
          );
        }
        return void carnet.applies.move(id, 'blocked', { blocked: failed });
      }
    }
    carnet.applies.move(id, 'applied', { flags });
    await this.settleApplied(carnet, entry);
  }

  private async settleApplied(carnet: Carnet, { id, session, agent }: ApplyEntry): Promise<void> {
    const agentId = carnet.applies.agentId(id)!;
    // What was left out is only kept there.
    if (!carnet.applies.get(id)!.repos.some((repo) => repo.unwritten)) {
      const data = await this.provider.settled(carnet.agents.byId(agentId)!);
      carnet.agents.setProviderData(agentId, data);
    }
    if (carnet.agents.get(session, agent)?.status === 'apply') {
      carnet.agents.step(session, { name: agent, step: 'applied' });
    }
    this.askCommit(carnet, agentId);
  }

  // Of all it has applied, to make one commit; never over conflict markers.
  private askCommit(carnet: Carnet, agentId: number): void {
    const applied = carnet.applies.ofAgent(agentId).filter(({ state }) => state === 'applied');
    if (applied.some(({ flags }) => flags?.includes('conflicts'))) return;
    if (!commitsBySetting(carnet)) return;
    for (const { id } of applied) {
      // Behind nothing, it is due at once.
      setAskedCommit(carnet, id, { permitted: false, bySetting: true, behind: [] });
    }
  }

  // `state` is what the checkout held when the command started.
  private checkWithRoom(entry: ApplyEntry, command: string, repo: string) {
    const run = async () => {
      const state = await this.provider.state(repo).catch(() => undefined);
      return { state, lines: await this.check(command, repo) };
    };
    return this.options.room ? this.options.room(entry, command, this.stopping.signal, run) : run();
  }

  // On every entry of the stack, as any of them may be the last to stay in it.
  private keepGreen(carnet: Carnet, repo: string, id: number, checked: Green): void {
    for (const each of new Set([id, ...this.stacked(carnet, repo).map((entry) => entry.id)])) {
      const data = carnet.applies.providerData(each, repo);
      if (data) carnet.applies.record(each, repo, { providerData: { ...data, checked } });
    }
  }

  private stacked(carnet: Carnet, repo: string): ApplyEntry[] {
    return carnet.applies.status().find((one) => one.repo === repo)?.stack ?? [];
  }

  // Whether it passed there, and nothing changed since.
  private async green(carnet: Carnet, command: string, repo: string) {
    const state = await this.provider.state(repo);
    const known = this.stacked(carnet, repo).some(({ id }) => {
      const checked = carnet.applies.providerData(id, repo)?.checked as Green | undefined;
      return checked?.command === command && checked.state === state;
    });
    return { state, known };
  }

  private async passed(carnet: Carnet, command: string, stacks: readonly { repo: string }[]) {
    for (const { repo } of stacks) {
      // A repo that cannot be read is refused by the run.
      const { known } = await this.green(carnet, command, repo).catch(() => ({ known: false }));
      if (!known) return false;
    }
    return true;
  }

  private async redBeforeCommit(
    carnet: Carnet,
    command: string,
    stacks: Unchecked['stacks'],
    signal: AbortSignal,
  ): Promise<ApplyBlock[]> {
    const red: ApplyBlock[] = [];
    for (const { repo, entries } of stacks) {
      if (signal.aborted) break;
      try {
        const { state, known } = await this.green(carnet, command, repo);
        if (known) continue;
        const lines = await this.check(command, repo, signal);
        if (lines) red.push(block(repo, 'check', commitRefusedLines(lines)));
        else this.keepGreen(carnet, repo, entries[0]!.id, { command, state });
      } catch (error) {
        red.push(refusal(repo, error));
      }
    }
    return red;
  }

  // What to show when it fails.
  private async check(
    command: string,
    repo: string,
    signal = this.stopping.signal,
  ): Promise<string[] | undefined> {
    const result = await runAsync(command, [], {
      cwd: repo,
      env: this.options.env,
      shell: true,
      signal,
      keep: 16_000,
    });
    if (result.status === 0) return undefined;
    const said = `${result.stdout.toString('utf8')}\n${result.stderr.toString('utf8')}`
      .split('\n')
      .filter((line) => line.trim())
      .slice(-CHECK_LINES);
    const how = result.aborted
      ? 'was stopped with the server'
      : (result.error?.message ?? `failed with ${result.status ?? 'a signal'}`);
    return [`apply.check \`${command}\` ${how}`, ...said];
  }

  private async recoverOne(
    id: number,
    locks: ReturnType<Carnet['applies']['locks']>,
  ): Promise<void> {
    const carnet = this.carnetOf(id);
    const entry = carnet.applies.get(id)!;
    const repos = locks.map(({ repo }) => repo);
    const applying = locks[0]!.operation === 'apply' && entry.state === 'applying';
    const writing = locks.filter((lock) => lock.writingAt !== null);
    // An unapply already settled, with what it kept left to drop.
    if (writing.some((lock) => lock.providerData!.phase === 'done')) {
      const reverted = writing.map(({ repo, providerData }) => ({ repo, data: providerData! }));
      await this.discardTaken(carnet, [id]);
      await this.discard(reverted);
      carnet.applies.release(repos);
      return;
    }
    if (!writing.length) {
      if (applying) carnet.applies.move(id, 'queued');
      else carnet.applies.release(repos);
      return;
    }
    if (applying && writing.some((lock) => lock.providerData!.phase === 'check')) {
      this.markCut(
        carnet,
        id,
        writing.map(({ repo }) => repo),
      );
      carnet.applies.move(id, 'blocked', {
        blocked: writing.map(({ repo }) =>
          block(repo, 'check', ['The server stopped before apply.check ended']),
        ),
      });
      this.options.settled?.(carnet.applies.get(id)!);
      return;
    }
    const writes = writing.map(({ repo, providerData }) => ({
      repo,
      data: providerData!,
      files: entry.repos.find((one) => one.repo === repo)?.files ?? [],
    }));
    const { left, rebuilt } = await this.restore(writes);
    if (!applying) {
      // A revert cut short: with files left, the lock stays on a repo that is half way.
      if (left.length) {
        carnet.applies.leave(repos);
        return this.options.log?.(left.flatMap(({ lines }) => lines).join(', '));
      }
      await this.discard(writes);
      carnet.applies.release(repos);
      return;
    }
    this.recordLeft(
      carnet,
      id,
      left.map(({ repo }) => repo),
    );
    const takenBack = 'The server stopped while writing: what it had written was taken back';
    const blocked = (
      left.length ? left : writing.map(({ repo }) => block(repo, 'target', [takenBack]))
    ).map((one) => ({ ...one, lines: [...one.lines, ...(rebuilt.get(one.repo) ?? [])] }));
    // A repo put back whole has no block of its own when another is left.
    for (const [repo, lines] of rebuilt) {
      if (!blocked.some((one) => one.repo === repo)) blocked[0]!.lines.push(...lines);
    }
    carnet.applies.move(id, 'blocked', { blocked });
    this.options.settled?.(carnet.applies.get(id)!);
  }
}
