import { type Agent, agentAccess } from '@rucher/carnet';
import { compactionText } from '@rucher/render';
import {
  isPlainFile,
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

/** What an agent whose context was compacted rereads before going on. */
export function compactionReminder(workspace: RunDirectoryOwner | null, agent: Agent): string {
  const path = workspace ? agentNotes(workspace, agent) : undefined;
  return compactionText({
    path,
    written: path !== undefined && isPlainFile(path),
    keepsNotes: agentAccess(agent) === 'read-only',
    promoted: agent.promotedFrom !== null,
  });
}
