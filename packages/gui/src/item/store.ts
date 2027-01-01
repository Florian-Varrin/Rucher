import { reactive } from 'vue';
import type { MethodParams, PendingEntry, PendingItem } from '@rucher/protocol';
import type { Chat } from '../chat/store.ts';
import type { Desk } from '../desk/store.ts';
import {
  ARM_MS,
  questionStamp,
  recommendedRow,
  sameChoice,
  skipped,
  walksQuestions,
} from './series.ts';
import { isMine } from '../desk/jobs.ts';

export type ReplyInput = Pick<
  MethodParams<'pending.reply'>,
  'option' | 'text' | 'fields' | 'answers'
>;

export const GONE_NOTICE = 'That item no longer waits. Alt+N for the next one, Esc to close.';
export const CHANGED_NOTICE = 'That item changed. Alt+N to read it again.';

interface Typed {
  text: string;
  // What an option asks for, by option and field.
  fields: Record<string, string>;
  // Answers of one question block, by question index.
  picks: Record<number, string[]>;
  free: Record<number, string>;
  // Which question of the block is shown.
  at: number;
  stamp: string;
}

const ANSWERS_KEY = 'rucher.gui.answers';

interface KeptAnswers {
  picks: Record<number, string[]>;
  free: Record<number, string>;
  at: number;
  stamp: string;
}

function readAnswers(storage: Pick<Storage, 'getItem'> | undefined): Record<string, KeptAnswers> {
  try {
    const saved: unknown = JSON.parse(storage?.getItem(ANSWERS_KEY) ?? 'null');
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return {};
    return saved as Record<string, KeptAnswers>;
  } catch {
    return {};
  }
}

function keptOf(one: Pick<Typed, 'picks' | 'free' | 'at' | 'stamp'>): boolean {
  return Boolean(
    one.stamp &&
    (one.at > 0 ||
      Object.values(one.picks).some((labels) => labels.length > 0) ||
      Object.values(one.free).some((text) => text.trim())),
  );
}

function writeAnswers(
  storage: Pick<Storage, 'getItem' | 'setItem'> | undefined,
  touched: ReadonlySet<string>,
  typed: Record<string, Typed>,
): void {
  if (!storage) return;
  const kept = readAnswers(storage);
  for (const at of touched) {
    const one = typed[at];
    if (one && keptOf(one))
      kept[at] = { picks: one.picks, free: one.free, at: one.at, stamp: one.stamp };
    else delete kept[at];
  }
  try {
    storage.setItem(ANSWERS_KEY, JSON.stringify(kept));
  } catch {
    // Kept in memory for this run.
  }
}

export interface SeriesState {
  session: string | null;
  // The item as the person was shown it; null: no item is open, the composer shows.
  item: PendingItem | null;
  // The item left or changed on its own: it stays on screen and takes no reply.
  frozen: 'gone' | 'changed' | null;
  // The id of the highlighted option.
  option: string | null;
  // Counts what was put on screen.
  revision: number;
  // The items of the series, the answered ones included.
  ids: string[];
  busy: boolean;
  error: string | null;
  // Picks before this time are ignored.
  armedAt: number;
  // By session and item: it outlives the item being left.
  typed: Record<string, Typed>;
}

export interface SeriesOptions {
  desk: Pick<Desk, 'request' | 'refresh'>;
  chat: Pick<Chat, 'keepUnsent'>;
  // What waits in a session, as the server lists it. undefined: that list is not known yet.
  items: (session: string) => readonly PendingItem[] | undefined;
  // What opens by id but waits on nobody, so no series walks into it.
  aside?: (session: string) => readonly PendingItem[];
  // Which of them are one gesture; without it, each is its own.
  entries?: (session: string) => readonly PendingEntry[];
  now?: () => number;
  storage?: Pick<Storage, 'getItem' | 'setItem'>;
}

const goneError = (error: unknown): boolean =>
  (error as { data?: { code?: unknown } } | null)?.data?.code === 'PENDING_GONE';

// The items answered one after the other in place of the composer. Only the person changes the one
// on screen: a key meant for an item never lands on another.
export function createSeries({
  desk,
  chat,
  items,
  aside = () => [],
  entries = () => [],
  now = Date.now,
  storage,
}: SeriesOptions) {
  const saved = readAnswers(storage);
  const touched = new Set<string>();
  const state = reactive<SeriesState>({
    session: null,
    item: null,
    frozen: null,
    option: null,
    revision: 0,
    ids: [],
    busy: false,
    error: null,
    armedAt: 0,
    typed: {},
  });
  const answered = new Set<string>();
  // The entry of each item of the series, kept past its answer.
  const rows = new Map<string, string>();
  const remember = (): void => {
    for (const entry of entries(state.session!)) {
      for (const id of entry.items) rows.set(id, entry.id);
    }
  };
  const rowOf = (id: string): string => rows.get(id) ?? id;
  const visited = new Set<string>();
  // The plan versions the person saved, by session and agent, each with the one it was made from.
  const saves = new Map<string, Map<number, number>>();

  const key = (item: string): string => `${state.session}/${item}`;
  const listed = (session = state.session!): Map<string, PendingItem> =>
    new Map([...(items(session) ?? []), ...aside(session)].map((item) => [item.id, item]));
  const persist = (): void => writeAnswers(storage, touched, state.typed);
  const restore = (at: string, one: KeptAnswers): void => {
    state.typed[at] = {
      text: '',
      fields: {},
      picks: one.picks ?? {},
      free: one.free ?? {},
      at: one.at ?? 0,
      stamp: one.stamp ?? '',
    };
    delete saved[at];
    touched.add(at);
  };
  const typedFor = (item: string): Typed => {
    const at = key(item);
    if (!state.typed[at] && saved[at]) restore(at, saved[at]!);
    return (state.typed[at] ??= { text: '', fields: {}, picks: {}, free: {}, at: 0, stamp: '' });
  };
  const blockOf = (item: string): PendingItem | undefined => listed().get(item);
  const fit = (item: string): Typed => {
    const typed = typedFor(item);
    const block = blockOf(item);
    if (!block || !walksQuestions(block)) return typed;
    const stamp = questionStamp(block);
    if (typed.stamp && typed.stamp !== stamp) {
      typed.picks = {};
      typed.free = {};
      typed.at = 0;
    }
    typed.stamp = stamp;
    const last = (block.question?.questions.length ?? 1) - 1;
    typed.at = Math.min(Math.max(typed.at, 0), Math.max(last, 0));
    return typed;
  };

  // What was typed for items that left without it goes to the drafts.
  async function keep(session = state.session!): Promise<void> {
    // The list is not known yet: saved answers stay on disk.
    if (items(session) === undefined) return;
    const waiting = listed(session);
    const prefix = `${session}/`;
    const kept: Promise<void>[] = [];
    for (const at of Object.keys(saved)) {
      if (!at.startsWith(prefix) || state.typed[at]) continue;
      restore(at, saved[at]!);
    }
    for (const [at, typed] of Object.entries(state.typed)) {
      if (!at.startsWith(prefix)) continue;
      const item = at.slice(prefix.length);
      // The one on screen is still being written.
      if (waiting.has(item) || at === key(state.item?.id ?? '')) continue;
      delete state.typed[at];
      delete saved[at];
      touched.add(at);
      persist();
      const text = [typed.text, ...Object.values(typed.fields), ...Object.values(typed.free)]
        .map((part) => part.trim())
        .filter(Boolean)
        .join('\n\n');
      if (text) kept.push(chat.keepUnsent({ session, agent: null }, { text, images: [] }));
    }
    await Promise.all(kept);
  }

  // Whether an item that still waits holds an answer begun; what the others hold goes to the drafts.
  async function holdsAnswer(): Promise<boolean> {
    const sessions = new Set(
      [...Object.keys(state.typed), ...Object.keys(saved)].map((at) =>
        at.slice(0, at.indexOf('/')),
      ),
    );
    await Promise.all([...sessions].map((session) => keep(session)));
    return Object.values(state.typed).some(({ text, fields, picks, free }) => {
      if ([text, ...Object.values(fields)].some((part) => part.trim())) return true;
      // Question answers are on disk when a storage is given.
      if (storage) return false;
      return (
        Object.values(free).some((part) => part.trim()) ||
        Object.values(picks).some((labels) => labels.length > 0)
      );
    });
  }

  function put(item: PendingItem): void {
    state.item = item;
    if (walksQuestions(item)) fit(item.id);
    state.option = item.options[recommendedRow(item.options)]?.id ?? null;
    state.frozen = null;
    state.error = null;
    state.revision += 1;
  }

  function show(item: PendingItem): void {
    put(item);
    if (!visited.has(item.id)) {
      // Numbered in the order they are shown, whichever one the server names next.
      const shown = state.ids.findIndex((id) => !visited.has(id));
      state.ids.splice(state.ids.indexOf(item.id), 1);
      state.ids.splice(shown, 0, item.id);
      visited.add(item.id);
    }
    // The rest of its row comes next, so that skipping goes through the row first.
    const next = state.ids.indexOf(item.id) + 1;
    const rest = state.ids.slice(next);
    const sameRow = (id: string) => rowOf(id) === rowOf(item.id);
    state.ids.splice(
      next,
      rest.length,
      ...rest.filter(sameRow),
      ...rest.filter((id) => !sameRow(id)),
    );
  }

  function leave(): void {
    if (!state.item) return;
    state.item = null;
    state.frozen = null;
    state.error = null;
    state.ids = [];
    void keep();
  }

  function collect(): void {
    remember();
    const waiting = (items(state.session!) ?? []).filter(isMine).map((item) => item.id);
    state.ids.push(...waiting.filter((id) => !state.ids.includes(id)));
  }

  // Moves on from the item on screen, which leaves the series when it no longer waits.
  function moveTo(target: string | null | undefined): void {
    const waiting = listed();
    const from = state.item!.id;
    if (!waiting.has(from) && !answered.has(from))
      state.ids = state.ids.filter((id) => id !== from);
    const item = target ? waiting.get(target) : undefined;
    if (!item) return leave();
    show(item);
    void keep();
  }

  // Goes on to `next`, else to what arrived meanwhile; with neither, the composer comes back.
  function advance(next: string | null): void {
    const waiting = listed();
    collect();
    const open = (id: string) => waiting.has(id) && !answered.has(id);
    moveTo(next && open(next) ? next : state.ids.find((id) => open(id) && !visited.has(id)));
    state.armedAt = now() + ARM_MS;
  }

  const lost = (item: PendingItem): boolean => {
    if (state.option === null || item.options.some((option) => option.id === state.option))
      return false;
    // Question choices are drawn by the client, not listed in the item's options.
    return !(walksQuestions(item) && /^(?:q:\d+:\d+|continue)$/.test(state.option));
  };

  // Changed by nothing but the plan the person just saved.
  function ownSave(item: PendingItem): boolean {
    const { version: shown } = state.item!;
    if (item.version === undefined || item.version === shown) return false;
    const own = saves.get(`${state.session}/${item.agent}`);
    let from = own?.get(item.version);
    while (from !== undefined && from !== shown) from = own!.get(from);
    if (from === undefined) return false;
    const rest = (of: PendingItem): PendingItem => ({
      ...of,
      text: '',
      note: null,
      version: undefined,
      options: of.options.map((each) => unversioned(each, of)),
    });
    return sameChoice(rest(state.item!), rest(item));
  }

  // An option that names the plan's version keeps its place under the next one, however many steps
  // its label counts.
  const unversioned = (option: PendingItem['options'][number], of: PendingItem) =>
    option.id.endsWith(`:${of.version}`)
      ? { ...option, id: option.id.slice(0, -`${of.version}`.length), label: '' }
      : option;

  // Follows the list, without ever putting other options under the person's keys.
  function sync(): void {
    if (state.session === null || state.busy) return;
    if (items(state.session) === undefined) return;
    const waiting = listed();
    if (state.item) {
      collect();
      const current = state.item.id;
      const item = waiting.get(current);
      if (!item) state.frozen = 'gone';
      else if (ownSave(item)) {
        const at = state.item.options.findIndex((option) => option.id === state.option);
        state.option = item.options[at]?.id ?? null;
        state.item = item;
        state.frozen = null;
      } else if (lost(item) || !sameChoice(state.item, item)) state.frozen = 'changed';
      else {
        state.item = item;
        state.frozen = null;
      }
      state.ids = state.ids.filter((id) => waiting.has(id) || answered.has(id) || id === current);
    }
    void keep();
  }

  async function run(action: (session: string, item: string) => Promise<void>): Promise<void> {
    sync();
    const { session, item } = state;
    if (state.busy || !session || !item || state.frozen || now() < state.armedAt) return;
    state.busy = true;
    state.error = null;
    try {
      await action(session, item.id);
    } catch (error) {
      if (goneError(error)) {
        await desk.refresh().catch(() => undefined);
        if (state.item?.id === item.id) state.frozen = 'gone';
      } else state.error = (error as Error).message;
    } finally {
      state.busy = false;
      sync();
    }
  }

  return {
    state,
    textOf: (item: string): string => state.typed[key(item)]?.text ?? '',
    write(item: string, text: string): void {
      typedFor(item).text = text;
    },
    fieldOf: (item: string, option: string, field: string): string | undefined =>
      state.typed[key(item)]?.fields[`${option} ${field}`],
    writeField(item: string, option: string, field: string, value: string): void {
      typedFor(item).fields[`${option} ${field}`] = value;
    },
    picksOf: (item: string): Readonly<Record<number, string[]>> => fit(item).picks,
    pickAnswer(item: string, question: number, labels: string[]): void {
      fit(item).picks[question] = labels;
      touched.add(key(item));
      persist();
    },
    freeOf: (item: string): Readonly<Record<number, string>> => fit(item).free,
    writeFree(item: string, question: number, text: string): void {
      fit(item).free[question] = text;
      touched.add(key(item));
      persist();
    },
    questionAt(item: string): number {
      return fit(item).at;
    },
    showQuestion(item: string, at: number): void {
      const typed = fit(item);
      if (typed.at === at) return;
      typed.at = at;
      touched.add(key(item));
      persist();
      state.revision += 1;
      state.armedAt = now() + ARM_MS;
    },
    open(session: string, id?: string): void {
      const all = items(session) ?? [];
      const waiting = all.filter(isMine);
      const target = [...all, ...aside(session)].find((each) => each.id === id) ?? waiting[0];
      if (!target) return;
      if (!state.item || state.session !== session) {
        leave();
        state.session = session;
        remember();
        state.ids = [...new Set([...waiting.map((each) => each.id), target.id])];
        answered.clear();
        visited.clear();
        show(target);
        void keep();
      } else moveTo(target.id);
      state.armedAt = 0;
    },
    // The next one, without answering; a changed item is read again first.
    skip(): void {
      if (!state.item) return;
      if (state.frozen === 'changed') return moveTo(state.item.id);
      const waiting = listed();
      collect();
      const current = state.item.id;
      const next = skipped(state.ids, current, new Set(waiting.keys()));
      if (next) moveTo(next);
      else if (state.frozen) leave();
    },
    leave,
    sync,
    holdsAnswer,
    // Where the item on screen stands in the series.
    position(): { at: number; of: number } {
      return { at: state.ids.indexOf(state.item?.id ?? '') + 1, of: state.ids.length };
    },
    saved(session: string, agent: string, version: number, base: number): void {
      const at = `${session}/${agent}`;
      const own = saves.get(at) ?? new Map<number, number>();
      saves.set(at, own);
      if (version !== base) own.set(version, base);
      sync();
    },
    reply(input: ReplyInput): Promise<void> {
      return run(async (session, item) => {
        const written = state.typed[key(item)]?.text;
        // A reply may commit, which runs a check and the user's hooks.
        const result = await desk.request(
          'pending.reply',
          { session, item, ...input },
          { timeoutMs: 10 * 60_000 },
        );
        const typed = state.typed[key(item)];
        if (typed) {
          if (input.text !== undefined && typed.text === written) typed.text = '';
          if (input.fields) typed.fields = {};
          if (input.answers) {
            typed.picks = {};
            typed.free = {};
            typed.at = 0;
            typed.stamp = '';
            delete saved[key(item)];
            touched.add(key(item));
            persist();
          }
        }
        await desk.refresh().catch(() => undefined);
        // A discussion keeps the item open, with the options the reply itself changed.
        if (result.thread !== undefined) {
          const after = listed().get(item);
          if (!after || state.item?.id !== item) return;
          if (sameChoice(state.item, after)) state.item = after;
          else {
            put(after);
            state.armedAt = now() + ARM_MS;
          }
          return;
        }
        answered.add(item);
        // Left or moved while the reply was on its way.
        if (state.item?.id === item) advance(result.next);
      });
    },
  };
}

export type Series = ReturnType<typeof createSeries>;
