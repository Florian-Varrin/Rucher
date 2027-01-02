// Rucher's own record of each conversation, so that history reads as the live stream did and a
// compaction loses nothing.
import { join } from 'node:path';
import {
  type HistoryQuery,
  launchRequestLabel,
  type PageOf,
  pageOf,
  wakeLabel,
} from '@rucher/core';
import type { RunnerEvent, RunnerInput, ToolAct, ToolCategory } from '@rucher/protocol';
import { appendFile, exists, mkdir, readFile } from '@rucher/system';

// read: it already shows in the conversation.
export type HeldInput = RunnerInput & { read?: true };

export interface HistoryTool {
  id: string;
  name: string;
  line: string;
  category: ToolCategory;
  target?: string;
  act?: ToolAct;
  args?: string;
  raw: unknown;
  status: 'started' | 'done' | 'failed';
  output?: unknown;
}

export interface HistoryEntry {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  kind?: 'event';
  context: string[];
  received?: { at: string; text: string };
  at?: string;
  ref?: string;
  reasoning?: string;
  reasoningMs?: number;
  tools?: HistoryTool[];
}

export type HistoryPage = PageOf<HistoryEntry>;

type Line =
  // sent: the text of a message as it was sent, which its entry may word otherwise.
  | { entry: HistoryEntry; images?: number[]; sent?: string }
  // Sent after its entry was written.
  | { sent: string; images?: number[] }
  // The messages Grok does not have, to go with the next one; each line replaces the one before.
  | { held: HeldInput[] }
  // Where the entry of this id goes, once written; the next turn line forgets one never written.
  | { place: string }
  // A turn that started and has no end was cut.
  | { turn: 'open' | 'closed' }
  // The context's size; null once a compaction has made it unknown.
  | { context: number | null };

const RUCHER_CONTEXT = /^<rucher-context>\n?([\s\S]*?)\n?<\/rucher-context>\s*/;
const LAUNCH_REQUEST = /^Launch request (\d+)\./;

export function userEntry(input: RunnerInput, id: string, at: string): HistoryEntry {
  const context = RUCHER_CONTEXT.exec(input.text);
  const typed = context ? input.text.slice(context[0].length) : input.text;
  const entry = { id, role: 'user' as const, context: context?.[1]?.split('\n') ?? [], at };
  const wake = wakeLabel(typed);
  if (wake !== undefined) {
    return { ...entry, text: wake, kind: 'event', received: { at, text: typed } };
  }
  const request = LAUNCH_REQUEST.exec(typed);
  if (request) {
    const label = launchRequestLabel(Number(request[1]), typed.split('\n')[2] ?? '');
    return { ...entry, context: [], text: label, kind: 'event' };
  }
  return { ...entry, text: typed };
}

function linesOf(path: string): Line[] {
  if (!exists(path)) return [];
  return readFile(path)
    .split('\n')
    .flatMap((line) => {
      try {
        return [JSON.parse(line) as Line];
      } catch {
        // A process killed mid-write leaves a half line.
        return [];
      }
    });
}

export function lastContext(path: string): number | undefined {
  let context: number | null = null;
  for (const line of linesOf(path)) if ('context' in line) context = line.context;
  return context ?? undefined;
}

export class Conversations {
  private readonly folder: string;

  constructor(directory: string) {
    this.folder = join(directory, 'history');
  }

  path(id: string): string {
    return join(this.folder, `${id.replace(/[^\w-]/g, '_')}.jsonl`);
  }

  private lines(id: string): Line[] {
    return linesOf(this.path(id));
  }

  append(id: string, line: Line): void {
    mkdir(this.folder, { recursive: true });
    appendFile(this.path(id), `\n${JSON.stringify(line)}`);
  }

  // An entry written again takes the place of the one of its id.
  entries(id: string): HistoryEntry[] {
    const entries = new Map<string, HistoryEntry | undefined>();
    for (const line of this.lines(id)) {
      if ('entry' in line) entries.set(line.entry.id, line.entry);
      else if ('place' in line) {
        entries.delete(line.place);
        entries.set(line.place, undefined);
      } else if ('turn' in line) {
        for (const [key, entry] of entries) if (!entry) entries.delete(key);
      }
    }
    return [...entries.values()].filter((entry) => entry !== undefined);
  }

  page(id: string, query: HistoryQuery): HistoryPage {
    return pageOf(this.entries(id), query);
  }

  cut(id: string): boolean {
    let turn = 'closed';
    for (const line of this.lines(id)) if ('turn' in line) turn = line.turn;
    return turn === 'open';
  }

  held(id: string): HeldInput[] {
    let held: HeldInput[] = [];
    for (const line of this.lines(id)) if ('held' in line) held = line.held;
    return held;
  }

  // What the unfinished turn was sent, for when the harness kept nothing of it.
  unfinished(id: string, without: Set<string>): string | undefined {
    let sent: string[] = [];
    for (const line of this.lines(id)) {
      if ('turn' in line && line.turn === 'closed') sent = [];
      if ('sent' in line && line.sent !== undefined && !without.has(line.sent)) {
        const lost = line.images?.map((number) => `#${number}`).join(', ');
        sent.push(
          lost ? `${line.sent}\n(Not sent again, the images are lost: ${lost}.)` : line.sent,
        );
      }
    }
    return sent.length > 0 ? sent.join('\n\n') : undefined;
  }

  lastImage(id: string): number {
    return Math.max(
      0,
      ...this.lines(id).flatMap((line) => ('images' in line ? (line.images ?? []) : [])),
    );
  }
}

// The assistant entries of one conversation, written as their events go out.
export class Recorder {
  private readonly entries = new Map<string, HistoryEntry>();
  // By call id, the entry that holds it.
  private readonly calls = new Map<string, string>();

  constructor(private readonly write: (entry: HistoryEntry) => void) {}

  private entry(id: string): HistoryEntry {
    let entry = this.entries.get(id);
    if (!entry) {
      entry = {
        id,
        ref: id,
        role: 'assistant',
        text: '',
        context: [],
        at: new Date().toISOString(),
      };
      this.entries.set(id, entry);
    }
    return entry;
  }

  // messageId: the message a new tool call belongs to.
  record(event: RunnerEvent, messageId: () => string): void {
    if (event.type === 'message') {
      const entry = this.entry(event.messageId);
      entry.text += event.text;
      this.write(entry);
    } else if (event.type === 'reasoning') {
      const entry = this.entry(event.messageId);
      entry.reasoning = [entry.reasoning, event.text].filter(Boolean).join('\n\n');
      if (event.durationMs !== undefined) {
        entry.reasoningMs = (entry.reasoningMs ?? 0) + event.durationMs;
      }
      this.write(entry);
    } else if (event.type === 'tool') {
      const { type: _, ...tool } = event;
      const owner = this.calls.get(tool.id) ?? messageId();
      this.calls.set(tool.id, owner);
      const entry = this.entry(owner);
      const tools = (entry.tools ??= []);
      const index = tools.findIndex((one) => one.id === tool.id);
      if (index < 0) tools.push(tool);
      else tools[index] = { ...tools[index]!, ...tool, raw: tools[index]!.raw };
      this.write(entry);
    }
  }

  clear(): void {
    this.entries.clear();
    this.calls.clear();
  }
}
