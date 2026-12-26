import { type AgentView, type SessionView } from '@rucher/carnet';
import { EMOJI, kindTag } from './symbols.ts';
import { agentAction, atWorkCounts, statusEmoji, STOPPED_EMOJI } from './render.ts';

export const STATUS_LINE_LABEL = 'rucher';

const TURN_LABELS = {
  working: '⚙️ working',
  waiting: '⏸ waiting on you',
  failed: '⚠ turn failed',
} as const;

function counts(agents: readonly AgentView[]): string {
  const byEmoji = new Map<string, number>();
  for (const agent of agents) {
    const emoji = statusEmoji(agent.status);
    byEmoji.set(emoji, (byEmoji.get(emoji) ?? 0) + 1);
  }
  return [...byEmoji].map(([emoji, count]) => `${emoji}${count}`).join(' ');
}

// One line for Claude Code: what the main agent does, the next thing waiting on the human, then counts.
// Bare, since Claude Code already names the plugin before a mod's line.
export function renderStatusLine(view: SessionView): string {
  const parts: string[] = [];
  if (view.turn) parts.push(TURN_LABELS[view.turn]);
  const [next] = view.waiting;
  if (next) {
    const text = agentAction(next);
    const action = text ? ` ${text}` : '';
    parts.push(`next: ${statusEmoji(next.status)} ${kindTag(next.abbr)} ${next.name}${action}`);
    parts.push(counts(view.waiting));
  }
  const { running, down, paused } = atWorkCounts(view.running);
  if (running > 0) parts.push(`${EMOJI.running}${running}`);
  if (down + paused > 0) parts.push(`${STOPPED_EMOJI}${down + paused}`);
  if (view.blocked.length > 0) parts.push(`⛓${view.blocked.length}`);
  return parts.join(' · ');
}

export function labelStatusLine(line: string): string {
  return line ? `${STATUS_LINE_LABEL} · ${line}` : '';
}
