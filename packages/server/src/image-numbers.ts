import type { Carnet, Session } from '@rucher/core';
import type { Harness, RunnerInput } from '@rucher/protocol';
import { renumberImages } from '@rucher/protocol';

// A main or an agent, with where its record is.
export interface NumberedConversation {
  key: string;
  ref: string | null;
  cwd: string | null;
  // Whose record it is, when not the numbering's own.
  harness?: Harness | undefined;
  // The session whose queue holds its waiting messages: the main's only.
  queue?: { carnet: Carnet; session: Session['id'] };
}

type Images = NonNullable<RunnerInput['images']>;

const lastOf = (images: Images | null | undefined): number =>
  Math.max(0, ...(images ?? []).map((image) => image.number ?? 0));

/** Numbers each message's images after those of its conversation. */
export class ImageNumbering {
  // By conversation, then message: numbers given, which the record may not hold yet.
  private readonly given = new Map<string, Map<string, number>>();

  constructor(
    private readonly harness: Harness,
    private readonly log: (line: string) => void,
  ) {}

  /** The highest number of the conversation, the message `except` left out. */
  last({ key, ref, cwd, queue, harness }: NumberedConversation, except?: string): number {
    let recorded = 0;
    try {
      const reader = harness ?? this.harness;
      if (ref !== null && cwd !== null) recorded = reader.lastImage?.(ref, cwd) ?? 0;
    } catch (error) {
      this.log(`conversation ${key} images not read: ${(error as Error).message}`);
    }
    const waiting = queue?.carnet.queue.list(queue.session) ?? [];
    return Math.max(
      recorded,
      ...waiting.filter((row) => row.id !== except).map((row) => lastOf(row.images)),
      ...[...(this.given.get(key) ?? [])].flatMap(([id, last]) => (id === except ? [] : [last])),
    );
  }

  /**
   * The message with its images numbered for every conversation it goes to. `previous`: the images
   * it had while waiting, whose numbers it keeps when nothing took those it needs.
   */
  number<T extends RunnerInput & { id: string }>(
    conversations: readonly NumberedConversation[],
    input: T,
    previous?: Images | null,
  ): T {
    if (!input.images?.length) {
      for (const { key } of conversations) this.given.get(key)?.delete(input.id);
      return input;
    }
    const last = Math.max(0, ...conversations.map((each) => this.last(each, input.id)));
    const kept = previous?.[0]?.number;
    const keeps = kept !== undefined && (input.images.length <= previous!.length || last < kept);
    const numbered = renumberImages(input.text, input.images, keeps ? kept : last + 1);
    for (const { key } of conversations) {
      const messages = this.given.get(key) ?? new Map<string, number>();
      this.given.set(key, messages.set(input.id, lastOf(numbered.images)));
    }
    return { ...input, ...numbered };
  }

  /** The message was refused: its numbers are free everywhere. */
  drop(id: string): void {
    for (const messages of this.given.values()) messages.delete(id);
  }

  /** The message will never be read there: its numbers are free again. */
  forget(key: string, id: string): void {
    this.given.get(key)?.delete(id);
  }
}

export const conversationKey = (session: string, agent?: string): string =>
  agent === undefined ? session : `${session}/${agent}`;
