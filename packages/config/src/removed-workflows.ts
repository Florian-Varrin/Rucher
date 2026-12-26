import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { WORKFLOWS_REMOVED } from '@rucher/protocol';
import type { DefinitionOwner } from './layers.ts';

const FOLDER = 'workflows';
const KEY = 'workflows';

const SHIPPED = ['bugfix', 'feature', 'plan-implement'];

export { WORKFLOWS_REMOVED };

/** A file or a config key of the removed workflows, and the folder or config file it is in. */
export interface OldWorkflows {
  place: string;
  found: string[];
}

function files(folder: string): string[] {
  try {
    return readdirSync(folder)
      .filter((file) => file.endsWith('.md'))
      .toSorted();
  } catch {
    return [];
  }
}

const folders = (userFolder: string, workspaces: readonly DefinitionOwner[]) => [
  join(userFolder, FOLDER),
  ...workspaces.map((workspace) => join(workspace.definition, FOLDER)),
];

/** The names a definition or a launch may still give for a workflow. */
export function removedWorkflowNames(
  userFolder: string,
  workspace?: DefinitionOwner | null,
): Set<string> {
  const own = folders(userFolder, workspace ? [workspace] : []).flatMap(files);
  return new Set([...SHIPPED, ...own.map((file) => file.slice(0, -'.md'.length))]);
}

export function removedWorkflowSentence(name: string): string {
  return name === 'feature'
    ? 'feature was a workflow, it is now a preset: launch it with preset: feature, in a server session'
    : `${name} was a workflow. ${WORKFLOWS_REMOVED}`;
}

/** Whether a config holds the key workflows never had a use for, so it is not refused for it. */
export function hasWorkflowsKey(value: unknown): boolean {
  return value !== null && typeof value === 'object' && KEY in value;
}

/** What is left of the workflows, listed and never opened: config files are read for their key. */
export function oldWorkflows(
  userFolder: string,
  workspaces: readonly DefinitionOwner[],
  configs: readonly { path: string; value: unknown }[],
): OldWorkflows[] {
  const inFolders = folders(userFolder, workspaces)
    .filter(existsSync)
    .flatMap((place) => {
      const found = files(place).map((file) => join(place, file));
      return found.length ? [{ place, found }] : [];
    });
  const inConfigs = configs.flatMap(({ path, value }) =>
    hasWorkflowsKey(value) ? [{ place: path, found: [`the ${KEY} key of ${path}`] }] : [],
  );
  return [...inFolders, ...inConfigs];
}

export function oldWorkflowsWarning(places: readonly OldWorkflows[]): string {
  const found = places.flatMap((place) => place.found);
  return `${WORKFLOWS_REMOVED}. No longer read, and left as it is: ${found.join(', ')}`;
}
