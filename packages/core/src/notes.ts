import { type Agent, agentAccess } from '@rucher/carnet';
import { kindDefOf } from '@rucher/protocol';
import {
  compactionBriefText,
  compactionText,
  contextWarningText,
  type PromotedReport,
  type WritePlaces,
} from '@rucher/render';
import {
  isPlainFile,
  notesDirectory,
  notesPath,
  plainFileOrAbsent,
  reportPath,
  type RunDirectoryOwner,
} from '@rucher/system';
import { dirname, join } from 'node:path';
import { dataSuffix } from './data-home.ts';
import { keptReportPath } from './report.ts';

// Undefined when the path could open more than one file: a name that leaves the folder, or a link
// or folder standing where the file goes.
export function agentNotes(
  workspace: RunDirectoryOwner,
  agent: Pick<Agent, 'name' | 'id'>,
): string | undefined {
  const path = notesPath(workspace, agent.name, agent.id);
  return dirname(path) === notesDirectory(workspace) && plainFileOrAbsent(path) ? path : undefined;
}

// An agent's name as one folder name.
export function folderName(name: string): string {
  return name.replace(/[^\p{L}\p{N}_.-]+/gu, '-');
}

/** Where a read-only agent may write, as its brief and the guard name it. */
export function writePlaces(
  workspace: RunDirectoryOwner | null | undefined,
  agent: Pick<Agent, 'name' | 'id' | 'sandbox'>,
  {
    temporaryRoots,
    server,
    env,
  }: { temporaryRoots: string[]; server: boolean; env: NodeJS.ProcessEnv },
): WritePlaces {
  const [root] = temporaryRoots;
  return {
    report: server && workspace ? reportPath(workspace, agent.name, agent.id) : undefined,
    notes: workspace ? agentNotes(workspace, agent) : undefined,
    sandbox: agent.sandbox ?? undefined,
    temporary:
      agent.sandbox || !root
        ? undefined
        : join(root, `${folderName(agent.name)}-${agent.id}${dataSuffix(env)}`),
  };
}

export function promotedReport(
  workspace: RunDirectoryOwner,
  agent: Pick<Agent, 'name' | 'id' | 'reportPath' | 'promotedFrom'>,
): PromotedReport {
  const kept =
    agent.reportPath && agent.promotedFrom
      ? keptReportPath(agent.reportPath, agent.promotedFrom)
      : undefined;
  return {
    path: reportPath(workspace, agent.name, agent.id),
    kept: kept && isPlainFile(kept) ? kept : undefined,
  };
}

/** What an agent whose context was compacted rereads before going on. */
const leadCompacted = (name: string) =>
  `Your context was compacted: read your contract and steps again with \`agent_brief\` (name \`${name}\`).`;

export function compactionReminder(
  workspace: RunDirectoryOwner | null,
  agent: Agent,
  specs = false,
): string {
  if (agent.role === 'orchestrator') return leadCompacted(agent.name);
  const path = workspace ? agentNotes(workspace, agent) : undefined;
  return compactionText({
    name: agent.name,
    path,
    written: path !== undefined && isPlainFile(path),
    keepsNotes: agentAccess(agent) === 'read-only',
    promoted: agent.promotedFrom !== null,
    specs,
  });
}

/** What an agent keeps when its context is compacted, by its type. */
export function compactionBrief(agent: Pick<Agent, 'role' | 'name' | 'kindDef'>): string {
  if (agent.role === 'orchestrator') return compactionBriefText('orchestrator');
  const def = kindDefOf(agent);
  return compactionBriefText(def.root ?? def.name);
}

/** The built-in a kind follows, or `orchestrator`. */
export function kindRoot(agent: Pick<Agent, 'role' | 'name' | 'kindDef'>): string {
  if (agent.role === 'orchestrator') return 'orchestrator';
  const def = kindDefOf(agent);
  return def.root ?? def.name;
}

/** The type whose brief a marked wake compact uses, when this agent is of that root. */
export function compactWhen(
  agent: Pick<Agent, 'role' | 'name' | 'kindDef'>,
  root: string,
): string | undefined {
  return kindRoot(agent) === root ? root : undefined;
}

/** Mission, type brief and reminder, for a harness that gives no state after a compaction. */
export function afterCompactText(
  workspace: RunDirectoryOwner | null,
  agent: Agent,
  specs = false,
): string {
  const mission = agent.mission?.trim() || agent.task || '';
  return [mission, compactionBrief(agent), compactionReminder(workspace, agent, specs)]
    .filter(Boolean)
    .join('\n\n');
}

/** What an agent near a compaction is told; undefined when it keeps no notes. */
export function contextWarning(
  workspace: RunDirectoryOwner | null,
  agent: Agent,
): string | undefined {
  if (!workspace || agentAccess(agent) !== 'read-only') return undefined;
  const path = agentNotes(workspace, agent);
  return path && contextWarningText(path);
}
