import { type Discussion } from '@rucher/carnet';
import { discussionLabel } from '../agents/items.ts';
import { atWorkCounts, formatClock, renderAgentLine } from './render.ts';
import type { SessionView } from '@rucher/carnet';

export const DIGEST_MAX_CHARACTERS = 2000;

function counts(view: SessionView): string | undefined {
  const { running, down, paused } = atWorkCounts(view.running);
  const parts = [
    running ? `${running} running` : undefined,
    down ? `${down} down` : undefined,
    paused ? `${paused} paused` : undefined,
    view.blocked.length ? `${view.blocked.length} blocked` : undefined,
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
): string | undefined {
  const main = view.main ? `Main: ${view.main.text}` : undefined;
  const agents = counts(view);
  const waiting = view.waiting.map((agent) => renderAgentLine(agent));
  const discussing = discussions.map(discussionLine);
  if (!main && !agents && !waiting.length && !discussing.length) return undefined;
  let shownWaiting = waiting.length;
  let shownDiscussing = discussing.length;
  const build = () =>
    [
      `Rucher session ${view.name ?? view.id}, current state:`,
      ...(main ? [main] : []),
      ...section('Waiting on the user', waiting, shownWaiting),
      ...section('Open discussions', discussing, shownDiscussing),
      ...(agents ? [agents] : []),
    ].join('\n');
  let text = build();
  while (text.length > maxCharacters && shownWaiting + shownDiscussing > 0) {
    if (shownWaiting >= shownDiscussing) shownWaiting--;
    else shownDiscussing--;
    text = build();
  }
  return text.length > maxCharacters ? `${text.slice(0, maxCharacters - 1)}…` : text;
}
