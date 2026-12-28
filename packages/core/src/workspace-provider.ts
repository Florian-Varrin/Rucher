import type { Agent, ProviderData } from '@rucher/carnet';
import type { Deliver, DeliverInput, KindDefinition } from '@rucher/protocol';
import type { Carnet } from './carnet.ts';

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
}

export interface ProvidedWorkspace {
  path: string;
  // What the domain keeps about it, stored with the agent as it is.
  data: ProviderData;
  // Takes it back when the launch it was made for fails.
  discard(): void;
}

// How a domain makes the isolated space a server-launched agent works in.
export interface WorkspaceProvider {
  needed(definition: KindDefinition): boolean;
  // How far the space of an agent launched now would go; undefined without one.
  delivery(carnet: Carnet, definition: KindDefinition): Deliver | undefined;
  // Throws what provide would refuse, without making anything.
  check(carnet: Carnet, session: string, input: WorkspaceInput): void;
  provide(carnet: Carnet, session: string, input: WorkspaceInput): ProvidedWorkspace;
  // Why an interactive launch needs one, and how the main makes it.
  required(carnet: Carnet, session: string, input: WorkspaceInput): string;
  // Whether the agent's space already holds the commit it starts from.
  atBase(agent: Agent): boolean;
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
