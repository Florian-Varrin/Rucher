import { reactive } from 'vue';
import type { ChatImage } from '@rucher/protocol';
import { byteSize, type PendingImage } from './images.ts';
import type { ThreadTarget } from './store.ts';

export const MAX_DRAFTS = 20;
export const MAX_DRAFT_BYTES = 30 * 1024 * 1024;
const IN_FLIGHT = 'in-flight';

// A message sent and not answered yet.
export interface Flight {
  id: string;
  from: ThreadTarget;
  reach: ThreadTarget[];
  // As the server got it.
  text: string;
  mention?: string;
  images: ChatImage[];
}

export interface DraftContent {
  text: string;
  images: PendingImage[];
  // The number of its first mark, 1 when absent.
  first?: number;
}

export interface Draft extends DraftContent {
  id: number;
}

interface StoredImage {
  id: string;
  mediaType: ChatImage['mediaType'];
  blob: Blob;
  bytes: number;
}

export interface StoredDraft {
  id: number;
  target: string;
  text: string;
  images: StoredImage[];
  first?: number;
  bytes: number;
  flight?: Pick<Flight, 'id' | 'from' | 'reach' | 'mention'>;
}

// Where drafts survive a reload: they are interface state, so they stay in the client.
export interface DraftStore {
  list(target: string): Promise<StoredDraft[]>;
  add(draft: Omit<StoredDraft, 'id'>): Promise<number>;
  remove(id: number): Promise<void>;
}

export function memoryStore(): DraftStore {
  const rows = new Map<number, StoredDraft>();
  // Negative ids, so a draft kept here never takes the id of one kept on disk.
  let last = 0;
  return {
    list: async (target) => [...rows.values()].filter((row) => row.target === target),
    add: async (draft) => {
      rows.set(--last, { ...draft, id: last });
      return last;
    },
    remove: async (id) => {
      rows.delete(id);
    },
  };
}

const DATABASE = 'rucher-drafts';
const TABLE = 'drafts';

function settle<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export function indexedDbStore(factory: IDBFactory): DraftStore {
  let opened: Promise<IDBDatabase> | undefined;
  const database = (): Promise<IDBDatabase> => {
    opened ??= new Promise((resolve, reject) => {
      const request = factory.open(DATABASE, 1);
      request.onupgradeneeded = () => {
        const table = request.result.createObjectStore(TABLE, {
          keyPath: 'id',
          autoIncrement: true,
        });
        table.createIndex('target', 'target');
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    return opened;
  };
  // A write is saved once its transaction completes: a quota abort comes after the request.
  const write = async <T>(act: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> => {
    const transaction = (await database()).transaction(TABLE, 'readwrite');
    const done = new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error);
      transaction.onerror = () => reject(transaction.error);
    });
    done.catch(() => undefined);
    const result = await settle(act(transaction.objectStore(TABLE)));
    await done;
    return result;
  };
  return {
    list: async (target) => {
      const store = (await database()).transaction(TABLE, 'readonly').objectStore(TABLE);
      const rows = await settle<StoredDraft[]>(store.index('target').getAll(target));
      return rows.toSorted((a, b) => a.id - b.id);
    },
    add: async (draft) => Number(await write((store) => store.add(draft))),
    remove: async (id) => {
      await write((store) => store.delete(id));
    },
  };
}

// Memory takes over for good when the disk cannot be read; a failed write is the caller's to show.
export function withFallback(disk: DraftStore, fallback: DraftStore): DraftStore {
  let failed = false;
  return {
    list: async (target) => {
      if (!failed) {
        try {
          return await disk.list(target);
        } catch {
          failed = true;
        }
      }
      return fallback.list(target);
    },
    add: (draft) => (failed ? fallback.add(draft) : disk.add(draft)),
    remove: (id) => (id < 0 || failed ? fallback.remove(id) : disk.remove(id)),
  };
}

function defaultStore(): DraftStore {
  const fallback = memoryStore();
  if (typeof indexedDB === 'undefined') return fallback;
  return withFallback(indexedDbStore(indexedDB), fallback);
}

function toBlob(image: PendingImage): Blob {
  const bytes = Uint8Array.from(atob(image.data), (char) => char.charCodeAt(0));
  return new Blob([bytes], { type: image.mediaType });
}

const CHUNK = 0x8000;

async function toBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (let at = 0; at < bytes.length; at += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(at, at + CHUNK));
  }
  return btoa(binary);
}

function sizeOf(content: DraftContent): number {
  return content.text.length + content.images.reduce((sum, image) => sum + image.bytes, 0);
}

async function decode(stored: StoredDraft): Promise<Draft> {
  return {
    id: stored.id,
    text: stored.text,
    ...(stored.first === undefined ? {} : { first: stored.first }),
    images: await Promise.all(
      stored.images.map(async (image): Promise<PendingImage> => ({
        id: image.id,
        mediaType: image.mediaType,
        data: await toBase64(image.blob),
        bytes: image.bytes,
      })),
    ),
  };
}

// Whether the composer still holds what a draft was saved from, once the save has landed.
export function stillWritten(
  saved: { key: string; text: string; images: readonly string[] },
  now: { key: string | null; text: string; images: readonly string[] },
): boolean {
  return (
    now.key === saved.key &&
    now.text === saved.text &&
    now.images.length === saved.images.length &&
    now.images.every((id, index) => id === saved.images[index])
  );
}

// Whether the field may take back a message that did not go: its conversation, nothing written since.
export function takesBack(key: string, now: { key: string | null; text: string }): boolean {
  return now.key === key && now.text === '';
}

export type PushResult = 'saved' | 'empty' | 'count' | 'size' | 'failed';

export const PUSH_NOTICE: Record<Exclude<PushResult, 'saved' | 'empty'>, string> = {
  count: `At most ${MAX_DRAFTS} drafts per conversation.`,
  size: `Drafts are at most ${MAX_DRAFT_BYTES / 1024 / 1024} MB per conversation.`,
  failed: 'The draft could not be saved.',
};

export const REMOVE_NOTICE = 'The draft could not be removed.';

// First line of a draft, with its images: "fix the cache · 2 images".
export function draftLabel(draft: DraftContent): string {
  const line =
    draft.text
      .split('\n')
      .find((part) => part.trim() !== '')
      ?.trim() ?? '';
  const text = line.length > 60 ? `${line.slice(0, 59)}…` : line;
  const count = draft.images.length;
  const images = count === 0 ? '' : `${count} ${count === 1 ? 'image' : 'images'}`;
  return [text, images].filter(Boolean).join(' · ');
}

export interface Drafts {
  // Keeps a message on its way until it lands, so that a reload does not lose it.
  hold(flight: Flight): () => Promise<void>;
  flights(): Promise<Flight[]>;
  land(id: string): Promise<void>;
  // By conversation key: oldest first, the last one is the next to come back.
  stacks: Record<string, Draft[]>;
  open(target: string): Promise<void>;
  push(target: string, content: DraftContent): Promise<PushResult>;
  // The newest draft, or the one given; undefined when there is none.
  take(target: string, id?: number): Promise<{ draft: Draft } | { problem: string } | undefined>;
  // The only draft, taken; 'several' leaves them all for the human to choose from.
  reopen(target: string): Promise<{ draft: Draft } | { problem: string } | 'several' | undefined>;
  // Sets `current` aside first when it holds something, then takes `id`. A draft comes back with
  // a problem only when `current` could not be kept: the draft is then the only copy left.
  swap(
    target: string,
    id: number,
    current: DraftContent,
  ): Promise<{ draft: Draft; problem?: string } | { problem: string }>;
  // Keeps a draft taken a moment ago again, past the caps: it is the only copy left.
  putBack(target: string, draft: DraftContent): Promise<PushResult>;
  // The problem, when the draft could not be removed.
  remove(target: string, id: number): Promise<string | undefined>;
}

// Whether a draft taken for a conversation may go in the composer; once another conversation is
// open, it goes back to its own stack.
export async function landsHere(
  drafts: Drafts,
  key: string,
  shown: string | null,
  draft: Draft,
): Promise<{ here: boolean; problem?: string }> {
  if (shown === key) return { here: true };
  const result = await drafts.putBack(key, draft);
  return result === 'failed' ? { here: false, problem: PUSH_NOTICE.failed } : { here: false };
}

export function createDrafts(store: DraftStore = defaultStore()): Drafts {
  const stacks = reactive<Record<string, Draft[]>>({});
  const loaded = new Map<string, Promise<void>>();
  // Operations of one client run one after the other, so a double ctrl+s cannot overrun the cap.
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T>(work: () => Promise<T>): Promise<T> => {
    const next = queue.then(work, work);
    queue = next.catch(() => undefined);
    return next;
  };

  function open(target: string): Promise<void> {
    let pending = loaded.get(target);
    if (!pending) {
      pending = store
        .list(target)
        .then((rows) => Promise.all(rows.map(decode)))
        .then((drafts) => {
          stacks[target] = drafts;
        });
      loaded.set(target, pending);
      pending.catch(() => loaded.delete(target));
    }
    return pending;
  }

  const stack = (target: string): Draft[] => (stacks[target] ??= []);

  async function save(target: string, content: DraftContent): Promise<PushResult> {
    await open(target);
    if (content.text.trim() === '' && content.images.length === 0) return 'empty';
    const held = stack(target);
    if (held.length >= MAX_DRAFTS) return 'count';
    if (held.reduce((sum, draft) => sum + sizeOf(draft), 0) + sizeOf(content) > MAX_DRAFT_BYTES) {
      return 'size';
    }
    return write(target, content);
  }

  async function write(target: string, content: DraftContent): Promise<PushResult> {
    await open(target);
    const id = await store.add({
      target,
      text: content.text,
      ...(content.first === undefined ? {} : { first: content.first }),
      images: content.images.map((image) => ({
        id: image.id,
        mediaType: image.mediaType,
        blob: toBlob(image),
        bytes: image.bytes,
      })),
      bytes: sizeOf(content),
    });
    const first = content.first === undefined ? {} : { first: content.first };
    stack(target).push({ id, text: content.text, images: content.images, ...first });
    return 'saved';
  }

  const attempt = (target: string, content: DraftContent): Promise<PushResult> =>
    save(target, content).catch(() => 'failed');

  async function drop(target: string, id?: number): Promise<Draft | undefined | 'failed'> {
    await open(target);
    const held = stack(target);
    const index = id === undefined ? held.length - 1 : held.findIndex((draft) => draft.id === id);
    const draft = held[index];
    if (!draft) return undefined;
    try {
      await store.remove(draft.id);
    } catch {
      return 'failed';
    }
    held.splice(held.indexOf(draft), 1);
    return draft;
  }

  async function takeOne(
    target: string,
    id?: number,
  ): Promise<{ draft: Draft } | { problem: string } | undefined> {
    const draft = await drop(target, id);
    if (draft === 'failed') return { problem: REMOVE_NOTICE };
    return draft && { draft };
  }

  const held = async () => (await store.list(IN_FLIGHT)).filter((row) => row.flight);

  const land = (id: string): Promise<void> =>
    serial(async () => {
      for (const row of await held()) if (row.flight!.id === id) await store.remove(row.id);
    }).catch(() => undefined);

  return {
    hold: ({ id, from, reach, text, mention, images }) => {
      void serial(() =>
        store.add({
          target: IN_FLIGHT,
          text,
          images: images.map(({ mediaType, data }) => {
            const image = { id: crypto.randomUUID(), mediaType, data, bytes: byteSize(data) };
            return { id: image.id, mediaType, blob: toBlob(image), bytes: image.bytes };
          }),
          ...(images[0]?.number === undefined ? {} : { first: images[0].number }),
          bytes: text.length,
          flight: {
            id,
            from: { ...from },
            reach: reach.map((each) => ({ ...each })),
            ...(mention ? { mention } : {}),
          },
        }),
      ).catch(() => undefined);
      return () => land(id);
    },
    flights: () =>
      serial(async () =>
        Promise.all(
          (await held()).map(async (row): Promise<Flight> => {
            const { images } = await decode(row);
            return {
              ...row.flight!,
              text: row.text,
              images: images.map(({ mediaType, data }, index) => ({
                mediaType,
                data,
                ...(row.first === undefined ? {} : { number: row.first + index }),
              })),
            };
          }),
        ),
      ),
    land,
    stacks,
    open,
    push: (target, content) => serial(() => attempt(target, content)),
    take: (target, id) => serial(() => takeOne(target, id)),
    reopen: (target) =>
      serial(async () => {
        await open(target);
        return stack(target).length > 1 ? 'several' : takeOne(target);
      }),
    swap: (target, id, current) =>
      serial(async () => {
        const draft = await drop(target, id);
        if (draft === 'failed') return { problem: REMOVE_NOTICE };
        if (!draft) return { problem: 'This draft is gone.' };
        const result = await attempt(target, current);
        if (result === 'count' || result === 'size' || result === 'failed') {
          const problem = PUSH_NOTICE[result];
          return (await attempt(target, draft)) === 'saved' ? { problem } : { draft, problem };
        }
        return { draft };
      }),
    putBack: (target, draft) => serial(() => write(target, draft).catch(() => 'failed' as const)),
    remove: (target, id) =>
      serial(async () => ((await drop(target, id)) === 'failed' ? REMOVE_NOTICE : undefined)),
  };
}
