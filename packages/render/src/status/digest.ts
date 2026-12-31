import { type Discussion } from '@rucher/carnet';
import { discussionLabel } from '../agents/items.ts';
import { atWorkCounts, formatClock, renderAgentLine } from './render.ts';
import type { SessionView } from '@rucher/carnet';

export const DIGEST_MAX_CHARACTERS = 2000;

/** Who is to resume or close each agent whose turn failed, by name. */
export type FailedTurns = ReadonlyMap<string, 'session' | 'orchestrator' | 'user'>;

const FAILED_TEXT = 'turn failed · resume or close';

function counts(view: SessionView, failed: FailedTurns): string | undefined {
  const sound = view.running.filter((agent) => !failed.has(agent.name));
  const blocked = view.blocked.filter((agent) => !failed.has(agent.name)).length;
  const { running, down, paused } = atWorkCounts(sound);
  const orchestrated =
    view.agents.filter((agent) => agent.expected === 'orchestrator').length +
    [...failed.values()].filter((who) => who === 'orchestrator').length;
  const parts = [
    running ? `${running} running` : undefined,
    down ? `${down} down` : undefined,
    paused ? `${paused} paused` : undefined,
    blocked ? `${blocked} blocked` : undefined,
    orchestrated ? `${orchestrated} waiting on their orchestrator` : undefined,
  ].filter(Boolean);
  return parts.length ? `Agents: ${parts.join(', ')}` : undefined;
}

function discussionLine(discussion: Discussion): string {
  return `💬 ${discussionLabel(discussion)} of ${discussion.agent} under discussion since ${formatClock(new Date(discussion.openedAt))}`;
}

function section(header: string, lines: readonly string[], shown: number): string[] {
  if (!lines.length) return [];
  const more = lines.length - shown;
  return [
    header,
    ...lines.slice(0, shown).map((line) => `  ${line}`),
    ...(more > 0 ? [`  and ${more} more`] : []),
  ];
}

/** The session's state for a conversation that lost it, at most maxCharacters long. */
export function sessionDigest(
  view: SessionView,
  discussions: readonly Discussion[],
  maxCharacters = DIGEST_MAX_CHARACTERS,
  failed: FailedTurns = new Map(),
): string | undefined {
  const main = view.main ? `Main: ${view.main.text}` : undefined;
  const agents = counts(view, failed);
  const failedLines = (who: 'session' | 'user') =>
    view.agents
      .filter((agent) => failed.get(agent.name) === who)
      .map((agent) => renderAgentLine(agent, 0, FAILED_TEXT));
  const lists: [header: string, lines: string[]][] = [
    [
      'Waiting on the user',
      [...view.waiting.map((agent) => renderAgentLine(agent)), ...failedLines('user')],
    ],
    [
      'Waiting on the session',
      [
        ...view.agents
          .filter((agent) => agent.expected === 'session')
          // Without `expected`, the line says what the agent waits for, not whom.
          .map((agent) => {
            const own = { ...agent };
            delete own.expected;
            return renderAgentLine(own);
          }),
        ...failedLines('session'),
      ],
    ],
    ['Open discussions', discussions.map(discussionLine)],
  ];
  if (!main && !agents && lists.every(([, lines]) => !lines.length)) return undefined;
  const shown = lists.map(([, lines]) => lines.length);
  const build = () =>
    [
      `Rucher session ${view.name ?? view.id}, current state:`,
      ...(main ? [main] : []),
      ...lists.flatMap(([header, lines], index) => section(header, lines, shown[index]!)),
      ...(agents ? [agents] : []),
    ].join('\n');
  let text = build();
  while (text.length > maxCharacters && shown.some((count) => count > 0)) {
    shown[shown.indexOf(Math.max(...shown))]!--;
    text = build();
  }
  return text.length > maxCharacters ? `${text.slice(0, maxCharacters - 1)}…` : text;
}
