import type { MainContextItem } from '@rucher/carnet';

// The short lines the server passes to its main (spec §9.5): one entry per event kind, so a new
// event is a new entry here, not a new mechanism.

export const MAIN_CONTEXT_LIMIT = 10;
const TASK_LIMIT = 80;

export interface LaunchedLine {
  name: string;
  kind: string;
  mode: string;
  task: string | null;
}

export interface EndedLine {
  name: string;
  status: string;
  produced: string[];
  questions?: number | undefined;
  findings?: number | undefined;
  blocking?: number | undefined;
  recommendedThen?: string | undefined;
  blockedCause?: string | undefined;
}

export interface InjectedLine {
  name: string;
  part: string;
  text: string;
}

export interface DiscussionLine {
  name: string;
  item: string;
  n: number;
  total: number;
}

const short = (text: string, limit: number) =>
  text.length > limit ? `${text.slice(0, limit - 1)}…` : text;

const by = (actor: string | null) => (actor ? ` by the human (${actor})` : '');

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

function ended(data: EndedLine): string {
  if (data.status === 'blocked') {
    return `blocked${data.blockedCause ? `: ${data.blockedCause}` : ''} · waits on the human`;
  }
  const parts = [`ended · ${data.status}`];
  if (data.produced.length > 0) parts.push(data.produced.join(', '));
  if (data.questions) parts.push(plural(data.questions, 'question'));
  if (data.findings) {
    parts.push(
      `${plural(data.findings, 'finding')}${data.blocking ? `, ${data.blocking} blocking` : ''}`,
    );
  }
  if (data.recommendedThen) parts.push(`recommends ${data.recommendedThen}`);
  parts.push('waits on the human');
  return parts.join(' · ');
}

// The part after `agent <name>`, and a text that follows the line, such as an injected report.
interface Fragment {
  line: string;
  body?: string;
}

const REGISTRY: Record<string, (data: never, actor: string | null) => Fragment> = {
  'agent.launched': (data: LaunchedLine, actor) => ({
    line: `launched${by(actor)} · ${data.kind} · ${data.mode}${data.task ? ` · task: ${short(data.task, TASK_LIMIT)}` : ''}`,
  }),
  'agent.ended': (data: EndedLine) => ({ line: ended(data) }),
  'agent.injected': (data: InjectedLine, actor) => ({
    line: `report injected${by(actor)} (${data.part}), below`,
    body: data.text.trim(),
  }),
  'discussion.opened': (data: DiscussionLine, actor) => ({
    line: `discussion opened${by(actor)} on ${data.item} ${data.n}/${data.total}: the human continues it in this chat`,
  }),
};

function fragment(item: MainContextItem): Fragment {
  const render = REGISTRY[item.kind] as
    | ((data: unknown, actor: string | null) => Fragment)
    | undefined;
  return render ? render(item.data, item.actor) : { line: item.kind };
}

function nameOf(item: MainContextItem): string | undefined {
  const data = item.data as { name?: unknown } | null;
  return typeof data?.name === 'string' ? data.name : undefined;
}

export interface MainContextText {
  lines: string[];
  // The block the main reads, marked as information.
  text: string;
}

/** One line per agent, its events merged in order; past the limit, a count of the rest. */
export function renderMainContext(
  items: readonly MainContextItem[],
  limit = MAIN_CONTEXT_LIMIT,
): MainContextText {
  const groups: { name: string | undefined; items: MainContextItem[] }[] = [];
  const byAgent = new Map<number, (typeof groups)[number]>();
  for (const item of items) {
    const known = item.agentId === null ? undefined : byAgent.get(item.agentId);
    if (known) {
      known.items.push(item);
      continue;
    }
    const group = { name: nameOf(item), items: [item] };
    groups.push(group);
    if (item.agentId !== null) byAgent.set(item.agentId, group);
  }
  const shown = groups.slice(0, limit);
  const lines = shown.map((group) => {
    const fragments = group.items.map(fragment);
    const line = fragments.map((part) => part.line).join('; then ');
    const bodies = fragments.flatMap((part) => (part.body ? [part.body] : []));
    return [group.name ? `agent ${group.name} ${line}` : line, ...bodies].join('\n');
  });
  const rest = groups.slice(limit).reduce((count, group) => count + group.items.length, 0);
  if (rest > 0) lines.push(`+${plural(rest, 'event')}: agent_list for the rest`);
  return { lines, text: `<rucher-context>\n${lines.join('\n')}\n</rucher-context>` };
}
