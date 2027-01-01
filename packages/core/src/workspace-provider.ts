import type { Agent, ProviderData } from '@rucher/carnet';
import type {
  Deliver,
  DeliverInput,
  DestinationInput,
  DestinationView,
  KindDefinition,
} from '@rucher/protocol';
import type { Carnet } from './carnet.ts';
import type { Workspace } from './workspace/workspace.ts';

export interface WorkspaceInput {
  name: string;
  kind: string;
  // The kind as frozen, where today's definition must not be read.
  definition?: KindDefinition | undefined;
  base?: string | undefined;
  repo?: string | undefined;
  // Starts from what the checkout holds, committed or not.
  integrated?: boolean | undefined;
  // What the launch says of how far the space goes.
  deliver?: DeliverInput | undefined;
  // Where the job delivers, when not the default: the space starts from there.
  aim?: Aim | undefined;
}

export interface Aim {
  readonly name: string;
  readonly job: number | undefined;
  // What the domain keeps on the job.
  data: ProviderData;
  record(job: number): void;
  // Takes back what was made for it when the launch fails.
  discard(): void;
}

export interface ProvidedWorkspace {
  path: string;
  // What the domain keeps about it, stored with the agent as it is.
  data: ProviderData;
  // Takes it back when the launch it was made for fails.
  discard(): void;
}

// How a domain makes the isolated space a server-launched agent works in.
export interface Retargeted {
  destination: ProviderData | undefined;
  changed: boolean;
  // What stays of the former one, and why.
  kept: string[];
}

export interface WorkspaceProvider {
  needed(definition: KindDefinition): boolean;
  // How far the space of an agent launched now would go; undefined without one.
  delivery(carnet: Carnet, definition: KindDefinition): Deliver | undefined;
  // Where a launch in this job delivers, what is said added to what the job holds; undefined for the
  // default. Throws when it cannot be honoured.
  aim(
    carnet: Carnet,
    session: string,
    input: { job?: number | undefined; destination?: DestinationInput | undefined },
  ): Aim | undefined;
  // Changes where a job delivers, none for the main checkout; refused once work is under way there.
  retarget(
    carnet: Carnet,
    session: string,
    job: number,
    destination: DestinationInput | undefined,
  ): Retargeted;
  // Changes whenever the branch, its start or its repos do.
  aimMark(aim: ProviderData): string;
  aimView(workspace: Workspace | null | undefined, aim: ProviderData): DestinationView;
  // Where a destination only proposed would land, when its branch is checked out already.
  proposedAimNote(workspace: Workspace, input: DestinationInput): string | undefined;
  // What to show in place of a folder these applies write such work in.
  aimLabel(carnet: Carnet, folder: string, applies: readonly number[]): string | undefined;
  // The folder the work of an agent of such a job goes into, in words.
  aimFolder(carnet: Carnet, aim: ProviderData, space: string): string;
  // Why a job delivering there cannot take this repo.
  aimProblem(
    carnet: Carnet,
    repo: string,
    aim: ProviderData,
  ): { message: string; fix: string } | undefined;
  // Where a job delivering there works, as told to its agents; `space` is the agent's own.
  aimNote(workspace: Workspace | null | undefined, aim: ProviderData, space: string | null): string;
  // What a target on the session's own code, a range or none, means for such a job.
  aimTarget(
    workspace: Workspace | null | undefined,
    aim: ProviderData,
    range: string | null,
  ): string;
  // The folders its agents read, by the path of their repo, made where missing.
  aimFolders(
    carnet: Carnet,
    session: string,
    job: number,
    aim: ProviderData,
  ): { repo: string; path: string }[];
  // Whether a write in this folder changes what such a job starts from.
  aimTouches(workspace: Workspace | null | undefined, aim: ProviderData, folder: string): boolean;
  // Throws what provide would refuse, without making anything.
  check(carnet: Carnet, session: string, input: WorkspaceInput): void;
  provide(carnet: Carnet, session: string, input: WorkspaceInput): ProvidedWorkspace;
  // Why an interactive launch needs one, and how the main makes it.
  required(carnet: Carnet, session: string, input: WorkspaceInput): string;
  // Whether the agent's space already holds the commit it starts from.
  atBase(agent: Agent): boolean;
  // The names, as `codeOf` gives them, of what the agent's space started from.
  baseCodes(agent: Agent): string[];
  // Where a folder stands in the agent's space; as given when it is not in it.
  pathInSpace(agent: Agent, folder: string): string;
  // A name for everything the agent's space holds now, the same for the same files; undefined when
  // it has none, when one of the folders is not part of it, or when that cannot be told.
  codeOf(
    agent: Agent,
    folders: readonly string[],
    env: NodeJS.ProcessEnv,
    signal?: AbortSignal,
  ): Promise<string | undefined>;
  // Whether two refusals to provide one say the same thing.
  sameRefusal(carnet: Carnet, session: string, one: string, other: string): boolean;
  // Whether the agent leaves its isolated space as it found it; false when that cannot be told.
  unchanged(agent: Agent): boolean;
  // Whether publishing the agent's space would publish work the user has not committed.
  unpublishable(agent: Agent): boolean;
  // Why the work of an agent the server runs is not known to be in, and where it is; `commit` is
  // where the main says it is.
  unapplied(carnet: Carnet, agent: Agent, commit: string | undefined): string | undefined;
  // Takes back the isolated space of an agent closed on its committed work: what it did, if anything.
  release(carnet: Carnet, agent: Agent, commit?: string): string | undefined;
}
