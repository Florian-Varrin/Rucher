import type { KindDefinition } from '@rucher/protocol';
import type { Carnet } from './carnet.ts';

export interface WorkspaceInput {
  name: string;
  kind: string;
  base?: string | undefined;
  repo?: string | undefined;
}

export interface ProvidedWorkspace {
  path: string;
  // What it starts from, resolved when none was given.
  base: string;
  // Takes it back when the launch it was made for fails.
  discard(): void;
}

// How a domain makes the place a server-launched agent works in.
export interface WorkspaceProvider {
  needed(definition: KindDefinition): boolean;
  // Throws what provide would refuse, without making anything.
  check(carnet: Carnet, session: string, input: WorkspaceInput): void;
  provide(carnet: Carnet, session: string, input: WorkspaceInput): ProvidedWorkspace;
  // Why an interactive launch needs one, and how the main makes it.
  required(carnet: Carnet, session: string, input: WorkspaceInput): string;
}
