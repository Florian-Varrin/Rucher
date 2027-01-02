import { reactive } from 'vue';
import type {
  AnswerEffect,
  MethodParams,
  MethodResult,
  PendingEntry,
  PendingItem,
} from '@rucher/protocol';
import type { Chat } from '../chat/store.ts';
import type { Effect, EarlyEffects } from '../desk/early.ts';
import type { Desk } from '../desk/store.ts';
import type { Notice } from '../shell/notice.ts';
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
export const OFFLINE_ERROR = 'Not connected to a Rucher server';
export const LOST_ERROR = 'Connection lost: answer again';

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
  // Once sent, the text is saved until the server has it.
  sent?: boolean;
}

const ANSWERS_KEY = 'rucher.gui.answers';

interface KeptAnswers {
  text?: string;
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

function keptOf(one: Typed): boolean {
  if (one.sent && one.text.trim()) return true;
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
    if (one && keptOf(one)) {
      const { picks, free, at: question, stamp, sent, text } = one;
      kept[at] = { picks, free, at: question, stamp, ...(sent ? { text } : {}) };
    } else delete kept[at];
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

// What the server says this reply does to the item. Several answers at once have no effect of their
// own: they leave when every way to answer does.
function effectOf(item: PendingItem, input: ReplyInput): AnswerEffect | undefined {
  if (input.option !== undefined) {
    return item.options.find((option) => option.id === input.option)?.effect;
  }
  if (input.text !== undefined) return item.freeTextEffect;
  const ways = item.options.map((option) => option.effect);
  if (item.freeText !== null) ways.push(item.freeTextEffect);
  return ways.every((effect) => effect?.type === 'leaves') ? { type: 'leaves' } : undefined;
}

export interface SeriesOptions {
  desk: Pick<Desk, 'request' | 'refresh'> & { early?: EarlyEffects };
  notice?: Pick<Notice, 'show'>;
  // Whether a message is being written, which nothing opens over.
  composing?: () => boolean;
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
  notice,
  composing = () => false,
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
  const early = desk.early;
  // Each refused item as it was answered, which is all its refusal is about.
  const refusedOn = new Map<string, PendingItem>();
  // Counts the person's own moves between items.
  let moves = 0;
  // The plan versions the person saved, by session and agent, each with the one it was made from.
  const saves = new Map<string, Map<number, number>>();

  const key = (item: string): string => `${state.session}/${item}`;
  const listed = (session = state.session!): Map<string, PendingItem> =>
    new Map([...(items(session) ?? []), ...aside(session)].map((item) => [item.id, item]));
  const persist = (): void => writeAnswers(storage, touched, state.typed);
  const restore = (at: string, one: KeptAnswers): void => {
    state.typed[at] = {
      text: one.text ?? '',
      ...(one.text === undefined ? {} : { sent: true }),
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

  function forgetRefusal(at: string): void {
    refusedOn.delete(at);
    early?.clear(at);
  }
  function dropOutdated(at: string, item: PendingItem): void {
    const was = refusedOn.get(at);
    if (!was || sameChoice(was, item)) return;
    forgetRefusal(at);
    if (at === key(state.item?.id ?? '')) state.error = null;
  }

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
      // The one on screen is still being written, and one on its way is not lost yet.
      if (waiting.has(item) || at === key(state.item?.id ?? '') || early?.state[at]?.effect) {
        continue;
      }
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
    dropOutdated(key(item.id), item);
    state.error = early?.state[key(item.id)]?.refused ?? null;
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
    moves += 1;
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
    for (const item of waiting.values()) dropOutdated(key(item.id), item);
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

  // A reply may commit, which runs a check and the user's hooks.
  const post = (
    session: string,
    item: string,
    input: ReplyInput,
  ): Promise<MethodResult<'pending.reply'>> =>
    desk.request('pending.reply', { session, item, ...input }, { timeoutMs: 10 * 60_000 });

  // The server has what was typed.
  function spend(at: string, input: ReplyInput, written: string | undefined): void {
    const typed = state.typed[at];
    if (!typed) return;
    if (input.text !== undefined && typed.text === written) typed.text = '';
    if (input.fields) typed.fields = {};
    if (input.answers) {
      typed.picks = {};
      typed.free = {};
      typed.at = 0;
      typed.stamp = '';
    }
    if (input.answers || typed.sent) {
      delete typed.sent;
      delete saved[at];
      touched.add(at);
      persist();
    }
  }

  // The item the server names next, when the series ended before it was listed.
  function follow(session: string, next: string, ids: string[], since: number): void {
    if (state.item || state.session !== session || moves !== since || composing()) return;
    const item = listed().get(next);
    if (!item || answered.has(next)) return;
    state.ids = ids.includes(next) ? ids : [...ids, next];
    show(item);
    state.armedAt = now() + ARM_MS;
  }

  const send = (session: string, item: string, input: ReplyInput) =>
    post(session, item, input).catch((error: unknown) => {
      // Gone is no refusal: the next read takes the item off.
      if (goneError(error)) return null;
      throw error;
    });

  // Goes on without waiting for the server.
  async function answer(
    early: EarlyEffects,
    session: string,
    item: PendingItem,
    input: ReplyInput,
    effect: Effect,
  ): Promise<void> {
    if (!early.online()) {
      state.error = OFFLINE_ERROR;
      return;
    }
    const at = key(item.id);
    const typed = state.typed[at];
    const written = typed?.text;
    if (typed && input.text !== undefined) {
      typed.sent = true;
      touched.add(at);
      persist();
    }
    answered.add(item.id);
    const sending = early.send(at, effect, () => send(session, item.id, input));
    collect();
    const ids = [...state.ids];
    advance(null);
    const since = moves;

    const back = (reason: string): void => {
      answered.delete(item.id);
      refusedOn.set(at, item);
      notice?.show(`Not answered, ${item.title}: ${reason}`);
      if (state.session === session && state.item?.id === item.id) state.error = reason;
    };
    try {
      const outcome = await sending;
      if (outcome.lost) {
        // Unknown: neither taken nor refused, so what was typed stays.
        if (items(session) === undefined) answered.delete(item.id);
        else if (taken(session, item, effect)) spend(at, input, written);
        else {
          early.refuse(at, LOST_ERROR);
          back(LOST_ERROR);
        }
        await keep(session);
      } else if (!outcome.result) {
        notice?.show(`${item.title}: that item no longer waits`);
        await outcome.confirmed;
        await keep(session);
      } else {
        spend(at, input, written);
        const { next } = outcome.result;
        void outcome.confirmed.then(() => {
          if (next) follow(session, next, ids, since);
          return keep(session);
        });
      }
    } catch (error) {
      back((error as Error).message);
      sync();
    }
  }

  // An item that stays while it is taken tells it by what it offers.
  function taken(session: string, item: PendingItem, effect: Effect): boolean {
    const after = listed(session).get(item.id);
    return !after || (effect.type !== 'leaves' && !sameChoice(item, after));
  }

  // A message in the item's thread: the item stays open, the text shown as said.
  async function say(
    early: EarlyEffects,
    session: string,
    item: PendingItem,
    text: string,
  ): Promise<void> {
    if (!early.online()) {
      state.error = OFFLINE_ERROR;
      return;
    }
    const at = key(item.id);
    const typed = typedFor(item.id);
    const written = typed.text;
    typed.sent = true;
    touched.add(at);
    persist();
    const input = { text };
    const sending = early.send(at, { type: 'value', value: text }, () =>
      send(session, item.id, input),
    );
    const here = (): boolean => state.session === session && state.item?.id === item.id;
    const back = (reason: string): void => {
      // What was typed meanwhile follows what did not go.
      if (typed.text !== written) {
        typed.text = [written, typed.text].filter((part) => part.trim()).join('\n\n');
        persist();
      }
      refusedOn.set(at, item);
      if (here()) state.error = reason;
      else notice?.show(`Not answered, ${item.title}: ${reason}`);
    };
    try {
      const outcome = await sending;
      if (outcome.lost) {
        // Delivered or not, nothing says: the text stays.
        if (listed(session).has(item.id)) {
          early.refuse(at, LOST_ERROR);
          back(LOST_ERROR);
        }
        await keep(session);
      } else if (!outcome.result) {
        notice?.show(`${item.title}: that item no longer waits`);
        await outcome.confirmed;
        await keep(session);
      } else {
        spend(at, input, written);
        // The options the reply itself changed are not news to the person.
        void outcome.confirmed.then(() => {
          const after = listed(session).get(item.id);
          if (after && here() && !sameChoice(state.item!, after)) {
            put(after);
            state.armedAt = now() + ARM_MS;
          }
        });
      }
    } catch (error) {
      back((error as Error).message);
    }
    sync();
  }

  return {
    state,
    // Nothing while what was typed is on its way.
    textOf(item: string): string {
      const text = state.typed[key(item)]?.text ?? '';
      const effect = early?.state[key(item)]?.effect;
      return effect?.type === 'value' && effect.value === text.trim() ? '' : text;
    },
    write(item: string, text: string): void {
      const typed = typedFor(item);
      typed.text = text;
      if (!typed.sent) return;
      touched.add(key(item));
      persist();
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
      moves += 1;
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
      const open = [...waiting.keys()].filter((id) => !early?.state[key(id)]?.effect);
      const next = skipped(state.ids, current, new Set(open));
      if (next) moveTo(next);
      else if (state.frozen) leave();
    },
    leave,
    sync,
    // Whether a key may still be meant for the item the composer just replaced.
    guarded: (): boolean => !state.item && now() < state.armedAt,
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
    async reply(input: ReplyInput): Promise<void> {
      sync();
      const { session, item: asked } = state;
      if (state.busy || !session || !asked || state.frozen || now() < state.armedAt) return;
      if (early?.state[key(asked.id)]?.effect) return;
      forgetRefusal(key(asked.id));
      state.error = null;
      const effect = effectOf(asked, input);
      // Nothing waits on the server on these paths, so they are never busy.
      if (early && effect) {
        if (effect.type !== 'stays') return answer(early, session, asked, input, effect);
        if (input.text !== undefined && asked.thread) return say(early, session, asked, input.text);
        // A discussion to open has nothing to show until the server names its thread.
        const role = asked.options.find((option) => option.id === input.option)?.role;
        if (role !== 'discuss') {
          return answer(early, session, asked, input, { type: 'value', value: null });
        }
      }
      const item = asked.id;
      state.busy = true;
      try {
        const written = state.typed[key(item)]?.text;
        const result = await post(session, item, input);
        spend(key(item), input, written);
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
      } catch (error) {
        if (goneError(error)) {
          await desk.refresh().catch(() => undefined);
          if (state.item?.id === item) state.frozen = 'gone';
        } else state.error = (error as Error).message;
      } finally {
        state.busy = false;
        sync();
      }
    },
  };
}

export type Series = ReturnType<typeof createSeries>;
