import {
  agentTag,
  kindWord,
  type Carnet,
  type CarnetEvent,
  eventUsage,
  formatClock,
  formatUsage,
  launchReason,
  workspaceLabel,
  type Session,
} from '@rucher/core';
import { paint } from '../color.ts';
import type { Io } from '../io.ts';
import { resolveSession } from '../session.ts';

export interface LogOptions {
  session?: string | undefined;
  count: number;
  md?: boolean | undefined;
  agents?: boolean | undefined;
  kind?: string | undefined;
}

export interface EventKind {
  name: string;
  tag: string;
}

// By agent id; by name for an event with no agent id.
export type AgentKinds = ReadonlyMap<string | number, EventKind>;

function kindOf(event: CarnetEvent, kinds: AgentKinds): EventKind | undefined {
  return (
    (event.agentId !== null ? kinds.get(event.agentId) : undefined) ??
    (event.agent ? kinds.get(event.agent) : undefined)
  );
}

export function formatEvents(events: CarnetEvent[], io: Io, kinds: AgentKinds = new Map()): string {
  const colors = paint(io);
  if (events.length === 0) return colors.dim('no events yet');
  return events
    .map((event) => {
      const kind = kindOf(event, kinds);
      const parts = [
        colors.dim(formatClock(new Date(event.at))),
        colors.bold(event.type.padEnd(9)),
        kind ? colors.dim(kind.tag) : '',
        event.agent ?? '',
        event.link ?? event.note ?? '',
        event.commit ? colors.cyan(event.commit.slice(0, 7)) : '',
        colors.dim(launchReason(event)),
        usageText(event, (text) => colors.dim(text)),
      ];
      return parts.filter(Boolean).join('  ');
    })
    .join('\n');
}

function usageText(event: CarnetEvent, style: (text: string) => string = (text) => text): string {
  const usage = eventUsage(event);
  return usage ? style(formatUsage(usage)) : '';
}

function formatDay(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

function markdownEvent(event: CarnetEvent, kinds: AgentKinds): string {
  const parts = [`${formatClock(new Date(event.at))} **${event.type}**`];
  const kind = kindOf(event, kinds);
  if (kind) parts.push(kind.name);
  if (event.agent) parts.push(`\`${event.agent}\``);
  const detail = [
    event.note,
    event.link ? `[${event.type === 'pr' ? 'PR' : 'report'}](${event.link})` : null,
    event.commit ? `\`${event.commit.slice(0, 7)}\`` : null,
    launchReason(event) || null,
    usageText(event) || null,
  ]
    .filter(Boolean)
    .join(' · ');
  return `- ${parts.join(' ')}${detail ? `: ${detail}` : ''}`;
}

export function formatEventsMarkdown(
  events: CarnetEvent[],
  title: string,
  kinds: AgentKinds = new Map(),
): string {
  const lines = [`# Journal: ${title}`];
  if (events.length === 0) return `${lines[0]}\n\nNo events yet.`;
  let day = '';
  for (const event of events) {
    const current = formatDay(new Date(event.at));
    if (current !== day) {
      day = current;
      lines.push('', `## ${day}`, '');
    }
    lines.push(markdownEvent(event, kinds));
  }
  return lines.join('\n');
}

function sessionTitle(carnet: Carnet, session: Session): string {
  return `${workspaceLabel(carnet.workspace)} · ${session.name ?? session.id.slice(0, 8)}`;
}

export function logOnce(carnet: Carnet, io: Io, options: LogOptions): void {
  const session = resolveSession(carnet, options.session);
  const events = carnet.events.read(session.id, options.count, options.agents, options.kind);
  const kinds: AgentKinds = new Map(
    carnet.agents
      .list(session.id, { includeClosed: true })
      .map((agent) => [agent.id, { name: kindWord(agent), tag: agentTag(agent) }]),
  );
  io.stdout(
    `${options.md ? formatEventsMarkdown(events, sessionTitle(carnet, session), kinds) : formatEvents(events, io, kinds)}\n`,
  );
}
