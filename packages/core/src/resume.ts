import type { Carnet } from './carnet.ts';
import type { CarnetEvent } from '@rucher/carnet';
import type { Session } from '@rucher/carnet';
import { agentAction, atWorkCounts, formatClock } from '@rucher/render';

export const RESUME_EVENTS = 20;
export const RESUME_MAX_CHARACTERS = 2000;

export interface ResumeContextOptions {
  events?: number;
  maxCharacters?: number;
}

export function formatEventLine(event: CarnetEvent): string {
  return [
    formatClock(new Date(event.at)),
    event.type,
    event.agent,
    event.link ?? event.note,
    event.commit?.slice(0, 7),
  ]
    .filter(Boolean)
    .join('  ');
}

export function sessionLabel(session: Session): string {
  const name = session.name ?? session.id;
  return session.purpose ? `${name} (${session.purpose})` : name;
}

export function resumeContext(
  carnet: Carnet,
  session: Session,
  { events = RESUME_EVENTS, maxCharacters = RESUME_MAX_CHARACTERS }: ResumeContextOptions = {},
): string {
  const head = `Rucher session ${sessionLabel(session)}, state when resumed:\n\n${carnet.status.render(session)}`;
  const lines = carnet.events.read(session.id, events, true).map(formatEventLine);
  const build = () =>
    lines.length ? `${head}\n\nLast events\n${lines.map((line) => `  ${line}`).join('\n')}` : head;
  let text = build();
  // Drop the oldest events first: the latest steps matter most when picking up work.
  while (text.length > maxCharacters && lines.length > 0) {
    lines.shift();
    text = build();
  }
  return text.length > maxCharacters ? `${text.slice(0, maxCharacters - 1)}…` : text;
}

function count(length: number, label: string): string | undefined {
  return length ? `${length} ${label}` : undefined;
}

// A resumed conversation already holds its history: one line says what changed hands, and
// session_resume_info gives the full view when the main agent needs it.
export function resumeSummary(carnet: Carnet, session: Session): string {
  const view = carnet.status.session(session);
  const [next] = view.waiting;
  const waiting = next
    ? `${view.waiting.length} waiting on the user, first ${next.name} (${[next.kind, agentAction(next)].filter(Boolean).join(' ')})`
    : undefined;
  const [last] = carnet.events.read(session.id, 1, true);
  const { running, down, paused } = atWorkCounts(view.running);
  const parts = [
    view.main ? `Main: ${view.main.text}` : undefined,
    waiting,
    count(running, 'running'),
    count(down, 'down'),
    count(paused, 'paused'),
    count(view.blocked.length, 'blocked'),
    last ? `last event ${formatEventLine(last)}` : undefined,
  ].filter(Boolean);
  const state = parts.length ? parts.join('; ') : 'no open agent';
  return `Rucher session ${sessionLabel(session)} resumed: ${state}. Full state: session_resume_info.`;
}
