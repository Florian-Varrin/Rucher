<script setup lang="ts">
import { computed, nextTick, reactive, ref } from 'vue';
import { activityLine, agentWorks, runnerOf } from '../chat/activity.ts';
import { type Chat, threadKey } from '../chat/store.ts';
import { statusEmoji, TURN_MARKS } from '../pupitre/status.ts';
import type { Pupitre } from '../pupitre/store.ts';
import { treeOf } from './tree.ts';

const props = defineProps<{ pupitre: Pupitre; chat: Chat }>();
const state = props.pupitre.state;

const workspaces = computed(() => treeOf(state));
const collapsed = reactive(new Set<string>());
const root = ref<HTMLElement | null>(null);

// The workspace whose "New session" form is open.
const creating = reactive({
  workspace: null as string | null,
  name: '',
  busy: false,
  error: null as string | null,
});

function openNew(workspace: string): void {
  Object.assign(creating, { workspace, name: '', busy: false, error: null });
  collapsed.delete(workspace);
  void nextTick(() =>
    root.value?.querySelector<HTMLInputElement>('[data-testid="new-session-name"]')?.focus(),
  );
}

function closeNew(): void {
  const workspace = creating.workspace;
  creating.workspace = null;
  if (workspace) {
    root.value?.querySelector<HTMLElement>(`[data-testid="tree-workspace-${workspace}"]`)?.focus();
  }
}

async function createSession(): Promise<void> {
  if (!creating.workspace || creating.busy) return;
  creating.busy = true;
  creating.error = null;
  try {
    await props.pupitre.createSession(creating.workspace, creating.name.trim() || undefined);
    creating.workspace = null;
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
  );
}

async function resume(session: string): Promise<void> {
  try {
    await props.pupitre.resumeSession(session);
  } catch (error) {
    state.error = (error as Error).message;
  }
}

async function close(session: string): Promise<void> {
  try {
    await props.pupitre.closeSession(session);
  } catch (error) {
    state.error = (error as Error).message;
  }
}

function isSelected(session: string, agent: string | null): boolean {
  return state.selected?.session === session && state.selected.agent === agent;
}

function toggle(key: string, open?: boolean): void {
  const shouldOpen = open ?? collapsed.has(key);
  if (shouldOpen) collapsed.delete(key);
  else collapsed.add(key);
}

// One tab stop for the whole tree: the selected item, or the first one.
function tabIndex(session: string | null, agent: string | null): 0 | -1 {
  if (state.selected) return session !== null && isSelected(session, agent) ? 0 : -1;
  return session === null && workspaces.value[0] ? 0 : -1;
}

function items(): HTMLElement[] {
  return [...(root.value?.querySelectorAll<HTMLElement>('[role="treeitem"]') ?? [])].filter(
    (item) => item.offsetParent !== null,
  );
}

function key(
  event: KeyboardEvent,
  group: string | null,
  select?: () => void,
  create?: () => void,
): void {
  const all = items();
  const current = all.indexOf(event.currentTarget as HTMLElement);
  const focus = (index: number) => all[Math.max(0, Math.min(all.length - 1, index))]?.focus();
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
      if (group) toggle(group, true);
      break;
    case 'ArrowLeft':
      if (group) toggle(group, false);
      break;
    case 'Enter':
    case ' ':
      if (select) select();
      else if (group) toggle(group);
      break;
    case 'n':
      if (!create) return;
      create();
      break;
    default:
      return;
  }
  event.preventDefault();
  event.stopPropagation();
}
</script>

<template>
  <nav class="tree" aria-label="Workspaces" data-testid="tree">
    <ul ref="root" role="tree" aria-label="Workspaces, sessions and agents">
      <li
        v-for="workspace in workspaces"
        :key="workspace.name"
        role="treeitem"
        aria-level="1"
        :aria-expanded="!collapsed.has(workspace.name)"
        :aria-label="`Workspace ${workspace.name}`"
        :tabindex="tabIndex(null, null)"
        :data-testid="`tree-workspace-${workspace.name}`"
        aria-keyshortcuts="n"
        @keydown.self="key($event, workspace.name, undefined, () => openNew(workspace.name))"
      >
        <div class="row workspace" @click="toggle(workspace.name)">
          <span class="name">{{ workspace.name }}</span>
          <button
            type="button"
            class="new"
            tabindex="-1"
            :aria-label="`New session in ${workspace.name}`"
            title="New session (n)"
            :data-testid="`new-session-${workspace.name}`"
            :disabled="pupitre.state.connection !== 'open'"
            @click.stop="openNew(workspace.name)"
          >
            +
          </button>
        </div>
        <form
          v-if="creating.workspace === workspace.name"
          class="new-session"
          :aria-label="`New session in ${workspace.name}`"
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
        <ul v-show="!collapsed.has(workspace.name)" role="group">
          <li
            v-for="session in workspace.sessions"
            :key="session.id"
            role="treeitem"
            aria-level="2"
            :aria-expanded="session.view?.agents.length ? !collapsed.has(session.id) : undefined"
            :aria-selected="isSelected(session.id, null)"
            :aria-label="`Session ${session.title}`"
            :tabindex="tabIndex(session.id, null)"
            :data-testid="`tree-session-${session.name}`"
            @keydown.self="
              key($event, session.id, () => pupitre.select({ session: session.id, agent: null }))
            "
          >
            <div
              class="row session"
              :class="{ selected: isSelected(session.id, null) }"
              @click="pupitre.select({ session: session.id, agent: null })"
            >
              <span class="mark" aria-hidden="true">{{
                session.view?.turn ? TURN_MARKS[session.view.turn].emoji : ''
              }}</span>
              <span class="name">{{ session.title }}</span>
              <span class="attach" data-testid="tree-attach">{{
                session.attached ?? 'detached'
              }}</span>
              <button
                v-if="session.served && session.attached == null"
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
                v-if="session.served"
                type="button"
                class="session-action"
                tabindex="-1"
                :data-testid="`close-session-${session.name}`"
                :aria-label="`Close ${session.title}`"
                @click.stop="close(session.id)"
              >
                Close
              </button>
              <span
                v-if="session.view?.waiting.length"
                class="badge"
                :aria-label="`${session.view.waiting.length} waiting on supervisor`"
                data-testid="tree-waiting"
                >{{ session.view.waiting.length }}</span
              >
            </div>
            <ul v-if="session.view?.agents.length" v-show="!collapsed.has(session.id)" role="group">
              <li
                v-for="agent in session.view.agents"
                :key="agent.id"
                role="treeitem"
                aria-level="3"
                :aria-selected="isSelected(session.id, agent.name)"
                :aria-label="`Agent ${agent.name}, ${agent.status}`"
                :tabindex="tabIndex(session.id, agent.name)"
                :data-testid="`tree-agent-${agent.name}`"
                :data-status="agent.status"
                @keydown.self="
                  key($event, null, () =>
                    pupitre.select({ session: session.id, agent: agent.name }),
                  )
                "
              >
                <div
                  class="row agent"
                  :class="{ selected: isSelected(session.id, agent.name) }"
                  @click="pupitre.select({ session: session.id, agent: agent.name })"
                >
                  <span class="mark" aria-hidden="true">{{ statusEmoji(agent.status) }}</span>
                  <span class="kind">[{{ agent.abbr }}]</span>
                  <span class="name">{{ agent.name }}</span>
                </div>
                <div
                  v-if="agent.status === 'running' && agentActivity(session.id, agent.name)"
                  class="activity"
                  data-testid="tree-activity"
                >
                  {{ agentActivity(session.id, agent.name) }}
                </div>
              </li>
            </ul>
          </li>
        </ul>
      </li>
    </ul>
  </nav>
</template>

<style scoped>
.tree {
  height: 100%;
  overflow: auto;
  padding: 0.5rem 0;
}
ul {
  list-style: none;
  margin: 0;
  padding: 0;
}
[role='group'] {
  padding-left: 0.9rem;
}
[role='treeitem']:focus-visible {
  outline: none;
}
[role='treeitem']:focus-visible > .row {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}
.row {
  display: flex;
  gap: 0.4rem;
  align-items: baseline;
  padding: 0.2rem 0.75rem;
  cursor: pointer;
  border-radius: 4px;
  white-space: nowrap;
}
.row:hover {
  background: var(--hover);
}
.row.selected {
  background: var(--selected);
}
.workspace {
  font-weight: 600;
  text-transform: uppercase;
  font-size: 0.75rem;
  letter-spacing: 0.05em;
  color: var(--muted);
}
.new {
  margin-left: auto;
  padding: 0 0.4rem;
  border: none;
  background: none;
  color: inherit;
  font-size: 0.9rem;
  cursor: pointer;
}
.new:hover {
  color: var(--fg);
}
.new-session {
  display: flex;
  flex-wrap: wrap;
  gap: 0.3rem;
  padding: 0.2rem 0.75rem 0.4rem 1.65rem;
}
.new-session input {
  flex: 1;
  min-width: 6rem;
}
.new-session .error {
  flex-basis: 100%;
  margin: 0;
  font-size: 0.8rem;
  color: var(--danger);
}
.mark {
  width: 1.2em;
  flex: none;
}
.name {
  overflow: hidden;
  text-overflow: ellipsis;
}
.kind {
  font-family: var(--mono);
  font-size: 0.8em;
  color: var(--muted);
}
.attach {
  font-size: 0.7rem;
  color: var(--muted);
}
.session-action {
  font: inherit;
  font-size: 0.7rem;
  border: none;
  background: none;
  color: var(--accent);
  cursor: pointer;
  padding: 0;
}
.badge {
  margin-left: auto;
  min-width: 1.4em;
  text-align: center;
  border-radius: 1em;
  font-size: 0.75rem;
  background: var(--accent);
  color: var(--on-accent);
}
.activity {
  padding: 0 0.75rem 0.2rem 2.4rem;
  font-size: 0.8rem;
  color: var(--muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
</style>
