import type { Agent } from '@rucher/carnet';
import {
  notesDirectory,
  notesPath,
  plainFileOrAbsent,
  type RunDirectoryOwner,
} from '@rucher/system';
import { dirname } from 'node:path';

// Undefined when the path could open more than one file: a name that leaves the folder, or a link
// or folder standing where the file goes.
export function agentNotes(
  workspace: RunDirectoryOwner,
  agent: Pick<Agent, 'name' | 'id'>,
): string | undefined {
  const path = notesPath(workspace, agent.name, agent.id);
  return dirname(path) === notesDirectory(workspace) && plainFileOrAbsent(path) ? path : undefined;
}
