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

// How a domain brings an agent's work from its isolated space into a repo.
export interface ApplyProvider {
  /** The repos the agent's work goes into, one spelling each. */
  repos(carnet: Carnet, agent: Agent): Promise<string[]>;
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
  /** Whether the repo changed since `data` was prepared. */
  moved(repo: string, data: ProviderData): Promise<boolean>;
  write(repo: string, data: ProviderData): Promise<void>;
  /** The files that are not what the write should have left. */
  differing(repo: string, data: ProviderData): Promise<string[]>;
  /** Takes back a write that did not finish. */
  restore(repo: string, data: ProviderData): Promise<Restored>;
  /** The files of a written apply whose change is no longer in the repo. */
  missing(repo: string, data: ProviderData): Promise<string[]>;
  /** How to read both sides of an apply handed back, in the agent's space. */
  sides(data: ProviderData): string[];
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
  /** The repo's current commit. */
  head(repo: string): Promise<string>;
  /** What the checkout holds now: the same again as long as nothing changed in it. */
  state(repo: string): Promise<string>;
  /** Whether the agent's space of `data` holds nothing but what that apply took. */
  holdsOnly(data: ProviderData): Promise<boolean>;
  /** Drops what was kept in the repo for `data`. */
  discard(repo: string, data: ProviderData): Promise<void>;
}
