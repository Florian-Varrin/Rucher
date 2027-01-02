import {
  type ChatImage,
  type EventPayload,
  type ActionLine,
  type JobLine,
  type MethodResult,
  type ReplyLine,
  shownMessage,
} from '@rucher/protocol';
import type { InjectionKey } from 'vue';
import { earlyWords, type EarlyState, hasLeft } from '../desk/early.ts';
import { numbersOf } from './marks.ts';
import type { ToolCall } from './tools.ts';

export interface Reasoning {
  text: string;
  durationMs: number | null;
}

export interface MessageItem {
  kind: 'message';
  id: string;
  role: 'user' | 'assistant';
  text: string;
  // Deltas still arriving: the final chat.message replaces the text.
  streaming: boolean;
  reasoning: Reasoning | null;
  // Read while a turn ran; the history does not say it.
  during?: boolean;
  // The id the live stream gave a message the history holds under another one.
  ref?: string;
  // The transcript's time, else when the final live message came.
  at?: string;
  // When it happened, without that: for showing only, never for order.
  time?: string;
  // When it was sent, for one that waited to be read.
  sentAt?: string;
  // Only on a line sent from this client: history has the marks in the text, not the images.
  images?: ChatImage[];
  // What is said while the server does not have it.
  words?: string;
}

// Consecutive calls, shown as one line.
export interface ToolsItem {
  kind: 'tools';
  id: string;
  tools: ToolCall[];
  // When the latest call began.
  time?: string;
}

export interface NoticeItem {
  kind: 'notice';
  id: string;
  text: string;
  time?: string;
}

// Lines the server gave the main without making it answer (`<rucher-context>`), shown folded.
export interface ContextItem {
  kind: 'context';
  id: string;
  lines: string[];
  via: EventPayload<'main.context'>['via'];
  // The message it came with, else when it came.
  ref: string;
  time?: string;
}

// What the session read about a line.
export interface Received {
  at: string;
  text: string;
}

// A line the harness sent into the conversation (agent finished, slash command).
export interface EventItem {
  kind: 'event';
  id: string;
  at?: string;
  sentAt?: string;
  text: string;
  received?: Received | undefined;
}

// What happened on the agents of one job, updated in place. `at`: the line's place.
export interface JobItem {
  kind: 'job';
  id: string;
  at: string;
  line: JobLine;
}

// A gesture on agents, worded by the server; lines group and split as gestures come.
export interface ActionItem {
  kind: 'action';
  id: string;
  at: string;
  line: ActionLine;
}

export const OPEN_AGENT: InjectionKey<(name: string) => void> = Symbol('open-agent');

// Where a reply of the supervisor went; the server updates it under the same id.
export interface ReplyItem {
  kind: 'reply';
  id: string;
  at: string;
  line: ReplyLine;
  received?: Received | undefined;
}

export type ThreadItem =
  | MessageItem
  | ToolsItem
  | NoticeItem
  | ContextItem
  | EventItem
  | JobItem
  | ActionItem
  | ReplyItem;

// A stretch of work between two texts, derived from the items: its thoughts, then its calls.
export interface WorkItem {
  kind: 'work';
  id: string;
  thoughts: Reasoning[];
  // The message of each thought.
  refs: string[];
  tools: ToolCall[];
  // Its latest thought or call.
  time?: string;
}

export type ViewItem = ThreadItem | WorkItem;

// When a row happened, in milliseconds: a job line says its latest event.
export function timeOf(item: ViewItem): number | null {
  const at =
    item.kind === 'job'
      ? lastEventAt(item.line) || item.at
      : (('sentAt' in item ? item.sentAt : undefined) ??
        ('at' in item ? item.at : undefined) ??
        ('time' in item ? item.time : undefined));
  const time = Date.parse(at ?? '');
  return Number.isNaN(time) ? null : time;
}

export type HistoryPage = MethodResult<'chat.history'>;
type HistoryEntry = HistoryPage['messages'][number];

// The messages-only view of the main hides reasoning and tools; an agent's thread shows them.
export type StreamMode = 'full' | 'messages';

// Sent while the runner works, and not read by the model yet: apart from the items.
export interface QueuedMessage {
  id: string;
  text: string;
  images?: ChatImage[];
  // What the server says it holds, whether or not this client has them.
  imageCount?: number | undefined;
  firstImage?: number | undefined;
  // forced: it goes into the running turn.
  state: 'queued' | 'forced';
  // When it was sent.
  at?: string;
  // The line of a text the server sent on its own.
  label?: string;
  timing?: EventPayload<'chat.queued'>['timing'];
  notice?: EventPayload<'chat.queued'>['notice'];
  // What is said while a gesture on it waits for the server.
  words?: string;
  // The server does not list it yet: nothing can be done to it.
  unsent?: boolean;
}

// Sent from here and not told by the server yet.
export interface OutgoingMessage {
  id: string;
  text: string;
  images?: ChatImage[];
  state: QueuedMessage['state'];
  // Shown in the queue rather than the thread.
  queued: boolean;
  at: string;
}

// What the model has begun to write, since this client saw it begin.
export interface Progress {
  doing: NonNullable<EventPayload<'chat.progress'>['doing']>;
  category?: EventPayload<'chat.progress'>['category'];
  since: number;
}

export interface Thread {
  items: ThreadItem[];
  queued: QueuedMessage[];
  outgoing: OutgoingMessage[];
  // What is shown before the server says so, by message id.
  early: EarlyState;
  mode: StreamMode;
  // A compaction was asked of an idle runner, which has not started it yet.
  compactAsked: boolean;
  progress?: Progress | undefined;
  // The calls whose permission is asked, with the request's id.
  asked?: Record<string, string>;
  history: 'none' | 'loading' | 'loaded';
  // Entries before the oldest one loaded, and in the whole conversation: null from a server that
  // does not page.
  start: number | null;
  total: number | null;
  // History entry ids, the cursors of the next chunk before and of the next refresh after.
  oldest: string | null;
  newest: string | null;
  oldestAt: string | null;
  newestAt: string | null;
  // History entries received, whether shown or not.
  loaded: number;
  older: 'idle' | 'loading';
  // Live messages, counted from the newest, that history entries already matched.
  liveMatched: number;
  // Ids of the items that came from the history, as against the live stream.
  fromHistory: Set<string>;
  // The number the next image of the conversation takes, as the server last told.
  nextImage?: number | undefined;
  // The tool calls the action lines stand for.
  replaced?: string[] | undefined;
  // What the session said it read, by line id: it can come before the line.
  receipts: Record<string, Received>;
}

export type ChatEvent =
  | ({ type: 'delta' } & EventPayload<'chat.delta'>)
  | ({ type: 'message' } & EventPayload<'chat.message'>)
  | ({ type: 'queued' } & EventPayload<'chat.queued'>)
  | ({ type: 'withdrawn' } & EventPayload<'chat.withdrawn'>)
  | ({ type: 'reasoning' } & EventPayload<'chat.reasoning'>)
  | ({ type: 'tool' } & EventPayload<'chat.tool'>)
  | ({ type: 'progress' } & EventPayload<'chat.progress'>);

export function newThread(mode: StreamMode): Thread {
  return {
    items: [],
    queued: [],
    outgoing: [],
    early: {},
    mode,
    compactAsked: false,
    history: 'none',
    start: null,
    total: null,
    oldest: null,
    newest: null,
    oldestAt: null,
    newestAt: null,
    loaded: 0,
    older: 'idle',
    liveMatched: 0,
    fromHistory: new Set(),
    receipts: {},
  };
}

// A thread read again from its history: what it held is dropped.
export function resetThread(thread: Thread): void {
  thread.items = [];
  thread.history = 'none';
  thread.start = null;
  thread.total = null;
  thread.oldest = null;
  thread.newest = null;
  thread.oldestAt = null;
  thread.newestAt = null;
  thread.loaded = 0;
  thread.older = 'idle';
  thread.liveMatched = 0;
  thread.fromHistory = new Set();
}

// A rewritten history is read again, the live stream's items kept.
export function restartThread(thread: Thread, page: HistoryPage): void {
  const history = thread.fromHistory;
  const live = thread.items.filter((item) => !history.has(item.id));
  resetThread(thread);
  thread.items = live;
  loadHistory(thread, page);
}

// The server tells of it: its copy takes the place of the one shown meanwhile.
export function dropOutgoing(thread: Thread, id: string): void {
  const at = thread.outgoing.findIndex((each) => each.id === id);
  if (at < 0) return;
  thread.outgoing.splice(at, 1);
  delete thread.early[id];
}

function dropListed(thread: Thread, page: HistoryPage): void {
  for (const { id } of page.messages) dropOutgoing(thread, id);
  for (const { messageId } of page.queued ?? []) dropOutgoing(thread, messageId);
}

// The items with what is on its way, each with its words.
export function withOutgoing(thread: Thread, items: ThreadItem[]): ThreadItem[] {
  const said = items.map((item) => {
    const words = earlyWords(thread.early[item.id]);
    return words && item.kind === 'message' ? { ...item, words } : item;
  });
  const sent = thread.outgoing
    .filter((each) => !each.queued)
    .map((each): MessageItem => {
      const words = earlyWords(thread.early[each.id]);
      return {
        kind: 'message',
        id: each.id,
        role: 'user',
        text: each.text,
        streaming: false,
        reasoning: null,
        time: each.at,
        ...(each.images ? { images: each.images } : {}),
        ...(words ? { words } : {}),
      };
    });
  return [...said, ...sent];
}

// The queue as it shows: withdrawn rows gone, rewritten ones new, those on their way last.
export function queueOf(thread: Thread): QueuedMessage[] {
  const rows = thread.queued.flatMap((row): QueuedMessage[] => {
    if (hasLeft(thread.early, row.id)) return [];
    const early = thread.early[row.id];
    if (!early) return [row];
    const value = early.effect?.type === 'value' ? (early.effect.value as object) : {};
    const words = earlyWords(early);
    return [{ ...row, ...value, ...(words ? { words } : {}) }];
  });
  const sent = thread.outgoing
    .filter((each) => each.queued)
    .map(({ id, text, images, state, at }): QueuedMessage => {
      const words = earlyWords(thread.early[id]);
      return {
        id,
        text,
        state,
        at,
        unsent: true,
        ...(images ? { images, imageCount: images.length } : {}),
        ...(words ? { words } : {}),
      };
    });
  return [...rows, ...sent];
}

function findMessage(thread: Thread, id: string): MessageItem | undefined {
  for (let index = thread.items.length - 1; index >= 0; index--) {
    const item = thread.items[index]!;
    if (item.kind === 'message' && item.id === id) return item;
  }
  return undefined;
}

function message(thread: Thread, id: string, role: 'user' | 'assistant'): MessageItem {
  const found = findMessage(thread, id);
  if (found) return found;
  const item: MessageItem = {
    kind: 'message',
    id,
    role,
    text: '',
    streaming: false,
    reasoning: null,
  };
  thread.items.push(item);
  return thread.items.at(-1) as MessageItem;
}

// Puts `item` ahead of the message or call `before`, parting the calls around it.
function moveBefore(thread: Thread, item: ThreadItem, before: string): void {
  thread.items.splice(thread.items.indexOf(item), 1);
  for (const [index, each] of thread.items.entries()) {
    if (each.kind === 'message' && each.id === before) {
      thread.items.splice(index, 0, item);
      return;
    }
    if (each.kind !== 'tools') continue;
    const call = each.tools.findIndex((tool) => tool.id === before);
    if (call < 0) continue;
    const after = each.tools.splice(call);
    const parts: ThreadItem[] = [item, { ...each, id: `tools-${before}`, tools: after }];
    if (each.tools.length > 0) thread.items.splice(index + 1, 0, ...parts);
    else thread.items.splice(index, 1, ...parts);
    return;
  }
  thread.items.push(item);
}

function findTool(thread: Thread, id: string): ToolCall | undefined {
  for (let index = thread.items.length - 1; index >= 0; index--) {
    const item = thread.items[index]!;
    if (item.kind !== 'tools') continue;
    const tool = item.tools.find((call) => call.id === id);
    if (tool) return tool;
  }
  return undefined;
}

// A result carries no raw input: the started call keeps its own.
export function mergeTool(thread: Thread, call: ToolCall, at?: string): void {
  const known = findTool(thread, call.id);
  if (known) {
    if (call.live) known.live = true;
    known.status = call.status;
    if (call.output !== undefined) known.output = call.output;
    if (call.raw !== null && call.raw !== undefined) {
      known.raw = call.raw;
      known.line = call.line;
      known.category = call.category;
      if (call.act) known.act = call.act;
      if (call.args !== undefined) known.args = call.args;
      if (call.target !== undefined) known.target = call.target;
    }
    return;
  }
  if (thread.asked?.[call.id]) delete call.since;
  const last = thread.items.at(-1);
  const time = at ? { time: at } : {};
  if (last?.kind === 'tools') {
    last.tools.push(call);
    Object.assign(last, time);
  } else thread.items.push({ kind: 'tools', id: `tools-${call.id}`, tools: [call], ...time });
}

function queuedOf({
  messageId,
  text,
  state,
  label,
  images,
  firstImage,
  at,
  timing,
  notice,
}: Pick<
  EventPayload<'chat.queued'>,
  'messageId' | 'text' | 'state' | 'label' | 'images' | 'firstImage' | 'at' | 'timing' | 'notice'
>): QueuedMessage {
  // `imageCount` is always set: a rewritten message may have lost its images.
  const row: QueuedMessage = {
    id: messageId,
    text,
    state,
    at,
    imageCount: images,
    firstImage,
    timing,
    notice,
  };
  return label === undefined ? row : { ...row, label };
}

// Without the lines for images that have no mark in the text.
export function unmarked(text: string): string {
  return text.replace(/(\n?\[image\])+$/, '');
}

// Whether what this client holds with its images is still what the server has.
function stillHeld(local: QueuedMessage, text: string): boolean {
  return Boolean(local.images) && shownMessage(local.text, numbersOf(local.images!)) === text;
}

function taken(
  thread: Thread,
  { firstImage, images }: { firstImage?: number | undefined; images?: number | undefined },
) {
  if (firstImage === undefined || images === undefined) return;
  thread.nextImage = Math.max(thread.nextImage ?? 1, firstImage + images);
}

function readNextImage(thread: Thread, page: HistoryPage): void {
  if (page.nextImage !== undefined) thread.nextImage = page.nextImage;
}

// The queue in the order it goes out; a row the server did not list stays after.
export function orderQueue(thread: Thread, ids: readonly string[]): void {
  const at = (each: QueuedMessage): number => {
    const index = ids.indexOf(each.id);
    return index < 0 ? ids.length : index;
  };
  thread.queued = thread.queued.toSorted((a, b) => at(a) - at(b));
}

// `at`: when the event came, since live messages carry no time.
export function applyEvent(thread: Thread, event: ChatEvent, at?: string): void {
  switch (event.type) {
    case 'delta': {
      const item = message(thread, event.messageId, 'assistant');
      item.text += event.text;
      item.streaming = true;
      break;
    }
    case 'message': {
      taken(thread, event);
      dropOutgoing(thread, event.messageId);
      delete thread.early[event.messageId];
      if (event.kind === 'event') {
        const waited = thread.queued.find((each) => each.id === event.messageId)?.at;
        thread.queued = thread.queued.filter((each) => each.id !== event.messageId);
        if (thread.items.some((item) => item.id === event.messageId)) break;
        thread.items.push({
          kind: 'event',
          id: event.messageId,
          text: event.text,
          ...(at ? { at } : {}),
          ...(waited ? { sentAt: waited } : {}),
        });
        if (event.before) moveBefore(thread, thread.items.at(-1)!, event.before);
        break;
      }
      const known = findMessage(thread, event.messageId);
      const item = message(thread, event.messageId, event.role);
      item.text = event.text;
      item.streaming = false;
      if (at) item.at = at;
      const sent = thread.queued.findIndex((each) => each.id === event.messageId);
      if (sent >= 0) {
        const waited = thread.queued[sent]!;
        if (waited.state === 'forced') item.during = true;
        if (waited.at) item.sentAt = waited.at;
        thread.queued.splice(sent, 1);
      }
      if (event.before && !known) moveBefore(thread, item, event.before);
      break;
    }
    case 'queued': {
      taken(thread, event);
      dropOutgoing(thread, event.messageId);
      const known = thread.queued.find((each) => each.id === event.messageId);
      // Rewritten elsewhere: what was held here is out of date.
      if (known?.images && !stillHeld(known, event.text)) delete known.images;
      if (known) Object.assign(known, queuedOf(event), known.images ? { text: known.text } : {});
      else thread.queued.push(queuedOf(event));
      break;
    }
    case 'withdrawn': {
      // The numbers of a message never read are free again.
      const gone = thread.queued.find((each) => each.id === event.messageId);
      const { firstImage, imageCount } = gone ?? {};
      if (firstImage && imageCount && thread.nextImage === firstImage + imageCount) {
        thread.nextImage = firstImage;
      }
      thread.queued = thread.queued.filter((each) => each.id !== event.messageId);
      dropOutgoing(thread, event.messageId);
      delete thread.early[event.messageId];
      removeItem(thread, event.messageId);
      if (event.reason === 'stopped') {
        addNotice(
          thread,
          `unread-${event.messageId}`,
          `Never read, its runner stopped: ${event.text}`,
        );
      }
      break;
    }
    case 'reasoning': {
      const item = message(thread, event.messageId, 'assistant');
      const duration = event.durationMs ?? null;
      item.reasoning = item.reasoning
        ? {
            text: `${item.reasoning.text}\n\n${event.text}`,
            durationMs:
              item.reasoning.durationMs === null && duration === null
                ? null
                : (item.reasoning.durationMs ?? 0) + (duration ?? 0),
          }
        : { text: event.text, durationMs: duration };
      if (at) item.time ??= at;
      break;
    }
    case 'tool':
      mergeTool(
        thread,
        {
          live: true,
          ...(event.status === 'started' ? { since: Date.now() } : {}),
          id: event.id,
          name: event.name,
          line: event.line,
          category: event.category,
          ...(event.target === undefined ? {} : { target: event.target }),
          ...(event.act ? { act: event.act } : {}),
          ...(event.args === undefined ? {} : { args: event.args }),
          raw: event.raw,
          status: event.status,
          ...(event.output === undefined ? {} : { output: event.output }),
        },
        at,
      );
      break;
    case 'progress':
      thread.progress = event.doing
        ? { doing: event.doing, category: event.category, since: Date.now() }
        : undefined;
      break;
  }
}

// A call runs once its permission is given: the wait before is not its time.
export function askedPermission(thread: Thread, toolCallId: string, id: string): void {
  (thread.asked ??= {})[toolCallId] = id;
  const call = findTool(thread, toolCallId);
  if (call) delete call.since;
}

export function answeredPermission(thread: Thread, id: string): void {
  const toolCallId = Object.keys(thread.asked ?? {}).find((key) => thread.asked![key] === id);
  if (toolCallId === undefined) return;
  delete thread.asked![toolCallId];
  const call = findTool(thread, toolCallId);
  if (call?.status === 'started') call.since = Date.now();
}

// The turn ended: what was still streaming is final, and calls never answered stay as they were.
export function endTurn(thread: Thread): void {
  thread.compactAsked = false;
  // One the server took and never told of would stay for good.
  thread.outgoing = thread.outgoing.filter((each) => thread.early[each.id]);
  for (const item of thread.items) {
    if (item.kind === 'message') item.streaming = false;
  }
}

// What streamed live may have ended unheard.
export function forgetLive(thread: Thread): void {
  delete thread.progress;
  delete thread.asked;
  for (const call of thread.items.flatMap(callsOf)) {
    delete call.live;
    delete call.since;
  }
}

// The turn is over: what it was writing or running is too.
export function cutCalls(thread: Thread): void {
  delete thread.progress;
  for (const call of thread.items.flatMap(callsOf)) {
    if (call.status === 'started') call.cut = true;
  }
}

// The calls no answer or reread message came after: the only ones that can still be running.
// Before a message that opened a turn, only those received live.
function latestCalls(thread: Thread): ToolCall[] {
  const calls: ToolCall[] = [];
  let earlierTurn = false;
  for (let index = thread.items.length - 1; index >= 0; index--) {
    const item = thread.items[index]!;
    if (item.kind === 'tools') {
      calls.push(...item.tools.filter((call) => !earlierTurn || call.live).toReversed());
    } else if (item.kind === 'message') {
      const reread = thread.fromHistory.has(item.id);
      if (item.text !== '' && (item.role === 'assistant' || reread)) break;
      if (item.role === 'user' && !reread && !item.during) earlierTurn = true;
    }
  }
  return calls.toReversed();
}

export function openCalls(thread: Thread): Set<string> {
  return new Set(latestCalls(thread).map((call) => call.id));
}

export function applyReply(thread: Thread, line: ReplyLine): void {
  const known = thread.items.find((item) => item.kind === 'reply' && item.id === line.id);
  if (known?.kind === 'reply') known.line = line;
  // A line older than what is loaded comes with its chunk of history.
  else if (!thread.oldestAt || line.at >= thread.oldestAt || thread.start === 0) {
    thread.items.push({ kind: 'reply', id: line.id, at: line.at, line });
  }
}

export function applyJob(thread: Thread, line: JobLine): void {
  const known = thread.items.find((item) => item.kind === 'job' && item.id === line.id);
  if (known?.kind === 'job') known.line = line;
  // A line older than what is loaded comes with its chunk of history.
  else if (!thread.oldestAt || line.at >= thread.oldestAt || thread.start === 0) {
    const later = thread.items.findIndex((item) => 'at' in item && (item.at ?? '') > line.at);
    const at = later < 0 ? thread.items.length : later;
    thread.items.splice(at, 0, { kind: 'job', id: line.id, at: line.at, line });
  }
}

function lastEventAt(line: JobLine): string {
  const moves = line.block?.groups.map((group) => group.lines.at(-1)!.at) ?? [];
  return [line.events.at(-1)?.at ?? '', ...moves].toSorted().at(-1)!;
}

// What an action line tells is left out: the calls it stands for, a job line that only repeats it.
export function withoutReplaced(
  items: ThreadItem[],
  replaced: readonly string[] = [],
): ThreadItem[] {
  const ids = new Set(replaced);
  return items.flatMap((item): ThreadItem[] => {
    if (item.kind === 'job' && item.line.quiet) return [];
    if (item.kind !== 'tools') return [item];
    const tools = item.tools.filter((call) => !ids.has(call.id));
    if (tools.length === item.tools.length) return [item];
    return tools.length ? [{ ...item, tools }] : [];
  });
}

// Every line as it stands: the shown ones change or go, a new one takes its place by time.
export function applyActions(thread: Thread, lines: readonly ActionLine[]): void {
  thread.replaced = lines.flatMap((line) => line.calls);
  const read = new Map(lines.map((line) => [line.id, line]));
  thread.items = thread.items.filter((item) => item.kind !== 'action' || read.has(item.id));
  const shown = new Set<string>();
  for (const item of thread.items) {
    if (item.kind !== 'action') continue;
    item.line = read.get(item.id)!;
    shown.add(item.id);
  }
  for (const line of lines) {
    if (shown.has(line.id)) continue;
    if (thread.oldestAt && line.at < thread.oldestAt && thread.start !== 0) continue;
    const later = thread.items.findIndex((item) => {
      if (!('at' in item)) return false;
      const at = item.at ?? '';
      return at > line.at || (line.message !== undefined && at === line.at);
    });
    const at = later < 0 ? thread.items.length : later;
    thread.items.splice(at, 0, { kind: 'action', id: line.id, at: line.at, line });
  }
}

// A page carries every line, so what it says of them holds as of when it was read.
function refreshActions(thread: Thread, actions: readonly ActionLine[] | undefined): void {
  if (!actions) return;
  thread.replaced = [...new Set([...(thread.replaced ?? []), ...actions.flatMap((l) => l.calls)])];
  const read = new Map(actions.map((line) => [line.id, line]));
  for (const item of thread.items) {
    if (item.kind !== 'action') continue;
    const line = read.get(item.id);
    if (line && line.agents.length >= item.line.agents.length) item.line = line;
  }
}

// A page can be older than what the live stream told meanwhile: a line only moves forward.
function refreshJobs(thread: Thread, jobs: readonly JobLine[] = []): void {
  const read = new Map(jobs.map((line) => [line.id, line]));
  for (const item of thread.items) {
    if (item.kind !== 'job') continue;
    const line = read.get(item.id);
    if (line && lastEventAt(line) >= lastEventAt(item.line)) item.line = line;
  }
}

export function receivedOf(
  thread: Thread | undefined,
  item: { id: string; received?: Received | undefined },
): Received | undefined {
  return item.received ?? thread?.receipts[item.id];
}

export function removeItem(thread: Thread, id: string): void {
  thread.items = thread.items.filter((item) => item.id !== id);
}

export function addUserMessage(
  thread: Thread,
  id: string,
  text: string,
  images: ChatImage[] = [],
): void {
  thread.items.push({
    kind: 'message',
    id,
    role: 'user',
    text,
    streaming: false,
    reasoning: null,
    time: new Date().toISOString(),
    ...(images.length > 0 ? { images } : {}),
  });
}

// The server's text marks each image with a line: this client shows the ones it sent instead.
export function showSent(thread: Thread, id: string, text: string, images: ChatImage[]): void {
  const item = findMessage(thread, id) ?? thread.queued.find((each) => each.id === id);
  if (item) Object.assign(item, { text, images });
}

export function addNotice(thread: Thread, id: string, text: string): void {
  thread.items.push({ kind: 'notice', id, text, time: new Date().toISOString() });
}

export function addContext(
  thread: Thread,
  id: string,
  lines: string[],
  via: ContextItem['via'],
  ref: string = id,
  at?: string,
): void {
  thread.items.push({ kind: 'context', id, lines, via, ref, ...(at ? { time: at } : {}) });
}

interface EntryItems {
  entry: HistoryEntry;
  // The role and text as the live stream shows them.
  key: string;
  at: string | null;
  items: ThreadItem[];
}

function pageEntries(page: HistoryPage): EntryItems[] {
  const jobs = new Map(page.jobs?.map((line) => [line.id, line]));
  const actions = new Map(page.actions?.map((line) => [line.id, line]));
  return page.messages.map((entry) => entryItems(entry, jobs, actions));
}

function entryItems(
  entry: HistoryEntry,
  jobs: ReadonlyMap<string, JobLine>,
  actions: ReadonlyMap<string, ActionLine>,
): EntryItems {
  const text = entry.text;
  const time = {
    ...(entry.at ? { at: entry.at } : {}),
    ...(entry.sentAt ? { sentAt: entry.sentAt } : {}),
  };
  const key = `${entry.role}\n${text}`;
  const received = entry.received ? { received: entry.received } : {};
  if (entry.kind === 'reply') {
    const item: ReplyItem = {
      kind: 'reply',
      id: entry.id,
      at: entry.at ?? '',
      line: entry.reply!,
      ...received,
    };
    return { entry, key, at: entry.at, items: [item] };
  }
  if (entry.kind === 'job') {
    const action = actions.get(entry.id);
    if (action) {
      const item: ActionItem = { kind: 'action', id: action.id, at: action.at, line: action };
      return { entry, key, at: entry.at, items: [item] };
    }
    const line = jobs.get(entry.id);
    const items: JobItem[] = line ? [{ kind: 'job', id: line.id, at: line.at, line }] : [];
    return { entry, key, at: entry.at, items };
  }
  if (entry.kind === 'event') {
    const item: EventItem = { kind: 'event', id: entry.id, text, ...time, ...received };
    return { entry, key, at: entry.at, items: [item] };
  }
  const items: ThreadItem[] = [];
  if (entry.context.length > 0) {
    items.push({
      kind: 'context',
      id: `context-${entry.id}`,
      lines: entry.context,
      via: 'prompt',
      ref: entry.id,
      ...(entry.at ? { time: entry.at } : {}),
    });
  }
  if (text !== '' || entry.reasoning) {
    items.push({
      kind: 'message',
      id: entry.id,
      role: entry.role,
      text,
      streaming: false,
      reasoning: entry.reasoning
        ? { text: entry.reasoning, durationMs: entry.reasoningMs ?? null }
        : null,
      ...(entry.ref === undefined ? {} : { ref: entry.ref }),
      ...time,
    });
  }
  if (entry.tools?.length) {
    items.push({
      kind: 'tools',
      id: `tools-${entry.tools[0]!.id}`,
      ...(entry.at ? { time: entry.at } : {}),
      tools: entry.tools.map((tool): ToolCall => ({
        id: tool.id,
        name: tool.name,
        line: tool.line,
        category: tool.category,
        ...(tool.target === undefined ? {} : { target: tool.target }),
        ...(tool.act ? { act: tool.act } : {}),
        ...(tool.args === undefined ? {} : { args: tool.args }),
        raw: tool.raw,
        status: tool.status,
        ...(tool.error === undefined ? {} : { output: tool.error }),
      })),
    });
  }
  return { entry, key, at: entry.at, items };
}

function toolIds(items: ThreadItem[]): Set<string> {
  return new Set(
    items.flatMap((item) => (item.kind === 'tools' ? item.tools.map((c) => c.id) : [])),
  );
}

function merges(text: string, message: MessageItem): boolean {
  return message.role === 'user' && text.includes(`${message.text}\n`);
}

// A line Carnet keeps: the live stream and the history give it the same id.
function isLogged(item: ThreadItem): boolean {
  return item.kind === 'job' || item.kind === 'action' || item.kind === 'reply';
}

// Whether the live stream already shows the entry: a human's message by its id, any other by its
// place among the live messages, matched from the newest after the ones already matched, calls by
// their ids, thinking by its text.
function liveHas(items: ThreadItem[], skip: number) {
  const ids = new Set(items.map((item) => item.id));
  const messages = items.filter(
    (item): item is MessageItem => item.kind === 'message' && item.text !== '',
  );
  const keys = messages.map((item) => `${item.role}\n${item.text}`);
  const tools = toolIds(items);
  const thoughts = items.flatMap((item) =>
    item.kind === 'message' && item.reasoning ? [item.reasoning.text] : [],
  );
  let next = keys.length - 1 - skip;
  const logged = new Set(items.filter(isLogged).map((item) => item.id));
  const shown = ({ entry, key }: EntryItems): boolean => {
    if (entry.kind === 'reply' || entry.kind === 'job') return logged.has(entry.id);
    if (entry.text !== '') {
      if (entry.role === 'user' && ids.has(entry.id)) {
        const place = messages.findLastIndex((item) => item.id === entry.id);
        if (place >= 0) next = Math.min(next, place - 1);
        // Messages read together are one entry, under the last one's id.
        while (next >= 0 && merges(entry.text, messages[next]!)) next--;
        return true;
      }
      if (next < 0 || keys[next] !== key) return false;
      next--;
      return true;
    }
    if (entry.tools?.length) return entry.tools.every((tool) => tools.has(tool.id));
    if (entry.reasoning) return thoughts.some((text) => text.includes(entry.reasoning!));
    return false;
  };
  return { shown, matched: () => keys.length - 1 - next };
}

// What the thread does not show yet of an entry: its calls by id, the rest by item id.
function fresh(thread: Thread, entries: EntryItems[]): EntryItems[] {
  const ids = new Set(thread.items.map((item) => item.id));
  const tools = toolIds(thread.items);
  return entries
    .map((each) => ({
      ...each,
      items: each.items.flatMap((item): ThreadItem[] => {
        if (item.kind !== 'tools') return ids.has(item.id) ? [] : [item];
        const calls = item.tools.filter((call) => !tools.has(call.id));
        return calls.length > 0 ? [{ ...item, tools: calls }] : [];
      }),
    }))
    .filter((each) => each.items.length > 0);
}

function markHistory(thread: Thread, entries: EntryItems[]): void {
  for (const each of entries) for (const item of each.items) thread.fromHistory.add(item.id);
}

function received(thread: Thread, page: HistoryPage): void {
  const last = page.messages.at(-1);
  if (last) {
    thread.newest = last.id;
    thread.newestAt = last.at ?? thread.newestAt;
  }
  thread.loaded += page.messages.length;
  if (page.total !== undefined) thread.total = page.total;
}

// History comes from the harness transcript, under other ids than the live stream (Carnet's
// lines keep theirs): what the live stream already shows is dropped from the history's tail.
export function loadHistory(thread: Thread, page: HistoryPage): void {
  readNextImage(thread, page);
  dropListed(thread, page);
  const entries = pageEntries(page);
  let keep = entries.length;
  if (thread.fromHistory.size === 0) {
    const live = liveHas(thread.items, 0);
    while (keep > 0 && live.shown(entries[keep - 1]!)) keep--;
    thread.liveMatched = live.matched();
  }
  const kept = entries.slice(0, keep);
  const placed = new Set(kept.flatMap((each) => each.items.map((item) => item.id)));
  // A job line streamed from before this page comes with its chunk.
  const from = page.start ? page.messages[0]?.at : null;
  const live = thread.items.filter(
    (item) =>
      (!isLogged(item) || !placed.has(item.id)) &&
      !((item.kind === 'job' || item.kind === 'action') && from && item.at < from),
  );
  const added = fresh({ ...thread, items: live }, kept);
  // A live line may be newer than the page's.
  for (const item of added.flatMap((each) => each.items)) {
    const shown = thread.items.find((one) => one.id === item.id);
    if (item.kind === 'reply' && shown?.kind === 'reply') item.line = shown.line;
    if (item.kind === 'job' && shown?.kind === 'job') item.line = shown.line;
    if (item.kind === 'action' && shown?.kind === 'action') item.line = shown.line;
  }
  thread.items = [...added.flatMap((each) => each.items), ...live];
  markHistory(thread, added);
  refreshJobs(thread, page.jobs);
  refreshActions(thread, page.actions);
  if (page.queued) {
    const known = new Map(thread.queued.map((each) => [each.id, each]));
    thread.queued = page.queued.map((each) => {
      const local = known.get(each.messageId);
      // What this client sent with images keeps them, and the text without their marks.
      return local && stillHeld(local, each.text)
        ? { ...queuedOf(each), text: local.text, images: local.images! }
        : queuedOf(each);
    });
  }
  thread.history = 'loaded';
  thread.start = page.start ?? null;
  thread.total = page.total ?? null;
  thread.oldest = page.messages[0]?.id ?? null;
  thread.newest = page.messages.at(-1)?.id ?? null;
  thread.oldestAt = page.messages[0]?.at ?? null;
  thread.newestAt = page.messages.at(-1)?.at ?? null;
  thread.loaded = page.messages.length;
}

// An older chunk goes before the history already shown; live events only ever append, so the two
// never meet.
export function prependHistory(thread: Thread, page: HistoryPage): void {
  // A thread that streamed before it was opened may already show the newest of these entries, as
  // long as no history was kept: later chunks end where the history begins.
  const entries = pageEntries(page);
  let keep = entries.length;
  if (thread.fromHistory.size === 0) {
    const live = liveHas(thread.items, thread.liveMatched);
    while (keep > 0 && live.shown(entries[keep - 1]!)) keep--;
    thread.liveMatched = live.matched();
  }
  const added = fresh(thread, entries.slice(0, keep));
  thread.items = [...added.flatMap((each) => each.items), ...thread.items];
  markHistory(thread, added);
  refreshJobs(thread, page.jobs);
  refreshActions(thread, page.actions);
  thread.start = page.messages.length === 0 ? 0 : (page.start ?? 0);
  if (page.messages[0]) {
    thread.oldest = page.messages[0].id;
    thread.oldestAt = page.messages[0].at ?? null;
  }
  thread.loaded += page.messages.length;
  if (page.total !== undefined) thread.total = page.total;
}

// Whether a thread item is what an entry tells, under its history id or its live one.
function shows(item: ThreadItem, entry: HistoryEntry): boolean {
  if (item.kind === 'tools') {
    return item.tools.some((call) => entry.tools?.some((tool) => tool.id === call.id));
  }
  const id = item.kind === 'context' ? item.ref : item.id;
  return id === entry.id || id === entry.ref;
}

// An entry read late goes before the first one after it that the thread shows.
function insert(thread: Thread, item: ThreadItem, after: readonly HistoryEntry[]): void {
  for (const entry of after) {
    const at = thread.items.findIndex((shown) => shows(shown, entry));
    if (at < 0) continue;
    thread.items.splice(at, 0, item);
    return;
  }
  thread.items.push(item);
}

// Entries that land in the transcript after the first history load (agent finished, slash
// command), for a live thread: the rest it already has from the stream.
export function appendHistoryEvents(thread: Thread, page: HistoryPage): void {
  readNextImage(thread, page);
  dropListed(thread, page);
  const seen = new Set(thread.items.map((item) => item.id));
  for (const [index, { entry, items }] of pageEntries(page).entries()) {
    if (entry.kind === undefined || seen.has(entry.id)) continue;
    for (const item of items) insert(thread, item, page.messages.slice(index + 1));
    thread.fromHistory.add(entry.id);
    seen.add(entry.id);
  }
  refreshJobs(thread, page.jobs);
  refreshActions(thread, page.actions);
  received(thread, page);
}

// A followed transcript read again: the entries not shown yet are added, and the calls shown
// take their status.
export function appendHistory(thread: Thread, page: HistoryPage): void {
  readNextImage(thread, page);
  dropListed(thread, page);
  const entries = pageEntries(page);
  for (const call of entries.flatMap((each) => each.items.flatMap(callsOf))) {
    const known = findTool(thread, call.id);
    if (!known) continue;
    known.status = call.status;
    if (call.output !== undefined) known.output = call.output;
  }
  const freshEntries = fresh(thread, entries);
  markHistory(thread, freshEntries);
  for (const { entry, items } of freshEntries) {
    const following = page.messages.slice(page.messages.indexOf(entry) + 1);
    for (const item of items) {
      if (item.kind === 'tools') for (const call of item.tools) mergeTool(thread, call, item.time);
      else if (entry.kind === undefined) thread.items.push(item);
      else insert(thread, item, following);
    }
  }
  refreshJobs(thread, page.jobs);
  refreshActions(thread, page.actions);
  received(thread, page);
}

function callsOf(item: ThreadItem): ToolCall[] {
  return item.kind === 'tools' ? item.tools : [];
}

// What the messages view keeps: the text of each message.
export function visibleItems(thread: Thread): ViewItem[] {
  const items = withOutgoing(thread, withoutReplaced(thread.items, thread.replaced));
  if (thread.mode === 'full') return items;
  return items.filter(
    (item) =>
      item.kind !== 'tools' &&
      (item.kind !== 'event' || thread.receipts[item.id] !== undefined || !!item.received) &&
      (item.kind !== 'message' || item.text !== '' || (item.images?.length ?? 0) > 0),
  );
}

function hasText(item: MessageItem): boolean {
  return item.text !== '' || (item.images?.length ?? 0) > 0;
}

// Each stretch of work between two texts becomes one item: the thoughts, then the calls. A
// message's thinking goes into the stretch just before it. Derived, so a stretch cut by a chunk
// edge joins up once the older chunk is there.
export function workItems(items: ThreadItem[]): ViewItem[] {
  const view: ViewItem[] = [];
  let run: WorkItem | null = null;
  const said = new Set<string>();
  const open = (id: string): WorkItem => {
    if (!run) {
      run = { kind: 'work', id: `work-${id}`, thoughts: [], refs: [], tools: [] };
      view.push(run);
    }
    return run;
  };
  const timed = (work: WorkItem, time: string | undefined): void => {
    if (time && !(work.time && work.time > time)) work.time = time;
  };
  const think = (message: MessageItem): void => {
    if (!message.reasoning) return;
    const work = open(message.id);
    const ref = message.ref ?? message.id;
    work.thoughts.push(message.reasoning);
    timed(work, message.time ?? message.at);
    // Thinking after its message's own text is another line.
    work.refs.push(said.has(ref) ? `${ref}+` : ref);
  };
  for (const item of items) {
    if (item.kind === 'tools') {
      const work = open(item.id);
      work.tools.push(...item.tools);
      timed(work, item.time);
    } else if (item.kind === 'message' && item.role === 'assistant' && !hasText(item)) {
      think(item);
    } else {
      if (item.kind === 'message' && item.role === 'assistant') {
        think(item);
        said.add(item.ref ?? item.id);
      }
      run = null;
      view.push(item);
    }
  }
  return view;
}

const sameList = (a: readonly unknown[], b: readonly unknown[]) =>
  a.length === b.length && a.every((each, index) => each === b[index]);

// Rows that did not change keep their object, and so does a list where none did: what draws them
// is left alone.
export function keepRows(rows: ViewItem[], before: ViewItem[] | undefined): ViewItem[] {
  if (!before) return rows;
  const works = new Map(before.flatMap((row) => (row.kind === 'work' ? [[row.id, row]] : [])));
  const kept = rows.map((row) => {
    if (row.kind !== 'work') return row;
    const old = works.get(row.id);
    return old &&
      old.time === row.time &&
      sameList(old.thoughts, row.thoughts) &&
      sameList(old.refs, row.refs) &&
      sameList(old.tools, row.tools)
      ? old
      : row;
  });
  return sameList(kept, before) ? before : kept;
}

export function runningCalls(thread: Thread): ToolCall[] {
  return latestCalls(thread).filter((call) => call.status === 'started' && !call.cut);
}

// "Thought 8s": the time of every thought summed, or just "Thought" when none was timed.
export function thoughtLabel(thoughts: Reasoning[]): string {
  const timed = thoughts.filter((thought) => thought.durationMs !== null);
  if (timed.length === 0) return 'Thought';
  const seconds = Math.round(timed.reduce((sum, thought) => sum + thought.durationMs!, 0) / 1000);
  return seconds < 1 ? 'Thought for <1s' : `Thought for ${duration(seconds)}`;
}

export function duration(seconds: number): string {
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}
