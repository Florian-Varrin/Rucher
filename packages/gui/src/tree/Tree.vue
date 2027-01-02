<script setup lang="ts">
import {
  computed,
  nextTick,
  onBeforeUpdate,
  onMounted,
  onUnmounted,
  onUpdated,
  reactive,
  ref,
  watch,
} from 'vue';
import { direction, matchKey } from '../shell/commands.ts';
import { focusComposer } from '../chat/focus.ts';
import { type Chat, threadKey } from '../chat/store.ts';
import type { Desk, SessionRun } from '../desk/store.ts';
import NewSessionRun from './NewSessionRun.vue';
import {
  groupSessions,
  hasModifier,
  holderMark,
  isOpen,
  readGroups,
  rowState,
  type SessionAction,
  sessionActions,
  SESSION_FILTERS,
  type SessionFilter,
  sessionNews,
  timeLabel,
  unreadHint,
  treeOf,
  type TreeSession,
  workspaceChoice,
  writeGroups,
} from './tree.ts';
import { menu, type MenuItem } from '../ui/menu.ts';

const props = defineProps<{ desk: Desk; chat: Chat; workspace?: string }>();
const emit = defineEmits<{ palette: [dormant?: boolean, query?: string] }>();
const state = props.desk.state;

const tree = computed(() => treeOf(state));
const workspaceName = computed(() => workspaceChoice(props.workspace, tree.value));
const sessions = computed(
  () => tree.value.find((workspace) => workspace.name === workspaceName.value)?.sessions ?? [],
);
const filter = ref('');
const show = ref<SessionFilter>('all');
const grouped = computed(() =>
  groupSessions(sessions.value, filter.value, state.selected?.session ?? null, show.value),
);
const root = ref<HTMLElement | null>(null);
const search = ref<HTMLInputElement | null>(null);

const groups = reactive(readGroups(globalThis.localStorage));

const now = ref(new Date());
let clock: ReturnType<typeof setInterval> | undefined;
onMounted(() => (clock = setInterval(() => (now.value = new Date()), 30_000)));
onUnmounted(() => clearInterval(clock));

type Entry =
  | { type: 'session'; session: TreeSession; level: 1 | 2 }
  | { type: 'past' }
  | { type: 'dormant' };

// A filter shows its matches, folded or not.
const pastOpen = computed(
  () => show.value !== 'all' || isOpen(groups, workspaceName.value, 'past'),
);

// A flat list: the past group is a header with its sessions one level below.
const entries = computed<Entry[]>(() => {
  const { recent, past, dormant } = grouped.value;
  return [
    ...recent.map((session): Entry => ({ type: 'session', session, level: 1 })),
    ...(past.length > 0 ? [{ type: 'past' } as Entry] : []),
    ...(pastOpen.value
      ? past.map((session): Entry => ({ type: 'session', session, level: 2 }))
      : []),
    ...(dormant.length > 0 ? [{ type: 'dormant' } as Entry] : []),
  ];
});

function togglePast(open?: boolean): void {
  groups[`${workspaceName.value}/past`] = open ?? !pastOpen.value;
  writeGroups(globalThis.localStorage, { ...groups });
}

const creating = reactive({
  open: false,
  name: '',
  temp: false,
  busy: false,
  error: null as string | null,
  run: {} as SessionRun,
  held: false,
});

function openNew(): void {
  Object.assign(creating, {
    open: true,
    name: '',
    temp: false,
    busy: false,
    error: null,
    run: {},
  });
  focusName();
}

function focusName(): void {
  void nextTick(() =>
    root.value
      ?.closest('nav')
      ?.querySelector<HTMLInputElement>('[data-testid="new-session-name"]')
      ?.focus(),
  );
}

// The tree's one tab stop: the selected row, else the first.
function focus(): void {
  const rows = items();
  (rows.find((item) => item.tabIndex === 0) ?? rows[0])?.focus();
}

// What was searched before is selected, so typing replaces it.
function focusSearch(): void {
  search.value?.focus();
  search.value?.select();
}

// A held Ctrl+F repeats into the field it has just focused, where it would open the browser's find.
function swallowRepeat(event: KeyboardEvent): void {
  if (event.repeat && matchKey({ code: 'KeyF', mod: true }, event)) event.preventDefault();
}

defineExpose({ focus, focusSearch, openNew });

function closeNew(): void {
  creating.open = false;
  root.value?.querySelector<HTMLElement>('[role="treeitem"]')?.focus();
}

async function createSession(): Promise<void> {
  const name = creating.name.trim();
  if (creating.busy || creating.held || !workspaceName.value || !(name || creating.temp)) return;
  creating.busy = true;
  creating.error = null;
  try {
    await props.desk.createSession(workspaceName.value, name, creating.temp, creating.run);
    creating.open = false;
    void focusComposer();
  } catch (error) {
    creating.error = (error as Error).message;
    // The field was disabled meanwhile, which lost its focus.
    focusName();
  } finally {
    creating.busy = false;
  }
}

async function act(run: () => Promise<void>): Promise<void> {
  state.error = null;
  try {
    await run();
  } catch (error) {
    state.error = (error as Error).message;
  }
}

// What the server says a detach would interrupt, kept until answered.
const detaching = ref<{ session: string; text: string } | null>(null);

function detach(session: string, confirmed = false): void {
  detaching.value = null;
  void act(async () => {
    const text = await props.desk.detachSession(session, confirmed);
    if (text) detaching.value = { session, text };
  });
}

// A row has no button: the key asks in the row, then a second press acts.
const confirm = ref<{ session: string; key: 'c' | 'a' } | null>(null);
const CONFIRMS = {
  c: 'Press c again to close and stop its agents',
  a: 'Press a again to archive and clean its worktrees',
} as const;

function ask(session: string, key: 'c' | 'a', run: () => Promise<void>): void {
  if (confirm.value?.session !== session || confirm.value.key !== key) {
    confirm.value = { session, key };
    return;
  }
  confirm.value = null;
  void act(run);
}

const renaming = ref<{ session: string; name: string } | null>(null);
// A name that did not go, for the next rename to start from.
const unsentNames = new Map<string, string>();

const rowOf = (session: string) =>
  root.value?.querySelector<HTMLElement>(`[data-session="${session}"]`);

function startRename(session: TreeSession): void {
  renaming.value = { session: session.id, name: unsentNames.get(session.id) ?? session.name };
  void nextTick(() => {
    const input = rowOf(session.id)?.querySelector('input');
    input?.focus();
    input?.select();
  });
}

function endRename(refocus: boolean): void {
  const session = renaming.value?.session;
  renaming.value = null;
  if (refocus && session) void nextTick(() => rowOf(session)?.focus());
}

function cancelRename(): void {
  if (renaming.value) unsentNames.delete(renaming.value.session);
  endRename(true);
}

// A refresh may move the row being renamed, which takes the focus from its field.
let patching = false;
let typing: { start: number | null; end: number | null } | null = null;
const renameField = () => root.value?.querySelector<HTMLInputElement>('input.rename');

onBeforeUpdate(() => {
  patching = true;
  const field = renameField();
  typing =
    field && field === document.activeElement
      ? { start: field.selectionStart, end: field.selectionEnd }
      : null;
});

onUpdated(() => {
  patching = false;
  if (!renaming.value) return;
  const field = renameField();
  // The row is gone: folded or filtered away.
  if (!field) renaming.value = null;
  else if (typing && field !== document.activeElement) {
    field.focus();
    field.setSelectionRange(typing.start, typing.end);
  }
});

// Only a focus the user takes elsewhere in the app gives the edit up, not another window.
function renameBlur(): void {
  if (patching || !document.hasFocus()) return;
  endRename(false);
}

function rename(session: TreeSession): void {
  const current = renaming.value;
  if (!current) return;
  const name = current.name.trim();
  endRename(true);
  unsentNames.delete(session.id);
  if (!name || name === session.name) return;
  void act(async () => {
    try {
      await props.desk.renameSession(session.id, name);
    } catch (error) {
      unsentNames.set(session.id, name);
      throw error;
    }
  });
}

function menuItem(session: TreeSession, action: SessionAction): MenuItem {
  const { id } = session;
  switch (action) {
    case 'done': {
      // Read as the menu shows, so an open one follows the session.
      const can = () => tree.value.flatMap((w) => w.sessions).find((s) => s.id === id)?.can;
      return {
        id: action,
        label: 'Done',
        get disabled() {
          return can()?.done !== true;
        },
        get reason() {
          return can()?.doneBlocked;
        },
        run: () => act(() => props.desk.doneSession(id)),
      };
    }
    case 'hide':
      return { id: action, label: 'Hide', run: () => act(() => props.desk.hideSession(id)) };
    case 'pin':
      return { id: action, label: 'Pin', run: () => act(() => props.desk.pinSession(id)) };
    case 'unpin':
      return { id: action, label: 'Unpin', run: () => act(() => props.desk.unpinSession(id)) };
    case 'rename':
      return { id: action, label: 'Rename', run: () => startRename(session) };
    case 'detach': {
      const can = () => tree.value.flatMap((w) => w.sessions).find((s) => s.id === id)?.can;
      return {
        id: action,
        label: 'Detach',
        get disabled() {
          return can()?.detach !== true;
        },
        get reason() {
          return can()?.detachBlocked;
        },
        run: () => detach(id),
      };
    }
    case 'archive':
      return {
        id: action,
        label: 'Archive',
        confirm: 'Confirm: archive and clean its worktrees',
        run: () => act(() => props.desk.archiveSession(id)),
      };
  }
}

function openMenu(session: TreeSession, target: Element, x: number, y: number): void {
  const items = sessionActions(session.can).map((action) => menuItem(session, action));
  menu.open({ items, x, y, target });
}

function contextMenu(event: MouseEvent, session: TreeSession): void {
  const target = event.target as Element;
  // The name being edited keeps the menu of a field.
  if (target.closest('input')) return;
  event.preventDefault();
  event.stopPropagation();
  // A menu asked for by a key may come with no point.
  const box = (event.currentTarget as Element).getBoundingClientRect();
  const pointed = event.clientX !== 0 || event.clientY !== 0;
  openMenu(
    session,
    target,
    pointed ? event.clientX : box.left,
    pointed ? event.clientY : box.bottom,
  );
}

function moreMenu(event: MouseEvent, session: TreeSession): void {
  const button = event.currentTarget as Element;
  const box = button.getBoundingClientRect();
  openMenu(session, button, box.left, box.bottom);
}

function isUnread(session: string, agent: string | null): boolean {
  return props.chat.seen.unread(threadKey({ session, agent }));
}

function arrivedAt(session: string, agent: string | null): string | undefined {
  return props.chat.seen.last(threadKey({ session, agent }))?.arrived;
}

function rowNews(session: TreeSession) {
  return sessionNews(
    session,
    (agent) => arrivedAt(session.id, agent),
    props.chat.seen.sessionOpened(session.id),
    (agent) => isUnread(session.id, agent),
  );
}

function rowUnread(session: TreeSession): boolean {
  const news = rowNews(session);
  return news.own || news.agents.length > 0;
}

function rowUnreadHint(session: TreeSession): string {
  const news = rowNews(session);
  return unreadHint(news.own, news.agents);
}

const windowPresent = () => document.visibilityState === 'visible' && document.hasFocus();

function openSelected(): void {
  const session = state.selected?.session;
  if (session) props.chat.seen.openSession(session, new Date().toISOString());
}

function openSelectedIfPresent(): void {
  if (windowPresent()) openSelected();
}

watch(
  () => state.selected?.session,
  (session) => {
    if (session) openSelected();
  },
  { immediate: true },
);

watch(
  () => {
    const id = state.selected?.session;
    if (!id) return '';
    const session = sessions.value.find((each) => each.id === id);
    const agents = session?.view
      ? [
          ...session.view.agents.map((agent) => agent.name),
          ...session.view.jobs.flatMap((job) => job.finished.map((done) => done.name)),
        ]
      : [];
    return [null, ...agents].map((agent) => arrivedAt(id, agent) ?? '').join('\n');
  },
  () => openSelectedIfPresent(),
);

onMounted(() => {
  window.addEventListener('focus', openSelectedIfPresent);
  document.addEventListener('visibilitychange', openSelectedIfPresent);
});
onUnmounted(() => {
  window.removeEventListener('focus', openSelectedIfPresent);
  document.removeEventListener('visibilitychange', openSelectedIfPresent);
});

function isSelected(session: string): boolean {
  return state.selected?.session === session;
}

// A past session with nothing going on takes one line.
function isShort(session: TreeSession, level: 1 | 2): boolean {
  return level === 2 && !session.settling && !session.saying && rowState(session).tone === 'idle';
}

function selectSession(session: TreeSession): void {
  props.desk.select({ session: session.id, agent: null });
}

// One tab stop for the whole tree: the selected item, or the first row.
const selectedRendered = computed(() =>
  entries.value.some(
    (entry) => entry.type === 'session' && entry.session.id === state.selected?.session,
  ),
);

function tabIndex(session: string | null, first = false): 0 | -1 {
  if (selectedRendered.value) return session !== null && isSelected(session) ? 0 : -1;
  return first ? 0 : -1;
}

function items(): HTMLElement[] {
  return [...(root.value?.querySelectorAll<HTMLElement>('[role="treeitem"]') ?? [])];
}

function key(
  event: KeyboardEvent,
  toggle: ((open?: boolean) => void) | null,
  select?: () => void,
  session?: TreeSession,
): void {
  if (hasModifier(event)) return;
  const all = items();
  const current = all.indexOf(event.currentTarget as HTMLElement);
  const focus = (index: number) => all[Math.max(0, Math.min(all.length - 1, index))]?.focus();
  if (event.key !== 'c' && event.key !== 'a') confirm.value = null;
  const way = direction(event);
  switch (way ?? event.key) {
    case 'down':
      focus(current + 1);
      break;
    case 'up':
      focus(current - 1);
      break;
    case 'Home':
      focus(0);
      break;
    case 'End':
      focus(all.length - 1);
      break;
    case 'right':
      toggle?.(true);
      break;
    case 'left':
      toggle?.(false);
      break;
    case 'Enter':
    case ' ':
      if (select) select();
      else toggle?.();
      break;
    case 'n':
      openNew();
      break;
    case 'r':
      if (!session?.can.resume) return;
      void act(() => props.desk.resumeSession(session.id));
      break;
    case 'c':
      if (!session?.can.close) return;
      ask(session.id, 'c', () => props.desk.closeSession(session.id));
      break;
    case 'a':
      if (!session?.can.archive) return;
      ask(session.id, 'a', () => props.desk.archiveSession(session.id));
      break;
    default:
      return;
  }
  event.preventDefault();
  event.stopPropagation();
}
</script>

<template>
  <nav class="tree" aria-label="Sessions" data-testid="tree">
    <div class="top">
      <div class="title">
        <h2>Sessions</h2>
        <button
          type="button"
          class="new"
          :aria-label="`New session in ${workspaceName}`"
          title="New session (n)"
          :data-testid="`new-session-${workspaceName}`"
          :disabled="desk.state.connection !== 'open' || !workspaceName"
          @click="openNew"
        >
          +
        </button>
      </div>
      <div class="search">
        <button
          type="button"
          class="find"
          data-testid="tree-find"
          aria-label="Find a session"
          title="Find a session (Ctrl+K)"
          @click="emit('palette', false, `?${filter}`)"
        >
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <circle cx="7" cy="7" r="4.5" />
            <path d="M10.5 10.5L14 14" />
          </svg>
        </button>
        <input
          ref="search"
          v-model="filter"
          type="search"
          placeholder="Search sessions"
          aria-label="Filter sessions by name"
          aria-keyshortcuts="Control+F Meta+F"
          data-testid="tree-filter"
          @keydown="swallowRepeat"
          @keydown.enter.exact.prevent="emit('palette', false, `?${filter}`)"
        />
      </div>
      <div class="filters" role="group" aria-label="Sessions shown">
        <button
          v-for="choice in SESSION_FILTERS"
          :key="choice.id"
          type="button"
          :aria-pressed="show === choice.id"
          :data-testid="`tree-show-${choice.id}`"
          @click="show = choice.id"
        >
          {{ choice.label }}
        </button>
      </div>
      <form
        v-if="creating.open"
        class="new-session"
        :aria-label="`New session in ${workspaceName}`"
        data-testid="new-session-form"
        @submit.prevent="createSession"
        @keydown.esc.stop.prevent="closeNew"
      >
        <input
          v-model="creating.name"
          type="text"
          :placeholder="creating.temp ? 'Name (optional)' : 'Name'"
          aria-label="Session name"
          data-testid="new-session-name"
          :disabled="creating.busy"
        />
        <div class="lasting" role="group" aria-label="How long the session is kept">
          <button
            v-for="temp in [false, true]"
            :key="String(temp)"
            type="button"
            :aria-pressed="creating.temp === temp"
            :disabled="creating.busy"
            :data-testid="temp ? 'new-session-temp' : 'new-session-named'"
            @click="creating.temp = temp"
          >
            {{ temp ? 'Temporary' : 'Named' }}
          </button>
        </div>
        <NewSessionRun
          v-model="creating.run"
          v-model:held="creating.held"
          :desk="desk"
          :workspace="workspaceName!"
          :disabled="creating.busy"
        />
        <button
          type="submit"
          data-testid="new-session-create"
          :disabled="creating.busy || creating.held || !(creating.name.trim() || creating.temp)"
        >
          Create
        </button>
        <button type="button" data-testid="new-session-cancel" @click="closeNew">Cancel</button>
        <p v-if="creating.error" class="error" role="alert" data-testid="new-session-error">
          {{ creating.error }}
        </p>
      </form>
    </div>
    <ul ref="root" role="tree" aria-label="Sessions">
      <template
        v-for="entry in entries"
        :key="entry.type === 'session' ? entry.session.id : entry.type"
      >
        <li
          v-if="entry.type === 'past'"
          role="treeitem"
          aria-level="1"
          :aria-expanded="pastOpen"
          aria-label="Past sessions"
          :tabindex="tabIndex(null, entry === entries[0])"
          data-testid="tree-group-past"
          aria-keyshortcuts="n"
          @keydown.self="key($event, togglePast)"
        >
          <div class="row group past" @click="togglePast()">
            <span aria-hidden="true">{{ pastOpen ? '▾' : '▸' }}</span>
            <span class="name">Past</span>
            <span>{{ grouped.past.length }}</span>
          </div>
        </li>
        <li
          v-else-if="entry.type === 'dormant'"
          role="treeitem"
          aria-level="1"
          aria-label="Dormant sessions"
          :tabindex="-1"
          data-testid="tree-dormant"
          @keydown.self="key($event, null, () => emit('palette', true))"
        >
          <div class="row group" @click="emit('palette', true)">
            <span class="name">{{ grouped.dormant.length }} dormant</span>
          </div>
        </li>
        <template v-else>
          <li
            v-for="session in [entry.session]"
            :key="session.id"
            role="treeitem"
            :aria-level="entry.level"
            :class="{ indented: entry.level === 2 }"
            :aria-selected="isSelected(session.id)"
            :aria-label="`Session ${session.name}, ${session.saying ?? rowState(session).text}${rowUnread(session) ? ', unread' : ''}`"
            :tabindex="tabIndex(session.id, entry === entries[0])"
            :data-testid="`tree-session-${session.name}`"
            :data-session="session.id"
            aria-keyshortcuts="r c a Shift+F10"
            @contextmenu="contextMenu($event, session)"
            @keydown.self="key($event, null, () => selectSession(session), session)"
            @blur="confirm = null"
          >
            <div
              class="row session"
              :class="[
                rowState(session).tone,
                { selected: isSelected(session.id), short: isShort(session, entry.level) },
              ]"
              @click="selectSession(session)"
            >
              <div class="line">
                <input
                  v-if="renaming?.session === session.id"
                  v-model="renaming.name"
                  type="text"
                  class="rename"
                  aria-label="Session name"
                  data-testid="tree-rename"
                  @click.stop
                  @keydown.enter.exact.prevent="rename(session)"
                  @keydown.esc.stop.prevent="cancelRename"
                  @blur="renameBlur"
                />
                <span
                  v-if="session.pinned"
                  class="pin"
                  role="img"
                  title="Pinned"
                  aria-label="Pinned"
                  data-testid="tree-pinned"
                >
                  <svg viewBox="0 0 16 16" aria-hidden="true">
                    <path d="M5 2h6l-1 1v4l2 3H4l2-3V3zM8 10v4" />
                  </svg>
                </span>
                <span v-if="renaming?.session !== session.id" class="name" :title="session.title">{{
                  session.name
                }}</span>
                <span
                  v-if="rowUnread(session)"
                  class="unread"
                  :title="rowUnreadHint(session)"
                  data-testid="tree-unread"
                  aria-hidden="true"
                ></span>
                <span v-if="session.temp" class="tmp" data-testid="tree-tmp">tmp</span>
                <template v-for="mark in [holderMark(session)]" :key="mark?.text">
                  <span
                    v-if="mark && session.holder !== 'server'"
                    class="holder"
                    role="img"
                    :title="mark.title"
                    :aria-label="mark.title"
                    data-testid="tree-holder"
                    >{{ mark.text }}</span
                  >
                </template>
                <span v-if="isShort(session, entry.level)" class="time" data-testid="tree-time">{{
                  timeLabel(session.lastActiveAt, now)
                }}</span>
                <button
                  v-if="sessionActions(session.can).length > 0"
                  type="button"
                  class="more"
                  tabindex="-1"
                  aria-haspopup="menu"
                  :aria-label="`Actions on ${session.name}`"
                  :data-testid="`tree-more-${session.name}`"
                  @click.stop="moreMenu($event, session)"
                >
                  …
                </button>
              </div>
              <div
                v-if="!isShort(session, entry.level)"
                class="line state"
                :class="rowState(session).tone"
              >
                <span
                  class="dot"
                  :class="rowState(session).tone"
                  :title="session.settling ? session.mode : `${session.activity} · ${session.mode}`"
                  data-testid="tree-attach"
                  aria-hidden="true"
                ></span>
                <span
                  class="name"
                  :data-testid="session.waiting > 0 ? 'tree-waiting' : 'tree-state'"
                  >{{ session.saying ?? rowState(session).text }}</span
                >
                <span class="time" data-testid="tree-time">{{
                  timeLabel(session.lastActiveAt, now)
                }}</span>
              </div>
              <div
                v-if="confirm?.session === session.id"
                class="confirm"
                role="alert"
                data-testid="tree-confirm"
              >
                {{ CONFIRMS[confirm.key] }}
              </div>
              <div
                v-if="detaching?.session === session.id"
                class="confirm"
                role="alertdialog"
                :aria-label="detaching.text"
                data-testid="tree-detach"
                @click.stop
                @keydown.esc.stop.prevent="detaching = null"
              >
                <p>{{ detaching.text }}</p>
                <button
                  type="button"
                  data-testid="tree-detach-confirm"
                  @click="detach(session.id, true)"
                >
                  Detach
                </button>
                <button type="button" data-testid="tree-detach-cancel" @click="detaching = null">
                  Cancel
                </button>
              </div>
            </div>
          </li>
        </template>
      </template>
    </ul>
  </nav>
</template>

<style scoped>
.tree {
  height: 100%;
  overflow: auto;
  background: var(--panel);
}
.top {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 16px 12px 0;
}
.title,
.search,
.filters {
  display: flex;
  align-items: center;
}
.title {
  padding: 8px 10px 14px;
}
h2 {
  flex: 1;
  margin: 0;
  font-size: var(--fs-title);
  font-weight: 600;
}
.search {
  gap: 8px;
  height: 40px;
  box-sizing: border-box;
  padding: 0 10px;
  border: 1px solid var(--field-border);
  border-radius: 8px;
  background: var(--field);
  color: var(--muted);
  font-size: var(--fs-l);
}
.search:focus-within {
  border-color: var(--focus);
}
.search input {
  flex: 1;
  min-width: 0;
  padding: 0;
  border: 0;
  outline: none;
  background: none;
}
.search input::placeholder {
  color: var(--muted);
}
.filters {
  gap: 2px;
  padding: 6px 0 8px;
  margin-bottom: 4px;
}
button {
  border: 0;
  background: none;
  color: var(--muted);
}
button:hover:not(:disabled) {
  color: var(--fg-strong);
}
.new {
  padding: 0 6px;
  font-size: var(--fs-title);
  line-height: 1;
}
.find {
  flex: none;
  display: flex;
  padding: 0;
}
.find svg {
  width: 16px;
  height: 16px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.5;
  stroke-linecap: round;
}
.filters button {
  height: 32px;
  padding: 0 8px;
  border-radius: 8px;
  font-size: var(--fs);
}
.filters button[aria-pressed='true'] {
  background: var(--selected);
  color: var(--fg-strong);
}
.new-session {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin-bottom: 12px;
  font-size: var(--fs);
}
.new-session input[type='text'] {
  flex: 1 0 100%;
  min-width: 0;
  height: 40px;
  box-sizing: border-box;
  padding: 0 10px;
  border-color: var(--field-border);
  border-radius: 8px;
  font-size: var(--fs-l);
}
.new-session .lasting {
  display: flex;
  flex: 1 0 100%;
  gap: 4px;
  padding: 4px 0;
}
.new-session input::placeholder {
  color: var(--muted);
}
.new-session input[type='text']:focus {
  border-color: var(--focus);
  outline: none;
}
.new-session button {
  height: 32px;
  padding: 0 10px;
  border-radius: 8px;
}
.new-session .lasting button {
  height: auto;
  padding: 1px 8px;
  border: 1px solid var(--muted);
  border-radius: 6px;
}
.new-session .lasting button[aria-pressed='true'] {
  border-color: var(--focus);
  background: var(--selected);
  color: var(--fg-strong);
  font-weight: 600;
}
.new-session .error {
  flex-basis: 100%;
  margin: 0;
  color: var(--danger);
}
ul {
  display: flex;
  flex-direction: column;
  gap: 4px;
  list-style: none;
  margin: 0;
  padding: 0 12px 8px;
}
[role='treeitem']:focus-visible {
  outline: none;
}
[role='treeitem']:focus-visible > .row {
  outline: 2px solid var(--focus);
  outline-offset: -2px;
}
.row {
  padding: 8px 10px;
  border-radius: 8px;
  cursor: pointer;
}
.row:hover {
  background: var(--hover);
}
.row.selected {
  background: var(--selected);
}
.line,
.group {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.session.idle .line:first-child {
  color: var(--muted);
}
.session.selected .line:first-child .name {
  font-weight: 500;
}
.line.state {
  font-size: var(--fs);
  color: var(--muted);
}
.line.state.waiting {
  color: var(--accent);
}
.dot {
  box-sizing: border-box;
  width: 8px;
  height: 8px;
  flex: none;
  border-radius: 50%;
  border: 1px solid var(--muted-2);
}
.dot.waiting {
  border-color: var(--accent);
  background: var(--accent);
}
.dot.running {
  border-color: var(--fg-2);
  background: var(--fg-2);
}
.time {
  flex: none;
  font-size: var(--fs);
  color: var(--muted);
}
.unread {
  width: 7px;
  height: 7px;
  flex: none;
  border-radius: 50%;
  background: var(--unread);
}
.pin {
  display: flex;
  flex: none;
  color: var(--muted);
}
.pin svg {
  width: 12px;
  height: 12px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.4;
  stroke-linejoin: round;
}
.holder,
.tmp {
  flex: none;
  font-family: var(--mono);
  font-size: var(--fs-xs);
  color: var(--muted);
}
button.more {
  flex: none;
  padding: 0 4px;
  line-height: 1;
  opacity: 0;
}
.row:hover .more,
.row.selected .more,
[role='treeitem']:focus-visible .more {
  opacity: 1;
}
.rename {
  flex: 1;
  min-width: 0;
  padding: 0 4px;
}
.confirm {
  font-size: var(--fs);
  color: var(--warning);
}
.confirm p {
  margin: 4px 0;
}
.confirm button {
  margin-right: 6px;
}
.group {
  color: var(--muted);
  font-size: var(--fs-l);
}
.past {
  margin-top: 8px;
  padding: 10px;
}
.indented .row {
  padding-left: 30px;
  font-size: var(--fs-l);
}
.indented .row.short {
  padding-top: 6px;
  padding-bottom: 6px;
  color: var(--muted);
}
</style>
