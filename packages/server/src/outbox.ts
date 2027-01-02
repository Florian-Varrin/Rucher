import { type QueuedMessage, type RunnerInput, shownMessage } from '@rucher/protocol';
import type { Emit } from './runner-events.ts';

/** The conversation a message goes to: an absent agent is the session's main. */
export interface Conversation {
  session: string;
  agent?: string | undefined;
}

export interface OutboxMessage extends Omit<QueuedMessage, 'state'>, Conversation {
  thread?: number | undefined;
  // A text of the server's own: it counts as unread, and clients hear nothing of it.
  silent?: boolean | undefined;
  // It carries changes of a plan: called once the model has them.
  onRead?: (() => void) | undefined;
}

interface Held extends OutboxMessage {
  // Clients already have it in the conversation: it was sent to an idle runner.
  shown: boolean;
  // Its runner stopped and it is sent again later: it counts for nothing until then.
  away?: boolean | undefined;
}

/** The message as `chat.history` gives it once read. */
export function shownText({ text, images = [] }: RunnerInput): string {
  return shownMessage(
    text,
    images.map((image, at) => image.number ?? at + 1),
  );
}

export function imageCount({ images }: { images?: RunnerInput['images'] | null }) {
  if (!images?.length) return {};
  const first = images[0]!.number;
  return { images: images.length, ...(first === undefined ? {} : { firstImage: first }) };
}

const imagesOf = ({ images, firstImage }: Pick<OutboxMessage, 'images' | 'firstImage'>) => ({
  ...(images === undefined ? {} : { images }),
  ...(firstImage === undefined ? {} : { firstImage }),
});

function source({ session, agent, thread }: OutboxMessage) {
  return {
    session,
    ...(agent === undefined ? {} : { agent }),
    ...(thread === undefined ? {} : { thread }),
  };
}

/**
 * The messages the model has not read yet. One sent to an idle runner opens its next turn,
 * so clients get it at once; one sent during a turn waits, and enters the conversation where the
 * model reads it.
 */
export class Outbox {
  private held: Held[] = [];
  private readonly emit: Emit;
  private readonly unsent: (conversation: Conversation, messageId: string) => void;
  private readonly settled: (
    conversation: Conversation,
    messageId: string,
    unread: boolean,
  ) => void;
  private readonly keeps: (session: string, agent?: string, messageId?: string) => boolean;

  constructor(
    emit: Emit,
    {
      unsent = () => {},
      settled = () => {},
      keeps = () => false,
    }: {
      unsent?: (conversation: Conversation, messageId: string) => void;
      // Read or withdrawn; `unread` when it was to reach the model and did not.
      settled?: (conversation: Conversation, messageId: string, unread: boolean) => void;
      // What the agent holds is sent again later: none of it is told as not read.
      keeps?: (session: string, agent?: string, messageId?: string) => boolean;
    } = {},
  ) {
    this.emit = emit;
    this.unsent = unsent;
    this.settled = settled;
    this.keeps = keeps;
  }

  private of({ session, agent }: Conversation): Held[] {
    return this.held.filter((item) => item.session === session && item.agent === agent);
  }

  // Those a runner holds.
  private here(conversation: Conversation): Held[] {
    return this.of(conversation).filter((item) => !item.away);
  }

  private take(conversation: Conversation, messageId: string): Held | undefined {
    const item = this.of(conversation).find((held) => held.messageId === messageId);
    if (item) this.held = this.held.filter((held) => held !== item);
    return item;
  }

  private show(item: OutboxMessage, before?: string): void {
    if (item.silent) return;
    this.emit('chat.message', {
      ...source(item),
      messageId: item.messageId,
      role: 'user',
      text: item.text,
      ...imagesOf(item),
      ...(before ? { before } : {}),
    });
  }

  private drop(item: Held, reason: 'withdrawn' | 'failed' | 'stopped'): void {
    if (
      reason !== 'withdrawn' &&
      item.agent !== undefined &&
      this.keeps(item.session, item.agent, item.messageId)
    )
      return;
    this.settled(item, item.messageId, reason !== 'withdrawn');
    this.unsent(item, item.messageId);
    if (item.silent) return;
    this.emit('chat.withdrawn', {
      ...source(item),
      messageId: item.messageId,
      text: item.text,
      reason,
    });
  }

  /** Any message its runner has not said it read, one already shown included. */
  unread(conversation: Conversation): boolean {
    return this.here(conversation).length > 0;
  }

  carriesPlan(conversation: Conversation): boolean {
    return this.of(conversation).some((item) => item.onRead !== undefined);
  }

  /** In any conversation. */
  waiting(messageId: string): boolean {
    return this.held.some((item) => item.messageId === messageId && !item.shown);
  }

  queued(conversation: Conversation, thread?: number): QueuedMessage[] {
    return this.of(conversation)
      .filter((item) => !item.shown && !item.silent && item.thread === thread)
      .map(({ messageId, text, at, images, firstImage }) => ({
        messageId,
        text,
        at,
        ...imagesOf({ images, firstImage }),
        state: 'queued' as const,
      }));
  }

  /** What a client wrote and the model has not been shown to read. */
  unreadTexts(conversation: Conversation): string[] {
    return this.of(conversation)
      .filter((item) => !item.silent)
      .map((item) => item.text);
  }

  /** The ids of those its runner holds, in the order they were sent. */
  pending(conversation: Conversation): string[] {
    return this.here(conversation)
      .filter((item) => !item.shown)
      .map((item) => item.messageId);
  }

  /** Whether the runner goes on by itself after this turn, with a message it holds. */
  waits(conversation: Conversation): boolean {
    return this.here(conversation).some((item) => !item.shown);
  }

  has(conversation: Conversation, messageId: string): boolean {
    return this.of(conversation).some((item) => item.messageId === messageId && !item.shown);
  }

  /** Keeps what clients see of it while no runner holds it; the ids of those kept. */
  setAway(conversation: Conversation): string[] {
    const items = this.of(conversation).filter((item) => !item.silent);
    for (const item of items) item.away = true;
    return items.map((item) => item.messageId);
  }

  isAway(conversation: Conversation, messageId: string): boolean {
    return this.of(conversation).some((item) => item.messageId === messageId && item.away);
  }

  /** Nothing is sent again: what was away is stopped with the rest. */
  bringBack(conversation: Conversation): void {
    for (const item of this.of(conversation)) item.away = false;
  }

  add(message: OutboxMessage, waits: boolean): void {
    const before = this.take(message, message.messageId);
    // Clients have it already.
    const shown = before?.shown === true;
    this.held.push({ ...message, shown: shown || !waits });
    if (shown || (before && waits)) return;
    if (!waits) {
      this.show(message);
      return;
    }
    if (message.silent) return;
    const { messageId, text, at } = message;
    this.emit('chat.queued', {
      ...source(message),
      messageId,
      text,
      at,
      ...imagesOf(message),
      state: 'queued',
    });
  }

  /** One of the server's own sent behind a compaction waits, though its runner was idle. */
  holdBack(conversation: Conversation, messageId: string): void {
    const item = this.of(conversation).find((held) => held.messageId === messageId);
    if (item?.silent) item.shown = false;
  }

  /** Dropped without a word: it is sent again. */
  discard(conversation: Conversation, messageId: string): void {
    this.take(conversation, messageId);
  }

  read(conversation: Conversation, messageId: string, before?: string): void {
    const item = this.take(conversation, messageId);
    item?.onRead?.();
    if (!item) return;
    this.settled(item, messageId, false);
    if (!item.shown) this.show(item, before);
  }

  remove(conversation: Conversation, messageId: string, reason: 'withdrawn' | 'failed'): void {
    const item = this.take(conversation, messageId);
    if (item) this.drop(item, reason);
  }

  /** A turn's end settles what was shown, whatever the runner said of it. */
  turnEnded(conversation: Conversation): void {
    const shown = new Set(this.of(conversation).filter((item) => item.shown));
    this.held = this.held.filter((item) => !shown.has(item));
    for (const item of shown) {
      item.onRead?.();
      this.settled(item, item.messageId, false);
    }
  }

  /** Another agent goes on in the same conversation: what was not read is shown under its name. */
  rename(conversation: Conversation, agent: string): void {
    for (const item of this.of(conversation).filter((one) => !one.shown)) {
      this.take(item, item.messageId);
      if (!item.silent) {
        this.emit('chat.withdrawn', {
          ...source(item),
          messageId: item.messageId,
          text: item.text,
          reason: 'withdrawn',
        });
      }
      const { shown: _shown, away, ...message } = item;
      this.add({ ...message, agent }, true);
      if (away) this.setAway({ session: message.session, agent });
    }
  }

  /** Its runner stopped: nothing it held will be read, but what `kept` is sent again. */
  stopped(conversation: Conversation, kept?: ReadonlySet<string>): void {
    const items = new Set(this.here(conversation).filter((item) => !kept?.has(item.messageId)));
    this.held = this.held.filter((item) => !items.has(item));
    // An agent has no queue to keep them in: even one already shown is told as not read.
    for (const item of items) {
      if (!item.shown || item.agent !== undefined) this.drop(item, 'stopped');
    }
  }
}
