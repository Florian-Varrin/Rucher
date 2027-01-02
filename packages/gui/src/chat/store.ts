import { reactive, toRaw } from 'vue';
import {
  type ChatImage,
  type ChatTarget,
  type Client,
  ERROR_CODES,
  type MethodParams,
  type MethodResult,
  ProtocolError,
  isTimeout,
  invalidResultMethod,
  renumberImages,
  shownMessage,
  type SendMoment,
} from '@rucher/protocol';
import { type Early, type Effect, LOST } from '../desk/early.ts';
import type { Target } from '../desk/store.ts';
import {
  createDrafts,
  type DraftContent,
  type Drafts,
  type DraftStore,
  type Flight,
} from './drafts.ts';
import { byteSize } from './images.ts';
import { numbersOf } from './marks.ts';
import { routeInput } from './route.ts';
import { createSeen, localSeenStore, type Seen } from './seen.ts';
import {
  addContext,
  addNotice,
  addUserMessage,
  appendHistory,
  appendHistoryEvents,
  applyEvent,
  applyActions,
  applyJob,
  applyReply,
  type ChatEvent,
  cutCalls,
  dropOutgoing,
  endTurn,
  forgetLive,
  loadHistory,
  newThread,
  orderQueue,
  prependHistory,
  removeItem,
  resetThread,
  restartThread,
  showSent,
  type StreamMode,
  type Thread,
  unmarked,
  answeredPermission,
  askedPermission,
} from './thread.ts';
import { createUnsent, type Field, keepAsDrafts, type Unsent } from './unsent.ts';

// The newest entries a thread opens with: the earlier ones come as the reader scrolls up.
export const HISTORY_CHUNK = 100;
export const FOLLOW_MS = 5000;
const COMMANDS_WAIT_MS = 300;
const SENDING: Effect = { type: 'works', text: 'Sending…' };
export const CHECK_WAIT_MS = 60_000;
// A runner that starts records its message some time after it took it.
export const CHECK_READS = 4;
export const CHECK_RETRY_MS = 1000;
// Pieces wait for the next frame, or this long when none comes.
export const HELD_MS = 100;

type Delta = Extract<ChatEvent, { type: 'delta' }>;

// A discussion thread is the chat of the agent about one item, apart from its own conversation.
export interface ThreadTarget extends Target {
  thread?: number | undefined;
}

export interface Recipients {
  // The agents a runner works for now: `@all` reaches them with the main.
  working: readonly string[];
  // Whether a turn runs there, so that the message shows in its queue.
  busy?: ((agent: string | null) => boolean) | undefined;
}

export interface Submission {
  agents: readonly string[];
  workspace: string | null;
  working: readonly string[];
  busy?: Recipients['busy'];
  images: ChatImage[];
  // A session to attach before the message goes: it throws when it cannot be, and nothing is sent.
  attach?: (() => Promise<void>) | undefined;
  // The message goes to the main whole, whatever it starts with.
  mainOnly?: boolean | undefined;
  mode?: SendMode | undefined;
  beforeSend(): void;
}

// steer: into the running turn rather than after it.
export type SendMode = 'queue' | 'steer';
export type Withdrawal = 'taken' | 'kept' | 'unanswered';

// A message whose send was cut. checking: whether the server has it is being read; missing: it
// shows no trace of it; unknown: nothing tells.
export interface Check {
  key: string;
  text: string;
  state: 'checking' | 'missing' | 'unknown';
}

export type HarnessCommands = MethodResult<'chat.commands'>['commands'];

export type SubmitResult = 'empty' | 'sent' | 'failed' | 'refused';

export interface Chat {
  // By threadKey: the main's under its session id.
  threads: Record<string, Thread>;
  // Messages set aside to send later, by thread key.
  drafts: Drafts;
  // What is being written, one per conversation: `field` is the shown one.
  field: Field;
  unsent: Unsent;
  // Saves what is written and not sent, before the app restarts.
  saveUnsent(): Promise<boolean>;
  // By message id; one not found stays until the next send from its conversation.
  checks: Record<string, Check>;
  // One still being checked stays.
  dismissCheck(id: string): void;
  // Sets a message that did not go among the drafts of its conversation, and says so there.
  keepUnsent(target: ThreadTarget, content: DraftContent): Promise<void>;
  // A preset line refused away from the field: back in it when empty, else among the drafts.
  unlaunched(target: ThreadTarget, line: string, why: string): Promise<void>;
  // What the human has seen of each thread, by thread key.
  seen: Seen;
  attach: (client: Client) => void;
  thread(target: ThreadTarget): Thread;
  open(target: ThreadTarget): Promise<void>;
  // The thread read over the one in view: both are read again after a lost connection.
  over(target: ThreadTarget | null): void;
  // A read-only transcript has no live stream: it is read again while shown. null stops.
  follow(target: ThreadTarget | null): void;
  // The chunk of history before the oldest entry shown, `limit` entries; one at a time.
  // `beforeApply` runs right before the chunk goes in, for what must be measured at that moment.
  loadOlder(target: ThreadTarget, limit: number, beforeApply?: () => void): Promise<void>;
  // From the open thread, to wherever the target sends it.
  send(
    from: ThreadTarget,
    target: ChatTarget,
    text: string,
    recipients: Recipients,
    images?: ChatImage[],
    mode?: SendMode,
  ): Promise<boolean>;
  // What the human typed in a thread, as a message.
  // 'empty': nothing to send; 'refused': the session could not be attached. `beforeSend` runs
  // once the input is known to go out, to clear what it came from.
  submit(from: ThreadTarget, input: string, submission: Submission): Promise<SubmitResult>;
  // Rewrites a queued message of the session; 'gone' once it no longer waits. Undefined images
  // keep the message's own.
  edit(
    target: ThreadTarget,
    id: string,
    text: string,
    images?: ChatImage[],
  ): Promise<'saved' | 'gone' | 'failed'>;
  // Puts a queued message of the session, the first one without an id, into the running turn;
  // one already there interrupts it.
  force(target: ThreadTarget, id?: string): Promise<void>;
  // Chooses when a queued message of the session is sent; the server's sentence when it refuses.
  moment(target: ThreadTarget, id: string, moment: SendMoment): Promise<string | undefined>;
  // Takes back a message the model has not read; one it is about to read stays.
  // unanswered: the server may or may not have carried it out.
  withdraw(target: ThreadTarget, id: string): Promise<Withdrawal>;
  interrupt(target: ThreadTarget): Promise<void>;
  // running: the harness takes it after what runs, so nothing says it is asked meanwhile.
  compact(target: ThreadTarget, focus?: string, running?: boolean): Promise<void>;
  // The harness's own commands for a message of this thread, as last read; `again` reads them.
  commands(target: ThreadTarget, again: boolean): Promise<HarnessCommands>;
  setMode(target: ThreadTarget, mode: StreamMode): void;
}

export function threadKey(target: ThreadTarget): string {
  const base = target.agent === null ? target.session : `${target.session}/${target.agent}`;
  return target.thread === undefined ? base : `${base}#${target.thread}`;
}

// What leads a message typed in `from` to `target`, when the thread alone would not.
function mentionOf(from: ThreadTarget, target: ChatTarget): string | undefined {
  if (target.to === 'all') return '@all';
  return target.to === 'agent' && target.name !== from.agent ? `@${target.name}` : undefined;
}

const addressed = (mention: string | undefined, text: string) =>
  mention ? `${mention} ${text}`.trimEnd() : text;

// One refusal among several recipients does not say the others went without.
const refusedAs = (reach: readonly ThreadTarget[]) => (reach.length > 1 ? 'unknown' : 'missing');

function chatTarget(target: ThreadTarget): ChatTarget {
  if (target.thread !== undefined) return { to: 'thread', id: target.thread };
  return target.agent === null ? { to: 'main' } : { to: 'agent', name: target.agent };
}

// The server may number the images otherwise than the field did.
const unnumbered = (text: string) => text.replace(/\[Image #\d+\]/g, '[Image]');

// The thread of each runner, the main's and every agent's, fed by the chat events as they come.
export function createChat(
  seen: Seen = createSeen(localSeenStore(globalThis.localStorage)),
  store?: DraftStore,
): Chat {
  const threads = reactive<Record<string, Thread>>({});
  const drafts = createDrafts(store);
  const unsent = createUnsent();
  // Ids of the messages whose chat.send has not answered: its failure is the sender's to handle.
  const pending = new Set<string>();
  // Ids this client sent: the only refused messages it keeps.
  const sentIds = new Set<string>();
  const traces: { session: string; agent: string; text: string; id: string }[] = [];
  const checks = reactive<Record<string, Check>>({});
  // Ids of the pending messages the server told of on this connection.
  const arrived = new Set<string>();
  // Ids of the pending messages the server gave up on.
  const failures = new Set<string>();
  const attachWaiters = new Set<() => void>();
  let client: Client | undefined;
  let counter = 0;
  let shown: ThreadTarget | null = null;
  let above: ThreadTarget | null = null;
  let followed: ThreadTarget | null = null;
  let followTimer: ReturnType<typeof setInterval> | undefined;
  // By threadKey: the history pull in flight, and whether another was asked meanwhile.
  const pulls = new Map<string, { again: boolean }>();
  // By threadKey: the harness commands last read, and the read in flight.
  const commandLists = new Map<string, { known: HarnessCommands; reading: Promise<void> | null }>();
  // By threadKey: the older load in flight.
  const olders = new Map<string, symbol>();
  // By message id: what the human wrote with images, which the server does not send back.
  const pictured = new Map<string, { text: string; images: ChatImage[] }>();
  // By message id: the line a thread keeps of a message sent to another.
  const pictureTraces = new Map<string, { from: ThreadTarget; id: string; to: string }>();

  // By threadKey: the pieces received and not applied yet.
  const held = new Map<string, Delta[]>();
  let scheduled: { frame: number; timer: ReturnType<typeof setTimeout> } | undefined;

  // Whatever else changes a thread applies its pieces first, so that nothing passes them.
  function settle(key: string): void {
    const events = held.get(key);
    if (!events) return;
    held.delete(key);
    for (const event of events) applyEvent(threads[key]!, event);
  }

  function settleAll(): void {
    if (scheduled) {
      cancelAnimationFrame(scheduled.frame);
      clearTimeout(scheduled.timer);
      scheduled = undefined;
    }
    for (const key of held.keys()) settle(key);
  }

  function hold(key: string, event: Delta): void {
    const events = held.get(key) ?? [];
    held.set(key, events);
    const last = events.at(-1);
    if (last?.messageId === event.messageId) last.text += event.text;
    else events.push({ ...event });
    scheduled ??= {
      frame: requestAnimationFrame(settleAll),
      timer: setTimeout(settleAll, HELD_MS),
    };
  }

  // A hidden window gets no frame.
  const framed = () =>
    typeof requestAnimationFrame === 'function' && document.visibilityState === 'visible';

  // What the reader leaves behind, and finds again, is what had arrived.
  globalThis.window?.addEventListener('blur', settleAll);
  globalThis.window?.addEventListener('focus', settleAll);
  globalThis.document?.addEventListener('visibilitychange', settleAll);

  function thread(target: ThreadTarget): Thread {
    const key = threadKey(target);
    threads[key] ??= newThread('full');
    settle(key);
    return threads[key]!;
  }

  function feed(
    session: string,
    agent: string | undefined,
    event: ChatEvent,
    discussion?: number,
  ): void {
    const target = { session, agent: agent ?? null, thread: discussion };
    if (event.type === 'delta' && framed()) {
      const key = threadKey(target);
      threads[key] ??= newThread('full');
      hold(key, event);
      return;
    }
    const shown = thread(target);
    const at = new Date().toISOString();
    // A message can go ahead of those already waiting, which its event does not say.
    const moved =
      event.type === 'queued' &&
      agent === undefined &&
      discussion === undefined &&
      shown.queued.some((each) => each.id !== event.messageId);
    applyEvent(shown, event, at);
    if (moved) reorder(target);
    if (event.type === 'withdrawn' && event.reason === 'failed') {
      const { messageId, text } = event;
      if (pending.has(messageId)) failures.add(messageId);
      else refused(target, messageId, text);
    }
    if (event.type !== 'message' && event.type !== 'queued') return;
    if (pending.has(event.messageId)) arrived.add(event.messageId);
    if (
      event.type === 'message' &&
      ((event.kind === undefined && event.role === 'assistant') ||
        event.kind === 'event' ||
        event.kind === 'agent')
    ) {
      seen.arrived(threadKey(target), at);
    }
    let sent = pictured.get(event.messageId);
    const first = event.firstImage;
    // The server numbered its images otherwise than the field did.
    if (sent && first !== undefined && first !== numbersOf(sent.images)[0]) {
      sent = renumberImages(sent.text, sent.images, first);
      pictured.set(event.messageId, sent);
      const trace = pictureTraces.get(event.messageId);
      if (trace) {
        const line = `${trace.to} ${sent.text}`.trimEnd();
        showSent(thread(trace.from), trace.id, line, sent.images);
      }
    }
    // Rewritten elsewhere: the server's text stands.
    if (sent && shownMessage(sent.text, numbersOf(sent.images)) !== event.text) {
      pictured.delete(event.messageId);
      sent = undefined;
    }
    if (sent) showSent(shown, event.messageId, sent.text, sent.images);
  }

  // Whether the draft was saved.
  async function keepUnsent(target: ThreadTarget, content: DraftContent): Promise<boolean> {
    const result = await drafts.putBack(threadKey(target), content);
    const where = result === 'saved' ? 'kept in the drafts' : 'and it could not be kept as a draft';
    const doubtful = Object.values(checks).some(
      (each) =>
        each.state === 'unknown' &&
        each.key === threadKey(target) &&
        content.text.trim().endsWith(each.text),
    );
    const what = doubtful ? 'Maybe not sent' : 'Not sent';
    addNotice(thread(target), `unsent-${++counter}`, `${what}, ${where}: ${content.text}`);
    return result === 'saved';
  }

  async function unlaunched(target: ThreadTarget, line: string, why: string): Promise<void> {
    const held = unsent.of(threadKey(target));
    let where = '';
    if (held && !held.text && held.images.length === 0) held.text = line;
    else {
      const result = await drafts.putBack(threadKey(target), { text: line, images: [], first: 1 });
      where = result === 'saved' ? ` Kept in the drafts: ${line}` : ` Not kept: ${line}`;
    }
    addNotice(thread(target), `unsent-${++counter}`, `${why}${where}`);
  }

  // A refused message has no request left to fail. Its sender keeps it; another client only tells,
  // so it is not sent twice.
  function refused(target: ThreadTarget, id: string, text: string): void {
    if (!sentIds.has(id)) {
      addNotice(thread(target), `unsent-${++counter}`, `Not sent: ${unmarked(text)}`);
      return;
    }
    const sent = pictured.get(id);
    void keepUnsent(target, draftOf(sent?.text ?? unmarked(text), sent?.images));
  }

  function draftOf(text: string, images: ChatImage[] = []): DraftContent {
    return {
      text,
      ...(images.length > 0 ? { first: numbersOf(images)[0]! } : {}),
      images: images.map((image) => ({
        ...image,
        id: crypto.randomUUID(),
        bytes: byteSize(image.data),
      })),
    };
  }

  // Lays `early` over a message; the returned function takes it off unless another took its place.
  function overlay(on: Thread, id: string, early: Early): () => void {
    on.early[id] = early;
    return () => {
      if (toRaw(on.early[id]) === early) delete on.early[id];
    };
  }

  // Changes what is said of a message still on its way; undefined once the server has it.
  function mark(on: Thread, id: string, early: Early | undefined): void {
    if (on.early[id]?.effect?.type !== 'works') return;
    if (early) on.early[id] = early;
    else delete on.early[id];
  }

  // Messages still on their way when the app was last closed or reloaded.
  async function recover(): Promise<void> {
    for (const flight of await drafts.flights()) void settleFlight(flight);
  }

  async function settleFlight({ id, from, reach, text, mention, images }: Flight): Promise<void> {
    pending.add(id);
    try {
      const shown = shownMessage(text, numbersOf(images));
      const found = await delivery(undefined, id, shown, reach);
      // Another window may have settled it meanwhile.
      if (!(await drafts.flights()).some((each) => each.id === id)) return;
      const state = failures.has(id) ? refusedAs(reach) : found;
      if (state === 'sent') {
        // A later refusal is of a message of this client.
        sentIds.add(id);
        if (images.length > 0) pictured.set(id, { text, images });
      } else {
        if (state === 'unknown') checks[id] = { key: threadKey(from), text, state };
        if (!(await keepUnsent(from, draftOf(addressed(mention, text), images)))) return;
      }
      await drafts.land(id);
    } finally {
      pending.delete(id);
      arrived.delete(id);
      failures.delete(id);
    }
  }

  const reordering = new Set<string>();

  // Only the history lists the queue in its order.
  function reorder(target: ThreadTarget): void {
    const key = threadKey(target);
    if (reordering.has(key)) return;
    reordering.add(key);
    queueMicrotask(() => {
      reordering.delete(key);
      const used = client;
      if (!used) return;
      load(used, target, { limit: 1 }).then(
        ({ queued }) => {
          if (queued) {
            orderQueue(
              thread(target),
              queued.map((each) => each.messageId),
            );
          }
        },
        // The rows stay in the order they came.
        () => undefined,
      );
    });
  }

  // Says on the row that it was not removed, once the queue read again still holds it.
  async function checkWithdrawal(
    cut: Client | undefined,
    target: ThreadTarget,
    id: string,
    checking: Early,
  ): Promise<void> {
    const on = thread(target);
    const used = await nextClient(cut, Date.now() + CHECK_WAIT_MS);
    const page = used && (await load(used, target, { limit: 1 }).catch(() => undefined));
    if (toRaw(on.early[id]) !== checking) return;
    if (page?.queued?.some((each) => each.messageId === id)) {
      on.early[id] = { refused: LOST.withdraw };
    } else delete on.early[id];
  }

  function failed(target: ThreadTarget, error: unknown): void {
    addNotice(thread(target), `notice-${++counter}`, (error as Error).message);
  }

  function reached(from: ThreadTarget, target: ChatTarget, recipients: Recipients): ThreadTarget[] {
    const main = { session: from.session, agent: null };
    switch (target.to) {
      case 'main':
        return [main];
      case 'agent':
        return [{ session: from.session, agent: target.name }];
      case 'all':
        return [main, ...recipients.working.map((agent) => ({ session: from.session, agent }))];
      case 'thread':
        return [from];
    }
  }

  async function load(
    used: Client,
    target: ThreadTarget,
    query: Pick<MethodParams<'chat.history'>, 'limit' | 'before' | 'after'>,
  ): Promise<MethodResult<'chat.history'>> {
    return used.request('chat.history', {
      session: target.session,
      ...(target.thread !== undefined
        ? { thread: target.thread }
        : target.agent === null
          ? {}
          : { agent: target.agent }),
      ...query,
    });
  }

  function nextClient(lost: Client | undefined, deadline: number): Promise<Client | undefined> {
    if (client && client !== lost) return Promise.resolve(client);
    return new Promise((resolve) => {
      const done = (): void => {
        clearTimeout(timer);
        attachWaiters.delete(done);
        resolve(client === lost ? undefined : client);
      };
      const timer = setTimeout(done, Math.max(0, deadline - Date.now()));
      attachWaiters.add(done);
    });
  }

  // Whether the server has a message whose send was cut: only its history and its queue say so.
  async function delivery(
    cut: Client | undefined,
    id: string,
    shownText: string,
    targets: ThreadTarget[],
  ): Promise<'sent' | 'missing' | 'unknown'> {
    const deadline = Date.now() + CHECK_WAIT_MS;
    let lost = cut;
    let reads = 0;
    for (;;) {
      const used = await nextClient(lost, deadline);
      if (!used) return 'unknown';
      const results = await Promise.allSettled(
        targets.map((each) => load(used, each, { limit: HISTORY_CHUNK })),
      );
      const pages = results.flatMap((each) => (each.status === 'fulfilled' ? [each.value] : []));
      const has = ({ messages, queued = [] }: MethodResult<'chat.history'>): boolean =>
        messages.some((each) => each.id === id) || queued.some((each) => each.messageId === id);
      if (arrived.has(id) || pages.some(has)) return 'sent';
      // A closing socket refuses requests before its client counts as closed.
      const refusedBySocket = results.some(
        (each) =>
          each.status === 'rejected' &&
          each.reason instanceof ProtocolError &&
          each.reason.code === ERROR_CODES.SERVER_UNAVAILABLE,
      );
      if (client !== used || used.isClosed || refusedBySocket) {
        if (Date.now() >= deadline) return 'unknown';
        lost = used;
        reads = 0;
        continue;
      }
      if (pages.length < results.length) return 'unknown';
      if (++reads < CHECK_READS) {
        await new Promise((resolve) => setTimeout(resolve, CHECK_RETRY_MS));
        continue;
      }
      // Messages read together are one entry, under the id of the last one.
      const alike = pages.some(({ messages }) =>
        messages.some(
          (each) => each.role === 'user' && unnumbered(each.text).includes(unnumbered(shownText)),
        ),
      );
      return alike ? 'unknown' : 'missing';
    }
  }

  // A turn end, a feed change and the follow timer often ask in the same tick: one request serves
  // them. A followed transcript takes every new entry, a live thread only the events.
  function pull(target: ThreadTarget): void {
    const key = threadKey(target);
    const running = pulls.get(key);
    if (running) {
      running.again = true;
      return;
    }
    const entry = { again: false };
    pulls.set(key, entry);
    queueMicrotask(() => {
      void (async () => {
        try {
          do {
            entry.again = false;
            const current = thread(target);
            const used = client;
            if (!used || current.history !== 'loaded') break;
            const follows = followed !== null && threadKey(followed) === key;
            const after = current.newest;
            let page: MethodResult<'chat.history'>;
            try {
              // A rewritten transcript answers with its newest chunk, as large as a first load.
              page = await load(
                used,
                target,
                after === null ? { limit: HISTORY_CHUNK } : { after, limit: HISTORY_CHUNK },
              );
            } catch (error) {
              if (!follows && client === used && !used.isClosed) failed(target, error);
              break;
            }
            if (current.newest !== after || current.history !== 'loaded') continue;
            settle(key);
            if (page.restarted) restartThread(current, page);
            else if (follows) appendHistory(current, page);
            else appendHistoryEvents(current, page);
          } while (entry.again);
        } finally {
          pulls.delete(key);
        }
      })();
    });
  }

  // What streamed while disconnected is lost: threads read their history again, the shown one now.
  function dropTrace(from: Thread, id: string): void {
    const at = traces.findIndex((each) => each.id === id);
    if (at >= 0) traces.splice(at, 1);
    removeItem(from, id);
    delete from.early[id];
  }

  function resetThreads(): void {
    traces.length = 0;
    settleAll();
    for (const each of Object.values(threads)) {
      endTurn(each);
      forgetLive(each);
      each.queued = [];
      if (each.history === 'loaded') resetThread(each);
    }
  }

  async function chatOpen(target: ThreadTarget): Promise<void> {
    if (!above || threadKey(above) !== threadKey(target)) shown = target;
    const current = thread(target);
    const used = client;
    if (!used || current.history !== 'none') return;
    current.history = 'loading';
    try {
      const page = await load(used, target, { limit: HISTORY_CHUNK });
      settle(threadKey(target));
      loadHistory(current, page);
    } catch (error) {
      current.history = 'none';
      if (client !== used) {
        const kept = [shown, above].some((each) => each && threadKey(each) === threadKey(target));
        if (kept) await chatOpen(target);
      } else failed(target, error);
    }
  }

  const chat: Chat = {
    threads,
    drafts,
    field: unsent.field,
    unsent,
    saveUnsent: () => keepAsDrafts(unsent, drafts),
    checks,
    keepUnsent: async (target, content) => {
      await keepUnsent(target, content);
    },
    unlaunched,
    seen,
    attach: (connected) => {
      const reconnected = client !== undefined;
      client = connected;
      arrived.clear();
      for (const done of attachWaiters) done();
      if (reconnected) resetThreads();
      client.on('changes', ({ changes }) => {
        const target = followed;
        if (target && changes.some((change) => change.session === target.session)) pull(target);
      });
      client.on('chat.delta', (event) =>
        feed(event.session, event.agent, { type: 'delta', ...event }, event.thread),
      );
      client.on('chat.message', (event) =>
        feed(event.session, event.agent, { type: 'message', ...event }, event.thread),
      );
      client.on('chat.queued', (event) =>
        feed(event.session, event.agent, { type: 'queued', ...event }, event.thread),
      );
      client.on('chat.withdrawn', (event) =>
        feed(event.session, event.agent, { type: 'withdrawn', ...event }, event.thread),
      );
      client.on('chat.progress', (event) =>
        feed(event.session, event.agent, { type: 'progress', ...event }, event.thread),
      );
      client.on('chat.reasoning', (event) =>
        feed(event.session, event.agent, { type: 'reasoning', ...event }, event.thread),
      );
      client.on('chat.tool', (event) =>
        feed(event.session, event.agent, { type: 'tool', ...event }, event.thread),
      );
      client.on('permission.requested', (event) => {
        const target = { session: event.session, agent: event.agent ?? null };
        askedPermission(thread(target), event.toolCallId, event.id);
      });
      client.on('permission.resolved', (event) => {
        answeredPermission(
          thread({ session: event.session, agent: event.agent ?? null }),
          event.id,
        );
      });
      client.on('turn.changed', (event) => {
        if (event.turn !== 'working') {
          const target = { session: event.session, agent: event.agent ?? null };
          endTurn(thread(target));
          if (event.turn !== 'waiting') cutCalls(thread(target));
          // An agent's end is pulled once, from agent.status.
          if (!event.agent) pull(target);
        }
      });
      client.on('agent.status', (event) => {
        if (event.activity !== 'working' && event.activity !== 'waiting') {
          const target = { session: event.session, agent: event.agent };
          endTurn(thread(target));
          cutCalls(thread(target));
          pull(target);
          pull({ session: event.session, agent: null });
        }
      });
      client.on('chat.compacting', (event) => {
        thread({ session: event.session, agent: event.agent ?? null }).compactAsked = false;
      });
      client.on('reply.changed', ({ session, line }) => {
        // The reply line of a message to an agent stands for the trace left of it.
        const main = thread({ session, agent: null });
        const shown = main.items.some((item) => item.kind === 'reply' && item.id === line.id);
        const left = traces.find(
          (each) =>
            each.session === session &&
            each.agent === line.to.name &&
            unnumbered(each.text) === unnumbered(line.sent ?? ''),
        );
        if (left && !shown) dropTrace(main, left.id);
        applyReply(main, line);
      });
      client.on('job.changed', ({ session, line }) => {
        applyJob(thread({ session, agent: null }), line);
      });
      client.on('actions.changed', ({ session, lines }) => {
        applyActions(thread({ session, agent: null }), lines);
        for (const agent of new Set(lines.flatMap((line) => line.lead ?? []))) {
          applyActions(
            thread({ session, agent }),
            lines.filter((line) => line.lead === agent),
          );
        }
      });
      client.on('line.received', ({ session, lines }) => {
        const { receipts } = thread({ session, agent: null });
        for (const { id, at, text } of lines) receipts[id] = { at, text };
      });
      client.on('main.context', (event) => {
        addContext(
          thread({ session: event.session, agent: null }),
          `context-${++counter}`,
          event.lines,
          event.via,
          event.messageId ?? event.at,
          event.at,
        );
      });
      if (!reconnected) void recover().catch(() => undefined);
      else for (const each of [shown, above]) if (each) void chatOpen(each);
    },
    thread,
    open: chatOpen,
    over(target) {
      above = target;
    },
    follow(target) {
      clearInterval(followTimer);
      followTimer = undefined;
      followed = target;
      if (!target) return;
      followTimer = setInterval(() => {
        if (typeof document === 'undefined' || !document.hidden) pull(target);
      }, FOLLOW_MS);
    },
    async loadOlder(target, limit, beforeApply) {
      const current = thread(target);
      const used = client;
      const before = current.oldest;
      if (!used || current.history !== 'loaded' || current.older === 'loading') return;
      if (before === null || !current.start) return;
      const key = threadKey(target);
      const token = Symbol('older');
      olders.set(key, token);
      current.older = 'loading';
      try {
        const page = await load(used, target, { limit, before });
        if (current.history === 'loaded' && current.oldest === before) {
          beforeApply?.();
          settle(key);
          if (page.restarted) restartThread(current, page);
          else prependHistory(current, page);
        }
      } catch (error) {
        if (client === used && !used.isClosed) failed(target, error);
      } finally {
        if (olders.get(key) === token) {
          olders.delete(key);
          current.older = 'idle';
        }
      }
    },
    dismissCheck(id) {
      if (checks[id]?.state !== 'checking') delete checks[id];
    },
    async send(from, target, text, recipients, images = [], mode = 'queue') {
      const used = client;
      if (!used) return true;
      const key = threadKey(from);
      for (const [id, check] of Object.entries(checks)) {
        if (check.key === key && check.state !== 'checking') delete checks[id];
      }
      const reach = reached(from, target, recipients);
      const messageId = crypto.randomUUID();
      if (images.length > 0) pictured.set(messageId, { text, images });
      // The conversations it goes to show it once the server says so; this one keeps a trace.
      let trace: string | undefined;
      if (!reach.some((each) => threadKey(each) === threadKey(from))) {
        const to = `@${target.to === 'agent' ? target.name : target.to}`;
        const shown = `${to} ${text}`.trimEnd();
        trace = `sent-${++counter}`;
        if (images.length > 0) pictureTraces.set(messageId, { from, id: trace, to });
        addUserMessage(thread(from), trace, shown, images);
        thread(from).early[trace] = { effect: SENDING };
        if (target.to === 'agent' && !from.agent) {
          const sent = text || '[image]';
          traces.push({ session: from.session, agent: target.name, text: sent, id: trace });
        }
      }
      pending.add(messageId);
      sentIds.add(messageId);
      const reachable = !used.isClosed;
      const sending = reach.map((each) => {
        const on = thread(each);
        const queued = recipients.busy?.(each.agent) ?? false;
        on.outgoing.push({
          id: messageId,
          text,
          ...(images.length > 0 ? { images } : {}),
          state: queued && mode === 'steer' && each.agent === null ? 'forced' : 'queued',
          queued,
          at: new Date().toISOString(),
        });
        on.early[messageId] = { effect: SENDING };
        return on;
      });
      const marks: [Thread, string][] = sending.map((on) => [on, messageId]);
      if (trace) marks.push([thread(from), trace]);
      const say = (early: Early | undefined) => marks.forEach(([on, id]) => mark(on, id, early));
      const mention = mentionOf(from, target);
      const land = drafts.hold({
        id: messageId,
        from,
        reach,
        text,
        ...(mention ? { mention } : {}),
        images,
      });
      // `all` skips agents: only those the server tells of have it.
      const unreached = () => {
        if (target.to !== 'all') return;
        for (const on of sending.slice(1)) dropOutgoing(on, messageId);
      };
      try {
        const result = await used.request('chat.send', {
          session: from.session,
          target,
          text,
          messageId,
          ...(images.length > 0 ? { images } : {}),
          ...(mode === 'steer' ? { mode } : {}),
        });
        say(undefined);
        unreached();
        // The server's word on where it waits; for `all`, it is the session's.
        const row = sending[0]?.outgoing.find((each) => each.id === messageId);
        if (row && result?.state) {
          row.queued = result.state !== 'sent';
          row.state = result.state === 'forced' ? 'forced' : 'queued';
        }
      } catch (error) {
        const cut = reachable && used.isClosed;
        if (cut) {
          say({ effect: SENDING, checking: true });
          checks[messageId] = { key, text, state: 'checking' };
          const found = await delivery(
            used,
            messageId,
            shownMessage(text, numbersOf(images)),
            reach,
          );
          const state = failures.has(messageId) ? refusedAs(reach) : found;
          if (state === 'sent') {
            say(undefined);
            unreached();
            delete checks[messageId];
            return false;
          }
          checks[messageId]!.state = state;
        }
        pictured.delete(messageId);
        for (const on of sending) dropOutgoing(on, messageId);
        if (trace) dropTrace(thread(from), trace);
        if (!cut) failed(from, error);
        return true;
      } finally {
        pending.delete(messageId);
        arrived.delete(messageId);
        failures.delete(messageId);
        void land();
      }
      return false;
    },
    async submit(from, input, submission) {
      const routed = routeInput(input, from.agent, submission.agents);
      if (!routed.text && submission.images.length === 0) return 'empty';
      if (submission.attach) {
        try {
          await submission.attach();
        } catch {
          return 'refused';
        }
      }
      submission.beforeSend();
      const failed = await chat.send(
        from,
        submission.mainOnly ? { to: 'main' } : routed.target,
        submission.mainOnly ? input.trim() : routed.text,
        { working: submission.working, busy: submission.busy },
        submission.images,
        submission.mode,
      );
      return failed ? 'failed' : 'sent';
    },
    async edit(target, id, text, images) {
      const before = pictured.get(id);
      const held = images ?? before?.images;
      // Set before the request: its event may say the server numbered the images otherwise.
      if (held) pictured.set(id, { text, images: held });
      const on = thread(target);
      const value = { text, ...(images ? { images, imageCount: images.length } : {}) };
      const old = on.queued.find((each) => each.id === id)?.text;
      const clear = overlay(on, id, { effect: { type: 'value', value } });
      const restore = () => {
        if (before) pictured.set(id, before);
        else pictured.delete(id);
      };
      try {
        const result = await client?.request('chat.edit', {
          session: target.session,
          messageId: id,
          text,
          ...(images ? { images } : {}),
        });
        if (!result?.edited) {
          clear();
          restore();
          return 'gone';
        }
      } catch (error) {
        clear();
        restore();
        failed(target, error);
        return 'failed';
      }
      // The row's event may come after the answer.
      const row = on.queued.find((each) => each.id === id);
      if (row && row.text === old) Object.assign(row, value);
      clear();
      // The server sends the text back without the images held here.
      const sent = pictured.get(id);
      if (held && sent) showSent(thread(target), id, sent.text, sent.images);
      return 'saved';
    },
    async force(target, id) {
      try {
        await client?.request('chat.force', {
          session: target.session,
          ...(id === undefined ? {} : { messageId: id }),
        });
      } catch (error) {
        failed(target, error);
      }
    },
    async moment(target, id, moment) {
      try {
        const result = await client?.request('chat.moment', {
          session: target.session,
          messageId: id,
          moment,
        });
        return result?.refused;
      } catch (error) {
        failed(target, error);
        return undefined;
      }
    },
    async withdraw(target, id) {
      const used = client;
      const clear = overlay(thread(target), id, { effect: { type: 'leaves' } });
      try {
        const result = await used?.request('chat.withdraw', {
          session: target.session,
          ...(target.agent === null ? {} : { agent: target.agent }),
          messageId: id,
        });
        // A taken one stays hidden until its event removes it.
        if (result?.withdrawn) return 'taken';
        clear();
        return 'kept';
      } catch (error) {
        clear();
        const gone =
          used?.isClosed ||
          (error instanceof ProtocolError && error.code === ERROR_CODES.SERVER_UNAVAILABLE);
        if (used && (gone || isTimeout(error))) {
          const checking: Early = { effect: { type: 'leaves' }, checking: true };
          const on = thread(target);
          on.early[id] = checking;
          void checkWithdrawal(gone ? used : undefined, target, id, checking);
          return 'unanswered';
        }
        failed(target, error);
        return invalidResultMethod(error) !== null ? 'unanswered' : 'kept';
      }
    },
    async interrupt(target) {
      try {
        await client?.request('chat.interrupt', {
          session: target.session,
          target: chatTarget(target),
        });
      } catch (error) {
        failed(target, error);
      }
    },
    async compact(target, focus, running = false) {
      if (!running) thread(target).compactAsked = true;
      try {
        await client?.request('chat.compact', {
          session: target.session,
          target: chatTarget(target),
          ...(focus ? { focus } : {}),
        });
      } catch (error) {
        thread(target).compactAsked = false;
        failed(target, error);
      }
    },
    commands(target, again) {
      const key = threadKey(target);
      const list = commandLists.get(key) ?? { known: [], reading: null };
      commandLists.set(key, list);
      if (again && !list.reading) {
        list.reading = (async () => {
          try {
            const result = await client?.request('chat.commands', {
              session: target.session,
              target: target.agent === null ? { to: 'main' } : { to: 'agent', name: target.agent },
            });
            list.known = result?.commands ?? list.known;
          } catch {
            // An older server has no such method: the popup keeps its own commands.
          }
          list.reading = null;
        })();
      }
      // A slow harness must not hold the popup: its commands join at the next letter.
      let timer: ReturnType<typeof setTimeout>;
      const late = new Promise<void>((resolve) => (timer = setTimeout(resolve, COMMANDS_WAIT_MS)));
      return Promise.race([list.reading, late]).then(() => {
        clearTimeout(timer);
        return list.known;
      });
    },
    setMode(target, mode) {
      thread(target).mode = mode;
    },
  };
  return chat;
}
