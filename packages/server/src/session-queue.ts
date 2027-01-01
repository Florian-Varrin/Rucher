import {
  type Carnet,
  COMPACT_LABEL,
  launchRequestOf,
  type MainContextDelivery,
  wakeLabel,
  wakeNotice,
  type QueuedMessage as Row,
  type QueuedMessageKind,
} from '@rucher/core';
import { type QueuedMessage, type RunnerInput, slashName } from '@rucher/protocol';
import { imageCount, shownText } from './outbox.ts';
import type { Emit } from './runner-events.ts';

/** What the server keeps in memory about a session's queue while its runner lives. */
export interface QueueState {
  // A Stop or a failed turn: the queue waits for the supervisor's next message.
  held: boolean;
  // The message that released the queue: it stays ahead of those taken back afterwards.
  released?: string | undefined;
  // The message being sent at once, until it is read.
  now?: string | undefined;
  // Its turn is still to be cut, once the one the harness holds is read.
  owed?: boolean | undefined;
  // The context sent with an unread message, given back when the message is never read.
  contexts: Map<string, MainContextDelivery>;
}

export function queueState(): QueueState {
  return { held: false, contexts: new Map() };
}

export function rowInput({ id, text, images }: Row): RunnerInput {
  return { id, text, ...(images ? { images } : {}) };
}

// What woke the session waits for the supervisor's own messages to go first.
const wakeLast = (rows: Row[]) =>
  rows.toSorted((a, b) => Number(a.kind === 'wake') - Number(b.kind === 'wake'));

function view({ id, kind, text, images, label, state, createdAt }: Row): QueuedMessage {
  const notice = kind === 'wake' ? wakeNotice(text) : undefined;
  const shown =
    kind === 'wake'
      ? (wakeLabel(text) ?? (notice && `${notice.title}: ${notice.what}`))
      : kind === 'server'
        ? label
        : null;
  return {
    messageId: id,
    text: shownText({ text, ...(images ? { images } : {}) }),
    ...imageCount({ images }),
    at: createdAt,
    state: state === 'forced' ? 'forced' : 'queued',
    ...(shown ? { label: shown } : {}),
  };
}

/** The messages a session has not read, kept in Carnet, and how clients hear of them. */
export class SessionQueue {
  // Rows that opened a turn, until the model is said to have read them. True: clients show them.
  private readonly openers = new Map<string, boolean>();

  constructor(
    private readonly emit: Emit,
    private readonly unsent: (session: string, messageId: string) => void,
    private readonly sending: (
      carnet: Carnet,
      row: Row,
      behind: boolean,
    ) => Pick<QueuedMessage, 'timing' | 'notice'>,
  ) {}

  views(carnet: Carnet, session: string): QueuedMessage[] {
    return wakeLast(carnet.queue.list(session))
      .filter((row) => this.openers.get(row.id) !== false)
      .map((row) => this.view(carnet, row));
  }

  /** The rows slipped into a turn and not read. */
  forced(carnet: Carnet, session: string): Row[] {
    return this.unread(carnet, session).filter((row) => !this.openers.has(row.id));
  }

  /** Those, and the ones that opened a turn. */
  unread(carnet: Carnet, session: string): Row[] {
    return carnet.queue.list(session).filter((row) => row.state === 'forced');
  }

  /** A row given to a runner as a turn: it waits, so it outlives the process, until read. */
  hand(carnet: Carnet, id: string, shown: boolean): void {
    carnet.queue.move(id, 'forced');
    this.openers.set(id, shown);
  }

  /** Whether the opener is shown; undefined for any other message. */
  opener(id: string): boolean | undefined {
    return this.openers.get(id);
  }

  /** It opens no turn any more: read, or waiting again. */
  unhand(id: string): void {
    this.openers.delete(id);
  }

  /** The row of this session, while it waits. */
  waiting(carnet: Carnet, session: string, id: string): Row | undefined {
    const row = carnet.queue.get(id);
    return row?.session === session && (row.state === 'queued' || row.state === 'forced')
      ? row
      : undefined;
  }

  add(
    carnet: Carnet,
    session: string,
    input: RunnerInput,
    kind: QueuedMessageKind,
    label?: string,
  ): Row {
    return carnet.queue.enqueue(session, {
      id: input.id,
      kind,
      text: input.text,
      images: input.images,
      label,
    });
  }

  announce(carnet: Carnet, id: string): void {
    const row = carnet.queue.get(id);
    if (!row) return;
    this.emitQueued(carnet, row);
    if (row.kind !== 'wake') this.announceWakes(carnet, row.session);
  }

  private emitQueued(carnet: Carnet, row: Row): void {
    this.emit('chat.queued', { session: row.session, ...this.view(carnet, row) });
  }

  // What a wake says of its turn follows the messages ahead of it.
  private announceWakes(carnet: Carnet, session: string): void {
    for (const row of carnet.queue.list(session)) {
      if (row.kind === 'wake' && this.openers.get(row.id) !== false) this.emitQueued(carnet, row);
    }
  }

  // What can be chosen for a message follows what the session does.
  announceAll(carnet: Carnet, session: string, except?: string): void {
    for (const row of carnet.queue.list(session)) {
      if (row.id !== except && this.openers.get(row.id) !== false) this.emitQueued(carnet, row);
    }
  }

  private behind(carnet: Carnet, row: Row): boolean {
    const waiting = wakeLast(carnet.queue.list(row.session)).filter(
      (each) => each.state === 'queued' && this.openers.get(each.id) !== false,
    );
    return waiting.findIndex((each) => each.id === row.id) > 0;
  }

  private view(carnet: Carnet, row: Row): QueuedMessage {
    const shown = view(row);
    return {
      ...shown,
      ...(this.openers.has(row.id) ? { state: 'queued' as const } : {}),
      ...this.sending(carnet, row, this.behind(carnet, row)),
    };
  }

  /**
   * The message as it enters the conversation; a launch request as its one line, a command of the
   * server's as the history shows it.
   */
  show(session: string, input: RunnerInput, label?: string, before?: string): void {
    const launch = label !== undefined && launchRequestOf(input.text) !== undefined;
    const wake = wakeLabel(input.text);
    const compaction = label === COMPACT_LABEL;
    const event =
      compaction ||
      launch ||
      wake !== undefined ||
      (label !== undefined && slashName(input.text) !== null);
    this.emit('chat.message', {
      session,
      messageId: input.id!,
      role: 'user',
      text: wake ?? (compaction ? COMPACT_LABEL : launch ? label : shownText(input)),
      ...imageCount(input),
      ...(event ? { kind: 'event' as const } : {}),
      ...(before ? { before } : {}),
    });
  }

  /**
   * False when the message no longer waited. `kept`: an opener enters the conversation as it is
   * handed over, and its row stays, hidden, until the model has read it.
   */
  read(
    carnet: Carnet,
    session: string,
    id: string,
    { kept = false, before }: { kept?: boolean; before?: string | undefined } = {},
  ): boolean {
    const row = this.waiting(carnet, session, id);
    if (!row) return false;
    const shown = this.openers.get(id) === false;
    if (kept) this.openers.set(id, false);
    else if (!carnet.queue.move(id, 'read')) return false;
    else this.openers.delete(id);
    if (shown) return true;
    this.show(session, rowInput(row), row.label ?? undefined, before);
    this.announceWakes(carnet, session);
    return true;
  }

  withdrawn(session: string, row: Row, reason: 'withdrawn' | 'failed'): void {
    this.unsent(session, row.id);
    this.emit('chat.withdrawn', {
      session,
      messageId: row.id,
      text: view(row).text,
      reason,
    });
  }

  /** Takes a waiting message out; a launch request takes its proposal with it. */
  remove(carnet: Carnet, row: Row, reason: 'withdrawn' | 'failed'): boolean {
    if (!carnet.queue.move(row.id, reason)) return false;
    this.withdrawn(row.session, row, reason);
    this.announceWakes(carnet, row.session);
    const proposal = row.kind === 'server' ? launchRequestOf(row.text) : undefined;
    if (carnet.launchProposals.open(row.session).some((open) => open.id === proposal)) {
      carnet.launchProposals.dismiss(row.session, proposal!);
    }
    return true;
  }

  /** True when it was a launch request whose proposal is gone, and is now dropped. */
  dropStale(carnet: Carnet, row: Row): boolean {
    const proposal = row.kind === 'server' ? launchRequestOf(row.text) : undefined;
    const open = carnet.launchProposals.open(row.session);
    if (proposal === undefined || open.some((each) => each.id === proposal)) return false;
    this.remove(carnet, row, 'withdrawn');
    return true;
  }

  /** The next message to send; a stale launch request is dropped. */
  head(carnet: Carnet, session: string): Row | undefined {
    for (const row of wakeLast(carnet.queue.list(session))) {
      if (row.state === 'queued' && !this.dropStale(carnet, row)) return row;
    }
    return undefined;
  }

  restoreContext(carnet: Carnet, session: string, state: QueueState, id: string): void {
    const context = state.contexts.get(id);
    if (!context) return;
    state.contexts.delete(id);
    carnet.mainContext.restore(session, context.ids);
  }
}
