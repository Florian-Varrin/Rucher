<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import { type Center, createCenter } from '../center/center.ts';
import { treeOf } from '../tree/tree.ts';
import { agentWorks, contextOf } from '../chat/activity.ts';
import AgentRow from './AgentRow.vue';
import { contextGauge } from './context.ts';
import PermissionCard from './PermissionCard.vue';
import { readyProposals, readyLine, requestedProposals, requestedLine } from '../launch/launch.ts';
import { createReorder, openGesture, revealTarget } from './actions.ts';
import { mainWaits, sessionIcons, strayPermissions, TURN_MARKS } from './status.ts';
import type { AgentView } from './status.ts';
import type { Desk, Target } from './store.ts';
import { workflowsOf } from './workflows.ts';

const props = defineProps<{
  desk: Desk;
  // The workspace in view; without it, the selected session's.
  workspace?: string | null | undefined;
  // The workspaces open in tabs; without it, every workspace.
  opened?: readonly string[] | undefined;
  reveal?: ((target: Target) => void) | undefined;
  center?: Center | undefined;
}>();
const state = props.desk.state;
const center = props.center ?? createCenter();

const workspaces = computed(() => treeOf(state));
const sessions = computed(() => workspaces.value.flatMap((workspace) => workspace.sessions));
const selectedWorkspace = computed(
  () =>
    workspaces.value.find((workspace) =>
      workspace.sessions.some((session) => session.id === state.selected?.session),
    )?.name,
);
const active = computed(() => props.workspace ?? selectedWorkspace.value ?? null);
const current = computed(() => {
  const session = sessions.value.find((item) => item.id === state.selected?.session);
  const owner = workspaces.value.find((workspace) => workspace.sessions.includes(session!));
  return session && (active.value === null || owner?.name === active.value) ? session : undefined;
});
const view = computed(() => current.value?.view ?? null);
const runners = computed(() => state.snapshot?.runners ?? []);
const workflows = workflowsOf(props.desk);
const list = ref<HTMLElement | null>(null);
const root = ref<HTMLElement | null>(null);

const ELSEWHERE_KEY = 'rucher.gui.elsewhere';
const elsewhereOpen = ref(globalThis.localStorage?.getItem(ELSEWHERE_KEY) !== 'folded');
function toggleElsewhere(): void {
  elsewhereOpen.value = !elsewhereOpen.value;
  globalThis.localStorage?.setItem(ELSEWHERE_KEY, elsewhereOpen.value ? 'open' : 'folded');
}

function runnerOfAgent(agent: string) {
  return runners.value.find(
    (runner) => runner.session === current.value?.id && (runner.agent ?? null) === agent,
  );
}

watch(
  () => [current.value?.id, (view.value?.waiting.length ?? 0) > 1] as const,
  ([, reorderable]) => {
    if (!reorderable) reorder.active.value = false;
  },
);
watch(
  () => current.value?.id,
  () => (reorder.active.value = false),
);

const reorder = createReorder(props.desk, () =>
  current.value
    ? { session: current.value.id, waiting: view.value?.waiting.map((item) => item.name) ?? [] }
    : null,
);
const reordering = reorder.active;

async function pin(agent: string, delta: number): Promise<void> {
  if (!(await reorder.move(agent, delta))) return;
  await nextTick();
  list.value?.querySelector<HTMLElement>(`[data-testid="agent-${agent}"] .agent`)?.focus();
}

function reorderKey(event: KeyboardEvent, agent: string): void {
  if (!reorder.active.value) return;
  if (reorder.key(event.key, agent)) {
    event.preventDefault();
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      void nextTick().then(() =>
        list.value?.querySelector<HTMLElement>(`[data-testid="agent-${agent}"] .agent`)?.focus(),
      );
    }
  }
}

function permissionsOfSession(session: string) {
  return runners.value
    .filter((runner) => runner.session === session)
    .flatMap((runner) =>
      runner.permissions.map((permission) => ({ permission, who: runner.agent ?? 'main' })),
    );
}

// Only a session with something to do shows: a waiting session of another open workspace is a
// pointer, revealing it opens its tab.
const elsewhere = computed(() =>
  workspaces.value
    .filter(
      (workspace) =>
        !props.opened || workspace.name === active.value || props.opened.includes(workspace.name),
    )
    .flatMap((workspace) =>
      workspace.sessions
        .filter((session) => session.id !== current.value?.id)
        .map((session) => {
          const permissions = permissionsOfSession(session.id);
          return {
            session,
            local: workspace.name === active.value,
            label:
              workspace.name === active.value
                ? session.name
                : `${workspace.name} / ${session.name}`,
            icons: sessionIcons(session.view, permissions.length, session.activity),
            permissions,
          };
        })
        .filter((item) => item.session.activity === 'waiting' || mainWaits(item.session.view)),
    ),
);

function gaugeOf(agent: string) {
  const session = current.value?.id;
  const gauge = session ? contextOf(state, session, agent) : undefined;
  return gauge && contextGauge(gauge, !agentWorks(state, session!, agent));
}

function permissionsOf(agent: string | null) {
  return runners.value
    .filter((runner) => runner.session === current.value?.id && (runner.agent ?? null) === agent)
    .flatMap((runner) => runner.permissions);
}

// The permissions of agents the Waiting list does not show (running, blocked, closed or not in
// Carnet yet): a thing to do wherever its agent stands.
const strays = computed(() =>
  strayPermissions(
    runners.value,
    current.value?.id,
    (view.value?.waiting ?? []).map((agent) => agent.name),
  ),
);

const mainPermissions = computed(() => permissionsOf(null));
const mainTurn = computed(() => (mainWaits(view.value) ? TURN_MARKS[view.value.turn] : null));
const ready = computed(() => readyProposals(view.value));
const requested = computed(() => requestedProposals(view.value));
const waitingCount = computed(
  () =>
    ready.value.length +
    (mainTurn.value ? 1 : 0) +
    mainPermissions.value.length +
    strays.value.length +
    (view.value?.waiting.length ?? 0),
);

// The first thing to act on, else the first button of the Desk.
function focus(): void {
  const target =
    list.value?.querySelector<HTMLElement>('.main-wait, .agent') ??
    root.value?.querySelector<HTMLElement>('button:not(:disabled)');
  target?.focus();
}

defineExpose({ focus });

const emit = defineEmits<{ proposal: [id: number] }>();

async function dismissProposal(id: number): Promise<void> {
  if (!current.value) return;
  try {
    await props.desk.request('launch.dismiss', { session: current.value.id, proposal: id });
  } catch (error) {
    state.error = (error as Error).message;
  }
}

function next(): void {
  const proposal = ready.value[0];
  if (proposal) emit('proposal', proposal.id);
  else if (view.value?.waiting[0]) act(view.value.waiting[0], 'report');
}

function selectMain(): void {
  if (current.value) props.desk.select({ session: current.value.id, agent: null });
}

function act(agent: AgentView, gesture?: 'questions' | 'triage' | 'report'): void {
  if (!current.value) return;
  void openGesture(props.desk, center, current.value.id, agent, current.value.served, gesture);
}
</script>

<template>
  <aside ref="root" class="desk" data-testid="desk" aria-labelledby="desk-title">
    <header>
      <h2 id="desk-title">Desk</h2>
      <span class="session" data-testid="desk-session">{{ current?.title ?? '' }}</span>
    </header>

    <p v-if="center.state.notice" class="notice" role="status" data-testid="desk-notice">
      {{ center.state.notice }}
    </p>

    <template v-if="current">
      <section aria-labelledby="waiting-title">
        <h3 id="waiting-title">
          <span data-testid="waiting-title">Waiting · {{ waitingCount }}</span>
          <span class="tools">
            <button
              v-if="current.served && (view?.waiting.length ?? 0) > 1"
              type="button"
              class="tool"
              data-testid="reorder"
              :aria-pressed="reordering"
              @click="reorder.toggle()"
            >
              ⇅ reorder
            </button>
            <button
              v-if="current.served && (view?.waiting.length || ready.length)"
              type="button"
              class="tool"
              data-testid="next-first"
              aria-label="Next action of the first item waiting"
              @click="next"
            >
              next
            </button>
          </span>
        </h3>
        <button
          v-for="proposal in ready"
          :key="`proposal-${proposal.id}`"
          type="button"
          class="main-wait"
          :data-testid="`launch-proposal-ready-${proposal.id}`"
          @click="emit('proposal', proposal.id)"
        >
          <span aria-hidden="true">🚀</span> {{ readyLine(proposal) }}
        </button>
        <p
          v-for="proposal in requested"
          :key="`request-${proposal.id}`"
          class="muted requested"
          :data-testid="`launch-proposal-requested-${proposal.id}`"
        >
          {{ requestedLine(proposal) }}
          <button
            type="button"
            class="tool"
            :aria-label="`Dismiss launch request ${proposal.id}`"
            @click="dismissProposal(proposal.id)"
          >
            dismiss
          </button>
        </p>
        <button
          v-if="mainTurn"
          type="button"
          class="main-wait"
          data-testid="main-waiting"
          @click="selectMain"
        >
          <span aria-hidden="true">{{ mainTurn.emoji }}</span> main · {{ mainTurn.label }}
        </button>
        <PermissionCard
          v-for="permission in mainPermissions"
          :key="permission.id"
          :desk="desk"
          :permission="permission"
          who="main"
        />
        <PermissionCard
          v-for="item in strays"
          :key="item.permission.id"
          :desk="desk"
          :permission="item.permission"
          :who="item.who"
        />
        <p v-if="waitingCount === 0 && requested.length === 0" class="muted">nothing</p>
        <p v-if="reordering" class="muted hint" role="status">
          ↑ ↓ move the focused agent · Enter or Esc done
        </p>
        <ol v-if="view?.waiting.length" ref="list" data-testid="waiting" :class="{ reordering }">
          <AgentRow
            v-for="agent in view.waiting"
            :key="agent.id"
            :desk="desk"
            :agent="agent"
            :permissions="permissionsOf(agent.name)"
            :context="gaugeOf(agent.name)"
            :served="current.served"
            :reordering="reordering"
            :harness="agent.harness ?? runnerOfAgent(agent.name)?.harness ?? undefined"
            :model="agent.model"
            :effort="agent.effort"
            :workflow="workflows[agent.name] || undefined"
            @act="act(agent)"
            @answer="act(agent, 'questions')"
            @triage="act(agent, 'triage')"
            @next="act(agent, 'report')"
            @move="(delta) => pin(agent.name, delta)"
            @keydown="(event: KeyboardEvent) => reorderKey(event, agent.name)"
          />
        </ol>
      </section>
    </template>

    <section aria-labelledby="elsewhere-title">
      <h3 id="elsewhere-title">
        <button
          type="button"
          class="fold"
          data-testid="elsewhere-fold"
          :aria-expanded="elsewhereOpen"
          aria-controls="elsewhere-list"
          @click="toggleElsewhere"
        >
          <span data-testid="elsewhere-title">Elsewhere · {{ elsewhere.length }}</span>
          <span aria-hidden="true">{{ elsewhereOpen ? '▾' : '▸' }}</span>
        </button>
      </h3>
      <template v-if="elsewhereOpen">
        <p v-if="elsewhere.length === 0" class="muted">nothing</p>
        <ul v-else id="elsewhere-list" data-testid="elsewhere">
          <li v-for="item in elsewhere" :key="item.session.id">
            <button
              type="button"
              class="there"
              :data-testid="`elsewhere-${item.session.name}`"
              :aria-label="`Show ${item.label}`"
              @click="revealTarget(props.desk, props.reveal, item.session.id)"
            >
              <span class="name">{{ item.label }}</span>
              <span class="icons" aria-hidden="true">{{ item.icons }}</span>
            </button>
            <template v-if="item.local">
              <PermissionCard
                v-for="entry in item.permissions"
                :key="entry.permission.id"
                :desk="desk"
                :permission="entry.permission"
                :who="`${item.label} › ${entry.who}`"
              />
            </template>
          </li>
        </ul>
      </template>
    </section>
  </aside>
</template>

<style scoped>
.desk {
  display: flex;
  flex-direction: column;
  height: 100%;
  overflow-y: auto;
  padding: 0 12px 12px;
  font-size: var(--fs);
}
header {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 0;
  border-bottom: 1px solid var(--border);
}
h2 {
  margin: 0;
  font-size: var(--fs-l);
  font-weight: 600;
}
h3 {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 6px;
  margin: 14px 0 6px;
  font-family: var(--mono);
  font-size: var(--fs-xs);
  font-weight: 500;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  color: var(--muted-2);
}
.tools {
  display: flex;
  gap: 4px;
}
.fold {
  all: unset;
  display: flex;
  justify-content: space-between;
  width: 100%;
  cursor: pointer;
}
.fold:hover {
  color: var(--fg-2);
}
.fold:focus-visible {
  outline: 2px solid var(--accent);
}
.tool {
  font: inherit;
  font-family: var(--sans);
  font-size: var(--fs-s);
  letter-spacing: normal;
  text-transform: none;
  border: 1px solid var(--border);
  background: transparent;
  color: var(--fg-2);
  border-radius: 4px;
  padding: 1px 6px;
  cursor: pointer;
}
.tool:hover:not(:disabled),
.tool[aria-pressed='true'] {
  border-color: var(--accent);
  color: var(--fg);
}
.tool:disabled {
  opacity: 0.4;
  cursor: default;
}
.tool:focus-visible,
.there:focus-visible {
  outline: 2px solid var(--accent);
}
ul,
ol {
  list-style: none;
  margin: 0;
  padding: 0;
}
.muted,
.session {
  color: var(--muted);
}
.hint {
  margin: 0 0 4px;
  font-size: var(--fs-s);
}
.requested {
  margin: 0.2rem 0;
}
.main-wait {
  all: unset;
  box-sizing: border-box;
  display: block;
  width: 100%;
  padding: 3px 4px;
  border-radius: 4px;
  cursor: pointer;
}
.main-wait:hover {
  background: var(--hover);
}
.main-wait:focus-visible {
  outline: 2px solid var(--accent);
}
.notice {
  margin: 8px 0 0;
  padding: 4px 8px;
  border: 1px solid var(--border);
  border-radius: 6px;
}
.there {
  all: unset;
  box-sizing: border-box;
  display: flex;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  padding: 3px 4px;
  border-radius: 4px;
  cursor: pointer;
}
.there:hover {
  background: var(--hover);
}
.name {
  font-family: var(--mono);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.icons {
  flex: none;
  color: var(--muted);
}
</style>
