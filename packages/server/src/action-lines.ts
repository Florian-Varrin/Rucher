import type { AgentAction, Carnet, AgentGestureLine } from '@rucher/core';
import type { ActionLine } from '@rucher/protocol';

// Gestures closer than this, alike in all else, are one line.
const TOGETHER_MILLISECONDS = 10_000;

const PAST: Record<AgentAction, string> = {
  start: 'started',
  stop: 'stopped',
  pause: 'paused',
  resume: 'resumed',
  promote: 'promoted',
};

const MAKERS: Record<AgentGestureLine['by'], string> = {
  session: 'Session',
  orchestrator: 'Orchestrator',
  user: 'You',
  rucher: 'Rucher',
};

function textOf({ by, action, failed }: AgentGestureLine): string {
  return `${MAKERS[by]} ${failed ? `could not ${action}` : PAST[action]}`;
}

const alike = (one: AgentGestureLine, other: AgentGestureLine) =>
  one.action === other.action &&
  one.by === other.by &&
  one.lead === other.lead &&
  one.turn === other.turn &&
  one.failed === other.failed &&
  one.reason === other.reason &&
  one.message === undefined &&
  other.message === undefined;

/** The action lines of a session, oldest first; only an orchestrator's own with `lead`. */
export function actionLines(carnet: Carnet, session: string, lead?: string): ActionLine[] {
  const gestures = carnet.agentLines
    .gestures(session)
    .filter((gesture) => lead === undefined || gesture.lead === lead);
  if (gestures.length === 0) return [];
  const known = new Set(
    carnet.agents.list(session, { includeClosed: true }).map((agent) => agent.name),
  );
  const groups: AgentGestureLine[][] = [];
  for (const gesture of gestures) {
    const group = groups.at(-1);
    const last = group?.at(-1);
    if (
      last &&
      alike(last, gesture) &&
      Date.parse(gesture.at) - Date.parse(last.at) <= TOGETHER_MILLISECONDS
    ) {
      group!.push(gesture);
    } else groups.push([gesture]);
  }
  return groups.map((group) => {
    const [first] = group as [AgentGestureLine];
    const names = new Set(group.flatMap((gesture) => gesture.agent || []));
    return {
      id: `act-${first.id}`,
      at: first.messageAt ?? first.at,
      ...(first.message === undefined ? {} : { message: first.message }),
      text: textOf(first),
      by: first.by,
      agents: [...names].map((name) => ({ name, known: known.has(name) })),
      ...(first.reason ? { reason: first.reason } : {}),
      ...(first.failed ? { failed: true as const } : {}),
      ...(first.lead === undefined ? {} : { lead: first.lead }),
      calls: [...new Set(group.flatMap((gesture) => gesture.call ?? []))],
    };
  });
}
