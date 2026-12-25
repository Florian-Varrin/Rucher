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
  empty: boolean;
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
  /** `tag` names what is kept in the repo for this attempt. */
  prepare(carnet: Carnet, agent: Agent, repo: string, tag: string): Promise<PreparedRepo>;
  /** What would take a written apply back, keeping what changed since. */
  prepareRevert(repo: string, data: ProviderData, tag: string): Promise<PreparedRepo>;
  /** Whether the repo changed since `data` was prepared. */
  moved(repo: string, data: ProviderData): Promise<boolean>;
  write(repo: string, data: ProviderData): Promise<void>;
  /** The files that are not what the write should have left. */
  differing(repo: string, data: ProviderData): Promise<string[]>;
  /** Takes back a write that did not finish. */
  restore(repo: string, data: ProviderData): Promise<Restored>;
  /** Puts a conflict in the agent's space, to resolve there; gives its new provider data. */
  handBack(agent: Agent, repo: string, data: ProviderData): Promise<ProviderData>;
  /** Drops what was kept in the repo for `data`. */
  discard(repo: string, data: ProviderData): Promise<void>;
}
