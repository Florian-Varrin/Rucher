import type { Agent, ProviderData } from '@rucher/carnet';
import type { Carnet } from './carnet.ts';

/** The target cannot be written to as it is; nothing was. */
export class ApplyRefusal extends Error {
  constructor(
    readonly lines: string[],
    readonly files: string[] = [],
  ) {
    super(lines.join('\n'));
    this.name = 'ApplyRefusal';
  }
}

/** The write was refused as a whole: it touched nothing. */
export class ApplyUntouched extends ApplyRefusal {}

// What one repo would receive, worked out without writing to it.
export interface PreparedRepo {
  // Stored with the apply: enough to write, check, restore and revert without the agent.
  data: ProviderData;
  files: string[];
  conflict?: { files: string[]; lines: string[] } | undefined;
  // Files whose version of the agent the write leaves out, with no marker to show it.
  unwritten?: string[] | undefined;
  empty: boolean;
}

// A process still writing to a repo, with the stamp that tells it from a later one of its id.
export interface RunningProcess {
  processId: number;
  start: string;
}

// A process still writing to a repo, with the stamp that tells it from a later one of its id.
export interface RunningProcess {
  processId: number;
  start: string;
}

// The agent's applies that make one commit, oldest first: the provider data of each.
export type CommitStep = readonly ProviderData[];

export interface CommitPlan {
  // Enough to undo the commits, or to finish what follows them, after a crash.
  data: ProviderData;
  conflict?: { files: string[]; lines: string[] } | undefined;
  // Nothing is left to commit.
  empty?: boolean;
}

export interface Restored {
  // Files of the apply that hold neither what was there nor what was written, left as they are.
  left: string[];
  // Files put back that were missing or cut short.
  rebuilt: string[];
  reverted: number;
}

export interface PushAsk {
  // The branch the commit was made on.
  ref: string;
  commit: string;
  // The commits that may be sent unasked; without it, all that is under `commit`.
  own?: readonly string[] | undefined;
  // The remote branch the user was asked about.
  to?: string | undefined;
  // Read right before anything is sent.
  allowed?: (() => boolean) | undefined;
}

export type PushOutcome =
  | { state: 'pushed' | 'there'; to: string }
  | { state: 'unfollowed'; why: string }
  | { state: 'others'; to: string; commits: string[] }
  // `git push` would not go there on its own.
  | { state: 'unusual'; to: string; why: string }
  | { state: 'withdrawn' }
  | { state: 'refused'; to?: string | undefined; branch: string; lines: string[] };

export interface Followed {
  to: string;
  // Why it is not where `git push` would go on its own.
  unusual?: string | undefined;
}

// How a domain brings an agent's work from its isolated space into a repo.
export interface ApplyProvider {
  /**
   * The repos the agent's work goes into, one spelling each. `queued` are those an apply holds,
   * refused when they no longer can.
   */
  repos(carnet: Carnet, agent: Agent, queued?: readonly string[]): Promise<string[]>;
  /**
   * `tag` names what is kept in the repo for this attempt. `anyway`: a conflict is to be written,
   * so what would be in the way of the write refuses too.
   */
  prepare(
    carnet: Carnet,
    agent: Agent,
    repo: string,
    tag: string,
    anyway?: boolean,
  ): Promise<PreparedRepo>;
  /** What would take written applies back, newest first, keeping what changed since. */
  prepareRevert(repo: string, steps: readonly ProviderData[], tag: string): Promise<PreparedRepo>;
  /** The files of which the history already holds some of what was written. */
  committed(repo: string, data: ProviderData): Promise<string[]>;
  /** Whether the repo changed since `data` was prepared. */
  moved(repo: string, data: ProviderData): Promise<boolean>;
  write(repo: string, data: ProviderData): Promise<void>;
  /** The files that are not what the write should have left. */
  differing(repo: string, data: ProviderData): Promise<string[]>;
  /** Takes back a write that did not finish. */
  restore(repo: string, data: ProviderData): Promise<Restored>;
  /** Whether the folder an apply was written to is gone, or was made again since. */
  lost(repo: string, data: ProviderData): Promise<boolean>;
  /**
   * For each apply of a stack, oldest first, why the branch it went into does not hold its agent's
   * work. Nothing is said of a repo without destination.
   */
  lacking(repo: string, steps: CommitStep): Promise<(string | undefined)[]>;
  /** Refuses a commit of these applies where the repo no longer is the folder they went into. */
  requireFolder(repo: string, steps: CommitStep): Promise<void>;
  /** The files of a written apply whose change is no longer in the repo. */
  missing(repo: string, data: ProviderData): Promise<string[]>;
  /** How to read both sides of an apply handed back, in the agent's space. */
  sides(data: ProviderData, repo: string): string[];
  /**
   * Whether the agent's space can take `data` back, without writing to it: `stale` once it changed
   * since the apply was tried.
   */
  handable(agent: Agent, repo: string, data: ProviderData): Promise<'ready' | 'handed' | 'stale'>;
  /** The agent's data with the files another's report says to leave as they were handed. */
  keepSaid(agent: Agent, report: string | null): ProviderData;
  /** The agent's data once its work is applied, with what was kept for its hand backs dropped. */
  settled(agent: Agent): Promise<ProviderData>;
  /**
   * Puts the merged result, conflict included, in the agent's space, to resolve there; gives its
   * new provider data. Can be done again after a crash.
   */
  handBack(agent: Agent, repo: string, data: ProviderData): Promise<ProviderData>;
  /** Whether these steps can be committed; nothing is written. */
  planCommit(repo: string, steps: readonly CommitStep[]): Promise<CommitPlan>;
  /**
   * Commits one step on the repo's current commit; gives the commit that holds it. Refuses a commit
   * that took something of the user's along; `uncommit` then takes it back.
   */
  commit(
    repo: string,
    plan: ProviderData,
    step: CommitStep,
    message: string,
    started: (running: RunningProcess) => void,
  ): Promise<string>;
  /**
   * Takes back the commits of a plan. Those with others on top stay, and so do those already sent
   * elsewhere, which the lines name with the stashes made since the plan.
   */
  uncommit(repo: string, plan: ProviderData): Promise<string[]>;
  /** Brings what is staged up to the plan's commits, keeping what else is staged. */
  syncIndex(repo: string, plan: ProviderData): Promise<void>;
  /** The commits from `from`, excluded, to `to`, newest first. */
  between(repo: string, from: string, to: string): Promise<string[]>;
  /** The commits made under a plan, newest first. */
  made(repo: string, plan: ProviderData): Promise<string[]>;
  /** The remote branch `ref` follows, if any. */
  followed(repo: string, ref: string): Promise<Followed | undefined>;
  /** Sends a commit to the remote branch its branch already follows, never forced. */
  push(repo: string, ask: PushAsk, signal: AbortSignal): Promise<PushOutcome>;
  /** The repo's current commit. */
  head(repo: string): Promise<string>;
  /** What the checkout holds now: the same again as long as nothing changed in it. */
  state(repo: string): Promise<string>;
  /** Whether the agent's space of `data` holds nothing but what that apply took. */
  holdsOnly(data: ProviderData): Promise<boolean>;
  /** Drops what was kept in the repo for `data`. */
  discard(repo: string, data: ProviderData): Promise<void>;
}
