import { type AgentView, type SessionView } from '@rucher/carnet';
import { EMOJI, kindTag } from './symbols.ts';
import { agentAction, atWorkCounts, statusEmoji, STOPPED_EMOJI } from './render.ts';

export const STATUS_LINE_LABEL = 'rucher';

const TURN_LABELS = {
  working: '⚙️ working',
  waiting: '❓ waiting on you',
  failed: '⚠ turn failed',
} as const;

function counts(waiting: readonly (AgentView | string)[]): string {
  const byEmoji = new Map<string, number>();
  for (const row of waiting) {
    const emoji = typeof row === 'string' ? EMOJI.blocked : statusEmoji(row.status);
    byEmoji.set(emoji, (byEmoji.get(emoji) ?? 0) + 1);
  }
  return [...byEmoji].map(([emoji, count]) => `${emoji}${count}`).join(' ');
}

// One line for Claude Code: what the main agent does, the next thing waiting on the human, then counts.
// Bare, since Claude Code already names the plugin before a mod's line.
export function renderStatusLine(
  view: SessionView,
  // A title stands for what waits with no agent row.
  waiting: readonly (AgentView | string)[] = view.waiting,
): string {
  const parts: string[] = [];
  if (view.turn) parts.push(TURN_LABELS[view.turn]);
  const [next] = waiting;
  if (typeof next === 'string') {
    parts.push(`next: ${EMOJI.blocked} ${next}`);
  } else if (next) {
    const text = agentAction(next);
    const action = text ? ` ${text}` : '';
    parts.push(`next: ${statusEmoji(next.status)} ${kindTag(next.abbr)} ${next.name}${action}`);
  }
  if (next) parts.push(counts(waiting));
  const { running, down, paused } = atWorkCounts(view.running);
  if (running > 0) parts.push(`${EMOJI.running}${running}`);
  if (down > 0) parts.push(`${STOPPED_EMOJI}${down}`);
  if (paused > 0) parts.push(`⏸${paused}`);
  if (view.blocked.length > 0) parts.push(`⛓${view.blocked.length}`);
  return parts.join(' · ');
}

export function labelStatusLine(line: string): string {
  return line ? `${STATUS_LINE_LABEL} · ${line}` : '';
}
