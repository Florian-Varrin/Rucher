import type { Agent } from '@rucher/carnet';
import { baseCommitOf, takeoverText } from '@rucher/render';
import { exists, git, reportPath } from '@rucher/system';
import type { Carnet } from './carnet.ts';
import { agentNotes } from './notes.ts';

const DIFF_MAX = 30_000;

function changes(agent: Agent): { status: string; diff: string; cut: boolean } | undefined {
  const space = agent.isolatedSpace;
  if (!space || !exists(space)) return undefined;
  try {
    const diff = git(space, ['diff', baseCommitOf(agent) ?? 'HEAD']);
    return {
      status: git(space, ['status', '--short']).trimEnd(),
      diff: diff.slice(0, DIFF_MAX).trimEnd(),
      cut: diff.length > DIFF_MAX,
    };
  } catch {
    // The agent reads the changes itself.
    return undefined;
  }
}

/** Empty for an agent that took over from none. */
export function takeover(carnet: Carnet, agent: Agent): string {
  const taken = carnet.agents.takeover(agent.id);
  if (!taken) return '';
  const workspace = carnet.workspace!;
  const before = { ...agent, name: taken.from };
  const existing = (path: string | undefined) => (path && exists(path) ? path : undefined);
  return takeoverText({
    from: taken.from,
    status: agent.pendingStatus ?? agent.status,
    note: agent.note,
    report: existing(reportPath(workspace, taken.from, agent.id)),
    notes: existing(agentNotes(workspace, before)),
    transcript: taken.transcript,
    handedIn: taken.handedIn,
    cut: taken.cut,
    questions: carnet.questions.list(agent.session, agent.name),
    findings: carnet.findings.list(agent.session, agent.name),
    changes: changes(agent),
  });
}
