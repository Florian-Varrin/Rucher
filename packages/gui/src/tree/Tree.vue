<script setup lang="ts">
import { computed, nextTick, reactive, ref } from 'vue';
import {
  activityLine,
  agentWorks,
  COMPACTING,
  contextOf,
  isCompacting,
  runnerOf,
} from '../chat/activity.ts';
import { type Chat, threadKey } from '../chat/store.ts';
import { statusLine } from '../desk/context.ts';
import { type AgentView, mainLine, statusEmoji } from '../desk/status.ts';
import type { Desk } from '../desk/store.ts';
import {
  agentMeta,
  groupSessions,
  holderMark,
  isOpen,
  mainRunTag,
  readGroups,
  sessionUnread,
  timeLabel,
  treeOf,
  workspaceChoice,
  type TreeSession,
  writeGroups,
  hasModifier,
} from './tree.ts';

const props = defineProps<{ desk: Desk; chat: Chat; workspace?: string }>();
const emit = defineEmits<{ palette: [dormant?: boolean] }>();
const state = props.desk.state;

const workspaceName = computed(() => workspaceChoice(props.workspace, treeOf(state)));
const sessions = computed(
  () => treeOf(state).find((workspace) => workspace.name === workspaceName.value)?.sessions ?? [],
);
const filter = ref('');
const grouped = computed(() =>
  groupSessions(sessions.value, filter.value, state.selected?.session ?? null),
);
const root = ref<HTMLElement | null>(null);

const groups = reactive(readGroups(globalThis.localStorage));
const folded = reactive(new Set<string>());

type Entry =
  | { type: 'session'; session: TreeSession; level: 1 | 2 }
  | { type: 'past' }
  | { type: 'dormant' };

const pastOpen = computed(() => isOpen(groups, workspaceName.value, 'past'));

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
  busy: false,
  error: null as string | null,
});

function openNew(): void {
  Object.assign(creating, { open: true, name: '', busy: false, error: null });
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

defineExpose({ focus });

function closeNew(): void {
  creating.open = false;
  root.value?.querySelector<HTMLElement>('[role="treeitem"]')?.focus();
}

async function createSession(): Promise<void> {
  if (creating.busy || !workspaceName.value) return;
  creating.busy = true;
  creating.error = null;
  try {
    await props.desk.createSession(workspaceName.value, creating.name.trim() || undefined);
    creating.open = false;
  } catch (error) {
    creating.error = (error as Error).message;
  } finally {
    creating.busy = false;
  }
}

// From agent.status while its runner works, worded from what its thread shows.
function agentActivity(session: string, agent: string): string | null {
  return activityLine(
    props.chat.threads[threadKey({ session, agent })],
    agentWorks(state, session, agent),
    runnerOf(state, session, agent)?.permissions[0],
    isCompacting(state, session, agent),
  );
}

async function resume(session: string): Promise<void> {
  try {
    await props.desk.resumeSession(session);
  } catch (error) {
    state.error = (error as Error).message;
  }
}

// Closing stops the session's agents: the first press asks, the second closes.
const confirmClose = ref<string | null>(null);

async function close(session: string): Promise<void> {
  if (confirmClose.value !== session) {
    confirmClose.value = session;
    return;
  }
  confirmClose.value = null;
  try {
    await props.desk.closeSession(session);
  } catch (error) {
    state.error = (error as Error).message;
  }
}

// Archiving cleans the session for good: the first press asks, the second archives.
const confirmArchive = ref<string | null>(null);

async function archive(session: string): Promise<void> {
  if (confirmArchive.value !== session) {
    confirmArchive.value = session;
    return;
  }
  confirmArchive.value = null;
  try {
    await props.desk.archiveSession(session);
  } catch (error) {
    state.error = (error as Error).message;
  }
}

function isUnread(session: string, agent: string | null): boolean {
  return props.chat.seen.unread(threadKey({ session, agent }));
}

function rowUnread(session: TreeSession): boolean {
  return sessionUnread(session, showChildren(session), (agent) => isUnread(session.id, agent));
}

function dotTitle(session: TreeSession): string {
  return `${session.activity} · ${session.mode}`;
}

function isSelected(session: string, agent: string | null): boolean {
  return state.selected?.session === session && state.selected.agent === agent;
}

function inSession(session: string): boolean {
  return state.selected?.session === session;
}

function hasChildren(session: TreeSession): boolean {
  return (session.view?.agents.length ?? 0) > 0;
}

function showChildren(session: TreeSession): boolean {
  return hasChildren(session) && inSession(session.id) && !folded.has(session.id);
}

// The session row stands for its main, and for the open agent while its row is folded away.
function isHighlighted(session: TreeSession): boolean {
  return isSelected(session.id, null) || (inSession(session.id) && !showChildren(session));
}

function toggleSession(session: TreeSession, open?: boolean): void {
  const shouldOpen = open ?? folded.has(session.id);
  if (shouldOpen) folded.delete(session.id);
  else folded.add(session.id);
}

function selectSession(session: TreeSession): void {
  folded.delete(session.id);
  props.desk.select({ session: session.id, agent: null });
}

function details(session: string, agent: AgentView): { id: string; text: string }[] {
  const meta = agentMeta(agent);
  const shows = agent.status === 'running' || isCompacting(state, session, agent.name);
  const activity = shows ? agentActivity(session, agent.name) : null;
  return [
    { id: 'tree-meta', text: meta },
    { id: 'tree-activity', text: activity ?? '' },
  ].filter((part) => part.text);
}

function mainDetails(session: TreeSession): { id: string; text: string }[] {
  const run = mainRunTag(
    session.view,
    state.sessions.find((item) => item.id === session.id),
  );
  return [
    { id: 'tree-main-run', text: run ?? '' },
    {
      id: 'tree-main-context',
      text: statusLine({ gauge: contextOf(state, session.id, null) }),
    },
    {
      id: 'tree-main-activity',
      text: isCompacting(state, session.id, null)
        ? COMPACTING
        : mainLine(session.view ?? { main: null, turn: null }).text,
    },
  ].filter((part) => part.text);
}

// One tab stop for the whole tree: the selected item, or the first row.
const selectedRendered = computed(() => {
  const target = state.selected;
  if (!target) return false;
  return entries.value.some(
    (entry) =>
      entry.type === 'session' &&
      entry.session.id === target.session &&
      (target.agent === null ||
        (showChildren(entry.session) &&
          entry.session.view?.agents.some((agent) => agent.name === target.agent))),
  );
});

function tabIndex(session: string | null, agent: string | null, first = false): 0 | -1 {
  if (selectedRendered.value) return session !== null && isSelected(session, agent) ? 0 : -1;
  return first ? 0 : -1;
}

function items(): HTMLElement[] {
  return [...(root.value?.querySelectorAll<HTMLElement>('[role="treeitem"]') ?? [])].filter(
    (item) => item.offsetParent !== null,
  );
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
  if (event.key !== 'c') confirmClose.value = null;
  if (event.key !== 'a') confirmArchive.value = null;
  switch (event.key) {
    case 'ArrowDown':
      focus(current + 1);
      break;
    case 'ArrowUp':
      focus(current - 1);
      break;
    case 'Home':
      focus(0);
      break;
    case 'End':
      focus(all.length - 1);
      break;
    case 'ArrowRight':
      toggle?.(true);
      break;
    case 'ArrowLeft':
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
      if (session?.can.resume) void resume(session.id);
      else return;
      break;
    case 'c':
      if (session?.can.close) void close(session.id);
      else return;
      break;
    case 'a':
      if (session?.can.archive) void archive(session.id);
      else return;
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
      <button type="button" class="find" data-testid="tree-find" @click="emit('palette')">
        <span>find a session…</span><kbd>ctrl+k</kbd>
      </button>
      <div class="tools">
        <input
          v-model="filter"
          type="search"
          placeholder="filter"
          aria-label="Filter sessions by name"
          data-testid="tree-filter"
        />
        <button
          type="button"
          class="new"
          :aria-label="`New session in ${workspaceName}`"
          title="New session (n)"
          :data-testid="`new-session-${workspaceName}`"
          :disabled="desk.state.connection !== 'open' || !workspaceName"
          @click="openNew"
        >
          + session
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
          placeholder="Name (optional)"
          aria-label="Session name, optional"
          data-testid="new-session-name"
          :disabled="creating.busy"
        />
        <button type="submit" data-testid="new-session-create" :disabled="creating.busy">
          Create
        </button>
        <button type="button" data-testid="new-session-cancel" @click="closeNew">Cancel</button>
        <p v-if="creating.error" class="error" role="alert" data-testid="new-session-error">
          {{ creating.error }}
        </p>
      </form>
    </div>
    <ul ref="root" role="tree" aria-label="Sessions and agents">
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
          :tabindex="tabIndex(null, null, entry === entries[0])"
          data-testid="tree-group-past"
          aria-keyshortcuts="n"
          @keydown.self="key($event, togglePast)"
        >
          <div class="row group" @click="togglePast()">
            <span class="chevron" aria-hidden="true">{{ pastOpen ? '▾' : '▸' }}</span>
            <span class="label">Past ({{ grouped.past.length }})</span>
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
          <div class="row group dormant" @click="emit('palette', true)">
            <span class="label">{{ grouped.dormant.length }} dormant</span>
          </div>
        </li>
        <template v-else>
          <li
            v-for="session in [entry.session]"
            :key="session.id"
            role="treeitem"
            :aria-level="entry.level"
            :class="{ indented: entry.level === 2 }"
            :aria-expanded="hasChildren(session) ? showChildren(session) : undefined"
            :aria-selected="isSelected(session.id, null)"
            :aria-label="`Session ${session.title}${rowUnread(session) ? ', unread' : ''}`"
            :tabindex="tabIndex(session.id, null, entry === entries[0])"
            :data-testid="`tree-session-${session.name}`"
            aria-keyshortcuts="r c a"
            @keydown.self="
              key(
                $event,
                (open) => toggleSession(session, open),
                () => selectSession(session),
                session,
              )
            "
          >
            <div
              class="row session"
              :class="{ selected: isHighlighted(session) }"
              @click="selectSession(session)"
            >
              <div class="line">
                <span
                  class="dot"
                  :class="session.activity"
                  :title="dotTitle(session)"
                  data-testid="tree-attach"
                  aria-hidden="true"
                ></span>
                <span class="name">{{ session.title }}</span>
                <span
                  v-if="rowUnread(session)"
                  class="unread"
                  title="Unread messages"
                  data-testid="tree-unread"
                  aria-hidden="true"
                ></span>
                <span v-if="session.temp" class="tmp" data-testid="tree-tmp">tmp</span>
                <template v-for="mark in [holderMark(session)]" :key="mark?.text">
                  <span
                    v-if="mark"
                    class="holder"
                    role="img"
                    :title="mark.title"
                    :aria-label="mark.title"
                    data-testid="tree-holder"
                    >{{ mark.text }}</span
                  >
                </template>
                <span class="actions">
                  <button
                    v-if="session.can.resume"
                    type="button"
                    class="session-action"
                    tabindex="-1"
                    :data-testid="`resume-session-${session.name}`"
                    :aria-label="`Resume ${session.title}`"
                    @click.stop="resume(session.id)"
                  >
                    Resume
                  </button>
                  <button
                    v-if="session.can.archive"
                    type="button"
                    class="session-action"
                    tabindex="-1"
                    :data-testid="`archive-session-${session.name}`"
                    :aria-label="
                      confirmArchive === session.id
                        ? `Archive ${session.title} and clean its worktrees?`
                        : `Archive ${session.title}`
                    "
                    @click.stop="archive(session.id)"
                    @blur="confirmArchive = null"
                  >
                    {{
                      confirmArchive === session.id ? 'Archive and clean its worktrees?' : 'Archive'
                    }}
                  </button>
                  <button
                    v-if="session.can.close"
                    type="button"
                    class="session-action"
                    tabindex="-1"
                    :data-testid="`close-session-${session.name}`"
                    :aria-label="
                      confirmClose === session.id
                        ? `Close ${session.title} and stop its agents?`
                        : `Close ${session.title}`
                    "
                    @click.stop="close(session.id)"
                    @blur="confirmClose = null"
                  >
                    {{ confirmClose === session.id ? 'Close and stop its agents?' : 'Close' }}
                  </button>
                </span>
                <span class="time" data-testid="tree-time">{{
                  timeLabel(session.lastActiveAt)
                }}</span>
                <span
                  v-if="session.view?.waiting.length"
                  class="badge"
                  :aria-label="`${session.view.waiting.length} waiting on supervisor`"
                  data-testid="tree-waiting"
                  >{{ session.view.waiting.length }} !</span
                >
              </div>
              <div
                class="main"
                data-testid="tree-main-details"
                :title="
                  mainDetails(session)
                    .map((part) => part.text)
                    .join(' · ')
                "
              >
                <template v-for="(part, index) in mainDetails(session)" :key="part.id"
                  ><template v-if="index > 0"> · </template
                  ><span :data-testid="part.id">{{ part.text }}</span></template
                >
              </div>
            </div>
            <ul v-if="showChildren(session)" role="group">
              <li
                v-for="agent in session.view?.agents ?? []"
                :key="agent.id"
                role="treeitem"
                aria-level="3"
                :aria-selected="isSelected(session.id, agent.name)"
                :aria-label="`Agent ${agent.name}, ${agent.kind}, ${agent.status}${isUnread(session.id, agent.name) ? ', unread' : ''}`"
                :tabindex="tabIndex(session.id, agent.name)"
                :data-testid="`tree-agent-${agent.name}`"
                :data-status="agent.status"
                @keydown.self="
                  key($event, null, () => desk.select({ session: session.id, agent: agent.name }))
                "
              >
                <div
                  class="row agent"
                  :class="{ selected: isSelected(session.id, agent.name) }"
                  @click="desk.select({ session: session.id, agent: agent.name })"
                >
                  <span class="mark" aria-hidden="true">{{ statusEmoji(agent.status) }}</span>
                  <span class="kind" :title="agent.kind" data-testid="tree-kind"
                    >[{{ agent.abbr }}]</span
                  >
                  <span class="name mono">{{ agent.name }}</span>
                  <span
                    v-if="isUnread(session.id, agent.name)"
                    class="unread"
                    title="Unread messages"
                    data-testid="tree-unread"
                    aria-hidden="true"
                  ></span>
                  <span v-if="agent.blocked" class="hold" data-testid="tree-hold">{{
                    agent.actionText
                  }}</span>
                  <template v-for="parts in [details(session.id, agent)]" :key="agent.id">
                    <span v-if="parts.length" class="details" data-testid="tree-details">
                      <template v-for="(part, index) in parts" :key="part.id"
                        ><template v-if="index > 0"> · </template
                        ><span :data-testid="part.id">{{ part.text }}</span></template
                      >
                    </span>
                  </template>
                </div>
                <div v-if="agent.note" class="activity" data-testid="tree-note">
                  {{ agent.note }}
                </div>
              </li>
            </ul>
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
  background: var(--panel, #131417);
  font-size: var(--fs, 12px);
}
.top {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px;
  border-bottom: 1px solid var(--border, #2c2e34);
}
.find {
  display: flex;
  justify-content: space-between;
  align-items: center;
  font: inherit;
  padding: 5px 8px;
  border: 1px solid var(--border, #2c2e34);
  border-radius: 4px;
  background: var(--panel-2, #17181b);
  color: var(--muted, #9c9c96);
  cursor: pointer;
}
.find:hover {
  border-color: var(--border-strong, #3a3c43);
}
kbd {
  font-family: var(--mono);
  font-size: var(--fs-xs, 10px);
  color: var(--muted-2, #85857f);
}
.tools {
  display: flex;
  gap: 6px;
}
.tools input {
  flex: 1;
  min-width: 0;
}
input,
.new-session button {
  font: inherit;
  padding: 4px 6px;
  border: 1px solid var(--border, #2c2e34);
  border-radius: 4px;
  background: var(--panel-2, #17181b);
  color: var(--fg, #e6e6e3);
}
.new {
  font: inherit;
  padding: 4px 8px;
  border: 1px solid var(--border-strong, #3a3c43);
  border-radius: 4px;
  background: none;
  color: var(--accent, #f59e0b);
  cursor: pointer;
  white-space: nowrap;
}
.new:disabled {
  opacity: 0.5;
  cursor: default;
}
.new-session {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
.new-session input {
  flex: 1;
  min-width: 6rem;
}
.new-session .error {
  flex-basis: 100%;
  margin: 0;
  font-size: var(--fs-s, 11px);
  color: var(--danger, #f87171);
}
ul {
  list-style: none;
  margin: 0;
  padding: 0;
}
[role='tree'] {
  padding: 4px 0;
}
[role='treeitem']:focus-visible {
  outline: none;
}
[role='treeitem']:focus-visible > .row {
  outline: 1px solid var(--accent, #f59e0b);
  outline-offset: -1px;
}
.row {
  display: flex;
  gap: 8px;
  align-items: center;
  padding: 5px 12px;
  border-radius: 5px;
  margin: 0 6px;
  cursor: pointer;
  white-space: nowrap;
  color: var(--fg-2, #c8c8c3);
}
.row:hover {
  background: var(--panel-2, #17181b);
}
.row.selected {
  background: var(--panel-2, #1c1d21);
  color: var(--fg, #e6e6e3);
}
.row.session {
  flex-direction: column;
  align-items: stretch;
  gap: 1px;
}
.line {
  display: flex;
  gap: 8px;
  align-items: center;
}
.main {
  padding-left: 15px;
  font-size: var(--fs-s, 11px);
  color: var(--muted, #9c9c96);
  overflow: hidden;
  text-overflow: ellipsis;
}
.group {
  padding-top: 12px;
  text-transform: uppercase;
  font-size: var(--fs-xs, 10px);
  letter-spacing: 0.06em;
  color: var(--muted, #9c9c96);
}
.chevron {
  width: 1em;
}
.session .name,
.mono {
  font-family: var(--mono);
}
.agent .name {
  flex: 0 1 auto;
}
.name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}
.dot {
  width: 7px;
  height: 7px;
  flex: none;
  border-radius: 50%;
  background: var(--muted-2, #85857f);
}
.dot.running {
  background: var(--ok, #4ade80);
}
.dot.waiting {
  background: var(--warning, #f59e0b);
}
.unread {
  width: 6px;
  height: 6px;
  flex: none;
  border-radius: 50%;
  background: var(--unread, #60a5fa);
}
.dormant {
  text-transform: none;
  letter-spacing: 0;
}
.indented .row.session {
  padding-left: 24px;
}
.holder {
  flex: none;
  font-family: var(--mono);
  font-size: var(--fs-xs, 10px);
  color: var(--muted-2, #85857f);
}
.tmp {
  font-family: var(--mono);
  font-size: var(--fs-xs, 10px);
  padding: 0 4px;
  border: 1px solid var(--border-strong, #3a3c43);
  border-radius: 3px;
  color: var(--muted, #9c9c96);
}
.time {
  font-family: var(--mono);
  font-size: var(--fs-xs, 10px);
  color: var(--muted-2, #85857f);
}
.actions {
  display: none;
  gap: 6px;
}
.row:hover .actions,
.row:focus-within .actions {
  display: inline-flex;
}
.session-action {
  font: inherit;
  font-size: var(--fs-s, 11px);
  border: none;
  background: none;
  color: var(--muted, #9c9c96);
  cursor: pointer;
  padding: 0;
}
.session-action:hover {
  color: var(--accent, #f59e0b);
}
.badge {
  min-width: 1.4em;
  padding: 0 5px;
  text-align: center;
  border-radius: 1em;
  font-family: var(--mono);
  font-size: var(--fs-xs, 10px);
  background: var(--accent, #f59e0b);
  color: #0e0f11;
}
[role='group'] [role='group'] {
  padding-left: 14px;
}
.mark {
  width: 1.2em;
  flex: none;
  text-align: center;
}
.hold,
.kind {
  flex: none;
  font-family: var(--mono);
  font-size: var(--fs-s, 11px);
  color: var(--muted, #9c9c96);
}
.details {
  flex: 1 1 0;
  min-width: 0;
  text-align: right;
  font-size: var(--fs-s, 11px);
  color: var(--muted, #9c9c96);
  overflow: hidden;
  text-overflow: ellipsis;
}
.activity {
  padding: 0 10px 3px 38px;
  font-size: var(--fs-s, 11px);
  color: var(--muted, #9c9c96);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
</style>
