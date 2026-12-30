import { computed, reactive, watch } from 'vue';
import {
  type Action,
  actionCall,
  type ActionRow,
  actionsOf,
  available,
  fullName,
  listedPresets,
  matchActionsLoosely,
  needsMission,
  nothingToOffer,
  parseAction,
  type Preset,
  type Registry,
  runAction,
  unavailable,
  usage,
} from '../shell/actions.ts';
import { keysOf, step } from '../shell/commands.ts';
import { type GotoRow, matchGoto } from './goto.ts';
import { actionRecent } from './recents.ts';
import { type FoundSession, MIN_QUERY } from './search.ts';

export type Category = 'actions' | 'goto' | 'search';

const PREFIXES: Record<string, Category> = { '/': 'actions', '@': 'goto', '?': 'search' };
const CATEGORIES: readonly { prefix: string; label: string }[] = [
  { prefix: '/', label: 'Actions' },
  { prefix: '@', label: 'Go to' },
  { prefix: '?', label: 'Search' },
];
const PER_GROUP = 5;
const RECENTS_SHOWN = 5;
export const SEARCH_DELAY_MS = 250;

export type Effect =
  | { type: 'text'; text: string }
  // `line`: an action and its arguments, as written after `/`.
  | { type: 'run'; line: string }
  | { type: 'preset'; name: string; mission: string }
  | { type: 'goto'; row: GotoRow }
  | { type: 'found'; session: FoundSession }
  | { type: 'everywhere' };

export interface Row {
  key: string;
  label: string;
  detail?: string | undefined;
  keys?: string | undefined;
  confirm?: string | undefined;
  tab?: string | undefined;
  found?: FoundSession | undefined;
  resume?: boolean | undefined;
  effect: Effect;
}

export interface Group {
  name: string | null;
  rows: Row[];
  note?: string | undefined;
}

export interface PaletteSources<Host> {
  registry: Registry<Host>;
  goto: readonly GotoRow[];
  recents: readonly string[];
  current?: string | null | undefined;
  dormantOnly?: boolean | undefined;
  find?: ((question: string, all: boolean) => Promise<FoundSession[]>) | undefined;
}

export interface Matched<Host> {
  rows: ActionRow<Host>[];
  loading?: boolean | undefined;
  error?: string | undefined;
}

export interface SearchState {
  found: FoundSession[];
  searching: boolean;
  searched: boolean;
  error: string | null;
  everywhere: boolean;
}

const namespaces = <Host>({ commands, host }: Registry<Host>): string[] =>
  actionsOf(commands)
    .filter((action) => available(action, host))
    .map((action) => action.namespace);

// The category what is typed narrows to, and what is searched in it.
export function narrowed<Host>(
  text: string,
  registry: Registry<Host>,
): { category: Category | null; query: string } {
  const prefixed = PREFIXES[text[0] ?? ''];
  if (prefixed && prefixed !== 'actions') {
    return { category: prefixed, query: text.slice(1).trimStart() };
  }
  const query = text.slice(prefixed ? 1 : 0).trimStart();
  const [word = ''] = query.split(/[\s:]/);
  const first = word.toLowerCase();
  return namespaces(registry).includes(first)
    ? { category: 'actions', query: `${first}${query.slice(word.length)}` }
    : { category: prefixed ?? null, query };
}

function namedRow<Host>(action: Action<Host>): Row {
  const line = fullName(action);
  const more = action.params?.some((param) => param.required);
  return {
    key: actionRecent(action.id),
    label: line,
    detail: [usage(action), action.explain].filter(Boolean).join(' · '),
    keys: keysOf(action),
    confirm: action.confirm,
    tab: action.params ? `${line} ` : undefined,
    effect: more ? { type: 'text', text: `${line} ` } : { type: 'run', line },
  };
}

function matchedRow<Host>(row: ActionRow<Host>, prefix: string): Row {
  const { kind, action, word, text } = row;
  const whole = `${prefix}${text}`;
  let key = `namespace:${row.label}`;
  if (kind === 'action') key = actionRecent(action!.id);
  else if (kind === 'value') key = `value:${action!.id}:${text}`;
  return {
    key,
    // An argument's row is named by its word alone.
    label: word === undefined ? row.label : `${text.slice(0, -word.length)}${row.label}`,
    detail: row.detail || action?.explain,
    keys: row.keys,
    confirm: action?.confirm,
    tab: kind !== 'action' || action!.params ? whole : undefined,
    effect: row.more ? { type: 'text', text: whole } : { type: 'run', line: text.trim() },
  };
}

// The rows of the registry, then the line as typed where no row stands for it, or what it lacks.
function actionGroup<Host>(
  { commands, host }: Registry<Host>,
  matched: Matched<Host>,
  query: string,
  prefix: string,
): Group {
  const group: Group = {
    name: 'Actions',
    rows: matched.rows.map((row) => matchedRow(row, prefix)),
  };
  if (matched.error) return { ...group, note: matched.error };
  if (matched.loading) return { ...group, note: 'Loading…' };
  const parsed = parseAction(query, commands);
  const named = parsed?.type === 'action' ? parsed : parsed?.spaced;
  if (group.rows.length > 0 || !named) return group;
  const { action, args } = named;
  if (!available(action, host)) return { ...group, note: unavailable(action) };
  // No argument is being written yet.
  if (!args && !/\s$/.test(query)) return group;
  const line = parsed?.type === 'action' ? query.trim() : `${fullName(action)} ${args}`.trim();
  const call = actionCall(`/${line}`, commands, host);
  if (call?.type === 'run') {
    group.rows.push({
      key: `typed:${action.id}`,
      label: line,
      detail: action.explain,
      confirm: action.confirm,
      effect: { type: 'run', line },
    });
  } else if (call?.type === 'missing') {
    group.note = call.param.values
      ? nothingToOffer(action, call.param)
      : `Say the ${call.param.name}: ${fullName(action)} ${usage(action)}`;
  } else if (call?.type === 'notice') group.note = call.text;
  return group;
}

function presetGroup(presets: readonly Preset[], query: string): Group {
  const [, word = '', rest = ''] = /^(\S*)(?:\s+([\s\S]*))?$/.exec(query) ?? [];
  const named = /\s/.test(query);
  const mission = rest.trim();
  return {
    name: 'Presets',
    rows: listedPresets(presets, word, named).map(({ name, detail, refusal }): Row => ({
      key: `preset:${name}`,
      label: mission ? `${name} ${mission}` : name,
      detail,
      tab: refusal || mission ? undefined : `/${name} `,
      effect:
        named || refusal ? { type: 'preset', name, mission } : { type: 'text', text: `/${name} ` },
    })),
  };
}

// The actions and the presets of what is typed. A preset comes first when named whole, or when no
// action goes by that name.
function commandGroups<Host>(
  registry: Registry<Host>,
  matched: Matched<Host>,
  query: string,
  prefix: string,
): [Group, Group] {
  const actions = actionGroup(registry, matched, query, prefix);
  const list = registry.presets?.list ?? [];
  const presets = presetGroup(list, query);
  const [word = ''] = query.split(/\s/);
  // One that cannot be launched never takes Enter from an action.
  const usable = new Set(list.flatMap((each) => (each.refusal ? [] : [`preset:${each.name}`])));
  const exact = `preset:${word}`;
  const first =
    word !== '' &&
    presets.rows.some((row) => usable.has(row.key)) &&
    (presets.rows[0]!.key === exact
      ? usable.has(exact)
      : matched.rows.every((row) => row.kind === 'value'));
  return first ? [presets, actions] : [actions, presets];
}

// A narrowed category says when nothing matches.
function noted(group: Group, note: string): Group {
  return group.rows.length > 0 || group.note ? group : { ...group, note };
}

function noAction<Host>({ commands, host }: Registry<Host>, query: string): string {
  const call = actionCall(`/${query.trim()}`, commands, host);
  return call?.type === 'notice' || call?.type === 'replaced' ? call.text : 'No action found.';
}

function gotoRow(row: GotoRow): Row {
  return {
    key: row.id,
    label: row.label,
    detail: row.detail,
    keys: row.keys,
    resume: row.resume !== undefined,
    effect: { type: 'goto', row },
  };
}

function gotoGroup<Host>(from: PaletteSources<Host>, query: string, dormantOnly: boolean): Group {
  const rows = from.goto.filter((row) => {
    if (row.list === 'elsewhere') return false;
    if (dormantOnly) return row.list === 'dormant';
    return row.list === 'always' || query !== '';
  });
  const matched = matchGoto(query, rows).map(gotoRow);
  return {
    name: 'Go to',
    rows: matched,
    note: dormantOnly && !query && matched.length === 0 ? 'No dormant session.' : undefined,
  };
}

function searchGroup<Host>(from: PaletteSources<Host>, search: SearchState, query: string): Group {
  const group: Group = { name: 'Search', rows: [] };
  if (!from.find) return group;
  if (query.length < MIN_QUERY) {
    return { ...group, note: `Type ${MIN_QUERY} characters to search past sessions.` };
  }
  // The session in view comes first: the match may be in the thread being read.
  const found = [...search.found].sort(
    (a, b) => Number(b.id === from.current) - Number(a.id === from.current),
  );
  group.rows = found.map((session) => ({
    key: `found:${session.id}`,
    label: `${session.workspace} / ${session.name}`,
    detail: session.snippet ? `${session.source}: ${session.snippet}` : undefined,
    found: session,
    resume: session.resumable,
    effect: { type: 'found', session },
  }));
  if (search.error) group.note = search.error;
  else if (search.searching && found.length === 0) group.note = 'Searching…';
  else if (search.searched && found.length === 0) group.note = 'No session found.';
  return group;
}

function limited(group: Group, prefix: string, query: string, key = prefix): Group {
  const more = group.rows.length - PER_GROUP;
  if (more <= 0) return group;
  const row: Row = {
    key: `more:${key}`,
    label: `${more} more`,
    effect: { type: 'text', text: `${prefix}${query}` },
  };
  return { ...group, rows: [...group.rows.slice(0, PER_GROUP), row] };
}

function home<Host>(from: PaletteSources<Host>): Group[] {
  const { commands, host } = from.registry;
  const actions = new Map(
    actionsOf(commands)
      .filter((action) => available(action, host))
      .map((action) => [actionRecent(action.id), action]),
  );
  const open = new Map(from.goto.map((row) => [row.id, row]));
  const recents = from.recents
    .flatMap((id): Row[] => {
      const action = actions.get(id);
      if (action) return action.confirm ? [] : [namedRow(action)];
      const row = open.get(id);
      return row && row.id !== `session:${from.current}` ? [gotoRow(row)] : [];
    })
    .slice(0, RECENTS_SHOWN);
  const categories: Group = {
    name: null,
    rows: CATEGORIES.map(({ prefix, label }) => ({
      key: `category:${prefix}`,
      label,
      keys: prefix,
      tab: prefix,
      effect: { type: 'text', text: prefix },
    })),
  };
  return recents.length > 0 ? [{ name: 'Recent', rows: recents }, categories] : [categories];
}

export function groupsFor<Host>(
  from: PaletteSources<Host>,
  text: string,
  search: SearchState,
  matched: Matched<Host>,
): Group[] {
  if (!text.trim()) return home(from);
  const { category, query } = narrowed(text, from.registry);
  const prefix = PREFIXES[text[0] ?? ''] ? text[0]! : '';
  let groups: Group[];
  if (category === 'actions') {
    const found = commandGroups(from.registry, matched, query, prefix);
    const alone = found.every((group) => group.rows.length === 0);
    groups = found.map((group) =>
      group.name === 'Actions' && alone ? noted(group, noAction(from.registry, query)) : group,
    );
  } else if (category === 'goto') {
    groups = [noted(gotoGroup(from, query, from.dormantOnly === true), 'Nothing to go to.')];
  } else if (category === 'search') groups = [searchGroup(from, search, query)];
  else {
    groups = [
      ...commandGroups(from.registry, matched, query, '').map((group) =>
        limited(group, '/', query, group.name === 'Presets' ? 'presets' : '/'),
      ),
      limited(gotoGroup(from, query, false), '@', query),
      limited(
        query.length < MIN_QUERY ? { name: 'Search', rows: [] } : searchGroup(from, search, query),
        '?',
        query,
      ),
    ];
  }
  if ((category === null || category === 'search') && from.find && query.length >= MIN_QUERY) {
    const last = groups.at(-1)!;
    last.rows.push({
      key: 'everywhere',
      label: search.everywhere ? 'Search this workspace only' : 'Search all workspaces',
      effect: { type: 'everywhere' },
    });
  }
  return groups.filter((group) => group.rows.length > 0 || group.note);
}

export interface PaletteOutput {
  close(): void;
  open(session: string, report?: string): void;
  resume(session: string): void;
  refused(why: string): void;
  // A launch refused after its palette was closed.
  unlaunched(session: string, line: string, why: string): void;
}

export interface PaletteKey {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  isComposing?: boolean;
  repeat?: boolean;
  preventDefault(): void;
}

// What the palette holds and does, apart from how it is drawn.
export function createPalette<Host>(from: () => PaletteSources<Host>, out: PaletteOutput) {
  const state = reactive({
    text: '',
    // The texts Esc goes back to.
    back: [] as string[],
    selected: null as string | null,
    armed: null as string | null,
    notice: null as string | null,
    read: null as unknown,
    search: {
      found: [],
      searching: false,
      searched: false,
      error: null,
      everywhere: false,
    } as SearchState,
  });
  // What the registry is asked; null when the actions are not shown.
  const asked = computed(() => {
    if (!state.text.trim()) return null;
    const { category, query } = narrowed(state.text, from().registry);
    return category === null || category === 'actions' ? query : null;
  });
  const found = computed(() => {
    const { commands, host } = from().registry;
    return asked.value === null ? [] : matchActionsLoosely(asked.value, commands, host);
  });
  const matched = computed((): Matched<Host> => {
    if (Array.isArray(found.value)) return { rows: found.value };
    const read = state.read as (Matched<Host> & { query: string }) | null;
    return read?.query === asked.value ? read : { rows: [], loading: true };
  });
  const groups = computed(() => groupsFor(from(), state.text, state.search, matched.value));
  const rows = computed(() => groups.value.flatMap((group) => group.rows));
  const selected = computed(
    () =>
      rows.value.find((row) => row.key === state.selected) ??
      // Enter while a search is pending must not widen it.
      rows.value.find((row) => row.effect.type !== 'everywhere'),
  );
  const question = computed(() => {
    const { category, query } = narrowed(state.text, from().registry);
    const searched = category === null || category === 'search';
    return from().find && searched && query.length >= MIN_QUERY ? query.trim() : '';
  });

  let timer: ReturnType<typeof setTimeout> | undefined;
  let token = 0;

  function search(): void {
    clearTimeout(timer);
    const mine = ++token;
    const asked = question.value;
    const all = state.search.everywhere;
    state.search.found = [];
    state.search.searched = false;
    state.search.error = null;
    state.search.searching = asked !== '';
    if (!asked) return;
    timer = setTimeout(async () => {
      try {
        const found = await from().find!(asked, all);
        if (mine !== token) return;
        state.search.found = found;
        state.search.searched = true;
      } catch (error) {
        if (mine === token) state.search.error = (error as Error).message;
      } finally {
        if (mine === token) state.search.searching = false;
      }
    }, SEARCH_DELAY_MS);
  }

  let reads = 0;
  const stopRead = watch(
    found,
    (value) => {
      const mine = ++reads;
      if (Array.isArray(value)) return;
      const query = asked.value!;
      const keep = (read: Matched<Host>) => {
        if (mine === reads) state.read = { query, ...read };
      };
      void value.then(
        (rows) => keep({ rows }),
        (error: Error) => keep({ rows: [], error: error.message }),
      );
    },
    { flush: 'sync', immediate: true },
  );

  const stopSearch = watch([question, () => state.search.everywhere], search, { flush: 'sync' });
  const stopText = watch(
    () => state.text,
    () => {
      state.selected = null;
      state.armed = null;
      state.notice = null;
    },
    { flush: 'sync' },
  );

  function go(text: string): void {
    state.back.push(state.text);
    state.text = text;
  }

  // As sending `/line` from the message field.
  function run(line: string, key: string): void {
    const { commands, host } = from().registry;
    const call = actionCall(`/${line}`, commands, host);
    if (call?.type === 'missing') return go(`${line} `);
    if (call?.type === 'notice' || call?.type === 'replaced') state.notice = call.text;
    if (call?.type !== 'run') return;
    if (call.action.confirm && state.armed !== line) {
      state.selected = key;
      state.armed = line;
      return;
    }
    out.close();
    void runAction(call.action, host, call.args).then((why) => why && out.refused(why));
  }

  // Bumped on each opening: a launch may answer after its palette was closed.
  let opening = 0;
  let launching = false;

  // Stays open until the server answers, so a refusal keeps what was typed.
  async function launch(name: string, mission: string): Promise<void> {
    const { presets } = from().registry;
    const preset = presets?.list.find((each) => each.name === name);
    if (!presets || !preset || launching) return;
    const why = preset.refusal ?? (mission ? null : needsMission(name));
    if (why) {
      state.notice = why;
      return;
    }
    const mine = opening;
    const sent = state.text;
    const session = from().current;
    launching = true;
    const refused = await presets.launch(name, mission).finally(() => (launching = false));
    if (mine !== opening) {
      if (!refused) return;
      if (session) out.unlaunched(session, `/${name} ${mission}`, refused);
      else out.refused(refused);
    } else if (refused) state.notice = refused;
    else if (state.text === sent) out.close();
  }

  function pick(row: Row, resume = false): void {
    const { effect } = row;
    if (resume && !row.resume) return;
    if (effect.type === 'text') return go(effect.text);
    if (effect.type === 'run') return run(effect.line, row.key);
    if (effect.type === 'preset') return void launch(effect.name, effect.mission);
    if (effect.type === 'everywhere') {
      state.search.everywhere = !state.search.everywhere;
      return;
    }
    out.close();
    if (effect.type === 'goto') (resume ? effect.row.resume! : effect.row.run)();
    else if (resume) out.resume(effect.session.id);
    else out.open(effect.session.id, effect.session.report);
  }

  function move(delta: 1 | -1): void {
    const all = rows.value;
    if (all.length === 0) return;
    state.selected = step(all, selected.value, delta)!.key;
    state.armed = null;
  }

  // Back one step, then close.
  function escape(): void {
    let before = state.back.pop();
    while (before !== undefined && before === state.text) before = state.back.pop();
    if (before === undefined) out.close();
    else state.text = before;
  }

  function key(event: PaletteKey): void {
    if (event.isComposing) return;
    const row = selected.value;
    if (event.key === 'Escape') escape();
    else if (event.key === 'Enter' && event.repeat) {
      // A held key must neither confirm nor take a second step's first row.
    } else if (event.key === 'ArrowDown') move(1);
    else if (event.key === 'ArrowUp') move(-1);
    else if (event.key === 'Enter') {
      if (row) pick(row, event.ctrlKey === true || event.metaKey === true);
    } else if (event.key === 'Tab') {
      // The focus stays in the field.
      if (row?.tab && row.tab !== state.text) go(row.tab);
    } else return;
    event.preventDefault();
  }

  return {
    state,
    groups,
    selected,
    pick,
    key,
    escape,
    reset(text: string): void {
      opening++;
      state.back = [];
      state.selected = null;
      state.armed = null;
      state.notice = null;
      state.read = null;
      state.search.everywhere = false;
      state.text = text;
      search();
    },
    stop(): void {
      stopRead();
      stopSearch();
      stopText();
      clearTimeout(timer);
      token++;
    },
  };
}
